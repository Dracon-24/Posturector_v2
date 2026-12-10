import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { preserveExtrema } from '../../ui/sessionAnalytics';
import type { HistoryDatum } from '../../ui/historyGrouping';

export interface Point { x: number; y: number; breakBefore?: boolean; }
export interface Series { label: string; color: string; points: Point[]; scatter?: boolean; dashed?: boolean; reference?: boolean; }
export const chartColor = { pitch: '#83e9ce', roll: '#97b9ff', effective: '#ffc68e', base: '#b2bdce', state: '#c8b4ff' };

const trim = (value: number, digits: number) => Number(value.toFixed(digits));
export const chartMinutes = (seconds: number) => `${trim(seconds / 60, 5)} min`;

const plotTop = 26, plotBottom = 170, plotHeight = 212;
type TraceProps = { title: string; unit: string; series: Series[] };

function buildPlot(series: Series[], width: number) {
  let min = 0, max = 0, end = 0;
  for (const { points } of series) for (const point of points) {
    min = Math.min(min, point.y);
    max = Math.max(max, point.y);
    end = Math.max(end, point.x);
  }
  const step = (max - min || 1) / 4;
  const scale = 10 ** Math.floor(Math.log10(step));
  const increment = Math.ceil(step / scale) * scale;
  min = Math.floor(min / increment) * increment;
  max = Math.ceil(max / increment) * increment || increment;
  const ticks = Array.from({ length: Math.round((max - min) / increment) + 1 }, (_, i) => min + i * increment);
  const left = Math.max(36, ...ticks.map(value => String(Number(value.toPrecision(3))).length * 7 + 10));
  const right = width - 10;
  const x = (value: number) => left + (right - left) * value / (end || 1);
  const y = (value: number) => plotBottom - (plotBottom - plotTop) * (value - min) / (max - min);
  const position = (point: Point) => `${x(point.x).toFixed(2)} ${y(point.y).toFixed(2)}`;
  const lines = series.map(line => {
    if (line.scatter) return { ...line, path: '', dots: line.points };
    const segments: Point[][] = [];
    let segment: Point[] = [];
    for (const point of line.points) {
      if (point.breakBefore && segment.length) {
        segments.push(segment);
        segment = [];
      }
      segment.push(point);
    }
    if (segment.length) segments.push(segment);
    const dots: Point[] = [];
    const path = segments.map(segment => {
      if (segment.length === 1) {
        dots.push(segment[0]);
        return '';
      }
      const selected = preserveExtrema(segment, Math.max(4, Math.floor(900 * segment.length / line.points.length)));
      return selected.map((point, i) => `${i ? 'L' : 'M'} ${position(point)}`).join(' ');
    }).join(' ');
    return { ...line, path, dots };
  });
  return { x, y, left, right, end, ticks, lines };
}

// Report traces are ordered by recording time. Inspect the full series even when its drawn path is downsampled.
function firstAtOrAfter(points: Point[], time: number) {
  let low = 0, high = points.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle].x < time) low = middle + 1;
    else high = middle;
  }
  return low;
}

function pointAt(line: Series, time: number, tolerance: number) {
  const { points, scatter, reference } = line;
  if (!points.length) return undefined;
  const index = firstAtOrAfter(points, time);
  const previous = points[index - 1], next = points[index];
  if (next?.x === time) return next;
  if (reference) return previous && next ? { x: time, y: previous.y } : undefined;
  if (!scatter && previous && next && !next.breakBefore) {
    return time - previous.x <= next.x - time ? previous : next;
  }
  // Keep isolated measurements inspectable near their marker without extending them through a gap.
  const point = previous && (!next || time - previous.x <= next.x - time) ? previous : next;
  const radius = scatter ? tolerance : Math.min(tolerance, .05);
  return point && Math.abs(point.x - time) <= radius ? point : undefined;
}

