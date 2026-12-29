import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  applyThemeTokensToRoot,
  defineWorkbenchPlugin,
  type NomiPluginClient,
} from '../plugin-client/client';
import {
  DynamicPolicyForm,
  EmptyNotice,
  pickLocaleText,
  QuotaBar,
  WorkspaceSwitcher,
} from '../workbench-ui';
import { formatMoneyAmount } from '../workbench-ui/money';

import type {
  ProviderBillingSummary,
  ProviderDiscountItem,
  ProviderGatewaySyncStatus,
  ProviderKeyItem,
  ProviderLedgerItem,
  ProviderSurfaceContext,
  ProviderUsageRow,
  ProviderUsageSummary,
  ProviderUser,
  ProviderWorkbenchAdapter,
  ProviderWorkspace,
  ProviderWorkspaceResources,
} from './types';

const KV_SELECTED_WORKSPACE = 'selected_workspace_id';
const KV_PROVIDER_CACHE = 'provider_cache_v1';
const BUS_STATE_CHANGED = 'provider:state-changed';
const FRESH_TTL_MS = 45_000;

interface SharedStatePayload {
  workspaceId?: string;
  signedIn?: boolean;
  ts?: number;
}

interface WorkspaceCachedData {
  billing?: ProviderBillingSummary | null;
  billingAt?: number;
  keys?: ProviderKeyItem[];
  resources?: ProviderWorkspaceResources | null;
  keysAt?: number;
  usageByDays?: Record<number, { data: ProviderUsageSummary | null; at: number }>;
  ledgerByDays?: Record<number, { data: ProviderLedgerItem[]; at: number }>;
  keyModels?: Record<string, string[]>;
}

interface ProviderCacheSnapshot {
  version: 1;
  vendorId: string;
  updatedAt: number;
  signedIn: boolean;
  user: ProviderUser | null;
  workspaces: ProviderWorkspace[];
  activeWorkspaceId: string;
  gwStatus: ProviderGatewaySyncStatus;
  discounts?: ProviderDiscountItem[];
  discountsAt?: number;
  byWorkspace: Record<string, WorkspaceCachedData>;
}

function isValidCache(raw: unknown, vendorId: string): raw is ProviderCacheSnapshot {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Partial<ProviderCacheSnapshot>;
  return c.version === 1 && c.vendorId === vendorId && typeof c.signedIn === 'boolean';
}

function readInitialCache(client: NomiPluginClient, vendorId: string): ProviderCacheSnapshot | null {
  const snap = client.init.kvSnapshot?.[KV_PROVIDER_CACHE];
  return isValidCache(snap, vendorId) ? snap : null;
}

function makeEmptyCache(vendorId: string): ProviderCacheSnapshot {
  return {
    version: 1,
    vendorId,
    updatedAt: 0,
    signedIn: false,
    user: null,
    workspaces: [],
    activeWorkspaceId: '',
    gwStatus: { connected: false },
    byWorkspace: {},
  };
}

const useAutoHeight = (client: NomiPluginClient, enabled: boolean) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!enabled || !ref.current || typeof ResizeObserver === 'undefined') return;
    const el = ref.current;
    let last = 0;
    const report = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0 && Math.abs(h - last) >= 2) {
        last = h;
        void client.ui.reportIntrinsicHeight(h).catch(() => undefined);
      }
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [client, enabled]);
  return ref;
};

const errorText = (err: unknown): string => {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
};

const initialsOf = (name: string): string => {
  const s = name.trim();
  if (!s) return 'R';
  return s.slice(0, 1).toUpperCase();
};

