import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { markets, ranges } from '../src/markets.js';
import { createFiveMinuteSignals, fiveMinutes } from './five-minute-signals.js';
import { createSignalNotifier } from './signal-notifications.js';
import { createZonesApi } from './zones-api.js';

test('shares legacy and new zones across chart ranges and checks them for alerts', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'market-monitor-zones-'));
  const daily = { id: 'daily', market: 'btc', range: '1D', low: 101.6, high: 120 };
  const weekly = { id: 'weekly', market: 'btc', range: '1W', low: 101.9, high: 105 };
  const otherMarket = { id: 'other', market: 'eth', range: '1D', low: 102, high: 105 };
  await writeFile(join(dataDir, 'zones.json'), JSON.stringify([daily, weekly, otherMarket]));
  const api = createZonesApi({ ZONES_DATA_DIR: dataDir });
  const server = createServer((request, response) =>
    api(request, response, () => response.writeHead(404).end()));
  t.after(async () => {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/zones`;

  async function request(query, options) {
    const response = await fetch(`${endpoint}?${query}`, options);
    return { status: response.status, ...await response.json() };
  }

  const { status, zones } = await request('market=btc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ low: 101.7, high: 111 }),
  });
  assert.equal(status, 201);
  const added = zones.at(-1);
  assert.equal(added.market, 'btc');
  assert.deepEqual(await request('market=btc'), { status: 200, zones: [daily, weekly, added] });
  for (const range of ranges) {
    assert.deepEqual(await request(`market=btc&range=${range}`), { status: 200, zones });
  }
  assert.deepEqual(await request('market=eth'), { status: 200, zones: [otherMarket] });

  const [bitcoin] = markets;
  const start = 14 * fiveMinutes;
  function evaluateSignal() {
    const signals = createFiveMinuteSignals({ getZones: api.readZones, margin: 0.5, margin_unit: 'points' });
    signals.seed(bitcoin, Array.from({ length: 14 }, (_, index) => ({
      time: index * fiveMinutes, open: 100, price: index === 13 ? 101 : 100, low: 99, high: 102,
    })), start);
    return signals.close(bitcoin, { time: start, open: 101, price: 102, low: 100, high: 103 }, start + fiveMinutes);
  }
  const signal = evaluateSignal();
  assert.equal(signal?.range_low, weekly.low);
  const sent = [];
  const notify = createSignalNotifier({ dataDir, send: async (message) => { sent.push(message); return {}; } });
  assert.equal((await notify(signal)).status, 'sent');
  assert.equal(sent.length, 1);

  const remove = { method: 'DELETE' };
  assert.deepEqual(await request('market=eth&id=weekly', remove), { status: 200, zones: [otherMarket] });
  assert.deepEqual(await request('market=btc&range=1M&id=weekly', remove), { status: 200, zones: [daily, added] });
  assert.deepEqual(await request('market=btc&range=1W'), { status: 200, zones: [daily, added] });
  assert.equal(evaluateSignal()?.range_low, added.low);
});
