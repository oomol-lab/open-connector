import { describe, expect, it } from "vitest";
import {
  createRunLogRedaction,
  maxRedactInputPaths,
  readRedactInputPaths,
  safeRunLogError,
  summarizeForRunLog,
} from "./run-log-summary.ts";

describe("summarizeForRunLog", () => {
  it("redacts credentials by path, value pattern, and URL", () => {
    expect(
      summarizeForRunLog({
        cookies: [{ name: "session", value: "cookie-secret" }],
        headers: { authorization: "Basic dXNlcjpwYXNz" },
        accessKey: "access-secret",
        accountKey: "account-secret",
        aliyunDeviceAccessKeyId: "device-key-id",
        aliyunDeviceAccessKeySecret: "device-key-secret",
        token: "abc.def.ghi",
        routingKey: "routing-secret",
        temporaryUrl: "https://user:pass@example.com/file?token=secret#fragment",
      }),
    ).toEqual({
      cookies: "[redacted]",
      headers: "[redacted]",
      accessKey: "[redacted]",
      accountKey: "[redacted]",
      aliyunDeviceAccessKeyId: "[redacted]",
      aliyunDeviceAccessKeySecret: "[redacted]",
      token: "[redacted]",
      routingKey: "[redacted]",
      temporaryUrl: "[redacted-url]",
    });
  });

  it("redacts HTTP authorization schemes case-insensitively", () => {
    expect(
      summarizeForRunLog({
        lowerBearer: "bearer secret-token",
        mixedBasic: "bAsIc dXNlcjpwYXNz",
      }),
    ).toEqual({
      lowerBearer: "[redacted]",
      mixedBasic: "[redacted]",
    });
  });

  it("keeps only the origin of ordinary URLs", () => {
    expect(summarizeForRunLog({ homepageUrl: "https://user:pass@example.com/public/path?view=full#part" })).toEqual({
      homepageUrl: "https://example.com",
    });
  });

  it("redacts sensitive URL contexts and removes path credentials from generic URLs", () => {
    expect(
      summarizeForRunLog({
        url: "https://hooks.slack.com/services/T000/B000/SECRET",
        webhook: { url: "https://example.com/hooks/SECRET" },
        callbackUrl: "https://example.com/callback/SECRET",
        downloadUrl: "https://example.com/files/SECRET",
      }),
    ).toEqual({
      url: "https://hooks.slack.com",
      webhook: { url: "[redacted-url]" },
      callbackUrl: "[redacted-url]",
      downloadUrl: "[redacted-url]",
    });
  });

  it("does not invoke accessors and survives proxies", () => {
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        throw new Error("secret-in-getter");
      },
    });
    const proxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("secret-in-proxy");
        },
      },
    );

    expect(summarizeForRunLog(accessor)).toEqual({ value: "[unavailable]" });
    expect(summarizeForRunLog(proxy)).toBe("[unavailable]");
  });

  it("bounds wide summaries", () => {
    const summary = summarizeForRunLog(
      Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => [`field${index}`, "x".repeat(1_000)])),
    );

    expect(new TextEncoder().encode(JSON.stringify(summary)).byteLength).toBeLessThanOrEqual(16 * 1024);
  });

  it("does not enumerate large typed arrays", () => {
    expect(summarizeForRunLog(new Uint8Array(1_000_000))).toBe("[unavailable]");
  });

  it("keeps summarizing the rest of the value when a URL-like string cannot be parsed", () => {
    expect(
      summarizeForRunLog({
        url: "https://",
        items: ["https://ok.example/x", "http://exa mple.com/y"],
      }),
    ).toEqual({
      url: "https://",
      items: ["https://ok.example", "http://exa mple.com/y"],
    });
  });

  it("redacts unparseable URL-like strings in sensitive contexts", () => {
    expect(
      summarizeForRunLog({
        webhook: { url: "https://hooks.slack.com/services/T000/B000/ SECRET" },
        downloadUrl: "https://",
      }),
    ).toEqual({
      webhook: { url: "[redacted-url]" },
      downloadUrl: "[redacted-url]",
    });
  });

  it("redacts credentials from unparseable URL-like strings", () => {
    expect(summarizeForRunLog({ url: "https://user:super-secret@exa mple.com/path" })).toEqual({
      url: "[redacted-url]",
    });
  });

  it("truncates long unparseable URL-like strings", () => {
    const long = `https://exa mple.com/${"a".repeat(300)}`;
    expect(summarizeForRunLog({ url: long })).toEqual({ url: `${long.slice(0, 256)}[truncated]` });
  });

  it("only scans the retained prefix of long unparseable URL-like strings", () => {
    const long = `https://exa mple.com/?safe=${"a".repeat(300)}&token=SECRET`;
    expect(summarizeForRunLog({ url: long })).toEqual({ url: `${long.slice(0, 256)}[truncated]` });
  });

  it("redacts unparseable URL-like strings with sensitive raw query keys", () => {
    expect(
      summarizeForRunLog({
        url: "https://exa mple.com/?token=abc",
        items: ["https://?api_key=SECRET", "https://exa mple.com/?safe=1"],
      }),
    ).toEqual({
      url: "[redacted-url]",
      items: ["[redacted-url]", "https://exa mple.com/?safe=1"],
    });
  });

  it("redacts partially encoded sensitive query keys in unparseable URLs", () => {
    expect(summarizeForRunLog({ url: "https://exa mple.com/?%74oken%ZZ=SECRET" })).toEqual({
      url: "[redacted-url]",
    });
  });

  it("keeps only the host of protocol-relative URLs", () => {
    expect(summarizeForRunLog({ url: "//user:pass@example.com/path" })).toEqual({ url: "//example.com" });
    expect(summarizeForRunLog({ url: "//user@example.com/path" })).toEqual({ url: "//example.com" });
    expect(summarizeForRunLog({ url: "//cdn.example.com/logo.png" })).toEqual({ url: "//cdn.example.com" });
    expect(summarizeForRunLog({ url: "//example.com:80/path" })).toEqual({ url: "//example.com:80" });
    expect(summarizeForRunLog({ url: "//hooks.slack.com/services/T000/B000/SECRET" })).toEqual({
      url: "//hooks.slack.com",
    });
  });

  it("redacts sensitive protocol-relative URLs", () => {
    expect(summarizeForRunLog({ url: "//example.com/file?token=SECRET" })).toEqual({ url: "[redacted-url]" });
    expect(summarizeForRunLog({ downloadUrl: "//example.com/file" })).toEqual({ downloadUrl: "[redacted-url]" });
  });

  it("redacts userinfo in malformed protocol-relative URLs", () => {
    expect(summarizeForRunLog({ url: "//user@example .com/path" })).toEqual({ url: "[redacted-url]" });
  });

  it("keeps only the origin of non-http URLs", () => {
    expect(summarizeForRunLog({ url: "ftp://user:pass@example.com/file" })).toEqual({ url: "ftp://example.com" });
    expect(summarizeForRunLog({ url: "wss://example.com/socket" })).toEqual({ url: "wss://example.com" });
  });

  it("redacts sensitive query keys in non-http URLs", () => {
    expect(summarizeForRunLog({ url: "s3://bucket/key?token=SECRET" })).toEqual({ url: "[redacted-url]" });
  });
});

