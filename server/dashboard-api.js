import { createMarketApi } from './market-api.js';
import { createFiveMinuteFeed } from './five-minute-feed.js';
import { createFiveMinuteSignals } from './five-minute-signals.js';
import { createTelegram } from './telegram.js';
import { createZonesApi } from './zones-api.js';

export function createDashboardApi(env) {
  const zonesApi = createZonesApi(env);
  const telegram = createTelegram(env);
  function makeSignalFeed(loadHistory) {
    const margin = Number(env.SIGNAL_MARGIN?.trim() || '0.25');
    const margin_unit = env.SIGNAL_MARGIN_UNIT?.trim().toLowerCase() || 'atr';
    const range_mode = env.SIGNAL_RANGE_MODE?.trim().toLowerCase() || 'boundary';
    if (!Number.isFinite(margin) || margin < 0 || !['atr', 'points'].includes(margin_unit)
      || !['boundary', 'either-edge', 'full-range'].includes(range_mode)) {
      console.warn('5m signals are disabled. Check SIGNAL_MARGIN, SIGNAL_MARGIN_UNIT and SIGNAL_RANGE_MODE.');
      return undefined;
    }
    const signals = createFiveMinuteSignals({ getZones: zonesApi.readZones, margin, margin_unit, range_mode });
    return createFiveMinuteFeed({
      loadHistory,
      seed: signals.seed,
      async onBar(market, bar, closedAt) {
        const signal = signals.close(market, bar, closedAt);
        if (!signal) return;
        const result = await telegram.notifySignal(signal);
        if (result.status === 'failed') console.warn(`5m alert failed for ${market.code}. ${result.error}`);
      },
      onError(market) {
        console.warn(`Could not load or process 5m signal data for ${market.code}.`);
      },
    });
  }

  const marketApi = createMarketApi(env, undefined, undefined, telegram.configured ? makeSignalFeed : undefined);
  const dashboardApi = (request, response, next) => telegram.middleware(request, response, () =>
    zonesApi(request, response, () => marketApi(request, response, next)));
  return Object.assign(dashboardApi, { close: marketApi.close });
}
