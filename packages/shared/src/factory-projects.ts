import { z } from "zod";

/**
 * AI Software Factory — project intake and specification contracts.
 *
 * The intake questionnaire is a versioned, closed definition: questions have
 * fixed types and conditions only reference earlier answers, so the server can
 * validate answers without evaluating user-supplied logic. Requirements carry
 * stable per-project keys (REQ-001, ...) that later modules link tests,
 * decisions and Jira issues to.
 */

// ---------------------------------------------------------------------------
// Intake questionnaire
// ---------------------------------------------------------------------------

export const FACTORY_INTAKE_QUESTION_TYPES = [
  "text",
  "long_text",
  "single_choice",
  "multi_choice",
  "boolean",
  "number",
  "date",
] as const;
export type FactoryIntakeQuestionType = (typeof FACTORY_INTAKE_QUESTION_TYPES)[number];

export type FactoryIntakeAnswer = string | number | boolean | string[] | null;
export type FactoryIntakeAnswers = Record<string, FactoryIntakeAnswer>;

/** Show a question only when an earlier answer matches. */
export type FactoryIntakeCondition =
  | { questionId: string; equals: string | boolean }
  | { questionId: string; includes: string };

export interface FactoryIntakeQuestion {
  id: string;
  label: string;
  help?: string;
  type: FactoryIntakeQuestionType;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  showIf?: FactoryIntakeCondition;
  /** Inclusive bounds for number questions. */
  min?: number;
  max?: number;
}

export interface FactoryIntakeSection {
  id: string;
  title: string;
  description: string;
  questions: FactoryIntakeQuestion[];
}

export interface FactoryIntakeQuestionnaire {
  version: number;
  sections: FactoryIntakeSection[];
}

