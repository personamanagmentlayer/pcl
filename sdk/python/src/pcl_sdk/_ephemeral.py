"""The operations that start an engine for one call: ``check``, ``generate``, ``evaluate``, ``registry``.

Each starts an engine under exactly the grants its arguments imply, asks one
question, and stops it. They answer with the engine's own objects: ``pcl_sdk.check``
returns what ``pcl check`` reports (ADR-073 D8, parity pinned by a test), and no
rule of the language is applied here.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Sequence

from pcl_sdk._errors import UsageError
from pcl_sdk._generated_protocol import (
    ArtifactType,
    CheckParams,
    CheckResult,
    EvalParams,
    EvalReport,
    GenerateParams,
    GenerateResult,
    GeneratorTarget,
    Observation,
    RegistryBackend,
    RegistryInfoParams,
    RegistryInfoResult,
    RegistryInstallParams,
    RegistryInstallResult,
    RegistrySearchParams,
    RegistrySearchParamsFieldsItem,
    RegistrySearchResult,
    RegistryInstallParamsEnv,
)
from pcl_sdk._launch import Engine
from pcl_sdk._options import Settings
from pcl_sdk._runtime import program_source
from pcl_sdk._session import open_session
from pcl_sdk._types import Diagnostics
from pcl_sdk._types import ProgramText

_GRACE = 5.0
REGISTRY_NAME = "registry"


async def check(
    program: str | os.PathLike[str] | ProgramText,
    *,
    root: str | os.PathLike[str] | None = None,
    engine: Engine | None = None,
) -> Diagnostics:
    """The diagnostics of a program and the files it imports, as ``pcl check`` reports them.

    Whether the program is acceptable is read in ``result.ok`` (and in each file's
    ``errors``): a program with errors is a **result**, not an exception.
    """
    source, roots = program_source(program, root)
    session = await open_session(Settings(roots=roots), color="async", engine=engine)
    try:
        raw = await session.channel.request("program/check", CheckParams(source=source).to_wire())
        return session.decode(CheckResult.from_wire_value, raw)
    finally:
        await session.aclose(_GRACE)


async def generate(
    program: str | os.PathLike[str] | ProgramText,
    target: GeneratorTarget,
    *,
    root: str | os.PathLike[str] | None = None,
    module: str | None = None,
    engine: Engine | None = None,
) -> str:
    """The program compiled to ``target`` (``pcl gen``). A program that does not check is refused.

    ``module`` is the target ``python``'s, and required by it: the name of the module
    written (``pcl gen -t python -o <module>.py``). The engine refuses it for any
    other target, and refuses ``python`` for a text given without a root.
    """
    source, roots = program_source(program, root)
    session = await open_session(Settings(roots=roots), color="async", engine=engine)
    try:
        raw = await session.channel.request(
            "program/generate", GenerateParams(source=source, target=target, module=module).to_wire()
        )
        return session.decode(GenerateResult.from_wire_value, raw).text
    finally:
        await session.aclose(_GRACE)


async def evaluate(
    suite: str | os.PathLike[str],
    *,
    root: str | os.PathLike[str] | None = None,
    observations: Callable[[Observation], None] | None = None,
    engine: Engine | None = None,
) -> EvalReport:
    """Replays an eval suite offline (``pcl eval``, ADR-067): the same cases, the same report.

    ``suite`` is a suite file under ``root`` (its own directory by default); the cases
    are the file's. ``observations`` receives the ADR-067 observation lines.
    """
    path = os.path.abspath(os.fspath(suite))
    base = os.path.abspath(os.fspath(root)) if root is not None else os.path.dirname(path)
    relative = os.path.relpath(path, base)
    if relative.startswith("..") or os.path.isabs(relative):
        raise UsageError(f"the suite {path!r} is not under root {base!r}")
    session = await open_session(
        Settings(roots=(base,), observations=observations is not None), color="async", engine=engine
    )
    try:
        if observations is not None:
            session.channel.hooks.on_observation = observations
        raw = await session.channel.request(
            "eval/run", EvalParams(root=base, path=relative.replace(os.sep, "/")).to_wire()
        )
        return session.decode(EvalReport.from_wire_value, raw)
    finally:
        await session.aclose(_GRACE)


async def registry_search(
    backend: RegistryBackend,
    query: str,
    *,
    type: ArtifactType | None = None,  # noqa: A002 - the engine's name
    tags: Sequence[str] | None = None,
    author: str | None = None,
    published: bool | None = None,
    limit: int | None = None,
    offset: int | None = None,
    fields: Sequence[RegistrySearchParamsFieldsItem] | None = None,
    include_yanked: bool | None = None,
    engine: Engine | None = None,
) -> RegistrySearchResult:
    """``pcl registry search`` against the registry ``backend`` names (no ambient configuration)."""
    session = await open_session(Settings(registries={REGISTRY_NAME: backend}), color="async", engine=engine)
    try:
        params = RegistrySearchParams(
            registry=REGISTRY_NAME,
            query=query,
            type=type,
            tags=tags,
            author=author,
            published=published,
            limit=limit,
            offset=offset,
            fields=fields,
            include_yanked=include_yanked,
        )
        raw = await session.channel.request("registry/search", params.to_wire())
        return session.decode(RegistrySearchResult.from_wire_value, raw)
    finally:
        await session.aclose(_GRACE)


async def registry_info(
    backend: RegistryBackend,
    artifact: str,
    *,
    version: str | None = None,
    engine: Engine | None = None,
) -> RegistryInfoResult:
    """``pcl registry info``: one artifact, and optionally one of its recorded versions."""
    session = await open_session(Settings(registries={REGISTRY_NAME: backend}), color="async", engine=engine)
    try:
        params = RegistryInfoParams(registry=REGISTRY_NAME, artifact=artifact, version=version)
        raw = await session.channel.request("registry/info", params.to_wire())
        return session.decode(RegistryInfoResult.from_wire_value, raw)
    finally:
        await session.aclose(_GRACE)


async def registry_install(
    backend: RegistryBackend,
    root: str | os.PathLike[str],
    packages: Sequence[str],
    *,
    save: bool | None = None,
    save_dev: bool | None = None,
    production: bool | None = None,
    update: bool | None = None,
    allow_unpublished: bool | None = None,
    env: RegistryInstallParamsEnv | None = None,
    engine: Engine | None = None,
) -> RegistryInstallResult:
    """``pcl install`` under ``root``. The engine writes only under ``root``.

    **Currently refused by the engine** (``registry/install`` is not available in
    engine mode: the install core exits the process on a refusal). The refusal
    reaches the caller as the engine's own ``WorkflowConfigurationError``.
    """
    base = os.path.abspath(os.fspath(root))
    session = await open_session(
        Settings(registries={REGISTRY_NAME: backend}, roots=(base,)), color="async", engine=engine
    )
    try:
        params = RegistryInstallParams(
            root=base,
            registry=REGISTRY_NAME,
            packages=list(packages),
            save=save,
            save_dev=save_dev,
            production=production,
            update=update,
            allow_unpublished=allow_unpublished,
            env=env,
        )
        raw = await session.channel.request("registry/install", params.to_wire())
        return session.decode(RegistryInstallResult.from_wire_value, raw)
    finally:
        await session.aclose(_GRACE)

