# Idea to delivery

A project goes from an idea to deployed software with three human steps: describe the idea, answer a few questions, and approve one Software Requirements Document (SRD). Agents do the rest.

## Flow

| Stage | Who acts | What happens |
| --- | --- | --- |
| `idea` | Person | Types the idea on the project page. |
| `questions_drafting` | Drafting agent | Gets an `idea_questions` task and writes up to 10 clarifying questions to the `factory-questions` issue document. Each question has suggested options and the assumption the agent will make if it is left blank. |
| `answering` | Person | Answers what they can. A blank answer uses the stated assumption. |
| `srd_drafting` | Drafting agent | Gets an `idea_srd` task and writes the `srd` document. The solution design and deployment are SRD sections, and the document ends with a requirements JSON block. |
| `srd_review` | Person | Approves the SRD, or asks for changes. Changes go back to the agent along with the current draft. |
| `srd_in_approval` | Board | The SRD has a pending `request_board_approval`. "Approve and hand over" opens the approval and approves it in one click. |
| `handing_over` → `building` | Workflow Automation Manager | Gets a `handover` task with the approved SRD, the requirements and the team list. It creates subtasks for the team, assigns them by role and keeps its task open until the software is deployed. |
| `building` (release) | Board | When the software runs on staging, the manager opens a `request_board_approval` linked to its delivery task (payload marker `factoryProductionRelease`) and sets the task to `in_review`. The project page shows the request with Approve and Reject buttons. Nothing is deployed to production before approval. |
| `delivered` | Workflow Automation Manager | Deploys to production, writes a `delivery-report` document and marks its task done. |

The server derives the stage from the records (`GET /companies/:companyId/projects/:projectId/factory/idea`). No stage is stored separately.

## Rules

- **One approval.** Approving the SRD also makes its requirements the approved baseline (`factory_spec.approved` with `via: "srd"`). The test plan, decisions and security records therefore trace to the same REQ keys. Agents never approve.
- **Stable keys.** The SRD prompt names the first key (for example REQ-004), so the SRD text and the imported keys match. Keys are never reused across drafts.
- **The SRD stands in for the SLD.** Handoff, decisions and security reviews accept an approved SRD when no SLD is approved.
- **One handover per approval.** Reading the page starts the handover once the SRD is approved. If the delivery task fails or is cancelled, a person restarts it (`POST …/factory/idea/handover`).
- **No workspace, no delivery.** The handover starts only when the project has a workspace, so agents have somewhere to write code. A person sets it on the SRD or Delivery step: a local folder (`local_path` with `cwd`) or a repository (`git_repo` with `repoUrl`; `owner/name` becomes a GitHub URL). It is saved through Paperclip's project workspace API as the primary workspace. The handover prompt names the workspace and makes project setup the first task. If delivery is already running, `POST …/factory/idea/workspace-ready` posts the workspace on the delivery task and wakes the manager.
- **Agents are picked by role.** The drafter is the first active agent with role `cto`, then `pm`, `researcher`, `ceo` or `general`. The manager is the first with role `pm`, then `ceo`, `cto` or `general`. Paused agents are skipped. An `agentId` in the request overrides the pick.
- **Two human gates.** The SRD approval starts delivery; the production release approval lets it ship.
- **Records start on their own.** Approving the SRD also starts the test plan (QA role, falling back to engineer, then cto) and the security review (security role, falling back to cto, engineer or devops), once per approval. Design (designer role) and decisions (cto role) start on demand. No record asks you to choose an agent.
- **No separate test plan approval.** The release check "Test plan covers every must-have requirement" passes with an approved plan, or with a written plan that covers every must-have. The checks that every must-have passes its tests and nothing fails still apply. The production release card shows these checks live, so the release sign-off is where the tests are reviewed. Submitting the plan for its own approval is still possible, for stricter QA.
- **SRD versions are comparable.** Each SRD version is the drafting agent's `srd` document on its own task, kept by Paperclip's document revisions, so there is no separate copy. `GET …/factory/idea/srd/versions` lists them, newest first, with the change request each one answers. The page shows the requirements added, removed and changed between any two versions, matched by title because keys are reassigned on every draft. "Compare the text" opens Paperclip's document diff.
- **Delivery records are optional.** Tests, Security and Release (plus the optional Design and Decisions) sit under "Delivery records" on the project page. They show what agents report as they deliver. Nothing in the flow waits on them. The hand-built Workflow tab was removed, because the manager plans the work. Release readiness requires the SRD, not an SLD.

## After the handover

These parts reuse what Paperclip already provides. The Factory adds only the prompts, the links between records, and the cards on the project page.

- **Team gaps (hire approvals).** If the work needs a role the team lacks, the manager asks for it with Paperclip's `POST /companies/:companyId/agent-hires`, linked to its delivery task through `sourceIssueIds` and inheriting its runtime (`inheritRuntimeFrom: "caller"`). It never creates agents directly. The board approves or declines the hire on the project page ("Team requests") or in Approvals. The Command Center shows pending hires as kind `hire`.
- **Project spend (budgets).** The Delivery card shows the project's spend from Paperclip's cost ledger (`costs/by-project`). If the project has a budget policy (`budgets/overview`), it also shows this month's spend against that budget. "Set a budget" opens the project's existing Budget tab. Hard stops and alerts are Paperclip's own; the Factory does not add a second budget.
- **Lessons learned (skills).** Once delivery is done, the manager gets a retrospective task, once per delivery (job kind `retrospective`, migration 0532). It writes a `factory-retrospective` document: lessons, plus a JSON block of up to 10 proposed skill changes. It then asks for a `request_board_approval` with the `factoryLearning` marker. After approval, it applies the changes through Paperclip's skill APIs. Every change becomes a new skill version, so restoring a version in Skill Studio is the rollback. Proposals may never touch permissions, budgets or approval rules. The page shows the proposals while the board decides. A failed or cancelled retrospective is restarted with `POST …/factory/idea/retrospective`.

Not rebuilt, because Paperclip already has them: Jira and Figma (connected apps), scheduled work (routines), watchdogs and recovery (enforced outcomes), skill evals (Skill Studio), and the approval inbox.

## API

| Method | Path (under `/companies/:companyId/projects/:projectId/factory`) | Body |
| --- | --- | --- |
| GET | `/idea` | |
| POST | `/idea` | `{ idea, agentId? }` |
| POST | `/idea/answers` | `{ answers: { q1: "…" }, agentId? }` |
| POST | `/idea/srd/revise` | `{ feedback, agentId? }` |
| POST | `/idea/handover` | |
| POST | `/idea/retrospective` | |
| GET | `/idea/srd/versions` | |
| POST | `/idea/workspace-ready` | |

Approving uses the existing `POST …/factory/documents/srd/submit` and then `POST /approvals/:id/approve`.
