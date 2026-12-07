"""Tests de `scripts/audit_piccia.py`.

Le harnais est un instrument de Control : il est donc lui-même contrôlé (K5, K6). Les fixtures
propres fixent le taux de faux positifs à zéro ; chaque fixture défectueuse fixe l'ensemble EXACT
des vérifications qui doivent se déclencher ; `NOT_FIXTURE_COVERED` rend tout trou explicite.
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "audit_piccia.py"
CLEAN = ROOT / "tests" / "fixtures" / "clean"
DEFECTIVE = ROOT / "tests" / "fixtures" / "defective"
EXAMPLES = ROOT / "examples"

sys.path.insert(0, str(ROOT / "scripts"))
import audit_piccia  # noqa: E402

# Vérifications qu'aucune fixture n'exerce, avec la raison. La suite échoue si cette table et les
# fixtures réunies ne couvrent pas tout le catalogue.
NOT_FIXTURE_COVERED: dict = {}

# Ensemble exact attendu par fixture défectueuse. Une vérification qui se déclenche ici par
# accident est un faux positif quelque part.
EXPECTED = {
    "structure-vide.md": {"ST001", "ST002", "ST003", "ST004", "ST005", "ST006", "ST007", "ST008"},
    "criteres.md": {"CR001", "CR002", "CR003", "CR004", "CR005", "CR006", "CR007"},
    "preuves.md": {"EV001", "EV002", "EV003", "EV004", "EV005", "EV007"},
    "livraison-sans-preuve.md": {"EV006", "DC001", "DC003"},
    "boucles.md": {"LP001", "LP002", "LP003", "LP004", "LP005", "LP006", "LP007", "LP008",
                   "LP009", "LP010", "LP011", "LP012", "MC001", "MC002"},
    "decision.md": {"DC001", "DC002", "DC003"},
}


def ids(path: Path) -> set:
    return {f.check for f in audit_piccia.audit_file(path)}


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True,
                          encoding="utf-8")


# --- catalogue -------------------------------------------------------------


def test_catalogue_is_fully_covered_by_fixtures_or_explained():
    covered = set().union(*EXPECTED.values()) | set(NOT_FIXTURE_COVERED)
    assert covered == set(audit_piccia.CHECKS), sorted(set(audit_piccia.CHECKS) ^ covered)


def test_catalogue_entries_are_well_formed():
    for cid, meta in audit_piccia.CHECKS.items():
        assert set(meta) == {"group", "rule", "sev", "mode", "title"}, cid
        assert meta["sev"] in audit_piccia.SEVERITY_RANK, cid
        assert meta["mode"] in {"all", "complet"}, cid
        assert cid[:2] == {"structure": "ST", "criteria": "CR", "evidence": "EV", "loops": "LP",
                           "metacontrol": "MC", "decision": "DC"}[meta["group"]], cid


def test_every_defective_fixture_is_listed():
    assert {p.name for p in DEFECTIVE.glob("*.md")} == set(EXPECTED)


# --- faux positifs et faux négatifs ---------------------------------------


@pytest.mark.parametrize("path", sorted(CLEAN.glob("*.md")), ids=lambda p: p.name)
def test_clean_fixtures_have_zero_findings_even_at_info(path):
    findings = audit_piccia.audit_file(path)
    assert findings == [], [(f.check, f.line, f.message) for f in findings]


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_defective_fixture_triggers_exactly_the_expected_checks(name):
    assert ids(DEFECTIVE / name) == EXPECTED[name]


@pytest.mark.parametrize("path", sorted(EXAMPLES.rglob("PICCIA*.md")), ids=lambda p: p.parent.name)
def test_shipped_example_dossiers_are_clean(path):
    findings = audit_piccia.audit_file(path)
    assert findings == [], [(f.check, f.line, f.message) for f in findings]


def test_template_is_not_mistaken_for_a_finished_dossier():
    # Le gabarit non rempli doit échouer : un dossier vide ne doit jamais passer pour conforme.
    found = ids(ROOT / "assets" / "PICCIA-DOSSIER.template.md")
    assert {"ST001", "CR001", "CR002", "CR003", "ST005"} <= found


# --- règles fines ----------------------------------------------------------


def write(tmp_path: Path, body: str) -> Path:
    p = tmp_path / "PICCIA.md"
    p.write_text(body, encoding="utf-8")
    return p


MINIMAL = """# Dossier PICCIA — t
Mode: {mode}
Risque: {risk}

