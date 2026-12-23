# Financial crime, model governance and risk metrics

The oversight half of `risk-fraud-credit.md`: who you may do business with, what you must detect and
report, how a risk model is governed, and what the risk function reports. Section numbering continues
that file (sections 10 to 15), and its sections 1 to 9 - the risk taxonomy, fraud detection, limits
and credit risk - are assumed throughout; the review questions for both files are at the end of it.
A bare section reference resolves to whichever of the two files holds that number.

Everything here is a governance surface with engineering underneath, not the reverse: a threshold is a
control, a log line is evidence, and the filing decision belongs to the compliance owner.

## 10. KYC and KYB

### 10.1 What identity verification actually does

| Method                                                                                                        | Proves                                                                        | Fails against                                                                                   |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Document capture + liveness                                                                                   | The document is genuine, unaltered, and presented by the live person depicted | High-quality forgeries, injection attacks against the camera pipeline, deepfake liveness bypass |
| Database / bureau check                                                                                       | The identity exists and is consistent with authoritative records              | Synthetic identities cultivated to be consistent; thin files                                    |
| Bank account verification (micro-deposit, or account-name check via open banking — `banking-open-finance.md`) | Control of a bank account in a matching name                                  | Mule accounts, which are genuine accounts controlled by the wrong person                        |
| Knowledge-based authentication                                                                                | Little, in the era of breach corpora                                          | Effectively everything; avoid as a sole factor                                                  |
| Electronic ID / national scheme (eIDAS-notified eID, BankID, Aadhaar-style)                                   | Strong identity assurance where available                                     | Geographic coverage                                                                             |

Combine: document plus liveness plus a database corroboration plus device and behavioural signals.
The verification result carries an **assurance level**, and downstream products should be gated on
that level rather than on a boolean `kyc_passed`.

### 10.2 KYB and ultimate beneficial ownership

Business onboarding is a graph problem: the entity, its registry record, its directors and officers,
its owners, and the owners of its owners, until you reach natural persons.

- **UBO thresholds are set by regulation.** EU AML rules use ownership of more than 25 % (direct or
  indirect) as the indicator, with a control test as an alternative; the US CDD Rule for covered
  financial institutions uses a 25 % equity prong plus a single control-person prong. The separate
  Corporate Transparency Act beneficial-ownership reporting regime has been materially narrowed by
  rulemaking and litigation since 2024 — **verify its current scope with counsel rather than
  encoding last year's understanding**.
- Model ownership as a weighted graph and compute effective ownership through chains, including
  circular structures. A 30 % holder of a 60 % holder is an 18 % indirect owner — below threshold
  alone, above it when combined with a direct 10 % stake.
- Store the evidence per link (registry extract, share register, attestation) with its retrieval
  date. "We checked" is not evidence; the document and its timestamp are (M14).
- Nominees, trusts, bearer instruments and opaque jurisdictions are exactly the structures that need
  a human. Build for a compliance analyst to intervene, not for full automation.

### 10.3 Risk-based CDD and EDD

Customer due diligence is risk-based by design: standard CDD for most, simplified where permitted,
enhanced where risk is higher. Typical EDD triggers (the actual list is set by the firm's
risk assessment, approved by the MLRO):

| Trigger                                                            | Typical EDD response                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Politically exposed person, family member or close associate       | Senior management approval to onboard, source-of-wealth evidence, enhanced ongoing monitoring |
| High-risk third country / jurisdiction on the applicable list      | Additional identity and source-of-funds evidence                                              |
| Complex or opaque ownership structure                              | Full UBO chain evidence, rationale for the structure                                          |
| Cash-intensive or high-risk sector                                 | Expected-activity profile and tighter monitoring thresholds                                   |
| Correspondent banking / payment-service intermediary relationships | Respondent due diligence, AML programme review, no payable-through account without controls   |
| Unexplained activity inconsistent with the profile                 | Source-of-funds request, escalation, possible exit                                            |

