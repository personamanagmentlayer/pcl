"""One engine session: resolve, verify, spawn, handshake (ADR-073 D2, P6, P8, P15).

Everything a ``Runtime`` and the ephemeral engines of ``check`` / ``generate`` /
``evaluate`` / ``registry`` share. Nothing here touches the program: loading one
is the caller's.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

from pcl_sdk._callbacks import Invoker, build_handlers
from pcl_sdk._channel import Channel
from pcl_sdk._counters import PROCESS_COUNTERS, Counters
from pcl_sdk._errors import EngineError
from pcl_sdk._generated_protocol import InitializeResult
from pcl_sdk._launch import Engine, VerifiedEngine, engine_environment, resolve
from pcl_sdk._options import Color, Settings, build, check_colors
from pcl_sdk._process import spawn
from pcl_sdk._program import JsonValue
from pcl_sdk._wire import WireError

@dataclass(slots=True)
class Session:
    """A started, initialised engine."""

    channel: Channel
    verified: VerifiedEngine
    announced: InitializeResult
    invoker: Invoker
    counters: Counters

    def decode[T](self, decoder: Callable[[JsonValue], T], raw: JsonValue) -> T:
        """Narrows what the engine answered. A shape the schema refuses is fatal (P1)."""
        try:
            return decoder(raw)
        except WireError:
            self.channel.violation("result-shape")
            raise self.channel.dead or EngineError(
                "the engine answered a shape the protocol refuses", code="PROTOCOL_VIOLATION"
            ) from None

    async def aclose(self, grace: float) -> None:
        try:
            await self.channel.aclose(grace)
        finally:
            self.invoker.shutdown()


async def open_session(
    settings: Settings,
    *,
    color: Color,
    engine: Engine | None,
) -> Session:
    """Starts an engine for ``settings`` and negotiates ``pcl.engine.v1``.

    Refuses, in this order, before any process exists: an extension point of the
    wrong colour, an engine that does not verify. Then spawns it under the grants
    ``settings`` imply and performs ``engine/initialize``; on any failure the
    engine is stopped before the error leaves.
    """
    loop = asyncio.get_running_loop()
    check_colors(settings, color)
    # What the options say is read before any engine is looked for: a duration that is not
    # whole milliseconds is the host's mistake, not a missing engine's.
    env = engine_environment()
    params, grants = build(settings)
    try:
        verified = await asyncio.to_thread(
            resolve, engine, require_hybrid_signatures=bool(settings.require_hybrid_signatures)
        )
    except EngineError as error:
        if error.code == "ENGINE_DIGEST_MISMATCH":
            PROCESS_COUNTERS.bump("digest-refused")
        raise
    process = await asyncio.to_thread(spawn, verified.command(grants), env, verified.cwd)
    invoker = Invoker(color, loop, settings.bridge.max_callbacks_in_flight)
    counters = Counters(PROCESS_COUNTERS)
    channel = Channel(
        process,
        loop=loop,
        handlers=build_handlers(settings, invoker),
        max_callbacks=settings.bridge.max_callbacks_in_flight,
        counters=counters,
    )
    try:
        async with asyncio.timeout(settings.bridge.start_timeout.total_seconds()):
            announced = await channel.initialize(params, verified)
    except TimeoutError:
        await channel.aclose(1.0)
        invoker.shutdown()
        raise EngineError(
            f"the engine did not answer engine/initialize within {settings.bridge.start_timeout.total_seconds():.0f} s "
            "(Bridge.start_timeout)",
            code="ENGINE_START_FAILED",
        ) from None
    except BaseException:
        await channel.aclose(1.0)
        invoker.shutdown()
        raise
    return Session(channel, verified, announced, invoker, counters)
