import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore, resolveExecutableActionIds } from "../../catalog-store.ts";
import { ProviderLoader } from "../provider-loader.ts";
import { executorModules as cloudflareModules } from "../registry.cloudflare.generated.ts";
import { executorModules as nodeModules } from "../registry.generated.ts";
import { provider } from "./definition.ts";

describe("imessage_local catalog and provider loader", () => {
  it("discovers executable actions without loading their runtime and excludes non-Node hosts", async () => {
    const importer = vi.fn(nodeModules.imessage_local!);
    const loader = new ProviderLoader({ imessage_local: importer });
    const catalog = createCatalogStore([provider], {
      executableActionIds: resolveExecutableActionIds([provider], { executableServices: ["imessage_local"] }),
    });
    expect(importer).not.toHaveBeenCalled();
    expect(cloudflareModules.imessage_local).toBeUndefined();
    const generated = JSON.parse(
      await readFile(new URL("../../../catalog/apps/imessage_local.json", import.meta.url), "utf8"),
    );
    const expected = JSON.parse(JSON.stringify(provider));
    expected.actions.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
    expect(generated).toEqual(expected);
    for (const action of provider.actions) {
      expect(catalog.actionsById.get(action.id)?.execution).toMatchObject({
        locallyExecutable: true,
        catalogOnly: false,
      });
      expect(await loader.loadActionExecutor(provider.service, action.id)).toBeTypeOf("function");
    }
    expect(importer).toHaveBeenCalledTimes(provider.actions.length);
    expect(await loader.loadActionExecutor(provider.service, "imessage_local.send")).toBeUndefined();
    expect(await loader.loadActionExecutor(provider.service, "other.read_messages")).toBeUndefined();
    expect(await loader.loadProxyExecutor(provider.service)).toBeUndefined();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("maps rejected action input to a sanitized execution error before opening a database", async () => {
    vi.stubEnv("OOMOL_CONNECT_ENABLE_IMESSAGE_LOCAL", "1");
    const loader = new ProviderLoader(nodeModules);
    const execute = await loader.loadActionExecutor(provider.service, "imessage_local.read_messages");
    const credentialReader = vi.fn(async () => undefined);
    const result = await execute!(
      { chatId: 1, command: "send", db: "/private/do-not-read" },
      { getCredential: credentialReader },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", details: { status: 400, details: { reason: "invalid_input" } } },
    });
    expect(JSON.stringify(result)).not.toContain("/private/do-not-read");
    expect(credentialReader).not.toHaveBeenCalled();
  });
});
