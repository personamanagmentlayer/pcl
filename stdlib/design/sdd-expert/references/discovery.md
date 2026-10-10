# Discovery

_Read before a spec exists — when someone has asked for a capability and nobody has yet written down the problem it solves._

Everything else in this skill makes you build the right thing **correctly**. None of it has an opinion about whether the thing is worth building at all. `audit_spec.py` will pass a flawless `spec.md` for a capability no user has ever needed; G1 will pass it too, because two reviewers checking testability and intent are both checking intent _as stated_. The most expensive artefact this method can produce is a perfectly traced, fully tested, on-time implementation of a problem nobody had.

Discovery is the gate in front of that. Its output is not a smaller spec — it is a **decision, with the evidence that justifies it**, and one of the legal decisions is _no_. The artefact is `problem-brief.md`, one page, from `assets/PROBLEM-BRIEF.template.md`, and the gate it passes is **GD**.

**Rule 0 applies here too.** If the team already runs opportunity canvases, PR/FAQs, product RFCs, a discovery trio, or a quarterly bet ritual, **that is the process**. This file's job is then to name what that process is missing — usually the reversibility axis (§5.2), the explicit decline (§6.3), and the handoff mapping (§9) — not to replace it.

Examples continue the running capability: the problem that eventually became `specs/042-invoice-export/`.

## 1. What discovery owns

| Question                                              | Owned by                     | Artefact                             |
| ----------------------------------------------------- | ---------------------------- | ------------------------------------ |
| Is there a problem, whose, and how do we know?        | DISCOVER                     | `problem-brief.md` §1–§3             |
| Is it worth solving now, relative to everything else? | DISCOVER                     | `problem-brief.md` §4–§6             |
| Should we build anything at all?                      | DISCOVER                     | `problem-brief.md` §7 — the decision |
| What must the system do, precisely?                   | SPECIFY                      | `spec.md` (`FR`, `NFR`, `AC`)        |
| How much process does this work deserve?              | `references/workflow.md` §11 | —                                    |
| How will it be built?                                 | PLAN                         | `plan.md`                            |

Two boundaries are worth stating because they are where the modes bleed into each other.

**Discovery vs SPECIFY.** Discovery decides _whether_; SPECIFY decides _what_. A problem brief that contains an `FR-###` has stopped being a brief. Conversely, a `spec.md` whose §1 _Problem & why now_ is the first time anyone wrote the problem down is a spec that was never allowed to be declined — the template asks for the paragraph, but by the time you are filling a spec template the decision to build has already been taken.

**Discovery vs loop depth.** `references/workflow.md` §11 and `references/governance.md` §11 use reversibility and blast radius to choose _how much of the loop to run_. Discovery uses reversibility to choose _whether to run it at all_ (§5.2). Same axis, different question, and confusing them produces the "we decided it was low-risk so we skipped both the discovery and the spec" failure.

## 2. Stating the problem without naming the solution

A problem statement is **a description of a present cost borne by a named population**. It contains no verb that builds anything.

### 2.1 Three detectors, fastest first

