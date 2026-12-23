import type { ResolvedCredential } from "../core/types.ts";

import { ConnectionError } from "../connection-error.ts";

export class GrantRefreshInProgress extends ConnectionError {
  constructor() {
    super("connection_changed", "Shared credentials are refreshing. Retry disconnect.");
  }
}

export type OAuthCredential = Extract<ResolvedCredential, { authType: "oauth2" }>;

export interface GrantReference {
  authType: "oauth_grant";
  requestedScopes?: string[];
  grantId: string;
  profile: OAuthCredential["profile"];
  metadata: Record<string, unknown>;
}

export interface GrantMember {
  service: string;
  name: string;
  generation: string;
  requestedScopes?: string[];
  profile: OAuthCredential["profile"];
  subject: string;
}

export interface GrantBinding {
  id: string;
  revision: string;
  grantId: string;
}

export interface ProviderGrant {
  revision: string;
  credential: OAuthCredential;
}

export interface GrantRenewal {
  id: string;
  revision: string;
  subject: string;
  clientId: string;
  legacyScopes?: string[];
  members: { id: string; revision: string; service: string; requestedScopes?: string[] }[];
}

export interface ProviderGrantStore {
  renewal(services: string[], name: string): Promise<GrantRenewal | undefined>;
  renew(credential: OAuthCredential, members: GrantMember[], target: GrantRenewal): Promise<string[]>;
  create(credential: OAuthCredential, members: GrantMember[]): Promise<string[]>;
  read(binding: GrantBinding): Promise<ProviderGrant>;
  acquire(binding: GrantBinding, revision: string, owner: string): Promise<boolean>;
  finish(
    id: string,
    revision: string,
    owner: string,
    credential?: OAuthCredential,
    invalid?: boolean,
  ): Promise<boolean>;
  revoking(id: string, owner: string): Promise<OAuthCredential | undefined>;
  revoked(id: string, owner: string, failed: boolean): Promise<void>;
  cleanup(): Promise<void>;
}
