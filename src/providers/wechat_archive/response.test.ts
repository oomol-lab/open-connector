import { describe, expect, it } from "vitest";
import { publicExport } from "./response.ts";

describe("WeChat public responses", () => {
  it.each([
    "aeskey",
    "AESKey",
    "aes_key",
    "aes-key",
    "cdnthumbkey",
    "cdndatakey",
    "cdnthumbaeskey",
    "cdn_key",
    "mediaKey",
    "encrypt_key",
  ])("omits %s recursively without changing the source", (key) => {
    const source = {
      forward_items: [{ refermsg: { [key]: "fixture-secret", title: "Delivery", svrid: 9223372036854775806n } }],
    };
    expect(publicExport(source)).toEqual({
      forward_items: [{ refermsg: { title: "Delivery", svrid: "9223372036854775806" } }],
    });
    expect(source.forward_items[0]!.refermsg[key]).toBe("fixture-secret");
  });

  it.each([
    '<msg><img aeskey="fixture-secret" /></msg>',
    "<msg><img aeskey='fixture-secret' /></msg>",
    "<msg><appattach><aeskey><![CDATA[fixture-secret]]></aeskey></appattach></msg>",
    "<recordinfo><cdnthumbkey>fixture-secret</cdnthumbkey></recordinfo>",
    "<msg><recordxml><![CDATA[<cdndatakey>fixture-secret</cdndatakey>]]></recordxml></msg>",
    "&lt;img aeskey=&quot;fixture-secret&quot; /&gt;",
    "&amp;lt;img aeskey=&amp;quot;fixture-secret&amp;quot; /&amp;gt;",
    '&#60;img aeskey="fixture-secret" /&#62;',
    '&#x3c;img aeskey="fixture-secret" /&#x3e;',
    '<img aeskey="fixture-secret',
    "https://example.test/media?aeskey=fixture-secret",
    '{"aeskey":"fixture-secret"}',
  ])("withholds serialized credentials: %s", (content_raw) => {
    expect(publicExport({ content_raw })).toEqual({ content_raw: "[Media credentials omitted]" });
  });

  it("preserves readable text, links, metadata and XML without media credentials", () => {
    const source = {
      text: "  Ship 12 units by Friday.\n保留换行  ",
      title: "What does aeskey mean?",
      message_content: "<msg><appmsg><title>production.pdf</title></appmsg></msg>",
      url: "https://example.test/doc?a=1&b=2",
      md5: "a".repeat(32),
      width: 32,
      duration_ms: 1200,
      unknown: [false, null, 1.5],
    };
    expect(publicExport(source)).toEqual(source);
  });
});
