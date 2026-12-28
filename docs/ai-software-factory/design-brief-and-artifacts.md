# Design brief and design artifacts (Module 7)

Each Factory project can have one **design brief** and a register of **design
artifacts**. People approve them together as the **design package**. Delivery
agents receive only approved versions.

The module is optional. A project without a UI skips it, and the Command Center
asks for attention only after a design has been started.

## Design brief

- The brief is a markdown document with versions. An agent drafts it from the
  approved specification and SRD: open **Design**, then **Write the design brief
  with AI**. The agent's task gets a prompt that lists the expected sections
  (`FACTORY_DESIGN_BRIEF_SECTIONS`). The agent writes the `design-brief` issue
  document, and the draft is imported as a new version.
- People edit the brief in place. Saves use optimistic concurrency
  (`expectedVersion`), so a stale editor gets a 409.
- The brief is locked while the package is in review.

## Design artifacts

- Artifacts are links (Figma, prototypes, images and so on) with a stable key
  `DES-###`, a kind, a description and the REQ keys they serve.
- Each artifact keeps a version history that can only be added to. A new link
  is a new version.
- Links must be `http` or `https`.
- You can delete an artifact only if it was never approved and is not part of a
  package in review.
- Any project agent can report artifacts from its own task. It writes a
  `design-artifacts` issue document that ends in a JSON block:

  ```json
  { "artifacts": [
    { "title": "Invoice list — desktop", "kind": "mockup", "url": "https://…", "requirementKeys": ["REQ-001"], "note": "First pass" },
    { "artifact": "DES-001", "url": "https://…?v=2", "note": "Added empty state" }
  ] }
  ```

  The Design tab imports each document revision once. The source key is
  `issue:revision:index`. How an entry is handled:
  - An entry whose title matches an existing artifact adds a version to it.
  - A repeated link is ignored.
  - Unknown REQ keys are dropped, and the drop is shown as a warning.

## Approval

**Submit for approval** needs an approved specification, a non-empty brief, and
a change since the last approval. It creates a `request_board_approval` with the
payload marker `factoryDesign` and records a snapshot: the brief version and
every artifact's latest version.

The decision is applied the next time the Design tab or the Command Center is
read:

| Decision | Result |
| --- | --- |
| Approved | The snapshot becomes the approved brief and the approved artifact versions. Versions added during the review stay unapproved, and the package returns to draft. |
| Rejected | Changes requested, with the reviewer's note. |
| Cancelled | Draft. |

A later edit or a new version puts an approved package back to draft. Agents
keep receiving the last approved versions until the next approval.

## Hand-off to agents

When a design has been approved, every workflow agent task gets two documents:

- `design-brief`: the approved brief text.
- `approved-design-artifacts`: an index of the approved artifact versions only.

The hand-off brief also tells agents how to report new artifacts.

## Connected apps (Jira, Figma)

The Factory does not sync with Jira or Figma itself. Those apps reach agents
as tools through the company's connectors (Plugins page: Composio, Arcade or a
native connector), and the agent prompts say how to use them when they are
present:

- **Designer task**: with Figma tools, the agent works in Figma and reports
  each file's share link as a design artifact.
- **Every delivery task**: with Jira tools, the agent mirrors its work into the
  Jira project named after the Paperclip project. It creates one issue per
  requirement, puts the REQ key at the start of the summary, searches for the
  key before creating so it never makes a duplicate, and keeps the issue status
  in step with the task. With Figma tools, it opens the approved artifact
  links.

An agent without those tools skips these steps. Paperclip stays the source of
truth: a change made in Jira or Figma is never treated as approved.

## API

All routes are under `/api/companies/:companyId/projects/:projectId/factory`.

| Method | Path | |
| --- | --- | --- |
| GET | `/design` | Brief, artifacts with versions, pending changes, import warnings |
| PUT | `/design/brief` | `{ body, expectedVersion }` |
| POST | `/design/artifacts` | Create with first version |
| PATCH/DELETE | `/design/artifacts/:id` | Edit metadata, or delete if never approved |
| POST | `/design/artifacts/:id/versions` | `{ url, note }` |
| POST | `/design/submit` | Submit the package for approval |
| POST | `/generation/design-brief` | `{ agentId, feedback? }` |

## Data

The tables are `factory_design_briefs` (one per project),
`factory_design_artifacts` and `factory_design_artifact_versions`, added in
migration `0529_factory_design`. The `generation_jobs` kind check also gains
`design_brief`.
