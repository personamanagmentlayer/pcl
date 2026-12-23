#!/usr/bin/env python3
"""git_expert - coordinates several agents working on one Git repository.

Standard library only. Python >= 3.9, git >= 2.31 (2.38+ recommended).

Principle: the shared state (tasks, claims, landing slot) is a JSON document
stored in the ref `refs/git-expert/state`. Every change creates a commit, then
moves the ref by compare-and-swap. No daemon and no lock file of our own: a
killed process never leaves a half-written state behind.

Every command returns a dict; only `main` writes to the output.
"""
from __future__ import annotations

import argparse
import contextlib
import functools
import hashlib
import json
import os
import random
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

VERSION = "1.1.1"
REF = "refs/git-expert/state"
CONFIG = ".git-expert.json"
IDENTITY = "git-expert.json"  # in the worktree's private gitdir

OK, ERROR, USAGE, WAIT, DONE, SCOPE, CONFLICT, GATE, APPROVAL, FENCED, BLOCKED_TARGET, STALLED = range(12)

DEFAULTS = {
    "version": 1,
    "target": "main",
    "remote": None,
    "land": "direct",
    "worktrees": ".worktrees",
    "branch_prefix": "agent/",
    "lease_minutes": 60,
    "max_failures": 3,
    "setup": [],
    "gates": [],
    "allow_no_gates": False,
    "gate_timeout": 1800,
    "protected": [CONFIG, ".github/workflows/**"],
    "deny": ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/id_rsa", "**/id_ed25519"],
    "max_file_mb": 10,
    "port_base": 4100,
    "carry_local_edits": True,
}
NAME_RE = re.compile(r"^[\w.@-]{1,60}$")
ID_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$")


class Fail(Exception):
    """Expected failure: exit code, message, next action, data."""

    def __init__(self, code, message, next=None, **data):
        super().__init__(message)
        self.code, self.message, self.next, self.data = code, message, next, data


# --------------------------------------------------------------------- git --

_SCRUB = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
          "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE")


def clean_env(extra=None):
    env = {k: v for k, v in os.environ.items() if k not in _SCRUB}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_EDITOR="true", GIT_MERGE_AUTOEDIT="no")
    env.update(extra or {})
    return env


def git(*args, cwd=None, check=True, stdin=None, env=None):
    p = subprocess.run(["git", *map(str, args)], cwd=str(cwd) if cwd else None,
                       input=stdin.encode("utf-8", "surrogateescape") if stdin is not None else None,
                       stdin=subprocess.DEVNULL if stdin is None else None,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       env=clean_env({"LC_ALL": "C", **(env or {})}))
    out = p.stdout.decode("utf-8", "surrogateescape")
    err = p.stderr.decode("utf-8", "replace").strip()
    if check and p.returncode:
        raise Fail(ERROR, f"git {' '.join(map(str, args[:3]))} failed: {err or out.strip()}")
    return Result(p.returncode, out, err)


class Result:
    def __init__(self, code, out, err):
        self.code, self.out, self.err = code, out, err
        self.ok = code == 0
        self.line = out.strip()

    def z(self):
        return [x for x in self.out.split("\0") if x]


@functools.lru_cache(maxsize=None)
def git_version():
    m = re.search(r"(\d+)\.(\d+)", git("--version").out)
    return (int(m[1]), int(m[2]))


# ------------------------------------------------------------------ globs --

def norm_scope(patterns):
    """Normalises. Only `*`, `?` and `**`; square brackets are literal ([id] routes)."""
    out = []
    for raw in patterns:
        p = str(raw).strip().replace("\\", "/")
        while p.startswith("./"):
            p = p[2:]
        if p in ("", "."):
            p = "**"
        if p.startswith("/") or re.match(r"^[A-Za-z]:", p) or ".." in p.split("/"):
            raise Fail(USAGE, f"invalid scope '{raw}': use a path relative to the root, without '..'")
        if "{" in p:
            raise Fail(USAGE, f"scope '{raw}': braces are not supported, write two patterns")
        if p.endswith("/"):
            p += "**"
        if p not in out:
            out.append(p)
    return out


def _seg_overlap(a, b):
    @functools.lru_cache(maxsize=None)
    def rec(i, j):
        if i == len(a) and j == len(b):
            return True
        if i < len(a) and a[i] == "*":
            return rec(i + 1, j) or (j < len(b) and rec(i, j + 1))
        if j < len(b) and b[j] == "*":
            return rec(i, j + 1) or (i < len(a) and rec(i + 1, j))
        if i == len(a) or j == len(b):
            return False
        return (a[i] == b[j] or "?" in (a[i], b[j])) and rec(i + 1, j + 1)
    return rec(0, 0)


@functools.lru_cache(maxsize=65536)
def globs_overlap(a, b, fold=True):
    """Is there a path that both patterns cover? Exact, without reading the disk."""
    if fold:  # Windows and macOS ignore case: be careful everywhere
        a, b = a.casefold(), b.casefold()
    A, B = a.split("/"), b.split("/")
    # a named pattern also covers everything inside it if it turns out to be a folder
    if A[-1] != "**":
        A = A + ["**"]
    if B[-1] != "**":
        B = B + ["**"]

    @functools.lru_cache(maxsize=None)
    def rec(i, j):
        if i == len(A) and j == len(B):
            return True
        if i < len(A) and A[i] == "**":
            return rec(i + 1, j) or (j < len(B) and rec(i, j + 1))
        if j < len(B) and B[j] == "**":
            return rec(i, j + 1) or (i < len(A) and rec(i + 1, j))
        if i == len(A) or j == len(B):
            return False
        return _seg_overlap(A[i], B[j]) and rec(i + 1, j + 1)
    return rec(0, 0)


def scopes_overlap(xs, ys):
    return list(dict.fromkeys(x if x == y else f"{x} / {y}" for x in xs for y in ys if globs_overlap(x, y)))


def path_matches(path, pattern):
    """`path` is a real name: any `*` in it is not a wildcard."""
    P = pattern.split("/")
    if P[-1] != "**":
        P = P + ["**"]
    rx = ""
    for k, seg in enumerate(P):
        if seg == "**":
            rx += "(?:/[^/]+)*"
        else:
            rx += "/" + "".join("[^/]*" if c == "*" else "[^/]" if c == "?" else re.escape(c) for c in seg)
    return re.fullmatch(rx, "/" + path, re.S) is not None


def in_scope(path, patterns):
    return any(path_matches(path, p) for p in patterns)


# ------------------------------------------------------------------ repository --

class Repo:
    def __init__(self, start="."):
        start = Path(start).resolve()
        r = git("rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir", cwd=start, check=False)
        if not r.ok:
            raise Fail(USAGE, f"not a Git repository (or git < 2.31): {start}", next="git init, then a first commit")
        common, gitdir = r.out.splitlines()[:2]
        self.common, self.gitdir = Path(common), Path(gitdir)
        top = git("rev-parse", "--show-toplevel", cwd=start, check=False)
        self.here = Path(top.line) if top.ok and top.line else None
        self.main = Path(self.worktrees()[0]["path"])
        self.target = self.local("target") or "main"
        self.remote = self.local("remote") or None
        self._cfg = None
        self.session = None  # set by main
        self.carried = []

    # -- settings
    def local(self, key):
        return git("config", "--local", "--get", f"git-expert.{key}", cwd=self.common, check=False).line

    @property
    def target_ref(self):
        return f"refs/remotes/{self.remote}/{self.target}" if self.remote else f"refs/heads/{self.target}"

    @property
    def cfg(self):
        """Read from the target branch: an agent cannot loosen its own gates."""
        if self._cfg is None:
            r = git("show", f"{self.target_ref}:{CONFIG}", cwd=self.common, check=False)
            if not r.ok:
                raise Fail(USAGE, f"{CONFIG} is missing from {self.target_ref}",
                           next="init --commit" + (f", then git push {self.remote} {self.target}" if self.remote else ""))
            self._cfg = parse_config(r.out)
        return self._cfg

    @property
    def wt_root(self):
        p = Path(self.cfg["worktrees"]).expanduser()
        return p if p.is_absolute() else (self.main / p)

    @property
    def private(self):
        d = self.common / "git-expert"
        d.mkdir(exist_ok=True)
        return d

    def worktrees(self):
        out, cur = [], {}
        for line in git("worktree", "list", "--porcelain", cwd=self.common).out.splitlines() + [""]:
            if not line:
                if cur:
                    out.append(cur)
                cur = {}
            else:
                k, _, v = line.partition(" ")
                cur["path" if k == "worktree" else k] = v or True
        return out

    def rev(self, name):
        r = git("rev-parse", "-q", "--verify", f"{name}^{{commit}}", cwd=self.common, check=False)
        return r.line if r.ok else None

    def is_ancestor(self, a, b):
        return git("merge-base", "--is-ancestor", a, b, cwd=self.common, check=False).ok

    def fetch_target(self):
        if self.remote:
            spec = f"+refs/heads/{self.target}:{self.target_ref}"
            retry(lambda: git("fetch", "-q", "--no-tags", self.remote, spec, cwd=self.common, check=False), "fetch")
            self._cfg = None
        sha = self.rev(self.target_ref)
        if not sha:
            raise Fail(USAGE, f"target branch not found: {self.target_ref}")
        return sha

    def ident(self, name="git-expert"):
        """Fallback identity, only when the user has not configured one."""
        if git("var", "GIT_COMMITTER_IDENT", cwd=self.common, check=False).ok and \
                git("config", "user.email", cwd=self.common, check=False).line:
            return {}
        return {f"GIT_{w}_{k}": v for w in ("AUTHOR", "COMMITTER")
                for k, v in (("NAME", name), ("EMAIL", f"{name}@localhost"))}

    # -- shared state
    def read_state(self):
        if self.remote:
            r = retry(lambda: git("ls-remote", self.remote, REF, cwd=self.common, check=False), "ls-remote")
            sha = r.line.split("\t")[0] if r.line else ""
            if sha and not git("cat-file", "-e", sha, cwd=self.common, check=False).ok:
                tmp = f"refs/git-expert/tmp/{uuid.uuid4().hex}"
                got = git("fetch", "-q", "--no-tags", self.remote, f"+{REF}:{tmp}", cwd=self.common, check=False)
                sha = (self.rev(tmp) or "") if got.ok else ""
                git("update-ref", "-d", tmp, cwd=self.common, check=False)
                if not sha:
                    raise Fail(ERROR, f"shared state is unreadable on {self.remote}: {got.err}")
        else:
            sha = self.rev(REF) or ""
        if not sha:
            return "", upgrade({"v": 1, "goal": "", "seq": 0, "tasks": {}, "landing": None})
        state = json.loads(git("show", f"{sha}:state.json", cwd=self.common).out)
        if state.get("v") != 1:
            raise Fail(ERROR, f"state is at version {state.get('v')}: update the skill")
        return sha, upgrade(state)

    def transact(self, fn, message):
        """Reads, applies fn, publishes if nobody wrote in the meantime; otherwise starts again.

        fn must have no outside effect: it may be replayed.
        """
        same, last = 0, None
        for attempt in range(400):
            old, state = self.read_state()
            before = json.dumps(state, sort_keys=True)
            result = fn(state)
            if json.dumps(state, sort_keys=True) == before:
                return result
            state["seq"] = state.get("seq", 0) + 1
            body = json.dumps(state, indent=1, sort_keys=True, ensure_ascii=False)
            blob = git("hash-object", "-w", "--stdin", cwd=self.common, stdin=body).line
            tree = git("mktree", cwd=self.common, stdin=f"100644 blob {blob}\tstate.json\n").line
            new = git("commit-tree", tree, *(["-p", old] if old else []), "-m", message,
                      cwd=self.common, env=self.ident()).line
            if self.remote:
                r = git("push", "-q", "--no-verify", f"--force-with-lease={REF}:{old}", self.remote,
                        f"{new}:{REF}", cwd=self.common, check=False)
            else:
                r = git("update-ref", REF, new, old, cwd=self.common, check=False)
            if r.ok:
                return result
            same, last = (same + 1 if last == old else 0), old
            if same >= 40:
                raise Fail(ERROR, f"cannot write the shared state: {r.err}", next="doctor")
            time.sleep(random.uniform(0.005, min(0.02 * (attempt + 1), 0.5)))
        raise Fail(ERROR, "too much contention on the shared state", next="try again")


