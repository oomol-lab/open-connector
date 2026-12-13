import { optionalRecord, requiredRecord, requiredString } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";

/** Limit caller-controlled URLs to the three read operations used by this provider. */
export function historyUrl(value: string): string {
  const invalid = (): never => {
    throw new ProviderRequestError(400, "Invalid ChatGPT history path.");
  };
  if (typeof value !== "string" || value.includes("#") || value.includes("\\")) return invalid();
  const url = new URL(value, "https://chatgpt.com/backend-api/");
  if (url.origin !== "https://chatgpt.com" || value !== url.pathname.slice("/backend-api/".length) + url.search)
    return invalid();
  const path = url.pathname;
  if (path === "/backend-api/conversations") {
    const allowed = new Set(["offset", "limit", "order", "hide_snorlax", "is_archived"]);
    for (const key of url.searchParams.keys())
      if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return invalid();
    if (
      !/^\d+$/.test(url.searchParams.get("offset") || "") ||
      !Number.isSafeInteger(Number(url.searchParams.get("offset")))
    )
      return invalid();
    const limit = Number(url.searchParams.get("limit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || url.searchParams.get("order") !== "updated")
      return invalid();
    if (
      !["true", "false"].includes(url.searchParams.get("is_archived") || "") ||
      url.searchParams.get("hide_snorlax") !== "false"
    )
      return invalid();
  } else if (/^\/backend-api\/conversation\/[a-zA-Z0-9_-]+$/.test(path)) {
    if (url.search) return invalid();
  } else if (/^\/backend-api\/files\/download\/[a-zA-Z0-9_.*%-]+$/.test(path)) {
    if (
      [...url.searchParams.keys()].join() !== "conversation_id" ||
      !/^[a-zA-Z0-9_-]+$/.test(url.searchParams.get("conversation_id") || "")
    )
      return invalid();
    if (/%(?:2f|5c|25)/i.test(path)) return invalid();
  } else return invalid();
  return url.href;
}

export interface BrowserResult {
  accountId: string;
  data: Record<string, unknown>;
}

export interface BrowserAccount {
  accountId: string;
  expires: number;
  headers: Record<string, string>;
}

/** Use the account issued by ChatGPT’s authenticated session, without exporting cookies. */
export function browserAccount(session: Record<string, unknown>): BrowserAccount {
  const token = requiredString(session.accessToken, "browser session");
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Missing browser identity");
  const claims = requiredRecord(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")), "browser identity");
  const auth = optionalRecord(claims["https://api.openai.com/auth"]);
  const workspaceId = requiredString(auth?.chatgpt_account_id, "browser workspace");
  const userId = requiredString(auth?.chatgpt_user_id || claims.sub, "browser user");
  return {
    accountId: `${userId}:${workspaceId}`,
    expires: typeof claims.exp === "number" ? claims.exp * 1000 : 0,
    headers: { "Authorization": `Bearer ${token}`, "ChatGPT-Account-Id": workspaceId },
  };
}
