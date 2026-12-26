import type { ExecutionContext, ExecutionResult } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { provider } from "./definition.ts";
import { executors, proxy } from "./executors.ts";

interface SentRequest {
  method: string;
  url: string;
  headers: Headers;
  body?: string;
}

const usEdge = "https://us-east-1.aws.edge.axiom.co";
const euEdge = "https://eu-central-1.aws.edge.axiom.co";
const lookupUrl = "https://api.axiom.co/v2/datasets?exclude=labels";
const apiToken = "xaat-test";

/** The datasets of the fake organization. Only `web-logs` is in the EU. */
const datasets: readonly Record<string, string>[] = [
  { id: "audit", name: "audit", edgeDeploymentUrl: usEdge },
  { id: "logs", name: "logs", edgeDeploymentUrl: usEdge },
  { id: "web-logs", name: "web-logs", edgeDeploymentUrl: euEdge },
];
const queryAnswer = {
  format: "tabular",
  status: { rowsMatched: 1, isPartial: false },
  tables: [{ name: "0", columns: [[1]] }],
  datasetNames: ["web-logs"],
};

/** The requests in the order in which they arrived, with the lookup of the region kept apart. */
let requests: SentRequest[];
let lookups: SentRequest[];
let answer: () => Response;
let answerLookup: () => Response;

beforeEach(() => {
  requests = [];
  lookups = [];
  answer = () => Response.json(queryAnswer);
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
    ["a quoted dataset after a comment", "// compare with audit\n['web-logs'] | count", euEdge],
    ["a quoted dataset after a variable", 'let logs = ["web-logs"] | limit 9; logs | count', euEdge],
  ])("comes from %s", async (_source, apl, edge) => {
    expect(await edgeOf(apl)).toBe(edge);
    expect(lookups).toHaveLength(1);
  });

  it("is the region of the organization's own datasets when the query names none", async () => {
    answerLookup = () => Response.json([{ ...datasets[0], sharedByOrg: "another-org" }, datasets[2]]);

    expect(await edgeOf("print now()")).toBe(euEdge);
  });

  it.each([[[]], [null], [[{ name: "logs" }]]])("is the default region when the dataset list is %j", async (body) => {
    answerLookup = () => Response.json(body);

    expect(await edgeOf("logs | count")).toBe(usEdge);
  });

  it("is read from a domain without a scheme", async () => {
    answerLookup = () => Response.json([{ name: "logs", edgeDeploymentUrl: "eu-central-1.aws.edge.axiom.co" }]);

    expect(await edgeOf("logs | count")).toBe(euEdge);
  });

  it.each(["https://collector.axiom.co", "https://edge.axiom.co.example.com", "http://eu-central-1.aws.edge.axiom.co"])(
    "does not send the token to %s",
    async (edgeDeploymentUrl) => {
      answerLookup = () => Response.json([{ name: "logs", edgeDeploymentUrl }]);

      expect(await run("run_apl_query", { apl: "logs | count" })).toMatchObject({
        ok: false,
        error: { code: "provider_error", details: { status: 502 } },
      });
      expect(requests).toEqual([]);
    },
  );

  it("does not send the query when the lookup fails", async () => {
    answerLookup = () => Response.json({ code: 500, message: "try again" }, { status: 500 });

    expect(await run("run_apl_query", { apl: "logs | count" })).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "try again" },
    });
    expect(requests).toEqual([]);
  });
});

it("sends the query to the endpoint of the edge deployment and returns the answer", async () => {
  const input = {
    apl: "['web-logs'] | where status == code",
    startTime: "now-1h",
    variables: { code: { value: 500 } },
  };

  expect(await run("run_apl_query", { ...input, nocache: true, saveAsKind: "true", dataset_name: "web-logs" })).toEqual(
    {
      ok: true,
      output: { result: queryAnswer, datasetNames: ["web-logs"], format: "tabular", status: queryAnswer.status },
    },
  );

  expect(requests).toMatchObject([
    {
      method: "POST",
      url: `${euEdge}/v1/query/_apl?format=tabular&nocache=true&saveAsKind=true&id=web-logs`,
    },
  ]);
  expect(JSON.parse(requests[0]!.body!)).toEqual(input);
  expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${apiToken}`);
});

describe("proxy", () => {
  it.each([
    ["/v2/monitors", "https://api.axiom.co/v2/monitors"],
    [`${euEdge}/v1/query/_apl`, `${euEdge}/v1/query/_apl`],
  ])("sends %s with the token of the connection", async (endpoint, url) => {
    expect(await proxy({ endpoint, method: "GET" }, connection())).toMatchObject({ ok: true });

    expect(requests.map((request) => request.url)).toEqual([url]);
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${apiToken}`);
  });

  it("refuses another host", async () => {
    const endpoint = "https://us-west-2.aws.edge.axiom.co/v1/query/_apl";

    expect(await proxy({ endpoint, method: "GET" }, connection())).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(requests).toEqual([]);
  });
});

/** Run an action the way the runtime does. */
function run(name: string, input: Record<string, unknown>): Promise<ExecutionResult> {
  const action = provider.actions.find((candidate) => candidate.name === name)!;
  return executeAction(action, executors[`axiom.${name}`], input, connection());
}

function connection(): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: apiToken,
      values: { apiKey: apiToken },
      profile: { accountId: "axiom", displayName: "Axiom", grantedScopes: [] },
      metadata: {},
    }),
  };
}
