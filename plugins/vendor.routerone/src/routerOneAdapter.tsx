import type { NomiPluginClient } from '../../../shared/plugin-client/client';
import type {
  MoneyAmount,
  ProviderBillingSummary,
  ProviderDiscountItem,
  ProviderGatewaySyncStatus,
  ProviderKeyItem,
  ProviderLedgerItem,
  ProviderUsageRow,
  ProviderUsageSummary,
  ProviderUser,
  ProviderWorkbenchAdapter,
  ProviderWorkspace,
  ProviderWorkspaceResources,
  QuotaWindow,
} from '../../../shared/provider-kit/types';
import { formatMoneyAmount, parseDisplayToRaw } from '../../../shared/workbench-ui/money';

import { DevEnvSwitcher } from './DevEnvPanel';
import {
  DEV_ENV_KV_KEY,
  getRouterOneEnv,
  isRouterOneDevBuild,
  LOCAL_DEV_ENDPOINTS,
  PRODUCTION_ENDPOINTS,
  type RouterOneEnvEndpoints,
} from './envConfig';
import { TeamSidebarNav } from './team/TeamSidebarNav';
import { clearTeamMemoryCaches, TeamWorkspaceView } from './team/TeamWorkspaceViews';

const BASE_ENV = isRouterOneDevBuild ? LOCAL_DEV_ENDPOINTS : PRODUCTION_ENDPOINTS;
const KV_GATEWAY_SYNC_META = 'gateway_sync_meta';
const KV_PUBLIC_CATALOG = 'ro_public_catalog_v1';
const MANAGED_KEY = isRouterOneDevBuild ? 'routerone-team-dev' : 'routerone-team';
const DEFAULT_KEY_NAME = isRouterOneDevBuild ? 'Nomi Desktop (Dev)' : 'Nomi Desktop';
const DEFAULT_KEY_EXPIRES_DAYS = 90;
const AUTO_KEY_EXPIRES_DAYS = 30;
const AUTO_KEY_DEFAULT_RPM = 120;
const ME_TTL_MS = 30_000;
const CATALOG_TTL_MS = 15 * 60_000;

interface CachedPublicCatalog {
  at: number;
  models: Array<{
    id: string;
    name?: string;
    manufacturer?: string;
    providers?: string[];
  }>;
  providers: Array<{
    slug: string;
    name?: string;
    tiers?: string[];
  }>;
}

let meCache: { key: string; at: number; data: MeResponse | null } | null = null;
let meInflight: { key: string; promise: Promise<MeResponse | null> } | null = null;
let catalogMemCache: CachedPublicCatalog | null = null;
let catalogInflight: Promise<CachedPublicCatalog | null> | null = null;

function clearMeCache(): void {
  meCache = null;
  meInflight = null;
}

interface MeResponse {
  user?: { id?: string; name?: string; email?: string; image?: string };
  workspaces?: Array<{
    id: string;
    name?: string;
    kind?: string;
    role?: string;
    accountId?: string;
    availableNano?: string;
    account?: { id?: string; name?: string; kind?: string; availableNano?: string };
  }>;
}

interface RawKeyRow {
  id: string;
  name: string;
  source?: string;
  feature?: string;
  prefix?: string;
  suffix?: string;
  status: string;
  limits?: {
    rpm?: number;
    allowedModels?: string[];
    spend?: {
      totalNano?: string;
      dailyNano?: string;
      weeklyNano?: string;
      monthlyNano?: string;
    };
  };
  routing?: {
    sort?: string;
    tierScope?: string;
    providers?: string[];
  } | null;
  spent?: string | { totalNano?: string; total?: string };
  lastUsedAt?: string;
  expiresAt?: string;
}

interface RawDiscountGroup {
  account?: string;
  accountId?: string;
  owner?: string;
  accountName?: string;
  discounts?: Array<{
    scope?: string;
    scopeRef?: string;
    multiplier?: number;
    percentOff?: number;
    label?: string;
    endsAt?: string;
    matches?: number;
  }>;
}

interface RawUsageBucket {
  day?: string;
  label?: string;
  requests?: number | string;
  tokens?: number | string;
  costNano?: string;
}

interface RawUsagePayload {
  totals?: {
    requests?: number | string;
    inputTokens?: number | string;
    outputTokens?: number | string;
    cacheReadTokens?: number | string;
    cacheWriteTokens?: number | string;
    totalTokens?: number | string;
    costNano?: string;
    totalNano?: string;
    perRequestNano?: string;
  };
  requests?: number | string;
  tokens?: number | string;
  totalCostNano?: string;
  byModel?: RawUsageBucket[];
  byDayModel?: RawUsageBucket[];
  byProvider?: RawUsageBucket[];
  byKey?: RawUsageBucket[];
  models?: Array<{ model: string; requests: number; tokens: number; costNano?: string }>;
}

interface RawCatalogModel {
  id?: string;
  slug?: string;
  name?: string;
  upcoming?: boolean;
  manufacturer?: { slug?: string; name?: string };
  providers?: Array<{ slug?: string }>;
}

interface RawCatalogProvider {
  slug?: string;
  name?: string;
  tiers?: string[];
}

interface StoredGatewaySyncMeta {
  workspaceId?: string;
  keyId?: string;
  keyMasked?: string;
  modelCount?: number;
  providerId?: string;
  updatedAt?: number;
}

function gatewayOriginOf(gatewayBase: string): string {
  return gatewayBase.trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

function nanoUsd(raw: unknown): MoneyAmount | undefined {
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    return { raw: raw.trim(), scaleDecimals: 9, unit: 'USD' };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { raw: String(Math.round(raw)), scaleDecimals: 9, unit: 'USD' };
  }
  return undefined;
}