1. **The verb test.** _build, add, integrate, migrate, automate, expose, sync, dashboard, port, replace_ — any of these in the statement means you have written the answer, not the question. (This mirrors `references/requirements.md` §7's noun test, one level earlier: there the leak is HOW into WHAT; here it is WHAT into WHY.)
2. **The substitution test.** Replace the imagined solution with a different plausible one. If the statement stops describing the same pain, the pain was never stated — the solution was.
3. **The today test.** _What do these people do today instead, and what does that cost them?_ A problem with no current workaround is usually not a problem; it is an absence somebody noticed. Real problems have expensive workarounds, and the workaround is where the evidence lives.

### 2.2 The five fields

Who · what they do today · what that costs · how we know · what changes if it stops.

```
# ✗  Finance needs a CSV export from the invoices screen.
     — names the solution (export), the surface (screen) and the format (CSV); un-declinable,
       because there is nothing in it to disagree with.

# ✓  At each month-end close, the four finance analysts reconcile the period's invoices against
     the ledger by requesting an extract from an engineer, waiting a median of 1.5 days, then
     re-keying the result into their own workbook. It costs them 6h 10m per closed period
     (their own time log, last three periods, EV-001) and it costs engineering roughly 3h of
     interrupt per month (EV-002). If it stopped, close would finish inside the day it starts.
```

The second statement can be argued with — the numbers can be wrong, the population can be smaller, someone can point out that close finishing a day earlier changes nothing downstream. That is the property you are buying. **A problem statement that cannot be disagreed with is a wish, exactly as a requirement that cannot be tested is a wish** (S3, and SKILL.md's opening).

### 2.3 The solution smuggled as a noun

"We need a dashboard", "we need an API", "we need SSO", "we need a rules engine". Each is a noun that has quietly absorbed a problem statement and a design decision in one word. The repair is always the same question: **who is currently failing to do what, and how do you know?** If the answer arrives quickly and concretely, the noun was shorthand and you now have a brief. If it does not, the noun _was_ the idea, and that is §7's _solution arriving pre-decided_.

## 3. Evidence

### 3.1 What counts, and what each class can actually prove

| Class                                                       | Strength                              | Proves                                           | Fails at                                                                                      |
| ----------------------------------------------------------- | ------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Instrumented behaviour (a query you can re-run)             | Strongest                             | That it happens, how often, to how many          | Says nothing about _why_, and nothing about people who gave up before reaching the instrument |
| An incident or a defect with a ticket number                | Strong                                | That the cost is real and already paid           | n=1 by nature; says nothing about recurrence rate                                             |
| A contractual or regulatory obligation                      | Strong, and decisive                  | That not doing it has a defined cost             | Often over-read: read the clause, not the summary of the clause                               |
| A lost or blocked deal with the reason recorded at the time | Strong                                | Willingness to pay                               | Post-hoc reasons given by sales are a different, weaker class                                 |
| Support tickets, tagged, counted, over a stated window      | Good                                  | Frequency and language of the pain               | Only counts people who bothered to complain                                                   |
| Observation — watching someone do the work                  | Good, and the best source of _shape_  | What the workaround actually is                  | Small n; observer effect                                                                      |
| Interviews, ≥3 independent (§3.3)                           | Good for shape, weak for size         | What people are trying to accomplish             | People describe solutions, not problems, unless asked about last week                         |
| A survey with a stated population and response rate         | Moderate                              | Distribution, if the sample is not self-selected | Self-selection; asking people to predict their own behaviour                                  |
| A named stakeholder's request                               | Weak alone, sometimes decisive (§3.4) | That one person wants it                         | Nothing about anyone else                                                                     |

The rule underneath the table: **evidence of a problem beats evidence of enthusiasm for a solution.** "Nine customers asked for bulk export" is enthusiasm. "Nine customers each filed a ticket describing re-keying invoices by hand" is evidence. The first is a vote on a design; the second is a measurement of a cost.

### 3.2 What does not count

- **Analogy to a competitor.** That a competitor shipped it tells you about their strategy, their segment or their internal politics. It is a prompt to go and look for evidence, never the evidence.
- **"Users have been asking for this"** with no count, no names and no dates. Rewrite it with the count; the sentence usually ends the argument by itself (§3.3).
- **Internal enthusiasm.** The team wanting to build it is a real and useful force, and it is not evidence about users. Write it in the brief as what it is — it belongs under "why we are drawn to this", not under evidence.
- **A prototype that demoed well.** A demo measures the demo.
- **Extrapolation from a single account's volume** to the population, without the distribution.
- **Anything undated.** A behaviour measured eighteen months ago describes a product that no longer exists.

### 3.3 The sample size below which a "user request" is one person's preference

_Independent_ means: different accounts, not referred to you by each other, not in the same meeting, not the same person in two roles. Three users at one customer is **n=1 for the account** and n=3 for the role — say which one you mean.

| n (independent)         | What you may honestly write           | What it justifies                                                                                                                    |
| ----------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1                       | "`<name>` asked for this on `<date>`" | A conversation. Nothing else — unless §3.4 applies                                                                                   |
| 2                       | "Two customers, independently"        | Going to look for a third; an instrumented query to find the rest                                                                    |
| 3                       | "Several customers"                   | **Sizing the opportunity** (§4). Still not building                                                                                  |
| 5–7                     | "This is a pattern in `<segment>`"    | A brief that can compete for a slot; this is where qualitative saturation sets in — new interviews stop producing new problem shapes |
| Instrumented population | A number with a denominator           | Everything above, plus a defensible baseline for `SC-001`                                                                            |

**Below three independent sources, delete the word "users" from the brief and write the requester's name instead.** Not as a rhetorical device: the substitution is the test. "Users want CSV export" survives a prioritisation meeting; "Dana wants CSV export" gets asked "why?" — which is the question that was skipped.

### 3.4 The three cases where n=1 is sufficient

1. **A contractual commitment** — somebody already promised it. Then this is not a product decision; it is a delivery obligation, and the brief records who promised what, when, and under which contract.
2. **A regulatory obligation** — with the clause cited, not paraphrased.
3. **An incident** — the system already did the wrong thing. This is a defect, and it leaves discovery immediately for `references/workflow.md` §6, not for SPECIFY.

A fourth is legitimate but must be labelled honestly: **one account large enough to matter commercially.** Build it if you decide to — but write the decision as "we are building this for `<account>`, which is `<x>`% of revenue, renewing `<date>`", not as a user need. The label is what stops the same request being cited next quarter as evidence of a market.

### 3.5 The evidence ledger

Every claim in the brief cites an `EV-###`. An `EV` row has four fields and all four are load-bearing:

```
EV-001  Finance team's own close time log — 6h 10m median per period across the last three
        closed periods (2026-04, 2026-05, 2026-06).
        Source:      R. Okafor, finance ops lead — spreadsheet shared 2026-07-02
        Kind:        self-reported measurement (not instrumented)
        Falsified by: an instrumented measure showing < 2h, or close being dominated by a
                      different step
```

Source, date, kind, and **what would falsify it**. The last field is what separates evidence from decoration: a claim nobody can imagine being wrong is a belief. Where the brief needs a fact it does not have, use the vocabulary this skill already has (`references/requirements.md` §8): `ASM-###` if you are proceeding as though it is true and can name who is wrong if it is not, `OQ-###` if you are not proceeding. Those IDs are allocated **here**, in the brief, and carry into `spec.md` unchanged — IDs are stable forever (SKILL.md §4), so they are allocated at the earliest artefact that needs them, which is this one.

## 4. Sizing the opportunity — what a small team can actually do

The purpose of sizing is **not** a number to put in a slide. It is to find out whether the opportunity is plausibly worth a team-month, and to discover which single input the answer depends on. A model that takes a week is a worse tool than one that takes twenty minutes, because the twenty-minute one gets redone when the inputs change.

### 4.1 Four numbers

```
population  ×  frequency  ×  unit cost  ×  realistic capture
```

For 042: **4 analysts × 12 closes/year × 6h 10m × ~70% of that time plausibly removed** ≈ 200 analyst-hours/year, plus ~36h/year of engineering interrupt (EV-002). State it as one line of arithmetic in the brief, with each input carrying its `EV-###` or a visible `?`.

### 4.2 Bands, not points

Write **order of magnitude with an explicit range**: "tens, not hundreds, of analyst-hours per year". A point estimate invites an argument about the second digit and hides which digit is guessed. A range invites the right argument: _which end is it, and what would tell us?_

### 4.3 The sensitivity rule

Name the **one input that, if wrong by 10×, flips the decision**. In 042 that is capture — if the analysts still have to re-key because the ledger format differs, capture is near zero and the whole case collapses. That input is the thing you go and measure before writing a spec, and it is usually cheap to measure precisely because it is the thing nobody checked.

An input nobody can bound becomes an `OQ-###`, and `references/workflow.md` §12's spike is the instrument: a timeboxed question with a decision as its deliverable, numbered in the reserved `T-90x` block.

### 4.4 The cost side, which is where small teams get hurt

Build cost is the number everyone estimates and the one that matters least, because it is paid once. The costs that are paid forever:

| Carrying cost         | Ask                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Support and interrupt | Who answers the questions this creates, in what volume?                                                                                           |
| On-call surface       | Does it add a thing that can page someone at 3am?                                                                                                 |
| Migration debt        | Does it create data whose shape you must maintain a path away from?                                                                               |
| Constitutional cost   | Does it add a deployable unit or a datastore? That is the Article V simplicity budget, and it is a permanent draw (`references/governance.md` §3) |
| Contract cost         | Does it publish an interface an external consumer will depend on? That is one-way (§5.2, S13)                                                     |
| Cognitive cost        | One more thing in the product every future user must scan past                                                                                    |

A team of four can hold a small number of permanently-carried things. Sizing that ignores carry produces a roadmap that is affordable to build and unaffordable to own — which is the state most small teams are actually in when they say they are slow.

### 4.5 When you cannot size it

Say so, in the brief, in one line. An unsizeable opportunity is not automatically small — it is _unmeasured_, and the honest move is to fall back on the axes that do not need a number: cost of delay shape (§5.1), reversibility (§5.2), and what breaks if we do nothing (§5.3). What you may not do is invent a number to make the brief look complete; invented numbers survive into slides and are quoted back as facts a quarter later.

## 5. Prioritisation that survives contact with a stakeholder

A ranking loses an argument when it rests on a score the stakeholder never agreed to. It survives when it rests on **three facts and one ordering rule** they can each check: what it costs to wait, how hard it is to undo, and what breaks if nobody does it.

### 5.1 Cost of delay — the shape matters more than the size

Cost of delay is what you lose per unit of waiting. Its **shape** decides the ordering more than its magnitude does:

| Shape                   | Looks like                                                                                         | Ordering implication                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Flat / standing**     | A steady bleed: 200 analyst-hours a year, every year                                               | Competes purely on rate ÷ effort; it will still be there next quarter, and that is the point — it accrues                |
| **Deadline / expiring** | Zero cost until a date, then the full cost at once — a regulation, a contract, a partner's cutover | Outranks flat curves of larger annual size, and the ordering question becomes "what is the last responsible start date?" |
| **Decaying**            | A market window, or a migration that gets more expensive as data grows                             | The cost of waiting is the cost of the _option_ closing; state when it closes                                            |
| **Step**                | Nothing until a threshold — a capacity ceiling, a plan limit, a table that will not fit            | Find the threshold and the current distance to it. Then it is a deadline curve with an unknown date                      |

CD3 — cost of delay divided by duration — orders a queue correctly _when the costs are in the same units and the durations are real_. Applied to invented numbers it produces an argument with the shape of arithmetic, which is worse than no arithmetic because it is harder to contradict. Use the shapes; use the division only when both inputs cite evidence.

### 5.2 Reversibility as a first-class axis

Not a tiebreaker. An axis, because it sets **how much evidence the decision requires**.

| One-way (hard to undo)                                                                       | Two-way (cheap to undo)                      |
| -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| A migration that drops or reshapes data you cannot reconstruct                               | An internal flag, a job you can switch off   |
| A contract published to an external consumer (S13, `references/governance.md` §7)            | An additive optional field                   |
| Pricing, packaging, a plan limit                                                             | Copy, layout, a default                      |
| A promise made to a named customer                                                           | An experiment behind a flag with a kill date |
| A security or privacy boundary — a new PII field, data crossing a jurisdiction, a new egress | A report nobody has bookmarked yet           |
| An identifier or URL other systems will store                                                | An internal tool with two users              |
| A public announcement, a changelog entry, documentation                                      | A prototype with a deletion date             |

The rule: **required evidence scales with irreversibility, not with size.**

|             | Weak evidence                                                            | Strong evidence                                             |
| ----------- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **Two-way** | Build it small and learn — this is the cheapest information you will buy | Build it                                                    |
| **One-way** | **Do not build it.** Buy the evidence first, at any expected value       | Build it, with the full loop (`references/workflow.md` §11) |

The bottom-left cell is the one that costs organisations the most, and it is always defended the same way: the expected value is large. Expected value is the wrong instrument for a bet you cannot re-run.

### 5.3 "What breaks if we do nothing?"

The single question that ranks better than any score, because every answer is checkable and each implies a different next step.

| Answer                                           | What it means                           | Next step                                                                               |
| ------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------- |
| "Nothing"                                        | This is a preference, not a problem     | Decline, and log it (§6.3). Said out loud, this answer closes most roadmap items        |
| "A slow bleed"                                   | A flat cost-of-delay curve              | Quantify the rate (§4.1); it competes on rate ÷ effort                                  |
| "A cliff, on `<date>`"                           | A deadline curve                        | Find the last responsible start date; it outranks flat curves                           |
| "It is already broken and we are paying"         | Not discovery — a defect or an incident | `references/workflow.md` §6, with the violated requirement ID named                     |
| "A competitor will take the segment"             | A claim, not an answer                  | Demand the evidence class (§3.1). Usually returns to "nothing" or to a lost-deal record |
| "We will not be able to say yes to `<customer>`" | A commercial decision                   | Legitimate — label it as one (§3.4), with the account and the renewal date              |

### 5.4 The ordering conversation

Rank **pairwise against the current number one**, never by assigning global scores. "Is this more urgent than the thing we are currently doing, and why?" is answerable by a stakeholder in a sentence; "is this an 8 or a 6 on impact?" is not, and the number will be negotiated rather than reasoned.

**Nothing enters the ordered list without naming what leaves it.** A list where everything is P1 is an unsorted list with a decoration; a stakeholder who cannot name what to drop has not yet made a request, they have made a wish. This is the same discipline S14 applies downstream — scope is never silently absorbed — applied one level up, before the scope exists.

| Framework      | Good for                                       | Failure mode                                                                   |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| **RICE**       | Comparing many similar-shaped, reversible bets | Reach and impact are usually guessed; confidence multiplies a guess by a guess |
| **WSJF / CD3** | A queue of same-unit costs with real durations | Invented cost of delay; durations that are aspirations                         |
| **MoSCoW**     | Bounding a _single_ agreed capability          | Everything becomes Must; it has no way to express "not at all"                 |
| **This file**  | Deciding whether to start                      | Slower; it requires someone to actually go and get evidence                    |

None of them is a substitute for §5.3. Use a framework to _order things you have already decided are worth doing_; use discovery to decide that.

## 6. Non-goals, and the decision not to build

### 6.1 Two different kinds of non-goal

`assets/SPEC.template.md` §2.2 already has a non-goals table, and it is the most valuable section in that document. It is not this one.

|          | Discovery non-goal                                                    | Spec non-goal (`spec.md` §2.2)         |
| -------- | --------------------------------------------------------------------- | -------------------------------------- |
| Excludes | Whole alternative responses to the problem                            | Boundaries inside an agreed capability |
| Example  | "Not fixing the ledger format" · "Not a self-serve reporting product" | "Not scheduled recurring exports"      |
| Read by  | Whoever asks next quarter why we did not do the other thing           | The G1 reviewer, to bound scope        |

Both belong in the brief's §6 and only the second kind crosses into `spec.md` (§9).

### 6.2 The five legitimate outcomes

Discovery has exactly five, and four of them are not "build":

| Outcome                   | When                                                                               | What it produces                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **BUILD**                 | Evidence supports the problem; the bet's reversibility matches its evidence (§5.2) | A `spec.md` — proceed to SPECIFY                                                       |
| **BUY**                   | The problem is real and generic                                                    | A procurement decision and an integration brief; often still a small spec for the seam |
| **CHANGE A PROCESS**      | The cost is in how people work, and software would ratify it                       | A written process change with an owner; no code                                        |
| **DECLINE**               | No problem, no evidence, or one-way with weak evidence                             | A declined-register entry with a reversal trigger (§6.3)                               |
| **DEFER, WITH A TRIGGER** | Real problem, wrong moment                                                         | A named, checkable trigger and a date to look again                                    |

**A deferral with no trigger is a decline that nobody has the nerve to say.** Write the trigger as a condition someone could observe — "when a third independent account reports it", "when close exceeds 8h", "when the account renews" — not as "next quarter".

### 6.3 The declined register

The highest-leverage artefact in this whole file, and the cheapest: a list of what was decided against, why, and what would reverse it.

```
2026-07-09  Self-serve invoice export for all roles
  Decision:  declined for now — the request came from one account (EV-004); the cost it
             removes for them is real, for everyone else unmeasured.
  Reverses:  a third independent account, or >20 support tickets tagged `export` in a quarter.
  Asked by:  Sales (K. Brandt). Revisit owner: product.
```

Without it, the same idea returns every quarter and is re-litigated from zero, and the person who raised it reasonably concludes nobody listened. With it, the answer to "why aren't we doing X?" is a link and a trigger, which is a conversation that takes one minute and preserves the relationship. **Declines are never deleted**, exactly as withdrawn requirements are tombstoned rather than removed (SKILL.md §4).

## 7. Failure modes

Each is a mechanism the process itself creates, not a lapse of discipline. Their downstream twins are in `references/anti-patterns.md`.

### The solution arriving pre-decided

**Symptom** — The brief's problem statement contains the solution's noun. Every alternative in §6 is a strawman. The evidence section cites people asking for _the feature_, not people describing _the cost_.
**Mechanism** — Whoever wrote it already knows what they want to build, and a problem statement is the required form for getting it approved. Working backwards from a known answer is faster and feels more concrete than the reverse (the same mechanism as _The HOW leak_, one stage earlier).
**Cost** — Discovery becomes a ritual that can only produce yes. The one decision the gate exists to make can never be taken, so the gate costs time and returns nothing.
**Repair** — Delete the solution noun from the statement and re-derive: who fails to do what, today, at what cost (§2.2). If nothing survives the deletion, there was no problem — only an idea.
**Prevention** — GD requires two alternatives that were genuinely considered, each with the reason it was rejected — the same rule PLAN applies to technology choices: _a choice with no rejected alternative was not a decision, it was a default_ (SKILL.md §6).

### The retrofitted metric

**Symptom** — `SC-001` was written after the implementation existed, and it measures something the implementation happens to move: exports created, page views, adoption of the new screen.
**Mechanism** — Success criteria are demanded at G1, by which point the shape of the solution is known. The easiest measurable number is an output of the thing just built, and it will rise whether or not anyone is better off.
**Cost** — The capability cannot fail. The team loses the only feedback that would have told it to stop, and the vanity number gets cited as proof that the next similar bet is worth taking.
**Repair** — Ask what number would have moved **before** you built anything, in the world, if the problem had been solved by magic. That is the success criterion. The existing one is at best a health check.
**Prevention** — Allocate `SC-001` **in the brief**, before any requirement exists (§9). Its baseline is measured from the workaround (§2.2). `references/acceptance.md` §7 catches the remainder at G1 — but by then it is a repair, not a prevention.

### The stakeholder request that is really a missing permission

**Symptom** — The request names a report, a screen or an operation that already exists somewhere in the product, or that one specific person performs by hand on request.
**Mechanism** — The requester cannot do a thing they are already entitled to do. The blocker is a role, a flag, a config value, or a colleague who is a bottleneck — but "build me X" is a request the organisation knows how to process, and "give me access to X" is not.
**Cost** — A capability's worth of build, support and permanent carry, to route around an access-control decision that was a one-line change and a conversation.
**Repair** — Ask the two questions in the brief's §1: _who can do this today?_ and _what stops you from asking them?_ If the answer is a permission, a role or a queue, the work is a permission change, not a capability.
**Prevention** — Those two fields are mandatory in `assets/PROBLEM-BRIEF.template.md`. They take ninety seconds and they close a surprising share of requests.

### The roadmap item nobody can state a user for

**Symptom** — A line on the roadmap — "Reporting v2", "Platform hardening", "Notifications" — that has survived three quarters. Asked who is asking, nobody can name a person, an account or a query.
**Mechanism** — The item entered as a theme during planning, where themes are the unit. Themes cannot be declined because there is nothing concrete to decline, and their vagueness reads as strategic rather than unfinished.
**Cost** — It occupies a slot, absorbs work whose value is never tested, and the eventual spec inherits a problem statement reverse-engineered from whatever was built.
**Repair** — Force the name: which population, doing what, evidenced how (§3.3). Either a real brief falls out — often two or three, and they should be separate capabilities — or the line is declined and logged (§6.3).
**Prevention** — GD applies to roadmap lines, not only to requests. Anything with a slot has a brief, or it has no slot.

### The loudest account

**Symptom** — Priority correlates with the volume of the requester, not the size of the population. Evidence sections cite one customer name repeatedly across several briefs.
**Mechanism** — Escalation is a real signal — of escalation. It reaches the people who allocate slots, and it arrives with urgency attached; quiet, larger populations send nothing.
**Cost** — The product bends toward one account's workflow, which is a stable state that is hard to leave, and the unmeasured majority churns without ever filing a ticket.
**Repair** — Run the §3.3 substitution: replace "users" with the account name throughout, then decide again. If the answer is still yes, it is a commercial decision — write it as one (§3.4).
**Prevention** — The `EV-###` ledger makes the concentration visible: every claim carries its source, so three claims from one source stop reading as three.

### Discovery theatre

**Symptom** — Six weeks of interviews, a synthesis deck, and a decision that was taken before the research started. Or: a brief per item, all filled the same afternoon, all concluding BUILD.
**Mechanism** — The mirror of _Spec theatre_. Once "has a brief" is measured, writing the brief is the cheapest way to comply, and research that could change the plan is riskier than research that confirms it.
**Cost** — Full cost, zero information, plus the credibility loss that makes the next genuine research request harder to fund.
**Repair** — Before starting any research, write down **what result would change the decision**. If no result would, do not do the research; take the decision and log it.
**Prevention** — A GD that sometimes says no. A discovery gate with a 100% BUILD rate over a quarter is measuring nothing, for exactly the reason `references/anti-patterns.md` § _The rubber-stamp gate_ gives.

## 8. When to skip discovery

| Situation                                                                      | Do                                                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| A defect: the system does the wrong thing against an existing requirement      | Skip. `references/workflow.md` §6 — the violated requirement ID _is_ the problem statement       |
| A contractual or regulatory obligation, clause cited                           | Skip the _whether_; keep §4.4 (carry) and §6 (non-goals). The decision is made; its shape is not |
| An incident mitigation                                                         | Skip. Ship, then retro-spec (`references/governance.md` §11)                                     |
| A one-line fix, a config change, copy                                          | Skip everything, including the spec (SKILL.md §12)                                               |
| A timeboxed spike whose output is a decision                                   | The spike _is_ discovery for one question — `references/workflow.md` §12, with an `OQ-###`       |
| A refactor with no behaviour change                                            | Skip. There is no user-visible problem; the constitution governs it                              |
| Anything that publishes a contract, moves money, touches PII, or migrates data | **Never skip** — these are the one-way cells of §5.2                                             |
| A roadmap line with a slot                                                     | Never skip (§7, _the roadmap item nobody can state a user for_)                                  |

The cost of a brief is 30–90 minutes. The symmetry with SKILL.md §12 holds: applying it to a config change is theatre; skipping it on a one-way bet is how a team spends a quarter well.

## 9. Handoff — the brief becomes the spec's inputs

Gate **GD** passes when the brief is complete and its decision is recorded. It does not renumber anything: G0–G5 keep their meanings and their IDs (SKILL.md §3), and GD sits between G0 and G1, blocking SPECIFY.

The brief is drafted at `specs/_discovery/<slug>.problem-brief.md`. **On BUILD**, the spec number is allocated (S1), the folder `specs/NNN-<slug>/` is created, and the brief moves into it as `problem-brief.md` — where `scripts/audit_spec.py` ignores it, because it is not one of the artefacts the harness judges. On any other outcome the brief stays where it is and its decision goes in the declined register (§6.3).

### 9.1 The mapping

| `problem-brief.md` field                                                    | Becomes                                                                                                  | Where                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| §1 Problem statement (five fields, §2.2)                                    | The first half of **Problem & why now** — verbatim, minus the evidence citations                         | `spec.md` §1                                                  |
| §1 Who can do this today / what stops them                                  | Discarded if answered (§7); otherwise context                                                            | —                                                             |
| §2 Cost of delay, shape and date (§5.1)                                     | The "why now" half of **Problem & why now**                                                              | `spec.md` §1                                                  |
| §3 Affected population and roles                                            | **Actors & stakeholders** — one row per role, including the non-users                                    | `spec.md` §3                                                  |
| §4 Evidence ledger `EV-###`                                                 | The **Source** column of the requirements it justifies, and Rationale lines                              | `spec.md` §5; `references/requirements.md` §1                 |
| §4 Today's workaround and its measured cost                                 | The **baseline** of `SC-001`                                                                             | `spec.md` §8                                                  |
| §5 Target outcome, instrument, window — allocated as `SC-001`               | **Success criteria**, ID unchanged; complete it to the six parts                                         | `spec.md` §8; `references/acceptance.md` §6                   |
| §5 Opportunity size and its arithmetic                                      | **Nothing.** Stays in the brief; re-read at G5 when `SC-001` is evaluated                                | —                                                             |
| §5 Reversibility and blast radius                                           | Chooses the loop depth; drives the NFR categories to interrogate (privacy, security, retention)          | `references/workflow.md` §11; `references/requirements.md` §4 |
| §6 Non-goals — boundary kind (§6.1)                                         | **Out of scope**, one row each, with why and where instead                                               | `spec.md` §2.2                                                |
| §6 Non-goals — alternative-response kind                                    | Stays in the brief; cited from `spec.md` §2.2 by one line                                                | —                                                             |
| §6 Constraints imposed from outside (a mandated format, a partner protocol) | The **Constraints** note, referenced from the requirements it binds — never embedded in requirement text | `spec.md`; `references/requirements.md` §7                    |
| §6 Assumptions `ASM-###`                                                    | **Assumptions**, IDs unchanged, "who is wrong if this is wrong" already filled                           | `spec.md` §10                                                 |
| §6 Open questions `OQ-###`                                                  | **Open questions & clarification register**, IDs unchanged                                               | `spec.md` §11                                                 |
| §7 Capability name (a noun phrase humans already use)                       | The **Capability** field and the folder slug `NNN-kebab-slug`                                            | `spec.md` header; S1                                          |
| §7 Decision, decider, date                                                  | **Owner** and **Status: draft**; the decider is the G1 product sign-off                                  | `spec.md` header; `references/governance.md` §5               |

### 9.2 What must not cross the handoff

The sizing arithmetic, the evidence corpus, the prioritisation argument and the rejected alternative _responses_. All four are decision material; `spec.md` is a definition, reviewed at G1 for testability and intent, and it goes stale the moment it carries a business case that was only true in July. Cite the brief from `spec.md` §1 in one line and leave the material where it is.

### 9.3 What discovery must not pre-empt

No `FR-###`, no `NFR-###`, no `AC-###.#`, no entities, no edge cases. Those are SPECIFY's output, and a brief that contains them has made the decisions G1 exists to review — with one reviewer instead of two, and before the actors were listed. The brief's job ends at `SC-001` and the problem statement.

### 9.4 Gate GD — the checklist

- [ ] The problem statement contains no solution verb and no solution noun (§2.1)
- [ ] The affected population is named with a count, or the requester is named instead (§3.3)
- [ ] Every claim carries an `EV-###` with source, date, kind and what would falsify it (§3.5)
- [ ] "What do they do today?" is answered, and its cost is measured or marked `unknown`
- [ ] "Who can do this today, and what stops the requester asking them?" is answered (§7)
- [ ] The opportunity is sized to an order of magnitude, with the sensitive input named (§4.3)
- [ ] The cost-of-delay **shape** is stated, with a date if it has one (§5.1)
- [ ] Reversibility is classified one-way or two-way, and a one-way bet has strong evidence (§5.2)
- [ ] "What breaks if we do nothing?" is answered in one of the six shapes (§5.3)
- [ ] At least two alternative responses were considered, each with why it was rejected (§6.2)
- [ ] `SC-001` exists — outcome, instrument, window — and its baseline is measured or is task T-001
- [ ] The decision is one of the five (§6.2), dated, with a named decider
- [ ] A DEFER carries an observable trigger; a DECLINE is in the register with a reversal condition (§6.3)
- [ ] Nothing in the brief is an `FR`, `NFR` or `AC` (§9.3)

Fourteen boxes, 30–90 minutes. If it takes a day, the capability is a portfolio (`references/workflow.md` §8) — split the problem, not the brief.

Related: `assets/PROBLEM-BRIEF.template.md` (the fillable form), `assets/SPEC.template.md` (where §9.1 lands), `references/requirements.md` §7–§8 (leakage, `ASM`/`OQ`), `references/acceptance.md` §6–§7 (success criteria), `references/workflow.md` §6, §11, §12 (defects, loop depth, spikes), `references/governance.md` §11 (when not to apply full SDD), `references/anti-patterns.md` (the downstream twins of §7).
