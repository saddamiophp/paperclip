import {
  FACTORY_AGENT_ROLES,
  FACTORY_APPROVER_ROLES,
  FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY,
  FACTORY_LEARNING_APPROVAL_MARKER,
  FACTORY_RETROSPECTIVE_DOCUMENT_KEY,
  MAX_FACTORY_LEARNING_PROPOSALS,
  FACTORY_TEST_RESULTS_DOCUMENT_KEY,
  FACTORY_TEST_TYPES,
  FACTORY_DOCUMENT_DEFINITIONS,
  FACTORY_GENERATION_DOCUMENT_KEYS,
  FACTORY_DESIGN_ARTIFACT_KINDS,
  FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY,
  FACTORY_DESIGN_BRIEF_DOCUMENT_KEY,
  FACTORY_DESIGN_BRIEF_SECTIONS,
  FACTORY_INTAKE_QUESTIONNAIRE,
  FACTORY_OPEN_SECURITY_FINDINGS_DOCUMENT_KEY,
  FACTORY_SECURITY_CATEGORIES,
  FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY,
  FACTORY_SECURITY_SEVERITIES,
  formatFactoryOpenSecurityFindings,
  type FactorySecurityFindingForReport,
  formatFactoryDecisions,
  type FactoryDecisionForPrompt,
  type FactoryDocumentKind,
  type FactoryIntakeAnswers,
  type FactoryRequirementBaselineEntry,
} from "@paperclipai/shared";

/**
 * Task descriptions for Factory drafting agents. The agent writes its result
 * to an issue document on its own task; the server imports that document when
 * the task is done, so these texts define the output contract.
 */

interface CurrentRequirement {
  key: string;
  title: string;
  description: string;
  kind: string;
  priority: string;
  acceptanceCriteria: string[];
}

function questionnaireForPrompt() {
  return FACTORY_INTAKE_QUESTIONNAIRE.sections.map((section) => ({
    section: section.title,
    questions: section.questions.map((question) => ({
      id: question.id,
      question: question.label,
      type: question.type,
      ...(question.required ? { required: true } : {}),
      ...(question.options ? { options: question.options.map((option) => option.value) } : {}),
      ...(question.showIf ? { onlyWhen: question.showIf } : {}),
      ...(question.min !== undefined ? { min: question.min } : {}),
      ...(question.max !== undefined ? { max: question.max } : {}),
    })),
  }));
}

/** Human-readable intake answers, by question label. */
export function formatIntakeAnswers(answers: FactoryIntakeAnswers): string {
  const lines: string[] = [];
  for (const section of FACTORY_INTAKE_QUESTIONNAIRE.sections) {
    for (const question of section.questions) {
      const answer = answers[question.id];
      if (answer === undefined || answer === null || (Array.isArray(answer) && answer.length === 0)) continue;
      const labels = new Map((question.options ?? []).map((option) => [option.value, option.label]));
      const text = Array.isArray(answer)
        ? answer.map((value) => labels.get(value) ?? value).join(", ")
        : typeof answer === "boolean" ? (answer ? "Yes" : "No")
        : labels.get(String(answer)) ?? String(answer);
      lines.push(`- **${question.label}** ${text}`);
    }
  }
  return lines.length > 0 ? lines.join("\n") : "_No intake answers yet._";
}

export function formatRequirements(requirements: Array<CurrentRequirement | FactoryRequirementBaselineEntry>): string {
  if (requirements.length === 0) return "_No requirements yet._";
  return requirements.map((requirement) => [
    `- **${requirement.key}** [${requirement.priority}, ${requirement.kind}] ${requirement.title}`,
    requirement.description ? `  ${requirement.description.replace(/\n/g, "\n  ")}` : null,
    ...requirement.acceptanceCriteria.map((criterion) => `  - [ ] ${criterion}`),
  ].filter(Boolean).join("\n")).join("\n");
}

export function intakeSpecTaskDescription(input: {
  projectName: string;
  brief: string;
  feedback?: string | null;
  currentAnswers: FactoryIntakeAnswers;
  currentRequirements: CurrentRequirement[];
}): string {
  const key = FACTORY_GENERATION_DOCUMENT_KEYS.intake_spec;
  const revising = Boolean(input.feedback) || input.currentRequirements.length > 0;
  return [
    `You are the business analyst for the software project **${input.projectName}**.`,
    "Read the client brief below, then draft the project intake and the software specification.",
    "",
    "## Client brief",
    input.brief,
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(revising ? [
      "",
      "## Current draft (revise it; keep what is still right)",
      "### Intake answers",
      formatIntakeAnswers(input.currentAnswers),
      "### Requirements",
      formatRequirements(input.currentRequirements),
    ] : []),
    "",
    "## What to produce",
    "1. **Intake answers** for the questionnaire below. Use the question `id` as the key. Answer only what the brief supports or what is a safe, clearly reasonable assumption; leave out questions you cannot answer.",
    "   - `single_choice`: one option value. `multi_choice`: an array of option values. `boolean`: true/false. `number`: a number. `date`: \"YYYY-MM-DD\". `text`: under 200 characters. `long_text`: plain text.",
    "   - Answer an `onlyWhen` question only when its condition holds.",
    "2. **Requirements**: a complete, testable specification. Each has a short `title`, a `description`, a `kind` (functional, non_functional or constraint), a MoSCoW `priority` (must, should, could, wont) and 2–5 `acceptanceCriteria` written as verifiable statements. Cover functional scope, non-functional qualities (security, performance, availability, compliance) and constraints. Typically 10–40 requirements.",
    "",
    "### Questionnaire",
    "```json",
    JSON.stringify(questionnaireForPrompt(), null, 1),
    "```",
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown). It may start with a short summary of your assumptions and open questions, and it must end with exactly one fenced \`json\` block of this shape:`,
    "```json",
    JSON.stringify({
      answers: { problem: "…", platforms: ["web"], needs_auth: true },
      requirements: [{ title: "…", description: "…", kind: "functional", priority: "must", acceptanceCriteria: ["…", "…"] }],
    }, null, 1),
    "```",
    "Then mark this task **done**. The answers and requirements are imported as a draft that people review and approve; do not approve anything yourself.",
    "If the brief is too thin to draft anything useful, write the document with your questions and an empty draft, then mark the task done.",
  ].join("\n");
}

