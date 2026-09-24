# Pydantic v2 at the boundary

Read this when modelling request and response bodies, parameters, settings, or when a validation or
serialization behaviour surprises you. FastAPI ≥ 0.128 supports Pydantic v2 only (FA-U02 flags
`pydantic.v1`); the migration table lives in `upgrade.md`.

## 1. Model families: one resource, several shapes (F2, F13)

A resource is not one class. Each direction and each operation has its own contract:

```python
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]

class ProjectCreate(BaseModel):          # what a client may send to create
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: str | None = None

class ProjectUpdate(BaseModel):          # PATCH: every field optional, absent != null
    model_config = ConfigDict(extra="forbid")
    name: Name | None = None
    description: str | None = None

    @model_validator(mode="after")
    def _name_not_null(self) -> "ProjectUpdate":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("name cannot be null")
        return self

class ProjectRead(BaseModel):            # what the server returns
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    description: str | None
    created_at: AwareDatetime
```

- **`extra="forbid"` on inputs.** Unknown fields are rejected with a 422 instead of silently dropped. This
  closes mass assignment (a client sending `owner_id` or `is_admin`) and surfaces client typos.
- **Responses tolerate nothing extra because they are built by you** — `from_attributes=True` reads only
  the declared fields from the ORM object, which is why storage columns never leak.
- **PATCH**: `payload.model_dump(exclude_unset=True)` yields only the fields the client sent. Decide per
  field whether explicit `null` means "clear" (nullable fields) or is invalid (required fields), and
  enforce it with `model_fields_set` as above.
- Never reuse `Create` as `Read` "because the fields are the same today" — the day they differ, the change
  breaks one direction silently.

## 2. Configuration that matters

```python
model_config = ConfigDict(
    extra="forbid",            # inputs: reject unknown fields
    from_attributes=True,      # outputs built from ORM objects (was orm_mode)
    str_strip_whitespace=True, # normalise strings (or per field with StringConstraints)
    frozen=True,               # immutable value objects (hashable)
    populate_by_name=True,     # accept field name and alias (v2.11+: validate_by_name / validate_by_alias)
    alias_generator=to_camel,  # camelCase on the wire, snake_case in Python
    ser_json_timedelta="iso8601",
)
```

**camelCase APIs**: `alias_generator=to_camel` (from `pydantic.alias_generators`) plus
`populate_by_name=True`. FastAPI serializes responses **by alias** by default (`response_model_by_alias`),
so the wire is camelCase and your Python stays snake_case. Put it on a shared base class:

```python
class WireModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")
```

**Strict mode**: `ConfigDict(strict=True)` (or `Field(strict=True)`) disables coercion — `"1"` is no longer
an `int`. JSON input already has real types, so strict mode mostly matters for query/path/header values,
which arrive as strings: do not enable it globally on parameter models.

## 3. Constraints as reusable types

Define a constraint once and reuse it across models, parameters and settings:

```python
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{3,63}$")]
PageSize = Annotated[int, Field(ge=1, le=100)]
Money = Annotated[Decimal, Field(max_digits=18, decimal_places=2)]
CurrencyCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
```

For FastAPI parameters, the same idea with `Query`/`Path`/`Header`:

```python
Limit = Annotated[int, Query(ge=1, le=100, description="Page size")]

@router.get("")
async def list_items(limit: Limit = 20) -> Page[ItemRead]: ...
```

Declaring `le=` is what puts `maximum` in the OpenAPI schema and what enforces it (FA-C04, FA-X09).

## 4. Validators

```python
class Booking(BaseModel):
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    email: EmailStr

    @field_validator("email")
    @classmethod
    def lower(cls, v: str) -> str:
        return v.lower()

    @model_validator(mode="after")
    def order(self) -> "Booking":
        if self.ends_at <= self.starts_at:
            raise ValueError("ends_at must be after starts_at")
        return self
```

- `mode="after"` (default) runs on typed values; `mode="before"` sees raw input (use to coerce legacy
  shapes); `mode="wrap"` controls whether inner validation runs.
- Raise `ValueError` (or `PydanticCustomError` for a custom `type`): FastAPI turns it into a 422 with
  `loc`/`msg`/`type`. Never raise `HTTPException` from a validator.
- Validators must be pure and fast: no database or network calls. Uniqueness is a database constraint
  mapped to a 409 in the service (see `data-sqlalchemy.md`), not a validator that races.

## 5. Unions, discriminators, enums

```python
class Card(BaseModel):
    kind: Literal["card"]
    last4: str

class Transfer(BaseModel):
    kind: Literal["transfer"]
    iban: str

PaymentMethod = Annotated[Card | Transfer, Field(discriminator="kind")]
```

