import type { ExecutionContext, ExecutionResult } from "../../core/types.ts";

import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { ProviderRequestError, providerFetch } from "../provider-runtime.ts";
import { axiomOperations } from "./actions.ts";
import { provider } from "./definition.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

interface SentRequest {
  method: string;
  url: string;
  headers: Headers;
  body?: string;
}

/** What one action must send to Axiom, and what it must return for the answer. */
interface ActionCase {
  input: Record<string, unknown>;
  /** Method and URL. The host is api.axiom.co when the URL starts with a slash. */
  sends: string;
  /** Media type that the action asks for. It is application/json when absent. */
  accept?: string;
  body?: unknown;
  /** A string is sent as it is, and every other value as JSON. */
  answer?: unknown;
  returns: Record<string, unknown>;
}

const usEdge = "https://us-east-1.aws.edge.axiom.co";
const euEdge = "https://eu-central-1.aws.edge.axiom.co";
const lookupUrl = "https://api.axiom.co/v2/datasets?exclude=labels";
const apiToken = "xaat-test";
const personalToken = { apiKey: "xapt-test", orgId: "my-org-a1b2" };

/** The datasets of the fake organization. Only `web-logs` and `host-metrics` are in the EU. */
const datasets: readonly Record<string, string>[] = [
  { id: "audit", name: "audit", edgeDeploymentUrl: usEdge },
  { id: "logs", name: "logs", edgeDeploymentUrl: usEdge },
  { id: "web-logs", name: "web-logs", edgeDeploymentUrl: euEdge },
  { id: "host-metrics", name: "host-metrics", edgeDeploymentUrl: euEdge },
];

/** The requests in the order in which they arrived, with the lookup of the region kept apart. */
let requests: SentRequest[];
let lookups: SentRequest[];
let answer: () => Response;
let answerLookup: () => Response;

