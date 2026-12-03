import type { ResolvedCredential } from "../core/types.ts";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../core/guarded-fetch.ts";
import { withProviderNetworkPolicy } from "../core/provider-network-policy.ts";
import { credentialValidators, executors } from "./weknora/executors.ts";
import { normalizeWeKnoraApiBaseUrl } from "./weknora/runtime.ts";

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

it("permits RFC 1918 targets only when private network access is enabled", () => {
  expect(normalizeWeKnoraApiBaseUrl("http://10.0.0.5:8080", true)).toBe("http://10.0.0.5:8080/api/v1");
  expect(() => normalizeWeKnoraApiBaseUrl("http://127.0.0.1:8080", true)).toThrow();
  expect(() => normalizeWeKnoraApiBaseUrl("http://169.254.169.254", true)).toThrow();
});
it("allows private-network validation when the runtime policy enables private network access", async () => {
  const fetcher = vi.fn(async () => Response.json({ success: true, data: { tenant: { id: 1, name: "LAN KB" } } }));

  const result = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
    credentialValidators.apiKey!({ apiKey: "sk-lan", values: { baseUrl: "http://192.168.1.20:8080" } }, { fetcher }),
  );

  expect(result).toMatchObject({ profile: { displayName: "LAN KB" } });
  expect(fetcher).toHaveBeenCalledOnce();
});
it("blocks private and loopback fileUrl uploads even when runtime policy allows private network access", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);

  const lanCredential: ResolvedCredential = {
    authType: "api_key",
    apiKey: "sk-lan",
    values: { baseUrl: "http://10.0.0.5:8080" },
    metadata: {},
    profile: { accountId: "workspace", displayName: "Workspace", grantedScopes: [] },
  };
  const privateDownload = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
    executors["weknora.upload_knowledge_file"]!(
      { knowledgeBaseId: "kb-1", fileUrl: "http://10.0.0.9/internal.pdf" },
      { getCredential: async () => lanCredential },
    ),
  );
  expect(privateDownload).toMatchObject({ ok: false, error: { code: "invalid_input" } });

  const loopbackDownload = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
    executors["weknora.upload_knowledge_file"]!(
      { knowledgeBaseId: "kb-1", fileUrl: "http://127.0.0.1/secret.txt" },
      { getCredential: async () => lanCredential },
    ),
  );
  expect(loopbackDownload).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(fetcher).not.toHaveBeenCalled();
});