export const FACTORY_INTAKE_QUESTIONNAIRE: FactoryIntakeQuestionnaire = {
  version: 1,
  sections: [
    {
      id: "product",
      title: "Product",
      description: "What are we building, and for whom?",
      questions: [
        { id: "problem", label: "What problem does this product solve?", type: "long_text", required: true },
        { id: "target_users", label: "Who are the primary users?", help: "Roles, customer segments or internal teams.", type: "long_text", required: true },
        { id: "goals", label: "What does success look like?", help: "Measurable outcomes, for example \"reduce onboarding time to 1 day\".", type: "long_text", required: true },
        {
          id: "project_type",
          label: "Is this a new product or a change to an existing one?",
          type: "single_choice",
          required: true,
          options: [
            { value: "new", label: "New product" },
            { value: "existing", label: "Change to an existing product" },
          ],
        },
        { id: "existing_system", label: "Describe the existing system and its technology.", type: "long_text", required: true, showIf: { questionId: "project_type", equals: "existing" } },
      ],
    },
    {
      id: "scope",
      title: "Scope",
      description: "Where it runs and what it connects to.",
      questions: [
        {
          id: "platforms",
          label: "Which platforms are in scope?",
          type: "multi_choice",
          required: true,
          options: [
            { value: "web", label: "Web app" },
            { value: "mobile", label: "Mobile app" },
            { value: "desktop", label: "Desktop app" },
            { value: "api", label: "Public API" },
          ],
        },
        {
          id: "mobile_platforms",
          label: "Which mobile platforms?",
          type: "multi_choice",
          required: true,
          showIf: { questionId: "platforms", includes: "mobile" },
          options: [
            { value: "ios", label: "iOS" },
            { value: "android", label: "Android" },
          ],
        },
        { id: "needs_auth", label: "Do users need to sign in?", type: "boolean", required: true },
        {
          id: "auth_methods",
          label: "How should users sign in?",
          type: "multi_choice",
          required: true,
          showIf: { questionId: "needs_auth", equals: true },
          options: [
            { value: "email_password", label: "Email and password" },
            { value: "sso", label: "Company SSO (SAML / OIDC)" },
            { value: "social", label: "Google / Microsoft / Apple" },
            { value: "magic_link", label: "Magic link" },
          ],
        },
        { id: "integrations", label: "Which external systems must it integrate with?", help: "Payment providers, CRMs, ERPs, internal services.", type: "long_text" },
        { id: "out_of_scope", label: "What is explicitly out of scope?", type: "long_text" },
      ],
    },
    {
      id: "data",
      title: "Data and compliance",
      description: "Sensitive data and the rules that apply to it.",
      questions: [
        { id: "handles_personal_data", label: "Will it store personal data?", type: "boolean", required: true },
        {
          id: "regulations",
          label: "Which regulations apply?",
          type: "multi_choice",
          required: true,
          showIf: { questionId: "handles_personal_data", equals: true },
          options: [
            { value: "gdpr", label: "GDPR" },
            { value: "hipaa", label: "HIPAA" },
            { value: "pci_dss", label: "PCI DSS" },
            { value: "soc2", label: "SOC 2" },
            { value: "none", label: "None known yet" },
          ],
        },
        { id: "data_residency", label: "Are there data residency requirements?", help: "For example \"EU only\".", type: "text", showIf: { questionId: "handles_personal_data", equals: true } },
      ],
    },
    {
      id: "quality",
      title: "Quality",
      description: "Scale, availability and performance expectations.",
      questions: [
        { id: "expected_users", label: "How many users at launch?", type: "number", required: true, min: 0, max: 1_000_000_000 },
        {
          id: "availability",
          label: "What availability is expected?",
          type: "single_choice",
          required: true,
          options: [
            { value: "best_effort", label: "Best effort" },
            { value: "99_5", label: "99.5%" },
            { value: "99_9", label: "99.9%" },
            { value: "99_99", label: "99.99%" },
          ],
        },
        { id: "performance", label: "Any performance targets?", help: "For example \"pages load in under 2 seconds\".", type: "text" },
      ],
    },
    {
      id: "delivery",
      title: "Delivery",
      description: "Timeline, budget and constraints.",
      questions: [
        { id: "target_date", label: "Target launch date", type: "date" },
        {
          id: "budget_range",
          label: "Budget range",
          type: "single_choice",
          options: [
            { value: "under_25k", label: "Under 25k" },
            { value: "25k_100k", label: "25k – 100k" },
            { value: "100k_500k", label: "100k – 500k" },
            { value: "over_500k", label: "Over 500k" },
            { value: "unknown", label: "Not decided" },
          ],
        },
        { id: "tech_constraints", label: "Required or forbidden technologies?", type: "long_text" },
        { id: "stakeholders", label: "Who approves the specification?", help: "Names or roles of the people who sign off.", type: "text", required: true },
      ],
    },
  ],
};

const MAX_TEXT = 200;
const MAX_LONG_TEXT = 10_000;

function allQuestions(questionnaire: FactoryIntakeQuestionnaire): FactoryIntakeQuestion[] {
  return questionnaire.sections.flatMap((section) => section.questions);
}

function isAnswered(answer: FactoryIntakeAnswer | undefined): boolean {
  if (answer === null || answer === undefined) return false;
  if (typeof answer === "string") return answer.trim().length > 0;
  if (Array.isArray(answer)) return answer.length > 0;
  return true;
}

/** Whether a question is shown, given the answers so far. A question whose
 * condition depends on a hidden question is hidden too. */
export function isFactoryIntakeQuestionVisible(
  question: FactoryIntakeQuestion,
  answers: FactoryIntakeAnswers,
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): boolean {
  if (!question.showIf) return true;
  const parent = allQuestions(questionnaire).find((item) => item.id === question.showIf!.questionId);
  if (!parent || !isFactoryIntakeQuestionVisible(parent, answers, questionnaire)) return false;
  const value = answers[parent.id];
  if ("equals" in question.showIf) return value === question.showIf.equals;
  return Array.isArray(value) && value.includes(question.showIf.includes);
}

