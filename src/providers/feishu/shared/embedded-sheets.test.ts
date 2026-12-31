import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../../core/validation.ts";
import { createFeishuDocsActionHandlers } from "./docs-runtime.ts";
import { createFeishuSheetsActions } from "./sheets-actions.ts";
import { createFeishuSheetsActionHandlers } from "./sheets-runtime.ts";

const actions = createFeishuSheetsActions("feishu_app_bot");
function accepts(name: string, input: Record<string, unknown>) {
  return validateActionInput(
    actions.find((action) => action.id === "feishu_app_bot." + name)!,
    input,
  ).valid;
}
const first = '<sheet sheet-id="s1" token="bookA"></sheet>';
const second = '<sheet token="bookB" sheet-id="s2"/>';
const example = '<sheet token="demo" sheet-id="sample"/>';
const reference = { spreadsheetId: "bookA", sheetId: "s1" };

describe("embedded Feishu sheets", () => {
  it.each([
    ["markdown", [first, "", "```xml", example, "```", "", "`" + example + "`", "", second].join("\n")],
    ["markdown", [first, "", second, "```xml", example, "```"].join("\n")],
    ["markdown", [first, "", second, "`" + example + "`"].join("\n")],
    ["markdown", first + "<CODE>" + example + "</code>" + second],
    ["markdown", first + "<pre>a<br>b" + example + "</pre>" + second],
    ["markdown", first + '<code><img src="a"/><BR/>' + example + "</code>" + second],
    ["xml", "<doc><CODE>" + first + "</CODE>" + second + "</doc>"],
    ["xml", "<doc>" + first + "<code>" + example + "</code>" + second + "</doc>"],
  ])("preserves %s content and skips code examples", async (format, content) => {
    const docs = createFeishuDocsActionHandlers(async () => ({ document: { content, revision_id: 7 } }));
    expect(await docs.fetch_document!({ documentId: "doc", format })).toEqual({
      document: { content, revision_id: 7, embeddedSheets: [reference, { spreadsheetId: "bookB", sheetId: "s2" }] },
    });
  });
  it("leaves documents without complete embeds unchanged", async () => {
    const document = { content: '<sheet token="partial"/>' };
    const docs = createFeishuDocsActionHandlers(async () => ({ document }));
    expect(await docs.fetch_document!({ documentId: "doc" })).toEqual({ document });
  });
  it("keeps workbook and sheet selectors independent", () => {
    const cells = { ...reference, ranges: ["A1"] };
    expect(accepts("get_cells", cells)).toBe(true);
    expect(accepts("get_cells", reference)).toBe(false);
    expect(accepts("get_cells", { ...reference, ranges: [] })).toBe(false);
    expect(accepts("get_cells", { spreadsheetId: "a", ranges: ["A1"] })).toBe(false);
    expect(accepts("get_cells", { spreadsheetToken: "a", sheetName: "Tab", ranges: ["A1"] })).toBe(true);
    expect(accepts("get_cells", { ...cells, sheetName: "Tab" })).toBe(false);
    expect(accepts("get_cells", { ...cells, spreadsheetToken: "a" })).toBe(false);
    expect(accepts("get_cells", { sheetId: "s1", ranges: ["A1"] })).toBe(false);
    expect(accepts("get_workbook", { spreadsheetId: "a" })).toBe(true);
    expect(accepts("get_workbook", { spreadsheetToken: "a" })).toBe(true);
    expect(accepts("get_workbook", { spreadsheetId: "a", spreadsheetToken: "a" })).toBe(false);
    expect(accepts("get_workbook", {})).toBe(false);
  });
  it("sends the same read requests for both workbook identifiers", async () => {
    const sheets = createFeishuSheetsActionHandlers(async (input) => ({ ...input }));
    for (const field of ["spreadsheetId", "spreadsheetToken"]) {
      const input = { [field]: "bookA" };
      const path = "/sheet_ai/v2/spreadsheets/bookA/tools/invoke_read";
      expect(await sheets.get_workbook!(input)).toMatchObject({
        workbook: { path, body: { input: '{"excel_id":"bookA"}' } },
      });
      const { result } = await sheets.get_cells!({ ...input, sheetId: "s1", ranges: ["A1"] });
      expect(result).toMatchObject({ path, body: { input: expect.stringContaining('"excel_id":"bookA"') } });
    }
  });
});
