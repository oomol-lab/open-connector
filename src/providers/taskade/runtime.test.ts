import { expect, it, vi } from "vitest";
import { taskadeActionHandlers, validateTaskadeCredential } from "./runtime.ts";

const apiKey = "test-taskade-token";

it("lists projects with a bearer token and maps workspaceId to spaceId", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ ok: true, items: [{ id: "p1", name: "Roadmap", completed: false, archived: false, tags: [] }] }),
  );
  const output = await taskadeActionHandlers.list_projects!(
    { workspaceId: "w1", completed: false },
    { apiKey, fetcher },
  );
  expect(output).toEqual({
    projects: [{ id: "p1", name: "Roadmap", completed: false, archived: false, tags: [] }],
  });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe("https://www.taskade.com/api/v2/listProjects");
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(JSON.parse(String(init?.body))).toEqual({ spaceId: "w1", completed: false });
});

it("creates one task at the project root with markdown and beforeend by default", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ ok: true, items: [{ id: "t1", text: "Write the brief", completed: false }] }),
  );
  const output = await taskadeActionHandlers.create_task!(
    { projectId: "p1", content: "Write the brief" },
    { apiKey, fetcher },
  );
  expect(output).toEqual({ task: { id: "t1", text: "Write the brief", completed: false } });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe("https://www.taskade.com/api/v2/createTask");
  expect(JSON.parse(String(init?.body))).toEqual({
    projectId: "p1",
    tasks: [{ contentType: "text/markdown", content: "Write the brief", placement: "beforeend" }],
  });
});

it("rejects a sibling placement without a reference task before any request", async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    taskadeActionHandlers.create_task!(
      { projectId: "p1", content: "Task", placement: "afterend" },
      { apiKey, fetcher },
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetcher).not.toHaveBeenCalled();
});

it("surfaces the message and status of an error envelope and keeps Retry-After", async () => {
  const notFound: typeof fetch = async () =>
    Response.json(
      { ok: false, message: "Document not found", code: "NOT_FOUND", statusMessage: "Not Found" },
      { status: 404 },
    );
  await expect(
    taskadeActionHandlers.get_project!({ projectId: "missing" }, { apiKey, fetcher: notFound }),
  ).rejects.toMatchObject({
    status: 404,
    message: "Document not found",
  });

  const limited: typeof fetch = async () =>
    Response.json(
      { ok: false, message: "Too Many Requests", code: "TOO_MANY_REQUESTS", statusMessage: "Too Many Requests" },
      { status: 429, headers: { "retry-after": "30" } },
    );
  await expect(taskadeActionHandlers.list_workspaces!({}, { apiKey, fetcher: limited })).rejects.toMatchObject({
    status: 429,
    details: expect.objectContaining({ retryAfterSeconds: 30 }),
  });
});

it("rejects a success status whose envelope is not ok", async () => {
  const fetcher: typeof fetch = async () => Response.json({ ok: false, message: "Something went wrong" });
  await expect(taskadeActionHandlers.list_workspaces!({}, { apiKey, fetcher })).rejects.toMatchObject({
    status: 502,
    message: "Something went wrong",
  });
});

it("reports a rejected token during validation as an input error", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json(
      { ok: false, message: "Unauthorized", code: "UNAUTHORIZED", statusMessage: "Unauthorized" },
      { status: 401 },
    ),
  );
  await expect(validateTaskadeCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
    status: 400,
    message: "Unauthorized",
  });
  expect(String(fetcher.mock.calls[0]![0])).toBe("https://www.taskade.com/api/v2/listSpaces");
});

it("sends Markdown text and returns the agent reply without trimming", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, summary: "    print('OK')\n" }));
  const output = await taskadeActionHandlers.prompt_agent!(
    { workspaceId: "w1", agentId: "a1", prompt: "  Show the code.\n" },
    { apiKey, fetcher },
  );
  expect(output).toEqual({ summary: "    print('OK')\n" });
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
    spaceId: "w1",
    agentId: "a1",
    prompt: "  Show the code.\n",
  });
  await expect(
    taskadeActionHandlers.create_project!({ workspaceId: "w1", content: "   " }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 400 });
});

it("rejects an ok envelope without the required items or summary", async () => {
  const fetcher: typeof fetch = async () => Response.json({ ok: true });
  await expect(taskadeActionHandlers.list_workspaces!({}, { apiKey, fetcher })).rejects.toMatchObject({
    status: 502,
  });
  await expect(
    taskadeActionHandlers.prompt_agent!({ workspaceId: "w1", agentId: "a1", prompt: "Hi" }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 502 });
});

it("gives an agent prompt more than the default 30 second budget", async () => {
  vi.useFakeTimers();
  try {
    const fetcher: typeof fetch = (_url, init) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json({ ok: true, summary: "Done" })), 60_000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    const output = expect(
      taskadeActionHandlers.prompt_agent!(
        { workspaceId: "w1", agentId: "a1", prompt: "Run the report." },
        { apiKey, fetcher },
      ),
    ).resolves.toEqual({ summary: "Done" });
    await vi.advanceTimersByTimeAsync(60_000);
    await output;
  } finally {
    vi.useRealTimers();
  }
});
