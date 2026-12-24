import { markets, marketSources, rangeDays } from '../src/markets.js';
import { createQuoteStream } from './quote-stream.js';

const binanceBase = 'https://api.binance.us';
const day = 86_400_000;
const itickHistoryAge = 30 * 60_000;
const itickQuoteAge = 60_000;
const historyRanges = new Map([
  ['1D', { bars: 288, binance: '5m', itickType: 2, itickBars: 289 }],
  ['1W', { bars: 336, binance: '30m', itickType: 4, itickBars: 337 }],
  ['1M', { bars: 360, binance: '2h', itickType: 8, itickBars: 31 }],
  ['3M', { bars: 91, binance: '1d', itickType: 8, itickBars: 91 }],
  ['1Y', { bars: 366, binance: '1d', itickType: 8, itickBars: 366 }],
]);

class FeedError extends Error {}

function number(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function candle(time, open, high, low, close, volume) {
  return { time: number(time), open: number(open), high: number(high), low: number(low), price: number(close), volume: number(volume) };
}

function normalizePrice(value, previous, time) {
  const price = number(value);
  const previousClose = number(previous);
  if (price === null || price <= 0) throw new FeedError('No price returned');
  return {
    price,
    previousClose,
    change: previousClose > 0 ? (price / previousClose - 1) * 100 : null,
    time: Number.isFinite(time) ? time : null,
  };
}

async function requestJson(fetcher, base, path, params, headers) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(params);
  const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(6500) });
  const payload = await response.json().catch(() => null);
  if (response.ok && payload && payload.status !== 'error') return payload;

  switch (response.ok ? Number(payload?.code) : response.status) {
    case 401: throw new FeedError('Check API credentials');
    case 403: throw new FeedError('Feed access denied by provider');
    case 404: throw new FeedError('Symbol unavailable');
    case 429: throw new FeedError('Provider rate limit reached');
    default: throw new FeedError('Provider data unavailable');
  }
}

