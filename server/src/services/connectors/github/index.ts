import { HttpError } from "../../../errors.js";
import { createGovernedRestTransport, type GovernedErrorResponse, type GovernedRestRequest } from "../rest-transport.js";
import { GITHUB_API_URL, githubAdminOperations, type SecurityFeature } from "./catalog.js";
export { GITHUB_ADMIN_TOOLS, isGitHubToolConnection } from "./catalog.js";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const failure = (status: number, code: string, message: string, details: RecordValue = {}) => new HttpError(status, message, { code, ...details });
const enabled = (value: unknown) => record(value).enabled === true;

/** Turn GitHub's refusal into the exact thing a person has to grant. */
function githubFailure(status: number, response?: GovernedErrorResponse): HttpError {
  const message = String(record(response?.body).message ?? "");
  const accepted = response?.headers.get("x-accepted-github-permissions") ?? "";
  const permission = /^[a-z_]+=[a-z]+(?:[,;]\s*[a-z_]+=[a-z]+)*$/.test(accepted) ? accepted : null;
  if (status === 401) return failure(401, "github_reauthorization_required", "GitHub rejected this connection's credential. Reconnect GitHub in Apps.");
  if (/upgrade to github|make this repository public/i.test(message)) {
    return failure(403, "github_plan_required", "This setting needs a paid GitHub plan for a private repository. The account owner must upgrade, or make the repository public.");
  }
  if (/resource not accessible/i.test(message)) {
    return failure(403, "github_permission_missing",
      `The GitHub connection is missing a permission${permission ? `: ${permission}` : ""}. The account owner must grant it in GitHub's app installation or token settings.`,
      permission ? { requiredPermission: permission } : {});
  }
  if (status === 429 || (status === 403 && (/rate limit/i.test(message) || response?.headers.get("x-ratelimit-remaining") === "0"))) {
    return failure(429, "github_rate_limited", "GitHub rate limited this request. Wait before retrying.");
  }
  if (status === 403) return failure(403, "github_access_denied", "GitHub denied this request. The connected account needs admin access to this repository.");
  if (status === 404) {
    return /branch not protected/i.test(message)
      ? failure(404, "github_branch_not_protected", "This branch is not protected.")
      : failure(404, "github_not_found", "GitHub could not find this, or the connected account cannot see it.");
  }
  return failure([409, 422].includes(status) ? status : 502, "github_request_failed",
    status === 422 ? "GitHub rejected these settings. Check that the branch exists and that the feature is available for this repository."
      : "GitHub could not complete this operation. Inspect the repository setup before retrying.");
}

const codeOf = (error: unknown) => error instanceof HttpError ? String(record(error.details).code ?? "") : "";
/** A setting this caller cannot read must not hide the settings it can. */
async function readable<T>(read: () => Promise<T>): Promise<T | { unavailable: string; code: string }> {
  try { return await read(); } catch (error) {
    if (error instanceof HttpError && [403, 404].includes(error.status)) return { unavailable: error.message, code: codeOf(error) };
    throw error;
  }
}

type Protection = RecordValue | null;
const actors = (value: unknown) => {
  const source = record(value);
  return {
    users: list(source.users).map(user => record(user).login),
    teams: list(source.teams).map(team => record(team).slug),
    apps: list(source.apps).map(app => record(app).slug),
  };
};

interface ProtectionRequest {
  requiredChecks?: string[]; requireUpToDate?: boolean; requirePullRequest?: boolean; requiredApprovals?: number;
  enforceForAdmins?: boolean; requireConversationResolution?: boolean;
}

/**
 * GitHub replaces the whole protection on update, so everything already set is
 * carried over and the request can only make it stricter.
 */
export function strengthenedProtection(current: Protection, wanted: ProtectionRequest): RecordValue {
  const now = record(current);
  const checks = record(now.required_status_checks);
  const existing = list(checks.checks).map(item => ({ context: String(record(item).context), app_id: record(item).app_id ?? -1 }));
  const known = new Set(existing.map(item => item.context));
  const added = [...new Set(wanted.requiredChecks ?? [])].filter(name => !known.has(name)).map(context => ({ context }));
  const hasChecks = Boolean(now.required_status_checks) || added.length > 0 || wanted.requireUpToDate === true;
  const reviews = record(now.required_pull_request_reviews);
  const hasReviews = Boolean(now.required_pull_request_reviews) || wanted.requirePullRequest === true || (wanted.requiredApprovals ?? 0) > 0;
  return {
    required_status_checks: hasChecks
      ? { strict: checks.strict === true || wanted.requireUpToDate === true, checks: [...existing, ...added] } : null,
    enforce_admins: enabled(now.enforce_admins) || wanted.enforceForAdmins === true,
    required_pull_request_reviews: hasReviews ? {
      dismiss_stale_reviews: reviews.dismiss_stale_reviews === true,
      require_code_owner_reviews: reviews.require_code_owner_reviews === true,
      require_last_push_approval: reviews.require_last_push_approval === true,
      required_approving_review_count: Math.max(Number(reviews.required_approving_review_count ?? 0), wanted.requiredApprovals ?? 0),
      ...(reviews.dismissal_restrictions ? { dismissal_restrictions: actors(reviews.dismissal_restrictions) } : {}),
      ...(reviews.bypass_pull_request_allowances ? { bypass_pull_request_allowances: actors(reviews.bypass_pull_request_allowances) } : {}),
    } : null,
    restrictions: now.restrictions ? actors(now.restrictions) : null,
    required_linear_history: enabled(now.required_linear_history),
    allow_force_pushes: enabled(now.allow_force_pushes),
    allow_deletions: enabled(now.allow_deletions),
    block_creations: enabled(now.block_creations),
    required_conversation_resolution: enabled(now.required_conversation_resolution) || wanted.requireConversationResolution === true,
    lock_branch: enabled(now.lock_branch),
    allow_fork_syncing: enabled(now.allow_fork_syncing),
  };
}

