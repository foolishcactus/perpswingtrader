import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const marketNames = new Map([
  ['XCUUSD', 'Copper'], ['HG1!', 'Copper'], ['COPPER', 'Copper'],
  ['XAUUSD', 'Gold'], ['GC1!', 'Gold'], ['GOLD', 'Gold'],
  ['XAGUSD', 'Silver'], ['SI1!', 'Silver'], ['SILVER', 'Silver'],
  ['BTCUSD', 'Bitcoin'], ['BTCUSDT', 'Bitcoin'],
  ['ETHUSD', 'Ethereum'], ['ETHUSDT', 'Ethereum'],
  ['USOIL', 'Crude Oil'], ['CL1!', 'Crude Oil'], ['WTI', 'Crude Oil'],
  ['NAS100', 'Nasdaq'], ['NQ1!', 'Nasdaq'], ['QQQ', 'Nasdaq'],
  ['US500', 'S&P 500'], ['ES1!', 'S&P 500'], ['SPY', 'S&P 500'],
]);
const directions = new Map([
  ['LONG', 'Long'], ['BUY', 'Long'], ['SHORT', 'Short'], ['SELL', 'Short'],
]);

function bareName(value) {
  return value.split(':').at(-1).trim();
}

function tickerKey(value) {
  return bareName(value).toUpperCase().replace(/[\s/-]/g, '');
}

function marketName(symbol, displayName) {
  const known = marketNames.get(tickerKey(symbol));
  if (known) return known;
  if (typeof displayName !== 'string') return null;

  const display = bareName(displayName);
  const displayKey = tickerKey(display);
  const knownDisplay = marketNames.get(displayKey);
  if (knownDisplay) return knownDisplay;
  if (!display || display.toUpperCase() === bareName(symbol).toUpperCase()) return null;

  const name = display
    .replace(/(?:\s+|\s*(?:[/_-]|\()\s*)(?:USD[TC]?|EUR|GBP|JPY|CHF|CAD|AUD|NZD|CNY|HKD)\)?$/i, '')
    .trim();
  return name && name.toUpperCase() !== bareName(symbol).toUpperCase() ? name : null;
}

export function matchesRange(entry, side, { range_low: low, range_high: high, margin, margin_unit = 'points', atr, range_mode = 'boundary' }) {
  if (![low, high, margin].every(Number.isFinite) || high <= low || margin < 0) return false;
  if (margin_unit !== 'points' && (margin_unit !== 'atr' || !Number.isFinite(atr) || atr < 0)) return false;
  const width = margin_unit === 'atr' ? margin * atr : margin;
  if (!Number.isFinite(width)) return false;
  const inside = (from, to) => entry >= from - width && entry <= to + width;

  switch (range_mode) {
    case 'boundary': return side === 'Long' ? inside(low, low) : inside(high, high);
    case 'either-edge': return inside(low, low) || inside(high, high);
    case 'full-range': return inside(low, high);
    default: return false;
  }
}

function priceFormatter(tickSize) {
  const [coefficient, exponent = '0'] = tickSize.toString().split('e');
  const digits = Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent));
  if (digits > 100) return null;
  const formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (price) => {
    const ticks = price / tickSize;
    if (!Number.isFinite(ticks) || Math.abs(ticks) > Number.MAX_SAFE_INTEGER) return null;
    const rounded = Math.round(ticks + Number.EPSILON * Math.abs(ticks)) * tickSize;
    return formatter.format(rounded === 0 ? 0 : rounded);
  };
}

export function formatRangeSignal(signal) {
  if (signal?.confirmed !== true || typeof signal.symbol !== 'string' || !signal.symbol.trim()) return null;
  const side = typeof signal.direction === 'string' && directions.get(signal.direction.trim().toUpperCase());
  const entry = signal.entry_price ?? signal.close;
  const { stop_loss: stop, tick_size: tickSize, display_name: displayName } = signal;
  if (!side || ![entry, stop, tickSize].every(Number.isFinite) || tickSize <= 0) return null;
  if (!matchesRange(entry, side, signal)) return null;

  const name = marketName(signal.symbol, displayName);
  const price = priceFormatter(tickSize);
  if (!name || !price) return null;
  const entryText = price(entry);
  const stopText = price(stop);
  if (entryText === null || stopText === null) return null;
  return `${name} ${side}, at ${entryText}, suggested stop loss ${stopText}`;
}

export function createSignalNotifier({ send, dataDir = '.data' }) {
  const receipts = resolve(dataDir, 'signal-alerts');

  return async function notifySignal(signal) {
    const message = formatRangeSignal(signal);
    if (!message) return { status: 'filtered' };
    const bar = signal.bar_id;
    if (!Number.isFinite(bar) && (typeof bar !== 'string' || !bar.trim())) {
      return { status: 'invalid', error: 'A stable signal bar ID is required.' };
    }

    const identity = JSON.stringify([signal.symbol.trim().toUpperCase(), String(signal.timeframe ?? '').trim(), String(bar).trim()]);
    const receipt = join(receipts, createHash('sha256').update(identity).digest('hex'));
    try {
      await mkdir(receipts, { recursive: true });
      // Claim the bar before delivery so concurrent calls or uncertain delivery cannot send it twice.
      await writeFile(receipt, '', { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') return { status: 'duplicate' };
      throw error;
    }

    const result = await send(message);
    return result?.error ? { status: 'failed', error: result.error } : { status: 'sent' };
  };
}
