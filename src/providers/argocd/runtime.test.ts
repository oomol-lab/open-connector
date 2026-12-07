import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { createCustomCaFetch } from "../../core/custom-ca-fetch.ts";
import { createProviderFetch } from "../provider-runtime.ts";
import { executors, proxy } from "./executors.ts";
import { normalizeArgocdBaseUrl, validateArgocdCredential } from "./runtime.ts";

vi.mock("../../core/custom-ca-fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/custom-ca-fetch.ts")>()),
  createCustomCaFetch: vi.fn(),
}));

const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
const baseValues = { apiKey: "token", baseUrl: "https://argocd.example.com" };

interface StubbedReply {
  status?: number;
  body: unknown;
}

function executionContext(values: Record<string, string> = baseValues): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: values.apiKey!,
      values,
      profile: { accountId: "argocd:test", displayName: "test", grantedScopes: [] },
      metadata: {},
    }),
  };
}

function reply({ status = 200, body }: StubbedReply): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

/** Answer each request by the end of its path, so an unexpected request fails the test. */
function stubArgocd(replies: Record<string, StubbedReply>): ReturnType<typeof vi.fn<typeof fetch>> {
  const stub = vi.fn<typeof fetch>(async (input) => {
    const { pathname } = new URL(String(input));
    const match = Object.entries(replies).find(([path]) => pathname.endsWith(path));
    if (!match) throw new Error(`unexpected request to ${pathname}`);
    return reply(match[1]);
  });
  vi.stubGlobal("fetch", stub);
  return stub;
}

function run(action: string, input: Record<string, unknown>, values?: Record<string, string>) {
  return executors[`argocd.${action}`]!(input, executionContext(values));
}

function requestUrl(stub: ReturnType<typeof vi.fn<typeof fetch>>, call = 0): URL {
  return new URL(String(stub.mock.calls[call]![0]));
}

function requestBody(stub: ReturnType<typeof vi.fn<typeof fetch>>, call = 0): unknown {
  return JSON.parse(String(stub.mock.calls[call]![1]!.body));
}

const permissionDenied: StubbedReply = {
  status: 403,
  body: { error: "permission denied", code: 7, message: "permission denied" },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(createCustomCaFetch).mockReset();
});

describe("normalizeArgocdBaseUrl", () => {
  it("keeps a root path and drops query, hash and trailing slashes", () => {
    expect(normalizeArgocdBaseUrl("https://example.com/argo-cd/?a=1#b")).toBe("https://example.com/argo-cd");
  });

  it("accepts plain http and private addresses only when the deployment allows private networks", () => {
    expect(() => normalizeArgocdBaseUrl("http://argocd.example.com")).toThrow("must use https");
    expect(() => normalizeArgocdBaseUrl("https://10.0.0.5")).toThrow("private or reserved");
    expect(normalizeArgocdBaseUrl("http://10.0.0.5:8080", true)).toBe("http://10.0.0.5:8080");
    expect(() => normalizeArgocdBaseUrl("http://127.0.0.1:8080", true)).toThrow("private or reserved");
  });

  it("rejects embedded credentials", () => {
    expect(() => normalizeArgocdBaseUrl("https://user:secret@argocd.example.com")).toThrow("credentials");
  });
});

describe("validateArgocdCredential", () => {
  const validate = (baseUrl = baseValues.baseUrl) =>
    validateArgocdCredential({ ...baseValues, baseUrl }, "token", createProviderFetch());

  it("identifies the token by server and user", async () => {
    stubArgocd({ "/argo-cd/api/v1/session/userinfo": { body: { loggedIn: true, username: "proj:team:ci" } } });

    const result = await validate("https://example.com/argo-cd");

    expect(result.profile).toEqual({
      accountId: "argocd:example.com/argo-cd:proj:team:ci",
      displayName: "proj:team:ci on example.com/argo-cd",
    });
    expect(result.metadata).toEqual({ baseUrl: "https://example.com/argo-cd" });
  });

  it("rejects a bad token, which Argo CD answers with 200", async () => {
    stubArgocd({ "/userinfo": { body: {} } });

    await expect(validate()).rejects.toMatchObject({ status: 400, message: expect.stringContaining("token") });
  });

  it.each([
    ["a page instead of the API", { body: "<html></html>" }],
    ["an unknown path", { status: 404, body: "404 page not found" }],
  ])("explains a server answering with %s", async (_name, answer) => {
    stubArgocd({ "/userinfo": answer });

    await expect(validate()).rejects.toMatchObject({ status: 400, message: expect.stringContaining("baseUrl") });
  });
});

