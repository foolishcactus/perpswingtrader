import React, { useEffect, useRef, useState } from 'react';
import { candleMinutes, rangeDays } from './markets';
import { chartCandles } from './candles';
import { PriceChart } from './PriceChart';

const historyRequests = new Map();

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Request failed');
  return data;
}

function getHistory(url) {
  if (!historyRequests.has(url)) {
    historyRequests.set(url, requestJson(url)
      .then((data) => {
        if (data.error) historyRequests.delete(url);
        return data;
      })
      .catch((error) => {
        historyRequests.delete(url);
        throw error;
      }));
  }
  return historyRequests.get(url);
}

export function ChartView({ market, range, live, style, setStyle, format }) {
  const [historyResult, setHistoryResult] = useState(null);
  const [zones, setZones] = useState(null);
  const [zoneError, setZoneError] = useState('');
  const [addingZone, setAddingZone] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const zoneForm = useRef(null);
  const chartBody = useRef(null);
  const historyUrl = `/api/history?market=${market.id}&range=${range}`;
  const zoneUrl = `/api/zones?market=${market.id}`;
  const currentHistory = historyResult?.url === historyUrl ? historyResult : null;
  const history = currentHistory?.data;
  const historyError = currentHistory?.error ?? '';
  const minutes = candleMinutes[market.group][range];
  const points = chartCandles(history, live?.[minutes] ?? [], minutes, rangeDays[range]);
  const validZone = Number.isFinite(Number(low)) && Number.isFinite(Number(high)) && Number(low) > 0 && Number(high) > Number(low);
  const enterPrices = drawing || !points.length;

  useEffect(() => {
    let active = true;
    getHistory(historyUrl)
      .then((data) => {
        if (active) setHistoryResult({ url: historyUrl, data, error: data.error });
      })
      .catch((error) => { if (active) setHistoryResult({ url: historyUrl, error: error.message }); });
    return () => { active = false; };
  }, [historyUrl]);

  useEffect(() => {
    const controller = new AbortController();
    requestJson(zoneUrl, { signal: controller.signal })
      .then(({ zones }) => setZones(zones))
      .catch((error) => { if (!controller.signal.aborted) setZoneError(error.message); });
    return () => controller.abort();
  }, [zoneUrl]);

  function closeZoneForm() {
    setAddingZone(false);
    setDrawing(false);
    setLow('');
    setHigh('');
    setZoneError('');
  }

  function pickZone(lower, upper) {
    setLow(String(lower));
    setHigh(String(upper));
    setDrawing(false);
    zoneForm.current?.scrollIntoView({ block: 'nearest' });
  }

  async function updateZones(url, options) {
    setSaving(true);
    setZoneError('');
    try {
      const updated = await requestJson(url, options);
      setZones(updated.zones);
      if (options.method === 'POST') closeZoneForm();
    } catch (error) {
      setZoneError(error.message);
    } finally {
      setSaving(false);
    }
  }

  function saveZone(event) {
    event.preventDefault();
    if (saving || !validZone) return;
    setDrawing(false);
    updateZones(zoneUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ low: Number(low), high: Number(high) }),
    });
  }

  return (
    <>
      <div className="chart-tools">
        <div className="controls view-controls" role="group" aria-label="Chart style">
          {['Candles', 'Line'].map((item) => (
            <button key={item} aria-pressed={style === item} onClick={() => setStyle(item)}>{item}</button>
          ))}
          <span>{minutes === 1440 ? '1d' : minutes === 120 ? '2h' : `${minutes}m`}</span>
        </div>
        <div className="zone-actions">
          {addingZone && (
            <button type="button" className="zone-button" disabled={saving}
              onClick={() => {
                const target = enterPrices ? zoneForm.current : chartBody.current;
                setDrawing(!enterPrices);
                target?.scrollIntoView({ block: 'nearest' });
              }}>{enterPrices ? 'Enter prices' : 'Pick on chart'}</button>
          )}
          <button className={addingZone ? 'zone-button' : 'zone-button primary-zone-button'} aria-expanded={addingZone} disabled={!zones || saving}
            onClick={() => {
              if (addingZone) closeZoneForm();
              else {
                setAddingZone(true);
                setDrawing(points.length > 0);
              }
            }}>{addingZone ? 'Cancel zone' : '+ Add zone'}</button>
        </div>
      </div>
      <div className="chart-body" ref={chartBody}>
        {points.length ? (
          <PriceChart key={range} points={points} name={market.name} format={format} range={range} daily={minutes === 1440}
            style={style} zones={zones ?? []} drawing={drawing && !saving} digits={market.digits}
            draft={addingZone && validZone ? { low: Number(low), high: Number(high) } : null}
            onDrawZone={pickZone} onCancel={() => setDrawing(false)} />
        ) : <div className="chart-empty" role="status">{historyError || 'Loading price history…'}</div>}
      </div>
      <div className="chart-zones" aria-label="Price zones">
        {historyError && points.length > 0 && <p role="status">{history?.points.length ? 'Using cached history.' : 'Only live candles are available.'} {historyError}</p>}
        {addingZone && (
          <form ref={zoneForm} className="zone-form" aria-label="Add price zone" onSubmit={saveZone}>
            <label>Lower price<input type="number" inputMode="decimal" step="any" required disabled={saving}
              value={low} onChange={(event) => { setDrawing(false); setLow(event.target.value); }} /></label>
            <label>Upper price<input type="number" inputMode="decimal" step="any" required disabled={saving}
              value={high} onChange={(event) => { setDrawing(false); setHigh(event.target.value); }} /></label>
            <button className="zone-button primary-zone-button save-zone" disabled={saving || !validZone}>Save zone</button>
            {low !== '' && high !== '' && !validZone && <p role="status">Enter positive prices with the upper price above the lower price.</p>}
          </form>
        )}
        {saving && <p role="status">Saving zones…</p>}
        {zoneError && <p className="loss" role="alert">{zoneError}</p>}
        {zones?.length > 0 && (
          <ul className="zone-list" aria-label="Saved zones">
            {zones.map(({ id, low, high }) => (
              <li key={id}>
                <span>${format(low)} – ${format(high)}</span>
                <button className="zone-button" disabled={saving} aria-label={`Delete zone ${format(low)} to ${format(high)}`}
                  onClick={() => updateZones(`${zoneUrl}&id=${id}`, { method: 'DELETE' })}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
