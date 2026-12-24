import type { AppData, AuthDefinition, ConnectionRecord, OAuthConfig, ProviderDefinition } from "./model";
import type { OptionalOAuthScopes } from "./oauth-scope-access";
import type { ChangeScopes } from "./oauth-scope-picker";
import type { ReactNode, SubmitEvent } from "react";

import { useLang, useTranslate } from "@embra/i18n/react";
import { ChevronDown, ExternalLink, ListChecks } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { apiPost } from "./api";
import { googleServiceName } from "./oauth-app-form";
import { optionalOAuthScopes } from "./oauth-scope-access";
import { ScopeCheckbox, ScopeList, useShiftRange } from "./oauth-scope-picker";
import {
  createOAuthPopupFeatures,
  isProviderLocallyAvailable,
  startOAuthRefreshPolling,
  validateNewConnectionName,
} from "./providers-page";
import { FormStatus, ProviderIcon } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface ConnectServicesProps {
  data: AppData;
  onRefresh(): void;
}

interface ConnectServicesFormProps {
  groups: ConnectableGroup[];
  connections: ConnectionRecord[];
  onRefresh(): void;
  onConnected(): void;
}

interface ServiceRowProps {
  item: ConnectableService;
  selected: ReadonlySet<string>;
  replaces: boolean;
  onChange: ChangeScopes;
  /** Handles the read and write checkboxes of the row, where Shift extends the click over other rows. */
  onChangeRange: Record<(typeof accessLevels)[number], ChangeScopes>;
}

interface PermissionCellProps {
  label: string;
  permissions: string[];
  selected: ReadonlySet<string>;
  onChange: ChangeScopes;
}

interface SignIn {
  state: string;
  services: string[];
}

interface BatchPreview {
  planId: string;
  groups: { services: string[]; requestedScopes: string[]; renewal: boolean }[];
}

interface StartedBatch {
  authorizationUrl: string;
  signIns: SignIn[];
}

interface ConnectProgress {
  batch: StartedBatch;
  /** Sign-ins of earlier attempts, with the services that connected. */
  earlier: SignIn[];
}

export interface ConnectableService {
  provider: ProviderDefinition;
  /** Permissions behind the read and write checkboxes, qualified by service. */
  permissions: OptionalOAuthScopes;
  /** Scopes sent with every selection. */
  basicScopes: string[];
}

export interface ConnectableGroup {
  key: string;
  /** Candidate services only. The server checks client compatibility before consent. */
  vendor?: string;
  services: ConnectableService[];
}

/** Stands for all permissions of a provider that has no scopes to choose from. */
const fullAccess = "*";
const accessLevels = ["read", "write"] as const;
const rowClassName = "grid min-h-11 grid-cols-[minmax(0,1fr)_3.5rem_4.5rem_2rem] items-center gap-2 px-3 py-2";

/** Ref that shows an element once, when it appears. It must keep its identity, or every render would scroll again. */
function showOnMount(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: "nearest" });
}

export function permissionOf(service: string, scope: string): string {
  return `${service} ${scope}`;
}

/** Services with a registered OAuth app, grouped by the sign-in they can share. */
export function listConnectableGroups(data: Pick<AppData, "providers" | "oauthConfigs">): ConnectableGroup[] {
  const shared = new Map<string, ConnectableGroup>();
  const separate: ConnectableService[] = [];
  const providers = new Map(data.providers.map((provider) => [provider.service, provider]));
  for (const config of data.oauthConfigs) {
    const provider = providers.get(config.service);
    const auth = provider?.auth.find((auth) => auth.type === "oauth2");
    const ready = config.configured && !config.missingFields?.length && config.oauthSource?.mode !== "saas";
    if (!provider || !auth || !ready || !isProviderLocallyAvailable(provider)) continue;
    const service = toConnectableService(provider, auth, config);
    if (config.auth?.sharedAuthorization !== "google-workspace-v1") {
      separate.push(service);
      continue;
    }
    const vendor = "Google";
    const key = config.auth.sharedAuthorization;
    const group = shared.get(key) ?? { key, vendor, services: [] };
    group.services.push(service);
    shared.set(key, group);
  }
  const groups = [...shared.values()].filter((group) => {
    if (group.services.length > 1) return true;
    separate.push(...group.services);
    return false;
  });
  if (separate.length > 0) groups.push({ key: "separate", services: separate });
  return groups.map((group) => ({
    ...group,
    services: group.services.toSorted((a, b) => a.provider.displayName.localeCompare(b.provider.displayName)),
  }));
}