export function visibleFactoryIntakeQuestions(
  answers: FactoryIntakeAnswers,
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): FactoryIntakeQuestion[] {
  return allQuestions(questionnaire).filter((question) => isFactoryIntakeQuestionVisible(question, answers, questionnaire));
}

export interface FactoryIntakeIssue {
  questionId: string;
  message: string;
}

function answerShapeIssue(question: FactoryIntakeQuestion, answer: FactoryIntakeAnswer): string | null {
  if (answer === null) return null;
  const optionValues = new Set((question.options ?? []).map((option) => option.value));
  switch (question.type) {
    case "text":
    case "long_text": {
      if (typeof answer !== "string") return "Expected text.";
      const limit = question.type === "text" ? MAX_TEXT : MAX_LONG_TEXT;
      return answer.length > limit ? `Keep this under ${limit} characters.` : null;
    }
    case "single_choice":
      return typeof answer === "string" && optionValues.has(answer) ? null : "Choose one of the options.";
    case "multi_choice":
      if (!Array.isArray(answer) || !answer.every((value) => optionValues.has(value))) return "Choose from the options.";
      return new Set(answer).size === answer.length ? null : "Each option can be chosen once.";
    case "boolean":
      return typeof answer === "boolean" ? null : "Answer yes or no.";
    case "number":
      if (typeof answer !== "number" || !Number.isFinite(answer)) return "Expected a number.";
      if (question.min !== undefined && answer < question.min) return `Must be at least ${question.min}.`;
      if (question.max !== undefined && answer > question.max) return `Must be at most ${question.max}.`;
      return null;
    case "date":
      return typeof answer === "string" && /^\d{4}-\d{2}-\d{2}$/.test(answer) && !Number.isNaN(Date.parse(answer)) ? null : "Expected a date (YYYY-MM-DD).";
  }
}

/**
 * Validates answers against the questionnaire. Unknown question IDs and
 * malformed values are always issues; with `requireComplete`, every visible
 * required question must also be answered (used when submitting the intake).
 */
export function validateFactoryIntakeAnswers(
  answers: FactoryIntakeAnswers,
  options: { requireComplete?: boolean } = {},
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): FactoryIntakeIssue[] {
  const issues: FactoryIntakeIssue[] = [];
  const byId = new Map(allQuestions(questionnaire).map((question) => [question.id, question]));
  for (const [questionId, answer] of Object.entries(answers)) {
    const question = byId.get(questionId);
    if (!question) {
      issues.push({ questionId, message: "Unknown question." });
      continue;
    }
    const shape = answerShapeIssue(question, answer);
    if (shape) issues.push({ questionId, message: shape });
  }
  if (options.requireComplete) {
    for (const question of visibleFactoryIntakeQuestions(answers, questionnaire)) {
      if (question.required && !isAnswered(answers[question.id])) {
        issues.push({ questionId: question.id, message: "This question needs an answer." });
      }
    }
  }
  return issues;
}

/** Drops answers to questions that are hidden by the current answers, so a
 * changed branch does not leave stale answers behind. */
export function pruneFactoryIntakeAnswers(
  answers: FactoryIntakeAnswers,
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): FactoryIntakeAnswers {
  const visible = new Set(visibleFactoryIntakeQuestions(answers, questionnaire).map((question) => question.id));
  return Object.fromEntries(Object.entries(answers).filter(([questionId, answer]) => visible.has(questionId) && isAnswered(answer)));
}

/** Answered / total for the visible required questions. */
export function factoryIntakeProgress(
  answers: FactoryIntakeAnswers,
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): { answered: number; required: number } {
  const required = visibleFactoryIntakeQuestions(answers, questionnaire).filter((question) => question.required);
  return { answered: required.filter((question) => isAnswered(answers[question.id])).length, required: required.length };
}

