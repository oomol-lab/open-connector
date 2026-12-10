import type { CredentialValidators, ExecutionContext, ProviderExecutors } from "../../core/types.ts";
import type { ProviderFetch } from "../provider-runtime.ts";
import type { DarkeyeRuntimeContext } from "./runtime.ts";

import { optionalString } from "../../core/cast.ts";
import { requireCustomCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { darkeyeActionHandlers, validateBreachHouseKey } from "./runtime.ts";

const service = "darkeye";

export const executors: ProviderExecutors = defineProviderExecutors<DarkeyeRuntimeContext>({
  service,
  handlers: darkeyeActionHandlers,
  skipDnsValidation: true,
  async createContext(context: ExecutionContext, fetcher: ProviderFetch): Promise<DarkeyeRuntimeContext> {
    const keys = readKeys((await requireCustomCredential(context, service)).values, 401);
    return { ...keys, fetcher, signal: context.signal };
  },
});

// Breach House documents /me; HaveIBeenRansom has no documented account probe.
export const credentialValidators: CredentialValidators = {
  async customCredential(input, { fetcher, signal }) {
    const keys = readKeys(input.values, 400);
    if (keys.breachHouseApiKey) await validateBreachHouseKey(keys.breachHouseApiKey, fetcher, signal);
    const products: string[] = [];
    if (keys.hibrApiKey) products.push("HaveIBeenRansom");
    if (keys.breachHouseApiKey) products.push("Breach House");
    return {
      profile: { accountId: "darkeye", displayName: `DarkEye (${products.join(", ")})` },
      metadata: { products },
    };
  },
};

function readKeys(
  values: Record<string, string>,
  status: number,
): Pick<DarkeyeRuntimeContext, "hibrApiKey" | "breachHouseApiKey"> {
  const keys = {
    hibrApiKey: optionalString(values.hibrApiKey),
    breachHouseApiKey: optionalString(values.breachHouseApiKey),
  };
  if (!keys.hibrApiKey && !keys.breachHouseApiKey) {
    throw new ProviderRequestError(status, "Add a HaveIBeenRansom or a Breach House API key.");
  }
  return keys;
}