describe("argocd permission errors", () => {
  it("reports an application the token cannot see as not found", async () => {
    stubArgocd({ "/applications/web": permissionDenied, "/syncwindows": permissionDenied });

    const result = await run("get_application", { application: "web" });

    expect(result.error).toMatchObject({ code: "invalid_input", details: { status: 404 } });
  });

  it("reports a deploy freeze without asking for a new token", async () => {
    stubArgocd({ "/sync": permissionDenied, "/syncwindows": { body: { canSync: false } } });

    const result = await run("sync_application", { application: "web" });

    expect(result.error).toMatchObject({ code: "invalid_input", message: expect.stringContaining("sync window") });
  });

  it.each([
    ["sync_application", "/sync", {}, true],
    ["rollback_application", "/rollback", { historyId: 0 }, false],
  ])("reports a token that may not run %s as an authorization failure", async (action, path, input, canSync) => {
    stubArgocd({ [path]: permissionDenied, "/syncwindows": { body: { canSync } } });

    const result = await run(action, { application: "web", ...input });

    expect(result.error).toMatchObject({ code: "authorization_failed", message: expect.stringContaining('"web"') });
  });

  it("reads the permission error a log stream nests differently", async () => {
    stubArgocd({
      "/logs": { status: 403, body: { error: { grpc_code: 7, http_code: 403, message: "permission denied: logs" } } },
      "/syncwindows": { body: { canSync: true } },
    });

    const result = await run("get_application_logs", { application: "web" });

    expect(result.error).toMatchObject({
      code: "authorization_failed",
      message: expect.stringContaining("permission denied: logs"),
    });
  });

  it("leaves a 403 from something in front of Argo CD alone", async () => {
    const fetcher = stubArgocd({ "/sync": { status: 403, body: "<html>blocked</html>" } });

    const result = await run("sync_application", { application: "web" });

    expect(result.error).toMatchObject({ code: "authorization_failed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps the original error when the reason cannot be found out", async () => {
    stubArgocd({ "/sync": permissionDenied, "/syncwindows": { status: 500, body: { code: 2, message: "boom" } } });

    const result = await run("sync_application", { application: "web" });

    expect(result.error).toMatchObject({ code: "authorization_failed", message: "permission denied" });
  });

  it("does not repeat the sync windows request when get_sync_windows itself gets 403", async () => {
    const fetcher = stubArgocd({ "/syncwindows": permissionDenied });

    const result = await run("get_sync_windows", { application: "web" });

    expect(result.error).toMatchObject({ code: "invalid_input", details: { status: 404 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("argocd requests", () => {
  it("sends the content type Argo CD requires on a DELETE without a body", async () => {
    const fetcher = stubArgocd({ "/operation": { body: {} } });

    await run("terminate_operation", { application: "web", appNamespace: "apps", project: "team" });
    await proxy({ method: "DELETE", endpoint: "/api/v1/applications/web/operation" }, executionContext());

    for (const call of fetcher.mock.calls) {
      expect(call[1]!.method).toBe("DELETE");
      expect(new Headers(call[1]!.headers).get("content-type")).toBe("application/json");
    }
    expect(Object.fromEntries(requestUrl(fetcher).searchParams)).toEqual({ appNamespace: "apps", project: "team" });
  });

  it("sends a POST's application scope in the body", async () => {
    const fetcher = stubArgocd({ "/rollback": { body: {} } });

    await run("rollback_application", { application: "web", appNamespace: "apps", historyId: 0 });

    expect(requestUrl(fetcher).search).toBe("");
    expect(requestBody(fetcher)).toEqual({ id: 0, appNamespace: "apps" });
  });

  it("refuses an application name that would leave the applications path", async () => {
    const fetcher = stubArgocd({});

    const result = await run("get_application", { application: ".." });

    expect(result.error).toMatchObject({ code: "invalid_input" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("trusts a connection's CA for actions and the proxy", async () => {
    const transport = vi.fn<typeof fetch>(async () => reply({ body: {} }));
    vi.mocked(createCustomCaFetch).mockReturnValue(transport);
    const values = { ...baseValues, caCertificate: pem };

    await run("list_applications", {}, values);
    await proxy({ method: "GET", endpoint: "/api/version" }, executionContext(values));

    expect(createCustomCaFetch).toHaveBeenCalledWith(`${pem}\n`);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("confines the proxy to the API", async () => {
    const fetcher = stubArgocd({});

    const result = await proxy({ method: "GET", endpoint: "/terminal" }, executionContext());

    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("list_applications", () => {
  it("filters by status locally and reports how many matched before the limit", async () => {
    const application = (name: string, health: string, sync: string) => ({
      metadata: { name },
      status: { health: { status: health }, sync: { status: sync } },
    });
    const fetcher = stubArgocd({
      "/applications": {
        body: {
          items: [
            application("a", "Healthy", "OutOfSync"),
            application("b", "Degraded", "OutOfSync"),
            application("c", "Degraded", "Synced"),
            application("d", "Degraded", "OutOfSync"),
          ],
        },
      },
    });

    const result = await run("list_applications", {
      projects: ["one", "two"],
      healthStatuses: ["Degraded"],
      syncStatuses: ["OutOfSync"],
      limit: 1,
    });

    expect(requestUrl(fetcher).searchParams.getAll("projects")).toEqual(["one", "two"]);
    // v3.4 silently drops parts of spec, so only the whole of it may be requested.
    const fields = requestUrl(fetcher).searchParams.get("fields")!.split(",");
    expect(fields).toContain("items.spec");
    expect(fields.filter((field) => field.startsWith("items.spec."))).toEqual([]);
    expect(result.output).toMatchObject({ applications: [{ name: "b" }], total: 2 });
  });
});

describe("get_application", () => {
  it("tells compared from deployed revisions and surfaces why the last sync failed", async () => {
    stubArgocd({
      "/applications/web": {
        body: {
          metadata: { name: "web", managedFields: [{}] },
          operation: { sync: {} },
          spec: {
            source: { repoURL: "" },
            sources: [{ repoURL: "https://git.example.com/a", path: "web" }, { repoURL: "https://charts.example.com" }],
            syncPolicy: { automated: { enabled: false } },
          },
          status: {
            sync: { status: "OutOfSync", revisions: ["new", "2.0.0"] },
            history: [
              { id: 0, revisions: ["first", "1.0.0"] },
              { id: 1, revisions: ["old", "1.0.0"], initiatedBy: { username: "admin" } },
            ],
            operationState: {
              phase: "Failed",
              operation: { sync: { dryRun: true }, initiatedBy: { username: "bot" } },
              syncResult: {
                resources: [
                  { kind: "Service", name: "ok", status: "Synced", hookPhase: "Running" },
                  { kind: "Deployment", name: "bad", status: "SyncFailed", message: "invalid" },
                  { kind: "Job", name: "migrate", hookPhase: "Failed", message: "exit 1" },
                ],
              },
            },
          },
        },
      },
    });

    const result = await run("get_application", { application: "web" });

    expect(result.output).toMatchObject({
      application: {
        autoSync: false,
        operationInProgress: true,
        comparedRevisions: ["new", "2.0.0"],
        deployedRevisions: ["old", "1.0.0"],
        sources: [{ repoURL: "https://git.example.com/a", path: "web" }, { repoURL: "https://charts.example.com" }],
        history: [
          { id: 1, initiatedBy: "admin" },
          { id: 0, initiatedBy: null },
        ],
        lastOperation: {
          phase: "Failed",
          dryRun: true,
          initiatedBy: "bot",
          failedResources: [
            { name: "bad", message: "invalid" },
            { name: "migrate", message: "exit 1" },
          ],
        },
      },
    });
    expect(JSON.stringify(result.output)).not.toContain("managedFields");
  });
});

describe("get_application_diff", () => {
  it("reports the fields that differ and the resources missing from either side", async () => {
    const live = {
      spec: { replicas: 3, ports: [80], tags: { "a/b": "x" }, containers: [{ image: "app:1", name: "c" }] },
    };
    const desired = { spec: { replicas: 1, ports: [80, 443], containers: [{ image: "app:2", name: "c" }] } };
    stubArgocd({
      "/managed-resources": {
        body: {
          items: [
            {
              kind: "Deployment",
              name: "changed",
              modified: true,
              targetState: "{}",
              normalizedLiveState: JSON.stringify(live),
              predictedLiveState: JSON.stringify(desired),
            },
            { kind: "Service", name: "absent", modified: true, targetState: "{}", liveState: "null" },
            { kind: "ConfigMap", name: "leftover", targetState: "null", liveState: "{}", normalizedLiveState: "{}" },
            { kind: "Secret", name: "same", targetState: "{}", normalizedLiveState: "{}" },
          ],
        },
      },
    });

    const result = await run("get_application_diff", { application: "web" });

    expect(result.output).toMatchObject({
      compared: 4,
      resources: [
        {
          name: "changed",
          change: "modified",
          differences: [
            { path: "/spec/replicas", live: 3, desired: 1 },
            { path: "/spec/ports", live: [80], desired: [80, 443] },
            { path: "/spec/tags", live: { "a/b": "x" }, desired: null },
            { path: "/spec/containers/0/image", live: "app:1", desired: "app:2" },
          ],
        },
        { name: "absent", change: "missing", differences: [] },
        { name: "leftover", change: "extra", differences: [] },
      ],
    });
  });

  it("treats a key named like an inherited property as absent", async () => {
    const state = (data: Record<string, string>) => JSON.stringify({ data });
    stubArgocd({
      "/managed-resources": {
        body: {
          items: [
            {
              modified: true,
              targetState: "{}",
              normalizedLiveState: state({ constructor: "x" }),
              predictedLiveState: state({}),
            },
          ],
        },
      },
    });

    const result = await run("get_application_diff", { application: "web" });

    expect(result.output).toMatchObject({
      resources: [{ differences: [{ path: "/data/constructor", live: "x", desired: null }] }],
    });
  });

  it("escapes field names into JSON Pointers", async () => {
    const state = (value: string) => JSON.stringify({ metadata: { annotations: { "example.com/a~b": value } } });
    stubArgocd({
      "/managed-resources": {
        body: {
          items: [
            { modified: true, targetState: "{}", normalizedLiveState: state("1"), predictedLiveState: state("2") },
          ],
        },
      },
    });

    const result = await run("get_application_diff", { application: "web" });

    expect(result.output).toMatchObject({
      resources: [{ differences: [{ path: "/metadata/annotations/example.com~1a~0b", live: "1", desired: "2" }] }],
    });
  });
});

describe("get_application_logs", () => {
  const entry = (podName: string, content: string, last = false): string =>
    JSON.stringify({ result: { podName, content, last, timeStampStr: "2026-01-01T00:00:00Z" } });

  it("separates log lines from pods that could not be read", async () => {
    const fetcher = stubArgocd({
      "/logs": {
        body: [entry("", "container is waiting to start"), entry("web-1", "ready"), entry("", "", true)].join("\n"),
      },
    });

    const result = await run("get_application_logs", { application: "web", resource: { kind: "Pod", name: "web-1" } });

    expect(requestUrl(fetcher).searchParams.get("follow")).toBe("false");
    expect(result.output).toEqual({
      lines: [{ podName: "web-1", timestamp: "2026-01-01T00:00:00Z", content: "ready" }],
      errors: ["container is waiting to start"],
    });
  });

  it("matches the filter literally and keeps the errors", async () => {
    const fetcher = stubArgocd({
      "/logs": {
        body: [
          entry("", "not started"),
          entry("web-1", "Ready!Now"),
          entry("web-1", "ready"),
          entry("", "", true),
        ].join("\n"),
      },
    });

    const result = await run("get_application_logs", { application: "web", filter: "!now" });

    expect(requestUrl(fetcher).searchParams.has("filter")).toBe(false);
    expect(result.output).toMatchObject({ lines: [{ content: "Ready!Now" }], errors: ["not started"] });
  });

  it("orders lines from several pods by time, keeping each pod's own order", async () => {
    const at = (podName: string, content: string, timeStampStr: string): string =>
      JSON.stringify({ result: { podName, content, timeStampStr } });
    stubArgocd({
      "/logs": {
        body: [
          at("fast", "third", "2026-01-01T00:00:02.88Z"),
          at("fast", "fourth", "2026-01-01T00:00:02.880000001Z"),
          at("slow", "second", "2026-01-01T00:00:02.8Z"),
          at("slow", "first", "2026-01-01T01:00:01+01:00"),
        ].join("\n"),
      },
    });

    const result = await run("get_application_logs", { application: "web" });

    expect(result.output).toMatchObject({
      lines: [{ content: "first" }, { content: "second" }, { content: "third" }, { content: "fourth" }],
    });
  });

  it("keeps log ordering transitive when a line has no valid timestamp", async () => {
    stubArgocd({
      "/logs": {
        body: [
          JSON.stringify({ result: { podName: "web-1", content: "later", timeStampStr: "2026-01-01T00:00:02Z" } }),
          JSON.stringify({ result: { podName: "web-1", content: "untimed" } }),
          JSON.stringify({ result: { podName: "web-2", content: "earlier", timeStampStr: "2026-01-01T00:00:01Z" } }),
        ].join("\n"),
      },
    });

    const result = await run("get_application_logs", { application: "web" });

    expect(result.output).toMatchObject({
      lines: [{ content: "earlier" }, { content: "later" }, { content: "untimed", timestamp: null }],
    });
  });

  it("returns no lines when pods were read but wrote nothing", async () => {
    stubArgocd({ "/logs": { body: entry("", "", true) } });

    const result = await run("get_application_logs", { application: "web" });

    expect(result.output).toEqual({ lines: [], errors: [] });
  });

  it("reports an empty answer as no pod found", async () => {
    stubArgocd({ "/logs": { body: "" } });

    const result = await run("get_application_logs", { application: "web", resource: { kind: "Pod", name: "typo" } });

    expect(result.error).toMatchObject({ details: { status: 404 } });
  });

  it("fails when the stream breaks off with an error", async () => {
    const broken = JSON.stringify({ error: { grpc_code: 13, message: "cluster unreachable" } });
    stubArgocd({ "/logs": { body: [entry("web-1", "ready"), broken].join("\n") } });

    const result = await run("get_application_logs", { application: "web" });

    expect(result.error).toMatchObject({ code: "provider_error", message: "cluster unreachable" });
  });
});

describe("sync_application", () => {
  const multiSource = { body: { spec: { sources: [{ repoURL: "a" }, { repoURL: "b" }] } } };
  const singleSource = { body: { spec: { source: { repoURL: "a" } } } };

  it.each([
    ["revision for multiple sources, which Argo CD would ignore", multiSource, { revision: "v1" }],
    ["sourceRevisions for a single source", singleSource, { sourceRevisions: [{ position: 1, revision: "v1" }] }],
    ["both kinds of revision", singleSource, { revision: "v1", sourceRevisions: [{ position: 1, revision: "v1" }] }],
  ])("refuses %s before anything is deployed", async (_name, application, input) => {
    const fetcher = stubArgocd({ "/applications/web": application });

    const result = await run("sync_application", { application: "web", ...input });

    expect(result.error).toMatchObject({ code: "invalid_input" });
    expect(fetcher.mock.calls.every((call) => call[1]!.method === "GET")).toBe(true);
  });

  it("pairs each source's position with its revision", async () => {
    const fetcher = stubArgocd({ "/applications/web": multiSource, "/sync": { body: { operation: {} } } });

    const result = await run("sync_application", {
      application: "web",
      sourceRevisions: [
        { position: 2, revision: "1.2.3" },
        { position: 1, revision: "main" },
      ],
    });

    expect(requestBody(fetcher, 1)).toEqual({ sourcePositions: [2, 1], revisions: ["1.2.3", "main"] });
    expect(result.output).toMatchObject({ application: { operationInProgress: true } });
  });

  it("never asks Argo CD to delete resources", async () => {
    const fetcher = stubArgocd({ "/sync": { body: {} } });

    await run("sync_application", { application: "web", prune: true, strategy: { apply: { force: true } } });

    expect(requestBody(fetcher)).toEqual({});
  });
});

describe("run_resource_action", () => {
  it("sends the target and its parameters", async () => {
    const fetcher = stubArgocd({ "/resource/actions/v2": { body: {} } });

    await run("run_resource_action", {
      application: "web",
      resource: { group: "apps", version: "v1", kind: "Deployment", namespace: "default", name: "web" },
      action: "scale",
      parameters: { replicas: "3" },
    });

    expect(requestBody(fetcher)).toEqual({
      group: "apps",
      version: "v1",
      kind: "Deployment",
      namespace: "default",
      resourceName: "web",
      action: "scale",
      resourceActionParameters: [{ name: "replicas", value: "3" }],
    });
  });
});