beforeEach(() => {
  requests = [];
  lookups = [];
  answer = () => Response.json({});
  answerLookup = () => Response.json(datasets);
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
    const request: SentRequest = {
      method: init.method ?? "GET",
      url: String(url),
      headers: new Headers(init.headers),
      body: init.body as string | undefined,
    };
    const isLookup = request.url === lookupUrl;
    (isLookup ? lookups : requests).push(request);
    return isLookup ? answerLookup() : answer();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("region of a query", () => {
  const edgeOf = async (apl: string) => {
    expect(await run("run_apl_query", { apl })).toMatchObject({ ok: true });
    return new URL(requests.at(-1)!.url).origin;
  };

  it.each([
    ["the dataset", "['web-logs'] | count", euEdge],
    ["a dataset without quotes on its own line", "let limit = 5;\nlogs\n| take limit", usEdge],
    ["the dataset that comes first", "['web-logs'] | join (['audit']) on id", euEdge],
    ["the whole name of the dataset", "['web-logs'] | where kind == 'logs'", euEdge],
    ["a dataset after a comment", "// was ['web-logs']\nlogs | count", usEdge],
    ["a dataset after a text", "let host = \"web-logs // ['web-logs']\"; logs | where h == host", usEdge],
    ["a dataset before a quoted field", "logs | where ['web-logs'] == 1", usEdge],
    ["a dataset in a variable with the name of another one", 'let logs = ["web-logs"] | limit 9; logs | count', euEdge],
  ])("comes from %s", async (_source, apl, edge) => {
    expect(await edgeOf(apl)).toBe(edge);
    expect(lookups).toHaveLength(1);
  });

  it.each([
    [
      "a dataset parameter",
      "set legacy_prom_rate;\nparam $path: Regex;\nparam $logs: // not events; audit\n  Dataset;\n($logs:cpu | where path == $path, $logs:mem) | compute load using /",
    ],
    ["a dataset parameter with a name outside of ASCII", "param $métriques: Dataset;\n$métriques:cpu"],
    [
      "a dataset after a comment and a text",
      '// param $logs: Dataset\nset custom_unit = "a // b; audit"; `host-metrics`:cpu | where note == ";"',
    ],
  ])("comes from %s in a metrics query", async (_source, mpl) => {
    const params = { param__path: "#/audit/", param__logs: "`host-metrics`", param__métriques: "`host-metrics`" };
    const mplRequest = { mpl, params, startTime: "now-1h", endTime: "now" };
    const queries = [{ queryId: "a", mplRequest }];

    expect(await run("run_mpl_query", mplRequest)).toMatchObject({ ok: true });
    expect(await run("run_query_batch", { queries })).toMatchObject({ ok: true });

    expect(requests.map(({ url }) => new URL(url).origin)).toEqual([euEdge, euEdge]);
    expect(requests.map(({ body }) => JSON.parse(body!))).toEqual([mplRequest, queries]);
  });

  it("is the region of the organization's own datasets when the query names none", async () => {
    answerLookup = () => Response.json([{ ...datasets[0], sharedByOrg: "another-org" }, datasets[2]]);

    expect(await edgeOf("print now()")).toBe(euEdge);
  });

  it.each([
    ["datasets in several regions", datasets],
    ["only a shared dataset", [{ ...datasets[0], sharedByOrg: "another-org" }]],
    ["no dataset", []],
    ["null", null],
  ])("is not guessed for a wildcard when Axiom lists %s", async (_listed, body) => {
    answerLookup = () => Response.json(body);

    expect(await run("run_apl_query", { apl: "union logs* | count" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: expect.stringContaining("enter the edge deployment") },
    });
    expect(requests).toEqual([]);
  });

  it("is the default region when Axiom lists the dataset without one", async () => {
    answerLookup = () => Response.json([{ name: "logs" }]);

    expect(await edgeOf("logs | count")).toBe(usEdge);
  });

  it("is read from a domain without a scheme", async () => {
    answerLookup = () => Response.json([{ name: "logs", edgeDeploymentUrl: "eu-central-1.aws.edge.axiom.co" }]);

    expect(await edgeOf("logs | count")).toBe(euEdge);
  });

  it("does not send the token to a host that is not an edge deployment", async () => {
    answerLookup = () => Response.json([{ name: "logs", edgeDeploymentUrl: "https://collector.axiom.co" }]);

    expect(await run("run_apl_query", { apl: "logs | count" })).toMatchObject({
      ok: false,
      error: { code: "provider_error", details: { status: 502 } },
    });
    expect(requests).toEqual([]);
  });

  it.each([
    [500, "provider_error", "try again"],
    [403, "authorization_failed", "Enter the edge deployment in the Axiom connection"],
  ])("does not send the query when the lookup fails with HTTP %i", async (status, code, message) => {
    answerLookup = () => Response.json({ code: status, message: "try again" }, { status });

    expect(await run("run_apl_query", { apl: "logs | count" })).toMatchObject({
      ok: false,
      error: { code, message: expect.stringContaining(message) },
    });
    expect(requests).toEqual([]);
  });

  it("is not looked up when the connection names an edge deployment", async () => {
    const values = { apiKey: apiToken, edgeDomain: "eu-central-1.aws.edge.axiom.co" };

    expect(await run("run_apl_query", { apl: "logs | count" }, values)).toMatchObject({ ok: true });

    expect(requests.map(({ url }) => new URL(url).origin)).toEqual([euEdge]);
    expect(lookups).toEqual([]);
  });

  it("is not looked up for an answer that is the same everywhere", async () => {
    await run("get_mpl_reference");

    expect(requests.map(({ url }) => new URL(url).origin)).toEqual([usEdge]);
    expect(lookups).toEqual([]);
  });
});

describe("requests", () => {
  const start = "2026-12-01T00:00:00Z";
  const end = "2026-12-02T00:00:00Z";
  const timeRange = "start=2026-12-01T00%3A00%3A00Z&end=2026-12-02T00%3A00%3A00Z";
  const dataset = { id: "logs", name: "logs", kind: "axiom:events:v1", mapFields: null };
  const field = { name: "geo.city", type: "string", unit: "", description: "City", hidden: false };
  const queryAnswer = { format: "tabular", status: { rowsMatched: 1 }, tables: [], datasetNames: ["web-logs"] };
  const query = {
    apl: "['web-logs'] | where status == code",
    startTime: "now-1h",
    variables: { code: { value: 500 } },
  };
  const batch = [
    { queryId: "a", mplRequest: { mpl: "`host-metrics`:cpu", startTime: start, endTime: end } },
    { queryId: "b", aplRequest: { apl: "['web-logs'] | count" } },
  ];
  const savedQuery = { id: "q/1", name: "Errors", kind: "apl", who: "user-1", query: { apl: "logs" }, metadata: {} };

  it.each<[string, ActionCase]>([
    [
      "run_apl_query",
      {
        input: { ...query, nocache: true },
        sends: `POST ${euEdge}/v1/query/_apl?format=tabular&nocache=true`,
        body: query,
        answer: queryAnswer,
        returns: { result: queryAnswer, datasetNames: ["web-logs"], format: "tabular", status: queryAnswer.status },
      },
    ],
    [
      "run_query_batch",
      {
        input: { queries: batch, maxConcurrency: 2 },
        sends: `POST ${euEdge}/v1/query/batch?maxConcurrency=2`,
        accept: "text/event-stream",
        body: batch,
        answer:
          ': keep-alive\n\nevent: result\nid: a\nkind: apl\ndata: {"format":"tabular",\ndata: "text":"one\u2028two: three"}\n\nevent:error\r\nid:b\r\nstatus:429\r\n\r\ndata: end of results\n\n',
        returns: {
          events: [
            { event: "result", id: "a", kind: "apl", data: { format: "tabular", text: "one\u2028two: three" } },
            { event: "error", id: "b", status: "429" },
            { data: "end of results" },
          ],
        },
      },
    ],
    [
      "get_mpl_reference",
      {
        input: {},
        sends: `OPTIONS ${usEdge}/v1/query/_mpl`,
        accept: "text/markdown",
        answer: "# MPL\n",
        returns: { reference: "# MPL\n" },
      },
    ],
    [
      "find_metrics",
      {
        input: { "dataset_id": "host-metrics", "value": "api", start, end, "search-ingest": true },
        sends: `POST ${euEdge}/v1/query/metrics/info/datasets/host-metrics/metrics?${timeRange}&search-ingest=true`,
        body: { value: "api" },
        answer: { cpu: ["service.name"] },
        returns: { metrics: { cpu: ["service.name"] } },
      },
    ],
    [
      "ingest_events",
      {
        input: { "dataset_id": "web-logs", "events": [{ at: "2026-12-01 00:00:00" }], "timestamp-field": "at" },
        sends: `POST ${euEdge}/v1/ingest/web-logs?timestamp-field=at`,
        body: [{ at: "2026-12-01 00:00:00" }],
        answer: { ingested: 1, failed: 0, failures: [], processedBytes: 9 },
        returns: { result: { ingested: 1, failed: 0, failures: [], processedBytes: 9 } },
      },
    ],
    [
      "get_dataset",
      {
        input: { dataset_id: "logs/a b" },
        sends: "GET /v2/datasets/logs%2Fa%20b",
        answer: dataset,
        returns: { dataset },
      },
    ],
    [
      "create_dataset",
      {
        input: { name: "logs", retentionDays: 30, referrer: "docs" },
        sends: "POST /v2/datasets?referrer=docs",
        body: { name: "logs", retentionDays: 30 },
        answer: dataset,
        returns: { dataset },
      },
    ],
    [
      "delete_dataset",
      { input: { dataset_id: "logs" }, sends: "DELETE /v2/datasets/logs", returns: { deleted: true } },
    ],
    // A PUT replaces the resource, so it sends an object even when the caller leaves every setting out.
    [
      "update_dataset",
      {
        input: { dataset_id: "logs" },
        sends: "PUT /v2/datasets/logs",
        body: {},
        answer: dataset,
        returns: { dataset },
      },
    ],
    [
      "update_dataset_field",
      {
        input: { dataset_id: "logs", field_id: "geo.city", hidden: false },
        sends: "PUT /v2/datasets/logs/fields/geo.city",
        body: { name: "geo.city", type: "string", hidden: false },
        answer: field,
        returns: { field },
      },
    ],
    [
      "replace_map_fields",
      {
        input: { dataset_id: "logs", mapFields: [] },
        sends: "PUT /v2/datasets/logs/mapfields",
        body: [],
        answer: null,
        returns: { mapFields: [] },
      },
    ],
    [
      "list_monitors",
      {
        input: { label: ["prod", "team a,b"], labelMatch: "all", labelIds: ["lbl_1", "lbl_2"] },
        sends: "GET /v2/monitors?label=prod&label=team+a%2Cb&labelMatch=all&labelIds=lbl_1%2Clbl_2",
        answer: [],
        returns: { monitors: [] },
      },
    ],
    [
      "update_saved_query",
      {
        input: { saved_query_id: "q/1", name: "Errors", query: { apl: "logs" } },
        sends: "PUT /v2/apl-starred-queries/q%2F1",
        body: { kind: "apl", who: "me", metadata: {}, name: "Errors", query: { apl: "logs" } },
        answer: savedQuery,
        returns: { savedQuery },
      },
    ],
  ])("%s sends the documented request and returns the answer", async (name, testCase) => {
    const { input, sends, accept, body, answer: content, returns } = testCase;
    answer = () => (typeof content === "string" ? new Response(content) : Response.json(content ?? null));

    expect(await run(name, input)).toEqual({ ok: true, output: returns });

    const [method, url] = sends.split(" ") as [string, string];
    expect(requests).toMatchObject([{ method, url: new URL(url, "https://api.axiom.co").href }]);
    const [{ headers, body: sentBody }] = requests as [SentRequest];
    expect(sentBody && JSON.parse(sentBody)).toEqual(body);
    expect(headers.get("content-type")).toBe(body === undefined ? null : "application/json");
    expect(headers.get("accept")).toBe(accept ?? "application/json");
    expect(headers.get("authorization")).toBe(`Bearer ${apiToken}`);
    expect(new Validator(findAction(name).outputSchema, "2020-12").validate(returns).errors).toEqual([]);
  });

  it("requires every input that is part of a path", () => {
    const missing = axiomOperations.flatMap(({ name, path, inputSchema }) => {
      const required = (inputSchema.required ?? []) as string[];
      return Array.from(path.matchAll(/\{(\w+)\}/g), ([, input]) => input!)
        .filter((input) => !required.includes(input))
        .map((input) => `${name}.${input}`);
    });

    expect(missing).toEqual([]);
  });

  it("refuses to save the query that run_apl_query runs", async () => {
    expect(await run("run_apl_query", { apl: "logs | count", saveAsKind: "history" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect([...lookups, ...requests]).toEqual([]);
  });

  it.each([" ", ".."])("does not send %j as a dataset", async (dataset_id) => {
    expect(await run("delete_dataset", { dataset_id })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toEqual([]);
  });

  it("names the organization of a personal access token in every request", async () => {
    await run("run_apl_query", { apl: "logs | count" }, personalToken);

    expect([lookups.length, requests.length]).toEqual([1, 1]);
    for (const { headers } of [...lookups, ...requests]) {
      expect(headers.get("authorization")).toBe("Bearer xapt-test");
      expect(headers.get("x-axiom-org-id")).toBe("my-org-a1b2");
    }
  });

  it("does not name an organization for an API token", async () => {
    await run("run_apl_query", { apl: "logs | count" }, { apiKey: apiToken, orgId: "another-org" });

    expect([...lookups, ...requests].map(({ headers }) => headers.get("x-axiom-org-id"))).toEqual([null, null]);
  });
});

it("gives a query more time than other requests", async () => {
  const values = { apiKey: apiToken, edgeDomain: "eu-central-1.aws.edge.axiom.co" };
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    (_url: URL, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        setTimeout(() => resolve(Response.json([])), 60_000);
      }),
  );

  const results = Promise.all([run("run_apl_query", { apl: "logs" }, values), run("list_datasets", {}, values)]);
  await vi.advanceTimersByTimeAsync(60_000);

  expect(await results).toMatchObject([
    { ok: true },
    { ok: false, error: { code: "provider_error", message: "Axiom request timed out" } },
  ]);
});

describe("answers", () => {
  it.each(["", "null", "<html>Sign in</html>"])("reports an error when a dataset answers with %j", async (body) => {
    answer = () => new Response(body);

    expect(await run("get_dataset", { dataset_id: "logs" })).toMatchObject({
      ok: false,
      error: { code: "provider_error", details: { status: 502 } },
    });
  });

  it.each<[string, Response, Record<string, unknown>]>([
    [
      "a wrong query",
      Response.json({ message: "unexpected token", detail: { line: 1 } }, { status: 400 }),
      {
        code: "invalid_input",
        message: "unexpected token",
        details: { status: 400, details: { detail: { line: 1 } } },
      },
    ],
    [
      "a missing capability",
      Response.json({ message: "missing capability" }, { status: 403 }),
      { code: "authorization_failed", message: "missing capability", details: { status: 403 } },
    ],
    [
      "a used up query budget",
      Response.json({ message: "limit" }, { status: 429, headers: { "x-querylimit-retry-after": "60" } }),
      { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 60 } } },
    ],
    [
      "a request that comes too early",
      Response.json({ message: "later" }, { status: 429, headers: { "retry-after": "300" } }),
      { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 300 } } },
    ],
    [
      "a used up organization limit",
      Response.json({ message: "ingest limit reached" }, { status: 430 }),
      { code: "rate_limited", message: "ingest limit reached", details: { status: 429 } },
    ],
    [
      "an error in plain text",
      new Response("bad gateway", { status: 502 }),
      { code: "provider_error", message: "bad gateway" },
    ],
    [
      "an error without a reason",
      new Response("", { status: 500 }),
      { code: "provider_error", message: "Axiom request failed with HTTP 500" },
    ],
  ])("reports %s", async (_case, response, error) => {
    answer = () => response;

    expect(await run("run_apl_query", { apl: "logs | count" })).toMatchObject({ ok: false, error });
  });
});

