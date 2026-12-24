import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { markets, ranges } from '../src/markets.js';

const zonesPerMarket = 250;

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

export function createZonesApi(env) {
  const dir = resolve(env.ZONES_DATA_DIR || '.data');
  const file = join(dir, 'zones.json');

  function readZones() {
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function storeZones(zones) {
    mkdirSync(dir, { recursive: true });
    const temporary = join(dir, `zones-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(zones), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  async function zonesApi(request, response, next) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/api/zones') return next();
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) {
      response.setHeader('Allow', 'GET, POST, DELETE');
      return json(response, 405, { error: 'Method not allowed' });
    }
    const market = url.searchParams.get('market');
    // Older dashboard builds still send a range.
    const range = url.searchParams.get('range');
    if (!markets.some(({ id }) => id === market) || (range !== null && !ranges.includes(range))) {
      return json(response, 400, { error: 'Unknown market or chart range.' });
    }
    const inMarket = (zone) => zone.market === market;

    try {
      if (request.method === 'GET') return json(response, 200, { zones: readZones().filter(inMarket) });
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const previous = readZones();
        const zones = previous.filter((zone) => !(inMarket(zone) && zone.id === id));
        if (zones.length !== previous.length) storeZones(zones);
        return json(response, 200, { zones: zones.filter(inMarket) });
      }

      let body = '';
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 1024) return json(response, 413, { error: 'Zone request is too large.' });
      }
      let values;
      try { values = JSON.parse(body); } catch {
        return json(response, 400, { error: 'Invalid zone data.' });
      }
      const { low, high } = values ?? {};
      if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high <= low) {
        return json(response, 400, { error: 'Enter two positive prices with the upper price above the lower price.' });
      }
      const zones = readZones();
      if (zones.filter(inMarket).length >= zonesPerMarket) {
        return json(response, 409, { error: `This instrument already has ${zonesPerMarket} zones.` });
      }
      zones.push({ id: randomUUID(), market, low, high });
      storeZones(zones);
      return json(response, 201, { zones: zones.filter(inMarket) });
    } catch {
      return json(response, 500, { error: 'Saved zones could not be accessed.' });
    }
  }

  return Object.assign(zonesApi, { readZones });
}
