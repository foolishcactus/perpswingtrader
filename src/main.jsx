import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { markets, marketSources, ranges } from './markets';
import { ChartView } from './ChartView';
import { TelegramPanel } from './TelegramPanel';
import { collectCandles } from './candles';
import './styles.css';

const groups = ['All', ...Object.keys(marketSources)];
const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });
const tickTimeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
const priceFormats = new Map(markets.map(({ digits }) => [digits, new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })]));
const percentFormat = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero' });

function useMarketRequest(url, interval) {
  const [result, setResult] = useState({ data: null, error: null });

  useEffect(() => {
    const controller = new AbortController();
    let timer;

    async function update() {
      if (controller.signal.aborted) return;
      if (!document.hidden) {
        try {
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) throw new Error('Market data service unavailable');
          const data = await response.json();
          if (!controller.signal.aborted) setResult({ data, error: data.error ?? null });
        } catch {
          if (!controller.signal.aborted) setResult((last) => ({ ...last, error: 'Market data service unavailable' }));
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(update, interval);
    }

    update();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, interval]);

  return result;
}

function useQuoteStream() {
  const [stream, setStream] = useState({ states: {}, ticks: {}, recent: {}, candles: {}, connected: false });

  useEffect(() => {
    const events = new EventSource('/api/quote-stream');
    events.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      setStream((previous) => ({
        ...message,
        candles: collectCandles(previous.candles, message.candles),
        connected: true,
      }));
    };
    events.onerror = () => setStream((previous) => ({ ...previous, connected: false }));
    return () => events.close();
  }, []);

  return stream;
}

function combineQuotes(snapshots, stream) {
  return Object.fromEntries(markets.map(({ id, group }) => {
    const snapshot = snapshots[id];
    const tick = stream.ticks[id];
    const feed = stream.states[id];
    const seenQuote = stream.recent?.[id]?.some(({ type }) => type === 'quote');
    const useTick = tick && (!Number.isFinite(snapshot?.time) || tick.time >= snapshot.time);
    let status;
    if (!stream.connected || !feed || feed.state === 'connecting') status = 'Connecting to stream';
    else if (feed.state === 'reconnecting') status = 'Stream reconnecting';
    else if (feed.state === 'unavailable') status = 'Stream unavailable';
    else if (useTick) status = 'Stream price';
    else if (seenQuote) status = 'Streaming bid/ask';
    else status = 'Waiting for first tick';

    const quote = {
      source: feed?.source ?? marketSources[group],
      ...snapshot,
      streamStatus: status,
      streamDetail: feed?.detail,
    };
    if (useTick) {
      const previous = snapshot?.previousClose;
      Object.assign(quote, tick, {
        change: previous > 0 ? (tick.price / previous - 1) * 100 : null,
        error: null,
      });
    }
    return [id, quote];
  }));
}

function MarketMark({ market }) {
  return <span className={`market-mark ${market.color}`} aria-hidden="true">{market.mark}</span>;
}

function Change({ value }) {
  if (!Number.isFinite(value)) return <span className="muted">—</span>;
  const direction = value > 0 ? 'gain' : value < 0 ? 'loss' : 'muted';
  return <span className={direction}>{percentFormat.format(value / 100)}</span>;
}

