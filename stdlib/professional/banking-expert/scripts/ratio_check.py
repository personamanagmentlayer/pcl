#!/usr/bin/env python3
"""ratio_check.py -- prudential ratio recomputation from a declared position file.

Part of `banking-expert` (PCL standard library). It recomputes the ratios a
supervisor will ask about from a declared position file, resolving every rate and
threshold from a **date-indexed parameter table** rather than from constants (B2),
and reporting which parameter set it applied in every output.

WHAT IT COMPUTES
  R01  B8   CET1, Tier 1 and total capital ratios on the internal-model RWA
  R02  B8   the same on the standardised RWA, plus the floored RWA
            max(U-TREA, f x S-TREA), which bound binds, and the CET1 ratio on
            the floored basis -- the floor as a production path, not a memo
  R03  B2   the buffer stack: CCoB + CCyB + max(G-SII, O-SII) + SyRB, with P2R
            placed where the jurisdiction places it, and the CET1 available
  R04  B2   distance to the MDA trigger in basis points and in currency, with
            the AT1/Tier 2 shortfall rule applied, and -- where the buffer is
            encroached -- the maximum distributable amount from the quartile
            scale and the restriction as a percentage
  R05       the leverage ratio, and for a US GSIB or covered IDI on or after
            2026-04-01 the eSLR requirement *computed from the method-1 GSIB
            surcharge* rather than read off a constant
  R06       LCR, with the shortfall in currency units below 100%
  R07       NSFR, likewise
  R08  B3   internal consistency of the inputs -- see REFUSAL below
  R09  B2   parameter provenance: every parameter applied, its effective date
            and its verification status
  R10  B18  a run manifest (input hash, parameter-set id, tool version, as-of)
            so a past run can be reproduced and compared

THE REFUSAL -- THIS TOOL'S MOST IMPORTANT PROPERTY
  R08 runs first, always, and cannot be skipped. If the declared inputs are
  internally inconsistent -- capital components that do not sum to a stated
  total, RWA components that do not sum to the stated total, a standardised
  total below the components that are standardised in *both* stacks, a negative
  or non-numeric amount, a floored RWA below the internal RWA -- then the tool
  **refuses to compute the dependent ratio** and exits 2.

  It does not return a plausible wrong number. A wrong capital ratio delivered
  confidently is worse than no capital ratio, because it is acted on: it sets a
  dividend, it clears a limit, it goes into a submission. Every check whose
  inputs are implicated is reported as REFUSED, naming the inconsistency that
  caused the refusal, and no value is printed for it.

WHAT IT DOES NOT JUDGE
  It reads a file. It has no view on the institution behind it and will not
  tell you any of the following -- these stay human review:

  * whether the position file is honest, or complete. Every figure here is
    declared; nothing is recomputed from exposures, and nothing is reconciled
    to a ledger, a sub-ledger or FINREP (B3 is asserted, not verified).
  * whether the RWA numbers were produced by a controlled process, at the right
    consolidation level, on the right reference date, with lineage.
  * whether a deduction was missed, whether the threshold deductions were
    sequenced correctly, or whether an overlay is masking a data problem.
  * whether the standardised stack is complete, or whether the modelled stack's
    permissions are still valid.
  * anything about Pillar 2 adequacy, ICAAP/ILAAP, stress results or the
    supervisory dialogue. P2R and P2G are consumed as declared inputs.
  * whether the parameter table below is itself current. It is dated reference
    data with a stated source and a verification flag, not a legal authority.
    Parameters marked `verified: no` were NOT confirmed against primary text.

  It never modifies the input and never reaches the network.

WHAT IS DELIBERATELY *NOT* IN THE PARAMETER TABLE
  LCR outflow and inflow rates, HQLA haircuts and level-2 caps, and NSFR
  RSF/ASF factors are **not** embedded. This tool consumes already-classified
  inputs -- you declare HQLA, net 30-day outflows, ASF and RSF, and it divides.
  Embedding an unverified factor table would be worse than not having one: it
  would look authoritative, it would be wrong for some jurisdiction or some
  date, and nobody would notice until a submission was built on it. The
  classification is the hard part and it belongs upstream, in a controlled
  process with an owner.

  Institution-specific buffer rates -- countercyclical, O-SII, G-SII, systemic
  risk, P2R, P2G, and the method-1 GSIB surcharge -- are likewise not constants.
  They are set for *your* institution by *your* authority and are taken from the
  input file. The table records that fact rather than a value.

INPUT SCHEMA
  A JSON object. All monetary amounts as strings, to preserve exactness. A
  number literal is accepted (parsed as Decimal, so nothing is lost) but earns
  a warning, because a JSON float is a float in most other readers.

  {
    "entity":         "Example Bank AG",        # required
    "reporting_date": "2026-06-30",             # required, YYYY-MM-DD
    "currency":       "EUR",                    # required
    "jurisdiction":   "eu",                     # required: eu | uk | us

    "capital": {                                # required
      "cet1":        "13000",                   # CET1 before deductions
      "at1":         "2000",
      "tier2":       "2600",
      "deductions":  "400",                     # CET1 deductions (Art. 36 etc.)
      "tier1_total":     "14600",               # optional; checked if present
      "total_capital":   "17200"                # optional; checked if present
    },

    "rwa": {                                    # required
      "credit_sa":         "12000",
      "credit_irb":        "68000",
      "market":            "6500",
      "operational":       "7500",
      "cva":               "1500",
      "total_internal":    "95500",             # U-TREA
      "total_standardised":"139700"             # S-TREA
    },

    "buffers": {                                # optional block
      "ccyb_rate":              "0.0083",       # institution-specific
      "o_sii_rate":             "0.0100",
      "g_sii_rate":             "0",
      "systemic_risk_rate":     "0.0050",
      "p2r_rate":               "0.0200",       # total P2R
      "p2g_rate":               "0.0125",       # reported, never in the MDA test
      "method1_gsib_surcharge": "0",            # US eSLR input
      "ccob_rate":              null            # optional override; US SCB
    },

    "leverage": {                               # optional block
      "tier1":                  "14600",
      "total_exposure_measure": "385000",
      "is_gsib": false,
      "is_idi":  false
    },

    "liquidity": {                              # optional block
      "hqla":                     "42000",
      "net_outflows_30d":         "30000",
      "available_stable_funding": "210000",
      "required_stable_funding":  "170000"
    },

    "distributions": {                          # optional block
      "planned_distributions": "600",
      "distributable_profits": "1500"
    }
  }

  Missing optional blocks skip their checks with an `info` notice. Unknown keys
  are reported as `info` and otherwise ignored -- liberal in what it accepts,
  precise in what it reports.

EXIT CODES
  0  no finding at or above the --fail-on threshold
  1  at least one finding at or above the threshold
  2  the input could not be parsed, the inputs are internally inconsistent, or
     the invocation was invalid
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, DecimalException, getcontext
from pathlib import Path
from typing import Any, Callable

__version__ = "1.0.0"

# Wide enough that no intermediate is ever the thing that rounds. Display
# rounding happens once, at the edge, in the formatters (finance-expert M5).
getcontext().prec = 34

ZERO = Decimal(0)
ONE = Decimal(1)
HUNDRED = Decimal(100)
TEN_K = Decimal(10000)


# ======================================================================================
# 1. THE PARAMETER TABLE (B2)
#
# Every regulatory parameter is date-versioned reference data with a jurisdiction, an
# effective window, a legal basis, a source note and a verification flag. Nothing below
# is a constant in code: the resolver selects by --as-of and --jurisdiction, and the
# resolved set is reported in every output and pinned into the run manifest (R09, R10).
#
# `verified` means: confirmed against primary legal text. `verified: no` means the value
# comes from this skill's research notes or is a stated convention, and has NOT been
# re-confirmed against the source. An unverified parameter that is actually applied
# raises a warning at R09. Where a value could not be established at all, `value` is
# None and the dependent computation is skipped with a warning rather than guessed.
#
# NOT IN THIS TABLE, DELIBERATELY: LCR outflow/inflow rates, HQLA haircuts and level-2
# caps, NSFR RSF/ASF factors. This tool consumes already-classified liquidity inputs.
# See the module docstring.
# ======================================================================================


@dataclass(frozen=True)
class Parameter:
    """One dated row of prudential reference data."""

    key: str
    jurisdiction: str  # 'EU' | 'UK' | 'US' | 'ALL'
    value: Decimal | None  # None = could not be established; see `note`
    effective_from: date
    effective_to: date | None  # None = open-ended
    unit: str  # 'RATIO' | 'FACTOR' | 'ENUM' | 'NONE'
    legal_basis: str
    source: str
    verified: bool
    note: str = ""

    def covers(self, as_of: date) -> bool:
        if as_of < self.effective_from:
            return False
        return self.effective_to is None or as_of <= self.effective_to

    def window(self) -> str:
        end = self.effective_to.isoformat() if self.effective_to else "open"
        return f"{self.effective_from.isoformat()} .. {end}"

    def shown(self) -> str:
        if self.value is None:
            # Three different reasons a row carries no number, and they are not the
            # same thing: an institution-specific input, a stated rule, or a value
            # this table could not establish.
            return {
                "NONE": "(from input)",
                "ENUM": "(rule; see note)",
            }.get(self.unit, "(not established)")
        if self.unit == "RATIO":
            return f"{self.value * HUNDRED:f}%".replace(".000000%", "%")
        if self.unit == "FACTOR":
            return f"{self.value:f}"
        return f"{self.value:f}"


def D(text: str) -> Decimal:
    return Decimal(text)


def _d(y: int, m: int, dd: int) -> date:
    return date(y, m, dd)


# Source note used where this session could not re-confirm against primary text.
_SKILL = "banking-expert references/capital-and-regulation.md (skill research)"
_CRR3 = "Reg. (EU) 2024/1623 (CRR3), OJ L, 19.6.2024"
_ESLR = (
    "Final rule, 25 Nov 2025, Fed. Reg. doc. 2025-21626, published 1 Dec 2025 "
    "(title confirmed; numeric formulas from skill research, not re-confirmed)"
)

PARAMETERS: tuple[Parameter, ...] = (
    # ---------------------------------------------------------------- Pillar 1 minima
    Parameter(
        "p1_cet1_ratio", "ALL", D("0.045"), _d(2015, 1, 1), None, "RATIO",
        "CRR Art. 92(1)(a); Basel III RBC20.1",
        _SKILL, True,
        "Fully phased-in Basel III CET1 minimum.",
    ),
    Parameter(
        "p1_tier1_ratio", "ALL", D("0.06"), _d(2015, 1, 1), None, "RATIO",
        "CRR Art. 92(1)(b); Basel III RBC20.1", _SKILL, True, "",
    ),
    Parameter(
        "p1_total_ratio", "ALL", D("0.08"), _d(2015, 1, 1), None, "RATIO",
        "CRR Art. 92(1)(c); Basel III RBC20.1", _SKILL, True, "",
    ),
    # ------------------------------------------------------------------------ buffers
    Parameter(
        "capital_conservation_buffer", "ALL", D("0.025"), _d(2019, 1, 1), None, "RATIO",
        "CRD Art. 129; Basel III RBC30.1", _SKILL, True,
        "Fully phased in from 1 Jan 2019. In the US the conservation buffer is "
        "replaced by the institution's stress capital buffer (floored at 2.5%); "
        "supply it via buffers.ccob_rate, which overrides this row.",
    ),
    Parameter(
        "ccyb_rate", "ALL", None, _d(2016, 1, 1), None, "NONE",
        "CRD Art. 130, 136-140", _SKILL, True,
        "INSTITUTION-SPECIFIC. The countercyclical buffer is the weighted average of "
        "the rates set in each jurisdiction, weighted by the geographic distribution "
        "of relevant credit exposures. It is not a constant and is not held here: it "
        "is taken from buffers.ccyb_rate in the input file.",
    ),
    Parameter(
        "o_sii_rate", "ALL", None, _d(2016, 1, 1), None, "NONE",
        "CRD Art. 131", _SKILL, True,
        "INSTITUTION-SPECIFIC, set by the designating authority. Taken from the input.",
    ),
    Parameter(
        "g_sii_rate", "ALL", None, _d(2016, 1, 1), None, "NONE",
        "CRD Art. 131; FSB G-SIB list", _SKILL, True,
        "INSTITUTION-SPECIFIC, bucket-based from the annual systemic score. From input.",
    ),
    Parameter(
        "systemic_risk_rate", "ALL", None, _d(2016, 1, 1), None, "NONE",
        "CRD Art. 133", _SKILL, True,
        "INSTITUTION-SPECIFIC, set by the Member State, possibly on a subset of "
        "exposures. Taken from the input file. NOTE: where the SyRB applies to a "
        "subset of exposures, its effective rate on total TREA differs from the "
        "headline rate; this tool applies the rate you declare to total TREA.",
    ),
    Parameter(
        "p2r_rate", "ALL", None, _d(2019, 6, 27), None, "NONE",
        "CRD Art. 104a", _SKILL, True,
        "INSTITUTION-SPECIFIC, set by the competent authority in the SREP decision. "
        "Taken from the input file.",
    ),
    Parameter(
        "method1_gsib_surcharge", "US", None, _d(2016, 1, 1), None, "NONE",
        "12 CFR 217 subpart H", _SKILL, True,
        "INSTITUTION-SPECIFIC, from the firm's own systemic indicators. From input.",
    ),
    # ------------------------------------------------------- buffer combination rule
    Parameter(
        "sii_combination_rule", "EU", None, _d(2021, 1, 1), None, "ENUM",
        "CRD Art. 131(15) and Art. 133 as amended by CRD V",
        _SKILL, False,
        "RULE APPLIED: CBR = CCoB + CCyB + max(G-SII, O-SII) + SyRB. The higher of "
        "the G-SII and O-SII buffer applies at consolidated level; the systemic risk "
        "buffer is ADDITIVE to it since CRD V (it was not under CRD IV). CAVEAT: "
        "national transpositions of CRD V differ, the SyRB may be set on a subset of "
        "exposures, and at sub-consolidated and solo level the applicable combination "
        "can differ. Not re-confirmed against the CRD text or any national measure.",
    ),
    Parameter(
        "p2r_placement", "EU", None, _d(2019, 6, 27), None, "ENUM",
        "CRD Art. 104a(4), Art. 141", _SKILL, True,
        "RULE APPLIED: P2R sits BELOW the combined buffer requirement and is met "
        "before it, so it consumes CET1 in the MDA test. P2G sits ABOVE the CBR and "
        "is EXCLUDED from the MDA test entirely; it is reported, never enforced.",
    ),
    Parameter(
        "p2r_cet1_share", "EU", D("0.5625"), _d(2019, 6, 27), None, "FACTOR",
        "CRD Art. 104a(4)", _SKILL, True,
        "At least 56.25% of P2R must be met with CET1 (75% of the 75% Tier 1 share).",
    ),
    Parameter(
        "p2r_tier1_share", "EU", D("0.75"), _d(2019, 6, 27), None, "FACTOR",
        "CRD Art. 104a(4)", _SKILL, True,
        "At least 75% of P2R must be met with Tier 1.",
    ),
    # ------------------------------------------------------------------- output floor
    Parameter(
        "output_floor_factor", "EU", ZERO, _d(2014, 1, 1), _d(2024, 12, 31), "FACTOR",
        "n/a -- no output floor before CRR3 applied", _SKILL, True,
        "The output floor did not apply in the EU before 1 January 2025.",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.500"), _d(2025, 1, 1), _d(2025, 12, 31),
        "FACTOR", "CRR Art. 465(1) as inserted by CRR3", _CRR3, True, "",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.550"), _d(2026, 1, 1), _d(2026, 12, 31),
        "FACTOR", "CRR Art. 465(1) as inserted by CRR3", _CRR3, True, "",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.600"), _d(2027, 1, 1), _d(2027, 12, 31),
        "FACTOR", "CRR Art. 465(1) as inserted by CRR3", _CRR3, True, "",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.650"), _d(2028, 1, 1), _d(2028, 12, 31),
        "FACTOR", "CRR Art. 465(1) as inserted by CRR3", _CRR3, True, "",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.700"), _d(2029, 1, 1), _d(2029, 12, 31),
        "FACTOR", "CRR Art. 465(1) as inserted by CRR3", _CRR3, True,
        "Secondary commentary widely quotes 67.5% for 2029. That is wrong; the CRR3 "
        "step is 70%.",
    ),
    Parameter(
        "output_floor_factor", "EU", D("0.725"), _d(2030, 1, 1), None, "FACTOR",
        "CRR Art. 465(1) as inserted by CRR3", _CRR3, True,
        "Final Basel output floor factor.",
    ),
    Parameter(
        "output_floor_factor", "UK", None, _d(2027, 1, 1), None, "FACTOR",
        "PRA PS1/26 (Basel 3.1 final rules), 20 January 2026", _SKILL, False,
        "NOT ESTABLISHED. UK Basel 3.1 applies from 1 Jan 2027 with transitional "
        "arrangements running to 1 Jan 2030, but the per-year output floor factors "
        "were not confirmed against the PRA Rulebook in this skill's research. The "
        "UK path is NOT the EU path -- do not assume it. The floored basis is not "
        "computed for UK positions until this row carries a confirmed value.",
    ),
    Parameter(
        "output_floor_factor", "US", None, _d(2023, 1, 1), None, "FACTOR",
        "Basel III endgame re-proposal, 19 March 2026 (88/91 FR)", _SKILL, False,
        "NOT ESTABLISHED and NOT APPLICABLE. The US proposals were re-proposed on "
        "19 March 2026 with comments closed 18 June 2026 and NO proposed effective "
        "date. There is no US output floor in force. The floored basis is not "
        "computed for US positions.",
    ),
    # ------------------------------------------------------------------- MDA quartiles
    Parameter(
        "mda_factor_q1", "EU", ZERO, _d(2014, 1, 1), None, "FACTOR",
        "CRD Art. 141(4), first quartile", _SKILL, True, "",
    ),
    Parameter(
        "mda_factor_q2", "EU", D("0.2"), _d(2014, 1, 1), None, "FACTOR",
        "CRD Art. 141(4), second quartile", _SKILL, True, "",
    ),
    Parameter(
        "mda_factor_q3", "EU", D("0.4"), _d(2014, 1, 1), None, "FACTOR",
        "CRD Art. 141(4), third quartile", _SKILL, True, "",
    ),
    Parameter(
        "mda_factor_q4", "EU", D("0.6"), _d(2014, 1, 1), None, "FACTOR",
        "CRD Art. 141(4), fourth quartile", _SKILL, True, "",
    ),
    Parameter(
        "mda_quartile_boundary", "ALL", None, _d(2014, 1, 1), None, "ENUM",
        "CRD Art. 141(4)-(5)", _SKILL, False,
        "CONVENTION APPLIED, not a confirmed reading: quartiles of the CBR are taken "
        "as half-open intervals on CET1 coverage of the CBR -- [0, 25%) is the first "
        "quartile, [25%, 50%) the second, [50%, 75%) the third, [75%, 100%) the "
        "fourth. A position exactly on a boundary therefore falls in the HIGHER "
        "quartile. The Article does not state the boundary treatment unambiguously; "
        "confirm against your competent authority's practice before relying on a "
        "result within a basis point of a boundary.",
    ),
    Parameter(
        "mda_factor_q1", "UK", ZERO, _d(2014, 1, 1), None, "FACTOR",
        "PRA Rulebook (Capital Buffers); restated by PS3/26", _SKILL, False,
        "Understood to mirror CRD Art. 141 but not confirmed against the PRA "
        "Rulebook text in this skill's research.",
    ),
    Parameter(
        "mda_factor_q2", "UK", D("0.2"), _d(2014, 1, 1), None, "FACTOR",
        "PRA Rulebook (Capital Buffers); restated by PS3/26", _SKILL, False,
        "Understood to mirror CRD Art. 141; not confirmed.",
    ),
    Parameter(
        "mda_factor_q3", "UK", D("0.4"), _d(2014, 1, 1), None, "FACTOR",
        "PRA Rulebook (Capital Buffers); restated by PS3/26", _SKILL, False,
        "Understood to mirror CRD Art. 141; not confirmed.",
    ),
    Parameter(
        "mda_factor_q4", "UK", D("0.6"), _d(2014, 1, 1), None, "FACTOR",
        "PRA Rulebook (Capital Buffers); restated by PS3/26", _SKILL, False,
        "Understood to mirror CRD Art. 141; not confirmed.",
    ),
    Parameter(
        "mda_factor_q1", "US", ZERO, _d(2016, 1, 1), None, "FACTOR",
        "12 CFR 217.11(a) payout ratio table", _SKILL, False,
        "DIFFERENT BASE. The US scale restricts distributions as a percentage of "
        "'eligible retained income' -- a trailing four-quarter measure -- not of "
        "'distributable profits'. The quartile structure is understood to be the "
        "same but the denominator is not, so an MDA amount computed here from "
        "distributions.distributable_profits is NOT a US payout limitation. Not "
        "confirmed against 12 CFR 217.",
    ),
    Parameter(
        "mda_factor_q2", "US", D("0.2"), _d(2016, 1, 1), None, "FACTOR",
        "12 CFR 217.11(a) payout ratio table", _SKILL, False,
        "Different base -- see mda_factor_q1 (US). Not confirmed.",
    ),
    Parameter(
        "mda_factor_q3", "US", D("0.4"), _d(2016, 1, 1), None, "FACTOR",
        "12 CFR 217.11(a) payout ratio table", _SKILL, False,
        "Different base -- see mda_factor_q1 (US). Not confirmed.",
    ),
    Parameter(
        "mda_factor_q4", "US", D("0.6"), _d(2016, 1, 1), None, "FACTOR",
        "12 CFR 217.11(a) payout ratio table", _SKILL, False,
        "Different base -- see mda_factor_q1 (US). Not confirmed.",
    ),
    # ----------------------------------------------------------------------- leverage
    Parameter(
        "leverage_ratio_minimum", "ALL", D("0.03"), _d(2018, 1, 1), None, "RATIO",
        "CRR Art. 92(1)(d) (EU, applied 28 June 2021); Basel III LEV; "
        "12 CFR 217.10 (US SLR)",
        _SKILL, True,
        "Basel minimum from 1 Jan 2018. The EU binding requirement applied from "
        "28 June 2021 under CRR2; a run with --as-of between those dates for an EU "
        "entity applies a minimum that was not yet binding there.",
    ),
    Parameter(
        "eu_gsii_leverage_buffer_factor", "EU", D("0.50"), _d(2023, 1, 1), None,
        "FACTOR", "CRR Art. 92(1a)", _SKILL, True,
        "EU G-SII leverage ratio buffer = 50% of the G-SII buffer RATE, with its own "
        "distribution restriction (L-MDA, CRD Art. 141b-141c). The L-MDA test itself "
        "is NOT implemented here; only the requirement level is reported.",
    ),
    # --------------------------------------------------------------------- US eSLR
    Parameter(
        "us_gsib_holdco_leverage_buffer", "US", D("0.02"), _d(2014, 4, 8),
        _d(2026, 3, 31), "RATIO", "12 CFR 217.11(c) (pre-2026 eSLR)", _SKILL, True,
        "PRIOR REGIME: a flat 2% leverage buffer above the 3% SLR, i.e. a 5% standard "
        "for the covered holding company.",
    ),
    Parameter(
        "us_gsib_holdco_leverage_buffer_factor", "US", D("0.50"), _d(2026, 4, 1), None,
        "FACTOR", "eSLR final rule, effective 1 April 2026", _ESLR, False,
        "FORMULA: holdco leverage buffer = 50% of the METHOD-1 GSIB surcharge, "
        "uncapped. Replaces the flat 2%. Early adoption was permitted from "
        "1 Jan 2026; this table applies the mandatory date. The final rule and its "
        "1 April 2026 effective date are established by this skill's research and the "
        "Federal Register title was confirmed, but the 50% coefficient was not "
        "re-confirmed against the rule text in this session.",
    ),
    Parameter(
        "us_idi_well_capitalized_leverage", "US", D("0.06"), _d(2014, 4, 8),
        _d(2026, 3, 31), "RATIO", "12 CFR 324.403 (pre-2026 eSLR)", _SKILL, True,
        "PRIOR REGIME: a flat 6% SLR for a covered IDI to be 'well capitalized'.",
    ),
    Parameter(
        "us_idi_leverage_base", "US", D("0.03"), _d(2026, 4, 1), None, "RATIO",
        "eSLR final rule, effective 1 April 2026", _ESLR, False,
        "FORMULA base: covered IDI standard = 3% + lesser of (1%, 50% x parent's "
        "method-1 surcharge). Not re-confirmed against the rule text.",
    ),
    Parameter(
        "us_idi_leverage_addon_cap", "US", D("0.01"), _d(2026, 4, 1), None, "RATIO",
        "eSLR final rule, effective 1 April 2026", _ESLR, False,
        "The 1% cap on the IDI add-on. Not re-confirmed against the rule text.",
    ),
    Parameter(
        "us_idi_leverage_addon_factor", "US", D("0.50"), _d(2026, 4, 1), None, "FACTOR",
        "eSLR final rule, effective 1 April 2026", _ESLR, False,
        "The 50% coefficient on the parent's method-1 surcharge, before the 1% cap. "
        "Not re-confirmed against the rule text.",
    ),
    Parameter(
        "us_eslr_pca_status", "US", None, _d(2026, 4, 1), None, "ENUM",
        "eSLR final rule, effective 1 April 2026", _ESLR, False,
        "The eSLR was REMOVED from the definition of 'well capitalized' under prompt "
        "corrective action and now operates as a buffer; 3% remains the 'adequately "
        "capitalized' leverage standard. PCA status therefore no longer moves with "
        "the eSLR. This tool reports the eSLR requirement level only and makes NO "
        "PCA determination. Not re-confirmed against the rule text.",
    ),
    # ---------------------------------------------------------------------- liquidity
    Parameter(
        "lcr_minimum", "ALL", ONE, _d(2018, 1, 1), None, "RATIO",
        "Del. Reg. (EU) 2015/61 Art. 4 (EU, 100% from 1 Jan 2018); "
        "Basel III LCR40 (100% from 1 Jan 2019)",
        _SKILL, True,
        "Fully phased-in 100% minimum. NOTE: this tool divides declared HQLA by "
        "declared net 30-day outflows. It does not apply haircuts, the level-2 caps, "
        "or the 75% inflow cap -- those belong to the classification upstream.",
    ),
    Parameter(
        "nsfr_minimum", "ALL", ONE, _d(2021, 6, 28), None, "RATIO",
        "CRR Art. 428b (EU, applied 28 June 2021); Basel III NSF30", _SKILL, True,
        "100% minimum. NOTE: this tool divides declared ASF by declared RSF. It does "
        "not apply ASF/RSF factors -- those belong to the classification upstream.",
    ),
)


class ParameterUnavailable(Exception):
    """A parameter was required but has no row, or its row carries no value."""

    def __init__(self, key: str, jurisdiction: str, as_of: date, reason: str):
        self.key, self.jurisdiction, self.as_of, self.reason = (
            key, jurisdiction, as_of, reason,
        )
        super().__init__(reason)


@dataclass
class ParameterSet:
    """The parameters resolved for one run. Pinned into the manifest (B18)."""

    as_of: date
    jurisdiction: str
    applied: dict[str, Parameter] = field(default_factory=dict)
    unavailable: dict[str, str] = field(default_factory=dict)

    def _candidates(self, key: str) -> list[Parameter]:
        rows = [
            p for p in PARAMETERS
            if p.key == key
            and p.jurisdiction in (self.jurisdiction, "ALL")
            and p.covers(self.as_of)
        ]
        # A jurisdiction-specific row always beats the ALL fallback.
        specific = [p for p in rows if p.jurisdiction == self.jurisdiction]
        return specific or rows

    def get(self, key: str) -> Parameter:
        """Resolve and RECORD a parameter. Raises if it has no usable value."""
        rows = self._candidates(key)
        if not rows:
            reason = (
                f"no row for '{key}' in jurisdiction {self.jurisdiction} "
                f"effective {self.as_of.isoformat()}"
            )
            self.unavailable[key] = reason
            raise ParameterUnavailable(key, self.jurisdiction, self.as_of, reason)
        row = rows[0]
        self.applied[f"{row.key}@{row.jurisdiction}"] = row
        if row.value is None:
            reason = f"'{key}' has no established value: {row.note.split('.')[0]}."
            self.unavailable[key] = reason
            raise ParameterUnavailable(key, self.jurisdiction, self.as_of, reason)
        return row

    def note(self, key: str) -> Parameter | None:
        """Record a rule/marker row that carries no numeric value. Never raises."""
        rows = self._candidates(key)
        if not rows:
            return None
        self.applied[f"{rows[0].key}@{rows[0].jurisdiction}"] = rows[0]
        return rows[0]

    def value(self, key: str) -> Decimal:
        return self.get(key).value  # type: ignore[return-value]

    def unverified_applied(self) -> list[Parameter]:
        return [p for p in self.applied.values() if not p.verified]

    def identifier(self) -> str:
        """Deterministic id over the resolved rows -- the reproducibility anchor."""
        parts = []
        for name in sorted(self.applied):
            p = self.applied[name]
            end = p.effective_to.isoformat() if p.effective_to else "open"
            val = "" if p.value is None else format(p.value, "f")
            parts.append(
                f"{p.key}|{p.jurisdiction}|{val}"
                f"|{p.effective_from.isoformat()}|{end}|{int(p.verified)}"
            )
        digest = hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:12]
        return f"{self.jurisdiction.lower()}-{self.as_of.isoformat()}-{digest}"


# ======================================================================================
# 2. Findings, checks, results
# ======================================================================================

SEVERITY_ORDER = {"info": 0, "warn": 1, "encroachment": 2, "breach": 3}
SEVERITY_LABEL = {
    "info": "INFO",
    "warn": "WARN",
    "encroachment": "ENCROACHMENT",
    "breach": "BREACH",
}


@dataclass
class Finding:
    check_id: str
    severity: str  # info | warn | encroachment | breach
    title: str
    detail: str
    values: dict[str, str] = field(default_factory=dict)
    fatal: bool = False  # an R08 inconsistency: forces exit 2

    def as_dict(self) -> dict[str, Any]:
        return {
            "check": self.check_id,
            "severity": self.severity,
            "title": self.title,
            "detail": self.detail,
            "values": self.values,
            "fatal": self.fatal,
        }


@dataclass
class CheckResult:
    check_id: str
    status: str = "ok"  # ok | finding | skipped | refused
    findings: list[Finding] = field(default_factory=list)
    lines: list[tuple[str, str]] = field(default_factory=list)  # (label, value)
    data: dict[str, Any] = field(default_factory=dict)
    inputs: dict[str, str] = field(default_factory=dict)  # for --explain
    reason: str = ""  # why skipped / refused

    def add(self, label: str, value: str) -> None:
        self.lines.append((label, value))

    def finding(
        self, severity: str, title: str, detail: str,
        values: dict[str, str] | None = None, fatal: bool = False,
    ) -> None:
        self.findings.append(
            Finding(self.check_id, severity, title, detail, values or {}, fatal)
        )
        if severity != "info":
            self.status = "finding"

    def worst(self) -> str:
        if not self.findings:
            return "info"
        return max((f.severity for f in self.findings), key=lambda s: SEVERITY_ORDER[s])


@dataclass(frozen=True)
class Check:
    id: str
    invariant: str
    title: str
    description: str
    formula: tuple[str, ...]
    fn: Callable[["Context"], CheckResult]
    block: str = ""  # the optional input block it needs, "" = always runnable


CHECKS: list[Check] = []


def check(
    id: str, invariant: str, title: str, description: str,
    formula: tuple[str, ...], block: str = "",
) -> Callable[[Callable[["Context"], CheckResult]], Callable[["Context"], CheckResult]]:
    """Register a check. The registry is the tool's table of contents."""

    def deco(fn: Callable[["Context"], CheckResult]) -> Callable[["Context"], CheckResult]:
        CHECKS.append(Check(id, invariant, title, description, formula, fn, block))
        return fn

    return deco


