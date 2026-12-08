# Workflow Designer — Prototype 1

Status: graph contract, visual editor and server-side versioned draft persistence implemented
Branch: feature/ai-software-factory

## Scope

The first implementation defines the serialized workflow graph, validates its structural safety, renders the visual editor, and persists immutable draft revisions through the Paperclip API. It does not yet dispatch agents or execute approvals.

## Version 1 node types

| Node | Purpose | Required configuration |
|---|---|---|
| trigger | Entry point | manual, project_created or webhook |
| agent_task | Assign bounded work to an agent role | role, instructions, retry policy; optional existing agent ID |
| approval | Pause for a human decision | approver role and instructions |
| condition | Route through a deterministic branch | field, operator and optional scalar value |
| parallel | Start two or more branches | no additional configuration |
| join | Rejoin branches | all or any join policy |
| end | Terminal outcome | completed, rejected or failed |

## Graph invariants

- Exactly one trigger and at least one end node.
- Node and edge identifiers are unique.
- Every edge references existing nodes and cannot connect a node to itself.
- A condition has exactly two outgoing edges labelled yes and no.
- A parallel node has at least two outgoing edges.
- A join node has at least two incoming edges.
- Every node is reachable from the trigger and can reach an end node.
- Cycles are rejected in schema version 1. Retry behavior is bounded on agent task nodes instead of being expressed as unbounded graph loops.
- Graph size is bounded to 100 nodes and 200 edges.
- Node configuration is discriminated by node type and rejects unknown properties.

## Safety and governance

- Agent tasks carry explicit instructions and bounded retry policy.
- Approval nodes identify the business role responsible for the decision.
- The graph schema stores references only; execution must resolve company, project, agent and approval permissions through Paperclip's existing authorization and lifecycle services.
- A workflow version is immutable. Editing appends a new version rather than mutating an existing graph.
- No arbitrary JavaScript expression is accepted for condition evaluation. Version 1 uses a closed operator set.
- Workflow creation and updates are board-user only. Reads and list operations require company access.

## Workflow Designer UI

Implemented in the Paperclip UI:

- Company-scoped `/workflows` route and sidebar navigation.
- Node library with click-to-add and native drag/drop onto the canvas.
- Move nodes by dragging; pan the canvas and zoom with controls.
- Connect nodes through input/output handles; conditional branches are labelled yes/no.
- Configure trigger, agent role/instructions/retry policy, approver, condition, join policy and end outcome.
- Inspect and remove connections; delete nodes and their attached edges.
- Validate the graph with the shared versioned schema and show validation issues.
- Load and save drafts through the company-scoped Paperclip API; server persistence is shared across browser sessions.
- Create immutable workflow revisions on each save, with optimistic version checks to prevent overwriting a newer edit.
- Record workflow creation and revision events in Paperclip's activity log.
- Inspect the serialized graph and export it as JSON.
- No new graph-editor dependency was added; the first UI prototype uses React, pointer interactions and SVG edges.

## Persistence API and data model

- `factory_workflows` stores company ownership, display metadata, status and the current revision number.
- `factory_workflow_versions` stores immutable JSONB graph definitions keyed by workflow and version.
- Migration `0521_factory_workflow_versions.sql` creates both tables and enforces company/workflow ownership.
- `GET /companies/:companyId/factory-workflows` lists workflows.
- `POST /companies/:companyId/factory-workflows` creates a workflow and version 1.
- `GET /companies/:companyId/factory-workflows/:id` reads the current version; `?version=N` reads a historical revision.
- `GET /companies/:companyId/factory-workflows/:id/versions` lists revision metadata.
- `PUT /companies/:companyId/factory-workflows/:id` appends a new immutable revision when `expectedVersion` matches the current version; stale writes return a conflict.
- The existing prompt-based `workflows` table is intentionally not reused because its current routes are coupled to Experimental Cases.

## Not implemented yet

- Publish/activate lifecycle and approval workflow for activating definitions.
- Node execution state machine, leases, retries at runtime and resume.
- Paperclip issue/heartbeat/approval dispatch.
- Live execution events and execution visualization.
- Command Center.
- Local build, typecheck, migration checks and test execution.

## Next prototype gate

Run the database migration checks, server/UI typechecks and focused tests in a local checkout. Then implement the deterministic execution state machine against existing Paperclip agents, issues, heartbeat runs and approvals; do not introduce a second agent runtime or Temporal unless a measured recovery gap requires it.
