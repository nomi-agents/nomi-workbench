import type { MoneyAmount } from '../provider-kit/types';

export function formatMoneyAmount(amount?: MoneyAmount | null): string {
  if (!amount) return '';
  const raw = (amount.raw ?? '').trim();
  if (!raw || !/^-?\d+$/.test(raw)) return '';
  const neg = raw.startsWith('-');
  const digits = neg ? raw.slice(1) : raw;
  const scale = Math.max(0, Math.min(18, Math.floor(amount.scaleDecimals || 0)));

  let formatted = '';
  if (scale === 0) {
    formatted = digits.replace(/^0+(?=\d)/, '') || '0';
  } else {
    const padded = digits.padStart(scale + 1, '0');
    const intPart = padded.slice(0, -scale).replace(/^0+(?=\d)/, '') || '0';
    const fracRaw = padded.slice(-scale);
    const keepMin = amount.unit === 'USD' || amount.unit === 'CNY' || amount.unit === 'EUR' ? 2 : 0;
    let frac = fracRaw.replace(/0+$/, '');
    if (frac.length < keepMin) frac = fracRaw.slice(0, keepMin).padEnd(keepMin, '0');
    if (frac.length > 4) frac = frac.slice(0, 4).replace(/0+$/, '');
    if (frac.length < keepMin) frac = frac.padEnd(keepMin, '0');
    formatted = frac ? `${intPart}.${frac}` : intPart;
  }

  const sign = neg ? '-' : '';
  switch (amount.unit.toUpperCase()) {
    case 'USD':
      return `${sign}$${formatted}`;
    case 'CNY':
      return `${sign}¥${formatted}`;
    case 'EUR':
      return `${sign}€${formatted}`;
    default:
      return `${sign}${formatted} ${amount.unit}`;
  }
}

export function parseDisplayToRaw(input: string, scaleDecimals: number): string | undefined | null {
  const s = input.trim();
  if (!s) return undefined;
  const scale = Math.max(0, Math.min(18, Math.floor(scaleDecimals || 0)));
  const re = scale === 0 ? /^(\d+)$/ : new RegExp(`^(\\d+)(?:\\.(\\d{1,${scale}}))?$`);
  const m = re.exec(s);
  if (!m) return null;
  const whole = m[1].replace(/^0+(?=\d)/, '');
  const frac = scale === 0 ? '' : (m[2] ?? '').padEnd(scale, '0');
  const combined = `${whole === '0' ? '' : whole}${frac}`.replace(/^0+/, '');
  return combined || '0';
}

export function formatResetTime(iso?: string, locale = 'zh'): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diff = ts - Date.now();
  if (diff <= 0) return locale.startsWith('zh') ? '即将重置' : 'Resetting soon';
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return locale.startsWith('zh') ? `${mins} 分钟后重置` : `Resets in ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return locale.startsWith('zh') ? `${hrs} 小时后重置` : `Resets in ${hrs}h`;
  const days = Math.round(hrs / 24);
  return locale.startsWith('zh') ? `${days} 天后重置` : `Resets in ${days}d`;
}
