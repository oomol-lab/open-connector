import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";

import { createMailProviderRuntime } from "../../mail/imap-smtp/runtime.ts";
import { neteaseEnterpriseMailActions } from "./actions.ts";
import { neteaseEnterpriseMailRuntimeConfig } from "./config.ts";

const runtime = createMailProviderRuntime(neteaseEnterpriseMailRuntimeConfig, neteaseEnterpriseMailActions);

export const executors: ProviderExecutors = runtime.executors;
export const credentialValidators: CredentialValidators = runtime.credentialValidators;