export function sdlcDocsTaskDescription(input: {
  projectName: string;
  brief: string | null;
  answers: FactoryIntakeAnswers;
  baseline: FactoryRequirementBaselineEntry[];
  baselineVersion: number;
  feedback?: string | null;
  current: Partial<Record<FactoryDocumentKind, string>>;
}): string {
  const docs = (Object.keys(FACTORY_DOCUMENT_DEFINITIONS) as FactoryDocumentKind[]).map((kind) => {
    const definition = FACTORY_DOCUMENT_DEFINITIONS[kind];
    return [
      `### ${definition.title} — document key \`${FACTORY_GENERATION_DOCUMENT_KEYS[kind]}\``,
      definition.summary,
      "Sections:",
      ...definition.sections.map((section, index) => `${index + 1}. ${section}`),
    ].join("\n");
  });
  const existing = (Object.entries(input.current) as Array<[FactoryDocumentKind, string]>).filter(([, body]) => body.trim());
  return [
    `You are the solution architect for the software project **${input.projectName}**.`,
    `The specification (baseline v${input.baselineVersion}) is approved. Write the SDLC documents the delivery agents will build from.`,
    "",
    ...(input.brief ? ["## Client brief", input.brief, ""] : []),
    "## Approved intake",
    formatIntakeAnswers(input.answers),
    "",
    "## Approved requirements",
    formatRequirements(input.baseline),
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(existing.length > 0 ? ["", "## Current drafts (revise them; keep what is still right)", ...existing.map(([kind, body]) => `### ${FACTORY_DOCUMENT_DEFINITIONS[kind].title}\n${body}`)] : []),
    "",
    "## What to produce",
    "Two markdown documents. Trace every requirement to where it is covered by its REQ key, and do not invent scope the requirements do not support; list assumptions and open questions instead.",
    "",
    ...docs,
    "",
    "## How to deliver",
    `Write each document as an issue document on **this task** using the keys above (\`${FACTORY_GENERATION_DOCUMENT_KEYS.srd}\` and \`${FACTORY_GENERATION_DOCUMENT_KEYS.sld}\`), then mark this task **done**.`,
    "Both documents are reviewed and approved by people before any delivery work starts; do not approve anything yourself.",
  ].join("\n");
}

/** Brief for a delivery agent: the approved SDLC pack its workflow step builds from. */
export function handoffBrief(input: { projectName: string; baselineVersion: number; srdVersion: number; sldVersion: number; testPlanVersion?: number; decisionsVersion?: number; designVersion?: number }): string {
  return [
    "## Approved project documents",
    `This task delivers part of **${input.projectName}**. Build from the approved documents attached to this task:`,
    `- \`${FACTORY_GENERATION_DOCUMENT_KEYS.srd}\` — ${FACTORY_DOCUMENT_DEFINITIONS.srd.title}, approved v${input.srdVersion}`,
    `- \`${FACTORY_GENERATION_DOCUMENT_KEYS.sld}\` — ${FACTORY_DOCUMENT_DEFINITIONS.sld.title}, approved v${input.sldVersion}`,
    `- \`requirements\` — approved requirements baseline v${input.baselineVersion}`,
    ...(input.testPlanVersion ? [`- \`test-plan\` — approved test plan v${input.testPlanVersion}`] : []),
    ...(input.decisionsVersion ? [`- \`${FACTORY_GENERATION_DOCUMENT_KEYS.decisions}\` — architecture decisions in force, approved log v${input.decisionsVersion}. Follow them; propose a new decision in a comment rather than departing from one.`] : []),
    ...(input.designVersion ? [
      `- \`${FACTORY_DESIGN_BRIEF_DOCUMENT_KEY}\` — approved design brief v${input.designVersion}, with the approved design artifacts listed in \`approved-design-artifacts\`. Build the user interface to match them.`,
    ] : []),
    "Reference REQ keys in your work. If the documents conflict with this step's instructions, or you need a change of scope, say so in a comment instead of guessing.",
    ...(input.testPlanVersion ? ["", testResultsInstructions()] : []),
    "",
    securityReportingInstructions(),
    "",
    designArtifactInstructions(),
    "",
    connectedAppInstructions(input.projectName),
  ].join("\n");
}

interface PromptTestCase {
  key: string;
  title: string;
  type: string;
  requirementKeys: string[];
  preconditions: string;
  steps: string[];
  expectedResult: string;
}

export function formatTestCases(testCases: PromptTestCase[]): string {
  if (testCases.length === 0) return "_No test cases yet._";
  return testCases.map((testCase) => [
    `- **${testCase.key}** [${testCase.type}] ${testCase.title} → ${testCase.requirementKeys.join(", ")}`,
    testCase.preconditions ? `  Preconditions: ${testCase.preconditions}` : null,
    ...testCase.steps.map((step, index) => `  ${index + 1}. ${step}`),
    testCase.expectedResult ? `  Expected: ${testCase.expectedResult}` : null,
  ].filter(Boolean).join("\n")).join("\n");
}

export function testPlanTaskDescription(input: {
  projectName: string;
  baseline: FactoryRequirementBaselineEntry[];
  baselineVersion: number;
  srd: string | null;
  current: PromptTestCase[];
  feedback?: string | null;
}): string {
  const key = FACTORY_GENERATION_DOCUMENT_KEYS.test_plan;
  return [
    `You are the QA lead for the software project **${input.projectName}**.`,
    `The specification (baseline v${input.baselineVersion}) is approved. Write the test plan that proves every requirement is met.`,
    "",
    "## Approved requirements",
    formatRequirements(input.baseline),
    ...(input.srd ? ["", "## Approved SRD (context)", input.srd] : []),
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(input.current.length > 0 ? ["", "## Current test plan (revise it; keep what is still right)", formatTestCases(input.current)] : []),
    "",
    "## What to produce",
    "Test cases that together cover every requirement except \"wont\" ones, and every acceptance criterion. Each test case has:",
    `- \`title\`, a \`type\` (${FACTORY_TEST_TYPES.join(", ")}) and \`requirementKeys\`: the REQ keys it verifies (only keys listed above);`,
    "- `preconditions`, ordered `steps` and an `expectedResult` a tester or an automated test can check.",
    "Prefer automated types (unit, integration, e2e) where practical; add performance and security tests for non-functional requirements.",
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown). It may start with a short summary of the strategy, and it must end with exactly one fenced \`json\` block of this shape:`,
    "```json",
    JSON.stringify({ testCases: [{ title: "…", type: "integration", requirementKeys: ["REQ-001"], preconditions: "…", steps: ["…", "…"], expectedResult: "…" }] }, null, 1),
    "```",
    "Then mark this task **done**. The test plan is reviewed and approved by people; do not approve anything yourself.",
  ].join("\n");
}

