#!/usr/bin/env python3
"""
audit_piccia.py — harnais d'audit exécutable du skill piccia-expert.

Vérifie un dossier PICCIA (Markdown, format de assets/PICCIA-DOSSIER.template.md) contre les
règles mécaniquement décidables du référentiel : critères avant preuve, preuve avant statut,
oracle indépendant, séparation Correct / Improve / Add, recontrôle après changement, sortie
explicite. Bibliothèque standard uniquement. Aucun réseau. Python >= 3.8.

    python audit_piccia.py PICCIA.md
    python audit_piccia.py docs/ --json --fail-on warn
    python audit_piccia.py PICCIA.md --only evidence,loops
    python audit_piccia.py --list-checks

Ce que le harnais NE décide PAS : si les critères sont les bons, si l'oracle est juste, si la
preuve citée existe vraiment, si la valeur est réelle. Il détecte un dossier qui ment sur sa
forme ; il ne certifie pas un dossier honnête.

Codes de sortie :
    0  aucune constatation au niveau --fail-on ou au-dessus (défaut : error)
    1  au moins une constatation au niveau --fail-on ou au-dessus
    2  erreur d'usage, fichier illisible ou aucun dossier PICCIA trouvé
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

VERSION = "1.0.0"

# --------------------------------------------------------------------------- #
# Catalogue — la documentation de ce que le harnais décide
# --------------------------------------------------------------------------- #
# mode : "all" = léger et complet ; "complet" = ignoré en mode léger.

CHECKS: Dict[str, Dict[str, str]] = {
    # --- structure : le dossier possède-t-il ses parties obligatoires ? ------
    "ST001": {"group": "structure", "rule": "G1, P1", "sev": "error", "mode": "all",
              "title": "Objectif absent ou vide"},
    "ST002": {"group": "structure", "rule": "G2, P2", "sev": "error", "mode": "complet",
              "title": "Périmètre absent ou vide"},
    "ST003": {"group": "structure", "rule": "G2, P2", "sev": "warn", "mode": "complet",
              "title": "Non-périmètre absent ou vide"},
    "ST004": {"group": "structure", "rule": "INV1, P3", "sev": "error", "mode": "all",
              "title": "Matrice des critères absente ou sans ligne"},
    "ST005": {"group": "structure", "rule": "G13, D2", "sev": "error", "mode": "all",
              "title": "Section « Limites et non-vérifié » absente ou vide"},
    "ST006": {"group": "structure", "rule": "G12, INV12", "sev": "error", "mode": "all",
              "title": "Décision absente ou hors vocabulaire"},
    "ST007": {"group": "structure", "rule": "G3", "sev": "error", "mode": "all",
              "title": "En-tête Mode ou Risque absent ou hors vocabulaire"},
    "ST008": {"group": "structure", "rule": "G5", "sev": "warn", "mode": "complet",
              "title": "Journal de contrôle absent ou sans ligne"},

    # --- criteria : chaque critère est-il vérifiable et contrôlé ? -----------
    "CR001": {"group": "criteria", "rule": "INV3", "sev": "error", "mode": "all",
              "title": "Critère sans moyen de contrôle"},
    "CR002": {"group": "criteria", "rule": "INV4, G9, K3", "sev": "error", "mode": "all",
              "title": "Critère sans oracle (source du résultat attendu)"},
    "CR003": {"group": "criteria", "rule": "P3", "sev": "error", "mode": "all",
              "title": "Exigence sans critère vérifiable"},
    "CR004": {"group": "criteria", "rule": "P3", "sev": "warn", "mode": "all",
              "title": "Critère vague : adjectif sans seuil ni condition observable"},
    "CR005": {"group": "criteria", "rule": "G8", "sev": "error", "mode": "all",
              "title": "Identifiant de critère dupliqué"},
    "CR006": {"group": "criteria", "rule": "INV5", "sev": "error", "mode": "all",
              "title": "Statut de critère hors vocabulaire"},
    "CR007": {"group": "criteria", "rule": "G8", "sev": "error", "mode": "all",
              "title": "Critère sans identifiant"},

    # --- evidence : le statut déclaré est-il adossé à une preuve ? -----------
    "EV001": {"group": "evidence", "rule": "G6, INV5", "sev": "error", "mode": "all",
              "title": "Statut exécuté / réussi / échoué sans preuve"},
    "EV002": {"group": "evidence", "rule": "INV6", "sev": "error", "mode": "all",
              "title": "Preuve synthétique : intention, conjecture ou commande non exécutée"},
    "EV003": {"group": "evidence", "rule": "INV4, G9", "sev": "error", "mode": "all",
              "title": "Oracle dérivé du résultat observé"},
    "EV004": {"group": "evidence", "rule": "G8, K4", "sev": "warn", "mode": "complet",
              "title": "Preuves réussies sans version ni environnement (risque moyen ou élevé)"},
    "EV005": {"group": "evidence", "rule": "INV5", "sev": "warn", "mode": "all",
              "title": "Contrôle « non exécutable » sans cause ni impact"},
    "EV006": {"group": "evidence", "rule": "G6, INV6", "sev": "error", "mode": "all",
              "title": "Livraison sans aucun contrôle réellement exécuté"},
    "EV007": {"group": "evidence", "rule": "G6", "sev": "error", "mode": "all",
              "title": "Ligne de journal réussie ou échouée sans résultat observé"},

    # --- loops : Correct, Improve et Add sont-ils séparés et recontrôlés ? ---
    "LP001": {"group": "loops", "rule": "C2, K8", "sev": "error", "mode": "all",
              "title": "Correct sans cause classée"},
    "LP002": {"group": "loops", "rule": "C6, G4", "sev": "warn", "mode": "all",
              "title": "Correct d'une exigence ou conception fausse sans retour à Plan"},
    "LP003": {"group": "loops", "rule": "C1", "sev": "error", "mode": "all",
              "title": "Correct sans reproduction de l'écart"},
    "LP004": {"group": "loops", "rule": "C5", "sev": "warn", "mode": "all",
              "title": "Correct sans contrôle de régression"},
    "LP005": {"group": "loops", "rule": "M1", "sev": "error", "mode": "all",
              "title": "Improve sans baseline"},
    "LP006": {"group": "loops", "rule": "M2, M9", "sev": "error", "mode": "all",
              "title": "Improve sans métrique et seuil (ni justification qualitative)"},
    "LP007": {"group": "loops", "rule": "G11, INV10", "sev": "error", "mode": "all",
              "title": "Add sans accord explicite"},
    "LP008": {"group": "loops", "rule": "A3", "sev": "error", "mode": "all",
              "title": "Add non replanifié (aucune ligne Plan ne le cite)"},
    "LP009": {"group": "loops", "rule": "G7, INV8", "sev": "error", "mode": "all",
              "title": "Changement jamais recontrôlé (aucune ligne Control ne le cite)"},
    "LP010": {"group": "loops", "rule": "INV9", "sev": "error", "mode": "all",
              "title": "Type de changement hors vocabulaire ou identifiant absent"},
    "LP011": {"group": "loops", "rule": "G5, INV2", "sev": "warn", "mode": "complet",
              "title": "Control uniquement final : aucun contrôle avant ou pendant"},
    "LP012": {"group": "loops", "rule": "G8", "sev": "error", "mode": "all",
              "title": "Étape ou moment du journal hors vocabulaire"},

    # --- metacontrol : Control est-il lui-même contrôlé quand le risque l'exige ?
    "MC001": {"group": "metacontrol", "rule": "K6, §7", "sev": "error", "mode": "all",
              "title": "Risque élevé sans contrôle du contrôle (mutation, injection, revue indépendante)"},
    "MC002": {"group": "metacontrol", "rule": "K2, §7", "sev": "warn", "mode": "complet",
              "title": "Risque moyen ou élevé sans contrôle de non-régression"},

    # --- decision : la sortie est-elle justifiée par les preuves ? -----------
    "DC001": {"group": "decision", "rule": "D1, D2", "sev": "error", "mode": "all",
              "title": "Livraison avec critère échoué ou non exécuté, non listé en risque accepté"},
    "DC002": {"group": "decision", "rule": "D3", "sev": "warn", "mode": "complet",
              "title": "Livraison sans signal d'observation"},
    "DC003": {"group": "decision", "rule": "D4, G13", "sev": "warn", "mode": "all",
              "title": "Valeur utilisateur déclarée prouvée sans ligne Observe"},
}

GROUPS = sorted({c["group"] for c in CHECKS.values()})
SEVERITY_RANK = {"info": 0, "warn": 1, "error": 2}

# --------------------------------------------------------------------------- #
# Vocabulaire
# --------------------------------------------------------------------------- #


def norm(text: str) -> str:
    """Minuscules, sans accents, espaces compactés."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.replace("’", "'").lower()
    return re.sub(r"\s+", " ", text).strip()


