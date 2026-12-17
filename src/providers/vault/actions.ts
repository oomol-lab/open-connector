import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "vault";

const scopeSchema = s.stringEnum(["personal", "work"], {
  description: "Vault isolation scope ('personal' or 'work'). Scoped tokens default to their own bound scope.",
});

const keyMetadataSchema = s.object(
  "Non-secret metadata describing one stored vault key. Never includes plaintext.",
  {
    name: s.nonEmptyString("Key name."),
    scope: scopeSchema,
    folder: s.string("Slash-delimited folder path (empty string for scope root), such as 'finance/pft'."),
    provider: s.stringEnum(["cloudflare_vault", "infisical", "doppler"], {
      description: "Storage backend serving this key.",
    }),
    updated_at: s.nonEmptyString("ISO 8601 timestamp of the last update."),
    hint: s.nonEmptyString("Masked display hint (such as the last 4 characters). Never plaintext."),
    description: s.string("Optional human-readable note for the key."),
  },
  {
    optional: ["description"],
  },
);

const listKeysInputSchema = s.object(
  "List stored key metadata visible to the caller's bound scope. Never returns secret values.",
  {
    scope: scopeSchema,
    folder: s.string("Optional folder prefix filter, such as 'finance' or 'finance/pft'."),
  },
  {
    optional: ["scope", "folder"],
  },
);

const listKeysOutputSchema = s.object(
  "Metadata list of vault keys accessible to the caller.",
  {
    scope: scopeSchema,
    keys: s.array("Masked key metadata entries.", keyMetadataSchema),
  },
  {
    optional: ["scope"],
  },
);

const getSecretInputSchema = s.object(
  "Fetch one decrypted secret value from the caller's authorized vault scope.",
  {
    name: s.nonEmptyString(
      "Vault key name (e.g. DATABASE_URL) or folder/name path (e.g. apps/eatwhat/prod/DATABASE_URL).",
    ),
    scope: scopeSchema,
    folder: s.string(
      "Optional folder path (empty string for scope root), such as 'apps/eatwhat/prod' or 'board/hosts/mba-ny'. Required when the same key name exists in multiple folders.",
    ),
  },
  {
    optional: ["scope", "folder"],
  },
);

const getSecretOutputSchema = s.object(
  "Decrypted secret payload returned to an authenticated, scope-authorized caller.",
  {
    name: s.nonEmptyString("Key name."),
    scope: scopeSchema,
    folder: s.string("Slash-delimited folder path (empty string for scope root)."),
    value: s.string("Decrypted secret value."),
    provider: s.stringEnum(["cloudflare_vault", "infisical", "doppler"], {
      description: "Storage backend that supplied this secret.",
    }),
    updated_at: s.nonEmptyString("ISO 8601 timestamp of the last update."),
    hint: s.nonEmptyString("Masked display hint."),
  },
  {
    optional: ["folder"],
  },
);

export const vaultActions: readonly ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_keys",
    description:
      "List masked key metadata (name, scope, provider, updated_at, hint) accessible to the caller's bound vault scope. Never exposes plaintext.",
    operationType: "read",
    inputSchema: listKeysInputSchema,
    outputSchema: listKeysOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_secret",
    description:
      "Retrieve one decrypted secret value by key name within the caller's authorized scope ('personal' or 'work'), backed by the built-in Cloudflare Vault or a configured Infisical/Doppler upstream adapter.",
    operationType: "read",
    inputSchema: getSecretInputSchema,
    outputSchema: getSecretOutputSchema,
  }),
];
