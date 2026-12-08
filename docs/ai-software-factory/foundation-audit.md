# AI Software Factory — Paperclip Foundation Audit

Date: 2026-12-08
Repository: https://github.com/saddamiophp/paperclip
Audited ref: master
Feature branch: feature/ai-software-factory

## Purpose

Record the verified Paperclip foundation and architecture decisions for extending it into an AI Software Factory. This is an audit and implementation plan, not a claim that the Factory features have already been implemented.

## Repository baseline

- Default branch: master
- Feature branch created from master: feature/ai-software-factory
- Root runtime policy: Node.js >=24.11.0
- Package manager: pnpm 9.15.4
- UI: React 19, React Router 7, Vite
- Database schema: Drizzle ORM with PostgreSQL
- Tests: Vitest and Playwright are present in the workspace scripts
- Local development guide says the app can run without manually provisioning PostgreSQL; pnpm dev starts the API at localhost:3100 and serves the UI through the API in dev middleware mode.

## Existing capabilities to reuse

| Need | Existing Paperclip foundation | Decision |
|---|---|---|
| Organization boundary | companies, company_memberships, principal_permission_grants | Reuse companyId and existing membership/grant authorization. |
| Project management | projects, project memberships/access members | Extend project records through related Factory domain data; do not create a parallel project system. |
| Agent organization | agents, reportsTo, agent permissions, adapters | Reuse the org chart, agents, adapters and permissions. |
| Work tracking | issues, issue relations, comments, work products | Represent executable work as Paperclip issues where appropriate. |
| Agent execution | heartbeat_runs, run events, execution workspaces, runner checkpoints | Reuse Paperclip's execution lifecycle and recovery. |
| Human approvals | approvals, issue_approvals, approval comments | Reuse for Factory approval gates and retain actor attribution. |
| Scheduling | routines, revisions, triggers and runs | Reuse for scheduled/recurring work, not as the graph workflow engine. |
| Activity/audit trail | activity_log and existing activity publication services | Reuse for user-visible audit events; verify append-only guarantees before treating it as a compliance ledger. |
| Skills and evaluations | Skill Studio, saved test inputs/runs/results and feedback | Reuse for agent procedure evaluation and versioning. |

## Workflow audit

### Existing workflow and pipeline models

- packages/db/src/schema/workflows.ts stores companyId, name, prompt, creator and timestamps. It is not a node/edge graph definition.
- server/src/services/workflows.ts gates workflow operations on the experimental Cases setting and performs authorization through the case mutation authorization path.
- packages/db/src/schema/pipelines.ts stores pipelines, ordered stages and explicit stage transitions. Stage kinds are constrained to working, review, done and cancelled.
- packages/db/src/schema/routines.ts supports recurring work, triggers, revisions, runs, concurrency policies and catch-up policies.
- cases and pipeline_cases provide case-oriented lifecycle structures, but the inspected schema does not establish a general-purpose visual graph workflow runtime.

### Decision

Build a dedicated, versioned Factory workflow model and execution service. Do not overload the existing prompt-only workflows or treat routines/pipelines as a complete graph engine.

The graph model should include:
- immutable workflow versions;
- typed nodes and directed edges;
- node configuration validated against node-type schemas;
- conditional and parallel routing;
- human approval nodes;
- retries, timeouts, cancellation and failure handling;
- execution records and per-node execution state;
- idempotency and safe resume after process restart;
- links to Paperclip company, project, issue, agent, approval and heartbeat run IDs.

The execution service should dispatch work through existing Paperclip issues, approvals, agents and heartbeat/run machinery. A second agent runtime or Temporal dependency is not justified by this audit alone. Revisit orchestration technology only if focused failure/recovery prototypes show a concrete gap in Paperclip's existing lifecycle.

## UI audit

