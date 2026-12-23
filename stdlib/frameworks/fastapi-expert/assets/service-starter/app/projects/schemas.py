"""Wire models: what clients may send and what they will receive. Changing these is changing the API (F1)."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Description = Annotated[str, StringConstraints(max_length=2000)]
ProjectStatus = Literal["active", "archived"]


class ProjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")  # unknown fields are rejected, not silently dropped

    name: Name
    description: Description | None = None


class ProjectUpdate(BaseModel):
    """PATCH semantics: absent = unchanged, null = clear (only where the field is nullable)."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    description: Description | None = None
    status: ProjectStatus | None = None

    @model_validator(mode="after")
    def _non_nullable_fields(self) -> ProjectUpdate:
        for field in ("name", "status"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str | None
    status: str = Field(description="Open enum: 'active' or 'archived' today; tolerate new values.")
    version: int = Field(description="Also sent as the ETag; echo it in If-Match to update.")
    created_at: AwareDatetime
    updated_at: AwareDatetime
