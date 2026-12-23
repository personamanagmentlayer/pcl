"""Decoding and encoding helpers of the generated protocol models.

Decoding here is **type narrowing of what the engine sent**, not validation of
program data: the engine validates every frame it writes against the schema
(ADR-073 P1), and a value the generated model cannot take is a protocol
violation, never something repaired. Program data (``JsonValue`` fields) passes
through untouched; the engine is the only judge of it (ADR-073 D4).

Encoding is the reverse and equally literal: a field is written as it is, an
absent optional field is left out, a :class:`~pcl_sdk._secret.Secret` is
revealed here and nowhere else, and a value that is not JSON (a ``set``, a
``bytes``, a ``datetime``) is refused rather than converted.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import overload
from typing import get_args

from pcl_sdk._program import JsonValue
from pcl_sdk._secret import Secret


class WireError(Exception):
    """A frame or a value is not what the protocol declares.

    The message names the kind of mismatch, never the value received.
    """


class Wire:
    """Marks a generated protocol model: the objects :func:`encode` calls ``to_wire`` on."""

    __slots__ = ()

    def to_wire(self) -> dict[str, JsonValue]:  # pragma: no cover - overridden
        raise NotImplementedError


# ── decoding ──────────────────────────────────────────────────────────────────


def need(w: Mapping[str, JsonValue], key: str) -> JsonValue:
    """The value of a required key."""
    try:
        return w[key]
    except KeyError:
        raise WireError(f"a required key is missing: {key!r}") from None


def closed(w: Mapping[str, JsonValue], keys: tuple[str, ...]) -> None:
    """Refuses an object carrying a key the schema does not declare."""
    for key in w:
        if key not in keys:
            raise WireError(f"an undeclared key is present: {key!r}")


def obj(v: JsonValue) -> Mapping[str, JsonValue]:
    if isinstance(v, dict):
        return v
    raise WireError("an object was expected")


def arr(v: JsonValue) -> list[JsonValue]:
    if isinstance(v, list):
        return v
    raise WireError("an array was expected")


def string(v: JsonValue) -> str:
    if isinstance(v, str):
        return v
    raise WireError("a string was expected")


def integer(v: JsonValue) -> int:
    if isinstance(v, int) and not isinstance(v, bool):
        return v
    raise WireError("an integer was expected")


def number(v: JsonValue) -> float:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v
    raise WireError("a number was expected")


def boolean(v: JsonValue) -> bool:
    if isinstance(v, bool):
        return v
    raise WireError("a boolean was expected")


def null_only(v: JsonValue) -> None:
    if v is None:
        return None
    raise WireError("null was expected")


def json_value(v: JsonValue) -> JsonValue:
    """Program data: passed through, judged by the engine."""
    return v


def json_object(v: JsonValue) -> Mapping[str, JsonValue]:
    return obj(v)


def secret(v: JsonValue) -> Secret:
    return Secret(string(v))


def lit(v: JsonValue, alias: object) -> str | int | bool:
    """``v`` when it is one of the literal's values (same type, ``1`` is not ``True``)."""
    for allowed in get_args(alias):
        if type(v) is type(allowed) and v == allowed:
            assert isinstance(v, (str, int, bool))
            return v
    raise WireError("a value outside the closed vocabulary")


def const_of[T: (str, int, bool)](expected: T) -> Callable[[JsonValue], T]:
    def decode(v: JsonValue) -> T:
        if type(v) is type(expected) and v == expected:
            return expected
        raise WireError("a constant did not match")

    return decode


def opt_of[T](f: Callable[[JsonValue], T]) -> Callable[[JsonValue], T | None]:
    def decode(v: JsonValue) -> T | None:
        return None if v is None else f(v)

    return decode


def array_of[T](f: Callable[[JsonValue], T]) -> Callable[[JsonValue], list[T]]:
    def decode(v: JsonValue) -> list[T]:
        return [f(item) for item in arr(v)]

    return decode


@overload
def map_of[V](value: Callable[[JsonValue], V]) -> Callable[[JsonValue], dict[str, V]]: ...


@overload
def map_of[K, V](
    value: Callable[[JsonValue], V], key: Callable[[JsonValue], K]
) -> Callable[[JsonValue], dict[K, V]]: ...


def map_of[K, V](
    value: Callable[[JsonValue], V], key: Callable[[JsonValue], K] | None = None
) -> Callable[[JsonValue], dict[K, V]] | Callable[[JsonValue], dict[str, V]]:
    if key is None:

        def decode_str(v: JsonValue) -> dict[str, V]:
            return {k: value(item) for k, item in obj(v).items()}

        return decode_str

    def decode_keyed(v: JsonValue) -> dict[K, V]:
        return {key(k): value(item) for k, item in obj(v).items()}

    return decode_keyed


# ── encoding ──────────────────────────────────────────────────────────────────


def encode(value: object) -> JsonValue:
    """The JSON form of a model field; refuses what is not JSON."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Secret):
        return value.wire()
    if isinstance(value, Wire):
        return value.to_wire()
    if isinstance(value, Mapping):
        out: dict[str, JsonValue] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise TypeError("a JSON object has string keys")
            out[key] = encode(item)
        return out
    if isinstance(value, (list, tuple)) or (
        isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray))
    ):
        return [encode(item) for item in value]
    raise TypeError(f"{type(value).__name__} is not JSON")
