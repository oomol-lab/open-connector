import type { VaultKeyMetadata } from "./vault-page";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createAppI18n } from "./i18n";
import { filterVaultKeys, VaultPage } from "./vault-page";

const sampleKeys: VaultKeyMetadata[] = [
  {
    name: "OPENAI_API_KEY",
    scope: "personal",
    provider: "cloudflare_vault",
    updated_at: "2026-12-17T00:00:00.000Z",
    hint: "••••abcd",
    description: "Personal assistant key",
  },
  {
    name: "STRIPE_LIVE_KEY",
    scope: "work",
    provider: "infisical",
    updated_at: "2026-12-17T00:00:00.000Z",
    hint: "••••wxyz",
    description: "Production billing",
  },
];

describe("filterVaultKeys", () => {
  it("filters keys strictly by scope and search query", () => {
    expect(filterVaultKeys(sampleKeys, "all", "")).toHaveLength(2);
    expect(filterVaultKeys(sampleKeys, "personal", "").map((k) => k.name)).toEqual(["OPENAI_API_KEY"]);
    expect(filterVaultKeys(sampleKeys, "work", "").map((k) => k.name)).toEqual(["STRIPE_LIVE_KEY"]);
    expect(filterVaultKeys(sampleKeys, "all", "billing").map((k) => k.name)).toEqual(["STRIPE_LIVE_KEY"]);
    expect(filterVaultKeys(sampleKeys, "personal", "stripe")).toEqual([]);
  });
});

describe("VaultPage", () => {
  it("renders the vault admin shell with scope filters and upstream adapter cards", () => {
    const markup = renderToStaticMarkup(
      createElement(I18nProvider, { i18n: createAppI18n("en") }, createElement(VaultPage)),
    );

    expect(markup).toContain("Stored keys");
    expect(markup).toContain("External vault adapters");
    expect(markup).toContain("Personal");
    expect(markup).toContain("Work");
  });
});
