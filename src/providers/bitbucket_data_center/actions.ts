import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "bitbucket_data_center";

const repositoryFields: Record<string, JsonSchema> = {
  projectKey: s.nonWhitespaceString(
    "Project key, such as PRJ. For a personal repository, use a tilde followed by the owner's user slug, such as ~jcitizen.",
  ),
  repositorySlug: s.nonWhitespaceString("Repository slug, as it appears in the repository URL."),
};

const pullRequestFields: Record<string, JsonSchema> = {
  ...repositoryFields,
  pullRequestId: s.positiveInteger("Pull request ID within the repository."),
};

const commitFields: Record<string, JsonSchema> = {
  ...repositoryFields,
  commitId: s.nonWhitespaceString("Commit ID. Branch and tag names are not accepted."),
};

const limitField = s.positiveInteger("Maximum number of results. Bitbucket defaults to 25 and caps large values.");

const pagingFields: Record<string, JsonSchema> = {
  start: s.nonNegativeInteger("Where the page starts. Pass pagination.nextPageStart from the previous page unchanged."),
  limit: limitField,
};

const atField = s.nonWhitespaceString("Branch, tag, or commit ID to read. Defaults to the default branch.");

const pullRequestVersionField = s.nonNegativeInteger(
  "Current pull request version from get_pull_request. Bitbucket rejects the call with a 409 if it is out of date.",
);

const millisecondTimestamp = (description: string): JsonSchema =>
  s.integer(`${description} Unix time in milliseconds.`);

const userSchema = s.looseObject("A Bitbucket user.", {
  id: s.integer("Numeric user ID."),
  name: s.string("Username. Use it to name reviewers."),
  slug: s.string("User slug used in URLs."),
  displayName: s.string("Display name."),
  emailAddress: s.nullableString("Email address when visible."),
  active: s.boolean("Whether the account is active."),
  type: s.string("Account type, NORMAL or SERVICE."),
});

const projectSchema = s.looseObject("A Bitbucket project.", {
  id: s.integer("Numeric project ID."),
  key: s.string("Project key."),
  name: s.string("Project name."),
  description: s.string("Project description."),
  public: s.boolean("Whether the project is public."),
  type: s.string("Project type, NORMAL or PERSONAL."),
});

const repositorySchema = s.looseObject("A Bitbucket repository.", {
  id: s.integer("Numeric repository ID."),
  slug: s.string("Repository slug."),
  name: s.string("Repository name."),
  description: s.string("Repository description."),
  state: s.string("Repository state, such as AVAILABLE."),
  archived: s.boolean("Whether the repository is archived."),
  public: s.boolean("Whether the repository is public."),
  forkable: s.boolean("Whether the repository can be forked."),
  project: projectSchema,
});

const branchSchema = s.looseObject("A Bitbucket branch.", {
  id: s.string("Full ref name, such as refs/heads/main."),
  displayId: s.string("Short branch name."),
  latestCommit: s.string("Commit ID at the branch tip."),
  default: s.boolean("Whether this is the default branch."),
});

const commitAuthorSchema = s.looseObject("A commit author or committer.", {
  name: s.string("Name."),
  emailAddress: s.string("Email address."),
});

const commitSchema = s.looseObject("A commit.", {
  id: s.string("Full commit ID."),
  displayId: s.string("Abbreviated commit ID."),
  message: s.string("Commit message."),
  author: commitAuthorSchema,
  authorTimestamp: millisecondTimestamp("When the commit was authored."),
  committer: commitAuthorSchema,
  committerTimestamp: millisecondTimestamp("When the commit was committed."),
  parents: s.array("Parent commits.", s.looseObject("A parent commit.", { id: s.string("Full commit ID.") })),
});

const changeSchema = s.looseObject("A changed file.", {
  type: s.string("Change type: ADD, COPY, DELETE, MODIFY, MOVE, or UNKNOWN."),
  nodeType: s.string("Node type: FILE, DIRECTORY, or SUBMODULE."),
  path: s.looseObject("File path after the change."),
  srcPath: s.looseObject("File path before a copy or move."),
});

