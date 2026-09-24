"""Domain errors. Framework-free: the domain names *what* went wrong; app/problems.py says it in HTTP.

Add an error by subclassing DomainError with a stable `code` (clients branch on it; never rename one) and
the `kind` that tells the HTTP layer which status family applies (F7).
"""
from __future__ import annotations

from enum import Enum
from typing import ClassVar


class ErrorKind(str, Enum):
    INVALID = "invalid"
    UNAUTHENTICATED = "unauthenticated"
    FORBIDDEN = "forbidden"
    NOT_FOUND = "not_found"
    CONFLICT = "conflict"
    PRECONDITION_FAILED = "precondition_failed"
    PRECONDITION_REQUIRED = "precondition_required"
    UNAVAILABLE = "unavailable"


class DomainError(Exception):
    kind: ClassVar[ErrorKind] = ErrorKind.INVALID
    code: ClassVar[str] = "invalid_request"
    title: ClassVar[str] = "The request is invalid"

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(detail or self.title)
        self.detail = detail


class InvalidCursor(DomainError):
    code = "invalid_cursor"
    title = "The pagination cursor is malformed or expired"


class Unauthenticated(DomainError):
    kind = ErrorKind.UNAUTHENTICATED
    code = "unauthenticated"
    title = "Authentication is required"


class Forbidden(DomainError):
    kind = ErrorKind.FORBIDDEN
    code = "forbidden"
    title = "You are not allowed to perform this action"


class NotFound(DomainError):
    kind = ErrorKind.NOT_FOUND
    code = "not_found"
    title = "The resource does not exist"


class Conflict(DomainError):
    kind = ErrorKind.CONFLICT
    code = "conflict"
    title = "The request conflicts with the current state"


class VersionMismatch(DomainError):
    kind = ErrorKind.PRECONDITION_FAILED
    code = "version_mismatch"
    title = "The resource changed since you read it"


class VersionRequired(DomainError):
    kind = ErrorKind.PRECONDITION_REQUIRED
    code = "version_required"
    title = "This change requires an If-Match header"


class Unavailable(DomainError):
    kind = ErrorKind.UNAVAILABLE
    code = "unavailable"
    title = "A dependency is unavailable"
