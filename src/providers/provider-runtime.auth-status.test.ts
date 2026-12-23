import type {
  CredentialValidators,
  ExecutionContext,
  ExecutionResult,
  ProviderExecutors,
  ProviderProxyExecutor,
  ResolvedCredential,
} from "../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../core/guarded-fetch.ts";
import { serializeRuntimeActionResult } from "../server/api/runtime-api.ts";
import { executors as apolloExecutors, proxy as apolloProxy } from "./apollo/executors.ts";
import {
  credentialValidators as clinicalkeyValidators,
  executors as clinicalkeyExecutors,
} from "./clinicalkey/executors.ts";
import { executors as deepgramExecutors } from "./deepgram/executors.ts";
import { credentialValidators as dovetailValidators } from "./dovetail/executors.ts";
import { executors as figmaExecutors } from "./figma/executors.ts";
import { executors as helpdeskExecutors } from "./helpdesk/executors.ts";
import { executors as linkedinExecutors, proxy as linkedinProxy } from "./linkedin/executors.ts";
import { executors as linkfoxAiExecutors } from "./linkfox_ai/executors.ts";
import { executors as mondayExecutors } from "./monday/executors.ts";
import { executors as onomeoExecutors } from "./onomeo/executors.ts";
import { ProviderRequestError, toProviderExecutionError } from "./provider-runtime.ts";
import { executors as publoraExecutors, proxy as publoraProxy } from "./publora/executors.ts";
import { proxy as rendiProxy } from "./rendi/executors.ts";
import {
  credentialValidators as roxyapiValidators,
  executors as roxyapiExecutors,
  proxy as roxyapiProxy,
} from "./roxyapi/executors.ts";
import {
  proxy as salesforgeProxy,
  executors as salesforgeExecutors,
  credentialValidators as salesforgeValidators,
} from "./salesforge/executors.ts";
import { executors as sellerspriteExecutors } from "./sellersprite/executors.ts";
import {
  executors as straitlyExecutors,
  proxy as straitlyProxy,
  credentialValidators as straitlyValidators,
} from "./straitly/executors.ts";
import { executors as teableExecutors } from "./teable/executors.ts";
import { assertTikHubEndpointEligible } from "./tikhub/endpoint-policy.ts";
import {
  executors as vpndetectionExecutors,
  proxy as vpndetectionProxy,
  credentialValidators as vpndetectionValidators,
} from "./vpndetection/executors.ts";
import { proxy as walmartMarketplaceProxy } from "./walmart_marketplace/executors.ts";
import { executors as worldrouterExecutors } from "./worldrouter/executors.ts";
import { proxy as youzanProxy } from "./youzan/executors.ts";
import { executors as zoomExecutors } from "./zoom/executors.ts";

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface AuthFailureCase {
  service: string;
  executors: ProviderExecutors;
  actionId: `${string}.${string}`;
  credential: ResolvedCredential;
}

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "test-key",
  values: { accountId: "account-1", requestorId: "requestor-1", customerId: "customer-1" },
  profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

