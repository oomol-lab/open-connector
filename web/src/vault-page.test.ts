import type { VaultKeyMetadata } from "./vault-page";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createAppI18n } from "./i18n";
import {
  buildVaultFolderTree,
  computeVisibleSelectionState,
  filterVaultKeys,
  filterVaultKeysBySelection,
  listKnownFoldersForScope,
  vaultKeyRowId,
  VaultPage,
} from "./vault-page";
import { findDuplicateExportNames } from "./vault-webauthn";

const sampleKeys: VaultKeyMetadata[] = [
  {
    name: "OPENAI_API_KEY",
    scope: "personal",
    folder: "ai/providers",
    provider: "cloudflare_vault",
    updated_at: "2026-12-17T00:00:00.000Z",
    hint: "••••abcd",
    description: "Personal assistant key",
  },
  {
    name: "PFT_SPLITWISE_TOKEN",
    scope: "personal",
    folder: "finance/pft",
    provider: "cloudflare_vault",
    updated_at: "2026-12-17T00:00:00.000Z",
    hint: "••••1234",
    description: "Splitwise tracker token",
  },
  {
    name: "STRIPE_LIVE_KEY",
    scope: "work",
    folder: "finance/billing",
    provider: "infisical",
    updated_at: "2026-12-17T00:00:00.000Z",
    hint: "••••wxyz",
    description: "Production billing",
  },
];

describe("filterVaultKeys & folder selection", () => {
  it("filters keys strictly by scope, nested folder subtree, and search query", () => {
    expect(filterVaultKeys(sampleKeys, "all", "")).toHaveLength(3);
    expect(filterVaultKeys(sampleKeys, "personal", "").map((k) => k.name)).toEqual([
      "OPENAI_API_KEY",
      "PFT_SPLITWISE_TOKEN",
    ]);
    expect(filterVaultKeys(sampleKeys, "work", "").map((k) => k.name)).toEqual(["STRIPE_LIVE_KEY"]);
    expect(filterVaultKeys(sampleKeys, "all", "billing").map((k) => k.name)).toEqual(["STRIPE_LIVE_KEY"]);
    expect(filterVaultKeys(sampleKeys, "personal", "stripe")).toEqual([]);

    expect(
      filterVaultKeysBySelection(sampleKeys, { kind: "scope", scope: "personal", folder: "finance" }, "").map(
        (k) => k.name,
      ),
    ).toEqual(["PFT_SPLITWISE_TOKEN"]);

    expect(
      filterVaultKeysBySelection(sampleKeys, { kind: "scope", scope: "personal", folder: "ai/providers" }, "").map(
        (k) => k.name,
      ),
    ).toEqual(["OPENAI_API_KEY"]);
  });

  it("builds a sorted nested folder tree with recursive counts and custom empty folders", () => {
    const tree = buildVaultFolderTree(sampleKeys, "personal", ["cloud/cloudflare"]);
    expect(tree.map((node) => `${node.path}:${node.totalCount}`)).toEqual(["ai:1", "cloud:0", "finance:1"]);
    expect(tree[0]?.children.map((child) => `${child.path}:${child.directCount}`)).toEqual(["ai/providers:1"]);
    expect(tree[1]?.children.map((child) => `${child.path}:${child.directCount}`)).toEqual(["cloud/cloudflare:0"]);
    expect(tree[2]?.children.map((child) => `${child.path}:${child.directCount}`)).toEqual(["finance/pft:1"]);

    expect(listKnownFoldersForScope(sampleKeys, "personal", ["cloud/cloudflare"])).toEqual([
      "ai",
      "ai/providers",
      "cloud",
      "cloud/cloudflare",
      "finance",
      "finance/pft",
    ]);
  });

  it("handles identical key names across multi-env and multi-host folders cleanly", () => {
    const multiNamespaceKeys: VaultKeyMetadata[] = [
      {
        name: "DATABASE_URL",
        scope: "personal",
        folder: "apps/eatwhat/dev",
        provider: "cloudflare_vault",
        updated_at: "2026-12-17T00:00:00.000Z",
        hint: "••••dev1",
      },
      {
        name: "DATABASE_URL",
        scope: "personal",
        folder: "apps/eatwhat/prod",
        provider: "cloudflare_vault",
        updated_at: "2026-12-17T00:00:00.000Z",
        hint: "••••prd2",
      },
      {
        name: "BOARD_OWNER_KEY",
        scope: "personal",
        folder: "board/hosts/mba-ny",
        provider: "cloudflare_vault",
        updated_at: "2026-12-17T00:00:00.000Z",
        hint: "••••ny01",
      },
      {
        name: "BOARD_OWNER_KEY",
        scope: "personal",
        folder: "board/hosts/mba-datax",
        provider: "cloudflare_vault",
        updated_at: "2026-12-17T00:00:00.000Z",
        hint: "••••dx02",
      },
    ];

    expect(
      filterVaultKeysBySelection(
        multiNamespaceKeys,
        { kind: "scope", scope: "personal", folder: "apps/eatwhat" },
        "",
      ).map((k) => `${k.folder}/${k.name}`),
    ).toEqual(["apps/eatwhat/dev/DATABASE_URL", "apps/eatwhat/prod/DATABASE_URL"]);

    expect(
      filterVaultKeysBySelection(
        multiNamespaceKeys,
        { kind: "scope", scope: "personal", folder: "board/hosts/mba-datax" },
        "",
      ).map((k) => `${k.folder}/${k.name}`),
    ).toEqual(["board/hosts/mba-datax/BOARD_OWNER_KEY"]);

    const tree = buildVaultFolderTree(multiNamespaceKeys, "personal");
    expect(tree.map((n) => `${n.path}:${n.totalCount}`)).toEqual(["apps:2", "board:2"]);
  });
});