def check_by_id(cid: str) -> Check | None:
    for c in CHECKS:
        if c.id == cid.upper():
            return c
    return None


# ======================================================================================
# 3. Input parsing -- liberal in what it accepts
# ======================================================================================


class InputError(Exception):
    """The file could not be read as a position file at all. Exit 2."""


JURISDICTIONS = {"eu": "EU", "uk": "UK", "us": "US"}

KNOWN_BLOCKS = {
    "capital": {"cet1", "at1", "tier2", "deductions", "tier1_total", "total_capital"},
    "rwa": {
        "credit_sa", "credit_irb", "market", "operational", "cva",
        "total_internal", "total_standardised",
    },
    "buffers": {
        "ccyb_rate", "o_sii_rate", "g_sii_rate", "systemic_risk_rate",
        "p2r_rate", "p2g_rate", "method1_gsib_surcharge", "ccob_rate",
    },
    "leverage": {"tier1", "total_exposure_measure", "is_gsib", "is_idi"},
    "liquidity": {
        "hqla", "net_outflows_30d", "available_stable_funding",
        "required_stable_funding",
    },
    "distributions": {"planned_distributions", "distributable_profits"},
}

REQUIRED_BLOCKS = ("capital", "rwa")


@dataclass
class Amount:
    """A declared figure, with how it was encoded, so R08 can report on encoding."""

    name: str
    raw: Any
    value: Decimal | None
    problem: str = ""
    was_number_literal: bool = False


