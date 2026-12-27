import { describe, expect, it } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { agentyActionHandlers } from "./runtime.ts";

function createContext() {
  const requests: Array<{ url: string; method: string | undefined }> = [];
  return {
    requests,
    context: {
      apiKey: "agenty-key",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        const requested = url.toString();
        requests.push({ url: requested, method: init?.method });
        const { pathname } = new URL(requested);
        if (pathname !== "/v2/lists/42/rows/download") {
          return Response.json({ statusCode: 404, message: `Cannot GET ${pathname}` }, { status: 404 });
        }
        return new Response("id,company\n1,Agenty\n", {
          headers: { "content-type": "text/csv" },
        });
      }) as typeof fetch,
    },
  };
}

describe("Agenty list row downloads", () => {
  it("downloads the rows from the documented v2 path", async () => {
    const { requests, context } = createContext();

    const result = await agentyActionHandlers.download_list_rows({ list_id: "42" }, context);

    expect(result).toEqual({ content: "id,company\n1,Agenty\n" });
    expect(requests).toEqual([{ url: "https://api.agenty.com/v2/lists/42/rows/download", method: "GET" }]);
  });
});

describe("Agenty path segment encoding", () => {
  it("encodes agent_id, list_id, and row_id path segments across endpoints", async () => {
    const requestedUrls: string[] = [];
    const context = {
      apiKey: "agenty-key",
      fetcher: (async (url: string | URL | Request) => {
        requestedUrls.push(url.toString());
        return Response.json({ message: "ok", data: { id: "1", message: "ok" } });
      }) as typeof fetch,
    };

    const trickyId = "a/b?c#d";
    const encoded = encodeURIComponent(trickyId);

    await agentyActionHandlers.get_agent({ agent_id: trickyId }, context);
    await agentyActionHandlers.update_agent({ agent_id: trickyId, name: "x" }, context);
    await agentyActionHandlers.copy_agent({ agent_id: trickyId }, context);
    await agentyActionHandlers.delete_agent({ agent_id: trickyId }, context);
    await agentyActionHandlers.get_agent_inputs({ agent_id: trickyId }, context);
    await agentyActionHandlers.update_agent_inputs({ agent_id: trickyId, inputs: [] }, context);
    await agentyActionHandlers.get_list({ list_id: trickyId }, context);
    await agentyActionHandlers.add_list_rows({ list_id: trickyId, rows: [] }, context);
    await agentyActionHandlers.get_list_row({ list_id: trickyId, row_id: trickyId }, context);
    await agentyActionHandlers.delete_list_row({ list_id: trickyId, row_id: trickyId }, context);
    await agentyActionHandlers.delete_list_rows({ list_id: trickyId, row_id: ["r1"] }, context);
    await agentyActionHandlers.clear_list_rows({ list_id: trickyId }, context);
    await agentyActionHandlers.download_list_rows({ list_id: trickyId }, context);

    expect(requestedUrls).toEqual([
      `https://api.agenty.com/v2/agents/${encoded}`,
      `https://api.agenty.com/v2/agents/${encoded}`,
      `https://api.agenty.com/v2/agents/${encoded}/clone`,
      `https://api.agenty.com/v2/agents/${encoded}`,
      `https://api.agenty.com/v2/inputs/${encoded}`,
      `https://api.agenty.com/v2/inputs/${encoded}`,
      `https://api.agenty.com/v2/lists/${encoded}`,
      `https://api.agenty.com/v2/lists/${encoded}/rows`,
      `https://api.agenty.com/v2/lists/${encoded}/rows/${encoded}`,
      `https://api.agenty.com/v2/lists/${encoded}/rows/${encoded}`,
      `https://api.agenty.com/v2/lists/${encoded}/rows?id=r1`,
      `https://api.agenty.com/v1/lists/${encoded}/clear`,
      `https://api.agenty.com/v2/lists/${encoded}/rows/download`,
    ]);
  });

  it("rejects dot path segments with a 400 ProviderRequestError", async () => {
    const context = {
      apiKey: "agenty-key",
      fetcher: (async () => Response.json({})) as typeof fetch,
    };

    await expect(agentyActionHandlers.get_agent({ agent_id: ".." }, context)).rejects.toMatchObject({
      status: 400,
    });
    await expect(agentyActionHandlers.get_list_row({ list_id: "list-1", row_id: "." }, context)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("Agenty abort handling", () => {
  it("maps caller-aborted requests to 504 ProviderRequestError across request helpers", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("aborted by caller", "AbortError"));

    const abortingFetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      throw init?.signal?.reason ?? new DOMException("aborted", "AbortError");
    }) as typeof fetch;

    const context = {
      apiKey: "agenty-key",
      fetcher: abortingFetcher,
      signal: controller.signal,
    };

    await expect(agentyActionHandlers.get_agent({ agent_id: "1" }, context)).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderRequestError && err.status === 504,
    );
    await expect(agentyActionHandlers.download_list_rows({ list_id: "1" }, context)).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderRequestError && err.status === 504,
    );
    await expect(agentyActionHandlers.get_page_content({ url: "https://example.com" }, context)).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderRequestError && err.status === 504,
    );

    const downloadController = new AbortController();
    const downloadContext = {
      apiKey: "agenty-key",
      signal: downloadController.signal,
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        if (url.toString().includes("/export")) {
          downloadController.abort(new DOMException("aborted before download", "AbortError"));
          return Response.json({ downloadlink: "https://files.agenty.com/result.csv" });
        }
        throw init?.signal?.reason ?? new DOMException("aborted", "AbortError");
      }) as typeof fetch,
    };

    await expect(agentyActionHandlers.download_job_result({ job_id: 1 }, downloadContext)).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderRequestError && err.status === 504,
    );
  });
});