**Review cadence:** periodic review by risk tier (commonly annual for high risk, longer for lower
tiers) _plus_ event-driven review triggered by a material change — new UBO, adverse media, a
monitoring alert, a sanctions list change, a big shift in activity. Perpetual KYC (continuous,
trigger-based) is increasingly the target model; either way, the cadence is defined by compliance.

### 10.4 What you store versus what you must prove

The tension: AML law requires you to obtain and retain identification evidence for a defined period
(five years after the end of the relationship is the common baseline under both EU AML rules and the
US BSA), while data-protection law requires minimisation and storage limitation. They coexist as
follows:

- The lawful basis for retaining KYC data is the **legal obligation**, scoped to what the obligation
  requires. Data collected beyond it (marketing enrichment, extra scans "just in case") does not
  inherit that basis.
- Retain the **evidence and the decision**, not necessarily the raw artefact forever: a hashed
  document reference, the extracted fields, the vendor result and its identifiers, the analyst's
  rationale, the timestamp. Whether the raw image must be kept is a compliance determination.
- When the period expires, deletion is an obligation, not an option — so append-only stores need a
  documented approach to mandated erasure. Design for it up front; retrofitting deletion into an
  immutable store is expensive. See `compliance-regulatory.md`.
- Biometric templates from liveness checks are frequently special-category data with their own legal
  basis and retention constraints. Do not treat them as ordinary logs.

## 11. Sanctions screening

### 11.1 Lists and cadence

| List                                                                | Publisher                                              | Update cadence                                                              | Notes                                                                                                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SDN and consolidated non-SDN lists                                  | US Treasury OFAC                                       | Ad hoc, no schedule; sometimes multiple times a day                         | The **50 Percent Rule**: entities owned 50 % or more, directly or indirectly, individually or in aggregate, by blocked persons are themselves blocked _without being listed_. The list is not the population |
| EU consolidated financial sanctions list                            | European Commission / EEAS, implementing CFSP measures | On publication in the Official Journal; measures generally bite immediately | Member-state national lists also exist                                                                                                                                                                       |
| UN Security Council Consolidated List                               | UN Sanctions Committees                                | On committee decision                                                       | Implementation into national law can lag; you screen against the applicable national list too                                                                                                                |
| UK Sanctions List / OFSI consolidated list                          | FCDO / HM Treasury                                     | On designation                                                              | Post-Brexit divergence from the EU list is real                                                                                                                                                              |
| Others (Canada, Australia, Switzerland, Japan, national programmes) | Various                                                | Various                                                                     | Which lists apply is determined by your licences, currencies, correspondent relationships and customer base — a compliance determination                                                                     |

Consequences: **your list ingestion must handle same-day updates and trigger a rescreen of the
existing customer base and of in-flight payments on every delta.** A nightly batch that ingests a
morning designation twelve hours late is a twelve-hour window of potential violations. Record the
list version used for every screening decision (M14) — "which list did we screen against on the 14th"
is the first question in any look-back.

### 11.2 Name matching

Names are not strings. The matching problem includes: Unicode normalisation and diacritics;
transliteration between scripts with several competing standards (Arabic, Cyrillic, Han); name order
and cultural conventions (given/family, patronymics, compound surnames, particles like "van der");
honorifics and titles; nicknames and diminutives; initials and truncation; and deliberate obfuscation.

**Edit distance alone is inadequate** and the failure is bidirectional: it misses true matches
("Mohammed Ali" vs "Muhammad Aly" — small phonetic distance, large edit distance) and it fires on
false ones (short names where a single character is a large proportion of the string; common
surnames). A workable stack is: normalise → tokenise → transliterate to a common representation →
score with a combination of token-level string similarity (Jaro-Winkler-family), phonetic encoding
(Double Metaphone, NYSIIS — all English-biased, so language-aware variants matter), and token-set
matching that tolerates reordering and missing middle names → then **disambiguate with secondary
identifiers**: date of birth, place of birth, nationality, passport/national ID number, address.

