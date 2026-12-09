import { describe, expect, it } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { jsonbinActionHandlers } from "./executors.ts";

const binId = "65f1c0de9d312b3f1f0e5b8a";

function context(onRequest: (url: string) => void = () => {}) {
  return {
    apiKey: "jsonbin-master-key",
    fetcher: async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      onRequest(request.url);
      expect(request.method).toBe("GET");
      expect(request.headers.get("x-master-key")).toBe("jsonbin-master-key");
      return Response.json({ record: { version: 3 }, metadata: { id: binId } });
    },
  };
}

describe("JSONBin read_bin version", () => {
  it("requests the version as the documented path segment", async () => {
    let requestedUrl = "";
    await jsonbinActionHandlers.read_bin(
      { binId, version: "3" },
      context((url) => {
        requestedUrl = url;
      }),
    );

    expect(requestedUrl).toBe(`https://api.jsonbin.io/v3/b/${binId}/3`);
  });

  it("keeps the latest alias in the version segment", async () => {
    let requestedUrl = "";
    await jsonbinActionHandlers.read_bin(
      { binId, version: "latest" },
      context((url) => {
        requestedUrl = url;
      }),
    );

    expect(requestedUrl).toBe(`https://api.jsonbin.io/v3/b/${binId}/latest`);
  });

  it("rejects a version that URL normalization would drop", async () => {
    for (const version of [".", ".."]) {
      let fetched = false;
      const attempt = jsonbinActionHandlers.read_bin(
        { binId, version },
        context(() => {
          fetched = true;
        }),
      );

      await expect(attempt).rejects.toThrow(ProviderRequestError);
      await expect(attempt).rejects.toThrow("Path segments cannot be . or ..");
      expect(fetched).toBe(false);
    }
  });
});
