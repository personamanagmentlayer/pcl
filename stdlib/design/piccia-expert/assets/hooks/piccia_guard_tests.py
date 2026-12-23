#!/usr/bin/env python3
"""Hook PreToolUse PICCIA : interdit d'écrire les tests et oracles hors des phases autorisées.

Les critères se figent en Plan ; pendant Implement, un agent ne doit pas pouvoir rendre un test
vert en le modifiant. La phase courante est lue dans `.piccia/phase` (une ligne) :

    plan        écriture des tests autorisée
    dispositif  Correct du dispositif de Control, autorisé (à justifier dans le dossier)
    autre       (implement, correct, improve…) écriture des tests REFUSÉE

Sans fichier `.piccia/phase`, le hook ne bloque rien (adoption progressive).
Entrée : JSON du hook sur stdin. Sortie : code 2 + message sur stderr pour bloquer.
Bibliothèque standard uniquement.
"""

import json
import os
import re
import sys
from pathlib import Path

TEST_PATTERNS = os.environ.get(
    "PICCIA_TEST_PATTERNS",
    r"(^|/)(tests?|__tests__|spec|features)/|(^|/)test_[^/]+\.py$|_test\.(py|go)$|"
    r"\.(test|spec)\.[jt]sx?$|\.feature$|(^|/)fixtures?/|\.snap$",
)
ALLOWED_PHASES = {"plan", "dispositif"}


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    tool_input = payload.get("tool_input") or {}
    path = str(tool_input.get("file_path") or tool_input.get("path") or "").replace("\\", "/")
    if not path or not re.search(TEST_PATTERNS, path):
        return 0
    root = Path(payload.get("cwd") or os.getcwd())
    phase_file = root / ".piccia" / "phase"
    if not phase_file.exists():
        return 0
    phase = phase_file.read_text(encoding="utf-8").strip().lower()
    if phase in ALLOWED_PHASES:
        return 0
    print(
        f"PICCIA : écriture de « {path} » refusée en phase « {phase} ». Les tests et oracles se "
        "figent en Plan. Si le test est faux, signale-le : c'est un Correct du dispositif de "
        "Control, à justifier dans le dossier, puis passe la phase à « dispositif » avec accord.",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
