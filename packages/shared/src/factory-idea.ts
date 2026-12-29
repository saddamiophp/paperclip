import { z } from "zod";
import {
  FACTORY_FENCED_BLOCK,
  MAX_FACTORY_BRIEF_LENGTH,
  extractFactoryJsonBlock,
  parseFactoryDraftRequirements,
  type CreateFactoryRequirementInput,
} from "./factory-projects.js";

/**
 * AI Software Factory: the idea-to-delivery path.
 *
 * A person types an idea. An agent turns it into a short list of clarifying
 * questions. The person answers them, and the agent writes one Software
 * Requirements Document (SRD) with the solution design as a section and the
 * requirements as a JSON block. One board approval of the SRD sets the
 * requirement baseline, and the Workflow Automation Manager agent then plans
 * and runs delivery with the team's agents.
 */

export const MAX_FACTORY_IDEA_QUESTIONS = 12;
export const MAX_FACTORY_IDEA_ANSWER_LENGTH = 5_000;

export interface FactoryIdeaQuestion {
  /** Stable id within one questionnaire, such as q1. */
  id: string;
  question: string;
  /** Why the answer matters for the build. */
  why: string;
  /** Suggested answers; the person may still type their own. */
  options: string[];
  /** What the agent will assume if the question is left blank. */
  assumption: string;
}

export type FactoryIdeaAnswers = Record<string, string>;

/** Where a project is on the idea-to-delivery path, derived from its records. */
export const FACTORY_IDEA_STAGES = [
  "idea",
  "questions_drafting",
  "answering",
  "srd_drafting",
  "srd_review",
  "srd_in_approval",
  "handing_over",
  "workflow_drafting",
  "workflow_review",
  "building",
  "delivered",
] as const;
export type FactoryIdeaStage = (typeof FACTORY_IDEA_STAGES)[number];

/** Paperclip agent roles, in order of preference, for each idea-path job. */
export const FACTORY_IDEA_DRAFTER_ROLES = ["cto", "pm", "researcher", "ceo", "general"] as const;
export const FACTORY_IDEA_MANAGER_ROLES = ["pm", "ceo", "cto", "general"] as const;
/** Roles, in order of preference, for the delivery records' drafting tasks. */
export const FACTORY_RECORD_AGENT_ROLES = {
  test_plan: ["qa", "engineer", "cto", "pm", "general"],
  security_review: ["security", "cto", "engineer", "devops", "general"],
  decisions: ["cto", "engineer", "pm", "general"],
  design_brief: ["designer", "pm", "cto", "general"],
} as const;

const optionalAgentId = z.string().uuid().optional();

export const startFactoryIdeaSchema = z.object({
  idea: z.string().trim().min(20, "Describe the idea in at least a sentence or two.").max(MAX_FACTORY_BRIEF_LENGTH),
  agentId: optionalAgentId,
}).strict();
export type StartFactoryIdeaInput = z.infer<typeof startFactoryIdeaSchema>;

export const answerFactoryIdeaSchema = z.object({
  answers: z.record(z.string().min(1).max(40), z.string().max(MAX_FACTORY_IDEA_ANSWER_LENGTH)),
  agentId: optionalAgentId,
}).strict();
export type AnswerFactoryIdeaInput = z.infer<typeof answerFactoryIdeaSchema>;

export const reviseFactoryIdeaSrdSchema = z.object({
  feedback: z.string().trim().min(3, "Say what should change.").max(5_000),
  agentId: optionalAgentId,
}).strict();
export type ReviseFactoryIdeaSrdInput = z.infer<typeof reviseFactoryIdeaSrdSchema>;

const questionSchema = z.object({
  question: z.string().trim().min(3).transform((value) => value.slice(0, 500)),
  why: z.string().optional().default("").transform((value) => value.trim().slice(0, 500)),
  options: z.array(z.unknown()).catch([]).transform((items) => items
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 200))
    .slice(0, 8)),
  assumption: z.string().optional().default("").transform((value) => value.trim().slice(0, 500)),
});

