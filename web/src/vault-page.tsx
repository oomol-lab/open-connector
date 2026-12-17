import type { ReactNode, SubmitEvent } from "react";

import { useTranslate } from "@embra/i18n/react";
import {
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Layers,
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
  User,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "./api";
import { formatDate } from "./model";
import { Badge, EmptyState, FormStatus, InlineError } from "./shared-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type VaultScope = "personal" | "work";
export type VaultProviderKind = "cloudflare_vault" | "infisical" | "doppler";
export type VaultUpstreamProviderKind = "infisical" | "doppler";
export type VaultScopeFilter = "all" | VaultScope;

export type VaultSelection = { kind: "all" } | { kind: "scope"; scope: VaultScope; folder: string };

export interface VaultStatus {
  encryptionConfigured: boolean;
  keySource: "vault_master_key" | "encryption_key" | "none";
  scopes: VaultScope[];
}

export interface VaultKeyMetadata {
  name: string;
  scope: VaultScope;
  folder: string;
  provider: VaultProviderKind;
  updated_at: string;
  hint: string;
  description?: string;
}

export interface VaultFolderNode {
  scope: VaultScope;
  path: string;
  name: string;
  directCount: number;
  totalCount: number;
  children: VaultFolderNode[];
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
  folder: string;
  name: string;
  value: string;
  description: string;
}

interface MoveDraft {
  item: VaultKeyMetadata;
  folder: string;
}

interface NewFolderDraft {
  scope: VaultScope;
  path: string;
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
const CUSTOM_FOLDERS_STORAGE_KEY = "oomol_vault_custom_folders_v1";
const COPY_FEEDBACK_MS = 2_000;
const REVEAL_AUTO_HIDE_MS = 15_000;

/** Stable row identifier for a `(scope, folder, name)` key namespace entry. */
export function vaultKeyRowId(item: Pick<VaultKeyMetadata, "scope" | "folder" | "name">): string {
  return `${item.scope}\0${item.folder}\0${item.name}`;
}

async function writeTextWithFallback(text: string): Promise<void> {
  if (typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to execCommand fallback for browsers or contexts restricting async clipboard writes.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    const ok = document.execCommand("copy");
    if (!ok) {
      throw new Error("Clipboard write was blocked by the browser.");
    }
  } finally {
    textarea.value = "";
    textarea.remove();
  }
}

/** Normalize a user-entered folder path into clean slash-delimited segments ("" = scope root). */
export function normalizeFolderPath(raw: string): string {
  return raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

/** Backwards-compatible helper used by unit tests and scope filtering. */
export function filterVaultKeys(
  keys: readonly VaultKeyMetadata[],
  scopeFilter: VaultScopeFilter,
  query: string,
): VaultKeyMetadata[] {
  const selection: VaultSelection =
    scopeFilter === "all" ? { kind: "all" } : { kind: "scope", scope: scopeFilter, folder: "" };
  return filterVaultKeysBySelection(keys, selection, query);
}

/** Filter keys by the active folder-tree selection and search query. */
export function filterVaultKeysBySelection(
  keys: readonly VaultKeyMetadata[],
  selection: VaultSelection,
  query: string,
): VaultKeyMetadata[] {
  const normalized = query.trim().toLowerCase();
  return keys.filter((item) => {
    if (selection.kind === "scope") {
      if (item.scope !== selection.scope) {
        return false;
      }
      if (selection.folder) {
        const folder = item.folder || "";
        if (folder !== selection.folder && !folder.startsWith(`${selection.folder}/`)) {
          return false;
        }
      }
    }
    if (!normalized) {
      return true;
    }
    return [item.name, item.folder || "", item.scope, item.provider, item.description ?? "", item.hint]
      .join(" ")
      .toLowerCase()
      .includes(normalized);
  });
}

/** Build a sorted nested folder tree with recursive item counts for one scope. */
export function buildVaultFolderTree(
  keys: readonly VaultKeyMetadata[],
  scope: VaultScope,
  customFolders: readonly string[] = [],
): VaultFolderNode[] {
  interface MutableNode {
    scope: VaultScope;
    path: string;
    name: string;
    directCount: number;
    children: Map<string, MutableNode>;
  }

  const roots = new Map<string, MutableNode>();

  const ensurePath = (folderPath: string): MutableNode | undefined => {
    const clean = normalizeFolderPath(folderPath);
    if (!clean) return undefined;
    const segments = clean.split("/");
    let currentMap = roots;
    let currentPath = "";
    let node: MutableNode | undefined;
    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let existing = currentMap.get(segment);
      if (!existing) {
        existing = {
          scope,
          path: currentPath,
          name: segment,
          directCount: 0,
          children: new Map(),
        };
        currentMap.set(segment, existing);
      }
      node = existing;
      currentMap = existing.children;
    }
    return node;
  };

  for (const folder of customFolders) {
    ensurePath(folder);
  }

  for (const item of keys) {
    if (item.scope !== scope) continue;
    const node = ensurePath(item.folder || "");
    if (node) {
      node.directCount += 1;
    }
  }

  const finalize = (map: Map<string, MutableNode>): VaultFolderNode[] =>
    [...map.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((node) => {
        const children = finalize(node.children);
        const childTotal = children.reduce((sum, child) => sum + child.totalCount, 0);
        return {
          scope: node.scope,
          path: node.path,
          name: node.name,
          directCount: node.directCount,
          totalCount: node.directCount + childTotal,
          children,
        };
      });

  return finalize(roots);
}

/** Collect all unique normalized folder paths for a scope (from keys + custom folders). */
export function listKnownFoldersForScope(
  keys: readonly VaultKeyMetadata[],
  scope: VaultScope,
  customFolders: readonly string[] = [],
): string[] {
  const paths = new Set<string>();
  const addWithAncestors = (raw: string): void => {
    const clean = normalizeFolderPath(raw);
    if (!clean) return;
    const parts = clean.split("/");
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      paths.add(acc);
    }
  };
  for (const folder of customFolders) {
    addWithAncestors(folder);
  }
  for (const item of keys) {
    if (item.scope === scope && item.folder) {
      addWithAncestors(item.folder);
    }
  }
  return [...paths].sort((left, right) => left.localeCompare(right));
}

function readPersistedCustomFolders(): Record<VaultScope, string[]> {
  if (typeof window === "undefined") {
    return { personal: [], work: [] };
  }
  try {
    const raw = window.localStorage.getItem(CUSTOM_FOLDERS_STORAGE_KEY);
    if (!raw) return { personal: [], work: [] };
    const parsed = JSON.parse(raw) as Partial<Record<VaultScope, unknown>>;
    return {
      personal: Array.isArray(parsed.personal)
        ? parsed.personal
            .filter((v): v is string => typeof v === "string")
            .map(normalizeFolderPath)
            .filter(Boolean)
        : [],
      work: Array.isArray(parsed.work)
        ? parsed.work
            .filter((v): v is string => typeof v === "string")
            .map(normalizeFolderPath)
            .filter(Boolean)
        : [],
    };
  } catch {
    return { personal: [], work: [] };
  }
}

export function VaultPage(): ReactNode {
  const t = useTranslate();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [keys, setKeys] = useState<VaultKeyMetadata[]>([]);
  const [upstreams, setUpstreams] = useState<VaultUpstreamConfigSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selection, setSelection] = useState<VaultSelection>({ kind: "all" });
  const [searchQuery, setSearchQuery] = useState("");
  const [customFolders, setCustomFolders] = useState<Record<VaultScope, string[]>>(readPersistedCustomFolders);
  const [expandedScopes, setExpandedScopes] = useState<Record<VaultScope, boolean>>({ personal: true, work: true });
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(() => new Set());
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);

  const [newFolderDraft, setNewFolderDraft] = useState<NewFolderDraft | null>(null);
  const [newFolderError, setNewFolderError] = useState<string | null>(null);

  const [keyDraft, setKeyDraft] = useState<KeyDraft | null>(null);
  const [showKeyValue, setShowKeyValue] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [moveDraft, setMoveDraft] = useState<MoveDraft | null>(null);
  const [moveSaving, setMoveSaving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<VaultKeyMetadata | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [upstreamDraft, setUpstreamDraft] = useState<UpstreamDraft | null>(null);
  const [showUpstreamToken, setShowUpstreamToken] = useState(false);
  const [upstreamSaving, setUpstreamSaving] = useState(false);
  const [upstreamError, setUpstreamError] = useState<string | null>(null);

  const [disconnectScope, setDisconnectScope] = useState<VaultScope | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [testingScope, setTestingScope] = useState<VaultScope | null>(null);

  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<{ id: string; value: string } | null>(null);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  useEffect(() => {
    if (!revealedSecret) return;
    const timer = window.setTimeout(() => setRevealedSecret(null), REVEAL_AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [revealedSecret]);

  useEffect(() => {
    setRevealedSecret(null);
  }, [selection, searchQuery]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(CUSTOM_FOLDERS_STORAGE_KEY, JSON.stringify(customFolders));
    } catch {
      // Ignore storage quota errors in restricted browsing contexts.
    }
  }, [customFolders]);

  const loadVault = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setRevealedSecret(null);
    try {
      const [nextStatus, keysResponse, upstreamsResponse] = await Promise.all([
        apiGet<VaultStatus>("/api/vault/status"),
        apiGet<{ items: VaultKeyMetadata[] }>("/api/vault/keys"),
        apiGet<{ items: VaultUpstreamConfigSummary[] }>("/api/vault/upstreams"),
      ]);
      setStatus(nextStatus);
      setKeys((keysResponse.items ?? []).map((item) => ({ ...item, folder: item.folder ?? "" })));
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

  const filteredKeys = useMemo(
    () => filterVaultKeysBySelection(keys, selection, searchQuery),
    [keys, selection, searchQuery],
  );

  const scopeCounts = useMemo(
    () => ({
      all: keys.length,
      personal: keys.filter((item) => item.scope === "personal").length,
      work: keys.filter((item) => item.scope === "work").length,
    }),
    [keys],
  );

  const folderTrees = useMemo(
    () => ({
      personal: buildVaultFolderTree(keys, "personal", customFolders.personal),
      work: buildVaultFolderTree(keys, "work", customFolders.work),
    }),
    [keys, customFolders],
  );

  const knownFoldersByScope = useMemo(
    () => ({
      personal: listKnownFoldersForScope(keys, "personal", customFolders.personal),
      work: listKnownFoldersForScope(keys, "work", customFolders.work),
    }),
    [keys, customFolders],
  );

  const upstreamByScope = useMemo(() => {
    const map = new Map<VaultScope, VaultUpstreamConfigSummary>();
    for (const item of upstreams) {
      map.set(item.scope, item);
    }
    return map;
  }, [upstreams]);

  const encryptionReady = status?.encryptionConfigured ?? true;

  function selectTreeNode(next: VaultSelection): void {
    setSelection(next);
    setMobileFoldersOpen(false);
  }

  function toggleFolderExpanded(scope: VaultScope, path: string): void {
    const nodeKey = `${scope}:${path}`;
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(nodeKey)) {
        next.delete(nodeKey);
      } else {
        next.add(nodeKey);
      }
      return next;
    });
  }

  function openNewFolderDialog(): void {
    setNewFolderError(null);
    const defaultScope: VaultScope = selection.kind === "scope" ? selection.scope : "personal";
    const defaultPrefix = selection.kind === "scope" && selection.folder ? `${selection.folder}/` : "";
    setNewFolderDraft({ scope: defaultScope, path: defaultPrefix });
  }

  function submitNewFolder(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!newFolderDraft) return;
    const clean = normalizeFolderPath(newFolderDraft.path);
    if (!clean) {
      setNewFolderError(t("vault.folderInvalid"));
      return;
    }
    const segments = clean.split("/");
    const valid =
      clean.length <= 128 &&
      segments.length <= 6 &&
      segments.every((seg) => seg !== "." && seg !== ".." && /^[A-Za-z0-9._-]{1,64}$/.test(seg));
    if (!valid) {
      setNewFolderError(t("vault.folderInvalid"));
      return;
    }
    const targetScope = newFolderDraft.scope;
    setCustomFolders((prev) => {
      const existing = prev[targetScope];
      if (existing.includes(clean)) return prev;
      return { ...prev, [targetScope]: [...existing, clean].sort((a, b) => a.localeCompare(b)) };
    });
    setExpandedScopes((prev) => ({ ...prev, [targetScope]: true }));
    setSelection({ kind: "scope", scope: targetScope, folder: clean });
    setMobileFoldersOpen(false);
    setNewFolderDraft(null);
    toast.success(t("vault.folderCreated", { folder: clean }));
  }

  function openCreateKeyDialog(): void {
    setKeyError(null);
    setShowKeyValue(false);
    setKeyDraft({
      mode: "create",
      scope: selection.kind === "scope" ? selection.scope : "personal",
      folder: selection.kind === "scope" ? selection.folder : "",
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
      folder: item.folder || "",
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
      const normalizedFolder = normalizeFolderPath(keyDraft.folder);
      await apiPut<{ item: VaultKeyMetadata }>("/api/vault/keys", {
        scope: keyDraft.scope,
        folder: normalizedFolder,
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

  function openMoveDialog(item: VaultKeyMetadata): void {
    setMoveError(null);
    setMoveDraft({ item, folder: item.folder || "" });
  }

  async function submitMove(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!moveDraft) return;
    setMoveSaving(true);
    setMoveError(null);
    try {
      const normalizedFolder = normalizeFolderPath(moveDraft.folder);
      await apiPatch<{ item: VaultKeyMetadata }>(
        `/api/vault/keys/${encodeURIComponent(moveDraft.item.scope)}/${encodeURIComponent(moveDraft.item.name)}`,
        { fromFolder: moveDraft.item.folder, folder: normalizedFolder },
      );
      toast.success(
        t("vault.keyMoved", {
          name: moveDraft.item.name,
          folder: normalizedFolder || t("vault.folderRoot"),
        }),
      );
      setMoveDraft(null);
      await loadVault();
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : t("vault.moveKeyFailed"));
    } finally {
      setMoveSaving(false);
    }
  }

  async function confirmDeleteKey(): Promise<void> {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiDelete(
        `/api/vault/keys/${encodeURIComponent(deleteTarget.scope)}/${encodeURIComponent(deleteTarget.name)}?folder=${encodeURIComponent(deleteTarget.folder)}`,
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

  async function copyKeyValue(item: VaultKeyMetadata): Promise<void> {
    const id = vaultKeyRowId(item);
    setCopyingId(id);
    try {
      // Trigger one reveal request up front and share its Promise across ClipboardItem & fallbacks.
      const valuePromise = apiPost<{ item: { value: string } }>("/api/vault/keys/reveal", {
        scope: item.scope,
        folder: item.folder,
        name: item.name,
      }).then((response) => response.item.value);

      // Safari requires ClipboardItem with a Promise created synchronously inside the click handler
      // so the async reveal fetch does not lose user-gesture activation.
      let copied = false;
      if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function") {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": valuePromise.then((value) => new Blob([value], { type: "text/plain" })),
            }),
          ]);
          copied = true;
        } catch {
          copied = false;
        }
      }

      if (!copied) {
        const value = await valuePromise;
        await writeTextWithFallback(value);
      }

      setCopiedId(id);
      toast.success(t("vault.keyCopied", { name: item.name }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("vault.copyKeyFailed"));
    } finally {
      setCopyingId((current) => (current === id ? null : current));
    }
  }

  async function toggleRevealKey(item: VaultKeyMetadata): Promise<void> {
    const id = vaultKeyRowId(item);
    if (revealedSecret?.id === id) {
      setRevealedSecret(null);
      return;
    }
    setRevealingId(id);
    try {
      const response = await apiPost<{ item: { value: string } }>("/api/vault/keys/reveal", {
        scope: item.scope,
        folder: item.folder,
        name: item.name,
      });
      setRevealedSecret({ id, value: response.item.value });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("vault.revealKeyFailed"));
    } finally {
      setRevealingId((current) => (current === id ? null : current));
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

  function renderFolderNodes(nodes: readonly VaultFolderNode[], depth: number): ReactNode {
    return nodes.map((node) => {
      const nodeKey = `${node.scope}:${node.path}`;
      const isSelected = selection.kind === "scope" && selection.scope === node.scope && selection.folder === node.path;
      const hasChildren = node.children.length > 0;
      const isExpanded = !collapsedFolders.has(nodeKey);

      return (
        <div className="vault-tree-branch" key={nodeKey}>
          <div
            className={isSelected ? "vault-tree-row active" : "vault-tree-row"}
            style={{ paddingLeft: `${18 + depth * 14}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                className="vault-tree-chevron"
                aria-label={isExpanded ? t("vault.collapseFolder") : t("vault.expandFolder")}
                aria-expanded={isExpanded}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleFolderExpanded(node.scope, node.path);
                }}
              >
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : (
              <span className="vault-tree-chevron-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              className="vault-tree-item"
              onClick={() => selectTreeNode({ kind: "scope", scope: node.scope, folder: node.path })}
            >
              {isSelected ? (
                <FolderOpen size={14} className="vault-tree-icon" aria-hidden="true" />
              ) : (
                <Folder size={14} className="vault-tree-icon" aria-hidden="true" />
              )}
              <span className="vault-tree-label">{node.name}</span>
              <span className="vault-tree-count">{node.totalCount}</span>
            </button>
          </div>
          {hasChildren && isExpanded ? renderFolderNodes(node.children, depth + 1) : null}
        </div>
      );
    });
  }

  function renderTreeContent(): ReactNode {
    return (
      <nav className="vault-tree-nav" aria-label={t("vault.foldersTitle")}>
        <button
          type="button"
          className={selection.kind === "all" ? "vault-tree-all active" : "vault-tree-all"}
          onClick={() => selectTreeNode({ kind: "all" })}
        >
          <Layers size={14} className="vault-tree-icon" aria-hidden="true" />
          <span className="vault-tree-label">{t("vault.allKeys")}</span>
          <span className="vault-tree-count">{scopeCounts.all}</span>
        </button>

        {VAULT_SCOPES.map((scope) => {
          const isScopeSelected = selection.kind === "scope" && selection.scope === scope && selection.folder === "";
          const isExpanded = expandedScopes[scope];
          const tree = folderTrees[scope];
          const ScopeIcon = scope === "work" ? Briefcase : User;

          return (
            <div className="vault-tree-scope-group" key={scope}>
              <div
                className={
                  isScopeSelected ? "vault-tree-row vault-tree-scope-row active" : "vault-tree-row vault-tree-scope-row"
                }
              >
                <button
                  type="button"
                  className="vault-tree-chevron"
                  aria-label={isExpanded ? t("vault.collapseFolder") : t("vault.expandFolder")}
                  aria-expanded={isExpanded}
                  onClick={() => setExpandedScopes((prev) => ({ ...prev, [scope]: !prev[scope] }))}
                >
                  {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button
                  type="button"
                  className="vault-tree-item"
                  onClick={() => selectTreeNode({ kind: "scope", scope, folder: "" })}
                >
                  <ScopeIcon size={14} className="vault-tree-icon" aria-hidden="true" />
                  <span className="vault-tree-label">{scopeLabel(scope)}</span>
                  <span className="vault-tree-count">{scopeCounts[scope]}</span>
                </button>
              </div>
              {isExpanded && tree.length > 0 ? renderFolderNodes(tree, 1) : null}
            </div>
          );
        })}
      </nav>
    );
  }

  const breadcrumbSegments = useMemo(() => {
    if (selection.kind === "all") {
      return [] as Array<{ label: string; target: VaultSelection }>;
    }
    const segments: Array<{ label: string; target: VaultSelection }> = [
      { label: scopeLabel(selection.scope), target: { kind: "scope", scope: selection.scope, folder: "" } },
    ];
    if (selection.folder) {
      const parts = selection.folder.split("/");
      let acc = "";
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        segments.push({
          label: part,
          target: { kind: "scope", scope: selection.scope, folder: acc },
        });
      }
    }
    return segments;
  }, [selection, t]);

  const currentSelectionSummary =
    selection.kind === "all"
      ? t("vault.allKeys")
      : selection.folder
        ? `${scopeLabel(selection.scope)} / ${selection.folder}`
        : scopeLabel(selection.scope);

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

      <section className="vault-panel vault-explorer">
        <aside className="vault-sidebar" aria-label={t("vault.foldersTitle")}>
          <div className="vault-sidebar-head">
            <span className="vault-sidebar-title">{t("vault.foldersTitle")}</span>
            <Button
              variant="ghost"
              size="sm"
              className="vault-new-folder-btn"
              onClick={openNewFolderDialog}
              disabled={!encryptionReady}
            >
              <FolderPlus size={14} />
              {t("vault.newFolder")}
            </Button>
          </div>
          {renderTreeContent()}
        </aside>

        <div className="vault-main">
          <div className="vault-mobile-folder-bar">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="vault-mobile-drawer-btn"
              aria-expanded={mobileFoldersOpen}
              onClick={() => setMobileFoldersOpen((prev) => !prev)}
            >
              <Folder size={14} />
              <span>{t("vault.foldersTitle")}</span>
              {mobileFoldersOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </Button>
            <span className="vault-mobile-current-path">{currentSelectionSummary}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("vault.newFolder")}
              title={t("vault.newFolder")}
              onClick={openNewFolderDialog}
              disabled={!encryptionReady}
            >
              <FolderPlus size={15} />
            </Button>
          </div>

          {mobileFoldersOpen ? <div className="vault-mobile-drawer">{renderTreeContent()}</div> : null}

          <div className="vault-main-header">
            <div className="vault-breadcrumb-wrap">
              <nav className="vault-breadcrumbs" aria-label={t("vault.breadcrumbsLabel")}>
                <button
                  type="button"
                  className={selection.kind === "all" ? "vault-crumb current" : "vault-crumb"}
                  onClick={() => selectTreeNode({ kind: "all" })}
                >
                  {t("vault.allKeys")}
                </button>
                {breadcrumbSegments.map((segment, index) => {
                  const isLast = index === breadcrumbSegments.length - 1;
                  return (
                    <Fragment key={`${segment.label}-${index}`}>
                      <ChevronRight size={13} className="vault-crumb-sep" aria-hidden="true" />
                      <button
                        type="button"
                        className={isLast ? "vault-crumb current" : "vault-crumb"}
                        onClick={() => selectTreeNode(segment.target)}
                      >
                        {segment.label}
                      </button>
                    </Fragment>
                  );
                })}
              </nav>
              <p className="vault-main-subtitle">{t("vault.keysDescription")}</p>
            </div>

            <div className="vault-main-toolbar">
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
              <Button size="sm" onClick={openCreateKeyDialog} disabled={!encryptionReady}>
                <Plus size={15} />
                {t("vault.addKey")}
              </Button>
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
              {filteredKeys.map((item) => {
                const rowId = vaultKeyRowId(item);
                const isCopying = copyingId === rowId;
                const isCopied = copiedId === rowId;
                const isRevealing = revealingId === rowId;
                const isRevealed = revealedSecret?.id === rowId;
                const showFolderChip =
                  Boolean(item.folder) &&
                  (selection.kind === "all" || (selection.kind === "scope" && selection.folder !== item.folder));

                return (
                  <div className="vault-key-row" role="listitem" key={`${item.scope}:${item.folder}:${item.name}`}>
                    <div className="vault-key-identity">
                      <div className="vault-key-title-line">
                        <code className="vault-key-name">{item.name}</code>
                        {showFolderChip ? (
                          <button
                            type="button"
                            className="vault-folder-chip"
                            onClick={() => selectTreeNode({ kind: "scope", scope: item.scope, folder: item.folder })}
                          >
                            <Folder size={11} aria-hidden="true" />
                            <span>{item.folder}</span>
                          </button>
                        ) : null}
                      </div>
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
                        className={isCopied ? "vault-copy-btn copied" : "vault-copy-btn"}
                        onClick={() => void copyKeyValue(item)}
                        disabled={!encryptionReady || isCopying}
                        aria-label={t("vault.copyKeyAria", { name: item.name })}
                      >
                        {isCopying ? (
                          <Loader2 size={14} className="spin" />
                        ) : isCopied ? (
                          <Check size={14} />
                        ) : (
                          <Copy size={14} />
                        )}
                        {isCopied ? t("vault.copied") : t("vault.copy")}
                      </Button>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => void toggleRevealKey(item)}
                        disabled={!encryptionReady || isRevealing}
                        aria-label={
                          isRevealed
                            ? t("vault.hideKeyAria", { name: item.name })
                            : t("vault.revealKeyAria", { name: item.name })
                        }
                        aria-pressed={isRevealed}
                        title={isRevealed ? t("vault.hide") : t("vault.reveal")}
                      >
                        {isRevealing ? (
                          <Loader2 size={14} className="spin" />
                        ) : isRevealed ? (
                          <EyeOff size={14} />
                        ) : (
                          <Eye size={14} />
                        )}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openMoveDialog(item)}
                        aria-label={t("vault.moveKeyAria", { name: item.name })}
                      >
                        <FolderInput size={14} />
                        {t("vault.move")}
                      </Button>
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

                    {isRevealed && revealedSecret ? (
                      <div className="vault-revealed-box" role="region" aria-label={t("vault.fields.value")}>
                        <code className="vault-revealed-value">{revealedSecret.value}</code>
                        <span className="vault-revealed-timer">{t("vault.revealedAutoHideNote")}</span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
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

      <Dialog open={newFolderDraft !== null} onOpenChange={(open) => !open && setNewFolderDraft(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>{t("vault.newFolderModalTitle")}</DialogTitle>
            <DialogDescription>{t("vault.newFolderModalDescription")}</DialogDescription>
          </DialogHeader>
          {newFolderDraft ? (
            <form className="form-grid" onSubmit={submitNewFolder}>
              <div className="field">
                <Label htmlFor="vault-new-folder-scope">{t("vault.fields.scope")}</Label>
                <Select
                  value={newFolderDraft.scope}
                  onValueChange={(value) => setNewFolderDraft({ ...newFolderDraft, scope: value as VaultScope })}
                >
                  <SelectTrigger id="vault-new-folder-scope">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="personal">{t("vault.scopes.personal")}</SelectItem>
                    <SelectItem value="work">{t("vault.scopes.work")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="field">
                <Label htmlFor="vault-new-folder-path">{t("vault.fields.folder")}</Label>
                <Input
                  id="vault-new-folder-path"
                  value={newFolderDraft.path}
                  onChange={(event) => setNewFolderDraft({ ...newFolderDraft, path: event.target.value })}
                  placeholder="apps/eatwhat/prod or board/hosts/mba-ny"
                  autoComplete="off"
                  required
                />
                <small>{t("vault.fields.folderHelp")}</small>
              </div>
              {newFolderError ? <FormStatus message={newFolderError} /> : null}
              <div className="vault-dialog-actions">
                <Button type="button" variant="outline" onClick={() => setNewFolderDraft(null)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={!newFolderDraft.path.trim()}>
                  <FolderPlus size={14} />
                  {t("vault.createFolderSubmit")}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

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
              <div className="vault-field-row">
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
                  <Label htmlFor="vault-key-folder">{t("vault.fields.folderOptional")}</Label>
                  <Input
                    id="vault-key-folder"
                    list={`vault-folder-suggestions-${keyDraft.scope}`}
                    value={keyDraft.folder}
                    disabled={keyDraft.mode === "rotate"}
                    onChange={(event) => setKeyDraft({ ...keyDraft, folder: event.target.value })}
                    placeholder="apps/eatwhat/prod"
                    autoComplete="off"
                  />
                  <datalist id={`vault-folder-suggestions-${keyDraft.scope}`}>
                    {knownFoldersByScope[keyDraft.scope].map((folder) => (
                      <option key={folder} value={folder} />
                    ))}
                  </datalist>
                </div>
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

      <Dialog open={moveDraft !== null} onOpenChange={(open) => !open && setMoveDraft(null)}>
        <DialogContent className="vault-dialog">
          <DialogHeader>
            <DialogTitle>{t("vault.moveModalTitle")}</DialogTitle>
            <DialogDescription>
              {moveDraft
                ? t("vault.moveModalDescription", {
                    name: moveDraft.item.folder
                      ? `${moveDraft.item.folder}/${moveDraft.item.name}`
                      : moveDraft.item.name,
                    scope: scopeLabel(moveDraft.item.scope),
                  })
                : ""}
            </DialogDescription>
          </DialogHeader>
          {moveDraft ? (
            <form className="form-grid" onSubmit={(event) => void submitMove(event)}>
              <div className="field">
                <Label htmlFor="vault-move-folder">{t("vault.fields.folderOptional")}</Label>
                <Input
                  id="vault-move-folder"
                  value={moveDraft.folder}
                  onChange={(event) => setMoveDraft({ ...moveDraft, folder: event.target.value })}
                  placeholder="apps/eatwhat/prod or board/hosts/mba-ny"
                  autoComplete="off"
                />
                <small>{t("vault.fields.folderHelp")}</small>
              </div>

              <div className="vault-folder-picker-chips">
                <button
                  type="button"
                  className={
                    normalizeFolderPath(moveDraft.folder) === "" ? "vault-folder-chip active" : "vault-folder-chip"
                  }
                  onClick={() => setMoveDraft({ ...moveDraft, folder: "" })}
                >
                  {t("vault.folderRoot")}
                </button>
                {knownFoldersByScope[moveDraft.item.scope].map((folder) => (
                  <button
                    key={folder}
                    type="button"
                    className={
                      normalizeFolderPath(moveDraft.folder) === folder
                        ? "vault-folder-chip active"
                        : "vault-folder-chip"
                    }
                    onClick={() => setMoveDraft({ ...moveDraft, folder })}
                  >
                    <Folder size={11} aria-hidden="true" />
                    <span>{folder}</span>
                  </button>
                ))}
              </div>

              {moveError ? <FormStatus message={moveError} /> : null}

              <div className="vault-dialog-actions">
                <Button type="button" variant="outline" onClick={() => setMoveDraft(null)} disabled={moveSaving}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={moveSaving}>
                  {moveSaving ? <Loader2 size={14} className="spin" /> : <FolderInput size={14} />}
                  {t("vault.moveSubmit")}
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
                ? t("vault.deleteModalDescription", {
                    name: deleteTarget.folder ? `${deleteTarget.folder}/${deleteTarget.name}` : deleteTarget.name,
                    scope: scopeLabel(deleteTarget.scope),
                  })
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
