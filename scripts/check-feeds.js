import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { loadEnv } from 'vite';
import { createMarketApi } from '../server/market-api.js';
import { markets } from '../src/markets.js';

const env = loadEnv('development', process.cwd(), 'ITICK_');
const api = createMarketApi(env);
const events = new Map(markets.map(({ id }) => [id, new Set()]));
let states = {};

class TickProbe extends EventEmitter {
  writeHead() {}

  write(chunk) {
    const payload = JSON.parse(chunk.slice('data: '.length));
    states = payload.states;
    for (const [id, ticks] of Object.entries(payload.recent)) {
      for (const tick of ticks) events.get(id)?.add(tick.sequence);
    }
  }
}

function snapshots(group) {
  return new Promise((resolve, reject) => {
    const response = { writeHead() {}, end: (body) => resolve(JSON.parse(body).quotes) };
    api({ method: 'GET', url: `/api/quotes?group=${group}` }, response, () => reject(new Error('Quote route unavailable'))).catch(reject);
  });
}

const probe = new TickProbe();
console.log('Checking provider connections for 12 seconds. Stop the dashboard first so this check can use its WebSocket connections.');
try {
  await api({ method: 'GET', url: '/api/quote-stream' }, probe, () => { throw new Error('Stream route unavailable'); });
  const [crypto, metals] = await Promise.all([snapshots('Crypto'), snapshots('Metals'), wait(12_000)]);
  const quotes = { ...crypto, ...metals };

  console.table(markets.map(({ id, code }) => ({
    Symbol: code,
    Provider: quotes[id]?.source,
    REST: quotes[id]?.error ?? (Number.isFinite(quotes[id]?.price) ? 'Price received' : 'No price'),
    WebSocket: states[id]?.state ?? 'No response',
    Detail: states[id]?.detail ?? '',
    'Live ticks': events.get(id).size,
  })));
} finally {
  probe.emit('close');
}
