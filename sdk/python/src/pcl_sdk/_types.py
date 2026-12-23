"""Small public types of the Runtime API that no schema defines."""

from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Literal, TypeAlias

from pcl_sdk._generated_protocol import (
    CheckResult,
    ConfidenceOverride,
    ImageInput,
    ImageMediaType,
    Response,
)


@dataclass(frozen=True, slots=True)
class Image:
    """An image sent with a message. ``data`` is the raw bytes: the SDK encodes it.

    ``media_type`` is one of the engine's ``IMAGE_MEDIA_TYPES``; whether the image
    is acceptable (size, count, the provider's vision) is the engine's to say.
    """

    media_type: ImageMediaType
    data: bytes

    def __repr__(self) -> str:
        return f"Image(media_type={self.media_type!r}, data=<{len(self.data)} bytes>)"

    def to_input(self) -> ImageInput:
        return ImageInput(media_type=self.media_type, data=base64.b64encode(self.data).decode("ascii"))


@dataclass(frozen=True, slots=True)
class StreamPiece:
    """One piece of a streamed answer; the last has ``done=True`` and the ``response``."""

    text: str
    done: bool
    response: Response | None = None


@dataclass(frozen=True, slots=True)
class ProgramText:
    """A program given as text. It reads no file unless a ``root`` is named (P11)."""

    text: str
    display: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ConfidenceConfig:
    """Confidence overrides: per provider (by ``AIProvider.name``) and for all."""

    providers: dict[str, ConfidenceOverride] | None = None
    all: ConfidenceOverride | None = None


@dataclass(frozen=True, slots=True)
class EngineInfo:
    """What is known of an engine: its manifest and, once running, what it announced."""

    version: str
    protocol: str
    node: str
    digest: str
    platform: str
    arch: str
    variant: Literal["sea", "node"]
    release: bool
    commit: str | None
    dirty: bool | None


Diagnostics: TypeAlias = CheckResult
"""What ``pcl_sdk.check`` returns: the diagnostics of a program and the files it imports."""
