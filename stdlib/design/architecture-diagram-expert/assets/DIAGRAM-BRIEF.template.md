# Diagram brief — <name>

> **This diagram answers ******\*\*\*\*********\_\_\_\_********\*\********* for **\*\*\*\***\_\_\_\_**\*\*\*\***.\*\*
> (If this sentence cannot be finished, do not draw yet — D1.)

| Field                                                                                            | Answer |
| ------------------------------------------------------------------------------------------------ | ------ |
| Question (becomes the title + `question`)                                                        |        |
| Reader(s) and what they already know                                                             |        |
| Decision or action this diagram supports                                                         |        |
| Level / viewpoint (C4 level, network layer, runtime vs static, data vs control) — **one** (D2)   |        |
| Arrow meaning on this page (initiator / dependency, or data direction) — **one** (D4)            |        |
| In scope                                                                                         |        |
| Deliberately out of scope (and where it is shown instead)                                        |        |
| Destination (GitHub/GitLab Markdown, Confluence, slide, whiteboard, printed runbook, model repo) |        |
| Tool (decided by destination + editors — D12; Rule 0: existing convention first)                 |        |
| Who edits it next, with what                                                                     |        |
| Lifetime (one meeting / this release / life of the system)                                       |        |
| Source of truth (model file / diagram-as-code path) — never the picture (D8)                     |        |
| Owner · version · status (draft / proposed / current / deprecated) (D9)                          |        |
| Icons: provider set(s) used, from `scripts/icons.py search` — none guessed                       |        |
| Accessibility: where the long description lives; short alt text (D10)                            |        |
| Size budget: ≲ 20 elements; if more, which split (by scope or by level) (D7)                     |        |

## Element inventory

| id  | kind | name | technology | responsibility | parent | icon |
| --- | ---- | ---- | ---------- | -------------- | ------ | ---- |
|     |      |      |            |                |        |      |

## Relationship inventory

| from → to | label (verb phrase) | protocol :port | sync / async / data | encrypted | step | category |
| --------- | ------------------- | -------------- | ------------------- | --------- | ---- | -------- |
|           |                     |                |                     |           |      |          |

## Done when

- [ ] `archdiagram.py validate` — no errors; every warning fixed or justified below
- [ ] Rendered with the real tool and looked at (D11)
- [ ] `audit_diagrams.py` clean at `--fail-on warn`
- [ ] Review checklist passed (`assets/REVIEW.checklist.md`), including the 30-second and greyscale tests
- [ ] Source + export + long description committed side by side

Justified warnings:
