import { fiveMinutes } from './five-minute-signals.js';

const closeGrace = 2000;

function addTick(bar, tick, time, trade) {
  const { price, time: tickTime, volume } = tick;
  const hasVolume = trade && Number.isFinite(volume) && volume >= 0;
  if (!bar) {
    return { time, open: price, high: price, low: price, price,
      volume: hasVolume ? volume : null, firstTick: tickTime, lastTick: tickTime };
  }
  if (tickTime < bar.firstTick) {
    bar.firstTick = tickTime;
    bar.open = price;
  }
  if (tickTime >= bar.lastTick) {
    bar.lastTick = tickTime;
    bar.price = price;
  }
  bar.high = Math.max(bar.high, price);
  bar.low = Math.min(bar.low, price);
  bar.volume = bar.volume === null || !hasVolume ? null : bar.volume + volume;
  return bar;
}

export function createFiveMinuteFeed({
  loadHistory, seed, onBar, onError, now = Date.now, schedule = setTimeout, cancel = clearTimeout,
}) {
  const sessions = new Map();

  function stop(market) {
    const session = sessions.get(market.id);
    if (!session) return;
    cancel(session.warmTimer);
    cancel(session.closeTimer);
    sessions.delete(market.id);
  }

  function scheduleClose(market, session) {
    if (!session.ready || session.closeTimer || !session.buckets.size) return;
    const earliest = Math.min(...session.buckets.keys());
    session.closeTimer = schedule(() => {
      session.closeTimer = null;
      if (sessions.get(market.id) !== session) return;
      const closedAt = now();
      for (const [time, bucket] of [...session.buckets].sort(([a], [b]) => a - b)) {
        if (time + fiveMinutes + closeGrace > closedAt) break;
        session.buckets.delete(time);
        const { open, high, low, price, volume } = bucket.trade ?? bucket.lastQuote;
        Promise.resolve().then(() => onBar(market, { time, open, high, low, price, volume }, closedAt))
          .catch((error) => onError(market, error));
      }
      scheduleClose(market, session);
    }, Math.max(0, earliest + fiveMinutes + closeGrace - now()));
    session.closeTimer?.unref?.();
  }

  function state(market, status) {
    if (status !== 'subscribed') {
      stop(market);
      return;
    }
    if (sessions.has(market.id)) return;

    // Skip the bar already in progress when the feed subscribes.
    const firstBar = (Math.floor(now() / fiveMinutes) + 1) * fiveMinutes;
    const session = { firstBar, buckets: new Map(), ready: false };
    sessions.set(market.id, session);
    session.warmTimer = schedule(async () => {
      try {
        const history = await loadHistory(market, firstBar);
        if (sessions.get(market.id) === session) seed(market, history, firstBar);
      } catch (error) {
        if (sessions.get(market.id) === session) onError(market, error);
      } finally {
        if (sessions.get(market.id) === session) {
          session.ready = true;
          scheduleClose(market, session);
        }
      }
    }, firstBar + closeGrace - now());
    session.warmTimer?.unref?.();
  }

  function tick(market, tick) {
    const session = sessions.get(market.id);
    if (!session || !['trade', 'lastQuote'].includes(tick.type)) return;
    const time = Math.floor(tick.time / fiveMinutes) * fiveMinutes;
    const receivedAt = now();
    if (time < session.firstBar || tick.time > receivedAt + closeGrace || receivedAt >= time + fiveMinutes + closeGrace) return;

    if (!session.buckets.has(time)) session.buckets.set(time, {});
    const bucket = session.buckets.get(time);
    bucket[tick.type] = addTick(bucket[tick.type], tick, time, tick.type === 'trade');
    scheduleClose(market, session);
  }

  return { state, tick, stop };
}
