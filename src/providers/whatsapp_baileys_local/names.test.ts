import { expect, it } from "vitest";
import { senderNames } from "./names.ts";

it("uses WhatsApp's account-specific phone mapping and only supplies unambiguous names", () => {
  const phone = "12025550100@s.whatsapp.net",
    lid = "9991@lid",
    other = "9992@lid";
  const rows = [
    { id: lid, name: null },
    { id: phone, name: "Alex" },
    { id: other, name: "First" },
    { id: other, name: "Second" },
  ];
  const found = senderNames(rows, new Map(), [{ id: lid, phoneNumber: phone }], []);
  expect(found).toContainEqual({ id: lid, name: "Alex", phone: "+12025550100" });
  expect(found).toContainEqual({ id: phone, name: "Alex", phone: "+12025550100" });
  expect(found.some((s) => s.id === other)).toBe(false);
  expect(senderNames([{ id: lid, name: null }], new Map([[phone, "Saved contact"]]), [], [{ lid, pn: phone }])).toEqual(
    [{ id: lid, name: "Saved contact", phone: "+12025550100" }],
  );
});