@dataclass
class Position:
    path: Path
    sha256: str
    entity: str
    reporting_date: date
    currency: str
    jurisdiction: str
    amounts: dict[str, Amount] = field(default_factory=dict)
    flags: dict[str, bool] = field(default_factory=dict)
    blocks_present: set[str] = field(default_factory=set)
    unknown_keys: list[str] = field(default_factory=list)

    def has(self, *names: str) -> bool:
        return all(
            n in self.amounts and self.amounts[n].value is not None for n in names
        )

    def v(self, name: str) -> Decimal:
        a = self.amounts.get(name)
        if a is None or a.value is None:
            raise InputError(f"required amount '{name}' is missing or unusable")
        return a.value

    def opt(self, name: str, default: Decimal = ZERO) -> Decimal:
        a = self.amounts.get(name)
        return default if a is None or a.value is None else a.value


def _coerce(name: str, raw: Any) -> Amount:
    """Accept strings (preferred), ints and JSON numbers parsed as Decimal."""
    if raw is None:
        return Amount(name, raw, None, "null")
    if isinstance(raw, bool):
        return Amount(name, raw, None, "boolean where a number was expected")
    if isinstance(raw, Decimal):  # json parse_float=Decimal -> exact, but flag it
        return Amount(name, raw, raw, was_number_literal=True)
    if isinstance(raw, int):
        return Amount(name, raw, Decimal(raw), was_number_literal=True)
    if isinstance(raw, str):
        text = raw.strip().replace("_", "")
        if not text:
            return Amount(name, raw, None, "empty string")
        try:
            value = Decimal(text)
        except (DecimalException, ValueError):
            return Amount(name, raw, None, f"not a number: {raw!r}")
        if not value.is_finite():
            return Amount(name, raw, None, f"not finite: {raw!r}")
        return Amount(name, raw, value)
    return Amount(name, raw, None, f"unsupported type {type(raw).__name__}")


def load_position(path: Path) -> Position:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise InputError(f"cannot read {path}: {exc}") from exc

    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()

    try:
        # parse_float=Decimal so a JSON number literal loses nothing (finance-expert M4).
        doc = json.loads(text, parse_float=Decimal)
    except json.JSONDecodeError as exc:
        raise InputError(f"{path.name} is not valid JSON: {exc}") from exc
    if not isinstance(doc, dict):
        raise InputError(f"{path.name}: expected a JSON object at the top level")

    missing = [k for k in ("entity", "reporting_date", "currency", "jurisdiction")
               if k not in doc]
    if missing:
        raise InputError(f"{path.name}: missing required field(s): {', '.join(missing)}")

    raw_date = doc["reporting_date"]
    if not isinstance(raw_date, str):
        raise InputError(f"{path.name}: reporting_date must be a YYYY-MM-DD string")
    try:
        reporting = date.fromisoformat(raw_date)
    except ValueError as exc:
        raise InputError(
            f"{path.name}: reporting_date {raw_date!r} is not YYYY-MM-DD"
        ) from exc

    raw_juris = str(doc["jurisdiction"]).strip().lower()
    if raw_juris not in JURISDICTIONS:
        raise InputError(
            f"{path.name}: jurisdiction {doc['jurisdiction']!r} is not one of "
            f"{', '.join(sorted(JURISDICTIONS))}"
        )

    for block in REQUIRED_BLOCKS:
        if not isinstance(doc.get(block), dict):
            raise InputError(f"{path.name}: required block '{block}' is missing")

    pos = Position(
        path=path,
        sha256=digest,
        entity=str(doc["entity"]),
        reporting_date=reporting,
        currency=str(doc["currency"]).strip().upper(),
        jurisdiction=JURISDICTIONS[raw_juris],
    )

    for block, known in KNOWN_BLOCKS.items():
        body = doc.get(block)
        if body is None:
            continue
        if not isinstance(body, dict):
            raise InputError(f"{path.name}: block '{block}' must be an object")
        pos.blocks_present.add(block)
        for key, raw in body.items():
            if key not in known:
                pos.unknown_keys.append(f"{block}.{key}")
                continue
            if key in ("is_gsib", "is_idi"):
                pos.flags[key] = bool(raw)
                continue
            pos.amounts[f"{block}.{key}"] = _coerce(f"{block}.{key}", raw)

    for key in doc:
        if key not in KNOWN_BLOCKS and key not in (
            "entity", "reporting_date", "currency", "jurisdiction",
        ):
            pos.unknown_keys.append(key)

    return pos


# ======================================================================================
# 4. The derived basis -- computed once, after R08 admits the input
# ======================================================================================


@dataclass
class Basis:
    """Shared derived figures. Every check reads these; none recompute them."""

    net_cet1: Decimal
    at1: Decimal
    tier2: Decimal
    tier1: Decimal
    total_capital: Decimal
    u_trea: Decimal
    s_trea: Decimal | None
    floor_factor: Decimal | None
    floor_amount: Decimal | None
    trea: Decimal  # the BINDING total risk exposure amount
    binding: str  # 'internal' | 'output floor'
    floor_note: str = ""


@dataclass
class Context:
    pos: Position
    params: ParameterSet
    basis: Basis | None = None
    refusals: dict[str, str] = field(default_factory=dict)
    results: dict[str, CheckResult] = field(default_factory=dict)


def build_basis(pos: Position, params: ParameterSet) -> Basis:
    net_cet1 = pos.v("capital.cet1") - pos.opt("capital.deductions")
    at1 = pos.opt("capital.at1")
    tier2 = pos.opt("capital.tier2")
    u_trea = pos.v("rwa.total_internal")
    s_trea = pos.opt("rwa.total_standardised", None) if pos.has(
        "rwa.total_standardised"
    ) else None

    factor: Decimal | None = None
    floor_amount: Decimal | None = None
    note = ""
    try:
        factor = params.value("output_floor_factor")
    except ParameterUnavailable as exc:
        note = exc.reason

    if factor is not None and s_trea is not None:
        floor_amount = factor * s_trea

    if floor_amount is not None and floor_amount > u_trea:
        trea, binding = floor_amount, "output floor"
    else:
        trea, binding = u_trea, "internal"

    return Basis(
        net_cet1=net_cet1,
        at1=at1,
        tier2=tier2,
        tier1=net_cet1 + at1,
        total_capital=net_cet1 + at1 + tier2,
        u_trea=u_trea,
        s_trea=s_trea,
        floor_factor=factor,
        floor_amount=floor_amount,
        trea=trea,
        binding=binding,
        floor_note=note,
    )


# ======================================================================================
# 5. Formatting
# ======================================================================================


def amt(d: Decimal | None) -> str:
    if d is None:
        return "n/a"
    return f"{d:,.3f}"


def pct(d: Decimal | None, places: int = 3) -> str:
    if d is None:
        return "n/a"
    return f"{d * HUNDRED:.{places}f}%"


def bps(d: Decimal | None) -> str:
    """Signed -- for a distance, where the direction is the point."""
    if d is None:
        return "n/a"
    return f"{d * TEN_K:+,.1f} bp"


def bps_mag(d: Decimal | None) -> str:
    """Unsigned -- for a magnitude already described in words ('a loss of ...')."""
    if d is None:
        return "n/a"
    return f"{abs(d) * TEN_K:,.1f} bp"


def ratio_of(numerator: Decimal, denominator: Decimal) -> Decimal | None:
    if denominator == ZERO:
        return None
    return numerator / denominator


# ======================================================================================
# 6. The checks
# ======================================================================================

# ------------------------------------------------------------------ R08 (the gate)

CAPITAL_DEPENDENTS = ("R01", "R02", "R03", "R04")
RWA_DEPENDENTS = ("R01", "R02", "R03", "R04")
FLOOR_DEPENDENTS = ("R02", "R03", "R04")


