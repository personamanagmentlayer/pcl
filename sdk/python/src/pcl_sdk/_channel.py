"""The channel to one engine: JSON-RPC over the engine's stdin/stdout (ADR-073 D3, P2-P5, P7).

One asyncio peer over three threads (reader, writer, stderr drain), because the
engine is a child process with blocking pipes and one code path must serve every
platform. The loop thread owns all state; the threads only post to it.

Failure semantics, all closed (nothing is retried, nothing is silent):

- a line that is not a frame, a frame that is not the protocol's, an answer to
  nothing, a callback id that goes backwards: **violation**. The engine is
  killed, every pending call fails with ``EngineError(PROTOCOL_VIOLATION)``;
- the engine exits (any reason) while the host did not ask: every pending call
  fails with ``EngineError(ENGINE_EXITED)``; no restart, because a restart would
  lose the session's state silently;
- ids are monotonic and never reused; the answer to a call the host abandoned is
  discarded and counted; a callback that does not answer in time was abandoned by
  the engine (``callback/cancel``): its Python task is cancelled and nothing is
  replied;
- an extension point's exception never crosses: the reply is ``{code, type}``;
  the exception stays here, and is the ``__cause__`` of the error the failed call
  raises, correlated by the call that caused the callback (``origin``).
"""

from __future__ import annotations

import asyncio
import contextvars
import functools
import itertools
import logging
import queue
import re
import threading
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Final, cast

from pcl_sdk._counters import PROCESS_COUNTERS, Counters, Reason
from pcl_sdk._errors import EngineError, PclError, UsageError
from pcl_sdk._generated_errors import ERROR_CLASSES
from pcl_sdk._generated_protocol import (
    CALLBACK_METHODS,
    ENGINE_NOTIFICATIONS,
    CallbackErrorFrame,
    CallbackMethod,
    EngineErrorFrame,
    ErrorCode,
    Event,
    HostMethod,
    HostNotificationMethod,
    InitializeParams,
    InitializeResult,
    LogParams,
    Observation,
    decode_event,
    decode_Observation,
)
from pcl_sdk._launch import VerifiedEngine
from pcl_sdk._process import EngineProcess
from pcl_sdk._program import JsonValue
from pcl_sdk._transport import FrameFault, FrameRefused, encode_frame, read_frames
from pcl_sdk._wire import WireError, integer, need, obj, string

logger = logging.getLogger("pcl_sdk")

#: The unwritten bytes the writer may hold before the engine is declared stalled.
MAX_QUEUED_BYTES: Final = 64 << 20

_CHANNEL_IDS = itertools.count(1)

#: ``(channel id, callback id)`` of the callback this task is serving, if any.
#: A request made while it is set carries ``within`` (ADR-073 P4); the channel id
#: keeps one runtime's callback from being named to another runtime's engine.
CALLBACK_CONTEXT: contextvars.ContextVar[tuple[int, int] | None] = contextvars.ContextVar(
    "pcl_sdk_callback", default=None
)

#: The engine's `log` reasons the SDK keeps a counter for, under its own spelling.
_ENGINE_REASONS: Final[Mapping[str, Reason]] = {
    "callback-timeout": "callback-timeout",
    "shape-refused": "shape-refused",
    "bulkhead-full": "bulkhead-full",
    "protocol-violation": "protocol-violation",
    "reentrance-depth": "reentrance-depth",
    "engine-exiting": "engine-exiting",
}

_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]{0,127}$")


def _consume(future: asyncio.Future[JsonValue]) -> None:
    """Retrieves the outcome of a fire-and-forget request so it is never reported unread."""
    if not future.cancelled():
        future.exception()


def exception_type_name(error: BaseException) -> str:
    """The type name of an exception as the protocol's ``Identifier`` (P2: never its text)."""
    name = type(error).__name__
    return name if _IDENTIFIER.match(name) else "Exception"


