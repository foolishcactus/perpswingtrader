import { matchesRange } from './signal-notifications.js';

export const fiveMinutes = 300_000;
const lookback = 14;
const cooldownBars = 5;

function trueRange(bar, previous) {
  if (!previous) return bar.high - bar.low;
  return Math.max(bar.high - bar.low, Math.abs(bar.high - previous.price), Math.abs(bar.low - previous.price));
}

function signalAtClose(state, market, zones, config, onFiltered) {
  const { atr, bars, index, lastSignal } = state;
  if (bars.length < lookback || atr === null) return null;

  const [current, previous, third, fourth] = bars;
  if (current.time - previous.time !== fiveMinutes) return null;
  const bullish = current.price > current.open && previous.price > previous.open;
  const bearish = current.price < current.open && previous.price < previous.open;
  if (!bullish && !bearish) return null;
  const direction = bullish ? 'Long' : 'Short';
  const sign = bullish ? 1 : -1;
  if ((current.price - previous.price) * sign <= 0 || (current.price - previous.open) * sign < 0.25 * atr) return null;

  const hasVolume = (bar) => Number.isFinite(bar.volume) && bar.volume > 0;
  if (hasVolume(current) && hasVolume(previous)) {
    const delta = (bar) => Math.sign(bar.price - bar.open) * bar.volume;
    const cvd = delta(current) + delta(previous);
    if (cvd * sign <= 0) return null;
    if (bullish && current.high < previous.high && current.price <= Math.max(previous.high, third.high, fourth.high)) return null;
    if (bearish && current.low > previous.low && current.price >= Math.min(previous.low, third.low, fourth.low)) return null;
  }

  const edge = bullish ? 'low' : 'high';
  const activeRange = { ...config, atr };
  const candidate = {
    ...activeRange,
    symbol: market.symbol ?? market.code,
    display_name: market.name,
    direction,
    timeframe: '5m',
    bar_id: current.time,
    entry_price: current.price,
    tick_size: 10 ** -market.digits,
  };
  if (index - lastSignal[direction] < cooldownBars) {
    onFiltered?.(market, candidate, 'Five-bar cooldown for this direction.');
    return null;
  }

  let matched;
  let hasZone = false;
  for (const zone of zones) {
    if (zone.market !== market.id) continue;
    hasZone = true;
    if (!matchesRange(current.price, direction, { ...activeRange, range_low: zone.low, range_high: zone.high })) continue;
    if (!matched || Math.abs(current.price - zone[edge]) < Math.abs(current.price - matched[edge])) matched = zone;
  }
  const zoneReason = hasZone ? 'Close was outside the configured zone margin.' : 'No saved zone for this market.';
  if (!matched) {
    const recent = bars.slice(2);
    const contiguous = current.time - recent.at(-1).time === (lookback - 1) * fiveMinutes;
    const sweep = contiguous && (bullish
      ? Math.min(current.low, previous.low) <= Math.min(...recent.map((bar) => bar.low)) + 0.25 * atr
      : Math.max(current.high, previous.high) >= Math.max(...recent.map((bar) => bar.high)) - 0.25 * atr);
    if (!sweep) {
      onFiltered?.(market, candidate, zoneReason);
      return null;
    }
  }

  const extremes = [current[edge], previous[edge], third[edge]];
  if (matched) extremes.push(matched[edge]);
  const stop = (bullish ? Math.min(...extremes) : Math.max(...extremes)) - sign * 0.50 * atr;
  return {
    ...candidate,
    confirmed: true,
    stop_loss: stop,
    range_low: matched?.low,
    range_high: matched?.high,
    ...(matched ? {} : { filter_reason: zoneReason }),
  };
}

export function createFiveMinuteSignals({ getZones, onFiltered, margin = 0.25, margin_unit = 'atr', range_mode = 'boundary' }) {
  const byMarket = new Map();
  const config = { margin, margin_unit, range_mode };

  function addBar(market, bar, now, evaluate) {
    if (!Number.isSafeInteger(bar.time) || bar.time % fiveMinutes !== 0 || bar.time + fiveMinutes > now) return null;
    if (![bar.open, bar.high, bar.low, bar.price].every(Number.isFinite)
      || bar.low > Math.min(bar.open, bar.price) || bar.high < Math.max(bar.open, bar.price)) return null;
    if (!byMarket.has(market.id)) {
      byMarket.set(market.id, {
        bars: [], atr: null, initialRangeSum: 0, index: -1, lastSignal: { Long: -Infinity, Short: -Infinity },
      });
    }
    const state = byMarket.get(market.id);
    const previous = state.bars[0];
    if (previous && bar.time <= previous.time) return null;
    const range = trueRange(bar, previous);
    state.index++;
    state.bars.unshift(bar);
    if (state.bars.length > lookback) state.bars.pop();
    if (state.atr !== null) state.atr = (state.atr * (lookback - 1) + range) / lookback;
    else {
      state.initialRangeSum += range;
      if (state.bars.length === lookback) state.atr = state.initialRangeSum / lookback;
    }
    if (!evaluate || state.atr === null) return null;
    const signal = signalAtClose(state, market, getZones(), config, onFiltered);
    if (signal) {
      state.lastSignal[signal.direction] = state.index;
      state.lastSignal[signal.direction === 'Long' ? 'Short' : 'Long'] = -Infinity;
    }
    return signal;
  }

  return {
    seed(market, bars, now) {
      for (const bar of bars) addBar(market, bar, now, false);
    },
    close: (market, bar, now) => addBar(market, bar, now, true),
  };
}