- ui/package.json already includes @dnd-kit/core, @dnd-kit/sortable and @dnd-kit/utilities.
- The inspected UI package does not include @xyflow/react.
- @dnd-kit is useful for sortable and drag interactions, but a connected graph editor needs graph canvas, edges, zoom/pan and node handles. Evaluate a dedicated graph library such as React Flow in a small isolated prototype before adding it.
- The Command Center and Workflow Designer are governance-heavy first-party product surfaces. Prefer native Paperclip UI routes and server APIs rather than depending on the current plugin UI trust boundary.

## Plugin and Jira audit

- docs/specs/external-task-protocol.md is Draft v1 and explicitly describes provider-agnostic task synchronization.
- The protocol says connectors should reuse Paperclip issue checkout, heartbeat runs, execution workspaces, retries and recovery.
- The protocol is not a generic workflow engine.
- packages/plugins/sdk/README.md says the plugin SDK is suitable for local development and first-party examples, while the runtime deployment model is still early.
- Plugin UI runs as same-origin JavaScript and must be treated as trusted code, not as a frontend security sandbox. Runtime plugin installation is best suited to single-node persistent deployments today.

### Decision

Implement Jira as a connector/plugin where the protocol and connector APIs fit. Keep Factory workflow execution, approvals and core governance in trusted Paperclip server code. Do not claim full Jira OAuth, two-way sync or production readiness until those flows are separately implemented and tested.

## Authorization and governance

- Paperclip already has company memberships, principal permission grants, instance roles and a centralized authorization service.
- Its authorization model is more granular than a simple role enum.
- The five business roles in the Project Delivery Hub requirements (Product Owner/BA, Engineering Lead, QA Lead, Security Reviewer and Admin) should be mapped to existing permission keys and scoped grants.
- Do not add a second authorization path or bypass Paperclip's company boundary checks.
- AI-generated requirements, architecture, tests, security artifacts and design outputs must remain drafts until the appropriate human approval is recorded.

## Factory domain capabilities to add

The following are Factory product domains, not confirmed existing Paperclip schema features:

1. Intake questionnaires with conditional questions and saved answers.
2. Project specification and requirement records with stable requirement identifiers and acceptance criteria.
3. Technology decisions and architecture decision records.
4. Test plans, test cases, test runs and requirement-to-test traceability.
5. Threat models, security controls, scan findings and evidence.
6. Design briefs and versioned design artifacts.
7. AI generation provenance: prompt version, model, input hash, output and approval status.
8. Jira link/sync state with idempotency, conflict detection and field mapping.
9. Workflow graph definitions, immutable versions, executions and node-level run state.
10. Self-improvement proposals, evaluation evidence, approval and rollback history.

Before adding tables, inspect existing document, artifact, work-product and evaluation models to avoid duplicating a suitable existing abstraction. Use companyId and existing project/issue relations consistently.

## Self-improvement boundaries

The roadmap marks Skill Studio/evals/feedback as available, while Automatic Organizational Learning and Self-Organization remain planned. Factory implementation should therefore:
- collect structured feedback and failure/evaluation evidence;
- draft reusable playbook or skill improvements;
- run saved regression evaluations before proposing promotion;
- require human approval for organization-wide changes;
- preserve versions and rollback paths;
- never silently change agent permissions, budgets, autonomy limits or approval policy.

## Recommended delivery sequence

### Phase 0 — Audit and prototypes
- Complete schema/API/UI/auth/event lifecycle audit.
- Prototype graph editor interaction and serialized workflow schema.
- Prototype execution of a tiny workflow through Paperclip issues, approvals and agent runs.
- Prove pause, retry, failure, restart and resume behavior.

### Phase 1 — Factory foundation
- Add versioned workflow definitions and execution persistence.
- Add native Workflow Designer page and Command Center entry point.
- Add questionnaire and project specification domain.
- Add approval-gated AI generation records.

### Phase 2 — Delivery lifecycle
- Requirements, architecture decisions, Jira planning and sync.
- Testing strategy, test cases and traceability.
- Security checklist, findings and evidence.
- Design brief and downloadable artifacts.

