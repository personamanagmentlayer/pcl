# Writing Requirements

_Read when writing or reviewing the requirement statements inside a spec._

A requirement is a binding, singular, verifiable statement of system behaviour (S3). Everything in
`spec.md` that is not one of those — context, rationale, goals, non-goals, assumptions — is
supporting material and must not carry an `FR-` or `NFR-` ID. All examples below come from
`specs/042-invoice-export/`, the running capability used across this skill.

## 1. Anatomy

| Part            | Rule                                                                            |
| --------------- | ------------------------------------------------------------------------------- |
| **ID**          | `FR-###` / `NFR-###`. Allocated once, monotonic, never reused, never renumbered |
| **Condition**   | Zero or more preconditions (`While …`), zero or one trigger (`When …` / `If …`) |
| **System name** | Exactly one, and a black box the reader can point at from outside               |
| **Modal**       | `shall` (§5). One per requirement                                               |
| **Response**    | One observable outcome (§9)                                                     |
| **Rationale**   | Why, in the stakeholder's words. Not part of the binding text                   |
| **Source**      | An interview, a regulation, an incident, an `ASM-###`                           |

```
FR-004  While an export is in progress for a billing period, the billing service shall reject
        further export requests for that billing period.
        Rationale: two concurrent exports for one period produce duplicate ledger entries in the
                   downstream accounting package, which finance must then unwind by hand.
        Source:    Finance Ops interview; see ASM-002.
```

The system name is a scope decision, not a technology choice: "the billing service" is fine because a
finance user can point at it; "the `ExportJobRepository`" is a leak (S2, §7). If you cannot name the
black box without naming a class, write "the system" and settle the boundary in `plan.md`.

## 2. EARS — the five patterns

EARS (Alistair Mavin) constrains a requirement to one generic shape:

```
While <optional pre-condition(s)>, when <optional trigger>, the <system name> shall <system response>
```

Zero-or-many preconditions, zero-or-one trigger, exactly one system name, one-or-many responses.
Everything below is that template with parts omitted.

**Ubiquitous** — `The <system> shall <response>.` No condition; always true.

```
FR-005  The billing service shall record, for every export, a manifest listing each exported
        invoice identifier and its total amount in the invoice's issue currency.
```

**State-driven** — `While <precondition>, the <system> shall <response>.` True for the whole duration
of a state. `While` names a _state_, never a duration: "while processing" qualifies, "while it takes
10 minutes" does not.

```
FR-004  While an export is in progress for a billing period, the billing service shall reject
        further export requests for that billing period.
```

**Event-driven** — `When <trigger>, the <system> shall <response>.` A response to something expected.

```
FR-007  When an export completes, the billing service shall notify the requester and make the
        manifest retrievable.
```

**Unwanted behaviour** — `If <trigger>, then the <system> shall <response>.` A response to something
that should not happen: bad input, a violated precondition, a failure.

```
FR-003  If an export is requested for a billing period that is not closed, then the billing service
        shall reject the request and report that the period is still open.
```

**Optional feature** — `Where <feature is included>, the <system> shall <response>.` Behaviour
present only in some configurations, editions or tenants.

```
FR-006  Where multi-currency billing is enabled, the billing service shall report each invoice
        amount in both its issue currency and the tenant's reporting currency.
```

**Complex** — combinations of the above.

```
FR-008  While an export is in the Failed state, when the requester retries it, the billing service
        shall resume from the last committed batch and shall not re-emit invoices already present
        in the manifest.
```

### Choosing the pattern

| The need is…                            | Pattern      | Keyword          | Common mistake                                        |
| --------------------------------------- | ------------ | ---------------- | ----------------------------------------------------- |
| Always true, unconditionally            | Ubiquitous   | —                | Hiding a real precondition — ask "even before setup?" |
| True throughout a persistent state      | State-driven | `While`          | Using it for a momentary event                        |
| A reaction to an expected occurrence    | Event-driven | `When`           | Using `When` for errors, hiding the error catalogue   |
| A reaction to an undesired occurrence   | Unwanted     | `If … then`      | Omitting it — most specs under-specify failure        |
| Present only in some editions           | Optional     | `Where`          | Using `If`, which implies an error                    |
| A reaction that applies only in a state | Complex      | `While` + `When` | Two requirements crammed into one (§9)                |

