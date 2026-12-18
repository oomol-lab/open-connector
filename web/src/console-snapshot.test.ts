import type { AppData } from "./model";

import { describe, expect, it } from "vitest";
import { clearConsoleSnapshot, readConsoleSnapshot, toSnapshotData } from "./console-snapshot";

describe("toSnapshotData", () => {
  it("drops the provider catalog and every run payload summary", () => {
    const data: AppData = {
      providers: [{ service: "github" } as never],
      connections: [{ service: "github", authType: "api_key", metadata: {} }],
      oauthConfigs: [],
      runtimeTokens: [],
      runs: [
        {
          id: "run_1",
          service: "vault",
          actionId: "vault.get_secret",
          caller: "mcp",
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: "2026-01-01T00:00:01.000Z",
          durationMs: 1000,
          ok: true,
          inputSummary: { name: "API_KEY" },
          outputSummary: { value: "plaintext-secret" },
        },
      ],
    };

    const snapshot = toSnapshotData(data);

    expect(snapshot).not.toHaveProperty("providers");
    expect(snapshot.connections).toEqual(data.connections);
    expect(snapshot.runs).toEqual([
      {
        id: "run_1",
        service: "vault",
        actionId: "vault.get_secret",
        caller: "mcp",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        durationMs: 1000,
        ok: true,
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("plaintext-secret");
  });
});

describe("console snapshot storage", () => {
  it("resolves without a snapshot when IndexedDB is unavailable", async () => {
    await expect(readConsoleSnapshot("en", "summary")).resolves.toBeUndefined();
    await expect(clearConsoleSnapshot()).resolves.toBeUndefined();
  });
});
