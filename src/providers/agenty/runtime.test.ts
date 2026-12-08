import { describe, expect, it } from "vitest";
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
