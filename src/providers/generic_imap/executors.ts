import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";

import { createMailProviderRuntime } from "../../mail/imap-smtp/runtime.ts";
import { genericImapActions } from "./actions.ts";
import { genericImapRuntimeConfig } from "./config.ts";

const runtime = createMailProviderRuntime(genericImapRuntimeConfig, genericImapActions);

export const executors: ProviderExecutors = runtime.executors;
export const credentialValidators: CredentialValidators = runtime.credentialValidators;