function TracePlot({ title, unit, series }: TraceProps) {
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(604);
  const [cursor, setCursor] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    const resize = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { x, y, left, right, end, ticks, lines } = useMemo(() => buildPlot(series, width), [series, width]);
  const primary = lines.reduce((longest, line) => !line.reference && line.points.length > longest.length ? line.points : longest, lines[0].points);
  const active = cursor === null ? null : Math.min(cursor, end);
  const tolerance = end / (right - left) * 12;
  const measured = active === null ? [] : lines.flatMap(line => {
    const point = line.reference ? undefined : pointAt(line, active, tolerance);
    return point ? [{ line, point }] : [];
  });
  const recorded = measured[0];
  const markerTime = recorded?.point.x ?? active;
  const selected = markerTime === null ? [] : measured.concat(lines.flatMap(line => {
    const point = line.reference ? pointAt(line, markerTime, tolerance) : undefined;
    return point ? [{ line, point }] : [];
  }));
  const markerX = x(markerTime ?? 0);
  const parts = end === 0 ? [0] : width < 350 ? [0, .5, 1] : [0, .25, .5, .75, 1];
  const timeTickDigits = end >= 60 ? 2 : 4;
  const formatValue = (value: number) => {
    if (unit === 'Degrees') return `${trim(value, 5)}°`;
    if (unit === 'Minutes') return `${trim(value, 5)} min`;
    return String(trim(value, 5));
  };
  const readout = selected.map(({ line, point }) => `${line.label}: ${chartMinutes(point.x)}, ${formatValue(point.y)}`).join('. ');

  function inspect(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const px = (event.clientX - bounds.left) * width / bounds.width;
    const py = (event.clientY - bounds.top) * plotHeight / bounds.height;
    if (px < left || px > right || py < plotTop || py > plotBottom) {
      if (event.pointerType !== 'touch') setCursor(null);
      return;
    }
    setCursor((px - left) / (right - left) * end);
  }

  function keyDown(event: KeyboardEvent<SVGSVGElement>) {
    const { key } = event;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(key)) return;
    event.preventDefault();
    if (key === 'Escape') setCursor(null);
    else if (key === 'Home') setCursor(primary[0].x);
    else if (key === 'End') setCursor(primary[primary.length - 1].x);
    else {
      const forward = key === 'ArrowRight' || key === 'ArrowUp';
      const time = recorded?.point.x ?? active;
      if (time === null) {
        setCursor(primary[0].x);
        return;
      }
      const jump = primary.length > 100 ? end / 100 : 0;
      const target = time + (forward ? jump : -jump);
      const next = firstAtOrAfter(primary, target);
      const index = forward ? next + Number(primary[next]?.x === time) : next - 1;
      setCursor(primary[Math.max(0, Math.min(primary.length - 1, index))].x);
    }
  }

  return <div className="trace-plot">
    <svg ref={svg} viewBox={`0 0 ${width} ${plotHeight}`} role="slider" tabIndex={0}
      aria-label={`${title} timeline, ${unit} by elapsed minutes`}
      aria-description="Hover or tap the plot, or use arrow keys, Home and End to inspect values."
      aria-valuemin={0} aria-valuemax={end / 60} aria-valuenow={(markerTime ?? 0) / 60}
      aria-valuetext={readout || (active === null ? 'Choose a time to inspect' : `${chartMinutes(active)}. No recorded values here.`)}
      onPointerMove={inspect} onPointerDown={inspect} onPointerCancel={() => setCursor(null)}
      onPointerLeave={event => { if (event.pointerType !== 'touch') setCursor(null); }}
      onBlur={() => setCursor(null)} onKeyDown={keyDown}>
      <g aria-hidden="true">
        <text x={left} y={13}>{unit}</text>
        {ticks.map(value => <g key={value}>
          <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke={Math.abs(value) < 1e-8 ? '#597185' : '#314152'} />
          <text x={left - 7} y={y(value) + 4} textAnchor="end">{Number(value.toPrecision(3))}</text>
        </g>)}
        {parts.map(part => <g key={part}>
          <line className="trace-gridline" x1={x(part * end)} x2={x(part * end)} y1={plotTop} y2={plotBottom} />
          <text x={x(part * end)} y={188} textAnchor={part === 0 ? 'start' : part === 1 ? 'end' : 'middle'}>{trim(part * end / 60, timeTickDigits)}</text>
        </g>)}
        <text x={(left + right) / 2} y={208} textAnchor="middle">Elapsed time (min)</text>
        {lines.map(({ color, label, dashed, path, dots }) => <g key={label}>
          {path && <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
            strokeDasharray={dashed ? '3 5' : undefined} />}
          {dots.map((point, i) => <circle key={i} cx={x(point.x)} cy={y(point.y)} r={3.5} fill={color} />)}
        </g>)}
        {active !== null && <g className="trace-focus">
          <line x1={markerX} x2={markerX} y1={plotTop} y2={plotBottom} />
          {selected.map(({ line, point }) => <circle key={line.label} cx={x(point.x)} cy={y(point.y)} r={5} fill={line.color} />)}
        </g>}
      </g>
    </svg>
    {active !== null && <div className="trace-tooltip" aria-hidden="true" data-side={markerX > width / 2 ? 'left' : 'right'}
      style={{ '--trace-cursor': `${markerX / width * 100}%` } as CSSProperties}>
      <strong>{chartMinutes(markerTime ?? active)}</strong>
      {selected.length ? <dl>{selected.map(({ line, point }) => <div key={line.label}>
        <dt><i style={{ background: line.color }} />{line.label}</dt>
        <dd>{formatValue(point.y)}{point.x !== markerTime && <small>{chartMinutes(point.x)}</small>}</dd>
      </div>)}</dl> : <span>No recorded values here</span>}
    </div>}
  </div>;
}

