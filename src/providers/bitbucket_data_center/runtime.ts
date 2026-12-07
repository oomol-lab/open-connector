import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { BitbucketDataCenterContext } from "./client.ts";

import { Buffer } from "node:buffer";
import {
  booleanString,
  compactObject,
  objectArray,
  optionalBoolean,
  optionalInteger,
  optionalIntegerOrNull,
  optionalObjectArray,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
  requiredArray,
  requiredRawString,
} from "../../core/cast.ts";
import { readBoundedResponseBytes } from "../../core/request.ts";
import {
  encodeNonDotPathSegment,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
} from "../provider-runtime.ts";
import {
  bitbucketAuthorization,
  normalizeBitbucketBaseUrl,
  readBitbucketJson,
  requestBitbucket,
  requestBitbucketJson,
} from "./client.ts";

type Input = Record<string, unknown>;

/** Largest file or diff returned inline, which keeps one result usable by an agent. */
const maxTextBytes = 1024 * 1024;

/** Pages of users searched for the connected account before connecting without its slug. */
const maxUserPages = 10;

export const bitbucketDataCenterActionHandlers: ProviderActionHandlers<
  "bitbucket_data_center",
  ProviderRuntimeHandler<BitbucketDataCenterContext>
> = {
  list_projects(input, context) {
    return listPage(context, "api/latest/projects", "projects", input, { name: optionalString(input.name) });
  },
  search_repositories(input, context) {
    return listPage(context, "api/latest/repos", "repositories", input, {
      name: optionalString(input.name),
      projectkey: optionalString(input.projectKey),
      projectname: optionalString(input.projectName),
      permission: optionalString(input.permission),
      visibility: optionalString(input.visibility),
      archived: optionalString(input.archived),
    });
  },
  get_repository(input, context) {
    return getObject(context, repositoryPath(input));
  },
  search_users(input, context) {
    const projectKey = optionalString(input.projectKey);
    return listPage(context, "api/latest/users", "users", input, {
      "filter": optionalString(input.filter),
      "permission": projectKey ? "REPO_READ" : undefined,
      "permission.projectKey": projectKey,
      "permission.repositorySlug": optionalString(input.repositorySlug),
    });
  },
  list_my_pull_requests(input, context) {
    return listPage(context, "api/latest/dashboard/pull-requests", "pullRequests", input, {
      role: optionalString(input.role),
      state: optionalString(input.state),
      participantStatus: optionalStringArray(input.participantStatus)?.join(","),
      closedSince: optionalInteger(input.closedSince),
    });
  },

  list_branches(input, context) {
    return listPage(context, `${repositoryPath(input)}/branches`, "branches", input, {
      filterText: optionalString(input.filterText),
      orderBy: optionalString(input.orderBy),
    });
  },
  list_commits(input, context) {
    return listPage(context, `${repositoryPath(input)}/commits`, "commits", input, {
      until: optionalString(input.until),
      since: optionalString(input.since),
      path: optionalRawString(input.path),
      followRenames: booleanString(input.followRenames),
      merges: optionalString(input.merges),
    });
  },
  get_commit(input, context) {
    return getObject(context, commitPath(input));
  },
  list_files(input, context) {
    const directory = input.path === undefined ? "" : `/${filePath(input.path)}`;
    return listPage(context, `${repositoryPath(input)}/files${directory}`, "files", input, {
      at: optionalString(input.at),
    });
  },
  get_file_content: getFileContent,
  compare_refs(input, context) {
    const result = input.result === "changes" ? "changes" : "commits";
    return listPage(context, `${repositoryPath(input)}/compare/${result}`, result, input, {
      from: requiredInputString(input.from, "from"),
      to: requiredInputString(input.to, "to"),
    });
  },
  create_branch(input, context) {
    return sendObject(context, "POST", `${repositoryPath(input)}/branches`, {
      name: requiredInputString(input.name, "name"),
      startPoint: requiredInputString(input.startPoint, "startPoint"),
    });
  },

  list_pull_requests(input, context) {
    const branch = optionalString(input.branch);
    return listPage(context, `${repositoryPath(input)}/pull-requests`, "pullRequests", input, {
      state: optionalString(input.state),
      direction: optionalString(input.direction),
      at: branch && fullRefName(branch),
      filterText: optionalString(input.filterText),
      draft: booleanString(input.draft),
      order: optionalString(input.order),
    });
  },
  get_pull_request(input, context) {
    return getObject(context, pullRequestPath(input));
  },
  get_pull_request_diff: getPullRequestDiff,
  async list_pull_request_changes(input, context) {
    const { values, isLastPage } = await requestPage(context, `${pullRequestPath(input)}/changes`, {
      changeScope: optionalString(input.changeScope),
      limit: optionalInteger(input.limit),
    });
    return { changes: values, truncated: !isLastPage };
  },
  list_pull_request_activities(input, context) {
    return listPage(context, `${pullRequestPath(input)}/activities`, "activities", input);
  },
  check_pull_request_merge(input, context) {
    return getObject(context, `${pullRequestPath(input)}/merge`);
  },
  create_pull_request(input, context) {
    const projectKey = requiredInputString(input.projectKey, "projectKey");
    const repositorySlug = requiredInputString(input.repositorySlug, "repositorySlug");
    return sendObject(context, "POST", `${repositoryPath(input)}/pull-requests`, {
      title: requiredInputString(input.title, "title"),
      description: optionalRawString(input.description),
      fromRef: {
        id: fullRefName(requiredInputString(input.sourceBranch, "sourceBranch")),
        repository: {
          slug: optionalString(input.sourceRepositorySlug) ?? repositorySlug,
          project: { key: optionalString(input.sourceProjectKey) ?? projectKey },
        },
      },
      toRef: {
        id: fullRefName(requiredInputString(input.targetBranch, "targetBranch")),
        repository: { slug: repositorySlug, project: { key: projectKey } },
      },
      reviewers: optionalStringArray(input.reviewers)?.map(reviewer),
      draft: optionalBoolean(input.draft),
    });
  },
  update_pull_request: updatePullRequest,
  create_pull_request_comment(input, context) {
    const path = optionalRawString(input.path);
    const parentId = optionalInteger(input.parentCommentId);
    return sendObject(context, "POST", `${pullRequestPath(input)}/comments`, {
      text: requiredRawString(input.text, "text", providerInputError),
      severity: optionalString(input.severity),
      parent: parentId === undefined ? undefined : { id: parentId },
      // Without a diff type or commit range, Bitbucket anchors to the pull request's effective diff.
      anchor: path
        ? compactObject({
            path,
            srcPath: optionalRawString(input.srcPath),
            line: optionalInteger(input.line),
            lineType: optionalString(input.lineType),
            fileType: optionalString(input.fileType),
          })
        : undefined,
    });
  },
  update_pull_request_comment(input, context) {
    return sendObject(context, "PUT", `${pullRequestPath(input)}/comments/${segment(input.commentId)}`, {
      version: input.version,
      text: optionalRawString(input.text),
      severity: optionalString(input.severity),
      state: optionalString(input.state),
    });
  },
  set_pull_request_review_status(input, context) {
    const userSlug = optionalString(input.userSlug) ?? context.userSlug;
    if (!userSlug) {
      throw providerInputError("userSlug is required because Bitbucket did not identify this connection's user");
    }
    return sendObject(context, "PUT", `${pullRequestPath(input)}/participants/${segment(userSlug)}`, {
      status: requiredInputString(input.status, "status"),
      lastReviewedCommit: requiredInputString(input.lastReviewedCommit, "lastReviewedCommit"),
    });
  },
  merge_pull_request(input, context) {
    return sendObject(
      context,
      "POST",
      `${pullRequestPath(input)}/merge`,
      { message: optionalRawString(input.message), strategyId: optionalString(input.strategyId) },
      { version: optionalInteger(input.version) },
    );
  },
  decline_pull_request(input, context) {
    return sendObject(
      context,
      "POST",
      `${pullRequestPath(input)}/decline`,
      { comment: optionalRawString(input.comment) },
      { version: optionalInteger(input.version) },
    );
  },

  get_build_summary(input, context) {
    return getObject(context, `build-status/latest/commits/stats/${segment(input.commitId)}`);
  },
  async set_build_status(input, context) {
    await requestBitbucketJson(context, {
      method: "POST",
      path: `${commitPath(input)}/builds`,
      body: compactObject({
        key: requiredInputString(input.key, "key"),
        state: requiredInputString(input.state, "state"),
        url: requiredInputString(input.url, "url"),
        name: optionalString(input.name),
        description: optionalString(input.description),
        ref: optionalString(input.ref),
        parent: optionalString(input.parent),
        buildNumber: optionalString(input.buildNumber),
        duration: optionalInteger(input.durationMs),
        testResults: optionalRecord(input.testResults),
      }),
    });
    return { ok: true };
  },
  publish_insight_report(input, context) {
    return sendObject(context, "PUT", insightReportPath(input), {
      title: requiredInputString(input.title, "title"),
      details: optionalRawString(input.details),
      result: optionalString(input.result),
      reporter: optionalString(input.reporter),
      link: optionalString(input.link),
      logoUrl: optionalString(input.logoUrl),
      data: input.data,
    });
  },
  async add_insight_annotations(input, context) {
    await requestBitbucketJson(context, {
      method: "POST",
      path: `${insightReportPath(input)}/annotations`,
      body: { annotations: input.annotations },
    });
    return { ok: true };
  },
  async list_pull_request_jira_issues(input, context) {
    const issues = await requestBitbucketJson(context, {
      path: `jira/latest/${repositorySegments(input)}/pull-requests/${segment(input.pullRequestId)}/issues`,
    });
    return { issues: objectArray(issues, "issues", providerResponseError) };
  },
};

