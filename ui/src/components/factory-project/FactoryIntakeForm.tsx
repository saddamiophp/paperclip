import { useEffect, useMemo, useState } from "react";
import { Check, CircleAlert, Send, Save } from "lucide-react";
import {
  factoryIntakeProgress,
  isFactoryIntakeQuestionVisible,
  pruneFactoryIntakeAnswers,
  validateFactoryIntakeAnswers,
  type FactoryIntakeAnswer,
  type FactoryIntakeAnswers,
  type FactoryIntakeIssue,
  type FactoryIntakeQuestion,
} from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryIntakeIssuesFromError, factoryProjectsApi, type FactoryIntake } from "../../api/factory-projects";

function ChoiceChips({
  question,
  value,
  multiple,
  onChange,
}: {
  question: FactoryIntakeQuestion;
  value: FactoryIntakeAnswer | undefined;
  multiple: boolean;
  onChange: (value: FactoryIntakeAnswer) => void;
}) {
  const selected = new Set(Array.isArray(value) ? value : typeof value === "string" ? [value] : []);
  return (
    <div className="flex flex-wrap gap-2" role={multiple ? "group" : "radiogroup"} aria-label={question.label}>
      {(question.options ?? []).map((option) => {
        const active = selected.has(option.value);
        return (
          <button
            key={option.value}
            type="button"
            role={multiple ? "checkbox" : "radio"}
            aria-checked={active}
            onClick={() => {
              if (!multiple) return onChange(active ? null : option.value);
              const next = new Set(selected);
              if (active) next.delete(option.value);
              else next.add(option.value);
              onChange((question.options ?? []).map((item) => item.value).filter((item) => next.has(item)));
            }}
            className="factory-chip inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm"
          >
            {active ? <Check className="h-3.5 w-3.5" /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function QuestionField({
  question,
  value,
  issue,
  onChange,
}: {
  question: FactoryIntakeQuestion;
  value: FactoryIntakeAnswer | undefined;
  issue: string | undefined;
  onChange: (value: FactoryIntakeAnswer) => void;
}) {
  const inputId = `intake-${question.id}`;
  let control;
  switch (question.type) {
    case "long_text":
      control = <Textarea id={inputId} rows={3} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} aria-invalid={issue ? true : undefined} />;
      break;
    case "text":
      control = <Input id={inputId} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} aria-invalid={issue ? true : undefined} />;
      break;
    case "number":
      control = (
        <Input
          id={inputId}
          type="number"
          inputMode="numeric"
          className="max-w-48"
          min={question.min}
          max={question.max}
          value={typeof value === "number" ? String(value) : ""}
          onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))}
          aria-invalid={issue ? true : undefined}
        />
      );
      break;
    case "date":
      control = <Input id={inputId} type="date" className="max-w-48" value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value || null)} aria-invalid={issue ? true : undefined} />;
      break;
    case "boolean":
      control = (
        <ChoiceChips
          question={{ ...question, options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] }}
          value={value === true ? "yes" : value === false ? "no" : null}
          multiple={false}
          onChange={(next) => onChange(next === "yes" ? true : next === "no" ? false : null)}
        />
      );
      break;
    case "single_choice":
      control = <ChoiceChips question={question} value={value} multiple={false} onChange={onChange} />;
      break;
    case "multi_choice":
      control = <ChoiceChips question={question} value={value} multiple onChange={onChange} />;
      break;
  }
  return (
    <div className={cn("factory-reveal space-y-2", question.showIf && "border-l-2 border-primary/30 pl-4")}>
      <label htmlFor={inputId} className="block text-sm font-medium">
        {question.label}
        {question.required ? <span className="ml-1 text-destructive" aria-hidden>*</span> : <span className="ml-1.5 text-xs font-normal text-muted-foreground">Optional</span>}
      </label>
      {question.help ? <p className="text-xs text-muted-foreground">{question.help}</p> : null}
      {control}
      {issue ? <p className="flex items-center gap-1.5 text-xs text-destructive"><CircleAlert className="h-3.5 w-3.5" />{issue}</p> : null}
    </div>
  );
}

