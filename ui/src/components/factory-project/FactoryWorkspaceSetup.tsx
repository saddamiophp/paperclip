import { useState } from "react";
import { FolderGit2, FolderOpen } from "lucide-react";
import { githubRepositoryUrlProblem } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { factoryProjectsApi, type FactoryIdeaState } from "../../api/factory-projects";
import { projectsApi } from "../../api/projects";
import { cn, projectUrl } from "../../lib/utils";

type Kind = "folder" | "repository";

/** owner/name becomes a GitHub URL; a full https or ssh URL is kept as typed. */
export function normalizeRepository(value: string): { url: string } | { error: string } {
  const text = value.trim().replace(/\/+$/, "");
  const problem = githubRepositoryUrlProblem(text);
  if (problem) return { error: problem };
  if (/^https?:\/\/\S+$/i.test(text) || /^git@[^:\s]+:\S+$/i.test(text)) return { url: text };
  if (/^[\w.-]+\/[\w.-]+$/.test(text)) return { url: `https://github.com/${text.replace(/\.git$/i, "")}` };
  return { error: "Use owner/name (for example acme/todo-web-app) or the repository's full URL." };
}

function workspaceLabel(workspace: NonNullable<FactoryIdeaState["workspace"]>) {
  return workspace.repoUrl ?? workspace.cwd ?? workspace.name;
}

/**
 * Where the agents write the code. Saved as the project's primary workspace
 * through Paperclip's project workspace API; delivery waits until one exists.
 */
export function FactoryWorkspaceSetup({ companyId, projectId, state, onSaved }: {
  companyId: string;
  projectId: string;
  state: FactoryIdeaState;
  onSaved: (next: FactoryIdeaState) => void;
}) {
  const [kind, setKind] = useState<Kind>("folder");
  const [folder, setFolder] = useState("");
  const [repository, setRepository] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settingsHref = `${projectUrl({ id: projectId, name: state.project.name })}/workspaces`;

  if (state.workspace) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {state.workspace.repoUrl ? <FolderGit2 className="h-3.5 w-3.5" /> : <FolderOpen className="h-3.5 w-3.5" />}
        <span>Code lives in</span>
        <span className="font-mono text-foreground">{workspaceLabel(state.workspace)}</span>
        <Link to={settingsHref} className="text-primary hover:underline">Change</Link>
      </p>
    );
  }

  async function save() {
    setError(null);
    let payload: Record<string, unknown>;
    if (kind === "folder") {
      const cwd = folder.trim();
      if (cwd.length < 2) {
        setError("Type the folder path, for example D:\\projects\\todo-web-app.");
        return;
      }
      payload = { name: `${state.project.name} code`, sourceType: "local_path", cwd, isPrimary: true };
    } else {
      const repo = normalizeRepository(repository);
      if ("error" in repo) {
        setError(repo.error);
        return;
      }
      payload = { name: `${state.project.name} repository`, sourceType: "git_repo", repoUrl: repo.url, isPrimary: true };
    }
    setBusy(true);
    try {
      await projectsApi.createWorkspace(projectId, payload, companyId);
      onSaved(await factoryProjectsApi.workspaceReady(companyId, projectId));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "The workspace could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const delivering = state.stage === "building" || state.stage === "delivered";
  return (
    <div className="space-y-3 rounded-xl border border-primary bg-primary/5 px-4 py-3">
      <div>
        <p className="text-sm font-medium">Where should the code live?</p>
        <p className="text-xs text-muted-foreground">
          {delivering
            ? "The agents have nowhere to write code yet, so build tasks are blocked. Add a workspace and the manager is told to continue."
            : "Delivery starts once the project has a workspace: a folder on this computer, or a git repository."}
        </p>
      </div>
      <div className="flex gap-1" role="radiogroup" aria-label="Workspace type">
        {([["folder", "Local folder"], ["repository", "Repository"]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={kind === value}
            className={cn("factory-chip rounded-full border px-3 py-1 text-xs")}
            onClick={() => { setKind(value); setError(null); }}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === "folder" ? (
        <label className="block space-y-1 text-xs text-muted-foreground">
          Folder path (it may be empty; the setup task creates the project there)
          <Input value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="D:\projects\todo-web-app" aria-label="Folder path" />
        </label>
      ) : (
        <label className="block space-y-1 text-xs text-muted-foreground">
          Repository: owner/name or the full URL (it must already exist; an empty one is fine)
          <Input value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="acme/todo-web-app" aria-label="Repository" />
        </label>
      )}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to={settingsHref} className="text-xs text-primary hover:underline">More options in project workspaces</Link>
        <Button size="sm" onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save workspace"}</Button>
      </div>
    </div>
  );
}