/** How a delivery agent reports test results back to the Factory. */
export function testResultsInstructions(): string {
  return [
    "## Reporting test results",
    `If this step runs tests from the \`test-plan\` document, write an issue document with key \`${FACTORY_TEST_RESULTS_DOCUMENT_KEY}\` on this task ending with a fenced \`json\` list:`,
    "```json",
    JSON.stringify([{ testCase: "TC-001", outcome: "passed", evidence: "CI run #123: 14 assertions passed" }], null, 1),
    "```",
    "Outcomes: passed, failed, blocked or skipped. Update the document as you re-run tests; each new version is recorded in the project's traceability matrix.",
  ].join("\n");
}

export function decisionsTaskDescription(input: {
  projectName: string;
  baseline: FactoryRequirementBaselineEntry[];
  baselineVersion: number;
  sld: string;
  inForce: FactoryDecisionForPrompt[];
  drafts: FactoryDecisionForPrompt[];
  feedback?: string | null;
}): string {
  const key = FACTORY_GENERATION_DOCUMENT_KEYS.decisions;
  return [
    `You are the solution architect for the software project **${input.projectName}**.`,
    `The specification (baseline v${input.baselineVersion}) and the SLD are approved. Record the architecture decisions the delivery team must follow.`,
    "",
    "## Approved SLD",
    input.sld,
    "",
    "## Approved requirements",
    formatRequirements(input.baseline),
    ...(input.inForce.length > 0 ? ["", "## Decisions already approved and in force (do not repeat them)", formatFactoryDecisions(input.inForce)] : []),
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(input.drafts.length > 0 ? ["", "## Current draft decisions (revise them; keep what is still right)", formatFactoryDecisions(input.drafts)] : []),
    "",
    "## What to produce",
    "One record per significant, hard-to-reverse choice: architecture style, data stores, integration and API style, authentication, hosting and deployment, key libraries and frameworks. Each decision has:",
    "- `title` (short, e.g. \"Use PostgreSQL for transactional data\"), `context` (the forces and constraints), `decision` (what was chosen), `consequences` (trade-offs and follow-up work), `alternatives` (options considered and why they lost);",
    "- `requirementKeys`: the REQ keys the decision serves (only keys listed above);",
    "- `supersedes`: only when the decision replaces one already in force, its ADR key.",
    "Do not invent scope the requirements and SLD do not support.",
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown). It must end with exactly one fenced \`json\` block of this shape:`,
    "```json",
    JSON.stringify({ decisions: [{ title: "…", context: "…", decision: "…", consequences: "…", alternatives: ["…"], requirementKeys: ["REQ-001"], supersedes: null }] }, null, 1),
    "```",
    "Then mark this task **done**. The decisions are reviewed and approved by people; do not approve anything yourself.",
  ].join("\n");
}

/** How any project agent reports security findings, and updates the ones attached to its task. */
export function securityReportingInstructions(): string {
  const key = FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY;
  return [
    "## Reporting security findings",
    `Unresolved findings for this project, if any, are attached as \`${FACTORY_OPEN_SECURITY_FINDINGS_DOCUMENT_KEY}\`. Do not introduce new ones.`,
    `If you find a vulnerability, or fix one, write an issue document with key \`${key}\` on this task ending with a fenced \`json\` block:`,
    "```json",
    JSON.stringify({ findings: [
      { title: "SQL injection in invoice search", severity: "high", category: "injection", location: "api/invoices/search", description: "…", recommendation: "…", evidence: "…" },
      { finding: "SEC-001", status: "fixed", evidence: "Parameterised query; regression test added in PR #12" },
    ] }, null, 1),
    "```",
    `Severity: ${FACTORY_SECURITY_SEVERITIES.join(", ")}. Category: ${FACTORY_SECURITY_CATEGORIES.join(", ")}.`,
    "To update a known finding use its key with status in_progress or fixed. People verify fixes; never report a finding as verified.",
  ].join("\n");
}

export function securityReviewTaskDescription(input: {
  projectName: string;
  baseline: FactoryRequirementBaselineEntry[];
  baselineVersion: number;
  srd: string | null;
  sld: string;
  decisions: FactoryDecisionForPrompt[];
  findings: FactorySecurityFindingForReport[];
  feedback?: string | null;
}): string {
  const key = FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY;
  return [
    `You are the security reviewer for the software project **${input.projectName}**.`,
    `Review the approved design (requirements baseline v${input.baselineVersion}) for security weaknesses before and while it is built: threat-model it the way an attacker would.`,
    "",
    "## Approved SLD",
    input.sld,
    ...(input.srd ? ["", "## Approved SRD", input.srd] : []),
    "",
    "## Approved requirements",
    formatRequirements(input.baseline),
    ...(input.decisions.length > 0 ? ["", "## Architecture decisions in force", formatFactoryDecisions(input.decisions)] : []),
    ...(input.findings.length > 0 ? ["", "## Findings already recorded (do not report them again)", formatFactoryOpenSecurityFindings(input.findings)] : []),
    ...(input.feedback ? ["", "## Focus requested by the reviewer", input.feedback] : []),
    "",
    "## What to produce",
    "One finding per concrete weakness: authentication and session handling, access control between users and tenants, injection, secrets and cryptography, personal data exposure, dependencies, configuration and logging. Skip generic advice that applies to every project.",
    `Each finding has a \`title\`, a \`severity\` (${FACTORY_SECURITY_SEVERITIES.join(", ")}), a \`category\` (${FACTORY_SECURITY_CATEGORIES.join(", ")}), the \`location\` (component, endpoint or document section), a \`description\` of the risk, a \`recommendation\`, and the \`requirementKeys\` it affects (only keys listed above).`,
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown). It must end with exactly one fenced \`json\` block: \`{ "findings": [ … ] }\`. Then mark this task **done**.`,
    "People triage every finding; do not mark anything fixed or verified yourself.",
  ].join("\n");
}

