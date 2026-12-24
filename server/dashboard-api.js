import { createMarketApi } from './market-api.js';
import { createFiveMinuteFeed } from './five-minute-feed.js';
import { createFiveMinuteSignals, fiveMinutes } from './five-minute-signals.js';
import { createTelegram } from './telegram.js';
import { createZonesApi } from './zones-api.js';
import { createSignalHistory } from './signal-history.js';

export function createDashboardApi(env) {
  const zonesApi = createZonesApi(env);
  const telegram = createTelegram(env);
  const history = createSignalHistory(env.ZONES_DATA_DIR);

  function record(market, signal, status, detail) {
    try {
      history.record({
        id: `${market.id}:${signal.bar_id}`,
        market: market.name,
        direction: signal.direction,
        closedAt: signal.bar_id + fiveMinutes,
        close: signal.entry_price,
        digits: market.digits,
        status,
        detail,
      });
    } catch {
      console.warn(`Could not write 5m alert history for ${market.code}.`);
    }
  }

  function makeSignalFeed(loadHistory) {
    const margin = Number(env.SIGNAL_MARGIN?.trim() || '0.25');
    const margin_unit = env.SIGNAL_MARGIN_UNIT?.trim().toLowerCase() || 'atr';
    const range_mode = env.SIGNAL_RANGE_MODE?.trim().toLowerCase() || 'boundary';
    if (!Number.isFinite(margin) || margin < 0 || !['atr', 'points'].includes(margin_unit)
      || !['boundary', 'either-edge', 'full-range'].includes(range_mode)) {
      console.warn('5m signals are disabled. Check SIGNAL_MARGIN, SIGNAL_MARGIN_UNIT and SIGNAL_RANGE_MODE.');
      return undefined;
    }
    const signals = createFiveMinuteSignals({
      getZones: zonesApi.readZones,
      onFiltered: (market, candidate, reason) => record(market, candidate, 'filtered', reason),
      margin, margin_unit, range_mode,
    });
    return createFiveMinuteFeed({
      loadHistory,
      seed: signals.seed,
      async onBar(market, bar, closedAt) {
        const signal = signals.close(market, bar, closedAt);
        if (!signal) return;
        record(market, signal, 'pending');
        let result;
        try {
          result = await telegram.notifySignal(signal);
        } catch (error) {
          record(market, signal, 'error', 'The app could not complete the alert attempt.');
          throw error;
        }
        const detail = result.error ?? (result.status === 'filtered'
          ? signal.filter_reason ?? 'Signal did not pass alert validation.'
          : undefined);
        record(market, signal, result.status, detail);
        if (result.status === 'failed') console.warn(`5m alert failed for ${market.code}. ${result.error}`);
      },
      onError(market) {
        console.warn(`Could not load or process 5m signal data for ${market.code}.`);
      },
    });
  }

  const marketApi = createMarketApi(env, undefined, undefined, telegram.configured ? makeSignalFeed : undefined);
  async function dashboardApi(request, response, next) {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname !== '/api/notifications/signals') {
      return telegram.middleware(request, response, () => zonesApi(request, response, () => marketApi(request, response, next)));
    }

    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    if (request.method !== 'GET') {
      return response.writeHead(405, { ...headers, Allow: 'GET' }).end(JSON.stringify({ error: 'Method not allowed.' }));
    }
    try {
      const entries = history.read();
      return response.writeHead(200, headers).end(JSON.stringify({ entries }));
    } catch {
      return response.writeHead(500, headers).end(JSON.stringify({ error: 'Alert history is unavailable.' }));
    }
  }
  return Object.assign(dashboardApi, { close: marketApi.close });
}
