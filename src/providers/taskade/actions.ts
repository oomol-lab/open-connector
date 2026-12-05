import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "taskade";

const workspaceId = s.nonEmptyString("Taskade workspace ID, as returned by list_workspaces.");
const projectId = s.nonEmptyString("Taskade project ID, as returned by list_projects.");
const taskId = s.nonEmptyString("Taskade task ID, as returned by list_tasks.");
const contentType = s.stringEnum("Format of the task text; defaults to text/markdown.", [
  "text/markdown",
  "text/plain",
]);

const project = s.object(
  "A Taskade project.",
  {
    id: s.string("Project ID."),
    name: s.string("Project name."),
    completed: s.boolean("Whether the project itself is marked complete."),
    archived: s.boolean("Whether the project is archived."),
    tags: s.array("Tag names on the project.", s.string("A tag name.")),
  },
  { required: ["id"], additionalProperties: true },
);

const task = s.object(
  "A Taskade task.",
  {
    id: s.string("Task ID."),
    text: s.string("Task text."),
    parentId: s.string("ID of the parent task, when the task is a subtask."),
    completed: s.boolean("Whether the task is complete."),
  },
  { required: ["id"], additionalProperties: true },
);

const taskOutput: JsonSchema = s.actionOutput({ task }, "The Taskade task.");

const listWorkspaces = defineProviderAction(service, {
  name: "list_workspaces",
  operationType: "read",
  description: "List the Taskade workspaces the connected account can access.",
  requiredScopes: [],
  inputSchema: s.actionInput({}, [], "No input."),
  outputSchema: s.actionOutput({
    workspaces: s.array(
      "Workspaces visible to the connected account.",
      s.object(
        "A Taskade workspace.",
        { id: s.string("Workspace ID."), name: s.string("Workspace name.") },
        { additionalProperties: true },
      ),
    ),
  }),
});

const listProjects = defineProviderAction(service, {
  name: "list_projects",
  operationType: "read",
  description: "List the projects in a Taskade workspace. Archived projects are left out.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      workspaceId,
      completed: s.boolean(
        "Set false to list only projects that are not marked complete, or true for only completed ones. Leave it out to list both.",
      ),
    },
    ["workspaceId"],
  ),
  outputSchema: s.actionOutput({ projects: s.array("Projects in the workspace.", project) }),
});

const getProject = defineProviderAction(service, {
  name: "get_project",
  operationType: "read",
  description: "Get one Taskade project by ID.",
  requiredScopes: [],
  inputSchema: s.actionInput({ projectId }, ["projectId"]),
  outputSchema: s.actionOutput({ project }),
});

const createProject = defineProviderAction(service, {
  name: "create_project",
  operationType: "write",
  description: "Create a Taskade project in a workspace from Markdown content.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      workspaceId,
      content: s.nonEmptyString("Markdown content of the new project."),
      view: s.stringEnum("View the project opens in; defaults to list.", [
        "list",
        "table",
        "board",
        "calendar",
        "mindmap",
      ]),
    },
    ["workspaceId", "content"],
  ),
  outputSchema: s.actionOutput({
    project: s.object(
      "The created project.",
      { id: s.string("Project ID."), name: s.string("Project name.") },
      { required: ["id"], additionalProperties: true },
    ),
  }),
});

const listTasks = defineProviderAction(service, {
  name: "list_tasks",
  operationType: "read",
  description: "List the tasks in a Taskade project.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      projectId,
      limit: s.integer("Maximum number of tasks to return; defaults to 100.", { minimum: 1, maximum: 1000 }),
      after: s.nonEmptyString(
        "Return the tasks after this task ID. Pass the last task ID of a page to get the next page.",
      ),
      completed: s.boolean(
        "Set false to list only open tasks, or true for only completed ones. Leave it out to list both.",
      ),
    },
    ["projectId"],
  ),
  outputSchema: s.actionOutput({ tasks: s.array("Tasks in the project.", task) }),
});

const createTask = defineProviderAction(service, {
  name: "create_task",
  operationType: "write",
  description:
    "Create a task in a Taskade project, at the start or end of the project or next to or inside an existing task.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      projectId,
      content: s.nonEmptyString("Task text.", { maxLength: 2000 }),
      contentType,
      taskId: s.nonEmptyString(
        "Existing task to place the new task relative to. Leave it out to place the task at the project root.",
      ),
      placement: s.stringEnum(
        "Where to put the task; defaults to beforeend. Without taskId, afterbegin is the start and beforeend the end of the project. With taskId, beforebegin and afterend place it before or after that task, and afterbegin and beforeend place it as the first or last subtask.",
        ["beforebegin", "afterbegin", "beforeend", "afterend"],
      ),
    },
    ["projectId", "content"],
  ),
  outputSchema: taskOutput,
});

const updateTask = defineProviderAction(service, {
  name: "update_task",
  operationType: "write",
  description: "Replace the text of a Taskade task.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      projectId,
      taskId,
      content: s.nonEmptyString("New task text on one line.", { maxLength: 2000, pattern: "^[^\\r\\n]*$" }),
      contentType,
    },
    ["projectId", "taskId", "content"],
  ),
  outputSchema: taskOutput,
});

const completeTask = defineProviderAction(service, {
  name: "complete_task",
  operationType: "write",
  description:
    "Mark a Taskade task as complete. A recurring task moves to its next due date instead, and recurred reports which happened.",
  requiredScopes: [],
  inputSchema: s.actionInput({ projectId, taskId }, ["projectId", "taskId"]),
  outputSchema: s.actionOutput(
    {
      task: s.object(
        "The completed task.",
        {
          id: s.string("Task ID."),
          text: s.string("Task text."),
          completed: s.boolean("Whether the task is complete."),
          recurred: s.boolean("True when the task recurred to its next date instead of being completed."),
        },
        { required: ["id", "recurred"], additionalProperties: true },
      ),
    },
    "The Taskade task.",
  ),
});

const listAgents = defineProviderAction(service, {
  name: "list_agents",
  operationType: "read",
  description: "List the AI agents in a Taskade workspace.",
  requiredScopes: [],
  inputSchema: s.actionInput({ workspaceId }, ["workspaceId"]),
  outputSchema: s.actionOutput({
    agents: s.array(
      "Agents in the workspace.",
      s.object(
        "A Taskade AI agent.",
        {
          id: s.string("Agent ID."),
          name: s.string("Agent name."),
          description: s.string("Agent description."),
          tools: s.record("Tools the agent can use, keyed by tool name, with a short description of each.", {
            type: "string",
          }),
        },
        { required: ["id", "name"], additionalProperties: true },
      ),
    ),
  }),
});

const promptAgent = defineProviderAction(service, {
  name: "prompt_agent",
  operationType: "write",
  description: "Send a prompt to a Taskade AI agent and return its reply.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      workspaceId,
      agentId: s.nonEmptyString("Taskade agent ID, as returned by list_agents."),
      prompt: s.nonEmptyString("The prompt to send to the agent."),
    },
    ["workspaceId", "agentId", "prompt"],
  ),
  outputSchema: s.actionOutput({ summary: s.string("The agent reply.") }),
});

export const taskadeActions: ActionDefinition[] = [
  listWorkspaces,
  listProjects,
  getProject,
  createProject,
  listTasks,
  createTask,
  updateTask,
  completeTask,
  listAgents,
  promptAgent,
];