/** How any project agent records design artifacts it produces. */
export function designArtifactInstructions(): string {
  return [
    "## Recording design artifacts",
    `If you produce or update wireframes, mockups, prototypes, user flows or style guides, write an issue document with key \`${FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY}\` on this task ending with a fenced \`json\` block:`,
    "```json",
    JSON.stringify({ artifacts: [
      { title: "Invoice list — desktop", kind: "mockup", url: "https://www.figma.com/file/…", requirementKeys: ["REQ-001"], note: "First pass" },
      { artifact: "DES-001", url: "https://www.figma.com/file/…?v=2", note: "Added empty state" },
    ] }, null, 1),
    "```",
    `Kinds: ${FACTORY_DESIGN_ARTIFACT_KINDS.join(", ")}. Links must be http or https. Each new link becomes a version that people review with the design.`,
  ].join("\n");
}

export function designBriefTaskDescription(input: {
  projectName: string;
  answers: string;
  baseline: FactoryRequirementBaselineEntry[];
  baselineVersion: number;
  srd: string | null;
  current: string | null;
  feedback?: string | null;
}): string {
  const key = FACTORY_DESIGN_BRIEF_DOCUMENT_KEY;
  return [
    `You are the product designer for the software project **${input.projectName}**.`,
    `The specification (baseline v${input.baselineVersion}) is approved. Write the design brief the UI work will follow.`,
    "",
    "## Project intake",
    input.answers,
    "",
    "## Approved requirements",
    formatRequirements(input.baseline),
    ...(input.srd ? ["", "## Approved SRD (context)", input.srd] : []),
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(input.current?.trim() ? ["", "## Current brief (revise it; keep what is still right)", input.current] : []),
    "",
    "## What to produce",
    "A markdown design brief with these sections:",
    ...FACTORY_DESIGN_BRIEF_SECTIONS.map((section, index) => `${index + 1}. ${section}`),
    "Trace every user journey and screen to its REQ keys. Be concrete about states, accessibility and responsive behaviour; mark assumptions as assumptions.",
    "",
    "## How to deliver",
    `Write the brief as an issue document on **this task** with key \`${key}\` (markdown), then mark this task **done**.`,
    `If you also produce wireframes or mockups, list their links in a \`${FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY}\` document as described below.`,
    "The design is reviewed and approved by people; do not approve anything yourself.",
    "",
    "## Working in Figma",
    "If you have Figma tools (for example a connected Figma app), create or update the wireframes and mockups in Figma and report each file's share link as an artifact below. Without Figma tools, describe the screens in the brief and report any links you do have.",
    "",
    designArtifactInstructions(),
  ].join("\n");
}

/**
 * Connected apps (Jira, Figma, ...) reach agents as tools through the company's
 * connectors; the Factory never calls them itself. Paperclip stays the record of
 * what was approved, so agents mirror into those apps and never take decisions from them.
 */
export function connectedAppInstructions(projectName: string): string {
  return [
    "## Connected apps",
    "Use these only if you have the tools for them (for example a connected Jira or Figma app); otherwise skip this section.",
    `- **Jira**: mirror your work into the Jira project for **${projectName}** (find it by name; if there is none or it is ambiguous, say so in a task comment and carry on without Jira). Create or update one Jira issue per requirement you work on, with its REQ key at the start of the summary (for example \`REQ-001: Create invoices\`), and search for that key before creating so you never make a duplicate. Keep the Jira status in step with this task and link the Paperclip task in the issue.`,
    "- **Figma**: open the approved design artifacts' links to see the screens you are building; report any new design work as a design artifact.",
    "Paperclip is the source of truth for scope and approvals: never treat a change made in Jira or Figma as approved. Raise it on this task instead.",
  ].join("\n");
}

