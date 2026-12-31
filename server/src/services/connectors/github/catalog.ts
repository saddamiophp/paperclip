import { z } from "zod";

export const GITHUB_API_URL = "https://api.github.com";
const repository = {
  owner: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/).max(39).describe("Repository owner login."),
  repo: z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/).max(100).describe("Repository name."),
};
const branch = z.string().min(1).max(255).regex(/^[^\s~^:?*[\\\u0000-\u001f\u007f]+$/);

export const SECURITY_FEATURES = [
  "secret_scanning", "secret_scanning_push_protection", "dependabot_alerts", "dependabot_security_updates",
] as const;
export type SecurityFeature = typeof SECURITY_FEATURES[number];

function operation(name: string, title: string, description: string, risk: "read" | "write", schema: z.ZodType) {
  return { name: `github_${name}`, title, description, risk, schema };
}

/**
 * Repository administration that GitHub's MCP server does not offer. Every
 * write only strengthens a control. There is deliberately no action to relax
 * protection, change Actions permissions, or approve a held workflow run.
 */
export const githubAdminOperations = [
  operation("inspect_repository_setup", "Inspect repository setup",
    "Read a repository's visibility, your access, branch protection, rules, security features and workflow permissions. Use it before asking a person for repository settings, and to verify a change. An unavailable setting names the missing permission or plan.",
    "read", z.object({ ...repository, branch: branch.optional().describe("Defaults to the repository's default branch.") }).strict()),
  operation("protect_branch", "Protect a branch",
    "Add branch protection and verify it. Existing protection is kept: checks are added and settings are only made stricter. Use exact check names from a finished run; a check that never reports blocks every merge. Force pushes and deletion are blocked unless the branch already allows them.",
    "write", z.object({
      ...repository, branch,
      requiredChecks: z.array(z.string().min(1).max(200)).max(50).optional().describe("Exact names of check runs that must pass."),
      requireUpToDate: z.boolean().optional().describe("Require the branch to be up to date before merging."),
      requirePullRequest: z.boolean().optional().describe("Require a pull request before merging."),
      requiredApprovals: z.number().int().min(0).max(6).optional().describe("Approving reviews needed. A sole maintainer cannot approve their own pull request."),
      enforceForAdmins: z.boolean().optional(),
      requireConversationResolution: z.boolean().optional(),
    }).strict()),
  operation("enable_security_features", "Enable repository security features",
    "Turn on secret scanning, push protection, Dependabot alerts or Dependabot security updates, and verify each one. This action cannot turn a feature off.",
    "write", z.object({ ...repository, features: z.array(z.enum(SECURITY_FEATURES)).min(1).max(SECURITY_FEATURES.length) }).strict()),
];

export const GITHUB_ADMIN_TOOLS = githubAdminOperations.map(({ name, title, description, risk, schema }) => ({
  name, title, description, inputSchema: z.toJSONSchema(schema) as Record<string, unknown>,
  annotations: { readOnlyHint: risk === "read", destructiveHint: false, openWorldHint: true },
}));

export function isGitHubToolConnection(connection: { transport: string; config?: Record<string, unknown> }): boolean {
  // Only github.com's own endpoint: its credential is the one api.github.com accepts.
  return connection.transport === "mcp_remote" && connection.config?.sourceTemplateKey === "github"
    && typeof connection.config.url === "string" && URL.canParse(connection.config.url)
    && new URL(connection.config.url).origin === "https://api.githubcopilot.com";
}
