import type { OptionalOAuthScopes } from "./oauth-scope-access";
import type { ReactNode } from "react";

import { useTranslate } from "@embra/i18n/react";
import { ChevronRight } from "lucide-react";
import { useRef } from "react";

export type ChangeScopes = (scopes: string[], selected: boolean, shiftKey?: boolean) => void;

interface ScopeCheckboxProps {
  /** Scopes the checkbox stands for. It is mixed while only some of them are selected. */
  scopes: string[];
  selected: ReadonlySet<string>;
  /** Accessible name. Omit when a label element already names the checkbox. */
  label?: string;
  onChange: ChangeScopes;
}

interface OAuthScopePickerProps {
  scopes: OptionalOAuthScopes;
  selected: ReadonlySet<string>;
  onChange: ChangeScopes;
}

const accessLevels = ["read", "write"] as const;

/**
 * Makes a Shift-click change every checkbox from the last clicked one to this one.
 * `rows` holds the scopes of each checkbox in the order shown.
 */
export function useShiftRange(rows: string[][], onChange: ChangeScopes): ChangeScopes {
  const lastClicked = useRef("");
  return (scopes, selected, shiftKey) => {
    const from = rows.findIndex((row) => row.includes(lastClicked.current));
    const to = rows.findIndex((row) => row.includes(scopes[0]!));
    lastClicked.current = scopes[0]!;
    onChange(shiftKey && from >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).flat() : scopes, selected);
  };
}

export function ScopeCheckbox({ scopes, selected, label, onChange }: ScopeCheckboxProps): ReactNode {
  const count = scopes.filter((scope) => selected.has(scope)).length;
  const checked = count === scopes.length;
  return (
    <input
      type="checkbox"
      className="size-4 shrink-0 accent-primary"
      aria-label={label}
      checked={checked}
      ref={(input) => {
        if (input) input.indeterminate = count > 0 && !checked;
      }}
      onChange={({ nativeEvent }) =>
        onChange(scopes, !checked, nativeEvent instanceof MouseEvent && nativeEvent.shiftKey)
      }
    />
  );
}

/** One checkbox for read access, one for everything that may change data, and the single scopes folded below. */
export function OAuthScopePicker({ scopes, selected, onChange }: OAuthScopePickerProps): ReactNode {
  const t = useTranslate();
  const groups = accessLevels.filter((access) => scopes[access].length > 0);
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-[13px] font-semibold">{t("providers.permissions.title")}</legend>
      {groups.map((access) => (
        <label
          key={access}
          className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md border px-3 text-sm hover:bg-muted/50"
        >
          <ScopeCheckbox scopes={scopes[access]} selected={selected} onChange={onChange} />
          {t(`providers.permissions.${access}`)}
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {scopes[access].filter((scope) => selected.has(scope)).length}/{scopes[access].length}
          </span>
        </label>
      ))}
      <details className="group min-w-0">
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
          {t("providers.permissions.individual")}
        </summary>
        <ScopeList scopes={scopes} selected={selected} onChange={onChange} />
      </details>
    </fieldset>
  );
}

export function ScopeList({ scopes, selected, onChange }: OAuthScopePickerProps): ReactNode {
  const t = useTranslate();
  const changeRange = {
    read: useShiftRange(
      scopes.read.map((scope) => [scope]),
      onChange,
    ),
    write: useShiftRange(
      scopes.write.map((scope) => [scope]),
      onChange,
    ),
  };
  return (
    <div className="grid max-h-72 gap-x-6 gap-y-4 overflow-y-auto py-2 sm:grid-cols-2">
      {accessLevels.map((access) =>
        scopes[access].length > 0 ? (
          <fieldset key={access} className="grid min-w-0 content-start gap-2">
            <legend className="mb-2 text-sm text-muted-foreground">{t(`providers.permissions.${access}`)}</legend>
            {scopes[access].map((scope) => (
              <label key={scope} title={scope} className="flex items-start gap-3 text-sm select-none">
                <ScopeCheckbox scopes={[scope]} selected={selected} onChange={changeRange[access]} />
                <code className="min-w-0 text-xs leading-4 wrap-anywhere">{scopeLabel(scope)}</code>
              </label>
            ))}
          </fieldset>
        ) : null,
      )}
    </div>
  );
}

/** Drops the address that providers such as Google put in front of the permission name. */
function scopeLabel(scope: string): string {
  return scope.replace(/^https?:\/\/[^/]+\/(auth\/)?/, "") || scope;
}