## Objectif
Un résultat observable.

## Périmètre
- a

## Non-périmètre
- b

## Matrice des critères
| ID | Exigence | Critère vérifiable | Contrôle | Oracle | Risque | Statut | Preuve |
|----|----------|--------------------|----------|--------|--------|--------|--------|
| F-01 | e | Quand x, retourne 2 | test | spec §1 | faible | {status} | {proof} |

## Journal de contrôle
| Version | Étape | Moment | Contrôle | Attendu | Observé | Statut | Décision |
|---|---|---|---|---|---|---|---|
| v1 | Implement | pendant | test F-01 | 2 | 2 | réussi | Continuer |

## Limites et non-vérifié
- rien d'autre n'est couvert

## Décision
Décision: {decision}
Signaux d'observation: erreurs 5xx, seuil 0
"""


def minimal(tmp_path, **kw):
    values = dict(mode="complet", risk="faible", status="réussi", proof="ci/run-1 : 1 passed",
                  decision="livrer")
    values.update(kw)
    return write(tmp_path, MINIMAL.format(**values))


def test_minimal_dossier_is_clean(tmp_path):
    assert ids(minimal(tmp_path)) == set()


def test_accents_and_case_are_irrelevant(tmp_path):
    assert ids(minimal(tmp_path, mode="LEGER", risk="Faible", status="REUSSI")) == set()


def test_english_vocabulary_is_accepted(tmp_path):
    assert ids(minimal(tmp_path, mode="full", risk="low", status="passed", decision="ship")) == set()


def test_status_with_trailing_detail_is_accepted(tmp_path):
    assert ids(minimal(tmp_path, status="réussi (3/3)")) == set()


def test_light_mode_skips_complet_only_checks(tmp_path):
    body = MINIMAL.format(mode="léger", risk="moyen", status="réussi", proof="ci/run-1",
                          decision="livrer").replace("## Non-périmètre\n- b\n", "")
    assert ids(write(tmp_path, body)) == set()


def test_full_mode_requires_non_scope(tmp_path):
    body = MINIMAL.format(mode="complet", risk="faible", status="réussi", proof="ci/run-1",
                          decision="livrer").replace("## Non-périmètre\n- b\n", "")
    assert ids(write(tmp_path, body)) == {"ST003"}


@pytest.mark.parametrize("proof", ["devrait passer", "normalement OK", "`npm test`",
                                   "sera exécuté en CI", "would pass"])
def test_synthetic_evidence_is_rejected(tmp_path, proof):
    assert "EV002" in ids(minimal(tmp_path, proof=proof))


@pytest.mark.parametrize("proof", ["", "-", "—", "à renseigner", "TODO", "n/a", "<lien du run>"])
def test_placeholder_evidence_counts_as_missing(tmp_path, proof):
    # Trouvé par méta-contrôle : sans ce test, un is_empty laxiste survivait à toute la suite.
    assert "EV001" in ids(minimal(tmp_path, proof=proof))


@pytest.mark.parametrize("accord", ["-", "à renseigner", "TODO", "non", "en attente"])
def test_placeholder_or_negative_approval_blocks_add(tmp_path, accord):
    body = minimal(tmp_path).read_text(encoding="utf-8")
    body = body.replace("| v1 | Implement | pendant | test F-01 |", "| v1 | Control | pendant | CH-01 |")
    body = body.replace("## Limites", "## Changements\n| ID | Type | Accord |\n|---|---|---|\n"
                        f"| CH-01 | Add | {accord} |\n\n## Limites")
    assert "LP007" in ids(write(tmp_path, body))


@pytest.mark.parametrize("proof", ["ci/run-1 : 1 passed","`npm test` → 12 passed, 0 failed",
                                   "rapport reports/junit.xml", "capture 2026-10-24 18:02"])
def test_real_evidence_is_accepted(tmp_path, proof):
    assert "EV002" not in ids(minimal(tmp_path, proof=proof))


def test_planned_criterion_blocks_delivery_unless_accepted(tmp_path):
    p = minimal(tmp_path, status="prévu", proof="")
    assert "DC001" in ids(p)
    text = p.read_text(encoding="utf-8").replace(
        "Décision: livrer", "Décision: livrer\nRisques acceptés: F-01 — accepté par la PO")
    p.write_text(text, encoding="utf-8")
    assert "DC001" not in ids(p)


def test_change_id_match_is_exact(tmp_path):
    # CH-1 ne doit pas être considéré comme recontrôlé par une ligne qui cite CH-10.
    body = minimal(tmp_path).read_text(encoding="utf-8")
    body = body.replace("| v1 | Implement | pendant | test F-01 |",
                        "| v1 | Control | pendant | recontrôle CH-10 |")
    body = body.replace("## Limites", "## Changements\n| ID | Type | Motif | Cause | Reproduction | "
                        "Régression |\n|---|---|---|---|---|---|\n| CH-1 | Correct | m | test | "
                        "repro | reg |\n\n## Limites")
    assert "LP009" in ids(write(tmp_path, body))


def test_tables_inside_code_fences_and_comments_are_ignored(tmp_path):
    body = minimal(tmp_path).read_text(encoding="utf-8")
    body = body.replace("## Limites", "<!--\n| F-09 | x | | | | | réussi | |\n-->\n## Limites")
    assert ids(write(tmp_path, body)) == set()


def test_qualitative_improvement_needs_a_justification(tmp_path):
    base = minimal(tmp_path).read_text(encoding="utf-8")
    row = ("## Changements\n| ID | Type | Baseline | Métrique et seuil |\n|---|---|---|---|\n"
           "| CH-01 | Improve | v1 | {m} |\n\n## Limites")
    body = base.replace("| v1 | Implement | pendant | test F-01 |", "| v1 | Control | pendant | CH-01 |")
    weak = write(tmp_path, body.replace("## Limites", row.format(m="qualitatif")))
    assert "LP006" in ids(weak)
    strong = write(tmp_path, body.replace(
        "## Limites", row.format(m="Qualitatif : messages d'erreur structurés, plus de traceback")))
    assert "LP006" not in ids(strong)


# --- interface en ligne de commande --------------------------------------


def test_cli_exit_zero_on_clean_dir():
    r = run(str(CLEAN))
    assert r.returncode == 0, r.stdout + r.stderr


def test_cli_exit_one_on_defective_dir():
    r = run(str(DEFECTIVE))
    assert r.returncode == 1


def test_cli_fail_on_warn_raises_threshold():
    r = run(str(DEFECTIVE / "decision.md"), "--only", "DC002", "--fail-on", "warn")
    assert r.returncode == 1
    r = run(str(DEFECTIVE / "decision.md"), "--only", "DC002")
    assert r.returncode == 0


def test_cli_json_is_parseable_and_complete():
    r = run(str(DEFECTIVE), "--json")
    data = json.loads(r.stdout)
    assert data["version"] == audit_piccia.VERSION
    assert {f["check"] for f in data["findings"]} == set().union(*EXPECTED.values())
    assert all({"check", "severity", "file", "line", "message", "group", "rule"} <= set(f)
               for f in data["findings"])


def test_cli_only_filters_by_group():
    r = run(str(DEFECTIVE), "--json", "--only", "evidence")
    assert {f["group"] for f in json.loads(r.stdout)["findings"]} == {"evidence"}


def test_cli_ignore_removes_checks():
    r = run(str(DEFECTIVE / "decision.md"), "--json", "--ignore", "DC001,DC003")
    assert {f["check"] for f in json.loads(r.stdout)["findings"]} == {"DC002"}


def test_cli_unknown_only_is_usage_error():
    assert run(str(CLEAN), "--only", "nonsense").returncode == 2


def test_cli_no_dossier_is_usage_error(tmp_path):
    (tmp_path / "README.md").write_text("# Pas un dossier\n", encoding="utf-8")
    assert run(str(tmp_path)).returncode == 2


def test_cli_missing_path_is_usage_error(tmp_path):
    assert run(str(tmp_path / "absent.md")).returncode == 2


def test_cli_list_checks_lists_every_check():
    r = run("--list-checks")
    assert r.returncode == 0
    for cid in audit_piccia.CHECKS:
        assert cid in r.stdout
