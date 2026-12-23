/** Only explicitly verified operations can use a cloud-authorized account. */
export interface SaasTriggerTransport {
  readonly operations: readonly ("read" | "receive" | "reconcile")[];
  readonly endpoint?: (path: string) => string;
}

export interface ConnectorProxyRequest {
  readonly body?: unknown;
  readonly endpoint: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  readonly query?: Readonly<Record<string, boolean | number | string | null>>;
}

export interface ConnectorProxyResult {
  readonly headers?: Readonly<Record<string, string>>;
  readonly data: unknown;
  readonly status: number;
}

export interface ConnectorProxy {
  readonly oauthClientConfig?: {
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly secretExtra?: Readonly<Record<string, string>>;
  };
  readonly credentialValues?: Readonly<Record<string, string>>;
  readonly providerAccountId?: string;
  readonly authType?: string;
  execute(request: ConnectorProxyRequest, signal?: AbortSignal): Promise<ConnectorProxyResult>;
}

/** Request preparation failed before any provider request could be sent. */
export class ProxyPreparationError extends Error {
  constructor(cause: unknown) {
    super("Trigger proxy preparation failed.", { cause });
  }
}