describe("caller-named run log redaction", () => {
  function summarizeInput(input: unknown, paths: string[]): unknown {
    return summarizeForRunLog(input, createRunLogRedaction(input, paths).input);
  }

  it("redacts a listed path under a key the sensitive pattern does not match", () => {
    const input = { sensitiveData: { x_login: "alice@example.com", x_site: "example.com" }, task: "Log in" };

    expect(summarizeForRunLog(input)).toEqual(input);
    expect(summarizeInput(input, ["/sensitiveData/x_login"])).toEqual({
      sensitiveData: { x_login: "[redacted]", x_site: "example.com" },
      task: "Log in",
    });
  });

  it("hides all of an object or array a listed path points at", () => {
    const input = { sensitiveData: { x_login: "alice", x_pin: 1234 }, steps: ["open", { field: "pin" }], keep: 1 };

    expect(summarizeInput(input, ["/sensitiveData", "/steps"])).toEqual({
      sensitiveData: "[redacted]",
      steps: "[redacted]",
      keep: 1,
    });
  });

  it("follows array indexes and unescapes ~0 and ~1", () => {
    const input = { "a/b": { "m~n": "one" }, "items": [{ code: "first" }, { code: "second" }] };

    expect(summarizeInput(input, ["/a~1b/m~0n", "/items/1/code"])).toEqual({
      "a/b": { "m~n": "[redacted]" },
      "items": [{ code: "first" }, { code: "[redacted]" }],
    });
  });

  it("hides the whole input for the empty pointer", () => {
    expect(summarizeInput({ note: "hidden" }, [""])).toBe("[redacted]");
  });

  it("ignores a path that points at nothing", () => {
    const input = { sensitiveData: { x_login: "alice" }, items: ["one"] };

    for (const path of ["/missing", "/sensitiveData/x_login/deeper", "/items/1", "/items/-", "/items/01"]) {
      expect(summarizeInput(input, [path])).toEqual(input);
    }
  });

  it("replaces output strings that contain a listed value", () => {
    const input = { sensitiveData: { x_login: "alice@example.com", nested: { code: "pin-7731" } } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login", "/sensitiveData/nested"]);

    expect(
      summarizeForRunLog(
        {
          "message": "Logged in as alice@example.com",
          "echoed": { list: ["pin-7731", "other"] },
          "alice@example.com": "profile",
          "status": "done",
        },
        redaction.output,
      ),
    ).toEqual({
      "message": "[redacted]",
      "echoed": { list: ["[redacted]", "other"] },
      "[redacted]": "[redacted]",
      "status": "done",
    });
  });

  it("redacts a listed value that a long output string carries past the retained prefix", () => {
    const input = { sensitiveData: { x_login: "alice@example.com" } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login"]);

    expect(summarizeForRunLog({ log: `${"a".repeat(250)}alice@example.com` }, redaction.output)).toEqual({
      log: "[redacted]",
    });
  });

  it("does not treat an empty listed value as contained in every string", () => {
    const input = { sensitiveData: { x_login: "" } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login"]);

    expect(summarizeForRunLog({ status: "done" }, redaction.output)).toEqual({
      status: "done",
    });
  });

  it("hides both summaries when the listed values exceed the matching budget", () => {
    const input = { sensitiveData: Array.from({ length: 1025 }, (_, index) => `value-${index}`), task: "Log in" };
    const redaction = createRunLogRedaction(input, ["/sensitiveData"]);

    expect(summarizeForRunLog(input, redaction.input)).toBe("[redacted]");
    expect(summarizeForRunLog({ status: "done" }, redaction.output)).toBe("[redacted]");
  });

  it("counts every node under the listed paths against the budget, not only distinct strings", () => {
    const input = { sensitiveData: Array.from({ length: 2000 }, () => "same") };
    const redaction = createRunLogRedaction(input, ["/sensitiveData"]);

    expect(summarizeForRunLog({ status: "done" }, redaction.output)).toBe("[redacted]");
  });

  it("walks a repeated pointer once", () => {
    const input = { sensitiveData: Array.from({ length: 600 }, (_, index) => `value-${index}`) };
    const redaction = createRunLogRedaction(input, ["/sensitiveData", "/sensitiveData"]);

    expect(summarizeForRunLog({ status: "done" }, redaction.output)).toEqual({ status: "done" });
  });

  it("keeps a long output string whose listed value lies past the stored prefix", () => {
    const input = { sensitiveData: { x_login: "alice@example.com", blob: "x".repeat(1000) } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login", "/sensitiveData/blob"]);

    expect(
      summarizeForRunLog(
        {
          overlapping: `${"a".repeat(255)}alice@example.com`,
          justPast: `${"a".repeat(256)}alice@example.com`,
          farPast: `${"a".repeat(400)}alice@example.com`,
        },
        redaction.output,
      ),
    ).toEqual({
      overlapping: "[redacted]",
      justPast: `${"a".repeat(256)}[truncated]`,
      farPast: `${"a".repeat(256)}[truncated]`,
    });
  });

  it("hides both summaries when resolving listed paths hits a throwing proxy", () => {
    const proxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("secret-in-proxy");
        },
      },
    );
    const redaction = createRunLogRedaction(proxy, [""]);

    expect(summarizeForRunLog(proxy, redaction.input)).toBe("[redacted]");
    expect(summarizeForRunLog({ status: "done" }, redaction.output)).toBe("[redacted]");
  });

  it("truncates an object with an oversized key before scanning it against listed values", () => {
    const input = { sensitiveData: { x_login: "alice@example.com" } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login"]);

    expect(summarizeForRunLog({ ["k".repeat(20_000)]: "value" }, redaction.output)).toBe("[truncated]");
  });

  it("checks the stored URL origin, which normalizes the host", () => {
    const input = { sensitiveData: { x_login: "alice" } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login"]);

    expect(
      summarizeForRunLog({ upper: "https://ALICE.example/", encoded: "https://%61lice.example/" }, redaction.output),
    ).toEqual({ upper: "[redacted]", encoded: "[redacted]" });
  });

  it("applies listed paths to the input summary only", () => {
    const input = { sensitiveData: { x_login: "alice" } };
    const redaction = createRunLogRedaction(input, ["/sensitiveData/x_login"]);

    expect(summarizeForRunLog({ sensitiveData: { x_login: "other" } }, redaction.output)).toEqual({
      sensitiveData: { x_login: "other" },
    });
  });

  it("does not change the input it summarizes", () => {
    const input = { sensitiveData: { x_login: "alice" } };
    summarizeInput(input, ["/sensitiveData/x_login"]);

    expect(input).toEqual({ sensitiveData: { x_login: "alice" } });
  });
});

describe("readRedactInputPaths", () => {
  it("treats an absent field as no redaction", () => {
    expect(readRedactInputPaths(undefined)).toEqual({ ok: true, paths: undefined });
  });

  it("accepts JSON Pointers up to the limit", () => {
    const paths = Array.from({ length: maxRedactInputPaths }, (_, index) => `/field${index}`);

    expect(readRedactInputPaths(["", "/a", "/a~0b/~1c", "/"])).toEqual({
      ok: true,
      paths: ["", "/a", "/a~0b/~1c", "/"],
    });
    expect(readRedactInputPaths(paths)).toEqual({ ok: true, paths });
  });

  it.each([
    { value: null, message: "redactInputPaths must be an array of JSON Pointer strings." },
    { value: "/a", message: "redactInputPaths must be an array of JSON Pointer strings." },
    { value: ["/a", 1], message: "redactInputPaths must be an array of JSON Pointer strings." },
    {
      value: Array.from({ length: maxRedactInputPaths + 1 }, () => "/a"),
      message: `redactInputPaths must not list more than ${maxRedactInputPaths} paths.`,
    },
    { value: ["/a", "a/b"], message: "redactInputPaths[1] is not a JSON Pointer (RFC 6901)." },
    { value: ["/a~2"], message: "redactInputPaths[0] is not a JSON Pointer (RFC 6901)." },
    { value: ["/a~"], message: "redactInputPaths[0] is not a JSON Pointer (RFC 6901)." },
  ])("rejects $value", ({ value, message }) => {
    expect(readRedactInputPaths(value)).toEqual({ ok: false, message });
  });
});

describe("safeRunLogError", () => {
  it("does not retain provider error messages", () => {
    expect(
      safeRunLogError({ code: "provider_error", message: "provider returned secret-token", details: { raw: true } }),
    ).toEqual({ errorCode: "provider_error", errorMessage: "The provider request failed." });
  });

  it("explains a failed OAuth refresh without the provider message", () => {
    expect(
      safeRunLogError({
        code: "oauth_token_refresh_failed",
        message: "invalid_grant: refresh token revoked for client secret",
      }),
    ).toEqual({
      errorCode: "oauth_token_refresh_failed",
      errorMessage: "The OAuth credential could not be refreshed.",
    });
  });
});