@check(
    "R08", "B3", "Internal consistency of the declared inputs",
    "Checks the declared figures against each other BEFORE any ratio is computed: "
    "capital components against any stated tier totals, RWA components against the "
    "stated internal total, the standardised total against the components that are "
    "standardised in both stacks, negative or non-numeric amounts, and the floored "
    "RWA against the internal RWA. On a genuine inconsistency the tool REFUSES to "
    "compute the dependent ratio and exits 2. It never returns a plausible wrong "
    "number. This check always runs and cannot be skipped.",
    (
        "capital.tier1_total       == capital.cet1 - capital.deductions + capital.at1",
        "capital.total_capital     == tier1 + capital.tier2",
        "rwa.total_internal        == credit_sa + credit_irb + market + operational + cva",
        "rwa.total_standardised    >= credit_sa + operational + cva",
        "every declared amount     >= 0 and parses as a Decimal",
        "floored TREA              == max(U-TREA, f x S-TREA)  and  >= U-TREA",
    ),
)
def r08_consistency(ctx: Context) -> CheckResult:
    res = CheckResult("R08")
    pos = ctx.pos

    # -- non-numeric or unparseable -------------------------------------------------
    for name, a in sorted(pos.amounts.items()):
        if a.value is None:
            res.finding(
                "breach", "amount is not a usable number",
                f"{name} = {a.raw!r} -- {a.problem}. Every ratio that consumes this "
                f"field is refused.",
                {"field": name, "raw": repr(a.raw)}, fatal=True,
            )
            for dep in _dependents_of(name):
                ctx.refusals.setdefault(dep, f"{name} is not a usable number")

    # -- negatives ------------------------------------------------------------------
    for name, a in sorted(pos.amounts.items()):
        if a.value is not None and a.value < ZERO and not name.startswith("buffers."):
            res.finding(
                "breach", "negative amount",
                f"{name} = {amt(a.value)} is negative. Capital, RWA, exposure and "
                f"liquidity figures are non-negative by construction; a negative one "
                f"means a sign convention was lost upstream.",
                {"field": name, "value": amt(a.value)}, fatal=True,
            )
            for dep in _dependents_of(name):
                ctx.refusals.setdefault(dep, f"{name} is negative")

    # -- number-literal encoding ----------------------------------------------------
    literals = sorted(n for n, a in pos.amounts.items() if a.was_number_literal)
    if literals:
        res.finding(
            "warn", "amount encoded as a JSON number, not a string",
            f"{len(literals)} field(s) are JSON number literals: "
            f"{', '.join(literals[:6])}{' ...' if len(literals) > 6 else ''}. This "
            f"reader parses them as Decimal so nothing was lost here, but most JSON "
            f"readers produce a binary float and would (finance-expert M4).",
            {"count": str(len(literals))},
        )

    # -- unknown keys ---------------------------------------------------------------
    if pos.unknown_keys:
        res.finding(
            "info", "unrecognised keys ignored",
            f"{', '.join(sorted(pos.unknown_keys))}",
        )

    # -- capital components vs stated totals ---------------------------------------
    if pos.has("capital.cet1"):
        net = pos.v("capital.cet1") - pos.opt("capital.deductions")
        derived_t1 = net + pos.opt("capital.at1")
        derived_total = derived_t1 + pos.opt("capital.tier2")
        res.inputs["net CET1 (cet1 - deductions)"] = amt(net)
        res.inputs["derived Tier 1"] = amt(derived_t1)
        res.inputs["derived total capital"] = amt(derived_total)

        if pos.has("capital.tier1_total"):
            stated = pos.v("capital.tier1_total")
            if stated != derived_t1:
                res.finding(
                    "breach", "capital components do not sum to the stated Tier 1",
                    f"capital.tier1_total is declared {amt(stated)} but "
                    f"(cet1 {amt(pos.v('capital.cet1'))} - deductions "
                    f"{amt(pos.opt('capital.deductions'))} + at1 "
                    f"{amt(pos.opt('capital.at1'))}) = {amt(derived_t1)}, a difference "
                    f"of {amt(stated - derived_t1)}. Every capital ratio is refused.",
                    {
                        "stated": amt(stated), "derived": amt(derived_t1),
                        "difference": amt(stated - derived_t1),
                    },
                    fatal=True,
                )
                for dep in CAPITAL_DEPENDENTS:
                    ctx.refusals.setdefault(
                        dep, "capital components do not sum to the stated Tier 1"
                    )
            else:
                res.add("Tier 1: stated == derived", amt(stated))
        if pos.has("capital.total_capital"):
            stated = pos.v("capital.total_capital")
            if stated != derived_total:
                res.finding(
                    "breach", "capital components do not sum to the stated total",
                    f"capital.total_capital is declared {amt(stated)} but "
                    f"(Tier 1 {amt(derived_t1)} + tier2 "
                    f"{amt(pos.opt('capital.tier2'))}) = {amt(derived_total)}, a "
                    f"difference of {amt(stated - derived_total)}. Every capital ratio "
                    f"is refused.",
                    {
                        "stated": amt(stated), "derived": amt(derived_total),
                        "difference": amt(stated - derived_total),
                    },
                    fatal=True,
                )
                for dep in CAPITAL_DEPENDENTS:
                    ctx.refusals.setdefault(
                        dep, "capital components do not sum to the stated total capital"
                    )
            else:
                res.add("Total capital: stated == derived", amt(stated))

        # -- cross-block: the leverage Tier 1 is the same Tier 1 --------------------
        if pos.has("leverage.tier1"):
            lev_t1 = pos.v("leverage.tier1")
            if lev_t1 != derived_t1:
                res.finding(
                    "breach", "leverage Tier 1 disagrees with the capital block",
                    f"leverage.tier1 is declared {amt(lev_t1)} but the capital block "
                    f"gives Tier 1 of {amt(derived_t1)}, a difference of "
                    f"{amt(lev_t1 - derived_t1)}. It is the same regulatory Tier 1 in "
                    f"both places. Two numerators for one numerator means one of the "
                    f"two pipelines is wrong, and this tool cannot tell you which. "
                    f"The leverage ratio is refused.",
                    {"leverage_tier1": amt(lev_t1), "capital_tier1": amt(derived_t1),
                     "difference": amt(lev_t1 - derived_t1)},
                    fatal=True,
                )
                ctx.refusals.setdefault(
                    "R05", "leverage Tier 1 disagrees with the capital block"
                )
            else:
                res.add("Leverage Tier 1 == capital-block Tier 1", amt(lev_t1))

    # -- RWA components vs stated internal total ------------------------------------
    comp_names = ("credit_sa", "credit_irb", "market", "operational", "cva")
    present = [f"rwa.{n}" for n in comp_names if pos.has(f"rwa.{n}")]
    if present and pos.has("rwa.total_internal"):
        comp_sum = sum((pos.v(n) for n in present), ZERO)
        stated = pos.v("rwa.total_internal")
        res.inputs["RWA component sum"] = amt(comp_sum)
        res.inputs["rwa.total_internal (stated)"] = amt(stated)
        if comp_sum != stated:
            res.finding(
                "breach", "RWA components do not sum to the stated internal total",
                f"rwa.total_internal is declared {amt(stated)} but "
                f"{' + '.join(n.split('.')[1] for n in present)} = {amt(comp_sum)}, a "
                f"difference of {amt(stated - comp_sum)}. Every ratio with TREA in its "
                f"denominator is refused: a denominator that does not reconcile to its "
                f"own components produces a wrong ratio in every direction at once.",
                {
                    "stated": amt(stated), "component_sum": amt(comp_sum),
                    "difference": amt(stated - comp_sum),
                },
                fatal=True,
            )
            for dep in RWA_DEPENDENTS:
                ctx.refusals.setdefault(
                    dep, "RWA components do not sum to the stated internal total"
                )
        else:
            res.add("U-TREA: stated == component sum", amt(stated))

    # -- standardised total vs the both-stacks components ---------------------------
    both_stacks = [f"rwa.{n}" for n in ("credit_sa", "operational", "cva")
                   if pos.has(f"rwa.{n}")]
    if both_stacks and pos.has("rwa.total_standardised"):
        floor_sum = sum((pos.v(n) for n in both_stacks), ZERO)
        s_trea = pos.v("rwa.total_standardised")
        res.inputs["S-TREA (stated)"] = amt(s_trea)
        res.inputs["components standardised in both stacks"] = amt(floor_sum)
        if s_trea < floor_sum:
            res.finding(
                "breach", "standardised total is below its own components",
                f"rwa.total_standardised is {amt(s_trea)} but "
                f"{' + '.join(n.split('.')[1] for n in both_stacks)} = "
                f"{amt(floor_sum)}. Operational risk and CVA have no modelled path "
                f"under Basel III, and credit_sa is already standardised, so these "
                f"appear identically in both stacks -- S-TREA cannot be below their "
                f"sum. The floored basis is refused.",
                {"s_trea": amt(s_trea), "component_floor": amt(floor_sum)},
                fatal=True,
            )
            for dep in FLOOR_DEPENDENTS:
                ctx.refusals.setdefault(
                    dep, "standardised total is below its own components"
                )
        elif pos.has("rwa.total_internal") and s_trea < pos.v("rwa.total_internal"):
            res.finding(
                "warn", "standardised total is below the internal total",
                f"S-TREA {amt(s_trea)} < U-TREA {amt(pos.v('rwa.total_internal'))}. "
                f"Possible -- a model can produce a higher number than the "
                f"standardised approach -- but unusual enough to be worth confirming "
                f"before it is submitted. The output floor cannot bind here.",
                {"s_trea": amt(s_trea), "u_trea": amt(pos.v("rwa.total_internal"))},
            )

    # -- the floor's own invariant --------------------------------------------------
    if ctx.basis is not None and ctx.basis.trea < ctx.basis.u_trea:
        res.finding(
            "breach", "floored RWA is below the internal RWA",
            f"floored TREA {amt(ctx.basis.trea)} < U-TREA {amt(ctx.basis.u_trea)}. "
            f"TREA = max(U-TREA, f x S-TREA) cannot produce this. Refusing every "
            f"downstream ratio.",
            {"floored": amt(ctx.basis.trea), "u_trea": amt(ctx.basis.u_trea)},
            fatal=True,
        )
        for dep in FLOOR_DEPENDENTS:
            ctx.refusals.setdefault(dep, "floored RWA is below the internal RWA")

    if not res.findings:
        res.add("Verdict", "inputs are internally consistent")
    return res


def _dependents_of(field_name: str) -> tuple[str, ...]:
    block = field_name.split(".")[0]
    return {
        "capital": CAPITAL_DEPENDENTS,
        "rwa": RWA_DEPENDENTS,
        "buffers": ("R03", "R04", "R05"),
        "leverage": ("R05",),
        "liquidity": ("R06", "R07"),
        "distributions": ("R04",),
    }.get(block, ())


# ------------------------------------------------------------------------------ R01


@check(
    "R01", "B8", "Capital ratios on the internal-model RWA",
    "CET1, Tier 1 and total capital ratios with U-TREA in the denominator, against "
    "the Pillar 1 minima resolved from the parameter table.",
    (
        "net CET1        = capital.cet1 - capital.deductions",
        "Tier 1          = net CET1 + capital.at1",
        "total capital   = Tier 1 + capital.tier2",
        "CET1 ratio      = net CET1 / rwa.total_internal",
        "Tier 1 ratio    = Tier 1 / rwa.total_internal",
        "total ratio     = total capital / rwa.total_internal",
    ),
)
def r01_internal_ratios(ctx: Context) -> CheckResult:
    res = CheckResult("R01")
    b = ctx.basis
    assert b is not None
    p = ctx.params

    res.inputs["net CET1"] = amt(b.net_cet1)
    res.inputs["AT1"] = amt(b.at1)
    res.inputs["Tier 2"] = amt(b.tier2)
    res.inputs["U-TREA"] = amt(b.u_trea)

    if b.u_trea == ZERO:
        res.status = "refused"
        res.reason = "rwa.total_internal is zero -- refusing to divide by it"
        res.finding(
            "breach", "internal RWA is zero",
            "rwa.total_internal is zero. Refusing to compute a ratio with a zero "
            "denominator rather than reporting an infinite one.",
            fatal=True,
        )
        return res

    rows = (
        ("CET1", b.net_cet1, "p1_cet1_ratio"),
        ("Tier 1", b.tier1, "p1_tier1_ratio"),
        ("Total capital", b.total_capital, "p1_total_ratio"),
    )
    res.data["denominator"] = amt(b.u_trea)
    for label, amount, key in rows:
        r = ratio_of(amount, b.u_trea)
        param = p.get(key)
        minimum = param.value
        assert r is not None and minimum is not None
        res.add(
            f"{label} ratio",
            f"{pct(r)}  ({amt(amount)} / {amt(b.u_trea)})   "
            f"P1 minimum {pct(minimum, 1)}  [{param.window()}]",
        )
        res.data[f"{label.lower().replace(' ', '_')}_ratio"] = f"{r:f}"
        if r < minimum:
            res.finding(
                "breach", f"{label} ratio is below the Pillar 1 minimum",
                f"{label} ratio {pct(r)} < {pct(minimum, 1)} on the internal RWA. This "
                f"is an own funds requirement breach (CRR Art. 92), not a buffer "
                f"matter: it is a licence-level event with immediate supervisory "
                f"notification, not an MDA restriction.",
                {"ratio": pct(r), "minimum": pct(minimum, 1),
                 "shortfall": amt(minimum * b.u_trea - amount)},
            )
    return res


# ------------------------------------------------------------------------------ R02


