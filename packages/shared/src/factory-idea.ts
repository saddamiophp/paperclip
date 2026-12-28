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