### Phase 3 — Continuous improvement
- Evaluation dashboards and feedback capture.
- Improvement proposals with tests, approval and rollback.
- Bounded self-organization proposals.

## Risks and constraints

- Node.js >=24.11.0 is required by the current root package policy. Confirm the local Windows environment meets this before install/build.
- Full local build, database migration, browser and end-to-end tests have not been run by this remote source audit.
- The current plugin runtime trust and distribution limitations make it unsuitable as the sole home for core Factory governance.
- Do not introduce Temporal, Python services, a duplicate agent runtime or a duplicate task/project database without a demonstrated requirement.
- Paperclip's ROADMAP.md asks contributors to coordinate roadmap-level core work with the Paperclip community before submitting upstream contributions. This project is an independently maintained fork; keep its product changes isolated from upstream unless an upstream contribution is intentionally prepared.

## Source files inspected

- ROADMAP.md — 8a3e4144ca161e68fdce339ade5c0e7beaf1153b
- CONTRIBUTING.md — 4c05064c7c6540956d59cd0445a1d6aecc5ff4d7
- doc/DEVELOPING.md — 467cd207819c72208b204c4ac45955f7c1f05fd5
- packages/db/src/schema/index.ts — da81a9dca5d19e873424f7a1af602d5c55602da1
- packages/db/src/schema/companies.ts — 77105d823f7c06ef67ee3d52255adf58a38d36b1
- packages/db/src/schema/projects.ts — 6f9d4b1d97e11b8d2da924025e488db9fc872746
- packages/db/src/schema/agents.ts — 490596f154fbaba8001d832c490d85c232068f57
- packages/db/src/schema/issues.ts — 7a712df1fab9426675bb4fc7f7e0ff5b5e568f6a
- packages/db/src/schema/approvals.ts — 2e5213f904e5edf908e4cc23edf348c043c127e7
- packages/db/src/schema/issue_approvals.ts — 2bef640ea99855cd9e6e900b28a5d88ee530ff6c
- packages/db/src/schema/company_memberships.ts — 668023525c4a981fc142e2653abea1b6e976b9c2
- packages/db/src/schema/principal_permission_grants.ts — 279151f8442f14a97498c5e7f23ed8eec2dc1eb4
- packages/db/src/schema/pipelines.ts — 61b9cde2c1c78e08d4c00b148d5ecdad1d0a0ffc
- packages/db/src/schema/workflows.ts — 01c2c21a9167d73ac0e672d8dd7fdd629514bec8
- server/src/services/workflows.ts — b73b0ef049387f365e6cedcd04ea92a0883a8a71
- packages/db/src/schema/routines.ts — 20fb41488781f7466a86816cac61ead2909c8ec4
- packages/db/src/schema/cases.ts — 1e8fec6cd4fd4aef7c76ddf46cff58628a2fa723
- packages/db/src/schema/pipeline_cases.ts — ad077c405a712000651e248203e96e9f3a25e3be
- packages/db/src/schema/heartbeat_runs.ts — b56b7c6c7065bcb8cc3c3c24629573b53ed9cd31
- server/src/services/authorization.ts — 17d293e3d79a1b7333c1885d55738b0c5b8577b5
- docs/specs/external-task-protocol.md — 84af58fac8fc4ccb133fb1b3cd3c300b6a2b4e56
- packages/plugins/sdk/README.md — bc213a40a812c6e3c5d002b79e6329bf374f609f
- doc/plugins/PLUGIN_SPEC.md — f64179ea4d8e60f45a9b5ba67b20dd26325487e5
- ui/package.json — ee52ebd3d3bbf620678b744d85f00c5bcbc974db
- pnpm-workspace.yaml — ad1a1dc57de43860ef657e0971003e518b47a8b4

## Verification status

- Source inspection: completed for the files listed above.
- Feature branch creation: completed.
- Code changes: none yet.
- Build/typecheck/tests/migrations: not run; this was a remote GitHub source audit.
