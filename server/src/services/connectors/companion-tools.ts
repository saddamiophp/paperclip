import { GITHUB_ADMIN_TOOLS, githubAdminClient, isGitHubToolConnection } from "./github/index.js";
import type { GovernedRestRequest } from "./rest-transport.js";

type Connection = { transport: string; config?: Record<string, unknown> };
interface CompanionTools {
  matches(connection: Connection): boolean;
  tools: Array<{ name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }>;
  client(headers: Record<string, string>, request: GovernedRestRequest, signal: AbortSignal, deadlineAt: number): {
    invoke(name: string, parameters: unknown): Promise<unknown>;
  };
}

/**
 * Reviewed REST actions Paperclip adds to a provider's own MCP catalog. They
 * use that connection's credential and its access, review and audit rules.
 */
const COMPANION_TOOLS: readonly CompanionTools[] = [
  { matches: isGitHubToolConnection, tools: GITHUB_ADMIN_TOOLS, client: githubAdminClient },
];

export function companionToolsFor(connection: Connection): CompanionTools["tools"] {
  return COMPANION_TOOLS.find(source => source.matches(connection))?.tools ?? [];
}

export function companionClientFor(connection: Connection, toolName: string): CompanionTools["client"] | null {
  const source = COMPANION_TOOLS.find(candidate => candidate.matches(connection));
  return source?.tools.some(tool => tool.name === toolName) ? source.client : null;
}
