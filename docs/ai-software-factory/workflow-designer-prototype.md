# Workflow Designer — Prototype 1

Status: graph contract and local UI prototype implemented
Branch: feature/ai-software-factory

## Scope

Prototype 1 defines the serialized workflow graph and validates its structural safety. It does not yet persist workflows, render a canvas, dispatch agents, or execute approvals.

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
- A workflow version must be immutable once executions reference it. Editing creates a new version.
- No arbitrary JavaScript expression is accepted for condition evaluation. Version 1 uses a closed operator set.

## Prototype 2 — Workflow Designer UI

Implemented in the Paperclip UI:

- Company-scoped `/workflows` route and sidebar navigation.
- Node library with click-to-add and native drag/drop onto the canvas.
- Move nodes by dragging; pan the canvas and zoom with controls.
- Connect nodes through input/output handles; conditional branches are labelled yes/no.
- Configure trigger, agent role/instructions/retry policy, approver, condition, join policy and end outcome.
- Inspect and remove connections; delete nodes and their attached edges.
- Validate the graph with the shared versioned schema and show validation issues.
- Save a valid draft in browser local storage, scoped by selected company.
- Inspect the serialized graph and export it as JSON.
- No new graph-editor dependency was added; the first UI prototype uses React, pointer interactions and SVG edges.

## Not implemented yet

- Server-side workflow persistence, immutable revision history and migrations.
- Cross-device draft sync.
- Node execution state machine, leases, retries at runtime and resume.
- Paperclip issue/heartbeat/approval dispatch.
- Live execution events and execution visualization.
- Command Center.
- Local build, typecheck and test execution.

## Next prototype gate

Validate this schema with the repository's shared package test suite, then prototype the graph editor using the UI's existing React conventions. Select a graph canvas dependency only after the isolated UI prototype demonstrates node placement, edge handles, zoom/pan, keyboard accessibility and graph serialization.
