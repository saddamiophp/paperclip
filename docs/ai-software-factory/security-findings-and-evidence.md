# Security findings and evidence (Module 6)

Module 6 adds a security findings register to each Factory project. Findings come from an AI security review, from delivery agents' tasks and from people. Every finding is tracked until it is closed. Each report, status change and piece of evidence is recorded permanently, so the register can be handed over as compliance evidence.

```
AI security review / delivery agents / people ──► finding SEC-### (open)
      ──► in progress ──► fixed ──► a person verifies ──► verified
      └─► false positive (a person, with a reason)
      └─► accept risk ──► board approval ──► accepted risk
A fixed finding reported again ──► reopened (regression)
```

## Findings

Each finding has a stable key: `SEC-001`, `SEC-002` and so on. A key is never reused. A finding also has these fields:

| Field | Values |
| --- | --- |
| Severity | `critical`, `high`, `medium`, `low` or `info` |
| Category | `injection`, `authentication`, `access_control`, `cryptography`, `data_exposure`, `dependency`, `configuration`, `logging` or `other` |
| Description | What the risk is |
| Location | Where it is: a component, endpoint or file |
| Recommendation | How to fix it |
| Requirement keys | Optional links to the requirements it affects |

**Release blockers.** Unresolved `critical` and `high` findings block a release. The project's Security tab, the Command Center and the workflow hand-off checklist all show this count. It is advisory: it does not stop a workflow run.

**Resolved** means verified, accepted risk or false positive. Every other status counts as unresolved, including *fixed*, because a fix is not trusted until a person verifies it.

## Who can do what

| Action | Agents | People |
| --- | --- | --- |
| Report a finding | ✓ | ✓ |
| Move a finding to *in progress* or *fixed* | ✓ (only from open or in progress) | ✓ |
| Verify a fix (only from fixed; a note on how it was verified is required) | — | ✓ |
| Mark a finding as a false positive (a reason is required) | — | ✓ |
| Reopen a finding | Only a *fixed* one, when a re-check shows the fix does not hold | ✓ |
| Accept a risk | — | Request it; the board decides |
| Add evidence (a note and an optional link) | ✓ | ✓ |

**Accepting a risk** needs a rationale of at least 20 characters. It creates a board approval and puts the finding in *risk in review*, where its status cannot change. If the board approves, the finding becomes an *accepted risk*. If the board rejects or cancels, the finding returns to the status it had before the request.

## Fixing with agents

People don't write the fixes; agents do. A person decides which findings to send, and makes the final verification.

- **Fix with agent** (on an open or in-progress finding) creates a fix task in the project. The task is a subtask of the manager's delivery task when there is one, so delivery progress counts it. It is assigned by role: configuration, dependency and logging findings go to `devops` first, then `engineer`; everything else goes to `engineer` first, then `cto`, `devops`, `general`. The task carries the risk, the recommendation and the requirement keys. It tells the agent to report *in progress* and then *fixed* with evidence (tests, commit or PR) in a `security-findings` document on the task. A finding has one fix task at a time; once that task is done or cancelled, the finding can be sent again.
- **While the manager is delivering, fixes go through the manager.** If the latest delivery task is running, "Fix with agent" creates a "Plan the fix" task for the manager instead of a fix task. Most findings come from the design review, before the code exists. The manager adds the recommendation as acceptance criteria to the build task that writes that code, or creates a fix subtask if the code exists. It then reports the finding *in progress*. The build task reports *fixed*, and the re-check names whichever task reported the fix. A finding in progress after its planning task is done cannot be sent again until it is reopened. With a delivery workflow, the engine runs the steps instead of the manager, so fixes go straight to a fixer picked by role and are filed under the run's "Deliver" issue.
- **Send N blocking to agents** sends every open critical and high finding that has no fix under way.
- **Automatic re-check.** When a finding with a fix task becomes *fixed*, the next read of the Security tab creates one re-check task. It goes to a `security`, `cto`, `qa`, `engineer` or `general` agent, other than the fixer when possible. The re-checker reports "Re-check passed" as evidence, or reopens the finding with status `open` if the fix does not hold. Reopening clears the way for another fix, and each new fix gets a new re-check.
- **Verification stays with people.** Neither the fixer nor the re-checker can mark a finding *verified*. The card shows the fix and re-check tasks with their status, and their reports appear in the evidence trail.

## How agents report

Every agent task in a project workflow run includes these reporting instructions. Any unresolved findings are attached to the task as an `open-security-findings` document.

An agent reports by writing an issue document with the key `security-findings` on its task. The document ends with a JSON block:

```json
{ "findings": [
  { "title": "SQL injection in invoice search", "severity": "high", "category": "injection",
    "location": "api/invoices/search", "description": "…", "recommendation": "…", "evidence": "sqlmap run" },
  { "finding": "SEC-001", "status": "fixed", "evidence": "Parameterised query; PR #12" }
] }
```

How a report is imported:

- **Once per entry.** Each entry of each document revision is imported once. A rewritten document is a new report.
- **No duplicates from repeated scans.** A finding is identified by its category, title and location, ignoring case and spacing, or by an explicit `fingerprint` such as a CVE id. When an agent reports a known finding again, the report is added to the existing finding as evidence rather than creating a new one.
- **Regressions reopen.** If the known finding was already fixed or verified, it is reopened as a regression.
- **Agents can't close findings.** A status the agent may not set, such as `verified`, is ignored with a warning, and the warning is shown on the Security tab.

## AI security review

*Run a security review with AI* on the Security tab starts the review. It needs an **approved specification** and an **approved SLD**.

The security agent is given:
- the approved SLD and SRD;
- the approved requirements;
- the architecture decisions in force;
- the findings already recorded, so it doesn't report them again;
- your focus note, if you give one.

It reports findings in the same `security-findings` document format.

## Evidence report

*Evidence report* downloads a markdown file. It contains:
- the summary;
- every finding, ordered by severity;
- any risk acceptance rationale;
- the full event trail, with the time, who acted, what changed, notes and links.

## API

All routes are under `/api/companies/:companyId/projects/:projectId/factory/`. They check company and project access and log every change to the activity log.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `security` | Findings with their event trails, the summary and import warnings. Also imports new agent reports and applies risk decisions. |
| POST | `security/findings` | Report a finding. Returns 409 when the same finding is already recorded. |
| PATCH | `security/findings/:findingId` | Edit a finding. A severity change is recorded in the trail. |
| POST | `security/findings/:findingId/status` | `{ status, note, url? }` |
| POST | `security/findings/:findingId/evidence` | `{ note, url? }` |
| POST | `security/findings/:findingId/accept-risk` | `{ rationale }`. Creates a board approval. |
| POST | `security/findings/:findingId/fix` | Send the finding to a role-picked agent to fix. 409 when it is not open or a fix is under way; 422 when there is no engineer or DevOps agent. |
| POST | `security/fix-blocking` | Send every open critical and high finding without a fix under way. Returns the register plus `sent`. |
| POST | `generation/security-review` | Start an AI review `{ agentId, feedback? }`. |

## Data

| Table | Holds |
| --- | --- |
| `factory_security_registers` | The per-project counter for finding numbers. Its row lock also serializes imports. |
| `factory_security_findings` | The findings: fingerprint (unique per project), status, the risk approval, and who reported each finding and from which task. |
| `factory_security_events` | The append-only trail. `source_key` (task, revision and entry) is unique per company, which is what keeps agent imports idempotent. |

The migration is `0528_factory_security_findings.sql`. It also adds `security_review` to the generation job kinds.