**`When` vs `If` is the highest-value distinction in EARS.** `When` is the happy path, `If` the error
path. A spec where every conditional is `When` has no error catalogue, and its plan will invent one.

Two further rules: one system name per requirement — two names means two requirements or a leaked
component; and preconditions are ANDed — an `or` between preconditions is two requirements.

## 3. ISO/IEC/IEEE 29148 as ten-second checks

Apply these to each requirement while reading, not in a separate review pass.

| Characteristic  | Ten-second check                                                                      |
| --------------- | ------------------------------------------------------------------------------------- |
| **Necessary**   | Delete it. Does a stakeholder outcome become unachievable? If not, delete it for real |
| **Appropriate** | Is it at spec abstraction — outcome, not mechanism? (S2, §7)                          |
| **Unambiguous** | Replace every adjective and adverb with "?" and reread. Still buildable?              |
| **Complete**    | Stands alone: no "TBD", no "etc.", no pronoun pointing at another requirement         |
| **Singular**    | Count response verbs. More than one atomic outcome → split (§9)                       |
| **Feasible**    | Can anyone in the room name _a_ way to do it inside the known constraints?            |
| **Verifiable**  | Say the test out loud in one sentence. If you cannot, it is not a requirement         |
| **Correct**     | Would the named Source recognise this as what they meant?                             |
| **Conforming**  | Uses the EARS template, the modal vocabulary (§5) and the ID scheme                   |

Set-level characteristics are checked once, over the whole `spec.md`:

| Set characteristic       | Check                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Complete**             | Every acceptance scenario of every user story is covered by an FR; every Key Entity is written about by one                                 |
| **Consistent**           | Grep for one concept named two ways ("export"/"extract", "period"/"cycle"). No two FRs mandate different responses under the same condition |
| **Feasible**             | The set _together_ fits the schedule and the NFRs. Individually feasible requirements are routinely jointly impossible                      |
| **Comprehensible**       | A new reader can summarise the capability in three sentences after one pass                                                                 |
| **Able to be validated** | Every test can actually run in the target environment with obtainable data. "Verify against 7 years of production invoices" cannot          |

## 4. Functional and non-functional

Functional requirements say what the system does; non-functional requirements constrain _how well_.
NFRs are where specs quietly fail, because an unmeasurable NFR passes G1 by looking like prose.

**Every NFR needs four parts, and a fifth in practice:** a **metric** (what number), a **target**
(what value, at what percentile), a **measurement method** (measured by what, where in the path), a
**condition** (under what load, data volume, configuration) and a **window** (over what period the
target is evaluated).

```
# ✗ NFR-006  The export must be fast.

# ✓ NFR-006  The billing service shall complete an export of up to 50,000 invoices within
#            10 minutes at the 95th percentile, measured server-side from request acceptance to
#            manifest availability, under the reference load profile, evaluated over a rolling
#            7-day window.
```

| Category            | Metric                                  | Instrument                          | Trap                                                     |
| ------------------- | --------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| Latency             | pXX of operation duration               | Server-side span or timer           | A mean; no load condition                                |
| Throughput          | Sustained units per second              | Load test at the stated profile     | Quoting peak, not sustained                              |
| Availability        | Successful operations ÷ total           | Synthetic probe, error-budget burn  | "99.9%" with no window and no definition of "successful" |
| Durability          | Acceptable data loss (RPO)              | Restore drill                       | Asserted, never exercised                                |
| Capacity            | Ceiling: tenants, rows, concurrent jobs | Load test to the ceiling            | No stated behaviour _at_ the ceiling                     |
| Security            | A named control, verified               | Policy test; pen-test finding class | "Shall be secure"                                        |
| Privacy / retention | Retention period, deletion SLA          | Lifecycle job + audit query         | Retention stated, deletion path never specified          |
| Accessibility       | Conformance level, which surfaces       | Automated scan + manual audit       | "Accessible", no standard cited                          |
| Localization        | Supported locales and formats           | Per-locale snapshot tests           | Timezone and rounding left implicit — fatal in billing   |
| Operability         | MTTR, alert coverage, runbook           | Game day                            | No named owner                                           |
| Cost                | Unit cost per export or tenant          | Per-environment billing export      | Unbounded scaling, no ceiling                            |

