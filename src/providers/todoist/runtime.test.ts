import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { todoistActions } from "./actions.ts";
import { todoistActionHandlers } from "./runtime.ts";

interface TodoistCall {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

// Mirrors Todoist API v1: POST /tasks/{id} ignores project_id, section_id and parent_id and rejects a body with no
// other field, while POST /tasks/{id}/move takes exactly one of them.
function fakeTodoist(task: Record<string, unknown>): { calls: TodoistCall[]; fetcher: typeof fetch } {
  const calls: TodoistCall[] = [];
  const fetcher = (async (url: URL, init?: RequestInit) => {
    const path = url.pathname.replace("/api/v1", "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method: init?.method ?? "GET", path, body });
    if (path === `/tasks/${task.id}/move`) {
      Object.assign(task, body);
      return Response.json(task);
    }
    if (path === `/tasks/${task.id}`) {
      const { project_id: _project, section_id: _section, parent_id: _parent, ...fields } = body ?? {};
      if (Object.keys(fields).length === 0) {
        return Response.json(
          { error: "At least one of supported fields should be set and non-empty", http_code: 400 },
          { status: 400 },
        );
      }
      Object.assign(task, fields);
      return Response.json(task);
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as typeof fetch;
  return { calls, fetcher };
}

function inboxTask(): Record<string, unknown> {
  return {
    id: "6cRwVFPHfGx4M9qp",
    content: "Send the venue contract back",
    project_id: "6Jf8VQXxpwv56VQ7",
    section_id: null,
    parent_id: null,
  };
}

describe("Todoist task moves", () => {
  it("requires one destination for moves and allows at most one for updates", () => {
    const move = todoistActions.find((action) => action.name === "move_task")!;
    const update = todoistActions.find((action) => action.name === "update_task")!;
    const input = { taskId: "task", priority: 4 };
    expect(validateActionInput(update, input).valid).toBe(true);
    expect(validateActionInput(move, { taskId: "task" }).valid).toBe(false);
    for (const action of [move, update]) {
      expect(validateActionInput(action, { taskId: "task", projectId: "p" }).valid).toBe(true);
      expect(validateActionInput(action, { taskId: "task", sectionId: "s", parentId: "t" }).valid).toBe(false);
    }
  });

  it("reports a completed move when the following update is rate limited", async () => {
    const fetcher: typeof fetch = async (url) =>
      String(url).endsWith("/move")
        ? Response.json({ id: "task", section_id: "s" })
        : Response.json({ error: "Slow down" }, { status: 429, headers: { "Retry-After": "15" } });
    await expect(
      todoistActionHandlers.update_task(
        { taskId: "task", sectionId: "s", priority: 4 },
        { accessToken: "token", fetcher },
      ),
    ).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining("moved"),
      details: { moveCompleted: true, failedStep: "update", retryAfterSeconds: 15, error: "Slow down" },
    });
  });

  it("maps an aborted move response body to a provider timeout", async () => {
    const fetcher: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new DOMException("Timeout", "TimeoutError"));
          },
        }),
      );
    await expect(
      todoistActionHandlers.move_task({ taskId: "task", sectionId: "s" }, { accessToken: "token", fetcher }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("moves a task when update_task gets only a projectId", async () => {
    const { calls, fetcher } = fakeTodoist(inboxTask());

    const result = await todoistActionHandlers.update_task(
      { taskId: "6cRwVFPHfGx4M9qp", projectId: "6X7rM8997g3RQmvh" },
      { accessToken: "todoist_token", fetcher },
    );

    expect(result).toMatchObject({ task: { id: "6cRwVFPHfGx4M9qp", project_id: "6X7rM8997g3RQmvh" } });
    expect(calls).toEqual([
      { method: "POST", path: "/tasks/6cRwVFPHfGx4M9qp/move", body: { project_id: "6X7rM8997g3RQmvh" } },
    ]);
  });

  it("moves a task and updates its other fields in one update_task", async () => {
    const { calls, fetcher } = fakeTodoist(inboxTask());

    const result = await todoistActionHandlers.update_task(
      { taskId: "6cRwVFPHfGx4M9qp", sectionId: "6Jf8VR5FqRf6cq2w", priority: 4 },
      { accessToken: "todoist_token", fetcher },
    );

    expect(result).toMatchObject({ task: { section_id: "6Jf8VR5FqRf6cq2w", priority: 4 } });
    expect(calls.map((call) => [call.path, call.body])).toEqual([
      ["/tasks/6cRwVFPHfGx4M9qp/move", { section_id: "6Jf8VR5FqRf6cq2w" }],
      ["/tasks/6cRwVFPHfGx4M9qp", { priority: 4 }],
    ]);
  });

  it("moves a task with move_task", async () => {
    const { fetcher } = fakeTodoist(inboxTask());

    const result = await todoistActionHandlers.move_task(
      { taskId: "6cRwVFPHfGx4M9qp", parentId: "6cRwVCx5pGP2w3Fq" },
      { accessToken: "todoist_token", fetcher },
    );

    expect(result).toMatchObject({ task: { parent_id: "6cRwVCx5pGP2w3Fq" } });
  });

  it("rejects a move to more than one destination before calling Todoist", async () => {
    const { calls, fetcher } = fakeTodoist(inboxTask());

    await expect(
      todoistActionHandlers.move_task(
        { taskId: "6cRwVFPHfGx4M9qp", projectId: "6X7rM8997g3RQmvh", sectionId: "6Jf8VR5FqRf6cq2w" },
        { accessToken: "todoist_token", fetcher },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
  });
});
