import { describe, expect, it, vi } from "vitest";
import { limrunInstanceHandlers } from "./runtime-instances.ts";
import { limrunOrganizationHandlers } from "./runtime-organization.ts";
import { validateLimrunCredential } from "./runtime.ts";

const apiKey = "lim_test_key";
const instanceId = "ios_test_01";
const secretId = "secret_01m947ftgten88xbq2cw5er0wc";

const instance = {
  metadata: { id: instanceId, organizationId: "org_test" },
  spec: { region: "us-east1", inactivityTimeout: "3m0s" },
  status: {
    state: "ready",
    apiUrl: "https://device.example/api",
    token: "instance-token",
    streamToken: "stream-token",
    signedStreamUrl: "https://console.example/stream#token=stream-token",
  },
};

interface RecordedRequest {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

/** Answer each request from a queue and record what was sent. */
function scriptedFetch(responses: Response[]) {
  const requests: RecordedRequest[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    requests.push({
      method: init?.method ?? "GET",
      url: String(url),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const response = responses.shift();
    if (!response) throw new Error(`Unexpected request to ${String(url)}`);
    return response;
  });
  return { fetcher, requests };
}

const staleVersion = (): Response => Response.json({ message: "instance changed" }, { status: 412 });

describe("instance credentials", () => {
  it("leaves the instance's own bearer credentials out unless asked for them", async () => {
    const { fetcher } = scriptedFetch([Response.json(instance, { headers: { etag: '"7"' } })]);
    const output = await limrunInstanceHandlers.get_ios_instance!({ id: instanceId }, { apiKey, fetcher });
    expect(output).toEqual({
      instance: { ...instance, status: { state: "ready", apiUrl: "https://device.example/api" } },
      etag: '"7"',
    });
  });

  it("returns them when includeCredentials is set", async () => {
    const { fetcher } = scriptedFetch([Response.json([instance])]);
    const output = await limrunInstanceHandlers.list_ios_instances!({ includeCredentials: true }, { apiKey, fetcher });
    expect(output).toEqual({ instances: [instance] });
  });
});

describe("instance updates", () => {
  it("reads the current version and retries when it loses a version race", async () => {
    const { fetcher, requests } = scriptedFetch([
      Response.json(instance, { headers: { etag: '"1"' } }),
      staleVersion(),
      Response.json(instance, { headers: { etag: '"2"' } }),
      new Response(null, { status: 204 }),
    ]);
    const output = await limrunInstanceHandlers.update_ios_instance!(
      { id: instanceId, metadata: { labels: { stage: "qa" } } },
      { apiKey, fetcher },
    );
    expect(output).toEqual({ id: instanceId, updated: true });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
    expect(requests[1]!.headers.get("if-match")).toBe('"1"');
    expect(requests[3]!.headers.get("if-match")).toBe('"2"');
    expect(requests[3]!.body).toEqual({ metadata: { labels: { stage: "qa" } } });
  });

  it("quotes a bare pinned version and does not retry it", async () => {
    const { fetcher, requests } = scriptedFetch([staleVersion()]);
    await expect(
      limrunInstanceHandlers.update_ios_instance!(
        { id: instanceId, spec: { role: { permissions: [] } }, ifMatch: "5" },
        { apiKey, fetcher },
      ),
    ).rejects.toMatchObject({ status: 412 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.get("if-match")).toBe('"5"');
  });

  it("refuses to update an instance that no longer has a version", async () => {
    const { fetcher, requests } = scriptedFetch([Response.json(instance)]);
    await expect(
      limrunInstanceHandlers.update_ios_instance!({ id: instanceId, metadata: { labels: {} } }, { apiKey, fetcher }),
    ).rejects.toMatchObject({ status: 400 });
    expect(requests).toHaveLength(1);
  });
});

it("rejects a list response that is not an array", async () => {
  const { fetcher } = scriptedFetch([Response.json({ message: "unexpected" })]);
  await expect(
    limrunInstanceHandlers.list_ios_session_artifacts!({ id: instanceId }, { apiKey, fetcher }),
  ).rejects.toMatchObject({ status: 502 });
});

describe("set_secret_value", () => {
  const resource = `projects/storage-project/secrets/${secretId}`;

  it("writes the value with the storage grant instead of the API key", async () => {
    const { fetcher, requests } = scriptedFetch([
      Response.json({ accessToken: "storage-grant", action: "write", resource }),
      Response.json({ name: `${resource}/versions/1` }),
    ]);
    const output = await limrunOrganizationHandlers.set_secret_value!(
      { secretId, secretValue: "hunter2" },
      { apiKey, fetcher },
    );
    expect(output).toEqual({ secretId, written: true });
    expect(requests[0]!.url).toBe("https://api.limrun.com/v1/secrets/access_tokens");
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(requests[0]!.body).toEqual({ target: secretId, action: "write" });
    expect(requests[1]!.url).toBe(`https://secretmanager.googleapis.com/v1/${resource}:addVersion`);
    expect(requests[1]!.headers.get("authorization")).toBe("Bearer storage-grant");
    expect(requests[1]!.body).toEqual({ payload: { data: Buffer.from("hunter2").toString("base64") } });
  });

  it.each([
    [
      "another secret",
      { action: "write", resource: "projects/storage-project/secrets/secret_00000000000000000000000000" },
    ],
    ["a read grant", { action: "read", resource }],
    ["a resource outside secret storage", { action: "write", resource: `https://evil.example/${secretId}` }],
  ])("refuses a grant for %s before sending the value anywhere", async (_label, grant) => {
    const { fetcher, requests } = scriptedFetch([Response.json({ accessToken: "storage-grant", ...grant })]);
    await expect(
      limrunOrganizationHandlers.set_secret_value!({ secretId, secretValue: "hunter2" }, { apiKey, fetcher }),
    ).rejects.toMatchObject({ status: 502 });
    expect(requests).toHaveLength(1);
  });
});

describe("credential validation", () => {
  it("names the organization and reports the key's permissions", async () => {
    const { fetcher, requests } = scriptedFetch([
      Response.json({
        credentialId: "apikey_test",
        organization: { id: "org_test", displayName: "Test Org" },
        permissions: ["*:*:all"],
      }),
    ]);
    const result = await validateLimrunCredential({ apiKey }, { fetcher });
    expect(requests[0]!.url).toBe("https://api.limrun.com/v1/whoami");
    expect(result.profile).toEqual({ accountId: "org_test", displayName: "Test Org" });
    expect(result.grantedScopes).toEqual(["*:*:all"]);
  });

  it("reports a rejected key as a form error", async () => {
    const { fetcher } = scriptedFetch([Response.json({ message: "unauthenticated" }, { status: 403 })]);
    await expect(validateLimrunCredential({ apiKey }, { fetcher })).rejects.toMatchObject({
      status: 400,
      message: "unauthenticated",
    });
  });

  it("keeps a rejected key an authorization failure when an action runs", async () => {
    const { fetcher } = scriptedFetch([Response.json({ message: "unauthenticated" }, { status: 403 })]);
    await expect(limrunOrganizationHandlers.get_identity!({}, { apiKey, fetcher })).rejects.toMatchObject({
      status: 403,
    });
  });
});