describe("connection", () => {
  const validate = (values: Record<string, string>) =>
    credentialValidators.apiKey!({ apiKey: values.apiKey!, values }, { fetcher: providerFetch });

  it("shows the organization of a personal access token", async () => {
    expect(await validate(personalToken)).toMatchObject({
      profile: { accountId: "my-org-a1b2", displayName: "Axiom my-org-a1b2" },
      metadata: { datasetCount: datasets.length },
    });
  });

  it("accepts a valid API token that may not list datasets", async () => {
    answerLookup = () => Response.json({ message: "Forbidden" }, { status: 403 });

    expect(await validate({ apiKey: apiToken })).toMatchObject({
      profile: { displayName: "Axiom API Token" },
      metadata: { datasetCount: undefined },
    });
  });

  it.each<[string, Record<string, string>, number, number, string]>([
    ["an unknown API token", { apiKey: apiToken }, 401, 400, "why"],
    ["an unknown personal access token", personalToken, 401, 400, "why"],
    [
      "a personal access token without its organization",
      { apiKey: personalToken.apiKey },
      401,
      400,
      "why. A personal access token also needs the Organization ID.",
    ],
    ["a personal access token of another organization", personalToken, 403, 400, "why"],
    ["a token while Axiom is down", { apiKey: apiToken }, 503, 503, "why"],
    ["a token while Axiom limits requests", { apiKey: apiToken }, 429, 429, "why"],
  ])("does not accept %s", async (_case, values, status, reported, message) => {
    answerLookup = () => Response.json({ message: "why" }, { status });

    const error = await validate(values).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error).toMatchObject({ status: reported, message });
  });

  it.each(["example.com", "https://edge.axiom.co.example.com", "http://eu-central-1.aws.edge.axiom.co", "eu central"])(
    "sends the token nowhere when the edge deployment is %j",
    async (edgeDomain) => {
      await expect(async () => validate({ apiKey: apiToken, edgeDomain })).rejects.toMatchObject({ status: 400 });
      expect([...lookups, ...requests]).toEqual([]);
    },
  );
});