/**
 * Reads the agent's clarifying questions. Ids are assigned here (q1, q2, ...)
 * so answers never depend on ids the agent chose.
 */
export function parseFactoryIdeaQuestions(markdown: string): { questions: FactoryIdeaQuestion[]; warnings: string[] } {
  const raw = extractFactoryJsonBlock(markdown);
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? (raw as { questions?: unknown }).questions : undefined;
  if (!Array.isArray(list)) throw new Error("The questions document must end with a JSON block that has a questions list.");
  const warnings: string[] = [];
  const questions: FactoryIdeaQuestion[] = [];
  for (const [index, item] of list.entries()) {
    if (questions.length >= MAX_FACTORY_IDEA_QUESTIONS) {
      warnings.push(`Kept the first ${MAX_FACTORY_IDEA_QUESTIONS} questions.`);
      break;
    }
    const parsed = questionSchema.safeParse(item);
    if (!parsed.success) {
      warnings.push(`Ignored question ${index + 1}: it has no question text.`);
      continue;
    }
    questions.push({ id: `q${questions.length + 1}`, ...parsed.data });
  }
  return { questions, warnings };
}

/** Answers kept for known questions only, trimmed; blanks are dropped. */
export function pruneFactoryIdeaAnswers(questions: FactoryIdeaQuestion[], answers: FactoryIdeaAnswers): FactoryIdeaAnswers {
  const known = new Set(questions.map((question) => question.id));
  const kept: FactoryIdeaAnswers = {};
  for (const [id, value] of Object.entries(answers)) {
    const text = value.trim();
    if (known.has(id) && text) kept[id] = text.slice(0, MAX_FACTORY_IDEA_ANSWER_LENGTH);
  }
  return kept;
}

export interface FactoryIdeaSrdDraft {
  /** The SRD markdown without its trailing requirements JSON block. */
  body: string;
  requirements: CreateFactoryRequirementInput[];
  warnings: string[];
}

/**
 * Splits the agent's SRD into the readable document and its requirements.
 * The SRD is kept even when the JSON block is missing or broken, so a reviewer
 * never loses the agent's writing; the problem is reported as a warning.
 */
export function parseFactoryIdeaSrd(markdown: string): FactoryIdeaSrdDraft {
  const warnings: string[] = [];
  // The last fenced block that parses as JSON carries the requirements.
  for (const match of [...markdown.matchAll(FACTORY_FENCED_BLOCK)].reverse()) {
    let raw: unknown;
    try {
      raw = JSON.parse(match[1]!.trim());
    } catch {
      continue;
    }
    const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? (raw as { requirements?: unknown }).requirements : undefined;
    const requirements = parseFactoryDraftRequirements(list, warnings);
    const body = markdown.slice(0, match.index) + markdown.slice(match.index! + match[0].length);
    return { body: body.trim(), requirements, warnings };
  }
  warnings.push("The SRD has no readable requirements JSON block, so no requirements were imported.");
  return { body: markdown.trim(), requirements: [], warnings };
}

/**
 * Lessons learned. Once delivery is done, the manager writes a retrospective
 * with proposed changes to the company's skills. The board approves them as
 * one request_board_approval carrying this marker, and the manager applies the
 * approved changes through Paperclip's skill APIs, which keep version history
 * and restore (Skill Studio) as the rollback path.
 */
export const FACTORY_RETROSPECTIVE_DOCUMENT_KEY = "factory-retrospective";
export const FACTORY_LEARNING_APPROVAL_MARKER = "factoryLearning";
export const MAX_FACTORY_LEARNING_PROPOSALS = 10;

export interface FactoryLearningProposal {
  title: string;
  /** Slug of the existing company skill to change, or null for a new skill. */
  skill: string | null;
  /** What to add or change in the skill, in plain words. */
  change: string;
  /** What happened in this delivery that makes the change worthwhile. */
  reason: string;
}

export interface FactoryRetrospectiveDraft {
  /** The retrospective markdown without its trailing proposals JSON block. */
  body: string;
  proposals: FactoryLearningProposal[];
  warnings: string[];
}

