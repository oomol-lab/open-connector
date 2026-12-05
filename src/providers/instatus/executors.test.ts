import { describe, expect, it } from "vitest";
import { instatusActionHandlers } from "./runtime.ts";

function createContext(body: unknown) {
  const requests: Array<{ url: string; method: string | undefined }> = [];
  return {
    requests,
    context: {
      apiKey: "instatus-key",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: url.toString(), method: init?.method });
        return Response.json(body);
      }) as typeof fetch,
    },
  };
}

describe("Instatus component requests", () => {
  it("lists components from the documented page path", async () => {
    const { requests, context } = createContext([{ id: "cmp_1", name: "API", status: "OPERATIONAL" }]);

    const result = await instatusActionHandlers.list_components({ pageId: "page_1" }, context);

    expect(requests[0]).toEqual({
      url: "https://api.instatus.com/v2/page_1/components",
      method: "GET",
    });
    expect(result).toMatchObject({ components: [{ id: "cmp_1", status: "OPERATIONAL" }] });
  });

  it("gets a component from the documented page path", async () => {
    const { requests, context } = createContext({ id: "cmp_1", name: "API", status: "OPERATIONAL" });

    const result = await instatusActionHandlers.get_component({ pageId: "page_1", componentId: "cmp_1" }, context);

    expect(requests[0]).toEqual({
      url: "https://api.instatus.com/v2/page_1/components/cmp_1",
      method: "GET",
    });
    expect(result).toMatchObject({ component: { id: "cmp_1", status: "OPERATIONAL" } });
  });

  it("updates a component at the documented page path", async () => {
    const { requests, context } = createContext({ id: "cmp_1", name: "API v2", status: "OPERATIONAL" });

    const result = await instatusActionHandlers.update_component(
      { pageId: "page_1", componentId: "cmp_1", name: "API v2" },
      context,
    );

    expect(requests[0]).toEqual({
      url: "https://api.instatus.com/v2/page_1/components/cmp_1",
      method: "PUT",
    });
    expect(result).toMatchObject({ component: { id: "cmp_1", name: "API v2" } });
  });
});
