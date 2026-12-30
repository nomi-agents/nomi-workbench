import React, { useEffect, useState } from 'react';

import type { ProviderSurfaceContext } from '../../../shared/provider-kit/types';

import {
  getRouterOneEnv,
  LOCAL_DEV_ENDPOINTS,
  saveRouterOneDevEnv,
  type RouterOneEnvMode,
} from './envConfig';

/**
 * 紧凑型 Dev 环境切换胶囊：
 * - 未登录 / 欢迎弹窗 / 设置页 / 账单页头部均可一眼看到并点击切换；
 * - 单击在 Local (localhost:5001/5002/5003) ⇄ Production (routerone.ai) 之间快速切换；
 * - 点击「自定义」按钮才展开端口编辑卡片，保持主界面干净克制。
 */
export const DevEnvSwitcher: React.FC<{ ctx: ProviderSurfaceContext }> = ({ ctx }) => {
  const { client, locale, refresh } = ctx;
  const zh = locale.toLowerCase().startsWith('zh');

  const [mode, setMode] = useState<RouterOneEnvMode>('local');
  const [webOrigin, setWebOrigin] = useState(LOCAL_DEV_ENDPOINTS.webOrigin);
  const [apiBase, setApiBase] = useState(LOCAL_DEV_ENDPOINTS.apiBase);
  const [gatewayBase, setGatewayBase] = useState(LOCAL_DEV_ENDPOINTS.gatewayBase);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getRouterOneEnv(client).then((env) => {
      setMode(env.mode);
      setWebOrigin(env.webOrigin);
      setApiBase(env.apiBase);
      setGatewayBase(env.gatewayBase);
    });
  }, [client]);

  const applyMode = async (nextMode: RouterOneEnvMode) => {
    setBusy(true);
    try {
      const env = await saveRouterOneDevEnv(
        client,
        nextMode === 'custom'
          ? { mode: 'custom', webOrigin, apiBase, gatewayBase }
          : { mode: nextMode },
      );
      setMode(env.mode);
      setWebOrigin(env.webOrigin);
      setApiBase(env.apiBase);
      setGatewayBase(env.gatewayBase);
      setEditing(false);
      await client.bus.emit('provider:state-changed', { ts: Date.now() }).catch(() => undefined);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const label =
    mode === 'local'
      ? 'Local :5001'
      : mode === 'production'
        ? 'routerone.ai'
        : zh ? '自定义端点' : 'Custom';

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', position: 'relative' }}>
      <button
        type="button"
        className="np-env-pill"
        data-mode={mode}
        disabled={busy}
        aria-label={zh ? '切换 RouterOne 环境' : 'Switch RouterOne environment'}
        onClick={() => void applyMode(mode === 'local' ? 'production' : 'local')}
      >
        <span
          className="np-status-dot"
          data-tone={mode === 'local' ? 'warning' : mode === 'production' ? 'success' : 'accent'}
        />
        <span>{label}</span>
      </button>
      <button
        type="button"
        className="np-btn np-btn-xs np-btn-ghost"
        aria-expanded={editing}
        aria-label={zh ? '自定义端点地址' : 'Custom endpoint URLs'}
        onClick={() => setEditing((v) => !v)}
        style={{ height: 22, padding: '0 6px', fontSize: 11 }}
      >
        {editing ? (zh ? '收起' : 'Close') : zh ? '端口' : 'URLs'}
      </button>
      {editing && (
        <div
          className="np-card np-card-compact"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: 280,
            zIndex: 50,
            boxShadow: 'var(--cd-shadow-md)',
          }}
        >
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`np-btn np-btn-xs ${mode === 'local' ? 'np-btn-primary' : ''}`}
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void applyMode('local')}
            >
              Local :5001
            </button>
            <button
              type="button"
              className={`np-btn np-btn-xs ${mode === 'production' ? 'np-btn-primary' : ''}`}
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void applyMode('production')}
            >
              routerone.ai
            </button>
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span className="np-eyebrow">Web Origin</span>
            <input
              className="np-input"
              style={{ height: 28 }}
              value={webOrigin}
              onChange={(e) => setWebOrigin(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span className="np-eyebrow">API Base</span>
            <input
              className="np-input"
              style={{ height: 28 }}
              value={apiBase}
              onChange={(e) => setApiBase(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span className="np-eyebrow">Gateway Base</span>
            <input
              className="np-input"
              style={{ height: 28 }}
              value={gatewayBase}
              onChange={(e) => setGatewayBase(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="np-btn np-btn-primary np-btn-xs"
            disabled={busy}
            onClick={() => void applyMode('custom')}
          >
            {zh ? '保存自定义端点' : 'Save Custom URLs'}
          </button>
        </div>
      )}
    </div>
  );
};
