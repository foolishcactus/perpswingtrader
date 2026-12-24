import React, { useEffect, useState } from 'react';

const endpoint = '/api/notifications/telegram';
const outcomes = {
  sent: 'Accepted by Telegram',
  failed: 'Telegram request failed',
  filtered: 'Filtered by app',
  duplicate: 'Skipped as duplicate',
  pending: 'Outcome pending or unknown',
  error: 'App error',
  invalid: 'Invalid signal',
  unconfigured: 'Telegram not configured',
};
const closeTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function SignalHistory() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const response = await fetch('/api/notifications/signals', { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        setEntries(data.entries);
        setUnavailable(false);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 15_000);
      }
    }
    refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open]);

  return (
    <details className="signal-history" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary id="signal-history-title">Past signals</summary>
      <p>Recent 5-minute setups that passed the price checks.</p>
      {unavailable && <p role="status">Could not refresh alert history.</p>}
      {entries === null && !unavailable && <p role="status">Loading alert history…</p>}
      {entries?.length === 0 && <p>No signal outcomes recorded yet.</p>}
      {entries?.length > 0 && (
        <div className="signal-history-scroll" role="region" aria-labelledby="signal-history-title" tabIndex={0}>
          <table className="tick-table signal-history-table">
            <thead>
              <tr><th>Candle close</th><th>Market</th><th>Side</th><th>Price</th><th>Outcome</th></tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td><time dateTime={new Date(entry.closedAt).toISOString()}>{closeTime.format(entry.closedAt)}</time></td>
                  <td>{entry.market}</td>
                  <td>{entry.direction}</td>
                  <td>{entry.close.toFixed(entry.digits)}</td>
                  <td>
                    <span className={entry.status === 'sent' ? 'gain' : entry.status === 'failed' || entry.status === 'error' ? 'loss' : 'muted'}>
                      {outcomes[entry.status]}
                    </span>
                    {entry.detail && <small>{entry.detail}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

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
      <SignalHistory />
    </section>
  );
}
