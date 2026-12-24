import { setTimeout as delay } from 'node:timers/promises';
import { createSignalNotifier } from './signal-notifications.js';

const testCooldown = 30_000;

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

export function createTelegram(env, fetcher = globalThis.fetch) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  const configured = Boolean(token && chatId);
  let nextTestAt = 0;
  let nextDeliveryAt = 0;
  let deliveryQueue = Promise.resolve();

  async function requestMessage(text) {
    if (!configured) return { error: 'Set the Telegram bot token and chat ID on the server.' };
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) return { error: 'Check the Telegram bot token.' };
    try {
      const response = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.ok === true) return {};
      switch (data?.error_code ?? response.status) {
        case 401:
        case 404:
          return { error: 'Telegram rejected the bot token.' };
        case 400:
        case 403:
          return { error: 'Check the Telegram chat ID and start a chat with the bot.' };
        case 429: {
          const retryAfter = Number(data?.parameters?.retry_after);
          return { error: 'Telegram is rate limiting messages.', retryAfter: retryAfter > 0 ? retryAfter : 30 };
        }
        default:
          return { error: 'Telegram could not accept the message.' };
      }
    } catch {
      return { error: 'The server could not reach Telegram.' };
    }
  }

  function send(text) {
    const delivery = deliveryQueue.then(async () => {
      const wait = nextDeliveryAt - Date.now();
      if (wait > 0) await delay(wait);
      nextDeliveryAt = Date.now() + 1100;
      const result = await requestMessage(text);
      if (result.retryAfter) nextDeliveryAt = Math.max(nextDeliveryAt, Date.now() + result.retryAfter * 1000);
      return result;
    });
    deliveryQueue = delivery.catch(() => {});
    return delivery;
  }

  async function middleware(request, response, next) {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname !== '/api/notifications/telegram') return next();
    const cooldown = () => Math.max(0, Math.ceil((nextTestAt - Date.now()) / 1000));
    if (request.method === 'GET') return json(response, 200, { configured, retryAfter: cooldown() });
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST');
      return json(response, 405, { error: 'Method not allowed.' });
    }
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json(response, 415, { error: 'Use application/json.' });
    }
    if (!configured) return json(response, 503, { error: 'Telegram is not configured.' });
    const retryAfter = cooldown();
    if (retryAfter) return json(response, 429, { error: 'Wait before sending another test.', retryAfter });
    nextTestAt = Date.now() + testCooldown;
    request.resume();
    const result = await send('Market Monitor test notification. Telegram is connected.');
    if (result.retryAfter) nextTestAt = Math.max(nextTestAt, Date.now() + result.retryAfter * 1000);
    return json(response, result.error ? 502 : 200, { ...result, retryAfter: cooldown() });
  }

  const notifySignal = createSignalNotifier({ send, dataDir: env.ZONES_DATA_DIR?.trim() || '.data' });
  return {
    configured,
    send,
    middleware,
    notifySignal: (signal) => configured ? notifySignal(signal) : Promise.resolve({ status: 'unconfigured' }),
  };
}
