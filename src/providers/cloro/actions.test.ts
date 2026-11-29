import { expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { cloroEndpointByName } from "./actions.ts";

it.each([
  ["CN", false],
  ["RU", false],
  ["US", true],
] as const)("validates country %s for synchronous and asynchronous Meta AI requests", (country, valid) => {
  const payload = { prompt: "Hello", country };
  const task = { taskType: "META_AI", payload };
  const accepts = (name: string, input: unknown) =>
    validateActionInput(cloroEndpointByName.get(name)!.action, input).valid;

  expect(accepts("monitor_meta_ai", payload)).toBe(valid);
  expect(accepts("create_task", task)).toBe(valid);
  expect(accepts("create_batch_tasks", { tasks: [task] })).toBe(valid);
  expect(accepts("monitor_gemini", payload)).toBe(true);
});
