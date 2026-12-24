import React, { useEffect, useState } from 'react';

const endpoint = '/api/notifications/telegram';

export function TelegramPanel() {
  const [configured, setConfigured] = useState(null);
  const [sending, setSending] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then((data) => {
        setConfigured(data.configured);
        setRetryAfter(data.retryAfter);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('Telegram settings are unavailable.');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!retryAfter) return;
    const timer = window.setTimeout(() => setRetryAfter(0), retryAfter * 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfter]);

  async function sendTest() {
    setSending(true);
    setStatus('');
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const data = await response.json();
      setRetryAfter(data.retryAfter ?? 0);
      setStatus(response.ok ? 'Test notification sent.' : data.error ?? 'The test notification failed.');
    } catch {
      setStatus('The test notification failed.');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel telegram-panel" aria-labelledby="telegram-title">
      <div>
        <h2 id="telegram-title">Telegram notifications</h2>
        <p role="status">{status || (
          configured === null ? 'Checking setup…' :
            configured ? 'Telegram bot configured.' : 'Set the bot token and chat ID on the server.'
        )}</p>
      </div>
      <button className="zone-button" disabled={!configured || sending || retryAfter > 0} onClick={sendTest}>
        {sending ? 'Sending…' : 'Send test notification'}
      </button>
    </section>
  );
}