const oauthCredential: ResolvedCredential = {
  authType: "oauth2",
  accessToken: "expired-access-token",
  tokenType: "Bearer",
  profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

/** Named apart from the table so the 403 case cannot drift onto another provider. */
const clinicalkeyCase: AuthFailureCase = {
  service: "clinicalkey",
  executors: clinicalkeyExecutors,
  actionId: "clinicalkey.get_service_status",
  credential: apiKeyCredential,
};

const authFailureCases: AuthFailureCase[] = [
  clinicalkeyCase,
  {
    service: "deepgram",
    executors: deepgramExecutors,
    actionId: "deepgram.list_projects",
    credential: apiKeyCredential,
  },
  {
    service: "helpdesk",
    executors: helpdeskExecutors,
    actionId: "helpdesk.list_tickets",
    credential: apiKeyCredential,
  },
  {
    service: "sellersprite",
    executors: sellerspriteExecutors,
    actionId: "sellersprite.get_api_usage",
    credential: apiKeyCredential,
  },
  {
    service: "teable",
    executors: teableExecutors,
    actionId: "teable.list_spaces",
    credential: apiKeyCredential,
  },
];

interface ValidatePhaseCase {
  service: string;
  validators: CredentialValidators;
  input: { apiKey: string; values: Record<string, string> };
}

/**
 * The same mappers the execute-phase sweep edited also serve the connect form,
 * where an upstream 401 means the key the user just typed is wrong. That arm
 * must stay on `invalid_input` / HTTP 400 so the form marks the field instead of
 * prompting for a reconnect that would loop back to the same form. Covers both
 * shapes the sweep touched: a `phase === "validate"` guard clause (clinicalkey)
 * and a ternary status (dovetail).
 */
const validatePhaseCases: ValidatePhaseCase[] = [
  {
    service: "clinicalkey",
    validators: clinicalkeyValidators,
    input: {
      apiKey: "test-key",
      values: { accountId: "account-1", requestorId: "requestor-1", customerId: "customer-1" },
    },
  },
  { service: "dovetail", validators: dovetailValidators, input: { apiKey: "test-key", values: {} } },
];

interface ProxyAuthFailureCase {
  service: string;
  proxy: ProviderProxyExecutor;
  credential: ResolvedCredential;
}

/**
 * `/v1/proxy` reaches a provider's own error mapper only where the provider
 * issues a request of its own before the proxied one, so the sweep moves the
 * proxy route for exactly these two: youzan resolves an access token in its
 * hand-written proxy body, and walmart_marketplace exchanges one in a
 * `defineProviderProxy` `customizeRequest` hook, which runs inside the same
 * `try` as the proxied request. Both answered `invalid_input` before the sweep.
 * Every other proxy builds its error from the upstream response instead, which
 * already carried the status. The proxy route answers `authorization_failed`
 * with HTTP 403, pinned by the cross-route table in
 * `src/server/proxy/proxy-runner.test.ts`.
 */
const proxyAuthFailureCases: ProxyAuthFailureCase[] = [
  {
    service: "walmart_marketplace",
    proxy: walmartMarketplaceProxy,
    credential: {
      authType: "custom_credential",
      values: { clientId: "client-1", clientSecret: "secret-1" },
      profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
      metadata: {},
    },
  },
  {
    service: "youzan",
    proxy: youzanProxy,
    credential: {
      authType: "custom_credential",
      values: { clientId: "client-1", clientSecret: "secret-1", grantId: "12345" },
      profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
      metadata: {},
    },
  },
];

function contextFor(credential: ResolvedCredential): ExecutionContext {
  return { getCredential: async () => credential };
}

function unauthorizedUpstream(status: number): typeof fetch {
  return async () => {
    return new Response(JSON.stringify({ message: "The access token is expired." }), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

function stubUnauthorizedUpstream(status: number): void {
  vi.stubGlobal("fetch", unauthorizedUpstream(status));
}

async function runExpiredCredential(testCase: AuthFailureCase, status: number): Promise<ExecutionResult> {
  stubUnauthorizedUpstream(status);
  const executor = testCase.executors[testCase.actionId];
  if (!executor) {
    throw new Error(`missing executor for ${testCase.actionId}`);
  }
  return executor({}, contextFor(testCase.credential));
}

function httpStatusOf(result: ExecutionResult): number {
  return serializeRuntimeActionResult({
    actionId: "example.action",
    executionId: "execution-1",
    auditPersisted: false,
    result,
  }).status;
}

describe.each(authFailureCases)("$service execute-phase credential failures", (testCase) => {
  it("reports an upstream 401 as authorization_failed with HTTP 403", async () => {
    const result = await runExpiredCredential(testCase, 401);

    expect(result).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
    expect(httpStatusOf(result)).toBe(403);
  });
});

describe("monday execute-phase credential failures", () => {
  it.each([401, 403])("preserves an ambiguous HTTP %i as a provider error", async (status) => {
    stubUnauthorizedUpstream(status);
    expect(await mondayExecutors["monday.list_boards"]!({}, contextFor(apiKeyCredential))).toMatchObject({
      ok: false,
      error: { code: "provider_error", details: { status } },
    });
  });
  it("requires reauthorization for OAUTH21_TOKEN_REQUIRED", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { errors: [{ message: "Upgrade", extensions: { code: "OAUTH21_TOKEN_REQUIRED" } }] },
        { status: 401 },
      ),
    );
    expect(await mondayExecutors["monday.list_boards"]!({}, contextFor(apiKeyCredential))).toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
  });
});

describe("clinicalkey execute-phase credential failures", () => {
  it("reports an upstream 403 as authorization_failed with HTTP 403", async () => {
    const result = await runExpiredCredential(clinicalkeyCase, 403);

    expect(result).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
    expect(httpStatusOf(result)).toBe(403);
  });
});

describe.each(validatePhaseCases)("$service validate-phase credential failures", (testCase) => {
  it("keeps an upstream 401 on invalid_input with HTTP 400", async () => {
    const validateApiKey = testCase.validators.apiKey;
    if (!validateApiKey) {
      throw new Error(`missing apiKey validator for ${testCase.service}`);
    }

    let raised: unknown;
    try {
      await validateApiKey(testCase.input, { fetcher: unauthorizedUpstream(401) });
    } catch (error) {
      raised = error;
    }

    expect(raised).toBeInstanceOf(ProviderRequestError);
    expect((raised as ProviderRequestError).status).toBe(400);
    const result = toProviderExecutionError(raised, `${testCase.service} credential validation failed`);
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(httpStatusOf(result)).toBe(400);
  });
});

describe.each(proxyAuthFailureCases)("$service proxy-route credential failures", (testCase) => {
  it("reports an upstream 401 as authorization_failed", async () => {
    stubUnauthorizedUpstream(401);

    const result = await testCase.proxy({ endpoint: "/items", method: "GET" }, contextFor(testCase.credential));

    expect(result).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
  });
});

describe("provider response mappers across action and proxy routes", () => {
  it("keeps RoxyAPI error-body timeouts on 504 across action, validation and proxy routes", async () => {
    vi.useFakeTimers();
    let bodyCount = 0;
    let resolveBodiesStarted: (() => void) | undefined;
    const bodiesStarted = new Promise<void>((resolve) => {
      resolveBodiesStarted = resolve;
    });
    const fetcher: typeof fetch = async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
            bodyCount += 1;
            if (bodyCount === 3) resolveBodiesStarted?.();
          },
        }),
        { status: 403 },
      );
    vi.stubGlobal("fetch", fetcher);
    const context = contextFor(apiKeyCredential);
    const pending = Promise.allSettled([
      roxyapiExecutors["roxyapi.get_usage"]!({}, context),
      roxyapiProxy({ endpoint: "/usage", method: "GET" }, context),
      roxyapiValidators.apiKey!({ apiKey: "sk_test", values: {} }, { fetcher }),
    ]);
    await bodiesStarted;
    await vi.advanceTimersByTimeAsync(30_000);
    const results = await pending;

    for (const result of results.slice(0, 2)) {
      expect(result).toMatchObject({
        status: "fulfilled",
        value: { ok: false, error: { code: "provider_error", details: { status: 504 } } },
      });
    }
    expect(results[2]).toMatchObject({ status: "rejected", reason: { status: 504 } });
  });

  it.each([
    [401, "subscription_inactive", "provider_error"],
    [401, "subscription_not_found", "provider_error"],
    [401, "unauthorized", "provider_error"],
    [403, "origin_not_allowed", "provider_error"],
    [403, "forbidden", "provider_error"],
    [401, "invalid_api_key", "authorization_failed"],
    [401, "api_key_revoked", "authorization_failed"],
    [400, "validation_error", "invalid_input"],
    [429, "rate_limit_per_minute", "rate_limited"],
  ])("keeps RoxyAPI %s/%s consistent across routes", async (status, upstreamCode, expectedCode) => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ code: upstreamCode, error: "Upstream request denied." }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    const context = contextFor(apiKeyCredential);
    const action = await roxyapiExecutors["roxyapi.get_usage"]!({}, context);
    const proxy = await roxyapiProxy({ endpoint: "/usage", method: "GET" }, context);
    const expected = {
      ok: false,
      error: {
        code: expectedCode,
        message: `${upstreamCode}: Upstream request denied.`,
        details: { status, details: { upstreamCode } },
      },
    };

    expect(action).toMatchObject(expected);
    expect(proxy).toMatchObject(expected);
  });

  it.each(["invalid_api_key", "api_key_revoked"])(
    "keeps RoxyAPI %s on a connection field error during validation",
    async (upstreamCode) => {
      const fetcher: typeof fetch = async () =>
        new Response(JSON.stringify({ code: upstreamCode, error: "Key rejected." }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });

      await expect(roxyapiValidators.apiKey!({ apiKey: "sk_test", values: {} }, { fetcher })).rejects.toMatchObject({
        status: 400,
        code: "invalid_input",
        message: `${upstreamCode}: Key rejected.`,
      });
    },
  );

  it.each(["", "<html>Access denied</html>", "x".repeat(65 * 1024)])(
    "keeps unreadable RoxyAPI denials on provider_error without a credential signal",
    async (body) => {
      vi.stubGlobal("fetch", async () => new Response(body, { status: 403 }));
      const result = await roxyapiProxy({ endpoint: "/usage", method: "GET" }, contextFor(apiKeyCredential));

      expect(result).toMatchObject({
        ok: false,
        error: { code: "provider_error", message: "RoxyAPI request failed with status 403", details: { status: 403 } },
      });
    },
  );
});

