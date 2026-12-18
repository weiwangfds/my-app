import { readFile } from "fs/promises";
import { signal } from "nsh";
import * as native from "nsh-o11y/native";
import { createTimeSeries, setNativeBackend, type WritableSeriesStore } from "nsh-o11y";

// Keep the samples in Rust (nsh-o11y's optional native backend).
setNativeBackend(native);

export const MIN_CHANNELS = 1;
export const MAX_CHANNELS = 7;
export const DEFAULT_CHANNELS = 4;

const CHANNEL_COLORS = ["#fbbf24", "#22d3ee", "#a78bfa", "#34d399", "#f472b6", "#fb7185", "#60a5fa"];

export interface ChannelDef {
  label: string;
  name: string;
  color: string;
}

export const CHANNELS: ChannelDef[] = CHANNEL_COLORS.map((color, i) => ({
  label: `CH${i}`,
  name: `信号 ${i}`,
  color,
}));

export interface ChannelRange {
  min: number;
  max: number;
}

export interface DatasetMeta {
  path: string;
  rows: number;
  channels: number;
  span: number; // microseconds
  step: number; // microseconds
  invalid: number;
  ranges: ChannelRange[];
}

export const meta = signal<DatasetMeta | null>(null);
export const loadError = signal<string | null>(null);

export const store: WritableSeriesStore = createTimeSeries({ series: MAX_CHANNELS });

function parseField(text: string, start: number, end: number): number {
  let i = start;
  while (i < end) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13) i++;
    else break;
  }
  let j = end;
  while (j > i) {
    const c = text.charCodeAt(j - 1);
    if (c === 32 || c === 9 || c === 13) j--;
    else break;
  }
  if (i >= j) return NaN;

  let negative = false;
  let c = text.charCodeAt(i);
  if (c === 43 || c === 45) {
    negative = c === 45;
    i++;
  }

  let mantissa = 0;
  let digits = 0;
  while (i < j) {
    c = text.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      mantissa = mantissa * 10 + (c - 48);
      digits++;
      i++;
    } else break;
  }
  if (i < j && text.charCodeAt(i) === 46) {
    i++;
    let scale = 0.1;
    while (i < j) {
      c = text.charCodeAt(i);
      if (c >= 48 && c <= 57) {
        mantissa += (c - 48) * scale;
        scale *= 0.1;
        digits++;
        i++;
      } else break;
    }
  }
  if (digits === 0) return NaN;

  let exponent = 0;
  if (i < j) {
    c = text.charCodeAt(i);
    if (c === 69 || c === 101) {
      i++;
      let expNegative = false;
      if (i < j && (text.charCodeAt(i) === 43 || text.charCodeAt(i) === 45)) {
        expNegative = text.charCodeAt(i) === 45;
        i++;
      }
      let e = 0;
      let expDigits = 0;
      while (i < j) {
        c = text.charCodeAt(i);
        if (c >= 48 && c <= 57) {
          e = e * 10 + (c - 48);
          expDigits++;
          i++;
        } else break;
      }
      if (expDigits === 0) return NaN;
      exponent = expNegative ? -e : e;
    }
  }
  // Trailing junk, such as the malformed "5.7SS5054E-01" cell in act.csv, is a gap.
  if (i !== j) return NaN;
  const value = mantissa * Math.pow(10, exponent);
  return negative ? -value : value;
}

function parseCsv(text: string) {
  let rows = 0;
  let pos = 0;
  const n = text.length;
  while (pos < n) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = n;
    if (eol > pos) rows++;
    pos = eol + 1;
  }

  const xs = new Float64Array(rows);
  const ys = CHANNELS.map(() => new Float64Array(rows).fill(NaN));
  const ranges: ChannelRange[] = CHANNELS.map(() => ({ min: Infinity, max: -Infinity }));
  let row = 0;
  let t0 = NaN;
  let invalid = 0;
  let span = 0;

  pos = 0;
  while (pos < n) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = n;
    if (eol > pos) {
      let column = 0;
      let fieldStart = pos;
      let t = NaN;
      for (let p = pos; p <= eol; p++) {
        if (p === eol || text.charCodeAt(p) === 44) {
          if (column === 0) {
            t = parseField(text, fieldStart, p);
          } else if (column <= MAX_CHANNELS) {
            const v = parseField(text, fieldStart, p);
            if (v !== v) {
              invalid++;
            } else {
              const c = column - 1;
              ys[c][row] = v;
              const range = ranges[c];
              if (v < range.min) range.min = v;
              if (v > range.max) range.max = v;
            }
          }
          column++;
          fieldStart = p + 1;
        }
      }
      if (t === t) {
        if (row === 0) t0 = t;
        xs[row] = (t - t0) * 1e6; // relative microseconds
        span = xs[row];
      } else {
        xs[row] = NaN;
      }
      row++;
    }
    pos = eol + 1;
  }

  const step = rows > 1 && xs[1] === xs[1] && xs[0] === xs[0] ? xs[1] - xs[0] : 0;
  return { xs, ys, ranges, rows, step, span, invalid };
}

export function minViewSpan(fullSpan: number): number {
  return Math.max(fullSpan / 20000, 0.0005);
}

