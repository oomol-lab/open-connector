import type { RuntimeRow } from "../server/storage/runtime-sql.ts";

import { describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog-store.ts";
import { CustomMcpStore } from "../server/storage/custom-mcp-store.ts";
import { CustomMcpCatalog } from "./catalog.ts";

const versionQuery = "select service, revision from custom_mcp order by service";
const listQuery = "select * from custom_mcp order by service";

function record(service: string, revision: string): RuntimeRow {
  return {
    service,
    revision,
    display_name: service,
    endpoint: "https://mcp.example.com/mcp",
    transport: "streamable_http",
    auth_json: JSON.stringify({ type: "none" }),
    enabled: 1,
    actions_json: "[]",
    sync_connection_id: null,
    synced_at: null,
    sync_error: null,
  };
}

function createCatalog(rows: RuntimeRow[]): { catalog: CustomMcpCatalog; queries: string[] } {
  const queries: string[] = [];
  const store = new CustomMcpStore({
    secretCodec: { encrypted: false, encode: async (value) => value, decode: async (value) => value },
    transaction: async () => {
      throw new Error("The catalog never writes.");
    },
    read: async (sql) => {
      queries.push(sql);
      return rows;
    },
  });
  return { catalog: new CustomMcpCatalog(createCatalogStore([]), store), queries };
}

describe("CustomMcpCatalog", () => {
  it("reads the records directly on the first refresh and only checks the version afterwards", async () => {
    const { catalog, queries } = createCatalog([record("custom_one", "r1")]);

    await catalog.refresh();
    expect(queries).toEqual([listQuery]);

    await catalog.refresh();
    expect(queries).toEqual([listQuery, versionQuery]);
  });

  it("starts a repeatable read before the version check resolves and keeps its result when nothing changed", async () => {
    const { catalog, queries } = createCatalog([record("custom_one", "r1")]);
    await catalog.refresh();
    queries.length = 0;
    const order: string[] = [];

    const services = await catalog.withRevalidatedSnapshot(async () => {
      order.push(`run after ${queries.length} queries`);
      return catalog.providers.map((provider) => provider.service);
    });

    expect(order).toEqual(["run after 0 queries"]);
    expect(queries).toEqual([versionQuery]);
    expect(services).toEqual(["custom_one"]);
  });

  it("repeats the read against the new snapshot when the version changed", async () => {
    const rows = [record("custom_one", "r1")];
    const { catalog } = createCatalog(rows);
    await catalog.refresh();
    rows.push(record("custom_two", "r1"));
    let runs = 0;

    const services = await catalog.withRevalidatedSnapshot(async () => {
      runs += 1;
      if (runs === 1) throw new Error("A failure against the outdated snapshot is discarded.");
      return catalog.providers.map((provider) => provider.service);
    });

    expect(runs).toBe(2);
    expect(services).toEqual(["custom_one", "custom_two"]);
  });
});
