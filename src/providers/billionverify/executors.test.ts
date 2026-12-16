import type { ExecutionContext, ResolvedCredential, TransitFileStore } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "billionverify:account", displayName: "BillionVerify", grantedScopes: [] },
  metadata: {},
};
const envelope = (data: unknown) => Response.json({ success: true, code: "0", message: "Success", data });
const errorResponse = (status: number, message: string, headers?: Record<string, string>) =>
  Response.json({ success: false, code: String(status), message, error: { code: "E", message } }, { status, headers });

function transitStore(streaming = true): { store: TransitFileStore; files: Map<string, File> } {
  const files = new Map<string, File>();
  const store: TransitFileStore = {
    maxBytes: 1024 * 1024,
    async create(file) {
      files.set(file.name, file);
      return {
        fileId: file.name,
        downloadUrl: `https://files.test/${file.name}`,
        sizeBytes: file.size,
        name: file.name,
        mimeType: file.type,
      };
    },
    async createFromStream(source) {
      const file = new File([await new Response(source.body).arrayBuffer()], source.name, { type: source.mimeType });
      return store.create(file);
    },
    async read(id) {
      const file = files.get(id)!;
      return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
    },
    async delete(id) {
      return files.delete(id);
    },
  };
  if (!streaming) delete store.createFromStream;
  return { store, files };
}

