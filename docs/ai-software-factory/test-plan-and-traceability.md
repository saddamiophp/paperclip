# Test plan and traceability (Module 4)

Module 4 adds a test plan to each Factory project. Every test case is linked to requirements, and the traceability matrix shows which requirements are covered and passing.

```
Approved specification ──► AI drafts test cases (TC-###) ──► people review ──► board approves the test plan
      ──► project workflow runs; every agent task gets the approved test plan
      ──► QA agents report results in a `test-results` document ──► traceability matrix updates
```

## Test cases

- Each test case has a stable key, `TC-001`, `TC-002` and so on. Keys are never reused, even after a case is deleted or the plan is regenerated.
- A test case links to **at least one** requirement key (`REQ-###`). The key must exist in the project's specification.
- Fields:
  - type: `unit`, `integration`, `e2e`, `manual`, `performance` or `security`;
  - preconditions;
  - steps;
  - expected result.
- A project can have at most 1000 test cases.

People can add, edit and delete cases on the project's **Tests** tab. An agent can also draft the whole plan.

## AI drafting

*Generate with AI* on the Tests tab works like the other drafts from Module 3:

- It needs an **approved specification**. The agent is given the approved requirement baseline, the approved SRD if there is one, and the current cases when regenerating.
- The agent writes an issue document with the key `test-plan` on its task. The document ends with a JSON block, `{ "testCases": [{ title, type, requirementKeys, preconditions, steps, expectedResult }] }`.
- On import:
  - unknown requirement keys are removed from a case, with a warning;
  - a case left without any known requirement is dropped;
  - an invalid type falls back to `integration`;
  - a valid draft replaces the current cases, and their keys keep counting up.
- A draft cannot start, or be imported, while the plan is in review.

## Approval gate

| Rule | Detail |
| --- | --- |
| Submit | Needs an approved specification and at least one case. Every case must trace to a requirement in the approved baseline. |
| In review | Cases are locked: an edit returns 409 until the board decides, or the approval is cancelled. |
| Approved | The cases become baseline *vN*. Editing a case afterwards reopens the plan as a draft. Workflow runs keep using the last approved version until the next approval. |
| Rejected | The plan returns as *changes requested*, with the reviewer's note. |

The approval summary shows the coverage (for example "3 test cases covering 2 of 2 requirements (100%)") and lists any requirements without a test.

The test plan is **optional** for a workflow run. When it is approved, the run's handoff carries `testPlanVersion`, and the engine does two more things for every agent task:

- it attaches a `test-plan` document that holds only the **approved** cases;
- it adds instructions on how to report results.

## Reporting results

Results are append-only. The latest result for each test case is the one that counts.

**From agents.** Any task in the project can carry an issue document with the key `test-results`. The document ends with a JSON list:

```json
[
  { "testCase": "TC-001", "outcome": "passed", "evidence": "CI run #123" },
  { "testCase": "TC-002", "outcome": "failed", "evidence": "Duplicate number accepted" }
]
```

- Outcomes are `passed`, `failed`, `blocked` or `skipped`.
- Each **revision** of the document is imported once. The import key is task, revision and test case, so reading the page again never duplicates a result.
- When the agent re-runs the tests and updates the document, that counts as a new run.
- Unknown test case keys and invalid outcomes are skipped. The Tests tab shows them as warnings.

**From people.** *Record result* on a test case card adds a result with optional evidence.

## Traceability matrix

Requirements with priority `wont` are left out of the matrix. Every other requirement gets a status:

| Status | Meaning |
| --- | --- |
| uncovered | No test case links to it. |
| not run | Linked cases exist but none has a result. |
| failing | At least one linked case's latest result is failed or blocked. |
| partial | Some linked cases passed and others have not run. |
| passing | Every linked case passed or was skipped. |

The matrix uses the approved requirement baseline once the specification is approved, and the draft requirements before that.

The summary reports two percentages:

- **Coverage %**: requirements with at least one test.
- **Pass %**: requirements that are passing.

The Command Center shows plan status, coverage, pass rate and failing count for each project.

## API

All routes are under `/api/companies/:companyId/projects/:projectId/factory/`. They check company and project access and log every change to the activity log.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `tests` | Plan, cases with their latest result, recent results, traceability. Also imports new `test-results` documents. |
| POST | `tests/cases` | Create a case. |
| PATCH / DELETE | `tests/cases/:testCaseId` | Edit or delete a case. |
| POST | `tests/cases/:testCaseId/results` | Record a result `{ outcome, evidence? }`. |
| POST | `tests/submit` | Submit the plan for board approval. |
| POST | `generation/test-plan` | Start an AI draft `{ agentId, feedback? }`. |

## Data

| Table | Holds |
| --- | --- |
| `factory_test_plans` | One row per project: status, the next TC number, the approval, and the baseline version. |
| `factory_test_cases` | The cases with their requirement keys (jsonb). |
| `factory_test_results` | Append-only results. `source_key` is unique per company, which is what keeps agent imports idempotent. |

The migration is `0526_factory_test_traceability.sql`.
