import type { ExecutionContext, ResolvedCredential } from "../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderLoader } from "./provider-loader.ts";
import { executorModules } from "./registry.generated.ts";

const apiKey = "test-meituan-business-token";
const credential: ResolvedCredential = {
  authType: "api_key",
  apiKey,
  values: { apiKey },
  profile: { accountId: "meituan-business-test", displayName: "Meituan Business Test", grantedScopes: [] },
  metadata: {},
};

function executionContext(): ExecutionContext {
  return {
    async getCredential(service) {
      return service === "meituan_business" || service === "meituan" ? credential : undefined;
    },
  };
}

async function execute(service: "meituan_business" | "meituan", actionName: string, input: Record<string, unknown>) {
  const action = await new ProviderLoader(executorModules).loadActionExecutor(service, `${service}.${actionName}`);
  expect(action, `${service}.${actionName} should have a locally executable action`).toBeDefined();
  return action!(input, executionContext());
}

function stubMeituanResponse(payload: unknown): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Meituan Business AI Hub actions", () => {
  it("preserves authentication terms in successful OCR results", async () => {
    const content = JSON.stringify({ title: "Access Token", text: "unauthorized" });
    stubMeituanResponse({ code: 0, data: content });
    expect(
      await execute("meituan_business", "common_infomation_ocr_recognition", {
        imageUrl: "https://example.com/test.jpg",
        vlm_keys: "title,text",
      }),
    ).toEqual({ ok: true, output: { content } });
  });

  it("executes a real-time weather query through the generated provider registry", async () => {
    const requests = stubMeituanResponse({ code: 0, data: { condition: "Sunny", temperature: "21" } });

    const result = await execute("meituan_business", "get_city_real_time_weather", {
      lat: "39.9042",
      lng: "116.4074",
    });

    expect(result).toEqual({
      ok: true,
      output: { content: JSON.stringify({ condition: "Sunny", temperature: "21" }) },
    });
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(new URL(request.url).pathname).toBe("/v1/api/weather/openapi/get_city_real_time_weather");
    expect(request.headers.get("authorization")).toBe(apiKey);
    expect(await request.json()).toEqual({
      lat: "39.9042",
      lng: "116.4074",
      channel: "meituan-developer",
    });
  });

  it("executes an OCR request and forwards the selected recognition fields", async () => {
    const requests = stubMeituanResponse({ code: 0, data: "recognized text" });

    const result = await execute("meituan_business", "ocr_image_recognition", {
      imageUrl: "https://example.com/license.png",
      desireKeys: "name,address",
      visualKeys: "redSeal",
      businessId: "0",
    });

    expect(result).toEqual({ ok: true, output: { content: "recognized text" } });
    expect(new URL(requests[0]!.url).pathname).toBe("/v1/api/vision/openapi/ocr_image_recognition");
    expect(await requests[0]!.json()).toEqual({
      imageUrl: "https://example.com/license.png",
      desireKeys: "name,address",
      visualKeys: "redSeal",
      businessId: "0",
      channel: "meituan-developer",
    });
  });

  it("executes a time query and omits optional fields that were not supplied", async () => {
    const requests = stubMeituanResponse({ code: 0, data: "2026-12-14" });

    const result = await execute("meituan_business", "datetime_current_time", {
      timezone: "Asia/Shanghai",
    });

    expect(result).toEqual({ ok: true, output: { content: "2026-12-14" } });
    expect(new URL(requests[0]!.url).pathname).toBe("/v1/api/time/openapi/datetime_current_time");
    expect(await requests[0]!.json()).toEqual({
      timezone: "Asia/Shanghai",
      channel: "meituan-developer",
    });
  });

  it("rejects a user-supplied image URL that targets a private host without calling upstream", async () => {
    const requests = stubMeituanResponse({ code: 0, data: "should not be used" });

    const result = await execute("meituan_business", "image_label", {
      imageUrl: "http://127.0.0.1/private.png",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("must not target") },
    });
    expect(requests).toHaveLength(0);
  });
});

describe("Meituan personal travel sibling", () => {
  it("keeps the personal travel query on its existing endpoint and request shape", async () => {
    const requests = stubMeituanResponse({ code: 0, data: "travel result" });

    const result = await execute("meituan", "query_travel", {
      query: "Beijing hotels near the Forbidden City",
      city: "Beijing",
    });

    expect(result).toEqual({ ok: true, output: { content: "travel result" } });
    expect(new URL(requests[0]!.url).pathname).toBe("/v1/api/voyage/openapi/query");
    expect(await requests[0]!.json()).toEqual({
      city: "Beijing",
      query: "Beijing hotels near the Forbidden City",
      originQuery: "Beijing hotels near the Forbidden City",
      channel: "meituan-developer",
    });
  });
});
