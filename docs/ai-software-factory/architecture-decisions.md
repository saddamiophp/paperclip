# Architecture decision records (Module 5)

Module 5 gives each Factory project a log of architecture decisions (ADRs). AI agents draft decisions from the approved SLD and people approve them. Delivery agents then build within the decisions that are in force.

```
Approved spec + approved SLD ──► AI drafts decisions (ADR-###) ──► people review ──► board approves the log
      ──► project workflow runs; every agent task gets the decisions in force
      ──► a later decision supersedes an old one ──► approved ──► agents get the new one
```

## Decisions

A decision has:

| Field | Purpose |
| --- | --- |
| title | A short name, such as "Use PostgreSQL for transactional data". |
| context | The forces and constraints behind the choice. |
| decision | What was chosen. Required. |
| consequences | Trade-offs and follow-up work. |
| alternatives | Up to 10 options that were considered, each with the reason it lost. |
| requirementKeys | Optional links to the `REQ-###` keys the decision serves. |
| supersedesKey | The approved decision this one replaces, if any. |

Each decision has a stable key: `ADR-001`, `ADR-002` and so on. A key is never reused. A project can have at most 300 decisions.

A decision has one of three statuses:

| Status | Meaning |
| --- | --- |
| new (draft) | Not approved yet. You can edit or delete it. |
| in force (approved) | Approved and binding. **It can never be edited or deleted.** |
| superseded | Replaced by a later approved decision. The record shows which decision replaced it. |

To change a decision that is in force, use **Supersede**. It creates a new draft pre-filled from the old decision. When the board approves the log, the old decision becomes *superseded*. Until then it stays in force. Only one draft can replace a given decision at a time.

## AI drafting

On the **Decisions** tab, *Generate with AI* starts a drafting task. It needs an **approved specification** and an **approved SLD**.

The agent is given:
- the approved SLD;
- the approved requirements;
- the decisions already in force;
- the current drafts and the reviewer's feedback, when it regenerates.

The agent writes an issue document with the key `decisions`. The document ends with a JSON block:

```json
{ "decisions": [{ "title": "…", "context": "…", "decision": "…", "consequences": "…",
  "alternatives": ["…"], "requirementKeys": ["REQ-001"], "supersedes": null }] }
```

The import does the following:
- A decision without a title or decision text is dropped.
- Unknown requirement keys are removed.
- A `supersedes` key is dropped, with a warning, unless it names a decision in force that no other decision in the draft is replacing.
- The draft replaces the current **new** decisions only. Decisions in force are never touched.

## Approval gate

| Rule | Detail |
| --- | --- |
| Submit | Needs an approved specification and at least one new decision. Every requirement key must be in the approved baseline. |
| In review | New decisions are locked. An edit returns 409. |
| Approved | New decisions come into force, the decisions they supersede become superseded, and the log version goes up by one. |
| Rejected | The log returns as *changes requested*, with the reviewer's note. |

The approval lists every new decision and any decisions it replaces. The Command Center shows the number of decisions in force for each project, plus a next step when decisions are waiting.

## Handoff to agents

Decisions are **optional** for a workflow run, like the test plan. When the log has been approved at least once:

- the run's handoff carries `decisionsVersion`;
- every agent task gets a `decisions` document holding **only the decisions in force**;
- the task brief tells agents to follow the decisions, and to propose a change in a comment instead of departing from one.

Drafts and superseded decisions are never sent to agents.

## API

All routes are under `/api/companies/:companyId/projects/:projectId/factory/`. They check company and project access and log every change to the activity log.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `decisions` | The log, its decisions and a summary (in force, new, superseded). |
| POST | `decisions` | Create a decision. Set `supersedesKey` to replace one that is in force. |
| PATCH / DELETE | `decisions/:decisionId` | Edit or delete a **new** decision. |
| POST | `decisions/submit` | Submit the new decisions for board approval. |
| POST | `generation/decisions` | Start an AI draft `{ agentId, feedback? }`. |

## Data

| Table | Holds |
| --- | --- |
| `factory_decision_logs` | One row per project: status, the next ADR number, the approval, and the approved version. |
| `factory_decisions` | The decisions, with `supersedes_key`, `superseded_by_key` and their status. |

The migration is `0527_factory_architecture_decisions.sql`. It also adds `decisions` to the generation job kinds.
