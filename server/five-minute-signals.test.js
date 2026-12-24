import assert from 'node:assert/strict';
import test from 'node:test';
import { createFiveMinuteFeed } from './five-minute-feed.js';
import { createFiveMinuteSignals, fiveMinutes } from './five-minute-signals.js';
import { formatRangeSignal } from './signal-notifications.js';

const market = { id: 'btc', symbol: 'BTCUSD', name: 'Bitcoin', digits: 2 };
const base = 200 * fiveMinutes;
const move = (time, open, price, low = Math.min(open, price) - 1, high = Math.max(open, price) + 1, volume = 20) =>
  ({ time, open, price, low, high, volume });

function history(previous) {
  return [
    ...Array.from({ length: 13 }, (_, index) => move(base - (14 - index) * fiveMinutes, 100, 100)),
    previous,
  ];
}

function engine(zones, previous, options = {}) {
  const signals = createFiveMinuteSignals({ getZones: () => zones, ...options });
  signals.seed(market, history(previous), base);
  return signals;
}

test('evaluates closed bars once and chooses the nearest matching zone for the stop', () => {
  const signals = engine([
    { market: 'btc', low: 101.6, high: 120 },
    { market: 'btc', low: 101.9, high: 104 },
    { market: 'eth', low: 102, high: 110 },
  ], move(base - fiveMinutes, 100, 101), { margin: 0.5, margin_unit: 'points' });
  const bar = move(base, 101, 102);
  assert.equal(signals.close(market, bar, base + fiveMinutes - 1), null);
  const signal = signals.close(market, bar, base + fiveMinutes);
  assert.equal(signal.direction, 'Long');
  assert.equal(signal.range_low, 101.9);
  assert.equal(signal.stop_loss, 99 - 0.5 * signal.atr);
  assert.equal(formatRangeSignal(signal), 'Bitcoin Long, at 102.00, suggested stop loss 97.93');
  assert.equal(signals.close(market, bar, base + fiveMinutes), null);
});

test('allows a short sweep without a zone but the notification gate still requires a matched zone', () => {
  const signals = engine([], move(base - fiveMinutes, 100, 99));
  const signal = signals.close(market, move(base, 99, 98, 97, 99.5), base + fiveMinutes);
  assert.equal(signal.direction, 'Short');
  assert.equal(signal.stop_loss, 101 + 0.5 * signal.atr);
  assert.equal(formatRangeSignal(signal), null);
  assert.equal(signal.filter_reason, 'No saved zone for this market.');
});

test('reports an out-of-margin setup and confirms the next bar when it matches the zone', () => {
  const filtered = [];
  const zones = [{ market: 'btc', low: 103, high: 120 }];
  const signals = engine(zones, move(base - fiveMinutes, 100, 101, 100), {
    margin: 0.5, margin_unit: 'points', onFiltered: (_market, signal, reason) => filtered.push([signal.bar_id, reason]),
  });
  assert.equal(signals.close(market, move(base, 101, 102, 101, 103), base + fiveMinutes), null);
  assert.deepEqual(filtered, [[base, 'Close was outside the configured zone margin.']]);
  assert.equal(signals.close(market, move(base + fiveMinutes, 102, 103), base + 2 * fiveMinutes).direction, 'Long');
});

test('allows qualifying longs and shorts with positive, zero, or missing volume', () => {
  const current = move(base, 101, 102, 100, 104);
  const previous = move(base - fiveMinutes, 100, 101, 99, 105);
  const zones = [{ market: 'btc', low: 102, high: 120 }];
  const shortPrevious = move(base - fiveMinutes, 100, 99, 95, 101);
  const shortCurrent = move(base, 99, 98, 96, 100);
  const shortZones = [{ market: 'btc', low: 80, high: 98 }];
  for (const volume of [20, 0, null]) {
    const longSignal = engine(zones, { ...previous, volume }).close(market, { ...current, volume }, base + fiveMinutes);
    const shortSignal = engine(shortZones, { ...shortPrevious, volume }).close(market, { ...shortCurrent, volume }, base + fiveMinutes);
    assert.match(formatRangeSignal(longSignal), /^Bitcoin Long/);
    assert.match(formatRangeSignal(shortSignal), /^Bitcoin Short/);
  }
});

test('allows same-direction alerts on consecutive qualifying bars', () => {
  const signals = engine([{ market: 'btc', low: 90, high: 140 }], move(base - fiveMinutes, 100, 101), {
    range_mode: 'full-range',
  });
  function close(index, open, price) {
    const time = base + index * fiveMinutes;
    return signals.close(market, move(time, open, price), time + fiveMinutes)?.direction ?? null;
  }
  assert.equal(close(0, 101, 102), 'Long');
  assert.equal(close(1, 102, 103), 'Long');
  assert.equal(close(2, 103, 102), null);
  assert.equal(close(3, 102, 101), 'Short');
  assert.equal(close(4, 101, 100), 'Short');
});

test('seeds once per connection, ignores the partial bar, and closes streamed OHLCV after the boundary', async () => {
  let now = base + 1000;
  const jobs = new Map();
  const seeded = [];
  const bars = [];
  const feed = createFiveMinuteFeed({
    now: () => now,
    schedule(callback, delay) {
      const id = Symbol();
      jobs.set(id, { callback, time: now + delay });
      return id;
    },
    cancel: (id) => jobs.delete(id),
    loadHistory: async () => [],
    seed: (_market, _history, boundary) => seeded.push(boundary),
    onBar: (_market, bar) => bars.push(bar),
    onError: (_market, error) => assert.fail(error.message),
  });
  async function advance(time) {
    now = time;
    for (const [id, job] of jobs) {
      if (job.time <= now) {
        jobs.delete(id);
        await job.callback();
      }
    }
  }
  function tick(time, price, volume, type = 'trade') {
    feed.tick(market, { time, price, volume, type });
  }

  feed.state(market, 'subscribed');
  tick(now, 75, 2);
  const first = base + fiveMinutes;
  await advance(first + 2000);
  assert.deepEqual(seeded, [first]);
  assert.equal(bars.length, 0);
  tick(first + 900, 100, 2);
  tick(first + 100, 99, 3);
  tick(first + 1500, 102, 0);
  tick(first + 1000, 103, 4);
  tick(first + 1100, 250, null, 'lastQuote');
  await advance(first + fiveMinutes + 1999);
  assert.equal(bars.length, 0);
  await advance(first + fiveMinutes + 2000);
  assert.deepEqual(bars, [{ time: first, open: 99, high: 103, low: 99, price: 102, volume: 9 }]);
  tick(first + 2000, 120, 8);
  tick(now, 104, 1000, 'lastQuote');
  await advance(first + 2 * fiveMinutes + 2000);
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[1], { time: first + fiveMinutes, open: 104, high: 104, low: 104, price: 104, volume: null });
  tick(now, 105, 6);
  feed.state(market, 'reconnecting');
  await advance(first + 3 * fiveMinutes + 2000);
  assert.equal(bars.length, 2);
  assert.equal(jobs.size, 0);
});
