import type { ProviderExecutors } from "../../core/types.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { readBoundedResponseBytes } from "../../core/request.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import {
  providerInputError,
  providerResponseError,
  ProviderRequestError,
  requiredInputString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { cursorPattern, orderIdPattern } from "./constants.ts";

interface Context {
  directory: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}

const loginMessage = "Sign in to Amazon.ca using scripts/amazon-orders-login.sh on the OpenConnector host.";
const origin = "https://www.amazon.ca";

async function sessionHeaders(directory: string, path: string): Promise<Headers> {
  try {
    const session = optionalRecord(JSON.parse(await readFile(join(directory, "session.json"), "utf8")));
    if (!session || !Array.isArray(session.cookies)) throw new Error();
    const cookies: string[] = [];
    for (const row of session.cookies) {
      const cookie = optionalRecord(row);
      if (!cookie || typeof cookie.path !== "string" || !path.startsWith(cookie.path)) continue;
      if (typeof cookie.expires === "number" && cookie.expires <= Date.now() / 1000) continue;
      if (typeof cookie.name === "string" && typeof cookie.value === "string")
        cookies.push(`${cookie.name}=${cookie.value}`);
    }
    if (!cookies.length || typeof session.userAgent !== "string") throw new Error();
    return new Headers({
      "cookie": cookies.join("; "),
      "user-agent": session.userAgent,
      "accept-language": "en-CA,en;q=0.9",
      "accept": "text/html",
    });
  } catch {
    throw new ProviderRequestError(401, loginMessage);
  }
}

function parsePage(directory: string, args: string[], html: Uint8Array, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      join(directory, "env/bin/python"),
      ["-I", join(import.meta.dirname, "parse.py"), ...args],
      { signal, env: { LANG: "en_US.UTF-8" } },
      (error, stdout) => {
        if (error) {
          reject(
            signal.aborted
              ? signal.reason
              : providerResponseError(
                  "Amazon order parser unavailable. Run scripts/amazon-orders-login.sh to install it.",
                ),
          );
          return;
        }
        try {
          const result = optionalRecord(JSON.parse(stdout));
          if (result?.error === "signin") reject(new ProviderRequestError(401, loginMessage));
          else if (result?.error === "cancelled")
            reject(new ProviderRequestError(404, "This Amazon order was cancelled."));
          else if (!result || result.error)
            reject(providerResponseError("Amazon returned an incomplete or unrecognized order page."));
          else resolve(result);
        } catch {
          reject(providerResponseError("Invalid Amazon order parser response."));
        }
      },
    );
    child.stdin?.on("error", () =>
      reject(signal.aborted ? signal.reason : providerResponseError("Amazon order parser stopped.")),
    );
    child.stdin?.end(html);
  });
}

async function readPage(context: Context, url: URL, args: string[]): Promise<unknown> {
  const headers = await sessionHeaders(context.directory, url.pathname);
  return runProviderRequest({ signal: context.signal, label: "Amazon.ca" }, async (signal) => {
    const response = await context.fetcher(url, { method: "GET", headers, redirect: "manual", signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (
        response.status === 401 ||
        response.status === 403 ||
        (response.status >= 300 && response.status < 400 && response.headers.get("location")?.includes("/ap/"))
      )
        throw new ProviderRequestError(401, loginMessage);
      if (response.status === 429 || response.status === 503)
        throw new ProviderRequestError(response.status, "Amazon.ca is temporarily limiting order requests.");
      throw providerResponseError(`Amazon.ca returned HTTP ${response.status} reading orders.`);
    }
    const html = await readBoundedResponseBytes(response, {
      fieldName: "Amazon order page",
      maxBytes: 16 * 1024 * 1024,
      createError: providerResponseError,
      signal,
    });
    return parsePage(context.directory, args, html, signal);
  });
}

export const executors: ProviderExecutors = defineProviderExecutors<Context>({
  service: "amazon_orders",
  createContext(context, fetcher) {
    if (process.env.OOMOL_CONNECT_ENABLE_AMAZON_ORDERS !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_AMAZON_ORDERS=1 on the host to enable it.",
      );
    }
    return {
      fetcher,
      signal: context.signal,
      directory: join(process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"), "amazon-orders"),
    };
  },
  handlers: {
    async list_orders(input, context) {
      const year =
        input.year === undefined
          ? Number(
              new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "America/Toronto" }).format(new Date()),
            )
          : optionalInteger(input.year);
      if (!year || year < 1995 || year > 9999) throw providerInputError("Supply an Amazon order year.");
      const cursor = optionalString(input.cursor);
      if (
        input.cursor !== undefined &&
        (!cursor || !cursorPattern.test(cursor) || !Number.isSafeInteger(Number(cursor)))
      )
        throw providerInputError("Use the cursor from list_orders.");
      const url = new URL("/your-orders/orders", origin);
      url.searchParams.set("timeFilter", `year-${year}`);
      url.searchParams.set("householdMembers", "self");
      url.searchParams.set("disableCsd", "no-js");
      if (cursor) {
        url.searchParams.set("page", String(Number(cursor) / 10));
        url.searchParams.set("startIndex", cursor);
      }
      return readPage(context, url, ["history", String(year), cursor ?? "0"]);
    },
    async get_order(input, context) {
      const id = requiredInputString(input.orderId, "orderId");
      if (!orderIdPattern.test(id)) throw providerInputError("Supply an Amazon order number.");
      const url = new URL("/gp/your-account/order-details", origin);
      url.searchParams.set("orderID", id);
      return readPage(context, url, ["detail", id]);
    },
  },
});
