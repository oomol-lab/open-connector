import type { ProviderExecutors } from "../../core/types.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { ExecutionError } from "../../core/execution-error.ts";

export const executors: ProviderExecutors<"vault"> = {
  "vault.list_keys": async (input, context) => {
    if (!context.vault) {
      throw new ExecutionError("vault_unavailable", "Vault service is not enabled on this runtime.", "unavailable");
    }
    const record = optionalRecord(input) ?? {};
    const scope = optionalString(record.scope);
    const folder = optionalString(record.folder);
    const result = await context.vault.listKeys(scope, context.signal, folder);
    return {
      ok: true,
      output: result,
    };
  },

  "vault.get_secret": async (input, context) => {
    if (!context.vault) {
      throw new ExecutionError("vault_unavailable", "Vault service is not enabled on this runtime.", "unavailable");
    }
    const record = optionalRecord(input) ?? {};
    const name = optionalString(record.name);
    if (!name) {
      throw new ExecutionError("invalid_input", "name is required.", "invalid_input");
    }
    const scope = optionalString(record.scope);
    const folder = typeof record.folder === "string" ? record.folder : undefined;
    const secret = await context.vault.getSecret(name, scope, context.signal, folder);
    return {
      ok: true,
      output: secret,
    };
  },
};