/**
 * Check a new credential by listing a repository it can read, which every kind of token may do.
 * Asking for REPO_READ matters: anonymous callers get an empty list, so a result proves the login.
 */
export async function validateBitbucketDataCenterCredential(
  credential: { apiKey: string; values: Record<string, string> },
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<CredentialValidationResult> {
  const baseUrl = normalizeBitbucketBaseUrl(credential.values.baseUrl);
  const username = optionalString(credential.values.username);
  const context: BitbucketDataCenterContext = {
    baseUrl,
    authorization: bitbucketAuthorization(credential.apiKey, username),
    fetcher,
    signal,
  };
  const { repositories, authenticatedName } = await requestBitbucket(
    context,
    { path: "api/latest/repos", query: { permission: "REPO_READ", limit: 1 }, validating: true },
    async (response, requestSignal) => ({
      repositories: readPage(await readBitbucketJson(response, requestSignal)).values,
      // The API has no current-user endpoint; Bitbucket names the user in this header instead.
      authenticatedName: optionalString(response.headers.get("x-ausername")),
    }),
  );
  if (repositories.length === 0 && !authenticatedName) {
    throw providerInputError("Bitbucket did not recognize this credential or it cannot read any repository.");
  }

  const { host, pathname } = new URL(baseUrl);
  const instance = `${host}${pathname.replace(/\/$/u, "")}`;
  const name = authenticatedName ?? username;
  if (!name) {
    return { profile: { displayName: instance } };
  }
  const user = await findUser(context, name);
  return {
    profile: {
      accountId: `bitbucket_data_center:${instance}:${optionalInteger(user?.id) ?? name.toLowerCase()}`,
      displayName: `${optionalString(user?.displayName) ?? name} (${instance})`,
    },
    metadata: { userSlug: optionalString(user?.slug) },
  };
}

async function findUser(
  context: BitbucketDataCenterContext,
  username: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    // The filter also matches display names and email addresses, so the user may be on a later page.
    let start: number | null = 0;
    for (let page = 0; page < maxUserPages && start !== null; page += 1) {
      const result: BitbucketPage = await requestPage(context, "api/latest/users", {
        filter: username,
        start,
        limit: 100,
      });
      const user = optionalObjectArray(result.values).find(
        (candidate) => optionalString(candidate.name)?.toLowerCase() === username.toLowerCase(),
      );
      if (user) return user;
      start = result.nextPageStart;
    }
    return undefined;
  } catch (error) {
    // A project or repository token may not be allowed to look users up.
    if (error instanceof ProviderRequestError && (error.status === 401 || error.status === 403)) return undefined;
    throw error;
  }
}