function summarizeProtection(value: Protection) {
  if (!value) return { protected: false as const };
  const checks = record(value.required_status_checks), reviews = value.required_pull_request_reviews;
  return {
    protected: true as const,
    requiredChecks: list(checks.checks).map(item => String(record(item).context)),
    requireUpToDate: checks.strict === true,
    requirePullRequest: Boolean(reviews),
    requiredApprovals: Number(record(reviews).required_approving_review_count ?? 0),
    enforceForAdmins: enabled(value.enforce_admins),
    requireConversationResolution: enabled(value.required_conversation_resolution),
    allowForcePushes: enabled(value.allow_force_pushes),
    allowDeletions: enabled(value.allow_deletions),
  };
}

/** Requested settings that GitHub does not report as in force. */
function unmetProtection(value: Protection, wanted: ProtectionRequest): string[] {
  const now = summarizeProtection(value);
  if (!now.protected) return ["protected"];
  return [
    ...(wanted.requiredChecks ?? []).filter(name => !now.requiredChecks.includes(name)).map(name => `requiredChecks: ${name}`),
    ...(wanted.requireUpToDate && !now.requireUpToDate ? ["requireUpToDate"] : []),
    ...(wanted.requirePullRequest && !now.requirePullRequest ? ["requirePullRequest"] : []),
    ...((wanted.requiredApprovals ?? 0) > now.requiredApprovals ? ["requiredApprovals"] : []),
    ...(wanted.enforceForAdmins && !now.enforceForAdmins ? ["enforceForAdmins"] : []),
    ...(wanted.requireConversationResolution && !now.requireConversationResolution ? ["requireConversationResolution"] : []),
  ];
}