def key(text: str) -> str:
    """Forme compacte pour comparer des titres et des en-têtes de colonne."""
    return re.sub(r"[^a-z0-9]", "", norm(text))


EMPTY = {"", "-", "--", "—", "–", "a renseigner", "todo", "tbd", "n/a", "na", "?", "...", "…",
         "aucun", "aucune", "none", "a definir", "a faire"}


def is_empty(value: Optional[str]) -> bool:
    """Vide, tiret, gabarit non rempli (« <…> ») ou mention de type « à renseigner »."""
    if value is None:
        return True
    raw = value.strip()
    if raw.startswith("<") and raw.endswith(">"):
        return True
    v = norm(re.sub(r"[`*_]", "", raw))
    return v in EMPTY


def lookup(value: str, table: Dict[str, Sequence[str]]) -> Optional[str]:
    """Retourne la valeur canonique dont un alias correspond exactement."""
    v = norm(re.sub(r"[`*_]", "", value or ""))
    v = re.sub(r"\s*/\s*", " / ", v)
    head = re.split(r"\s*(?:[(\[—–,;:]| - )", v)[0].strip()
    for candidate in (v, head):
        for canon, aliases in table.items():
            if candidate == canon or candidate in aliases:
                return canon
    return None


STATUS = {
    "prevu": ("planned", "plan", "prevue"),
    "ecrit": ("written", "ecrite"),
    "execute": ("executed", "run", "executee", "lance"),
    "reussi": ("passed", "pass", "ok", "reussie", "conforme", "vert", "green"),
    "echoue": ("failed", "fail", "ko", "echouee", "ecart", "rouge", "red"),
    "non executable": ("not executable", "blocked", "bloque", "non-executable"),
    "non verifie": ("unverified", "not verified", "non-verifie", "non verifiee"),
}
EXECUTED_STATUSES = {"execute", "reussi", "echoue"}

