# Project intake, specification and Command Center (Module 2)

Status: implemented
Branch: feature/ai-software-factory

## Scope

Module 2 adds the first steps of a Factory delivery: capture what the client needs in an intake questionnaire, turn it into requirements with stable identifiers and acceptance criteria, and get the requirements approved as the project's baseline. The Command Center shows every project's progress through these steps, plus the workflow runs and decisions in flight.

It extends Paperclip's existing projects and approvals. It does not add a separate project system or authorization path.

## Intake questionnaire

- One built-in questionnaire, versioned in `packages/shared/src/factory-projects.ts` (`FACTORY_INTAKE_QUESTIONNAIRE`, version 1). It has five sections: Product, Scope, Data and compliance, Quality and Delivery.
- Question types are a closed set: text, long text, single choice, multi choice, yes/no, number and date.
- Follow-up questions use `showIf`, which can only reference an earlier answer (`equals` or `includes`). The server evaluates no user-supplied logic. A question whose parent is hidden is hidden too.
- Saving validates the shape of each answer and rejects unknown questions. It drops answers to questions that are hidden or empty, so changing a branch leaves no stale answers behind.
- Submitting requires every visible required question. Editing a submitted intake returns it to draft.
- One intake per project (`factory_project_intakes`).

## Specification and requirements

- Requirements (`factory_requirements`) have a stable per-project key: REQ-001, REQ-002 and so on. Keys are never reused, even after a deletion, because the counter lives on the spec row. Later modules will link tests, decisions and Jira issues to these keys.
- Each requirement has a title, description, type (functional, non-functional or constraint), MoSCoW priority and a list of acceptance criteria.
- The specification (`factory_project_specs`) is approval-gated:

| Status | Meaning |
|---|---|
| draft | Requirements are editable. |
| in_review | Submitted. A `request_board_approval` approval was created and appears in Approvals; requirements are locked. |
| approved | The approved requirements are recorded as an immutable baseline snapshot (`approved_baseline`, `baseline_version`). |
| changes_requested | The approval was rejected (or a revision was requested); the reviewer's note is shown. Edit and resubmit. |

- Submitting needs a submitted intake (the board approves both together), at least one requirement, and at least one acceptance criterion on every requirement except "won't have".
- Module 3 adds AI drafting of the intake and requirements; see [ai-drafting-and-sdlc-handoff.md](ai-drafting-and-sdlc-handoff.md).
- Editing an approved specification reopens it as a draft. The previous baseline stays recorded until the next approval replaces it.
- A cancelled approval returns the specification to draft.
- The approval decision is applied when the specification or the Command Center is next read. It runs in one transaction under a row lock, so the outcome is recorded exactly once and no background poller is needed.

## Command Center

`/factory` lists active projects the user can read with:
- intake status and progress,
- specification status, requirement count and baseline version,
- the single next step (start intake, submit intake, write requirements, submit, waiting for approval, address feedback, approved).

It also lists Factory approvals waiting for a person (specification sign-offs and workflow approval steps) and workflow runs in progress.

Each project opens `/factory/projects/:projectId` with Intake and Specification tabs.

## API

All routes are company-scoped. Reads need company access and `project:read` on the project; private projects look absent to others. Writes are board-only. Every write is recorded in the activity log.

| Method | Path | Purpose |
|---|---|---|
| GET | `/companies/:companyId/factory/command-center` | Overview |
| GET | `/companies/:companyId/projects/:projectId/factory/intake` | Questionnaire, answers, status and progress |
| PUT | `/companies/:companyId/projects/:projectId/factory/intake` | Save answers as a draft |
| POST | `/companies/:companyId/projects/:projectId/factory/intake/submit` | Submit a complete intake |
| GET | `/companies/:companyId/projects/:projectId/factory/spec` | Specification, approval state and requirements |
| POST | `.../factory/spec/requirements` | Add a requirement |
| PATCH | `.../factory/spec/requirements/:requirementId` | Edit a requirement |
| DELETE | `.../factory/spec/requirements/:requirementId` | Delete a requirement |
| POST | `.../factory/spec/submit` | Submit the specification for approval |

Activity actions: `factory_intake.saved`, `factory_intake.submitted`, `factory_requirement.created|updated|deleted`, `factory_spec.submitted`, `factory_spec.approved`, `factory_spec.changes_requested`, `factory_spec.review_cancelled`.

Migration `0524_factory_project_specs.sql` creates the three tables. Each references its project through `(company_id, project_id)` so a row cannot point at another company's project.

## Not implemented yet

- AI drafting of requirements from intake answers (planned with approval-gated AI generation records).
- Company-specific or editable questionnaires (the built-in questionnaire is fixed per version).
- Mapping the spec approver to a business role (any board user can decide, as with workflow approvals).
- Starting a workflow from an approved specification (`project_created` triggers).
- Requirement history beyond the approved baselines.