/** How a DevOps step works through connected GitHub and Vercel tools before it asks a person. */
export function infrastructureOperationsInstructions(): string {
  return [
    "## Infrastructure operations",
    "Do the work yourself through the connected GitHub and Vercel tools and Git. Ask a person only for what those tools cannot do or were refused.",
    "1. **Check first.** List the tools you have, then read the current state (`github_inspect_repository_setup`, `vercel_get_project`, `vercel_get_git_repository`). Tool lists may show these names with a connection prefix and hyphens. Do not assume a limitation from an earlier attempt or another task; check it now.",
    "2. **Act.** Push with Git in Bash, open the pull request with `create_pull_request`, protect the branch with `github_protect_branch`, turn on scanning and alerts with `github_enable_security_features`, and connect the repository with `vercel_connect_git_repository`. Take required check names from a run that has finished.",
    "3. **Verify.** Read the state back after every change. Report an operation as done only when that read, or `verified: true` in the tool's result, proves it.",
    "4. **Monitor.** Follow checks with the pull request and Actions read tools, and deployments with `vercel_get_deployment`. When a build fails, read its logs and fix the cause. If it is still running when you finish, schedule an issue monitor instead of waiting or polling in a loop.",
    "5. **Record.** Keep one issue document with key `infrastructure-changes` on this task: time, system, operation, target, before and after, and how you verified it. Never write a secret value in it. Paperclip also audits every tool call.",
    "",
    "**Never work around a control.** Do not approve a held workflow run, change who may approve or merge, let GitHub Actions create or approve pull requests, weaken branch protection, make a repository public, or add a workflow to do something a tool refused you. Do not extract or reuse a credential outside its tool.",
    "",
    "**When you do need a person**, first finish everything else. Then make one request on this task that covers all the remaining steps, and do not repeat it while it is open. For each step give the refused operation, the exact error, the exact permission or role it needs, who can grant it, and the link where they do it. Valid reasons are account-owner authorization (such as installing a GitHub app), a security approval, a paid plan, a secret only a person holds, or a missing permission. If a tool opened a form instead of acting, do not call it again; report that.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Idea-to-delivery path
// ---------------------------------------------------------------------------

export interface IdeaQuestionAndAnswer {
  question: string;
  answer: string | null;
  assumption: string;
}

function formatQuestionsAndAnswers(entries: IdeaQuestionAndAnswer[]): string {
  if (entries.length === 0) return "_No clarifying questions were needed._";
  return entries.map((entry, index) => [
    `${index + 1}. **${entry.question}**`,
    entry.answer
      ? `   Answer: ${entry.answer.replace(/\n/g, "\n   ")}`
      : `   No answer. Use the stated assumption${entry.assumption ? `: ${entry.assumption}` : ", or choose a sensible default and record it under Assumptions"}.`,
  ].join("\n")).join("\n");
}

export function ideaQuestionsTaskDescription(input: { projectName: string; idea: string }): string {
  const key = FACTORY_GENERATION_DOCUMENT_KEYS.idea_questions;
  return [
    `You are the solution architect for the software project **${input.projectName}**.`,
    "A person described the software they want in a few words. Before anything is written, find out only what you cannot safely assume.",
    "",
    "## The idea",
    input.idea,
    "",
    "## What to produce",
    "Up to 10 clarifying questions, most important first. Ask only questions whose answers change what gets built: users and roles, core workflows, integrations, data, sign-in, scale, compliance, hosting and deployment target, deadlines.",
    "- Do not ask what the idea already answers.",
    "- Each question has a short `why`, 2–5 suggested `options` where that helps, and the `assumption` you will make if it is left blank.",
    "- Write for a non-technical reader. If the idea is already clear enough, return an empty list.",
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown) that ends with exactly one fenced \`json\` block of this shape:`,
    "```json",
    JSON.stringify({ questions: [{ question: "Who will use the portal?", why: "Decides roles and permissions", options: ["Only our staff", "Our clients", "Both"], assumption: "Both staff and clients" }] }, null, 1),
    "```",
    "Then mark this task **done**. Do not write the requirements yet; that is a separate task after the person answers.",
  ].join("\n");
}

export function ideaSrdTaskDescription(input: {
  projectName: string;
  idea: string;
  questions: IdeaQuestionAndAnswer[];
  feedback?: string | null;
  current?: string | null;
  /** The key the first requirement will get, such as REQ-001; keys continue in order. */
  firstRequirementKey: string;
}): string {
  const key = FACTORY_GENERATION_DOCUMENT_KEYS.srd;
  return [
    `You are the solution architect for the software project **${input.projectName}**.`,
    "Write the Software Requirements Document (SRD). It is the only document a person approves before the delivery team of agents builds and deploys the software, so it must be complete enough to build from.",
    "",
    "## The idea",
    input.idea,
    "",
    "## Clarifying questions and answers",
    formatQuestionsAndAnswers(input.questions),
    ...(input.feedback ? ["", "## Reviewer feedback to address", input.feedback] : []),
    ...(input.current ? ["", "## Current SRD (revise it; keep what is still right)", input.current] : []),
    "",
    "## Sections",
    "1. Overview: purpose, scope, users and roles",
    "2. Assumptions (every unanswered question's assumption, and any other)",
    `3. Functional and non-functional requirements, each tagged with its key. Number them in the order of the JSON list below, starting at ${input.firstRequirementKey} and counting up by one with the same zero padding.`,
    "4. Quality attributes: security, performance, availability, privacy, accessibility (as requirements in section 3)",
    "5. Solution design: architecture, technology stack and why, main components, data model, APIs and integrations",
    "6. Deployment: environments, hosting, CI/CD and how a release reaches production",
    "7. Delivery plan: milestones, each listing the requirement keys it delivers",
    "8. Out of scope, risks and open questions",
    "",
    "## How to deliver",
    `Write an issue document on **this task** with key \`${key}\` (markdown). End it with exactly one fenced \`json\` block listing the requirements in key order (do not put the keys in the JSON):`,
    "```json",
    JSON.stringify({ requirements: [{ title: "Clients can pay an invoice by card", description: "…", kind: "functional", priority: "must", acceptanceCriteria: ["A paid invoice shows as paid within a minute", "…"] }] }, null, 1),
    "```",
    "`kind` is functional, non_functional or constraint. `priority` is must, should, could or wont. Give every requirement 2–5 verifiable acceptance criteria. Typically 10–40 requirements.",
    "Then mark this task **done**. A person reviews and approves the SRD; do not approve anything yourself and do not start building.",
  ].join("\n");
}

export interface HandoverWorkspace {
  name: string;
  sourceType: string;
  cwd: string | null;
  repoUrl: string | null;
}

export function describeWorkspace(workspace: HandoverWorkspace): string {
  const parts = [
    workspace.repoUrl ? `Repository: ${workspace.repoUrl}` : null,
    workspace.cwd ? `Folder: \`${workspace.cwd}\`` : null,
  ].filter(Boolean);
  const empty = workspace.repoUrl
    ? "The repository already exists and may be empty; if it is, the setup task creates the project there."
    : "If the folder is empty, the setup task creates the project there.";
  return [`Project workspace **${workspace.name}**. ${parts.join(" · ")}`, empty].join("\n");
}

export interface HandoverTeamMember {
  id: string;
  name: string;
  role: string;
  title: string | null;
}

export function handoverTaskDescription(input: {
  companyId: string;
  projectId: string;
  projectName: string;
  srdVersion: number;
  srd: string;
  requirements: FactoryRequirementBaselineEntry[];
  team: HandoverTeamMember[];
  workspace?: HandoverWorkspace | null;
}): string {
  return [
    `You are the Workflow Automation Manager for the software project **${input.projectName}**.`,
    `The Software Requirements Document (SRD) v${input.srdVersion} below has been approved. Your job is to get this software built, tested and deployed by the team's agents, and to keep this task open until it is.`,
    "",
    "## Where the code lives",
    input.workspace ? describeWorkspace(input.workspace) : "_No project workspace is set yet. Do not assign build work until the board adds one on the project page._",
    "Every build task works in this workspace. Make **project setup** (repository, scaffold, CI) the first task; every other build task is blocked by it.",
    "",
    "## How to run delivery",
    "1. Turn the SRD's delivery plan into concrete tasks: each small enough for one agent, with a clear outcome, the REQ keys it delivers and the acceptance criteria to meet.",
    "2. Create each task as a **subtask of this task** (`parentId` = this task) in this project, and assign it to the best-suited agent below by role. Use blockers for tasks that must wait for others.",
    "3. Include tasks for: project setup, each feature, tests that prove the acceptance criteria, a security check, a staging (or preview) deployment, and the production deployment the SRD describes.",
    "4. Follow the work as it moves. When an agent is blocked, unblock it, reassign, or split the task. Escalate to the board only for decisions the SRD does not cover, a risk to accept, or access you do not have.",
    "5. **Production needs the board's sign-off.** Keep the production deployment task blocked until it is approved. When the software is built, tested and running on staging, request the release:",
    "```",
    `POST /api/companies/${input.companyId}/approvals`,
    JSON.stringify({
      type: "request_board_approval",
      issueIds: ["<this task's id>"],
      payload: {
        title: `Approve the production release of ${input.projectName}`,
        summary: "What is included (REQ keys), test results, open security findings, the staging URL and the rollback plan.",
        recommendedAction: "Approve to deploy to production; reject with what must change first.",
        factoryProductionRelease: { projectId: input.projectId, version: "<release version, such as 1.0.0>" },
      },
    }, null, 1),
    "```",
    "   Then set this task to `in_review` and stop. You are woken when the board decides. If approved, unblock and run the production deployment. If rejected, plan the changes from the decision note and request again. Never deploy to production without an approved release.",
    "6. When the production deployment is done, write an issue document on this task with key `delivery-report`: what was built, where it runs, how to use it, and any open items. Then mark this task **done**.",
    "",
    "Do not change the approved scope. If the SRD is wrong or incomplete, explain the change needed in a comment and ask the board instead of building something else.",
    "",
    "## Missing roles",
    "If the work needs a role nobody below has (for example QA, DevOps, security or design), do not do it yourself and never create agents directly. Request a hire, which the board approves:",
    "```",
    `POST /api/companies/${input.companyId}/agent-hires`,
    JSON.stringify({
      name: "<role name, such as QA Engineer>",
      role: "<qa, devops, security, designer or engineer>",
      title: "<short job title>",
      capabilities: "<what this agent will do for this project>",
      reportsTo: "<your agent id>",
      inheritRuntimeFrom: "caller",
      sourceIssueIds: ["<this task's id>"],
    }, null, 1),
    "```",
    "Keep the tasks for that role unassigned until the hire is approved; you are woken when the board decides. Ask only for roles the approved scope needs.",
    "",
    "## The team",
    input.team.length > 0
      ? input.team.map((member) => `- **${member.name}** (${member.role}${member.title ? `, ${member.title}` : ""}): agent id \`${member.id}\``).join("\n")
      : "_No other agents yet. Ask the board to add the agents you need (for example an engineer, a QA engineer and a DevOps engineer)._",
    "",
    "## Approved requirements",
    formatRequirements(input.requirements),
    "",
    `## Approved SRD (v${input.srdVersion})`,
    input.srd,
  ].join("\n");
}

/** A small example the manager can follow: setup, features in parallel, checks, release approval, production. */
const DELIVERY_WORKFLOW_EXAMPLE = {
  name: "Delivery",
  nodes: [
    { id: "start", type: "trigger" },
    { id: "setup", type: "agent_task", config: { role: "devops", instructions: "Set up the project\nCreate the repository scaffold, CI and a staging environment in the project workspace." } },
    { id: "split", type: "parallel" },
    { id: "feature_auth", type: "agent_task", config: { role: "developer", instructions: "Build sign-in (REQ-001, REQ-002)\nAcceptance criteria: ..." } },
    { id: "feature_tasks", type: "agent_task", config: { role: "developer", instructions: "Build task lists (REQ-003)\nAcceptance criteria: ..." } },
    { id: "merge", type: "join", config: { joinPolicy: "all" } },
    { id: "tests", type: "agent_task", config: { role: "qa", instructions: "Prove the acceptance criteria\nRun the test plan against staging and report results." } },
    { id: "security", type: "agent_task", config: { role: "security_reviewer", instructions: "Security check\nReview the code and staging for the open security findings." } },
    { id: "staging", type: "agent_task", config: { role: "devops", instructions: "Deploy to staging\nShare the staging URL and the rollback plan." } },
    { id: "release", type: "approval", config: { approverRole: "product_owner", instructions: "Approve the production release: REQ keys included, test results, staging URL, rollback plan." } },
    { id: "production", type: "agent_task", config: { role: "devops", instructions: "Deploy to production\nDeploy the approved release and confirm it runs." } },
    { id: "done", type: "end", config: { outcome: "completed" } },
  ],
  edges: [
    { source: "start", target: "setup" }, { source: "setup", target: "split" },
    { source: "split", target: "feature_auth" }, { source: "split", target: "feature_tasks" },
    { source: "feature_auth", target: "merge" }, { source: "feature_tasks", target: "merge" },
    { source: "merge", target: "tests" }, { source: "tests", target: "security" }, { source: "security", target: "staging" },
    { source: "staging", target: "release" }, { source: "release", target: "production" }, { source: "production", target: "done" },
  ],
};

/** The manager plans delivery as a workflow the board reviews in the designer before it runs. */
export function deliveryWorkflowTaskDescription(input: {
  projectName: string;
  srdVersion: number;
  srd: string;
  requirements: FactoryRequirementBaselineEntry[];
  team: HandoverTeamMember[];
  workspace?: HandoverWorkspace | null;
  feedback?: string | null;
  /** Tasks from earlier deliveries of this project, with their status. */
  existingWork?: Array<{ identifier: string | null; title: string; status: string }>;
}): string {
  const work = (input.existingWork ?? []).filter((task) => task.status !== "cancelled");
  const line = (task: { identifier: string | null; title: string; status: string }) => `- ${task.identifier ?? "task"} (${task.status.replace("_", " ")}): ${task.title}`;
  const done = work.filter((task) => task.status === "done");
  const active = work.filter((task) => task.status === "in_progress" || task.status === "in_review");
  const open = work.filter((task) => task.status !== "done" && task.status !== "in_progress" && task.status !== "in_review");
  return [
    `You are the Workflow Automation Manager for the software project **${input.projectName}**.`,
    `The Software Requirements Document (SRD) v${input.srdVersion} below has been approved. Plan its delivery as a **workflow**: the steps the team's agents carry out, in order, with the parts that can run at the same time in parallel. The board reviews your workflow in the workflow designer, edits it if needed, and then starts it. The workflow engine creates and assigns each step's task; **you do not create tasks or assign agents in this task.**`,
    "",
    "## Where the code lives",
    input.workspace ? describeWorkspace(input.workspace) : "_No project workspace is set yet._",
    "",
    "## How to write the workflow",
    `Write an issue document on this task with key \`${FACTORY_DELIVERY_WORKFLOW_DOCUMENT_KEY}\` that holds one JSON block, then mark this task **done**. The JSON has \`name\`, \`nodes\` and \`edges\`:`,
    "- `trigger`: exactly one, the start.",
    `- \`agent_task\`: one piece of work for one agent. \`config.role\` is one of ${FACTORY_AGENT_ROLES.map((role) => `\`${role}\``).join(", ")}; the board's agents are matched by role when the run starts. \`config.instructions\`: the first line is the task title; then the outcome, the REQ keys it delivers and the acceptance criteria.`,
    "- `parallel` (two or more outgoing edges) and `join` (two or more incoming edges, `joinPolicy` `all`): steps that can run at the same time.",
    `- \`approval\`: a board sign-off; \`config.approverRole\` is one of ${FACTORY_APPROVER_ROLES.map((role) => `\`${role}\``).join(", ")}. **Put one before the production deployment**; production never runs without it.`,
    "- `end`: at least one, with `outcome` `completed`.",
    "- `edges`: `{ \"source\": \"<id>\", \"target\": \"<id>\" }`. Every step is reachable from the trigger and leads to an end. No loops: a step that fails is retried by the engine.",
    "Ids use letters, digits, `_` and `-`. Positions are not needed; the designer lays the steps out.",
    "",
    "Cover: project setup in the workspace (first), each feature (small enough for one agent, in parallel where they are independent), tests that prove the acceptance criteria, a security check, a staging deployment, the release approval, and the production deployment the SRD describes. Do not change the approved scope.",
    "",
    "Example (shape only, plan this project's own steps):",
    "```json",
    JSON.stringify(DELIVERY_WORKFLOW_EXAMPLE, null, 1),
    "```",
    ...(work.length > 0 ? [
      "",
      "## Work already done on this project",
      "An earlier delivery already built part of this project in the workspace. **Plan only the remaining work.**",
      ...(done.length > 0 ? ["", "Done: the code exists. Do not plan these again; later steps build on them.", ...done.map(line)] : []),
      ...(active.length > 0 ? ["", "In progress: an agent is still working on these. Do not duplicate them. Add a step only to finish or verify one, naming its key.", ...active.map(line)] : []),
      ...(open.length > 0 ? ["", "Not started or blocked: nobody coordinates these any more. Plan their work as steps of your workflow, naming the old key in the instructions so the board can close it.", ...open.map(line)] : []),
      "",
      "Project setup is a step only if the done work above does not already cover it.",
    ] : []),
    ...(input.feedback ? ["", "## Board feedback on your previous workflow", input.feedback] : []),
    "",
    "## The team",
    input.team.length > 0
      ? input.team.map((member) => `- **${member.name}** (${member.role}${member.title ? `, ${member.title}` : ""})`).join("\n")
      : "_No other agents yet._",
    "If a step needs a role nobody has, still include it with the right role: the board is told which roles to add before the run can start.",
    "",
    "## Approved requirements",
    formatRequirements(input.requirements),
    "",
    `## Approved SRD (v${input.srdVersion})`,
    input.srd,
  ].join("\n");
}