async function getFileContent(input: Input, context: BitbucketDataCenterContext): Promise<unknown> {
  const bytes = await requestBitbucket(
    context,
    {
      path: `${repositoryPath(input)}/raw/${filePath(input.path)}`,
      query: { at: optionalString(input.at) },
      accept: "*/*",
    },
    (response, signal) =>
      readBoundedResponseBytes(response, {
        maxBytes: maxTextBytes,
        fieldName: "file",
        createError: (message) => new ProviderRequestError(413, message),
        signal,
      }),
  );
  try {
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { content, encoding: "utf-8", sizeBytes: bytes.byteLength };
  } catch {
    return { content: Buffer.from(bytes).toString("base64"), encoding: "base64", sizeBytes: bytes.byteLength };
  }
}

async function getPullRequestDiff(input: Input, context: BitbucketDataCenterContext): Promise<unknown> {
  const pullRequest = pullRequestPath(input);
  const diff = await requestBitbucket(
    context,
    {
      path: input.path === undefined ? `${pullRequest}.diff` : `${pullRequest}/diff/${filePath(input.path)}`,
      query: {
        srcPath: optionalRawString(input.srcPath),
        contextLines: optionalInteger(input.contextLines),
        whitespace: input.ignoreWhitespace === true ? "ignore-all" : undefined,
      },
      accept: "text/plain",
    },
    (response, signal) => readProviderTextBody(response, "diff", maxTextBytes, signal),
  );
  return { diff };
}