const learningProposalSchema = z.object({
  title: z.string().trim().min(3).transform((value) => value.slice(0, 200)),
  skill: z.string().nullable().optional().transform((value) => (value?.trim() ? value.trim().slice(0, 200) : null)),
  change: z.string().trim().min(3).transform((value) => value.slice(0, 4_000)),
  reason: z.string().optional().default("").transform((value) => value.trim().slice(0, 1_000)),
});

/** Splits the retrospective into the readable lessons and the proposed skill changes. */
export function parseFactoryRetrospective(markdown: string): FactoryRetrospectiveDraft {
  const warnings: string[] = [];
  for (const match of [...markdown.matchAll(FACTORY_FENCED_BLOCK)].reverse()) {
    let raw: unknown;
    try {
      raw = JSON.parse(match[1]!.trim());
    } catch {
      continue;
    }
    const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? (raw as { proposals?: unknown }).proposals : undefined;
    if (!Array.isArray(list)) continue;
    const proposals: FactoryLearningProposal[] = [];
    for (const [index, item] of list.entries()) {
      if (proposals.length >= MAX_FACTORY_LEARNING_PROPOSALS) {
        warnings.push(`Kept the first ${MAX_FACTORY_LEARNING_PROPOSALS} proposals.`);
        break;
      }
      const parsed = learningProposalSchema.safeParse(item);
      if (parsed.success) proposals.push(parsed.data);
      else warnings.push(`Ignored proposal ${index + 1}: it needs a title and a change.`);
    }
    const body = markdown.slice(0, match.index) + markdown.slice(match.index! + match[0].length);
    return { body: body.trim(), proposals, warnings };
  }
  return { body: markdown.trim(), proposals: [], warnings: markdown.trim() ? ["The retrospective has no proposals JSON block."] : [] };
}

/** One SRD version as the drafting agent wrote it, for history and comparison. */
export interface FactorySrdVersion {
  version: number;
  /** The SRD text without its requirements JSON block. */
  body: string;
  requirements: CreateFactoryRequirementInput[];
  /** The reviewer's change request this version answers; null for the first draft. */
  feedback: string | null;
  agentId: string | null;
  agentName: string | null;
  createdAt: string | Date;
  approved: boolean;
  current: boolean;
}

export interface FactoryRequirementChange {
  title: string;
  /** What differs: priority, kind, description or acceptance criteria. */
  fields: Array<"priority" | "kind" | "description" | "acceptanceCriteria">;
  before: CreateFactoryRequirementInput;
  after: CreateFactoryRequirementInput;
}

export interface FactoryRequirementComparison {
  added: CreateFactoryRequirementInput[];
  removed: CreateFactoryRequirementInput[];
  changed: FactoryRequirementChange[];
  unchanged: number;
}

function requirementMatchKey(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Compares two versions' requirements. Keys are reassigned on every draft, so
 * requirements are matched by title (ignoring case and punctuation).
 */
export function compareFactoryRequirements(
  previous: CreateFactoryRequirementInput[],
  next: CreateFactoryRequirementInput[],
): FactoryRequirementComparison {
  const before = new Map(previous.map((requirement) => [requirementMatchKey(requirement.title), requirement]));
  const seen = new Set<string>();
  const result: FactoryRequirementComparison = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const after of next) {
    const key = requirementMatchKey(after.title);
    const old = before.get(key);
    if (!old || seen.has(key)) {
      result.added.push(after);
      continue;
    }
    seen.add(key);
    const fields: FactoryRequirementChange["fields"] = [];
    if (old.priority !== after.priority) fields.push("priority");
    if (old.kind !== after.kind) fields.push("kind");
    if ((old.description ?? "").trim() !== (after.description ?? "").trim()) fields.push("description");
    if (JSON.stringify(old.acceptanceCriteria ?? []) !== JSON.stringify(after.acceptanceCriteria ?? [])) fields.push("acceptanceCriteria");
    if (fields.length > 0) result.changed.push({ title: after.title, fields, before: old, after });
    else result.unchanged += 1;
  }
  for (const [key, old] of before) if (!seen.has(key)) result.removed.push(old);
  return result;
}