const formatCompactNumber = (n: number): string => {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.?0+$/, '')}K`;
  return Math.round(n).toLocaleString();
};

const formatTierLabel = (tier: string | undefined, zh: boolean): string => {
  switch (tier) {
    case 'quality':
      return zh ? '品质优先' : 'Quality';
    case 'value':
      return zh ? '性价比' : 'Value';
    case 'all':
    default:
      return zh ? '全部货源' : 'All Tiers';
  }
};

const formatSortLabel = (sort: string | undefined, zh: boolean): string => {
  switch (sort) {
    case 'price':
      return zh ? '价格优先' : 'Price';
    case 'latency':
      return zh ? '低延迟' : 'Latency';
    case 'throughput':
      return zh ? '高吞吐' : 'Throughput';
    case 'reliability':
      return zh ? '高可靠' : 'Reliability';
    case 'balanced':
    default:
      return zh ? '均衡' : 'Balanced';
  }
};

const ProviderWorkbenchRoot: React.FC<{
  client: NomiPluginClient;
  adapter: ProviderWorkbenchAdapter;
}> = ({ client, adapter }) => {
  const initialCache = useMemo(() => readInitialCache(client, adapter.vendorId), [adapter.vendorId, client]);
  void initialCache;

  const [locale, setLocale] = useState(client.init.locale || 'zh');
  const zh = locale.toLowerCase().startsWith('zh');
  const slot = client.init.slot;
  const slotId = client.init.id;
  const isSettings = slot === 'settings.section';
  const isWorkbench = slot === 'workbench.page';
  const isFullWorkbench = isWorkbench || isSettings;
  const isSidebar = slot === 'sidebar.section';
  const isModal = slot === 'onboarding.welcome';
  const isPopover = slot === 'titlebar.pill' || slot === 'statusbar.pill';

  // 安全加固：账号确认前绝不展示缓存中的账单、流水、用量、密钥与工作区数据
  const cacheRef = useRef<ProviderCacheSnapshot>(makeEmptyCache(adapter.vendorId));
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSyncAttemptedRef = useRef<Set<string>>(new Set());
  const loadStateInflightRef = useRef<Promise<void> | null>(null);

  const [authResolved, setAuthResolved] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [revalidating, setRevalidating] = useState<boolean>(false);
  const [busy, setBusy] = useState(false);
  const [syncingGw, setSyncingGw] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [signedIn, setSignedIn] = useState<boolean>(false);
  const [authPhase, setAuthPhase] = useState<string>('idle');
  const [user, setUser] = useState<ProviderUser | null>(null);
  const [workspaces, setWorkspaces] = useState<ProviderWorkspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const [billing, setBilling] = useState<ProviderBillingSummary | null>(null);
  const [gwStatus, setGwStatus] = useState<ProviderGatewaySyncStatus>({ connected: false });

  const [activeTab, setActiveTab] = useState<string>('overview');
  const [rangeDays, setRangeDays] = useState<7 | 30 | 90>(30);
  const [usageDim, setUsageDim] = useState<'model' | 'provider' | 'key'>('model');

  const [discounts, setDiscounts] = useState<ProviderDiscountItem[]>([]);
  const [ledger, setLedger] = useState<ProviderLedgerItem[]>([]);
  const [usage, setUsage] = useState<ProviderUsageSummary | null>(null);
  const [resources, setResources] = useState<ProviderWorkspaceResources | null>(null);
  const [keys, setKeys] = useState<ProviderKeyItem[]>([]);

  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyPolicy, setNewKeyPolicy] = useState<Record<string, unknown>>({});
  const [syncOnCreate, setSyncOnCreate] = useState(true);

  const [showCatalogModels, setShowCatalogModels] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');

  const [expandedKeyId, setExpandedKeyId] = useState<string | null>(null);
  const [keyModelsMap, setKeyModelsMap] = useState<Record<string, string[]>>({});
  const [keyModelsLoading, setKeyModelsLoading] = useState<string | null>(null);
  const [keyModelQuery, setKeyModelQuery] = useState('');

  const schedulePersistCache = useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      const snap = cacheRef.current;
      void client.kv.set(KV_PROVIDER_CACHE, snap).catch(() => undefined);
    }, 120);
  }, [client]);

  const mutateCache = useCallback(
    (fn: (draft: ProviderCacheSnapshot) => void) => {
      fn(cacheRef.current);
      schedulePersistCache();
    },
    [schedulePersistCache],
  );

  const hydrateFromSnapshot = useCallback(
    (snap: ProviderCacheSnapshot, tab: string, days: number) => {
      cacheRef.current = snap;
      setAuthResolved(true);
      setLoading(false);
      setSignedIn(snap.signedIn);
      setAuthPhase(snap.signedIn ? 'signed_in' : 'idle');
      setUser(snap.user ?? null);
      setWorkspaces(snap.workspaces ?? []);
      setGwStatus(snap.gwStatus ?? { connected: false });
      setDiscounts(snap.discounts ?? []);
      const wsId = snap.activeWorkspaceId || snap.workspaces?.[0]?.id || '';
      if (wsId) {
        setActiveWorkspaceId(wsId);
        const wsCache = snap.byWorkspace?.[wsId];
        setBilling(wsCache?.billing ?? null);
        setKeys(wsCache?.keys ?? []);
        setResources(wsCache?.resources ?? null);
        setUsage(wsCache?.usageByDays?.[days]?.data ?? null);
        setLedger(wsCache?.ledgerByDays?.[days]?.data ?? []);
        setKeyModelsMap(wsCache?.keyModels ?? {});
      }
      void tab;
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    };
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, activeWorkspaceId],
  );

  const syncChrome = useCallback(
    (
      nextSignedIn: boolean,
      nextWs: ProviderWorkspace | null,
      nextBilling: ProviderBillingSummary | null,
    ) => {
      if (!adapter.pillSlotId && !nextSignedIn) return;
      const pillId = adapter.pillSlotId || 'workspace-pill';
      const display = pickLocaleText(adapter.displayName, locale);
      if (!nextSignedIn) {
        void client.ui
          .setChromeState({
            id: pillId,
            label: display,
            tone: 'neutral',
            badge: null,
            tooltip: zh ? `点击连接 ${display}` : `Click to connect ${display}`,
          })
          .catch(() => undefined);
        return;
      }
      const primaryQuota = nextBilling?.quotaWindows?.[0];
      const balText = formatMoneyAmount(nextBilling?.totalBalance ?? nextWs?.balance);
      const label = balText
        ? balText
        : primaryQuota && primaryQuota.remainingPct !== null
          ? `${primaryQuota.remainingPct}%`
          : nextWs?.name || display;
      const usedMax = Math.max(0, ...(nextBilling?.quotaWindows ?? []).map((w) => w.usedPct ?? 0));
      const tone = usedMax >= 90 ? 'danger' : usedMax >= 70 ? 'warning' : 'accent';
      void client.ui
        .setChromeState({
          id: pillId,
          label,
          tone,
          badge: null,
          tooltip: `${display}${nextWs ? ` · ${nextWs.name}` : ''}`,
        })
        .catch(() => undefined);
    },
    [adapter.displayName, adapter.pillSlotId, client, locale, zh],
  );

  const refreshGatewayStatus = useCallback(
    async (ws: ProviderWorkspace | null) => {
      if (!adapter.getGatewayStatus) return { connected: false } as ProviderGatewaySyncStatus;
      const st = await adapter.getGatewayStatus(client, ws).catch(() => ({ connected: false }));
      setGwStatus(st);
      mutateCache((draft) => {
        draft.gwStatus = st;
      });
      return st;
    },
    [adapter, client, mutateCache],
  );

  const connectGateway = useCallback(
    async (
      ws: ProviderWorkspace,
      opts?: { preferredKeyId?: string; silentCancel?: boolean; force?: boolean },
    ) => {
      if (!adapter.ensureGatewayConnected) return;
      if (syncingGw) return;
      setSyncingGw(true);
      setError('');
      try {
        const res = await adapter.ensureGatewayConnected(client, ws, {
          preferredKeyId: opts?.preferredKeyId,
          requestSetDefault: true,
        });
        if (res.cancelled) {
          await client.kv.set(`auto_sync_skipped_${ws.id}`, true).catch(() => undefined);
          if (!opts?.silentCancel) {
            setNotice(zh ? '已取消同步到 Nomi 网关。' : 'Cancelled syncing to Nomi gateway.');
          }
          return;
        }
        await client.kv.delete(`auto_sync_skipped_${ws.id}`).catch(() => undefined);
        await refreshGatewayStatus(ws);
        if (adapter.listKeys && isFullWorkbench) {
          const freshKeys = await adapter.listKeys(client, ws).catch(() => null);
          if (freshKeys) {
            setKeys(freshKeys);
            mutateCache((draft) => {
              draft.byWorkspace[ws.id] = {
                ...draft.byWorkspace[ws.id],
                keys: freshKeys,
                keysAt: Date.now(),
              };
            });
          }
        }
        setNotice(
          zh
            ? `已打通 Nomi 网关${res.createdKey ? '（已自动创建专属 Key）' : ''}，${res.modelCount} 个模型现可在左下角模型选择器中直接选用。`
            : `Connected to Nomi gateway (${res.modelCount} models available in the model picker).`,
        );
        void client.bus
          .emit(BUS_STATE_CHANGED, { workspaceId: ws.id, signedIn: true, ts: Date.now() })
          .catch(() => undefined);
      } catch (err) {
        if (!opts?.silentCancel || opts?.force) {
          setError(errorText(err));
        }
      } finally {
        setSyncingGw(false);
      }
    },
    [adapter, client, isFullWorkbench, mutateCache, refreshGatewayStatus, syncingGw, zh],
  );

  const maybeAutoConnectGateway = useCallback(
    async (ws: ProviderWorkspace, opts?: { ignoreSkipped?: boolean }) => {
      if (!adapter.ensureGatewayConnected) return;
      if (!isFullWorkbench && !isModal) return;
      const attemptKey = `${ws.id}:${opts?.ignoreSkipped ? 'force' : 'init'}`;
      if (!opts?.ignoreSkipped && autoSyncAttemptedRef.current.has(attemptKey)) return;
      const currentGw = await refreshGatewayStatus(ws);
      if (currentGw.connected) return;
      if (!opts?.ignoreSkipped) {
        const skipped = await client.kv
          .get<boolean>(`auto_sync_skipped_${ws.id}`)
          .catch(() => ({ found: false, value: false }));
        if (skipped.found && skipped.value === true) return;
      }
      autoSyncAttemptedRef.current.add(attemptKey);
      await connectGateway(ws, { silentCancel: true });
    },
    [adapter, client, connectGateway, isFullWorkbench, isModal, refreshGatewayStatus],
  );

  const loadTabData = useCallback(
    async (tab: string, ws: ProviderWorkspace | null, days: number, opts?: { force?: boolean }) => {
      if (!ws || (!cacheRef.current.signedIn && !signedIn)) return;
      const wsCache = cacheRef.current.byWorkspace[ws.id] ?? {};
      const now = Date.now();

      // 0ms 立即回填已有缓存，避免切 Tab / 切时间范围白屏闪烁
      if (tab === 'keys') {
        if (wsCache.keys) setKeys(wsCache.keys);
        if (wsCache.resources !== undefined) setResources(wsCache.resources ?? null);
        if (wsCache.keyModels) setKeyModelsMap(wsCache.keyModels);
        if (!opts?.force && wsCache.keysAt && now - wsCache.keysAt < FRESH_TTL_MS) return;
      } else if (tab === 'usage') {
        const uHit = wsCache.usageByDays?.[days];
        if (uHit) setUsage(uHit.data);
        if (!opts?.force && uHit && now - uHit.at < FRESH_TTL_MS) return;
      } else if (tab === 'ledger') {
        const lHit = wsCache.ledgerByDays?.[days];
        if (lHit) setLedger(lHit.data);
        if (!opts?.force && lHit && now - lHit.at < FRESH_TTL_MS) return;
      } else if (tab === 'overview') {
        if (cacheRef.current.discounts) setDiscounts(cacheRef.current.discounts);
        if (!opts?.force && cacheRef.current.discountsAt && now - cacheRef.current.discountsAt < FRESH_TTL_MS) {
          return;
        }
      }

      try {
        if (tab === 'overview' && adapter.getDiscounts) {
          const list = await adapter.getDiscounts(client).catch(() => null);
          if (list) {
            setDiscounts(list);
            mutateCache((draft) => {
              draft.discounts = list;
              draft.discountsAt = Date.now();
            });
          }
        } else if (tab === 'usage' && adapter.getUsage) {
          const data = await adapter.getUsage(client, ws, { days }).catch(() => null);
          if (data) {
            setUsage(data);
            mutateCache((draft) => {
              const prev = draft.byWorkspace[ws.id] ?? {};
              draft.byWorkspace[ws.id] = {
                ...prev,
                usageByDays: { ...prev.usageByDays, [days]: { data, at: Date.now() } },
              };
            });
          }
        } else if (tab === 'ledger' && adapter.getLedger) {
          const rows = await adapter.getLedger(client, ws, { days }).catch(() => null);
          if (rows) {
            setLedger(rows);
            mutateCache((draft) => {
              const prev = draft.byWorkspace[ws.id] ?? {};
              draft.byWorkspace[ws.id] = {
                ...prev,
                ledgerByDays: { ...prev.ledgerByDays, [days]: { data: rows, at: Date.now() } },
              };
            });
          }
        } else if (tab === 'keys') {
          const [keyList, resInfo] = await Promise.all([
            adapter.listKeys ? adapter.listKeys(client, ws).catch(() => null) : Promise.resolve(null),
            adapter.getWorkspaceResources
              ? adapter.getWorkspaceResources(client, ws).catch(() => null)
              : Promise.resolve(null),
          ]);
          if (keyList) setKeys(keyList);
          if (resInfo) setResources(resInfo);
          if (keyList || resInfo) {
            mutateCache((draft) => {
              const prev = draft.byWorkspace[ws.id] ?? {};
              draft.byWorkspace[ws.id] = {
                ...prev,
                ...(keyList ? { keys: keyList } : {}),
                ...(resInfo ? { resources: resInfo } : {}),
                keysAt: Date.now(),
              };
            });
          }
        }
      } catch (err) {
        setError(errorText(err));
      }
    },
    [adapter, client, mutateCache, signedIn],
  );

  const loadState = useCallback(
    async (opts?: { preferredWorkspaceId?: string; silent?: boolean; force?: boolean }) => {
      if (loadStateInflightRef.current && !opts?.force) {
        return loadStateInflightRef.current;
      }

      const run = async () => {
        const hasCache = cacheRef.current.updatedAt > 0;
        if (!opts?.silent && !hasCache) {
          setLoading(true);
        } else {
          setRevalidating(true);
        }
        setError('');
        try {
          const st = await adapter.getAuthStatus(client);
          setAuthResolved(true);
          setSignedIn(st.signedIn);
          setAuthPhase(st.phase || (st.signedIn ? 'signed_in' : 'idle'));
          // 跨账号防串账：先确认当前登录账号，再决定是否复用/擦除上一位用户的缓存
          if (
            st.signedIn &&
            st.user?.id &&
            cacheRef.current.user?.id &&
            st.user.id !== cacheRef.current.user.id
          ) {
            cacheRef.current = makeEmptyCache(adapter.vendorId);
            setBilling(null);
            setDiscounts([]);
            setLedger([]);
            setUsage(null);
            setResources(null);
            setKeys([]);
            setKeyModelsMap({});
            await client.kv.delete('ro_team_cache_v1').catch(() => undefined);
          } else if (st.signedIn && st.user?.id && !cacheRef.current.user?.id) {
            const diskKv = await client.kv
              .get<ProviderCacheSnapshot>(KV_PROVIDER_CACHE)
              .catch(() => ({ found: false, value: undefined }));
            const candidate =
              diskKv.found && isValidCache(diskKv.value, adapter.vendorId)
                ? diskKv.value
                : readInitialCache(client, adapter.vendorId);
            if (candidate && candidate.signedIn && candidate.user?.id === st.user.id) {
              hydrateFromSnapshot(candidate, activeTab, rangeDays);
            } else if (candidate && candidate.user?.id && candidate.user.id !== st.user.id) {
              await client.kv.delete(KV_PROVIDER_CACHE).catch(() => undefined);
              await client.kv.delete('ro_team_cache_v1').catch(() => undefined);
            }
          }
          setUser(st.user ?? null);

          if (!st.signedIn) {
            const empty = makeEmptyCache(adapter.vendorId);
            empty.updatedAt = Date.now();
            cacheRef.current = empty;
            schedulePersistCache();
            setWorkspaces([]);
            setBilling(null);
            setDiscounts([]);
            setLedger([]);
            setUsage(null);
            setResources(null);
            setKeys([]);
            setGwStatus({ connected: false });
            syncChrome(false, null, null);
            return;
          }

          const wsList = adapter.listWorkspaces ? await adapter.listWorkspaces(client) : [];
          setWorkspaces(wsList);

          let chosenId = opts?.preferredWorkspaceId || cacheRef.current.activeWorkspaceId || '';
          if (!chosenId) {
            const kv = await client.kv
              .get<string>(KV_SELECTED_WORKSPACE)
              .catch(() => ({ found: false, value: undefined }));
            if (kv.found && typeof kv.value === 'string') chosenId = kv.value;
          }
          const chosen = wsList.find((w) => w.id === chosenId) ?? wsList[0] ?? null;
          if (chosen) {
            setActiveWorkspaceId(chosen.id);
            const wsCache = cacheRef.current.byWorkspace[chosen.id];
            if (wsCache?.billing) setBilling(wsCache.billing);
          }

          const [nextBilling, nextGw] = await Promise.all([
            chosen && adapter.getBillingSummary
              ? adapter.getBillingSummary(client, chosen).catch(() => null)
              : Promise.resolve(null),
            refreshGatewayStatus(chosen),
          ]);
          const resolvedBilling =
            nextBilling ?? (chosen ? (cacheRef.current.byWorkspace[chosen.id]?.billing ?? null) : null);
          setBilling(resolvedBilling);
          syncChrome(true, chosen, resolvedBilling);

          const now = Date.now();
          mutateCache((draft) => {
            draft.updatedAt = now;
            draft.signedIn = true;
            draft.user = st.user ?? draft.user;
            draft.workspaces = wsList;
            draft.activeWorkspaceId = chosen?.id || '';
            draft.gwStatus = nextGw;
            if (chosen && nextBilling) {
              draft.byWorkspace[chosen.id] = {
                ...draft.byWorkspace[chosen.id],
                billing: nextBilling,
                billingAt: now,
              };
            }
          });

          if (chosen && isFullWorkbench) {
            void loadTabData(activeTab, chosen, rangeDays, { force: opts?.force });
          }
          if (chosen && !opts?.silent) {
            void maybeAutoConnectGateway(chosen);
          }
        } catch (err) {
          setAuthResolved(true);
          setError(errorText(err));
        } finally {
          setLoading(false);
          setRevalidating(false);
        }
      };

      const p = run().finally(() => {
        if (loadStateInflightRef.current === p) loadStateInflightRef.current = null;
      });
      loadStateInflightRef.current = p;
      return p;
    },
    [
      activeTab,
      adapter,
      client,
      isFullWorkbench,
      loadTabData,
      maybeAutoConnectGateway,
      mutateCache,
      rangeDays,
      refreshGatewayStatus,
      schedulePersistCache,
      syncChrome,
    ],
  );

  // 初始化：必须先验证当前登录账号，账号匹配时才允许回填对应缓存，严禁未验号先渲染缓存数据
  useEffect(() => {
    let alive = true;
    const bootstrap = async () => {
      if (!alive) return;
      await loadState({ silent: false });
    };
    void bootstrap();

    const offTheme = client.on<Record<string, string>>('theme.changed', (vars) => {
      applyThemeTokensToRoot(vars);
    });
    const offLocale = client.on<{ locale?: string }>('locale.changed', (p) => {
      if (typeof p?.locale === 'string' && p.locale) setLocale(p.locale);
    });
    const offBus = client.bus.on<SharedStatePayload>(BUS_STATE_CHANGED, (payload) => {
      if (payload?.signedIn === false) {
        cacheRef.current = makeEmptyCache(adapter.vendorId);
        setSignedIn(false);
        setUser(null);
        setWorkspaces([]);
        setBilling(null);
        setDiscounts([]);
        setLedger([]);
        setUsage(null);
        setResources(null);
        setKeys([]);
        setKeyModelsMap({});
      }
      void loadState({ preferredWorkspaceId: payload?.workspaceId, silent: true });
    });
    const offAuth = client.on('auth.stateChanged', () => {
      void loadState({ silent: true, force: true });
    });
    const offVis = client.on<{ visible?: boolean }>('visibility.changed', (p) => {
      if (p?.visible && Date.now() - cacheRef.current.updatedAt >= FRESH_TTL_MS) {
        void loadState({ silent: true });
      }
    });
    return () => {
      alive = false;
      offTheme();
      offLocale();
      offBus();
      offAuth();
      offVis();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  useEffect(() => {
    if (isFullWorkbench && signedIn && activeWorkspace) {
      void loadTabData(activeTab, activeWorkspace, rangeDays);
    }
  }, [activeTab, activeWorkspace, isFullWorkbench, loadTabData, rangeDays, signedIn]);

  useEffect(() => {
    if (authPhase !== 'pending') return;
    const timer = setInterval(() => {
      void adapter
        .getAuthStatus(client)
        .then((st) => {
          if (st.signedIn) {
            setAuthPhase('signed_in');
            setSignedIn(true);
            setUser(st.user ?? null);
            void client.bus
              .emit(BUS_STATE_CHANGED, { signedIn: true, ts: Date.now() })
              .catch(() => undefined);
            void loadState({ force: true });
          } else if (st.phase && st.phase !== 'pending') {
            setAuthPhase(st.phase);
          }
        })
        .catch(() => undefined);
    }, 1800);
    return () => clearInterval(timer);
  }, [adapter, authPhase, client, loadState]);

  const selectWorkspace = useCallback(
    async (wsId: string) => {
      setActiveWorkspaceId(wsId);
      setExpandedKeyId(null);
      await client.kv.set(KV_SELECTED_WORKSPACE, wsId).catch(() => undefined);
      const ws = workspaces.find((w) => w.id === wsId) ?? null;
      const wsCache = cacheRef.current.byWorkspace[wsId];
      // 0ms 立即回填目标工作区已有缓存
      setBilling(wsCache?.billing ?? null);
      setKeys(wsCache?.keys ?? []);
      setResources(wsCache?.resources ?? null);
      setUsage(wsCache?.usageByDays?.[rangeDays]?.data ?? null);
      setLedger(wsCache?.ledgerByDays?.[rangeDays]?.data ?? []);
      setKeyModelsMap(wsCache?.keyModels ?? {});
      mutateCache((draft) => {
        draft.activeWorkspaceId = wsId;
      });

      const [nextBilling] = await Promise.all([
        ws && adapter.getBillingSummary
          ? adapter.getBillingSummary(client, ws).catch(() => null)
          : Promise.resolve(null),
        refreshGatewayStatus(ws),
      ]);
      const resolvedBilling = nextBilling ?? wsCache?.billing ?? null;
      setBilling(resolvedBilling);
      if (ws && nextBilling) {
        mutateCache((draft) => {
          draft.byWorkspace[ws.id] = {
            ...draft.byWorkspace[ws.id],
            billing: nextBilling,
            billingAt: Date.now(),
          };
        });
      }
      syncChrome(signedIn, ws, resolvedBilling);
      if (ws && isFullWorkbench) {
        void loadTabData(activeTab, ws, rangeDays);
      }
      void client.bus
        .emit(BUS_STATE_CHANGED, { workspaceId: wsId, signedIn, ts: Date.now() })
        .catch(() => undefined);
    },
    [
      activeTab,
      adapter,
      client,
      isFullWorkbench,
      loadTabData,
      mutateCache,
      rangeDays,
      refreshGatewayStatus,
      signedIn,
      syncChrome,
      workspaces,
    ],
  );

  const handleSignIn = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await adapter.startSignIn(client);
      setAuthPhase('pending');
      setNotice(
        zh
          ? '已在浏览器中打开授权页面，完成登录后将自动连接并打通模型。'
          : 'Authorization opened in your browser. Waiting for completion.',
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [adapter, client, zh]);

  const handleCancelSignIn = useCallback(async () => {
    setBusy(true);
    try {
      await adapter.cancelSignIn?.(client);
      setAuthPhase('idle');
      setNotice('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [adapter, client]);

  const handleSignOut = useCallback(async () => {
    const ok = await client.ui.confirm(
      zh
        ? `确定退出 ${pickLocaleText(adapter.displayName, locale)} 账号吗？本机密钥引用与托管供应商配置将被清理。`
        : `Sign out of ${pickLocaleText(adapter.displayName, locale)}? Stored local session token and managed provider will be removed.`,
      { title: zh ? '退出登录' : 'Sign Out', danger: true },
    );
    if (!ok) return;
    setBusy(true);
    try {
      await adapter.signOut(client);
      autoSyncAttemptedRef.current.clear();
      const empty = makeEmptyCache(adapter.vendorId);
      cacheRef.current = empty;
      await client.kv.delete(KV_PROVIDER_CACHE).catch(() => undefined);
      void client.bus
        .emit(BUS_STATE_CHANGED, { signedIn: false, ts: Date.now() })
        .catch(() => undefined);
      await loadState({ force: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [adapter, client, loadState, locale, zh]);

  const openExternalSafe = useCallback(
    async (url?: string) => {
      if (!url) return;
      try {
        await client.auth.openExternal(url);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [client],
  );

  const surfaceCtx: ProviderSurfaceContext = useMemo(
    () => ({
      client,
      locale,
      signedIn,
      user,
      workspaces,
      activeWorkspace,
      selectWorkspace,
      refresh: async () => {
        await loadState({ preferredWorkspaceId: activeWorkspace?.id, force: true });
        if (activeWorkspace) await loadTabData(activeTab, activeWorkspace, rangeDays, { force: true });
      },
    }),
    [
      activeTab,
      activeWorkspace,
      client,
      loadState,
      loadTabData,
      locale,
      rangeDays,
      selectWorkspace,
      signedIn,
      user,
      workspaces,
    ],
  );

  const autoHeightRef = useAutoHeight(client, isSidebar || isModal || isSettings || isPopover);

  const customRenderer = adapter.customSurfaces?.[slotId];
  if (customRenderer) {
    return (
      <div
        ref={autoHeightRef}
        className={isSidebar ? 'np-sidebar' : slot === 'workspace.panel' ? 'np-panel' : 'np-page'}
      >
        {customRenderer(surfaceCtx)}
      </div>
    );
  }

  const brandName = pickLocaleText(adapter.displayName, locale);
  const headerExtra = adapter.renderHeaderExtra?.(surfaceCtx);

  // 1) onboarding.welcome —— 精致紧凑引导，高度自适应贴合内容
  if (slot === 'onboarding.welcome') {
    return (
      <div ref={autoHeightRef} className="np-modal">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div className="np-brand-mark">{initialsOf(brandName)}</div>
            <div style={{ minWidth: 0 }}>
              <h2 className="np-title">{brandName}</h2>
              <p className="np-subtitle">
                {zh
                  ? '安全授权连接账号、配额监控与团队协作'
                  : 'Connect account, quota sync, and team collaboration'}
              </p>
            </div>
          </div>
          {headerExtra}
        </div>

        <div className="np-feature-list">
          <div className="np-feature-item">
            <span className="np-feature-dot" />
            <div>
              <div className="np-feature-title">{zh ? '系统钥匙串安全隔离' : 'OS Keychain Isolation'}</div>
              <div className="np-feature-desc">
                {zh
                  ? '通过浏览器 OAuth PKCE 授权，令牌与 API Key 全程锁在内核钥匙串中，页面零明文接触。'
                  : 'Authorized via browser PKCE. Tokens and keys stay inside the host keychain.'}
              </div>
            </div>
          </div>
          <div className="np-feature-item">
            <span className="np-feature-dot" />
            <div>
              <div className="np-feature-title">
                {zh ? '订阅账单与模型选择器自动打通' : 'Billing & Auto Gateway Sync'}
              </div>
              <div className="np-feature-desc">
                {zh
                  ? '登录后自动同步工作区可用模型至 Nomi 统一网关，对话左下角立即可选。'
                  : 'Workspace models auto-sync to the Nomi gateway and appear in the model picker.'}
              </div>
            </div>
          </div>
        </div>

        {error && <div className="np-notice np-notice-danger">{error}</div>}
        {notice && (
          <div className="np-notice">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span className="np-status-dot" data-tone="warning" />
              {notice}
            </span>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingTop: 2 }}>
          {!authResolved ? (
            <button className="np-btn" disabled>
              {zh ? '正在同步状态…' : 'Checking…'}
            </button>
          ) : signedIn ? (
            <>
              <button className="np-btn np-btn-ghost" onClick={() => void client.ui.closeSurface()}>
                {zh ? '稍后' : 'Later'}
              </button>
              {!gwStatus.connected && activeWorkspace && adapter.ensureGatewayConnected && (
                <button
                  className="np-btn"
                  disabled={syncingGw}
                  onClick={() => void connectGateway(activeWorkspace, { force: true })}
                >
                  {syncingGw ? (zh ? '同步中…' : 'Syncing…') : zh ? '同步模型到 Nomi' : 'Sync Models'}
                </button>
              )}
              <button
                className="np-btn np-btn-primary"
                onClick={() => {
                  void client.ui.openSurface({ id: adapter.billingSlotId || 'billing-hub', mode: 'page' });
                  void client.ui.closeSurface();
                }}
              >
                {zh ? '进入管理中心' : 'Open Console'}
              </button>
            </>
          ) : (
            <>
              {authPhase === 'pending' && adapter.cancelSignIn ? (
                <button className="np-btn" disabled={busy} onClick={() => void handleCancelSignIn()}>
                  {zh ? '取消等待' : 'Cancel'}
                </button>
              ) : (
                <button className="np-btn np-btn-ghost" onClick={() => void client.ui.closeSurface()}>
                  {zh ? '跳过' : 'Skip'}
                </button>
              )}
              <button className="np-btn np-btn-primary" disabled={busy} onClick={() => void handleSignIn()}>
                {authPhase === 'pending'
                  ? zh ? '等待浏览器授权…' : 'Waiting for browser…'
                  : zh ? '通过浏览器连接' : 'Connect via Browser'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // 2) titlebar.pill / statusbar.pill —— 精致光学状态浮窗（自适应高度 + 0ms 缓存瞬开）
  if (isPopover) {
    return (
      <div ref={autoHeightRef} className="np-popover">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <div className="np-avatar np-avatar-sm">{initialsOf(user?.name || brandName)}</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {signedIn ? user?.name || brandName : brandName}
              </div>
              <div style={{ fontSize: 11, color: 'var(--cd-color-text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <span
                  className="np-status-dot"
                  data-tone={
                    !authResolved
                      ? undefined
                      : signedIn
                        ? 'success'
                        : authPhase === 'pending'
                          ? 'warning'
                          : undefined
                  }
                />
                {!authResolved
                  ? zh ? '同步中…' : 'Checking…'
                  : signedIn
                    ? user?.email || (zh ? '已连接' : 'Connected')
                    : zh ? '未连接' : 'Disconnected'}
              </div>
            </div>
          </div>
          {signedIn && (
            <button
              className="np-btn np-btn-xs np-btn-ghost"
              disabled={revalidating}
              onClick={() => void loadState({ preferredWorkspaceId: activeWorkspace?.id, force: true })}
            >
              {revalidating ? (zh ? '同步中' : 'Syncing') : zh ? '刷新' : 'Refresh'}
            </button>
          )}
        </div>

        {headerExtra && <div>{headerExtra}</div>}
        {error && <div className="np-notice np-notice-danger">{error}</div>}

        {loading && !authResolved ? (
          <div className="np-sunken" style={{ color: 'var(--cd-color-text-muted)', fontSize: 12 }}>
            {zh ? '加载账户状态…' : 'Loading…'}
          </div>
        ) : !signedIn ? (
          <div className="np-sunken" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--cd-color-text-muted)' }}>
              {zh ? '连接账号后可实时查看余额、配额并自动打通工作区模型。' : 'Connect to view quota and sync workspace models.'}
            </div>
            <button className="np-btn np-btn-primary np-btn-sm" disabled={busy} onClick={() => void handleSignIn()}>
              {authPhase === 'pending' ? (zh ? '等待授权…' : 'Waiting…') : zh ? '浏览器授权登录' : 'Sign In'}
            </button>
          </div>
        ) : (
          <>
            {workspaces.length > 1 && (
              <WorkspaceSwitcher
                workspaces={workspaces}
                activeId={activeWorkspace?.id || ''}
                locale={locale}
                onChange={(id) => void selectWorkspace(id)}
              />
            )}
            <div className="np-sunken" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span className="np-eyebrow">{billing?.planName || (zh ? '可用余额' : 'Balance')}</span>
                <span style={{ fontWeight: 600, fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>
                  {formatMoneyAmount(billing?.totalBalance ?? activeWorkspace?.balance) || '—'}
                </span>
              </div>
              {(billing?.quotaWindows ?? []).slice(0, 2).map((qw) => (
                <QuotaBar key={qw.id} window={qw} locale={locale} />
              ))}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--cd-color-text-muted)' }}>
                <span className="np-status-dot" data-tone={gwStatus.connected ? 'success' : 'warning'} />
                {gwStatus.connected
                  ? zh
                    ? `Nomi 网关已打通（${gwStatus.modelCount ?? '—'} 个模型）`
                    : `Gateway synced (${gwStatus.modelCount ?? '—'} models)`
                  : zh ? '尚未打通到 Nomi 模型选择器' : 'Not yet synced to Nomi'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="np-btn np-btn-primary np-btn-sm"
                style={{ flex: 1 }}
                onClick={() =>
                  void client.ui.openSurface({ id: adapter.billingSlotId || 'billing-hub', mode: 'page' })
                }
              >
                {zh ? '打开管理中心' : 'Open Console'}
              </button>
              {adapter.settingsSlotId && (
                <button
                  className="np-btn np-btn-sm"
                  onClick={() =>
                    void client.ui.openSurface({ id: adapter.settingsSlotId!, mode: 'settings' })
                  }
                >
                  {zh ? '设置' : 'Settings'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  // 3) settings.section 与 workbench.page 合一渲染全功能管理工作台
  const tabs: Array<{ id: string; label: string }> = [
    { id: 'overview', label: zh ? '概览与配额' : 'Overview' },
    ...(adapter.capabilities.keyManagement && adapter.listKeys
      ? [{ id: 'keys', label: zh ? 'API Key 与资源' : 'Keys & Resources' }]
      : []),
    ...(adapter.capabilities.usage && adapter.getUsage
      ? [{ id: 'usage', label: zh ? '用量与费用' : 'Usage & Cost' }]
      : []),
    ...(adapter.capabilities.ledger && adapter.getLedger
      ? [{ id: 'ledger', label: zh ? '账单流水' : 'Ledger' }]
      : []),
    ...(adapter.customTabs ?? []).map((ct) => ({
      id: ct.id,
      label: pickLocaleText(ct.title, locale),
    })),
  ];

  const handleCreateKey = async () => {
    if (!activeWorkspace || !adapter.createKey) return;
    const trimmed = newKeyName.trim();
    if (!trimmed) return;
    setBusy(true);
    setError('');
    try {
      const created = await adapter.createKey(client, activeWorkspace, {
        name: trimmed,
        policy: Object.keys(newKeyPolicy).length > 0 ? newKeyPolicy : undefined,
      });
      setNewKeyName('');
      setNewKeyPolicy({});
      if (adapter.listKeys) {
        const freshKeys = await adapter.listKeys(client, activeWorkspace).catch(() => null);
        if (freshKeys) {
          setKeys(freshKeys);
          mutateCache((draft) => {
            draft.byWorkspace[activeWorkspace.id] = {
              ...draft.byWorkspace[activeWorkspace.id],
              keys: freshKeys,
              keysAt: Date.now(),
            };
          });
        }
      }
      if (syncOnCreate && adapter.syncKeyToGateway) {
        const res = await adapter.syncKeyToGateway(client, activeWorkspace, created.id, {
          requestSetDefault: true,
        });
        await refreshGatewayStatus(activeWorkspace);
        setNotice(
          res.cancelled
            ? zh ? `已创建 Key（${created.masked}），已取消同步到网关。` : `Created key (${created.masked}).`
            : zh
              ? `已创建 Key（${created.masked}）并打通到 Nomi 网关（${res.modelCount} 个模型）。`
              : `Created key (${created.masked}) and synced ${res.modelCount} models to Nomi.`,
        );
      } else {
        setNotice(
          zh
            ? `已创建 Key（${created.masked}），密钥已由本机内核安全直捕。`
            : `Created key (${created.masked}). Secret captured safely by host.`,
        );
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncKey = async (keyId: string) => {
    if (!activeWorkspace || !adapter.syncKeyToGateway) return;
    setSyncingGw(true);
    setError('');
    try {
      const res = await adapter.syncKeyToGateway(client, activeWorkspace, keyId, {
        requestSetDefault: true,
      });
      await refreshGatewayStatus(activeWorkspace);
      setNotice(
        res.cancelled
          ? zh ? '已取消同步到网关。' : 'Cancelled gateway sync.'
          : zh
            ? `已同步到 Nomi 网关（${res.modelCount} 个可用模型），现可在左下角模型选择器中选用。`
            : `Synced to Nomi gateway (${res.modelCount} models available).`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSyncingGw(false);
    }
  };

  const handleToggleKeyModels = async (keyId: string) => {
    if (!activeWorkspace || !adapter.listKeyModels) return;
    if (expandedKeyId === keyId) {
      setExpandedKeyId(null);
      return;
    }
    setExpandedKeyId(keyId);
    setKeyModelQuery('');
    if (keyModelsMap[keyId]) return;
    setKeyModelsLoading(keyId);
    setError('');
    try {
      const models = await adapter.listKeyModels(client, activeWorkspace, keyId);
      setKeyModelsMap((prev) => ({ ...prev, [keyId]: models }));
      mutateCache((draft) => {
        const prevWs = draft.byWorkspace[activeWorkspace.id] ?? {};
        draft.byWorkspace[activeWorkspace.id] = {
          ...prevWs,
          keyModels: { ...prevWs.keyModels, [keyId]: models },
        };
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setKeyModelsLoading(null);
    }
  };

  const customTab = adapter.customTabs?.find((ct) => ct.id === activeTab);

  const activeUsageRows: ProviderUsageRow[] = usage
    ? usageDim === 'provider'
      ? usage.byProvider ?? []
      : usageDim === 'key'
        ? usage.byKey ?? []
        : usage.breakdown ?? []
    : [];

  const filteredCatalogModels = useMemo(() => {
    const list = resources?.catalogModels ?? [];
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return list.slice(0, 60);
    return list
      .filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          (m.name || '').toLowerCase().includes(q) ||
          (m.manufacturer || '').toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [catalogQuery, resources?.catalogModels]);

  const rangeSelector = (
    <div className="np-seg" role="group" aria-label={zh ? '统计时间范围' : 'Time range'}>
      {([7, 30, 90] as const).map((d) => (
        <button
          key={d}
          type="button"
          className="np-seg-btn"
          data-active={rangeDays === d ? 'true' : undefined}
          onClick={() => setRangeDays(d)}
        >
          {zh ? `近 ${d} 天` : `${d}d`}
        </button>
      ))}
    </div>
  );

  return (
    <div ref={autoHeightRef} className={`np-page${isSettings ? ' np-page-embedded' : ''}`}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <div className="np-avatar">{initialsOf(user?.name || brandName)}</div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={isSettings ? 'np-title' : 'np-title np-title-lg'}>
                {signedIn ? user?.name || brandName : brandName}
              </span>
              <span
                className="np-badge"
                data-tone={
                  !authResolved
                    ? undefined
                    : signedIn
                      ? 'success'
                      : authPhase === 'pending'
                        ? 'warning'
                        : undefined
                }
              >
                <span
                  className="np-status-dot"
                  data-tone={
                    !authResolved
                      ? undefined
                      : signedIn
                        ? 'success'
                        : authPhase === 'pending'
                          ? 'warning'
                          : undefined
                  }
                />
                {!authResolved
                  ? zh ? '同步中…' : 'Checking…'
                  : signedIn
                    ? zh ? '已连接' : 'Connected'
                    : authPhase === 'pending'
                      ? zh ? '等待授权' : 'Pending'
                      : zh ? '未连接' : 'Disconnected'}
              </span>
              {headerExtra}
            </div>
            <div className="np-subtitle">
              {!authResolved
                ? zh ? '正在恢复账号与工作区状态…' : 'Restoring account state…'
                : signedIn
                  ? [user?.email, activeWorkspace?.name].filter(Boolean).join(' · ')
                  : zh
                    ? '通过浏览器授权连接，管理订阅配额、API Key 与团队资源。'
                    : 'Connect via browser OAuth to manage billing, keys, and resources.'}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {signedIn && workspaces.length > 0 && (
            <WorkspaceSwitcher
              workspaces={workspaces}
              activeId={activeWorkspace?.id || ''}
              locale={locale}
              onChange={(id) => void selectWorkspace(id)}
            />
          )}
          {signedIn && (
            <button
              className="np-btn np-btn-sm"
              onClick={() => void surfaceCtx.refresh()}
              disabled={revalidating || busy}
            >
              {revalidating ? (zh ? '同步中…' : 'Syncing…') : zh ? '刷新' : 'Refresh'}
            </button>
          )}
          {adapter.consoleUrls?.billing && (
            <button className="np-btn np-btn-sm" onClick={() => void openExternalSafe(adapter.consoleUrls?.billing)}>
              {zh ? '网页控制台' : 'Web Console'}
            </button>
          )}
          {!authResolved ? null : signedIn ? (
            <button className="np-btn np-btn-sm np-btn-ghost" disabled={busy} onClick={() => void handleSignOut()}>
              {zh ? '退出登录' : 'Sign Out'}
            </button>
          ) : (
            <button className="np-btn np-btn-primary np-btn-sm" disabled={busy} onClick={() => void handleSignIn()}>
              {authPhase === 'pending' ? (zh ? '等待授权…' : 'Waiting…') : zh ? '立即连接' : 'Connect'}
            </button>
          )}
        </div>
      </header>

      {/* Nomi 统一网关与三方模型打通状态横幅 */}
      {signedIn && activeWorkspace && adapter.ensureGatewayConnected && (
        <div className="np-banner" data-tone={gwStatus.connected ? 'success' : 'accent'}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
              <span className="np-status-dot" data-tone={gwStatus.connected ? 'success' : 'warning'} />
              {gwStatus.connected
                ? zh
                  ? `已打通 Nomi 统一网关 · ${gwStatus.modelCount ?? '—'} 个模型可用`
                  : `Connected to Nomi Gateway · ${gwStatus.modelCount ?? '—'} models`
                : zh
                  ? '尚未打通到 Nomi 三方供应商与模型选择器'
                  : 'Not yet connected to Nomi Model Picker'}
            </div>
            <div className="np-subtitle">
              {gwStatus.connected
                ? zh
                  ? `供应商：${gwStatus.providerName || brandName}${gwStatus.syncedKeyMasked ? ` · 密钥 ${gwStatus.syncedKeyMasked}` : ''}。打开对话左下角「模型」即可切换。`
                  : `Provider: ${gwStatus.providerName || brandName}${gwStatus.syncedKeyMasked ? ` · Key ${gwStatus.syncedKeyMasked}` : ''}. Open the model picker to use.`
                : zh
                  ? '点击右侧按钮自动选取或创建工作区 API Key，并将可用模型同步到对话模型选择器与 Agent 供应商列表。'
                  : 'Automatically pick or create a workspace API key and register models in the Nomi gateway.'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className={gwStatus.connected ? 'np-btn np-btn-sm' : 'np-btn np-btn-primary np-btn-sm'}
              disabled={syncingGw || busy}
              onClick={() => void connectGateway(activeWorkspace, { force: true })}
            >
              {syncingGw
                ? zh ? '同步中…' : 'Syncing…'
                : gwStatus.connected
                  ? zh ? '重新同步模型' : 'Resync Models'
                  : zh ? '一键打通到 Nomi' : 'Connect to Nomi'}
            </button>
          </div>
        </div>
      )}

      {error && <div className="np-notice np-notice-danger">{error}</div>}
      {notice && <div className="np-notice np-notice-success">{notice}</div>}

      {loading && !authResolved ? (
        <div className="np-card" style={{ color: 'var(--cd-color-text-muted)' }}>
          {zh ? '正在加载账户与工作区信息…' : 'Loading account…'}
        </div>
      ) : !signedIn ? (
        <EmptyNotice
          title={zh ? `连接 ${brandName}` : `Connect ${brandName}`}
          badge={headerExtra}
          description={
            zh
              ? '使用浏览器安全完成 OAuth PKCE 登录，会话令牌全程由本机系统钥匙串加密保管，登录后自动打通三方模型。'
              : 'Sign in via browser OAuth PKCE. Your session token stays in the OS keychain.'
          }
          action={
            <>
              <button className="np-btn np-btn-primary" disabled={busy} onClick={() => void handleSignIn()}>
                {authPhase === 'pending'
                  ? zh ? '等待浏览器授权…' : 'Waiting for browser…'
                  : zh ? '通过浏览器授权连接' : 'Connect via Browser'}
              </button>
              {authPhase === 'pending' && adapter.cancelSignIn && (
                <button className="np-btn" disabled={busy} onClick={() => void handleCancelSignIn()}>
                  {zh ? '取消' : 'Cancel'}
                </button>
              )}
            </>
          }
        />
      ) : (
        <>
          <nav className="np-tabs" role="tablist">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                data-active={activeTab === tab.id ? 'true' : undefined}
                className="np-tab"
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {/* 概览与配额 */}
          {activeTab === 'overview' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="np-overview-grid">
                <div className="np-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="np-eyebrow">{zh ? '可用总余额' : 'Total Available Balance'}</span>
                    {activeWorkspace && (
                      <span className="np-badge" data-tone={activeWorkspace.kind === 'organization' ? 'accent' : undefined}>
                        {activeWorkspace.kind === 'organization'
                          ? zh ? '团队工作区' : 'Organization'
                          : zh ? '个人工作区' : 'Personal'}
                      </span>
                    )}
                  </div>
                  <div className="np-metric-value">
                    {formatMoneyAmount(billing?.totalBalance ?? activeWorkspace?.balance) || '—'}
                  </div>
                  {billing?.expiringSoon && (
                    <div className="np-notice" style={{ padding: '6px 10px', fontSize: 12 }}>
                      {zh
                        ? `${formatMoneyAmount(billing.expiringSoon.amount)} 将于 ${billing.expiringSoon.atIso.slice(0, 10)} 过期`
                        : `${formatMoneyAmount(billing.expiringSoon.amount)} expiring ${billing.expiringSoon.atIso.slice(0, 10)}`}
                    </div>
                  )}
                  {(billing?.walletBuckets?.length ?? 0) > 0 && (
                    <div className="np-bucket-grid">
                      {billing!.walletBuckets!.map((b) => (
                        <div key={b.id} className="np-sunken">
                          <div className="np-eyebrow">{pickLocaleText(b.label, locale)}</div>
                          <div className="np-metric-sm" style={{ marginTop: 4 }}>
                            {formatMoneyAmount(b.amount)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="np-card">
                  <span className="np-eyebrow">{zh ? '当前订阅方案' : 'Current Subscription'}</span>
                  <div className="np-metric-value" style={{ fontSize: 22 }}>
                    {billing?.planName || (zh ? '按量计费' : 'Pay as you go')}
                  </div>
                  {billing?.status && (
                    <div>
                      <span className="np-badge" data-tone={billing.status === 'active' ? 'success' : 'warning'}>
                        {billing.status}
                      </span>
                    </div>
                  )}
                  {billing?.periodEndIso && (
                    <div className="np-subtitle">
                      {billing.cancelAtPeriodEnd
                        ? zh ? '当前周期结束取消：' : 'Cancels at: '
                        : zh ? '下次续费时间：' : 'Renews at: '}
                      {billing.periodEndIso.slice(0, 10)}
                    </div>
                  )}
                  {(billing?.quotaWindows ?? []).map((qw) => (
                    <QuotaBar key={qw.id} window={qw} locale={locale} />
                  ))}
                </div>
              </div>

              {discounts.length > 0 && (
                <div className="np-card">
                  <span className="np-eyebrow">{zh ? '专属折扣与活动' : 'Active Discounts'}</span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {discounts.map((d) => (
                      <div
                        key={d.id}
                        className="np-sunken"
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span className="np-badge" data-tone="accent">{d.badge}</span>
                          <span style={{ fontWeight: 500 }}>{d.label}</span>
                          <span className="np-subtitle">{d.scope}{d.accountName ? ` · ${d.accountName}` : ''}</span>
                        </div>
                        {d.endsAtIso && (
                          <span className="np-subtitle">
                            {zh ? `有效期至 ${d.endsAtIso.slice(0, 10)}` : `Until ${d.endsAtIso.slice(0, 10)}`}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {adapter.consoleUrls?.billing && (
                  <button className="np-btn np-btn-sm" onClick={() => void openExternalSafe(adapter.consoleUrls?.billing)}>
                    {zh ? '网页账单控制台' : 'Web Billing Console'}
                  </button>
                )}
                {adapter.consoleUrls?.teamAdmin && (
                  <button className="np-btn np-btn-sm" onClick={() => void openExternalSafe(adapter.consoleUrls?.teamAdmin)}>
                    {zh ? '团队与席位管理' : 'Team & Seat Admin'}
                  </button>
                )}
                {adapter.consoleUrls?.docs && (
                  <button className="np-btn np-btn-sm np-btn-ghost" onClick={() => void openExternalSafe(adapter.consoleUrls?.docs)}>
                    {zh ? '开发文档' : 'Docs'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* API Key 与模型资源 */}
          {activeTab === 'keys' && activeWorkspace && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {resources && (
                <div className="np-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div>
                      <div className="np-eyebrow">{zh ? '工作区资源与生效路由约束' : 'Workspace Resources & Constraints'}</div>
                      <div className="np-subtitle" style={{ marginTop: 2 }}>
                        {zh
                          ? '工作区下所有 API Key 共同继承以下路由策略与模型范围'
                          : 'Applied across keys in this workspace'}
                      </div>
                    </div>
                    {(resources.catalogModels?.length ?? 0) > 0 && (
                      <button
                        className="np-btn np-btn-xs"
                        onClick={() => setShowCatalogModels((v) => !v)}
                      >
                        {showCatalogModels
                          ? zh ? '收起平台模型目录' : 'Hide Catalog'
                          : zh
                            ? `浏览平台模型 (${resources.catalogModels!.length})`
                            : `Browse Catalog (${resources.catalogModels!.length})`}
                      </button>
                    )}
                  </div>
                  <div className="np-stats-grid">
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '货源范围' : 'Tier Scope'}</div>
                      <div className="np-metric-sm" style={{ marginTop: 4 }}>
                        {formatTierLabel(resources.routing?.tierScope, zh)}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '路由偏好' : 'Routing Sort'}</div>
                      <div className="np-metric-sm" style={{ marginTop: 4 }}>
                        {formatSortLabel(resources.routing?.sort, zh)}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '模型白名单' : 'Model Allowlist'}</div>
                      <div className="np-metric-sm" style={{ marginTop: 4 }}>
                        {resources.allowedModels.length > 0
                          ? zh ? `${resources.allowedModels.length} 个模型` : `${resources.allowedModels.length} models`
                          : zh ? '不限（全量）' : 'All'}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '上游供应商' : 'Upstream Providers'}</div>
                      <div className="np-metric-sm" style={{ marginTop: 4 }}>
                        {resources.catalogProviders?.length ?? 0}
                      </div>
                    </div>
                  </div>
                  {(resources.limitLabels?.length ?? 0) > 0 && (
                    <div className="np-key-meta">
                      {resources.limitLabels!.map((lbl) => (
                        <span key={lbl} className="np-badge">{lbl}</span>
                      ))}
                    </div>
                  )}
                  {showCatalogModels && (
                    <div className="np-expand-box">
                      <input
                        className="np-input"
                        placeholder={zh ? '搜索模型 ID 或厂商，例如 claude、gpt、deepseek…' : 'Filter catalog models…'}
                        value={catalogQuery}
                        onChange={(e) => setCatalogQuery(e.target.value)}
                      />
                      <div className="np-chip-list">
                        {filteredCatalogModels.map((m) => (
                          <span key={m.id} className="np-chip">
                            {m.id}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {adapter.createKey && (
                <div className="np-card">
                  <div className="np-eyebrow">{zh ? '创建工作区 API Key' : 'Create Workspace API Key'}</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      className="np-input"
                      style={{ flex: 1, minWidth: 200 }}
                      placeholder={zh ? '例如：Nomi 桌面端 / 团队开发' : 'e.g. Nomi Desktop'}
                      value={newKeyName}
                      onChange={(e) => setNewKeyName(e.target.value)}
                    />
                    <button
                      className="np-btn np-btn-primary"
                      disabled={busy || !newKeyName.trim()}
                      onClick={() => void handleCreateKey()}
                    >
                      {zh ? '创建 Key' : 'Create Key'}
                    </button>
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--cd-color-text-muted)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={syncOnCreate}
                      onChange={(e) => setSyncOnCreate(e.target.checked)}
                    />
                    {zh ? '创建后立即接入 Nomi 统一网关并同步模型' : 'Immediately connect this key to Nomi gateway'}
                  </label>
                  {adapter.keyPolicySchema && adapter.keyPolicySchema.length > 0 && (
                    <DynamicPolicyForm
                      fields={adapter.keyPolicySchema}
                      value={newKeyPolicy}
                      locale={locale}
                      onChange={setNewKeyPolicy}
                    />
                  )}
                </div>
              )}

              <div className="np-card" style={{ padding: 0, overflow: 'hidden' }}>
                <div className="np-table-wrap">
                  <table className="np-table">
                    <thead>
                      <tr>
                        <th>{zh ? '名称与策略' : 'Name & Policy'}</th>
                        <th>{zh ? '脱敏密钥' : 'Masked Key'}</th>
                        <th>{zh ? '状态' : 'Status'}</th>
                        <th>{zh ? '已消费' : 'Spent'}</th>
                        <th>{zh ? '操作' : 'Actions'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {keys.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--cd-color-text-muted)', textAlign: 'center', padding: 24 }}>
                            {zh ? '暂无 API Key，在上方创建一把即可同步到 Nomi 网关' : 'No API keys yet'}
                          </td>
                        </tr>
                      ) : (
                        keys.map((k) => {
                          const isSystem = Boolean(k.managedByPlatform || k.source === 'system');
                          const isGwActive = Boolean(gwStatus.connected && gwStatus.syncedKeyId === k.id);
                          const isExpanded = expandedKeyId === k.id;
                          const kModels = keyModelsMap[k.id] ?? [];
                          const kq = keyModelQuery.trim().toLowerCase();
                          const filteredKeyModels = kq
                            ? kModels.filter((m) => m.toLowerCase().includes(kq))
                            : kModels;
                          return (
                            <React.Fragment key={k.id}>
                              <tr>
                                <td>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 500 }}>{k.name}</span>
                                    {isSystem && (
                                      <span className="np-badge">{zh ? '平台托管' : 'System'}</span>
                                    )}
                                    {isGwActive && (
                                      <span className="np-badge" data-tone="accent">
                                        {zh ? 'Nomi 当前使用' : 'Active in Nomi'}
                                      </span>
                                    )}
                                  </div>
                                  {((k.routingLabels?.length ?? 0) > 0 || (k.limitLabels?.length ?? 0) > 0) && (
                                    <div className="np-key-meta">
                                      {(k.routingLabels ?? []).map((lbl) => (
                                        <span key={lbl} className="np-badge">{lbl}</span>
                                      ))}
                                      {(k.limitLabels ?? []).map((lbl) => (
                                        <span key={lbl} className="np-badge">{lbl}</span>
                                      ))}
                                    </div>
                                  )}
                                </td>
                                <td style={{ fontFamily: 'var(--cd-font-mono)', color: 'var(--cd-color-text-muted)' }}>
                                  {k.masked}
                                </td>
                                <td>
                                  <span className="np-badge" data-tone={k.status === 'active' ? 'success' : 'warning'}>
                                    {k.status === 'active' ? (zh ? '启用' : 'Active') : zh ? '停用' : 'Disabled'}
                                  </span>
                                </td>
                                <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                  {k.spent ? formatMoneyAmount(k.spent) : '—'}
                                </td>
                                <td>
                                  {isSystem ? (
                                    <span className="np-subtitle">{zh ? '由平台维护' : 'Managed'}</span>
                                  ) : (
                                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                      {adapter.syncKeyToGateway && k.status === 'active' && (
                                        <button
                                          className={isGwActive ? 'np-btn np-btn-xs' : 'np-btn np-btn-primary np-btn-xs'}
                                          disabled={busy || syncingGw}
                                          onClick={() => void handleSyncKey(k.id)}
                                        >
                                          {isGwActive
                                            ? zh ? '重新同步' : 'Resync'
                                            : zh ? '设为 Nomi 网关' : 'Use in Nomi'}
                                        </button>
                                      )}
                                      {adapter.listKeyModels && k.status === 'active' && (
                                        <button
                                          className="np-btn np-btn-xs"
                                          disabled={keyModelsLoading === k.id}
                                          onClick={() => void handleToggleKeyModels(k.id)}
                                        >
                                          {isExpanded
                                            ? zh ? '收起模型' : 'Hide Models'
                                            : keyModelsLoading === k.id
                                              ? zh ? '读取中…' : 'Loading…'
                                              : zh ? '可用模型' : 'Models'}
                                        </button>
                                      )}
                                      {adapter.updateKey && (
                                        <button
                                          className="np-btn np-btn-xs"
                                          disabled={busy}
                                          onClick={async () => {
                                            setBusy(true);
                                            try {
                                              await adapter.updateKey!(client, activeWorkspace, k.id, {
                                                status: k.status === 'active' ? 'disabled' : 'active',
                                              });
                                              if (adapter.listKeys) {
                                                const freshKeys = await adapter.listKeys(client, activeWorkspace);
                                                setKeys(freshKeys);
                                                mutateCache((draft) => {
                                                  draft.byWorkspace[activeWorkspace.id] = {
                                                    ...draft.byWorkspace[activeWorkspace.id],
                                                    keys: freshKeys,
                                                    keysAt: Date.now(),
                                                  };
                                                });
                                              }
                                            } catch (err) {
                                              setError(errorText(err));
                                            } finally {
                                              setBusy(false);
                                            }
                                          }}
                                        >
                                          {k.status === 'active' ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
                                        </button>
                                      )}
                                      {adapter.revokeKey && (
                                        <button
                                          className="np-btn np-btn-danger np-btn-xs"
                                          disabled={busy}
                                          onClick={async () => {
                                            const ok = await client.ui.confirm(
                                              zh
                                                ? `确定吊销 API Key「${k.name}」吗？此操作不可撤销。`
                                                : `Revoke API key "${k.name}"? This cannot be undone.`,
                                              { title: zh ? '吊销 Key' : 'Revoke Key', danger: true },
                                            );
                                            if (!ok) return;
                                            setBusy(true);
                                            try {
                                              await adapter.revokeKey!(client, activeWorkspace, k.id);
                                              if (adapter.listKeys) {
                                                const freshKeys = await adapter.listKeys(client, activeWorkspace);
                                                setKeys(freshKeys);
                                                mutateCache((draft) => {
                                                  draft.byWorkspace[activeWorkspace.id] = {
                                                    ...draft.byWorkspace[activeWorkspace.id],
                                                    keys: freshKeys,
                                                    keysAt: Date.now(),
                                                  };
                                                });
                                              }
                                            } catch (err) {
                                              setError(errorText(err));
                                            } finally {
                                              setBusy(false);
                                            }
                                          }}
                                        >
                                          {zh ? '吊销' : 'Revoke'}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                              {isExpanded && (
                                <tr>
                                  <td colSpan={5} style={{ padding: '0 14px 12px', borderBottom: '1px solid var(--cd-color-border-subtle)' }}>
                                    <div className="np-expand-box">
                                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <span className="np-eyebrow">
                                          {zh
                                            ? `该 Key 可调用的模型资源（${kModels.length}）`
                                            : `Available Models (${kModels.length})`}
                                        </span>
                                        <input
                                          className="np-input"
                                          style={{ width: 220, height: 28, fontSize: 12 }}
                                          placeholder={zh ? '筛选模型…' : 'Filter…'}
                                          value={keyModelQuery}
                                          onChange={(e) => setKeyModelQuery(e.target.value)}
                                        />
                                      </div>
                                      {keyModelsLoading === k.id ? (
                                        <div className="np-subtitle">{zh ? '正在从网关查询可用模型…' : 'Loading models…'}</div>
                                      ) : filteredKeyModels.length === 0 ? (
                                        <div className="np-subtitle">{zh ? '无匹配模型' : 'No matching models'}</div>
                                      ) : (
                                        <div className="np-chip-list">
                                          {filteredKeyModels.map((m) => (
                                            <span key={m} className="np-chip">{m}</span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 用量与费用分析 */}
          {activeTab === 'usage' && (
            <div className="np-card" style={{ gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div className="np-seg" role="group" aria-label={zh ? '分组维度' : 'Group by'}>
                  {(
                    [
                      ['model', zh ? '按模型' : 'By Model'],
                      ['provider', zh ? '按供应商' : 'By Provider'],
                      ['key', zh ? '按 API Key' : 'By Key'],
                    ] as const
                  ).map(([dim, label]) => (
                    <button
                      key={dim}
                      type="button"
                      className="np-seg-btn"
                      data-active={usageDim === dim ? 'true' : undefined}
                      onClick={() => setUsageDim(dim)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {rangeSelector}
              </div>

              {usage ? (
                <>
                  <div className="np-stats-grid">
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '请求数' : 'Requests'}</div>
                      <div className="np-metric-sm" style={{ fontSize: 18, marginTop: 4 }}>
                        {usage.requests.toLocaleString()}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '总 Tokens' : 'Total Tokens'}</div>
                      <div className="np-metric-sm" style={{ fontSize: 18, marginTop: 4 }}>
                        {formatCompactNumber(usage.tokens)}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '输入 / 输出' : 'In / Out'}</div>
                      <div className="np-metric-sm" style={{ fontSize: 14, marginTop: 6 }}>
                        {formatCompactNumber(usage.inputTokens ?? 0)} / {formatCompactNumber(usage.outputTokens ?? 0)}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '缓存读 / 写' : 'Cache R / W'}</div>
                      <div className="np-metric-sm" style={{ fontSize: 14, marginTop: 6 }}>
                        {formatCompactNumber(usage.cacheReadTokens ?? 0)} / {formatCompactNumber(usage.cacheWriteTokens ?? 0)}
                      </div>
                    </div>
                    <div className="np-sunken">
                      <div className="np-eyebrow">{zh ? '总费用' : 'Total Cost'}</div>
                      <div className="np-metric-sm" style={{ fontSize: 18, marginTop: 4 }}>
                        {usage.cost ? formatMoneyAmount(usage.cost) : '—'}
                      </div>
                    </div>
                    {usage.perRequestCost && (
                      <div className="np-sunken">
                        <div className="np-eyebrow">{zh ? '单次均价' : 'Avg / Req'}</div>
                        <div className="np-metric-sm" style={{ fontSize: 16, marginTop: 5 }}>
                          {formatMoneyAmount(usage.perRequestCost)}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="np-table-wrap">
                    <table className="np-table">
                      <thead>
                        <tr>
                          <th>
                            {usageDim === 'provider'
                              ? zh ? '供应商' : 'Provider'
                              : usageDim === 'key'
                                ? 'API Key'
                                : zh ? '模型' : 'Model'}
                          </th>
                          <th>{zh ? '请求数' : 'Requests'}</th>
                          <th>Tokens</th>
                          <th>{zh ? '费用' : 'Cost'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeUsageRows.length === 0 ? (
                          <tr>
                            <td colSpan={4} style={{ color: 'var(--cd-color-text-muted)', textAlign: 'center', padding: 20 }}>
                              {zh ? '该时间范围内暂无明细数据' : 'No breakdown data in this range'}
                            </td>
                          </tr>
                        ) : (
                          activeUsageRows.map((row) => (
                            <tr key={row.label}>
                              <td style={{ fontFamily: 'var(--cd-font-mono)' }}>{row.label}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{row.requests.toLocaleString()}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{row.tokens.toLocaleString()}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {row.cost ? formatMoneyAmount(row.cost) : '—'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div style={{ color: 'var(--cd-color-text-muted)' }}>
                  {zh ? '正在加载用量统计…' : 'Loading usage data…'}
                </div>
              )}
            </div>
          )}

          {/* 账单流水 */}
          {activeTab === 'ledger' && (
            <div className="np-card" style={{ gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="np-eyebrow">{zh ? '账户资金与扣费流水' : 'Account Ledger'}</span>
                {rangeSelector}
              </div>
              <div className="np-table-wrap">
                <table className="np-table">
                  <thead>
                    <tr>
                      <th>{zh ? '时间' : 'Time'}</th>
                      <th>{zh ? '类型' : 'Type'}</th>
                      <th>{zh ? '金额' : 'Amount'}</th>
                      <th>{zh ? '备注' : 'Note'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ color: 'var(--cd-color-text-muted)', textAlign: 'center', padding: 24 }}>
                          {zh ? '该时间范围内暂无账单流水' : 'No ledger entries'}
                        </td>
                      </tr>
                    ) : (
                      ledger.map((item) => {
                        const isNeg = item.amount.raw.startsWith('-');
                        const formatted = formatMoneyAmount(item.amount);
                        const displayAmt = item.signed === false ? '—' : isNeg ? formatted : `+${formatted}`;
                        return (
                          <tr key={item.id}>
                            <td style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--cd-color-text-muted)' }}>
                              {item.at.slice(0, 19).replace('T', ' ')}
                            </td>
                            <td>
                              <span className="np-badge" data-tone={item.kind === 'usage' ? undefined : 'accent'}>
                                {item.kind === 'usage' ? (zh ? '用量扣费' : 'usage') : item.entryType || item.kind}
                              </span>
                            </td>
                            <td
                              className={isNeg ? 'np-amt-neg' : 'np-amt-pos'}
                              style={{ fontFamily: 'var(--cd-font-mono)', fontVariantNumeric: 'tabular-nums', fontWeight: 500 }}
                            >
                              {displayAmt}
                            </td>
                            <td style={{ color: 'var(--cd-color-text-muted)' }}>{item.note || '—'}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {customTab && customTab.render(surfaceCtx)}
        </>
      )}
    </div>
  );
};

export function createProviderWorkbenchApp(adapter: ProviderWorkbenchAdapter): void {
  const mountNode = document.getElementById('root');
  if (!mountNode) return;
  const root = createRoot(mountNode);
  const slowTimer = setTimeout(() => {
    root.render(
      <div style={{ padding: 16, color: 'var(--cd-color-text-muted)', fontSize: 12 }}>
        Loading…
      </div>,
    );
  }, 250);
  void defineWorkbenchPlugin()
    .then((client) => {
      clearTimeout(slowTimer);
      root.render(<ProviderWorkbenchRoot client={client} adapter={adapter} />);
    })
    .catch((err) => {
      clearTimeout(slowTimer);
      root.render(
        <div style={{ padding: 20, color: 'var(--cd-color-danger)', fontSize: 12 }}>
          Host bridge unavailable: {errorText(err)}
        </div>,
      );
    });
}
