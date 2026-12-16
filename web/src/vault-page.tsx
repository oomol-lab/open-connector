import type { ReactNode, SubmitEvent } from "react";

import { useTranslate } from "@embra/i18n/react";
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { apiDelete, apiGet, apiPost, apiPut } from "./api";
import { formatDate } from "./model";
import { Badge, EmptyState, FormStatus, InlineError } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type VaultScope = "personal" | "work";
export type VaultProviderKind = "cloudflare_vault" | "infisical" | "doppler";
export type VaultUpstreamProviderKind = "infisical" | "doppler";
export type VaultScopeFilter = "all" | VaultScope;

export interface VaultStatus {
  encryptionConfigured: boolean;
  keySource: "vault_master_key" | "encryption_key" | "none";
  scopes: VaultScope[];
}

export interface VaultKeyMetadata {
  name: string;
  scope: VaultScope;
  provider: VaultProviderKind;
  updated_at: string;
  hint: string;
  description?: string;
}

export interface VaultUpstreamConfigSummary {
  scope: VaultScope;
  provider: VaultUpstreamProviderKind;
  configured: boolean;
  tokenHint: string;
  workspaceId?: string;
  environment?: string;
  secretPath?: string;
  project?: string;
  config?: string;
  baseUrl: string;
  label?: string;
  updated_at: string;
}

interface KeyDraft {
  mode: "create" | "rotate";
  scope: VaultScope;
  name: string;
  value: string;
  description: string;
}

interface UpstreamDraft {
  scope: VaultScope;
  provider: VaultUpstreamProviderKind;
  serviceToken: string;
  workspaceId: string;
  environment: string;
  secretPath: string;
  project: string;
  config: string;
  baseUrl: string;
  label: string;
  hasExistingToken: boolean;
}

const VAULT_SCOPES: readonly VaultScope[] = ["personal", "work"];

export function filterVaultKeys(
  keys: readonly VaultKeyMetadata[],
  scopeFilter: VaultScopeFilter,
  query: string,
): VaultKeyMetadata[] {
  const normalized = query.trim().toLowerCase();
  return keys.filter((item) => {
    if (scopeFilter !== "all" && item.scope !== scopeFilter) {
      return false;
    }
    if (!normalized) {
      return true;
    }
    return [item.name, item.scope, item.provider, item.description ?? "", item.hint]
      .join(" ")
      .toLowerCase()
      .includes(normalized);
  });
}