/**
 * Apply a partial update. The endpoint takes the whole pull request, so fields the caller left out
 * are sent back unchanged. The caller's version makes Bitbucket reject the write if anything changed.
 */
async function updatePullRequest(input: Input, context: BitbucketDataCenterContext): Promise<unknown> {
  const path = pullRequestPath(input);
  const current = await getObject(context, path);
  const targetBranch = optionalString(input.targetBranch);
  const currentReviewers = optionalObjectArray(current.reviewers).map((participant) =>
    requiredResponseRecord(participant.user, "reviewer"),
  );
  return sendObject(context, "PUT", path, {
    version: input.version,
    title: optionalString(input.title) ?? optionalRawString(current.title),
    description: optionalRawString(input.description) ?? optionalRawString(current.description),
    reviewers:
      optionalStringArray(input.reviewers)?.map(reviewer) ?? currentReviewers.map(({ name }) => ({ user: { name } })),
    toRef: targetBranch ? { id: fullRefName(targetBranch) } : undefined,
    draft: optionalBoolean(input.draft) ?? optionalBoolean(current.draft),
  });
}

interface BitbucketPage {
  values: unknown[];
  isLastPage: boolean;
  nextPageStart: number | null;
}

async function requestPage(
  context: BitbucketDataCenterContext,
  path: string,
  query: Record<string, QueryValue>,
): Promise<BitbucketPage> {
  return readPage(await requestBitbucketJson(context, { path, query }));
}

function readPage(value: unknown): BitbucketPage {
  const payload = requiredResponseRecord(value, "response");
  const isLastPage = payload.isLastPage !== false;
  return {
    values: requiredArray(payload.values, "values", providerResponseError),
    isLastPage,
    // Page starts are not contiguous, so the next one must come from Bitbucket.
    nextPageStart: isLastPage ? null : optionalIntegerOrNull(payload.nextPageStart),
  };
}

async function listPage(
  context: BitbucketDataCenterContext,
  path: string,
  key: string,
  input: Input,
  query: Record<string, QueryValue> = {},
): Promise<unknown> {
  const { values, isLastPage, nextPageStart } = await requestPage(context, path, {
    ...query,
    start: optionalInteger(input.start),
    limit: optionalInteger(input.limit),
  });
  return { [key]: values, pagination: { isLastPage, nextPageStart } };
}

async function getObject(context: BitbucketDataCenterContext, path: string): Promise<Record<string, unknown>> {
  return requiredResponseRecord(await requestBitbucketJson(context, { path }), "response");
}

async function sendObject(
  context: BitbucketDataCenterContext,
  method: "POST" | "PUT",
  path: string,
  body: Record<string, unknown>,
  query?: Record<string, QueryValue>,
): Promise<Record<string, unknown>> {
  return requiredResponseRecord(
    await requestBitbucketJson(context, { method, path, query, body: compactObject(body) }),
    "response",
  );
}

function segment(value: unknown): string {
  return encodeNonDotPathSegment(String(value).trim());
}

function repositorySegments(input: Input): string {
  const projectKey = requiredInputString(input.projectKey, "projectKey");
  const repositorySlug = requiredInputString(input.repositorySlug, "repositorySlug");
  return `projects/${segment(projectKey)}/repos/${segment(repositorySlug)}`;
}

function repositoryPath(input: Input): string {
  return `api/latest/${repositorySegments(input)}`;
}

function pullRequestPath(input: Input): string {
  return `${repositoryPath(input)}/pull-requests/${segment(input.pullRequestId)}`;
}

function commitPath(input: Input): string {
  return `${repositoryPath(input)}/commits/${segment(input.commitId)}`;
}

function insightReportPath(input: Input): string {
  return `insights/latest/${repositorySegments(input)}/commits/${segment(input.commitId)}/reports/${segment(input.reportKey)}`;
}

/** Encode a repository path, keeping its slashes. */
function filePath(value: unknown): string {
  const segments = requiredRawString(value, "path", providerInputError)
    .split("/")
    .filter((part) => part !== "");
  if (segments.length === 0) {
    throw providerInputError("path must name a file or directory");
  }
  return segments.map(encodeNonDotPathSegment).join("/");
}

function fullRefName(ref: string): string {
  return ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
}

function reviewer(username: string): Record<string, unknown> {
  return { user: { name: username } };
}
