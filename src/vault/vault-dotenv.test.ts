import { describe, expect, it } from "vitest";
import {
  findDuplicateExportNames,
  formatDotEnv,
  formatDotEnvValue,
  suggestDotEnvFilename,
  toDotEnvKeyName,
} from "./vault-dotenv.ts";

describe("vault-dotenv", () => {
  it("quotes spaces, #, $, quotes, backslashes, and multiline values safely", () => {
    expect(formatDotEnvValue("simple_token-123.abc")).toBe("simple_token-123.abc");
    expect(formatDotEnvValue("")).toBe('""');
    expect(formatDotEnvValue("hello world")).toBe('"hello world"');
    expect(formatDotEnvValue("pass#with#hash")).toBe('"pass#with#hash"');
    expect(formatDotEnvValue("cost=$100")).toBe('"cost=\\$100"');
    expect(formatDotEnvValue('say "hi" \\ bye')).toBe('"say \\"hi\\" \\\\ bye"');
    expect(formatDotEnvValue("line1\nline2\r\nline3")).toBe('"line1\\nline2\\r\\nline3"');
  });

  it("formats entries and sanitizes non-POSIX key names", () => {
    expect(toDotEnvKeyName("DATABASE_URL")).toBe("DATABASE_URL");
    expect(toDotEnvKeyName("demo/api-key.1")).toBe("demo_api_key_1");
    expect(toDotEnvKeyName("123_KEY")).toBe("_123_KEY");

    const envText = formatDotEnv([
      { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL", value: "postgres://u:p@h/db" },
      { scope: "personal", folder: "apps/eatwhat/prod", name: "PRIVATE_JSON", value: '{"a":"b#1"}\nline2' },
    ]);
    expect(envText).toBe(
      ["DATABASE_URL=postgres://u:p@h/db", 'PRIVATE_JSON="{\\"a\\":\\"b#1\\"}\\nline2"', ""].join("\n"),
    );
  });

  it("detects duplicate key names across folders and suggests clean filenames", () => {
    const items = [
      { scope: "personal" as const, folder: "apps/eatwhat/dev", name: "DATABASE_URL" },
      { scope: "personal" as const, folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
      { scope: "personal" as const, folder: "apps/eatwhat/prod", name: "RESEND_API_KEY" },
    ];
    expect(findDuplicateExportNames(items)).toEqual([
      {
        name: "DATABASE_URL",
        locations: ["personal/apps/eatwhat/dev/DATABASE_URL", "personal/apps/eatwhat/prod/DATABASE_URL"],
      },
    ]);

    expect(suggestDotEnvFilename([{ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }])).toBe(
      "apps-eatwhat-prod.env",
    );
    expect(
      suggestDotEnvFilename([
        { scope: "personal", folder: "apps/eatwhat/dev", name: "A" },
        { scope: "personal", folder: "apps/eatwhat/prod", name: "B" },
      ]),
    ).toBe("personal.env");
  });
});