describe("provider-local endpoint denials", () => {
  it("reports an endpoint the provider will not serve as invalid_input with HTTP 400", () => {
    let raised: unknown;
    try {
      assertTikHubEndpointEligible("GET", "/api/v1/tikhub/user/get_user_info");
    } catch (error) {
      raised = error;
    }

    const result = toProviderExecutionError(raised, "TikHub request failed");
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(httpStatusOf(result)).toBe(400);
  });
});

it.each([401, 403])("preserves ambiguous Zoom HTTP %s errors without requesting reauthorization", async (status) => {
  const result = await runExpiredCredential(
    { service: "zoom", executors: zoomExecutors, actionId: "zoom.list_meetings", credential: oauthCredential },
    status,
  );
  expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
});

it.each([401, 403])("preserves ambiguous Figma HTTP %s errors without requesting reauthorization", async (status) => {
  const result = await runExpiredCredential(
    { service: "figma", executors: figmaExecutors, actionId: "figma.get_current_user", credential: oauthCredential },
    status,
  );
  expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
});

it.each([
  [401, { detail: "Invalid authorization key" }, "authorization_failed"],
  [401, { detail: "Plan unavailable" }, "provider_error"],
  [403, { detail: "Invalid authorization key" }, "provider_error"],
])("Rendi proxy maps only its documented invalid-key response: %i %j", async (status, payload, code) => {
  vi.stubGlobal("fetch", async () => Response.json(payload, { status: Number(status) }));
  const context: ExecutionContext = { getCredential: async () => apiKeyCredential };

  expect(await rendiProxy({ endpoint: "/v1/commands", method: "GET" }, context)).toMatchObject({
    ok: false,
    error: { code },
  });
});

