# Sandboxing Agent Code Execution

Reference material for the `ai-agent-security-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

- [Choosing the isolation boundary](#choosing-the-isolation-boundary)
- [Hardening flags and why each matters](#hardening-flags-and-why-each-matters)
- [Executor implementation](#executor-implementation)
- [Egress through an allowlisting proxy](#egress-through-an-allowlisting-proxy)
- [Operational checklist](#operational-checklist)

---

## Choosing the Isolation Boundary

Model-generated code is attacker-influenced code. The question is not whether it will
try something unexpected but what it can reach when it does.

| Boundary                              | Escapes require                                                    | Start-up cost      | Choose when                                                |
| ------------------------------------- | ------------------------------------------------------------------ | ------------------ | ---------------------------------------------------------- |
| Container on runc, hardened           | A kernel or runtime vulnerability (shared kernel)                  | ~100 ms            | Code you mostly trust; inner layer of defence in depth     |
| gVisor (`runsc`)                      | Escaping a user-space kernel that implements Linux syscalls itself | Low                | Default for untrusted generated code on Linux hosts        |
| Kata Containers / Firecracker microVM | A hypervisor escape                                                | Low hundreds of ms | Multi-tenant platforms, hostile code, long-lived sandboxes |
| Dedicated VM or cloud account         | Hypervisor plus cloud control-plane compromise                     | Seconds to minutes | Browser- or desktop-driving agents, high-value data nearby |

Install gVisor's Docker runtime with `sudo runsc install` followed by
`sudo systemctl reload docker`, then pass `--runtime=runsc`. Verify with
`docker run --rm --runtime=runsc <image> dmesg`, which prints gVisor's own boot messages
instead of the host kernel's.

Whatever the boundary, the agent process must not hold the host Docker socket: anyone who
can talk to it is root on the host. Put execution behind a small sandbox service (or a
rootless runtime) that accepts code and returns results.

---

## Hardening Flags and Why Each Matters

| Flag                                                                     | Blocks                                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `--network=none`                                                         | Exfiltration and lateral movement; the default                            |
| `--read-only` + `--tmpfs /tmp:rw,noexec,nosuid,size=64m`                 | Persistence, dropping and executing binaries, filling the disk            |
| `--cap-drop=ALL`                                                         | Raw sockets, mounts, ptrace and the rest of the capability set            |
| `--security-opt=no-new-privileges`                                       | setuid escalation inside the container                                    |
| `--user=65534:65534`                                                     | Running as root inside the namespace                                      |
| `--pids-limit`, `--memory`, `--memory-swap`, `--cpus`, `--ulimit nofile` | Fork bombs, memory and CPU exhaustion, descriptor exhaustion              |
| `--rm` + unique `--name`                                                 | Leftover state between tasks; enables targeted `docker kill`              |
| Code on stdin, `python3 -I -`                                            | Bind mounts of host paths; user site-packages and `PYTHON*` env influence |
| Image pinned by digest                                                   | A swapped base image (supply chain)                                       |

Docker's default seccomp profile stays enabled unless you override it; do not pass
`--privileged` or `--security-opt seccomp=unconfined` to "fix" a library that fails.

---

## Executor Implementation

Tested against Docker 29 with runc (pass `runtime=None` where gVisor is not installed).
Output is drained continuously and capped, so a process printing gigabytes cannot exhaust
the host's memory; a timeout kills the container itself, because killing the `docker run`
client would leave the container running.

```python
"""Run untrusted, model-generated Python in a disposable, locked-down container."""

from __future__ import annotations

import subprocess
import threading
import uuid
from dataclasses import dataclass
from typing import IO


@dataclass(frozen=True)
class SandboxResult:
    exit_code: int
    stdout: str
    stderr: str
    timed_out: bool
    truncated: bool


def _read_capped(stream: IO[bytes], limit: int, sink: list[bytes], flags: dict[str, bool]) -> None:
    """Keep the first `limit` bytes, drain and discard the rest (never buffer a flood)."""
    kept = 0
    while chunk := stream.read(65536):
        if kept < limit:
            sink.append(chunk[: limit - kept])
            kept += len(sink[-1])
        if kept >= limit:
            flags["truncated"] = True