@dataclass(frozen=True, slots=True)
class EngineShapeError(Exception):
    """The params of a callback are not the schema's: the engine's fault, fatal (P1, P5).

    Raised by the handlers around **their own decoding of the engine's frame**, and nowhere
    else: a ``WireError`` that Python user code raises is that code's exception, not the engine's.
    """


@dataclass(frozen=True, slots=True)
class CallbackCall:
    """What a callback handler is told about the call it serves."""

    id: int
    origin: int
    method: CallbackMethod
    channel: Channel

    def chunk(self, content: str) -> None:
        """Sends one ``provider/chunk`` for this call (a streaming provider)."""
        self.channel.notify("provider/chunk", {"call": self.id, "chunk": {"content": content, "done": False}})


type CallbackHandler = Callable[[Mapping[str, JsonValue], CallbackCall], Awaitable[JsonValue]]


@dataclass(slots=True)
class _Pending:
    method: str
    future: asyncio.Future[JsonValue]
    on_piece: Callable[[str], None] | None = None
    abandoned: bool = False
    internal: bool = False


@dataclass(slots=True)
class _Hooks:
    on_event: Callable[[Event], None] | None = None
    on_observation: Callable[[Observation], None] | None = None


@dataclass(slots=True)
class _State:
    dead: EngineError | None = None
    closing: bool = False
    exit_code: int | None = None
    exited: bool = False
    last_callback_id: int = 0
    next_id: int = 1
    queued: int = 0
    stderr_bytes: int = 0
    engine_logged: dict[str, int] = field(default_factory=dict)


