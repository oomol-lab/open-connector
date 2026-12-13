import type { BrowserAccount, BrowserResult } from "./browser-policy.ts";

import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ProviderRequestError, providerFetch, providerResponseError, runProviderRequest } from "../provider-runtime.ts";
import { browserAccount, historyUrl } from "./browser-policy.ts";

const authSchema = z.object({ auth_mode: z.literal("chatgpt"), tokens: z.object({ access_token: z.string().min(1) }) });
const rpcSchema = z.object({
  id: z.number().optional(),
  error: z.unknown().optional(),
  result: z.unknown().optional(),
});

/** Ask the installed account service to renew its own credentials; never start a thread or turn. */
export async function renewDesktopSession(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      ["app-server", "--stdio"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let buffer = "",
      settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill("SIGTERM");
      if (ok) resolve();
      else
        reject(
          new ProviderRequestError(
            401,
            "ChatGPT desktop session could not be renewed. Sign in through the desktop app; saved ingestion records are unchanged.",
          ),
        );
    };
    const timer = setTimeout(() => finish(false), 25_000);
    const send = (value: object): void => {
      child.stdin.write(JSON.stringify(value) + "\n");
    };
    child.stderr.on("data", () => {}); // Account-service diagnostics may contain private account data.
    child.on("error", () => finish(false));
    child.on("exit", () => finish(false));
    child.stdin.on("error", () => finish(false));
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const response = rpcSchema.parse(JSON.parse(line));
          if (response.error) {
            finish(false);
            return;
          }
          if (response.id === 1) {
            send({ method: "initialized" });
            send({ id: 2, method: "account/read", params: { refreshToken: true } });
          } else if (response.id === 2) {
            finish(true);
            return;
          }
        } catch {
          finish(false);
          return;
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "openconnector-chatgpt", version: "0.1.0" } } });
  });
}

interface DesktopSessionOptions {
  authPath?: string;
  renew?: () => Promise<void>;
  fetcher?: typeof fetch;
}

/** Uses the user's managed desktop login. Credentials never enter provider output or capture storage. */
export class DesktopSession {
  private options: DesktopSessionOptions;
  private renewing: Promise<void> | null = null;
  constructor(options: DesktopSessionOptions = {}) {
    this.options = options;
  }

  private async account(): Promise<BrowserAccount> {
    const path = this.options.authPath ?? join(homedir(), ".codex/auth.json");
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077)
        throw new Error();
      const auth = authSchema.parse(JSON.parse(await readFile(path, "utf8")));
      return browserAccount({ accessToken: auth.tokens.access_token });
    } catch {
      throw new ProviderRequestError(
        401,
        "A private managed ChatGPT desktop login is required. Sign in through the desktop app; saved ingestion records are unchanged.",
      );
    }
  }
  private async renew(): Promise<void> {
    this.renewing ??= (this.options.renew ?? renewDesktopSession)().finally(() => {
      this.renewing = null;
    });
    await this.renewing;
  }
  private async activeAccount(): Promise<BrowserAccount> {
    let account = await this.account();
    if (account.expires < Date.now() + 60_000) {
      const identity = account.accountId;
      await this.renew();
      account = await this.account();
      if (account.accountId !== identity)
        throw new ProviderRequestError(409, "ChatGPT desktop account changed during the read.");
    }
    return account;
  }
  async currentAccountId(): Promise<string> {
    return (await this.activeAccount()).accountId;
  }
  async downloadFile(url: URL, accountId: string, signal?: AbortSignal): Promise<Response> {
    const fetcher = this.options.fetcher ?? providerFetch;
    if (url.origin !== "https://chatgpt.com" || url.pathname !== "/backend-api/estuary/content")
      return fetcher(url.href, { signal });
    if (url.username || url.password || url.hash)
      throw new ProviderRequestError(502, "ChatGPT returned an invalid file URL.");
    const account = await this.activeAccount();
    if (account.accountId !== accountId)
      throw new ProviderRequestError(409, "ChatGPT desktop account changed during the download.");
    const response = await fetcher(url.href, { headers: account.headers, redirect: "manual", signal });
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    // A CDN redirect is a separate signed download. Only the original content endpoint receives session headers.
    await response.body?.cancel();
    if (!URL.canParse(location, url)) throw new ProviderRequestError(502, "ChatGPT returned an invalid file redirect.");
    return fetcher(new URL(location, url).href, { signal });
  }
  async read(path: string, signal?: AbortSignal): Promise<BrowserResult> {
    const url = historyUrl(path);
    let account = await this.activeAccount();
    const identity = account.accountId;
    for (const retry of [false, true]) {
      if (account.accountId !== identity)
        throw new ProviderRequestError(409, "ChatGPT desktop account changed during the read.");
      const data = await runProviderRequest({ signal, label: "ChatGPT history" }, async (signal) => {
        const response = await (this.options.fetcher ?? providerFetch)(url, {
          headers: { ...account.headers, Accept: "application/json" },
          redirect: "manual",
          signal,
        });
        if (response.status === 401 && !retry) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) {
          const challenged = response.headers.get("cf-mitigated") === "challenge";
          await response.body?.cancel();
          if (response.status >= 300 && response.status < 400)
            throw providerResponseError("ChatGPT history returned an unexpected redirect.");
          throw new ProviderRequestError(
            response.status,
            challenged
              ? "ChatGPT verification blocked the history read; ingestion progress is retained."
              : `ChatGPT history read failed (HTTP ${response.status}); ingestion progress is retained.`,
          );
        }
        if (!response.headers.get("content-type")?.includes("application/json")) {
          await response.body?.cancel();
          throw new ProviderRequestError(502, "ChatGPT history returned an unexpected format.");
        }
        try {
          return z.record(z.string(), z.unknown()).parse(await response.json());
        } catch {
          signal.throwIfAborted();
          throw new ProviderRequestError(502, "ChatGPT history returned an unexpected format.");
        }
      });
      if (data === null) {
        await this.renew();
        account = await this.account();
        continue;
      }
      if ((await this.account()).accountId !== identity)
        throw new ProviderRequestError(409, "ChatGPT desktop account changed during the read.");
      return { accountId: identity, data };
    }
    throw new ProviderRequestError(401, "ChatGPT desktop session is unavailable.");
  }
}
export const desktopSession: DesktopSession = new DesktopSession();