An NFR with no instrument is a wish. If nobody can name the instrument, the output is a
`[NEEDS CLARIFICATION]` (§8), not a rounder number.

## 5. Modal vocabulary

| Word                     | Meaning                                 | Allowed in a numbered FR/NFR?                                                                  |
| ------------------------ | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shall` / `MUST`         | Binding obligation                      | **Yes — the only binding modal.** `shall` in prose; `MUST` only inside quoted requirement text |
| `shall not` / `MUST NOT` | Prohibition                             | Yes, but prefer the positive behaviour plus an unwanted-behaviour requirement (§2)             |
| `should`                 | Recommendation                          | **No**                                                                                         |
| `may`                    | Permission or option                    | **No** — rewrite as EARS Optional (`Where <feature is included>, … shall …`)                   |
| `will`                   | Statement of fact about the environment | **No** — belongs in Context or Assumptions                                                     |

The ban on `should` and `will` is mechanical, not stylistic. A `should` fails no test when unmet, so
it can never gate G4 (S8). A `will` describes something the system does not control, so the system
can never be found in breach of it. Both make the requirement set uncountable — a reviewer cannot say
how many obligations a mixed list contains. Move a `should` to Rationale or Non-goals; move a `will`
to Assumptions as an `ASM-###` (§8).

## 6. Banned words, and the question that repairs each

Each of these is a placeholder for a number nobody has yet supplied. The repair is never a synonym —
it is the answer to the question.

| Vague phrase                              | The question that makes it precise                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------- |
| fast, quick, responsive, timely, promptly | Within how long, from which event, at which percentile, under what load?            |
| user-friendly, easy, simple, intuitive    | Which user, on which task, in how many steps, at what first-attempt success rate?   |
| robust, resilient                         | Surviving which specific failures, with what observable behaviour during and after? |
| efficient, optimised                      | Efficient in which unit, from which baseline, against which budget?                 |
| seamless                                  | What exactly must the user _not_ have to do?                                        |
| scalable                                  | To what number of what, with what permitted degradation?                            |
| secure                                    | Which control, against which threat, verified by which test?                        |
| appropriate, sensible, correct            | Decided by whom, against which written rule?                                        |
| as needed, if necessary, where applicable | Under exactly which condition?                                                      |
| etc., and so on, among others             | Enumerate the list, or state the rule that generates it                             |
| support, handle                           | What does the system _do_ when it happens — the observable response?                |
| improve, reduce, increase                 | From which baseline to which target? (usually an `SC-###`, not an FR)               |
| large, small, many, minimal, reasonable   | What number, and from whom? If unknown, `[NEEDS CLARIFICATION]`                     |
| best effort, where possible               | Is it required or not? If not, delete it                                            |
| flexible, configurable                    | Which values, set by whom, at what time, with what defaults?                        |

Run this list as a literal grep over `spec.md` before G1 — `scripts/audit_spec.py` does. A clean grep
is not sufficient to pass G1; a dirty one is sufficient to fail it.

## 7. Implementation leakage (S2)

`spec.md` names no framework, library, database, endpoint, message broker, file format, class or
table. Those belong in `plan.md`, `data-model.md` and `contracts/` (see `references/design-plan.md`).

**Three detectors, fastest first:**

