# Market Monitor

A React dashboard for BTC/USD, ETH/USD, gold, silver, and copper.

## Run locally

Use Node.js 22.12 or newer. If you don't have a `.env` file yet, copy `.env.example` to `.env`.

Set `ITICK_API_TOKEN` in `.env` to enable metals. Set `ITICK_ENV=free` if your account uses the free API host. The app checks for the exact `XCUUSD` spot symbol in the iTick Forex catalog and marks copper unavailable if the lookup cannot confirm availability.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite.

## Deploy to Railway

1. Run `railway up` from this directory, or connect a GitHub repository with this project at the service root. Railway detects the root `Dockerfile`, builds the React app, and starts the Node server on the injected `PORT`. [Railway CLI](https://docs.railway.com/cli/up) · [Dockerfile builds](https://docs.railway.com/builds/dockerfiles)
2. Attach a persistent volume at `/data` and use one replica. The production server uses Railway's volume mount automatically. If the service already has a `ZONES_DATA_DIR` variable, point it at the mounted volume or clear it. The volume stores saved zones and Telegram alert receipts. To carry over local zones, copy `.data/zones.json` into the volume separately. [Railway volumes](https://docs.railway.com/volumes)
3. Set `ITICK_API_TOKEN` for metals and set `ITICK_ENV=free` if you use the free iTick host. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` if you want alerts. Keep credentials in the service variables.
4. Set the HTTP healthcheck path to `/`. Keep Serverless off if you use background alerts. Generate a domain under **Networking** when you are ready to open the dashboard. Anyone who can access the dashboard can edit its shared zones. [Healthchecks](https://docs.railway.com/deployments/healthchecks) · [Serverless](https://docs.railway.com/deployments/serverless) · [Public networking](https://docs.railway.com/networking/public-networking)

## Run the production build locally

```sh
npm ci
npm run build
npm start
```

Use a Node host and set `ITICK_API_TOKEN` and `ITICK_ENV` as you would locally. The server serves the dashboard, zones API, and market streams on `PORT` (default 4173). Use one server instance with a persistent volume and set `ZONES_DATA_DIR` to its mount path. Locally, the default storage is `.data/zones.json`.

## Charts and zones

Scroll over the chart to zoom around the cursor, or use **+** and **−** to zoom from the right edge. Drag a zoomed chart left or right to navigate, or press **Page Up** and **Page Down** while the chart is focused. **Reset** restores the full selected range.

On a phone, use the instrument picker above the chart, tap the chart to see prices, and swipe to pan after zooming in.

Select **+ Add zone**, then tap two prices, drag between them, or choose **Enter prices**. Review the bounds and select **Save zone**. Each instrument shares one zone list across all chart ranges and both Candles and Line views. All visitors to the same dashboard can add or delete shared zones.

Each instrument and range loads one OHLC history snapshot per page session. The server builds subsequent candles from the existing price stream, including the highs and lows of ticks received between browser updates. If the stream missed candles while disconnected, reload the page to request history again. The server can reuse a cached snapshot until it expires. The separate watchlist quote snapshots still refresh for fallback prices and daily change.

## Telegram notifications

1. Create a bot with **@BotFather** and put its token in `TELEGRAM_BOT_TOKEN` in your local `.env`. Open the bot in Telegram and send `/start`. [Telegram bot setup](https://core.telegram.org/bots/features#botfather)
2. Run `npm run telegram:chats` and put the intended chat ID in `TELEGRAM_CHAT_ID`. The command reads recent bot updates. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
3. Restart the dashboard and click **Send test notification**. When deploying, set the same two variables on the host. All notifications go to the configured chat. The dashboard test button allows one test every 30 seconds across all visitors.

If the chat lookup is empty, open the exact bot link printed by the command, send a fresh `/start` in the private chat, and rerun the lookup. Telegram keeps pending updates for up to 24 hours. A webhook or another running bot client can also interfere with the lookup. [Telegram updates](https://core.telegram.org/bots/api#getting-updates)

### Confirmed signal alerts

When Telegram is configured, the server processes newly closed 5-minute bars even with the dashboard closed. It warms up Wilder's ATR(14) from the existing 5-minute history and then forms bars from the shared market streams. Trades supply OHLC and volume when available. Metal quote-only bars use quote prices and skip the CVD and absorption checks. At startup and after a reconnect, the engine skips the partially observed bar, seeds from history, and resumes after the first full live bar closes. The history used for warm-up does not trigger alerts. [Average True Range](https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/atr)

The alert engine checks all saved zones for the instrument, including zones created on other chart ranges before zones were shared. Set `SIGNAL_MARGIN` to a tolerance, with `SIGNAL_MARGIN_UNIT=atr` for an ATR multiple or `SIGNAL_MARGIN_UNIT=points` for a price distance. The default is `0.25` ATR. The default `SIGNAL_RANGE_MODE=boundary` checks the lower edge for longs and the upper edge for shorts. Use `either-edge` to check both edges or `full-range` to check the expanded zone. If several zones match, the nearest relevant edge supplies the stop-loss bound. A sweep can qualify as a signal on its own, but Telegram still requires a matching zone.

Five closed bars must elapse between same-direction signals unless an opposite signal clears that cooldown. Cooldown tracking survives feed reconnects and starts fresh when the server restarts. The notification service records at most one delivery attempt per instrument and bar in the persistent directory configured by `ZONES_DATA_DIR`.

## Feeds

| Instruments | Source |
| --- | --- |
| BTC/USD and ETH/USD | Binance.US spot trades and best bid/ask via public WebSocket, with public REST snapshots and charts |
| Gold `XAUUSD`, silver `XAGUSD`, and copper `XCUUSD` | iTick Forex spot quotes, trades, and charts |

The server shares one WebSocket per active provider across browser tabs and pushes incoming prices over `/api/quote-stream`. Binance.US sends trades and bid/ask quotes. iTick sends spot quote and trade updates over `/forex`. Binance.US bid/ask messages are timestamped when the server receives them. Crypto change uses a rolling 24-hour window. Metals use the previous daily close.

Run `npm run check:feeds` with the dashboard stopped to see each symbol's REST result, WebSocket subscription status, and ticks received in 12 seconds. The check runs in the foreground and prints no credentials.

Each market group independently loads REST quotes for its initial and fallback prices. The server caches iTick quote snapshots for one minute and metals chart bars for 30 minutes. Intraday timestamps use the browser's local timezone. Daily charts show the provider's session date. Prices can hold at the last available quote while a market is closed.

Binance.US public market data needs no API key. Provider documentation covers [Binance.US market data streams](https://docs.binance.us/#market-data-streams), [iTick Forex WebSocket](https://docs.itick.org/websocket/forex), and [iTick symbol lookup](https://docs.itick.org/rest-api/basics/symbol-list).