function Watchlist({ group, setGroup, market, setMarket, quotes }) {
  const visibleMarkets = group === 'All' ? markets : markets.filter((item) => item.group === group);

  return (
    <section className="panel watchlist" aria-labelledby="watchlist-title">
      <div className="panel-heading watchlist-heading">
        <h2 id="watchlist-title">Watchlist</h2>
        <span className="watchlist-count">{visibleMarkets.length} instruments</span>
      </div>
      <div className="controls watchlist-controls" role="group" aria-label="Filter watchlist">
        {groups.map((item) => (
          <button key={item} aria-pressed={group === item} onClick={() => setGroup(item)}>{item}</button>
        ))}
      </div>
      <div className="watchlist-body">
        <table className="quotes-table">
          <thead><tr><th scope="col">Instrument</th><th scope="col">Last (USD)</th><th scope="col">Change</th></tr></thead>
          <tbody>
            {visibleMarkets.map((item) => {
              const quote = quotes[item.id];
              const issue = quote?.error;
              const price = Number.isFinite(quote?.price) ? priceFormats.get(item.digits).format(quote.price) : '—';
              return (
                <tr key={item.id} className={market.id === item.id ? 'selected-row' : undefined}>
                  <th scope="row">
                    <button className="quote-market" aria-pressed={market.id === item.id} onClick={() => setMarket(item)}>
                      <MarketMark market={item} />
                      <span><strong>{item.code}</strong><small>{item.name}</small></span>
                    </button>
                  </th>
                  <td title={quote?.time ? timeFormat.format(quote.time) : undefined}>
                    <span>{price}</span>
                    <small className="quote-status" title={quote.streamDetail ?? issue}>{issue && price === '—' ? 'Quote unavailable' : quote.streamStatus}</small>
                  </td>
                  <td><Change value={quote?.change} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="watchlist-note">Select an instrument to view its chart and quote time.</p>
      </div>
    </section>
  );
}

function RecentTicks({ market, events, format }) {
  function value(price) {
    return Number.isFinite(price) && price > 0 ? format(price) : '—';
  }

  return (
    <section className="recent-ticks" aria-label={`${market.name} live ticks`}>
      <h3>Live ticks</h3>
      {events.length === 0 ? <p>No live ticks received for {market.code}.</p> : (
        <table className="tick-table">
          <thead><tr><th scope="col">Time</th><th scope="col">Type</th><th scope="col">USD</th></tr></thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.sequence}>
                <td>{tickTimeFormat.format(event.time)}</td>
                <td>{event.type === 'quote' ? 'Bid / ask' : event.type === 'lastQuote' ? 'Quote' : 'Trade'}</td>
                <td>{event.type === 'quote' ? `${value(event.bid)} / ${value(event.ask)}` : value(event.price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function App() {
  const [market, setMarket] = useState(markets[0]);
  const [group, setGroup] = useState('All');
  const [range, setRange] = useState('1D');
  const [style, setStyle] = useState('Candles');
  const chartPanel = useRef(null);
  const crypto = useMarketRequest('/api/quotes?group=Crypto', 10_000);
  const metals = useMarketRequest('/api/quotes?group=Metals', 10_000);
  const stream = useQuoteStream();
  const snapshots = { ...crypto.data?.quotes, ...metals.data?.quotes };
  for (const [key, request] of Object.entries({ Crypto: crypto, Metals: metals })) {
    if (!request.error) continue;
    for (const item of markets.filter(({ group }) => group === key)) {
      snapshots[item.id] = { ...snapshots[item.id], error: request.error };
    }
  }
  const quotes = combineQuotes(snapshots, stream);
  const quote = quotes[market.id];
  const quoteError = quote.error;
  const format = useMemo(() => priceFormats.get(market.digits).format, [market.digits]);

  function selectFromWatchlist(item) {
    setMarket(item);
    if (window.matchMedia('(max-width: 760px)').matches) chartPanel.current?.scrollIntoView({ block: 'start' });
  }

  return (
    <>
      <header className="site-header">
        <div className="page-width site-header-content">
          <div className="brand"><span className="brand-mark" aria-hidden="true">▂▅▇</span> Market Monitor</div>
          <span className="currency">USD quotes</span>
        </div>
      </header>
      <main className="page-width">
        <div className="page-heading">
          <h1>Markets</h1>
          <p>Crypto spot and metals.</p>
        </div>
        <div className="dashboard">
          <section ref={chartPanel} className="panel chart" aria-labelledby="chart-title">
            <div className="panel-heading chart-heading">
              <div className="selected-market">
                <MarketMark market={market} />
                <div><h2 id="chart-title">{market.name}</h2><p>{market.code} <span aria-hidden="true">·</span> {quote.source}</p></div>
              </div>
              <div className="current-price">
                <strong>{Number.isFinite(quote?.price) ? `$${format(quote.price)}` : '—'}</strong>
                <Change value={quote?.change} />
              </div>
            </div>
            <label className="mobile-market-picker">
              <span>Instrument</span>
              <select value={market.id} onChange={(event) => setMarket(markets.find(({ id }) => id === event.target.value))}>
                {markets.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.code}</option>)}
              </select>
            </label>
            <div className="controls chart-controls" role="group" aria-label="Chart range">
              {ranges.map((period) => (
                <button key={period} aria-pressed={range === period} onClick={() => setRange(period)}>{period}</button>
              ))}
            </div>
            <ChartView key={`${market.id}-${range}`} market={market} range={range} format={format}
              live={stream.candles[market.id]} style={style} setStyle={setStyle} />
            <p className="quote-detail">
              {quote?.time ? <time dateTime={new Date(quote.time).toISOString()}>Last price · {timeFormat.format(quote.time)}</time> : 'Last price time unavailable'}
              <span>{quote.streamStatus}{quote.streamDetail ? ` · ${quote.streamDetail}` : ''}</span>
              {quoteError && <span>{Number.isFinite(quote?.price) ? `Cached quote · ${quoteError}` : quoteError}</span>}
            </p>
            <RecentTicks market={market} events={stream.recent?.[market.id] ?? []} format={format} />
          </section>
          <Watchlist group={group} setGroup={setGroup} market={market} setMarket={selectFromWatchlist} quotes={quotes} />
        </div>
        <TelegramPanel />
        <footer>
          <p>Market data by <a href="https://www.binance.us/" target="_blank" rel="noreferrer">Binance.US</a> and <a href="https://itick.org/" target="_blank" rel="noreferrer">iTick</a></p>
          <p>Crypto change covers the last 24 hours. Metals use the previous close.</p>
        </footer>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