function cacheReads() {
  const entries = new Map();
  return function read(key, maxAge, load, requestedAfter = -Infinity) {
    const stored = entries.get(key);
    if (stored?.pending) {
      if (stored.requestTime >= requestedAfter) return stored.pending;
      return stored.pending.then(() => read(key, maxAge, load, requestedAfter));
    }
    if (stored && stored.requestTime >= requestedAfter && Date.now() < stored.expiresAt) return Promise.resolve(stored.result);

    const requestTime = Date.now();
    const pending = Promise.resolve().then(load).then(
      (data) => ({ data, error: null }),
      (error) => ({
        data: stored?.result.data ?? null,
        error: error instanceof FeedError ? error.message : 'Provider connection unavailable',
      }),
    ).then((result) => {
      entries.set(key, { result, requestTime, expiresAt: Date.now() + maxAge });
      return result;
    });
    entries.set(key, { pending, requestTime });
    return pending;
  };
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

export function createMarketApi(env, fetcher = globalThis.fetch, WebSocketClient = globalThis.WebSocket, makeSignalFeed) {
  const read = cacheReads();
  const itickToken = env.ITICK_API_TOKEN?.trim();
  const itickHost = env.ITICK_ENV === 'free' ? 'api-free.itick.org' : 'api.itick.org';
  const signalFeed = makeSignalFeed?.(loadSignalHistory);
  const quoteStream = createQuoteStream({ itickToken, itickHost, itickMarketError, WebSocketClient, signalFeed });

  function binance(path, params) {
    return requestJson(fetcher, binanceBase, path, params);
  }

  async function itick(path, params) {
    const response = await requestJson(fetcher, `https://${itickHost}`, path, params, { token: itickToken });
    const status = number(response.code);
    if (status === 2002) throw new FeedError('iTick plan does not include this data');
    if (status === 429) throw new FeedError('iTick rate limit reached');
    if (status !== 0 || response.data === undefined || response.data === null) throw new FeedError('iTick data unavailable');
    return response.data;
  }

  async function itickMarketError({ id, code }) {
    if (!itickToken) return 'iTick API token required';
    if (id !== 'copper') return null;

    const { data, error } = await read('itick-copper-symbol', Infinity, async () => {
      const symbols = await itick('/symbol/list', { type: 'forex', region: 'GB', code });
      return Array.isArray(symbols) && symbols.some((item) => item.c === code && item.t === 'forex');
    });
    if (error) return `iTick copper lookup failed: ${error}`;
    return data ? null : `${code} is unavailable in the iTick Forex catalog`;
  }

  async function loadQuote(market) {
    const { code, group, id, symbol } = market;
    const source = marketSources[group];
    if (group === 'Crypto') {
      const { data, error } = await read(`quote-${id}`, 10_000, async () => {
        const [trades, ticker] = await Promise.allSettled([
          binance('/api/v3/trades', { symbol, limit: 1 }),
          binance('/api/v3/ticker/24hr', { symbol }),
        ]);
        if (trades.status === 'rejected' && ticker.status === 'rejected') throw trades.reason;
        const trade = trades.value?.[0];
        return normalizePrice(trade?.price ?? ticker.value?.lastPrice, ticker.value?.openPrice, number(trade?.time));
      });
      return { source, ...data, error };
    }

    const marketError = await itickMarketError(market);
    if (marketError) return { source, error: marketError };
    const { data, error } = await read(`itick-quote-${id}`, itickQuoteAge, async () => {
      const quote = await itick('/forex/quote', { region: 'GB', code });
      const price = number(quote.ld);
      const change = number(quote.ch);
      const previousClose = price !== null && change !== null ? price - change : null;
      return normalizePrice(price, previousClose, number(quote.t));
    });
    return { source, ...data, error };
  }

  async function loadHistory(market, range, period) {
    const { code, group, symbol } = market;
    let points;
    const requestedAt = Date.now();
    if (group === 'Crypto') {
      const bars = await binance('/api/v3/klines', { symbol, interval: range.binance, limit: range.bars });
      points = bars.map(([time, open, high, low, close, volume]) => candle(time, open, high, low, close, volume));
    } else {
      const marketError = await itickMarketError(market);
      if (marketError) throw new FeedError(marketError);
      const bars = await itick('/forex/kline', { region: 'GB', code, kType: range.itickType, limit: range.itickBars });
      points = (bars ?? []).map(({ t, o, h, l, c, v }) => candle(t, o, h, l, c, v));
    }
    const valid = points.filter(({ time, open, high, low, price }) => (
      time > 0 && low > 0 && open >= low && price >= low && high >= Math.max(open, price)
    )).sort((a, b) => a.time - b.time);
    if (!valid.length) throw new FeedError('No price history returned');
    const oldest = valid.at(-1).time - rangeDays[period] * day;
    return { points: valid.filter(({ time }) => time >= oldest), requestedAt };
  }

  function history(market, range, requestedAfter) {
    return read(`history-${market.id}-${range}`, market.group === 'Metals' ? itickHistoryAge : 60_000,
      () => loadHistory(market, historyRanges.get(range), range), requestedAfter);
  }

  async function loadSignalHistory(market, boundary) {
    const { data, error } = await history(market, '1D', boundary);
    if (error && !data) throw new FeedError(error);
    return data?.points ?? [];
  }

  async function marketApi(request, response, next) {
    const url = new URL(request.url, 'http://localhost');
    if (!['/api/quotes', '/api/history', '/api/quote-stream'].includes(url.pathname)) return next();
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return sendJson(response, 405, { error: 'Method not allowed' });
    }

    if (url.pathname === '/api/quote-stream') return quoteStream(response);

    if (url.pathname === '/api/quotes') {
      const group = url.searchParams.get('group');
      if (group !== null && !Object.hasOwn(marketSources, group)) return sendJson(response, 400, { error: 'Unknown market group' });
      const visibleMarkets = group === null ? markets : markets.filter((market) => market.group === group);
      const quotes = await Promise.all(visibleMarkets.map(async (market) => [market.id, await loadQuote(market)]));
      return sendJson(response, 200, { quotes: Object.fromEntries(quotes) });
    }

    const market = markets.find(({ id }) => id === url.searchParams.get('market'));
    const period = url.searchParams.get('range');
    const range = historyRanges.get(period);
    if (!market || !range) return sendJson(response, 400, { error: 'Unknown market or chart range' });
    const { data, error } = await history(market, period);
    return sendJson(response, 200, { points: [], ...data, error });
  }

  return Object.assign(marketApi, { close: quoteStream.stop });
}
