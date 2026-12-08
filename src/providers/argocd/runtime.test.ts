import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { createCustomCaFetch } from "../../core/custom-ca-fetch.ts";
import { executors, proxy } from "./executors.ts";
import { normalizeArgocdBaseUrl } from "./runtime.ts";
vi.mock("../../core/custom-ca-fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/custom-ca-fetch.ts")>()),
  createCustomCaFetch: vi.fn(),
}));
const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
const baseValues = { apiKey: "token", baseUrl: "https://argocd.example.com" };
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
function run(action: string, input: Record<string, unknown>, values?: Record<string, string>) {
  return executors[`argocd.${action}`]!(input, executionContext(values));
}
function reply({ body }: { body: unknown }) {
  return Response.json(body);
}
afterEach(() => {
  vi.mocked(createCustomCaFetch).mockReset();
});
it("accepts plain http and private addresses only when the deployment allows private networks", () => {
  expect(() => normalizeArgocdBaseUrl("http://argocd.example.com")).toThrow("must use https");
  expect(() => normalizeArgocdBaseUrl("https://10.0.0.5")).toThrow("private or reserved");
  expect(normalizeArgocdBaseUrl("http://10.0.0.5:8080", true)).toBe("http://10.0.0.5:8080");
  expect(() => normalizeArgocdBaseUrl("http://127.0.0.1:8080", true)).toThrow("private or reserved");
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

it("searches through more log than it would return", async () => {
  const entry = (content: string): string => JSON.stringify({ result: { podName: "web-1", content } });
  const filler = entry("x".repeat(1024 * 1024));
  const body = [...Array<string>(5).fill(filler), entry("needle")].join("\n");
  vi.mocked(createCustomCaFetch).mockReturnValue(vi.fn<typeof fetch>(async () => new Response(body)));
  const values = { ...baseValues, caCertificate: pem };

  const whole = await run("get_application_logs", { application: "web" }, values);
  const filtered = await run("get_application_logs", { application: "web", filter: "needle" }, values);

  const broad = await run("get_application_logs", { application: "web", filter: "x" }, values);

  expect(whole.error).toMatchObject({ details: { status: 413 } });
  expect(filtered.output).toMatchObject({ lines: [{ content: "needle" }] });
  expect(broad.error).toMatchObject({ details: { status: 413 } });
});

it("counts matching UTF-8 log content in bytes", async () => {
  const body = JSON.stringify({ result: { podName: "web-1", content: "汉".repeat(1500000) } });
  vi.mocked(createCustomCaFetch).mockReturnValue(vi.fn<typeof fetch>(async () => new Response(body)));
  const result = await run(
    "get_application_logs",
    { application: "web", filter: "汉" },
    { ...baseValues, caCertificate: pem },
  );
  expect(result).toMatchObject({ ok: false, error: { details: { status: 413 } } });
});
