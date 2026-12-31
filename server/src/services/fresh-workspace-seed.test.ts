import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePaperclipInstanceRoot } from "../home-paths.js";
import { materializeFreshWorkspaceSeed } from "./fresh-workspace-seed.js";

const execFile = promisify(execFileCallback);
const git = async (cwd: string, ...args: string[]) =>
  (await execFile("git", ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args])).stdout.trim();

describe("materializeFreshWorkspaceSeed", () => {
  let scratch: string | null = null;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (scratch) await rm(scratch, { recursive: true, force: true });
    scratch = null;
  });

  it("seeds from a base ref commit that only a remote-tracking branch contains", async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "fresh-seed-"));
    vi.stubEnv("PAPERCLIP_HOME", path.join(scratch, "home"));
    const remote = path.join(scratch, "remote.git");
    const upstream = path.join(scratch, "upstream");
    const project = path.join(scratch, "project");
    await execFile("git", ["init", "--bare", "--initial-branch=main", remote]);
    await execFile("git", ["clone", remote, upstream]);
    await writeFile(path.join(upstream, "file.txt"), "one\n");
    await git(upstream, "add", "file.txt");
    await git(upstream, "commit", "-m", "one");
    await git(upstream, "push", "origin", "HEAD:main");
    await execFile("git", ["clone", remote, project]);
    await writeFile(path.join(upstream, "file.txt"), "two\n");
    await git(upstream, "commit", "-am", "two");
    await git(upstream, "push", "origin", "HEAD:main");
    await git(project, "fetch", "origin");
    const remoteCommit = await git(project, "rev-parse", "origin/main");
    expect(await git(project, "rev-parse", "main")).not.toBe(remoteCommit);

    const destination = await materializeFreshWorkspaceSeed({
      companyId: "company-1", issueId: "issue-1", runId: "run-1", sourceCwd: project, baseRef: "origin/main",
    });

    expect(await git(destination, "rev-parse", "HEAD")).toBe(remoteCommit);
    expect(await readFile(path.join(destination, "file.txt"), "utf8")).toBe("two\n");
  });

  it("seeds into a directory whose Git files pass the Windows path limit", async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "fresh-seed-"));
    const project = path.join(scratch, "project");
    await execFile("git", ["init", "--initial-branch=main", project]);
    await writeFile(path.join(project, "file.txt"), "one\n");
    await git(project, "add", "file.txt");
    await git(project, "commit", "-m", "one");
    vi.stubEnv("PAPERCLIP_HOME", path.join(scratch, "home"));
    // A default Windows install gives attempt roots of about 180 characters.
    // Git's pack files add about 90 more, which crosses 260.
    const parent = path.join(resolvePaperclipInstanceRoot(), "isolated-workspace-attempts", "c", "i");
    const ids = { companyId: "c", issueId: "i", runId: "r".repeat(Math.max(1, 181 - parent.length)) };

    const destination = await materializeFreshWorkspaceSeed({ ...ids, sourceCwd: project });

    expect((await readFile(path.join(destination, "file.txt"), "utf8")).trim()).toBe("one");
    // Later Git commands in the workspace need the setting too.
    expect(await git(destination, "config", "--local", "core.longpaths")).toBe("true");
  });

  it("seeds an empty repository so the first commit can be made in it", async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "fresh-seed-"));
    vi.stubEnv("PAPERCLIP_HOME", path.join(scratch, "home"));
    const project = path.join(scratch, "project");
    await execFile("git", ["init", "--initial-branch=main", project]);
    const repoUrl = "https://github.com/acme/app";

    const destination = await materializeFreshWorkspaceSeed({
      companyId: "company-1", issueId: "issue-1", runId: "run-1", sourceCwd: project, repoUrl,
    });

    expect(await git(destination, "remote", "get-url", "origin")).toBe(repoUrl);
    await writeFile(path.join(destination, "file.txt"), "one\n");
    await git(destination, "add", "file.txt");
    await git(destination, "commit", "-m", "one");
  });

  it("still fails when a repository with history lacks the requested ref", async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), "fresh-seed-"));
    vi.stubEnv("PAPERCLIP_HOME", path.join(scratch, "home"));
    const project = path.join(scratch, "project");
    await execFile("git", ["init", "--initial-branch=main", project]);
    await git(project, "commit", "--allow-empty", "-m", "one");

    await expect(materializeFreshWorkspaceSeed({
      companyId: "company-1", issueId: "issue-1", runId: "run-1", sourceCwd: project, baseRef: "missing",
    })).rejects.toThrow("Needed a single revision");
  });
});