@check(
    "R02", "B8", "Standardised RWA and the output floor",
    "The same ratios on S-TREA, then the floored TREA = max(U-TREA, f x S-TREA) with "
    "f resolved from the dated parameter table, which bound binds, and the CET1 ratio "
    "on the floored basis. The floor is a production path, not a memo: this is the "
    "number that sets the MDA distance once the calendar reaches the binding step.",
    (
        "floor amount    = output_floor_factor(as_of, jurisdiction) x S-TREA",
        "floored TREA    = max(U-TREA, floor amount)",
        "binding bound   = 'output floor' if floor amount > U-TREA else 'internal'",
        "CET1 (floored)  = net CET1 / floored TREA",
        "modelled ratio  = U-TREA / S-TREA   (compare to f to see when the floor bites)",
    ),
)
def r02_output_floor(ctx: Context) -> CheckResult:
    res = CheckResult("R02")
    b = ctx.basis
    assert b is not None

    if b.s_trea is None:
        res.status = "skipped"
        res.reason = "rwa.total_standardised not declared"
        res.finding(
            "info", "standardised stack not declared",
            "rwa.total_standardised is absent, so the output floor cannot be "
            "evaluated. Under CRR3 and PRA PS1/26 the standardised calculation is a "
            "production path for every firm, not a benchmark -- its absence from a "
            "position file is itself worth a question.",
        )
        return res

    res.inputs["U-TREA"] = amt(b.u_trea)
    res.inputs["S-TREA"] = amt(b.s_trea)
    res.inputs["output floor factor"] = (
        f"{b.floor_factor:f}" if b.floor_factor is not None else "(not established)"
    )

    if b.s_trea != ZERO:
        modelled = b.u_trea / b.s_trea
        res.add("Modelled-to-standardised ratio", pct(modelled))
        res.data["modelled_to_standardised"] = f"{modelled:f}"
        for label, amount in (("CET1", b.net_cet1), ("Tier 1", b.tier1),
                              ("Total capital", b.total_capital)):
            r = ratio_of(amount, b.s_trea)
            res.add(f"{label} ratio on S-TREA", f"{pct(r)}  ({amt(amount)} / {amt(b.s_trea)})")
            res.data[f"{label.lower().replace(' ', '_')}_ratio_standardised"] = f"{r:f}"

    if b.floor_factor is None:
        res.finding(
            "warn", "output floor factor is not established for this jurisdiction",
            f"{b.floor_note} The floored basis is NOT computed. It is not guessed "
            f"either: an assumed phase-in factor would set a wrong MDA distance on a "
            f"date nobody would think to re-check.",
            {"jurisdiction": ctx.params.jurisdiction,
             "as_of": ctx.params.as_of.isoformat()},
        )
        res.add("Floored basis", "not computed -- factor not established")
        return res

    param = ctx.params.get("output_floor_factor")
    assert b.floor_amount is not None
    uplift = b.trea - b.u_trea
    res.add(
        "Applied floor factor",
        f"{pct(b.floor_factor, 1)}   [{param.jurisdiction} {param.window()}]  "
        f"{'verified' if param.verified else 'UNVERIFIED'}",
    )
    res.add("Floor amount (f x S-TREA)", amt(b.floor_amount))
    res.add("Floored TREA = max(U-TREA, floor)", amt(b.trea))
    res.add("Binding bound", b.binding.upper())
    res.data.update({
        "floor_factor": f"{b.floor_factor:f}",
        "floor_factor_effective_from": param.effective_from.isoformat(),
        "floor_amount": amt(b.floor_amount),
        "floored_trea": amt(b.trea),
        "binding_bound": b.binding,
        "uplift": amt(uplift),
    })

    cet1_floored = ratio_of(b.net_cet1, b.trea)
    res.add("CET1 ratio on the floored basis", pct(cet1_floored))
    res.data["cet1_ratio_floored"] = f"{cet1_floored:f}" if cet1_floored else "n/a"

    if b.binding == "output floor":
        cet1_internal = ratio_of(b.net_cet1, b.u_trea)
        cost = (cet1_internal - cet1_floored) if cet1_internal and cet1_floored else None
        res.finding(
            "info", "the output floor is binding",
            f"f x S-TREA ({amt(b.floor_amount)}) exceeds U-TREA ({amt(b.u_trea)}) by "
            f"{amt(uplift)}, so TREA is {amt(b.trea)}. The floored basis is the one "
            f"the buffer stack and the MDA distance are computed on below. The CET1 "
            f"ratio falls from {pct(cet1_internal)} to {pct(cet1_floored)}"
            + (f", a loss of {bps_mag(cost)}" if cost is not None else "")
            + ". Nothing about the balance sheet changed; a date did.",
            {"uplift": amt(uplift), "floor_factor": pct(b.floor_factor, 1)},
        )
    else:
        headroom = b.u_trea - b.floor_amount
        res.finding(
            "info", "the output floor is not binding at this as-of date",
            f"U-TREA ({amt(b.u_trea)}) exceeds f x S-TREA ({amt(b.floor_amount)}) by "
            f"{amt(headroom)} at f = {pct(b.floor_factor, 1)}. The floor binds once f "
            f"rises above the modelled-to-standardised ratio "
            f"{pct(b.u_trea / b.s_trea) if b.s_trea else 'n/a'} -- run --as-of at a "
            f"later phase-in step to see which date that is.",
            {"headroom": amt(headroom)},
        )
    return res


# ------------------------------------------------------------------------------ R03


@check(
    "R03", "B2", "The buffer stack and the CET1 available to meet it",
    "The combined buffer requirement, built from the institution-specific rates in "
    "the input file under the combination rule recorded in the parameter table, plus "
    "P2R placed where the jurisdiction places it. Reports the total requirement and "
    "the CET1 actually available to meet the buffer after every lower layer -- "
    "including CET1 used to plug an AT1 or Tier 2 shortfall.",
    (
        "CBR      = CCoB + CCyB + max(G-SII, O-SII) + SyRB     [EU: SyRB additive",
        "                                                       since CRD V]",
        "P2R      sits BELOW the CBR (EU): met 56.25% CET1, 75% Tier 1",
        "P2G      sits ABOVE the CBR and is EXCLUDED from the MDA test",
        "req_cet1 = (P1 CET1 + P2R x 0.5625) x TREA",
        "req_t1   = (P1 T1   + P2R x 0.75)   x TREA",
        "req_tot  = (P1 tot  + P2R)          x TREA",
        "AT1 shortfall = max(0, (req_t1 - req_cet1) - AT1)",
        "T2  shortfall = max(0, (req_tot - req_t1) - Tier 2)",
        "available     = net CET1 - req_cet1 - AT1 shortfall - T2 shortfall",
    ),
    block="buffers",
)
def r03_buffer_stack(ctx: Context) -> CheckResult:
    res = CheckResult("R03")
    b = ctx.basis
    p = ctx.params
    pos = ctx.pos
    assert b is not None

    if "buffers" not in pos.blocks_present:
        res.status = "skipped"
        res.reason = "the 'buffers' block is not declared"
        res.finding(
            "info", "buffer block absent",
            "No 'buffers' block, so the combined buffer requirement and the MDA "
            "distance cannot be computed. The Pillar 1 ratios above stand alone, and "
            "they are not the constraint a treasury manages to.",
        )
        return res

    ccob_param = p.get("capital_conservation_buffer")
    ccob = pos.opt("buffers.ccob_rate", ccob_param.value)
    overridden = pos.has("buffers.ccob_rate")
    ccyb = pos.opt("buffers.ccyb_rate")
    o_sii = pos.opt("buffers.o_sii_rate")
    g_sii = pos.opt("buffers.g_sii_rate")
    syrb = pos.opt("buffers.systemic_risk_rate")
    p2r = pos.opt("buffers.p2r_rate")
    p2g = pos.opt("buffers.p2g_rate")

    # Record the institution-specific marker rows so provenance reports them (R09).
    for key in ("ccyb_rate", "o_sii_rate", "g_sii_rate", "systemic_risk_rate",
                "p2r_rate"):
        p.note(key)
    rule = p.note("sii_combination_rule")
    placement = p.note("p2r_placement")

    sii = max(g_sii, o_sii)
    cbr_rate = ccob + ccyb + sii + syrb

    res.inputs["capital conservation buffer"] = pct(ccob, 3) + (
        "  (override from input)" if overridden else "  (parameter table)"
    )
    res.inputs["countercyclical (input)"] = pct(ccyb, 3)
    res.inputs["O-SII (input)"] = pct(o_sii, 3)
    res.inputs["G-SII (input)"] = pct(g_sii, 3)
    res.inputs["systemic risk (input)"] = pct(syrb, 3)
    res.inputs["P2R (input)"] = pct(p2r, 3)
    res.inputs["TREA (binding basis)"] = f"{amt(b.trea)}  [{b.binding}]"

    res.add("Capital conservation buffer", pct(ccob, 3) + (
        "   (override supplied in input)" if overridden else ""
    ))
    res.add("Countercyclical buffer (institution-specific, from input)", pct(ccyb, 3))
    res.add(
        "max(G-SII, O-SII)  (institution-specific, from input)",
        f"{pct(sii, 3)}   G-SII {pct(g_sii, 3)}, O-SII {pct(o_sii, 3)}",
    )
    res.add("Systemic risk buffer (additive since CRD V, from input)", pct(syrb, 3))
    res.add("= Combined buffer requirement (CBR)", f"{pct(cbr_rate, 3)}   {amt(cbr_rate * b.trea)}")
    if rule is not None:
        res.add("Combination rule applied", rule.legal_basis
                + ("   [UNVERIFIED]" if not rule.verified else ""))

    # Requirement layers.
    if p.jurisdiction == "EU":
        cet1_share = p.value("p2r_cet1_share")
        t1_share = p.value("p2r_tier1_share")
    else:
        cet1_share, t1_share = ONE, ONE
        if p2r != ZERO:
            res.finding(
                "warn", "P2R declared outside the EU",
                f"buffers.p2r_rate = {pct(p2r, 3)} but jurisdiction is "
                f"{p.jurisdiction}, which has no CRD Art. 104a P2R. It is being "
                f"applied in full as a CET1 add-on, which is a convention, not a "
                f"rule. In the US the analogous layer is the stress capital buffer, "
                f"which REPLACES the 2.5% conservation buffer rather than sitting "
                f"below it -- supply it via buffers.ccob_rate instead.",
            )

    p1_cet1 = p.value("p1_cet1_ratio")
    p1_t1 = p.value("p1_tier1_ratio")
    p1_tot = p.value("p1_total_ratio")

    req_cet1_rate = p1_cet1 + p2r * cet1_share
    req_t1_rate = p1_t1 + p2r * t1_share
    req_tot_rate = p1_tot + p2r

    req_cet1 = req_cet1_rate * b.trea
    req_t1 = req_t1_rate * b.trea
    req_tot = req_tot_rate * b.trea

    at1_short = max(ZERO, (req_t1 - req_cet1) - b.at1)
    t2_short = max(ZERO, (req_tot - req_t1) - b.tier2)
    available = b.net_cet1 - req_cet1 - at1_short - t2_short
    cbr_amount = cbr_rate * b.trea
    total_req_rate = req_tot_rate + cbr_rate

    res.add("CET1 requirement (P1 + P2R share)", f"{pct(req_cet1_rate)}   {amt(req_cet1)}")
    res.add("Tier 1 requirement (P1 + P2R share)", f"{pct(req_t1_rate)}   {amt(req_t1)}")
    res.add("Total capital requirement (P1 + P2R)", f"{pct(req_tot_rate)}   {amt(req_tot)}")
    res.add(
        "AT1 needed to fill the Tier 1 layer",
        f"{amt(req_t1 - req_cet1)}   held {amt(b.at1)}   "
        f"shortfall {amt(at1_short)}",
    )
    res.add(
        "Tier 2 needed to fill the total layer",
        f"{amt(req_tot - req_t1)}   held {amt(b.tier2)}   shortfall {amt(t2_short)}",
    )
    res.add(
        "CET1 available to meet the CBR",
        f"{amt(available)}   (net CET1 {amt(b.net_cet1)} - {amt(req_cet1)} "
        f"- {amt(at1_short)} - {amt(t2_short)})",
    )
    res.add(
        "TOTAL REQUIREMENT (P1 + P2R + CBR)",
        f"{pct(total_req_rate)}   {amt(total_req_rate * b.trea)}",
    )
    res.add(
        "P2G (reported, EXCLUDED from the MDA test)",
        f"{pct(p2g, 3)}   {amt(p2g * b.trea)}"
        + (f"   overall CET1 expectation {pct(req_cet1_rate + cbr_rate + p2g)}"
           if p2g != ZERO else ""),
    )
    if placement is not None:
        res.add("P2R / P2G placement rule", placement.legal_basis)

    res.data.update({
        "ccob_rate": f"{ccob:f}", "ccyb_rate": f"{ccyb:f}",
        "sii_rate_applied": f"{sii:f}", "syrb_rate": f"{syrb:f}",
        "cbr_rate": f"{cbr_rate:f}", "cbr_amount": amt(cbr_amount),
        "req_cet1_rate": f"{req_cet1_rate:f}", "req_cet1_amount": amt(req_cet1),
        "req_tier1_amount": amt(req_t1), "req_total_amount": amt(req_tot),
        "at1_shortfall": amt(at1_short), "t2_shortfall": amt(t2_short),
        "cet1_available_for_cbr": amt(available),
        "total_requirement_rate": f"{total_req_rate:f}",
        "total_requirement_amount": amt(total_req_rate * b.trea),
        "p2g_rate": f"{p2g:f}",
    })

    # Stash for R04.
    ctx.results.setdefault("_stack", CheckResult("_stack")).data.update({
        "cbr_rate": cbr_rate, "cbr_amount": cbr_amount, "available": available,
        "req_cet1": req_cet1, "at1_short": at1_short, "t2_short": t2_short,
        "req_cet1_rate": req_cet1_rate, "p2g": p2g,
    })

    if at1_short > ZERO:
        res.finding(
            "warn", "AT1 shortfall is consuming CET1 buffer headroom",
            f"The Tier 1 layer needs {amt(req_t1 - req_cet1)} of AT1 but only "
            f"{amt(b.at1)} is held, so {amt(at1_short)} of CET1 is plugging the gap "
            f"and is NOT available to meet the buffer. That is "
            f"{bps_mag(at1_short / b.trea)} of buffer headroom lost to a shortfall in "
            f"a different instrument class. Issuing AT1 would recover it without "
            f"raising a euro of equity.",
            {"at1_shortfall": amt(at1_short),
             "headroom_cost": bps_mag(at1_short / b.trea)},
        )
    if t2_short > ZERO:
        res.finding(
            "warn", "Tier 2 shortfall is consuming CET1 buffer headroom",
            f"The total capital layer needs {amt(req_tot - req_t1)} of Tier 2 but "
            f"{amt(b.tier2)} is held; {amt(t2_short)} of CET1 is plugging the gap.",
            {"t2_shortfall": amt(t2_short)},
        )
    if available < ZERO:
        res.finding(
            "breach", "own funds requirement is not met before any buffer",
            f"CET1 available to meet the CBR is {amt(available)} -- negative. The "
            f"Pillar 1 plus P2R requirement is not met once AT1 and Tier 2 shortfalls "
            f"are plugged. This is a requirement breach (CRD Art. 104a), not a buffer "
            f"encroachment: supervisory measures, not an MDA calculation.",
            {"available": amt(available)},
        )
    return res


# ------------------------------------------------------------------------------ R04


