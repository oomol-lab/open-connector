import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { provider } from "./definition.ts";

describe("doubao_seedream actions", () => {
  it("accepts prompts up to 5000 characters and rejects longer prompts", () => {
    const action = provider.actions.find((item) => item.id === "doubao_seedream.generate_image");
    expect(action).toBeDefined();

    expect(validateActionInput(action!, { prompt: "a".repeat(5000) }).valid).toBe(true);

    const rejected = validateActionInput(action!, { prompt: "a".repeat(5001) });
    expect(rejected.valid).toBe(false);
    expect(rejected.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          keyword: "maxLength",
          instanceLocation: "#/prompt",
        }),
      ]),
    );
  });
});
