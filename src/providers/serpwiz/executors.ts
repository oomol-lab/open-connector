import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";

import { serpwizExecutors, validateSerpwizCredential } from "./runtime.ts";

export const executors: ProviderExecutors = serpwizExecutors;

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    return validateSerpwizCredential(input.apiKey, fetcher, signal);
  },
};