it.each([
  [400, "invalid_input"],
  [403, "provider_error"],
])("onomeo distinguishes invalid input from ambiguous authorization failures (HTTP %i)", async (status, code) => {
  const result = await runExpiredCredential(
    { service: "onomeo", executors: onomeoExecutors, actionId: "onomeo.list_models", credential: apiKeyCredential },
    Number(status),
  );
  expect(result).toMatchObject({ ok: false, error: { code } });
});

it.each([
  [401, "Invalid API key", "authorization_failed"],
  [401, "Invalid API key owner", "provider_error"],
  [401, "Unclassified failure", "provider_error"],
  [403, "Monthly post limit reached", "provider_error"],
  [429, "Too many requests", "rate_limited"],
  [404, "Post group not found", "invalid_input"],
  [409, "Conflict", "invalid_input"],
  [422, "Invalid request", "invalid_input"],
])("Publora action and proxy preserve the credential-recovery boundary for HTTP %i %s", async (status, error, code) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error }, { status: Number(status) })),
  );
  const context: ExecutionContext = { getCredential: async () => apiKeyCredential };
  await expect(publoraExecutors["publora.list_connections"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code },
  });
  await expect(publoraProxy({ method: "GET", endpoint: "/platform-connections" }, context)).resolves.toMatchObject({
    ok: false,
    error: { code },
  });
});

it.each([401, 403])("Salesforge proxy keeps ambiguous HTTP %i failures out of credential recovery", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ message: "Access denied" }, { status })),
  );
  await expect(
    salesforgeProxy({ method: "GET", endpoint: "/me" }, { getCredential: async () => apiKeyCredential }),
  ).resolves.toMatchObject({ ok: false, error: { code: "provider_error", message: "Access denied" } });
});

it("Salesforge actions, validation and proxy retain upstream text errors", async () => {
  const fetcher = vi.fn(async () => new Response("Workspace access suspended", { status: 403 }));
  vi.stubGlobal("fetch", fetcher);
  const context: ExecutionContext = { getCredential: async () => apiKeyCredential };
  const failure = { ok: false, error: { code: "provider_error", message: "Workspace access suspended" } };
  await expect(salesforgeExecutors["salesforge.get_current_user"]!({}, context)).resolves.toMatchObject(failure);
  await expect(salesforgeProxy({ method: "GET", endpoint: "/me" }, context)).resolves.toMatchObject(failure);
  await expect(salesforgeValidators.apiKey!({ apiKey: "key", values: {} }, { fetcher })).rejects.toMatchObject({
    status: 403,
    message: "Workspace access suspended",
    code: "provider_error",
  });
});

it.each([401, 403])("WorldRouter keeps ambiguous HTTP %i failures out of credential recovery", async (status) => {
  const result = await runExpiredCredential(
    {
      service: "worldrouter",
      executors: worldrouterExecutors,
      actionId: "worldrouter.list_models",
      credential: apiKeyCredential,
    },
    status,
  );
  expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
});

