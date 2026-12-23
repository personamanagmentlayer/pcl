"""What the engine is allowed to touch: Node's permission model, granted exactly (P15).

The engine runs under ``--permission`` (the SEA is built with it; the Node
variant is started with it). Everything below is a grant the **host named**:

- **reads**: the program roots (a tree each) and the roots of stores and of
  the eval suite — nothing above them. The engine's search for a project, and
  for a repository's ``.git``, stops at the root the host named (ADR-073 E2),
  so no ancestor of a root, and no marker in one, is granted or examined;
- **writes**: the audit directory, the checkpoint and memory directories, and the
  files of a ``json-file`` or ``sqlite`` registry the host configured;
- **network**: only when the host registered a shipped provider (or a registry
  that needs it), and only on a Node that has ``--allow-net`` (25+);
- **child processes, workers, addons, WASI, inspector: never.** The engine has
  no consumer for them; an opt-in would be declared and inert.

Measured on 2026-12-20, Node v26.8.1, Windows 11 x64: with this set,
``program/load`` of a path under a root and of a text, ``program/check``, and
``eval/run`` succeed under ``--permission`` (the whole SDK suite runs with it).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

from pcl_sdk._errors import UsageError


@dataclass(frozen=True, slots=True)
class FsGrants:
    """The filesystem and network grants of one engine session."""

    read: tuple[str, ...] = ()
    write: tuple[str, ...] = ()
    net: bool = False


def node_path(path: str) -> str:
    """A path as Node's permission flags want it: absolute, ``/`` separators.

    Raises :class:`UsageError` for a path that cannot be quoted safely.
    """
    if not os.path.isabs(path):
        raise UsageError(
            f"{path!r} is not absolute: the engine never resolves a path against a working directory"
        )
    if any(ord(c) < 0x20 or c in '"*' for c in path):
        raise UsageError(
            "a path granted to the engine may not contain control characters, quotes or '*'"
        )
    return path.replace("\\", "/")


def _variants(path: str) -> list[str]:
    """The path as given and, when different, its real path: both name the same tree."""
    out = [os.path.abspath(path)]
    real = os.path.realpath(path)
    if real not in out:
        out.append(real)
    return out


@dataclass(slots=True)
class GrantBuilder:
    """Accumulates what a session needs; ``build`` is deterministic."""

    _read: set[str] = field(default_factory=set)
    _write: set[str] = field(default_factory=set)
    net: bool = False

    def root(self, path: str) -> None:
        """A directory the engine reads as a project root: its tree, nothing above it."""
        for variant in _variants(path):
            self._read.add(node_path(variant))

    def read_file(self, path: str) -> None:
        for variant in _variants(path):
            self._read.add(node_path(variant))

    def read_write_tree(self, path: str) -> None:
        """A directory the engine reads and writes (audit, checkpoints, memory).

        It is **created here**, by the host, with the owner as its only user: Node treats a
        granted path that does not exist at launch as a *file*, so the grant of a directory
        the engine would create later covers nothing inside it (measured on Node v26.8.1,
        2026-12-20). A directory the host named is the host's to make.
        """
        os.makedirs(os.path.abspath(path), mode=0o700, exist_ok=True)
        for variant in _variants(path):
            self._read.add(node_path(variant))
            self._write.add(node_path(variant))

    def read_write_prefix(self, path: str) -> None:
        """A file and its siblings sharing the prefix (a registry file and its temp/lock files)."""
        for variant in _variants(path):
            granted = node_path(variant) + "*"
            self._read.add(granted)
            self._write.add(granted)

    def build(self) -> FsGrants:
        return FsGrants(
            read=tuple(sorted(self._read)),
            write=tuple(sorted(self._write)),
            net=self.net,
        )


def flags(grants: FsGrants, *, quoted: bool, allow_net: bool) -> list[str]:
    """The ``--allow-*`` flags of ``grants``.

    ``quoted`` is for the SEA, whose single ``--node-options=`` string is split by
    Node and so needs each path in double quotes; the Node variant takes one argv
    entry per flag and needs none.
    """

    def one(name: str, path: str) -> str:
        return f'--{name}="{path}"' if quoted else f"--{name}={path}"

    out = [one("allow-fs-read", path) for path in grants.read]
    out += [one("allow-fs-write", path) for path in grants.write]
    if grants.net and allow_net:
        out.append("--allow-net")
    return out