STEPS = {
    "plan": ("planifier", "planning", "plan de l'ajout", "replan", "replanifier"),
    "implement": ("implementer", "implementation", "realisation", "build"),
    "control": ("controle", "controler", "check", "verification", "test", "tests"),
    "correct": ("corriger", "correction"),
    "improve": ("ameliorer", "amelioration"),
    "add": ("ajouter", "ajout"),
    "deliver": ("livrer", "livraison", "deliver / observe", "livraison / observation"),
    "observe": ("observer", "observation"),
    "stop": ("arreter", "arret", "maintain", "maintenir", "stop / maintain"),
}

MOMENTS = {
    "avant": ("before", "pre"),
    "pendant": ("during", "en cours", "continu"),
    "apres": ("after", "post"),
}

CHANGE_TYPES = {
    "correct": ("correction", "corriger"),
    "improve": ("amelioration", "ameliorer"),
    "add": ("ajout", "ajouter"),
}

CAUSES = {
    "exigence": ("requirement", "spec", "specification"),
    "conception": ("design", "architecture"),
    "implementation": ("code", "implementation"),
    "test": ("oracle", "test ou oracle", "donnees de test"),
    "mesure": ("measurement", "protocole", "metrique", "protocol"),
    "environnement": ("environment", "infrastructure", "infra"),
}

DECISIONS = {
    "continuer": ("continue",),
    "corriger": ("correct",),
    "replanifier": ("replan", "plan", "retour a plan"),
    "livrer": ("deliver", "ship", "livraison"),
    "observer": ("observe", "deliver / observe", "livrer / observer"),
    "maintenir": ("maintain", "stop / maintain"),
    "arreter": ("stop", "arret"),
}
SHIPPING_DECISIONS = {"livrer", "observer"}

MODES = {"leger": ("light", "lite"), "complet": ("full", "complete")}
RISKS = {"faible": ("low", "r0", "r1"), "moyen": ("medium", "moderate", "r2"),
         "eleve": ("high", "r3", "r4", "critique", "critical")}

# Sections reconnues par le début de leur titre (forme `key`). L'ordre compte.
SECTION_ALIASES: List[Tuple[str, Tuple[str, ...]]] = [
    ("non_perimetre", ("nonperimetre", "horsperimetre", "outofscope", "nonscope", "nongoals")),
    ("perimetre", ("perimetre", "scope")),
    ("objectif", ("objectif", "objective", "goal", "but")),
    ("matrice", ("matrice", "criteres", "criteria", "acceptance")),
    ("journal", ("journal", "controllog", "log")),
    ("changements", ("changements", "changes", "boucles", "loops")),
    ("limites", ("limites", "limits", "nonverifie", "unverified")),
    ("decision", ("decision",)),
]

COLUMN_ALIASES: List[Tuple[str, Tuple[str, ...]]] = [
    ("id", ("id", "identifiant", "ref")),
    ("exigence", ("exigence", "requirement", "besoin")),
    ("critere", ("critere", "criterion", "acceptance", "attentever")),
    ("oracle", ("oracle", "sourcedelattendu", "expectedsource")),
    ("controle", ("controle", "control", "check", "verification", "moyendecontrole")),
    ("risque", ("risque", "risk")),
    ("statut", ("statut", "status", "etat")),
    ("preuve", ("preuve", "evidence", "proof", "lien")),
    ("version", ("version", "horodatage", "timestamp", "commit")),
    ("etape", ("etape", "step", "phase")),
    ("moment", ("moment", "when", "quand")),
    ("attendu", ("attendu", "resultatattendu", "expected")),
    ("observe", ("observe", "resultatobserve", "observed", "actual", "obtenu")),
    ("decision", ("decision",)),
    ("type", ("type", "nature")),
    ("motif", ("motif", "reason", "raison", "ecart")),
    ("cause", ("cause", "classe", "rootcause")),
    ("baseline", ("baseline", "reference", "avant")),
    ("metrique", ("metrique", "metric", "benefice", "seuil")),
    ("reproduction", ("reproduction", "repro")),
    ("regression", ("regression", "nonregression")),
    ("accord", ("accord", "approval", "approbation", "autorisation", "valide")),
]

# --------------------------------------------------------------------------- #
# Modèle et analyse
# --------------------------------------------------------------------------- #


@dataclass
class Row:
    line: int
    cells: Dict[str, str]

    def get(self, col: str) -> str:
        return self.cells.get(col, "")

    def text(self) -> str:
        return " | ".join(self.cells.values())


@dataclass
class Table:
    line: int
    columns: List[str]
    rows: List[Row]