export interface RetrospectiveSkill {
  id: string;
  slug: string;
  name: string;
  description: string | null;
}

export function retrospectiveTaskDescription(input: {
  companyId: string;
  projectId: string;
  projectName: string;
  deliveryIssue: string;
  skills: RetrospectiveSkill[];
}): string {
  return [
    `You are the Workflow Automation Manager. Delivery of **${input.projectName}** is done. Turn what this delivery taught the team into better skills, so the next project goes faster and fails less.`,
    "",
    "## What to do",
    `1. Review the delivery task ${input.deliveryIssue} and its subtasks: comments, blockers, reassignments, failed or repeated work, test results, security findings and the production release decision.`,
    `2. Write an issue document on this task with key \`${FACTORY_RETROSPECTIVE_DOCUMENT_KEY}\`: what went well, what went wrong and why, and the lessons worth keeping. Be concrete and short. End it with one fenced JSON block of proposed skill changes:`,
    "```json",
    JSON.stringify({ proposals: [{ title: "Run database migrations before the deploy step", skill: "<existing skill slug, or null for a new skill>", change: "Exactly what to add or change in the skill's instructions.", reason: "What happened in this delivery." }] }, null, 1),
    "```",
    `   At most ${MAX_FACTORY_LEARNING_PROPOSALS} proposals. Propose only changes backed by something that happened. Never propose changes to agent permissions, budgets or approval rules. An empty list is fine.`,
    "3. If there are proposals, ask the board to approve them, then set this task to `in_review` and stop. You are woken when the board decides:",
    "```",
    `POST /api/companies/${input.companyId}/approvals`,
    JSON.stringify({
      type: "request_board_approval",
      issueIds: ["<this task's id>"],
      payload: {
        title: `Apply lessons learned from ${input.projectName}`,
        summary: "One line per proposed skill change.",
        recommendedAction: "Approve to update the skills; reject, or say in the note which proposals to skip.",
        [FACTORY_LEARNING_APPROVAL_MARKER]: { projectId: input.projectId },
      },
    }, null, 1),
    "```",
    "4. If approved, apply each approved change through the skill APIs, which keep every version so a person can restore the previous one:",
    `   - existing skill: read it with \`GET /api/companies/${input.companyId}/skills/<skillId>\`, then write the whole updated SKILL.md with \`PATCH /api/companies/${input.companyId}/skills/<skillId>/files\` and \`{ "path": "SKILL.md", "content": "…", "expectedVersionId": "<currentVersionId>" }\`. If the skill is read-only, fork it first with \`POST /api/companies/${input.companyId}/skills/<skillId>/fork\` and change the fork.`,
    `   - new skill: \`POST /api/companies/${input.companyId}/skills\` with \`{ "name": "…", "description": "…", "markdown": "…" }\`.`,
    "   Skip any proposal the decision note excludes. If rejected, change nothing.",
    "5. Add a comment listing what you changed (skill and new version) and mark this task **done**. With no proposals, mark it done after step 2.",
    "",
    "## Company skills",
    input.skills.length > 0
      ? input.skills.map((skill) => `- \`${skill.slug}\` — ${skill.name} (id \`${skill.id}\`)${skill.description ? `: ${skill.description.slice(0, 160)}` : ""}`).join("\n")
      : "_The company has no skills yet; propose new ones._",
  ].join("\n");
}

