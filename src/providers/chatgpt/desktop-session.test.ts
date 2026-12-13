import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopSession } from "./desktop-session.ts";

vi.mock("node:fs/promises", { spy: true });

let directory: string;
let authPath: string;

function token(workspace = "workspace", expires = Math.floor(Date.now() / 1000) + 3600): string {
  return `header.${Buffer.from(
    JSON.stringify({
      "sub": "user",
      "exp": expires,
      "https://api.openai.com/auth": { chatgpt_account_id: workspace },
    }),
  ).toString("base64url")}.signature`;
}

function saveToken(value = token()): void {
  writeFileSync(authPath, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: value } }), { mode: 0o600 });
}

beforeEach(() => {
  mkdirSync(".tmp", { recursive: true });
  directory = mkdtempSync(join(process.cwd(), ".tmp/chatgpt-session-test-"));
  authPath = join(directory, "auth.json");
  saveToken();
});

afterEach(() => {
  vi.mocked(readFile).mockReset();
  rmSync(directory, { recursive: true, force: true });
});

it("reads through the private managed desktop session without exposing credentials in the result", async () => {
  const value = token();
  saveToken(value);
  const data = { text: "Full Unicode history 🦊 ".repeat(2000) };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data));
  const renew = vi.fn(async () => {});
  const session = new DesktopSession({ authPath, fetcher, renew });

  await expect(session.read("conversation/example")).resolves.toEqual({ accountId: "user:workspace", data });
  expect(fetcher).toHaveBeenCalledWith(
    "https://chatgpt.com/backend-api/conversation/example",
    expect.objectContaining({
      headers: { "Authorization": `Bearer ${value}`, "ChatGPT-Account-Id": "workspace", "Accept": "application/json" },
      redirect: "manual",
    }),
  );
  expect(renew).not.toHaveBeenCalled();
});

it("rejects history redirects without following them or exposing the destination", async () => {
  const response = new Response("private body", { status: 302, headers: { location: "https://example.org/private" } });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  const renew = vi.fn(async () => {});
  const session = new DesktopSession({ authPath, fetcher, renew });
  const error = await session.read("conversation/example").catch((error) => error);
  expect(error).toMatchObject({ status: 502 });
  expect(error.message).not.toContain("private");
  expect(response.bodyUsed).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(renew).not.toHaveBeenCalled();
});

const fileEndpoint = "https://chatgpt.com/backend-api/estuary/content?id=test&sig=test";

it("authenticates the issued ChatGPT content URL with the account that requested the file", async () => {
  const value = token();
  saveToken(value);
  const jpeg = new Uint8Array([255, 216, 255, 217]);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(jpeg, { headers: { "content-type": "image/jpeg" } }));
  const result = await new DesktopSession({ authPath, fetcher }).downloadFile(new URL(fileEndpoint), "user:workspace");
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(jpeg);
  expect(fetcher).toHaveBeenCalledWith(fileEndpoint, {
    headers: { "Authorization": `Bearer ${value}`, "ChatGPT-Account-Id": "workspace" },
    redirect: "manual",
    signal: undefined,
  });
});

it.each([
  "https://files.example/image",
  "https://chatgpt.com/another/path",
  "https://chatgpt.com.example/backend-api/estuary/content",
])("fetches other signed URLs without session headers (%s)", async (url) => {
  rmSync(authPath);
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("download"));
  await new DesktopSession({ authPath, fetcher }).downloadFile(new URL(url), "user:workspace");
  expect(fetcher).toHaveBeenCalledWith(url, { signal: undefined });
});

it.each(["https://files.example/image", "/redirected-file"])(
  "drops session headers on a file redirect to %s",
  async (location) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
      .mockResolvedValueOnce(new Response("download"));
    const result = await new DesktopSession({ authPath, fetcher }).downloadFile(
      new URL(fileEndpoint),
      "user:workspace",
    );
    expect(await result.text()).toBe("download");
    expect(fetcher).toHaveBeenNthCalledWith(2, new URL(location, fileEndpoint).href, { signal: undefined });
  },
);

it("rejects an account change before requesting file bytes", async () => {
  saveToken(token("another-workspace"));
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    new DesktopSession({ authPath, fetcher }).downloadFile(new URL(fileEndpoint), "user:workspace"),
  ).rejects.toMatchObject({ status: 409 });
  expect(fetcher).not.toHaveBeenCalled();
});

