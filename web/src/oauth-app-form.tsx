import type { AuthDefinition, CredentialField, OAuthClientSetup, OAuthConfig, ProviderDefinition } from "./model";
import type { ReactNode, SubmitEvent } from "react";

import { useLang, useTranslate } from "@embra/i18n/react";
import { useClipboard } from "foxact/use-clipboard";
import { Check, ChevronDown, Copy, ExternalLink, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { apiDelete, apiPut } from "./api";
import { CredentialInput } from "./credential-input";
import { OAuthSourceForm } from "./saas-project-settings";
import { FormStatus, ProviderIcon } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface OAuthAppFormProps {
  provider: ProviderDefinition;
  auth: Extract<AuthDefinition, { type: "oauth2" }>;
  config?: OAuthConfig;
  onRefresh(): void;
  onSaved?(): void;
  onCancel?(): void;
}

interface OAuthAppDialogProps extends OAuthAppFormProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

interface OAuthClientConfigFormInput {
  clientId: string;
  clientSecret: string;
  fields: CredentialField[];
  values: Record<string, string>;
  clearedSecrets: Record<string, boolean>;
  config?: OAuthConfig;
}

interface OAuthClientConfigRequest extends ClientConfigFieldValues {
  clientId: string;
  clientSecret: string | undefined;
  requestedScopes: string[] | undefined;
}

export function OAuthAppDialog(props: OAuthAppDialogProps): ReactNode {
  const t = useTranslate();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[calc(100svh-2rem)] grid-cols-1 gap-5 overflow-y-auto sm:max-w-[540px] sm:p-6">
        <DialogHeader className="flex-row items-center gap-3 pr-6">
          <ProviderIcon provider={props.provider} large />
          <div className="grid min-w-0 gap-1.5">
            <DialogTitle className="leading-snug">
              {t("saas.settingsTitle", { name: props.provider.displayName })}
            </DialogTitle>
            <DialogDescription>{t("saas.settingsDescription")}</DialogDescription>
          </div>
        </DialogHeader>
        <OAuthSourceForm
          service={props.provider.service}
          config={props.config}
          onRefresh={props.onRefresh}
          localConfiguration={
            <OAuthAppForm
              provider={props.provider}
              auth={props.auth}
              config={props.config}
              onRefresh={props.onRefresh}
              onCancel={() => props.onOpenChange(false)}
              onSaved={() => {
                props.onSaved?.();
                props.onOpenChange(false);
              }}
            />
          }
        />
      </DialogContent>
    </Dialog>
  );
}

export function OAuthAppForm(props: OAuthAppFormProps): ReactNode {
  const t = useTranslate();
  if (props.config?.configSource === "environment") {
    return (
      <div className="form-grid">
        <p>{t("providers.oauthClientSettings.managedByEnvironment")}</p>
        <Label className="field">
          <span>{t("providers.oauthClientSettings.clientId")}</span>
          <Input value={props.config.clientId ?? ""} readOnly />
        </Label>
        {props.config.expectedRedirectUri ? (
          <Label className="field">
            <span>{t("providers.oauthClientSettings.callbackUrl")}</span>
            <Input className="font-mono text-xs" value={props.config.expectedRedirectUri} readOnly />
          </Label>
        ) : null}
      </div>
    );
  }
  return <EditableOAuthAppForm {...props} />;
}

export function googleServiceName(service: string): string {
  switch (service) {
    case "gmail":
      return "Gmail";
    case "googledrive":
      return "Google Drive";
    case "googlesheets":
      return "Google Sheets";
    default:
      return service;
  }
}