class Channel:
    """One engine process and the protocol spoken over its pipes."""

    def __init__(
        self,
        process: EngineProcess,
        *,
        loop: asyncio.AbstractEventLoop,
        handlers: Mapping[str, CallbackHandler],
        max_callbacks: int,
        counters: Counters | None = None,
    ) -> None:
        self._process = process
        self._loop = loop
        self._handlers = dict(handlers)
        self._max_callbacks = max_callbacks
        self.counters = counters if counters is not None else Counters(PROCESS_COUNTERS)
        self.id = next(_CHANNEL_IDS)
        self.hooks = _Hooks()
        self._state = _State()
        self._pending: dict[int, _Pending] = {}
        self._callbacks: dict[int, asyncio.Task[None]] = {}
        self._causes: dict[int, BaseException] = {}
        self._backlog = threading.BoundedSemaphore(256)
        self._out: queue.SimpleQueue[bytes | None] = queue.SimpleQueue()
        self._queue_lock = threading.Lock()
        self._exited = asyncio.Event()
        self._drained = asyncio.Event()
        self._drained.set()
        self._threads = [
            threading.Thread(target=self._reader_main, name="pcl-engine-reader", daemon=True),
            threading.Thread(target=self._writer_main, name="pcl-engine-writer", daemon=True),
            threading.Thread(target=self._stderr_main, name="pcl-engine-stderr", daemon=True),
        ]
        for thread in self._threads:
            thread.start()

    # ── identity ──────────────────────────────────────────────────────────────

    @property
    def pid(self) -> int:
        return self._process.pid

    @property
    def dead(self) -> EngineError | None:
        return self._state.dead

    # ── threads ───────────────────────────────────────────────────────────────

    def _post(self, fn: Callable[..., None], *args: object) -> None:
        try:
            self._loop.call_soon_threadsafe(fn, *args)
        except RuntimeError:
            # The loop is closed: nobody is left to tell. The process is killed by
            # the finalizer or the `atexit` net.
            pass

    def _reader_main(self) -> None:
        read_frames(
            self._process.stdout,
            self._post_frame,
            lambda fault: self._post(self._on_fault, fault),
            lambda: self._post(self._on_eof),
        )
        # The stream ended or faulted; the process follows (or is killed).
        code = self._process.wait(10.0)
        self._post(self._on_exit, code)

    def _post_frame(self, frame: Mapping[str, JsonValue]) -> None:
        # Bounded: a loop that is behind slows the reader, which slows the engine's
        # pipe, instead of the backlog growing without limit.
        self._backlog.acquire()
        self._post(self._on_frame, frame)

    def _writer_main(self) -> None:
        stdin = self._process.stdin
        while True:
            data = self._out.get()
            if data is None:
                return
            try:
                stdin.write(data)
                stdin.flush()
            except (OSError, ValueError):
                self._post(self._on_write_failed)
                return
            finally:
                with self._queue_lock:
                    self._state.queued -= len(data)

    def _stderr_main(self) -> None:
        stream = self._process.stderr
        partial = b""
        while True:
            try:
                chunk = stream.read1(65536)
            except (OSError, ValueError):
                return
            if not chunk:
                return
            self._state.stderr_bytes += len(chunk)
            if not logger.isEnabledFor(logging.DEBUG):
                continue
            partial += chunk
            *lines, partial = partial.split(b"\n")
            partial = partial[-2048:]
            for line in lines:
                logger.debug("engine stderr: %s", line[:2048].decode("utf-8", "replace").rstrip())

    # ── frames in ─────────────────────────────────────────────────────────────

    def _on_frame(self, frame: Mapping[str, JsonValue]) -> None:
        try:
            self._handle_frame(frame)
        finally:
            self._backlog.release()

    def _handle_frame(self, frame: Mapping[str, JsonValue]) -> None:
        if self._state.dead is not None:
            return
        try:
            if frame.get("jsonrpc") != "2.0":
                raise WireError("jsonrpc")
            if "method" in frame:
                method = string(frame["method"])
                if "id" in frame:
                    self._on_callback_request(method, frame)
                else:
                    self._on_notification(method, frame)
            else:
                self._on_response(frame)
        except WireError:
            self.violation("shape")

    def _on_fault(self, fault: FrameFault) -> None:
        self.violation(fault)

    def violation(self, reason: str) -> None:
        """Fatal: an engine that wrote this cannot be trusted with the next frame."""
        if self._state.dead is not None:
            return
        self.counters.bump("frame-refused")
        logger.error("engine protocol violation (%s): the engine is stopped", reason)
        self._process.kill()
        self._die(
            EngineError(
                f"the engine broke the protocol ({reason}) and was stopped; "
                "every call in flight failed",
                code="PROTOCOL_VIOLATION",
            )
        )

    def _on_eof(self) -> None:
        if self._state.dead is None and not self._state.closing:
            self._process_gone("its output ended")

    def _on_exit(self, code: int | None) -> None:
        self._state.exit_code = code
        self._state.exited = True
        self._exited.set()
        if self._state.dead is None and not self._state.closing:
            self._process_gone(f"it exited with code {code}" if code is not None else "it exited")

    def _on_write_failed(self) -> None:
        if self._state.dead is None and not self._state.closing:
            self._process_gone("its input closed")

    def _process_gone(self, how: str) -> None:
        self.counters.bump("engine-exited")
        logger.error("engine exited unexpectedly: %s", how)
        self._process.kill()
        self._die(
            EngineError(
                f"the engine stopped ({how}); every call in flight failed and the runtime "
                "is closed: open a new one",
                code="ENGINE_EXITED",
            )
        )

    def _die(self, error: EngineError) -> None:
        if self._state.dead is not None:
            return
        self._state.dead = error
        for task in list(self._callbacks.values()):
            task.cancel()
        for entry in list(self._pending.values()):
            if not entry.future.done():
                entry.future.set_exception(EngineError(error.message, code=error.code))
        self._pending.clear()
        self._causes.clear()
        self._drained.set()
        self._out.put(None)

    def _on_response(self, frame: Mapping[str, JsonValue]) -> None:
        request_id = integer(need(frame, "id"))
        if request_id not in self._pending:
            if self._state.closing:
                return  # the calls were failed by the close; their answers have nobody to go to
            # Not pending and never abandoned: the engine answered nothing we asked.
            self.violation("answer-to-nothing")
            return
        has_result, has_error = "result" in frame, "error" in frame
        error: EngineErrorFrame | None = None
        if has_result == has_error:
            # Judged while the call is still pending: the violation fails it with the rest.
            self.violation("response-shape")
            return
        if has_error:
            try:
                error = EngineErrorFrame.from_wire(obj(frame["error"]))
            except WireError:
                self.violation("error-shape")
                return
        entry = self._pending.pop(request_id)
        if not self._pending:
            self._drained.set()
        cause = self._causes.pop(request_id, None)
        if entry.abandoned:
            self.counters.bump("cancelled-answer")
            return
        if entry.future.done():
            return
        if error is not None:
            exc: PclError = self._error_of(error.code, error.message)
            if cause is not None:
                exc.__cause__ = cause
            entry.future.set_exception(exc)
            return
        entry.future.set_result(frame["result"])

    @staticmethod
    def _error_of(code: str, message: str) -> PclError:
        cls = ERROR_CLASSES.get(code)
        if cls is not None:
            return cls(message)
        return EngineError(message, code=code)

    def _on_notification(self, method: str, frame: Mapping[str, JsonValue]) -> None:
        if method not in ENGINE_NOTIFICATIONS:
            raise WireError("notification")
        params = obj(need(frame, "params"))
        if method == "event":
            event = decode_event(params)
            hook = self.hooks.on_event
            if hook is not None:
                hook(event)
        elif method == "observation":
            parsed = decode_Observation(need(params, "line"))
            hook_o = self.hooks.on_observation
            if hook_o is not None:
                try:
                    hook_o(parsed)
                except Exception:  # noqa: BLE001 - a sink must not kill the reader
                    logger.error("an observation sink raised; the observation was dropped")
        elif method == "log":
            self._on_engine_log(LogParams.from_wire(params))
        elif method == "stream/piece":
            target = self._pending.get(integer(need(params, "request")))
            if target is None or target.abandoned:
                return
            if target.on_piece is None:
                raise WireError("piece")
            target.on_piece(string(need(params, "text")))
        elif method == "callback/cancel":
            task = self._callbacks.get(integer(need(params, "id")))
            if task is not None:
                task.cancel()
        else:  # pragma: no cover - ENGINE_NOTIFICATIONS is closed above
            raise WireError("notification")

    def _on_engine_log(self, entry: LogParams) -> None:
        reason = _ENGINE_REASONS.get(entry.reason)
        if reason is not None:
            self.counters.raise_to(reason, entry.count)
        # The engine's own words are a closed reason and a count, never text.
        logger.log(
            logging.ERROR if entry.level == "error" else logging.WARNING,
            "engine reported %s (count %d)",
            entry.reason,
            entry.count,
        )

    # ── callbacks ─────────────────────────────────────────────────────────────

    def _on_callback_request(self, method: str, frame: Mapping[str, JsonValue]) -> None:
        if method not in CALLBACK_METHODS:
            raise WireError("callback-method")
        callback_id = integer(need(frame, "id"))
        origin = integer(need(frame, "origin"))
        params = obj(need(frame, "params"))
        if callback_id <= self._state.last_callback_id:
            self.violation("callback-id-reused")
            return
        self._state.last_callback_id = callback_id
        if len(self._callbacks) >= self._max_callbacks:
            self.counters.bump("bulkhead-full")
            self._reply_error(callback_id, "BULKHEAD_FULL", "Bulkhead")
            return
        task = self._loop.create_task(self._serve(callback_id, origin, method, params))
        self._callbacks[callback_id] = task
        task.add_done_callback(functools.partial(self._callback_done, callback_id))

    def _callback_done(self, callback_id: int, _task: asyncio.Task[None]) -> None:
        self._callbacks.pop(callback_id, None)

    async def _serve(
        self, callback_id: int, origin: int, method: str, params: Mapping[str, JsonValue]
    ) -> None:
        token = CALLBACK_CONTEXT.set((self.id, callback_id))
        try:
            # By table, never by attribute lookup: the method name is the engine's.
            handler = self._handlers.get(method)
            if handler is None:
                self._reply_error(callback_id, "METHOD_NOT_FOUND", "UnknownCallback")
                return
            call = CallbackCall(callback_id, origin, cast(CallbackMethod, method), self)
            result = await handler(params, call)
            data = encode_frame({"jsonrpc": "2.0", "id": callback_id, "result": result})
        except asyncio.CancelledError:
            raise
        except EngineShapeError:
            self.violation("callback-params")
        except FrameRefused as refused:
            self._remember(origin, EngineError(str(refused), code="FRAME_REFUSED"))
            self.counters.bump("callback-failed")
            self._reply_error(callback_id, "CALLBACK_FAILED", "FrameRefused")
        except Exception as error:  # noqa: BLE001 - this is the P2 boundary
            self._remember(origin, error)
            self.counters.bump("callback-failed")
            self._reply_error(callback_id, "CALLBACK_FAILED", exception_type_name(error))
        else:
            self._write(data)
        finally:
            CALLBACK_CONTEXT.reset(token)

    def _remember(self, origin: int, error: BaseException) -> None:
        """Keeps the exception a callback raised, for the call that caused it (``__cause__``)."""
        if origin in self._pending:
            self._causes[origin] = error

    def _reply_error(self, callback_id: int, code: str, type_name: str) -> None:
        frame = CallbackErrorFrame(code=cast(ErrorCode, code), type=type_name)
        self._write(encode_frame({"jsonrpc": "2.0", "id": callback_id, "error": frame.to_wire()}))

    # ── frames out ────────────────────────────────────────────────────────────

    def _write(self, data: bytes) -> None:
        if self._state.dead is not None:
            return
        with self._queue_lock:
            self._state.queued += len(data)
            over = self._state.queued > MAX_QUEUED_BYTES
        if over:
            self._process.kill()
            self._die(
                EngineError(
                    "the engine does not read its input (more than 64 MiB unwritten); it was stopped",
                    code="ENGINE_STALLED",
                )
            )
            return
        self._out.put(data)

    def notify(self, method: HostNotificationMethod, params: Mapping[str, JsonValue]) -> None:
        try:
            data = encode_frame({"jsonrpc": "2.0", "method": method, "params": dict(params)})
        except FrameRefused:
            return
        self._write(data)

    def _check_open(self) -> None:
        dead = self._state.dead
        if dead is not None:
            raise EngineError(dead.message, code=dead.code)
        if self._state.closing:
            raise UsageError("the runtime is closed")

    async def request(
        self,
        method: HostMethod,
        params: Mapping[str, JsonValue],
        *,
        within: int | None = None,
        on_piece: Callable[[str], None] | None = None,
    ) -> JsonValue:
        """One host request; the result is the engine's, undecoded.

        Cancelling the awaiting task sends ``runtime/cancel`` and raises
        ``CancelledError`` (ADR-073 D4 amended A); the engine's later answer is
        discarded and counted.
        """
        self._check_open()
        request_id = self._state.next_id
        self._state.next_id += 1
        frame: dict[str, JsonValue] = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": dict(params)}
        if within is not None:
            frame["within"] = within
        try:
            data = encode_frame(frame)
        except FrameRefused as refused:
            raise UsageError(str(refused), code="FRAME_REFUSED") from None
        future: asyncio.Future[JsonValue] = self._loop.create_future()
        self._pending[request_id] = _Pending(method, future, on_piece)
        self._drained.clear()
        self._write(data)
        try:
            return await future
        except asyncio.CancelledError:
            self._abandon(request_id)
            raise

    def _abandon(self, request_id: int) -> None:
        entry = self._pending.get(request_id)
        if entry is None or self._state.dead is not None:
            return
        entry.abandoned = True
        self._causes.pop(request_id, None)
        # The engine is told; its answer, when it comes, is discarded and counted.
        cancel_id = self._state.next_id
        self._state.next_id += 1
        try:
            data = encode_frame(
                {"jsonrpc": "2.0", "id": cancel_id, "method": "runtime/cancel", "params": {"request": request_id}}
            )
        except FrameRefused:  # pragma: no cover - a fixed small frame
            return
        silent: asyncio.Future[JsonValue] = self._loop.create_future()
        silent.add_done_callback(_consume)
        self._pending[cancel_id] = _Pending("runtime/cancel", silent, internal=True)
        self._write(data)

    # ── lifecycle ─────────────────────────────────────────────────────────────

    async def initialize(self, params: InitializeParams, verified: VerifiedEngine) -> InitializeResult:
        """``engine/initialize``, then the consistency checks the host can make of the answer.

        The digest and versions the engine announces are a **self-declaration**
        (P8): comparing them with the manifest catches a mismatched build, not a
        liar. A mismatch is refused and counted.
        """
        raw = await self.request("engine/initialize", params.to_wire())
        try:
            result = InitializeResult.from_wire_value(raw)
        except WireError:
            self.violation("initialize-shape")
            raise self._state.dead or EngineError("initialize", code="PROTOCOL_VIOLATION") from None
        announced = result.engine
        problems: list[str] = []
        if announced.digest != verified.digest:
            problems.append("its digest")
        if announced.version != verified.manifest.version:
            problems.append("its version")
        if verified.variant == "sea" and announced.node != verified.manifest.node_version:
            problems.append("its Node version")
        if problems:
            self.counters.bump("digest-refused")
            self._process.kill()
            self._die(EngineError("the engine's answer disagrees with its manifest", code="ENGINE_DIGEST_MISMATCH"))
            raise EngineError(
                f"the engine announced {' and '.join(problems)}, which differ from "
                "engine-manifest.json: a build that is not the one the manifest describes",
                code="ENGINE_DIGEST_MISMATCH",
            )
        return result

    async def wait_drained(self, timeout: float) -> bool:
        """Waits until no host request is pending; False on timeout."""
        try:
            await asyncio.wait_for(self._drained.wait(), timeout)
        except TimeoutError:
            return False
        return True

    async def aclose(self, grace: float = 5.0) -> None:
        """Cancels what is in flight, ends the engine's input, and ends the engine.

        Order: cancel in-flight requests and give them ``grace / 2`` to settle;
        fail the rest; close stdin (the engine exits on its end); wait; terminate;
        kill. Idempotent.
        """
        state = self._state
        if not state.closing:
            state.closing = True
            if state.dead is None:
                for request_id, entry in list(self._pending.items()):
                    if not entry.internal and not entry.abandoned:
                        self._abandon_for_close(request_id, entry)
                await self.wait_drained(grace / 2)
            for task in list(self._callbacks.values()):
                task.cancel()
            closed = EngineError("the runtime was closed while this call was in flight", code="ENGINE_EXITED")
            for entry in list(self._pending.values()):
                if not entry.future.done():
                    entry.future.set_exception(EngineError(closed.message, code=closed.code))
            self._pending.clear()
            self._causes.clear()
            self._drained.set()
            self._out.put(None)
            self._process.close_stdin()
        try:
            await asyncio.wait_for(self._exited.wait(), grace)
        except TimeoutError:
            self._process.terminate()
            try:
                await asyncio.wait_for(self._exited.wait(), 2.0)
            except TimeoutError:
                self._process.kill()
                try:
                    await asyncio.wait_for(self._exited.wait(), 5.0)
                except TimeoutError:
                    logger.error("the engine did not exit after being killed")
        self._process.kill()  # whatever it started (a no-op for an exited engine)
        self._process.release()
        for thread in self._threads:
            thread.join(0.5)
        if self._callbacks:
            await asyncio.gather(*self._callbacks.values(), return_exceptions=True)

    def _abandon_for_close(self, request_id: int, entry: _Pending) -> None:
        self._abandon(request_id)
        if not entry.future.done():
            entry.future.set_exception(
                EngineError("the runtime was closed while this call was in flight", code="ENGINE_EXITED")
            )

    def kill(self) -> None:
        """Kills the engine now, from any thread (finalizers, ``atexit``)."""
        self._process.kill()
        self._process.release()