function numVal(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function parseBigIntSafe(raw: string | undefined): bigint | null {
  if (!raw || !/^-?\d+$/.test(raw.trim())) return null;
  try {
    return BigInt(raw.trim());
  } catch {
    return null;
  }
}

function pickPlanName(name: unknown): string | undefined {
  if (typeof name === 'string' && name.trim()) return name.trim();
  if (name && typeof name === 'object') {
    const rec = name as Record<string, unknown>;
    for (const k of ['zh-Hans', 'zh', 'en']) {
      if (typeof rec[k] === 'string' && (rec[k] as string).trim()) return (rec[k] as string).trim();
    }
    for (const v of Object.values(rec)) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return undefined;
}

function buildRangeQuery(days = 30): string {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days || 30)));
  const to = new Date();
  const from = new Date(to.getTime() - safeDays * 86_400_000);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const params = new URLSearchParams({
    from: from.toISOString(),
    to: to.toISOString(),
    tz,
  });
  return params.toString();
}

function ledgerSignedNano(kind: string, raw: string): { raw: string; signed: boolean } {
  const a = raw.trim();
  if (!a || !/^-?\d+$/.test(a)) return { raw: '0', signed: false };
  if (kind !== 'usage') return { raw: a, signed: true };
  if (a.startsWith('-') || a === '0') return { raw: a, signed: true };
  return { raw: `-${a}`, signed: true };
}

function aggregateBuckets(buckets: RawUsageBucket[] | undefined): ProviderUsageRow[] {
  if (!Array.isArray(buckets) || buckets.length === 0) return [];
  const map = new Map<string, { label: string; requests: number; tokens: number; cost: bigint; hasCost: boolean }>();
  for (const b of buckets) {
    const label = (b.label || b.day || '—').trim();
    const cur = map.get(label) ?? { label, requests: 0, tokens: 0, cost: 0n, hasCost: false };
    cur.requests += numVal(b.requests);
    cur.tokens += numVal(b.tokens);
    const c = parseBigIntSafe(b.costNano);
    if (c !== null) {
      cur.cost += c;
      cur.hasCost = true;
    }
    map.set(label, cur);
  }
  return [...map.values()]
    .sort((a, b) => {
      if (a.hasCost && b.hasCost && a.cost !== b.cost) return b.cost > a.cost ? 1 : -1;
      if (b.tokens !== a.tokens) return b.tokens - a.tokens;
      return b.requests - a.requests;
    })
    .map((item) => ({
      label: item.label,
      requests: item.requests,
      tokens: item.tokens,
      cost: item.hasCost ? nanoUsd(item.cost.toString()) : undefined,
    }));
}

function sortLabel(sort?: string): string {
  switch (sort) {
    case 'price':
      return '价格优先';
    case 'latency':
      return '低延迟';
    case 'throughput':
      return '高吞吐';
    case 'reliability':
      return '高可靠';
    case 'balanced':
      return '均衡';
    default:
      return sort || '';
  }
}

function tierLabel(tier?: string): string {
  switch (tier) {
    case 'quality':
      return '品质货源';
    case 'value':
      return '性价比';
    case 'all':
      return '全部货源';
    default:
      return tier || '';
  }
}

function keyLimitLabels(limits: RawKeyRow['limits']): string[] {
  if (!limits) return [];
  const out: string[] = [];
  if (typeof limits.rpm === 'number' && limits.rpm > 0) out.push(`${limits.rpm} RPM`);
  if (Array.isArray(limits.allowedModels) && limits.allowedModels.length > 0) {
    out.push(`白名单 ${limits.allowedModels.length} 模型`);
  }
  if (limits.spend?.dailyNano) {
    const m = formatMoneyAmount(nanoUsd(limits.spend.dailyNano));
    if (m) out.push(`日限 ${m}`);
  }
  if (limits.spend?.weeklyNano) {
    const m = formatMoneyAmount(nanoUsd(limits.spend.weeklyNano));
    if (m) out.push(`周限 ${m}`);
  }
  if (limits.spend?.monthlyNano) {
    const m = formatMoneyAmount(nanoUsd(limits.spend.monthlyNano));
    if (m) out.push(`月限 ${m}`);
  }
  if (limits.spend?.totalNano) {
    const m = formatMoneyAmount(nanoUsd(limits.spend.totalNano));
    if (m) out.push(`总限 ${m}`);
  }
  return out;
}

function buildKeyCreatePayload(
  name: string,
  policy?: Record<string, unknown>,
  defaults?: { expiresDays?: number; rpm?: number },
): Record<string, unknown> {
  const rawExp = policy?.expiresDays ?? defaults?.expiresDays ?? DEFAULT_KEY_EXPIRES_DAYS;
  const expDays = Number(rawExp);
  const expiresAt =
    Number.isFinite(expDays) && expDays > 0
      ? new Date(Date.now() + Math.min(365, Math.floor(expDays)) * 86_400_000).toISOString()
      : new Date(Date.now() + DEFAULT_KEY_EXPIRES_DAYS * 86_400_000).toISOString();
  const body: Record<string, unknown> = { name, expiresAt };
  const limits: Record<string, unknown> = {};
  if (typeof defaults?.rpm === 'number' && defaults.rpm > 0) {
    limits.rpm = Math.floor(defaults.rpm);
  }

  if (policy) {
    const sort = typeof policy.sort === 'string' && policy.sort.trim() ? policy.sort.trim() : '';
    const tierScope =
      typeof policy.tierScope === 'string' && policy.tierScope.trim() ? policy.tierScope.trim() : '';
    if (sort || tierScope) {
      body.routing = {
        sort: sort || 'balanced',
        tierScope: tierScope || 'all',
      };
    }

    const rpmRaw = typeof policy.rpm === 'number' ? policy.rpm : Number(String(policy.rpm ?? '').trim());
    if (Number.isFinite(rpmRaw) && rpmRaw > 0) {
      limits.rpm = Math.floor(rpmRaw);
    }
    if (typeof policy.allowedModels === 'string') {
      const list = policy.allowedModels
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      // RouterOne 契约：为空时省略 allowedModels，避免等价于拒绝全部模型
      if (list.length > 0) limits.allowedModels = list;
    }
    const monthlyUsd = typeof policy.monthlyLimitUsd === 'string' ? policy.monthlyLimitUsd.trim() : '';
    if (monthlyUsd) {
      const monthlyNano = parseDisplayToRaw(monthlyUsd, 9);
      if (monthlyNano && monthlyNano !== '0') {
        limits.spend = { monthlyNano };
      }
    }
  }
  if (Object.keys(limits).length > 0) {
    body.limits = limits;
  }
  return body;
}

