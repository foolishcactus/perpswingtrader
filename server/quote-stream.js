import { candleMinutes, markets } from '../src/markets.js';

const intervalsByMarket = Object.fromEntries(markets.map(({ id, group }) => [
  id, [...new Set(Object.values(candleMinutes[group]))],
]));

function tradeVolume(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const volume = Number(value);
  return Number.isFinite(volume) && volume >= 0 ? volume : null;
}

function addCandleTick(candles, id, { price, time }) {
  const series = candles[id] ??= {};
  for (const minutes of intervalsByMarket[id]) {
    const duration = minutes * 60_000;
    const start = Math.floor(time / duration) * duration;
    const bars = series[minutes] ??= [];
    const bar = bars.find((point) => point.time === start);
    if (!bar) {
      bars.push({ time: start, open: price, high: price, low: price, price, firstTick: time, lastTick: time });
      bars.sort((a, b) => a.time - b.time);
      if (bars.length > 3) bars.shift();
      continue;
    }
    bar.high = Math.max(bar.high, price);
    bar.low = Math.min(bar.low, price);
    if (time < bar.firstTick) {
      bar.open = price;
      bar.firstTick = time;
    }
    if (time >= bar.lastTick) {
      bar.price = price;
      bar.lastTick = time;
    }
  }
}

function connectFeed(config, WebSocketClient, update) {
  const bySymbol = new Map(config.markets.map((market) => [market.symbol ?? market.code, market.id]));
  const symbols = [...bySymbol.keys()];
  let stopped = false;
  let attempt = 0;
  let socket;
  let retryTimer;
  let handshakeTimer;
  let keepAliveTimer;
  let subscribed;

  function setStates(state, detail, codes = symbols) {
    for (const code of codes) {
      const id = bySymbol.get(code);
      if (id) update(id, { state, detail, source: config.source });
    }
  }

  function detach() {
    clearTimeout(handshakeTimer);
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
    const connection = socket;
    socket = undefined;
    if (connection?.readyState < 2) connection.close();
  }

  function retry(detail) {
    detach();
    setStates('reconnecting', detail);
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    attempt += 1;
    retryTimer = setTimeout(open, delay);
    retryTimer.unref();
  }

  function accept(codes, send) {
    clearTimeout(handshakeTimer);
    attempt = 0;
    const accepted = new Set(codes);
    subscribed = symbols.some((code) => accepted.has(code));
    setStates('subscribed', undefined, symbols.filter((code) => accepted.has(code)));
    setStates('unavailable', 'Provider did not accept this symbol', symbols.filter((code) => !accepted.has(code)));
    if (!subscribed) {
      detach();
    } else if (config.keepAlive && !keepAliveTimer) {
      keepAliveTimer = setInterval(() => {
        if (socket?.readyState === 1) send(config.keepAlive());
      }, config.keepAliveMs);
      keepAliveTimer.unref();
    }
  }

  async function open() {
    subscribed = false;
    setStates('connecting');
    let options;
    try {
      options = await config.prepare(symbols);
    } catch {
      if (!stopped) retry('Could not prepare stream authentication');
      return;
    }
    if (stopped) return;
    let connection;
    try {
      connection = new WebSocketClient(options.url, options.headers ? { headers: options.headers } : undefined);
    } catch {
      retry('Could not open WebSocket');
      return;
    }
    socket = connection;
    handshakeTimer = setTimeout(() => retry('Subscription timed out'), 10_000);
    handshakeTimer.unref();
    const send = (payload) => connection.send(JSON.stringify(payload));

    connection.addEventListener('open', () => {
      if (socket !== connection) return;
      if (config.subscribedOnOpen) accept(symbols, send);
    });

    connection.addEventListener('message', ({ data }) => {
      if (socket !== connection || typeof data !== 'string') return;
      let payload;
      try { payload = JSON.parse(data); } catch { return; }

      for (const event of Array.isArray(payload) ? payload : [payload]) {
        if (!event || socket !== connection) continue;
        const message = config.onMessage(event, send, symbols);
        if (!message) continue;
        if (message.tick) {
          const { code, type, price, bid, ask, time } = message.tick;
          const id = bySymbol.get(code);
          const validPrice = (value) => Number.isFinite(value) && value > 0;
          const hasPrice = type === 'quote' ? validPrice(bid) || validPrice(ask) : validPrice(price);
          if (id && hasPrice && Number.isFinite(time) && time > 0 && (!config.requiresSubscription || subscribed)) {
            update(id, { state: 'subscribed', source: config.source }, message.tick);
          }
        } else if (message.accepted) {
          accept(message.accepted, send);
        } else if (message.detail) {
          if (message.retry) retry(message.detail);
          else {
            detach();
            setStates('unavailable', message.detail);
          }
        }
      }
    });

    connection.addEventListener('error', () => {
      if (socket === connection) retry('WebSocket connection failed');
    });
    connection.addEventListener('close', () => {
      if (socket === connection) retry('WebSocket disconnected');
    });
  }

  open();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    detach();
  };
}

function binanceMessage(event) {
  const data = event.data ?? event;
  if (data.e === 'serverShutdown') return { detail: 'Binance.US is rotating its WebSocket connection', retry: true };
  if (data.e === 'trade') {
    return { tick: { code: data.s, type: 'trade', price: Number(data.p), time: Number(data.T), volume: tradeVolume(data.q) } };
  }
  if (event.stream?.endsWith('@bookTicker')) {
    return { tick: { code: data.s, type: 'quote', bid: Number(data.b), ask: Number(data.a), time: Date.now() } };
  }
}