function CopyableValue({ label, value }: { label: string; value: string }): ReactNode {
  const t = useTranslate();
  const { copy, copied } = useClipboard();
  const action = t(copied ? "oauthClients.secret.copied" : "oauthClients.secret.copy");
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <span className="text-[13px] font-semibold">{label}</span>
      <div className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/30 py-1 pr-1 pl-3 focus-within:ring-2 focus-within:ring-ring/40">
        <input
          readOnly
          aria-label={label}
          title={value}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 truncate bg-transparent font-mono text-xs outline-none focus:text-clip"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={action}
          aria-label={action + " " + label}
          onClick={() => void copy(value)}
        >
          {copied ? <Check className="text-emerald-600" /> : <Copy className="text-muted-foreground" />}
        </Button>
      </div>
    </div>
  );
}

function EditableOAuthAppForm(props: OAuthAppFormProps): ReactNode {
  const t = useTranslate();
  const locale = useLang();
  const configured = props.config?.configured ?? false;
  const clientConfigFields = useMemo(() => clientConfigFieldsFor(props.auth), [props.auth]);
  const [clientId, setClientId] = useState(() => props.config?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const options = props.config?.clientOptions;
  const initialRef = props.config?.clientRef ?? (!configured && options?.length === 1 ? options[0]!.id : "");
  const [selection, setSelection] = useState(initialRef);
  const [name, setName] = useState("Google · " + props.provider.displayName);
  const selected = options?.find((item) => item.id === selection);
  const current = selected && selected.id === props.config?.clientRef;
  const legacy = current && selected?.id.startsWith("legacy:");
  const editing = !selected || legacy;
  const canRotate = current && !selected.id.startsWith("env:");
  const callback = selected?.expectedRedirectUri ?? props.config?.expectedRedirectUri;
  const [extraValues, setExtraValues] = useState(() =>
    initialClientConfigFieldValues(clientConfigFields, props.config),
  );
  const [clearedSecrets, setClearedSecrets] = useState<Record<string, boolean>>({});
  const sameClient = configured && clientId.trim() == props.config?.clientId && (!options || !!legacy || !!canRotate);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setSelection(initialRef);
    setName("Google · " + props.provider.displayName);
    setClientId(props.config?.clientId ?? "");
    setClientSecret("");
    setClearedSecrets({});
    setExtraValues(initialClientConfigFieldValues(clientConfigFields, props.config));
    setStatus(null);
  }, [props.provider.service, props.config?.clientId, initialRef, clientConfigFields]);

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setStatus(t("providers.oauthClientSettings.saving"));
    try {
      await apiPut(
        `/api/oauth/configs/${props.provider.service}`,
        options
          ? {
              ...(selected && !legacy
                ? { clientRef: selected.id, clientId: selected.clientId }
                : { clientName: name, clientId }),
              clientSecret: clientSecret || undefined,
              requestedScopes: props.config?.requestedScopes ?? undefined,
            }
          : oauthClientConfigRequestBody({
              clientId,
              clientSecret,
              fields: clientConfigFields,
              values: extraValues,
              clearedSecrets,
              config: props.config,
            }),
      );
      setStatus(t("providers.oauthClientSettings.saved"));
      props.onRefresh();
      props.onSaved?.();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t("providers.oauthClientSettings.failed"));
    }
  }

  async function reset(): Promise<void> {
    setStatus(t("providers.oauthClientSettings.resetting"));
    try {
      await apiDelete(`/api/oauth/configs/${props.provider.service}`);
      setStatus(t("providers.oauthClientSettings.reset"));
      props.onRefresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t("providers.oauthClientSettings.resetFailed"));
    }
  }

  return (
    <form className="grid min-w-0 grid-cols-1 gap-4" onSubmit={(event) => void submit(event)}>
      {options ? (
        <>
          <div className="grid min-w-0 gap-2">
            <Label className="grid min-w-0 grid-cols-1 gap-2 text-[13px] font-semibold">
              {t("providers.oauthClientSettings.googleClient")}
              <div className="relative min-w-0">
                <select
                  className="h-9 w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-input bg-background pr-9 pl-3 text-sm font-medium shadow-console-sm focus-visible:ring-2 focus-visible:ring-ring/40"
                  value={selection}
                  onChange={(event) => {
                    const ref = event.target.value;
                    setSelection(ref);
                    setClientSecret("");
                    setClientId(ref === props.config?.clientRef ? (props.config?.clientId ?? "") : "");
                    setStatus(null);
                  }}
                >
                  {options.map((item) => (
                    <option key={item.id} value={item.id}>
                      {googleServiceName(item.name)}
                      {options.length > 1
                        ? " · " +
                          (item.clientId.length > 24
                            ? item.clientId.slice(0, 12) + "…" + item.clientId.split(".")[0]!.slice(-5)
                            : item.clientId)
                        : ""}
                    </option>
                  ))}
                  <option value="">{t("providers.oauthClientSettings.newGoogleClient")}</option>
                </select>
                <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
              </div>
            </Label>
            {selected ? (
              <div className="grid min-w-0 gap-1 text-[13px] leading-5 text-muted-foreground">
                {selected.services.length ? (
                  <p>
                    {t("providers.oauthClientSettings.usedBy", {
                      services: new Intl.ListFormat(locale).format(selected.services.map(googleServiceName)),
                    })}
                  </p>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={async () => {
                      if (!window.confirm(t("providers.oauthClientSettings.deleteClientConfirm"))) return;
                      try {
                        await apiDelete("/api/oauth/clients/" + encodeURIComponent(selected.id));
                        setSelection("");
                        setClientId("");
                        props.onRefresh();
                      } catch (error) {
                        setStatus(
                          error instanceof Error ? error.message : t("providers.oauthClientSettings.resetFailed"),
                        );
                      }
                    }}
                  >
                    {t("providers.oauthClientSettings.deleteClient")}
                  </Button>
                )}
                <p>{t("providers.oauthClientSettings.independentConsent")}</p>
                {selected.id.startsWith("env:") ? (
                  <p>{t("providers.oauthClientSettings.managedByEnvironment")}</p>
                ) : null}
              </div>
            ) : null}
          </div>
          {selected && !editing ? (
            <CopyableValue label={t("providers.oauthClientSettings.clientId")} value={selected.clientId} />
          ) : null}
          {editing ? (
            <Label className="field">
              <span>{t("providers.oauthClientSettings.clientName")}</span>
              <Input required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
            </Label>
          ) : null}
        </>
      ) : null}
      {editing && props.auth.clientSetup ? (
        <OAuthClientSetupSteps setup={props.auth.clientSetup} providerName={props.provider.displayName} />
      ) : null}
      {callback ? <CopyableValue label={t("providers.oauthClientSettings.callbackUrl")} value={callback} /> : null}
      {editing ? (
        <Label className="field">
          <span>{t("providers.oauthClientSettings.clientId")}</span>
          <Input value={clientId} onChange={(event) => setClientId(event.target.value)} required />
        </Label>
      ) : null}
      {(editing || canRotate) &&
      props.auth.clientFields?.some((field) => field.key === "clientSecret" && field.required) ? (
        <Label className="field">
          <span>{t("providers.oauthClientSettings.clientSecret")}</span>
          <Input
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            required={!sameClient || props.config?.missingFields?.includes("clientSecret")}
          />
          {sameClient ? (
            <small className="leading-5">
              {t(
                canRotate && !legacy && clientSecret
                  ? "providers.oauthClientSettings.rotateHint"
                  : "providers.oauthClientSettings.storedSecretHint",
              )}
            </small>
          ) : null}
        </Label>
      ) : null}
      {clientConfigFields.map((field) => {
        const storedSecret = sameClient && field.location === "secretExtra";
        return (
          <div key={field.key} className="grid gap-2">
            <CredentialInput
              field={{
                ...field,
                required: field.required && (!storedSecret || !!props.config?.missingFields?.includes(field.key)),
              }}
              value={extraValues[field.key] ?? ""}
              onChange={(value) => {
                setExtraValues((previous) => ({ ...previous, [field.key]: value }));
                setClearedSecrets((previous) => ({ ...previous, [field.key]: false }));
              }}
            />
            {storedSecret ? <small>{t("providers.oauthClientSettings.storedSecretHint")}</small> : null}
            {storedSecret && !field.required ? (
              <Label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!clearedSecrets[field.key]}
                  onChange={(event) => {
                    setClearedSecrets((previous) => ({ ...previous, [field.key]: event.target.checked }));
                    setExtraValues((previous) => ({ ...previous, [field.key]: "" }));
                  }}
                />
                {t("providers.oauthClientSettings.clearSecret", { name: field.label })}
              </Label>
            ) : null}
          </div>
        );
      })}
      {status ? <FormStatus message={status} /> : null}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2 border-t pt-4">
        {configured ? (
          <Button
            className="mr-auto text-muted-foreground max-sm:px-2"
            aria-label={t("providers.buttons.resetOAuthClient")}
            title={t("providers.buttons.resetOAuthClient")}
            variant="ghost"
            type="button"
            onClick={() => void reset()}
          >
            <Trash2 size={16} />
            <span className="hidden sm:inline">{t("providers.buttons.resetOAuthClient")}</span>
          </Button>
        ) : null}
        {props.onCancel ? (
          <Button variant="outline" type="button" onClick={props.onCancel}>
            {t("common.cancel")}
          </Button>
        ) : null}
        <Button type="submit">
          {t(configured ? "providers.buttons.updateOAuthClient" : "providers.buttons.saveOAuthClient")}
        </Button>
      </div>
    </form>
  );
}