export function clampView(a: number, b: number, fullSpan: number): [number, number] {
  const minSpan = minViewSpan(fullSpan);
  let width = Math.max(minSpan, Math.min(fullSpan, b - a));
  let x0 = a;
  if (x0 < 0) x0 = 0;
  if (x0 + width > fullSpan) x0 = fullSpan - width;
  return [x0, x0 + width];
}

export function zoomRange(range: [number, number], fullSpan: number, factor: number, pivotFraction: number): [number, number] {
  const x0 = range[0];
  const x1 = range[1];
  const oldSpan = x1 - x0;
  const pivot = x0 + oldSpan * Math.min(1, Math.max(0, pivotFraction));
  const newSpan = Math.max(minViewSpan(fullSpan), Math.min(fullSpan, oldSpan / factor));
  const n0 = pivot - (pivot - x0) * (newSpan / oldSpan);
  return clampView(n0, n0 + newSpan, fullSpan);
}

export interface TimeTick {
  value: number;
  label: string;
}

export interface TimeAxis {
  unit: string;
  ticks: TimeTick[];
}

function timeUnitForSpan(spanUs: number): { name: string; perUs: number } {
  if (spanUs >= 1000) return { name: "ms", perUs: 0.001 };
  if (spanUs >= 1) return { name: "µs", perUs: 1 };
  if (spanUs >= 0.001) return { name: "ns", perUs: 1000 };
  return { name: "ps", perUs: 1e6 };
}

export function formatTimeValue(us: number, spanUs: number): string {
  const unit = timeUnitForSpan(spanUs);
  return `${(us * unit.perUs).toFixed(2)} ${unit.name}`;
}

export function timeAxis(x0: number, x1: number, width: number): TimeAxis {
  const span = x1 - x0;
  if (!(span > 0) || !(width > 0)) return { unit: "µs", ticks: [] };
  const unit = timeUnitForSpan(span);
  const d0 = x0 * unit.perUs;
  const d1 = x1 * unit.perUs;
  const dspan = span * unit.perUs;
  const target = Math.max(3, Math.floor(width / 110));
  const raw = dspan / target;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const fraction = raw / power;
  const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
  let decimals = 0;
  let scaled = step;
  while (scaled < 1 && decimals < 5) {
    scaled *= 10;
    decimals++;
  }
  const ticks: TimeTick[] = [];
  const start = Math.ceil(d0 / step - 1e-9) * step;
  for (let i = 0; i < 200; i++) {
    const displayValue = start + i * step;
    if (displayValue > d1 + step * 1e-6) break;
    const shown = Math.abs(displayValue) < step * 1e-9 ? 0 : displayValue;
    ticks.push({ value: shown / unit.perUs, label: `${shown.toFixed(decimals)} ${unit.name}` });
  }
  return { unit: unit.name, ticks };
}

export interface CursorLine {
  id: number;
  label: string; // X1, X2 … / Y1, Y2 …
  mode: "x" | "y";
  time: number; // X line position (µs)
  channel: number; // Y line lane channel (-1: merged global scale)
  value: number; // Y line voltage
}

export interface MeasureState {
  lines: CursorLine[];
  nextId: number;
  arrowX: number; // fraction: vertical arrow x for Y intervals
  arrowY: number; // fraction: horizontal arrow y for X intervals
}

export function emptyMeasureState(): MeasureState {
  return { lines: [], nextId: 1, arrowX: 0.5, arrowY: 0.5 };
}

let rawData: { xs: Float64Array; ys: Float64Array[] } | null = null;

export function sampleChannel(channel: number, time: number): number {
  const data = rawData;
  if (!data || channel < 0 || channel >= data.ys.length) return NaN;
  const xs = data.xs;
  const ys = data.ys[channel];
  const len = xs.length;
  if (!len) return NaN;
  if (time <= xs[0]) return ys[0];
  if (time >= xs[len - 1]) return ys[len - 1];
  let lo = 0;
  let hi = len - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid] <= time) lo = mid;
    else hi = mid;
  }
  const xa = xs[lo];
  const xb = xs[hi];
  const ya = ys[lo];
  const yb = ys[hi];
  if (ya !== ya || yb !== yb || !(xb > xa)) return NaN;
  return ya + (yb - ya) * ((time - xa) / (xb - xa));
}

let loadSeq = 0;

export function ensureLoaded(path: string): Promise<void> {
  const seq = ++loadSeq;
  rawData = null;
  store.clear();
  meta.set(null);
  loadError.set(null);
  return (async () => {
    try {
      const text = await readFile(path, "utf8");
      if (seq !== loadSeq) return;
      const parsed = parseCsv(text);
      rawData = { xs: parsed.xs, ys: parsed.ys };
      store.setData(parsed.xs, parsed.ys);
      meta.set({
        path,
        rows: parsed.rows,
        channels: MAX_CHANNELS,
        span: parsed.span,
        step: parsed.step,
        invalid: parsed.invalid,
        ranges: parsed.ranges,
      });
    } catch (error) {
      if (seq !== loadSeq) return;
      loadError.set(error instanceof Error ? error.message : String(error));
    }
  })();
}