function itickMessage(event, send, symbols) {
  if (event.resAc === 'auth') {
    if (event.code !== 1) return { detail: 'iTick rejected the API token or market access' };
    send({ ac: 'subscribe', params: symbols.map((symbol) => `${symbol}$GB`).join(','), types: 'quote,tick' });
  }
  if (event.resAc === 'subscribe') {
    if (event.code === 1) return { accepted: symbols };
    return { detail: 'iTick rejected the subscription. Check plan and symbol access.' };
  }
  if (event.code === 0 && typeof event.msg === 'string') {
    if (/free URL/i.test(event.msg)) return { detail: 'iTick requires the free endpoint for this token' };
    if (/simultaneous/i.test(event.msg)) return { detail: 'iTick connection limit reached', retry: true };
    return { detail: 'iTick reported a stream error' };
  }
  const quote = event.data;
  if (event.code === 1 && (quote?.type === 'quote' || quote?.type === 'tick')) {
    return { tick: { code: quote.s, type: quote.type === 'tick' ? 'trade' : 'lastQuote', price: Number(quote.ld),
      time: Number(quote.t), volume: quote.type === 'tick' ? tradeVolume(quote.v) : null } };
  }
}

export function createQuoteStream({ itickToken, itickHost, itickMarketError, WebSocketClient, signalFeed }) {
  const listeners = new Set();
  const marketById = new Map(markets.map((market) => [market.id, market]));
  const states = {};
  const ticks = {};
  const recent = {};
  const candles = {};
  let sequence = 0;
  let activeSession;
  let broadcastTimer;
  let keepAlive;

  const cryptoFeed = {
    markets: markets.filter(({ group }) => group === 'Crypto'),
    prepare(symbols) {
      const streams = symbols.flatMap((symbol) => [`${symbol.toLowerCase()}@trade`, `${symbol.toLowerCase()}@bookTicker`]);
      return { url: new URL(`wss://stream.binance.us:9443/stream?streams=${streams.join('/')}`) };
    },
    subscribedOnOpen: true,
    onMessage: binanceMessage,
  };

  async function startMetalFeeds(session) {
    const metals = markets.filter(({ group }) => group === 'Metals');
    const errors = await Promise.all(metals.map(itickMarketError));
    if (activeSession !== session) return;

    const itickMarkets = metals.filter(({ id }, index) => {
      const detail = errors[index];
      if (detail) update(id, { state: 'unavailable', detail, source: 'iTick' });
      return !detail;
    });
    if (itickMarkets.length) {
      session.push(connectFeed({
        markets: itickMarkets,
        source: 'iTick',
        prepare: () => ({ url: new URL(`wss://${itickHost}/forex`), headers: { token: itickToken } }),
        onMessage: itickMessage,
        requiresSubscription: true,
        keepAlive: () => ({ ac: 'ping', params: String(Date.now()) }),
        keepAliveMs: 30_000,
      }, WebSocketClient, update));
    }
  }

  function eventBody() {
    return `data: ${JSON.stringify({ states, ticks, recent, candles })}\n\n`;
  }

  function update(id, state, tick) {
    const market = marketById.get(id);
    if (state.state !== states[id]?.state) signalFeed?.state(market, state.state);
    states[id] = state;
    if (tick) {
      recent[id] = [{ ...tick, sequence: ++sequence }, ...(recent[id] ?? [])].slice(0, 8);
      if (tick.type !== 'quote') {
        addCandleTick(candles, id, tick);
        if (!ticks[id] || tick.time >= ticks[id].time) ticks[id] = tick;
        signalFeed?.tick(market, tick);
      }
    }
    if (!listeners.size || broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = undefined;
      const body = eventBody();
      for (const response of listeners) {
        if (!response.writableNeedDrain) response.write(body);
      }
    }, 125);
    broadcastTimer.unref();
  }

  function start() {
    if (activeSession) return;
    for (const { id } of markets) {
      delete recent[id];
      delete ticks[id];
      delete candles[id];
    }
    if (WebSocketClient) {
      activeSession = [connectFeed(cryptoFeed, WebSocketClient, update)];
      startMetalFeeds(activeSession);
    } else {
      markets.forEach(({ id }) => update(id, { state: 'unavailable', detail: 'Server WebSocket support is unavailable' }));
    }
  }

  function stop() {
    const session = activeSession;
    activeSession = undefined;
    session?.forEach((close) => close());
    for (const market of markets) signalFeed?.stop(market);
  }

  function streamQuotes(response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    listeners.add(response);
    if (listeners.size === 1) {
      start();
      keepAlive = setInterval(() => {
        for (const client of listeners) {
          if (!client.writableNeedDrain) client.write(eventBody());
        }
      }, 15_000);
      keepAlive.unref();
    }
    response.write(eventBody());
    response.on('close', () => {
      listeners.delete(response);
      if (listeners.size) return;
      clearInterval(keepAlive);
      clearTimeout(broadcastTimer);
      broadcastTimer = undefined;
      if (!signalFeed) stop();
    });
  }

  if (signalFeed) start();
  return Object.assign(streamQuotes, { stop });
}
