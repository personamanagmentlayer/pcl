"""Integration tests: real repositories, real concurrent processes.  python tests/test_git_expert.py"""
import json, os, random, shutil, signal, subprocess, sys, tempfile, threading, time, unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "git_expert.py"
sys.path.insert(0, str(SCRIPT.parent))
sys.dont_write_bytecode = True
import git_expert as ge  # noqa: E402

ENV = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "PYTHONDONTWRITEBYTECODE": "1"}
PY = f'"{sys.executable}"'


def sh(*a, cwd, ok=True):
    p = subprocess.run(["git", *a], cwd=cwd, env=ENV, capture_output=True, text=True)
    if ok and p.returncode:
        raise AssertionError(f"git {a}: {p.stderr}")
    return p.stdout.strip()


def gx(cwd, *a, stdin=None, env=None):
    p = subprocess.run([sys.executable, str(SCRIPT), *map(str, a)], cwd=cwd, env={**ENV, **(env or {})},
                       input=stdin, capture_output=True, text=True, encoding="utf-8")
    try:
        return p.returncode, json.loads(p.stdout)
    except ValueError:
        raise AssertionError(f"{a} -> {p.returncode}\n{p.stdout}\n{p.stderr}")


class Base(unittest.TestCase):
    gates = [f"{PY} check.py"]

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="gx é "))  # space and accent on purpose
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.repo = self.tmp / "project"
        self.repo.mkdir()
        sh("init", "-q", "-b", "main", cwd=self.repo)
        sh("config", "user.name", "T", cwd=self.repo), sh("config", "user.email", "t@t", cwd=self.repo)
        self.write(self.repo, "check.py", "import pathlib,sys\nsys.exit(any('BAD' in p.read_text() for p in pathlib.Path('src').rglob('*.txt')))\n")
        self.write(self.repo, "src/base.txt", "a\nb\nc\n")
        self.write(self.repo, ".gitignore", ".env.local\n")
        sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "base", cwd=self.repo)

    def write(self, root, name, text):
        p = Path(root) / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")

    def init(self, *extra, **cfg):
        code, out = gx(self.repo, "init", "--commit", *[x for g in self.gates for x in ("--gate", g)], *extra)
        self.assertEqual(code, 0, out)
        if cfg:
            f = self.repo / ".git-expert.json"
            f.write_text(json.dumps({**json.loads(f.read_text("utf-8")), **cfg}), encoding="utf-8")
            sh("commit", "-qam", "cfg", cwd=self.repo)

    def plan(self, *tasks, want=0):
        ts = [{"title": t["id"], **t} for t in tasks]
        code, out = gx(self.repo, "plan", "-", stdin=json.dumps({"goal": "g", "tasks": ts}))
        self.assertEqual(code, want, out)
        return out

    def claim(self, *a, want=0, cwd=None, agent="a1"):
        code, out = gx(cwd or self.repo, "claim", *a, "--agent", agent)
        self.assertEqual(code, want, out)
        return Path(out["worktree"]) if want == 0 else out

    def run_ok(self, cwd, *a, want=0):
        code, out = gx(cwd, *a)
        self.assertEqual(code, want, out)
        return out

    def expire(self, tid):
        r = ge.Repo(self.repo)
        r.transact(lambda s: s["tasks"][tid]["claim"].update(until=1), "test: expire")

    def state(self):
        return ge.Repo(self.repo).read_state()[1]


class Globs(unittest.TestCase):
    def test_overlap(self):
        for a, b, want in [("src/a/**", "src/b/**", 0), ("src/**", "src/b/c.ts", 1), ("src/a", "src/a/x.ts", 1),
                           ("src/ab", "src/a", 0), ("**/*.md", "docs/**", 1), ("src/*.ts", "src/a/b.ts", 0),
                           ("src/*.ts", "src/x?.ts", 1), ("a*c", "ab*", 1), ("a*c", "b*", 0), ("**", "x", 1),
                           ("SRC/A", "src/a", 1), ("app/[id]/page.tsx", "app/i/page.tsx", 0), ("*.json", "package.json", 1),
                           ("**/x/**", "a/b/x/c", 1), ("a/**/z", "a/z", 1), ("a/**/z", "b/**", 0)]:
            self.assertEqual(ge.globs_overlap(a, b), bool(want), (a, b))
            self.assertEqual(ge.globs_overlap(b, a), bool(want), (b, a))

    def test_match_agrees_with_overlap(self):
        rnd = random.Random(7)
        for _ in range(4000):
            path = "/".join(rnd.choice(["a", "b", "ab", "abc"]) for _ in range(rnd.randint(1, 4)))
            pat = "/".join(rnd.choice(["a", "b", "a*", "*b", "**", "?b", "*"]) for _ in range(rnd.randint(1, 4)))
            m = ge.path_matches(path, pat)
            if m:
                self.assertTrue(ge.globs_overlap(path, pat), (path, pat))

    def test_bad_scope(self):
        for p in ("/abs", "../x", "C:/x", "a/{b,c}"):
            with self.assertRaises(ge.Fail):
                ge.norm_scope([p])