export function TraceChart({ title, unit, series, note }: TraceProps & { note?: string }) {
  if (series.every(line => !line.points.length)) return <figure className="report-card"><figcaption>{title}</figcaption><p className="report-note">No recorded values.</p></figure>;
  return <figure className="report-card report-chart"><figcaption>{title}</figcaption>
    <TracePlot title={title} unit={unit} series={series} />
    <ul className="chart-key">{series.map(line => <li key={line.label}><i aria-hidden="true" style={{ background: line.color }} />{line.label}</li>)}</ul>
    {note && <p className="report-note">{note}</p>}
  </figure>;
}

export function Bars({ title, rows, format }: { title: string; rows: Array<{ label: string; value: number | null }>; format: (value: number) => string }) {
  const max = Math.max(0, ...rows.map(row => row.value ?? 0));
  return <figure className="report-card report-bars"><figcaption>{title}</figcaption>
    <dl>{rows.map(({ label, value }) => <div key={label} title={`${label} · ${value === null ? 'No recorded value' : format(value)}`}><dt>{label}</dt>
      <dd><span className="bar-track" aria-hidden="true"><i style={{ width: `${max ? (value ?? 0) * 100 / max : 0}%` }} /></span>
        <span>{value === null ? '—' : format(value)}</span></dd></div>)}</dl>
  </figure>;
}

const historyColors = [chartColor.pitch, chartColor.effective];

export function HistoryChart({ title, points, format, series, stacked = false, scale }: {
  title: string; points: HistoryDatum[]; format: (value: number) => string;
  series?: readonly [string, string]; stacked?: boolean; scale?: number;
}) {
  const hasData = points.some(point => point.values.some(value => value !== null));
  const maximum = scale ?? Math.max(0, ...points.map(point => stacked
    ? point.values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : Math.max(...point.values.map(value => value ?? 0))));
  const rowLabel = ({ label, detail, values }: HistoryDatum) => [detail?.split(' · ')[0] ?? label,
    ...(series ?? ['']).map((name, index) => `${name ? `${name}: ` : ''}${values[index] == null ? 'No recorded value' : format(values[index])}`)].join(' · ');
  return <figure className="report-card history-chart">
    <figcaption>{title}</figcaption>
    {series && <ul className="chart-key">{series.map((name, index) => <li key={name}><i aria-hidden="true" style={{ background: historyColors[index] }} />{name}</li>)}</ul>}
    {hasData ? <dl className="history-plot" tabIndex={points.length > 7 ? 0 : undefined}>
      {points.map(point => <div key={point.key} title={rowLabel(point)}>
        <dt>{point.label}</dt>
        <dd>
          <div className="history-bars" data-stacked={stacked} aria-hidden="true">
            {point.values.map((value, index) => <span key={index} style={{ '--bar-width': `${maximum ? (value ?? 0) / maximum * 100 : 0}%`,
              '--bar-color': historyColors[index] } as CSSProperties} />)}
          </div>
          <span className="history-bar-values">{(series ?? ['']).map((name, index) => <span key={name}>
            {name && <span className="sr-only">{name} </span>}{point.values[index] == null ? '—' : format(point.values[index])}
          </span>)}</span>
        </dd>
      </div>)}
    </dl> : <p className="report-note">No recorded values.</p>}
  </figure>;
}