/** Fixed operations only. The gateway owns company, run, policy, approval and audit. */
export function githubAdminClient(headers: Record<string, string>, request: GovernedRestRequest,
  signal: AbortSignal = AbortSignal.timeout(30_000), deadlineAt: number = Date.now() + 30_000) {
  const transport = createGovernedRestTransport({
    headers, request, baseUrl: GITHUB_API_URL, maxBytes: 2 * 1024 * 1024, signal, deadlineAt,
    defaultHeaders: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Paperclip" },
    errors: {
      credentialMissing: { code: "github_credential_missing", message: "Reconnect GitHub to restore its access." },
      invalidEndpoint: { code: "github_invalid_endpoint", message: "Unexpected GitHub endpoint." },
      deadlineExceeded: { code: "github_deadline_exceeded", message: "The GitHub request timed out. Inspect the repository setup before retrying." },
      inputLimit: { code: "github_input_limit", message: "The GitHub request is too large." },
      outputLimit: { code: "github_output_limit", message: "GitHub's response was too large." },
      outcomeUnknown: {
        code: "github_outcome_unknown",
        transportMessage: () => "GitHub did not return a result. Inspect the repository setup before retrying.",
        serverErrorMessage: "GitHub reported an error after this write. Inspect the repository setup before retrying.",
        interruptedMessage: "GitHub's response was interrupted. Inspect the repository setup before retrying.",
        unparseableWriteMessage: "GitHub returned an unreadable response. Inspect the repository setup before retrying.",
      },
      invalidResponse: { code: "github_invalid_response", message: "GitHub returned an invalid response." },
      httpError: githubFailure,
    },
  });
  const send = async (path: string, method: "GET" | "PUT" | "PATCH" = "GET", jsonBody?: unknown) =>
    (await transport.send({ path, method, jsonBody })).body;

  async function invoke(name: string, parameters: unknown): Promise<unknown> {
    const operation = githubAdminOperations.find(candidate => candidate.name === name);
    if (!operation) throw failure(404, "github_tool_not_found", "GitHub action not found.");
    const parsed = operation.schema.safeParse(parameters);
    if (!parsed.success) throw failure(422, "github_arguments_invalid", "Invalid GitHub action arguments.");
    const args = record(parsed.data);
    const root = `/repos/${encodeURIComponent(String(args.owner))}/${encodeURIComponent(String(args.repo))}`;
    const repository = async () => {
      const value = record(await send(root));
      // GitHub follows a rename; never administer a repository the caller did not name.
      if (String(value.full_name).toLowerCase() !== `${args.owner}/${args.repo}`.toLowerCase()) {
        throw failure(409, "github_repository_mismatch", "GitHub returned a different repository. Check whether it was renamed.");
      }
      return value;
    };
    const protection = async (branch: string): Promise<Protection> => {
      try { return record(await send(`${root}/branches/${encodeURIComponent(branch)}/protection`)); } catch (error) {
        if (codeOf(error) === "github_branch_not_protected") return null;
        throw error;
      }
    };
    const alertsEnabled = async () => {
      try { await send(`${root}/vulnerability-alerts`); return true; } catch (error) {
        if (codeOf(error) === "github_not_found") return false;
        throw error;
      }
    };
    const featureEnabled = async (feature: SecurityFeature, repo: RecordValue) =>
      feature === "dependabot_alerts" ? alertsEnabled()
        : feature === "dependabot_security_updates" ? enabled(await send(`${root}/automated-security-fixes`))
          : record(record(repo.security_and_analysis)[feature]).status === "enabled";
    const repo = await repository();
    const admin = record(repo.permissions).admin === true;

    if (name === "github_inspect_repository_setup") {
      const branch = String(args.branch ?? repo.default_branch);
      const [branchProtection, rules, alerts, fixes, workflow] = await Promise.all([
        readable(async () => summarizeProtection(await protection(branch))),
        readable(async () => list(await send(`${root}/rules/branches/${encodeURIComponent(branch)}`)).map(rule => record(rule).type)),
        admin ? readable(alertsEnabled) : { unavailable: "Needs admin access to this repository.", code: "github_access_denied" },
        readable(() => featureEnabled("dependabot_security_updates", repo)),
        readable(async () => {
          const value = record(await send(`${root}/actions/permissions/workflow`));
          return { defaultPermissions: value.default_workflow_permissions, canApprovePullRequests: value.can_approve_pull_request_reviews === true };
        }),
      ]);
      const analysis = record(repo.security_and_analysis);
      return transport.sanitize({
        repository: repo.full_name, visibility: repo.visibility ?? (repo.private ? "private" : "public"),
        defaultBranch: repo.default_branch, accountIsAdmin: admin, branch, branchProtection, rulesInForce: rules,
        security: {
          // GitHub omits this block for callers without admin access.
          secret_scanning: record(analysis.secret_scanning).status ?? "unknown",
          secret_scanning_push_protection: record(analysis.secret_scanning_push_protection).status ?? "unknown",
          dependabot_alerts: alerts, dependabot_security_updates: fixes,
        },
        workflowPermissions: workflow,
      });
    }

    if (!admin) throw failure(403, "github_admin_required", "The connected GitHub account is not an admin of this repository. A repository admin must make this change or grant admin access.");

    if (name === "github_protect_branch") {
      const branch = String(args.branch), wanted = args as ProtectionRequest;
      const before = await protection(branch);
      const changed = unmetProtection(before, wanted).length > 0;
      if (changed) await send(`${root}/branches/${encodeURIComponent(branch)}/protection`, "PUT", strengthenedProtection(before, wanted));
      const after = changed ? await protection(branch) : before;
      const unmet = unmetProtection(after, wanted);
      return transport.sanitize({ repository: repo.full_name, branch, changed, verified: unmet.length === 0,
        ...(unmet.length ? { unmet } : {}), before: summarizeProtection(before), after: summarizeProtection(after) });
    }

    const results = [];
    // Push protection depends on secret scanning, so keep the catalog order.
    for (const feature of githubSecurityOrder(args.features as SecurityFeature[])) {
      try {
        const current = record(await send(root));
        if (await featureEnabled(feature, current)) { results.push({ feature, changed: false, verified: true }); continue; }
        if (feature === "dependabot_alerts") await send(`${root}/vulnerability-alerts`, "PUT");
        else if (feature === "dependabot_security_updates") await send(`${root}/automated-security-fixes`, "PUT");
        else await send(root, "PATCH", { security_and_analysis: { [feature]: { status: "enabled" } } });
        results.push({ feature, changed: true, verified: await featureEnabled(feature, record(await send(root))) });
      } catch (error) {
        // One refused feature must not lose the record of the ones already changed.
        if (!(error instanceof HttpError)) throw error;
        results.push({ feature, verified: false, error: error.message, code: codeOf(error) });
      }
    }
    return transport.sanitize({ repository: repo.full_name, verified: results.every(result => result.verified), results });
  }
  return { invoke };
}

function githubSecurityOrder(features: SecurityFeature[]): SecurityFeature[] {
  const order: SecurityFeature[] = ["secret_scanning", "secret_scanning_push_protection", "dependabot_alerts", "dependabot_security_updates"];
  return order.filter(feature => features.includes(feature));
}