describe("VaultPage", () => {
  it("renders the folder-tree sidebar, breadcrumbs, and upstream adapter cards", () => {
    const markup = renderToStaticMarkup(
      createElement(I18nProvider, { i18n: createAppI18n("en") }, createElement(VaultPage)),
    );

    expect(markup).toContain("Folders");
    expect(markup).toContain("All keys");
    expect(markup).toContain("New folder");
    expect(markup).toContain("External vault adapters");
    expect(markup).toContain("Personal");
    expect(markup).toContain("Work");
    expect(markup).toContain("Copy or reveal on demand (admin session only).");
    expect(markup).toContain("Set up Touch ID / Face ID");

    // Row IDs cleanly distinguish identical names across folders & scopes.
    expect(vaultKeyRowId({ scope: "personal", folder: "apps/eatwhat/dev", name: "DATABASE_URL" })).not.toBe(
      vaultKeyRowId({ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }),
    );
  });

  it("tracks filtered Select-all indeterminate state and detects duplicate .env names across folders", () => {
    const devDb: VaultKeyMetadata = {
      name: "DATABASE_URL",
      scope: "personal",
      folder: "apps/eatwhat/dev",
      provider: "cloudflare_vault",
      updated_at: "2026-12-17T00:00:00.000Z",
      hint: "••••dev1",
    };
    const prodDb: VaultKeyMetadata = {
      name: "DATABASE_URL",
      scope: "personal",
      folder: "apps/eatwhat/prod",
      provider: "cloudflare_vault",
      updated_at: "2026-12-17T00:00:00.000Z",
      hint: "••••prd2",
    };
    const prodApi: VaultKeyMetadata = {
      name: "API_SECRET",
      scope: "personal",
      folder: "apps/eatwhat/prod",
      provider: "cloudflare_vault",
      updated_at: "2026-12-17T00:00:00.000Z",
      hint: "••••api3",
    };

    const visible = [prodDb, prodApi];
    expect(computeVisibleSelectionState(visible, new Set())).toEqual({
      selectedVisibleCount: 0,
      allSelected: false,
      someSelected: false,
    });
    expect(computeVisibleSelectionState(visible, new Set([vaultKeyRowId(prodDb)]))).toEqual({
      selectedVisibleCount: 1,
      allSelected: false,
      someSelected: true,
    });
    expect(computeVisibleSelectionState(visible, new Set([vaultKeyRowId(prodDb), vaultKeyRowId(prodApi)]))).toEqual({
      selectedVisibleCount: 2,
      allSelected: true,
      someSelected: false,
    });

    expect(
      findDuplicateExportNames([
        { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
        { scope: "personal", folder: "apps/eatwhat/prod", name: "API_SECRET" },
      ]),
    ).toEqual([]);

    expect(
      findDuplicateExportNames([
        { scope: devDb.scope, folder: devDb.folder, name: devDb.name },
        { scope: prodDb.scope, folder: prodDb.folder, name: prodDb.name },
        { scope: prodApi.scope, folder: prodApi.folder, name: prodApi.name },
      ]),
    ).toEqual([
      {
        name: "DATABASE_URL",
        locations: ["personal/apps/eatwhat/dev/DATABASE_URL", "personal/apps/eatwhat/prod/DATABASE_URL"],
      },
    ]);
  });
});