def run_untrusted_python(
    code: str,
    *,
    image: str,                      # pin by digest: registry/sandbox@sha256:...
    network: str = "none",           # or an --internal network whose only exit is an egress proxy
    proxy_url: str | None = None,    # e.g. http://egress-proxy:4750 on that internal network
    runtime: str | None = "runsc",   # gVisor; None falls back to the default runc
    timeout_s: float = 20,
    max_output_bytes: int = 64_000,
) -> SandboxResult:
    name = f"sbx-{uuid.uuid4().hex[:12]}"
    argv = [
        "docker", "run", "--rm", "-i", "--name", name,
        f"--network={network}",
        "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
        "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--pids-limit=128", "--memory=512m", "--memory-swap=512m", "--cpus=1",
        "--ulimit", "nofile=256:256",
        "--user=65534:65534",
        "--env", "HOME=/tmp",
    ]
    if proxy_url:
        argv += ["--env", f"HTTPS_PROXY={proxy_url}", "--env", f"HTTP_PROXY={proxy_url}"]
    if runtime:
        argv.append(f"--runtime={runtime}")
    argv += [image, "python3", "-I", "-"]   # code arrives on stdin: no bind mounts at all

    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out: list[bytes] = []
    err: list[bytes] = []
    flags = {"truncated": False}
    readers = [
        threading.Thread(target=_read_capped, args=(proc.stdout, max_output_bytes, out, flags)),
        threading.Thread(target=_read_capped, args=(proc.stderr, max_output_bytes, err, flags)),
    ]
    for t in readers:
        t.start()
    assert proc.stdin is not None
    try:
        proc.stdin.write(code.encode())
        proc.stdin.close()
    except BrokenPipeError:
        pass

    timed_out = False
    try:
        proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        timed_out = True
        # Killing the docker CLI does not stop the container; kill the container itself.
        subprocess.run(["docker", "kill", name], capture_output=True, check=False)
        proc.wait()
    for t in readers:
        t.join()

    return SandboxResult(
        exit_code=proc.returncode,
        stdout=b"".join(out).decode(errors="replace"),
        stderr=b"".join(err).decode(errors="replace"),
        timed_out=timed_out,
        truncated=flags["truncated"],
    )
```

Usage:

```python
result = run_untrusted_python(
    "print(sum(range(10)))",
    image="registry.internal/agent-sandbox@sha256:<digest>",   # your pinned image
)
if result.timed_out or result.exit_code != 0:
    ...  # return a tool error to the model; never the raw host error
```

What a model receives back is itself untrusted (it may contain injected instructions
printed by the code or fetched data); label it as such before it re-enters the context.

---

## Egress Through an Allowlisting Proxy

When a task genuinely needs the network (installing a package, calling one API), give the
sandbox a network that has **no route out** except an HTTP(S) proxy enforcing a domain
allowlist.

```bash
docker network create --internal agent-sandbox-net   # members cannot reach the internet
docker network create agent-egress-net                # the proxy's way out

docker run -d --name egress-proxy --network agent-egress-net \
  -v "$PWD/squid.conf:/etc/squid/squid.conf:ro" "$SQUID_IMAGE"   # pinned by digest
docker network connect agent-sandbox-net egress-proxy
```

```text
# squid.conf — allowlist only, deny internal destinations even if DNS points there
acl to_internal dst 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 169.254.0.0/16 fc00::/7 fe80::/10 ::1
acl allowed_domains dstdomain pypi.org files.pythonhosted.org
acl SSL_ports port 443
acl CONNECT method CONNECT

http_access deny to_internal
http_access deny CONNECT !SSL_ports
http_access allow allowed_domains
http_access deny all

http_port 3128
```

```python
result = run_untrusted_python(code, image=IMAGE, network="agent-sandbox-net",
                              proxy_url="http://egress-proxy:3128")
```

Smokescreen (Stripe) is an alternative built specifically to prevent SSRF, and is the
example the MCP security guidance cites. Whichever proxy you use, log denied requests and
alert on them: an unexpected destination is often the first visible sign of a hijacked
agent.

---

## Operational Checklist

- [ ] Generated code never runs in the agent's own process or on the host
- [ ] gVisor or a microVM for untrusted code; runc only as an inner layer
- [ ] No network by default; per-task allowlist through a logging proxy otherwise
- [ ] No host mounts; inputs passed on stdin or copied into the sandbox explicitly
- [ ] CPU, memory, PIDs, file descriptors, wall time and output size all bounded
- [ ] Sandbox images pinned by digest and rebuilt on a schedule
- [ ] The agent holds no Docker socket or cloud credentials usable to escape the sandbox
- [ ] Sandbox outputs labelled untrusted before re-entering the model context