```python
"""Screening sketch. This is a teaching skeleton, NOT a production screening engine."""
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher

_PARTICLES = {"van", "der", "de", "la", "al", "bin", "ibn", "el", "du", "von", "ter"}


def normalise(name: str) -> list[str]:
    decomposed = unicodedata.normalize("NFKD", name)
    stripped = "".join(c for c in decomposed if not unicodedata.combining(c))
    cleaned = "".join(c.lower() if c.isalnum() else " " for c in stripped)
    return [t for t in cleaned.split() if t and t not in _PARTICLES]


def token_set_score(a: list[str], b: list[str]) -> float:
    """Order-insensitive best-pair matching; SequenceMatcher stands in for a proper
    Jaro-Winkler + phonetic ensemble. Do not ship this ratio as-is."""
    if not a or not b:
        return 0.0
    scores = []
    for ta in a:
        scores.append(max(SequenceMatcher(None, ta, tb).ratio() for tb in b))
    return sum(scores) / len(scores)


@dataclass(frozen=True, slots=True)
class Candidate:
    list_id: str          # e.g. "OFAC-SDN"
    list_version: str     # recorded on every decision (M14)
    entry_id: str
    primary_name: str
    aliases: tuple[str, ...]
    dob: str | None
    is_weak_alias: bool


def screen(subject_name: str, subject_dob: str | None,
           candidates: list[Candidate], threshold: float = 0.85) -> list[dict]:
    subject_tokens = normalise(subject_name)
    hits = []
    for c in candidates:
        best = max(token_set_score(subject_tokens, normalise(n))
                   for n in (c.primary_name, *c.aliases))
        if best < threshold:
            continue
        # Secondary identifiers do not lower the score; they inform the disposition a
        # human reaches. Automated discounting on a DOB mismatch is a policy decision
        # belonging to compliance, not to this function.
        hits.append({
            "list": c.list_id, "list_version": c.list_version, "entry": c.entry_id,
            "score": round(best, 4), "weak_alias": c.is_weak_alias,
            "dob_agrees": subject_dob is not None and subject_dob == c.dob,
            "disposition": "REVIEW",   # never auto-clear; see limitations below
        })
    return sorted(hits, key=lambda h: -h["score"])
```

**Explicit limitations of the sketch above**, all of which a real engine must address: no
transliteration of non-Latin scripts; no phonetic encoding; English-biased tokenisation; no handling
of the 50 Percent Rule (ownership graphs are not name matching); no vessel, aircraft, crypto-address
or entity-identifier screening; no fuzzy date-of-birth logic (partial dates, year-only entries); no
weak-alias policy; no country/nationality risk logic; no support for list-specific structure
(programmes, remarks fields, digital-currency addresses). A regulator will ask how your matching was
tuned and tested; `difflib` is not an answer.

### 11.3 Screening points

| Point                              | What is screened                                                                                       | Frequency                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Onboarding                         | Applicant, UBOs, directors, authorised signatories                                                     | Once, plus on any change                        |
| Every payment                      | Payer, payee, intermediary banks, remittance information free text, and any named party in the message | Every message, before execution                 |
| Portfolio rescreening              | The whole customer and counterparty base                                                               | On every list update, and on a defined schedule |
| Counterparty and vendor onboarding | Suppliers, partners, correspondents                                                                    | Onboarding plus periodic                        |

Screening free-text fields (ISO 20022 remittance information, payment references) matters: sanctioned
parties appear there when they are not the account holder. It is also the largest false-positive
source. See `payments.md` for message structure.

### 11.4 False positives and whitelisting

False positives dominate: hit rates of 95–99 % false are normal, and the operational cost is real.
Manage it with:

- **Tuned thresholds per list and per entity type**, documented, with above- and below-the-line
  testing evidence (§12.2) showing what a threshold change would have missed.