@dataclass
class Section:
    name: str
    title: str
    line: int
    body: List[Tuple[int, str]] = field(default_factory=list)
    tables: List[Table] = field(default_factory=list)

    def prose(self) -> str:
        """Texte hors tableaux, hors titres, hors lignes vides."""
        return "\n".join(t for _, t in self.body
                         if t.strip() and not t.lstrip().startswith("|"))


@dataclass
class Dossier:
    path: Path
    header: Dict[str, Tuple[int, str]]
    sections: Dict[str, Section]
    decision_kv: Dict[str, Tuple[int, str]]
    full_text: str

    def section(self, name: str) -> Optional[Section]:
        return self.sections.get(name)

    def table(self, name: str) -> Optional[Table]:
        sec = self.sections.get(name)
        return sec.tables[0] if sec and sec.tables else None


def strip_comments(text: str) -> str:
    """Retire les commentaires HTML en conservant les numéros de ligne."""
    def blank(m: "re.Match[str]") -> str:
        return "\n" * m.group(0).count("\n")
    return re.sub(r"<!--.*?-->", blank, text, flags=re.S)


KV_RE = re.compile(r"^\s*(?:[-*]\s+)?\*{0,2}([A-Za-zÀ-ÿ'’ ]{2,40}?)\*{0,2}\s*:\s*(.*?)\s*$")


def classify_section(title: str) -> Optional[str]:
    k = key(title)
    for name, aliases in SECTION_ALIASES:
        if any(k.startswith(a) for a in aliases):
            return name
    return None


def classify_column(header: str) -> str:
    k = key(header)
    for name, aliases in COLUMN_ALIASES:
        if any(k.startswith(a) for a in aliases):
            return name
    return k or "col"


