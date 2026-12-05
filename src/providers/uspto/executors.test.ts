import { describe, expect, it } from "vitest";
import { usptoActionHandlers } from "./executors.ts";

function context(body: unknown) {
  return {
    apiKey: "uspto-key",
    fetcher: (async () => Response.json(body)) as typeof fetch,
  };
}

describe("USPTO TSDR case update", () => {
  it("reads the nested caseData dates documented by the TSDR API", async () => {
    const result = await usptoActionHandlers.get_trademark_case_last_update(
      { serialNumber: "78787878" },
      context({
        caseUpdateInfo: [
          {
            serialNumber: "78787878",
            caseData: {
              lastModifiedDate: "2026-01-02",
              caseStatusData: { lastModifiedDate: "2026-01-03" },
              caseProsecutionData: { lastModifiedDate: "2026-01-04" },
              caseDocsData: { lastModifiedDate: "2026-01-05" },
            },
          },
        ],
      }),
    );

    expect(result).toMatchObject({
      serialNumber: "78787878",
      lastModifiedDate: "2026-01-02",
      statusLastModifiedDate: "2026-01-03",
      prosecutionLastModifiedDate: "2026-01-04",
      documentsLastModifiedDate: "2026-01-05",
    });
  });
});
