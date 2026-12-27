import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "bouncer_test_key",
  values: {},
  metadata: {},
  profile: { accountId: "bouncer", displayName: "Bouncer API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => apiKeyCredential,
    signal,
  } as unknown as ExecutionContext;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("bouncer provider path segment encoding", () => {
  const batchCases: Array<{
    action: keyof typeof executors;
    method: string;
    suffix: string;
    responseBody: unknown;
  }> = [
    {
      action: "bouncer.get_batch_status",
      method: "GET",
      suffix: "",
      responseBody: { batchId: "batch/1?x=1#y", status: "completed" },
    },
    {
      action: "bouncer.finish_batch",
      method: "POST",
      suffix: "/finish",
      responseBody: {},
    },
    {
      action: "bouncer.get_batch_results",
      method: "GET",
      suffix: "/download",
      responseBody: [],
    },
    {
      action: "bouncer.delete_batch_request",
      method: "DELETE",
      suffix: "",
      responseBody: {},
    },
  ];

  for (const { action, method, suffix, responseBody } of batchCases) {
    it(`encodes batchId in ${action}`, async () => {
      const fetcher = vi.fn(async () => Response.json(responseBody));
      vi.stubGlobal("fetch", fetcher);

      const batchId = "batch/1?x=1#y";
      const result = await executors[action]!({ batchId }, createContext());

      expect(result.ok).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(`https://api.usebouncer.com/v1.1/email/verify/batch/${encodeURIComponent(batchId)}${suffix}`);
      expect(init.method).toBe(method);
    });

    it(`rejects dot-segment batchId in ${action}`, async () => {
      const fetcher = vi.fn(async () => Response.json(responseBody));
      vi.stubGlobal("fetch", fetcher);

      for (const dotSegment of [".", ".."]) {
        const result = await executors[action]!({ batchId: dotSegment }, createContext());

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("invalid_input");
        expect(result.error?.details).toMatchObject({ status: 400 });
      }
      expect(fetcher).not.toHaveBeenCalled();
    });
  }

  const toxicityCases: Array<{
    action: keyof typeof executors;
    method: string;
    suffix: string;
    responseBody: unknown;
  }> = [
    {
      action: "bouncer.get_toxicity_list_job_status",
      method: "GET",
      suffix: "",
      responseBody: { id: "job/1?x=1#y", status: "completed" },
    },
    {
      action: "bouncer.get_toxicity_list_results",
      method: "GET",
      suffix: "/data",
      responseBody: [],
    },
    {
      action: "bouncer.delete_toxicity_list_job",
      method: "DELETE",
      suffix: "",
      responseBody: {},
    },
  ];

  for (const { action, method, suffix, responseBody } of toxicityCases) {
    it(`encodes id in ${action}`, async () => {
      const fetcher = vi.fn(async () => Response.json(responseBody));
      vi.stubGlobal("fetch", fetcher);

      const id = "job/1?x=1#y";
      const result = await executors[action]!({ id }, createContext());

      expect(result.ok).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(`https://api.usebouncer.com/v1/toxicity/list/${encodeURIComponent(id)}${suffix}`);
      expect(init.method).toBe(method);
    });

    it(`rejects dot-segment id in ${action}`, async () => {
      const fetcher = vi.fn(async () => Response.json(responseBody));
      vi.stubGlobal("fetch", fetcher);

      for (const dotSegment of [".", ".."]) {
        const result = await executors[action]!({ id: dotSegment }, createContext());

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("invalid_input");
        expect(result.error?.details).toMatchObject({ status: 400 });
      }
      expect(fetcher).not.toHaveBeenCalled();
    });
  }
});

describe("bouncer provider request abort handling", () => {
  it("returns 504 when caller signal aborts", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            reject(init?.signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
          };
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener("abort", onAbort, { once: true });
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const pending = executors["bouncer.get_credits"]!({}, createContext(controller.signal));
    controller.abort();
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("provider_error");
    expect(result.error?.details).toMatchObject({ status: 504 });
  });

  it("returns 504 when caller signal aborts with a string reason", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            reject(init?.signal?.reason);
          };
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener("abort", onAbort, { once: true });
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const pending = executors["bouncer.get_credits"]!({}, createContext(controller.signal));
    controller.abort("caller cancelled");
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("provider_error");
    expect(result.error?.details).toMatchObject({ status: 504 });
  });
});
