import type { MailActionName } from "./actions.ts";
import type { MailProtocolDependencies } from "./protocol.ts";

import { vi } from "vitest";
import { qqMailRuntimeConfig as config } from "../../providers/qq_mail/config.ts";
import { createMailProtocol } from "./protocol.ts";
import { executeMailAction } from "./runtime.ts";

function defaultClient() {
  return {
    usable: true,
    mailbox: { uidValidity: 42n },
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    mailboxOpen: vi.fn(async () => ({ uidValidity: 42n, readOnly: false })),
    capabilities: new Map<string, boolean>(),
    enabled: new Set<string>(),
    list: vi.fn(async (): Promise<unknown[]> => []),
  };
}

export function mailFixture<T extends object>(
  overrides: T,
  createSmtpTransport?: MailProtocolDependencies["createSmtpTransport"],
  fetcher: typeof fetch = vi.fn().mockRejectedValue(new Error("Unexpected attachment request")),
  email = "fixture@qq.com",
): {
  client: T & {
    connect(): Promise<void>;
    logout(): Promise<void>;
    mailboxOpen(path: string, options: { readOnly: boolean }): Promise<unknown>;
  };
  run(name: MailActionName, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
} {
  const client = { ...defaultClient(), ...overrides };
  const protocol = createMailProtocol(config, { createImapClient: () => client, createSmtpTransport });
  const run = (name: MailActionName, input: Record<string, unknown>, signal?: AbortSignal) =>
    executeMailAction(name, input, {
      values: { email, authorizationCode: "1234567890123456" },
      config,
      protocol,
      fetcher,
      signal,
    });
  return { client, run };
}
