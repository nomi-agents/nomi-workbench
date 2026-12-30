import type { NomiPluginClient } from '../../../shared/plugin-client/client';

declare const __ROUTERONE_DEV_BUILD__: boolean;

export const isRouterOneDevBuild =
  typeof __ROUTERONE_DEV_BUILD__ !== 'undefined' && __ROUTERONE_DEV_BUILD__;

export type RouterOneEnvMode = 'local' | 'production' | 'custom';

export interface RouterOneEnvEndpoints {
  mode: RouterOneEnvMode;
  webOrigin: string;
  apiBase: string;
  gatewayBase: string;
  gatewayHost: string;
  authSlot: string;
  keySlotPrefix: string;
}

export interface StoredDevEnvConfig {
  mode: RouterOneEnvMode;
  webOrigin?: string;
  apiBase?: string;
  gatewayBase?: string;
}

export const DEV_ENV_KV_KEY = 'dev_endpoint_config';

export const PRODUCTION_ENDPOINTS: RouterOneEnvEndpoints = {
  mode: 'production',
  webOrigin: 'https://routerone.ai',
  apiBase: 'https://routerone.ai/api',
  gatewayBase: 'https://gateway.routerone.ai/v1',
  gatewayHost: 'gateway.routerone.ai',
  authSlot: 'routerone_session',
  keySlotPrefix: 'ro_key_',
};

export const LOCAL_DEV_ENDPOINTS: RouterOneEnvEndpoints = {
  mode: 'local',
  webOrigin: 'http://localhost:5001',
  apiBase: 'http://localhost:5002/api',
  gatewayBase: 'http://localhost:5003/v1',
  gatewayHost: 'localhost',
  authSlot: 'routerone_dev_session',
  keySlotPrefix: 'ro_dev_key_',
};

let cachedEnv: RouterOneEnvEndpoints = isRouterOneDevBuild
  ? LOCAL_DEV_ENDPOINTS
  : PRODUCTION_ENDPOINTS;

function trimSlash(s: string): string {
  return s.trim().replace(/\/+$/, '');
}

function hostOf(rawUrl: string, fallback: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return fallback;
  }
}

export function normalizeEnvConfig(cfg?: StoredDevEnvConfig | null): RouterOneEnvEndpoints {
  if (!isRouterOneDevBuild) {
    return PRODUCTION_ENDPOINTS;
  }
  if (!cfg || cfg.mode === 'local') {
    return LOCAL_DEV_ENDPOINTS;
  }
  if (cfg.mode === 'production') {
    return {
      ...PRODUCTION_ENDPOINTS,
      authSlot: 'routerone_dev_prod_session',
      keySlotPrefix: 'ro_dev_prod_key_',
    };
  }
  const webOrigin = trimSlash(cfg.webOrigin || LOCAL_DEV_ENDPOINTS.webOrigin);
  const apiBase = trimSlash(cfg.apiBase || LOCAL_DEV_ENDPOINTS.apiBase);
  const gatewayBase = trimSlash(cfg.gatewayBase || LOCAL_DEV_ENDPOINTS.gatewayBase);
  return {
    mode: 'custom',
    webOrigin,
    apiBase,
    gatewayBase,
    gatewayHost: hostOf(gatewayBase, LOCAL_DEV_ENDPOINTS.gatewayHost),
    authSlot: 'routerone_dev_session',
    keySlotPrefix: 'ro_dev_key_',
  };
}

export function getCachedRouterOneEnv(): RouterOneEnvEndpoints {
  return cachedEnv;
}

export async function getRouterOneEnv(client: NomiPluginClient): Promise<RouterOneEnvEndpoints> {
  if (!isRouterOneDevBuild) {
    cachedEnv = PRODUCTION_ENDPOINTS;
    return cachedEnv;
  }
  try {
    const res = await client.kv.get<StoredDevEnvConfig>(DEV_ENV_KV_KEY);
    if (res.found && res.value) {
      cachedEnv = normalizeEnvConfig(res.value);
      return cachedEnv;
    }
  } catch {
    // Fallback to local dev defaults when kv is unavailable.
  }
  cachedEnv = LOCAL_DEV_ENDPOINTS;
  return cachedEnv;
}

export async function saveRouterOneDevEnv(
  client: NomiPluginClient,
  cfg: StoredDevEnvConfig,
): Promise<RouterOneEnvEndpoints> {
  await client.kv.set(DEV_ENV_KV_KEY, cfg);
  cachedEnv = normalizeEnvConfig(cfg);
  return cachedEnv;
}