A **discriminated union** validates in one pass, produces precise errors ("expected card or transfer") and
a clean `oneOf` + `discriminator` in OpenAPI. An undiscriminated union tries each member in turn and
reports every failure.

**Enums on output are open.** A `Literal[...]` or `Enum` in a _response_ schema makes adding a value a
breaking change for strict clients. Validate inputs against the closed set; type the output as `str` with
a description listing the current values (the starter's `ProjectRead.status`), or version the enum.

## 6. Canonical scalars (F12)

| Concept    | Type                                             | Why                                                                          |
| ---------- | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| Instant    | `AwareDatetime`                                  | rejects naive datetimes; serialized as RFC 3339 with offset (`...Z` for UTC) |
| Local date | `date`                                           | birthdays, business dates — no timezone to lose                              |
| Money      | `Decimal` (+ ISO 4217 code) or `int` minor units | floats cannot represent 0.10 (FA-P02)                                        |
| Identifier | `str` (UUID or opaque)                           | never expose sequential integers                                             |
| Duration   | `timedelta` with `ser_json_timedelta="iso8601"`  | `PT1H30M`, not seconds-as-float                                              |

`Decimal` serializes to a JSON **string** by default in Pydantic v2 — which is what you want for money
(no precision loss in JavaScript clients). Document it.

Produce "now" with `datetime.now(timezone.utc)`, never `datetime.utcnow()` (naive, deprecated in 3.12,
FA-P01).

## 7. Serialization and performance

- **Declare the return type** (or `response_model`). Since FastAPI 0.130, a declared Pydantic return
  type is serialized to JSON by Pydantic in Rust — substantially faster than the old path — and filtered
  to the declared fields. Returning a `dict` with no declared type goes through `jsonable_encoder`
  (slow, unvalidated, undocumented: FA-C01).
- `ORJSONResponse` / `UJSONResponse` are deprecated since 0.131 (FA-U05): the declared-type path is
  faster than both.
- `model_dump(mode="json")` produces JSON-compatible Python (datetimes as strings); `model_dump()`
  keeps Python objects. `model_dump_json()` goes straight to a JSON string.
- `TypeAdapter(list[ItemRead])` validates or serializes non-model types; create it once at module level,
  not per request. Prefer `Annotated[list[Item], ...]` over `RootModel` for top-level lists — the FastAPI
  maintainers recommend avoiding `RootModel`.
- Response filtering: `response_model_exclude_none=True` / `response_model_exclude_unset=True` on the
  decorator change what clients see — use them deliberately and consistently, because clients will
  depend on absent-vs-null.

## 8. Parameter models (FastAPI ≥ 0.115)

Group query, header or cookie parameters in a model — and forbid unknown ones:

```python
class Filters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["active", "archived"] | None = None
    q: Annotated[str | None, Field(max_length=100)] = None
    limit: Annotated[int, Field(ge=1, le=100)] = 20

@router.get("")
async def list_projects(filters: Annotated[Filters, Query()]) -> Page[ProjectRead]: ...
```

`extra="forbid"` on a query model makes `?stauts=active` a 422 instead of a silently ignored typo.

## 9. Generic envelopes

```python
T = TypeVar("T")

class Page(BaseModel, Generic[T]):
    items: list[T]
    next_cursor: str | None = None

@router.get("")
async def list_projects(principal: PrincipalDep, limit: Limit = 20) -> Page[ProjectRead]: ...
```

OpenAPI names the concrete schema `Page_ProjectRead_`. Use `Generic[T]` with a `TypeVar` rather than
PEP 695 syntax (`class Page[T]`) while you support Python 3.10/3.11.

## 10. Errors you will meet

| Symptom                                       | Cause                                                          | Fix                                                                 |
| --------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------- | ------------ |
| `PydanticUserError: ... is not fully defined` | forward reference to a class defined later / in another module | define before use or call `Model.model_rebuild()` after both exist  |
| `from_attributes` model misses a relationship | lazy relationship not loaded under async                       | eager-load in the query (`selectinload`) — see `data-sqlalchemy.md` |
| 422 on a field you did not send               | a required field without default                               | give it a default or make it `X                                     | None = None` |
| `Field(example=...)` warning                  | v1-era argument                                                | `examples=[...]` (FA-U01)                                           |
| float precision in responses                  | money typed as `float`                                         | `Decimal` (FA-P02)                                                  |

## Review questions

1. Is any storage model used as a request or response schema?
2. Do input models forbid unknown fields, and does PATCH distinguish absent from null?
3. Would adding an enum value break a strict client?
4. Are all instants timezone-aware, and all amounts decimal?
5. Does every page-size parameter declare a maximum?
6. Does any validator perform I/O?
