import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, demosmithActionHandlers } from "./executors.ts";

const demoId = "5b9e3c7a-2f41-4c8e-9a51-7d0b6e2f1c34";

interface SeenRequest {
  url: string;
  init?: RequestInit;
}

function context(responses: Array<() => Response>, seen: SeenRequest[] = []) {
  return {
    apiKey: "dsk_live_test",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: url.toString(), init });
      const next = responses.shift();
      if (!next) throw new Error("unexpected request");
      return next();
    }) as typeof fetch,
  };
}

function demo(status: string, checkAgainInSeconds: number) {
  return { id: demoId, object: "demo", status, check_again_in_seconds: checkAgainInSeconds };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Demosmith demos", () => {
  it("nests the flat create options and keeps an explicit null music track", async () => {
    const seen: SeenRequest[] = [];
    await demosmithActionHandlers.create_demo(
      { url: "https://example.com", task: "Show the dashboard", voice: "Jessica", background_music: null },
      context([() => Response.json(demo("queued", 15), { status: 201 })], seen),
    );

    expect(seen[0]?.url).toBe("https://platform.demosmith.ai/v1/demos");
    expect(new Headers(seen[0]?.init?.headers).get("authorization")).toBe("Bearer dsk_live_test");
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
      url: "https://example.com",
      task: "Show the dashboard",
      options: { voice: "Jessica", background_music: null },
    });
  });

  it("reports needs_answers as an input error that carries the check_id and questions", async () => {
    const details = { status: "needs_answers", check_id: "chk_1", questions: [{ id: "q1" }] };
    const error = await demosmithActionHandlers
      .create_demo(
        { url: "https://example.com", task: "Book a meeting" },
        context([
          () =>
            Response.json(
              { error: { code: "needs_answers", message: "The task needs answers.", details } },
              { status: 422 },
            ),
        ]),
      )
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 400, details: { error: { details } } });
    expect((error as Error).message).toContain("check_id chk_1");
  });

  it("keeps the retry delay on rate limits", async () => {
    await expect(
      demosmithActionHandlers.get_demo(
        { demo_id: demoId },
        context([
          () =>
            Response.json(
              { error: { code: "rate_limited", message: "Slow down." } },
              { status: 429, headers: { "retry-after": "12" } },
            ),
        ]),
      ),
    ).rejects.toMatchObject({ status: 429, details: { retryAfterSeconds: 12 } });
  });
});

describe("Demosmith wait_for_demo", () => {
  it("polls at the pace Demosmith asks for until the demo completes", async () => {
    vi.useFakeTimers();
    const seen: SeenRequest[] = [];
    const pending = demosmithActionHandlers.wait_for_demo(
      { demo_id: demoId, timeout_seconds: 120 },
      context([() => Response.json(demo("queued", 15)), () => Response.json(demo("completed", 0))], seen),
    );

    await vi.advanceTimersByTimeAsync(14_000);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ demo: { status: "completed" }, timed_out: false });
    expect(seen).toHaveLength(2);
  });

  it("returns at once when the demo waits for an answer", async () => {
    await expect(
      demosmithActionHandlers.wait_for_demo(
        { demo_id: demoId },
        context([() => Response.json(demo("input_required", 30))]),
      ),
    ).resolves.toMatchObject({ demo: { status: "input_required" }, timed_out: false });
  });

  it("times out instead of polling earlier than Demosmith asks", async () => {
    const seen: SeenRequest[] = [];
    await expect(
      demosmithActionHandlers.wait_for_demo(
        { demo_id: demoId, timeout_seconds: 20 },
        context([() => Response.json(demo("in_progress", 30))], seen),
      ),
    ).resolves.toMatchObject({ demo: { status: "in_progress" }, timed_out: true });
    expect(seen).toHaveLength(1);
  });
});

describe("Demosmith credential validation", () => {
  it("turns a free-plan key into a field error", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "dsk_live_free", values: {} },
        context([
          () =>
            Response.json(
              { error: { code: "paid_plan_required", message: "The API needs a paid plan." } },
              { status: 402 },
            ),
        ]),
      ),
    ).rejects.toMatchObject({ status: 400, message: "The API needs a paid plan." });
  });
});