@check(
    "R04", "B2", "Distance to MDA, and the maximum distributable amount",
    "The distance from the CET1 available for the buffer to the combined buffer "
    "requirement, in basis points and in currency. Distinguishes a requirement BREACH "
    "(below Pillar 1 + P2R), a buffer ENCROACHMENT (inside the CBR but above the "
    "minimum, which triggers an automatic distribution restriction) and COMPLIANT. "
    "Where the buffer is encroached it computes the MDA from the quartile scale and "
    "states the restriction as a percentage of distributable profits.",
    (
        "surplus       = CET1 available for the CBR - CBR amount",
        "distance      = surplus / TREA           (reported in basis points)",
        "coverage      = CET1 available / CBR amount",
        "quartile      = 1 if coverage in [0, 25%), 2 in [25%, 50%),",
        "                3 in [50%, 75%), 4 in [75%, 100%)   [boundary convention]",
        "MDA factor    = 0 / 0.2 / 0.4 / 0.6 by quartile",
        "MDA amount    = MDA factor x distributions.distributable_profits",
        "restriction % = (1 - MDA factor) x 100",
    ),
    block="buffers",
)
def r04_mda(ctx: Context) -> CheckResult:
    res = CheckResult("R04")
    b = ctx.basis
    p = ctx.params
    assert b is not None

    stack = ctx.results.get("_stack")
    if stack is None or "cbr_rate" not in stack.data:
        res.status = "skipped"
        res.reason = "R03 did not produce a buffer stack"
        res.finding(
            "info", "no buffer stack",
            "R03 did not run or produced no stack, so there is no MDA trigger to "
            "measure a distance to.",
        )
        return res

    cbr_rate: Decimal = stack.data["cbr_rate"]
    cbr_amount: Decimal = stack.data["cbr_amount"]
    available: Decimal = stack.data["available"]
    req_cet1_rate: Decimal = stack.data["req_cet1_rate"]

    surplus = available - cbr_amount
    distance = ratio_of(surplus, b.trea)

    res.inputs["CET1 available for the CBR"] = amt(available)
    res.inputs["CBR requirement"] = f"{pct(cbr_rate, 3)}   {amt(cbr_amount)}"
    res.inputs["TREA (binding basis)"] = f"{amt(b.trea)}  [{b.binding}]"

    res.add("CET1 available for the CBR", amt(available))
    res.add("CBR requirement", f"{pct(cbr_rate, 3)}   {amt(cbr_amount)}")
    res.add("Surplus / (shortfall) vs the MDA trigger", amt(surplus))
    res.add("DISTANCE TO MDA", f"{bps(distance)}   ({pct(distance)} of TREA)")

    res.data.update({
        "cet1_available": amt(available),
        "cbr_amount": amt(cbr_amount),
        "surplus": amt(surplus),
        "distance_bps": f"{distance * TEN_K:f}" if distance is not None else "n/a",
    })

    if available < ZERO:
        res.data["status"] = "breach"
        res.add("Status", "BREACH -- Pillar 1 + P2R not met")
        res.finding(
            "breach", "requirement breach, not a buffer matter",
            f"CET1 available for the buffer is {amt(available)}. The requirement below "
            f"the buffer ({pct(req_cet1_rate)} of TREA) is not met. The MDA quartile "
            f"scale does not apply here -- this is a CRD Art. 104 supervisory measures "
            f"situation, and the distribution restriction is total, not scaled.",
            {"available": amt(available)},
        )
        return res

    if surplus >= ZERO:
        res.data["status"] = "compliant"
        res.add("Status", "COMPLIANT -- above the combined buffer requirement")
        res.finding(
            "info", "above the MDA trigger",
            f"CET1 available exceeds the CBR by {amt(surplus)} ({bps(distance)}). No "
            f"automatic distribution restriction applies. This distance, not the "
            f"headline CET1 ratio, is the number a treasury manages to.",
            {"distance": bps(distance), "surplus": amt(surplus)},
        )
        return res

    # -- encroachment: inside the buffer, above the minimum -------------------------
    res.data["status"] = "encroachment"
    coverage = ratio_of(available, cbr_amount)
    boundary = p.note("mda_quartile_boundary")

    if coverage is None:
        res.finding(
            "warn", "CBR is zero but the buffer is reported as encroached",
            "The combined buffer requirement is zero, so there is no quartile scale "
            "to apply.",
        )
        return res

    quarter = Decimal("0.25")
    if coverage < quarter:
        q = 1
    elif coverage < quarter * 2:
        q = 2
    elif coverage < quarter * 3:
        q = 3
    else:
        q = 4
    factor = p.value(f"mda_factor_q{q}")
    restriction = (ONE - factor) * HUNDRED

    q_bounds = [(cbr_amount * quarter * Decimal(i)) for i in range(5)]
    res.add("Status", "ENCROACHMENT -- inside the combined buffer, above the minimum")
    res.add("CBR coverage by available CET1", pct(coverage))
    res.add(
        "Quartile boundaries (amounts)",
        "  |  ".join(f"{i * 25}% = {amt(q_bounds[i])}" for i in range(1, 5)),
    )
    res.add(
        f"Quartile of the CBR met",
        f"{q} of 4   ->  MDA factor {factor:f}"
        + (f"   [boundary convention UNVERIFIED]" if boundary and not boundary.verified
           else ""),
    )
    res.add("RESTRICTION on distributable profits", f"{restriction:.1f}% may NOT be distributed")

    res.inputs["CBR coverage"] = pct(coverage)
    res.inputs["quartile"] = f"{q} of 4"
    res.inputs["MDA factor"] = f"{factor:f}"
    res.data.update({
        "coverage": f"{coverage:f}", "quartile": str(q),
        "mda_factor": f"{factor:f}", "restriction_percent": f"{restriction:.1f}",
    })

    profits = ctx.pos.opt("distributions.distributable_profits", None) if ctx.pos.has(
        "distributions.distributable_profits"
    ) else None
    planned = ctx.pos.opt("distributions.planned_distributions", None) if ctx.pos.has(
        "distributions.planned_distributions"
    ) else None

    if profits is None:
        res.add("Maximum distributable amount", "n/a -- distributable_profits not declared")
        res.finding(
            "encroachment", "buffer encroached -- MDA restriction applies",
            f"CET1 available ({amt(available)}) covers {pct(coverage)} of the CBR "
            f"({amt(cbr_amount)}), a shortfall of {amt(-surplus)} "
            f"({bps(distance)}). That is the {_ordinal(q)} quartile, so the MDA "
            f"factor is {factor:f} and {restriction:.1f}% of distributable profits "
            f"may not be distributed. Declare distributions.distributable_profits to "
            f"get the amount. Note that 'distributions' here includes AT1 coupons and "
            f"variable remuneration, not only dividends -- and a capital conservation "
            f"plan is due within five working days (CRD Art. 142).",
            {"quartile": str(q), "mda_factor": f"{factor:f}",
             "restriction_percent": f"{restriction:.1f}"},
        )
        return res

    mda = factor * profits
    res.inputs["distributable profits"] = amt(profits)
    res.add("Distributable profits", amt(profits))
    res.add("MAXIMUM DISTRIBUTABLE AMOUNT", f"{amt(mda)}   ({factor:f} x {amt(profits)})")
    res.data["distributable_profits"] = amt(profits)
    res.data["mda_amount"] = amt(mda)

    res.finding(
        "encroachment", "buffer encroached -- MDA restriction applies",
        f"CET1 available ({amt(available)}) covers {pct(coverage)} of the CBR "
        f"({amt(cbr_amount)}), a shortfall of {amt(-surplus)} ({bps(distance)}). That "
        f"is the {_ordinal(q)} quartile, so the MDA factor is {factor:f}: at most "
        f"{amt(mda)} of the {amt(profits)} distributable profits may be distributed, "
        f"and {restriction:.1f}% may not. 'Distributions' includes AT1 coupons and "
        f"variable remuneration, not only dividends. A capital conservation plan is "
        f"due within five working days (CRD Art. 142), and the competent authority "
        f"must be notified before anything is distributed.",
        {"quartile": str(q), "mda_factor": f"{factor:f}", "mda_amount": amt(mda),
         "restriction_percent": f"{restriction:.1f}", "shortfall": amt(-surplus)},
    )

    if planned is not None:
        res.add("Planned distributions", amt(planned))
        res.data["planned_distributions"] = amt(planned)
        if planned > mda:
            res.finding(
                "breach", "planned distributions exceed the MDA",
                f"Planned distributions of {amt(planned)} exceed the maximum "
                f"distributable amount of {amt(mda)} by {amt(planned - mda)}. Paying "
                f"the plan would breach CRD Art. 141(1) directly.",
                {"planned": amt(planned), "mda": amt(mda),
                 "excess": amt(planned - mda)},
            )
        else:
            res.add("Plan vs MDA", f"within the MDA by {amt(mda - planned)}")
    return res


def _ordinal(n: int) -> str:
    return {1: "first (lowest)", 2: "second", 3: "third", 4: "fourth (highest)"}[n]


# ------------------------------------------------------------------------------ R05


@check(
    "R05", "", "Leverage ratio, and the US eSLR computed from the surcharge",
    "Tier 1 over the total exposure measure against the minimum from the parameter "
    "table. For a US GSIB holding company or covered IDI on or after the eSLR final "
    "rule's effective date, the requirement is COMPUTED from the method-1 GSIB "
    "surcharge rather than read off a flat constant -- the leverage requirement is now "
    "a downstream dependency of the systemic-score pipeline. The applied formula is "
    "reported in every output.",
    (
        "leverage ratio  = leverage.tier1 / leverage.total_exposure_measure",
        "EU G-SII        : requirement = 3% + 0.50 x g_sii_rate   (CRR 92(1a))",
        "US GSIB holdco  : >= 2026-04-01  requirement = 3% + 0.50 x method-1 surcharge",
        "                   <  2026-04-01  requirement = 3% + 2%   (flat prior buffer)",
        "US covered IDI  : >= 2026-04-01  requirement = 3% + min(1%, 0.50 x surcharge)",
        "                   <  2026-04-01  requirement = 6%   ('well capitalized')",
        "otherwise       : requirement = leverage_ratio_minimum (3%)",
    ),
    block="leverage",
)
def r05_leverage(ctx: Context) -> CheckResult:
    res = CheckResult("R05")
    pos, p = ctx.pos, ctx.params

    if "leverage" not in pos.blocks_present:
        res.status = "skipped"
        res.reason = "the 'leverage' block is not declared"
        res.finding(
            "info", "leverage block absent",
            "No 'leverage' block. The leverage ratio is a parallel, non-risk-based "
            "constraint with its own distribution restriction; a risk-weighted view "
            "alone does not tell you which one binds.",
        )
        return res
    if not pos.has("leverage.tier1", "leverage.total_exposure_measure"):
        res.status = "skipped"
        res.reason = "leverage.tier1 or leverage.total_exposure_measure is missing"
        res.finding("info", "leverage inputs incomplete", res.reason)
        return res

    t1 = pos.v("leverage.tier1")
    tem = pos.v("leverage.total_exposure_measure")
    if tem == ZERO:
        res.status = "refused"
        res.reason = "total_exposure_measure is zero -- refusing to divide by it"
        res.finding("breach", "zero exposure measure", res.reason, fatal=True)
        return res

    ratio = t1 / tem
    is_gsib = pos.flags.get("is_gsib", False)
    is_idi = pos.flags.get("is_idi", False)
    surcharge = pos.opt("buffers.method1_gsib_surcharge")

    minimum = p.value("leverage_ratio_minimum")
    requirement = minimum
    formula = "leverage_ratio_minimum (3%)"
    detail = ""

    if p.jurisdiction == "US" and (is_gsib or is_idi):
        p.note("method1_gsib_surcharge")
        pca = p.note("us_eslr_pca_status")
        eslr_live = pca is not None  # its row starts on the eSLR effective date
        if is_idi:
            if eslr_live:
                base = p.value("us_idi_leverage_base")
                cap = p.value("us_idi_leverage_addon_cap")
                fac = p.value("us_idi_leverage_addon_factor")
                addon = min(cap, fac * surcharge)
                requirement = base + addon
                formula = (
                    f"3% + min(1%, 50% x method-1 surcharge) "
                    f"= {pct(base, 1)} + min({pct(cap, 1)}, "
                    f"{fac:f} x {pct(surcharge, 3)} = {pct(fac * surcharge, 3)}) "
                    f"= {pct(base, 1)} + {pct(addon, 3)}"
                )
                detail = (
                    "eSLR final rule (effective 2026-04-01). The 1% cap "
                    + ("BINDS" if fac * surcharge >= cap else "does not bind")
                    + ". Note: the eSLR was removed from the 'well capitalized' PCA "
                      "definition; this tool reports the requirement level only and "
                      "makes no PCA determination."
                )
            else:
                requirement = p.value("us_idi_well_capitalized_leverage")
                formula = "flat 6% 'well capitalized' SLR (prior regime)"
                detail = "Prior regime: before the eSLR final rule's effective date."
        else:  # GSIB holding company
            if eslr_live:
                fac = p.value("us_gsib_holdco_leverage_buffer_factor")
                buf = fac * surcharge
                requirement = minimum + buf
                formula = (
                    f"3% + 50% x method-1 surcharge = {pct(minimum, 1)} + "
                    f"{fac:f} x {pct(surcharge, 3)} = {pct(minimum, 1)} + {pct(buf, 3)}"
                )
                detail = (
                    "eSLR final rule (effective 2026-04-01). The holdco buffer is "
                    "uncapped and moves with the systemic score -- a systemic-indicator "
                    "restatement now moves this leverage requirement."
                )
            else:
                buf = p.value("us_gsib_holdco_leverage_buffer")
                requirement = minimum + buf
                formula = f"3% + flat {pct(buf, 1)} eSLR buffer (prior regime)"
                detail = "Prior regime: before the eSLR final rule's effective date."
        if surcharge == ZERO and eslr_live:
            res.finding(
                "warn", "method-1 GSIB surcharge is zero for a US GSIB/IDI",
                "buffers.method1_gsib_surcharge is zero or absent, so the computed "
                "eSLR requirement collapses to the 3% base. Under the final rule the "
                "requirement is a FUNCTION of the surcharge -- supply it, or the "
                "number below understates the standard.",
            )
    elif p.jurisdiction == "EU" and pos.opt("buffers.g_sii_rate") > ZERO:
        fac = p.value("eu_gsii_leverage_buffer_factor")
        g = pos.opt("buffers.g_sii_rate")
        requirement = minimum + fac * g
        formula = (
            f"3% + 50% x G-SII buffer rate = {pct(minimum, 1)} + {fac:f} x "
            f"{pct(g, 3)} = {pct(minimum, 1)} + {pct(fac * g, 3)}"
        )
        detail = (
            "EU G-SII leverage ratio buffer (CRR Art. 92(1a)) with its own "
            "distribution restriction (L-MDA). The L-MDA test itself is not "
            "implemented here."
        )

    res.inputs["Tier 1 (leverage)"] = amt(t1)
    res.inputs["total exposure measure"] = amt(tem)
    res.inputs["method-1 GSIB surcharge"] = pct(surcharge, 3)
    res.inputs["is_gsib / is_idi"] = f"{is_gsib} / {is_idi}"

    res.add("Leverage ratio", f"{pct(ratio)}   ({amt(t1)} / {amt(tem)})")
    res.add("APPLIED FORMULA", formula)
    res.add("Requirement", f"{pct(requirement)}   {amt(requirement * tem)}")
    if detail:
        res.add("Basis", detail)
    res.data.update({
        "leverage_ratio": f"{ratio:f}", "requirement": f"{requirement:f}",
        "applied_formula": formula, "basis": detail,
        "surplus": amt(t1 - requirement * tem),
    })

    if ratio < requirement:
        res.finding(
            "breach", "leverage ratio is below the applicable requirement",
            f"Leverage ratio {pct(ratio)} < {pct(requirement)}. Shortfall of Tier 1: "
            f"{amt(requirement * tem - t1)}. Applied formula: {formula}. The leverage "
            f"constraint is parallel to the risk-weighted one -- being comfortable on "
            f"RWA says nothing about this.",
            {"ratio": pct(ratio), "requirement": pct(requirement),
             "shortfall": amt(requirement * tem - t1), "formula": formula},
        )
    else:
        res.add("Surplus", amt(t1 - requirement * tem))
    return res


