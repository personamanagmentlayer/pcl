"""Events and observations: bounded per subscriber, never lost silently (ADR-073 D4 amended I, P13).

``rt.events()`` returns an async iterator. Each iterator owns a bounded queue; when
a subscriber falls behind and its queue is full, **the iterator raises**
``EventsOverflowError`` at its next step and is closed: the gap is announced, never
papered over. By default the iterator yields the engine's **content-free summaries**
(``describeRuntimeEvent``); the raw events carry prompts and answers (E1), and are
reachable only with ``content=True`` on a runtime opened with ``events="content"``.

One style: an iterator. There is no ``rt.on(callback)`` beside it.
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from collections.abc import Callable
from types import TracebackType
from typing import Final, Self

from pcl_sdk._counters import Counters
from pcl_sdk._errors import EventsOverflowError, UsageError
from pcl_sdk._generated_protocol import Event, Observation

logger = logging.getLogger("pcl_sdk")



class _Closed:
    """The end-of-stream marker of a queue."""


_CLOSED: Final = _Closed()


class Subscription:
    """A registered observation sink; ``close()`` unregisters it."""

    def __init__(self, remove: Callable[[], None]) -> None:
        self._remove = remove

    def close(self) -> None:
        self._remove()


class EventStream:
    """The events of one subscription, as an async iterator and an async context manager."""

    def __init__(self, hub: EventHub, content: bool, size: int) -> None:
        self._hub = hub
        self._content = content
        self._queue: asyncio.Queue[Event | _Closed] = asyncio.Queue(maxsize=size)
        self._overflowed = False
        self._finished = False

    def _offer(self, event: Event) -> None:
        if self._finished or self._overflowed:
            return
        if not self._content and event.content is not None:
            event = dataclasses.replace(event, content=None)
        try:
            self._queue.put_nowait(event)
        except asyncio.QueueFull:
            self._overflowed = True
            self._hub._drop(self)
            self._hub.counters.bump("events-overflow")
            logger.warning("an events subscriber overflowed its queue and was closed")

    def _wake(self) -> None:
        # Releases a subscriber waiting on an empty queue (a closed hub or stream).
        try:
            self._queue.put_nowait(_CLOSED)
        except asyncio.QueueFull:
            pass

    def _close(self) -> None:
        self._finished = True
        self._wake()

    def __aiter__(self) -> Self:
        return self

    async def __anext__(self) -> Event:
        if self._overflowed:
            self._overflowed = False
            self._finished = True
            # The gap is announced once, and the subscription ends: what was still queued
            # is dropped with it, so no reader mistakes a torn stream for a whole one.
            while not self._queue.empty():
                self._queue.get_nowait()
            raise EventsOverflowError(
                "events were produced faster than this iterator read them and its queue is full: "
                "events were lost, so the subscription was closed. Read faster, or open the "
                "runtime with a larger events_queue"
            )
        if self._finished and self._queue.empty():
            raise StopAsyncIteration
        item = await self._queue.get()
        if isinstance(item, _Closed):
            raise StopAsyncIteration
        return item

    async def aclose(self) -> None:
        """Ends the subscription."""
        self._hub._drop(self)
        self._close()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        await self.aclose()


class EventHub:
    """Fans the engine's events out to the subscribers of one runtime."""

    def __init__(self, mode: str, queue_size: int, counters: Counters) -> None:
        self.mode = mode
        self.counters = counters
        self._size = queue_size
        self._streams: list[EventStream] = []
        self._observers: list[Callable[[Observation], None]] = []

    def subscribe(self, *, content: bool) -> EventStream:
        if self.mode == "none":
            raise UsageError("this runtime was opened with events='none': it has no events to deliver")
        if content and self.mode != "content":
            raise UsageError(
                "events(content=True) needs a runtime opened with events='content': the engine's "
                "subscription is fixed at engine/initialize (ADR-073 P12), and the raw events carry "
                "prompts and answers, so the default is summaries"
            )
        stream = EventStream(self, content, self._size)
        self._streams.append(stream)
        return stream

    def publish(self, event: Event) -> None:
        for stream in list(self._streams):
            stream._offer(event)

    def _drop(self, stream: EventStream) -> None:
        if stream in self._streams:
            self._streams.remove(stream)

    def observe(self, sink: Callable[[Observation], None]) -> Subscription:
        """Registers an observation sink; the returned subscription removes it."""
        self._observers.append(sink)

        def remove() -> None:
            if sink in self._observers:
                self._observers.remove(sink)

        return Subscription(remove)

    def observation(self, line: Observation) -> None:
        for sink in list(self._observers):
            try:
                sink(line)
            except Exception:  # noqa: BLE001 - a sink must not stop the others or the reader
                logger.error("an observation sink raised; the observation was dropped for it")

    def close(self) -> None:
        for stream in list(self._streams):
            stream._close()
        self._streams.clear()
        self._observers.clear()
