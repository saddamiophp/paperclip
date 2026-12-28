# AI drafting, SDLC documents and project workflows (Module 3)

Module 3 turns the Factory into a gated pipeline: AI agents draft, people approve, and only approved documents reach the delivery agents.

```
Brief ──► AI drafts intake + requirements ──► people review ──► board approves intake + spec
      ──► AI writes SRD + SLD ──► people review ──► board approves each document
      ──► project workflow runs; every agent task gets the approved SRD, SLD and requirements
```

## How AI drafting works

A draft is a normal Paperclip task assigned to the agent you pick. Its run, cost and output are visible on that task, and budgets apply as usual.

1. **Start a draft.** On the project page, *Generate with AI* creates a task in the project with a full brief for the agent. The brief holds the client brief, the questionnaire, the current draft when regenerating, and reviewer feedback. One draft of each kind can run per project at a time.
2. **The agent delivers.** The agent writes its result as an issue document on its own task, then marks the task done:
   - Intake and specification use the key `factory-intake-spec`. The document is markdown and ends with a JSON block holding `answers` and `requirements`.
   - SDLC documents use the keys `srd` and `sld`, one markdown document each.
3. **Import.** The next read of the project imports the result as a draft. Reads happen when the page polls every 5 seconds while a draft runs, and when the Command Center loads. The job row is locked during the import, so a result is imported exactly once.
   - Bad answers or requirements are dropped with a warning rather than failing the whole draft.
   - A task that finishes without the document, or is cancelled, marks the draft failed and shows why.
4. **Regenerate.** You can generate again with feedback ("What should change?"). A new specification draft replaces the requirement set. Keys keep counting up (REQ-003, …), so a key is never reused.

Agents never approve anything. The intake, specification, SRD and SLD all go through board approvals.

**Private projects.** The drafting agent must be one of the project's access members, otherwise it cannot read its own task. Starting a draft with a non-member agent is refused with a clear message. Add the agent to the project's access list, or make the project open.

## Approval gates

| Gate | Rule |
| --- | --- |
| Specification | Submitting needs a **submitted intake**: the board approves the intake and the requirements together. |
| SRD / SLD generation | Needs an approved specification (baseline v1 or later). It is written from the approved baseline, not the draft. |
| SRD and SLD | Each is submitted and approved separately. Editing a document after approval starts a new draft. Agents keep receiving the **approved** version until the new one is approved. |
| Workflow run | Needs the specification, SRD and SLD all approved. Every agent step also needs an assigned agent; for a private project, every one of those agents must be a member. |

## Project-based workflows

Workflows belong to a project. The sidebar's *Workflow templates* page holds company templates only; templates cannot run.

- On the project's **Workflow** tab, create the project's workflow in one of two ways:
  - from a built-in template (*Web application*, *Mobile application*, *API service* or *Lean build*). The template that fits the approved intake is marked;
  - by copying a company template.
- The designer opens on that workflow (`/factory/projects/:projectId/workflows/:workflowId`). Assign an agent to each step, save, activate and run.
- When a run starts, it records which approved versions it was handed. Each agent task it creates is filed in the project, and carries three documents: `srd`, `sld` and `requirements`, the approved text. A note in the task explains them.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/companies/:companyId/projects/:projectId/factory/generation` | Latest draft job of each kind (imports finished ones) |
| POST | `…/factory/generation/intake-spec` | `{ agentId, brief, feedback? }`: start the intake and specification draft |
| POST | `…/factory/generation/sdlc-docs` | `{ agentId, feedback? }`: start the SRD and SLD draft |
| GET | `…/factory/documents` | SRD and SLD with status, version and approval |
| PUT | `…/factory/documents/:kind` | `{ body, expectedVersion }`: edit (`kind` = `srd` or `sld`) |
| POST | `…/factory/documents/:kind/submit` | Submit for board approval |
| GET | `…/factory/handoff` | Whether the approved pack is complete, and its versions |
| GET | `…/factory/workflow-templates` | Built-in templates, with the one that fits the project marked |
| POST | `…/factory/workflows` | `{ templateId? , fromWorkflowId?, name? }`: create the project's workflow |
| GET | `/companies/:companyId/factory-workflows?projectId=` | A project's workflows (without `projectId`: company templates) |

## Data

The migration is `0525_factory_ai_generation`.

- `factory_generation_jobs`: one row per draft. It records the task, agent, status (`running` / `imported` / `failed` / `cancelled`), warnings and result. Only one running job of each kind is allowed per project.
- `factory_project_documents`: one row per project and document kind. It holds the editable body, the version (bumped on every change), the approval, and the approved version and text.
- `factory_project_intakes.brief`: the client brief the drafts are written from.
- `factory_workflows.project_id`: the owning project, or null for a company template.
