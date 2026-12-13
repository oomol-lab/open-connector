import type { TransitFileWriter } from "../../core/types.ts";

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { isAbortLikeError, ProviderRequestError } from "../provider-runtime.ts";

export interface ImsgContext {
  executable: string;
  databasePath?: string;
  platform: string;
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}

interface VersionRequest {
  command: "version";
}

interface ChatsRequest {
  command: "chats";
  limit: number;
}

interface HistoryRequest {
  command: "history";
  chatId: number;
  limit: number;
  start?: string;
  end?: string;
  participants?: string[];
  attachments: boolean;
}

interface PageRequest {
  command: "page";
  chatId?: number;
  after: number;
  limit: number;
}

export type ImsgRequest = VersionRequest | ChatsRequest | HistoryRequest | PageRequest;

const messages: Record<string, string> = {
  invalid_input: "Invalid read parameters. Check the action schema and date range.",
  configuration_required:
    "Configure absolute IMESSAGE_LOCAL_DB_PATH and IMESSAGE_LOCAL_CLI_PATH deployment paths. No default inbox is selected.",
  unsupported_platform: "This provider requires a macOS Node.js host.",
  missing_imsg: "imsg could not be found. Install imsg 0.19.0 or correct IMESSAGE_LOCAL_CLI_PATH.",
  unsupported_version: "This provider supports imsg 0.19.0. Review compatibility before changing the CLI version.",
  permission_denied:
    "macOS denied access. Verify the selected database path and Full Disk Access for the process hosting OpenConnector. A Terminal grant may not cover a launch agent or another host. This provider cannot determine the responsible TCC entry; inspect the host process and its launcher. No Automation permission is needed.",
  database_missing:
    "The configured database does not exist. Check IMESSAGE_LOCAL_DB_PATH for the intended local source.",
  database_unavailable:
    "The configured database could not be opened. Check its existence, SQLite format, and host permissions; this alone does not prove a TCC denial.",
  malformed_output: "imsg returned an unexpected response. Check CLI compatibility; no partial result was returned.",
  cancelled: "The local read was cancelled.",
  timeout: "The local read exceeded its 15-second process timeout.",
  output_limit:
    "The local read exceeded its 16 MiB per-stream output limit. Reduce the limit; no partial result was returned.",
  process_failed: "imsg failed to complete the local read.",
};

/** Only fixed messages and categories cross the provider error boundary. */
export function imsgError(reason: string): ProviderRequestError {
  return new ProviderRequestError(
    reason === "invalid_input" ? 400 : reason === "permission_denied" ? 403 : 502,
    messages[reason] ?? messages.process_failed!,
    { reason },
  );
}

const limit = z.number().int().min(1).max(500).default(50);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/)
  .refine((value) => {
    const parsed = new Date(value);
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString() === (value.includes(".") ? value : value.replace("Z", ".000Z"))
    );
  });
const requestSchema: z.ZodType<ImsgRequest> = z
  .discriminatedUnion("command", [
    z.object({ command: z.literal("version") }).strict(),
    z.object({ command: z.literal("chats"), limit }).strict(),
    z
      .object({
        command: z.literal("page"),
        chatId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
        after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        limit,
      })
      .strict(),
    z
      .object({
        command: z.literal("history"),
        chatId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        limit,
        start: date.optional(),
        end: date.optional(),
        participants: z
          .array(
            z
              .string()
              .min(1)
              .max(320)
              .regex(/^[^\s,-][^\s,]*$/)
              .refine((value) =>
                [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127),
              ),
          )
          .min(1)
          .max(20)
          .optional(),
        attachments: z.boolean().default(false),
      })
      .strict(),
  ])
  .refine(
    (request) =>
      request.command !== "history" ||
      !request.start ||
      !request.end ||
      Date.parse(request.start) < Date.parse(request.end),
  );

/** Validate even internal callers before assembling the fixed command allowlist. */
export function parseImsgRequest(input: unknown): ImsgRequest {
  const result = requestSchema.safeParse(input);
  if (!result.success) throw imsgError("invalid_input");
  return result.data;
}

export function createImsgContext(signal?: AbortSignal, transitFiles?: TransitFileWriter): ImsgContext {
  return {
    executable: process.env.IMESSAGE_LOCAL_CLI_PATH ?? "/opt/homebrew/bin/imsg",
    databasePath: process.env.IMESSAGE_LOCAL_DB_PATH,
    platform: process.platform,
    signal,
    transitFiles,
  };
}

/** Executes fixed read commands; the only RPC method is messages.after. */
export async function runImsg(input: ImsgRequest, context: ImsgContext): Promise<string> {
  const request = parseImsgRequest(input);
  if (context.signal?.aborted) throw imsgError("cancelled");
  if (context.platform !== "darwin") throw imsgError("unsupported_platform");
  if (!isAbsolute(context.executable) || context.executable.includes("\0")) throw imsgError("configuration_required");
  const args: string[] = [];
  if (request.command === "version") {
    args.push("--version");
  } else {
    const db = context.databasePath;
    if (!db || !isAbsolute(db) || db.includes("\0")) throw imsgError("configuration_required");
    try {
      if (!(await stat(db)).isFile()) throw imsgError("database_unavailable");
    } catch (error) {
      if (error instanceof ProviderRequestError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw imsgError(
        code === "ENOENT"
          ? "database_missing"
          : code === "EACCES" || code === "EPERM"
            ? "permission_denied"
            : "database_unavailable",
      );
    }
    if (request.command === "page") {
      args.push("rpc", "--db", db);
    } else {
      args.push(request.command, "--db", db, "--limit", String(request.limit), "--json", "--no-contacts");
    }
    if (request.command === "history") {
      args.push("--chat-id", String(request.chatId));
      if (request.start) args.push("--start", request.start);
      if (request.end) args.push("--end", request.end);
      if (request.attachments) args.push("--attachments");
      if (request.participants) args.push("--participants", ...request.participants);
    }
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      context.executable,
      args,
      {
        shell: false,
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
        killSignal: "SIGKILL",
        signal: context.signal,
        windowsHide: true,
        env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const diagnostic = `${stdout}\n${stderr}`;
        const reason =
          context.signal?.aborted || isAbortLikeError(error)
            ? "cancelled"
            : error.code === "ENOENT"
              ? "missing_imsg"
              : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
                ? "output_limit"
                : error.killed
                  ? "timeout"
                  : error.code === "EACCES" ||
                      /authorization denied|operation not permitted|permission denied|code: 23/i.test(diagnostic)
                    ? "permission_denied"
                    : /permissionDenied|unable to open|cannot open|not a database|no such table/i.test(diagnostic)
                      ? "database_unavailable"
                      : "process_failed";
        reject(imsgError(reason));
      },
    );
    if (request.command === "page") {
      child.stdin?.on("error", () => {});
      child.stdin?.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "messages.after",
          params: {
            since_rowid: request.after,
            chat_id: request.chatId,
            limit: request.limit,
            attachments: true,
            include_reactions: true,
            convert_attachments: false,
          },
        }) + "\n",
      );
    }
  });
}