# ------------------------------------------------------------------------ R06 / R07


def _liquidity_ratio(
    ctx: Context, cid: str, num_key: str, den_key: str, param_key: str,
    name: str, note: str,
) -> CheckResult:
    res = CheckResult(cid)
    pos, p = ctx.pos, ctx.params

    if "liquidity" not in pos.blocks_present:
        res.status = "skipped"
        res.reason = "the 'liquidity' block is not declared"
        res.finding("info", "liquidity block absent",
                    f"No 'liquidity' block, so {name} is not computed.")
        return res
    if not pos.has(num_key, den_key):
        res.status = "skipped"
        res.reason = f"{num_key} or {den_key} is missing"
        res.finding("info", f"{name} inputs incomplete", res.reason)
        return res

    num, den = pos.v(num_key), pos.v(den_key)
    if den == ZERO:
        res.status = "refused"
        res.reason = f"{den_key} is zero -- refusing to divide by it"
        res.finding("breach", f"{name} denominator is zero", res.reason, fatal=True)
        return res

    ratio = num / den
    minimum = p.value(param_key)
    param = p.get(param_key)

    res.inputs[num_key] = amt(num)
    res.inputs[den_key] = amt(den)
    res.add(name, f"{pct(ratio)}   ({amt(num)} / {amt(den)})")
    res.add("Minimum", f"{pct(minimum, 1)}   [{param.window()}]")
    res.add("Note", note)
    res.data.update({"ratio": f"{ratio:f}", "minimum": f"{minimum:f}",
                     "numerator": amt(num), "denominator": amt(den)})

    if ratio < minimum:
        shortfall = minimum * den - num
        res.data["shortfall"] = amt(shortfall)
        res.finding(
            "breach", f"{name} is below the {pct(minimum, 0)} minimum",
            f"{name} {pct(ratio)} < {pct(minimum, 0)}. Shortfall {amt(shortfall)} "
            f"{pos.currency}. A ratio below the minimum requires immediate "
            f"notification of the competent authority and a plan for timely "
            f"restoration.",
            {"ratio": pct(ratio), "shortfall": amt(shortfall),
             "currency": pos.currency},
        )
    else:
        res.add("Surplus", f"{amt(num - minimum * den)} {pos.currency}")
        res.data["surplus"] = amt(num - minimum * den)
    return res


@check(
    "R06", "", "Liquidity coverage ratio",
    "HQLA over net 30-day outflows against the 100% minimum, with the shortfall in "
    "currency units below 100%. Consumes ALREADY-CLASSIFIED inputs: no outflow or "
    "inflow rates, no HQLA haircuts and no level-2 caps are embedded in this tool.",
    (
        "LCR       = liquidity.hqla / liquidity.net_outflows_30d",
        "shortfall = (1.00 x net_outflows_30d) - hqla   when LCR < 100%",
    ),
    block="liquidity",
)
def r06_lcr(ctx: Context) -> CheckResult:
    return _liquidity_ratio(
        ctx, "R06", "liquidity.hqla", "liquidity.net_outflows_30d", "lcr_minimum",
        "LCR",
        "Declared HQLA and net outflows are used as given. Haircuts, the level-2 "
        "caps and the 75% inflow cap belong to the classification upstream and are "
        "deliberately not embedded here.",
    )


@check(
    "R07", "", "Net stable funding ratio",
    "Available stable funding over required stable funding against the 100% minimum, "
    "with the shortfall in currency units below 100%. Consumes ALREADY-CLASSIFIED "
    "inputs: no ASF or RSF factors are embedded in this tool.",
    (
        "NSFR      = liquidity.available_stable_funding /",
        "            liquidity.required_stable_funding",
        "shortfall = (1.00 x required_stable_funding) - available_stable_funding",
    ),
    block="liquidity",
)
def r07_nsfr(ctx: Context) -> CheckResult:
    return _liquidity_ratio(
        ctx, "R07", "liquidity.available_stable_funding",
        "liquidity.required_stable_funding", "nsfr_minimum", "NSFR",
        "Declared ASF and RSF are used as given. The ASF and RSF factor tables belong "
        "to the classification upstream and are deliberately not embedded here.",
    )


# ------------------------------------------------------------------------------ R09


@check(
    "R09", "B2", "Parameter provenance",
    "Reports every parameter actually applied in this run with its value, effective "
    "window, legal basis and verification status, and warns when any applied "
    "parameter is marked unverified. A ratio is only as good as the parameter it was "
    "measured against, and a parameter nobody can date is not reference data.",
    (
        "for each parameter resolved during this run:",
        "  report key, jurisdiction, value, effective_from .. effective_to,",
        "         legal basis, source, verified flag",
        "warn once per applied parameter where verified is false",
    ),
)
def r09_provenance(ctx: Context) -> CheckResult:
    res = CheckResult("R09")
    p = ctx.params

    res.add("Parameter set identifier", p.identifier())
    res.add("As-of date", p.as_of.isoformat())
    res.add("Jurisdiction", p.jurisdiction)
    res.add("Parameters applied", str(len(p.applied)))

    rows = []
    for name in sorted(p.applied):
        param = p.applied[name]
        rows.append({
            "key": param.key, "jurisdiction": param.jurisdiction,
            "value": None if param.value is None else f"{param.value:f}",
            "unit": param.unit,
            "effective_from": param.effective_from.isoformat(),
            "effective_to": (
                param.effective_to.isoformat() if param.effective_to else None
            ),
            "legal_basis": param.legal_basis, "source": param.source,
            "verified": param.verified, "note": param.note,
        })
        res.add(
            f"  {param.key} [{param.jurisdiction}]",
            f"{param.shown():<14} {param.window():<26} "
            f"{'verified' if param.verified else 'UNVERIFIED':<10} {param.legal_basis}",
        )
    res.data["parameters"] = rows
    res.data["parameter_set"] = p.identifier()

    if p.unavailable:
        for key, reason in sorted(p.unavailable.items()):
            res.finding(
                "warn", "parameter could not be resolved",
                f"{key}: {reason} The dependent computation was skipped, not guessed.",
                {"parameter": key},
            )

    unverified = p.unverified_applied()
    if unverified:
        res.finding(
            "warn", "unverified parameters were applied",
            f"{len(unverified)} of {len(p.applied)} applied parameters are marked "
            f"UNVERIFIED -- not confirmed against primary legal text: "
            + "; ".join(f"{u.key}[{u.jurisdiction}] ({u.legal_basis})"
                        for u in unverified)
            + ". Every figure that depends on them inherits that status. Confirm them "
              "against the source before any number here is used in a submission, a "
              "limit decision or a distribution decision.",
            {"unverified_count": str(len(unverified)),
             "keys": ", ".join(sorted(u.key for u in unverified))},
        )
    else:
        res.finding(
            "info", "all applied parameters are marked verified",
            "Every parameter applied in this run carries verified: true. That is a "
            "claim recorded in the table, with a stated source -- re-confirm it on "
            "the schedule your parameter owner has agreed, not on the strength of "
            "this line.",
        )
    return res


# ------------------------------------------------------------------------------ R10