function toConnectableService(
  provider: ProviderDefinition,
  auth: Extract<AuthDefinition, { type: "oauth2" }>,
  config: OAuthConfig,
): ConnectableService {
  const scopes = config.effectiveScopes ?? auth.scopes;
  const optional =
    auth.supportsScopeSelection === false ? { read: [], write: [] } : optionalOAuthScopes(scopes, auth.requiredScopes);
  const choices = [...optional.read, ...optional.write];
  const qualify = (values: string[]): string[] => values.map((scope) => permissionOf(provider.service, scope));
  return {
    provider,
    permissions: { read: qualify(optional.read), write: qualify(choices.length > 0 ? optional.write : [fullAccess]) },
    basicScopes: scopes.filter((scope) => !choices.includes(scope)),
  };
}

/** Every service with a selected permission, with the scopes to request for it. */
export function selectedServices(
  groups: ConnectableGroup[],
  selected: ReadonlySet<string>,
): { service: string; authorizationOptionIds?: string[] }[] {
  return groups.flatMap((group) =>
    group.services.flatMap(({ provider: { service }, permissions, basicScopes }) => {
      const scopes = [...permissions.read, ...permissions.write]
        .filter((permission) => selected.has(permission))
        .map((permission) => permission.slice(service.length + 1));
      if (scopes.length === 0) return [];
      return [{ service, authorizationOptionIds: scopes[0] === fullAccess ? undefined : [...basicScopes, ...scopes] }];
    }),
  );
}

