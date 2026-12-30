import type { ReactNode } from 'react';

import type { NomiPluginClient } from '../plugin-client/client';

/** 厂商无关的精确金额表达（避免浮点误差，也不绑定 nano-USD） */
export interface MoneyAmount {
  raw: string;
  scaleDecimals: number;
  unit: string;
}

/** 厂商无关的配额窗口（支持月订阅、5h/7d 滚动窗口等） */
export interface QuotaWindow {
  id: string;
  label: Record<string, string>;
  windowMinutes?: number;
  remainingPct: number | null;
  usedPct: number | null;
  remaining?: MoneyAmount;
  limit?: MoneyAmount;
  resetsAtIso?: string;
  tone?: 'neutral' | 'accent' | 'warning' | 'danger';
}

/** 动态声明的 API Key 策略表单项 */
export interface KeyPolicyField {
  key: string;
  label: Record<string, string>;
  type: 'select' | 'multi-select' | 'number' | 'money' | 'toggle' | 'text';
  options?: Array<{ value: string; label: Record<string, string> }>;
  placeholder?: Record<string, string>;
  min?: number;
  max?: number;
}

export interface ProviderSuiteCapabilities {
  auth: 'pkce' | 'none';
  workspaces?: boolean;
  subscription?: boolean;
  wallet?: boolean;
  discounts?: boolean;
  ledger?: boolean;
  usage?: boolean;
  keyManagement?: boolean;
  teams?: boolean;
}

export interface ProviderUser {
  id: string;
  name?: string;
  email?: string;
  avatarUrl?: string;
}

export interface ProviderWorkspace {
  id: string;
  name: string;
  kind: 'personal' | 'organization';
  role?: string;
  accountId?: string;
  balance?: MoneyAmount;
}

export interface ProviderBillingSummary {
  planName?: string;
  status?: string;
  periodStartIso?: string;
  periodEndIso?: string;
  cancelAtPeriodEnd?: boolean;
  totalBalance?: MoneyAmount;
  expiringSoon?: { amount: MoneyAmount; atIso: string };
  walletBuckets?: Array<{
    id: string;
    label: Record<string, string>;
    amount: MoneyAmount;
    expiresAtIso?: string;
  }>;
  quotaWindows?: QuotaWindow[];
}

export interface ProviderDiscountItem {
  id: string;
  label: string;
  badge: string;
  scope: string;
  accountName?: string;
  endsAtIso?: string;
}

export interface ProviderLedgerItem {
  id: string;
  at: string;
  kind: string;
  entryType?: string;
  model?: string;
  amount: MoneyAmount;
  signed?: boolean;
  note?: string;
}

export interface ProviderUsageRow {
  label: string;
  requests: number;
  tokens: number;
  cost?: MoneyAmount;
}

export interface ProviderUsageSummary {
  requests: number;
  tokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cost?: MoneyAmount;
  perRequestCost?: MoneyAmount;
  rangeDays?: number;
  breakdown: ProviderUsageRow[];
  byProvider?: ProviderUsageRow[];
  byKey?: ProviderUsageRow[];
}

export interface ProviderWorkspaceResources {
  routing?: {
    tierScope?: string;
    sort?: string;
    providers?: string[];
  };
  allowedModels: string[];
  limitLabels?: string[];
  catalogModels?: Array<{
    id: string;
    name?: string;
    manufacturer?: string;
    providers?: string[];
  }>;
  catalogProviders?: Array<{
    slug: string;
    name?: string;
    tiers?: string[];
  }>;
}

export interface ProviderKeyItem {
  id: string;
  name: string;
  masked: string;
  source?: string;
  status: 'active' | 'disabled';
  managedByPlatform?: boolean;
  policy?: Record<string, unknown>;
  routingLabels?: string[];
  limitLabels?: string[];
  spent?: MoneyAmount;
  lastUsedAt?: string;
  expiresAt?: string;
}