describe("proxy", () => {
  it.each([
    ["/v2/monitors", "https://api.axiom.co/v2/monitors"],
    [`${euEdge}/v1/query/_apl`, `${euEdge}/v1/query/_apl`],
  ])("sends %s with the credentials of the connection", async (endpoint, url) => {
    expect(await proxy({ endpoint, method: "GET" }, connection(personalToken))).toMatchObject({ ok: true });

    expect(requests.map((request) => request.url)).toEqual([url]);
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer xapt-test");
    expect(requests[0]!.headers.get("x-axiom-org-id")).toBe("my-org-a1b2");
  });

  it("does not name an organization for an API token", async () => {
    await proxy({ endpoint: "/v2/monitors", method: "GET" }, connection({ apiKey: apiToken, orgId: "another-org" }));

    expect(requests.map(({ headers }) => headers.get("x-axiom-org-id"))).toEqual([null]);
  });

  it("refuses another host", async () => {
    const endpoint = "https://us-west-2.aws.edge.axiom.co/v1/query/_apl";

    expect(await proxy({ endpoint, method: "GET" }, connection({ apiKey: apiToken }))).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(requests).toEqual([]);
  });

  it("reports the reason of an error like an action", async () => {
    answer = () => Response.json({ message: "monitor not found" }, { status: 404 });

    expect(await proxy({ endpoint: "/v2/monitors/x", method: "GET" }, connection({ apiKey: apiToken }))).toMatchObject({
      ok: false,
      error: { message: "monitor not found", details: { status: 404 } },
    });
  });
});

/** Run an action the way the runtime does, with the values that a stored connection holds. */
function run(
  name: string,
  input: Record<string, unknown> = {},
  values: Record<string, string> = { apiKey: apiToken },
): Promise<ExecutionResult> {
  return executeAction(findAction(name), executors[`axiom.${name}`], input, connection(values));
}

function findAction(name: string) {
  return provider.actions.find((action) => action.name === name)!;
}

function connection(values: Record<string, string>): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: values.apiKey!,
      values,
      profile: { accountId: "axiom", displayName: "Axiom", grantedScopes: [] },
      metadata: {},
    }),
  };
}