export function VaultPage(): ReactNode {
  const t = useTranslate();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [keys, setKeys] = useState<VaultKeyMetadata[]>([]);
  const [upstreams, setUpstreams] = useState<VaultUpstreamConfigSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<VaultScopeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [keyDraft, setKeyDraft] = useState<KeyDraft | null>(null);
  const [showKeyValue, setShowKeyValue] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<VaultKeyMetadata | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [upstreamDraft, setUpstreamDraft] = useState<UpstreamDraft | null>(null);
  const [showUpstreamToken, setShowUpstreamToken] = useState(false);
  const [upstreamSaving, setUpstreamSaving] = useState(false);
  const [upstreamError, setUpstreamError] = useState<string | null>(null);

  const [disconnectScope, setDisconnectScope] = useState<VaultScope | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [testingScope, setTestingScope] = useState<VaultScope | null>(null);

  const loadVault = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [nextStatus, keysResponse, upstreamsResponse] = await Promise.all([
        apiGet<VaultStatus>("/api/vault/status"),
        apiGet<{ items: VaultKeyMetadata[] }>("/api/vault/keys"),
        apiGet<{ items: VaultUpstreamConfigSummary[] }>("/api/vault/upstreams"),
      ]);
      setStatus(nextStatus);
      setKeys(keysResponse.items ?? []);
      setUpstreams(upstreamsResponse.items ?? []);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t("vault.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  const filteredKeys = useMemo(() => filterVaultKeys(keys, scopeFilter, searchQuery), [keys, scopeFilter, searchQuery]);

  const scopeCounts = useMemo(
    () => ({
      all: keys.length,
      personal: keys.filter((item) => item.scope === "personal").length,
      work: keys.filter((item) => item.scope === "work").length,
    }),
    [keys],
  );

  const upstreamByScope = useMemo(() => {
    const map = new Map<VaultScope, VaultUpstreamConfigSummary>();
    for (const item of upstreams) {
      map.set(item.scope, item);
    }
    return map;
  }, [upstreams]);

  const encryptionReady = status?.encryptionConfigured ?? true;

  function openCreateKeyDialog(): void {
    setKeyError(null);
    setShowKeyValue(false);
    setKeyDraft({
      mode: "create",
      scope: scopeFilter === "work" ? "work" : "personal",
      name: "",
      value: "",
      description: "",
    });
  }

  function openRotateKeyDialog(item: VaultKeyMetadata): void {
    setKeyError(null);
    setShowKeyValue(false);
    setKeyDraft({
      mode: "rotate",
      scope: item.scope,
      name: item.name,
      value: "",
      description: item.description ?? "",
    });
  }

  async function submitKey(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!keyDraft) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      await apiPut<{ item: VaultKeyMetadata }>("/api/vault/keys", {
        scope: keyDraft.scope,
        name: keyDraft.name.trim(),
        value: keyDraft.value,
        description: keyDraft.description.trim() || undefined,
      });
      toast.success(
        keyDraft.mode === "rotate"
          ? t("vault.keyRotated", { name: keyDraft.name.trim() })
          : t("vault.keySaved", { name: keyDraft.name.trim() }),
      );
      setKeyDraft(null);
      await loadVault();
    } catch (error) {
      setKeyError(error instanceof Error ? error.message : t("vault.saveKeyFailed"));
    } finally {
      setKeySaving(false);
    }
  }

  async function confirmDeleteKey(): Promise<void> {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiDelete(
        `/api/vault/keys/${encodeURIComponent(deleteTarget.scope)}/${encodeURIComponent(deleteTarget.name)}`,
      );
      toast.success(t("vault.keyDeleted", { name: deleteTarget.name }));
      setDeleteTarget(null);
      await loadVault();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("vault.deleteKeyFailed"));
    } finally {
      setDeleting(false);
    }
  }

  function openUpstreamDialog(scope: VaultScope): void {
    const existing = upstreamByScope.get(scope);
    setUpstreamError(null);
    setShowUpstreamToken(false);
    setUpstreamDraft({
      scope,
      provider: existing?.provider ?? "infisical",
      serviceToken: "",
      workspaceId: existing?.workspaceId ?? "",
      environment: existing?.environment ?? (scope === "work" ? "prod" : "dev"),
      secretPath: existing?.secretPath ?? "/",
      project: existing?.project ?? "",
      config: existing?.config ?? "",
      baseUrl: existing?.baseUrl ?? "",
      label: existing?.label ?? "",
      hasExistingToken: Boolean(existing?.configured),
    });
  }

  async function submitUpstream(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!upstreamDraft) return;
    setUpstreamSaving(true);
    setUpstreamError(null);
    try {
      await apiPut<{ item: VaultUpstreamConfigSummary }>(`/api/vault/upstreams/${upstreamDraft.scope}`, {
        provider: upstreamDraft.provider,
        serviceToken: upstreamDraft.serviceToken.trim() || undefined,
        workspaceId: upstreamDraft.provider === "infisical" ? upstreamDraft.workspaceId.trim() : undefined,
        environment: upstreamDraft.provider === "infisical" ? upstreamDraft.environment.trim() : undefined,
        secretPath: upstreamDraft.provider === "infisical" ? upstreamDraft.secretPath.trim() || "/" : undefined,
        project: upstreamDraft.provider === "doppler" ? upstreamDraft.project.trim() || undefined : undefined,
        config: upstreamDraft.provider === "doppler" ? upstreamDraft.config.trim() || undefined : undefined,
        baseUrl: upstreamDraft.baseUrl.trim() || undefined,
        label: upstreamDraft.label.trim() || undefined,
      });
      toast.success(t("vault.upstreamSaved", { scope: upstreamDraft.scope }));
      setUpstreamDraft(null);
      await loadVault();
    } catch (error) {
      setUpstreamError(error instanceof Error ? error.message : t("vault.saveUpstreamFailed"));
    } finally {
      setUpstreamSaving(false);
    }
  }

  async function confirmDisconnectUpstream(): Promise<void> {
    if (!disconnectScope) return;
    setDisconnecting(true);
    try {
      await apiDelete(`/api/vault/upstreams/${disconnectScope}`);
      toast.success(t("vault.upstreamRemoved", { scope: disconnectScope }));
      setDisconnectScope(null);
      await loadVault();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("vault.removeUpstreamFailed"));
    } finally {
      setDisconnecting(false);
    }
  }

  async function testUpstream(scope: VaultScope): Promise<void> {
    setTestingScope(scope);
    try {
      const result = await apiPost<{ ok: true; keyCount: number; provider: string }>(
        `/api/vault/upstreams/${scope}/test`,
        {},
      );
      toast.success(t("vault.upstreamTestPassed", { count: result.keyCount, scope }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("vault.upstreamTestFailed"));
    } finally {
      setTestingScope(null);
    }
  }

  function providerLabel(provider: VaultProviderKind): string {
    if (provider === "infisical") return "Infisical";
    if (provider === "doppler") return "Doppler";
    return t("vault.providers.cloudflare");
  }

  function scopeLabel(scope: VaultScope): string {
    return scope === "work" ? t("vault.scopes.work") : t("vault.scopes.personal");
  }

  function keySourceLabel(source: VaultStatus["keySource"]): string {
    if (source === "vault_master_key") return "OOMOL_CONNECT_VAULT_MASTER_KEY";
    if (source === "encryption_key") return "OOMOL_CONNECT_ENCRYPTION_KEY";
    return t("vault.encryptionUnconfigured");
  }

  return (
    <div className="page-stack vault-page">
      {loadError ? <InlineError message={loadError} /> : null}

      {status && !status.encryptionConfigured ? (
        <section className="vault-banner vault-banner-warning" role="alert">
          <ShieldAlert size={18} aria-hidden="true" />
          <div className="vault-banner-copy">
            <strong>{t("vault.encryptionRequiredTitle")}</strong>
            <p>{t("vault.encryptionRequiredDescription")}</p>
          </div>
        </section>
      ) : null}

      <section className="vault-status-strip">
        <div className="vault-status-meta">
          <div className="vault-status-pill">
            {encryptionReady ? (
              <ShieldCheck size={15} className="vault-icon-ok" aria-hidden="true" />
            ) : (
              <ShieldAlert size={15} className="vault-icon-warn" aria-hidden="true" />
            )}
            <span>{encryptionReady ? t("vault.encryptionActive") : t("vault.encryptionDisabled")}</span>
          </div>
          {status ? <code className="vault-key-source">{keySourceLabel(status.keySource)}</code> : null}
          <span className="vault-isolation-note">{t("vault.isolationNotice")}</span>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadVault()} disabled={loading}>
          {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          {t("common.refresh")}
        </Button>
      </section>

      <section className="vault-panel">
        <div className="vault-panel-header">
          <div className="vault-panel-title">
            <h2>{t("vault.keysTitle")}</h2>
            <p>{t("vault.keysDescription")}</p>
          </div>
          <Button size="sm" onClick={openCreateKeyDialog} disabled={!encryptionReady}>
            <Plus size={15} />
            {t("vault.addKey")}
          </Button>
        </div>

        <div className="vault-controls">
          <ToggleGroup
            type="single"
            value={scopeFilter}
            onValueChange={(value) => {
              if (value === "all" || value === "personal" || value === "work") {
                setScopeFilter(value);
              }
            }}
            variant="outline"
            size="sm"
            aria-label={t("vault.scopeFilterLabel")}
          >
            <ToggleGroupItem value="all">{t("vault.filters.all", { count: scopeCounts.all })}</ToggleGroupItem>
            <ToggleGroupItem value="personal">
              {t("vault.filters.personal", { count: scopeCounts.personal })}
            </ToggleGroupItem>
            <ToggleGroupItem value="work">{t("vault.filters.work", { count: scopeCounts.work })}</ToggleGroupItem>
          </ToggleGroup>

          <div className="vault-search-box">
            <Search size={14} className="vault-search-icon" aria-hidden="true" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t("vault.searchPlaceholder")}
              aria-label={t("vault.searchPlaceholder")}
              className="vault-search-input"
            />
          </div>
        </div>

        {loading && keys.length === 0 ? (
          <div className="vault-loading">
            <Loader2 size={16} className="spin" />
            <span>{t("common.loadingRuntimeData")}</span>
          </div>
        ) : filteredKeys.length === 0 ? (
          <div className="vault-empty-wrap">
            <EmptyState
              icon={<Lock size={20} />}
              title={keys.length === 0 ? t("vault.emptyTitle") : t("vault.noMatchTitle")}
              description={keys.length === 0 ? t("vault.emptyDescription") : t("vault.noMatchDescription")}
            />
          </div>
        ) : (
          <div className="vault-key-list" role="list">
            {filteredKeys.map((item) => (
              <div className="vault-key-row" role="listitem" key={`${item.scope}:${item.name}`}>
                <div className="vault-key-identity">
                  <code className="vault-key-name">{item.name}</code>
                  {item.description ? <span className="vault-key-desc">{item.description}</span> : null}
                </div>

                <div className="vault-key-badges">
                  <Badge tone={item.scope === "work" ? "warning" : undefined}>{scopeLabel(item.scope)}</Badge>
                  <Badge>{providerLabel(item.provider)}</Badge>
                </div>

                <div className="vault-key-meta">
                  <code className="vault-key-hint" aria-label={t("vault.maskedValueLabel")}>
                    {item.hint}
                  </code>
                  <span className="vault-key-updated">{formatDate(item.updated_at)}</span>
                </div>

                <div className="vault-key-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openRotateKeyDialog(item)}
                    disabled={!encryptionReady}
                  >
                    <RotateCw size={14} />
                    {t("vault.rotate")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteTarget(item)}
                    aria-label={t("vault.deleteKeyAria", { name: item.name })}
                  >
                    <Trash2 size={14} />
                    {t("vault.delete")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="vault-panel">
        <div className="vault-panel-header">
          <div className="vault-panel-title">
            <h2>{t("vault.upstreamsTitle")}</h2>
            <p>{t("vault.upstreamsDescription")}</p>
          </div>
        </div>

        <div className="vault-upstream-grid">
          {VAULT_SCOPES.map((scope) => {
            const upstream = upstreamByScope.get(scope);
            const isTesting = testingScope === scope;
            return (
              <article className="vault-upstream-card" key={scope}>
                <div className="vault-upstream-card-head">
                  <div className="vault-upstream-scope">
                    <Cloud size={16} aria-hidden="true" />
                    <strong>{scopeLabel(scope)}</strong>
                    <Badge tone={upstream ? "success" : undefined}>
                      {upstream ? providerLabel(upstream.provider) : t("vault.providers.cloudflare")}
                    </Badge>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openUpstreamDialog(scope)}
                    disabled={!encryptionReady}
                  >
                    <Settings2 size={14} />
                    {upstream ? t("vault.editUpstream") : t("vault.configureUpstream")}
                  </Button>
                </div>

                {upstream ? (
                  <div className="vault-upstream-details">
                    <div className="vault-upstream-kv">
                      <span>{t("vault.fields.tokenHint")}</span>
                      <code>{upstream.tokenHint}</code>
                    </div>
                    {upstream.provider === "infisical" ? (
                      <>
                        <div className="vault-upstream-kv">
                          <span>{t("vault.fields.workspaceId")}</span>
                          <code>{upstream.workspaceId}</code>
                        </div>
                        <div className="vault-upstream-kv">
                          <span>{t("vault.fields.environment")}</span>
                          <code>
                            {upstream.environment} ({upstream.secretPath ?? "/"})
                          </code>
                        </div>
                      </>
                    ) : (
                      <>
                        {upstream.project ? (
                          <div className="vault-upstream-kv">
                            <span>{t("vault.fields.project")}</span>
                            <code>{upstream.project}</code>
                          </div>
                        ) : null}
                        {upstream.config ? (
                          <div className="vault-upstream-kv">
                            <span>{t("vault.fields.config")}</span>
                            <code>{upstream.config}</code>
                          </div>
                        ) : null}
                      </>
                    )}
                    <div className="vault-upstream-kv">
                      <span>{t("vault.fields.baseUrl")}</span>
                      <code>{upstream.baseUrl}</code>
                    </div>

                    <div className="vault-upstream-actions">
                      <Button variant="outline" size="sm" onClick={() => void testUpstream(scope)} disabled={isTesting}>
                        {isTesting ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                        {t("vault.testConnection")}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setDisconnectScope(scope)}>
                        <Unplug size={14} />
                        {t("vault.removeUpstream")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="vault-upstream-fallback">
                    {t("vault.upstreamNotConfigured", { scope: scopeLabel(scope) })}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <Dialog open={keyDraft !== null} onOpenChange={(open) => !open && setKeyDraft(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>
              {keyDraft?.mode === "rotate" ? t("vault.rotateModalTitle") : t("vault.addModalTitle")}
            </DialogTitle>
            <DialogDescription>
              {keyDraft?.mode === "rotate" ? t("vault.rotateModalDescription") : t("vault.addModalDescription")}
            </DialogDescription>
          </DialogHeader>
          {keyDraft ? (
            <form className="form-grid" onSubmit={(event) => void submitKey(event)}>
              <div className="field">
                <Label htmlFor="vault-key-scope">{t("vault.fields.scope")}</Label>
                <Select
                  value={keyDraft.scope}
                  disabled={keyDraft.mode === "rotate"}
                  onValueChange={(value) => setKeyDraft({ ...keyDraft, scope: value as VaultScope })}
                >
                  <SelectTrigger id="vault-key-scope">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="personal">{t("vault.scopes.personal")}</SelectItem>
                    <SelectItem value="work">{t("vault.scopes.work")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="field">
                <Label htmlFor="vault-key-name">{t("vault.fields.name")}</Label>
                <Input
                  id="vault-key-name"
                  value={keyDraft.name}
                  disabled={keyDraft.mode === "rotate"}
                  onChange={(event) => setKeyDraft({ ...keyDraft, name: event.target.value })}
                  placeholder="OPENAI_API_KEY"
                  autoComplete="off"
                  required
                />
              </div>

              <div className="field">
                <Label htmlFor="vault-key-value">{t("vault.fields.value")}</Label>
                <div className="vault-secret-input-wrap">
                  <Input
                    id="vault-key-value"
                    type={showKeyValue ? "text" : "password"}
                    value={keyDraft.value}
                    onChange={(event) => setKeyDraft({ ...keyDraft, value: event.target.value })}
                    placeholder={t("vault.fields.valuePlaceholder")}
                    autoComplete="new-password"
                    required
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="vault-secret-toggle"
                    aria-label={showKeyValue ? t("vault.hideValue") : t("vault.showValue")}
                    onClick={() => setShowKeyValue((prev) => !prev)}
                  >
                    {showKeyValue ? <EyeOff size={15} /> : <Eye size={15} />}
                  </Button>
                </div>
                <small>{t("vault.fields.valueHelp")}</small>
              </div>

              <div className="field">
                <Label htmlFor="vault-key-desc">{t("vault.fields.description")}</Label>
                <Input
                  id="vault-key-desc"
                  value={keyDraft.description}
                  onChange={(event) => setKeyDraft({ ...keyDraft, description: event.target.value })}
                  placeholder={t("vault.fields.descriptionPlaceholder")}
                  autoComplete="off"
                />
              </div>

              {keyError ? <FormStatus message={keyError} /> : null}

              <div className="vault-dialog-actions">
                <Button type="button" variant="outline" onClick={() => setKeyDraft(null)} disabled={keySaving}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={keySaving || !keyDraft.name.trim() || !keyDraft.value}>
                  {keySaving ? <Loader2 size={14} className="spin" /> : null}
                  {keyDraft.mode === "rotate" ? t("vault.rotateSubmit") : t("vault.addSubmit")}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>{t("vault.deleteModalTitle")}</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? t("vault.deleteModalDescription", { name: deleteTarget.name, scope: scopeLabel(deleteTarget.scope) })
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="vault-dialog-actions">
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              {t("common.cancel")}
            </Button>
            <Button type="button" variant="destructive" onClick={() => void confirmDeleteKey()} disabled={deleting}>
              {deleting ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />}
              {t("vault.deleteConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={upstreamDraft !== null} onOpenChange={(open) => !open && setUpstreamDraft(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>
              {upstreamDraft ? t("vault.upstreamModalTitle", { scope: scopeLabel(upstreamDraft.scope) }) : ""}
            </DialogTitle>
            <DialogDescription>{t("vault.upstreamModalDescription")}</DialogDescription>
          </DialogHeader>
          {upstreamDraft ? (
            <form className="form-grid" onSubmit={(event) => void submitUpstream(event)}>
              <div className="field">
                <Label htmlFor="vault-upstream-provider">{t("vault.fields.provider")}</Label>
                <Select
                  value={upstreamDraft.provider}
                  onValueChange={(value) =>
                    setUpstreamDraft({
                      ...upstreamDraft,
                      provider: value as VaultUpstreamProviderKind,
                      baseUrl: "",
                    })
                  }
                >
                  <SelectTrigger id="vault-upstream-provider">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="infisical">Infisical Cloud</SelectItem>
                    <SelectItem value="doppler">Doppler Cloud</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="field">
                <Label htmlFor="vault-upstream-token">{t("vault.fields.serviceToken")}</Label>
                <div className="vault-secret-input-wrap">
                  <Input
                    id="vault-upstream-token"
                    type={showUpstreamToken ? "text" : "password"}
                    value={upstreamDraft.serviceToken}
                    onChange={(event) => setUpstreamDraft({ ...upstreamDraft, serviceToken: event.target.value })}
                    placeholder={
                      upstreamDraft.hasExistingToken
                        ? t("vault.fields.serviceTokenKeepPlaceholder")
                        : upstreamDraft.provider === "infisical"
                          ? "st...."
                          : "dp.st...."
                    }
                    autoComplete="new-password"
                    required={!upstreamDraft.hasExistingToken}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="vault-secret-toggle"
                    aria-label={showUpstreamToken ? t("vault.hideValue") : t("vault.showValue")}
                    onClick={() => setShowUpstreamToken((prev) => !prev)}
                  >
                    {showUpstreamToken ? <EyeOff size={15} /> : <Eye size={15} />}
                  </Button>
                </div>
              </div>

              {upstreamDraft.provider === "infisical" ? (
                <>
                  <div className="field">
                    <Label htmlFor="vault-infisical-workspace">{t("vault.fields.workspaceId")}</Label>
                    <Input
                      id="vault-infisical-workspace"
                      value={upstreamDraft.workspaceId}
                      onChange={(event) => setUpstreamDraft({ ...upstreamDraft, workspaceId: event.target.value })}
                      placeholder="65f1a2..."
                      required
                    />
                  </div>
                  <div className="vault-field-row">
                    <div className="field">
                      <Label htmlFor="vault-infisical-env">{t("vault.fields.environment")}</Label>
                      <Input
                        id="vault-infisical-env"
                        value={upstreamDraft.environment}
                        onChange={(event) => setUpstreamDraft({ ...upstreamDraft, environment: event.target.value })}
                        placeholder="prod"
                        required
                      />
                    </div>
                    <div className="field">
                      <Label htmlFor="vault-infisical-path">{t("vault.fields.secretPath")}</Label>
                      <Input
                        id="vault-infisical-path"
                        value={upstreamDraft.secretPath}
                        onChange={(event) => setUpstreamDraft({ ...upstreamDraft, secretPath: event.target.value })}
                        placeholder="/"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="vault-field-row">
                  <div className="field">
                    <Label htmlFor="vault-doppler-project">{t("vault.fields.project")}</Label>
                    <Input
                      id="vault-doppler-project"
                      value={upstreamDraft.project}
                      onChange={(event) => setUpstreamDraft({ ...upstreamDraft, project: event.target.value })}
                      placeholder={t("vault.fields.optionalForServiceToken")}
                    />
                  </div>
                  <div className="field">
                    <Label htmlFor="vault-doppler-config">{t("vault.fields.config")}</Label>
                    <Input
                      id="vault-doppler-config"
                      value={upstreamDraft.config}
                      onChange={(event) => setUpstreamDraft({ ...upstreamDraft, config: event.target.value })}
                      placeholder={t("vault.fields.optionalForServiceToken")}
                    />
                  </div>
                </div>
              )}

              <div className="field">
                <Label htmlFor="vault-upstream-baseurl">{t("vault.fields.baseUrlOptional")}</Label>
                <Input
                  id="vault-upstream-baseurl"
                  value={upstreamDraft.baseUrl}
                  onChange={(event) => setUpstreamDraft({ ...upstreamDraft, baseUrl: event.target.value })}
                  placeholder={
                    upstreamDraft.provider === "infisical" ? "https://us.infisical.com" : "https://api.doppler.com"
                  }
                />
              </div>

              {upstreamError ? <FormStatus message={upstreamError} /> : null}

              <div className="vault-dialog-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setUpstreamDraft(null)}
                  disabled={upstreamSaving}
                >
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={upstreamSaving}>
                  {upstreamSaving ? <Loader2 size={14} className="spin" /> : null}
                  {t("vault.saveUpstream")}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={disconnectScope !== null} onOpenChange={(open) => !open && setDisconnectScope(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>{t("vault.removeUpstreamTitle")}</DialogTitle>
            <DialogDescription>
              {disconnectScope ? t("vault.removeUpstreamDescription", { scope: scopeLabel(disconnectScope) }) : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="vault-dialog-actions">
            <Button type="button" variant="outline" onClick={() => setDisconnectScope(null)} disabled={disconnecting}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void confirmDisconnectUpstream()}
              disabled={disconnecting}
            >
              {disconnecting ? <Loader2 size={14} className="spin" /> : <Unplug size={14} />}
              {t("vault.removeUpstreamConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