it.each([
  [400, { msg: "Invalid request" }, "invalid_input"],
  [404, {}, "invalid_input"],
  [409, {}, "invalid_input"],
  [422, {}, "invalid_input"],
  [500, {}, "provider_error"],
  [200, { code: 99999 }, "provider_error"],
  [401, {}, "provider_error"],
  [403, { msgKey: "PLAN_LIMIT" }, "provider_error"],
  [200, { code: 30009, msgKey: "ERR_AUTHENTICATION_FAIL" }, "authorization_failed"],
])("LinkFox uses business evidence for credential recovery (HTTP %i)", async (status, payload, code) => {
  vi.stubGlobal("fetch", async () => Response.json(payload, { status: Number(status) }));
  expect(
    await linkfoxAiExecutors["linkfox_ai.get_plan_info"]!({}, { getCredential: async () => apiKeyCredential }),
  ).toMatchObject({ ok: false, error: { code } });
});

for (const entry of [
  {
    service: "straitly",
    executor: straitlyExecutors["straitly.list_models"]!,
    proxy: straitlyProxy,
    validators: straitlyValidators,
    input: {},
    endpoint: "/models",
  },
  {
    service: "vpndetection",
    executor: vpndetectionExecutors["vpndetection.lookup_ip"]!,
    proxy: vpndetectionProxy,
    validators: vpndetectionValidators,
    input: { ip: "8.8.8.8" },
    endpoint: "/8.8.8.8",
  },
]) {
  it.each([401, 403])(
    `${entry.service} preserves ambiguous HTTP %i in actions, proxy and validation`,
    async (status) => {
      setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
      vi.stubGlobal("fetch", async () => Response.json({ error: "Upstream denied" }, { status }));
      const context = { getCredential: async () => apiKeyCredential };
      await expect(entry.executor(entry.input, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "provider_error", details: { status } },
      });
      await expect(entry.proxy({ endpoint: entry.endpoint, method: "GET" }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "provider_error", details: { status } },
      });
      await expect(entry.validators.apiKey!({ apiKey: "key", values: {} }, { fetcher: fetch })).rejects.toMatchObject({
        status,
        code: "provider_error",
      });
    },
  );
  it(`${entry.service} maps documented invalid keys at each runtime boundary`, async () => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: entry.service === "straitly" ? { message: "Invalid key" } : "invalid API key" },
        { status: 401, headers: { "X-Straitly-Error-Code": "invalid_api_key" } },
      ),
    );
    const context = { getCredential: async () => apiKeyCredential };
    await expect(entry.executor(entry.input, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
    await expect(entry.proxy({ endpoint: entry.endpoint, method: "GET" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
    await expect(entry.validators.apiKey!({ apiKey: "key", values: {} }, { fetcher: fetch })).rejects.toMatchObject({
      status: 400,
      code: "invalid_input",
    });
  });
}

it.each([
  [429, "budget_exhausted", "insufficient_credit"],
  [402, "quota_exceeded", "insufficient_credit"],
  [402, "insufficient_credits", "insufficient_credit"],
  [429, "concurrency_limit_exceeded", "rate_limited"],
])("Straitly distinguishes budget exhaustion from retryable limits (HTTP %i, %s)", async (status, reason, code) => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { error: { message: "Denied", code: status } },
      { status: Number(status), headers: { "X-Straitly-Error-Code": String(reason) } },
    ),
  );
  const context = { getCredential: async () => apiKeyCredential };
  await expect(straitlyExecutors["straitly.list_models"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code },
  });
  await expect(straitlyProxy({ endpoint: "/models", method: "GET" }, context)).resolves.toMatchObject({
    ok: false,
    error: { code },
  });
});

for (const entry of [
  {
    service: "apollo",
    executor: apolloExecutors["apollo.search_sequences"]!,
    proxy: apolloProxy,
    credential: apiKeyCredential,
    endpoint: "/api/v1/emailer_campaigns/search",
  },
  {
    service: "linkedin",
    executor: linkedinExecutors["linkedin.create_image_post"]!,
    proxy: linkedinProxy,
    credential: oauthCredential,
    endpoint: "/rest/posts",
  },
]) {
  it.each([401, 403])(
    `${entry.service} preserves ambiguous authorization errors in actions and proxies (HTTP %i)`,
    async (status) => {
      setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ message: "Resource access denied" }, { status })),
      );
      const context = contextFor(entry.credential);
      const result = await entry.executor(
        { authorUrn: "urn:li:person:member", imageUrn: "urn:li:image:photo", commentary: "Hello" },
        context,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "provider_error", details: { status } } });
      expect(httpStatusOf(result)).toBe(500);
      await expect(entry.proxy({ endpoint: entry.endpoint, method: "POST" }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "provider_error", details: { status } },
      });
    },
  );
}