const intakeAnswerSchema = z.union([
  z.string().max(MAX_LONG_TEXT),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(100)).max(50),
  z.null(),
]);

export const saveFactoryIntakeSchema = z.object({
  answers: z.record(z.string().max(100), intakeAnswerSchema),
}).strict();
export type SaveFactoryIntakeInput = z.infer<typeof saveFactoryIntakeSchema>;

export const FACTORY_INTAKE_STATUSES = ["draft", "submitted"] as const;
export type FactoryIntakeStatus = (typeof FACTORY_INTAKE_STATUSES)[number];

// ---------------------------------------------------------------------------
// Specification and requirements
// ---------------------------------------------------------------------------

/**
 * draft: requirements are editable.
 * in_review: submitted for approval; requirements are locked.
 * approved: the approved baseline is recorded; editing starts a new draft.
 * changes_requested: the approval was rejected; edit and resubmit.
 */
export const FACTORY_SPEC_STATUSES = ["draft", "in_review", "approved", "changes_requested"] as const;
export type FactorySpecStatus = (typeof FACTORY_SPEC_STATUSES)[number];

export const FACTORY_REQUIREMENT_STATUSES = ["draft", "approved"] as const;
export type FactoryRequirementStatus = (typeof FACTORY_REQUIREMENT_STATUSES)[number];

export const FACTORY_REQUIREMENT_KINDS = ["functional", "non_functional", "constraint"] as const;
export type FactoryRequirementKind = (typeof FACTORY_REQUIREMENT_KINDS)[number];

/** MoSCoW priority. */
export const FACTORY_REQUIREMENT_PRIORITIES = ["must", "should", "could", "wont"] as const;
export type FactoryRequirementPriority = (typeof FACTORY_REQUIREMENT_PRIORITIES)[number];

export const MAX_FACTORY_REQUIREMENTS_PER_PROJECT = 500;

/** Stable key for the Nth requirement of a project: REQ-001, REQ-002, ... */
export function factoryRequirementKey(number: number): string {
  return `REQ-${String(number).padStart(3, "0")}`;
}

const acceptanceCriteriaSchema = z.array(z.string().trim().min(1).max(1_000)).max(30);

export const createFactoryRequirementSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5_000).default(""),
  kind: z.enum(FACTORY_REQUIREMENT_KINDS).default("functional"),
  priority: z.enum(FACTORY_REQUIREMENT_PRIORITIES).default("should"),
  acceptanceCriteria: acceptanceCriteriaSchema.default([]),
}).strict();
export type CreateFactoryRequirementInput = z.infer<typeof createFactoryRequirementSchema>;

export const updateFactoryRequirementSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(5_000).optional(),
  kind: z.enum(FACTORY_REQUIREMENT_KINDS).optional(),
  priority: z.enum(FACTORY_REQUIREMENT_PRIORITIES).optional(),
  acceptanceCriteria: acceptanceCriteriaSchema.optional(),
}).strict();
export type UpdateFactoryRequirementInput = z.infer<typeof updateFactoryRequirementSchema>;

/** Snapshot of one requirement in an approved baseline. */
export interface FactoryRequirementBaselineEntry {
  key: string;
  title: string;
  description: string;
  kind: FactoryRequirementKind;
  priority: FactoryRequirementPriority;
  acceptanceCriteria: string[];
}

// ---------------------------------------------------------------------------
// AI generation: agent-drafted intake, specification and SDLC documents
// ---------------------------------------------------------------------------

/**
 * intake_spec: an agent drafts the intake answers and requirements from the
 * project brief. sdlc_docs: after the specification is approved, an agent
 * writes the SRD and SLD. Every generation runs as a Paperclip task assigned
 * to the chosen agent; its result is imported as a draft that people review.
 * idea_questions, idea_srd and handover drive the idea-to-delivery path in
 * factory-idea.ts.
 */
