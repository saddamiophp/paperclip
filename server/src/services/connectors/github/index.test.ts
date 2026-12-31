import { describe, expect, it, vi } from "vitest";
import { companionClientFor, companionToolsFor } from "../companion-tools.js";
import type { GovernedRestRequest } from "../rest-transport.js";
import { GITHUB_ADMIN_TOOLS, githubAdminClient, strengthenedProtection } from "./index.js";

const token = "fixture-github-private-token";
const target = { owner: "acme", repo: "portfolio" };
const root = "/repos/acme/portfolio";
const protectionPath = `${root}/branches/main/protection`;
const repository = {
  full_name: "acme/portfolio", default_branch: "main", private: false, visibility: "public", permissions: { admin: true },
  security_and_analysis: { secret_scanning: { status: "disabled" }, secret_scanning_push_protection: { status: "disabled" } },
};
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(value === null ? null : JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });

function fixture(respond: (path: string, init: RequestInit) => Response) {
  const request = vi.fn<GovernedRestRequest>(async (url, init) => {
    expect(new URL(url).origin).toBe("https://api.github.com");
    return respond(new URL(url).pathname, init);
  });
  const calls = () => request.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`);
  return { request, calls, client: githubAdminClient({ Authorization: `Bearer ${token}` }, request) };
}

describe("GitHub repository administration", () => {
  it("adds its actions only to GitHub's own MCP connection", () => {
    const config = { sourceTemplateKey: "github", url: "https://api.githubcopilot.com/mcp/" };
    expect(companionToolsFor({ transport: "mcp_remote", config })).toBe(GITHUB_ADMIN_TOOLS);
    // The credential must never be sent to github.com on behalf of another server.
    expect(companionToolsFor({ transport: "mcp_remote", config: { ...config, url: "https://ghe.example.test/mcp/" } })).toEqual([]);
    expect(companionToolsFor({ transport: "mcp_remote", config: { ...config, sourceTemplateKey: "linear" } })).toEqual([]);
    expect(companionClientFor({ transport: "mcp_remote", config }, "github_protect_branch")).toBeTypeOf("function");
    expect(companionClientFor({ transport: "mcp_remote", config }, "create_pull_request")).toBeNull();
    expect(GITHUB_ADMIN_TOOLS.map(tool => [tool.name, tool.annotations.readOnlyHint])).toEqual([
      ["github_inspect_repository_setup", true], ["github_protect_branch", false], ["github_enable_security_features", false],
    ]);
  });

  it("protects an unprotected branch and reports what GitHub then returns", async () => {
    let saved: Record<string, any> | null = null;
    const { client, calls, request } = fixture((path, init) => {
      if (path === root) return json(repository);
      if (init.method === "PUT") { saved = JSON.parse(String(init.body)); return json({}); }
      return saved ? json({
        required_status_checks: saved.required_status_checks, required_pull_request_reviews: saved.required_pull_request_reviews,
        enforce_admins: { enabled: saved.enforce_admins }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
      }) : json({ message: "Branch not protected" }, 404);
    });
    const result = await client.invoke("github_protect_branch", { ...target, branch: "main", requiredChecks: ["ci"], requirePullRequest: true });
    expect(result).toMatchObject({ changed: true, verified: true, before: { protected: false }, after: { requiredChecks: ["ci"], requirePullRequest: true, allowForcePushes: false } });
    expect(calls()).toEqual([`GET ${root}`, `GET ${protectionPath}`, `PUT ${protectionPath}`, `GET ${protectionPath}`]);
    expect(new Headers(request.mock.calls[2]![1].headers).get("authorization")).toBe(`Bearer ${token}`);
  });

  it("does not claim success when GitHub accepts the write but does not apply it", async () => {
    const { client } = fixture((path, init) => path === root ? json(repository) : init.method === "PUT" ? json({}) : json({ message: "Branch not protected" }, 404));
    expect(await client.invoke("github_protect_branch", { ...target, branch: "main", requirePullRequest: true }))
      .toMatchObject({ verified: false, unmet: ["protected"] });
  });

  it("keeps stricter existing protection and never loosens it", () => {
    const current = {
      required_status_checks: { strict: true, checks: [{ context: "build", app_id: 15368 }] },
      required_pull_request_reviews: { required_approving_review_count: 2, require_code_owner_reviews: true, dismiss_stale_reviews: true },
      enforce_admins: { enabled: true }, required_linear_history: { enabled: true },
      restrictions: { users: [{ login: "ana" }], teams: [{ slug: "ops" }], apps: [] },
    };
    expect(strengthenedProtection(current, { requiredChecks: ["ci", "build"], requireUpToDate: false, requiredApprovals: 0, enforceForAdmins: false, requirePullRequest: false })).toMatchObject({
      required_status_checks: { strict: true, checks: [{ context: "build", app_id: 15368 }, { context: "ci" }] },
      required_pull_request_reviews: { required_approving_review_count: 2, require_code_owner_reviews: true, dismiss_stale_reviews: true },
      enforce_admins: true, required_linear_history: true, restrictions: { users: ["ana"], teams: ["ops"], apps: [] },
      allow_force_pushes: false, allow_deletions: false,
    });
  });

  it("names the exact permission GitHub says is missing", async () => {
    const { client } = fixture((path, init) => path === root ? json(repository)
      : init.method === "PUT" ? json({ message: "Resource not accessible by integration" }, 403, { "X-Accepted-GitHub-Permissions": "administration=write" })
        : json({ message: "Branch not protected" }, 404));
    await expect(client.invoke("github_protect_branch", { ...target, branch: "main", requirePullRequest: true })).rejects.toMatchObject({
      status: 403, message: expect.stringContaining("administration=write"),
      details: { code: "github_permission_missing", requiredPermission: "administration=write" },
    });
  });

  it("refuses to change a repository the account does not administer, or a renamed one", async () => {
    const member = fixture(() => json({ ...repository, permissions: { admin: false } }));
    await expect(member.client.invoke("github_protect_branch", { ...target, branch: "main" })).rejects.toMatchObject({ details: { code: "github_admin_required" } });
    const renamed = fixture(() => json({ ...repository, full_name: "acme/other" }));
    await expect(renamed.client.invoke("github_enable_security_features", { ...target, features: ["secret_scanning"] })).rejects.toMatchObject({ details: { code: "github_repository_mismatch" } });
    for (const { calls } of [member, renamed]) expect(calls()).toEqual([`GET ${root}`]);
  });

  it("enables each security feature, verifies it, and keeps the record when one is refused", async () => {
    let scanning = "disabled";
    const { client } = fixture((path, init) => {
      if (path === root && init.method === "PATCH") { scanning = "enabled"; return json(repository); }
      if (path === root) return json({ ...repository, security_and_analysis: { secret_scanning: { status: scanning } } });
      return init.method === "PUT" ? json({ message: "Resource not accessible by integration" }, 403) : json({ message: "Not Found" }, 404);
    });
    expect(await client.invoke("github_enable_security_features", { ...target, features: ["dependabot_alerts", "secret_scanning"] })).toMatchObject({
      verified: false,
      results: [{ feature: "secret_scanning", changed: true, verified: true }, { feature: "dependabot_alerts", verified: false, code: "github_permission_missing" }],
    });
  });

  it("turns on Dependabot alerts through GitHub's empty responses", async () => {
    let on = false;
    const { client } = fixture((path, init) => {
      if (path === root) return json(repository);
      if (init.method === "PUT") { on = true; return json(null, 204); }
      return on ? json(null, 204) : json({ message: "Vulnerability alerts are disabled." }, 404);
    });
    expect(await client.invoke("github_enable_security_features", { ...target, features: ["dependabot_alerts"] })).toMatchObject({ verified: true, results: [{ changed: true }] });
  });

  it("inspects without writing and reports a setting it cannot read instead of failing", async () => {
    const { client, request } = fixture(path => {
      if (path === root) return json(repository);
      if (path === protectionPath) return json({ message: "Branch not protected" }, 404);
      if (path === `${root}/rules/branches/main`) return json([{ type: "pull_request" }]);
      if (path === `${root}/automated-security-fixes`) return json({ enabled: true });
      return json({ message: "Resource not accessible by integration" }, 403, { "X-Accepted-GitHub-Permissions": "administration=read" });
    });
    expect(await client.invoke("github_inspect_repository_setup", target)).toMatchObject({
      accountIsAdmin: true, branchProtection: { protected: false }, rulesInForce: ["pull_request"],
      security: { secret_scanning: "disabled", dependabot_security_updates: true },
      workflowPermissions: { code: "github_permission_missing", unavailable: expect.stringContaining("administration=read") },
    });
    expect(request.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it.each([
    ["github_protect_branch", { ...target, owner: "../x", branch: "main" }],
    ["github_protect_branch", { ...target, branch: "main", allowForcePushes: true }],
    ["github_enable_security_features", { ...target, features: ["code_scanning"] }],
    ["github_approve_workflow_run", { ...target, runId: 1 }],
  ])("rejects unsupported input for %s before any request", async (name, args) => {
    const { client, request } = fixture(() => json({}));
    await expect(client.invoke(name, args)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