def upgrade(state):
    """Completes a state written by an earlier version."""
    state.setdefault("sessions", {})
    state.setdefault("messages", [])
    for t in state["tasks"].values():
        for k, v in (("session", None), ("after", []), ("saves", {}), ("last", None)):
            t.setdefault(k, v)
        if t["claim"]:
            t["claim"].setdefault("session", None)
            t["claim"].setdefault("seen", t["claim"]["since"])
    return state


def retry(fn, what, n=8):
    r = None
    for k in range(n):
        r = fn()
        if r.ok:
            return r
        time.sleep(random.uniform(0.02, 0.1) * (k + 1))
    raise Fail(ERROR, f"{what} failed: {r.err}")


def parse_config(text):
    try:
        data = json.loads(text)
    except ValueError as e:
        raise Fail(USAGE, f"{CONFIG} is unreadable: {e}")
    unknown = set(data) - set(DEFAULTS)
    if unknown:
        raise Fail(USAGE, f"{CONFIG}: unknown keys {sorted(unknown)}")
    cfg = {**DEFAULTS, **data}
    if cfg["land"] not in ("direct", "pr"):
        raise Fail(USAGE, f"{CONFIG}: land must be 'direct' or 'pr'")
    if cfg["land"] == "pr" and not cfg["remote"]:
        raise Fail(USAGE, f"{CONFIG}: land 'pr' requires a remote")
    for key in ("setup", "gates"):
        cfg[key] = [norm_cmd(c, i, key) for i, c in enumerate(cfg[key])]
    for key in ("protected", "deny"):
        cfg[key] = norm_scope(cfg[key])
    return cfg


def norm_cmd(c, i, kind):
    if isinstance(c, str):
        c = {"run": c}
    if not isinstance(c, dict) or not c.get("run") or set(c) - {"name", "run", "timeout"}:
        raise Fail(USAGE, f"{kind}[{i}]: expected a command, or an object with name / run / timeout")
    return {"name": c.get("name") or c["run"], "run": c["run"], "timeout": c.get("timeout")}


# --------------------------------------------------------- rules on the state --

def now():
    return int(time.time())


def alive(t):
    return t["status"] == "active" and t["claim"]["until"] > now()