it.each(["permissions", "symlink", "missing", "unmanaged", "invalid JSON", "invalid token"])(
  "rejects %s credentials before making a network request",
  async (condition) => {
    if (condition === "permissions") chmodSync(authPath, 0o644);
    if (condition === "symlink") {
      const original = authPath;
      authPath = join(directory, "linked.json");
      symlinkSync(original, authPath);
    }
    if (condition === "missing") rmSync(authPath);
    if (condition === "unmanaged")
      writeFileSync(authPath, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "private-test-key" }));
    if (condition === "invalid JSON") writeFileSync(authPath, "private invalid auth content");
    if (condition === "invalid token") saveToken("private-invalid-token");
    const fetcher = vi.fn<typeof fetch>();
    const renew = vi.fn(async () => {});
    const session = new DesktopSession({ authPath, fetcher, renew });

    await expect(session.read("conversation/example")).rejects.toMatchObject({ status: 401 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
  },
);

it.each([
  "https://other.example/conversation/example",
  "conversation/../accounts",
  "conversation/example?write=true",
  "conversations?offset=0&limit=100&order=updated&is_archived=false&hide_snorlax=false&unexpected=true",
])("rejects the unapproved path %s before reading credentials or making requests", async (path) => {
  rmSync(authPath);
  const fetcher = vi.fn<typeof fetch>();
  const renew = vi.fn(async () => {});

  await expect(new DesktopSession({ authPath, fetcher, renew }).read(path)).rejects.toMatchObject({ status: 400 });
  expect(fetcher).not.toHaveBeenCalled();
  expect(renew).not.toHaveBeenCalled();
});

it("renews an expired token before the request and loads the replacement managed credential", async () => {
  saveToken(token("workspace", 1));
  const replacement = token();
  const renew = vi.fn(async () => saveToken(replacement));
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    expect(renew).toHaveBeenCalledTimes(1);
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${replacement}`);
    return Response.json({ items: [] });
  });

  await new DesktopSession({ authPath, fetcher, renew }).read("conversation/example");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("renews and retries one unauthorized request using the replacement token", async () => {
  const replacement = token("workspace", Math.floor(Date.now() / 1000) + 7200);
  const renew = vi.fn(async () => saveToken(replacement));
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("private rejected response", { status: 401 }))
    .mockResolvedValueOnce(Response.json({ items: [] }));

  await expect(new DesktopSession({ authPath, fetcher, renew }).read("conversation/example")).resolves.toMatchObject({
    accountId: "user:workspace",
  });
  expect(renew).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get("Authorization")).toBe(`Bearer ${replacement}`);
});

it("shares one pending renewal between concurrent expired-session reads", async () => {
  let auth = JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: token("workspace", 1) } });
  vi.mocked(readFile)
    .mockClear()
    .mockImplementation(async () => auth);
  let release: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const renew = vi.fn(async () => {
    await ready;
    auth = JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: token() } });
  });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ items: [] }));
  const session = new DesktopSession({ authPath, fetcher, renew });
  const pending = Promise.all([session.read("conversation/first"), session.read("conversation/second")]);
  try {
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    expect(renew).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    release();
    await pending;
  }
  expect(renew).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("stops after a second unauthorized response instead of refreshing indefinitely", async () => {
  const renew = vi.fn(async () => saveToken());
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => new Response("private rejected response", { status: 401 }));

  await expect(new DesktopSession({ authPath, fetcher, renew }).read("conversation/example")).rejects.toMatchObject({
    status: 401,
  });
  expect(renew).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "preserves a forbidden response without renewing credentials (challenge=%s)",
  async (challenged) => {
    const headers = new Headers({ "content-type": "text/html" });
    if (challenged) headers.set("cf-mitigated", "challenge");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("private forbidden response", { status: 403, headers }));
    const renew = vi.fn(async () => {});
    const result = new DesktopSession({ authPath, fetcher, renew }).read("conversation/example");

    await expect(result).rejects.toMatchObject({ status: 403 });
    await expect(result).rejects.not.toThrow("private forbidden response");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(renew).not.toHaveBeenCalled();
  },
);

it.each(["renewal", "response"])("rejects an account switch during %s", async (stage) => {
  if (stage === "renewal") saveToken(token("workspace", 1));
  const renew = vi.fn(async () => saveToken(token("other-workspace")));
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    saveToken(token("other-workspace"));
    return Response.json({ privateOtherAccountContent: "must not return" });
  });

  await expect(new DesktopSession({ authPath, fetcher, renew }).read("conversation/example")).rejects.toMatchObject({
    status: 409,
  });
  expect(fetcher).toHaveBeenCalledTimes(stage === "renewal" ? 0 : 1);
});

it.each([
  ["text/html", "private unexpected HTML"],
  ["application/json", "private invalid JSON"],
  ["application/json", "[]"],
])("reports invalid history format as a provider error (%s, %s)", async (contentType, body) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { "content-type": contentType } }));
  const renew = vi.fn(async () => {});

  const result = new DesktopSession({ authPath, fetcher, renew }).read("conversation/example");
  await expect(result).rejects.toMatchObject({ status: 502 });
  await expect(result).rejects.not.toThrow(body);
  expect(renew).not.toHaveBeenCalled();
});
