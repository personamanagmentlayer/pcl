#!/usr/bin/env python3
"""Control du Control : la suite détecte-t-elle des fautes ciblées ?

Chaque mutant applique UNE faute réaliste à une copie de cart_final.py, dans un répertoire
temporaire, puis rejoue toute la suite. Un mutant « détecté » fait échouer au moins un test.
Bibliothèque standard uniquement.

    python mutants.py          # code de sortie 0 si tous les mutants sont détectés, 1 sinon

Limite : quatre mutants détectés prouvent la détection de ces quatre fautes, pas l'exhaustivité.
"""

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = ["cart_final.py", "test_final_unit.py", "test_final_e2e.py"]

# (nom, description, [(motif, remplacement), ...]) — chaque motif doit apparaître une seule fois.
MUTANTS = [
    ("arrondi-inferieur", "Remise arrondie vers le bas",
     [("ROUND_HALF_UP\n", "ROUND_HALF_UP, ROUND_DOWN\n"),
      ("rounding=ROUND_HALF_UP)", "rounding=ROUND_DOWN)")]),
    ("seuil-avant-remise", "Gratuité calculée sur le sous-total",
     [("0 if discounted_cents >= 5000 else 490", "0 if subtotal_cents >= 5000 else 490")]),
    ("express-ignore", "Supplément express supprimé",
     [("(600 if express else 0)", "(0 if express else 0)")]),
    ("panier-vide-accepte", "Validation du panier vide supprimée",
     [('raise CartError("EMPTY_CART", "Le panier ne peut pas être vide")', "pass")]),
]


def run_suite(workdir: Path) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "unittest", "-q", "test_final_unit.py",
                           "test_final_e2e.py"], cwd=workdir, capture_output=True, text=True)


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp) / "baseline"
        base.mkdir()
        for f in FILES:
            shutil.copy(HERE / f, base / f)
        ref = run_suite(base)
        if ref.returncode != 0:
            print("Baseline en échec : aucune conclusion possible sur les mutants.")
            print(ref.stderr[-2000:])
            return 2
        print("baseline            : suite verte")
        not_proven = 0
        for name, label, edits in MUTANTS:
            work = Path(tmp) / name
            shutil.copytree(base, work)
            src = (work / "cart_final.py").read_text(encoding="utf-8")
            for old, new in edits:
                if src.count(old) != 1:
                    print(f"{name:20}: motif introuvable — mutant non appliqué")
                    return 2
                src = src.replace(old, new)
            (work / "cart_final.py").write_text(src, encoding="utf-8")
            res = run_suite(work)
            tail = (res.stderr.strip().splitlines() or ["?"])[-1]
            # Un mutant tué uniquement par des exceptions (errors=) prouve que le code plante,
            # pas que les assertions détectent la faute : il n'est pas probant.
            by_assertion = "failures=" in tail
            if res.returncode == 0:
                verdict = "SURVIVANT"
            elif by_assertion:
                verdict = "DÉTECTÉ"
            else:
                verdict = "NON PROBANT (tué par une exception, pas par une assertion)"
            not_proven += 0 if verdict == "DÉTECTÉ" else 1
            print(f"{name:20}: {verdict} — {label} ({tail})")
        total = len(MUTANTS)
        print(f"\n{total - not_proven}/{total} mutants détectés par une assertion")
        return 0 if not_proven == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
