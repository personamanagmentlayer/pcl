"""Counters by closed reason (ADR-073 P13, OWASP A09).

A log that triggers nothing protects nothing: every refusal and every failure of
the host/engine boundary moves a counter named by a **closed reason**, and
nothing else (no text, no caller, no payload). Documented thresholds and the
action each calls for:

======================  ==============================================  =========================================
reason                  what happened                                   action
======================  ==============================================  =========================================
``engine-exited``       the engine process ended without being asked    alert on any: the session is lost
``frame-refused``       a line from the engine was not a valid frame    alert on any: the engine was stopped
``digest-refused``      the engine did not match its manifest           alert on any: reinstall with hashes
``late-answer``         an answer arrived for a call already abandoned  investigate above 1 per 1000 calls
``cancelled-answer``    the answer to a call this host cancelled        informational
``events-overflow``     a subscriber could not keep up                  raise ``events_queue`` or read faster
``callback-failed``     an extension point raised                       alert above the extension's own SLO
``callback-timeout``    a callback missed its bridge deadline (engine)  raise the deadline or fix the extension
``shape-refused``       a callback result the schema refused (engine)   fix the extension: it returns a bad shape
``bulkhead-full``       a request or callback refused, no queue (engine) raise the bound or slow the caller
``reentrance-depth``    a re-entrant call beyond the depth bound        fix the recursion in the extension
``protocol-violation``  a frame the engine refused from this host       alert on any: this is an SDK defect
``engine-exiting``      a call the engine abandoned while it stopped    informational at shutdown
======================  ==============================================  =========================================
"""

from __future__ import annotations

import threading
from collections.abc import Mapping
from typing import Final, Literal

type Reason = Literal[
    "engine-exited",
    "frame-refused",
    "digest-refused",
    "late-answer",
    "cancelled-answer",
    "events-overflow",
    "callback-failed",
    "callback-timeout",
    "shape-refused",
    "bulkhead-full",
    "reentrance-depth",
    "protocol-violation",
    "engine-exiting",
]

REASONS: Final[tuple[Reason, ...]] = (
    "engine-exited",
    "frame-refused",
    "digest-refused",
    "late-answer",
    "cancelled-answer",
    "events-overflow",
    "callback-failed",
    "callback-timeout",
    "shape-refused",
    "bulkhead-full",
    "reentrance-depth",
    "protocol-violation",
    "engine-exiting",
)


class Counters:
    """Thread-safe counters over the closed ``Reason`` vocabulary."""

    def __init__(self, parent: Counters | None = None) -> None:
        self._lock = threading.Lock()
        self._counts: dict[Reason, int] = {reason: 0 for reason in REASONS}
        self._parent = parent

    def bump(self, reason: Reason, by: int = 1) -> None:
        with self._lock:
            self._counts[reason] += by
        if self._parent is not None:
            self._parent.bump(reason, by)

    def raise_to(self, reason: Reason, total: int) -> None:
        """Sets a counter the engine keeps itself (its ``log`` carries the running total)."""
        with self._lock:
            previous = self._counts[reason]
            if total <= previous:
                return
            self._counts[reason] = total
        if self._parent is not None:
            self._parent.bump(reason, total - previous)

    def snapshot(self) -> Mapping[Reason, int]:
        with self._lock:
            return dict(self._counts)


#: Every runtime and every launch refusal of this process counts here too.
PROCESS_COUNTERS: Final = Counters()
