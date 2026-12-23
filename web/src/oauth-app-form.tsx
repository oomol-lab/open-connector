import type { AuthDefinition, CredentialField, OAuthClientSetup, OAuthConfig, ProviderDefinition } from "./model";
import type { ReactNode, SubmitEvent } from "react";

import { useTranslate } from "@embra/i18n/react";
import { ExternalLink, Settings, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { apiDelete, apiPut } from "./api";
import { CredentialInput } from "./credential-input";
import { OAuthSourceForm } from "./saas-project-settings";
import { FormStatus } from "./shared-ui";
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
      <DialogContent className="max-h-[calc(100svh-2rem)] max-w-[min(560px,calc(100vw-2rem))] overflow-y-auto sm:max-w-[min(560px,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>{t("saas.settingsTitle", { name: props.provider.displayName })}</DialogTitle>
          <DialogDescription>{t("saas.settingsDescription")}</DialogDescription>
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

function EditableOAuthAppForm(props: OAuthAppFormProps): ReactNode {
  const t = useTranslate();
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
    <form className="form-grid" onSubmit={(event) => void submit(event)}>
      {options ? (
        <>
          <Label className="field">
            <span>{t("providers.oauthClientSettings.googleClient")}</span>
            <select
              className="h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm"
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
                  {item.name} · {item.clientId}
                </option>
              ))}
              <option value="">{t("providers.oauthClientSettings.newGoogleClient")}</option>
            </select>
          </Label>
          {selected ? (
            <div className="grid gap-1 rounded-md border bg-muted/40 p-3 text-sm">
              <code className="break-all text-xs">{selected.clientId}</code>
              {selected.services.length ? (
                <p>{t("providers.oauthClientSettings.usedBy", { services: selected.services.join(", ") })}</p>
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
              {selected.id.startsWith("env:") ? <p>{t("providers.oauthClientSettings.managedByEnvironment")}</p> : null}
              {canRotate && !legacy ? <p>{t("providers.oauthClientSettings.rotateHint")}</p> : null}
            </div>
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
      {callback ? (
        <Label className="field">
          <span>{t("providers.oauthClientSettings.callbackUrl")}</span>
          <Input className="font-mono text-xs" value={callback} readOnly />
        </Label>
      ) : null}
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
          {sameClient ? <small>{t("providers.oauthClientSettings.storedSecretHint")}</small> : null}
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
      <div className="button-row">
        <Button type="submit">
          <Settings size={16} />
          {t(configured ? "providers.buttons.updateOAuthClient" : "providers.buttons.saveOAuthClient")}
        </Button>
        {configured ? (
          <Button variant="outline" type="button" onClick={() => void reset()}>
            <Trash2 size={16} />
            {t("providers.buttons.resetOAuthClient")}
          </Button>
        ) : null}
      </div>
      {status ? <FormStatus message={status} /> : null}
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
