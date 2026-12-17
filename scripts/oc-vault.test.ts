import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSecretVariants,
  executeOcVaultCli,
  normalizeVaultOrigin,
  OcVaultError,
  parseOcVaultArgs,
  resolveOcVaultConfig,
  SecretRedactor,
} from "./oc-vault-core.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "oc-vault-test-"));
  tempDirs.push(dir);
  return dir;
}

function captureStream(): { stream: PassThrough; read: () => string } {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  return {
    stream,
    read: () => Buffer.concat(chunks).toString("utf8"),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("oc-vault argument parsing", () => {
  it("parses list command options cleanly", () => {
    expect(parseOcVaultArgs(["list", "--scope", "personal", "--folder", "/finance/pft/", "--json"])).toEqual({
      kind: "list",
      scope: "personal",
      folder: "finance/pft",
      json: true,
      origin: undefined,
    });
  });

  it("parses run command with multiple --env bindings and command args", () => {
    expect(
      parseOcVaultArgs([
        "run",
        "--scope",
        "work",
        "--env",
        "API_KEY=cloud/stripe",
        "--env=OTHER_KEY=ai/openai",
        "--",
        "sh",
        "-c",
        "echo ok",
      ]),
    ).toEqual({
      kind: "run",
      scope: "work",
      bindings: [
        { envVar: "API_KEY", keyName: "cloud/stripe" },
        { envVar: "OTHER_KEY", keyName: "ai/openai" },
      ],
      command: ["sh", "-c", "echo ok"],
      origin: undefined,
    });
    expect(
      parseOcVaultArgs([
        "run",
        "--scope",
        "personal",
        "--folder",
        "/apps/eatwhat/prod/",
        "--env",
        "DATABASE_URL",
        "--env",
        "DB_REPLICA=REPLICA_URL",
        "--",
        "node",
        "migrate.mjs",
      ]),
    ).toEqual({
      kind: "run",
      scope: "personal",
      folder: "apps/eatwhat/prod",
      bindings: [
        { envVar: "DATABASE_URL", keyName: "DATABASE_URL", folder: "apps/eatwhat/prod" },
        { envVar: "DB_REPLICA", keyName: "REPLICA_URL", folder: "apps/eatwhat/prod" },
      ],
      command: ["node", "migrate.mjs"],
      origin: undefined,
    });
  });

  it("rejects invalid scopes, bad env var names, and missing commands", () => {
    expect(() => parseOcVaultArgs(["run", "--scope", "staging", "--env", "A=b", "--", "true"])).toThrow(OcVaultError);
    expect(() => parseOcVaultArgs(["run", "--scope", "personal", "--env", "1BAD=b", "--", "true"])).toThrow(
      OcVaultError,
    );
    expect(() => parseOcVaultArgs(["run", "--scope", "personal", "--env", "GOOD=b"])).toThrow(OcVaultError);
    expect(() => parseOcVaultArgs(["run", "--scope", "personal", "--", "true"])).toThrow(OcVaultError);
  });
});

describe("oc-vault origin and config security", () => {
  it("allows https origins and loopback http, rejects remote cleartext http", () => {
    expect(normalizeVaultOrigin("https://open-connector.nicholasyan.site/")).toBe(
      "https://open-connector.nicholasyan.site",
    );
    expect(normalizeVaultOrigin("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(normalizeVaultOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(() => normalizeVaultOrigin("http://open-connector.example.com")).toThrow(/insecure origin/i);
  });

  it("refuses group/world-readable vault.json and accepts 0600 scoped tokens", () => {
    const dir = createTempDir();
    const cfgPath = join(dir, "vault.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        origin: "https://vault.example.test",
        tokens: { personal: "oct_personal_token", work: "oct_work_token" },
      }),
      { mode: 0o644 },
    );
    chmodSync(cfgPath, 0o644);

    expect(() =>
      resolveOcVaultConfig({
        scope: "personal",
        configPath: cfgPath,
        env: {},
        homeDir: dir,
        platform: "darwin",
      }),
    ).toThrow(/0600/);

    chmodSync(cfgPath, 0o600);
    const personal = resolveOcVaultConfig({
      scope: "personal",
      configPath: cfgPath,
      env: {},
      homeDir: dir,
      platform: "darwin",
    });
    const work = resolveOcVaultConfig({
      scope: "work",
      configPath: cfgPath,
      env: {},
      homeDir: dir,
      platform: "darwin",
    });
    expect(personal.origin).toBe("https://vault.example.test");
    expect(personal.token).toBe("oct_personal_token");
    expect(work.token).toBe("oct_work_token");
  });
});

describe("SecretRedactor", () => {
  it("scrubs exact, URL-encoded (upper/lower), base64, base64url, and JSON-escaped variants", () => {
    const secret = "tok/abc+123=xyz!end";
    const redactor = new SecretRedactor([{ keyName: "demo/redaction-smoke", value: secret }]);

    const urlUpper = encodeURIComponent(secret);
    const urlLower = urlUpper.replace(/%[0-9A-F]{2}/g, (s) => s.toLowerCase());
    const b64 = Buffer.from(secret, "utf8").toString("base64");
    const b64Unpadded = b64.replace(/=+$/g, "");
    const b64Url = Buffer.from(secret, "utf8").toString("base64url");

    const sample = [
      `raw=${secret}`,
      `urlUpper=${urlUpper}`,
      `urlLower=${urlLower}`,
      `b64=${b64}`,
      `b64Unpadded=${b64Unpadded}`,
      `b64Url=${b64Url}`,
    ].join(" ");

    const scrubbed = redactor.redactString(sample);
    expect(scrubbed).toBe(
      [
        "raw=[REDACTED:demo/redaction-smoke]",
        "urlUpper=[REDACTED:demo/redaction-smoke]",
        "urlLower=[REDACTED:demo/redaction-smoke]",
        "b64=[REDACTED:demo/redaction-smoke]",
        "b64Unpadded=[REDACTED:demo/redaction-smoke]",
        "b64Url=[REDACTED:demo/redaction-smoke]",
      ].join(" "),
    );
    for (const variant of buildSecretVariants(secret)) {
      expect(scrubbed).not.toContain(variant);
    }
  });

  it("scrubs secrets split across 1-byte streaming chunks and overlapping prefix secrets", () => {
    const shortSecret = "SECRET_A";
    const longSecret = "SECRET_A_EXTENDED_99";
    const redactor = new SecretRedactor([
      { keyName: "short_key", value: shortSecret },
      { keyName: "long_key", value: longSecret },
    ]);

    const input = `prefix ${longSecret} middle ${shortSecret} 中文🚀 ${Buffer.from(longSecret).toString("base64")} end`;
    const session = redactor.createStreamScrubber();
    const rawBytes = Buffer.from(input, "utf8");
    let output = "";
    // Feed 1 byte at a time to stress both UTF-8 decoding and cross-chunk secret matching.
    for (let i = 0; i < rawBytes.length; i += 1) {
      output += session.push(rawBytes.subarray(i, i + 1));
    }
    output += session.flush();

    expect(output).toBe("prefix [REDACTED:long_key] middle [REDACTED:short_key] 中文🚀 [REDACTED:long_key] end");
    expect(output).not.toContain(shortSecret);
    expect(output).not.toContain(longSecret);
  });
});

describe("executeOcVaultCli end-to-end", () => {
  it("lists only key metadata (stripping any unexpected value) and supports --folder filter", async () => {
    const stdout = captureStream();
    const stderr = captureStream();

    const fetcher = async (url: string | URL): Promise<Response> => {
      expect(String(url)).toBe("https://vault.test/v1/actions/vault.list_keys");
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            scope: "personal",
            keys: [
              {
                name: "PFT_INGEST_TOKEN",
                scope: "personal",
                folder: "finance/pft",
                provider: "cloudflare_vault",
                updated_at: "2026-12-17T04:00:00.000Z",
                hint: "••••abcd",
                value: "SHOULD_NEVER_BE_PRINTED",
              },
              {
                name: "OPENAI_API_KEY",
                scope: "personal",
                folder: "ai/providers",
                provider: "cloudflare_vault",
                updated_at: "2026-12-17T04:00:00.000Z",
                hint: "••••9999",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const code = await executeOcVaultCli(["list", "--scope", "personal", "--folder", "finance", "--json"], {
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { OC_VAULT_TOKEN: "oct_test_personal", OC_VAULT_ORIGIN: "https://vault.test" },
      homeDir: createTempDir(),
      fetcher,
    });

    expect(code).toBe(0);
    expect(stderr.read()).toBe("");
    const text = stdout.read();
    expect(text).not.toContain("SHOULD_NEVER_BE_PRINTED");
    const parsed = JSON.parse(text) as { items: Array<{ name: string; folder: string }> };
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].name).toBe("PFT_INGEST_TOKEN");
    expect(parsed.items[0].folder).toBe("finance/pft");
  });

  it("injects secret into child env, redacts stdout + stderr (raw, URL-encoded, base64), and preserves exit code", async () => {
    const secretValue = "oc_synthetic/secret+value=2026!demo";
    const stdout = captureStream();
    const stderr = captureStream();

    const fetcher = async (url: string | URL, init?: RequestInit): Promise<Response> => {
      expect(String(url)).toBe("https://vault.test/v1/actions/vault.get_secret");
      const body = JSON.parse(String(init?.body ?? "{}")) as { input?: { scope?: string; name?: string } };
      expect(body.input).toEqual({ scope: "personal", name: "demo/redaction-smoke" });
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            name: "demo/redaction-smoke",
            scope: "personal",
            value: secretValue,
            provider: "cloudflare_vault",
            updated_at: "2026-12-17T04:00:00.000Z",
            hint: "••••demo",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
      );
    };

    const script = [
      'const v = process.env.TEST_TOKEN || "";',
      'console.log("inside_len=" + v.length + " leaked=" + v);',
      'console.log("url=" + encodeURIComponent(v) + " b64=" + Buffer.from(v).toString("base64"));',
      'console.error("err_leaked=" + v);',
      "process.exit(42);",
    ].join(" ");

    const code = await executeOcVaultCli(
      ["run", "--scope", "personal", "--env", "TEST_TOKEN=demo/redaction-smoke", "--", process.execPath, "-e", script],
      {
        stdout: stdout.stream,
        stderr: stderr.stream,
        env: { ...process.env, OC_VAULT_TOKEN: "oct_test_personal", OC_VAULT_ORIGIN: "https://vault.test" },
        homeDir: createTempDir(),
        fetcher,
      },
    );

    expect(code).toBe(42);
    const outText = stdout.read();
    const errText = stderr.read();
    expect(outText).toContain(`inside_len=${secretValue.length} leaked=[REDACTED:demo/redaction-smoke]`);
    expect(outText).toContain("url=[REDACTED:demo/redaction-smoke] b64=[REDACTED:demo/redaction-smoke]");
    expect(errText).toContain("err_leaked=[REDACTED:demo/redaction-smoke]");
    expect(outText).not.toContain(secretValue);
    expect(errText).not.toContain(secretValue);
  });

  it("reports 403 scope isolation errors clearly without running the child command", async () => {
    const stdout = captureStream();
    const stderr = captureStream();

    const fetcher = async (): Promise<Response> =>
      new Response(
        JSON.stringify({
          ok: false,
          errorCode: "vault_scope_forbidden",
          message: "Token is bound to scope 'personal' and cannot access scope 'work'.",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );

    const code = await executeOcVaultCli(
      ["run", "--scope", "work", "--env", "WORK_KEY=stripe/live", "--", "sh", "-c", "echo SHOULD_NOT_RUN"],
      {
        stdout: stdout.stream,
        stderr: stderr.stream,
        env: { OC_VAULT_TOKEN: "oct_personal_only", OC_VAULT_ORIGIN: "https://vault.test" },
        homeDir: createTempDir(),
        fetcher,
      },
    );

    expect(code).toBe(1);
    expect(stdout.read()).toBe("");
    expect(stderr.read()).toContain("403 vault_scope_forbidden");
  });

  it("supports --folder shorthand and multi-env/multi-host inline paths with distinct redaction labels", async () => {
    const devSecret = "postgres://dev_user:dev_secret_111@localhost/eatwhat";
    const prodSecret = "postgres://prod_user:prod_secret_222@db.neon.tech/eatwhat";
    const hostSecret = "board_host_secret_mba_ny_333";

    const stdout = captureStream();
    const stderr = captureStream();

    const fetcher = async (_url: string | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        input?: { scope?: string; folder?: string; name?: string };
      };
      const key = body.input?.folder ? `${body.input.folder}/${body.input.name}` : body.input?.name;
      const map: Record<string, { folder: string; name: string; value: string }> = {
        "apps/eatwhat/dev/DATABASE_URL": { folder: "apps/eatwhat/dev", name: "DATABASE_URL", value: devSecret },
        "apps/eatwhat/prod/DATABASE_URL": { folder: "apps/eatwhat/prod", name: "DATABASE_URL", value: prodSecret },
        "board/hosts/mba-ny/BOARD_OWNER_KEY": {
          folder: "board/hosts/mba-ny",
          name: "BOARD_OWNER_KEY",
          value: hostSecret,
        },
      };
      const match = key ? map[key] : undefined;
      if (!match) {
        return new Response(JSON.stringify({ ok: false, errorCode: "vault_secret_not_found", message: "Not found" }), {
          status: 404,
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            ...match,
            scope: "personal",
            provider: "cloudflare_vault",
            updated_at: "2026-12-17T05:00:00.000Z",
            hint: "••••0000",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
      );
    };

    // 1. Folder + shorthand `--env BOARD_OWNER_KEY`
    const hostCode = await executeOcVaultCli(
      [
        "run",
        "--scope",
        "personal",
        "--folder",
        "board/hosts/mba-ny",
        "--env",
        "BOARD_OWNER_KEY",
        "--",
        process.execPath,
        "-e",
        'console.log("len=" + process.env.BOARD_OWNER_KEY.length + " val=" + process.env.BOARD_OWNER_KEY)',
      ],
      {
        stdout: stdout.stream,
        stderr: stderr.stream,
        env: { ...process.env, OC_VAULT_TOKEN: "oct_test_personal", OC_VAULT_ORIGIN: "https://vault.test" },
        homeDir: createTempDir(),
        fetcher,
      },
    );
    expect(hostCode).toBe(0);
    expect(stdout.read()).toContain(`len=${hostSecret.length} val=[REDACTED:board/hosts/mba-ny/BOARD_OWNER_KEY]`);

    // 2. Two envs of the SAME key name in one invocation via inline `folder/name` paths
    const multiOut = captureStream();
    const multiErr = captureStream();
    const multiCode = await executeOcVaultCli(
      [
        "run",
        "--scope",
        "personal",
        "--env",
        "DEV_DB=apps/eatwhat/dev/DATABASE_URL",
        "--env",
        "PROD_DB=apps/eatwhat/prod/DATABASE_URL",
        "--",
        process.execPath,
        "-e",
        'console.log("dev=" + process.env.DEV_DB + " prod=" + process.env.PROD_DB)',
      ],
      {
        stdout: multiOut.stream,
        stderr: multiErr.stream,
        env: { ...process.env, OC_VAULT_TOKEN: "oct_test_personal", OC_VAULT_ORIGIN: "https://vault.test" },
        homeDir: createTempDir(),
        fetcher,
      },
    );
    expect(multiCode).toBe(0);
    expect(multiOut.read().trim()).toBe(
      "dev=[REDACTED:apps/eatwhat/dev/DATABASE_URL] prod=[REDACTED:apps/eatwhat/prod/DATABASE_URL]",
    );
  });
});
