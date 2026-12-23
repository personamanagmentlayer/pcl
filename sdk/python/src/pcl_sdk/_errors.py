"""The base of every error the SDK raises (ADR-073 D4 amended H).

Operations *raise*; ``Ok`` / ``Err`` are data of a program, not of this SDK.
:class:`PclError` carries ``code`` and ``message``. The taxonomy subclasses
(``PersonaArgumentError``, ``GateFailedError``…) are generated from the engine's
``WorkflowErrorCode`` in ``_generated_errors``; the classes below are the SDK's
own: the engine process, the use of the API, the remote route.
"""

from __future__ import annotations

from typing import ClassVar


class PclError(Exception):
    """Base of every PCL error: a closed ``code`` and a message the SDK wrote.

    The message never carries the text of an exception raised in a callback, a
    secret, a token, the ``caller`` or the engine's stderr.
    """

    CODE: ClassVar[str] = "PCL_ERROR"

    code: str
    message: str

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = type(self).CODE if code is None else code

    def __reduce__(self) -> tuple[object, tuple[object, ...]]:
        return (_rebuild, (type(self), self.message, self.code))


def _rebuild(cls: type[PclError], message: str, code: str) -> PclError:
    return cls(message, code=code)


class EngineError(PclError):
    """The engine process failed, was refused, or broke the protocol.

    ``code`` is one of the bridge's codes (``ENGINE_EXITED``,
    ``CALLBACK_TIMEOUT``, ``PROTOCOL_VIOLATION``, ``BULKHEAD_FULL``,
    ``INVALID_PARAMS``…) or one of the SDK's own: ``ENGINE_NOT_FOUND``,
    ``ENGINE_DIGEST_MISMATCH``, ``ENGINE_MANIFEST_INVALID``,
    ``ENGINE_START_FAILED``, ``ENGINE_STALLED``, ``ENGINE_NODE_UNSUPPORTED``,
    ``ENGINE_METHOD_ABSENT``.
    """

    CODE: ClassVar[str] = "ENGINE_ERROR"


class UsageError(PclError):
    """The API was used in a way it refuses; the message names the fix."""

    CODE: ClassVar[str] = "USAGE"


class RemoteError(PclError):
    """The remote execution route or the registry API refused or failed.

    ``code`` is a code of the route (``EXECUTE_NOT_FOUND``…) or one of the
    client's own (``TRANSPORT``, ``TLS``, ``REDIRECT_REFUSED``,
    ``RESPONSE_TOO_LARGE``, ``BAD_RESPONSE``). ``status`` is the HTTP status
    when there was a response. Never carries a token.
    """

    CODE: ClassVar[str] = "REMOTE"

    status: int | None

    def __init__(
        self, message: str, *, code: str | None = None, status: int | None = None
    ) -> None:
        super().__init__(message, code=code)
        self.status = status

    def __reduce__(self) -> tuple[object, tuple[object, ...]]:
        return (_rebuild_remote, (type(self), self.message, self.code, self.status))


def _rebuild_remote(
    cls: type[RemoteError], message: str, code: str, status: int | None
) -> RemoteError:
    return cls(message, code=code, status=status)


class EventsOverflowError(PclError):
    """A subscriber did not read its events fast enough: the queue overflowed.

    Raised in the iterator of ``Runtime.events()``; events are never dropped
    silently. Read faster, or open the runtime with a larger ``events_queue``.
    """

    CODE: ClassVar[str] = "EVENTS_OVERFLOW"
