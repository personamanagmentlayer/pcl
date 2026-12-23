#!/usr/bin/env python3
"""
iso20022_lint.py -- content linter for ISO 20022 payment and reporting messages.

Part of the `banking-expert` skill of the PCL standard library. Standard library
only: no third-party imports, no network at runtime, no schema files on disk.

    python3 iso20022_lint.py msg.xml
    python3 iso20022_lint.py outbox/ --profile cbpr --fail-on warn
    python3 iso20022_lint.py msg.xml --json
    python3 iso20022_lint.py --list-checks

WHAT THIS CHECKS
----------------
The defects that survive XSD validation and get a payment repaired, returned or
investigated downstream: identifiers that do not propagate (UETR, EndToEndId,
InstrId), group counts and control sums that disagree with the transactions they
describe, malformed BIC / IBAN / LEI (with the real mod-97 and ISO 7064 MOD 97-10
check-digit arithmetic, not a regex), currency and minor-unit errors, FX legs that
do not reconcile, dates without a time zone, postal addresses that are not
structured, values sitting at exactly their ISO maximum length (the signature of a
truncation at a translation hop), characters that will not survive an MT hop,
screening-hostile party names, agent-chain shapes that contradict the settlement
method, and remittance information that breaks reconciliation.

WHAT THIS EXPLICITLY DOES *NOT* CHECK
-------------------------------------
  * It is NOT an XSD validator. It does not load, fetch or enforce any ISO 20022
    schema. Element cardinality, ordering, type facets and message-definition
    conformance are out of scope -- run a real schema validator as well. A message
    can pass this linter and be rejected by the XSD, and vice versa.
  * It is NOT a scheme-certification or MI-acceptance tool. Passing it does not
    mean CBPR+, T2, CHAPS, Fedwire, RITS or any other infrastructure will accept
    the message. The layer that actually rejects you is the MI-specific usage
    guideline, which is versioned, licensed reference data this tool does not ship.
  * It does NOT verify code-list *membership*. Purpose codes, category purpose
    codes, service levels, bank transaction codes and country codes are versioned
    external code sets (invariant B2 -- dated reference data with a named owner).
    This tool checks the SHAPE of a code, never whether it is in the list in force
    on your value date.
  * It does NOT verify that an IBAN, BIC or LEI actually EXISTS or is active. Check
    digits are arithmetic, not existence. Use the GLEIF and SWIFTRef reference data
    for that.
  * It does NOT screen. I13 flags names that cannot be screened meaningfully; it is
    not a sanctions, PEP or adverse-media control (invariant B12 -- screening is a
    property of the counterparty book, not a hop in the payment path).

GUIDELINE OVERLAYS KNOWN TO THIS TOOL (--profile)
-------------------------------------------------
  generic  ISO 20022 base standard only. The permissive layer: almost everything is
           optional, so this profile fires only on defects that are wrong under any
           usage guideline. This is the default.
  cbpr     CBPR+ (cross-border FI-to-FI over SWIFT). Adds: UETR required on payment
           instructions, hybrid postal-address minimum (Country + Town Name) as an
           error, UTC offset on CreDtTm as an error.
  hvps     HVPS+ (high-value market infrastructures). As cbpr, plus a preference for
           the 8-character BIC over an 11-character BIC whose branch code is XXX.
           NOTE: HVPS+ is an abstraction that T2, CHAPS and Fedwire each implement
           differently. "HVPS+ clean" is not "T2 clean".
  sepa     EPC SEPA credit transfer. Adds: SvcLvl/Cd expected; NOTPROVIDED is an
           accepted EndToEndId placeholder under SEPA and is therefore NOT reported.

These overlays are approximations held in code, which is precisely what invariant
B2 says not to do with regulatory parameters. They are here so the tool is useful
standalone. In production, drive the severity table from dated reference data with a
named owner, per the RuleWindow pattern in references/payments-and-messaging.md.

SUPPRESSION
-----------
An XML comment on the line before an element silences a check for that element and
everything under it:

    <!-- iso20022-lint: ignore[I10] -->
    <PstlAdr><AdrLine>221B Baker Street</AdrLine></PstlAdr>

Several ids: `ignore[I10,I11]`. A whole file: `<!-- iso20022-lint: ignore-file -->`
anywhere in it.

EXIT CODES
----------
  0  no findings at or above the fail threshold
  1  findings at or above the fail threshold
  2  input could not be parsed, or a path could not be read
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path
from xml.parsers import expat

VERSION = "1.0.0"

# ---------------------------------------------------------------------------
# check registry
# ---------------------------------------------------------------------------

# `confidence` is shown by --list-checks. It says, in plain words, how firmly the
# rule is grounded. Anything that is profile-, version- or scheme-dependent says so
# here AND in the finding text, because a linter that asserts a rule it cannot
# source is worse than one that admits the gap.

SEV_RANK = {"info": 0, "warn": 1, "error": 2}


@dataclass(frozen=True)
class Check:
    id: str
    invariant: str          # PCL invariant id, or "-" when the check is pure format
    severity: str           # default severity; some findings override it
    title: str
    scope: str              # "payment", "any", "report"
    confidence: str


def _c(cid, inv, sev, title, scope, confidence):
    return Check(cid, inv, sev, title, scope, confidence)


CHECKS: dict[str, Check] = {
    c.id: c
    for c in (
        _c("I01", "B13", "error",
           "end-to-end identifiers missing, malformed or not propagated",
           "payment",
           "Firm for UUIDv4 shape (RFC 4122 s4.4) and for duplicate InstrId. "
           "UETR is required by CBPR+ and the MIs, NOT by the base standard, so it "
           "is only required under --profile cbpr/hvps. NOTPROVIDED is a legitimate "
           "EndToEndId under the EPC SEPA rulebooks and is not reported under "
           "--profile sepa."),
        _c("I02", "B13", "error",
           "group count or control sum disagrees with the transactions",
           "payment",
           "Firm. NbOfTxs and CtrlSum are arithmetic over the message itself; no "
           "external reference data is involved. CtrlSum is optional, so its absence "
           "is not reported."),
        _c("I03", "-", "error",
           "BIC malformed, or a branch code the destination may not want",
           "any",
           "Firm for the 8/11 shape (ISO 9362). The preference for BIC8 over a BIC11 "
           "whose branch is XXX is an MI usage-guideline convention that this tool "
           "COULD NOT CONFIRM against a primary source in this build; it is therefore "
           "a warn under --profile hvps only, and never under generic."),
        _c("I04", "-", "error",
           "IBAN fails its length, character set or mod-97 check digits",
           "any",
           "Firm. ISO 13616 structure and ISO 7064 MOD 97-10 are computed here, not "
           "pattern-matched. The country length table is embedded reference data (B2) "
           "and is current to the ISO 13616 registry as known to this build; an "
           "unknown country code is reported as unknown, not as invalid."),
        _c("I05", "-", "error",
           "LEI fails its shape or ISO 17442 check digits",
           "any",
           "Firm. ISO 17442 uses the same ISO 7064 MOD 97-10 as the IBAN, computed "
           "over all 20 characters, remainder must be 1. Existence and registration "
           "status are NOT checked -- that needs GLEIF data."),
        _c("I06", "-", "error",
           "amount currency or precision is wrong",
           "any",
           "Firm for the alpha-3 shape and for scientific notation / digit count. The "
           "minor-unit table is a PARTIAL embedded copy of ISO 4217 (B2): only the "
           "exponents named in the source spec plus the common zero-decimal "
           "currencies. A currency absent from the table is assumed to have 2 minor "
           "units and is NOT reported as unknown. Non-positive amounts are reported "
           "on payment instructions ONLY -- a zero balance in a camt report is legal."),
        _c("I07", "-", "warn",
           "FX leg does not reconcile, or is missing its exchange rate",
           "payment",
           "The missing-rate case is firm. The reconciliation is deliberately loose: "
           "the standard does not fix the DIRECTION of XchgRate, so both directions "
           "are tried and the finding fires only if NEITHER reconciles within one "
           "minor unit. Skipped entirely when ChrgsInf is present, because deducted "
           "charges legitimately break the arithmetic."),
        _c("I08", "-", "warn",
           "date malformed, back-valued, or a timestamp with no UTC offset",
           "payment",
           "Firm for ISO 8601 shape and calendar validity. The UTC offset is required "
           "by CBPR+/HVPS+ and by CPMI's common time convention, not by the base XSD, "
           "so it is an error only under those profiles. The back-valuation window is "
           "a heuristic (1 day) and is a warn."),
        _c("I09", "-", "warn",
           "external code is not a well-formed 4-character code",
           "payment",
           "SHAPE ONLY -- see B2. Purpose, category-purpose and service-level codes "
           "are versioned external code sets; this tool does not and cannot check "
           "MEMBERSHIP. The SEPA SvcLvl expectation is per the EPC rulebook family "
           "and is a warn under --profile sepa only."),
        _c("I10", "B13", "warn",
           "postal address is unstructured or below the hybrid minimum",
           "payment",
           "READINESS SIGNAL, NOT A REJECTION RULE. The November 2026 structured-"
           "address mandate was DEFERRED on 27 August 2026 with no replacement date; "
           "SR2025 remains the operative payments release. SWIFT's own public pages "
           "still carry the pre-deferral text, so do not plan from them. camt.052/053/"
           "054 are carved out of the requirement and are never reported here. The "
           "hybrid minimum (Ctry + TwnNm, CPMI Requirement 11) is an error under "
           "--profile cbpr and hvps, and a warn otherwise."),
        _c("I11", "B13", "warn",
           "value sits at exactly its ISO maximum length (truncation signature)",
           "any",
           "Heuristic by construction, and deliberately so: a value at exactly the "
           "maximum is USUALLY a value that was cut, but sometimes one that happened "
           "to fit. Always a warn, never an error."),
        _c("I12", "-", "warn",
           "characters that will not survive a translation hop",
           "any",
           "Firm for C0/C1 control characters (always an error). The SWIFT `x` "
           "character set is firm for FIN/MT, but a message that never touches MT may "
           "legitimately carry the extended character set, so non-`x` characters are "
           "a warn. Non-NFC sequences are a warn."),
        _c("I13", "B12", "warn",
           "party name cannot be screened meaningfully",
           "payment",
           "The filler-value list is firm (these are known repair triggers). The "
           "single-token rule is a heuristic and stays a warn, because single-token "
           "corporate names are legitimate."),
        _c("I14", "-", "warn",
           "agent chain contradicts the settlement method",
           "payment",
           "PROFILE-DEPENDENT AND PARTLY UNCONFIRMED. SettlementMethod COVE on a "
           "pacs.008 is legitimate in the cover method (direct pacs.008 plus a "
           "pacs.009 COV through the correspondents), so it is reported as a warn "
           "asking you to confirm the cover exists with the same UETR -- NOT as an "
           "error. This tool could not confirm the SettlementMethod1Code definitions "
           "against a primary source in this build."),
        _c("I15", "B18", "warn",
           "remittance information breaks reconciliation",
           "payment",
           "Deliberately narrow. Fires only when structured and unstructured "
           "remittance carry references that do not overlap, or when an unstructured "
           "field carries an unmistakably structured reference (ISO 11649 RF, or an "
           "explicit invoice-number pattern). Free-text remittance is never reported "
           "on its own."),
    )
}

ALL_CHECK_IDS = tuple(CHECKS)

# ---------------------------------------------------------------------------
# embedded reference data (B2: in production this is dated, owned, external)
# ---------------------------------------------------------------------------

# ISO 13616 IBAN length by country.
IBAN_LENGTHS: dict[str, int] = {
    "AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22,
    "BH": 22, "BI": 27, "BR": 29, "BY": 28, "CH": 21, "CR": 22, "CY": 28, "CZ": 24,
    "DE": 22, "DJ": 27, "DK": 18, "DO": 28, "EE": 20, "EG": 29, "ES": 24, "FI": 18,
    "FO": 18, "FR": 27, "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28,
    "HN": 28, "HR": 21, "HU": 28, "IE": 22, "IL": 23, "IQ": 23, "IS": 26, "IT": 27,
    "JO": 30, "KW": 30, "KZ": 20, "LB": 28, "LC": 32, "LI": 21, "LT": 20, "LU": 20,
    "LV": 21, "LY": 25, "MC": 27, "MD": 24, "ME": 22, "MK": 19, "MN": 20, "MR": 27,
    "MT": 31, "MU": 30, "NI": 28, "NL": 18, "NO": 15, "OM": 23, "PK": 24, "PL": 28,
    "PS": 29, "PT": 25, "QA": 29, "RO": 24, "RS": 22, "RU": 33, "SA": 24, "SC": 31,
    "SD": 18, "SE": 24, "SI": 19, "SK": 24, "SM": 27, "SO": 23, "ST": 25, "SV": 28,
    "TL": 23, "TN": 24, "TR": 26, "UA": 29, "VA": 22, "VG": 24, "XK": 20,
}

# ISO 4217 minor units. PARTIAL by design -- anything absent is assumed to be 2.
CURRENCY_EXPONENT: dict[str, int] = {
    "JPY": 0, "KRW": 0, "VND": 0,
    "BHD": 3, "JOD": 3, "KWD": 3, "OMR": 3, "TND": 3,
    # common additional zero-decimal currencies, for fewer false positives
    "BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "KMF": 0, "PYG": 0, "RWF": 0,
    "UGX": 0, "UYI": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
    # additional three-decimal currencies
    "IQD": 3, "LYD": 3,
}
DEFAULT_EXPONENT = 2

# SWIFT FIN `x` character set.
SWIFT_X = set(
    "abcdefghijklmnopqrstuvwxyz"
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "0123456789"
    "/-?:().,'+ "
)

# ISO 20022 maximum lengths that matter for truncation detection.
MAX_LENGTHS: dict[str, int] = {
    "Nm": 140,
    "AdrLine": 70,
    "Ustrd": 140,
    "EndToEndId": 35,
}

# Fields that must survive a translation hop, for the character-set check.
TRANSLATION_SENSITIVE = {
    "Nm", "AdrLine", "StrtNm", "TwnNm", "BldgNm", "Dept", "SubDept", "CtrySubDvsn",
    "Ustrd", "EndToEndId", "InstrId", "TxId", "MsgId", "Ref", "AddtlInf",
    "AddtlRmtInf", "Issr", "Id",
}

# Names that make a payment unscreenable.
FILLER_NAMES = {
    "CUSTOMER", "SEE ATTACHED", "SEEATTACHED", "N/A", "NA", "NOTPROVIDED",
    "NOT PROVIDED", "UNKNOWN", "NONE", "NIL", "TEST", "XXX", "X", "-", ".",
    "NO NAME", "ANONYMOUS",
}

# Structured postal-address components (ISO 20022 PostalAddress24/26).
STRUCTURED_ADDR_TAGS = {
    "Dept", "SubDept", "StrtNm", "BldgNb", "BldgNm", "Flr", "PstBx", "Room",
    "PstCd", "TwnNm", "TwnLctnNm", "DstrctNm", "CtrySubDvsn", "Ctry",
}

# Message families this tool recognises, keyed by the document-child local name.
MSG_BY_ROOT_CHILD = {
    "FIToFICstmrCdtTrf": "pacs.008",
    "FIToFICstmrDrctDbt": "pacs.003",
    "FICdtTrf": "pacs.009",
    "FinInstnCdtTrf": "pacs.009",
    "PmtRtr": "pacs.004",
    "FIToFIPmtStsRpt": "pacs.002",
    "FIToFIPmtCxlReq": "camt.056",
    "CstmrCdtTrfInitn": "pain.001",
    "CstmrPmtStsRpt": "pain.002",
    "CstmrDrctDbtInitn": "pain.008",
    "CstmrPmtRvsl": "pain.007",
    "BkToCstmrStmt": "camt.053",
    "BkToCstmrAcctRpt": "camt.052",
    "BkToCstmrDbtCdtNtfctn": "camt.054",
    "AcctRptgReq": "camt.060",
}

# Transaction block local name, and the amount used for the control sum.
TX_SHAPE = {
    "pacs.008": ("CdtTrfTxInf", "IntrBkSttlmAmt"),
    "pacs.009": ("CdtTrfTxInf", "IntrBkSttlmAmt"),
    "pacs.003": ("DrctDbtTxInf", "IntrBkSttlmAmt"),
    "pacs.004": ("TxInf", "RtrdIntrBkSttlmAmt"),
    "pain.001": ("CdtTrfTxInf", "InstdAmt"),
    "pain.008": ("DrctDbtTxInf", "InstdAmt"),
}

PAYMENT_FAMILIES = set(TX_SHAPE)
REPORT_FAMILIES = {"camt.052", "camt.053", "camt.054", "camt.060"}

PROFILES = ("generic", "cbpr", "hvps", "sepa")

# Back-valuation tolerance for I08, in days.
BACKDATE_TOLERANCE_DAYS = 1

# ---------------------------------------------------------------------------
# check-digit arithmetic
# ---------------------------------------------------------------------------


def mod97(s: str) -> int:
    """ISO 7064 MOD 97-10 over an alphanumeric string, digit by digit.

    Letters expand to two digits (A=10 .. Z=35). Computed incrementally so no
    arbitrarily large integer is built. Returns the remainder; a valid IBAN or LEI
    has remainder 1.
    """
    rem = 0
    for ch in s:
        if "0" <= ch <= "9":
            rem = (rem * 10 + (ord(ch) - 48)) % 97
        elif "A" <= ch <= "Z":
            rem = (rem * 100 + (ord(ch) - 55)) % 97
        else:
            raise ValueError(ch)
    return rem


def iban_remainder(iban: str) -> int:
    """Rearranged IBAN remainder. 1 means the check digits are correct."""
    return mod97(iban[4:] + iban[:4])


def lei_remainder(lei: str) -> int:
    """ISO 17442 remainder over the whole 20-character LEI. 1 means correct."""
    return mod97(lei)


# ---------------------------------------------------------------------------
# dates, without importing datetime
# ---------------------------------------------------------------------------

_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_DATETIME_RE = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})"
    r"T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?"
    r"(Z|[+-]\d{2}:\d{2})?$"
)
_MONTH_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def _is_leap(y: int) -> bool:
    return y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)


def _valid_ymd(y: int, m: int, d: int) -> bool:
    if not 1 <= m <= 12:
        return False
    last = _MONTH_DAYS[m - 1] + (1 if m == 2 and _is_leap(y) else 0)
    return 1 <= d <= last


def _days_from_civil(y: int, m: int, d: int) -> int:
    """Days since 1970-01-01 (Howard Hinnant's civil-from-days, inverted)."""
    y -= m <= 2
    era = (y if y >= 0 else y - 399) // 400
    yoe = y - era * 400
    doy = (153 * (m + (-3 if m > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def parse_iso_date(s: str):
    """Return (day_number, None) or (None, reason)."""
    m = _DATE_RE.match(s or "")
    if not m:
        return None, "not an ISO 8601 calendar date (YYYY-MM-DD)"
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not _valid_ymd(y, mo, d):
        return None, "not a real calendar date"
    return _days_from_civil(y, mo, d), None


def parse_iso_datetime(s: str):
    """Return (day_number, has_offset, None) or (None, None, reason)."""
    m = _DATETIME_RE.match(s or "")
    if not m:
        return None, None, "not an ISO 8601 date-time (YYYY-MM-DDThh:mm:ss[.sss][Z|+hh:mm])"
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not _valid_ymd(y, mo, d):
        return None, None, "not a real calendar date"
    hh, mi, ss = int(m.group(4)), int(m.group(5)), int(m.group(6))
    if hh > 23 or mi > 59 or ss > 60:
        return None, None, "time of day out of range"
    return _days_from_civil(y, mo, d), m.group(7) is not None, None


# ---------------------------------------------------------------------------
# document model
# ---------------------------------------------------------------------------

COMMENT_TAG = "#comment"


class Node:
    """A namespace-stripped XML node with a parent pointer and a source line."""

    __slots__ = ("tag", "uri", "attrs", "text", "children", "parent", "line", "_path")

    def __init__(self, tag, uri, attrs, text, parent, line):
        self.tag = tag
        self.uri = uri
        self.attrs = attrs
        self.text = text
        self.children: list[Node] = []
        self.parent: Node | None = parent
        self.line: int | None = line
        self._path: str | None = None

    # -- traversal ---------------------------------------------------------

    def elements(self):
        for c in self.children:
            if c.tag != COMMENT_TAG:
                yield c

    def walk(self):
        """Pre-order over elements only (comments excluded)."""
        for c in self.elements():
            yield c
            yield from c.walk()

    def find(self, path: str):
        """First descendant matching a `/`-separated chain of local names."""
        for n in self.findall(path):
            return n
        return None

    def findall(self, path: str):
        parts = path.split("/")
        current = [self]
        for part in parts:
            nxt = []
            for node in current:
                for c in node.elements():
                    if c.tag == part:
                        nxt.append(c)
            current = nxt
            if not current:
                return []
        return current

    def value(self, path: str):
        n = self.find(path)
        return n.value_text() if n is not None else None

    def value_text(self):
        return (self.text or "").strip()

    def descendants(self, *tags: str):
        want = set(tags)
        for n in self.walk():
            if n.tag in want:
                yield n

    # -- identity ----------------------------------------------------------

    @property
    def path(self) -> str:
        if self._path is None:
            segs = []
            cur: Node | None = self
            while cur is not None and cur.tag != COMMENT_TAG:
                seg = cur.tag
                p = cur.parent
                if p is not None:
                    sibs = [c for c in p.elements() if c.tag == cur.tag]
                    if len(sibs) > 1:
                        for i, s in enumerate(sibs, 1):
                            if s is cur:
                                seg = "%s[%d]" % (cur.tag, i)
                                break
                segs.append(seg)
                cur = cur.parent
            self._path = "/" + "/".join(reversed(segs))
        return self._path


class ParseError(Exception):
    pass


def _local(tag: str) -> tuple[str, str]:
    if tag.startswith("{"):
        uri, _, local = tag[1:].partition("}")
        return local, uri
    return tag, ""


def _expat_positions(data: bytes) -> list[int] | None:
    """Line numbers for every start-element and in-tree comment, in document order.

    Runs a second, throwaway expat pass. ElementTree's C accelerator exposes no
    expat handle, and the pure-Python fallback is not guaranteed, so document order
    is used as the join key. Returns None if anything at all goes wrong -- line
    numbers are a convenience, and the element path is always available instead.
    """
    lines: list[int] = []
    depth = [0]
    try:
        p = expat.ParserCreate()

        def start(_name, _attrs):
            lines.append(p.CurrentLineNumber)
            depth[0] += 1

        def end(_name):
            depth[0] -= 1

        def comment(_text):
            if depth[0] >= 1:          # ET drops comments outside the root
                lines.append(p.CurrentLineNumber)

        p.StartElementHandler = start
        p.EndElementHandler = end
        p.CommentHandler = comment
        p.Parse(data, True)
    except Exception:
        return None
    return lines


def parse_document(data: bytes) -> Node:
    """Parse to a Node tree. Raises ParseError on anything malformed."""
    builder = ET.TreeBuilder(insert_comments=True)
    parser = ET.XMLParser(target=builder)
    try:
        parser.feed(data)
        et_root = parser.close()
    except ET.ParseError as exc:
        raise ParseError(str(exc)) from exc
    except Exception as exc:                      # expat quirks, bad encodings
        raise ParseError("%s: %s" % (type(exc).__name__, exc)) from exc
    if et_root is None:
        raise ParseError("document contains no root element")

    positions = _expat_positions(data)
    et_nodes = list(et_root.iter())
    if positions is None or len(positions) != len(et_nodes):
        positions = None                          # degrade: no line numbers

    line_of: dict[int, int] = {}
    if positions is not None:
        for el, ln in zip(et_nodes, positions):
            line_of[id(el)] = ln

    def convert(el, parent: Node | None) -> Node:
        if not isinstance(el.tag, str):           # comment / PI
            node = Node(COMMENT_TAG, "", {}, el.text or "", parent,
                        line_of.get(id(el)))
            return node
        local, uri = _local(el.tag)
        attrs = {_local(k)[0]: v for k, v in el.attrib.items()}
        node = Node(local, uri, attrs, el.text or "", parent, line_of.get(id(el)))
        for child in el:
            node.children.append(convert(child, node))
        return node

    return convert(et_root, None)


# ---------------------------------------------------------------------------
# suppression
# ---------------------------------------------------------------------------

_IGNORE_RE = re.compile(r"iso20022-lint:\s*ignore\[([^\]]*)\]")
_IGNORE_FILE_RE = re.compile(r"iso20022-lint:\s*ignore-file")


class Suppressions:
    def __init__(self):
        self.by_node: dict[int, set[str]] = {}
        self.by_line: dict[int, set[str]] = {}
        self.whole_file = False

    def suppressed(self, node: Node | None, check_id: str) -> bool:
        if self.whole_file:
            return True
        cur = node
        while cur is not None:
            ids = self.by_node.get(id(cur))
            if ids and check_id in ids:
                return True
            if cur.line is not None:
                ids = self.by_line.get(cur.line)
                if ids and check_id in ids:
                    return True
            cur = cur.parent
        return False


def _parse_ids(text: str) -> set[str]:
    out: set[str] = set()
    for m in _IGNORE_RE.finditer(text):
        for raw in m.group(1).split(","):
            raw = raw.strip().upper()
            if raw:
                out.add(raw)
    return out


def collect_suppressions(root: Node, source_text: str) -> Suppressions:
    sup = Suppressions()

    if _IGNORE_FILE_RE.search(source_text):
        sup.whole_file = True
        return sup

    # Structural: a comment silences its next element sibling and that subtree.
    def visit(node: Node):
        pending: set[str] = set()
        for child in node.children:
            if child.tag == COMMENT_TAG:
                pending |= _parse_ids(child.text or "")
                continue
            if pending:
                sup.by_node.setdefault(id(child), set()).update(pending)
                pending = set()
            visit(child)

    visit(root)

    # Line-based: a comment silences the next non-blank source line. Redundant with
    # the structural rule for well-formed input, but it survives odd nesting.
    lines = source_text.splitlines()
    for idx, raw in enumerate(lines):
        ids = _parse_ids(raw)
        if not ids:
            continue
        for j in range(idx + 1, min(idx + 4, len(lines))):
            if lines[j].strip():
                sup.by_line.setdefault(j + 1, set()).update(ids)
                break
    return sup


# ---------------------------------------------------------------------------
# findings
# ---------------------------------------------------------------------------


@dataclass
class Finding:
    check: str
    invariant: str
    severity: str
    file: str
    line: int | None
    xpath: str
    message: str
    value: str
    fix: str

    def location(self) -> str:
        return "%s:%d" % (self.file, self.line) if self.line else self.file

    def to_dict(self) -> dict:
        return {
            "check": self.check,
            "invariant": self.invariant,
            "severity": self.severity,
            "file": self.file,
            "line": self.line,
            "element_path": self.xpath,
            "message": self.message,
            "value": self.value,
            "fix": self.fix,
        }


@dataclass
class Message:
    """One parsed message, with everything the checks need pre-resolved."""
    path: str
    root: Node
    family: str                 # "pacs.008", "camt.053", ... or "unknown"
    body: Node | None           # the document child, e.g. FIToFICstmrCdtTrf
    grp_hdr: Node | None
    txs: list[Node] = field(default_factory=list)
    amount_tag: str = ""
    suppressions: Suppressions = field(default_factory=Suppressions)

    @property
    def is_payment(self) -> bool:
        return self.family in PAYMENT_FAMILIES

    @property
    def is_report(self) -> bool:
        return self.family in REPORT_FAMILIES


class Reporter:
    def __init__(self, msg: Message, enabled: set[str], profile: str):
        self.msg = msg
        self.enabled = enabled
        self.profile = profile
        self.findings: list[Finding] = []

    def add(self, cid: str, node: Node | None, message: str, value,
            fix: str, severity: str | None = None):
        if cid not in self.enabled:
            return
        if self.msg.suppressions.suppressed(node, cid):
            return
        chk = CHECKS[cid]
        text = "" if value is None else str(value)
        if len(text) > 200:
            text = text[:197] + "..."
        text = text.replace("\n", "\\n").replace("\r", "\\r")
        self.findings.append(Finding(
            check=cid,
            invariant=chk.invariant,
            severity=severity or chk.severity,
            file=self.msg.path,
            line=node.line if node is not None else None,
            xpath=node.path if node is not None else "/",
            message=message,
            value=text,
            fix=fix,
        ))


# ---------------------------------------------------------------------------
# message assembly
# ---------------------------------------------------------------------------

_NS_FAMILY_RE = re.compile(r"urn:iso:std:iso:20022:tech:xsd:([a-z]{4}\.\d{3})\.")


def classify(root: Node) -> tuple[str, Node | None]:
    """Return (family, body). family is 'unknown' when unrecognised."""
    body = None
    for child in root.elements():
        body = child
        break

    for candidate in (body, root):
        if candidate is None:
            continue
        m = _NS_FAMILY_RE.search(candidate.uri or "")
        if m:
            return m.group(1), body

    if body is not None and body.tag in MSG_BY_ROOT_CHILD:
        return MSG_BY_ROOT_CHILD[body.tag], body
    return "unknown", body


def build_message(path: str, root: Node, source_text: str) -> Message:
    family, body = classify(root)
    grp_hdr = body.find("GrpHdr") if body is not None else None
    msg = Message(path=path, root=root, family=family, body=body, grp_hdr=grp_hdr)
    msg.suppressions = collect_suppressions(root, source_text)
    if family in TX_SHAPE and body is not None:
        tx_tag, amount_tag = TX_SHAPE[family]
        msg.amount_tag = amount_tag
        msg.txs = [n for n in body.walk() if n.tag == tx_tag]
    return msg


# ---------------------------------------------------------------------------
# small helpers used by several checks
# ---------------------------------------------------------------------------


def _dec(text: str):
    """Decimal or None. Rejects scientific notation and empty strings."""
    if text is None:
        return None
    t = text.strip()
    if not t or "e" in t.lower():
        return None
    try:
        return Decimal(t)
    except (InvalidOperation, ValueError):
        return None


def _amount_of(node: Node) -> tuple[Decimal | None, str]:
    """(value, currency) for an amount element."""
    return _dec(node.value_text()), (node.attrs.get("Ccy") or "").strip()


def _minor_unit(ccy: str) -> Decimal:
    exp = CURRENCY_EXPONENT.get(ccy.upper(), DEFAULT_EXPONENT)
    return Decimal(1).scaleb(-exp)


def _first_amount(tx: Node, tag: str) -> Node | None:
    return tx.find(tag)


# ---------------------------------------------------------------------------
# checks
# ---------------------------------------------------------------------------

_UUID4_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-"
    r"[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)
_BIC_RE = re.compile(r"^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$")
_LEI_RE = re.compile(r"^[A-Z0-9]{18}[0-9]{2}$")
_IBAN_SHAPE_RE = re.compile(r"^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$")
_CCY_RE = re.compile(r"^[A-Z]{3}$")
_CODE4_RE = re.compile(r"^[A-Z0-9]{4}$")


def check_i01(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return
    profile = rep.profile
    uetr_required = profile in ("cbpr", "hvps") and msg.family in (
        "pacs.008", "pacs.009", "pacs.004", "pacs.003")

    seen_instr: dict[str, Node] = {}
    for tx in msg.txs:
        pmt_id = tx.find("PmtId")

        # -- UETR
        uetr_node = pmt_id.find("UETR") if pmt_id is not None else None
        uetr = uetr_node.value_text() if uetr_node is not None else ""
        if not uetr:
            if uetr_required:
                rep.add("I01", pmt_id or tx,
                        "UETR absent on a %s transaction; CBPR+ and the market "
                        "infrastructures require it as the unique end-to-end "
                        "reference (CPMI Requirement 5), and every downstream "
                        "investigation joins on it" % msg.family,
                        "<absent>",
                        "generate one RFC 4122 version-4 UUID at origination and "
                        "carry it byte-identical through returns, cover and "
                        "investigations.")
        elif not _UUID4_RE.match(uetr):
            rep.add("I01", uetr_node,
                    "UETR is not a valid RFC 4122 version-4 UUID (version nibble "
                    "must be 4 and the variant nibble one of 8/9/a/b)",
                    uetr,
                    "replace with a version-4 UUID; do not reuse a reference from "
                    "another identifier space.")
        elif uetr != uetr.lower():
            rep.add("I01", uetr_node,
                    "UETR is not lower-case hexadecimal; RFC 4122 specifies "
                    "lower-case output and CBPR+ follows it, so an upper-case UETR "
                    "can fail a byte-comparison join downstream even though it "
                    "parses",
                    uetr,
                    "lower-case the UETR at origination and never re-case it in "
                    "transit.",
                    severity="warn")

        # -- EndToEndId
        e2e_node = pmt_id.find("EndToEndId") if pmt_id is not None else None
        e2e = e2e_node.value_text() if e2e_node is not None else ""
        if e2e_node is None or not e2e:
            rep.add("I01", pmt_id or tx,
                    "EndToEndId absent or empty; it is the debtor's own reference "
                    "and the only identifier the beneficiary can reconcile against",
                    "<absent>" if e2e_node is None else "<empty>",
                    "populate EndToEndId from the originating system's reference, "
                    "and propagate it unchanged.")
        elif e2e.upper() == "NOTPROVIDED" and rep.profile != "sepa":
            rep.add("I01", e2e_node,
                    "EndToEndId is the placeholder NOTPROVIDED, so the payment "
                    "carries no debtor reference (note: this IS a permitted value "
                    "under the EPC SEPA rulebooks, and is not reported under "
                    "--profile sepa)",
                    e2e,
                    "carry the originator's real reference; use NOTPROVIDED only "
                    "where the scheme explicitly permits it.",
                    severity="warn")

        # -- InstrId uniqueness
        instr_node = pmt_id.find("InstrId") if pmt_id is not None else None
        instr = instr_node.value_text() if instr_node is not None else ""
        if instr:
            prev = seen_instr.get(instr)
            if prev is not None:
                rep.add("I01", instr_node,
                        "InstrId is duplicated within the message (also on "
                        "transaction at %s); it must be unique per instruction or "
                        "status reports and cancellations cannot address a single "
                        "transaction" % prev.path,
                        instr,
                        "make InstrId unique per transaction within the message, "
                        "e.g. by appending the transaction sequence number.")
            else:
                seen_instr[instr] = instr_node


def check_i02(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment or msg.grp_hdr is None:
        return

    def compare(scope_node: Node, txs: list[Node], label: str):
        nb_node = scope_node.find("NbOfTxs")
        if nb_node is None:
            if scope_node is msg.grp_hdr:
                rep.add("I02", scope_node,
                        "%s has no NbOfTxs; the receiver has no independent count "
                        "to verify the message against" % label,
                        "<absent>",
                        "populate NbOfTxs with the number of transaction blocks.")
        else:
            declared = nb_node.value_text()
            try:
                declared_n = int(declared)
            except ValueError:
                rep.add("I02", nb_node,
                        "%s NbOfTxs is not an integer" % label, declared,
                        "populate NbOfTxs with a plain integer count.")
            else:
                if declared_n != len(txs):
                    rep.add("I02", nb_node,
                            "%s NbOfTxs is %d but the message carries %d "
                            "transaction block(s); the receiver will reject or "
                            "part-process" % (label, declared_n, len(txs)),
                            declared,
                            "recount the transaction blocks at serialisation time "
                            "rather than carrying a count from upstream.")

        cs_node = scope_node.find("CtrlSum")
        if cs_node is None:
            return                                # optional; absence is not a defect
        declared_sum = _dec(cs_node.value_text())
        if declared_sum is None:
            rep.add("I02", cs_node,
                    "%s CtrlSum is not a plain decimal" % label,
                    cs_node.value_text(),
                    "write CtrlSum as a plain decimal with no exponent or grouping.")
            return
        total = Decimal(0)
        counted = 0
        for tx in txs:
            amt_node = _first_amount(tx, msg.amount_tag)
            if amt_node is None and msg.amount_tag == "InstdAmt":
                amt_node = tx.find("Amt/InstdAmt")
            if amt_node is None:
                continue
            val, _ccy = _amount_of(amt_node)
            if val is None:
                continue
            total += val
            counted += 1
        if counted != len(txs):
            return                                # incomplete data: I06 owns that
        if total != declared_sum:
            rep.add("I02", cs_node,
                    "%s CtrlSum is %s but the transaction amounts sum to %s "
                    "(difference %s)" % (label, declared_sum, total,
                                         declared_sum - total),
                    cs_node.value_text(),
                    "compute CtrlSum with Decimal over the same amounts you "
                    "serialise, at serialisation time.")

    compare(msg.grp_hdr, msg.txs, "GrpHdr")

    if msg.family in ("pain.001", "pain.008") and msg.body is not None:
        for pmt_inf in msg.body.findall("PmtInf"):
            tx_tag = TX_SHAPE[msg.family][0]
            local_txs = [n for n in pmt_inf.walk() if n.tag == tx_tag]
            compare(pmt_inf, local_txs, "PmtInf")


def check_i03(rep: Reporter):
    for node in rep.msg.root.descendants("BICFI", "BIC", "AnyBIC", "OrgId/AnyBIC"):
        raw = node.value_text()
        if not raw:
            continue
        bic = raw.strip()
        if len(bic) in (9, 10):
            rep.add("I03", node,
                    "BIC is %d characters; ISO 9362 allows only 8 (institution) or "
                    "11 (institution plus branch), so this is a truncated or "
                    "padded value" % len(bic),
                    bic,
                    "send the 8-character BIC, or the full 11-character BIC "
                    "including the branch code.")
            continue
        if not _BIC_RE.match(bic):
            rep.add("I03", node,
                    "BIC does not match ISO 9362 (6 letters, then 2 alphanumerics, "
                    "then an optional 3-character branch code)",
                    bic,
                    "correct the BIC from the SWIFTRef directory; do not "
                    "hand-assemble it.")
            continue
        if len(bic) == 11 and bic[8:] == "XXX" and rep.profile == "hvps":
            rep.add("I03", node,
                    "BIC11 with branch code XXX; some market-infrastructure usage "
                    "guidelines prefer the 8-character form here. CAVEAT: this is a "
                    "profile convention, not an ISO 9362 rule, and it was NOT "
                    "confirmed against a primary source in this build -- verify "
                    "against your destination's guideline before acting",
                    bic,
                    "send the 8-character BIC unless the destination guideline "
                    "requires BIC11.",
                    severity="warn")


def check_i04(rep: Reporter):
    for node in rep.msg.root.descendants("IBAN"):
        raw = node.value_text()
        if not raw:
            continue
        iban = raw.replace(" ", "").upper()
        if not _IBAN_SHAPE_RE.match(iban):
            rep.add("I04", node,
                    "IBAN character set or structure is wrong; ISO 13616 requires "
                    "2 letters, 2 digits, then up to 30 alphanumerics with no "
                    "punctuation",
                    raw,
                    "strip formatting and re-source the IBAN from the account "
                    "master in its electronic (unspaced) form.")
            continue
        country = iban[:2]
        expected = IBAN_LENGTHS.get(country)
        if expected is None:
            rep.add("I04", node,
                    "IBAN country prefix %s is not in this tool's ISO 13616 length "
                    "table, so its length could not be verified (the table is "
                    "embedded reference data -- B2 -- and may lag the registry); "
                    "the check digits were still verified" % country,
                    iban,
                    "confirm the country against the current ISO 13616 registry.",
                    severity="warn")
        elif len(iban) != expected:
            rep.add("I04", node,
                    "IBAN is %d characters but country %s requires %d"
                    % (len(iban), country, expected),
                    iban,
                    "re-source the IBAN; a length error is a data-capture defect, "
                    "not something to pad or trim.")
            continue
        try:
            rem = iban_remainder(iban)
        except ValueError as exc:
            rep.add("I04", node,
                    "IBAN contains a character that cannot be converted for the "
                    "mod-97 check: %r" % (exc.args[0],),
                    iban,
                    "re-source the IBAN in its electronic form.")
            continue
        if rem != 1:
            rep.add("I04", node,
                    "IBAN check digits fail: country %s, ISO 7064 MOD 97-10 "
                    "remainder is %d, a valid IBAN gives 1" % (country, rem),
                    iban,
                    "re-source the IBAN from the account master; never recompute "
                    "the check digits over a BBAN you are not certain of.")


def check_i05(rep: Reporter):
    for node in rep.msg.root.descendants("LEI"):
        raw = node.value_text()
        if not raw:
            continue
        lei = raw.strip().upper()
        if len(lei) != 20:
            rep.add("I05", node,
                    "LEI is %d characters; ISO 17442 fixes it at 20" % len(lei),
                    raw,
                    "re-source the LEI from GLEIF.")
            continue
        if not _LEI_RE.match(lei):
            rep.add("I05", node,
                    "LEI does not match ISO 17442 (18 upper-case alphanumerics "
                    "followed by 2 check digits)",
                    lei,
                    "re-source the LEI from GLEIF; the last two characters must be "
                    "digits.")
            continue
        try:
            rem = lei_remainder(lei)
        except ValueError as exc:
            rep.add("I05", node,
                    "LEI contains a character that cannot be converted for the "
                    "check-digit calculation: %r" % (exc.args[0],),
                    lei,
                    "re-source the LEI from GLEIF.")
            continue
        if rem != 1:
            rep.add("I05", node,
                    "LEI check digits fail: ISO 17442 MOD 97-10 remainder is %d, a "
                    "valid LEI gives 1" % rem,
                    lei,
                    "re-source the LEI from GLEIF; a transcription error here will "
                    "fail CHAPS and other FI-to-FI validations.")


_AMOUNT_TAGS = {
    "IntrBkSttlmAmt", "InstdAmt", "EqvtAmt", "TtlIntrBkSttlmAmt", "Amt",
    "TxAmt", "RtrdIntrBkSttlmAmt", "RtrdInstdAmt", "ChrgsAmt", "TtlChrgsAndTaxAmt",
}


def check_i06(rep: Reporter):
    msg = rep.msg
    for node in msg.root.walk():
        has_ccy = "Ccy" in node.attrs
        if not has_ccy and node.tag not in _AMOUNT_TAGS:
            continue
        if not has_ccy:
            # An amount element with no currency at all. Only assert this where the
            # element genuinely carries money in this message family.
            if node.value_text() and not list(node.elements()):
                rep.add("I06", node,
                        "amount element carries no Ccy attribute, so the value is "
                        "a number with no unit",
                        node.value_text(),
                        "add the ISO 4217 Ccy attribute; never move an amount "
                        "without its currency.")
            continue

        ccy = (node.attrs.get("Ccy") or "").strip()
        raw = node.value_text()

        if not _CCY_RE.match(ccy):
            rep.add("I06", node,
                    "Ccy %r is not a well-formed ISO 4217 alpha-3 code (three "
                    "upper-case letters). NOTE: shape only -- membership of the "
                    "current ISO 4217 list is not checked (B2)" % ccy,
                    raw,
                    "use the ISO 4217 alpha-3 code from your dated currency "
                    "reference data.")
            continue

        if "e" in raw.lower():
            rep.add("I06", node,
                    "amount is in scientific notation; ISO 20022 amounts are plain "
                    "decimals and a receiver parsing this with a fixed-point type "
                    "will reject or misread it",
                    raw,
                    "serialise the amount as a plain decimal string from a Decimal, "
                    "never from a float.")
            continue

        value = _dec(raw)
        if value is None:
            rep.add("I06", node, "amount is not a plain decimal", raw,
                    "serialise the amount as a plain decimal string.")
            continue

        digits = len(value.as_tuple().digits)
        if digits > 18:
            rep.add("I06", node,
                    "amount has %d significant digits; ISO 20022 amounts are "
                    "limited to 18" % digits,
                    raw,
                    "check the units -- a value this long is usually minor units "
                    "written into a major-unit field.")

        exponent = value.as_tuple().exponent
        places = -exponent if isinstance(exponent, int) and exponent < 0 else 0
        allowed = CURRENCY_EXPONENT.get(ccy, DEFAULT_EXPONENT)
        if places > allowed:
            rep.add("I06", node,
                    "amount has %d decimal place(s) but %s has %d minor unit(s); "
                    "the extra precision will be truncated or rejected downstream"
                    % (places, ccy, allowed),
                    raw,
                    "quantize the amount to the currency's minor units at a "
                    "declared rounding point before serialising.")

        if msg.is_payment and value <= 0:
            rep.add("I06", node,
                    "amount is not positive; a payment instruction moves a positive "
                    "amount and carries direction in the message type, not in the "
                    "sign",
                    raw,
                    "reject the instruction upstream; never send a zero or negative "
                    "settlement amount.")


def check_i07(rep: Reporter):
    msg = rep.msg
    if msg.family not in ("pacs.008", "pacs.009"):
        return
    for tx in msg.txs:
        sttlm_node = tx.find("IntrBkSttlmAmt")
        instd_node = tx.find("InstdAmt")
        if sttlm_node is None or instd_node is None:
            continue
        sttlm_val, sttlm_ccy = _amount_of(sttlm_node)
        instd_val, instd_ccy = _amount_of(instd_node)
        if not sttlm_ccy or not instd_ccy or sttlm_ccy == instd_ccy:
            continue

        rate_node = tx.find("XchgRate")
        rate = _dec(rate_node.value_text()) if rate_node is not None else None

        if rate_node is None or rate is None:
            rep.add("I07", sttlm_node,
                    "settlement currency %s differs from the instructed currency "
                    "%s but no XchgRate is present, so neither the beneficiary nor "
                    "an investigator can reproduce the conversion"
                    % (sttlm_ccy, instd_ccy),
                    "%s %s vs %s %s" % (sttlm_ccy, sttlm_val, instd_ccy, instd_val),
                    "populate XchgRate (and CtrctId where a contracted rate was "
                    "used) whenever the two amounts are in different currencies.")
            continue

        if tx.find("ChrgsInf") is not None:
            continue          # deducted charges legitimately break the arithmetic

        if sttlm_val is None or instd_val is None or rate <= 0:
            continue

        tol_sttlm = _minor_unit(sttlm_ccy)
        tol_instd = _minor_unit(instd_ccy)
        forward_ok = abs(instd_val * rate - sttlm_val) <= tol_sttlm
        inverse_ok = abs(sttlm_val * rate - instd_val) <= tol_instd
        if not forward_ok and not inverse_ok:
            rep.add("I07", rate_node,
                    "XchgRate does not reconcile the two amounts in either "
                    "direction within one minor unit: %s %s and %s %s at rate %s "
                    "(the standard does not fix the rate's direction, so both were "
                    "tried)"
                    % (instd_ccy, instd_val, sttlm_ccy, sttlm_val, rate),
                    str(rate),
                    "recompute the rate from the amounts you are actually sending, "
                    "with Decimal, and state the direction in your mapping spec.")


def check_i08(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return
    strict_tz = rep.profile in ("cbpr", "hvps")

    cre_days = None
    if msg.grp_hdr is not None:
        cre_node = msg.grp_hdr.find("CreDtTm")
        if cre_node is not None:
            raw = cre_node.value_text()
            days, has_off, err = parse_iso_datetime(raw)
            if err:
                rep.add("I08", cre_node, "CreDtTm is malformed: %s" % err, raw,
                        "serialise CreDtTm as an ISO 8601 date-time with a UTC "
                        "offset.")
            else:
                cre_days = days
                if not has_off:
                    rep.add("I08", cre_node,
                            "CreDtTm has no UTC offset, so the instant is "
                            "ambiguous; CPMI's common time convention and the "
                            "CBPR+/HVPS+ guidelines require one (the base XSD does "
                            "not, which is why this is %s)"
                            % ("an error under this profile" if strict_tz
                               else "only a warn under the generic profile"),
                            raw,
                            "always serialise CreDtTm with an explicit offset "
                            "(Z or +hh:mm).",
                            severity="error" if strict_tz else "warn")

    for tx in msg.txs:
        for tag in ("IntrBkSttlmDt", "ReqdExctnDt"):
            node = tx.find(tag)
            if node is None and msg.body is not None and tag == "ReqdExctnDt":
                continue
            if node is None:
                continue
            # pain.001 may wrap the date in DtAndDtTm/Dt
            inner = node.find("Dt")
            target = inner if inner is not None else node
            raw = target.value_text()
            if not raw:
                continue
            days, err = parse_iso_date(raw)
            if err:
                dt_inner = node.find("DtTm")
                if dt_inner is not None:
                    d2, _off, err2 = parse_iso_datetime(dt_inner.value_text())
                    if not err2:
                        days, err = d2, None
            if err:
                rep.add("I08", target, "%s is malformed: %s" % (tag, err), raw,
                        "serialise the date as ISO 8601 YYYY-MM-DD.")
                continue
            if cre_days is not None and days is not None:
                if days < cre_days - BACKDATE_TOLERANCE_DAYS:
                    rep.add("I08", target,
                            "%s is %d day(s) before the message creation date, so "
                            "the instruction is back-valued (heuristic: a window of "
                            "%d day is allowed for time-zone and cut-off effects)"
                            % (tag, cre_days - days, BACKDATE_TOLERANCE_DAYS),
                            raw,
                            "confirm the value date with the settlement calendar; a "
                            "back-valued settlement date is normally a defaulting "
                            "bug, not an instruction.")

    for pmt_inf in (msg.body.findall("PmtInf") if msg.body is not None else []):
        node = pmt_inf.find("ReqdExctnDt")
        if node is None:
            continue
        inner = node.find("Dt")
        target = inner if inner is not None else node
        raw = target.value_text()
        if not raw:
            continue
        days, err = parse_iso_date(raw)
        if err and node.find("DtTm") is None:
            rep.add("I08", target, "ReqdExctnDt is malformed: %s" % err, raw,
                    "serialise the date as ISO 8601 YYYY-MM-DD.")
        elif not err and cre_days is not None and days < cre_days - BACKDATE_TOLERANCE_DAYS:
            rep.add("I08", target,
                    "ReqdExctnDt is %d day(s) before the message creation date"
                    % (cre_days - days),
                    raw,
                    "confirm the requested execution date against the settlement "
                    "calendar.")


def check_i09(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return
    for parent_tag, label in (("Purp", "Purp/Cd"),
                              ("CtgyPurp", "CtgyPurp/Cd"),
                              ("SvcLvl", "SvcLvl/Cd")):
        for holder in msg.root.descendants(parent_tag):
            cd = holder.find("Cd")
            if cd is None:
                continue
            raw = cd.value_text()
            if not _CODE4_RE.match(raw):
                rep.add("I09", cd,
                        "%s is %r, which is not a well-formed 4-character "
                        "upper-case external code. NOTE: this checks SHAPE only -- "
                        "external code lists are versioned reference data (B2) and "
                        "membership is not verified here"
                        % (label, raw),
                        raw,
                        "take the code from your dated copy of the ISO 20022 "
                        "external code set, and use Prtry for anything outside it.")

    if rep.profile == "sepa" and msg.family in ("pain.001", "pain.008"):
        scopes = msg.body.findall("PmtInf") if msg.body is not None else []
        for scope in scopes or ([msg.body] if msg.body is not None else []):
            svc = scope.find("PmtTpInf/SvcLvl/Cd")
            if svc is None:
                rep.add("I09", scope,
                        "no PmtTpInf/SvcLvl/Cd under --profile sepa; the EPC "
                        "credit-transfer rulebooks expect a service level here. "
                        "CAVEAT: the rulebooks are versioned and the expected value "
                        "differs between SCT and SCT Inst -- confirm against the "
                        "rulebook version in force on your value date (B2)",
                        "<absent>",
                        "populate PmtTpInf/SvcLvl/Cd with the service level the "
                        "rulebook in force specifies.",
                        severity="warn")


def _classify_address(pstl: Node) -> tuple[str, set[str]]:
    """Return (classification, present structured tags)."""
    present = {c.tag for c in pstl.elements()
               if c.tag in STRUCTURED_ADDR_TAGS and c.value_text()}
    adr_lines = [n for n in pstl.findall("AdrLine") if n.value_text()]
    hybrid_min = {"Ctry", "TwnNm"} <= present
    if not adr_lines:
        return ("structured" if present else "empty"), present
    if hybrid_min:
        return "hybrid", present
    return "unstructured", present


_ADDR_DEFERRAL_NOTE = (
    "the November 2026 structured-address mandate was DEFERRED on 27 August 2026 "
    "with no replacement date, and SR2025 remains the operative payments release"
)


def check_i10(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return                     # camt.052/053/054 are carved out of the mandate

    for pstl in msg.root.descendants("PstlAdr"):
        owner = pstl.parent
        role = owner.tag if owner is not None else "party"
        kind, present = _classify_address(pstl)
        if kind == "empty":
            continue

        if rep.profile in ("cbpr", "hvps"):
            missing = sorted({"Ctry", "TwnNm"} - present)
            if missing:
                rep.add("I10", pstl,
                        "%s postal address is below the CBPR+ hybrid minimum: %s "
                        "missing (CPMI Requirement 11 asks for country and town "
                        "name, complemented by street, building number and post "
                        "code as far as possible). Classification: %s. This is the "
                        "CBPR+ hybrid minimum, NOT a live rejection deadline: %s"
                        % (role, " and ".join(missing), kind, _ADDR_DEFERRAL_NOTE),
                        ", ".join(sorted(present)) or "<no structured components>",
                        "populate Ctry and TwnNm from the customer master; do not "
                        "infer or geocode them, because an inferred address changes "
                        "a screening outcome.",
                        severity="error")
                continue

        if kind == "unstructured":
            rep.add("I10", pstl,
                    "%s postal address is unstructured (AdrLine only, without both "
                    "Ctry and TwnNm). This is a READINESS SIGNAL, not a rejection: "
                    "%s. SWIFT's own public pages still carry the pre-deferral text, "
                    "so do not plan from them -- take the date from the Standards "
                    "Release announcement and hold it as dated reference data with "
                    "a named owner (B2)"
                    % (role, _ADDR_DEFERRAL_NOTE),
                    " | ".join(n.value_text() for n in pstl.findall("AdrLine")),
                    "structure the address at the customer master, on natural "
                    "touchpoints, rather than parsing AdrLine at the gateway.",
                    severity="warn")


def check_i11(rep: Reporter):
    for node in rep.msg.root.walk():
        limit = MAX_LENGTHS.get(node.tag)
        if limit is None:
            continue
        raw = node.value_text()
        if not raw or len(raw) != limit:
            continue
        rep.add("I11", node,
                "%s is exactly %d characters, its ISO 20022 maximum -- the "
                "signature of a value that was cut at a translation or mapping "
                "boundary rather than one that happened to fit (invariant B13: "
                "content must survive every hop)" % (node.tag, limit),
                raw,
                "check the upstream source length; if the true value is longer, "
                "carry it in a field that fits or split it explicitly, and never "
                "silently truncate.")


def check_i12(rep: Reporter):
    for node in rep.msg.root.walk():
        if node.tag not in TRANSLATION_SENSITIVE:
            continue
        raw = node.value_text()
        if not raw:
            continue

        controls = sorted({c for c in raw if ord(c) < 0x20 or 0x7F <= ord(c) <= 0x9F})
        if controls:
            rep.add("I12", node,
                    "%s contains control character(s) %s, which will corrupt or "
                    "truncate the field in any line-oriented downstream format"
                    % (node.tag, ", ".join("U+%04X" % ord(c) for c in controls)),
                    raw,
                    "strip control characters at the ingress boundary, before the "
                    "value reaches the message.")
            continue

        offenders = sorted({c for c in raw if c not in SWIFT_X})
        if offenders:
            rep.add("I12", node,
                    "%s contains character(s) outside the SWIFT `x` set: %s. A "
                    "field that takes an MT hop will have these replaced or the "
                    "message rejected; a message that never touches MT may carry "
                    "them legitimately, which is why this is a warn"
                    % (node.tag,
                       ", ".join("U+%04X" % ord(c) for c in offenders[:8])),
                    raw,
                    "transliterate to the `x` character set at the point where the "
                    "value is captured, and store the transliteration alongside the "
                    "original.")
            continue

        try:
            if unicodedata.normalize("NFC", raw) != raw:
                rep.add("I12", node,
                        "%s is not in Unicode NFC form, so a byte comparison "
                        "against the same logical value normalised differently will "
                        "fail -- including the UETR/reference joins your "
                        "reconciliation depends on" % node.tag,
                        raw,
                        "normalise to NFC at the ingress boundary and store the "
                        "normalised form.")
        except (TypeError, ValueError):
            pass


def _name_holders(msg: Message):
    """(role, Nm node or None, party node) for the parties that must be screenable."""
    out = []
    seen: set[int] = set()
    for role in ("Dbtr", "Cdtr"):
        for party in msg.root.descendants(role):
            if id(party) in seen:
                continue
            seen.add(id(party))
            out.append((role, party.find("Nm"), party))
    return out


def check_i13(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return
    for role, nm_node, party in _name_holders(msg):
        raw = nm_node.value_text() if nm_node is not None else ""
        if not raw:
            rep.add("I13", nm_node or party,
                    "%s has no Nm, so the payment cannot be screened against the "
                    "counterparty book (invariant B12) and will be repaired or "
                    "returned" % role,
                    "<absent>",
                    "populate the party name from the customer master; a payment "
                    "you cannot screen is a payment you cannot send.")
            continue

        normalised = " ".join(raw.upper().split())
        if normalised in FILLER_NAMES:
            rep.add("I13", nm_node,
                    "%s Nm is the filler value %r, which carries no identity and is "
                    "a known repair trigger" % (role, raw),
                    raw,
                    "replace with the real party name from the customer master.",
                    severity="error")
            continue

        if len(normalised.split()) == 1:
            rep.add("I13", nm_node,
                    "%s Nm is a single token, which is often a truncated or "
                    "placeholder name. CAVEAT: single-token corporate names are "
                    "legitimate, so this is a review signal, not a defect" % role,
                    raw,
                    "confirm against the customer master that this is the full "
                    "registered name.",
                    severity="warn")


def check_i14(rep: Reporter):
    msg = rep.msg
    if msg.family not in ("pacs.008", "pacs.009"):
        return
    sttlm_mtd = None
    sttlm_node = None
    if msg.body is not None:
        n = msg.body.find("GrpHdr/SttlmInf/SttlmMtd")
        if n is not None:
            sttlm_mtd, sttlm_node = n.value_text(), n

    if sttlm_mtd == "COVE" and msg.family == "pacs.008":
        rep.add("I14", sttlm_node,
                "SttlmMtd is COVE on a pacs.008. This is LEGITIMATE in the cover "
                "method -- the customer instruction goes direct and the funds move "
                "separately via a pacs.009 COV -- so it is reported as a signal, "
                "not a defect: confirm the cover pacs.009 exists and carries the "
                "SAME UETR, because that pair is two finality events that must both "
                "occur. CAVEAT: the SettlementMethod code definitions could not be "
                "confirmed against a primary source in this build",
                sttlm_mtd,
                "reconcile the pacs.008 and its pacs.009 COV on the UETR, and alarm "
                "on either leg arriving without the other.",
                severity="warn")

    for tx in msg.txs:
        intrmy = tx.find("IntrmyAgt1")
        if intrmy is not None and sttlm_mtd == "CLRG":
            rep.add("I14", intrmy,
                    "IntrmyAgt1 is present but SttlmMtd is CLRG, i.e. settlement "
                    "through a clearing system, which normally leaves no "
                    "intermediary agent in the chain. CAVEAT: this combination is "
                    "profile-dependent and some MI variants do permit it -- confirm "
                    "against your destination's usage guideline",
                    sttlm_mtd,
                    "either remove the intermediary agent or use the settlement "
                    "method that actually describes the route.",
                    severity="warn")

        dbtr_bic = tx.value("DbtrAgt/FinInstnId/BICFI")
        cdtr_bic = tx.value("CdtrAgt/FinInstnId/BICFI")
        if dbtr_bic and cdtr_bic and dbtr_bic == cdtr_bic:
            rep.add("I14", tx.find("CdtrAgt") or tx,
                    "DbtrAgt and CdtrAgt are the same institution (%s), so this is "
                    "an internal book transfer being sent as an interbank message. "
                    "CAVEAT: same-BIC is legitimate for an intra-group or "
                    "on-us-via-scheme route, so confirm before acting" % dbtr_bic,
                    dbtr_bic,
                    "book internal transfers on the ledger rather than routing them "
                    "through the interbank rail.")


_RF_RE = re.compile(r"\bRF\d{2}[A-Z0-9]{1,21}\b")
_INVOICE_RE = re.compile(
    r"\b(?:INVOICE|INV|FACTURE|RECHNUNG)[\s.:#-]*(?:NO\.?|NR\.?|#)?[\s.:-]*"
    r"([A-Z0-9][A-Z0-9/-]{3,})\b",
    re.IGNORECASE,
)


def _structured_refs(strd_nodes: list[Node]) -> set[str]:
    refs: set[str] = set()
    for strd in strd_nodes:
        for tag in ("Ref", "Nb"):
            for n in strd.descendants(tag):
                v = n.value_text()
                if v:
                    refs.add(v.upper().replace(" ", ""))
    return refs


def check_i15(rep: Reporter):
    msg = rep.msg
    if not msg.is_payment:
        return
    for rmt in msg.root.descendants("RmtInf"):
        strd_nodes = rmt.findall("Strd")
        ustrd_nodes = [n for n in rmt.findall("Ustrd") if n.value_text()]
        if not ustrd_nodes:
            continue

        ustrd_text = " ".join(n.value_text() for n in ustrd_nodes)
        tokens: set[str] = set()
        for m in _RF_RE.finditer(ustrd_text):
            tokens.add(m.group(0).upper().replace(" ", ""))
        for m in _INVOICE_RE.finditer(ustrd_text):
            tokens.add(m.group(1).upper().replace(" ", ""))

        if not tokens:
            continue                    # plain free text: never reported

        if strd_nodes:
            refs = _structured_refs(strd_nodes)
            if refs and not (tokens & refs):
                rep.add("I15", ustrd_nodes[0],
                        "Strd and Ustrd are both present and disagree: the "
                        "unstructured text carries reference(s) %s while the "
                        "structured block carries %s. The beneficiary's "
                        "reconciliation will match on one of them and the other "
                        "will look unpaid (invariant B18)"
                        % (", ".join(sorted(tokens)), ", ".join(sorted(refs))),
                        ustrd_text,
                        "make Strd authoritative and derive Ustrd from it, or drop "
                        "Ustrd entirely -- never maintain the two independently.")
        else:
            rep.add("I15", ustrd_nodes[0],
                    "Ustrd carries what is unmistakably structured data (%s) with "
                    "no Strd block, so the beneficiary has to parse free text to "
                    "reconcile -- the case that breaks auto-reconciliation"
                    % ", ".join(sorted(tokens)),
                    ustrd_text,
                    "move the reference into Strd/CdtrRefInf (ISO 11649 for an RF "
                    "reference) or Strd/RfrdDocInf/Nb for an invoice number.")


CHECK_FUNCS = {
    "I01": check_i01, "I02": check_i02, "I03": check_i03, "I04": check_i04,
    "I05": check_i05, "I06": check_i06, "I07": check_i07, "I08": check_i08,
    "I09": check_i09, "I10": check_i10, "I11": check_i11, "I12": check_i12,
    "I13": check_i13, "I14": check_i14, "I15": check_i15,
}


# ---------------------------------------------------------------------------
# driving
# ---------------------------------------------------------------------------


@dataclass
class FileResult:
    path: str
    family: str
    findings: list[Finding]
    note: str = ""


def lint_file(path: Path, display: str, enabled: set[str],
              profile: str) -> tuple[FileResult | None, str | None]:
    """Returns (result, fatal_error_message)."""
    try:
        data = path.read_bytes()
    except OSError as exc:
        return None, "%s: cannot read: %s" % (display, exc.strerror or exc)

    try:
        root = parse_document(data)
    except ParseError as exc:
        return None, "%s: not well-formed XML: %s" % (display, exc)

    source_text = data.decode("utf-8", errors="replace")
    msg = build_message(display, root, source_text)

    if msg.family == "unknown":
        note = ("message type not recognised (document root child is %r); only "
                "format checks that apply to any ISO 20022 document were run"
                % (msg.body.tag if msg.body is not None else "<none>"))
    else:
        note = ""

    rep = Reporter(msg, enabled, profile)
    for cid in ALL_CHECK_IDS:
        if cid in enabled:
            CHECK_FUNCS[cid](rep)

    return FileResult(display, msg.family, rep.findings, note), None


def gather_paths(target: Path) -> tuple[list[Path], str | None]:
    if target.is_dir():
        files = sorted(p for p in target.rglob("*.xml") if p.is_file())
        if not files:
            return [], ("no .xml files found under %s -- nothing to lint (check the "
                        "path, or the file extension: this tool scans *.xml only)"
                        % target)
        return files, None
    if target.exists():
        return [target], None
    return [], "%s: no such file or directory" % target


# ---------------------------------------------------------------------------
# output
# ---------------------------------------------------------------------------


def render_list_checks() -> str:
    out = []
    out.append("iso20022_lint %s -- checks" % VERSION)
    out.append("")
    out.append("Severities shown are defaults; some findings raise or lower them,")
    out.append("and the --profile in force can change them. `scope` says which")
    out.append("message families a check runs against.")
    out.append("")
    for cid in ALL_CHECK_IDS:
        c = CHECKS[cid]
        out.append("%s  [%s]  %s  (default: %s, scope: %s)"
                   % (c.id, c.invariant, c.title, c.severity, c.scope))
        for line in _wrap(c.confidence, 74):
            out.append("      %s" % line)
        out.append("")
    out.append("PROFILES")
    out.append("  generic  base standard only; fires only on defects that are wrong")
    out.append("           under any usage guideline. Default.")
    out.append("  cbpr     CBPR+: UETR required, hybrid address minimum is an error,")
    out.append("           CreDtTm UTC offset is an error.")
    out.append("  hvps     as cbpr, plus the BIC8-over-BIC11-XXX preference (which")
    out.append("           this build could NOT confirm against a primary source).")
    out.append("  sepa     SvcLvl/Cd expected; NOTPROVIDED accepted as EndToEndId.")
    out.append("")
    out.append("NOT CHECKED: XSD conformance, code-list membership, identifier")
    out.append("existence, scheme certification, sanctions screening. See the module")
    out.append("docstring for the full statement of scope.")
    out.append("")
    out.append("SUPPRESSION: <!-- iso20022-lint: ignore[I10,I11] --> on the line")
    out.append("before an element, or <!-- iso20022-lint: ignore-file --> anywhere.")
    return "\n".join(out)


def _ascii(text: str) -> str:
    """Escape anything outside printable ASCII, so the human report is plain ASCII
    on any terminal. The JSON output keeps the real characters."""
    out = []
    for ch in text:
        o = ord(ch)
        if 0x20 <= o <= 0x7E:
            out.append(ch)
        elif o <= 0xFFFF:
            out.append("\\u%04X" % o)
        else:
            out.append("\\U%08X" % o)
    return "".join(out)


def _wrap(text: str, width: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        if not cur:
            cur = w
        elif len(cur) + 1 + len(w) <= width:
            cur += " " + w
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def render_human(results: list[FileResult], profile: str, fail_on: str,
                 max_examples: int) -> str:
    out: list[str] = []
    all_findings = [f for r in results for f in r.findings]

    for r in results:
        if r.note:
            out.append("note: %s: %s" % (r.path, r.note))
    if any(r.note for r in results):
        out.append("")

    by_check: dict[str, list[Finding]] = {}
    for f in all_findings:
        by_check.setdefault(f.check, []).append(f)

    for cid in ALL_CHECK_IDS:
        group = by_check.get(cid)
        if not group:
            continue
        chk = CHECKS[cid]
        group.sort(key=lambda f: (f.file, f.line or 0, f.xpath))
        out.append("%s  [%s]  %s  -- %d finding(s)"
                   % (cid, chk.invariant, chk.title, len(group)))
        shown = group if max_examples <= 0 else group[:max_examples]
        for f in shown:
            out.append("  %s  %s  [%s]  %s"
                       % (f.location(), f.check, f.invariant, _ascii(f.message)))
            out.append("      at:    %s" % _ascii(f.xpath))
            out.append("      value: %s" % (_ascii(f.value) if f.value else "<none>"))
            out.append("      fix:   %s" % _ascii(f.fix))
            out.append("      sev:   %s" % f.severity)
            out.append("")
        hidden = len(group) - len(shown)
        if hidden > 0:
            out.append("      ... and %d more (raise --max-examples to see them)"
                       % hidden)
            out.append("")

    errors = sum(1 for f in all_findings if f.severity == "error")
    warns = sum(1 for f in all_findings if f.severity == "warn")
    infos = sum(1 for f in all_findings if f.severity == "info")

    out.append("-" * 72)
    families = sorted({r.family for r in results})
    out.append("files:    %d (%s)" % (len(results), ", ".join(families) or "none"))
    out.append("findings: %d  (%d error, %d warn, %d info) across %d check(s)"
               % (len(all_findings), errors, warns, infos, len(by_check)))
    if by_check:
        out.append("checks:   %s" % ", ".join(sorted(by_check)))
    out.append("profile:  %s -- %s" % (profile, _PROFILE_SUMMARY[profile]))
    out.append("fail-on:  %s" % fail_on)
    out.append("note:     this is not an XSD validator and not a scheme-"
               "certification tool; see --list-checks.")
    return "\n".join(out)


_PROFILE_SUMMARY = {
    "generic": "ISO 20022 base standard only; the permissive layer",
    "cbpr": "CBPR+ cross-border FI-to-FI usage guidelines",
    "hvps": "HVPS+ high-value; an abstraction, not any one market infrastructure",
    "sepa": "EPC SEPA credit transfer rulebook family",
}


def render_json(results: list[FileResult], profile: str, fail_on: str) -> str:
    all_findings = [f for r in results for f in r.findings]
    by_check: dict[str, int] = {}
    for f in all_findings:
        by_check[f.check] = by_check.get(f.check, 0) + 1
    payload = {
        "tool": "iso20022_lint",
        "version": VERSION,
        "profile": profile,
        "profile_description": _PROFILE_SUMMARY[profile],
        "fail_on": fail_on,
        "scope_note": ("not an XSD validator, not a scheme-certification tool; "
                       "code-list membership and identifier existence are not "
                       "checked"),
        "files": [
            {"path": r.path, "message_family": r.family,
             "findings": len(r.findings), "note": r.note}
            for r in results
        ],
        "summary": {
            "files": len(results),
            "findings": len(all_findings),
            "error": sum(1 for f in all_findings if f.severity == "error"),
            "warn": sum(1 for f in all_findings if f.severity == "warn"),
            "info": sum(1 for f in all_findings if f.severity == "info"),
            "by_check": by_check,
            "checks_fired": sorted(by_check),
        },
        "findings": [f.to_dict() for f in all_findings],
    }
    return json.dumps(payload, indent=2, sort_keys=False)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="iso20022_lint.py",
        description="Content linter for ISO 20022 payment and reporting messages. "
                    "Not an XSD validator and not a scheme-certification tool.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("path", nargs="?",
                   help="an XML file, or a directory scanned recursively for *.xml")
    p.add_argument("--json", action="store_true", dest="as_json",
                   help="emit machine-readable JSON instead of the human report")
    p.add_argument("--profile", choices=PROFILES, default="generic",
                   help="guideline overlay to apply (default: generic)")
    p.add_argument("--fail-on", choices=("error", "warn"), default="error",
                   dest="fail_on",
                   help="severity at or above which the exit code becomes 1 "
                        "(default: error)")
    p.add_argument("--list-checks", action="store_true", dest="list_checks",
                   help="describe every check, its grounding and its caveats, "
                        "then exit")
    p.add_argument("--only", default="",
                   help="comma-separated check ids to run exclusively, e.g. I04,I05")
    p.add_argument("--skip", default="",
                   help="comma-separated check ids to skip")
    p.add_argument("--max-examples", type=int, default=3, dest="max_examples",
                   help="findings shown per check in the human report; 0 for all "
                        "(default: 3)")
    p.add_argument("--version", action="version", version="iso20022_lint " + VERSION)
    return p


def resolve_checks(only: str, skip: str) -> tuple[set[str], str | None]:
    def split(s: str) -> list[str]:
        return [x.strip().upper() for x in s.split(",") if x.strip()]

    only_ids = split(only)
    skip_ids = split(skip)
    unknown = [x for x in only_ids + skip_ids if x not in CHECKS]
    if unknown:
        return set(), ("unknown check id(s): %s (known: %s)"
                       % (", ".join(sorted(set(unknown))), ", ".join(ALL_CHECK_IDS)))
    enabled = set(only_ids) if only_ids else set(ALL_CHECK_IDS)
    enabled -= set(skip_ids)
    return enabled, None


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.list_checks:
        print(render_list_checks())
        return 0

    if not args.path:
        print("iso20022_lint: no path given. Pass an XML file or a directory, or "
              "use --list-checks.", file=sys.stderr)
        return 2

    enabled, err = resolve_checks(args.only, args.skip)
    if err:
        print("iso20022_lint: %s" % err, file=sys.stderr)
        return 2
    if not enabled:
        print("iso20022_lint: --only/--skip left no checks enabled.",
              file=sys.stderr)
        return 2

    target = Path(args.path)
    files, err = gather_paths(target)
    if err:
        print("iso20022_lint: %s" % err, file=sys.stderr)
        return 2

    results: list[FileResult] = []
    fatal: list[str] = []
    for f in files:
        display = str(f)
        result, ferr = lint_file(f, display, enabled, args.profile)
        if ferr:
            fatal.append(ferr)
        elif result is not None:
            results.append(result)

    if fatal:
        for m in fatal:
            print("iso20022_lint: %s" % m, file=sys.stderr)
        if not results:
            return 2

    if args.as_json:
        print(render_json(results, args.profile, args.fail_on))
    else:
        print(render_human(results, args.profile, args.fail_on, args.max_examples))

    if fatal:
        return 2

    threshold = SEV_RANK[args.fail_on]
    worst = max((SEV_RANK[f.severity] for r in results for f in r.findings),
                default=-1)
    return 1 if worst >= threshold else 0


if __name__ == "__main__":
    sys.exit(main())
