#!/usr/bin/env python3
"""Hook Stop PICCIA : l'agent ne termine pas son tour tant que la preuve minimale échoue.

1. Si `PICCIA.md` existe à la racine, lance `audit_piccia.py` dessus (seuil : error).
2. Si `.piccia/verify` existe, exécute la commande qu'il contient (une ligne, ex. `pytest -q`).

En cas d'échec : sortie code 2, et le motif sur stderr est renvoyé à l'agent, qui continue à
travailler. Variables : PICCIA_AUDIT (chemin du script d'audit), PICCIA_DOSSIER (défaut PICCIA.md).
Bibliothèque standard uniquement.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

DEFAULT_AUDIT = ".claude/skills/piccia-expert/scripts/audit_piccia.py"


def tail(text: str, n: int = 40) -> str:
    return "\n".join(text.strip().splitlines()[-n:])


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        payload = {}
    root = Path(payload.get("cwd") or os.getcwd())
    problems = []

    dossier = root / os.environ.get("PICCIA_DOSSIER", "PICCIA.md")
    audit = root / os.environ.get("PICCIA_AUDIT", DEFAULT_AUDIT)
    if dossier.exists() and audit.exists():
        r = subprocess.run([sys.executable, str(audit), str(dossier), "--fail-on", "error"],
                           cwd=root, capture_output=True, text=True, encoding="utf-8")
        if r.returncode == 1:
            problems.append("Dossier PICCIA non conforme :\n" + tail(r.stdout))
        elif r.returncode == 2:
            problems.append("Audit PICCIA impossible :\n" + tail(r.stderr))

    verify = root / ".piccia" / "verify"
    if verify.exists():
        cmd = verify.read_text(encoding="utf-8").strip()
        if cmd:
            r = subprocess.run(cmd, cwd=root, shell=True, capture_output=True, text=True)
            if r.returncode != 0:
                problems.append(f"Vérification « {cmd} » en échec (code {r.returncode}) :\n"
                                + tail(r.stdout + "\n" + r.stderr))

    if not problems:
        return 0
    print("PICCIA — preuve minimale non atteinte. Corrige la cause (sans modifier les tests ni les "
          "critères pour obtenir du vert), ou écris honnêtement le statut et la limite dans le "
          "dossier.\n\n" + "\n\n".join(problems), file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