function OAuthClientSetupSteps(props: { setup: OAuthClientSetup; providerName: string }): ReactNode {
  const t = useTranslate();
  return (
    <section className="rounded-md border bg-muted/40 p-3">
      <h4 className="mb-2 text-sm font-medium">{t("providers.oauthClientSettings.setupTitle")}</h4>
      <ol className="ml-4 list-decimal space-y-1 text-sm text-muted-foreground marker:text-muted-foreground">
        {props.setup.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {props.setup.docsUrl ? (
        <a
          className="mt-2 inline-flex items-center gap-1 text-sm underline underline-offset-3 hover:text-foreground"
          href={props.setup.docsUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          {t("providers.oauthClientSettings.setupDocsLink", { name: props.providerName })}
          <ExternalLink size={14} />
        </a>
      ) : null}
    </section>
  );
}

export function clientConfigFieldsFor(auth: AuthDefinition): CredentialField[] {
  return auth.type === "oauth2" ? (auth.clientFields ?? []).filter((field) => field.location !== undefined) : [];
}

export function initialClientConfigFieldValues(
  fields: CredentialField[],
  config: OAuthConfig | undefined,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.key] = config?.extra?.[field.key] ?? field.defaultValue ?? "";
  }
  return values;
}

export interface ClientConfigFieldValues {
  extra: Record<string, string>;
  secretExtra: Record<string, string>;
}

/** Preserve the same client's scope selection and omit unchanged secrets when saving the form. */
export function oauthClientConfigRequestBody(input: OAuthClientConfigFormInput): OAuthClientConfigRequest {
  const clientId = input.clientId.trim();
  const sameClient = clientId == input.config?.clientId;
  const { extra, secretExtra } = splitClientConfigFieldValues(input.fields, input.values);
  for (const key of Object.keys(secretExtra)) {
    if (!secretExtra[key]?.trim() && !input.clearedSecrets[key]) delete secretExtra[key];
  }
  return {
    clientId,
    clientSecret: input.clientSecret || undefined,
    requestedScopes: sameClient ? (input.config?.requestedScopes ?? undefined) : undefined,
    extra,
    secretExtra,
  };
}

export function splitClientConfigFieldValues(
  fields: CredentialField[],
  values: Record<string, string>,
): ClientConfigFieldValues {
  const extra: Record<string, string> = {};
  const secretExtra: Record<string, string> = {};
  for (const field of fields) {
    const target = field.location === "secretExtra" ? secretExtra : extra;
    target[field.key] = values[field.key] ?? "";
  }
  return { extra, secretExtra };
}
