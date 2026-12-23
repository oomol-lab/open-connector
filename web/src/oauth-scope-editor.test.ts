import type { OAuthAuthorizationOption } from "./model";
import type { ReactNode } from "react";

import { I18nProvider } from "@embra/i18n/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { createAppI18n } from "./i18n";
import { OAuthScopeEditor, useOAuthScopeSelection } from "./oauth-scope-editor";

function renderEditor(props: Omit<Parameters<typeof OAuthScopeEditor>[0], "selection">, selectedScopes: string[]) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n: createAppI18n("en") },
      createElement(OAuthScopeEditor, {
        ...props,
        selection: {
          selectedScopes,
          custom: true,
          setCustom: vi.fn(),
          setScopes: vi.fn(),
          toggleScope: vi.fn(),
        },
      }),
    ),
  );
}

it.each([
  { defaults: undefined, expected: ["openid", "email"] },
  { defaults: [], expected: ["openid", "email"] },
  {
    defaults: ["https://www.googleapis.com/auth/gmail.send", "openid"],
    expected: ["https://www.googleapis.com/auth/gmail.send", "openid", "email"],
  },
])("includes connection prerequisites in the displayed and submitted scopes: %j", ({ defaults, expected }) => {
  let selected: string[] = [];
  function Probe(): ReactNode {
    selected = useOAuthScopeSelection(defaults, ["openid", "email"]).selectedScopes;
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  expect(selected).toEqual(expected);
});

it.each([{ businessScopes: [] }, { businessScopes: ["https://www.googleapis.com/auth/gmail.send"] }])(
  "keeps identity permissions visible and non-removable in custom mode: %j",
  ({ businessScopes }) => {
    const requiredScopes = ["openid", "email"];
    const markup = renderEditor({ options: undefined, requiredScopes }, [...businessScopes, ...requiredScopes]);
    for (const scope of requiredScopes) {
      expect(markup).toContain(`title="${scope}"`);
      expect(markup).not.toContain(`Remove ${scope}`);
    }
    for (const scope of businessScopes) expect(markup).toContain(`Remove ${scope}`);
    expect(markup.includes("Only the basic permissions needed to connect will be requested.")).toBe(
      businessScopes.length == 0,
    );
  },
);

it("offers default scopes by access, without required scopes and extra permissions", () => {
  const read = "https://www.googleapis.com/auth/gmail.readonly";
  const write = "https://www.googleapis.com/auth/gmail.modify";
  const extra: OAuthAuthorizationOption = {
    id: "gmail.send",
    label: "Send mail",
    description: "Send mail.",
    required: false,
    defaultSelected: false,
    risk: "standard",
  };
  const markup = renderEditor(
    { options: [extra], defaultScopes: [read, write, extra.id, "openid"], requiredScopes: ["openid"] },
    [read, "openid"],
  );
  expect(markup.match(/<code[^>]*>[^<]*/g)?.map((code) => code.replace(/.*>/, ""))).toEqual([
    "gmail.readonly",
    "gmail.modify",
  ]);
  expect(markup).toContain("1/1");
  expect(markup).toContain("0/1");
});

it.each([
  { requiredScopes: [], selected: [], message: "No permissions are selected." },
  { requiredScopes: [], selected: ["offline_access"], message: "Only the basic permissions needed to connect" },
])("explains a request without optional permissions: %j", ({ requiredScopes, selected, message }) => {
  expect(renderEditor({ options: undefined, defaultScopes: ["posts:read"], requiredScopes }, selected)).toContain(
    message,
  );
});
