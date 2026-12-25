import type { ChangeScopes } from "./oauth-scope-picker";
import type { ReactNode } from "react";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useShiftRange } from "./oauth-scope-picker";

function shiftRange(rows: string[][]) {
  const onChange = vi.fn<ChangeScopes>();
  let click: ChangeScopes = onChange;
  function Probe(): ReactNode {
    click = useShiftRange(rows, onChange);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return { click, onChange };
}

it("applies a Shift-click to every row from the last clicked one, in both directions", () => {
  const { click, onChange } = shiftRange([["a1", "a2"], ["b"], [], ["c"], ["d"]]);
  click(["b"], true, false);
  expect(onChange).toHaveBeenLastCalledWith(["b"], true);
  click(["d"], true, true);
  expect(onChange).toHaveBeenLastCalledWith(["b", "c", "d"], true);
  click(["a1", "a2"], false, true);
  expect(onChange).toHaveBeenLastCalledWith(["a1", "a2", "b", "c", "d"], false);
});

it("changes only the clicked row when Shift comes with the first click", () => {
  const { click, onChange } = shiftRange([[], ["a"], ["b"]]);
  click(["b"], true, true);
  expect(onChange).toHaveBeenLastCalledWith(["b"], true);
});