export const FACTORY_GENERATION_KINDS = ["intake_spec", "sdlc_docs", "test_plan", "decisions", "security_review", "design_brief", "idea_questions", "idea_srd", "handover"] as const;
export type FactoryGenerationKind = (typeof FACTORY_GENERATION_KINDS)[number];

export const FACTORY_GENERATION_STATUSES = ["running", "imported", "failed", "cancelled"] as const;
export type FactoryGenerationStatus = (typeof FACTORY_GENERATION_STATUSES)[number];

/** Issue document keys the drafting agent writes its result to. */
export const FACTORY_GENERATION_DOCUMENT_KEYS = {
  intake_spec: "factory-intake-spec",
  idea_questions: "factory-questions",
  srd: "srd",
  sld: "sld",
  test_plan: "test-plan",
  decisions: "decisions",
  security_review: "security-findings",
  design_brief: "design-brief",
} as const;

export const FACTORY_DOCUMENT_KINDS = ["srd", "sld"] as const;
export type FactoryDocumentKind = (typeof FACTORY_DOCUMENT_KINDS)[number];

/** Same lifecycle as the specification. */
export type FactoryDocumentStatus = FactorySpecStatus;

export const FACTORY_DOCUMENT_DEFINITIONS: Record<FactoryDocumentKind, { title: string; summary: string; sections: string[] }> = {
  srd: {
    title: "Software Requirements Document (SRD)",
    summary: "What the system must do: scope, users, functional and non-functional requirements, traced to REQ keys.",
    sections: [
      "Introduction (purpose, scope, definitions)",
      "Overall description (product perspective, user classes, operating environment, assumptions and dependencies)",
      "Functional requirements (grouped by feature, each traced to its REQ key, with acceptance criteria)",
      "Non-functional requirements (performance, availability, security, privacy and compliance)",
      "External interfaces and integrations",
      "Data requirements",
      "Out of scope",
      "Traceability matrix (REQ key → section)",
    ],
  },
  sld: {
    title: "Solution Level Design (SLD)",
    summary: "How the system will be built: architecture, components, data model, APIs, deployment and risks.",
    sections: [
      "Architecture overview (context diagram described in text, main components and their responsibilities)",
      "Technology choices and rationale",
      "Component design",
      "Data model (entities, key fields, relationships)",
      "API design (endpoints or interfaces with request and response shapes)",
      "Security design (authentication, authorization, data protection)",
      "Deployment, environments and observability",
      "Delivery plan (milestones and work breakdown traced to REQ keys)",
      "Risks, open questions and mitigations",
    ],
  },
};

export const MAX_FACTORY_BRIEF_LENGTH = 20_000;
export const MAX_FACTORY_DOCUMENT_LENGTH = 200_000;