/** The project intake questionnaire, with conditional follow-up questions. */
export function FactoryIntakeForm({
  companyId,
  intake,
  onChange,
}: {
  companyId: string;
  intake: FactoryIntake;
  onChange: (intake: FactoryIntake) => void;
}) {
  const [answers, setAnswers] = useState<FactoryIntakeAnswers>(intake.answers);
  const [issues, setIssues] = useState<FactoryIntakeIssue[]>([]);
  const [busy, setBusy] = useState<"save" | "submit" | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  useEffect(() => { setAnswers(intake.answers); }, [intake.answers]);

  const progress = useMemo(() => factoryIntakeProgress(answers, intake.questionnaire), [answers, intake.questionnaire]);
  const dirty = JSON.stringify(pruneFactoryIntakeAnswers(answers, intake.questionnaire)) !== JSON.stringify(intake.answers);
  const issueById = new Map(issues.map((issue) => [issue.questionId, issue.message]));
  const percent = progress.required === 0 ? 100 : Math.round((progress.answered / progress.required) * 100);

  function setAnswer(questionId: string, value: FactoryIntakeAnswer) {
    setAnswers((current) => ({ ...current, [questionId]: value }));
    setIssues((current) => current.filter((issue) => issue.questionId !== questionId));
    setMessage(null);
  }

  async function save(submit: boolean) {
    const local = validateFactoryIntakeAnswers(pruneFactoryIntakeAnswers(answers, intake.questionnaire), { requireComplete: submit }, intake.questionnaire);
    if (local.length > 0) {
      setIssues(local);
      setMessage({ tone: "error", text: submit ? "Answer the highlighted questions before submitting." : "Fix the highlighted answers before saving." });
      return;
    }
    setBusy(submit ? "submit" : "save");
    try {
      let next = dirty || intake.updatedAt === null ? await factoryProjectsApi.saveIntake(companyId, intake.project.id, answers) : intake;
      if (submit) next = await factoryProjectsApi.submitIntake(companyId, intake.project.id);
      onChange(next);
      setIssues([]);
      setMessage({ tone: "ok", text: submit ? "Intake submitted. Next: write the specification." : "Draft saved." });
    } catch (error) {
      setIssues(factoryIntakeIssuesFromError(error));
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Unable to save the intake." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold">Intake questionnaire</p>
            <StatusBadge status={intake.status === "submitted" && !dirty ? "done" : "draft"} label={intake.status === "submitted" && !dirty ? "submitted" : "draft"} />
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{progress.answered} of {progress.required} required questions answered</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Intake progress">
            <div className="factory-progress h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void save(false)} disabled={busy !== null || !dirty}><Save className="mr-1.5 h-3.5 w-3.5" />{busy === "save" ? "Saving…" : "Save draft"}</Button>
          <Button size="sm" onClick={() => void save(true)} disabled={busy !== null || (intake.status === "submitted" && !dirty)}><Send className="mr-1.5 h-3.5 w-3.5" />{busy === "submit" ? "Submitting…" : "Submit intake"}</Button>
        </div>
      </div>
      {message ? <p role="status" className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}

      {intake.questionnaire.sections.map((section, index) => (
        <section key={section.id} className="rounded-xl border border-border bg-card" aria-labelledby={`section-${section.id}`}>
          <div className="border-b border-border px-5 py-3">
            <p className="text-xs font-medium text-muted-foreground">Section {index + 1} of {intake.questionnaire.sections.length}</p>
            <h2 id={`section-${section.id}`} className="text-base font-semibold">{section.title}</h2>
            <p className="text-sm text-muted-foreground">{section.description}</p>
          </div>
          <div className="space-y-5 px-5 py-4">
            {section.questions
              .filter((question) => isFactoryIntakeQuestionVisible(question, answers, intake.questionnaire))
              .map((question) => (
                <QuestionField
                  key={question.id}
                  question={question}
                  value={answers[question.id]}
                  issue={issueById.get(question.id)}
                  onChange={(value) => setAnswer(question.id, value)}
                />
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