- **Whitelisting** (a "good guy" list): a specific customer, matched against a specific list entry,
  cleared by a named analyst, with a rationale, an expiry, and automatic invalidation when either the
  customer record or the list entry changes. A whitelist entry without those properties is an
  unauditable permanent hole. Every automatic suppression must be reproducible and reviewable (M14).
- **Never auto-clear on a model score.** Discounting a hit is a compliance disposition.

### 11.5 Blocking versus rejecting, and strict liability

US sanctions violations can attract civil penalties on a **strict-liability** basis: a firm can be
liable without knowing it dealt with a sanctioned party, with programme quality, remediation and
voluntary self-disclosure operating as mitigating factors under OFAC's enforcement guidelines. That
is why the fail-closed rule in §2.2 is not negotiable, and why "the screening service timed out" is
a reportable event rather than an ops annoyance.

**Blocking** means freezing the property — you take it in and hold it (typically in a blocked,
interest-bearing account) and may not return it. **Rejecting** means refusing to process and
returning the funds to the sender. Which applies depends on the programme, the parties, the property
and the nexus, and both carry tight reporting deadlines (for OFAC, blocked-property and
rejected-transaction reports within ten business days, plus an annual blocked-property report).
Engineering builds **both capabilities**, the evidence package and the reporting export. **The
compliance officer decides which applies to a given hit.** An engineer who "just returns the money"
on a blockable hit has caused a second violation.

## 12. Transaction monitoring and reporting

### 12.1 Typologies and scenarios

| Typology                                         | Scenario shape                                                                                                                    | Common false positives                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Structuring / smurfing**                       | Multiple transactions just below a reporting or internal threshold, aggregated by customer, related parties, or short time window | Businesses with genuine repeated near-threshold deposits; payroll cycles |
| **Layering**                                     | Rapid chains of transfers across accounts, products, or institutions with no economic purpose                                     | Treasury sweeps, legitimate multi-account structures                     |
| **Rapid movement of funds / pass-through**       | Credit in, near-total debit out within a short window, low retained balance                                                       | Payment facilitators, escrow, marketplaces — profile them or drown       |
| **Unusual counterparties**                       | Transactions with high-risk jurisdictions, sanctioned-adjacent parties, or unexplained new relationships                          | Diaspora remittance corridors — a well-known source of unfair de-risking |
| **Dormant then active**                          | Long-inactive account suddenly transacting at volume                                                                              | Seasonal businesses; returning customers                                 |
| **Round-amount and threshold-adjacent patterns** | Repeated round sums, amounts clustered under limits                                                                               | Wholesale trade, rent                                                    |
| **Activity inconsistent with profile**           | Volume or counterparties far outside the declared expected activity                                                               | A stale expected-activity profile that nobody refreshed                  |

### 12.2 Scenario design and tuning

Scenarios are parameterised (threshold, window, lookback, peer group). Tuning is an evidenced
exercise, not an ops preference:

- **Above-the-line testing**: sample alerts just above the threshold; measure how many are
  productive (escalated to case, then to a filing).
- **Below-the-line testing**: sample activity just _below_ the threshold that produced no alert, and
  have analysts review it. If productive cases are found below the line, the threshold is too high.
  This is the test supervisors ask for, and the one teams skip.
- Segment thresholds by customer risk and business type; a single global threshold is either noisy
  or blind.
- Version every scenario and every parameter change, with the effective date, the rationale, the
  approver, and the testing evidence (M14). "Why did this threshold change in March" must be
  answerable in minutes.

**Thresholds, scenario coverage and the decision to tune are set by the compliance owner** (MLRO,
BSA Officer, or equivalent) on the basis of the firm's documented risk assessment. Engineering
implements, instruments, tests and evidences; it does not choose the number, and it does not quietly
raise a threshold because the queue is full. A queue that cannot be worked is an escalation to
compliance and a resourcing decision, not a parameter change.

