import React, { useEffect, useRef, useState } from 'react';

const plotLeft = 12;
const plotRight = 76;
const minimumBars = 5;
const zoomStep = 1.5;
const chartTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const axisDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const axisTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const sessionAxisDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const sessionDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function PriceChart({ points: series, name, format, range, daily, style, zones, drawing, draft, digits, onDrawZone, onCancel }) {
  const canvas = useRef(null);
  const bounds = useRef(null);
  const drag = useRef(null);
  const lastWheelZoom = useRef(-Infinity);
  const [active, setActive] = useState(null);
  const [preview, setPreview] = useState(null);
  const [boundary, setBoundary] = useState(null);
  const [viewport, setViewport] = useState(null);
  const count = Math.min(viewport?.count ?? series.length, series.length);
  const endIndex = viewport?.endTime == null ? -1 : series.findIndex((bar) => bar.time > viewport.endTime);
  const end = endIndex === -1 ? series.length : Math.max(count, endIndex);
  const start = end - count;
  const points = viewport ? series.slice(start, end) : series;
  const canZoomIn = count > minimumBars;
  const isZoomed = count < series.length;
  const point = points[active];
  const candles = style === 'Candles';
  const selection = drawing ? preview ?? (boundary && { low: boundary.price, high: boundary.price }) : draft;

  useEffect(() => {
    if (!drawing) {
      setBoundary(null);
      if (drag.current?.scale) clearDrag();
    }
  }, [drawing]);

  function showWindow(first, size) {
    const last = Math.max(0, Math.min(series.length - size, first)) + size;
    setActive(null);
    setViewport(size === series.length ? null : {
      count: size,
      endTime: last === series.length ? null : series[last - 1].time,
    });
  }

  function zoom(factor, anchor = 1) {
    const size = Math.max(Math.min(minimumBars, series.length), Math.min(series.length, Math.round(count * factor)));
    if (size !== count) showWindow(start + Math.round((count - size) * anchor), size);
  }

  useEffect(() => {
    const element = canvas.current;
    function onWheel(event) {
      if (drawing || drag.current || !bounds.current || event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      const { top, bottom, right } = bounds.current;
      const rect = element.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < plotLeft || x > right || y < top || y > bottom) return;
      const zoomingIn = event.deltaY < 0;
      if (zoomingIn ? !canZoomIn : !isZoomed) return;
      event.preventDefault();
      if (event.timeStamp - lastWheelZoom.current < 75) return;
      lastWheelZoom.current = event.timeStamp;
      zoom(zoomingIn ? 1 / zoomStep : zoomStep, (x - plotLeft) / (right - plotLeft));
    }
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  });

  useEffect(() => {
    const element = canvas.current;
    const context = element.getContext('2d');
    if (!context) return;

    function draw() {
      const { width, height } = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (element.width !== pixelWidth) element.width = pixelWidth;
      if (element.height !== pixelHeight) element.height = pixelHeight;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const top = 18;
      const bottom = height - 32;
      const right = width - plotRight;
      if (right <= plotLeft || bottom <= top) return;
      const low = Math.min(...points.map((bar) => candles ? bar.low : bar.price));
      const high = Math.max(...points.map((bar) => candles ? bar.high : bar.price));
      const padding = (high - low || high * 0.02) * 0.12;
      const lockedScale = drag.current?.scale ?? boundary?.scale;
      const floor = lockedScale?.floor ?? Math.max(0, low - padding);
      const ceiling = lockedScale?.ceiling ?? high + padding;
      const spacing = (right - plotLeft) / points.length;
      const x = (index) => plotLeft + (index + 0.5) * spacing;
      const y = (price) => top + (ceiling - price) / (ceiling - floor) * (bottom - top);
      bounds.current = { top, bottom, right, floor, ceiling, spacing };

      context.font = '11px ui-monospace, monospace';
      context.textAlign = 'left';
      context.lineWidth = 1;
      context.fillStyle = '#a1a9ae';
      context.strokeStyle = '#2c3036';

      for (let tick = 0; tick <= 4; tick += 1) {
        const price = ceiling - (ceiling - floor) * tick / 4;
        const lineY = y(price);
        context.beginPath();
        context.moveTo(plotLeft, lineY);
        context.lineTo(right, lineY);
        context.stroke();
        context.fillText(format(price), right + 8, lineY + 4);
      }

      const dateFormatter = daily ? sessionAxisDate : range === '1D' ? axisTime : axisDate;
      const ticks = Math.min(points.length - 1, width < 300 ? 1 : width < 410 ? 2 : 4);
      for (let tick = 0; tick <= ticks; tick += 1) {
        const index = Math.round(tick / (ticks || 1) * (points.length - 1));
        context.textAlign = tick === 0 ? 'left' : tick === ticks ? 'right' : 'center';
        context.fillText(dateFormatter.format(points[index].time), x(index), bottom + 22);
      }

      context.save();
      context.beginPath();
      context.rect(plotLeft, top, right - plotLeft, bottom - top);
      context.clip();

      for (const zone of selection ? [...zones, selection] : zones) {
        const upper = y(zone.high);
        const bandHeight = Math.max(1, y(zone.low) - upper);
        context.fillStyle = 'rgba(123, 171, 247, 0.2)';
        context.strokeStyle = 'rgba(151, 191, 255, 0.65)';
        context.fillRect(plotLeft, upper, right - plotLeft, bandHeight);
        context.strokeRect(plotLeft, upper, right - plotLeft, bandHeight);
      }

      if (candles) {
        const bodyWidth = Math.min(12, Math.max(1, spacing * 0.66));
        points.forEach((bar, index) => {
          const center = x(index);
          const color = bar.price >= bar.open ? '#b9ef83' : '#ffa398';
          context.strokeStyle = color;
          context.fillStyle = color;
          context.beginPath();
          context.moveTo(center, y(bar.high));
          context.lineTo(center, y(bar.low));
          context.stroke();
          context.fillRect(center - bodyWidth / 2, y(Math.max(bar.open, bar.price)), bodyWidth,
            Math.max(1, Math.abs(y(bar.open) - y(bar.price))));
        });
      } else {
        const priceLine = new Path2D();
        priceLine.moveTo(x(0), y(points[0].price));
        points.slice(1).forEach(({ price }, index) => priceLine.lineTo(x(index + 1), y(price)));
        context.strokeStyle = '#b9ef83';
        context.lineWidth = 2;
        context.stroke(priceLine);
      }

      if (point) {
        const markerX = x(active);
        const markerY = y(point.price);
        context.beginPath();
        context.moveTo(markerX, top);
        context.lineTo(markerX, bottom);
        context.strokeStyle = '#687269';
        context.lineWidth = 1;
        context.stroke();
        context.beginPath();
        context.arc(markerX, markerY, 4, 0, 2 * Math.PI);
        context.fillStyle = '#b9ef83';
        context.fill();
      }
      context.restore();
    }

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [points, active, point, format, range, daily, candles, zones, selection, boundary]);

  function verticalPrice(event, scale) {
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
    const fraction = Math.max(0, Math.min(1, (y - scale.top) / (scale.bottom - scale.top)));
    return Number((scale.ceiling - fraction * (scale.ceiling - scale.floor)).toFixed(digits));
  }

  function startDrag(event) {
    const touch = event.pointerType === 'touch';
    if ((!drawing && !isZoomed && !touch) || !event.isPrimary || drag.current || event.button !== 0 || !bounds.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = bounds.current;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < plotLeft || x > scale.right || y < scale.top || y > scale.bottom) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (!drawing) {
      drag.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, start, spacing: scale.spacing, panning: !touch };
      if (!touch) setActive(null);
      return;
    }
    const price = boundary?.price ?? verticalPrice(event, scale);
    drag.current = { pointer: event.pointerId, startY: event.clientY, price, scale };
    setPreview({ low: price, high: price });
    setActive(null);
  }

  function zoneAt(event) {
    const { price, scale } = drag.current;
    const end = verticalPrice(event, scale);
    return { low: Math.min(price, end), high: Math.max(price, end) };
  }

  function clearDrag(event) {
    if (!drag.current || (event && drag.current.pointer !== event.pointerId)) return;
    const pointer = drag.current.pointer;
    drag.current = null;
    if (canvas.current.hasPointerCapture(pointer)) canvas.current.releasePointerCapture(pointer);
    setPreview(null);
  }

  function finishDrag(event) {
    if (drag.current?.pointer !== event.pointerId) return;
    const gesture = drag.current;
    if (!gesture.scale) {
      clearDrag(event);
      if (event.pointerType === 'touch' && !gesture.panning &&
          Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < 8) readPoint(event);
      return;
    }
    const { low, high } = zoneAt(event);
    const moved = Math.abs(event.clientY - gesture.startY) >= 4;
    clearDrag(event);
    if ((moved || boundary) && low > 0 && high > low) {
      setBoundary(null);
      onDrawZone(low, high);
    } else if (!boundary && low > 0) {
      setBoundary({ price: verticalPrice(event, gesture.scale), scale: gesture.scale });
    }
  }

  function choosePoint(event) {
    if (drag.current) {
      if (drag.current.pointer !== event.pointerId) return;
      if (drag.current.scale) {
        setPreview(zoneAt(event));
      } else {
        const pan = drag.current;
        const distance = pan.startX - event.clientX;
        if (!pan.panning && isZoomed && Math.abs(distance) >= 8 &&
            Math.abs(distance) > Math.abs(pan.startY - event.clientY)) pan.panning = true;
        if (!pan.panning) return;
        const shift = Math.round(distance / pan.spacing);
        const first = Math.max(0, Math.min(series.length - count, pan.start + shift));
        if (first !== start) showWindow(first, count);
      }
      return;
    }
    if (!drawing && event.pointerType !== 'touch') readPoint(event);
  }

  function readPoint(event) {
    if (!bounds.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - rect.left - plotLeft) / bounds.current.spacing);
    setActive(Math.max(0, Math.min(points.length - 1, index)));
  }

  function movePoint(event) {
    if (event.key === 'Escape' && drawing) {
      clearDrag();
      setBoundary(null);
      onCancel();
      return;
    }
    if (!drawing && isZoomed && (event.key === 'PageUp' || event.key === 'PageDown')) {
      event.preventDefault();
      const step = Math.max(1, Math.floor(count / 2));
      showWindow(start + (event.key === 'PageUp' ? -step : step), count);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    setActive((current) => Math.max(0, Math.min(points.length - 1, (current ?? points.length) + step)));
  }

  return (
    <div className="plot">
      <div className="plot-toolbar">
        <output className="plot-reading" aria-live="polite">
          {drawing ? (
            <>
              <span>{boundary ? 'Tap the other boundary' : 'Tap two prices or drag'}</span>
              {selection && <span>{selection.low === selection.high ? `$${format(selection.low)}` :
                `$${format(selection.low)} – $${format(selection.high)}`}</span>}
            </>
          ) : point ? (
            <>
              <span>{(daily ? sessionDate : chartTime).format(point.time)}</span>{' '}
              <span>{candles ? `O ${format(point.open)} · H ${format(point.high)} · L ${format(point.low)} · C ${format(point.price)}`
                : `$${format(point.price)}`}</span>
            </>
          ) : (
            <>
              <span className="desktop-chart-hint">{candles ? 'OHLC' : 'Close'} · USD</span>
              <span className="mobile-chart-hint">{isZoomed ? 'Swipe to pan · Tap for prices' : 'Tap chart for prices'}</span>
            </>
          )}
        </output>
        <div className="chart-zoom" role="group" aria-label="Chart zoom">
          <button type="button" className="zone-button" aria-label="Zoom out" disabled={drawing || !isZoomed}
            onClick={() => zoom(zoomStep)}>−</button>
          <button type="button" className="zone-button" aria-label="Zoom in" disabled={drawing || !canZoomIn}
            onClick={() => zoom(1 / zoomStep)}>+</button>
          <button type="button" className="zone-button" aria-label="Reset zoom" disabled={drawing || !isZoomed}
            onClick={() => showWindow(0, series.length)}>Reset</button>
        </div>
      </div>
      <canvas ref={canvas} tabIndex={0} className={drawing ? 'drawing' : isZoomed ? 'pannable' : undefined}
        aria-label={`${name} price chart. Use arrow keys to read data points.`}
        onPointerDown={startDrag} onPointerMove={choosePoint} onPointerUp={finishDrag}
        onPointerCancel={clearDrag} onLostPointerCapture={clearDrag}
        onPointerLeave={(event) => { if (event.pointerType !== 'touch') setActive(null); }}
        onBlur={() => setActive(null)} onKeyDown={movePoint} />
    </div>
  );
}
