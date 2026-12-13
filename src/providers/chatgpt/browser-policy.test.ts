import { expect, it } from "vitest";
import { browserAccount, historyUrl } from "./browser-policy.ts";

it("allows only the read paths used by the provider", () => {
  for (const path of [
    "conversations?offset=100&limit=100&order=updated&hide_snorlax=false&is_archived=true",
    "conversation/abc-123",
    "files/download/file-123?conversation_id=abc",
  ])
    expect(historyUrl(path)).toMatch(/^https:\/\/chatgpt.com\/backend-api\//);
  for (const path of [
    "https://evil.example/conversation/id",
    "//localhost/conversation/id",
    "../api/auth/session",
    "conversation/id?delete=true",
    "conversation/../conversation/id",
    "conversations?offset=0&limit=1&order=updated&hide_snorlax=false&is_archived=true&offset=1",
    "files/download/%2fsecret?conversation_id=abc",
    "files/download/%252fsecret?conversation_id=abc",
    "conversations?offset=NaN&limit=100&order=updated&hide_snorlax=false&is_archived=true",
  ])
    expect(() => historyUrl(path)).toThrow();
});

it("binds the user and workspace issued by the authenticated session", () => {
  const token = Buffer.from(
    JSON.stringify({ "sub": "user", "exp": 12345, "https://api.openai.com/auth": { chatgpt_account_id: "workspace" } }),
  ).toString("base64url");
  expect(browserAccount({ accessToken: `header.${token}.signature` })).toEqual({
    accountId: "user:workspace",
    expires: 12345000,
    headers: { "Authorization": `Bearer header.${token}.signature`, "ChatGPT-Account-Id": "workspace" },
  });
  expect(() => browserAccount({ accessToken: "malformed" })).toThrow();
  expect(() => browserAccount({})).toThrow();
});
