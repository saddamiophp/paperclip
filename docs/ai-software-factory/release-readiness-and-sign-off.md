# Release readiness and sign-off (Module 8)

The **Release** tab on a Factory project shows a live readiness report and
asks the board to sign off a release version. When a release is submitted, its
readiness report is saved with it. The approver and the audit trail see the
project's state at submission, not whatever has changed since.

## Readiness checks

The report is computed from the other Factory modules each time the tab is
read. Reading it also imports pending agent reports, such as test results and
security findings.

| Check | Level |
| --- | --- |
| Specification approved | required |
| SRD and SLD approved | required |
| Test plan approved | required |
| Every **must** requirement passes its tests | required |
| No failing or blocked tests | required |
| No open critical or high security findings (an accepted risk counts as resolved) | required |
| Should/could requirements pass their tests | advisory |
| All security findings resolved and fixes verified | advisory |
| Design approved and current (only if a design was started) | advisory |
| Architecture decisions approved (no unapproved drafts) | advisory |
| No open project tasks | advisory |
| No reviews in progress | advisory |

A project is **ready** when every required check passes. The rules live in
`computeFactoryReleaseReadiness` in `packages/shared/src/factory-releases.ts`.

## Sign-off

- **Request release sign-off** takes a version (e.g. `1.0.0`) and release
  notes. It creates a `request_board_approval` with the payload marker
  `factoryRelease`. The approval's summary contains the full checklist.
- If any required check fails, the request also needs an **override reason**
  of at least 20 characters. The approval is then marked **NOT READY** and
  shows the reason to the approver. Without a reason, the server answers 422.
- Only one release per project can be in review at a time.
  - A version that is in review or signed off can't be submitted again.
  - A rejected or cancelled version can.
- The board's decision is applied the next time the Release tab or the Command
  Center is read:

  | Decision | Release status |
  | --- | --- |
  | Approved | signed off |
  | Rejected | rejected, with the approver's note |
  | Cancelled | cancelled |

- **Report** downloads a markdown record of each release. It contains the
  approved baseline versions, the readiness at submission, any override reason,
  the release notes and the approver's note.

The Command Center lists release sign-offs among its pending approvals. A
project's next step shows a release that is waiting, signed off or rejected.

## API

All routes are under `/api/companies/:companyId/projects/:projectId/factory`.

| Method | Path | |
| --- | --- | --- |
| GET | `/release` | Live readiness and the last 50 releases |
| POST | `/releases` | `{ version, notes?, overrideReason? }` |

## Data

The data is stored in the `factory_releases` table, added in migration
`0530_factory_releases`. The table enforces two partial unique indexes: one
release in review per project, and one live release per version.