1. **Noun test.** A proper product name, a protocol, a storage engine, a path (`/exports`), a file
   extension, or a compound identifier (`CamelCase`, `snake_case`) is a leak.
2. **Substitution test.** Swap the named thing for a plausible competitor. If the requirement stops
   being true or stops describing what the user needs, it was about the mechanism.
3. **Say-it-out-loud test.** If a finance manager would not utter the sentence, it is a HOW.

**The one exception:** a technology name imposed from _outside_ the team — a mandated interchange
format, a regulator's protocol, a partner system — is a constraint, not a choice. Put it in the
spec's Constraints section with its source and reference it from the requirement, rather than
embedding the mechanism in the requirement text.

```
# ✗ FR-002  The system shall write exported invoices to an S3 bucket as newline-delimited JSON.
# ✓ FR-002  When an export completes, the billing service shall make the exported invoices
#           retrievable by the requester as a single file for at least the manifest retention
#           period (NFR-007).
#           → storage and encoding are decided in plan.md; the file's shape is in contracts/.

# ✗ FR-009  The system shall expose POST /exports returning 202 with a job id.
# ✓ FR-009  When a finance administrator requests an export, the billing service shall acknowledge
#           the request without waiting for it to finish and provide a reference the administrator
#           can use to check progress.
#           → the endpoint, status code and payload are generated into contracts/openapi.yaml (S13).

# ✗ FR-016  The ExportJob table shall have a unique index on (tenant_id, period_id, status).
# ✓ FR-004  (state-driven, §2) — uniqueness is an invariant in data-model.md, not a requirement.
```

A leak is not a style defect. It is a decision made before PLAN — with no Constitution Check, no
rejected alternative in `research.md` — that becomes unchallengeable because it is now "a
requirement".

## 8. Unknowns: `[NEEDS CLARIFICATION]`, assumptions, open questions

The marker goes **inline, at the exact point of uncertainty** (S4), not only in a list at the bottom:

```
FR-010  The billing service shall retain each export manifest for
        [NEEDS CLARIFICATION: how long must manifests remain retrievable — 12 months (matches
        current invoice retention), 7 years (matches statutory record-keeping), or indefinitely?
        Owner: Finance Compliance. Impact: 7 years adds a cold-storage tier and a deletion job
        to the plan.]
```

A good question is **closed** where possible (offer the options you know of), **names the owner** who
can answer, **states the impact** of each answer on the plan, and sits where the uncertainty bites.
`[NEEDS CLARIFICATION: retention?]` has none of these and will be answered by whoever guesses first.

**Three answer shapes, and only three:**

| Shape          | What you write                                                                            | When                                                                              |
| -------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Decision**   | The requirement text; cite the decider in Source                                          | Someone with authority answered                                                   |
| **Assumption** | The requirement text plus `ASM-###` naming who is wrong if it is wrong                    | Nobody answered, proceeding beats waiting, and the cost of being wrong is bounded |
| **Deferred**   | `OQ-###`, plus either scoping the dependent behaviour out or accepting that G1 is blocked | The cost of being wrong is not bounded                                            |

**A clarification is never resolved by the agent alone.** An agent may draft all three shapes and
recommend one; it may not choose. The reason is mechanical: the marker exists to stop plausible
guessing, and an agent's guess is the most plausible and therefore the least detectable kind. An
agent that silently resolves its own marker has converted a visible unknown into an invisible
assumption — the exact failure the convention prevents.

G1 requires **zero** markers. An `OQ-###` that any acceptance criterion depends on still blocks G1.

### `ASM-###` vs `OQ-###`

|            | `ASM-###` (assumption)                    | `OQ-###` (open question)                                                    |
| ---------- | ----------------------------------------- | --------------------------------------------------------------------------- |
| Means      | We proceeded as if this is true           | We do not know, and have not proceeded                                      |
| Blocks G1  | No                                        | Yes, if any AC depends on it                                                |
| Must state | Owner, what makes it wrong, cost if wrong | Decider, and what is blocked until answered                                 |
| Closed by  | Confirmation, or refutation → delta (S14) | A decision, or a spike's `research.md` entry (`references/workflow.md` §12) |