@check(
    "R10", "B18", "Run manifest (reproducibility)",
    "Emits the input file hash, the parameter-set identifier, the tool version and "
    "the as-of date, so a past run can be reproduced and compared. A reported figure "
    "that cannot be re-derived on demand is an assertion, not a control.",
    (
        "input_sha256    = sha256(input file bytes, UTF-8)",
        "parameter_set   = <jurisdiction>-<as_of>-<sha256 of resolved rows>[:12]",
        "tool_version    = ratio_check __version__",
        "as_of           = --as-of, defaulting to the file's reporting_date",
    ),
)
def r10_manifest(ctx: Context) -> CheckResult:
    res = CheckResult("R10")
    pos, p = ctx.pos, ctx.params
    manifest = {
        "tool": "ratio_check.py",
        "tool_version": __version__,
        "input_file": pos.path.name,
        "input_sha256": pos.sha256,
        "entity": pos.entity,
        "reporting_date": pos.reporting_date.isoformat(),
        "currency": pos.currency,
        "jurisdiction": pos.jurisdiction,
        "as_of": p.as_of.isoformat(),
        "parameter_set": p.identifier(),
        "parameters_applied": len(p.applied),
        "parameters_unverified": len(p.unverified_applied()),
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    res.data["manifest"] = manifest
    for key in (
        "tool_version", "input_file", "input_sha256", "entity", "reporting_date",
        "currency", "jurisdiction", "as_of", "parameter_set",
    ):
        res.add(key, str(manifest[key]))
    res.finding(
        "info", "run manifest emitted",
        f"Re-run with --as-of {p.as_of.isoformat()} against an input file whose "
        f"sha256 is {pos.sha256[:16]}... and this tool at version {__version__} to "
        f"reproduce every figure above. If the parameter set identifier "
        f"({p.identifier()}) differs on a re-run, a parameter row changed -- that is "
        f"the thing to explain before the numbers are.",
    )
    return res


# ======================================================================================
# 7. Runner
# ======================================================================================


@dataclass
class Report:
    pos: Position
    params: ParameterSet
    results: list[CheckResult]
    fail_on: str
    refused: dict[str, str]

    def findings(self) -> list[Finding]:
        return [f for r in self.results for f in r.findings]

    def fatal(self) -> list[Finding]:
        return [f for f in self.findings() if f.fatal]

    def at_or_above(self) -> list[Finding]:
        floor = SEVERITY_ORDER[self.fail_on]
        return [f for f in self.findings() if SEVERITY_ORDER[f.severity] >= floor]

    def exit_code(self) -> int:
        if self.fatal():
            return 2
        return 1 if self.at_or_above() else 0


def run(pos: Position, params: ParameterSet, selected: list[Check],
        fail_on: str) -> Report:
    ctx = Context(pos=pos, params=params)

    # R08 is the admission gate. It always runs, first, and cannot be skipped.
    gate_check = check_by_id("R08")
    assert gate_check is not None
    try:
        ctx.basis = build_basis(pos, params)
    except InputError as exc:
        gate = CheckResult("R08")
        gate.finding("breach", "required input missing", str(exc), fatal=True)
        return Report(pos, params, [gate], fail_on, {"*": str(exc)})

    gate = gate_check.fn(ctx)
    ctx.results["R08"] = gate
    results = [gate]

    fatal = any(f.fatal for f in gate.findings)

    for chk in selected:
        if chk.id == "R08":
            continue
        if fatal and chk.id in ctx.refusals:
            res = CheckResult(chk.id, status="refused", reason=ctx.refusals[chk.id])
            res.add("REFUSED", ctx.refusals[chk.id])
            results.append(res)
            ctx.results[chk.id] = res
            continue
        # Refusal is targeted, not blanket. A capital-sum defect makes every capital
        # ratio undefined; it does not make the LCR undefined. Refusing checks whose
        # inputs are sound would hide findings a reviewer needs, and would train the
        # reader to treat "REFUSED" as noise -- which is how a real refusal gets
        # ignored. The run still exits 2: the file is not fit to report from.
        res = chk.fn(ctx)
        results.append(res)
        ctx.results[chk.id] = res
        if any(f.fatal for f in res.findings):
            fatal = True

    results.sort(key=lambda r: r.check_id)
    return Report(pos, params, results, fail_on, dict(ctx.refusals))


# ======================================================================================
# 8. Rendering
# ======================================================================================

RULE = "=" * 86
THIN = "-" * 86


def render_human(report: Report) -> str:
    pos, p = report.pos, report.params
    out: list[str] = []
    out.append(RULE)
    out.append(f"ratio_check {__version__} -- prudential ratio recomputation")
    out.append(RULE)
    out.append(f"Entity            {pos.entity}")
    out.append(f"Reporting date    {pos.reporting_date.isoformat()}    "
               f"Currency  {pos.currency}    Jurisdiction  {pos.jurisdiction}")
    out.append(f"As-of (params)    {p.as_of.isoformat()}"
               + ("    (= reporting date)" if p.as_of == pos.reporting_date
                  else "    (OVERRIDDEN via --as-of)"))
    out.append(f"PARAMETER SET     {p.identifier()}    "
               f"{len(p.applied)} applied, "
               f"{len(p.unverified_applied())} unverified")
    out.append(f"Input sha256      {pos.sha256}")
    out.append("")

    for res in report.results:
        chk = check_by_id(res.check_id)
        title = chk.title if chk else res.check_id
        inv = f" ({chk.invariant})" if chk and chk.invariant else ""
        marker = {
            "ok": "  ", "finding": "! ", "skipped": "- ", "refused": "X ",
        }[res.status]
        out.append(THIN)
        out.append(f"{marker}{res.check_id}{inv}  {title}")
        out.append(THIN)
        if res.status == "refused":
            out.append(f"    REFUSED: {res.reason}")
            out.append("    No value is reported. The tool will not return a figure "
                       "whose inputs")
            out.append("    do not reconcile.")
            out.append("")
            continue
        for label, value in res.lines:
            out.append(f"    {label:<46} {value}")
        for f in res.findings:
            out.append("")
            out.append(f"    [{SEVERITY_LABEL[f.severity]}] {f.title}")
            for line in _wrap(f.detail, 78):
                out.append(f"      {line}")
        out.append("")

    out.append(RULE)
    counts = {s: 0 for s in SEVERITY_ORDER}
    for f in report.findings():
        counts[f.severity] += 1
    out.append(
        "SUMMARY   "
        + "   ".join(f"{SEVERITY_LABEL[s]} {counts[s]}"
                     for s in ("breach", "encroachment", "warn", "info"))
    )
    out.append(f"          fail-on = {report.fail_on}; "
               f"{len(report.at_or_above())} finding(s) at or above it")
    if report.fatal():
        out.append("")
        out.append("REFUSAL   The declared inputs are internally inconsistent. "
                   "Dependent ratios")
        out.append("          were NOT computed. Exit code 2.")
        for f in report.fatal():
            out.append(f"          - {f.check_id}: {f.title}")
    out.append(f"EXIT      {report.exit_code()}")
    out.append(RULE)
    return "\n".join(out)


def render_json(report: Report) -> str:
    manifest_res = next(
        (r for r in report.results if r.check_id == "R10"), None
    )
    manifest = manifest_res.data.get("manifest") if manifest_res else {
        "tool": "ratio_check.py",
        "tool_version": __version__,
        "input_file": report.pos.path.name,
        "input_sha256": report.pos.sha256,
        "as_of": report.params.as_of.isoformat(),
        "parameter_set": report.params.identifier(),
    }
    doc = {
        "tool": "ratio_check.py",
        "tool_version": __version__,
        "manifest": manifest,
        "entity": report.pos.entity,
        "reporting_date": report.pos.reporting_date.isoformat(),
        "currency": report.pos.currency,
        "jurisdiction": report.pos.jurisdiction,
        "as_of": report.params.as_of.isoformat(),
        "parameter_set": report.params.identifier(),
        "parameters_applied": [
            {
                "key": prm.key, "jurisdiction": prm.jurisdiction,
                "value": None if prm.value is None else f"{prm.value:f}",
                "unit": prm.unit,
                "effective_from": prm.effective_from.isoformat(),
                "effective_to": (
                    prm.effective_to.isoformat() if prm.effective_to else None
                ),
                "legal_basis": prm.legal_basis, "source": prm.source,
                "verified": prm.verified, "note": prm.note,
            }
            for _, prm in sorted(report.params.applied.items())
        ],
        "parameters_unresolved": report.params.unavailable,
        "checks": [
            {
                "id": r.check_id,
                "status": r.status,
                "reason": r.reason,
                "values": r.data,
                "findings": [f.as_dict() for f in r.findings],
            }
            for r in report.results
        ],
        "findings": [f.as_dict() for f in report.findings()],
        "summary": {
            s: sum(1 for f in report.findings() if f.severity == s)
            for s in SEVERITY_ORDER
        },
        "fail_on": report.fail_on,
        "refused": report.refused,
        "exit_code": report.exit_code(),
    }
    return json.dumps(doc, indent=2, sort_keys=False, default=str)


def render_list_checks() -> str:
    out = [RULE, f"ratio_check {__version__} -- checks", RULE, ""]
    for chk in sorted(CHECKS, key=lambda c: c.id):
        inv = f"  [{chk.invariant}]" if chk.invariant else ""
        blk = f"  needs block: {chk.block}" if chk.block else ""
        out.append(f"{chk.id}{inv}  {chk.title}{blk}")
        for line in _wrap(chk.description, 80):
            out.append(f"    {line}")
        out.append("    formula:")
        for line in chk.formula:
            out.append(f"      {line}")
        out.append("")
    out.append(RULE)
    out.append("INPUT SCHEMA")
    out.append(RULE)
    out.append(_SCHEMA_TEXT)
    out.append(RULE)
    out.append("SEVERITIES   breach > encroachment > warn > info")
    out.append("             --fail-on selects the threshold; default 'encroachment'")
    out.append("EXIT CODES   0 nothing at or above the threshold")
    out.append("             1 findings at or above the threshold")
    out.append("             2 unparseable input, internally inconsistent input, or a")
    out.append("               bad invocation. R08 always runs and cannot be skipped.")
    out.append(RULE)
    return "\n".join(out)


def render_list_parameters(as_of: date | None, jurisdiction: str | None) -> str:
    out = [RULE, f"ratio_check {__version__} -- prudential parameter table (B2)", RULE]
    out.append(
        "Every regulatory parameter is date-versioned reference data. The tool "
        "selects by\n--as-of and --jurisdiction and reports the set it applied in "
        "every output. Rows with\nno value are either institution-specific (taken "
        "from the input file) or could not be\nestablished -- neither is guessed."
    )
    out.append("")
    out.append(
        "NOT IN THIS TABLE, DELIBERATELY: LCR outflow/inflow rates, HQLA haircuts and\n"
        "level-2 caps, NSFR RSF/ASF factors. This tool consumes already-classified\n"
        "liquidity inputs. Embedding an unverified factor table would look\n"
        "authoritative and be wrong for some date or some jurisdiction."
    )
    out.append("")
    if as_of or jurisdiction:
        out.append(
            f"FILTER: as-of {as_of.isoformat() if as_of else 'any'}, "
            f"jurisdiction {jurisdiction or 'any'}"
        )
        out.append("")

    header = (
        f"{'parameter':<38} {'jur':<4} {'value':<12} "
        f"{'effective window':<26} {'ver':<4}"
    )
    out.append(header)
    out.append(THIN)
    rows = sorted(
        PARAMETERS,
        key=lambda p: (p.key, p.jurisdiction, p.effective_from),
    )
    last_key = ""
    for prm in rows:
        if jurisdiction and prm.jurisdiction not in (jurisdiction, "ALL"):
            continue
        if as_of and not prm.covers(as_of):
            continue
        if prm.key != last_key:
            if last_key:
                out.append("")
            last_key = prm.key
        out.append(
            f"{prm.key:<38} {prm.jurisdiction:<4} {prm.shown():<12} "
            f"{prm.window():<26} {'yes' if prm.verified else 'NO':<4}"
        )
        out.append(f"{'':<38} basis: {prm.legal_basis}")
        out.append(f"{'':<38} source: {prm.source}")
        if prm.note:
            for line in _wrap(prm.note, 62):
                out.append(f"{'':<38} {line}")
    out.append("")
    out.append(THIN)
    total = len(PARAMETERS)
    unver = sum(1 for p in PARAMETERS if not p.verified)
    out.append(f"{total} rows, {unver} marked UNVERIFIED (not confirmed against "
               f"primary legal text).")
    out.append("A run reports only the rows it actually applied -- see R09.")
    out.append(RULE)
    return "\n".join(out)


def render_explain(cid: str, report: Report | None) -> str:
    chk = check_by_id(cid)
    if chk is None:  # pragma: no cover - main() rejects an unknown id with exit 2
        raise InputError(f"--explain: unknown check id {cid!r}. Try --list-checks.")
    out = [RULE, f"{chk.id}"
           + (f"  ({chk.invariant})" if chk.invariant else "")
           + f"  {chk.title}", RULE, ""]
    for line in _wrap(chk.description, 82):
        out.append(line)
    out.append("")
    out.append("FORMULA")
    for line in chk.formula:
        out.append(f"  {line}")
    out.append("")
    if report is None:
        out.append("INPUTS USED")
        out.append("  (no position file given -- pass one to see the inputs this "
                   "check consumed)")
        out.append(RULE)
        return "\n".join(out)

    res = next((r for r in report.results if r.check_id == chk.id), None)
    out.append(f"INPUTS USED  (last computation: {report.pos.path.name}, "
               f"as-of {report.params.as_of.isoformat()})")
    if res is None:
        out.append("  (check was not selected in that run)")
    elif res.status == "refused":
        out.append(f"  REFUSED: {res.reason}")
        out.append("  No inputs were consumed; the tool declined to compute.")
    elif res.status == "skipped":
        out.append(f"  SKIPPED: {res.reason}")
    else:
        if not res.inputs:
            out.append("  (this check consumes no position inputs)")
        for label, value in res.inputs.items():
            out.append(f"  {label:<42} {value}")
        out.append("")
        out.append("RESULT")
        for label, value in res.lines:
            out.append(f"  {label:<42} {value}")
        for f in res.findings:
            out.append("")
            out.append(f"  [{SEVERITY_LABEL[f.severity]}] {f.title}")
    out.append("")
    out.append(f"PARAMETER SET  {report.params.identifier()}")
    out.append(RULE)
    return "\n".join(out)


def _wrap(text: str, width: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > width:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}" if cur else w
    if cur:
        lines.append(cur)
    return lines or [""]


_SCHEMA_TEXT = """  A JSON object. Monetary amounts as STRINGS, to preserve exactness (a JSON
  number literal is accepted and parsed as Decimal, but earns a warning).

  entity           string, required
  reporting_date   "YYYY-MM-DD", required. Also the default --as-of.
  currency         ISO 4217 code, required
  jurisdiction     "eu" | "uk" | "us", required

  capital          REQUIRED block
    cet1                  CET1 before deductions
    at1, tier2            AT1 and Tier 2
    deductions            CET1 deductions (Art. 36 etc.); subtracted from cet1
    tier1_total           optional; if present, checked against the components (R08)
    total_capital         optional; if present, checked against the components (R08)

  rwa              REQUIRED block
    credit_sa, credit_irb, market, operational, cva
                          components; checked to sum to total_internal (R08)
    total_internal        U-TREA, the internal-model total
    total_standardised    S-TREA, the all-standardised total. Required for R02.

  buffers          optional; without it R03 and R04 are skipped
    ccyb_rate, o_sii_rate, g_sii_rate, systemic_risk_rate
                          INSTITUTION-SPECIFIC rates as decimals (0.0083 = 0.83%).
                          These are NOT in the parameter table -- they are set for
                          your institution by your authority.
    p2r_rate              total Pillar 2 requirement, as a decimal
    p2g_rate              Pillar 2 guidance; reported, NEVER in the MDA test
    method1_gsib_surcharge   US eSLR input, as a decimal
    ccob_rate             optional override of the conservation buffer; use it to
                          supply a US stress capital buffer

  leverage         optional; without it R05 is skipped
    tier1, total_exposure_measure, is_gsib (bool), is_idi (bool)

  liquidity        optional; without it R06 and R07 are skipped
    hqla, net_outflows_30d                    -> LCR
    available_stable_funding, required_stable_funding -> NSFR
    ALREADY CLASSIFIED. No outflow rates, haircuts, caps or ASF/RSF factors are
    applied by this tool.

  distributions    optional; without it R04 reports the restriction % but no amount
    planned_distributions, distributable_profits

  Missing optional blocks skip their checks with an `info` notice. Unknown keys are
  reported as `info` and ignored."""


# ======================================================================================
# 9. CLI
# ======================================================================================


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="ratio_check.py",
        description=(
            "Recompute prudential ratios from a declared position file, resolving "
            "every rate and threshold from a date-indexed parameter table."
        ),
        epilog=(
            "Exit codes: 0 = nothing at or above --fail-on; 1 = findings at or above "
            "it; 2 = unparseable or internally inconsistent input. R08 (consistency) "
            "always runs and cannot be skipped."
        ),
    )
    p.add_argument("file", nargs="?", help="position file (JSON)")
    p.add_argument("--json", action="store_true", dest="as_json",
                   help="machine-readable output")
    p.add_argument("--as-of", metavar="YYYY-MM-DD",
                   help="parameter reference date; defaults to the file's "
                        "reporting_date")
    p.add_argument("--jurisdiction", choices=sorted(JURISDICTIONS),
                   help="override the file's jurisdiction for parameter selection")
    p.add_argument("--fail-on", choices=["breach", "encroachment", "warn"],
                   default="encroachment",
                   help="severity threshold for exit code 1 (default: encroachment)")
    p.add_argument("--list-checks", action="store_true",
                   help="print the check registry and the input schema, then exit")
    p.add_argument("--list-parameters", action="store_true",
                   help="print the dated parameter table, then exit")
    p.add_argument("--only", metavar="ID,...", help="run only these checks")
    p.add_argument("--skip", metavar="ID,...", help="skip these checks (not R08)")
    p.add_argument("--explain", metavar="ID",
                   help="print the formula and the inputs used for one check")
    p.add_argument("--version", action="version",
                   version=f"ratio_check.py {__version__}")
    return p


def select_checks(only: str | None, skip: str | None) -> list[Check]:
    ids = {c.id for c in CHECKS}
    chosen = set(ids)
    if only:
        want = {s.strip().upper() for s in only.split(",") if s.strip()}
        unknown = want - ids
        if unknown:
            raise InputError(f"--only: unknown check id(s) {', '.join(sorted(unknown))}")
        chosen = want
    if skip:
        drop = {s.strip().upper() for s in skip.split(",") if s.strip()}
        unknown = drop - ids
        if unknown:
            raise InputError(f"--skip: unknown check id(s) {', '.join(sorted(unknown))}")
        if "R08" in drop:
            raise InputError(
                "--skip R08: the consistency gate cannot be skipped. It is what "
                "stops this tool returning a plausible wrong number."
            )
        chosen -= drop
    chosen.add("R08")
    return [c for c in sorted(CHECKS, key=lambda c: c.id) if c.id in chosen]


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    as_of: date | None = None
    if args.as_of:
        try:
            as_of = date.fromisoformat(args.as_of)
        except ValueError:
            print(f"--as-of {args.as_of!r} is not YYYY-MM-DD", file=sys.stderr)
            return 2

    if args.explain and check_by_id(args.explain) is None:
        print(
            f"ratio_check: --explain: unknown check id {args.explain!r}. "
            "Try --list-checks.",
            file=sys.stderr,
        )
        return 2

    # --- no-input modes ------------------------------------------------------------
    if args.list_checks:
        print(render_list_checks())
        return 0
    if args.list_parameters:
        juris = JURISDICTIONS.get(args.jurisdiction or "", None)
        print(render_list_parameters(as_of, juris))
        return 0
    if args.explain and not args.file:
        print(render_explain(args.explain, None))
        return 0

    if not args.file:
        parser.print_usage(sys.stderr)
        print(
            "\nA position file is required, or use --list-checks / --list-parameters.",
            file=sys.stderr,
        )
        return 2

    try:
        selected = select_checks(args.only, args.skip)
        pos = load_position(Path(args.file))
    except InputError as exc:
        print(f"ratio_check: {exc}", file=sys.stderr)
        if args.as_json:
            print(json.dumps({
                "tool": "ratio_check.py", "tool_version": __version__,
                "error": str(exc), "exit_code": 2,
            }, indent=2))
        return 2

    jurisdiction = JURISDICTIONS.get(args.jurisdiction or "", pos.jurisdiction)
    params = ParameterSet(as_of=as_of or pos.reporting_date, jurisdiction=jurisdiction)

    report = run(pos, params, selected, args.fail_on)

    if args.explain:
        print(render_explain(args.explain, report))
        return 0
    print(render_json(report) if args.as_json else render_human(report))
    return report.exit_code()


if __name__ == "__main__":
    sys.exit(main())
