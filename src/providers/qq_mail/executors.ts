import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";

import { createMailProviderRuntime } from "../../mail/imap-smtp/runtime.ts";
import { qqMailActions } from "./actions.ts";
import { qqMailRuntimeConfig } from "./config.ts";

const runtime = createMailProviderRuntime(qqMailRuntimeConfig, qqMailActions);

export const executors: ProviderExecutors = runtime.executors;
export const credentialValidators: CredentialValidators = runtime.credentialValidators;
