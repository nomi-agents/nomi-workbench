import React from 'react';

import type { KeyPolicyField, QuotaWindow } from '../provider-kit/types';

import { formatMoneyAmount, formatResetTime } from './money';

export function pickLocaleText(
  text: string | Record<string, string> | undefined,
  locale: string,
): string {
  if (!text) return '';
  if (typeof text === 'string') return text;
  const lang = locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  return text[lang] || text[lang === 'zh' ? 'en' : 'zh'] || Object.values(text)[0] || '';
}

export const QuotaBar: React.FC<{ window: QuotaWindow; locale: string }> = ({ window: w, locale }) => {
  const pct = w.remainingPct !== null ? Math.max(0, Math.min(100, w.remainingPct)) : null;
  const tone =
    w.tone ||
    (w.usedPct !== null && w.usedPct >= 90
      ? 'danger'
      : w.usedPct !== null && w.usedPct >= 70
        ? 'warning'
        : 'accent');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12, gap: 8 }}>
        <span style={{ fontWeight: 500, color: 'var(--cd-color-text)' }}>
          {pickLocaleText(w.label, locale)}
        </span>
        <span style={{ color: 'var(--cd-color-text-muted)', fontVariantNumeric: 'tabular-nums', fontSize: 11 }}>
          {w.remaining ? formatMoneyAmount(w.remaining) : ''}
          {w.remaining && w.limit ? ` / ${formatMoneyAmount(w.limit)}` : ''}
          {pct !== null ? ` · ${pct}%` : ''}
        </span>
      </div>
      {pct !== null && (
        <div className="np-quota-bar" data-tone={tone}>
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
      {w.resetsAtIso && (
        <div style={{ fontSize: 11, color: 'var(--cd-color-text-subtle)' }}>
          {formatResetTime(w.resetsAtIso, locale)}
        </div>
      )}
    </div>
  );
};

export const WorkspaceSwitcher: React.FC<{
  workspaces: Array<{ id: string; name: string; kind: 'personal' | 'organization' }>;
  activeId: string;
  locale: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}> = ({ workspaces, activeId, locale, onChange, disabled }) => {
  if (workspaces.length <= 1) return null;
  const zh = locale.toLowerCase().startsWith('zh');
  return (
    <select
      className="np-select"
      aria-label={zh ? '切换工作区' : 'Switch workspace'}
      value={activeId}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      style={{ width: 'auto', minWidth: 148, height: 'var(--cd-control-h-sm, 28px)' }}
    >
      {workspaces.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name} ({w.kind === 'organization' ? (zh ? '团队' : 'Team') : zh ? '个人' : 'Personal'})
        </option>
      ))}
    </select>
  );
};

export const DynamicPolicyForm: React.FC<{
  fields: KeyPolicyField[];
  value: Record<string, unknown>;
  locale: string;
  onChange: (next: Record<string, unknown>) => void;
}> = ({ fields, value, locale, onChange }) => {
  if (fields.length === 0) return null;
  const setField = (key: string, val: unknown) => onChange({ ...value, [key]: val });

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
      {fields.map((f) => {
        const cur = value[f.key];
        const label = pickLocaleText(f.label, locale);
        return (
          <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            <span className="np-eyebrow">{label}</span>
            {f.type === 'select' ? (
              <select
                className="np-select"
                value={typeof cur === 'string' ? cur : ''}
                onChange={(e) => setField(f.key, e.target.value || undefined)}
              >
                <option value="">{locale.startsWith('zh') ? '默认' : 'Default'}</option>
                {(f.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {pickLocaleText(opt.label, locale)}
                  </option>
                ))}
              </select>
            ) : f.type === 'toggle' ? (
              <input
                type="checkbox"
                checked={Boolean(cur)}
                onChange={(e) => setField(f.key, e.target.checked)}
              />
            ) : f.type === 'number' ? (
              <input
                className="np-input"
                type="number"
                min={f.min}
                max={f.max}
                value={cur === undefined || cur === null ? '' : String(cur)}
                placeholder={pickLocaleText(f.placeholder, locale)}
                onChange={(e) =>
                  setField(f.key, e.target.value === '' ? undefined : Number(e.target.value))
                }
              />
            ) : (
              <input
                className="np-input"
                type="text"
                value={Array.isArray(cur) ? cur.join(', ') : typeof cur === 'string' ? cur : ''}
                placeholder={pickLocaleText(f.placeholder, locale)}
                onChange={(e) =>
                  setField(
                    f.key,
                    f.type === 'multi-select'
                      ? e.target.value
                          .split(',')
                          .map((x) => x.trim())
                          .filter(Boolean)
                      : e.target.value || undefined,
                  )
                }
              />
            )}
          </label>
        );
      })}
    </div>
  );
};

export const EmptyNotice: React.FC<{
  title: string;
  description?: string;
  badge?: React.ReactNode;
  action?: React.ReactNode;
}> = ({ title, description, badge, action }) => (
  <div
    className="np-card"
    style={{
      alignItems: 'center',
      justifyContent: 'center',
      textAlign: 'center',
      gap: 10,
      padding: '32px 24px',
    }}
  >
    <div className="np-brand-mark">{(title.trim()[0] || 'N').toUpperCase()}</div>
    {badge}
    <div className="np-title">{title}</div>
    {description && (
      <div className="np-subtitle" style={{ maxWidth: 420 }}>
        {description}
      </div>
    )}
    {action && (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
        {action}
      </div>
    )}
  </div>
);