### 12.3 Alerts, cases and triage

```
scenario run → alert (one scenario, one subject, one period)
  → deduplication and correlation into a case (one subject, many alerts)
  → triage: L1 disposition with rationale
  → escalation to L2 / investigation: transaction reconstruction, KYC review, source-of-funds
  → outcome: closed (no suspicion, with rationale) | filed (SAR/STR) | exit the relationship
```

Every stage is timestamped, attributed and immutable (M14). Case management SLAs matter because
detection-to-filing deadlines run from detection (§12.4). Alert-to-case-to-filing conversion rates
are the health metric (§15); a scenario with a near-zero conversion rate over a meaningful period is
either mis-tuned or mis-designed, and either way it is consuming the analyst capacity that the
productive scenarios need.

```sql
-- Alert funnel by scenario version, for tuning review. Label the period and basis (M20).
SELECT s.scenario_id,
       s.scenario_version,
       date_trunc('month', a.created_at)                            AS period,
       count(*)                                                     AS alerts,
       count(*) FILTER (WHERE c.case_id IS NOT NULL)                AS cases,
       count(*) FILTER (WHERE c.outcome = 'FILED')                  AS filings,
       round(100.0 * count(*) FILTER (WHERE c.outcome = 'FILED')
             / nullif(count(*), 0), 2)                              AS pct_alert_to_filing,
       percentile_cont(0.9) WITHIN GROUP (
           ORDER BY extract(epoch FROM c.first_touched_at - a.created_at) / 3600
       )                                                            AS p90_hours_to_first_touch
  FROM tm_alerts a
  LEFT JOIN tm_cases c ON c.case_id = a.case_id
  JOIN tm_scenarios s ON s.scenario_id = a.scenario_id
                     AND s.scenario_version = a.scenario_version
 WHERE a.created_at >= :period_start AND a.created_at < :period_end
 GROUP BY 1, 2, 3
 ORDER BY alerts DESC;
```

### 12.4 Filing, tipping-off, record-keeping

- **SAR / STR filing.** In the US a SAR is filed with FinCEN generally within 30 calendar days of
  initial detection of facts constituting a basis for filing (60 where no suspect is identified),
  with monetary thresholds that vary by institution type. In the UK a SAR goes to the NCA, and a
  defence-against-money-laundering request carries notice and moratorium periods that pause the
  transaction. Other regimes differ. **The decision to file is the MLRO's / BSA Officer's**; the
  system supports it with a complete, reconstructable narrative and a visible deadline.
- **Tipping-off is prohibited.** Disclosing to the customer or a third party that a SAR has been
  filed, or that an investigation is underway, is a criminal offence in many jurisdictions. Direct
  engineering consequence: suspicion flags must not leak into customer-facing surfaces, support
  tooling, decline reasons, emails, notifications, exports or analytics accessible outside the
  compliance function. Case-data access is need-to-know and the access log is itself evidence
  (M14, M15). Write the "account restricted" customer message with compliance, not after it ships.
- **Record-keeping.** Five years is the common baseline (from the end of the relationship or from the
  transaction, depending on regime and record type) for CDD records, transaction records and SAR
  supporting documentation. The exact period and trigger are regime-specific and set by compliance.
  Records must be retrievable in usable form under time pressure — an archive that takes a week to
  restore is a finding.

## 13. Crypto specifics

Brief by design; `regtech-expert` and `fintech-expert` go deeper.

