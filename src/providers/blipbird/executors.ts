import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";

import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { blipbirdHandlers, validateBlipbirdKey } from "./runtime.ts";

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("blipbird", blipbirdHandlers);

export const credentialValidators: CredentialValidators = {
  apiKey(input, { fetcher, signal }) {
    return validateBlipbirdKey({ apiKey: input.apiKey, fetcher, signal });
  },
};