export interface ProviderGatewaySyncStatus {
  connected: boolean;
  providerId?: string;
  providerName?: string;
  syncedWorkspaceId?: string;
  syncedKeyId?: string;
  syncedKeyMasked?: string;
  modelCount?: number;
  updatedAt?: number;
}

export interface ProviderSurfaceContext {
  client: NomiPluginClient;
  locale: string;
  signedIn: boolean;
  user: ProviderUser | null;
  workspaces: ProviderWorkspace[];
  activeWorkspace: ProviderWorkspace | null;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export interface ProviderWorkbenchAdapter {
  vendorId: string;
  presetId: string;
  displayName: Record<string, string>;
  homepageUrl: string;
  consoleUrls?: {
    billing?: string;
    teamAdmin?: string;
    docs?: string;
    upgrade?: string;
  };
  gateway: {
    managedKey: string;
    urls: { chat?: string; responses?: string; messages?: string; gemini?: string };
    keySlotPrefix: string;
  };
  pillSlotId?: string;
  billingSlotId?: string;
  settingsSlotId?: string;
  capabilities: ProviderSuiteCapabilities;
  keyPolicySchema?: KeyPolicyField[];

  getAuthStatus(client: NomiPluginClient): Promise<{ signedIn: boolean; phase?: string; user?: ProviderUser }>;
  startSignIn(client: NomiPluginClient): Promise<void>;
  cancelSignIn?(client: NomiPluginClient): Promise<void>;
  signOut(client: NomiPluginClient): Promise<void>;

  listWorkspaces?(client: NomiPluginClient): Promise<ProviderWorkspace[]>;
  getBillingSummary?(client: NomiPluginClient, ws: ProviderWorkspace): Promise<ProviderBillingSummary>;
  getDiscounts?(client: NomiPluginClient): Promise<ProviderDiscountItem[]>;
  getLedger?(client: NomiPluginClient, ws: ProviderWorkspace, opts?: { days?: number }): Promise<ProviderLedgerItem[]>;
  getUsage?(client: NomiPluginClient, ws: ProviderWorkspace, opts?: { days?: number }): Promise<ProviderUsageSummary>;
  getWorkspaceResources?(client: NomiPluginClient, ws: ProviderWorkspace): Promise<ProviderWorkspaceResources>;

  listKeys?(client: NomiPluginClient, ws: ProviderWorkspace): Promise<ProviderKeyItem[]>;
  listKeyModels?(client: NomiPluginClient, ws: ProviderWorkspace, keyId: string): Promise<string[]>;
  createKey?(client: NomiPluginClient, ws: ProviderWorkspace, input: { name: string; policy?: Record<string, unknown> }): Promise<{ id: string; masked: string }>;
  updateKey?(client: NomiPluginClient, ws: ProviderWorkspace, keyId: string, patch: { name?: string; status?: 'active' | 'disabled'; policy?: Record<string, unknown> }): Promise<void>;
  revokeKey?(client: NomiPluginClient, ws: ProviderWorkspace, keyId: string): Promise<void>;
  syncKeyToGateway?(client: NomiPluginClient, ws: ProviderWorkspace, keyId: string, opts?: { requestSetDefault?: boolean }): Promise<{ modelCount: number; cancelled?: boolean; providerId?: string }>;
  getGatewayStatus?(client: NomiPluginClient, ws: ProviderWorkspace | null): Promise<ProviderGatewaySyncStatus>;
  ensureGatewayConnected?(
    client: NomiPluginClient,
    ws: ProviderWorkspace,
    opts?: { preferredKeyId?: string; requestSetDefault?: boolean },
  ): Promise<{
    connected: boolean;
    providerId?: string;
    keyId?: string;
    keyMasked?: string;
    modelCount: number;
    createdKey?: boolean;
    cancelled?: boolean;
  }>;

  renderHeaderExtra?: (ctx: ProviderSurfaceContext) => ReactNode;
  customTabs?: Array<{ id: string; title: Record<string, string>; render: (ctx: ProviderSurfaceContext) => ReactNode }>;
  customSurfaces?: Record<string, (ctx: ProviderSurfaceContext) => ReactNode>;
}
