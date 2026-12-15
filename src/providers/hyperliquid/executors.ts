import type { ExecutionContext, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderFetch, ProviderRequestContext } from "../provider-runtime.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { hyperliquidActionHandlers, hyperliquidBaseUrl, readHyperliquidError } from "./runtime.ts";

const service = "hyperliquid";

export const executors: ProviderExecutors = defineProviderExecutors<ProviderRequestContext>({
  service,
  handlers: hyperliquidActionHandlers,
  skipDnsValidation: true,
  createContext(context: ExecutionContext, fetcher: ProviderFetch): ProviderRequestContext {
    return { fetcher, signal: context.signal };
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: hyperliquidBaseUrl,
  auth: { type: "none" },
  skipDnsValidation: true,
  // Read-only provider: keep the signed /exchange trading endpoint out of reach,
  // including through a redirect, which would otherwise be followed with the body.
  allowedEndpoint: (endpoint) => endpoint === "/info",
  redirect: "manual",
  readError: readHyperliquidError,
});
