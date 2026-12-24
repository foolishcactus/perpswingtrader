export function collectCandles(previous, incoming) {
  const result = { ...previous };
  for (const [id, intervals] of Object.entries(incoming ?? {})) {
    const market = result[id] = { ...previous[id] };
    for (const [minutes, candles] of Object.entries(intervals)) {
      const byTime = new Map((market[minutes] ?? []).map((bar) => [bar.time, bar]));
      for (const bar of candles) {
        const existing = byTime.get(bar.time);
        byTime.set(bar.time, existing ? mergeTicks(existing, bar) : bar);
      }
      market[minutes] = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-370);
    }
  }
  return result;
}

function mergeTicks(existing, incoming) {
  return {
    time: existing.time,
    open: existing.firstTick <= incoming.firstTick ? existing.open : incoming.open,
    high: Math.max(existing.high, incoming.high),
    low: Math.min(existing.low, incoming.low),
    price: incoming.lastTick >= existing.lastTick ? incoming.price : existing.price,
    firstTick: Math.min(existing.firstTick, incoming.firstTick),
    lastTick: Math.max(existing.lastTick, incoming.lastTick),
  };
}

export function chartCandles(history, live, minutes, days) {
  const points = [...(history?.points ?? [])];
  const last = points.at(-1);
  const duration = minutes * 60_000;
  const lastBucket = last ? Math.floor(last.time / duration) * duration : -Infinity;
  for (const bar of live) {
    if (bar.time > lastBucket) points.push(bar);
    else if (bar.time === lastBucket && bar.lastTick >= history.requestedAt) {
      points[points.length - 1] = {
        ...last, high: Math.max(last.high, bar.high), low: Math.min(last.low, bar.low), price: bar.price,
      };
    }
  }
  const cutoff = points.at(-1)?.time - days * 86_400_000;
  return points.filter(({ time }) => time >= cutoff);
}
