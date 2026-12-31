import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupGitHubOperationLaunchers, prepareGitHubOperationLaunchers, windowsPathToShellPath } from "./execution-target.js";
import { githubBrokerEnvironment } from "./github-launcher.js";

const exec = promisify(execFile);
const bash = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it("writes a Windows PATH the way Git Bash reads it", () => {
  expect(windowsPathToShellPath("C:\\Program Files\\Git\\cmd;D:/tools;;\"E:\\quoted dir\";/usr/bin"))
    .toBe("/c/Program Files/Git/cmd:/d/tools:/e/quoted dir:/usr/bin");
});

describe.runIf(process.platform === "win32" && existsSync(bash))("managed GitHub launchers in Git Bash on Windows", () => {
  it("runs git through the launcher and gives a remote operation the connection's credential", async () => {
    let captures = 0;
    const server = createServer((_req, res) => {
      captures++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ status: "available", env: {
        PAPERCLIP_GIT_TOKEN: "connection-token", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "!f() { echo username=x-access-token; echo \"password=$PAPERCLIP_GIT_TOKEN\"; }; f",
      } }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    const { port } = server.address() as { port: number };
    const location = { runId: `windows-launcher-${process.pid}`, target: null };
    cleanups.push(() => cleanupGitHubOperationLaunchers(location));
    const broker = { url: `http://127.0.0.1:${port}`, token: "run-capability" };
    const env = { ...process.env, ...await prepareGitHubOperationLaunchers({
      ...location, cwd: process.cwd(), env: githubBrokerEnvironment({ PATH: process.env.PATH }, broker),
    }) };
    const run = (command: string) => exec(bash, ["-c", command], { env });

    expect((await run("command -v git")).stdout).toContain(location.runId);
    expect((await run("git --version")).stdout).toContain("git version");
    expect(captures).toBe(0);
    const filled = await run("printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill");
    expect(filled.stdout).toContain("password=connection-token");
    expect(captures).toBe(1);
  }, 30_000);
});