/** Connects several services from one browser window, with the permissions the user checks. */
export function ConnectServices({ data, onRefresh }: ConnectServicesProps): ReactNode {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const groups = listConnectableGroups(data);
  if (groups.flatMap((group) => group.services).length < 2) return null;
  return (
    <>
      <Button variant="outline" type="button" onClick={() => setOpen(true)}>
        <ListChecks size={16} />
        {t("providers.connectServices.title")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("providers.connectServices.title")}</DialogTitle>
            <DialogDescription>{t("providers.connectServices.description")}</DialogDescription>
          </DialogHeader>
          <ConnectServicesForm
            groups={groups}
            connections={data.connections}
            onRefresh={onRefresh}
            onConnected={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function SharedReconnect({
  services,
  name,
  onRefresh,
  onCancel,
  onSeparate,
}: {
  services: string[];
  name: string;
  onRefresh(): void;
  onCancel(): void;
  onSeparate(): void;
}): ReactNode {
  const t = useTranslate();
  const locale = useLang();
  const [preview, setPreview] = useState<BatchPreview>();
  const [pending, setPending] = useState(false);
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (url) return startOAuthRefreshPolling(onRefresh);
  }, [url, onRefresh]);
  async function submit() {
    setPending(true);
    setError(undefined);
    setUrl(undefined);
    const path = "/api/oauth/authorizations/batch";
    try {
      if (!preview) {
        const result = await apiPost<BatchPreview>(path + "/preview", {
          connectionName: name,
          services: services.map((service) => ({ service })),
          sharedGroups: [services],
        });
        if (!result.groups[0]?.renewal) throw new Error(t("providers.connectionMessages.failed"));
        setPreview(result);
        return;
      }
      const batch = await apiPost<StartedBatch>(path, { planId: preview.planId });
      setPreview(undefined);
      setUrl(batch.authorizationUrl);
      window.open(batch.authorizationUrl, "oomol_connect_oauth", createOAuthPopupFeatures(window));
    } catch (error) {
      setPreview(undefined);
      setError(error instanceof Error ? error.message : t("providers.connectionMessages.failed"));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="connection-form form-grid">
      <div className="grid gap-2 text-sm">
        <strong>{new Intl.ListFormat(locale).format(services.map(googleServiceName))}</strong>
        <p>{t("providers.connectServices.renewHint")}</p>
        {preview ? (
          <section className="grid gap-2 rounded-md border p-3">
            <p>{t("providers.connectServices.sharedPermissions")}</p>
            {preview.groups[0]!.requestedScopes.map((scope) => (
              <code className="text-xs wrap-anywhere" key={scope}>
                {scope}
              </code>
            ))}
          </section>
        ) : null}
        {error ? <FormStatus message={error} /> : null}
        {url ? (
          <a className="underline" href={url} target="_blank" rel="noreferrer">
            {t("saas.pending")}
          </a>
        ) : null}
      </div>
      <div className="button-row">
        <Button disabled={pending} variant="outline" onClick={onCancel}>
          {t("providers.buttons.cancel")}
        </Button>
        <Button disabled={pending} variant="outline" onClick={onSeparate}>
          {t("providers.connectServices.reconnectOnly", { name: googleServiceName(services[0]!) })}
        </Button>
        <Button disabled={pending} onClick={() => void submit()}>
          {t(preview ? "providers.connectServices.confirm" : "providers.connectServices.renewGroup")}
        </Button>
      </div>
    </div>
  );
}

function ConnectServicesForm({ groups, connections, onRefresh, onConnected }: ConnectServicesFormProps): ReactNode {
  const t = useTranslate();
  const locale = useLang();
  const nameId = useId();
  const [connectionName, setConnectionName] = useState("default");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [share, setShare] = useState(false);
  const [preview, setPreview] = useState<BatchPreview>();
  const [started, setStarted] = useState<ConnectProgress>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const nameError = validateNewConnectionName(connectionName, []);
  const isConnected = (service: string): boolean =>
    connections.some(
      (item) =>
        item.service === service && item.authType !== "no_auth" && item.connectionName === connectionName.trim(),
    );
  const signIns = started ? [...started.earlier, ...started.batch.signIns] : [];
  const completed = signIns
    .map(({ state, services }) => ({
      state,
      services: services.filter((service) =>
        connections.some(
          (item) =>
            item.service === service &&
            item.connectionName === connectionName.trim() &&
            item.oauthAuthorizationId === state,
        ),
      ),
    }))
    .filter((signIn) => signIn.services.length > 0);
  const connected = completed.flatMap((signIn) => signIn.services);
  const firstSignInDone = connections.some((item) => item.oauthAuthorizationId === started?.batch.signIns[0]?.state);
  // After a sign-in that failed or was cancelled, connecting again continues with the remaining services.
  const services = selectedServices(groups, selected).filter(({ service }) => !connected.includes(service));
  const sharedServices = groups
    .filter((group) => group.vendor)
    .flatMap((group) => group.services.map((row) => row.provider.service))
    .filter((service) => services.some((s) => s.service === service) && !isConnected(service));
  const canShare = sharedServices.length > 1;
  const displayNames = new Map(
    groups.flatMap((group) => group.services.map(({ provider }) => [provider.service, provider.displayName] as const)),
  );
  const serviceNames = (ids: string[]) =>
    new Intl.ListFormat(locale).format(ids.map((id) => displayNames.get(id) ?? id));
  const eligibleServices = sharedServices.join(",");
  useEffect(() => {
    setShare(false);
    setPreview(undefined);
  }, [eligibleServices]);
  const finished = connected.length > 0 && services.length === 0;

  // The completion page reports only the last sign-in, so also look when the user comes back earlier.
  useEffect(() => {
    if (!started) return;
    let stopPolling = startOAuthRefreshPolling(onRefresh);
    const restartPolling = (): void => {
      stopPolling();
      stopPolling = startOAuthRefreshPolling(onRefresh);
    };
    window.addEventListener("focus", restartPolling);
    return () => {
      stopPolling();
      window.removeEventListener("focus", restartPolling);
    };
  }, [started]);

  useEffect(() => {
    if (!finished) return;
    toast.success(t("providers.connectServices.done"));
    onConnected();
  }, [finished]);

  function change(permissions: string[], on: boolean): void {
    const changed = permissions.filter((permission) => selected.has(permission) !== on);
    const next = new Set(selected);
    for (const permission of changed) {
      if (on) next.add(permission);
      else next.delete(permission);
    }
    setSelected(next);
    setPreview(undefined);
    setShare(false);
    // A service with new permissions has to connect again, even when it is already connected.
    const changedServices = new Set(changed.map((permission) => permission.split(" ")[0]));
    const forgetChanged = (items: SignIn[]): SignIn[] =>
      items.map((item) => ({ ...item, services: item.services.filter((service) => !changedServices.has(service)) }));
    setStarted(
      started && {
        batch: { ...started.batch, signIns: forgetChanged(started.batch.signIns) },
        earlier: forgetChanged(started.earlier),
      },
    );
  }

  const rows = groups.flatMap((group) => group.services);
  const changeRange = {
    read: useShiftRange(
      rows.map((item) => item.permissions.read),
      change,
    ),
    write: useShiftRange(
      rows.map((item) => item.permissions.write),
      change,
    ),
  };

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    try {
      const path = "/api/oauth/authorizations/batch";
      const input = { services, connectionName: connectionName.trim() };
      if (share && canShare && !preview) {
        setPreview(await apiPost<BatchPreview>(path + "/preview", { ...input, sharedGroups: [sharedServices] }));
        return;
      }
      const batch = await apiPost<StartedBatch>(path, preview ? { planId: preview.planId } : input);
      setPreview(undefined);
      setShare(false);
      setStarted({ batch, earlier: completed });
      window.open(batch.authorizationUrl, "oomol_connect_oauth", createOAuthPopupFeatures(window));
    } catch (error) {
      setPreview(undefined);
      setError(error instanceof Error ? error.message : t("providers.connectionMessages.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        <div className="grid gap-2">
          <Label htmlFor={nameId}>{t("providers.connectionName")}</Label>
          <Input
            id={nameId}
            maxLength={64}
            value={connectionName}
            aria-invalid={nameError !== undefined}
            aria-describedby={nameError ? `${nameId}-error` : undefined}
            onChange={(event) => {
              setConnectionName(event.target.value);
              setPreview(undefined);
              setShare(false);
              setStarted(undefined);
            }}
          />
          {nameError ? (
            <small id={`${nameId}-error`} className="field-error">
              {t(`providers.connectionNameErrors.${nameError}`)}
            </small>
          ) : null}
        </div>
        <div className="max-h-[45vh] min-w-0 overflow-y-auto rounded-md border text-sm">
          <div
            className={cn(rowClassName, "sticky -top-px z-10 border-b bg-popover text-muted-foreground")}
            aria-hidden
          >
            <span>{t("providers.connectServices.service")}</span>
            {accessLevels.map((access) => (
              <span key={access} className="text-center">
                {t(`providers.permissions.${access}`)}
              </span>
            ))}
          </div>
          {groups.map(({ key, vendor, services }) => {
            const title = vendor ? vendor : t("providers.connectServices.separateSignIns");
            return (
              <section key={key} aria-label={title} className="not-last:border-b">
                <div className={cn(rowClassName, "bg-muted/50 font-medium")}>
                  <span>{title}</span>
                  {accessLevels.map((access) => (
                    <PermissionCell
                      key={access}
                      label={`${title}: ${t(`providers.permissions.${access}`)}`}
                      permissions={services.flatMap((item) => item.permissions[access])}
                      selected={selected}
                      onChange={change}
                    />
                  ))}
                </div>
                {services.map((item) => (
                  <ServiceRow
                    key={item.provider.service}
                    item={item}
                    selected={selected}
                    replaces={isConnected(item.provider.service)}
                    onChange={change}
                    onChangeRange={changeRange}
                  />
                ))}
              </section>
            );
          })}
        </div>
        {canShare ? (
          <label className="grid cursor-pointer grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1 text-sm">
            <span className="flex h-5 items-center">
              <input
                type="checkbox"
                className="m-0 size-4 shrink-0 cursor-pointer accent-primary"
                checked={share}
                onChange={(event) => {
                  setShare(event.target.checked);
                  setPreview(undefined);
                }}
              />
            </span>
            <span className="font-medium leading-5">{t("providers.connectServices.share")}</span>
            <span className="col-start-2 text-[13px] leading-5 text-muted-foreground">
              {t("providers.connectServices.shareHint", { services: serviceNames(sharedServices) })}
            </span>
          </label>
        ) : null}
        {preview ? (
          <section ref={showOnMount} className="grid gap-2 rounded-md border p-3 text-sm">
            <p>{t("providers.connectServices.sharedPermissions")}</p>
            {preview.groups.map((group) => (
              <div key={group.services[0]}>
                <strong>{serviceNames(group.services)}</strong>
                {group.requestedScopes.map((scope) => (
                  <code className="block text-xs wrap-anywhere" key={scope}>
                    {scope}
                  </code>
                ))}
              </div>
            ))}
          </section>
        ) : null}
        <Button className="justify-self-start" type="submit" disabled={services.length === 0 || !!nameError}>
          <ExternalLink size={16} />
          {preview
            ? t("providers.connectServices.confirm")
            : share && canShare
              ? t("providers.connectServices.preview")
              : t("providers.connectServices.submit", { count: services.length })}
        </Button>
        {started && !finished ? (
          <>
            <FormStatus
              message={t("providers.connectServices.progress", {
                connected: connected.length,
                total: connected.length + services.length,
              })}
            />
            {!firstSignInDone ? (
              <a
                ref={showOnMount}
                className="text-sm underline"
                href={started.batch.authorizationUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("saas.pending")}
              </a>
            ) : null}
          </>
        ) : null}
        {error ? <FormStatus message={error} /> : null}
      </fieldset>
    </form>
  );
}

function ServiceRow({ item, selected, replaces, onChange, onChangeRange }: ServiceRowProps): ReactNode {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const { provider, permissions } = item;
  const { service, displayName } = provider;
  const toScope = (permission: string): string => permission.slice(service.length + 1);
  const hasChoices = !permissions.write.includes(permissionOf(service, fullAccess));
  return (
    <div className="border-t">
      <div className={rowClassName}>
        <span className="flex min-w-0 items-center gap-3">
          <ProviderIcon provider={provider} />
          <span className="grid min-w-0">
            {displayName}
            {replaces ? (
              <small className="text-muted-foreground">{t("providers.connectServices.replaces")}</small>
            ) : null}
          </span>
        </span>
        {accessLevels.map((access) => (
          <PermissionCell
            key={access}
            label={`${displayName}: ${t(`providers.permissions.${access}`)}`}
            permissions={permissions[access]}
            selected={selected}
            onChange={onChangeRange[access]}
          />
        ))}
        {hasChoices ? (
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-expanded={expanded}
            aria-label={`${displayName}: ${t("providers.permissions.individual")}`}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronDown className={expanded ? "rotate-180" : undefined} />
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <div className="px-3 pb-2">
          <ScopeList
            scopes={{ read: permissions.read.map(toScope), write: permissions.write.map(toScope) }}
            selected={new Set([...selected].filter((key) => key.startsWith(`${service} `)).map(toScope))}
            onChange={(scopes, on) =>
              onChange(
                scopes.map((scope) => permissionOf(service, scope)),
                on,
              )
            }
          />
        </div>
      ) : null}
    </div>
  );
}

function PermissionCell(props: PermissionCellProps): ReactNode {
  return (
    <span className="flex justify-center">
      {props.permissions.length > 0 ? (
        <ScopeCheckbox
          label={props.label}
          scopes={props.permissions}
          selected={props.selected}
          onChange={props.onChange}
        />
      ) : null}
    </span>
  );
}