def held_by(t):
    """Who holds the task, how long they have been silent, and when the claim lapses."""
    c = t["claim"] or {}
    return {"task": t["id"], "agent": c.get("agent"), "session": c.get("session"),
            "silent_min": (now() - c["seen"]) // 60 if c else None,
            "expires_in_min": max(0, (c["until"] - now()) // 60) if c and t["status"] == "active" else None}


def holds_scope(t):
    return alive(t) or t["status"] == "review"


def collisions(state, tid, scope):
    out = []
    for oid, o in state["tasks"].items():
        if oid != tid and holds_scope(o):
            hit = scopes_overlap(scope, o["scope"])
            if hit:
                out.append({**held_by(o), "status": o["status"], "overlap": hit[:5]})
    return out


def missing_deps(state, t):
    return [d for d in t["deps"] if state["tasks"][d]["status"] != "landed"]


def claimable(state, tid):
    t = state["tasks"][tid]
    if t["status"] == "todo" or (t["status"] == "active" and not alive(t)):
        return not missing_deps(state, t) and not collisions(state, tid, t["scope"])
    return False


def weight(state):
    """How many tasks wait on each one, directly or not: the biggest blocker goes first."""
    kids = {i: [] for i in state["tasks"]}
    for i, t in state["tasks"].items():
        for d in t["deps"]:
            kids[d].append(i)

    def reach(i, seen):
        for k in kids[i]:
            if k not in seen:
                seen.add(k)
                reach(k, seen)
        return seen
    return {i: len(reach(i, set())) for i in kids}


def mine(state, sid, anyone=False):
    """The tasks a session may take: its own and the common ones, or all of them."""
    return [i for i, t in state["tasks"].items() if not sid or anyone or t["session"] in (sid, None)]


def pick(state, sid=None, anyone=False):
    w = weight(state)
    ids = [i for i in mine(state, sid, anyone) if claimable(state, i)]
    return min(ids, key=lambda i: (bool(sid) and state["tasks"][i]["session"] != sid, -state["tasks"][i]["priority"],
                                   -w[i], state["tasks"][i]["order"]), default=None)


def idle_reason(state, sid=None, anyone=False):
    """Why nothing can be claimed: finished, worth waiting for, or stuck without help."""
    ids = mine(state, sid, anyone)
    ts = [state["tasks"][i] for i in ids]
    help_ = pick(state) if sid and not anyone else None
    extra = {"other_sessions_need_help": state["tasks"][help_]["session"]} if help_ else {}
    if not ts:
        return Fail(USAGE, "no task in the plan" + (f" for session {sid}" if sid else ""),
                    next="plan FICHIER.json", **extra)
    if all(t["status"] == "landed" for t in ts):
        return Fail(DONE, "all tasks have landed" + (f" for session {sid}" if sid else ""),
                    next="stop the loop: gc, then session end, then your report" + ("; or claim --next --any to help the other session, if the human wants it"
                                                        if help_ else ""), **extra)
    busy = [held_by(t) for t in state["tasks"].values() if alive(t)]
    ours = not sid or any(b["session"] == sid for b in busy)
    if busy:
        return Fail(WAIT, "nothing to claim right now: other agents are working", active=busy,
                    next="claim --next --wait 90" + (". If you are certain one of your agents is dead: release TASK "
                                                     "--force (its work is saved), then claim TASK" if ours else ""),
                    **extra)
    stuck = {i: state["tasks"][i]["reason"] or state["tasks"][i]["status"] for i in state["tasks"]
             if state["tasks"][i]["status"] in ("blocked", "review")}
    return Fail(STALLED, "nothing moves forward without help", waiting_on=stuck,
                next="report back. The human decides, then: reopen, approve or complete", **extra)


def next_step(state, sid=None):
    if pick(state, sid):
        return "claim --next"
    return idle_reason(state, sid).next


def touch(repo, state, goal=None, force=False):
    """Marks the current session as alive; creates it on first use."""
    if not repo.session:
        return None
    x = state["sessions"].setdefault(repo.session, {"goal": "", "host": socket.gethostname(), "since": now()})
    x.update(seen=now(), ended=None)
    if goal and (force or not x["goal"]):
        x["goal"] = goal
    return x


def session_rows(repo, state):
    lease, rows = repo.cfg["lease_minutes"] * 60, []
    for sid, x in state["sessions"].items():
        own = [t for t in state["tasks"].values() if t["session"] == sid]
        run = [t for t in state["tasks"].values() if alive(t) and t["claim"]["session"] == sid]
        seen = max([x["seen"]] + [t["claim"]["seen"] for t in run])
        count = {}
        for t in own:
            count[t["status"]] = count.get(t["status"], 0) + 1
        rows.append({"session": sid, "state": "ended" if x["ended"] else "active" if run or now() - seen < lease else "silent",
                     "goal": x["goal"], "silent_min": (now() - seen) // 60, "tasks": count,
                     "agents": sorted({t["claim"]["agent"] for t in run})})
    return rows


def need(state, tid):
    if tid not in state["tasks"]:
        raise Fail(USAGE, f"unknown task: {tid}")
    return state["tasks"][tid]


# ------------------------------------------------------------- identity --

class Me:
    """The task held by the current worktree, proven by a token."""

    def __init__(self, repo):
        f = repo.gitdir / IDENTITY
        if not f.exists():
            raise Fail(USAGE, "this folder is not a task worktree", next="cd into the worktree that claim returned")
        d = json.loads(f.read_text("utf-8"))
        self.task, self.token, self.agent = d["task"], d["token"], d["agent"]
        self.repo, self.wt = repo, repo.here
        self.session = d.get("session")

    def own(self, state):
        t = state["tasks"].get(self.task)
        if not t or not t.get("claim") or t["claim"]["token"] != self.token:
            raise Fail(FENCED, f"the claim on '{self.task}' is no longer yours",
                       next="stop writing here; your work stays on the branch. claim --next")
        return t

    def renew(self, force=False):
        cfg = self.repo.cfg

        def fn(state):
            t = self.own(state)
            if t["status"] != "active":
                raise Fail(FENCED, f"'{self.task}' has status {t['status']}", next="claim --next")
            left = t["claim"]["until"] - now()
            if left <= 0:
                hit = collisions(state, self.task, t["scope"])
                if hit:
                    raise Fail(FENCED, "claim expired and its scope was taken by another agent",
                               next="release, then claim --next", collisions=hit)
            if force or left < cfg["lease_minutes"] * 30 or now() - t["claim"]["seen"] >= 300:
                t["claim"].update(until=now() + int(cfg["lease_minutes"] * 60), seen=now())
            return t
        return self.repo.transact(fn, f"heartbeat {self.task} {self.agent}")


# ---------------------------------------------------------- worktree --

def merging(repo_dir):
    return git("rev-parse", "-q", "--verify", "MERGE_HEAD", cwd=repo_dir, check=False).line


def diff_base(repo, wt):
    """Comparison point: the target being merged, otherwise the common ancestor."""
    m = merging(wt)
    if m:
        return m
    r = git("merge-base", repo.target_ref, "HEAD", cwd=wt, check=False)
    if not r.ok:
        raise Fail(ERROR, "no common ancestor with the target branch")
    return r.line


def changed_files(repo, wt):
    """Everything the task changes against the target, committed or not. A rename counts twice."""
    base = diff_base(repo, wt)
    files = set(git("diff", "--name-only", "--no-renames", "-z", base, "--", cwd=wt).z())
    files |= set(git("ls-files", "--others", "--exclude-standard", "-z", cwd=wt).z())
    return sorted(files)


def outsiders(repo, state, scope=None):
    """Work in progress outside the tool: a modified main folder, or the worktree of a session unaware of it."""
    known = {b for t in state["tasks"].values() for b in t["branches"]}
    out = []
    for n, w in enumerate(repo.worktrees()[:30]):
        p, b = Path(w["path"]), str(w.get("branch", ""))[11:]
        if b in known or p.name.startswith("_land-") or w.get("bare") or not p.is_dir():
            continue
        try:
            if n == 0:
                files = set(git("diff", "--name-only", "--no-renames", "-z", "HEAD", "--", cwd=p).z())
                files |= set(git("ls-files", "--others", "--exclude-standard", "-z", cwd=p).z())
            else:
                files = set(changed_files(repo, p))
        except Fail:
            continue
        hit = sorted(f for f in files if scope is None or in_scope(f, scope))
        if hit:
            out.append({"path": str(p), "branch": b or None, "files": hit[:10], "count": len(hit)})
    return out


def landed_since(repo, wt):
    """Tasks landed since the branch started: where the contradictions Git cannot see come from."""
    base = diff_base(repo, wt)
    out = git("log", "--first-parent", "-n10", "--format=%h%x09%s", f"{base}..{repo.target_ref}", cwd=wt).out
    return [dict(zip(("commit", "what"), x.split("\t", 1))) for x in out.splitlines()]


def dirty(wt):
    return git("status", "--porcelain", "-z", cwd=wt).z()


def has_markers(p):
    try:
        if p.is_symlink() or not p.is_file():
            return False
        data = p.read_bytes()
    except OSError:
        return False
    return b"\0" not in data[:8000] and bool(
        re.search(rb"^<<<<<<< ", data, re.M) and re.search(rb"^>>>>>>> ", data, re.M))


def inspect(repo, wt, task):
    """The local checks, without changing anything."""
    cfg, files = repo.cfg, changed_files(repo, wt)
    example = re.compile(r"(example|sample|template|dist)$", re.I)
    return {
        "files": files,
        "out_of_scope": [f for f in files if not in_scope(f, task["scope"])],
        "denied": [f for f in files if (wt / f).exists() and in_scope(f, cfg["deny"]) and not example.search(f)],
        "too_big": [f for f in files if (wt / f).is_file() and (wt / f).stat().st_size > cfg["max_file_mb"] * 1048576],
        "markers": [f for f in files if has_markers(wt / f)],
        "protected": [f for f in files if in_scope(f, cfg["protected"])],
    }


def enforce(rep):
    if rep["markers"]:
        raise Fail(CONFLICT, "conflict markers remain", next="resolve them, then git add", files=rep["markers"])
    if rep["denied"] or rep["too_big"]:
        raise Fail(SCOPE, "forbidden files (probable secret, or too big)",
                   next="remove them or add them to .gitignore", files=rep["denied"] + rep["too_big"])
    if rep["out_of_scope"]:
        raise Fail(SCOPE, "files changed outside the claimed scope",
                   next="scope --add PATH if the change is needed, otherwise restore them", files=rep["out_of_scope"])


def merge_preview(repo, a, b):
    """Files in conflict between two commits; None if git is too old to tell."""
    if git_version() < (2, 38):
        return None
    r = git("merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b, cwd=repo.common, check=False)
    if r.code == 0:
        return []
    if r.code == 1:
        return sorted(set(r.z()[1:]))
    return None


def snapshot(repo, wt, message):
    """Snapshots the worktree into a commit, touching neither the index nor the files."""
    head = git("rev-parse", "HEAD", cwd=wt).line
    gd = Path(git("rev-parse", "--path-format=absolute", "--git-dir", cwd=wt).line)
    with tempfile.TemporaryDirectory() as tmp:
        idx = Path(tmp) / "index"
        if (gd / "index").exists():
            shutil.copy2(gd / "index", idx)
        env = {"GIT_INDEX_FILE": str(idx)}
        git("add", "-A", cwd=wt, env=env)
        tree = git("write-tree", cwd=wt, env=env).line
    if tree == git("rev-parse", "HEAD^{tree}", cwd=wt).line:
        return head
    return git("commit-tree", tree, "-p", head, "-m", message, cwd=wt, env=repo.ident()).line


def save_work(repo, t):
    """Saves the work of a claim that is ending. Returns the commit to resume from."""
    c = t.get("claim") or {}
    path = c.get("path")
    # being on the same machine is not enough: it may be another clone
    local = path and Path(path).is_dir() and c.get("host") == socket.gethostname() and \
        Path(path).resolve() in {Path(w["path"]).resolve() for w in repo.worktrees()}
    sha = None
    if local:
        sha = snapshot(repo, Path(path), f"wip: {t['id']} (automatic save, may be incomplete)\n\n"
                                         f"Agent: {c['agent']}\nAgent-Task: {t['id']}")
    elif c.get("branch"):
        sha = repo.rev(f"refs/heads/{c['branch']}")
        if not sha and repo.remote:
            git("fetch", "-q", "--no-tags", repo.remote, f"+refs/heads/{c['branch']}:refs/heads/{c['branch']}",
                cwd=repo.common, check=False)
            sha = repo.rev(f"refs/heads/{c['branch']}")
    if not sha:
        return t.get("resume")
    git("update-ref", f"refs/git-expert/saved/{t['id']}", sha, cwd=repo.common)
    if repo.remote and local:
        git("push", "-q", repo.remote, f"{sha}:refs/heads/{c['branch']}", cwd=repo.common, check=False)
    return None if repo.is_ancestor(sha, repo.target_ref) else sha


def copy_includes(repo, dest):
    """Copies the ignored files listed in .worktreeinclude (e.g. .env.local)."""
    spec = repo.main / ".worktreeinclude"
    if not spec.is_file():
        return []
    want = set(git("ls-files", "--others", "--ignored", f"--exclude-from={spec}", "-z", cwd=repo.main).z())
    ignored = set(git("ls-files", "--others", "--ignored", "--exclude-standard", "-z", cwd=repo.main).z())
    done = []
    for f in sorted(want & ignored):
        src, dst = repo.main / f, dest / f
        if src.is_file() and not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            done.append(f)
    return done


def slot_env(cfg, tid, slot, agent):
    return {"GIT_EXPERT_TASK": tid, "GIT_EXPERT_AGENT": agent, "GIT_EXPERT_SLOT": str(slot),
            "PORT": str(cfg["port_base"] + slot * 10)}


def run_cmds(repo, cmds, cwd, env, label):
    """Runs shell commands; stops at the first failure. Full log on disk."""
    logs = repo.private / "logs"
    logs.mkdir(exist_ok=True)
    done = []
    for i, c in enumerate(cmds):
        log = logs / f"{label}-{i}-{uuid.uuid4().hex[:6]}.log"
        t0 = time.time()
        with open(log, "wb") as fh:
            kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
            p = subprocess.Popen(c["run"], shell=True, cwd=str(cwd), env=clean_env(env),
                                 stdin=subprocess.DEVNULL, stdout=fh, stderr=subprocess.STDOUT, **kw)
            try:
                code = p.wait(timeout=c["timeout"] or repo.cfg["gate_timeout"])
            except subprocess.TimeoutExpired:
                kill_tree(p)
                code = "timeout"
            except BaseException:
                kill_tree(p)
                raise
        rec = {"name": c["name"], "code": code, "seconds": round(time.time() - t0, 1)}
        done.append(rec)
        if code != 0:
            tail = log.read_bytes()[-3000:].decode("utf-8", "replace")
            rec.update(log=str(log), tail=tail)
            return False, done
        log.unlink()
    return True, done


def kill_tree(p):
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
    else:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(p.pid, signal.SIGKILL)
    p.wait()


# -------------------------------------------------------------- commands --

def detect_gates(root):
    out = []
    pkg = root / "package.json"
    if pkg.is_file():
        with contextlib.suppress(ValueError, OSError):
            scripts = json.loads(pkg.read_text("utf-8")).get("scripts", {})
            pm = next((m for f, m in (("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn")) if (root / f).exists()), "npm")
            out += [f"{pm} run {s}" for s in ("typecheck", "lint", "test") if s in scripts]
    if (root / "Cargo.toml").exists():
        out.append("cargo test")
    if (root / "go.mod").exists():
        out.append("go test ./...")
    if (root / "pyproject.toml").exists() and (root / "tests").is_dir():
        out.append("python -m pytest -q")
    return out


def cmd_init(repo, a):
    head = git("symbolic-ref", "-q", "--short", "HEAD", cwd=repo.main, check=False).line
    target = a.target or repo.local("target") or head or "main"
    remote = a.remote or repo.local("remote") or None
    repo.target, repo.remote = target, remote
    if not repo.rev("HEAD") and not repo.rev(f"refs/heads/{target}"):
        raise Fail(USAGE, "the repository has no commit", next="git commit --allow-empty -m \"chore: init\"")
    if remote:
        repo.fetch_target()
    elif not repo.rev(repo.target_ref):
        raise Fail(USAGE, f"target branch not found: {target}")
    joined = git("cat-file", "-e", f"{repo.target_ref}:{CONFIG}", cwd=repo.common, check=False).ok
    path, created, committed = repo.main / CONFIG, False, False
    if joined:
        if repo.cfg["target"] != target or repo.cfg["remote"] != remote:
            raise Fail(USAGE, f"{CONFIG} says target={repo.cfg['target']}, remote={repo.cfg['remote']}",
                       next=f"init --target {repo.cfg['target']}" + (f" --remote {repo.cfg['remote']}" if repo.cfg["remote"] else ""))
    else:
        if not path.exists():
            gates = a.gate or detect_gates(repo.main)
            data = {"version": 1, "target": target, "remote": remote, "setup": a.setup or [], "gates": gates}
            path.write_bytes((json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
            created = True
        parse_config(path.read_text("utf-8"))
        if a.commit:
            if head != target:
                raise Fail(USAGE, f"the main folder is on '{head or 'detached HEAD'}', not on {target}")
            git("add", "--", CONFIG, cwd=repo.main)
            git("commit", "-q", "-m", "chore: configure git-expert", "--", CONFIG, cwd=repo.main, env=repo.ident())
            committed = True
    for k, v in (("target", target), ("remote", remote)):
        if v:
            git("config", "--local", f"git-expert.{k}", v, cwd=repo.common)
    cfg = parse_config(path.read_text("utf-8")) if path.exists() else repo.cfg
    root = Path(cfg["worktrees"])
    if not root.is_absolute() and ".." not in root.parts:
        exc = repo.common / "info" / "exclude"
        exc.parent.mkdir(exist_ok=True)
        text = exc.read_text("utf-8") if exc.exists() else ""
        line = f"/{root.as_posix().strip('/')}/"
        if line not in text.splitlines():
            exc.write_text(text + ("" if not text or text.endswith("\n") else "\n") + line + "\n", "utf-8")
    warn = []
    if not cfg["gates"] and not cfg["allow_no_gates"]:
        warn.append("no gates: land will refuse until the list has at least one")
    if joined or committed:
        nxt = f"git push {remote} {target}, then plan" if remote and committed else "plan FILE.json"
    else:
        nxt = f"review {CONFIG}, commit it on {target}" + (" and push it" if remote else "") + ", then plan"
    return {"target": target, "remote": remote, "config": str(path), "created": created, "committed": committed,
            "joined": joined, "gates": [g["run"] for g in cfg["gates"]], "warnings": warn, "next": nxt}


def cmd_plan(repo, a):
    raw = sys.stdin.read() if a.file == "-" else Path(a.file).read_text("utf-8-sig")
    try:
        doc = json.loads(raw)
    except ValueError as e:
        raise Fail(USAGE, f"plan is unreadable: {e}")
    return store_plan(repo, doc, a.dry_run, a.update)


def store_plan(repo, doc, dry_run=False, update=False):
    if isinstance(doc, list):
        doc = {"tasks": doc}
    if not isinstance(doc, dict) or not isinstance(doc.get("tasks"), list) or not doc["tasks"]:
        raise Fail(USAGE, "the plan needs a non-empty 'tasks' list")
    fresh = {}
    for n, t in enumerate(doc["tasks"]):
        where = t.get("id") if isinstance(t, dict) else n
        if not isinstance(t, dict) or not ID_RE.match(str(t.get("id", ""))):
            raise Fail(USAGE, f"task {where}: id must be lowercase letters, digits and hyphens (48 max)")
        extra = set(t) - {"id", "title", "scope", "deps", "contracts", "accept", "checks", "priority", "after"}
        if extra:
            raise Fail(USAGE, f"task {where}: unknown keys {sorted(extra)}")
        for k in ("scope", "deps", "after", "contracts", "accept", "checks"):
            if not isinstance(t.get(k, []), list):
                raise Fail(USAGE, f"task {where}: '{k}' must be a list")
        if not t.get("scope") or not t.get("title"):
            raise Fail(USAGE, f"task {where}: title and scope are required")
        if not isinstance(t.get("priority", 0), int):
            raise Fail(USAGE, f"task {where}: priority must be an integer")
        if t["id"] in fresh:
            raise Fail(USAGE, f"duplicate id: {t['id']}")
        fresh[t["id"]] = {"id": t["id"], "title": t["title"], "scope": norm_scope(t["scope"]),
                          "deps": list(dict.fromkeys(t.get("deps", []))), "contracts": t.get("contracts", []),
                          "after": list(dict.fromkeys(t.get("after", []))),
                          "accept": t.get("accept", []), "priority": t.get("priority", 0),
                          "checks": [norm_cmd(c, i, "checks") for i, c in enumerate(t.get("checks", []))]}
    repo.cfg  # fails early if init was not run

    def fn(state):
        tasks, added, updated, warn = state["tasks"], [], [], []
        touch(repo, state, doc.get("goal"))
        for tid, t in fresh.items():
            cur = tasks.get(tid)
            if cur is None:
                order = 1 + max((x["order"] for x in tasks.values()), default=0)
                tasks[tid] = {**t, "order": order, "status": "todo", "claim": None, "attempt": 0, "failures": 0,
                              "reason": None, "resume": None, "approval": None, "candidate": None, "commit": None,
                              "branches": [], "saves": {}, "session": repo.session, "last": None}
                added.append(tid)
            elif any(cur[k] != t[k] for k in t):
                if cur["session"] != repo.session and cur["session"]:
                    raise Fail(USAGE, f"'{tid}' belongs to session {cur['session']}",
                               next=f"pick another id, for example {(repo.session or 'my-topic').lower()}-{tid}")
                if not update:
                    raise Fail(USAGE, f"'{tid}' already exists with different content ('{cur['title']}')",
                               next="different task: change the id; real change: plan --update")
                if cur["status"] not in ("todo", "blocked"):
                    raise Fail(USAGE, f"'{tid}' has status {cur['status']}: its definition is frozen",
                               next="create a new task")
                cur.update(t)
                updated.append(tid)
        for tid, t in tasks.items():
            for d in t["deps"] + t["after"]:
                if d not in tasks:
                    raise Fail(USAGE, f"'{tid}' depends on '{d}', which is unknown")
        layers({i: {"deps": t["deps"] + t["after"]} for i, t in tasks.items()})  # rejects cycles
        ids = [i for i in tasks if tasks[i]["session"] == repo.session and tasks[i]["status"] != "landed"]
        waves = [w for w in ([i for i in x if i in ids] for x in layers(tasks)) if w]
        if doc.get("goal") and not repo.session:
            if state["goal"] and state["goal"] != doc["goal"] and not update:
                warn.append(f"another goal already exists ('{state['goal']}') and was kept: if you are another "
                            "session, run session start first")
            else:
                state["goal"] = doc["goal"]
        pairs = [x for x in overlaps(tasks) if set(x["tasks"]) & set(ids)]
        out = {"added": added, "updated": updated, "waves": waves, "serialised": pairs}
        cross = [x for x in pairs if "sessions" in x]
        if cross:
            warn.append("some scopes touch those of another session: tell it (msg) and check that you are not "
                        "both doing the same work (show TASK)")
        others = [x for x in session_rows(repo, state) if x["session"] != repo.session and x["state"] == "active"] \
            if state["sessions"] else []
        if others:
            out["other_sessions"] = [{k: x[k] for k in ("session", "goal", "tasks")} for x in others]
        if warn:
            out["warnings"] = warn
        return out

    if dry_run:
        out = fn(repo.read_state()[1])
        out["dry_run"] = True
    else:
        out = repo.transact(fn, f"plan ({len(fresh)} tasks)")
    out["parallelism"] = max(map(len, out["waves"]), default=0)
    seen = outsiders(repo, repo.read_state()[1], [p for t in fresh.values() for p in t["scope"]])
    if seen:
        out["outside_edits"] = seen
    out["next"] = "review the serialised pairs: split them differently if you want more parallelism" \
        if out["serialised"] else "claim --next, with one agent per parallel task if you can start some"
    return out


def layers(tasks):
    left, done, out = {i: set(t["deps"]) for i, t in tasks.items()}, set(), []
    while left:
        ready = [i for i, d in left.items() if d <= done]
        if not ready:
            raise Fail(USAGE, f"circular dependencies between {sorted(left)}")
        out.append(ready)
        done |= set(ready)
        for i in ready:
            del left[i]
    return out


def overlaps(tasks):
    """Unordered pairs whose scopes touch: they will not run at the same time."""
    up = {}
    for wave in layers(tasks):
        for i in wave:
            up[i] = set(tasks[i]["deps"]).union(*(up[d] for d in tasks[i]["deps"]))
    ids = [i for i in tasks if tasks[i]["status"] != "landed"]
    out = []
    for n, i in enumerate(ids):
        for j in ids[n + 1:]:
            if i not in up[j] and j not in up[i]:
                hit = scopes_overlap(tasks[i]["scope"], tasks[j]["scope"])
                if hit:
                    x = {"tasks": [i, j], "overlap": hit[0]}
                    if tasks[i]["session"] != tasks[j]["session"]:
                        x["sessions"] = [tasks[i]["session"], tasks[j]["session"]]
                    out.append(x)
    return out


def reconcile(repo):
    """Finishes landings whose process died between moving the target and updating the state."""
    _, state = repo.read_state()
    late = [i for i, t in state["tasks"].items() if t["status"] != "landed" and t.get("candidate")
            and repo.rev(t["candidate"]) and repo.is_ancestor(t["candidate"], repo.target_ref)]
    if not late:
        return

    def fn(st):
        for i in late:
            t = st["tasks"][i]
            if t["status"] != "landed" and t.get("candidate"):
                mark_landed(st, t, t["candidate"])
    repo.transact(fn, "reconcile " + " ".join(late))


def mark_landed(state, t, sha):
    t.update(status="landed", commit=sha, candidate=None, claim=None, resume=None, reason=None)
    if state["landing"] and state["landing"]["task"] == t["id"]:
        state["landing"] = None


def cmd_claim(repo, a):
    if (bool(a.task) + bool(a.next) + bool(a.new)) != 1:
        raise Fail(USAGE, "give a task id, or --next, or --new ID --title T --scope PATH...")
    if not a.new and (a.title or a.scope or a.accept):
        raise Fail(USAGE, "--title, --scope and --accept go with --new")
    agent = a.agent or os.environ.get("GIT_EXPERT_AGENT") or solo_name(repo) or f"agent-{uuid.uuid4().hex[:6]}"
    if not NAME_RE.match(agent):
        raise Fail(USAGE, "agent name: letters, digits, . _ @ -")
    if a.here:
        if not repo.here or repo.here.resolve() == repo.main.resolve():
            raise Fail(USAGE, "--here works in a linked worktree, not in the main folder")
        if dirty(repo.here):
            raise Fail(USAGE, "--here requires a clean worktree")
    planned = {}
    if a.new:
        if not a.title or not a.scope:
            raise Fail(USAGE, "--new requires --title and --scope")
        planned = store_plan(repo, {"tasks": [{"id": a.new, "title": a.title, "scope": a.scope, "accept": a.accept or []}]})
        a.task = a.new
    deadline = time.time() + a.wait
    while True:
        repo.fetch_target()
        reconcile(repo)
        try:
            out = do_claim(repo, a, agent, repo.cfg)
            return {**out, **{k: planned[k] for k in ("other_sessions", "warnings") if k in planned}}
        except Again:
            continue  # the task changed hands during the snapshot: pick again
        except Fail as e:
            if e.code != WAIT or time.time() >= deadline:
                raise
        time.sleep(min(random.uniform(1, 3), max(0.05, deadline - time.time())))


def solo_name(repo):
    """Alone in its session, the agent takes the session's name: one reader, no duplicate messages."""
    sid = repo.session
    if sid and not any(alive(t) and t["claim"]["session"] == sid and t["claim"]["agent"] == sid
                       for t in repo.read_state()[1]["tasks"].values()):
        return sid
    return None


def do_claim(repo, a, agent, cfg):
    token = uuid.uuid4().hex
    # The work of an expired claim is snapshotted before it is taken over.
    _, seen = repo.read_state()
    sid = repo.session
    tid0 = a.task or pick(seen, sid, a.any)
    saved = {}
    if tid0 and tid0 in seen["tasks"]:
        t0 = seen["tasks"][tid0]
        if t0["status"] == "active" and not alive(t0) and claimable(seen, tid0):
            saved = {"task": tid0, "token": t0["claim"]["token"], "sha": save_work(repo, t0)}

    def fn(state):
        tid = a.task or pick(state, sid, a.any)
        if not tid:
            raise idle_reason(state, sid, a.any)
        t = need(state, tid)
        if tid not in mine(state, sid, a.any):
            raise Fail(USAGE, f"'{tid}' belongs to session {t['session']}", next="--any to help it anyway")
        if not claimable(state, tid):
            deps, hit = missing_deps(state, t), collisions(state, tid, t["scope"])
            if t["status"] in ("landed", "blocked", "review"):
                raise Fail(USAGE, f"'{tid}' has status {t['status']}", next="claim --next", reason=t["reason"])
            if alive(t):
                raise Fail(WAIT, f"'{tid}' is already claimed by {t['claim']['agent']}", holder=held_by(t),
                           next="claim --next. If you are certain that agent is dead: release TASK --force "
                                "(its work is saved), then claim TASK")
            raise Fail(WAIT, f"'{tid}' cannot be claimed yet", next="claim --next", missing_deps=deps, collisions=hit)
        if t["status"] == "active":  # taking over from a vanished agent
            if saved.get("task") != tid or saved.get("token") != t["claim"]["token"]:
                raise Again()
            t["resume"] = saved["sha"]
            t["last"] = {"agent": t["claim"]["agent"], "session": t["claim"]["session"], "why": "claim expired"}
            if saved["sha"]:
                t["saves"][t["claim"]["branch"]] = saved["sha"]
        touch(repo, state)
        t["attempt"] += 1
        used = {o["claim"]["slot"] for o in state["tasks"].values() if alive(o)}
        slot = next(n for n in range(10000) if n not in used)
        name = f"{tid}-{t['attempt']}"
        path = str(repo.here) if a.here else str(repo.wt_root / name)
        branch = cfg["branch_prefix"] + name
        t["branches"].append(branch)
        t.update(status="active", reason=None, candidate=None,
                 claim={"agent": agent, "token": token, "branch": branch, "path": path, "slot": slot,
                        "host": socket.gethostname(), "since": now(), "seen": now(), "here": bool(a.here),
                        "session": sid or t["session"],
                        "until": now() + int(cfg["lease_minutes"] * 60)})
        return json.loads(json.dumps(t))

    t = repo.transact(fn, f"claim {a.task or 'next'} {agent}")
    c, tid = t["claim"], t["id"]
    wt = Path(c["path"])
    try:
        # Read AFTER claiming: the previous holder of this scope may have landed in the
        # meantime, and starting from an older base would guarantee a conflict.
        base = repo.fetch_target()
        start = t["resume"] or base
        if a.here:
            git("switch", "-q", "--no-track", "-c", c["branch"], start, cwd=wt)
        else:
            wt.parent.mkdir(parents=True, exist_ok=True)
            retry(lambda: git("worktree", "add", "-q", "--no-track", "-b", c["branch"], wt, start,
                              cwd=repo.common, check=False), "git worktree add", 3)
        gd = Path(git("rev-parse", "--path-format=absolute", "--git-dir", cwd=wt).line)
        (gd / IDENTITY).write_text(json.dumps({"task": tid, "token": token, "agent": agent, "session": c["session"]}), "utf-8")
        copied = copy_includes(repo, wt)
    except BaseException:
        def undo(state):
            x = state["tasks"][tid]
            if x["claim"] and x["claim"]["token"] == token:
                x.update(status="todo", claim=None)
        repo.transact(undo, f"claim undone {tid}")
        raise
    env, setup = slot_env(cfg, tid, c["slot"], agent), []
    if cfg["setup"] and not a.no_setup:
        ok, setup = run_cmds(repo, cfg["setup"], wt, env, f"setup-{tid}")
        if not ok:
            raise Fail(GATE, "setup failed; the task is still yours",
                       next=f"fix it in {wt}, or release", worktree=str(wt), setup=setup)
    out = {"task": {k: t[k] for k in ("id", "title", "scope", "deps", "after", "contracts", "accept", "checks", "failures") if t[k]},
           "agent": agent, "session": c["session"], "worktree": str(wt), "branch": c["branch"], "base": base,
           "resumed": bool(t["resume"]), "env": env, "copied": copied, "lease_until": iso(c["until"]), "next": f"cd \"{wt}\""}
    if t["resume"]:
        files = git("diff", "--name-only", f"{base}...{t['resume']}", cwd=wt, check=False).out.splitlines()
        out["previous"] = {**(t["last"] or {}), "saved": t["resume"], "files": files[:30]}
        out["next"] += " ; read the inherited work first, it may be half-written; then sync, finish it and test it"
    seen = outsiders(repo, repo.read_state()[1], t["scope"])
    if seen:
        out["outside_edits"] = seen
        out["next"] += " ; careful, outside_edits: someone is touching these files outside the tool"
    return out


class Again(Exception):
    pass


def iso(ts):
    return time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(ts))


def cmd_scope(repo, a):
    me, add = Me(repo), norm_scope(a.add)
    me.renew()

    def fn(state):
        t = me.own(state)
        hit = collisions(state, me.task, add)
        if hit:
            raise Fail(SCOPE, "scope already claimed by another agent",
                       next="scope --add ... --wait 120 if the holder is active; after two tries, work around it or block. "
                            "Do not write to these files in the meantime", collisions=hit)
        t["scope"] += [p for p in add if p not in t["scope"]]
        repo.fetch_target()
        late = [f for f in git("diff", "--name-only", "-z", f"HEAD...{repo.target_ref}", cwd=me.wt).z() if in_scope(f, add)]
        return {"task": me.task, "scope": t["scope"], **({"changed_on_target": late} if late else {}),
                "next": "these files changed on the target: commit, then sync BEFORE editing them" if late else "continue"}
    end = time.time() + min(a.wait, 600)  # bounded: two agents waiting on each other end up unblocked
    while True:
        try:
            return repo.transact(fn, f"scope {me.task} +{' '.join(add)}")
        except Fail as e:
            if e.code != SCOPE or time.time() >= end:
                raise
        time.sleep(min(random.uniform(1, 4), max(0.05, end - time.time())))


def cmd_check(repo, a):
    me = Me(repo)
    t = me.renew()
    repo.fetch_target()
    rep = inspect(repo, me.wt, t)
    head = git("rev-parse", "HEAD", cwd=me.wt).line
    rep["conflicts_with_target"] = merge_preview(repo, repo.target_ref, head)
    rep["conflicts_with"] = radar(repo, only=me.task)
    rep["behind"] = int(git("rev-list", "--count", f"HEAD..{repo.target_ref}", cwd=me.wt).line)
    rep["uncommitted"] = len(dirty(me.wt))
    rep["unapproved"] = bool(rep["protected"]) and t.get("approval") != protected_digest(repo, head, rep["protected"])
    rep["landed_since_start"] = landed_since(repo, me.wt)
    if co := checkout_of(repo, f"refs/heads/{repo.target}"):
        if repo.is_ancestor(repo.target_ref, head):
            rep["main_folder_conflicts"] = carry_plan(repo, co, repo.target_ref, head)[1]
    rep["land_after"] = [d for d in t["after"] if repo.read_state()[1]["tasks"][d]["status"] != "landed"]
    enforce(rep)
    rep = {k: v for k, v in rep.items() if v not in ([], False, 0)}
    rep["tests_run"] = False
    rep["next"] = "sync" if rep.get("conflicts_with_target") else "commit" if rep.get("uncommitted") else \
        f"sync --wait-for {rep['land_after'][0]}" if rep.get("land_after") else \
        "check runs no tests: get yours passing, then land"
    return rep


def radar(repo, only=None):
    """Upcoming text conflicts between active branches (committed work only)."""
    if git_version() < (2, 38):
        return None
    _, state = repo.read_state()
    tips = {i: repo.rev(f"refs/heads/{t['claim']['branch']}") for i, t in state["tasks"].items()
            if t["claim"] and holds_scope(t)}
    ids = [i for i in tips if tips[i]]
    out = []
    for n, i in enumerate(ids):
        for j in ids[n + 1:]:
            if only in (None, i, j):
                files = merge_preview(repo, tips[i], tips[j])
                if files:
                    out.append({"tasks": [i, j], "files": files})
    return out


def cmd_commit(repo, a):
    me = Me(repo)
    t = me.renew()
    if not a.message.strip():
        raise Fail(USAGE, "empty commit message")
    left = sorted({x.split("\t", 1)[1] for x in git("ls-files", "-u", "-z", cwd=me.wt).z()})
    if left:
        raise Fail(CONFLICT, "unresolved conflicts", next="resolve each file, then git add (or git rm) it", files=left)
    rep = inspect(repo, me.wt, t)
    enforce(rep)
    if not dirty(me.wt) and not merging(me.wt):
        return {"task": me.task, "committed": False, "next": "land"}
    git("add", "-A", cwd=me.wt)
    git("commit", "-q", "-m", a.message, "-m", trailers(me), cwd=me.wt, env=repo.ident(me.agent))
    sha = git("rev-parse", "HEAD", cwd=me.wt).line
    out = {"task": me.task, "committed": True, "commit": sha, "files": rep["files"], "next": "continue, or test then land"}
    if repo.remote:
        r = git("push", "-q", repo.remote, f"HEAD:refs/heads/{t['claim']['branch']}", cwd=me.wt, check=False)
        out["pushed"] = r.ok
    return out


def trailers(me):
    return f"Agent: {me.agent}\nAgent-Task: {me.task}" + (f"\nAgent-Session: {me.session}" if me.session else "")


def cmd_sync(repo, a):
    me = Me(repo)
    me.renew()
    if a.wait_for:
        end = time.time() + min(a.wait, 600)
        while True:
            reconcile(repo)
            x = need(repo.read_state()[1], a.wait_for)
            if x["status"] == "landed":
                break
            if x["status"] == "blocked":
                raise Fail(STALLED, f"'{a.wait_for}' is blocked: {x['reason']}", next=f"block --reason \"waiting for {a.wait_for}\"")
            if time.time() >= end:
                raise Fail(WAIT, f"'{a.wait_for}' has not landed yet", holder=held_by(x),
                           next="try again, three times at most, then block")
            time.sleep(min(random.uniform(1, 4), max(0.05, end - time.time())))
    if merging(me.wt):
        raise Fail(CONFLICT, "a merge is already in progress", next="resolve, git add, then commit")
    if dirty(me.wt):
        raise Fail(USAGE, "the worktree has uncommitted changes", next="commit -m \"wip: ...\" then sync")
    target = repo.fetch_target()
    if repo.is_ancestor(target, git("rev-parse", "HEAD", cwd=me.wt).line):
        return {"task": me.task, "updated": False, "next": after_sync(repo, me.wt)}
    r = git("-c", "merge.conflictStyle=diff3", "merge", "--no-edit", "-q", target, cwd=me.wt, check=False, env=repo.ident(me.agent))
    if r.ok:
        return {"task": me.task, "updated": True, "target": target, "next": after_sync(repo, me.wt)}
    files = git("diff", "--name-only", "--diff-filter=U", "-z", cwd=me.wt).z()
    if not files:
        raise Fail(ERROR, f"git merge failed: {r.err or r.line}")
    raise Fail(CONFLICT, "conflict with the target branch", files=files,
               next="read both intents, resolve, git add, then commit -m \"merge: ...\"")


def after_sync(repo, wt):
    # --first-parent: only this branch's commits, not a wip that arrived with the target
    if git("log", "-1", "--first-parent", "--no-merges", "--format=%s", f"{repo.target_ref}..HEAD", cwd=wt).out.startswith("wip:"):
        return "inherited work (wip) may be incomplete: reread it, finish it, test, commit"
    return "rerun your tests: a clean merge does not prove the code works"


def protected_digest(repo, sha, files):
    h = hashlib.sha256()
    for f in sorted(files):
        blob = git("rev-parse", "-q", "--verify", f"{sha}:{f}", cwd=repo.common, check=False).line or "absent"
        h.update(f"{f}\0{blob}\0".encode("utf-8", "surrogateescape"))
    return h.hexdigest()


def task_commit(repo, t):
    """The last known commit of a task, whether held, released, blocked or landed."""
    return t["commit"] or (t["claim"] and repo.rev(f"refs/heads/{t['claim']['branch']}")) or \
        (t["resume"] and repo.rev(t["resume"])) or None


def task_files(repo, t, sha):
    span = f"{sha}^1..{sha}" if t["status"] == "landed" else f"{repo.target_ref}...{sha}"
    return span, git("diff", "--name-only", "--no-renames", "-z", span, cwd=repo.common, check=False).z()


def cmd_show(repo, a):
    """Everything about a task: for the human who decides, or for an agent in another session."""
    repo.fetch_target()
    t = need(repo.read_state()[1], a.task)
    out = {k: t[k] for k in ("id", "title", "status", "session", "scope", "deps", "after", "contracts", "accept",
                             "checks", "reason", "failures", "last") if t[k]}
    if t["claim"]:
        out["held_by"], out["worktree"] = held_by(t), t["claim"]["path"]
    sha = task_commit(repo, t)
    if sha:
        span, files = task_files(repo, t, sha)
        out.update(commit=sha, files=files, review=f"git diff {span}")
        guard = [f for f in files if in_scope(f, repo.cfg["protected"])]
        if guard and t["status"] != "landed":
            out["protected"], out["approved"] = guard, t["approval"] == protected_digest(repo, sha, guard)
    return out


def cmd_approve(repo, a):
    repo.fetch_target()
    t = need(repo.read_state()[1], a.task)
    sha = task_commit(repo, t)
    if t["status"] == "landed" or not sha:
        raise Fail(USAGE, f"'{a.task}' has nothing to approve (status {t['status']})")
    files = [f for f in task_files(repo, t, sha)[1] if in_scope(f, repo.cfg["protected"])]
    if not files:
        raise Fail(USAGE, "no protected file in this task's last commit", next=f"show {a.task}")
    digest = protected_digest(repo, sha, files)

    def fn(st):
        x = need(st, a.task)
        x["approval"] = digest
        if x["status"] == "blocked":  # the agent had set it aside while waiting for this approval
            x.update(status="todo", failures=0, reason=None)
        return x["status"]
    status = repo.transact(fn, f"approve {a.task} by {a.by}")
    return {"task": a.task, "approved_by": a.by, "commit": sha, "files": files, "status": status,
            "next": (f"claim {a.task}, sync, then land" if status == "todo" else "the agent can run land again")
            + "; changing these files cancels the approval"}


class Pulse:
    """Extends the slot and the claim while the landing is running."""

    def __init__(self, repo, me):
        self.repo, self.me, self.stop = repo, me, threading.Event()
        self.th = threading.Thread(target=self.loop, daemon=True)

    def __enter__(self):
        self.th.start()

    def __exit__(self, *_):
        self.stop.set()
        self.th.join(30)

    def loop(self):
        while not self.stop.wait(40):
            with contextlib.suppress(Fail):
                self.me.renew()
                self.repo.transact(self.beat, f"landing {self.me.task}")

    def beat(self, state):
        if state["landing"] and state["landing"]["token"] == self.me.token:
            state["landing"]["until"] = now() + 150


def take_slot(repo, me, wait):
    """Landing slot: avoids wasted work. Correctness comes from the compare-and-swap on the target."""
    end = time.time() + wait

    def fn(state):
        me.own(state)
        cur = state["landing"]
        if cur and cur["until"] > now() and cur["token"] != me.token:
            raise Fail(WAIT, f"'{cur['task']}' is landing", next="run land again")
        state["landing"] = {"task": me.task, "token": me.token, "until": now() + 150}
    while True:
        try:
            return repo.transact(fn, f"landing {me.task}")
        except Fail as e:
            if e.code != WAIT or time.time() >= end:
                raise
        time.sleep(random.uniform(0.3, 1.2))


def cmd_land(repo, a):
    me = Me(repo)
    repo.fetch_target()
    reconcile(repo)
    _, state = repo.read_state()
    if state["tasks"].get(me.task, {}).get("status") == "landed":
        t = state["tasks"][me.task]
        return landed_result(repo, me.task, t["commit"], [], already=True)
    t, cfg = me.renew(force=True), repo.cfg
    if merging(me.wt) or dirty(me.wt):
        raise Fail(USAGE, "the worktree has uncommitted changes", next="commit, then land", files=dirty(me.wt)[:20])
    gates = cfg["gates"] + t["checks"]
    if not gates and not cfg["allow_no_gates"]:
        raise Fail(USAGE, "no gate configured: landing would prove nothing",
                   next=f"add gates to {CONFIG} (branch {repo.target}) or checks to the task")
    tip = git("rev-parse", "HEAD", cwd=me.wt).line
    rep = inspect(repo, me.wt, t)
    if not rep["files"]:
        raise Fail(USAGE, "nothing to land: the branch changes nothing", next="do the work, or block")
    enforce(rep)
    if rep["protected"] and t.get("approval") != protected_digest(repo, tip, rep["protected"]):
        raise Fail(APPROVAL, "protected files: human approval required", files=rep["protected"], commit=tip,
                   next=f"human present: give them the output of show {me.task} and wait for approval; absent: block --reason "
                        f"\"approval needed\". Either way the human runs: approve {me.task} --by NAME")
    late = [d for d in t["after"] if state["tasks"][d]["status"] != "landed"]
    if late:
        raise Fail(WAIT, f"this task lands after {', '.join(late)}", next=f"sync --wait-for {late[0]}, test, then land")
    take_slot(repo, me, a.wait)
    try:
        with Pulse(repo, me):
            return integrate(repo, me, t, cfg, gates, tip)
    finally:
        def free(state):
            if state["landing"] and state["landing"]["token"] == me.token:
                state["landing"] = None
        repo.transact(free, f"landing freed {me.task}")


def integrate(repo, me, t, cfg, gates, tip):
    for _ in range(8):
        old = repo.fetch_target()
        iw = repo.wt_root / f"_land-{me.task}-{uuid.uuid4().hex[:6]}"
        iw.parent.mkdir(parents=True, exist_ok=True)
        retry(lambda: git("worktree", "add", "-q", "--detach", iw, old, cwd=repo.common, check=False), "git worktree add", 3)
        try:
            msg = f"Merge agent task '{me.task}': {t['title']}\n\n{trailers(me)}"
            m = git("merge", "--no-ff", "-q", "-m", msg, tip, cwd=iw, check=False, env=repo.ident(me.agent))
            if not m.ok:
                files = git("diff", "--name-only", "--diff-filter=U", "-z", cwd=iw).z()
                if not files:
                    raise Fail(ERROR, f"git merge failed: {m.err or m.line}")
                raise count_failure(repo, me, CONFLICT, "conflict with the target branch", "sync", files=files)
            new = git("rev-parse", "HEAD", cwd=iw).line
            copy_includes(repo, iw)
            env = slot_env(cfg, me.task, t["claim"]["slot"], me.agent)
            ok, runs = run_cmds(repo, cfg["setup"] + gates, iw, env, f"land-{me.task}")
            if not ok:
                raise count_failure(repo, me, GATE, f"gate failed on the merged code: {runs[-1]['name']}",
                                    "sync, reproduce the failure in your worktree, fix it, commit, land", gates=runs)
        finally:
            git("worktree", "remove", "--force", "--force", iw, cwd=repo.common, check=False)
        if cfg["land"] == "pr":
            return open_review(repo, me, t, tip, runs)

        def propose(state):
            me.own(state)["candidate"] = new
        repo.transact(propose, f"candidate {me.task} {new[:12]}")
        if move_target(repo, old, new):
            def finish(state):
                x = state["tasks"][me.task]
                if x["status"] != "landed":
                    mark_landed(state, x, new)
            repo.transact(finish, f"landed {me.task} {new[:12]}")
            if repo.remote:
                git("push", "-q", repo.remote, f":refs/heads/{t['claim']['branch']}", cwd=repo.common, check=False)
            return landed_result(repo, me.task, new, runs)
    raise Fail(WAIT, "the target branch keeps moving (writes outside git-expert?)", next="run land again")


def landed_result(repo, tid, sha, runs, already=False):
    keep = {"local_edits_kept": repo.carried, "backup": "refs/git-expert/saved/main-folder"} if repo.carried else {}
    return {"task": tid, "landed": True, "already": already, "commit": sha, "gates": runs, **keep,
            "undo": f"git revert -m 1 {sha[:12]} (in a new task)",
            "next": f"cd \"{repo.main}\" ; gc ; " + next_step(
                repo.read_state()[1], repo.session).replace("stop the loop: gc, then ", "")}


def checkout_of(repo, ref):
    return next((w["path"] for w in repo.worktrees() if w.get("branch") == ref), None)


def carry_plan(repo, co, old, new):
    """Files changed both locally and by old..new: (combine without conflict, in the way)."""
    changed = set(git("diff", "--name-only", "--no-renames", "-z", old, new, cwd=co).z())
    local = set(git("diff", "--name-only", "--no-renames", "-z", "HEAD", "--", cwd=co).z())
    fresh = set(git("ls-files", "--others", "-z", cwd=co).z())
    good, bad = [], sorted(changed & fresh)
    staged = set(git("diff", "--cached", "--name-only", "--no-renames", "-z", cwd=co).z())
    for f in sorted(changed & local):
        ids = [git("rev-parse", "-q", "--verify", f"{c}:{f}", cwd=co, check=False).line for c in (old, new)]
        p = Path(co) / f
        if f in staged or not all(ids) or not p.is_file() or p.is_symlink():
            bad.append(f)
            continue
        mine_ = git("hash-object", "-w", "--", f, cwd=co).line  # filters applied: CRLF makes no difference
        with tempfile.TemporaryDirectory() as tmp:
            paths = []
            for name, blob in (("local", mine_), ("base", ids[0]), ("new", ids[1])):
                raw = subprocess.run(["git", "cat-file", "blob", blob], cwd=co, env=clean_env(), stdout=subprocess.PIPE).stdout
                q = Path(tmp) / name
                q.write_bytes(raw)
                paths.append(str(q))
            ok = subprocess.run(["git", "merge-file", "-p", "-q", *paths], cwd=co, env=clean_env(),
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        (good if ok else bad).append(f)
    return good, bad


def carry(repo, co, old, new):
    """Moves a modified folder forward when its local changes combine without conflict.

    The changes stay uncommitted. A copy is kept before acting.
    """
    good, bad = carry_plan(repo, co, old, new)
    if bad or not good or git("diff", "--cached", "--name-only", "-z", cwd=co).out:
        return None  # real conflict, or staged changes that this would mix up
    git("update-ref", "refs/git-expert/saved/main-folder", snapshot(repo, Path(co), "copy before landing"), cwd=repo.common)
    r = git("merge", "--ff-only", "--autostash", "-q", new, cwd=co, check=False, env=repo.ident())
    if r.ok:
        repo.carried = good
    return r


def move_target(repo, old, new):
    """Moves the target from old to new, only if it is still old. Never forces."""
    if repo.remote:
        r = git("push", "-q", repo.remote, f"{new}:refs/heads/{repo.target}", cwd=repo.common, check=False)
        cur = repo.fetch_target()
        if r.ok:
            follow_local(repo)
            return True
        if cur != old:
            return repo.is_ancestor(new, cur)
        raise Fail(BLOCKED_TARGET, f"push to {repo.target} refused: {r.err}",
                   next="protected branch? set land to 'pr' in the configuration")
    ref = f"refs/heads/{repo.target}"
    err = ""
    for k in range(20):
        if repo.rev(ref) != old:
            return False
        # If the target is checked out somewhere, moving only the ref would leave stale
        # files that the next commit would revert: move everything together.
        co = checkout_of(repo, ref)
        if co is None:
            r = git("update-ref", "-m", "git-expert land", ref, new, old, cwd=repo.common, check=False)
        else:
            r = git("merge", "--ff-only", "-q", new, cwd=co, check=False)
            if not r.ok and "lock" not in r.err.lower() and repo.cfg["carry_local_edits"]:
                r = carry(repo, co, old, new) or r
        if r.ok:
            return True
        err = r.err
        if "lock" not in err.lower():
            break
        time.sleep(random.uniform(0.05, 0.3))
    if repo.rev(ref) != old:
        return False
    raise Fail(BLOCKED_TARGET, f"{repo.target} is checked out with local changes in the way: {err}",
               next="do not touch them. Human present: they commit or put away these changes, then run land again. "
                    "Absent: block --reason, to free your scope")


def follow_local(repo):
    """Remote mode: moves the local branch along when it is safe."""
    ref = f"refs/heads/{repo.target}"
    cur, new = repo.rev(ref), repo.rev(repo.target_ref)
    if not cur or cur == new or not repo.is_ancestor(cur, new):
        return
    co = checkout_of(repo, ref)
    if co:
        git("merge", "--ff-only", "-q", new, cwd=co, check=False)
    else:
        git("update-ref", ref, new, cur, cwd=repo.common, check=False)


def open_review(repo, me, t, tip, runs):
    branch = t["claim"]["branch"]
    r = git("push", "-q", repo.remote, f"{tip}:refs/heads/{branch}", cwd=repo.common, check=False)
    if not r.ok:
        raise Fail(ERROR, f"push of {branch} refused: {r.err}")

    def fn(state):
        x = me.own(state)
        x.update(status="review", reason="PR waiting to be merged")
    repo.transact(fn, f"review {me.task}")
    return {"task": me.task, "landed": False, "review": True, "branch": branch, "gates": runs,
            "next": f"open the PR {branch} -> {repo.target}; once merged: complete {me.task} --merged-as SHA"}


def count_failure(repo, me, code, message, nxt, **data):
    """Counts the failure; at the limit, the task is blocked rather than retried forever."""
    limit = repo.cfg["max_failures"]
    sha = git("rev-parse", "HEAD", cwd=me.wt).line

    def fn(state):
        t = me.own(state)
        t["failures"] += 1
        if t["failures"] >= limit:
            t.update(status="blocked", claim=None, resume=sha, reason=f"{t['failures']} failures: {message}")
        return t["failures"], t["status"]
    n, status = repo.transact(fn, f"failure {me.task}: {message}")
    if status == "blocked":
        git("update-ref", f"refs/git-expert/saved/{me.task}", sha, cwd=repo.common)
        nxt = "stop this task, report to the human, claim --next"
    return Fail(code, message, next=nxt, failures=f"{n}/{limit}", status=status, **data)


def cmd_complete(repo, a):
    repo.fetch_target()
    sha = repo.rev(a.merged_as)
    if not sha or not repo.is_ancestor(sha, repo.target_ref):
        raise Fail(USAGE, f"{a.merged_as} is not in {repo.target_ref}")

    def fn(state):
        t = need(state, a.task)
        if t["status"] != "review":
            raise Fail(USAGE, f"'{a.task}' has status {t['status']}, not review")
        mark_landed(state, t, sha)
        t["merged_elsewhere"] = True
    repo.transact(fn, f"complete {a.task} {sha[:12]}")
    return {"task": a.task, "commit": sha, "next": "gc"}


def leave(repo, a, status, reason):
    """Gives a task back. From its worktree, or from outside with --force."""
    if a.task:
        _, state = repo.read_state()
        t = need(state, a.task)
        tid, token = a.task, (t["claim"] or {}).get("token")
        mine = (repo.gitdir / IDENTITY).exists() and Me(repo).token == token and token
        if token and not mine and alive(t) and not a.force:
            raise Fail(USAGE, f"'{tid}' is held by {t['claim']['agent']}", next="--force if you are sure it has stopped")
    else:
        me = Me(repo)
        _, state = repo.read_state()
        t, tid, token = me.own(state), me.task, me.token
    if t["status"] == "landed":
        raise Fail(USAGE, f"'{tid}' has already landed")
    sha = save_work(repo, t) if t["claim"] else t["resume"]

    def fn(st):
        x = need(st, tid)
        if (x["claim"] or {}).get("token") != token:
            raise Fail(FENCED, "the claim changed hands in the meantime", next="status")
        if x["claim"] and sha:
            x["saves"][x["claim"]["branch"]] = sha
        if x["claim"]:
            x["last"] = {"agent": x["claim"]["agent"], "session": x["claim"]["session"],
                         "why": "forced release" if a.force else "blocked" if reason else "released"}
        x.update(status=status, claim=None, resume=sha, reason=reason)
    who = f" (was with {t['claim']['agent']}{', forced' if a.force else ''})" if t["claim"] else ""
    repo.transact(fn, f"{'block' if reason else 'release'} {tid}{who}" + (f": {reason.splitlines()[0][:120]}" if reason else ""))
    return {"task": tid, "status": status, "saved": sha,
            "note": "commits and uncommitted files saved (ignored files excluded)" if sha else "no work to save",
            "next": f"claim {tid} to resume this work" if a.force and status == "todo" else
            f"claim --next. Once the question is settled: reopen {tid} (or approve), claim {tid}, sync, land"
            if status == "blocked" else "claim --next"}


def cmd_release(repo, a):
    return leave(repo, a, "todo", None)


def cmd_block(repo, a):
    return leave(repo, a, "blocked", a.reason)


def cmd_reopen(repo, a):
    def fn(state):
        t = need(state, a.task)
        if t["status"] != "blocked":
            raise Fail(USAGE, f"'{a.task}' has status {t['status']}, not blocked")
        t.update(status="todo", failures=0, reason=None)
        if a.fresh:
            t["resume"] = None
    repo.transact(fn, f"reopen {a.task}")
    return {"task": a.task, "status": "todo", "next": "claim --next"}


def cmd_heartbeat(repo, a):
    me = Me(repo)
    return {"task": me.task, "lease_until": iso(me.renew(force=True)["claim"]["until"]), "next": "continue"}


def cmd_status(repo, a):
    repo.fetch_target()
    reconcile(repo)
    _, state = repo.read_state()
    rows = []
    for i, t in sorted(state["tasks"].items(), key=lambda x: x[1]["order"]):
        c = t["claim"] or {}
        s = t["status"]
        row = {"id": i, "title": t["title"], "status": "expired" if s == "active" and not alive(t) else s}
        if s == "todo":
            w, hit = missing_deps(state, t), collisions(state, i, t["scope"])
            row["status"] = "waiting" if w or hit else "ready"
            if w:
                row["waits_for"] = w
            if hit:
                row["scope_held_by"] = [h["task"] for h in hit]
        if c:
            row.update(agent=c["agent"], worktree=c["path"], branch=c["branch"],
                       **{k: v for k, v in held_by(t).items() if k in ("silent_min", "expires_in_min")})
        if t["session"]:
            row["session"] = t["session"]
        for k in ("reason", "commit"):
            if t.get(k):
                row[k] = t[k]
        if t["failures"]:
            row["failures"] = t["failures"]
        rows.append(row)
    count = {}
    for r in rows:
        count[r["status"]] = count.get(r["status"], 0) + 1
    out = {"goal": state["goal"], "target": repo.target, "counts": count, "tasks": rows,
           "landing": (state["landing"] or {}).get("task")}
    if state["sessions"]:
        out["sessions"] = session_rows(repo, state)
    seen = outsiders(repo, state)
    if seen:
        out["outside_edits"] = seen
    if a.radar:
        out["radar"] = radar(repo)
    return out


def cmd_session(repo, a):
    if a.name and not NAME_RE.match(a.name):
        raise Fail(USAGE, "session name: letters, digits, . _ @ -")
    repo.fetch_target()
    reconcile(repo)
    if a.action == "list":
        _, state = repo.read_state()
        return {"sessions": session_rows(repo, state), "outside_edits": outsiders(repo, state)}
    if a.action == "start":
        repo.session = a.name or repo.session or f"s-{uuid.uuid4().hex[:6]}"

        def start(state):
            known = repo.session in state["sessions"]
            touch(repo, state, a.goal, force=True)
            return known
        known = repo.transact(start, f"session start {repo.session}")
        _, state = repo.read_state()
        rows = session_rows(repo, state)
        out = {"session": repo.session, "rejoined": known,
               "others": [x for x in rows if x["session"] != repo.session and x["state"] != "ended"],
               "yours": {i: t["status"] for i, t in state["tasks"].items() if t["session"] == repo.session},
               "common_tasks": sum(t["session"] is None and t["status"] != "landed" for t in state["tasks"].values()),
               "outside_edits": outsiders(repo, state)}
        out["next"] = f"pass --session {repo.session} to plan, claim and msg" + \
            ("; read others before planning" if out["others"] else "")
        return out
    if a.action == "end":
        sid = a.name or repo.session
        if not sid:
            raise Fail(USAGE, "which session?", next="session end NAME")

        def end(state):
            if sid not in state["sessions"]:
                raise Fail(USAGE, f"unknown session: {sid}")
            run = [held_by(t) for t in state["tasks"].values() if alive(t) and t["claim"]["session"] == sid]
            if run and not a.force:
                raise Fail(WAIT, "agents of this session are still working", active=run,
                           next="wait for them, release their tasks, or --force")
            state["sessions"][sid]["ended"] = now()
            return [i for i, t in state["tasks"].items() if t["session"] == sid and t["status"] != "landed"]
        left = repo.transact(end, f"session end {sid}")
        return {"session": sid, "ended": True, "left": left,
                "next": f"say so in your report; another session can take them over: session adopt {sid}"
                if left else "report back"}
    # adopt
    if not repo.session or not a.name or a.name == repo.session:
        raise Fail(USAGE, "--session YOURS session adopt OLD")

    def adopt(state):
        row = next((x for x in session_rows(repo, state) if x["session"] == a.name), None)
        if not row:
            raise Fail(USAGE, f"unknown session: {a.name}")
        if row["state"] == "active" and not a.force:
            raise Fail(USAGE, f"{a.name} is active (silent for {row['silent_min']} min)",
                       next="--force if the human said it is closed or crashed; otherwise ask them")
        touch(repo, state)
        got = [i for i, t in state["tasks"].items() if t["session"] == a.name and t["status"] != "landed"]
        for i in got:
            t = state["tasks"][i]
            t["session"] = repo.session
            if a.force and t["claim"] and t["status"] == "active":
                t["claim"]["until"] = 1  # expired: the next claim snapshots it, then takes over
        state["sessions"][a.name]["ended"] = now()
        return got
    return {"session": repo.session, "adopted": repo.transact(adopt, f"session {repo.session} adopts {a.name}"),
            "next": "claim --next (uncommitted work is handed over)" if a.force else
            "claim --next; a task still held is freed when it expires, or with release TASK --force"}


def cmd_msg(repo, a):
    text = a.body.strip()
    if not text or len(text) > 1000:
        raise Fail(USAGE, "message must be 1 to 1000 characters")
    who, sid = reader(repo)

    def fn(state):
        touch(repo, state)
        names = {"all"} | set(state["sessions"]) | set(state["tasks"]) | \
            {t["claim"]["agent"] for t in state["tasks"].values() if t["claim"]}
        if a.to not in names:
            raise Fail(USAGE, f"unknown recipient: {a.to}", known=sorted(names - set(state["tasks"])))
        n = 1 + (state["messages"][-1]["n"] if state["messages"] else 0)
        state["messages"] = (state["messages"] + [{"n": n, "at": now(), "from": who or "?", "session": sid,
                                                   "to": a.to, "text": text}])[-200:]
        live = [x["session"] for x in session_rows(repo, state) if x["state"] == "active"] + \
            [t["claim"]["agent"] for t in state["tasks"].values() if alive(t)]
        return sorted({x for x in live if x not in (who, sid)}) if a.to == "all" else [a.to]
    got = repo.transact(fn, f"msg from {who or '?'} to {a.to}")
    return {"sent": True, "readers": got, "next": "it will appear in the tool's next reply to the recipient"}


def reader(repo, out=None):
    if out and out.get("agent") and out.get("worktree"):
        return out["agent"], out.get("session")
    f = repo.gitdir / IDENTITY
    if f.exists():
        d = json.loads(f.read_text("utf-8"))
        return d["agent"], d.get("session")
    return repo.session, repo.session


def cmd_inbox(repo, a):
    end = time.time() + min(a.wait, 600)
    while True:
        got = inbox(repo, {})
        if got or time.time() >= end:
            return {"inbox": got, "next": "continue" if got else "no answer: go ahead on the safest assumption and write it down"}
        time.sleep(min(2, max(0.05, end - time.time())))


def inbox(repo, out):
    """Unread messages. The cursor is local: reading writes nothing to the shared state."""
    who, sid = reader(repo, out)
    if not who:
        return []
    _, state = repo.read_state()
    tasks = {i for i, t in state["tasks"].items() if t["claim"] and t["claim"]["agent"] == who and t["claim"]["session"] == sid}
    d = repo.private / "seen"
    d.mkdir(exist_ok=True)
    f = d / hashlib.sha256(f"{sid}/{who}".encode()).hexdigest()[:16]
    last = int(f.read_text()) if f.exists() else 0
    new = [m for m in state["messages"] if m["n"] > last and m["to"] in {"all", who, sid} | tasks
           and (m["from"], m["session"]) != (who, sid) and now() - m["at"] < 86400
           and not (m["to"] == "all" and sid and m["session"] == sid and who == sid)]
    gone = {s for s, x in state["sessions"].items() if x["ended"]}
    if state["messages"] and state["messages"][-1]["n"] > last:
        f.write_text(str(state["messages"][-1]["n"]))
    return [{"from": m["from"], **({"session": m["session"]} if m["session"] not in (None, m["from"]) else {}), "to": m["to"],
             "at": iso(m["at"]), "text": m["text"], **({"sender_finished": True} if m["session"] in gone else {})} for m in new[-10:]]


def cmd_log(repo, a):
    sha, _ = repo.read_state()
    if not sha:
        return {"events": []}
    out = git("log", f"-n{a.n}", "--format=%cI%x09%s", sha, cwd=repo.common).out
    return {"events": [dict(zip(("at", "what"), l.split("\t", 1))) for l in out.splitlines()]}


def cmd_gc(repo, a):
    """Removes what has landed or been replaced. Never deletes unsaved work."""
    repo.fetch_target()
    reconcile(repo)
    _, state = repo.read_state()
    removed, kept = [], []
    trees = {w["branch"][11:]: w["path"] for w in repo.worktrees() if str(w.get("branch", "")).startswith("refs/heads/")}
    cwd = Path.cwd().resolve()
    for tid, t in state["tasks"].items():
        live = (t["claim"] or {}).get("branch")
        for b in t["branches"]:
            if b == live:
                continue
            tip = repo.rev(f"refs/heads/{b}")
            safe = tip and (repo.is_ancestor(tip, repo.target_ref) or t.get("merged_elsewhere")
                            or (t["resume"] and repo.is_ancestor(tip, t["resume"]))
                            or any(repo.is_ancestor(tip, f"refs/heads/{o}") for o in t["branches"]
                                   if o != b and repo.rev(f"refs/heads/{o}")))
            path = trees.get(b)
            if path and Path(path).is_dir():
                p = Path(path).resolve()
                if p == cwd or p in cwd.parents:
                    kept.append({"path": path, "why": "you are inside it: cd elsewhere"})
                    continue
                files = dirty(path)
                if files and not already_saved(repo, t, b, Path(path)):
                    kept.append({"path": path, "why": "uncommitted changes"})
                    continue
                root = repo.wt_root.resolve()
                if root not in p.parents:  # worktree created by the host tool (claim --here)
                    if not files:
                        git("switch", "-q", "--detach", cwd=path, check=False)
                    kept.append({"path": path, "why": "created by another tool: that tool must remove it"})
                else:
                    r = git("worktree", "remove", *(["--force"] if files else []), path, cwd=repo.common, check=False)
                    if not r.ok:
                        kept.append({"path": path, "why": r.err})
                        continue
                    removed.append(path)
            if t["status"] != "landed":
                continue  # the branch stays readable until the task is closed
            if safe:
                git("branch", "-q", "-D", b, cwd=repo.common, check=False)
            elif tip:
                kept.append({"branch": b, "why": "contains commits that have not landed"})
        if t["status"] == "landed":
            git("update-ref", "-d", f"refs/git-expert/saved/{tid}", cwd=repo.common, check=False)
    git("worktree", "prune", cwd=repo.common)
    logs, old = repo.private / "logs", time.time() - 14 * 86400
    for f in logs.glob("*.log") if logs.is_dir() else []:
        if f.stat().st_mtime < old:
            f.unlink()
    return {"removed": removed, "kept": kept, "next": next_step(state, repo.session)}


def already_saved(repo, t, branch, path):
    """Is the uncommitted content exactly what was snapshotted, and is that commit kept?"""
    sha = t["saves"].get(branch)
    if not sha or not repo.rev(sha):
        return False
    if not (repo.is_ancestor(sha, repo.target_ref) or (t["resume"] and repo.is_ancestor(sha, t["resume"]))):
        return False

    def tree(c):
        return git("rev-parse", f"{c}^{{tree}}", cwd=repo.common).line
    return tree(snapshot(repo, path, "gc")) == tree(sha)


def cmd_doctor(repo, a):
    """Read-only diagnosis."""
    bad, warn = [], []
    v = git_version()
    if v < (2, 38):
        warn.append(f"git {v[0]}.{v[1]}: conflict forecasts unavailable (needs 2.38+). Landing is still safe.")
    if repo.ident():
        warn.append("user.name / user.email missing: an '@localhost' identity will be used")
    if git("rev-parse", "--is-shallow-repository", cwd=repo.common).line == "true":
        bad.append("shallow clone: common ancestors are wrong. git fetch --unshallow")
    if (repo.main / ".gitmodules").exists():
        warn.append("submodules: git worktree handles them poorly, initialise them in setup")
    if os.name == "nt" and git("config", "core.longpaths", cwd=repo.common, check=False).line != "true":
        warn.append("Windows: git config core.longpaths true avoids failures on node_modules")
    for f in list(repo.common.glob("*.lock")) + list(repo.common.glob("worktrees/*/index.lock")) + \
            list((repo.common / "refs").rglob("*.lock")):
        with contextlib.suppress(OSError):
            age = int(time.time() - f.stat().st_mtime)
            if age > 600:
                bad.append(f"old git lock ({age // 60} min): {f}. Check that no git is running before deleting it")
    try:
        cfg = repo.cfg
        if not cfg["gates"] and not cfg["allow_no_gates"]:
            bad.append("no gate configured: land will refuse")
        _, state = repo.read_state()
        known = {b for t in state["tasks"].values() for b in t["branches"]}
        for i, t in state["tasks"].items():
            c = t["claim"]
            if t["status"] == "active" and not alive(t):
                warn.append(f"'{i}': claim expired ({c['agent']}), the next claim will take it over")
            if alive(t) and c["host"] == socket.gethostname() and not Path(c["path"]).is_dir():
                bad.append(f"'{i}': worktree is gone {c['path']}. release {i} --force")
        root = repo.wt_root.resolve()
        for w in repo.worktrees()[1:]:
            b, p = str(w.get("branch", ""))[11:], Path(w["path"]).resolve()
            if p.name.startswith("_land-") and root in p.parents and not state["landing"]:
                warn.append(f"leftover from an interrupted landing: git worktree remove --force \"{p}\"")
            elif b.startswith(cfg["branch_prefix"]) and b not in known:
                warn.append(f"worktree not in the plan: {p}")
    except Fail as e:
        bad.append(e.message)
    return {"version": VERSION, "git": ".".join(map(str, v)), "target": repo.target_ref, "main": str(repo.main),
            "problems": bad, "warnings": warn, "next": "fix problems first" if bad else "nothing to do"}


# ------------------------------------------------------------------- CLI --

def build_parser():
    p = argparse.ArgumentParser(prog="git_expert.py", description="Several agents, one repository, no collisions.",
                                epilog="Codes: 0 ok, 1 error, 2 usage, 3 wait, 4 all done, 5 scope, 6 conflict, "
                                       "7 gate failed, 8 human approval, 9 claim lost, 10 target obstructed, 11 stuck.")
    p.add_argument("--repo", default=".", help="repository or worktree folder (default: current folder)")
    p.add_argument("--session", help="your session name (or the GIT_EXPERT_SESSION variable)")
    p.add_argument("--text", action="store_true", help="readable output instead of JSON")
    p.add_argument("--version", action="version", version=VERSION)
    s = p.add_subparsers(dest="cmd", required=True, metavar="COMMAND")

    def add(name, fn, help):
        q = s.add_parser(name, help=help, description=help)
        q.set_defaults(fn=fn)
        return q
    q = add("init", cmd_init, "configures the repository, or joins an existing configuration")
    q.add_argument("--target"), q.add_argument("--remote")
    q.add_argument("--gate", action="append", help="gate command (repeatable)")
    q.add_argument("--setup", action="append", help="worktree setup command (repeatable)")
    q.add_argument("--commit", action="store_true", help="commits the configuration on the target")
    q = add("plan", cmd_plan, "adds or updates tasks (JSON, '-' for stdin)")
    q.add_argument("file"), q.add_argument("--dry-run", action="store_true")
    q.add_argument("--update", action="store_true", help="allows changing existing tasks")
    q = add("claim", cmd_claim, "claims a task and creates its worktree")
    q.add_argument("task", nargs="?"), q.add_argument("--next", action="store_true")
    q.add_argument("--agent"), q.add_argument("--wait", type=float, default=0, metavar="S")
    q.add_argument("--here", action="store_true", help="uses the current worktree, created by the host tool")
    q.add_argument("--no-setup", action="store_true")
    q.add_argument("--new", metavar="ID", help="creates the task and claims it, without a plan file")
    q.add_argument("--title"), q.add_argument("--scope", nargs="+"), q.add_argument("--accept", nargs="+")
    q.add_argument("--any", action="store_true", help="other sessions' tasks too")
    q = add("scope", cmd_scope, "extends the claimed scope")
    q.add_argument("--add", nargs="+", required=True)
    q.add_argument("--wait", type=float, default=0, metavar="S", help="wait if the scope is taken (600 max)")
    add("check", cmd_check, "checks scope, secrets and upcoming conflicts, changing nothing")
    q = add("commit", cmd_commit, "commits the whole worktree after a scope check")
    q.add_argument("-m", "--message", required=True)
    q = add("sync", cmd_sync, "merges the target into the task's branch")
    q.add_argument("--wait-for", metavar="TASK", help="first wait for this task to land")
    q.add_argument("--wait", type=float, default=90, metavar="S", help="maximum wait (default 90, 600 max)")
    q = add("land", cmd_land, "tests the merged code, then moves the target forward")
    q.add_argument("--wait", type=float, default=60, metavar="S", help="wait for the slot (default 60)")
    q = add("show", cmd_show, "details of a task and its work, whatever its status")
    q.add_argument("task")
    q = add("session", cmd_session, "opens, lists, closes or takes over an agent session")
    q.add_argument("action", choices=("start", "list", "end", "adopt")), q.add_argument("name", nargs="?")
    q.add_argument("--goal"), q.add_argument("--force", action="store_true")
    q = add("msg", cmd_msg, "message to a session, an agent, a task or everyone")
    q.add_argument("body", metavar="TEXT"), q.add_argument("--to", default="all")
    q = add("inbox", cmd_inbox, "reads messages, waiting for an answer if needed")
    q.add_argument("--wait", type=float, default=0, metavar="S")
    q = add("approve", cmd_approve, "human approval for protected files")
    q.add_argument("task"), q.add_argument("--by", required=True)
    q = add("complete", cmd_complete, "closes a task merged through a PR")
    q.add_argument("task"), q.add_argument("--merged-as", required=True, metavar="SHA")
    for name, fn, h in (("release", cmd_release, "gives the task back, work saved"),
                        ("block", cmd_block, "sets the task aside with a reason")):
        q = add(name, fn, h)
        q.add_argument("task", nargs="?"), q.add_argument("--force", action="store_true")
        if name == "block":
            q.add_argument("--reason", required=True)
    q = add("reopen", cmd_reopen, "reopens a blocked task")
    q.add_argument("task"), q.add_argument("--fresh", action="store_true", help="starts from the target, without the old work")
    add("heartbeat", cmd_heartbeat, "extends the claim")
    q = add("status", cmd_status, "overview")
    q.add_argument("--radar", action="store_true", help="looks for conflicts between active branches")
    q = add("log", cmd_log, "event log")
    q.add_argument("-n", type=int, default=30)
    add("gc", cmd_gc, "removes landed worktrees and branches")
    add("doctor", cmd_doctor, "read-only diagnosis")
    return p


def render_text(out):
    if "tasks" in out and "counts" in out:
        lines = [f"{out['goal'] or 'Plan'}  [{', '.join(f'{k} {v}' for k, v in out['counts'].items())}]"]
        w = max((len(r["id"]) for r in out["tasks"]), default=0)
        for r in out["tasks"]:
            more = r.get("reason") or (f"{r['agent']}, silent {r['silent_min']} min, expires in {r['expires_in_min']} min"
                                       if r.get("agent") else "") \
                or ", ".join(dict.fromkeys(r.get("waits_for", []) + r.get("scope_held_by", []))) or r.get("commit", "")[:12]
            more = (f"[{r['session']}] " if r.get("session") else "") + more.splitlines()[0] if more else more
            lines.append(f"  {r['id']:<{w}}  {r['status']:<8}  {more}")
        for x in out.get("radar") or []:
            lines.append(f"  expected conflict {' / '.join(x['tasks'])}: {', '.join(x['files'])}")
        for x in out.get("sessions", []):
            lines.append(f"  session {x['session']} ({x['state']}, silent {x['silent_min']} min): {x['goal']}")
        for x in out.get("outside_edits", []):
            lines.append(f"  outside the tool: {x['count']} file(s) in {x['path']}: {', '.join(x['files'][:4])}")
        for x in out.get("inbox", []):
            lines.append(f"  message from {x['from']}: {x['text']}")
        return "\n".join(lines)
    if "events" in out:
        return "\n".join(f"{e['at']}  {e['what']}" for e in out["events"])
    return "\n".join(f"{k}: {v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)}" for k, v in out.items())


def main(argv=None):
    for st in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError):
            st.reconfigure(encoding="utf-8", errors="replace")
    a = build_parser().parse_args(argv)
    repo = None
    try:
        repo = Repo(a.repo)
        ident = repo.gitdir / IDENTITY
        repo.session = a.session or os.environ.get("GIT_EXPERT_SESSION") or \
            (json.loads(ident.read_text("utf-8")).get("session") if ident.exists() else None)
        if repo.session and not NAME_RE.match(repo.session):
            raise Fail(USAGE, "session name: letters, digits, . _ @ -")
        out, code = {"ok": True, **a.fn(repo, a)}, OK
    except Fail as e:
        out, code = {"ok": False, "code": e.code, "error": e.message, **e.data}, e.code
        if e.next:
            out["next"] = e.next
    except FileNotFoundError as e:
        out, code = {"ok": False, "code": ERROR, "error": f"not found: {e.filename}"}, ERROR
    except KeyboardInterrupt:
        out, code = {"ok": False, "code": ERROR, "error": "interrupted"}, ERROR
    if repo and a.cmd in ("session", "plan", "claim", "scope", "check", "commit", "sync", "land", "heartbeat", "status"):
        with contextlib.suppress(Fail, OSError, ValueError):
            mail = inbox(repo, out)
            if mail:
                out["inbox"] = mail
    try:
        print(render_text(out) if a.text else json.dumps(out, indent=1, ensure_ascii=False))
        sys.stdout.flush()
    except BrokenPipeError:
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
    return code


if __name__ == "__main__":
    sys.exit(main())