class Flow(Base):
    def test_happy_path(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/one/"]}, {"id": "two", "scope": ["src/two/**"], "deps": ["one"]})
        wt = self.claim("--next")
        self.claim("--next", want=3, agent="a2")
        self.write(wt, "src/one/x.txt", "hello\n")
        self.assertEqual(self.run_ok(wt, "check")["next"], "commit")
        self.run_ok(wt, "commit", "-m", "feat: one")
        out = self.run_ok(wt, "land")
        self.assertEqual((self.repo / "src/one/x.txt").read_text(), "hello\n")   # the main folder follows
        self.assertEqual(sh("status", "--porcelain", cwd=self.repo), "")
        self.assertIn("Agent-Task: one", sh("log", "-1", "--format=%B", cwd=self.repo))
        self.assertTrue(self.run_ok(wt, "land")["already"])                       # idempotent
        self.assertEqual(self.run_ok(self.repo, "gc")["removed"], [str(wt)])
        wt2 = self.claim("--next", agent="a2")
        self.assertTrue((wt2 / "src/one/x.txt").exists())                         # starts from the current target
        self.write(wt2, "src/two/y.txt", "y\n")
        self.run_ok(wt2, "commit", "-m", "two"), self.run_ok(wt2, "land")
        self.claim("--next", want=4)
        sh("revert", "--no-edit", "-m", "1", out["commit"], cwd=self.repo)
        self.assertFalse((self.repo / "src/one/x.txt").exists())

    def test_scope_is_enforced_even_with_raw_git(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/one/**"]}, {"id": "two", "scope": ["src/two/**"]})
        wt, wt2 = self.claim("one"), self.claim("two", agent="a2")
        self.write(wt, "src/two/z.txt", "z")
        self.assertEqual(self.run_ok(wt, "commit", "-m", "x", want=5)["files"], ["src/two/z.txt"])
        sh("add", "-A", cwd=wt), sh("commit", "-qm", "bypass", cwd=wt)
        self.run_ok(wt, "land", want=5)
        self.assertEqual(self.run_ok(wt, "scope", "--add", "src/two", want=5)["collisions"][0]["task"], "two")
        self.run_ok(wt2, "release")
        self.run_ok(wt, "scope", "--add", "src/two"), self.run_ok(wt, "land")

    def test_rename_out_of_scope_detected(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/one/**"]})
        wt = self.claim("one")
        (wt / "src/one").mkdir()
        sh("mv", "src/base.txt", "src/one/base.txt", cwd=wt)
        self.assertEqual(self.run_ok(wt, "commit", "-m", "x", want=5)["files"], ["src/base.txt"])

    def test_semantic_conflict_blocked_by_gate_on_merged_tree(self):
        """Two branches green on their own, clean text merge, wrong result."""
        self.write(self.repo, "check.py", "import pathlib as p,sys\nd=p.Path('src/def.txt').read_text().strip()\n"
                   "sys.exit(any(f.read_text().strip()!=d for f in p.Path('src').glob('use*.txt')))\n")
        self.write(self.repo, "src/def.txt", "old\n"), self.write(self.repo, "src/use1.txt", "old\n")
        sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "s", cwd=self.repo)
        self.init()
        self.plan({"id": "ren", "scope": ["src/def.txt", "src/use1.txt"]}, {"id": "add", "scope": ["src/use2.txt"]})
        a, b = self.claim("ren"), self.claim("add", agent="a2")
        self.write(a, "src/def.txt", "new\n"), self.write(a, "src/use1.txt", "new\n"), self.write(b, "src/use2.txt", "old\n")
        self.run_ok(a, "commit", "-m", "r"), self.run_ok(b, "commit", "-m", "a")
        self.run_ok(a, "land")
        before = sh("rev-parse", "main", cwd=self.repo)
        out = self.run_ok(b, "land", want=7)
        self.assertEqual((out["failures"], before), ("1/3", sh("rev-parse", "main", cwd=self.repo)))
        self.run_ok(b, "sync"), self.write(b, "src/use2.txt", "new\n")
        self.run_ok(b, "commit", "-m", "fix"), self.run_ok(b, "land")

    def test_conflict_resolution(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/base.txt"]})
        wt = self.claim("one")
        self.write(wt, "src/base.txt", "a\nAGENT\nc\n"), self.run_ok(wt, "commit", "-m", "x")
        self.write(self.repo, "src/base.txt", "a\nHUMAN\nc\n"), self.write(self.repo, "other.txt", "out of scope")
        sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "human", cwd=self.repo)
        self.assertEqual(self.run_ok(wt, "land", want=6)["files"], ["src/base.txt"])
        self.run_ok(wt, "sync", want=6)
        self.run_ok(wt, "commit", "-m", "m", want=6)                 # unresolved
        sh("add", "-A", cwd=wt), self.run_ok(wt, "commit", "-m", "m", want=6)  # markers left
        self.write(wt, "src/base.txt", "a\nAGENT+HUMAN\nc\n"), sh("add", "src/base.txt", cwd=wt)
        self.run_ok(wt, "commit", "-m", "merge"), self.run_ok(wt, "land")
        self.assertIn("AGENT+HUMAN", (self.repo / "src/base.txt").read_text())

    def test_failures_block_the_task(self):
        self.init(max_failures=2)
        self.plan({"id": "one", "scope": ["src/one.txt"]}, {"id": "two", "scope": ["x"], "deps": ["one"]})
        wt = self.claim("one")
        self.write(wt, "src/one.txt", "BAD"), self.run_ok(wt, "commit", "-m", "x")
        self.run_ok(wt, "land", want=7)
        self.assertEqual(self.run_ok(wt, "land", want=7)["status"], "blocked")
        self.run_ok(wt, "land", want=9)
        self.assertIn("one", self.claim("--next", want=11)["waiting_on"])
        self.run_ok(self.repo, "reopen", "one")
        wt2 = self.claim("--next")
        self.assertEqual((wt2 / "src/one.txt").read_text(), "BAD")    # the work is kept
        self.write(wt2, "src/one.txt", "ok"), self.run_ok(wt2, "commit", "-m", "y"), self.run_ok(wt2, "land")
        self.assertEqual(len(self.run_ok(self.repo, "gc")["removed"]), 2)

    def test_dead_agent_is_replaced_and_zombie_fenced(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/one/**"]})
        old = self.claim("one")
        self.write(old, "src/one/a.txt", "committed"), self.run_ok(old, "commit", "-m", "x")
        self.write(old, "src/one/b.txt", "uncommitted")
        self.expire("one")
        new = self.claim("--next", agent="a2")
        self.assertNotEqual(old, new)
        self.assertEqual((new / "src/one/b.txt").read_text("utf-8"), "uncommitted")
        self.write(old, "src/one/b.txt", "zombie")
        for c in (["commit", "-m", "z"], ["land"], ["heartbeat"], ["scope", "--add", "q"], ["release"]):
            self.run_ok(old, *c, want=9)
        self.run_ok(new, "land")
        self.assertEqual((self.repo / "src/one/b.txt").read_text("utf-8"), "uncommitted")
        kept = self.run_ok(self.repo, "gc")["kept"]                  # the zombie's write is not destroyed
        self.assertIn(str(old), [k.get("path") for k in kept])
        self.write(old, "src/one/b.txt", "uncommitted")
        self.assertIn(str(old), self.run_ok(self.repo, "gc")["removed"])

    def test_late_owner_keeps_task_if_nobody_took_it(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/one.txt"]})
        wt = self.claim("one"), self.expire("one")
        self.write(wt[0], "src/one.txt", "ok"), self.run_ok(wt[0], "commit", "-m", "x"), self.run_ok(wt[0], "land")

    def test_human_dirty_checkout_is_never_damaged(self):
        self.init()
        self.plan({"id": "one", "scope": ["src/base.txt"]})
        wt = self.claim("one")
        self.write(wt, "src/base.txt", "agent\n"), self.run_ok(wt, "commit", "-m", "x")
        self.write(self.repo, "src/base.txt", "human in progress\n")
        before = sh("rev-parse", "main", cwd=self.repo)
        self.run_ok(wt, "land", want=10)
        self.assertEqual((self.repo / "src/base.txt").read_text(), "human in progress\n")
        self.assertEqual(before, sh("rev-parse", "main", cwd=self.repo))
        sh("checkout", "--", "src/base.txt", cwd=self.repo), self.write(self.repo, "note.txt", "private")
        self.run_ok(wt, "land")
        self.assertEqual((self.repo / "note.txt").read_text(), "private")

    def test_protected_needs_approval_bound_to_content(self):
        self.init()
        self.plan({"id": "ci", "scope": [".github/**"]})
        wt = self.claim("ci")
        self.write(wt, ".github/workflows/x.yml", "a"), self.run_ok(wt, "commit", "-m", "x")
        self.run_ok(wt, "land", want=8), self.run_ok(self.repo, "approve", "ci", "--by", "J")
        self.write(wt, ".github/workflows/x.yml", "b"), self.run_ok(wt, "commit", "-m", "y")
        self.run_ok(wt, "land", want=8), self.run_ok(self.repo, "approve", "ci", "--by", "J"), self.run_ok(wt, "land")

    def test_agent_cannot_weaken_its_own_gate(self):
        self.init(protected=[])
        self.plan({"id": "x", "scope": ["**"]})
        wt = self.claim("x")
        cfg = json.loads((wt / ".git-expert.json").read_text("utf-8"))
        self.write(wt, ".git-expert.json", json.dumps({**cfg, "gates": ["exit 0"]})), self.write(wt, "src/b.txt", "BAD")
        self.run_ok(wt, "commit", "-m", "x"), self.run_ok(wt, "land", want=7)

    def test_secret_and_include(self):
        self.write(self.repo, ".worktreeinclude", ".env.local\n"), self.write(self.repo, ".env.local", "K=1")
        sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "i", cwd=self.repo)
        self.init()
        self.plan({"id": "x", "scope": ["**"]})
        wt = self.claim("x")
        self.assertEqual((wt / ".env.local").read_text(), "K=1")
        self.write(wt, "app/.env", "S"), self.write(wt, "app/.env.example", "ok")
        self.assertEqual(self.run_ok(wt, "commit", "-m", "x", want=5)["files"], ["app/.env"])

    def test_plan_errors_and_waves(self):
        self.init()
        self.plan({"id": "a", "scope": ["x"], "deps": ["b"]}, {"id": "b", "scope": ["y"], "deps": ["a"]}, want=2)
        self.plan({"id": "a", "scope": ["x"], "deps": ["zz"]}, want=2)
        self.plan({"id": "A b", "scope": ["x"]}, want=2)
        self.assertEqual(self.state()["tasks"], {})
        out = self.plan({"id": "a", "scope": ["x"]}, {"id": "b", "scope": ["x/y"]}, {"id": "c", "scope": ["x"], "deps": ["a", "b"]})
        self.assertEqual((out["waves"], len(out["serialised"])), ([["a", "b"], ["c"]], 1))

    def test_claim_base_is_read_after_reservation(self):
        """The target moves during the claim: the worktree must start from the new one."""
        self.init()
        self.plan({"id": "a", "scope": ["src/base.txt"]})
        repo, real = ge.Repo(self.repo), ge.Repo.transact

        def slow(me, fn, msg):
            self.write(self.repo, "src/base.txt", "new\n"), sh("commit", "-qam", "concurrent", cwd=self.repo)
            repo.transact = lambda *x: real(repo, *x)
            return real(repo, fn, msg)
        repo.transact = lambda *x: slow(repo, *x)
        out = ge.cmd_claim(repo, ge.build_parser().parse_args(["claim", "a", "--agent", "x"]))
        self.assertEqual((Path(out["worktree"]) / "src/base.txt").read_text(), "new\n")

    def test_here_uses_host_worktree(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        host = self.tmp / "host"
        sh("worktree", "add", "-q", "--detach", str(host), cwd=self.repo)
        wt = self.claim("--next", "--here", cwd=host)
        self.write(wt, "src/a.txt", "ok"), self.run_ok(wt, "commit", "-m", "x"), self.run_ok(wt, "land")
        self.run_ok(self.repo, "gc")
        self.assertTrue(host.is_dir())
        self.claim("--next", "--here", want=2, cwd=self.repo)

    def test_no_gate_refuses(self):
        self.gates = []
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x"), self.run_ok(wt, "land", want=2)

    def test_gate_timeout_kills_tree(self):
        self.gates = [f'{PY} -c "import time;time.sleep(60)"']
        self.init(gate_timeout=1)
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x")
        t0 = time.time()
        self.assertEqual(self.run_ok(wt, "land", want=7)["gates"][-1]["code"], "timeout")
        self.assertLess(time.time() - t0, 20)

    @unittest.skipUnless(ge.git_version() >= (2, 38), "merge-tree --write-tree")
    def test_radar(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/base.txt"]}, {"id": "b", "scope": ["src/b.txt"]})
        a, b = self.claim("a"), self.claim("b", agent="a2")
        for w, v in ((a, "A"), (b, "B")):
            self.write(w, "src/base.txt", f"a\n{v}\nc\n"), sh("add", "-A", cwd=w), sh("commit", "-qm", v, cwd=w)
        self.assertEqual(self.run_ok(self.repo, "status", "--radar")["radar"], [{"tasks": ["a", "b"], "files": ["src/base.txt"]}])


class Sessions(Base):
    """Several independent sessions, no shared orchestrator."""

    def s(self, sid, *a, want=0, stdin=None, cwd=None):
        code, out = gx(cwd or self.repo, "--session", sid, *a, stdin=stdin)
        self.assertEqual(code, want, out)
        return out

    def splan(self, sid, *tasks, want=0, extra=()):
        ts = [{"title": t["id"], **t} for t in tasks]
        return self.s(sid, "plan", "-", *extra, stdin=json.dumps({"goal": f"goal {sid}", "tasks": ts}), want=want)

    def test_plans_do_not_clobber_each_other(self):
        self.init()
        self.splan("A", {"id": "tests", "scope": ["src/a.txt"]})
        self.assertIn("session A", self.splan("B", {"id": "tests", "scope": ["src/b.txt"]}, want=2)["error"])
        self.splan("B", {"id": "b-tests", "scope": ["src/a.txt"]})
        st = self.state()
        self.assertEqual((st["tasks"]["tests"]["scope"], st["sessions"]["A"]["goal"], st["sessions"]["B"]["goal"]),
                         (["src/a.txt"], "goal A", "goal B"))

    def test_same_id_without_session_needs_update(self):
        self.init()
        self.plan({"id": "a", "scope": ["x"]})
        self.plan({"id": "a", "scope": ["y"]}, want=2)
        self.plan({"id": "a", "scope": ["x"]})                      # reapplying the same plan stays allowed

    def test_overlap_across_sessions_is_reported_and_serialised(self):
        self.init()
        self.splan("A", {"id": "a1", "scope": ["src/**"]})
        out = self.splan("B", {"id": "b1", "scope": ["src/b.txt"]})
        self.assertEqual(out["serialised"][0]["sessions"], ["A", "B"])
        self.assertEqual(out["other_sessions"][0]["goal"], "goal A")
        self.assertEqual(self.s("A", "claim", "--next", "--agent", "x")["task"]["id"], "a1")
        self.assertEqual(self.s("B", "claim", "--next", "--agent", "x", want=3)["active"][0]["session"], "A")

    def test_claim_stays_in_its_session(self):
        self.init()
        self.splan("A", {"id": "a1", "scope": ["src/a.txt"]})
        self.splan("B", {"id": "b1", "scope": ["src/b.txt"]})
        self.s("B", "claim", "a1", want=2)
        wt = Path(self.s("B", "claim", "--next", "--agent", "x")["worktree"])
        self.write(wt, "src/b.txt", "b"), self.run_ok(wt, "commit", "-m", "b"), self.run_ok(wt, "land")
        self.assertIn("Agent-Session: B", sh("log", "-1", "--format=%B", cwd=self.repo))
        done = self.s("B", "claim", "--next", want=4)               # its session is done, the project is not
        self.assertEqual(done["other_sessions_need_help"], "A")
        self.assertEqual(self.s("B", "claim", "--next", "--any")["task"]["id"], "a1")

    def test_adopt_dead_session(self):
        self.init()
        self.splan("A", {"id": "a1", "scope": ["src/a.txt"]}, {"id": "a2", "scope": ["src/a2.txt"]})
        old = Path(self.s("A", "claim", "a1", "--agent", "x")["worktree"])
        self.write(old, "src/a.txt", "half")
        self.s("B", "session", "adopt", "A", want=2)                # still active
        self.s("A", "session", "end", want=3)
        self.expire("a1")
        ge.Repo(self.repo).transact(lambda s: (s["sessions"]["A"].update(seen=1), s["tasks"]["a1"]["claim"].update(seen=1)), "t")
        self.assertEqual(sorted(self.s("B", "session", "adopt", "A")["adopted"]), ["a1", "a2"])
        got = self.s("B", "claim", "a1", "--agent", "y")
        self.assertEqual((got["previous"]["agent"], got["previous"]["files"]), ("x", ["src/a.txt"]))
        self.assertEqual((Path(got["worktree"]) / "src/a.txt").read_text("utf-8"), "half")

    def test_adopt_force_transfers_running_work_at_once(self):
        self.init()
        old = Path(self.s("A", "claim", "--new", "a1", "--title", "A", "--scope", "src/a.txt")["worktree"])
        self.write(old, "src/a.txt", "half")
        self.s("B", "session", "adopt", "A", "--force")
        got = self.s("B", "claim", "--next")
        self.assertEqual((Path(got["worktree"]) / "src/a.txt").read_text("utf-8"), "half")
        self.run_ok(old, "commit", "-m", "zombie", want=9)
        self.write(self.repo, "src/z.txt", "z"), sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "z", cwd=self.repo)
        wt = Path(got["worktree"])
        self.assertIn("wip", self.run_ok(wt, "sync")["next"])
        self.write(wt, "src/a.txt", "done"), self.run_ok(wt, "commit", "-m", "done"), self.run_ok(wt, "land")
        wc = Path(self.s("C", "claim", "--new", "c1", "--title", "C", "--scope", "src/c.txt")["worktree"])
        self.assertNotIn("wip", self.run_ok(wc, "sync")["next"])   # someone else's wip, from the target, raises no alarm

    def test_messages_reach_the_right_reader_once(self):
        self.init()
        self.splan("A", {"id": "a1", "scope": ["src/a.txt"]})
        self.splan("B", {"id": "b1", "scope": ["src/b.txt"]})
        wa = self.s("A", "claim", "a1", "--agent", "x")["worktree"]
        wb = self.s("B", "claim", "b1", "--agent", "x")["worktree"]  # same agent name, another session
        self.run_ok(wa, "msg", "prix() change", "--to", "B")
        self.assertNotIn("inbox", self.run_ok(wa, "check"))
        self.assertEqual(self.run_ok(wb, "check")["inbox"][0]["text"], "prix() change")
        self.assertNotIn("inbox", self.run_ok(wb, "check"))
        self.assertEqual(self.s("B", "status")["inbox"][0]["from"], "x")  # B's orchestrator gets it too
        self.run_ok(wa, "msg", "x", "--to", "unknown", want=2)

    def test_sessions_outside_the_tool_are_seen(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/base.txt"]}, {"id": "b", "scope": ["src/b.txt"]})
        other = self.repo / ".claude" / "worktrees" / "other"
        sh("worktree", "add", "-q", "-b", "worktree-other", str(other), cwd=self.repo)
        self.write(other, "src/base.txt", "unknown session\n")
        out = self.run_ok(self.repo, "claim", "a", "--agent", "x")
        self.assertEqual(out["outside_edits"][0]["files"], ["src/base.txt"])
        self.assertNotIn("outside_edits", self.run_ok(self.repo, "claim", "b", "--agent", "y"))
        self.assertTrue(self.run_ok(self.repo, "status")["outside_edits"])


class Lessons(Base):
    """Defects found by real agents."""

    def test_blocked_for_approval_is_not_a_dead_end(self):
        self.init()
        self.plan({"id": "ci", "scope": [".github/**"]})
        wt = self.claim("ci")
        self.write(wt, ".github/workflows/x.yml", "a"), self.run_ok(wt, "commit", "-m", "x"), self.run_ok(wt, "land", want=8)
        self.run_ok(wt, "block", "--reason", "approval"), self.run_ok(self.repo, "gc")
        self.assertIn("agent/ci-1", sh("branch", "--list", "agent/*", cwd=self.repo))   # quoted in the question
        self.assertEqual(self.run_ok(self.repo, "show", "ci")["protected"], [".github/workflows/x.yml"])
        self.assertEqual(self.run_ok(self.repo, "approve", "ci", "--by", "J")["status"], "todo")
        wt2 = self.claim("--next")
        self.run_ok(wt2, "sync"), self.run_ok(wt2, "land")

    def test_after_allows_parallel_work_but_orders_landing(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]}, {"id": "b", "scope": ["src/b.txt"], "after": ["a"]})
        a, b = self.claim("a"), self.claim("b", agent="a2")
        self.write(b, "src/b.txt", "b"), self.run_ok(b, "commit", "-m", "b"), self.run_ok(b, "land", want=3)
        self.assertEqual(self.state()["tasks"]["b"]["failures"], 0)
        self.run_ok(b, "sync", "--wait-for", "a", "--wait", "0", want=3)
        self.write(a, "src/a.txt", "a"), self.run_ok(a, "commit", "-m", "a"), self.run_ok(a, "land")
        self.assertEqual(self.run_ok(b, "check")["landed_since_start"][0]["what"], "Merge agent task 'a': a")
        self.run_ok(b, "sync", "--wait-for", "a"), self.run_ok(b, "land")
        self.plan({"id": "c", "scope": ["c"], "after": ["d"]}, {"id": "d", "scope": ["d"], "deps": ["c"]}, want=2)

    def test_scope_wait_gets_it_when_freed(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]}, {"id": "b", "scope": ["src/b.txt"]})
        a, b = self.claim("a"), self.claim("b", agent="a2")
        threading.Timer(1.5, lambda: gx(b, "release")).start()
        self.run_ok(a, "scope", "--add", "src/b.txt", "--wait", "30")

    def test_forced_release_reports_and_credits(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a", agent="alpha")
        self.write(wt, "src/a.txt", "mi")
        self.assertIn("release", self.claim("--next", want=3, agent="beta")["next"])
        sha = self.run_ok(self.repo, "release", "a", "--force")["saved"]
        self.assertIn("Agent: alpha", sh("log", "-1", "--format=%B", sha, cwd=self.repo))
        wt = self.claim("a", agent="beta")
        self.assertIn("wip", self.run_ok(wt, "sync")["next"])

    def test_compatible_local_edit_is_carried_not_committed(self):
        self.write(self.repo, "src/long.txt", "".join(f"{i}\n" for i in range(30)))
        sh("add", "-A", cwd=self.repo), sh("commit", "-qm", "l", cwd=self.repo)
        self.init()
        self.plan({"id": "a", "scope": ["src/long.txt"]}, {"id": "b", "scope": ["src/base.txt"]})
        wt = self.claim("a")
        f = wt / "src/long.txt"
        f.write_text(f.read_text() + "agent\n"), self.run_ok(wt, "commit", "-m", "x")
        main = self.repo / "src/long.txt"
        main.write_text("LEE\n" + main.read_text()), self.write(self.repo, "note.txt", "private")
        self.assertNotIn("main_folder_conflicts", self.run_ok(wt, "check"))
        self.assertEqual(self.run_ok(wt, "land")["local_edits_kept"], ["src/long.txt"])
        text = main.read_text()
        self.assertTrue(text.startswith("LEE\n") and text.endswith("agent\n"))
        self.assertNotIn("LEE", sh("show", "main:src/long.txt", cwd=self.repo))
        self.assertEqual(sh("status", "--porcelain", cwd=self.repo).split(), ["M", "src/long.txt", "??", "note.txt"])
        self.assertEqual(sh("stash", "list", cwd=self.repo), "")
        # real conflict: announced by check, refused by land, nothing moved
        wb = self.claim("b")
        self.write(wb, "src/base.txt", "agent\n"), self.run_ok(wb, "commit", "-m", "x")
        self.write(self.repo, "src/base.txt", "LEE\n")
        self.assertEqual(self.run_ok(wb, "check")["main_folder_conflicts"], ["src/base.txt"])
        before = sh("status", "--porcelain", cwd=self.repo)
        self.run_ok(wb, "land", want=10)
        self.assertEqual((before, (self.repo / "src/base.txt").read_text()), (sh("status", "--porcelain", cwd=self.repo), "LEE\n"))

    def test_single_request_shortcut(self):
        self.init()
        S = ("--session", "S")
        out = self.run_ok(self.repo, *S, "claim", "--new", "s-a", "--title", "A", "--scope", "src/a.txt", "--accept", "ok")
        self.assertEqual((out["agent"], out["task"]["accept"]), ("S", ["ok"]))
        wt = Path(out["worktree"])
        self.assertNotEqual(self.run_ok(self.repo, *S, "claim", "--new", "s-b", "--title", "B", "--scope", "src/b.txt")["agent"], "S")
        self.run_ok(self.repo, *S, "claim", "--new", "s-a", "--title", "other", "--scope", "x", want=2)
        self.run_ok(self.repo, *S, "claim", "--next", "--title", "x", want=2)
        self.run_ok(self.repo, "release", "s-b", "--force"), self.run_ok(self.repo, "block", "s-b", "--reason", "x")
        self.run_ok(self.repo, "--session", "T", "session", "start", "T")
        self.run_ok(self.repo, "--session", "T", "msg", "hello")
        self.run_ok(self.repo, "--session", "T", "session", "end")
        self.write(wt, "src/a.txt", "a")
        got = self.run_ok(wt, "commit", "-m", "a")["inbox"]
        self.assertEqual((len(got), got[0]["sender_finished"]), (1, True))
        self.run_ok(wt, "msg", "to everyone")
        self.assertNotIn("inbox", self.run_ok(self.repo, *S, "status"))   # no duplicate, and not its own message
        self.assertEqual(self.run_ok(wt, "inbox", "--wait", "0")["inbox"], [])

    def test_done_session_is_told_to_close(self):
        self.init()
        wt = Path(self.run_ok(self.repo, "--session", "S", "claim", "--new", "a", "--title", "A", "--scope", "src/a.txt")["worktree"])
        self.write(wt, "src/a.txt", "a"), self.run_ok(wt, "commit", "-m", "a")
        nxt = self.run_ok(wt, "land")["next"]
        self.assertTrue("session end" in nxt and "claim" not in nxt, nxt)

    def test_scope_add_tells_to_sync_when_file_moved(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/base.txt"]}, {"id": "b", "scope": ["src/b.txt"]})
        a, b = self.claim("a"), self.claim("b", agent="a2")
        self.write(a, "src/base.txt", "a2\n"), self.run_ok(a, "commit", "-m", "a"), self.run_ok(a, "land")
        self.assertEqual(self.run_ok(b, "scope", "--add", "src/base.txt")["changed_on_target"], ["src/base.txt"])

    def test_plan_keeps_the_session_goal(self):
        self.init()
        gx(self.repo, "session", "start", "S", "--goal", "full detail")
        gx(self.repo, "--session", "S", "plan", "-", stdin=json.dumps({"goal": "short", "tasks": [{"id": "a", "title": "a", "scope": ["a"]}]}))
        self.assertEqual(self.state()["sessions"]["S"]["goal"], "full detail")

    def test_gc_next_is_honest_when_done(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "a"), self.run_ok(wt, "commit", "-m", "a"), self.run_ok(wt, "land")
        self.assertIn("stop", self.run_ok(self.repo, "gc")["next"])

    def test_reads_state_written_by_1_0(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})

        def old(s):
            s.pop("sessions"), s.pop("messages")
            for t in s["tasks"].values():
                for k in ("session", "after", "last"):
                    t.pop(k)
        ge.Repo(self.repo).transact(old, "t")
        self.claim("a"), self.run_ok(self.repo, "status")


class Crash(Base):
    def test_kill_during_gates_then_recover(self):
        self.gates = [f'{PY} -c "import time,os;time.sleep(0 if os.path.exists(r\'{{0}}\') else 30)"']
        flag = Path(tempfile.gettempdir()) / f"gx-{os.getpid()}"
        self.gates = [self.gates[0].replace("{0}", str(flag))]
        self.addCleanup(lambda: flag.exists() and flag.unlink())
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x")
        p = subprocess.Popen([sys.executable, str(SCRIPT), "land"], cwd=wt, env=ENV, stdout=subprocess.DEVNULL)
        while not (self.state()["landing"] and list((self.repo / ".worktrees").glob("_land-*"))):
            time.sleep(0.05)
        time.sleep(0.5), p.kill(), p.wait()
        flag.write_text("")
        self.run_ok(wt, "land")
        self.assertTrue((self.repo / "src/a.txt").exists())

    def test_reconcile_after_death_between_target_and_state(self):
        self.init()
        self.plan({"id": "a", "scope": ["src/a.txt"]}, {"id": "b", "scope": ["src/b.txt"], "deps": ["a"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x")
        tip = sh("rev-parse", "HEAD", cwd=wt)
        ge.Repo(self.repo).transact(lambda s: s["tasks"]["a"].update(candidate=tip), "t")
        sh("merge", "-q", "--ff-only", tip, cwd=self.repo)
        self.claim("--next", agent="a2")
        self.assertEqual(self.state()["tasks"]["a"]["status"], "landed")


def worker(cwd, name, log, errs):
    """Simulated agent: claim -> work -> land loop until code 4."""
    rnd = random.Random(name)
    while not errs:
        code, out = gx(cwd, "claim", "--next", "--agent", name, "--wait", "20")
        if code == 4:
            return
        if code == 3:
            continue
        assert code == 0, out
        t0, wt, tid = time.time(), Path(out["worktree"]), out["task"]["id"]
        for f in out["task"]["scope"]:
            p = wt / f
            p.parent.mkdir(parents=True, exist_ok=True)
            with open(p, "a", encoding="utf-8") as fh:
                fh.write(f"{tid}\n")
        time.sleep(rnd.random() * 0.2)
        t1 = time.time()
        code, r = gx(wt, "commit", "-m", tid)
        assert code == 0, r
        for _ in range(50):
            code, r = gx(wt, "land")
            if code != 3:
                break
        assert code == 0, r
        log.append((tid, out["task"]["scope"], t0, t1, name))


class Swarm(Base):
    N, T = 8, 24

    def swarm(self, dirs):
        tasks = [{"id": f"t{i}", "scope": [f"src/own{i}.txt"] + (["src/shared.txt"] if i % 3 == 0 else []),
                  "deps": [f"t{i-8}"] if i >= 8 else []} for i in range(self.T)]
        self.plan(*tasks)
        log, errs = [], []

        def go(k):
            try:
                worker(dirs[k % len(dirs)], f"w{k}", log, errs)
            except BaseException as e:
                errs.append(e)
        th = [threading.Thread(target=go, args=(k,)) for k in range(self.N)]
        [t.start() for t in th], [t.join() for t in th]
        self.assertEqual(errs, [])
        self.assertEqual(sorted(x[0] for x in log), sorted(t["id"] for t in tasks))  # each exactly once
        for i, a in enumerate(log):                                                   # never two overlapping scopes at once
            for b in log[i + 1:]:
                if ge.scopes_overlap(a[1], b[1]):
                    self.assertTrue(a[3] <= b[2] or b[3] <= a[2], (a, b))
        return log

    def test_local_swarm(self):
        self.init()
        self.swarm([self.repo])
        self.assertEqual(sh("status", "--porcelain", cwd=self.repo), "")
        shared = (self.repo / "src/shared.txt").read_text().split()
        self.assertEqual(sorted(shared), sorted(f"t{i}" for i in range(0, self.T, 3)))  # no lost write
        self.assertEqual(int(sh("rev-list", "--count", "--first-parent", "--merges", "main", cwd=self.repo)), self.T)
        self.run_ok(self.repo, "gc")
        self.assertEqual(len(sh("worktree", "list", cwd=self.repo).splitlines()), 1)
        self.assertEqual(sh("branch", "--list", "agent/*", cwd=self.repo), "")
        self.assertIn("problems", self.run_ok(self.repo, "doctor"))
        self.assertEqual(self.run_ok(self.repo, "doctor")["problems"], [])
        sh("fsck", "--strict", cwd=self.repo)


class Remote(Swarm):
    N, T = 6, 12
    test_local_swarm = None

    def setUp(self):
        super().setUp()
        self.bare = self.tmp / "origin.git"
        sh("clone", "-q", "--bare", str(self.repo), str(self.bare), cwd=self.tmp)
        sh("remote", "add", "origin", str(self.bare), cwd=self.repo)
        sh("fetch", "-q", "origin", cwd=self.repo)
        self.init("--remote", "origin")
        sh("push", "-q", "origin", "main", cwd=self.repo)
        self.two = self.tmp / "machine2"
        sh("clone", "-q", str(self.bare), str(self.two), cwd=self.tmp)
        self.assertTrue(self.run_ok(self.two, "init", "--remote", "origin")["joined"])

    def test_two_machines(self):
        self.swarm([self.repo, self.two])
        got = sh("show", "main:src/shared.txt", cwd=self.bare).split()
        self.assertEqual(sorted(got), sorted(f"t{i}" for i in range(0, self.T, 3)))
        self.assertEqual(sh("branch", "--list", "agent/*", cwd=self.bare), "")

    def test_takeover_from_other_machine(self):
        self.plan({"id": "a", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x")
        self.expire("a")
        code, out = gx(self.two, "claim", "--next", "--agent", "b")
        self.assertEqual((code, out.get("resumed")), (0, True), out)
        self.assertEqual((Path(out["worktree"]) / "src/a.txt").read_text(), "x")

    def test_pr_mode(self):
        f = self.repo / ".git-expert.json"
        f.write_text(json.dumps({**json.loads(f.read_text("utf-8")), "land": "pr"}), encoding="utf-8")
        sh("commit", "-qam", "pr", cwd=self.repo), sh("push", "-q", "origin", "main", cwd=self.repo)
        self.plan({"id": "a", "scope": ["src/a.txt"]}, {"id": "b", "scope": ["src/a.txt"]})
        wt = self.claim("a")
        self.write(wt, "src/a.txt", "x"), self.run_ok(wt, "commit", "-m", "x")
        out = self.run_ok(wt, "land")
        self.assertTrue(out["review"])
        self.claim("--next", want=11, agent="b")   # the scope stays held during review
        self.run_ok(self.repo, "complete", "a", "--merged-as", out["branch"], want=2)
        sh("pull", "-q", "--ff-only", cwd=self.two)
        sh("merge", "-q", "--squash", f"origin/{out['branch']}", cwd=self.two)
        sh("-c", "user.name=h", "-c", "user.email=h@h", "commit", "-qm", "squash", cwd=self.two)
        sh("push", "-q", "origin", "main", cwd=self.two)
        self.run_ok(self.repo, "complete", "a", "--merged-as", sh("rev-parse", "HEAD", cwd=self.two))
        self.assertEqual(self.run_ok(self.repo, "gc")["removed"], [str(wt)])
        self.claim("--next", agent="b")


if __name__ == "__main__":
    unittest.main(verbosity=1)