**An assumption must name who would be wrong if it is wrong.** An unowned assumption is
indistinguishable from a fact, so when it breaks nobody is accountable for noticing. Naming the owner
also tests the assumption at write time: if you cannot name someone who would be embarrassed to be
contradicted, you are inventing scope rather than recording a belief.

```
ASM-002  Billing periods are closed by the existing month-end process before any export is requested.
         Owner:        Finance Ops lead
         Wrong if:     a closed period can be reopened to post a late adjustment
         Cost if wrong: FR-003 and FR-004 change shape; the capability needs a re-issue path —
                        roughly one additional spec, not a patch
```

## 9. Splitting non-singular requirements (S3)

Signals: an `and` or `or` in the response; a comma list of outcomes; two modals; two actors; two
conditions with different responses.

Procedure: count the **atomic outcomes** in the response, split into one requirement per outcome
duplicating the condition verbatim, allocate new IDs, and keep the pieces adjacent if they share a
rationale.

```
# ✗ FR-005  The system shall generate a manifest, email it to the requester, and archive it for
#           seven years.
# ✓ FR-005  The billing service shall record, for every export, a manifest … (ubiquitous)
# ✓ FR-007  When an export completes, the billing service shall notify the requester … (event)
# ✓ NFR-007 The billing service shall keep each manifest retrievable for seven years, … (retention)
```

Three points. An `or` in a response is almost always a missing condition rather than a choice — split
by condition, not by disjunction. A requirement split into three is verified by three tests that fail
independently, which is the whole point (S8). And do **not** over-split: if no conceivable test could
pass one verb and fail the other ("shall record and timestamp the manifest"), it is one atomic
outcome.

## 10. Requirement smells

| Smell                                                                | Why it hurts                                                    | Repair                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Compound requirement (`and`, `or`, comma list)                       | No binary verdict; one failing test blocks an unrelated outcome | Split (§9)                                                                      |
| Ambiguous adjective                                                  | Two competent readers build two systems                         | §6 — answer the question                                                        |
| Implementation leak                                                  | A decision frozen outside PLAN, with no Constitution Check      | §7                                                                              |
| Passive voice, no actor ("the invoice shall be exported")            | Nobody owns the behaviour; the system name is missing           | Name the system; use the EARS template                                          |
| Rationale written as a requirement ("…so finance reconciles faster") | An outcome, not a behaviour; not verifiable as stated           | Move to Rationale; the outcome becomes an `SC-###`                              |
| Negative-only ("shall not lose data")                                | Infinite test space; nothing to build                           | State the positive behaviour plus a bounded unwanted-behaviour requirement (§2) |
| Requirement that is a single test case                               | Over-specifies one example, under-specifies the rule            | Generalise to the rule; the example becomes an AC                               |
| Regulation quoted verbatim                                           | Unverifiable, and often not implementable as written            | State the behaviour the regulation forces; cite it as Source                    |
| Duplicate or overlapping requirements                                | Conflicting edits, double-counted tasks, contradictory tests    | Merge, keep the lower ID, record it in the Change Log                           |
| Hidden quantity ("large exports")                                    | Boundaries go untested because nobody knows where they are      | Name the number, or `[NEEDS CLARIFICATION]` (§8)                                |
| Depends on another spec's internals                                  | Breaks silently when that spec changes                          | Depend on the published contract; cite `NNN/FR-xxx`                             |
| `should` or `will` in a numbered FR                                  | Not binding; cannot gate G4                                     | §5                                                                              |
| No acceptance criterion                                              | Nothing for S8 to attach a test to; cannot pass G4              | Write the AC, or delete the requirement                                         |
| As-built requirement with no evidence                                | A guess dressed as documentation on a brownfield spec           | Cite the file, test or log query that proves it (`references/workflow.md` §5)   |