const participantSchema = s.looseObject("A pull request participant.", {
  user: userSchema,
  role: s.string("Role: AUTHOR, REVIEWER, PARTICIPANT, or CREATOR."),
  status: s.string("Review status: UNAPPROVED, NEEDS_WORK, or APPROVED."),
  approved: s.boolean("Whether the participant approved the pull request."),
  lastReviewedCommit: s.string("Last commit the participant reviewed."),
});

const pullRequestRefSchema = s.looseObject("One side of a pull request.", {
  id: s.string("Full ref name, such as refs/heads/main."),
  displayId: s.string("Short ref name."),
  latestCommit: s.string("Commit ID at the tip of the ref."),
  repository: repositorySchema,
});

const pullRequestSchema = s.looseObject("A pull request.", {
  id: s.integer("Pull request ID within the repository."),
  version: s.integer("Current version, required to update, merge, or decline the pull request."),
  title: s.string("Title."),
  description: s.string("Description."),
  state: s.string("State: OPEN, MERGED, or DECLINED."),
  draft: s.boolean("Whether the pull request is a draft."),
  createdDate: millisecondTimestamp("When the pull request was created."),
  updatedDate: millisecondTimestamp("When the pull request was last updated."),
  closedDate: millisecondTimestamp("When the pull request was closed."),
  fromRef: pullRequestRefSchema,
  toRef: pullRequestRefSchema,
  author: participantSchema,
  reviewers: s.array("Reviewers.", participantSchema),
  participants: s.array("Other participants.", participantSchema),
});

const commentSchema = s.looseObject("A pull request comment or task.", {
  id: s.integer("Comment ID."),
  version: s.integer("Current version, required to update the comment."),
  text: s.string("Comment text."),
  author: userSchema,
  severity: s.string("NORMAL for a comment, BLOCKER for a task."),
  state: s.string("State, such as OPEN, PENDING, or RESOLVED."),
  createdDate: millisecondTimestamp("When the comment was created."),
  updatedDate: millisecondTimestamp("When the comment was last updated."),
  comments: s.array("Replies.", s.looseObject("A reply.")),
});

const activitySchema = s.looseObject("A pull request activity. Extra fields depend on the action.", {
  id: s.integer("Activity ID."),
  action: s.string("What happened, such as COMMENTED, APPROVED, RESCOPED, or MERGED."),
  createdDate: millisecondTimestamp("When it happened."),
  user: userSchema,
  comment: commentSchema,
});

const paginationSchema = s.requiredObject("Paging state.", {
  isLastPage: s.boolean("Whether this is the last page."),
  nextPageStart: s.nullableInteger("Value to pass as start for the next page, or null on the last page."),
});

const okSchema = s.actionOutput({ ok: s.boolean("Always true when Bitbucket accepted the request.") });

function input(fields: Record<string, JsonSchema>, optional: readonly string[] = []): JsonSchema {
  return s.object(fields, { optional, description: "Action input." });
}

function page(key: string, description: string, item: JsonSchema): JsonSchema {
  return s.actionOutput({ [key]: s.array(description, item), pagination: paginationSchema });
}

const findActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_projects",
    operationType: "read",
    description: "List the Bitbucket projects the connected account can view.",
    providerPermissions: ["PROJECT_VIEW"],
    inputSchema: input({ name: s.nonEmptyString("Only return projects matching this name."), ...pagingFields }, [
      "name",
      "start",
      "limit",
    ]),
    outputSchema: page("projects", "Matching projects.", projectSchema),
    followUpActions: ["bitbucket_data_center.search_repositories"],
  }),
  defineProviderAction(service, {
    name: "search_repositories",
    operationType: "read",
    description: "Search repositories across all projects by name, project, permission, visibility, or archive state.",
    inputSchema: input(
      {
        name: s.nonEmptyString("Only return repositories matching this name."),
        projectKey: s.nonEmptyString("Only return repositories in the project with this key. Needs Bitbucket 8.0+."),
        projectName: s.nonEmptyString("Only return repositories whose project matches this name."),
        permission: s.stringEnum("Only return repositories where the connected account has this permission.", [
          "REPO_READ",
          "REPO_WRITE",
          "REPO_ADMIN",
        ]),
        visibility: s.stringEnum("Only return public or private repositories.", ["public", "private"]),
        archived: s.stringEnum("Archive filter. Bitbucket defaults to ACTIVE. Needs Bitbucket 8.0+.", [
          "ACTIVE",
          "ARCHIVED",
          "ALL",
        ]),
        ...pagingFields,
      },
      ["name", "projectKey", "projectName", "permission", "visibility", "archived", "start", "limit"],
    ),
    outputSchema: page("repositories", "Matching repositories.", repositorySchema),
  }),
  defineProviderAction(service, {
    name: "get_repository",
    operationType: "read",
    description: "Get a repository.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(repositoryFields),
    outputSchema: repositorySchema,
  }),
  defineProviderAction(service, {
    name: "search_users",
    operationType: "read",
    description:
      "Find users by username, name, or email address. Give a repository to return only users who can read it, such as possible reviewers.",
    inputSchema: s.object(
      {
        filter: s.nonEmptyString("Text contained in the username, display name, or email address."),
        ...repositoryFields,
        ...pagingFields,
      },
      {
        required: [],
        dependentRequired: { projectKey: ["repositorySlug"], repositorySlug: ["projectKey"] },
        description: "Action input.",
      },
    ),
    outputSchema: page("users", "Matching users.", userSchema),
  }),
  defineProviderAction(service, {
    name: "list_my_pull_requests",
    operationType: "read",
    description:
      "List pull requests across all repositories that the connected account wrote, reviews, or takes part in.",
    inputSchema: input(
      {
        role: s.stringEnum("Only return pull requests where the account has this role.", [
          "REVIEWER",
          "AUTHOR",
          "PARTICIPANT",
        ]),
        state: s.stringEnum("Only return pull requests in this state. Defaults to any state.", [
          "OPEN",
          "DECLINED",
          "MERGED",
        ]),
        participantStatus: s.array(
          "Only return pull requests where the account has one of these review statuses.",
          s.stringEnum(["UNAPPROVED", "NEEDS_WORK", "APPROVED"]),
          { minItems: 1, uniqueItems: true },
        ),
        closedSince: s.positiveInteger("Only return pull requests closed within this many seconds."),
        ...pagingFields,
      },
      ["role", "state", "participantStatus", "closedSince", "start", "limit"],
    ),
    outputSchema: page("pullRequests", "Matching pull requests.", pullRequestSchema),
    followUpActions: ["bitbucket_data_center.get_pull_request"],
  }),
];

const codeActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_branches",
    operationType: "read",
    description: "List or search the branches in a repository.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...repositoryFields,
        filterText: s.nonEmptyString("Only return branches matching this text."),
        orderBy: s.stringEnum("Sort by name or by last change.", ["ALPHABETICAL", "MODIFICATION"]),
        ...pagingFields,
      },
      ["filterText", "orderBy", "start", "limit"],
    ),
    outputSchema: page("branches", "Matching branches.", branchSchema),
  }),
  defineProviderAction(service, {
    name: "list_commits",
    operationType: "read",
    description: "List commits in a repository, optionally between two refs or for one path.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...repositoryFields,
        until: s.nonEmptyString("Newest commit or ref to include. Defaults to the tip of the default branch."),
        since: s.nonEmptyString("Commit or ref to stop at. It is not included."),
        path: s.nonEmptyString("Only return commits that change this path."),
        followRenames: s.boolean("Follow the history of path past renames. Only valid when path is a single file."),
        merges: s.stringEnum("How to treat merge commits.", ["exclude", "include", "only"]),
        ...pagingFields,
      },
      ["until", "since", "path", "followRenames", "merges", "start", "limit"],
    ),
    outputSchema: page("commits", "Matching commits, newest first.", commitSchema),
  }),
  defineProviderAction(service, {
    name: "get_commit",
    operationType: "read",
    description: "Get a commit by its ID.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(commitFields),
    outputSchema: commitSchema,
  }),
  defineProviderAction(service, {
    name: "list_files",
    operationType: "read",
    description: "List file paths under a directory, including all its subdirectories.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...repositoryFields,
        path: s.nonEmptyString("Directory to list. Defaults to the repository root."),
        at: atField,
        ...pagingFields,
      },
      ["path", "at", "start", "limit"],
    ),
    outputSchema: page("files", "File paths relative to the directory.", s.string("A file path.")),
    followUpActions: ["bitbucket_data_center.get_file_content"],
  }),
  defineProviderAction(service, {
    name: "get_file_content",
    operationType: "read",
    description: "Read one file from a repository, up to 1 MiB.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input({ ...repositoryFields, path: s.nonEmptyString("File path."), at: atField }, ["at"]),
    outputSchema: s.actionOutput({
      content: s.string("File content, encoded as described by encoding."),
      encoding: s.stringEnum("utf-8 for text, base64 for a binary file.", ["utf-8", "base64"]),
      sizeBytes: s.integer("File size in bytes."),
    }),
  }),
  defineProviderAction(service, {
    name: "compare_refs",
    operationType: "read",
    description:
      "Compare two refs: list the commits or the changed files that are in one but not the other. Useful for release notes.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...repositoryFields,
        from: s.nonWhitespaceString("Branch, tag, or commit with the newer changes, such as a release branch."),
        to: s.nonWhitespaceString("Branch, tag, or commit to compare against, such as the previous release tag."),
        result: s.stringEnum("What to list.", ["commits", "changes"]),
        ...pagingFields,
      },
      ["start", "limit"],
    ),
    outputSchema: s.actionOutput(
      {
        commits: s.array("Commits in from but not in to. Present when result is commits.", commitSchema),
        changes: s.array("Files changed in from but not in to. Present when result is changes.", changeSchema),
        pagination: paginationSchema,
      },
      "Action output.",
      ["pagination"],
    ),
  }),
  defineProviderAction(service, {
    name: "create_branch",
    operationType: "write",
    description: "Create a branch.",
    providerPermissions: ["REPO_WRITE"],
    inputSchema: input({
      ...repositoryFields,
      name: s.nonWhitespaceString("Name of the new branch, such as feature/login."),
      startPoint: s.nonWhitespaceString("Branch, tag, or commit ID to start from."),
    }),
    outputSchema: branchSchema,
  }),
];

const pullRequestActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_pull_requests",
    operationType: "read",
    description: "List pull requests into or out of a repository.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...repositoryFields,
        state: s.stringEnum("State to return. Bitbucket defaults to OPEN.", ["OPEN", "DECLINED", "MERGED", "ALL"]),
        direction: s.stringEnum("INCOMING targets this repository, OUTGOING comes from it. Defaults to INCOMING.", [
          "INCOMING",
          "OUTGOING",
        ]),
        branch: s.nonWhitespaceString("Only return pull requests to or from this branch."),
        filterText: s.nonEmptyString("Only return pull requests with this text in the title or description."),
        draft: s.boolean("Only return drafts (true) or non-drafts (false)."),
        order: s.stringEnum("Sort order. Bitbucket defaults to NEWEST.", ["NEWEST", "OLDEST"]),
        ...pagingFields,
      },
      ["state", "direction", "branch", "filterText", "draft", "order", "start", "limit"],
    ),
    outputSchema: page("pullRequests", "Matching pull requests.", pullRequestSchema),
  }),
  defineProviderAction(service, {
    name: "get_pull_request",
    operationType: "read",
    description:
      "Get a pull request, including the version and latest commit that updating, approving, and merging need.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(pullRequestFields),
    outputSchema: pullRequestSchema,
    followUpActions: [
      "bitbucket_data_center.get_pull_request_diff",
      "bitbucket_data_center.list_pull_request_activities",
    ],
  }),
  defineProviderAction(service, {
    name: "get_pull_request_diff",
    operationType: "read",
    description:
      "Get a pull request's diff as text, up to 1 MiB. For a larger pull request, pass path to read one file at a time.",
    providerPermissions: ["REPO_READ"],
    inputSchema: s.object(
      {
        ...pullRequestFields,
        path: s.nonEmptyString("Only return the diff of this file."),
        srcPath: s.nonEmptyString("Previous path of the file, required if it was copied, moved, or renamed."),
        contextLines: s.nonNegativeInteger("Unchanged lines to show around each change."),
        ignoreWhitespace: s.boolean("Ignore whitespace changes."),
      },
      {
        optional: ["path", "srcPath", "contextLines", "ignoreWhitespace"],
        dependentRequired: { srcPath: ["path"] },
        description: "Action input.",
      },
    ),
    outputSchema: s.actionOutput({ diff: s.string("Diff text.") }),
  }),
  defineProviderAction(service, {
    name: "list_pull_request_changes",
    operationType: "read",
    description: "List the files changed in a pull request. Bitbucket returns one page only.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...pullRequestFields,
        changeScope: s.stringEnum("UNREVIEWED returns only changes since the connected account's last review.", [
          "ALL",
          "UNREVIEWED",
        ]),
        limit: limitField,
      },
      ["changeScope", "limit"],
    ),
    outputSchema: s.actionOutput({
      changes: s.array("Changed files.", changeSchema),
      truncated: s.boolean("Whether Bitbucket left out files. Raise limit to see more."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_pull_request_activities",
    operationType: "read",
    description: "List everything that happened on a pull request: comments, tasks, reviews, new commits, and merges.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input({ ...pullRequestFields, ...pagingFields }, ["start", "limit"]),
    outputSchema: page("activities", "Pull request activities.", activitySchema),
  }),
  defineProviderAction(service, {
    name: "check_pull_request_merge",
    operationType: "read",
    description: "Check whether an open pull request can be merged, and which conflicts or merge checks block it.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(pullRequestFields),
    outputSchema: s.looseObject("Merge status.", {
      conflicted: s.boolean("Whether the pull request has conflicts."),
      outcome: s.string("CLEAN, CONFLICTED, or UNKNOWN."),
      vetoes: s.array(
        "Merge checks that block the merge.",
        s.looseObject("A blocking merge check.", {
          summaryMessage: s.string("Short reason."),
          detailedMessage: s.string("Full reason."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_pull_request",
    operationType: "write",
    description: "Open a pull request into a repository from one of its branches or from a fork.",
    providerPermissions: ["REPO_READ"],
    inputSchema: s.object(
      {
        ...repositoryFields,
        title: s.nonWhitespaceString("Title."),
        description: s.string("Description."),
        sourceBranch: s.nonWhitespaceString(
          "Branch to merge from. For a tag, use its full name, such as refs/tags/v1.",
        ),
        targetBranch: s.nonWhitespaceString("Branch to merge into."),
        sourceProjectKey: s.nonWhitespaceString("Project key of the fork that holds sourceBranch."),
        sourceRepositorySlug: s.nonWhitespaceString("Repository slug of the fork that holds sourceBranch."),
        reviewers: s.stringArray("Usernames of the reviewers.", { uniqueItems: true }),
        draft: s.boolean("Open the pull request as a draft, on Bitbucket versions that support drafts."),
      },
      {
        optional: ["description", "sourceProjectKey", "sourceRepositorySlug", "reviewers", "draft"],
        dependentRequired: {
          sourceProjectKey: ["sourceRepositorySlug"],
          sourceRepositorySlug: ["sourceProjectKey"],
        },
        description: "Action input.",
      },
    ),
    outputSchema: pullRequestSchema,
  }),
  defineProviderAction(service, {
    name: "update_pull_request",
    operationType: "write",
    description: "Change a pull request's title, description, reviewers, target branch, or draft state.",
    providerPermissions: ["REPO_READ", "REPO_WRITE"],
    inputSchema: s.requireAnyProperty(
      input(
        {
          ...pullRequestFields,
          version: pullRequestVersionField,
          title: s.nonWhitespaceString("New title."),
          description: s.string("New description. An empty string clears it."),
          reviewers: s.stringArray("Usernames of all reviewers. This replaces the current list.", {
            uniqueItems: true,
          }),
          targetBranch: s.nonWhitespaceString("New branch to merge into."),
          draft: s.boolean("Whether the pull request is a draft."),
        },
        ["title", "description", "reviewers", "targetBranch", "draft"],
      ),
      ["title", "description", "reviewers", "targetBranch", "draft"],
    ),
    outputSchema: pullRequestSchema,
  }),
  defineProviderAction(service, {
    name: "create_pull_request_comment",
    operationType: "write",
    description:
      "Comment on a pull request, a file, or a line, or reply to a comment. Set severity to BLOCKER to create a task.",
    providerPermissions: ["REPO_READ"],
    inputSchema: s.object(
      {
        ...pullRequestFields,
        text: s.nonWhitespaceString("Comment text. Markdown is supported."),
        severity: s.stringEnum("NORMAL for a comment, BLOCKER for a task.", ["NORMAL", "BLOCKER"]),
        parentCommentId: s.positiveInteger("ID of the comment to reply to. Leave out path and line for a reply."),
        path: s.nonEmptyString("File to comment on."),
        srcPath: s.nonEmptyString("Previous path of the file, required if it was copied or moved."),
        line: s.positiveInteger("Line to comment on, as numbered in the file selected by fileType."),
        lineType: s.stringEnum("Whether the line is added, removed, or unchanged in the diff.", [
          "ADDED",
          "REMOVED",
          "CONTEXT",
        ]),
        fileType: s.stringEnum("FROM for the old file (removed lines), TO for the new file (added lines).", [
          "FROM",
          "TO",
        ]),
      },
      {
        optional: ["severity", "parentCommentId", "path", "srcPath", "line", "lineType", "fileType"],
        dependentRequired: {
          srcPath: ["path"],
          line: ["path", "lineType", "fileType"],
          lineType: ["line"],
          fileType: ["line"],
        },
        description: "Action input.",
      },
    ),
    outputSchema: commentSchema,
  }),
  defineProviderAction(service, {
    name: "update_pull_request_comment",
    operationType: "write",
    description: "Edit a pull request comment, resolve or reopen a task, or turn a comment into a task and back.",
    providerPermissions: ["REPO_READ"],
    inputSchema: s.requireAnyProperty(
      input(
        {
          ...pullRequestFields,
          commentId: s.positiveInteger("Comment ID."),
          version: s.nonNegativeInteger(
            "Current comment version from list_pull_request_activities. Bitbucket rejects the call with a 409 if it is out of date.",
          ),
          text: s.nonWhitespaceString("New text. Only the comment's author can change it."),
          severity: s.stringEnum("NORMAL for a comment, BLOCKER for a task.", ["NORMAL", "BLOCKER"]),
          state: s.stringEnum("RESOLVED resolves a task, OPEN reopens it.", ["OPEN", "RESOLVED"]),
        },
        ["text", "severity", "state"],
      ),
      ["text", "severity", "state"],
    ),
    outputSchema: commentSchema,
  }),
  defineProviderAction(service, {
    name: "set_pull_request_review_status",
    operationType: "write",
    description:
      "Approve a pull request, request changes, or withdraw a review as the connected account. The pull request's author cannot do this.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...pullRequestFields,
        status: s.stringEnum("NEEDS_WORK requests changes. UNAPPROVED withdraws the review.", [
          "APPROVED",
          "NEEDS_WORK",
          "UNAPPROVED",
        ]),
        lastReviewedCommit: s.nonWhitespaceString(
          "Commit that was reviewed, from fromRef.latestCommit. Bitbucket rejects the review with a 409 if newer commits were pushed.",
        ),
        userSlug: s.nonWhitespaceString(
          "Slug of the connected account. Only needed if Bitbucket did not identify it when connecting.",
        ),
      },
      ["userSlug"],
    ),
    outputSchema: participantSchema,
  }),
  defineProviderAction(service, {
    name: "merge_pull_request",
    operationType: "destructive",
    description:
      "Merge a pull request. Atlassian documents that HTTP access tokens cannot merge, so this may need a connection that uses a username and password.",
    providerPermissions: ["REPO_WRITE"],
    inputSchema: input(
      {
        ...pullRequestFields,
        version: pullRequestVersionField,
        message: s.nonWhitespaceString("Message for the merge commit."),
        strategyId: s.nonWhitespaceString("Merge strategy enabled on the repository, such as squash."),
      },
      ["message", "strategyId"],
    ),
    outputSchema: pullRequestSchema,
  }),
  defineProviderAction(service, {
    name: "decline_pull_request",
    operationType: "destructive",
    description: "Decline a pull request, closing it without merging.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...pullRequestFields,
        version: pullRequestVersionField,
        comment: s.nonWhitespaceString("Comment explaining why."),
      },
      ["comment"],
    ),
    outputSchema: pullRequestSchema,
  }),
];

const integrationActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_build_summary",
    operationType: "read",
    description: "Count a commit's successful, failed, in-progress, cancelled, and unknown builds.",
    providerPermissions: ["LICENSED"],
    inputSchema: input({ commitId: s.nonWhitespaceString("Full commit ID.") }),
    outputSchema: s.looseObject("Build counts.", {
      successful: s.integer("Successful builds."),
      failed: s.integer("Failed builds."),
      inProgress: s.integer("Builds in progress."),
      cancelled: s.integer("Cancelled builds."),
      unknown: s.integer("Builds in an unknown state."),
    }),
  }),
  defineProviderAction(service, {
    name: "set_build_status",
    operationType: "write",
    description: "Report a build result on a commit, so it shows on the commit and its pull requests.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...commitFields,
        key: s.nonWhitespaceString("Key that identifies the build. Reusing it replaces the earlier result.", {
          maxLength: 255,
        }),
        state: s.stringEnum("Build state.", ["SUCCESSFUL", "FAILED", "INPROGRESS", "CANCELLED", "UNKNOWN"]),
        url: s.string("Link to the build.", { format: "uri", maxLength: 450 }),
        name: s.nonEmptyString("Display name.", { maxLength: 255 }),
        description: s.nonEmptyString("Short summary of the result."),
        ref: s.string("Full name of the ref that was built, such as refs/heads/main.", {
          pattern: "^refs/",
          maxLength: 1024,
        }),
        parent: s.nonEmptyString("Key of the plan or job the build belongs to.", { maxLength: 1024 }),
        buildNumber: s.nonEmptyString("Build number.", { maxLength: 255 }),
        durationMs: s.nonNegativeInteger("How long the build took, in milliseconds."),
        testResults: s.requiredObject("Test counts.", {
          successful: s.nonNegativeInteger("Passed tests."),
          failed: s.nonNegativeInteger("Failed tests."),
          skipped: s.nonNegativeInteger("Skipped tests."),
        }),
      },
      ["name", "description", "ref", "parent", "buildNumber", "durationMs", "testResults"],
    ),
    outputSchema: okSchema,
  }),
  defineProviderAction(service, {
    name: "publish_insight_report",
    operationType: "write",
    description:
      "Publish a Code Insights report on a commit, such as a security scan or coverage result, so it shows on its pull requests. Replaces an earlier report with the same key.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input(
      {
        ...commitFields,
        reportKey: s.nonWhitespaceString(
          "Unique report key, ideally in reverse DNS form, such as com.example.scanner.",
        ),
        title: s.nonWhitespaceString("Report title.", { maxLength: 450 }),
        details: s.nonEmptyString("What the report covers.", { maxLength: 2000 }),
        result: s.stringEnum("Overall result.", ["PASS", "FAIL"]),
        reporter: s.nonEmptyString("Tool or company that created the report.", { maxLength: 450 }),
        link: s.url("Link to the full results."),
        logoUrl: s.url("Link to a logo."),
        data: s.array(
          "Values to show on the report.",
          s.object(
            {
              title: s.nonEmptyString("Label."),
              type: s.stringEnum("How to show the value. Bitbucket detects it if left out.", [
                "BOOLEAN",
                "DATE",
                "DURATION",
                "LINK",
                "NUMBER",
                "PERCENTAGE",
                "TEXT",
              ]),
              value: s.anyOf(
                "Value. DATE and DURATION use milliseconds, PERCENTAGE uses 0 to 100, and LINK uses an object.",
                [
                  s.string(),
                  s.number(),
                  s.boolean(),
                  s.requiredObject("Link value.", { linktext: s.string("Link text."), href: s.url("Link target.") }),
                ],
              ),
            },
            { optional: ["type"], description: "One labeled value." },
          ),
          { maxItems: 6 },
        ),
      },
      ["details", "result", "reporter", "link", "logoUrl", "data"],
    ),
    outputSchema: s.looseObject("The published report.", {
      key: s.string("Report key."),
      title: s.string("Report title."),
      result: s.string("PASS or FAIL."),
      createdDate: millisecondTimestamp("When the report was created."),
    }),
    followUpActions: ["bitbucket_data_center.add_insight_annotations"],
  }),
  defineProviderAction(service, {
    name: "add_insight_annotations",
    operationType: "write",
    description:
      "Add findings to a Code Insights report, shown on changed lines in pull requests. Publish the report first. Bitbucket does not remove duplicates.",
    providerPermissions: ["REPO_READ"],
    inputSchema: input({
      ...commitFields,
      reportKey: s.nonWhitespaceString("Key of a report the connected account published."),
      annotations: s.array(
        "Findings to add. A report holds 1000 by default.",
        s.object(
          {
            message: s.nonWhitespaceString("What was found.", { maxLength: 2000 }),
            severity: s.stringEnum("Severity.", ["LOW", "MEDIUM", "HIGH"]),
            path: s.nonEmptyString("File path. Leave out for a finding about the whole change."),
            line: s.nonNegativeInteger("Line number. Leave out to show the finding at the top of the file."),
            type: s.stringEnum("Kind of finding.", ["VULNERABILITY", "CODE_SMELL", "BUG"]),
            link: s.url("Link to more detail."),
            externalId: s.nonEmptyString("Your own ID for the finding.", { maxLength: 450 }),
          },
          { optional: ["path", "line", "type", "link", "externalId"], description: "One finding." },
        ),
        { minItems: 1 },
      ),
    }),
    outputSchema: okSchema,
  }),
  defineProviderAction(service, {
    name: "list_pull_request_jira_issues",
    operationType: "read",
    description: "List the Jira issues mentioned in a pull request's commits.",
    inputSchema: input(pullRequestFields),
    outputSchema: s.actionOutput({
      issues: s.array(
        "Jira issues.",
        s.looseObject("A Jira issue.", { key: s.string("Issue key."), url: s.string("Link to the issue.") }),
      ),
    }),
  }),
];

export const bitbucketDataCenterActions: ActionDefinition[] = [
  ...findActions,
  ...codeActions,
  ...pullRequestActions,
  ...integrationActions,
];
