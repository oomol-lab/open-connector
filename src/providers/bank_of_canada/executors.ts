import type { ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { bankOfCanadaActionHandlers } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors<ProviderRequestContext>({
  service: "bank_of_canada",
  handlers: bankOfCanadaActionHandlers,
  skipDnsValidation: true,
  createContext(context, fetcher): ProviderRequestContext {
    return { fetcher, signal: context.signal };
  },
});
