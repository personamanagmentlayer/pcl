"""``Secret``: a value that shows nothing (ADR-073 P6, D4 amended F).

Every key the SDK is given (a provider's API key, the memory and checkpoint
keys, the audit subject salt, a registry password, a remote token) is wrapped
in a :class:`Secret`. Its ``repr``, ``str`` and ``format`` show nothing of the
value; it cannot be pickled or hashed; it compares only with another
``Secret``. The value leaves the object in one place, :meth:`Secret.wire`,
which the SDK calls when it writes the ``engine/initialize`` frame or an HTTP
header and nowhere else.
"""

from __future__ import annotations

import base64
import hmac
from typing import Never

_HIDDEN = "Secret(<hidden>)"


class Secret:
    """A secret string or secret bytes, opaque to ``repr``, logs and pickles.

    A ``str`` is sent as written (an API key). ``bytes`` is key material and is
    sent base64-encoded (a 32-byte memory key, an audit subject salt), which is
    what the protocol's ``x-pcl-secret`` base64 fields carry.
    """

    __slots__ = ("_value",)

    _value: str | bytes

    def __init__(self, value: str | bytes) -> None:
        if not isinstance(value, (str, bytes)):
            raise TypeError("a Secret wraps a str or bytes")
        object.__setattr__(self, "_value", value)

    def wire(self) -> str:
        """The text the protocol or an HTTP header carries: a ``str`` as is, ``bytes`` as base64.

        The one place the value leaves the object, called where a frame or a header is written.
        """
        value = self._value
        if isinstance(value, bytes):
            return base64.b64encode(value).decode("ascii")
        return value

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("a Secret is immutable")

    def __repr__(self) -> str:
        return _HIDDEN

    def __str__(self) -> str:
        return _HIDDEN

    def __format__(self, format_spec: str) -> str:
        return _HIDDEN

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Secret):
            return NotImplemented
        mine = self._value if isinstance(self._value, bytes) else self._value.encode()
        theirs = other._value if isinstance(other._value, bytes) else other._value.encode()
        return hmac.compare_digest(mine, theirs)

    __hash__ = None  # type: ignore[assignment]

    def __bool__(self) -> bool:
        return len(self._value) > 0

    def __reduce__(self) -> Never:
        raise TypeError("a Secret cannot be pickled or copied through pickle")

    def __getstate__(self) -> Never:
        raise TypeError("a Secret has no state to expose")

    def __copy__(self) -> Secret:
        return Secret(self._value)

    def __deepcopy__(self, memo: dict[int, object]) -> Secret:
        return Secret(self._value)
