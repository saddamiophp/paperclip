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
| `handing_over` → `workflow_drafting` | Workflow Automation Manager | Gets a `delivery_workflow` task (title "Plan delivery: …") with the approved SRD, the requirements and the team. It writes a `delivery-workflow` issue document: one JSON block of steps (`trigger`, `agent_task` with a workflow role, `parallel`/`join`, `approval`, `end`) and links. It creates no tasks. |
| `workflow_review` | Person | The workflow is imported into the project's workflow designer as a draft "Delivery" workflow. Positions and retries are filled in, and every agent step gets the company's agent for its role. The person opens it in the designer, edits steps, agents or order, and presses **Start delivery**, or asks for a redraft with feedback. |
| `building` | Workflow engine | The run files every step's task under one "Deliver …" issue, assigned to the step's agent. Approval steps (always one before production) show on the project page with Approve and Reject buttons. |
| `delivered` | Workflow engine | The run reached an `end` step with outcome `completed`. The "Deliver" issue is closed and the retrospective starts. |

Projects handed over before delivery workflows keep their `handover` job: the manager creates and follows the subtasks itself, asks for the production release with a `factoryProductionRelease` approval linked to its task, and writes a `delivery-report`. The page shows these with the stages `building` and `delivered`. To move such a project to a delivery workflow, cancel its delivery task and press "Hand over again".

The server derives the stage from the records (`GET /companies/:companyId/projects/:projectId/factory/idea`). No stage is stored separately.

## Rules

- **One approval.** Approving the SRD also makes its requirements the approved baseline (`factory_spec.approved` with `via: "srd"`). The test plan, decisions and security records therefore trace to the same REQ keys. Agents never approve.
- **Stable keys.** The SRD prompt names the first key (for example REQ-004), so the SRD text and the imported keys match. Keys are never reused across drafts.
- **The SRD stands in for the SLD.** Handoff, decisions and security reviews accept an approved SRD when no SLD is approved.
- **One handover per approval.** Reading the page starts the drafting task once the SRD is approved. If the draft fails (no document, or a graph that cannot run: the reasons are on the job) or is cancelled, a person restarts it with `POST …/factory/idea/handover`. The same call with `{ feedback }` asks for a redraft. A redraft becomes a new version of the same workflow, so the designer keeps the history. Redrafting while a run is active is refused; cancel the run first.
- **Start fills agents by role.** `POST …/factory/idea/delivery/start` gives each agent step without an available agent the company's agent for its workflow role: business analyst → pm, researcher, general; product manager → pm, ceo, general; architect → cto, engineer; developer → engineer, cto; QA → qa, engineer; DevOps → devops, engineer; security reviewer → security, cto, engineer. If a role has nobody, the call returns 422 `missing_roles` with the roles, and the page tells the person to add an agent or choose one in the designer. The start then uses the same checks as a designer run (approved SRD, private-project membership), activates the workflow and starts a run whose trigger payload carries the handoff and the "Deliver" issue id. A failed, cancelled or rejected run returns the page to `workflow_review`.
- **No workspace, no delivery.** The drafting task starts only when the project has a workspace, so agents have somewhere to write code. A person sets it on the SRD or Delivery step: a local folder (`local_path` with `cwd`) or a repository (`git_repo` with `repoUrl`; `owner/name` becomes a GitHub URL). It is saved through Paperclip's project workspace API as the primary workspace. The prompt names the workspace and asks for project setup as the first step. For a legacy handover already running, `POST …/factory/idea/workspace-ready` posts the workspace on the delivery task and wakes the manager.
- **Agents are picked by role.** The drafter is the first active agent with role `cto`, then `pm`, `researcher`, `ceo` or `general`. The manager is the first with role `pm`, then `ceo`, `cto` or `general`. Paused agents are skipped. An `agentId` in the request overrides the pick.
- **Human gates.** The SRD approval starts planning, Start delivery runs the reviewed workflow, and the workflow's release approval lets it ship.
- **Records start on their own.** Approving the SRD also starts the test plan (QA role, falling back to engineer, then cto) and the security review (security role, falling back to cto, engineer or devops), once per approval. Design (designer role) and decisions (cto role) start on demand. No record asks you to choose an agent.
- **No separate test plan approval.** The release check "Test plan covers every must-have requirement" passes with an approved plan, or with a written plan that covers every must-have. The checks that every must-have passes its tests and nothing fails still apply. The production release card shows these checks live, so the release sign-off is where the tests are reviewed. Submitting the plan for its own approval is still possible, for stricter QA.
- **SRD versions are comparable.** Each SRD version is the drafting agent's `srd` document on its own task, kept by Paperclip's document revisions, so there is no separate copy. `GET …/factory/idea/srd/versions` lists them, newest first, with the change request each one answers. The page shows the requirements added, removed and changed between any two versions, matched by title because keys are reassigned on every draft. "Compare the text" opens Paperclip's document diff.
- **Delivery records are optional.** Tests, Security and Release (plus the optional Design and Decisions) sit under "Delivery records" on the project page. They show what agents report as they deliver. Nothing in the flow waits on them. The hand-built Workflow tab was removed: the manager drafts the delivery workflow, and the page links to it in the designer. Release readiness requires the SRD, not an SLD.