export const startFactoryIntakeSpecGenerationSchema = z.object({
  agentId: z.string().uuid(),
  brief: z.string().trim().min(20, "Describe the project in at least a sentence or two.").max(MAX_FACTORY_BRIEF_LENGTH),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactoryIntakeSpecGenerationInput = z.infer<typeof startFactoryIntakeSpecGenerationSchema>;

export const startFactorySdlcGenerationSchema = z.object({
  agentId: z.string().uuid(),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactorySdlcGenerationInput = z.infer<typeof startFactorySdlcGenerationSchema>;

export const updateFactoryDocumentSchema = z.object({
  body: z.string().max(MAX_FACTORY_DOCUMENT_LENGTH),
  expectedVersion: z.number().int().min(0),
}).strict();
export type UpdateFactoryDocumentInput = z.infer<typeof updateFactoryDocumentSchema>;

const draftRequirementSchema = z.object({
  title: z.string().trim().min(1).transform((value) => value.slice(0, 200)),
  description: z.string().optional().default("").transform((value) => value.trim().slice(0, 5_000)),
  kind: z.enum(FACTORY_REQUIREMENT_KINDS).catch("functional"),
  priority: z.enum(FACTORY_REQUIREMENT_PRIORITIES).catch("should"),
  acceptanceCriteria: z.array(z.unknown()).catch([]).transform((items) => items
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 1_000))
    .slice(0, 30)),
});

/** Valid requirements from an agent's raw list; invalid ones are reported in `warnings`. */
export function parseFactoryDraftRequirements(raw: unknown, warnings: string[]): CreateFactoryRequirementInput[] {
  const requirements: CreateFactoryRequirementInput[] = [];
  if (!Array.isArray(raw)) {
    warnings.push("The draft has no requirements list.");
    return requirements;
  }
  raw.slice(0, MAX_FACTORY_REQUIREMENTS_PER_PROJECT).forEach((item, index) => {
    const parsed = draftRequirementSchema.safeParse(item);
    if (parsed.success) requirements.push(parsed.data);
    else warnings.push(`Ignored requirement ${index + 1}: it has no title.`);
  });
  if (raw.length > MAX_FACTORY_REQUIREMENTS_PER_PROJECT) {
    warnings.push(`Kept the first ${MAX_FACTORY_REQUIREMENTS_PER_PROJECT} requirements.`);
  }
  return requirements;
}

export interface FactoryIntakeSpecDraft {
  answers: FactoryIntakeAnswers;
  requirements: CreateFactoryRequirementInput[];
  /** Parts of the draft that were dropped, for the reviewer. */
  warnings: string[];
}

/** A fenced code block with any info string (json, mermaid, …); group 1 is its body. */
export const FACTORY_FENCED_BLOCK = /```[^\n`]*\n([\s\S]*?)```/g;

/** The last fenced ```json block of a markdown document, or the whole text when it is bare JSON. */
export function extractFactoryJsonBlock(markdown: string): unknown {
  const blocks = [...markdown.matchAll(FACTORY_FENCED_BLOCK)].map((match) => match[1]!);
  const candidates = blocks.length > 0 ? blocks.reverse() : [markdown];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate.trim());
    } catch {
      // Try the next block.
    }
  }
  throw new Error("The agent's document has no valid JSON block.");
}

/**
 * Reads an agent's intake and specification draft. Malformed answers and
 * requirements are dropped with a warning instead of failing the whole draft,
 * so a reviewer keeps everything usable the agent produced.
 */
export function parseFactoryIntakeSpecDraft(
  markdown: string,
  questionnaire: FactoryIntakeQuestionnaire = FACTORY_INTAKE_QUESTIONNAIRE,
): FactoryIntakeSpecDraft {
  const raw = extractFactoryJsonBlock(markdown);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The draft must be a JSON object with answers and requirements.");
  const record = raw as { answers?: unknown; requirements?: unknown };
  const warnings: string[] = [];

  const answers: FactoryIntakeAnswers = {};
  const knownQuestions = new Set(allQuestions(questionnaire).map((question) => question.id));
  if (record.answers && typeof record.answers === "object" && !Array.isArray(record.answers)) {
    for (const [questionId, value] of Object.entries(record.answers as Record<string, unknown>)) {
      if (!knownQuestions.has(questionId)) {
        warnings.push(`Ignored an answer to unknown question "${questionId}".`);
        continue;
      }
      const parsed = intakeAnswerSchema.safeParse(value);
      const candidate = parsed.success ? parsed.data : undefined;
      if (candidate === undefined || validateFactoryIntakeAnswers({ [questionId]: candidate }, {}, questionnaire).length > 0) {
        warnings.push(`Ignored an invalid answer to "${questionId}".`);
        continue;
      }
      answers[questionId] = candidate;
    }
  } else {
    warnings.push("The draft has no intake answers.");
  }

  const requirements = parseFactoryDraftRequirements(record.requirements, warnings);
  return { answers: pruneFactoryIntakeAnswers(answers, questionnaire), requirements, warnings };
}