function sanitizeSlotSuffix(keyId: string): string {
  return keyId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
}

async function fetchMe(client: NomiPluginClient, opts?: { force?: boolean }): Promise<MeResponse | null> {
  const env = await getRouterOneEnv(client);
  const key = `${env.apiBase}:${env.authSlot}`;
  if (!opts?.force && meCache && meCache.key === key && Date.now() - meCache.at < ME_TTL_MS) {
    return meCache.data;
  }
  if (meInflight && meInflight.key === key) {
    return meInflight.promise;
  }
  const promise = client.net
    .request<MeResponse>({
      method: 'GET',
      url: `${env.apiBase}/me`,
      authSlot: env.authSlot,
    })
    .then((res) => {
      const data = res.ok ? (res.data ?? null) : null;
      if (res.ok) {
        meCache = { key, at: Date.now(), data };
      }
      return data;
    })
    .finally(() => {
      if (meInflight?.promise === promise) meInflight = null;
    });
  meInflight = { key, promise };
  return promise;
}

async function fetchPublicCatalogCached(
  client: NomiPluginClient,
  env: RouterOneEnvEndpoints,
): Promise<CachedPublicCatalog | null> {
  if (catalogMemCache && Date.now() - catalogMemCache.at < CATALOG_TTL_MS) {
    return catalogMemCache;
  }
  const snap = client.init.kvSnapshot?.[KV_PUBLIC_CATALOG] as CachedPublicCatalog | undefined;
  if (snap && typeof snap.at === 'number' && Array.isArray(snap.models) && Date.now() - snap.at < CATALOG_TTL_MS) {
    catalogMemCache = snap;
    return snap;
  }
  if (catalogInflight) return catalogInflight;

  catalogInflight = (async () => {
    const kvRes = await client.kv
      .get<CachedPublicCatalog>(KV_PUBLIC_CATALOG)
      .catch(() => ({ found: false, value: undefined }));
    if (
      kvRes.found &&
      kvRes.value &&
      typeof kvRes.value.at === 'number' &&
      Array.isArray(kvRes.value.models) &&
      Date.now() - kvRes.value.at < CATALOG_TTL_MS
    ) {
      catalogMemCache = kvRes.value;
      return kvRes.value;
    }

    const [mRes, pRes] = await Promise.all([
      client.net
        .request<RawCatalogModel[]>({
          method: 'GET',
          url: `${env.apiBase}/public/models`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
      client.net
        .request<RawCatalogProvider[]>({
          method: 'GET',
          url: `${env.apiBase}/public/providers`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
    ]);

    const models =
      mRes?.ok && Array.isArray(mRes.data)
        ? mRes.data
            .filter((rm) => !rm.upcoming)
            .map((rm) => ({
              id: rm.manufacturer?.slug && rm.slug ? `${rm.manufacturer.slug}/${rm.slug}` : rm.id || '',
              name: rm.name,
              manufacturer: rm.manufacturer?.name,
              providers: (rm.providers ?? []).map((p) => p.slug || '').filter(Boolean),
            }))
            .filter((m) => m.id)
        : [];

    const providers =
      pRes?.ok && Array.isArray(pRes.data)
        ? pRes.data
            .filter((p) => p.slug)
            .map((p) => ({ slug: p.slug!, name: p.name, tiers: p.tiers }))
        : [];

    if (models.length === 0 && providers.length === 0) {
      return kvRes.found ? (kvRes.value ?? null) : null;
    }
    const next: CachedPublicCatalog = { at: Date.now(), models, providers };
    catalogMemCache = next;
    await client.kv.set(KV_PUBLIC_CATALOG, next).catch(() => undefined);
    return next;
  })().finally(() => {
    catalogInflight = null;
  });
  return catalogInflight;
}

async function fetchRawKeys(client: NomiPluginClient, env: RouterOneEnvEndpoints, wsId: string): Promise<RawKeyRow[]> {
  const res = await client.net.request<RawKeyRow[]>({
    method: 'GET',
    url: `${env.apiBase}/workspaces/${encodeURIComponent(wsId)}/keys`,
    authSlot: env.authSlot,
  });
  // 安全加固：读取异常（如 503/500/429）必须抛出中止，绝不当成空列表误触发自动新建 Key
  if (!res.ok) {
    throw new Error(`读取 API Key 列表失败（HTTP ${res.status}）`);
  }
  if (!Array.isArray(res.data)) {
    throw new Error('读取 API Key 列表返回格式异常');
  }
  return res.data;
}

async function fetchCatalogDisplayNames(
  client: NomiPluginClient,
  env: RouterOneEnvEndpoints,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const catalog = await fetchPublicCatalogCached(client, env).catch(() => null);
  if (!catalog) return names;
  for (const m of catalog.models) {
    if (m.id && m.name) names.set(m.id, m.name);
  }
  return names;
}

class KeyRevealError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`无法读取 API Key（HTTP ${status}）`);
    this.status = status;
  }
}

async function captureAndListModels(
  client: NomiPluginClient,
  env: RouterOneEnvEndpoints,
  keyId: string,
): Promise<{ slot: string; masked?: string; modelIds: string[] }> {
  const slot = `${env.keySlotPrefix}${sanitizeSlotSuffix(keyId)}`;
  const rev = await client.secrets.captureFromEndpoint({
    method: 'POST',
    url: `${env.apiBase}/keys/${encodeURIComponent(keyId)}/reveal`,
    authSlot: env.authSlot,
    body: {},
    jsonPath: 'plaintext',
    targetSlot: slot,
    boundHost: env.gatewayHost,
  });
  if (!rev.ok || !rev.captured) {
    throw new KeyRevealError(rev.status);
  }
  const modelsRes = await client.net.request<{ data?: Array<{ id: string }> }>({
    method: 'GET',
    url: `${env.gatewayBase}/models`,
    authSlot: slot,
  });
  const modelIds =
    modelsRes.ok && Array.isArray(modelsRes.data?.data)
      ? modelsRes.data!.data!.map((m) => m.id).filter(Boolean)
      : [];
  return { slot, masked: rev.mask, modelIds };
}

async function syncSlotToGateway(params: {
  client: NomiPluginClient;
  env: RouterOneEnvEndpoints;
  ws: ProviderWorkspace;
  keyId: string;
  keyMasked?: string;
  slot: string;
  modelIds: string[];
  requestSetDefault?: boolean;
}): Promise<{ modelCount: number; cancelled?: boolean; providerId?: string }> {
  const { client, env, ws, keyId, keyMasked, slot, modelIds, requestSetDefault } = params;
  const displayNames = await fetchCatalogDisplayNames(client, env).catch(() => new Map<string, string>());
  const modelsPayload = modelIds.map((id) => {
    const label = displayNames.get(id);
    return label ? { id, label, enabled: true } : { id, enabled: true };
  });

  const saved = await client.providers.upsertManaged({
    managedKey: MANAGED_KEY,
    name: isRouterOneDevBuild ? `RouterOne Dev (${ws.name})` : `RouterOne (${ws.name})`,
    presetId: 'routerone',
    baseUrl: env.gatewayBase,
    urls: {
      chat: env.gatewayBase,
      responses: env.gatewayBase,
      messages: gatewayOriginOf(env.gatewayBase),
    },
    keySlot: slot,
    models: modelsPayload,
    balance: {
      url: `${env.gatewayBase}/credits`,
      method: 'GET',
      auth: 'bearer',
      mode: 'field',
      valuePath: 'balance',
      currency: 'USD',
    },
    enabled: true,
  });
  if (!saved.cancelled && saved.saved) {
    const meta: StoredGatewaySyncMeta = {
      workspaceId: ws.id,
      keyId,
      keyMasked,
      modelCount: modelIds.length,
      providerId: saved.providerId,
      updatedAt: Date.now(),
    };
    await client.kv.set(KV_GATEWAY_SYNC_META, meta).catch(() => undefined);
    // 默认模型切换走独立宿主确认操作，与供应商接入解耦
    if (requestSetDefault && modelIds.length > 0) {
      await client.providers
        .setDefaultModel({ managedKey: MANAGED_KEY, modelId: modelIds[0] })
        .catch(() => undefined);
    }
  }
  return {
    modelCount: modelIds.length,
    cancelled: saved.cancelled,
    providerId: saved.providerId,
  };
}

export const routerOneAdapter: ProviderWorkbenchAdapter = {
  vendorId: isRouterOneDevBuild ? 'vendor.routerone.dev' : 'vendor.routerone',
  presetId: 'routerone',
  displayName: isRouterOneDevBuild
    ? { zh: 'RouterOne 团队版 (Dev)', en: 'RouterOne Team (Dev)' }
    : { zh: 'RouterOne 团队版', en: 'RouterOne Team' },
  homepageUrl: BASE_ENV.webOrigin,
  consoleUrls: {
    billing: `${BASE_ENV.webOrigin}/console/billing`,
    teamAdmin: `${BASE_ENV.webOrigin}/console`,
    docs: `${BASE_ENV.webOrigin}/docs`,
  },
  gateway: {
    managedKey: MANAGED_KEY,
    urls: {
      chat: BASE_ENV.gatewayBase,
      responses: BASE_ENV.gatewayBase,
      messages: gatewayOriginOf(BASE_ENV.gatewayBase),
    },
    keySlotPrefix: BASE_ENV.keySlotPrefix,
  },
  pillSlotId: 'workspace-pill',
  billingSlotId: 'billing-hub',
  settingsSlotId: 'routerone-account',
  capabilities: {
    auth: 'pkce',
    workspaces: true,
    subscription: true,
    wallet: true,
    discounts: true,
    ledger: true,
    usage: true,
    keyManagement: true,
    teams: true,
  },
  keyPolicySchema: [
    {
      key: 'tierScope',
      label: { zh: '货源范围', en: 'Tier Scope' },
      type: 'select',
      options: [
        { value: 'all', label: { zh: '全部货源', en: 'All Tiers' } },
        { value: 'quality', label: { zh: '品质优先', en: 'Quality Only' } },
        { value: 'value', label: { zh: '性价比', en: 'Value' } },
      ],
    },
    {
      key: 'sort',
      label: { zh: '路由偏好', en: 'Routing Sort' },
      type: 'select',
      options: [
        { value: 'balanced', label: { zh: '均衡推荐', en: 'Balanced' } },
        { value: 'price', label: { zh: '价格优先', en: 'Lowest Price' } },
        { value: 'latency', label: { zh: '低延迟', en: 'Lowest Latency' } },
        { value: 'throughput', label: { zh: '高吞吐', en: 'High Throughput' } },
        { value: 'reliability', label: { zh: '高可靠', en: 'High Reliability' } },
      ],
    },
    {
      key: 'rpm',
      label: { zh: 'RPM 限流（每分钟请求）', en: 'RPM Limit' },
      type: 'number',
      min: 1,
      placeholder: { zh: '留空不限', en: 'Unlimited' },
    },
    {
      key: 'monthlyLimitUsd',
      label: { zh: '月度上限（USD）', en: 'Monthly Limit (USD)' },
      type: 'money',
      placeholder: { zh: '例如 50，留空不限', en: 'e.g. 50' },
    },
    {
      key: 'allowedModels',
      label: { zh: '模型白名单（逗号分隔）', en: 'Allowed Models (comma-separated)' },
      type: 'multi-select',
      placeholder: { zh: '留空开放工作区全部模型', en: 'Empty for all workspace models' },
    },
    {
      key: 'expiresDays',
      label: { zh: '有效期（天）', en: 'Expiry (days)' },
      type: 'number',
      min: 1,
      max: 365,
      placeholder: { zh: '默认 90 天', en: 'Default 90 days' },
    },
  ],

  async getAuthStatus(client) {
    const env = await getRouterOneEnv(client);
    const st = await client.auth.status(env.authSlot);
    if (!st.signedIn) {
      return { signedIn: false, phase: st.phase };
    }
    const me = await fetchMe(client).catch(() => null);
    const user: ProviderUser | undefined = me?.user?.id
      ? {
          id: me.user.id,
          name: me.user.name,
          email: me.user.email,
          avatarUrl: me.user.image,
        }
      : undefined;
    return { signedIn: true, phase: 'signed_in', user };
  },

  async startSignIn(client) {
    clearMeCache();
    const env = await getRouterOneEnv(client);
    await client.auth.startPkce({
      slot: env.authSlot,
      authorizationUrl: `${env.webOrigin}/desktop-auth`,
      tokenUrl: `${env.apiBase}/auth/desktop/token`,
      tokenBodyFormat: 'json',
    });
  },

  async cancelSignIn(client) {
    const env = await getRouterOneEnv(client);
    await client.auth.cancelPkce(env.authSlot);
  },

  async signOut(client) {
    clearMeCache();
    catalogMemCache = null;
    clearTeamMemoryCaches();
    const env = await getRouterOneEnv(client);
    const errors: string[] = [];
    try {
      await client.providers.removeManaged(MANAGED_KEY);
    } catch (e) {
      errors.push(`removeManaged: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      await client.auth.signOut({
        slot: env.authSlot,
        revokeUrl: `${env.apiBase}/auth/sign-out`,
        revokeMethod: 'POST',
        clearSlotPrefixes: [env.keySlotPrefix],
      });
    } catch (e) {
      errors.push(`auth.signOut: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      await client.kv.clear({ keepKeys: isRouterOneDevBuild ? [DEV_ENV_KV_KEY] : [] });
    } catch (e) {
      errors.push(`kv.clear: ${e instanceof Error ? e.message : String(e)}`);
    }
    await client.ui
      .setChromeState({ id: 'workspace-pill', label: '', badge: null, tone: 'neutral', tooltip: '' })
      .catch(() => undefined);
    await client.ui
      .setChromeState({ id: 'team-sessions-nav', label: '', badge: null, tone: 'neutral', tooltip: '' })
      .catch(() => undefined);
    if (errors.length > 0) {
      throw new Error(`退出清理未完全成功，请重试：${errors.join('; ')}`);
    }
  },

  async listWorkspaces(client) {
    const me = await fetchMe(client);
    const list = me?.workspaces ?? [];
    return list.map<ProviderWorkspace>((w) => {
      const isOrg = w.kind === 'organization' || w.account?.kind === 'organization';
      return {
        id: w.id,
        name: w.name || w.account?.name || w.id,
        kind: isOrg ? 'organization' : 'personal',
        role: w.role,
        accountId: w.accountId || w.account?.id,
        balance: nanoUsd(w.availableNano ?? w.account?.availableNano),
      };
    });
  },

  async getBillingSummary(client, ws): Promise<ProviderBillingSummary> {
    const env = await getRouterOneEnv(client);
    const accId = ws.accountId || ws.id;
    const [sumRes, subRes] = await Promise.all([
      client.net
        .request<{
          balance?: {
            totalNano?: string;
            paidNano?: string;
            otherNano?: string;
            subscriptionNano?: string;
            paidExpiring?: { amountNano?: string; at?: string };
            total?: string;
            paid?: string;
            promo?: string;
            sub?: string;
          };
        }>({
          method: 'GET',
          url: `${env.apiBase}/accounts/${encodeURIComponent(accId)}/summary`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
      client.net
        .request<{
          enabled?: boolean;
          subscription?: {
            id?: string;
            status?: string;
            planName?: string;
            creditNano?: string;
            currentPeriodStart?: string;
            currentPeriodEnd?: string;
            cancelAtPeriodEnd?: boolean;
            plan?: { name?: Record<string, string> | string; creditNano?: string; priceNano?: string };
            planSnapshot?: { creditNano?: string; priceNano?: string };
          };
        }>({
          method: 'GET',
          url: `${env.apiBase}/accounts/${encodeURIComponent(accId)}/subscription`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
    ]);

    const bal = sumRes?.ok ? sumRes.data?.balance : undefined;
    const sub = subRes?.ok ? subRes.data?.subscription : undefined;

    const totalRaw = bal?.totalNano ?? bal?.total;
    const paidRaw = bal?.paidNano ?? bal?.paid;
    const promoRaw = bal?.otherNano ?? bal?.promo;
    const subRaw = bal?.subscriptionNano ?? bal?.sub;
    const planName = sub?.planName || pickPlanName(sub?.plan?.name);
    const subCreditRaw = sub?.planSnapshot?.creditNano || sub?.plan?.creditNano || sub?.creditNano;

    const quotaWindows: QuotaWindow[] = [];
    const subCredit = parseBigIntSafe(subCreditRaw);
    const subRem = parseBigIntSafe(subRaw);
    if (sub && subCredit !== null && subCredit > 0n && subRem !== null) {
      const clamped = subRem < 0n ? 0n : subRem > subCredit ? subCredit : subRem;
      const remPct = Math.round(Number((clamped * 1000n) / subCredit) / 10);
      quotaWindows.push({
        id: 'monthly-sub',
        label: { zh: planName || '订阅配额', en: planName || 'Subscription Quota' },
        remainingPct: remPct,
        usedPct: Math.round((100 - remPct) * 10) / 10,
        remaining: nanoUsd(clamped.toString()),
        limit: nanoUsd(subCredit.toString()),
        resetsAtIso: sub.currentPeriodEnd,
      });
    }

    const walletBuckets = [
      paidRaw ? { id: 'paid', label: { zh: '充值余额', en: 'Paid' }, amount: nanoUsd(paidRaw)! } : null,
      promoRaw ? { id: 'promo', label: { zh: '赠送额度', en: 'Promo / Other' }, amount: nanoUsd(promoRaw)! } : null,
      subRaw ? { id: 'sub', label: { zh: '订阅剩余', en: 'Subscription' }, amount: nanoUsd(subRaw)! } : null,
    ].filter((x): x is NonNullable<typeof x> => Boolean(x && x.amount));

    const expAmt = nanoUsd(bal?.paidExpiring?.amountNano);
    const expiringSoon =
      expAmt && bal?.paidExpiring?.at && expAmt.raw !== '0'
        ? { amount: expAmt, atIso: bal.paidExpiring.at }
        : undefined;

    return {
      planName,
      status: sub?.status,
      periodStartIso: sub?.currentPeriodStart,
      periodEndIso: sub?.currentPeriodEnd,
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd,
      totalBalance: nanoUsd(totalRaw) ?? ws.balance,
      expiringSoon,
      walletBuckets,
      quotaWindows,
    };
  },

  async getDiscounts(client): Promise<ProviderDiscountItem[]> {
    const env = await getRouterOneEnv(client);
    const res = await client.net.request<RawDiscountGroup[]>({
      method: 'GET',
      url: `${env.apiBase}/me/discounts`,
      authSlot: env.authSlot,
    });
    if (!res.ok || !Array.isArray(res.data)) return [];
    const items: ProviderDiscountItem[] = [];
    for (const group of res.data) {
      if (Array.isArray(group.discounts)) {
        group.discounts.forEach((d, idx) => {
          const pct = numVal(d.percentOff);
          const mult = numVal(d.multiplier);
          const badge =
            pct > 0
              ? `-${pct}%`
              : mult > 0 && mult < 1
                ? `${Math.round(mult * 100) / 10}折`
                : 'PROMO';
          items.push({
            id: `${group.accountId || group.account || 'acc'}-${idx}-${d.scope || 'all'}`,
            label: d.label || d.scopeRef || d.scope || '专属折扣',
            badge,
            scope: d.scopeRef ? `${d.scope || 'scope'}: ${d.scopeRef}` : d.scope || 'workspace',
            accountName: group.accountName,
            endsAtIso: d.endsAt,
          });
        });
      }
    }
    return items;
  },

  async getLedger(client, ws, opts): Promise<ProviderLedgerItem[]> {
    const env = await getRouterOneEnv(client);
    const accId = ws.accountId || ws.id;
    const q = buildRangeQuery(opts?.days ?? 30);
    const res = await client.net.request<{
      rows?: Array<{
        kind?: string;
        id?: string;
        at?: string;
        day?: string;
        entryType?: string;
        refType?: string;
        amountNano?: string;
        note?: string;
        model?: string;
      }>;
      truncated?: boolean;
    }>({
      method: 'GET',
      url: `${env.apiBase}/accounts/${encodeURIComponent(accId)}/ledger?${q}`,
      authSlot: env.authSlot,
    });
    if (!res.ok || !res.data || !Array.isArray(res.data.rows)) return [];
    return res.data.rows.map((row, idx) => {
      const kind = row.kind || 'entry';
      const amt = ledgerSignedNano(kind, row.amountNano || '0');
      const noteParts = [row.entryType, row.model, row.note].filter((s): s is string => Boolean(s && s.trim()));
      return {
        id: row.id || `${kind}-${row.at || row.day || idx}-${idx}`,
        at: row.at || row.day || '',
        kind,
        entryType: row.entryType,
        model: row.model,
        signed: amt.signed,
        amount: nanoUsd(amt.raw) || { raw: '0', scaleDecimals: 9, unit: 'USD' },
        note: noteParts.join(' · ') || undefined,
      };
    });
  },

  async getUsage(client, ws, opts): Promise<ProviderUsageSummary> {
    const env = await getRouterOneEnv(client);
    const days = opts?.days ?? 30;
    const q = buildRangeQuery(days);
    const [uRes, cRes] = await Promise.all([
      client.net
        .request<RawUsagePayload>({
          method: 'GET',
          url: `${env.apiBase}/workspaces/${encodeURIComponent(ws.id)}/usage/summary?${q}`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
      client.net
        .request<RawUsagePayload>({
          method: 'GET',
          url: `${env.apiBase}/workspaces/${encodeURIComponent(ws.id)}/cost/summary?${q}`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
    ]);
    const u = uRes?.ok ? uRes.data : undefined;
    const c = cRes?.ok ? cRes.data : undefined;
    const ut = u?.totals;
    const ct = c?.totals;

    const totalCostRaw = ct?.costNano || ct?.totalNano || ut?.costNano || ut?.totalNano || c?.totalCostNano;
    const byModelBuckets = (u?.byModel?.length ? u.byModel : u?.byDayModel) ?? (c?.byModel?.length ? c.byModel : c?.byDayModel);
    const costByModel = aggregateBuckets(c?.byModel?.length ? c.byModel : c?.byDayModel);
    const costMap = new Map(costByModel.map((r) => [r.label, r.cost]));
    const breakdown = aggregateBuckets(byModelBuckets).map((r) => ({
      ...r,
      cost: r.cost ?? costMap.get(r.label),
    }));

    return {
      requests: numVal(ut?.requests ?? u?.requests ?? ct?.requests),
      tokens: numVal(ut?.totalTokens ?? u?.tokens),
      inputTokens: numVal(ut?.inputTokens),
      outputTokens: numVal(ut?.outputTokens),
      cacheReadTokens: numVal(ut?.cacheReadTokens),
      cacheWriteTokens: numVal(ut?.cacheWriteTokens),
      cost: nanoUsd(totalCostRaw),
      perRequestCost: nanoUsd(ct?.perRequestNano),
      rangeDays: days,
      breakdown,
      byProvider: aggregateBuckets(c?.byProvider?.length ? c.byProvider : u?.byProvider),
      byKey: aggregateBuckets(c?.byKey?.length ? c.byKey : u?.byKey),
    };
  },

  async getWorkspaceResources(client, ws): Promise<ProviderWorkspaceResources> {
    const env = await getRouterOneEnv(client);
    const [conRes, catalog] = await Promise.all([
      client.net
        .request<{
          routing?: { tierScope?: string; sort?: string; providers?: string[] };
          effective?: { tierScope?: string; sort?: string; providers?: string[] };
          allowedModels?: string[];
          limits?: { rpm?: number; spend?: { dailyNano?: string; weeklyNano?: string; monthlyNano?: string; totalNano?: string } };
        }>({
          method: 'GET',
          url: `${env.apiBase}/workspaces/${encodeURIComponent(ws.id)}/constraints`,
          authSlot: env.authSlot,
        })
        .catch(() => null),
      fetchPublicCatalogCached(client, env).catch(() => null),
    ]);

    const con = conRes?.ok ? conRes.data : undefined;
    const routing = con?.effective ?? con?.routing;
    const limitLabels = keyLimitLabels(con?.limits);

    return {
      routing,
      allowedModels: Array.isArray(con?.allowedModels) ? con!.allowedModels! : [],
      limitLabels,
      catalogModels: catalog?.models ?? [],
      catalogProviders: catalog?.providers ?? [],
    };
  },

  async listKeys(client, ws): Promise<ProviderKeyItem[]> {
    const env = await getRouterOneEnv(client);
    const rows = await fetchRawKeys(client, env, ws.id);
    return rows.map((k) => {
      const spentRaw =
        typeof k.spent === 'string'
          ? k.spent
          : k.spent && typeof k.spent === 'object'
            ? k.spent.totalNano || k.spent.total
            : undefined;
      const routingLabels = [
        k.routing?.tierScope ? tierLabel(k.routing.tierScope) : '',
        k.routing?.sort ? sortLabel(k.routing.sort) : '',
      ].filter(Boolean);
      return {
        id: k.id,
        name: k.name,
        source: k.source,
        managedByPlatform: k.source === 'system',
        masked: `${k.prefix || 'r1-'}••••${k.suffix || ''}`,
        status: k.status === 'disabled' ? 'disabled' : 'active',
        routingLabels,
        limitLabels: keyLimitLabels(k.limits),
        spent: nanoUsd(spentRaw),
        lastUsedAt: k.lastUsedAt,
        expiresAt: k.expiresAt,
      };
    });
  },

  async listKeyModels(client, _ws, keyId): Promise<string[]> {
    const env = await getRouterOneEnv(client);
    const { modelIds } = await captureAndListModels(client, env, keyId);
    return modelIds;
  },

  async createKey(client, ws, input) {
    const env = await getRouterOneEnv(client);
    const slot = `${env.keySlotPrefix}latest`;
    const res = await client.secrets.captureFromEndpoint({
      method: 'POST',
      url: `${env.apiBase}/workspaces/${encodeURIComponent(ws.id)}/keys`,
      authSlot: env.authSlot,
      body: buildKeyCreatePayload(input.name, input.policy),
      jsonPath: 'plaintext',
      targetSlot: slot,
      boundHost: env.gatewayHost,
      idJsonPath: 'id',
    });
    if (!res.ok || !res.captured || !res.recordId) {
      throw new Error(`创建 Key 失败（HTTP ${res.status}）`);
    }
    return {
      id: res.recordId,
      masked: res.mask || 'r1-••••••',
    };
  },

  async updateKey(client, _ws, keyId, patch) {
    const env = await getRouterOneEnv(client);
    const res = await client.net.request({
      method: 'PATCH',
      url: `${env.apiBase}/keys/${encodeURIComponent(keyId)}`,
      authSlot: env.authSlot,
      body: patch,
    });
    if (!res.ok) throw new Error(`更新 Key 失败（HTTP ${res.status}）`);
  },

  async revokeKey(client, _ws, keyId) {
    const env = await getRouterOneEnv(client);
    const res = await client.net.request({
      method: 'DELETE',
      url: `${env.apiBase}/keys/${encodeURIComponent(keyId)}`,
      authSlot: env.authSlot,
    });
    if (!res.ok) throw new Error(`吊销 Key 失败（HTTP ${res.status}）`);
  },

  async syncKeyToGateway(client, ws, keyId, opts) {
    const env = await getRouterOneEnv(client);
    const { slot, masked, modelIds } = await captureAndListModels(client, env, keyId);
    const saved = await syncSlotToGateway({
      client,
      env,
      ws,
      keyId,
      keyMasked: masked,
      slot,
      modelIds,
      requestSetDefault: opts?.requestSetDefault ?? true,
    });
    if (saved.cancelled) {
      const metaKv = await client.kv
        .get<StoredGatewaySyncMeta>(KV_GATEWAY_SYNC_META)
        .catch(() => ({ found: false, value: undefined }));
      const activeKeyId = metaKv.found ? metaKv.value?.keyId : undefined;
      if (activeKeyId !== keyId) {
        await client.secrets.deleteSlot(slot).catch(() => undefined);
      }
    }
    return saved;
  },

  async getGatewayStatus(client): Promise<ProviderGatewaySyncStatus> {
    const [managed, metaKv] = await Promise.all([
      client.providers.listManaged().catch(() => ({ providers: [] })),
      client.kv.get<StoredGatewaySyncMeta>(KV_GATEWAY_SYNC_META).catch(() => ({ found: false, value: undefined })),
    ]);
    const rec = managed.providers.find((p) => p.managedKey === MANAGED_KEY);
    if (!rec) {
      return { connected: false };
    }
    const meta = metaKv.found ? metaKv.value : undefined;
    return {
      connected: true,
      providerId: rec.providerId,
      providerName: rec.name,
      syncedWorkspaceId: meta?.workspaceId,
      syncedKeyId: meta?.keyId,
      syncedKeyMasked: meta?.keyMasked,
      modelCount: meta?.modelCount,
      updatedAt: rec.updatedAt || meta?.updatedAt,
    };
  },

  async ensureGatewayConnected(client, ws, opts) {
    const env = await getRouterOneEnv(client);
    // 1. 先读取元数据列表；临时错误（如 503/500）立即中止，绝不误触发新建 Key
    const rows = await fetchRawKeys(client, env, ws.id);
    const nowMs = Date.now();
    const usable = rows.filter((r) => {
      if (r.source === 'system' || r.status !== 'active') return false;
      if (r.expiresAt) {
        const exp = Date.parse(r.expiresAt);
        if (Number.isFinite(exp) && exp <= nowMs) return false;
      }
      return true;
    });

    // 2. 仅选用用户显式指定的 Key 或严格同名的 Nomi 专用 Key，绝不擅自选用用户其他用途 Key
    let candidateKey: RawKeyRow | undefined;
    if (opts?.preferredKeyId) {
      candidateKey = usable.find((r) => r.id === opts.preferredKeyId);
      if (!candidateKey) {
        throw new Error('所选 API Key 不存在或不可用');
      }
    } else {
      candidateKey = usable.find((r) => r.name === DEFAULT_KEY_NAME);
    }

    // 3. 在执行任何密钥 reveal 或 create 操作前，必须先经用户明确确认工作区与密钥策略
    let chosenId = '';
    let shouldCreate = false;
    if (candidateKey) {
      const maskedLabel = `${candidateKey.prefix || 'r1-'}••••${candidateKey.suffix || ''}`;
      const ok = await client.ui.confirm(
        `是否允许将工作区「${ws.name}」的密钥「${candidateKey.name}」（${maskedLabel}）接入 Nomi 统一网关？`,
        { title: '确认接入 Nomi 网关' },
      );
      if (!ok) {
        return { connected: false, modelCount: 0, cancelled: true };
      }
      chosenId = candidateKey.id;
    } else {
      const ok = await client.ui.confirm(
        `工作区「${ws.name}」尚未发现专用密钥「${DEFAULT_KEY_NAME}」。是否允许新建专用 API Key（有效期 ${AUTO_KEY_EXPIRES_DAYS} 天，默认 ${AUTO_KEY_DEFAULT_RPM} RPM 限额）并接入 Nomi 统一网关？`,
        { title: '确认新建并接入网关密钥' },
      );
      if (!ok) {
        return { connected: false, modelCount: 0, cancelled: true };
      }
      shouldCreate = true;
    }

    let createdKey = false;
    let slot = '';
    let masked = '';
    let modelIds: string[] = [];

    if (chosenId && !shouldCreate) {
      try {
        const res = await captureAndListModels(client, env, chosenId);
        slot = res.slot;
        masked = res.masked || '';
        modelIds = res.modelIds;
      } catch (err) {
        // 仅明确 404（历史 Key 无密文）且用户二次确认后才允许新建；其他临时错误直接中止
        if (!(err instanceof KeyRevealError && err.status === 404)) {
          throw err;
        }
        const okCreate = await client.ui.confirm(
          `专用密钥无法读取（HTTP 404）。是否在工作区「${ws.name}」新建专用密钥「${DEFAULT_KEY_NAME}」（有效期 ${AUTO_KEY_EXPIRES_DAYS} 天，默认 ${AUTO_KEY_DEFAULT_RPM} RPM 限额）？`,
          { title: '确认新建专用网关密钥' },
        );
        if (!okCreate) {
          return { connected: false, modelCount: 0, cancelled: true };
        }
        chosenId = '';
        shouldCreate = true;
      }
    }

    const rollbackCreatedKey = async (keyId: string, keySlot: string) => {
      await client.secrets.deleteSlot(keySlot).catch(() => undefined);
      if (createdKey && keyId) {
        await client.net
          .request({
            method: 'DELETE',
            url: `${env.apiBase}/keys/${encodeURIComponent(keyId)}`,
            authSlot: env.authSlot,
          })
          .catch(() => undefined);
      }
    };

    if (shouldCreate) {
      slot = `${env.keySlotPrefix}auto`;
      const createRes = await client.secrets.captureFromEndpoint({
        method: 'POST',
        url: `${env.apiBase}/workspaces/${encodeURIComponent(ws.id)}/keys`,
        authSlot: env.authSlot,
        body: buildKeyCreatePayload(DEFAULT_KEY_NAME, undefined, {
          expiresDays: AUTO_KEY_EXPIRES_DAYS,
          rpm: AUTO_KEY_DEFAULT_RPM,
        }),
        jsonPath: 'plaintext',
        targetSlot: slot,
        boundHost: env.gatewayHost,
        idJsonPath: 'id',
      });
      if (!createRes.ok || !createRes.captured || !createRes.recordId) {
        await client.secrets.deleteSlot(slot).catch(() => undefined);
        throw new Error(`自动创建网关 Key 失败（HTTP ${createRes.status}）`);
      }
      chosenId = createRes.recordId;
      masked = createRes.mask || 'r1-••••••';
      createdKey = true;

      try {
        const modelsRes = await client.net.request<{ data?: Array<{ id: string }> }>({
          method: 'GET',
          url: `${env.gatewayBase}/models`,
          authSlot: slot,
        });
        modelIds =
          modelsRes.ok && Array.isArray(modelsRes.data?.data)
            ? modelsRes.data!.data!.map((m) => m.id).filter(Boolean)
            : [];
      } catch (err) {
        await rollbackCreatedKey(chosenId, slot);
        throw err;
      }
    }

    try {
      const saved = await syncSlotToGateway({
        client,
        env,
        ws,
        keyId: chosenId,
        keyMasked: masked,
        slot,
        modelIds,
        requestSetDefault: opts?.requestSetDefault ?? true,
      });
      if (saved.cancelled) {
        await rollbackCreatedKey(chosenId, slot);
      }
      return {
        connected: !saved.cancelled,
        providerId: saved.providerId,
        keyId: saved.cancelled ? undefined : chosenId,
        keyMasked: saved.cancelled ? undefined : masked,
        modelCount: saved.modelCount,
        createdKey: saved.cancelled ? false : createdKey,
        cancelled: saved.cancelled,
      };
    } catch (err) {
      await rollbackCreatedKey(chosenId, slot);
      throw err;
    }
  },

  ...(isRouterOneDevBuild
    ? {
        renderHeaderExtra: (ctx) => <DevEnvSwitcher ctx={ctx} />,
      }
    : {}),

  customSurfaces: {
    'team-sessions-nav': (ctx) => <TeamSidebarNav ctx={ctx} />,
    'team-timeline': (ctx) => <TeamWorkspaceView ctx={ctx} mode="timeline" />,
    'team-hub': (ctx) => <TeamWorkspaceView ctx={ctx} mode="hub" />,
  },
};