function executionContext(transitFiles?: TransitFileStore): ExecutionContext {
  return { getCredential: async () => credential, transitFiles };
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("billionverify", () => {
  it("validates the API key with the credit balance and names the connection after the key", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.billionverify.com/v1/credits");
      expect(new Headers(init?.headers).get("bv-api-key")).toBe("test-key");
      return envelope({ account_id: "acc_1", api_key_name: "Agents", credits_balance: 100 });
    });

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      profile: { accountId: "billionverify:acc_1", displayName: "Agents" },
      metadata: { validationEndpoint: "/v1/credits" },
    });
  });

  it("accepts a zero credit balance", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: async () => envelope({ credits_balance: 0, account_id: "acc_1" }) },
      ),
    ).resolves.toMatchObject({ profile: { accountId: "billionverify:acc_1" } });
  });

  it.each([{}, { credits_balance: "0" }, { credits_balance: 1.5 }])(
    "rejects malformed credit data %j during validation and execution",
    async (data) => {
      const fetcher = async () => envelope(data);
      await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject(
        { status: 502 },
      );
      vi.stubGlobal("fetch", fetcher);
      await expect(executors["billionverify.get_credit_balance"]!({}, executionContext())).resolves.toMatchObject({
        ok: false,
        error: { code: "provider_error" },
      });
    },
  );

  it("reports a rejected API key as a connection field error", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad-key", values: {} },
        { fetcher: async () => errorResponse(401, "Invalid API key") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key" });
  });

  it("returns the data of the response envelope", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.billionverify.com/v1/verify/single");
      expect(JSON.parse(String(init?.body))).toEqual({ email: "jane@example.com", check_smtp: false });
      return envelope({ email: "jane@example.com", status: "valid" });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      executors["billionverify.verify_email"]!({ email: "jane@example.com", check_smtp: false }, executionContext()),
    ).resolves.toEqual({ ok: true, output: { email: "jane@example.com", status: "valid" } });
  });

  it.each([
    ["an empty data object", () => envelope({})],
    ["an empty body", () => new Response(null, { status: 204 })],
    ["an envelope without data", () => Response.json({ success: true, code: "0", message: "Success" })],
  ])("reports %s as a provider error", async (_label, response) => {
    vi.stubGlobal("fetch", async () => response());

    await expect(
      executors["billionverify.verify_email"]!({ email: "jane@example.com" }, executionContext()),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });
  });

  it.each([
    [401, "authorization_failed"],
    [402, "insufficient_credit"],
    [400, "invalid_input"],
    [500, "provider_error"],
  ])("maps HTTP %i to %s with the API's error message", async (status, code) => {
    vi.stubGlobal("fetch", async () => errorResponse(status, "Request error"));

    await expect(executors["billionverify.get_credit_balance"]!({}, executionContext())).resolves.toMatchObject({
      ok: false,
      error: { code, message: "Request error" },
    });
  });

  it("turns X-RateLimit-Reset into a retry hint rounded up to the reset", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100_250);
    vi.stubGlobal("fetch", async () => errorResponse(429, "Too many requests", { "x-ratelimit-reset": "101" }));

    const result = await executors["billionverify.verify_emails"]!(
      { emails: ["jane@example.com"] },
      executionContext(),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    const retryAfter = (result as { error: { details: { details: { retryAfterSeconds: number } } } }).error.details
      .details.retryAfterSeconds;
    expect(retryAfter).toBe(1);
  });

  it("uploads a transit file with its options as multipart form data", async () => {
    const { store, files } = transitStore();
    files.set("leads.csv", new File(["email\njane@example.com\n"], "leads.csv", { type: "text/csv" }));
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.billionverify.com/v1/verify/file");
      const form = init?.body as FormData;
      expect((form.get("file") as File).name).toBe("leads.csv");
      expect(await (form.get("file") as File).text()).toBe("email\njane@example.com\n");
      expect(form.get("email_column")).toBe("email");
      expect(form.get("preserve_original")).toBe("false");
      return envelope({ task_id: "job-1", status: "pending" });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      executors["billionverify.verify_email_file"]!(
        { file: { fileId: "leads.csv" }, email_column: "email", preserve_original: false },
        executionContext(store),
      ),
    ).resolves.toEqual({ ok: true, output: { task_id: "job-1", status: "pending" } });
  });

  it.each([
    ["a streaming", true],
    ["a buffered", false],
  ])(
    "downloads redirected results into %s transit store without sending the API key to the storage host",
    async (_label, streaming) => {
      const { store, files } = transitStore(streaming);
      const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = new URL(url.toString());
        if (target.hostname === "api.billionverify.com") {
          expect(target.pathname).toBe("/v1/verify/file/job-1/results");
          expect(target.searchParams.get("valid")).toBe("true");
          expect(target.searchParams.get("catchall")).toBe("true");
          return new Response(null, {
            status: 302,
            headers: { location: "https://storage.example.com/results.csv?sig=1" },
          });
        }
        expect(target.hostname).toBe("storage.example.com");
        expect(new Headers(init?.headers).has("bv-api-key")).toBe(false);
        return new Response("email,status\njane@example.com,valid\n", { headers: { "content-type": "text/csv" } });
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = await executors["billionverify.download_file_results"]!(
        { job_id: "job-1", statuses: ["valid", "catchall"] },
        executionContext(store),
      );
      expect(result).toMatchObject({
        ok: true,
        output: {
          file: { fileId: "billionverify-job-1-valid-catchall.csv", name: "billionverify-job-1-valid-catchall.csv" },
        },
      });
      expect(await files.get("billionverify-job-1-valid-catchall.csv")!.text()).toBe(
        "email,status\njane@example.com,valid\n",
      );
    },
  );

  it("stores the filtered CSV returned directly by the API", async () => {
    const { store, files } = transitStore();
    const csv = "email,status\njane@example.com,valid\n";
    const fetcher = vi.fn(async () => new Response(csv, { headers: { "content-type": "text/csv" } }));
    vi.stubGlobal("fetch", fetcher);
    const result = await executors["billionverify.download_file_results"]!(
      { job_id: "job-1", statuses: ["valid"] },
      executionContext(store),
    );
    expect(result).toMatchObject({ ok: true, output: { file: { sizeBytes: csv.length, mimeType: "text/csv" } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await files.get("billionverify-job-1-valid.csv")!.text()).toBe(csv);
  });

  it("does not store a missing job error as a CSV", async () => {
    const { store, files } = transitStore();
    vi.stubGlobal("fetch", async () => errorResponse(404, "Job not found"));
    await expect(
      executors["billionverify.download_file_results"]!(
        { job_id: "missing", statuses: ["valid"] },
        executionContext(store),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input", message: "Job not found" } });
    expect(files.size).toBe(0);
  });

  it.each([true, false])("rejects oversized CSV results (streaming: %s)", async (streaming) => {
    const { store, files } = transitStore(streaming);
    vi.stubGlobal("fetch", async () => new Response("email,status\n"));
    await expect(
      executors["billionverify.download_file_results"]!(
        { job_id: "job-1", statuses: ["valid"] },
        executionContext({ ...store, maxBytes: 5 }),
      ),
    ).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("exceeds 5 bytes") } });
    expect(files.size).toBe(0);
  });

  it("resolves a relative results redirect against the results URL", async () => {
    const { store, files } = transitStore();
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const target = url.toString();
      if (new Headers(init?.headers).has("bv-api-key")) {
        expect(target).toBe("https://api.billionverify.com/v1/verify/file/job-1/results");
        return new Response(null, { status: 307, headers: { location: "results.csv?sig=1" } });
      }
      expect(target).toBe("https://api.billionverify.com/v1/verify/file/job-1/results.csv?sig=1");
      return new Response("email,status\n", { headers: { "content-type": "text/csv" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      executors["billionverify.download_file_results"]!({ job_id: "job-1" }, executionContext(store)),
    ).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await files.get("billionverify-job-1-all.csv")!.text()).toBe("email,status\n");
  });
});