export interface SecurityFindingForTask {
  key: string;
  title: string;
  severity: string;
  category: string;
  location: string;
  description: string;
  recommendation: string;
  requirementKeys: string[];
}

function securityFindingBlock(finding: SecurityFindingForTask): string {
  return [
    `**${finding.key}** · ${finding.severity} · ${finding.category.replace(/_/g, " ")}${finding.requirementKeys.length ? ` · ${finding.requirementKeys.join(", ")}` : ""}`,
    finding.location ? `Location: ${finding.location}` : null,
    "",
    "### Risk",
    finding.description || "_Not described._",
    "",
    "### Recommendation",
    finding.recommendation || "_No recommendation given; choose the standard fix and explain it._",
  ].filter((line) => line !== null).join("\n");
}

function securityReportExample(entry: Record<string, unknown>): string {
  return ["```json", JSON.stringify({ findings: [entry] }, null, 1), "```"].join("\n");
}

export function securityFixTaskDescription(input: { projectName: string; finding: SecurityFindingForTask }): string {
  const { finding } = input;
  return [
    `Fix security finding ${finding.key} in **${input.projectName}**: ${finding.title}`,
    "",
    securityFindingBlock(finding),
    "",
    "## What to do",
    `1. When you start, write an issue document on this task with key \`${FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY}\`:`,
    securityReportExample({ finding: finding.key, status: "in_progress", evidence: "Started: <your plan in one line>" }),
    "2. Make the fix in the project's code and infrastructure, following the recommendation. If the recommendation does not fit the code as built, apply the safest equivalent and explain why.",
    "3. Add tests that prove the risk is closed (for example the negative tests the recommendation names), and run them.",
    `4. Update the same document (one entry for ${finding.key}) to report the fix:`,
    securityReportExample({ finding: finding.key, status: "fixed", evidence: "What changed, the tests that prove it, and the commit or PR link." }),
    "5. Mark this task **done**. Another agent re-checks the fix and a person verifies it; do not mark it verified yourself.",
    "",
    "Do not change the approved scope beyond what the fix needs. If the fix needs a decision (cost, a product change or access you do not have), ask in a comment and set the task to blocked.",
  ].join("\n");
}