| Topic                    | What it means for the build                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Travel rule**          | FATF Recommendation 16 extends originator/beneficiary information requirements to virtual asset transfers between VASPs. Thresholds and scope differ: FATF suggests a USD/EUR 1,000 threshold for VASP transfers; the EU's recast Transfer of Funds Regulation applies to crypto-asset service providers with no de-minimis threshold; the US BSA travel rule threshold for funds transfers has long been USD 3,000, with a proposal to lower the cross-border threshold outstanding for years. You need a protocol implementation (IVMS 101 data model over one of the messaging networks), counterparty VASP due diligence, and a policy for transfers to unhosted wallets |
| **On-chain analytics**   | Address risk scoring from clustering, exposure to mixers, sanctioned addresses (OFAC lists digital-currency addresses directly), darknet markets, and hop-distance heuristics. Treat vendor scores as one input with a stated methodology, not as ground truth; scoring differs materially between vendors for the same address                                                                                                                                                                                                                                                                                                                                              |
| **Custody and key risk** | Key material is the asset. Multi-party computation or multisig, quorum approval that maps to separation of duties (M11), hardware-backed key storage, tested recovery, and a withdrawal allowlist with a delay. An irreversible on-chain transfer has no chargeback and no correspondent to call                                                                                                                                                                                                                                                                                                                                                                             |
| **Ledgering**            | On-chain confirmation depth is a finality policy, not a boolean. Declare it per asset, book the pending state as a hold (M13), and reconcile against the chain on a schedule (M9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## 14. Model governance and fairness

### 14.1 Documentation and validation

| Artifact                      | Contents                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model inventory entry         | Owner, purpose, in-scope decisions, materiality tier, version in production, dependencies                                                                                          |
| Model documentation           | Data lineage, feature definitions, target definition and label maturity, sampling, training method, performance by segment, known limitations, monitoring plan, fallback behaviour |
| Independent validation report | Conceptual soundness, outcomes analysis, benchmarking against a challenger, **effective challenge** by a party independent of development, findings with due dates                 |
| Change log                    | Every version, its approval, its effective date, and the decisions made under it                                                                                                   |

The supervisory framework used in US banking (development/implementation/use, validation,
governance — the "SR 11-7" model risk management guidance) is the reference point most examiners and
partner banks will hold you to, including for non-model "tools" such as monitoring scenarios.

### 14.2 Reproducibility

A decision must be reconstructable: same model artifact hash, same feature values as of the decision,
same thresholds, same output. This means pinning the model binary, storing the feature vector on the
decision record (M14), and versioning the transformation code. "We retrained since then" is not an
acceptable answer to a regulator, a customer complaint or a litigation hold.

### 14.3 Monitoring

| Monitor                                                   | Signal                                                            | Cadence                         |
| --------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------- |
| Population stability index (inputs and score)             | Distribution shift                                                | Daily                           |
| Feature health (null rate, range, cardinality, freshness) | Upstream pipeline breakage                                        | Continuous                      |
| Calibration by score band on matured cohorts              | Model drift vs environment change                                 | Monthly, on matured labels only |
| Performance by segment                                    | Degradation concentrated in a subgroup                            | Monthly                         |
| Online/offline parity replay                              | Skew (§2.3)                                                       | Weekly sample                   |
| Override rate (human vs model)                            | Model losing the operators' trust, or operators routing around it | Monthly                         |

### 14.4 Fairness

- **Disparate treatment** is using a protected characteristic directly. **Disparate impact** is a
  facially neutral policy with a disproportionate adverse effect on a protected class, potentially
  unlawful unless justified by business necessity with no less discriminatory alternative. Both
  matter for credit, and the analysis is a legal one.
- **The proxy problem.** In US non-mortgage credit, Regulation B generally prohibits collecting
  applicants' race and similar characteristics — precisely the data a disparate-impact test needs.
  Proxy methods (surname-and-geography Bayesian imputation, for instance) exist and are used by
  regulators, but building a proxy is itself sensitive: **whether to test, with which method, under
  what privilege, and what to do with the result is a decision for legal and compliance, not for the
  data-science team.** Never wire a proxy attribute into a production feature set.
- Beware features that are proxies _for_ protected characteristics without being intended as such:
  ZIP code, device type, educational institution, name-derived features, time of day. A model can be
  discriminatory with no protected attribute anywhere in its training data.
- **Direction of travel.** The EU AI Act classifies AI systems evaluating the creditworthiness of
  natural persons as high-risk (with a carve-out for systems used to detect financial fraud),
  bringing documentation, data-governance, human-oversight and logging obligations. GDPR Article 22
  constrains solely automated decisions with legal or similarly significant effects and requires
  safeguards including a right to human intervention; the CJEU's SCHUFA judgment pulled third-party
  scoring into that scope where the score strongly determines the outcome.
- **Human-in-the-loop is a control only if the human can change the outcome**: they need the reason
  codes, the underlying evidence, the time and the authority (M11). Measure override rates and queue
  SLAs — a reviewer approving 300 cases an hour is not oversight, it is a rubber stamp with a
  headcount cost.

## 15. Metrics and reporting

| Metric                                                              | Definition                                                                                         | Watch out for                                                                                             |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Fraud loss rate (bps)                                               | Net fraud loss ÷ processed volume, ×10,000, per currency (M6)                                      | Gross vs net of recoveries; which loss types are included; the denominator (attempted vs approved volume) |
| Chargeback rate                                                     | Disputes ÷ transactions, replicating the scheme's denominator definition (§6.1)                    | Your definition silently diverging from the scheme's                                                      |
| Fraud (TC40-style) rate                                             | Issuer-reported fraud ÷ transactions                                                               | Moves independently of chargeback rate under 3DS liability shift                                          |
| False positive rate                                                 | Declined-or-stepped-up transactions that were legitimate ÷ all such interventions                  | Unmeasurable without a random approval holdout — see §5.3                                                 |
| Approval rate                                                       | Approved ÷ attempted, by segment                                                                   | The number that pays for the fraud team; report it next to loss, always                                   |
| Review queue SLA                                                    | p50/p90 time to first touch and to disposition; queue depth; abandonment while queued              | An SLA breach that auto-declines is a hidden policy change                                                |
| Alert → case → filing conversion                                    | Per scenario and version                                                                           | Near-zero conversion means a scenario is burning capacity                                                 |
| Sanctions hit rate and clear rate                                   | Hits per million screened; % cleared as false positive; p90 time to disposition                    | A falling hit rate may mean better tuning or a broken list feed — alert on ingestion freshness separately |
| List freshness                                                      | Age of the newest ingested list version per list, and time from publication to rescreen completion | The metric that catches a silently dead ingestion job                                                     |
| Model PSI / drift                                                   | Input and score stability vs the training reference                                                | PSI on a feature whose upstream job died looks like drift, not an outage — pair with feature health       |
| Loss vintage curves                                                 | Loss by origination cohort at each month of maturity                                               | The only honest way to compare recent to historical performance                                           |
| Credit: DPD buckets, roll rates, coverage ratio (allowance ÷ gross) | Standard credit MI                                                                                 | Coverage moves for staging reasons, not only risk reasons (§8.3)                                          |

**Reporting to a board or a regulator (M20).** Every figure carries: the period and its basis
(booked, settled, or incurred date), the currency and whether it is converted and at which rate, the
denominator definition, whether the cohort is mature or still accruing labels, actual vs forecast,
and the source system with the extraction timestamp. "Fraud was 8 bps last month" is not a number: 8
bps of what volume, on which loss definition, with how many months of chargebacks still to arrive?
Present the maturity caveat in the same visual as the number, not in a footnote — the footnote is
what gets dropped when the slide is forwarded. Board-pack conventions and the labelling discipline
for management figures generally are in `corporate-finance.md`.

Financial-crime metrics deserve one extra caution: **volume metrics are not effectiveness metrics.**
"We filed 40 % more SARs" is not evidence of a better programme, and a filing-count target creates a
defensive-filing incentive that supervisors criticise. Report the quality of the process — coverage
of the risk assessment, tuning evidence, timeliness, backlog age — alongside the counts.