## After the handover

These parts reuse what Paperclip already provides. The Factory adds only the prompts, the links between records, and the cards on the project page.

- **Team gaps (hire approvals).** With a delivery workflow, a step whose role nobody fills blocks Start until an agent is added (above). With a legacy handover, if the work needs a role the team lacks, the manager asks for it with Paperclip's `POST /companies/:companyId/agent-hires`, linked to its delivery task through `sourceIssueIds` and inheriting its runtime (`inheritRuntimeFrom: "caller"`). It never creates agents directly. The board approves or declines the hire on the project page ("Team requests") or in Approvals. The Command Center shows pending hires as kind `hire`.
- **DevOps steps act first.** Every step with the DevOps role gets operating instructions: inspect the connected GitHub and Vercel tools, do the work, read it back to verify, follow checks and deployments, and keep an `infrastructure-changes` document on the task. The agent asks a person once, naming the exact permission, and only for account-owner authorization, a security approval, a paid plan, or a secret. It never approves a held workflow run or loosens a protection. The tools and their audit are Paperclip's connections ([GitHub](../../doc/connections/GITHUB.md), [Vercel](../../doc/connections/vercel.md)).
- **Project spend (budgets).** The Delivery card shows the project's spend from Paperclip's cost ledger (`costs/by-project`). If the project has a budget policy (`budgets/overview`), it also shows this month's spend against that budget. "Set a budget" opens the project's existing Budget tab. Hard stops and alerts are Paperclip's own; the Factory does not add a second budget.
- **Lessons learned (skills).** Once delivery is done (the run completed, or the legacy delivery task is done), the manager gets a retrospective task, once per delivery (job kind `retrospective`, migration 0532). It writes a `factory-retrospective` document: lessons, plus a JSON block of up to 10 proposed skill changes. It then asks for a `request_board_approval` with the `factoryLearning` marker. After approval, it applies the changes through Paperclip's skill APIs. Every change becomes a new skill version, so restoring a version in Skill Studio is the rollback. Proposals may never touch permissions, budgets or approval rules. The page shows the proposals while the board decides. A failed or cancelled retrospective is restarted with `POST …/factory/idea/retrospective`.

Not rebuilt, because Paperclip already has them: Jira and Figma (connected apps), scheduled work (routines), watchdogs and recovery (enforced outcomes), skill evals (Skill Studio), and the approval inbox.

## API

| Method | Path (under `/companies/:companyId/projects/:projectId/factory`) | Body |
| --- | --- | --- |
| GET | `/idea` | |
| POST | `/idea` | `{ idea, agentId? }` |
| POST | `/idea/answers` | `{ answers: { q1: "…" }, agentId? }` |
| POST | `/idea/srd/revise` | `{ feedback, agentId? }` |
| POST | `/idea/handover` | `{ feedback? }` |
| POST | `/idea/delivery/start` | |
| POST | `/idea/retrospective` | |
| GET | `/idea/srd/versions` | |
| POST | `/idea/workspace-ready` | |

Approving uses the existing `POST …/factory/documents/srd/submit` and then `POST /approvals/:id/approve`.