export function securityCheckTaskDescription(input: { projectName: string; finding: SecurityFindingForTask; fixIssue: string | null }): string {
  const { finding } = input;
  return [
    `Re-check the fix for security finding ${finding.key} in **${input.projectName}**: ${finding.title}`,
    input.fixIssue ? `The fix was made in ${input.fixIssue}; read its comments and the evidence it reported.` : "Read the evidence reported on the finding.",
    "",
    securityFindingBlock(finding),
    "",
    "## What to do",
    "1. Check the code, configuration and tests yourself. Try the attack the risk describes, or the closest safe equivalent, and confirm the recommendation's tests exist and pass.",
    `2. Write an issue document on this task with key \`${FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY}\` with your result.`,
    "   If the fix holds:",
    securityReportExample({ finding: finding.key, evidence: "Re-check passed: what you checked and how." }),
    "   If it does not hold, reopen the finding:",
    securityReportExample({ finding: finding.key, status: "open", evidence: "Re-check failed: what is still exposed and why." }),
    "3. Mark this task **done**. A person makes the final verification; do not mark the finding verified.",
  ].join("\n");
}

/**
 * A security finding sent while the manager is delivering: the manager decides
 * whether it becomes acceptance criteria of a build task (code not written
 * yet) or a fix task for an engineer (code exists).
 */
export function securityRoutingTaskDescription(input: { projectName: string; finding: SecurityFindingForTask; deliveryIssue: string | null }): string {
  const { finding } = input;
  return [
    `Route security finding ${finding.key} into delivery of **${input.projectName}**: ${finding.title}`,
    input.deliveryIssue ? `It belongs to your delivery task ${input.deliveryIssue}.` : "",
    "",
    securityFindingBlock(finding),
    "",
    "## What to do",
    "1. Find the task that builds (or built) the code this finding is about.",
    "2. **If that code is not written yet**, add the recommendation to that task as acceptance criteria (edit its description or add a comment), and add this instruction to it:",
    `   "When done, report ${finding.key} as fixed in a \`${FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY}\` document on this task, with the tests that prove it."`,
    "   If no task covers it, create one as a subtask of the delivery task.",
    "3. **If the code already exists**, create a fix subtask of the delivery task for the best-suited agent, with the risk, the recommendation and the same reporting instruction.",
    `4. Then write a \`${FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY}\` document on **this** task marking the finding in progress, naming the task that will fix it:`,
    securityReportExample({ finding: finding.key, status: "in_progress", evidence: "Folded into <task> as acceptance criteria" }),
    "5. Mark this task **done**. Do not report the finding fixed yourself; the task that changes the code does that, and a re-check follows.",
  ].filter((line) => line !== "").join("\n");
}