def split_row(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def parse_tables(body: List[Tuple[int, str]]) -> List[Table]:
    tables: List[Table] = []
    i = 0
    while i < len(body):
        ln, text = body[i]
        if text.lstrip().startswith("|") and i + 1 < len(body) and \
                re.match(r"^\s*\|?\s*:?-{2,}", body[i + 1][1]):
            columns = [classify_column(h) for h in split_row(text)]
            rows: List[Row] = []
            j = i + 2
            while j < len(body) and body[j][1].lstrip().startswith("|"):
                cells = split_row(body[j][1])
                if any(c.strip() for c in cells):
                    mapping: Dict[str, str] = {}
                    for idx, col in enumerate(columns):
                        if col not in mapping:
                            mapping[col] = cells[idx] if idx < len(cells) else ""
                    rows.append(Row(body[j][0], mapping))
                j += 1
            tables.append(Table(ln, columns, rows))
            i = j
        else:
            i += 1
    return tables


def parse(path: Path) -> Dossier:
    raw = path.read_text(encoding="utf-8")
    text = strip_comments(raw)
    lines = text.splitlines()
    header: Dict[str, Tuple[int, str]] = {}
    sections: Dict[str, Section] = {}
    current: Optional[Section] = None
    in_fence = False
    for idx, line in enumerate(lines, start=1):
        if line.strip().startswith("```"):
            in_fence = not in_fence
        m = re.match(r"^##\s+(.+?)\s*#*\s*$", line) if not in_fence else None
        if m and not line.startswith("###"):
            name = classify_section(m.group(1))
            if name and name not in sections:
                current = Section(name, m.group(1), idx)
                sections[name] = current
            else:
                current = None if not name else Section(name, m.group(1), idx)
            continue
        if current is None:
            if not sections and not line.startswith("#"):
                kv = KV_RE.match(line)
                if kv and not line.lstrip().startswith("|"):
                    header[key(kv.group(1))] = (idx, kv.group(2))
            continue
        current.body.append((idx, line))
    decision_kv: Dict[str, Tuple[int, str]] = {}
    for sec in sections.values():
        sec.tables = parse_tables(sec.body)
        if sec.name == "decision":
            for ln, line in sec.body:
                kv = KV_RE.match(line)
                if kv and not line.lstrip().startswith("|"):
                    decision_kv[key(kv.group(1))] = (ln, kv.group(2))
    return Dossier(path, header, sections, decision_kv, text)


# --------------------------------------------------------------------------- #
# Constatations
# --------------------------------------------------------------------------- #


@dataclass
class Finding:
    check: str
    severity: str
    file: str
    line: int
    message: str
    group: str = ""
    rule: str = ""

    def __post_init__(self) -> None:
        meta = CHECKS[self.check]
        self.group = meta["group"]
        self.rule = meta["rule"]


class Auditor:
    def __init__(self, dossier: Dossier):
        self.d = dossier
        self.findings: List[Finding] = []
        mode_v = self._hv("mode")
        risk_v = self._hv("risque", "risk")
        self.mode = lookup(mode_v, MODES) if mode_v else None
        self.risk = lookup(risk_v, RISKS) if risk_v else None

    # -- utilitaires --------------------------------------------------------
    def _hv(self, *names: str) -> str:
        for n in names:
            if n in self.d.header:
                return self.d.header[n][1]
        return ""

    def _hl(self, *names: str) -> int:
        for n in names:
            if n in self.d.header:
                return self.d.header[n][0]
        return 1

    def add(self, check: str, line: int, message: str) -> None:
        meta = CHECKS[check]
        if meta["mode"] == "complet" and self.mode == "leger":
            return
        self.findings.append(Finding(check, meta["sev"], str(self.d.path), line, message))

    @staticmethod
    def mentions(row: Row, ident: str) -> bool:
        return re.search(r"(?<![A-Za-z0-9-])" + re.escape(ident) + r"(?![A-Za-z0-9])",
                         row.text()) is not None

    def journal_rows(self) -> List[Row]:
        t = self.d.table("journal")
        return t.rows if t else []

    def step_of(self, row: Row) -> Optional[str]:
        return lookup(row.get("etape"), STEPS)

    # -- passes -------------------------------------------------------------
    def run(self) -> List[Finding]:
        self.structure()
        self.criteria()
        self.evidence()
        self.loops()
        self.metacontrol()
        self.decision()
        return self.findings

    def structure(self) -> None:
        d = self.d
        if self.mode is None or self.risk is None:
            missing = []
            if self.mode is None:
                missing.append("Mode (léger | complet)")
            if self.risk is None:
                missing.append("Risque (faible | moyen | élevé)")
            self.add("ST007", 1, "En-tête manquant ou invalide : " + ", ".join(missing))
        for name, check, label in (("objectif", "ST001", "Objectif"),
                                   ("perimetre", "ST002", "Périmètre"),
                                   ("non_perimetre", "ST003", "Non-périmètre"),
                                   ("limites", "ST005", "Limites et non-vérifié")):
            sec = d.section(name)
            if sec is None:
                self.add(check, 1, f"Section « {label} » introuvable")
            elif is_empty(sec.prose()) and not any(t.rows for t in sec.tables):
                self.add(check, sec.line, f"Section « {label} » vide")
            elif name == "limites" and all(is_empty(re.sub(r"^\s*[-*]\s*", "", t))
                                           for t in sec.prose().splitlines()):
                self.add(check, sec.line, "Section « Limites et non-vérifié » sans contenu réel")
        mat = d.table("matrice")
        if mat is None or not mat.rows:
            sec = d.section("matrice")
            self.add("ST004", sec.line if sec else 1, "Aucune ligne de critère")
        jr = d.table("journal")
        if jr is None or not jr.rows:
            sec = d.section("journal")
            self.add("ST008", sec.line if sec else 1, "Aucune ligne de journal de contrôle")
        if self.decision_value() is None:
            sec = d.section("decision")
            ln, raw = d.decision_kv.get("decision", (sec.line if sec else 1, ""))
            self.add("ST006", ln, f"Décision « {raw} » hors vocabulaire (continuer, corriger, "
                     "replanifier, livrer, observer, maintenir, arrêter)" if raw
                     else "Ligne « Décision: … » introuvable dans la section Décision")

    def decision_value(self) -> Optional[str]:
        raw = self.d.decision_kv.get("decision", (0, ""))[1]
        return lookup(raw, DECISIONS) if raw else None

    def criteria(self) -> None:
        mat = self.d.table("matrice")
        if mat is None:
            return
        cols = set(mat.columns)
        for col, check in (("controle", "CR001"), ("oracle", "CR002"), ("critere", "CR003")):
            if col not in cols and mat.rows:
                self.add(check, mat.line, f"Colonne « {col} » absente de la matrice")
        seen: Dict[str, int] = {}
        for row in mat.rows:
            ident = row.get("id").strip("`* ")
            label = ident or f"ligne {row.line}"
            if is_empty(ident):
                self.add("CR007", row.line, "Ligne de critère sans identifiant")
            elif ident in seen:
                self.add("CR005", row.line, f"{ident} déjà défini ligne {seen[ident]}")
            else:
                seen[ident] = row.line
            if "controle" in cols and is_empty(row.get("controle")):
                self.add("CR001", row.line, f"{label} : aucun contrôle associé")
            if "oracle" in cols and is_empty(row.get("oracle")):
                self.add("CR002", row.line, f"{label} : aucun oracle")
            crit = row.get("critere")
            if "critere" in cols and is_empty(crit):
                self.add("CR003", row.line, f"{label} : critère vérifiable vide")
            elif crit and self.vague(crit):
                self.add("CR004", row.line, f"{label} : « {crit} » n'énonce ni seuil ni condition")
            st = row.get("statut")
            if "statut" in cols and not is_empty(st) and lookup(st, STATUS) is None:
                self.add("CR006", row.line, f"{label} : statut « {st} » inconnu")

    VAGUE = re.compile(
        r"\b(fonctionne\w*|correct\w*|rapide\w*|intuiti\w*|convivial\w*|user[- ]friendly|"
        r"robuste\w*|performan\w*|bien|facile\w*|optimal\w*|propre\w*|simple\w*|efficace\w*|"
        r"fluide\w*|fast|works?|properly|efficient\w*|easy|nice|good|clean|reactif\w*|"
        r"satisfaisant\w*|acceptable\w*|adequat\w*)\b")
    OBSERVABLE = re.compile(
        r"\d|\b(quand|lorsque|si|alors|tant que|chaque|aucun\w*|tou[ts]e?s?|exactement|egal\w*|"
        r"retourne|renvoie|produit|refuse|rejette|affiche|contient|when|if|then|while|every|no|"
        r"returns?|rejects?|equals?)\b|[<>=≤≥→]")

    def vague(self, text: str) -> bool:
        t = norm(text)
        return bool(self.VAGUE.search(t)) and not self.OBSERVABLE.search(t)

    SYNTHETIC = re.compile(
        r"\b(devrait|devraient|should|would|probablement|sans doute|normalement|je pense|"
        r"presumably|likely|a executer|to be run|a lancer|sera execute|will run|"
        r"en principe)\b")
    COMMAND_ONLY = re.compile(
        r"^`?\$?\s*(pytest|python3?|npm|npx|pnpm|yarn|go test|cargo|mvn|gradle|make|dotnet|"
        r"bundle|rspec|vitest|jest|phpunit|tox)\b[^`]*`?$")
    FROM_OUTPUT = re.compile(
        r"\b(sortie (actuelle|observee|obtenue|courante)|resultat (actuel|obtenu|observe|courant)|"
        r"ce que (le code|la fonction|le programme|l'implementation) (retourne|renvoie|produit)|"
        r"valeur (retournee|renvoyee) par|copie(e)? (de|depuis) la sortie|snapshot (actuel|courant)|"
        r"current output|actual output|whatever (it|the code) returns|recorded from (the )?run|"
        r"capture (de|depuis) l'execution)\b")

    def evidence(self) -> None:
        mat = self.d.table("matrice")
        rows = mat.rows if mat else []
        executed_any = False
        passed_any = False
        for row in rows:
            ident = row.get("id") or f"ligne {row.line}"
            st = lookup(row.get("statut"), STATUS)
            proof = row.get("preuve")
            if st in EXECUTED_STATUSES:
                executed_any = True
                if is_empty(proof):
                    self.add("EV001", row.line, f"{ident} déclaré « {row.get('statut')} » sans preuve")
                if st == "reussi":
                    passed_any = True
            if not is_empty(proof):
                p = norm(proof)
                if self.SYNTHETIC.search(p) or self.COMMAND_ONLY.match(p.strip()):
                    self.add("EV002", row.line, f"{ident} : « {proof} » n'est pas une exécution observée")
            if st == "non executable" and (is_empty(proof) or len(norm(proof).split()) < 3):
                self.add("EV005", row.line, f"{ident} : préciser la cause et l'impact du blocage")
            ora = row.get("oracle")
            if not is_empty(ora) and self.FROM_OUTPUT.search(norm(ora)):
                self.add("EV003", row.line, f"{ident} : oracle « {ora} » recopie le résultat obtenu")
        for row in self.journal_rows():
            st = lookup(row.get("statut"), STATUS)
            if st in EXECUTED_STATUSES:
                executed_any = True
                if "observe" in row.cells and is_empty(row.get("observe")):
                    self.add("EV007", row.line, f"Journal « {row.get('controle')} » : "
                             f"statut « {row.get('statut')} » sans résultat observé")
            if not is_empty(row.get("attendu")) and self.FROM_OUTPUT.search(norm(row.get("attendu"))):
                self.add("EV003", row.line, f"Journal : attendu « {row.get('attendu')} » "
                         "recopie le résultat obtenu")
            obs = row.get("observe")
            if st in EXECUTED_STATUSES and not is_empty(obs) and self.SYNTHETIC.search(norm(obs)):
                self.add("EV002", row.line, f"Journal : observé « {obs} » est une conjecture")
        if passed_any and self.risk in {"moyen", "eleve"}:
            if is_empty(self._hv("version")) or is_empty(self._hv("environnement", "environment")):
                self.add("EV004", self._hl("version", "environnement"),
                         "En-têtes Version et Environnement requis pour reproduire les preuves")
        if self.decision_value() in SHIPPING_DECISIONS and not executed_any:
            self.add("EV006", self.d.decision_kv.get("decision", (1, ""))[0],
                     "Décision de livrer alors qu'aucun contrôle n'a le statut exécuté, réussi ou échoué")

    def loops(self) -> None:
        journal = self.journal_rows()
        for row in journal:
            if not is_empty(row.get("etape")) and self.step_of(row) is None:
                self.add("LP012", row.line, f"Étape « {row.get('etape')} » inconnue")
            if "moment" in row.cells and not is_empty(row.get("moment")) and \
                    lookup(row.get("moment"), MOMENTS) is None:
                self.add("LP012", row.line, f"Moment « {row.get('moment')} » inconnu")
        if journal and not any(lookup(r.get("moment"), MOMENTS) in {"avant", "pendant"}
                               for r in journal):
            self.add("LP011", journal[0].line,
                     "Toutes les lignes du journal sont « après » : Control n'a jamais été exercé en continu")
        changes = self.d.table("changements")
        if changes is None:
            return
        for row in changes.rows:
            ident = row.get("id").strip("`* ")
            ctype = lookup(row.get("type"), CHANGE_TYPES)
            if is_empty(ident) or ctype is None:
                self.add("LP010", row.line,
                         f"Changement « {ident or '?'} » : type « {row.get('type')} » "
                         "attendu Correct | Improve | Add, identifiant requis")
                continue
            if ctype == "correct":
                cause = lookup(row.get("cause"), CAUSES)
                if cause is None:
                    self.add("LP001", row.line, f"{ident} : cause « {row.get('cause')} » non classée "
                             "(exigence, conception, implémentation, test, mesure, environnement)")
                elif cause in {"exigence", "conception"} and not any(
                        self.step_of(j) == "plan" and self.mentions(j, ident) for j in journal):
                    self.add("LP002", row.line, f"{ident} : cause « {cause} » → la boucle compétente "
                             "est Plan, pas un correctif local")
                if is_empty(row.get("reproduction")):
                    self.add("LP003", row.line, f"{ident} : aucune reproduction de l'écart")
                if is_empty(row.get("regression")):
                    self.add("LP004", row.line, f"{ident} : aucun contrôle de régression")
            elif ctype == "improve":
                if is_empty(row.get("baseline")):
                    self.add("LP005", row.line, f"{ident} : baseline absente")
                metric = row.get("metrique")
                qual = norm(metric).startswith("qualitati") and len(norm(metric).split()) >= 4
                if is_empty(metric) or (not qual and not re.search(r"\d|[<>=≤≥]", metric)):
                    self.add("LP006", row.line, f"{ident} : « {metric} » ni chiffré ni justifié "
                             "qualitativement")
            elif ctype == "add":
                acc = norm(row.get("accord"))
                if is_empty(row.get("accord")) or re.match(r"^(non|no|en attente|pending|refus)", acc):
                    self.add("LP007", row.line, f"{ident} : accord « {row.get('accord')} » insuffisant")
                if not any(self.step_of(j) == "plan" and self.mentions(j, ident) for j in journal):
                    self.add("LP008", row.line, f"{ident} : aucune ligne Plan du journal ne cite cet ajout")
            if not any(self.step_of(j) == "control" and self.mentions(j, ident) for j in journal):
                self.add("LP009", row.line, f"{ident} : aucune ligne Control du journal ne le recontrôle")

    META = re.compile(r"\b(mutation|mutant\w*|injection|fault|faute\w* (injectee|introduite)|"
                      r"revue independante|independent review|contre-exemple\w*|counterexample\w*|"
                      r"oracle independant|calcul independant|implementation independante|"
                      r"differential|differentiel\w*|fuzz\w*)\b")
    REGRESSION = re.compile(r"\b(non-regression|non regression|regression|suite existante|"
                            r"existing suite|baseline)\b")

    def _all_controls(self) -> str:
        parts: List[str] = []
        mat = self.d.table("matrice")
        for row in (mat.rows if mat else []):
            parts += [row.get("controle"), row.get("exigence"), row.get("id")]
        for row in self.journal_rows():
            parts += [row.get("controle"), row.get("attendu")]
        ch = self.d.table("changements")
        for row in (ch.rows if ch else []):
            parts += [row.get("regression")]
        return norm(" \n ".join(p for p in parts if p))

    def metacontrol(self) -> None:
        controls = self._all_controls()
        line = self._hl("risque", "risk")
        if self.risk == "eleve" and not self.META.search(controls):
            self.add("MC001", line, "Risque élevé : prévoir mutation, injection de faute, contre-exemple "
                     "ou oracle indépendant pour éprouver les tests eux-mêmes")
        if self.risk in {"moyen", "eleve"}:
            mat = self.d.table("matrice")
            has_r = any(norm(r.get("id")).startswith("r-") for r in (mat.rows if mat else []))
            if not has_r and not self.REGRESSION.search(controls):
                self.add("MC002", line, "Aucun critère R-* ni contrôle de non-régression")

    VALUE_CLAIM = re.compile(
        r"\b(valeur (utilisateur|metier|client) (est )?(prouvee|demontree|validee|confirmee)|"
        r"(prouve|demontre|confirme) la valeur|les utilisateurs (sont satisfaits|adorent|valident)|"
        r"user value (is )?(proven|demonstrated|validated)|users love)\b")

    def decision(self) -> None:
        dec = self.decision_value()
        dkv = self.d.decision_kv
        line = dkv.get("decision", (1, ""))[0]
        if dec in SHIPPING_DECISIONS:
            accepted = dkv.get("risquesacceptes", dkv.get("acceptedrisks", (0, "")))[1]
            mat = self.d.table("matrice")
            for row in (mat.rows if mat else []):
                st = lookup(row.get("statut"), STATUS)
                ident = row.get("id").strip("`* ")
                if st in {"echoue", "prevu", "ecrit"} and ident and \
                        not re.search(r"(?<![A-Za-z0-9-])" + re.escape(ident) + r"(?![A-Za-z0-9])",
                                      accepted or ""):
                    self.add("DC001", row.line, f"{ident} est « {row.get('statut')} » : le corriger, "
                             "ou le citer dans « Risques acceptés » avec son arbitre")
            signals = dkv.get("signauxdobservation", dkv.get("observationsignals", (0, "")))[1]
            if dec == "livrer" and is_empty(signals):
                self.add("DC002", line, "Préciser « Signaux d'observation: » (signal, seuil, propriétaire)")
        if self.VALUE_CLAIM.search(norm(self.d.full_text)):
            if not any(self.step_of(r) == "observe" and lookup(r.get("statut"), STATUS) in
                       EXECUTED_STATUSES for r in self.journal_rows()):
                self.add("DC003", line, "Valeur revendiquée sans observation réelle exécutée")


# --------------------------------------------------------------------------- #
# Découverte, filtrage, rendu
# --------------------------------------------------------------------------- #

DOSSIER_MARK = re.compile(r"^#\s+(dossier\s+piccia|piccia\s+dossier)\b", re.I | re.M)


def discover(paths: Sequence[str]) -> Tuple[List[Path], List[str]]:
    files: List[Path] = []
    errors: List[str] = []
    for p in paths:
        path = Path(p)
        if path.is_file():
            files.append(path)
        elif path.is_dir():
            for f in sorted(path.rglob("*.md")):
                if any(part in {"node_modules", ".git", "assets"} for part in f.parts):
                    continue
                try:
                    if DOSSIER_MARK.search(f.read_text(encoding="utf-8", errors="replace")):
                        files.append(f)
                except OSError as exc:
                    errors.append(f"{f}: {exc}")
        else:
            errors.append(f"{p}: introuvable")
    return files, errors


def audit_file(path: Path) -> List[Finding]:
    return Auditor(parse(path)).run()


def select(findings: List[Finding], only: Optional[Sequence[str]],
           ignore: Optional[Sequence[str]]) -> List[Finding]:
    out = findings
    if only:
        wanted = {o.strip().lower() for o in only}
        out = [f for f in out if f.group in wanted or f.check.lower() in wanted]
    if ignore:
        skip = {i.strip().upper() for i in ignore}
        out = [f for f in out if f.check not in skip]
    return out


def list_checks() -> str:
    lines = [f"{'ID':6} {'SEV':5} {'MODE':7} {'GROUPE':11} {'RÈGLE':13} TITRE"]
    for cid, meta in CHECKS.items():
        lines.append(f"{cid:6} {meta['sev']:5} {meta['mode']:7} {meta['group']:11} "
                     f"{meta['rule']:13} {meta['title']}")
    lines.append(f"\n{len(CHECKS)} vérifications, groupes : {', '.join(GROUPS)}")
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="audit_piccia.py",
                                 description="Audite un ou plusieurs dossiers PICCIA.")
    ap.add_argument("paths", nargs="*", help="fichiers ou répertoires (défaut : .)")
    ap.add_argument("--json", action="store_true", help="sortie JSON sur stdout")
    ap.add_argument("--fail-on", choices=["info", "warn", "error"], default="error")
    ap.add_argument("--only", help="groupes ou IDs séparés par des virgules")
    ap.add_argument("--ignore", help="IDs à ignorer, séparés par des virgules")
    ap.add_argument("--list-checks", action="store_true")
    ap.add_argument("--version", action="version", version=f"%(prog)s {VERSION}")
    args = ap.parse_args(argv)

    if args.list_checks:
        print(list_checks())
        return 0
    only = args.only.split(",") if args.only else None
    if only:
        unknown = [o for o in only if o.strip().lower() not in GROUPS
                   and o.strip().upper() not in CHECKS]
        if unknown:
            print(f"erreur : --only inconnu : {', '.join(unknown)}", file=sys.stderr)
            return 2
    files, errors = discover(args.paths or ["."])
    for e in errors:
        print(f"erreur : {e}", file=sys.stderr)
    if not files:
        print("erreur : aucun dossier PICCIA trouvé (titre « # Dossier PICCIA … » attendu)",
              file=sys.stderr)
        return 2
    findings: List[Finding] = []
    for f in files:
        try:
            findings += audit_file(f)
        except (OSError, UnicodeDecodeError) as exc:
            print(f"erreur : {f}: {exc}", file=sys.stderr)
            return 2
    findings = select(findings, only, args.ignore.split(",") if args.ignore else None)
    findings.sort(key=lambda x: (x.file, x.line, x.check))
    threshold = SEVERITY_RANK[args.fail_on]
    failing = [f for f in findings if SEVERITY_RANK[f.severity] >= threshold]
    counts = {s: sum(1 for f in findings if f.severity == s) for s in ("error", "warn", "info")}

    if args.json:
        print(json.dumps({"version": VERSION, "files": [str(f) for f in files],
                          "summary": {**counts, "fail_on": args.fail_on, "failing": len(failing)},
                          "findings": [asdict(f) for f in findings]},
                         ensure_ascii=False, indent=2))
    else:
        for f in findings:
            print(f"{f.file}:{f.line}: {f.severity.upper()} {f.check} [{f.rule}] "
                  f"{CHECKS[f.check]['title']} — {f.message}")
        print(f"\n{len(files)} dossier(s), {counts['error']} erreur(s), {counts['warn']} "
              f"avertissement(s) — seuil {args.fail_on} : {'ÉCHEC' if failing else 'OK'}")
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
