import { Canvas, computed, effect, Path2D, pixelRatio, Scroll, signal, Text, View, type Accessor, type GestureResponderEvent, type Signal, type ViewRef, type WheelEvent } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { resolveTheme } from "nsh-o11y";
import {
  CHANNELS,
  clampView,
  emptyMeasureState,
  formatTimeValue,
  meta,
  sampleChannel,
  store,
  timeAxis,
  zoomRange,
  type CursorLine,
  type MeasureState,
} from "./scopeData";

const GUTTER = 132;
const Y_AXIS = 52;
const AXIS_HEIGHT = 28;
const HIT_PIXELS = 10;
const MIN_LANE_HEIGHT = 48;
const MIN_CHANNEL_ROW_HEIGHT = 26;
const LANE_REORDER_MS = 200;
const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 };

export interface ScopeChartProps {
  groups: Signal<number[][]>;
  heights: Signal<number[]>;
  visibleChannels: Accessor<boolean[]>;
  fitUnits: Signal<number>;
  channelNames: Accessor<string[]>;
  view: Signal<[number, number] | null>;
  measurement: Signal<MeasureState>;
  autoRange: Accessor<boolean>;
  boxZoom: Signal<boolean>;
}

type PlotGesture = "pan" | "box" | "xLine" | "yLine" | "xArrow" | "yArrow";
type PlotHit = { kind: "xLine" | "yLine"; lineId: number } | { kind: "xArrow" | "yArrow" };

interface LaneEntry {
  groupIndex: number;
  channels: number[];
  weight: number;
}

type PlotRange = { min: number; max: number; y0: number; y1: number };

interface HoverInfo {
  channel: number;
  time: number;
  value: number;
  fx: number;
  fy: number;
  pyFrac: number;
  x0: number;
  x1: number;
}

/** Offline oscilloscope: stacked lanes (or merged overlay), labels on the left, one shared time axis, wheel/pinch zoom, drag pan and per-channel hover readout. */
export function ScopeChart(props: ScopeChartProps) {
  const theme = computed(() => resolveTheme(undefined, "system-ui", 11));
  const cursorFrac = signal<{ fx: number; fy: number } | null>(null);
  const boxSelection = signal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  let plotWidth = 0;
  let plotHeight = 0;
  let drag:
    | { kind: "pan"; startX: number; range: [number, number] }
    | { kind: "box"; startX: number; startY: number }
    | { kind: "xLine" | "yLine"; lineId: number; startX: number; range: [number, number] }
    | { kind: "xArrow" | "yArrow"; startX: number; range: [number, number] }
    | null = null;
  const viewportH = signal(0);
  const draggingLane = signal<number | null>(null);
  const dropTarget = signal<number | null>(null);
  const draggingResize = signal<number | null>(null);
  const hoveredResize = signal<number | null>(null);
  const plotGesture = signal<PlotGesture | null>(null);
  const hoverHit = signal<PlotHit["kind"] | null>(null);
  const laneAnim = signal<{ progress: number; from: Record<string, { top: number; height: number }> } | null>(null);
  let laneAnimFrame: number | undefined;
  const displayRange = signal<[number, number] | null>(null);
  let viewAnimFrame: number | undefined;
  let viewAnimTarget: [number, number] | null = null;
  const cancelViewAnimation = () => {
    cancelAnimationFrame(viewAnimFrame);
    viewAnimFrame = undefined;
    viewAnimTarget = null;
    displayRange.set(null);
  };
  effect(() => {
    const view = props.view();
    if (viewAnimTarget && view !== viewAnimTarget) cancelViewAnimation();
  });
  let contentRef: ViewRef | null = null;
  let laneDrag: { from: number; containerTop: number; heights: number[] } | null = null;
  let resizeDrag:
    | {
        laneIndex: number;
        fromGroup: number;
        startY: number;
        startWeight: number;
        unit: number;
        minWeight: number;
      }
    | null = null;

  const gutterWidth = computed(() => {
    let widest = 0;
    for (const name of props.channelNames()) {
      let width = 0;
      for (const ch of name ?? "") width += ch.charCodeAt(0) > 0x2e80 ? 10 : 6;
      if (width > widest) widest = width;
    }
    return Math.min(320, Math.max(GUTTER, Math.ceil(26 + widest)));
  });

  const laneEntries = computed<LaneEntry[]>(() => {
    const gs = props.groups();
    const flags = props.visibleChannels();
    const hs = props.heights();
    const out: LaneEntry[] = [];
    for (let gi = 0; gi < gs.length; gi++) {
      const channels = gs[gi].filter((channel) => flags[channel]);
      if (channels.length) {
        const w = hs[gi];
        out.push({ groupIndex: gi, channels, weight: Number.isFinite(w) && w > 0 ? w : 1 });
      }
    }
    return out;
  });

  const lanes = computed(() => laneEntries().map((entry) => entry.channels));

  const laneWeights = computed(() => laneEntries().map((entry) => entry.weight));

  const unitPx = computed(() => {
    const vh = viewportH();
    const fit = props.fitUnits();
    if (!(vh > 0) || !(fit > 0)) return 0;
    let unit = vh / fit;
    for (const entry of laneEntries()) {
      if (!(entry.weight > 0)) continue;
      const minHeight = Math.max(MIN_LANE_HEIGHT, entry.channels.length * MIN_CHANNEL_ROW_HEIGHT);
      unit = Math.max(unit, minHeight / entry.weight);
    }
    return unit;
  });

  const laneHeightsPx = computed(() => {
    const unit = unitPx();
    return laneWeights().map((weight) => weight * unit);
  });

  const contentHeight = computed(() => {
    const total = laneHeightsPx().reduce((a, b) => a + b, 0);
    return Math.max(viewportH(), total);
  });

  const lanePixelBounds = (lane: number): { top: number; height: number } => {
    const hs = laneHeightsPx();
    let top = 0;
    for (let i = 0; i < lane; i++) top += hs[i] ?? 0;
    return { top, height: hs[lane] ?? 0 };
  };

  const laneAtY = (y: number): number => {
    const hs = laneHeightsPx();
    const count = hs.length;
    if (!count) return -1;
    let acc = 0;
    for (let i = 0; i < count; i++) {
      acc += hs[i] ?? 0;
      if (y < acc || i === count - 1) return i;
    }
    return count - 1;
  };

  const currentRange = (): [number, number] => {
    const m = meta();
    if (!m || !(m.span > 0)) return [0, 1];
    return props.view() ?? [0, m.span];
  };

  const setViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    props.view.set(clampView(a, b, m.span));
  };

  const animateViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    const target = clampView(a, b, m.span);
    const start = currentRange();
    if (Math.abs(target[0] - start[0]) < 1e-9 && Math.abs(target[1] - start[1]) < 1e-9) return;
    cancelAnimationFrame(viewAnimFrame);
    viewAnimTarget = target;
    props.view.set(target);
    displayRange.set(start);
    let began: number | null = null;
    const step = (time: number) => {
      if (began === null) began = time;
      const raw = Math.min(1, (time - began) / 260);
      if (raw >= 1) {
        displayRange.set(null);
        viewAnimFrame = undefined;
        viewAnimTarget = null;
        return;
      }
      const eased = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      displayRange.set([
        start[0] + (target[0] - start[0]) * eased,
        start[1] + (target[1] - start[1]) * eased,
      ]);
      viewAnimFrame = requestAnimationFrame(step);
    };
    viewAnimFrame = requestAnimationFrame(step);
  };

  const makeRange = (min: number, max: number) => {
    if (!(max > min)) {
      const pad = Math.max(Math.abs(max || 0) * 0.05, 0.005);
      min -= pad;
      max += pad;
    }
    const rawSpan = max - min;
    return { min, max, y0: min - rawSpan * 0.08, y1: max + rawSpan * 0.08 };
  };

  // Default: each separate channel uses its own full min/max, kept fixed
  // across views; a merged lane uses the combined max/min of its channels.
  // AUTO: each lane fits the visible time window.
  const laneRanges = computed<PlotRange[]>(() => {
    const m = meta();
    const ls = lanes();
    const out: PlotRange[] = [];
    if (!m) return out;
    if (props.autoRange()) {
      const [x0, x1] = currentRange();
      const len = store.length();
      const visibleExtent = (channel: number): [number, number] => {
        if (len > 0) {
          let i0 = store.lowerBound(x0);
          let i1 = store.upperBound(x1);
          if (i0 > 0) i0--;
          if (i1 < len) i1++;
          if (i1 <= i0) {
            i0 = Math.max(0, Math.min(len - 1, i0));
            i1 = Math.min(len, i0 + 1);
          }
          const extent = store.extent(channel, i0, i1);
          if (Number.isFinite(extent[0]) && Number.isFinite(extent[1])) return [extent[0], extent[1]];
        }
        const r = m.ranges[channel];
        return [r.min, r.max];
      };
      for (const channels of ls) {
        let min = Infinity;
        let max = -Infinity;
        for (const channel of channels) {
          const [cmin, cmax] = visibleExtent(channel);
          if (Number.isFinite(cmin) && cmin < min) min = cmin;
          if (Number.isFinite(cmax) && cmax > max) max = cmax;
        }
        if (!Number.isFinite(min) || !Number.isFinite(max)) {
          min = 0;
          max = 1;
        }
        out.push(makeRange(min, max));
      }
      return out;
    }
    let globalMin = Infinity;
    let globalMax = -Infinity;
    for (const r of m.ranges) {
      if (Number.isFinite(r.min) && r.min < globalMin) globalMin = r.min;
      if (Number.isFinite(r.max) && r.max > globalMax) globalMax = r.max;
    }
    if (!Number.isFinite(globalMin) || !Number.isFinite(globalMax)) {
      globalMin = 0;
      globalMax = 1;
    }
    const globalRange = makeRange(globalMin, globalMax);
    for (const channels of ls) {
      if (channels.length <= 1) {
        const r = m.ranges[channels[0]];
        if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) out.push(makeRange(r.min, r.max));
        else out.push({ ...globalRange });
        continue;
      }
      let min = Infinity;
      let max = -Infinity;
      for (const channel of channels) {
        const r = m.ranges[channel];
        if (Number.isFinite(r.min) && r.min < min) min = r.min;
        if (Number.isFinite(r.max) && r.max > max) max = r.max;
      }
      if (!Number.isFinite(min) || !Number.isFinite(max)) out.push({ ...globalRange });
      else out.push(makeRange(min, max));
    }
    return out;
  });

  const channelLanes = computed<number[]>(() => {
    const out = new Array<number>(CHANNELS.length).fill(-1);
    const ls = lanes();
    for (let li = 0; li < ls.length; li++) {
      for (const channel of ls[li]) out[channel] = li;
    }
    return out;
  });

  const channelArea = (
    channel: number,
  ): { top: number; height: number; padY: number; traceHeight: number; y0: number; y1: number } | null => {
    const ls = lanes();
    const lane = channelLanes()[channel];
    if (lane < 0 || lane >= ls.length) return null;
    const range = laneRanges()[lane];
    if (!range) return null;
    const bounds = lanePixelBounds(lane);
    if (!(bounds.height > 0)) return null;
    const padY = Math.min(7, bounds.height * 0.08);
    const traceHeight = Math.max(1, bounds.height - padY * 2);
    return { top: bounds.top, height: bounds.height, padY, traceHeight, y0: range.y0, y1: range.y1 };
  };

  const laneRangeText = (lane: number, which: "min" | "max") => {
    const r = laneRanges()[lane];
    if (!r) return "–";
    const v = which === "min" ? r.min : r.max;
    return Number.isFinite(v) ? v.toFixed(3) : "–";
  };

  const updateCursor = (x: number, y: number) => {
    if (!(plotWidth > 0) || !(plotHeight > 0)) return;
    if (props.boxZoom() || displayRange() !== null) {
      cursorFrac.set(null);
      hoverHit.set(null);
      return;
    }
    cursorFrac.set({
      fx: Math.min(1, Math.max(0, x / plotWidth)),
      fy: Math.min(1, Math.max(0, y / plotHeight)),
    });
    const hit = hitTestAt(x, y);
    hoverHit.set(hit?.kind ?? null);
  };

  const zoomAt = (fraction: number, factor: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    props.view.set(zoomRange(currentRange(), m.span, factor, fraction));
  };

  const panPixels = (dx: number) => {
    if (!(plotWidth > 0)) return;
    const [x0, x1] = currentRange();
    const delta = -(dx / plotWidth) * (x1 - x0);
    setViewRange(x0 + delta, x1 + delta);
  };

  const handleWheel = (e: WheelEvent) => {
    const lines = e.deltaMode === "lines";
    const dx = lines ? e.delta.x * 24 : e.delta.x;
    const dy = lines ? e.delta.y * 24 : e.delta.y;
    if (e.modifiers.shift || Math.abs(dx) > Math.abs(dy)) {
      panPixels(Math.abs(dx) > Math.abs(dy) ? dx : dy);
    } else {
      if (!(plotWidth > 0)) return;
      const fraction = e.position.x / plotWidth;
      const factor = lines ? Math.exp(-e.delta.y * 0.15) : Math.exp(-dy * 0.004);
      zoomAt(fraction, factor);
    }
    updateCursor(e.position.x, e.position.y);
  };

  const handlePinch = (delta: number, x: number) => {
    if (!(plotWidth > 0)) return;
    zoomAt(x / plotWidth, Math.max(0.05, 1 + delta));
  };

  const timeToX = (time: number, width: number): number => {
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    return span > 0 ? ((time - x0) / span) * width : 0;
  };

  const xToTime = (x: number, width: number): number => {
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    return x0 + Math.min(1, Math.max(0, x / width)) * span;
  };

  const voltToY = (channel: number, value: number, _height: number): number => {
    const area = channelArea(channel);
    if (!area) return 0;
    return area.top + area.padY + ((area.y1 - value) / (area.y1 - area.y0)) * area.traceHeight;
  };

  const yToVolt = (channel: number, y: number, _height: number): number => {
    const area = channelArea(channel);
    if (!area) return NaN;
    const clampTop = area.top + area.padY;
    const bottom = area.top + area.height - area.padY;
    const clamped = Math.max(clampTop, Math.min(bottom, y));
    return area.y1 - ((clamped - clampTop) / area.traceHeight) * (area.y1 - area.y0);
  };

  const addCursorLine = (mode: "x" | "y", x: number, y: number) => {
    if (!(plotWidth > 0) || !(plotHeight > 0)) return;
    const m = meta();
    if (!m) return;
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    if (!(span > 0)) return;
    const fx = Math.min(1, Math.max(0, x / plotWidth));
    const fy = Math.min(1, Math.max(0, y / plotHeight));
    const time = x0 + fx * span;
    const prev = props.measurement();
    let maxSeq = 0;
    for (const existing of prev.lines) {
      if (existing.mode !== mode) continue;
      const seq = Number(existing.label.slice(1));
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
    const label = `${mode.toUpperCase()}${maxSeq + 1}`;
    let line: CursorLine;
    if (mode === "x") {
      line = { id: prev.nextId, label, mode, time, channel: -1, value: 0 };
    } else {
      const lane = laneAtY(y);
      const laneChannels = lane >= 0 ? lanes()[lane] : undefined;
      if (!laneChannels || !laneChannels.length) return;
      const channel = laneChannels[0];
      const value = yToVolt(channel, y, plotHeight);
      if (!Number.isFinite(value)) return;
      line = { id: prev.nextId, label, mode, time, channel, value };
    }
    const hasMode = prev.lines.some((l) => l.mode === mode);
    const clampPos = (v: number) => Math.min(0.9, Math.max(0.1, v));
    props.measurement.set({
      lines: [...prev.lines, line],
      nextId: prev.nextId + 1,
      arrowX: mode === "y" && !hasMode ? clampPos(fx) : prev.arrowX,
      arrowY: mode === "x" && !hasMode ? clampPos(fy) : prev.arrowY,
    });
  };

  const removeCursorLine = (id: number) => {
    const state = props.measurement();
    props.measurement.set({ ...state, lines: state.lines.filter((line) => line.id !== id) });
  };

  const openMeasureMenu = (x: number, y: number, at: { x: number; y: number }) => {
    const state = props.measurement();
    const items: MenuItem[] = [
      { label: "添加 X 光标线（时间）", onSelect: () => addCursorLine("x", x, y) },
      { label: "添加 Y 光标线（电压）", onSelect: () => addCursorLine("y", x, y) },
    ];
    if (state.lines.length > 0) {
      items.push({ type: "separator" });
      for (const line of state.lines) {
        items.push({ label: `删除 ${line.label}`, onSelect: () => removeCursorLine(line.id) });
      }
    }
    items.push({ type: "separator" }, { label: "清除全部标记", onSelect: () => props.measurement.set(emptyMeasureState()) });
    void Menu.popup(items, at).catch(() => {});
  };

  const hitTestAt = (x: number, y: number): PlotHit | null => {
    let hit: PlotHit | null = null;
    const m = meta();
    const state = props.measurement();
    if (!m || !(plotWidth > 0) || !(plotHeight > 0)) return null;
    const lineVisible = (line: CursorLine) =>
      line.mode === "x" || line.channel < 0 || channelLanes()[line.channel] >= 0;
    let best = 8.5;
    for (let i = state.lines.length - 1; i >= 0; i--) {
      const line = state.lines[i];
      if (!lineVisible(line)) continue;
      const distance =
        line.mode === "x"
          ? Math.abs(x - timeToX(line.time, plotWidth))
          : Math.abs(y - voltToY(line.channel, line.value, plotHeight));
      if (distance < best) {
        best = distance;
        hit = { kind: line.mode === "x" ? "xLine" : "yLine", lineId: line.id };
      }
    }
    const xPts: number[] = [];
    const yLanes: number[] = [];
    for (const line of state.lines) {
      if (!lineVisible(line)) continue;
      if (line.mode === "x") xPts.push(timeToX(line.time, plotWidth));
      else {
        const key = channelLanes()[line.channel];
        if (key >= 0 && !yLanes.includes(key)) yLanes.push(key);
      }
    }
    if (xPts.length >= 2) {
      let minX = Infinity;
      let maxX = -Infinity;
      for (const v of xPts) {
        if (v < minX) minX = v;
        if (v > maxX) maxX = v;
      }
      const arrowY = state.arrowY * plotHeight;
      const distance = Math.abs(y - arrowY);
      if (x >= minX - 10 && x <= maxX + 10 && distance <= 8 && distance <= best) {
        best = distance;
        hit = { kind: "xArrow" };
      }
    }
    const arrowX = state.arrowX * plotWidth;
    for (const laneKey of yLanes) {
      const ys: number[] = [];
      for (const line of state.lines) {
        if (!lineVisible(line)) continue;
        const key = channelLanes()[line.channel];
        if (line.mode === "y" && key === laneKey) ys.push(voltToY(line.channel, line.value, plotHeight));
      }
      if (ys.length < 2) continue;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const v of ys) {
        if (v < minY) minY = v;
        if (v > maxY) maxY = v;
      }
      const distance = Math.abs(x - arrowX);
      if (y >= minY - 10 && y <= maxY + 10 && distance <= 8 && distance <= best) {
        best = distance;
        hit = { kind: "yArrow" };
      }
    }
    return hit;
  };

  const onGrant = (e: GestureResponderEvent) => {
    cancelViewAnimation();
    if (props.boxZoom() || e.modifiers.shift) {
      if (!(plotWidth > 0) || !(plotHeight > 0)) return false;
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      drag = { kind: "box", startX: x, startY: y };
      plotGesture.set("box");
      boxSelection.set({ x0: x, y0: y, x1: x, y1: y });
      cursorFrac.set(null);
      hoverHit.set(null);
      return true;
    }
    const hit = hitTestAt(e.locationX, e.locationY);
    if (hit) {
      drag = { ...hit, startX: e.locationX, range: currentRange() };
      plotGesture.set(hit.kind);
    } else {
      drag = { kind: "pan", startX: e.locationX, range: currentRange() };
      plotGesture.set("pan");
    }
    if (drag.kind === "pan") updateCursor(e.locationX, e.locationY);
    else cursorFrac.set(null);
    return true;
  };

  const onMove = (e: GestureResponderEvent) => {
    const d = drag;
    if (!d || !(plotWidth > 0)) return;
    if (d.kind === "box") {
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      boxSelection.set({ x0: d.startX, y0: d.startY, x1: x, y1: y });
      return;
    }
    if (d.kind === "pan") {
      const dx = e.locationX - d.startX;
      if (Math.abs(dx) > 3) {
        const span = d.range[1] - d.range[0];
        const delta = -(dx / plotWidth) * span;
        setViewRange(d.range[0] + delta, d.range[1] + delta);
      }
      updateCursor(e.locationX, e.locationY);
      return;
    }
    const meas = props.measurement();
    if (d.kind === "xArrow") {
      props.measurement.set({ ...meas, arrowY: Math.min(0.98, Math.max(0.02, e.locationY / plotHeight)) });
      return;
    }
    if (d.kind === "yArrow") {
      props.measurement.set({ ...meas, arrowX: Math.min(0.98, Math.max(0.02, e.locationX / plotWidth)) });
      return;
    }
    if (!("lineId" in d)) return;
    const index = meas.lines.findIndex((line) => line.id === d.lineId);
    if (index < 0) return;
    const line = meas.lines[index];
    let updated: CursorLine;
    if (d.kind === "xLine") {
      updated = { ...line, time: xToTime(e.locationX, plotWidth) };
    } else {
      const value = yToVolt(line.channel, e.locationY, plotHeight);
      if (!Number.isFinite(value)) return;
      updated = { ...line, value };
    }
    const lines = meas.lines.slice();
    lines[index] = updated;
    props.measurement.set({ ...meas, lines });
  };

  const finishDrag = (applyBox: boolean) => {
    const d = drag;
    drag = null;
    plotGesture.set(null);
    if (d?.kind !== "box") return;
    const box = boxSelection();
    boxSelection.set(null);
    if (!applyBox || !box || !(plotWidth > 0)) return;
    const left = Math.min(box.x0, box.x1);
    const right = Math.max(box.x0, box.x1);
    if (right - left < 6) return;
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    if (!(span > 0)) return;
    animateViewRange(x0 + (left / plotWidth) * span, x0 + (right / plotWidth) * span);
    props.boxZoom.set(false);
  };

  const readout = (channel: number) => {
    const m = meta();
    const len = store.length();
    if (!m || !len) return NaN;
    const [x0, x1] = currentRange();
    const index = store.nearest((x0 + x1) / 2);
    if (index < 0 || index >= len) return NaN;
    return store.y(channel, index);
  };

  const formatReadout = (channel: number) => {
    const value = readout(channel);
    return Number.isFinite(value) ? value.toFixed(3) : "–";
  };

  const hoverInfo = computed<HoverInfo | null>(() => {
    const frac = cursorFrac();
    const m = meta();
    const len = store.length();
    if (!frac || !m || !len || !(plotWidth > 0) || !(plotHeight > 0)) return null;
    const ls = lanes();
    if (!ls.length) return null;
    const y = frac.fy * plotHeight;
    const lane = laneAtY(y);
    if (lane < 0 || lane >= ls.length) return null;
    const range = laneRanges()[lane];
    if (!range) return null;
    const bounds = lanePixelBounds(lane);
    const top = bounds.top;
    const laneHeight = bounds.height;
    const padY = Math.min(7, laneHeight * 0.08);
    const traceHeight = Math.max(1, laneHeight - padY * 2);
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    if (!(span > 0)) return null;
    const time = x0 + frac.fx * span;
    let bestChannel = -1;
    let bestValue = NaN;
    let bestDistance = Infinity;
    let bestFrac = 0;
    for (const channel of ls[lane]) {
      const value = sampleChannel(channel, time);
      if (!Number.isFinite(value)) continue;
      const waveYPx = top + padY + ((range.y1 - value) / (range.y1 - range.y0)) * traceHeight;
      const waveFrac = waveYPx / plotHeight;
      const distance = Math.abs(waveFrac - frac.fy) * plotHeight;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestChannel = channel;
        bestValue = value;
        bestFrac = waveFrac;
      }
    }
    if (bestChannel < 0 || bestDistance > HIT_PIXELS) return null;
    return { channel: bestChannel, time, value: bestValue, fx: frac.fx, fy: frac.fy, pyFrac: bestFrac, x0, x1 };
  });

  const markerLabel = computed(() => {
    const m = meta();
    if (!m) return "";
    const state = props.measurement();
    if (!state.lines.length) return "";
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    const parts: string[] = [];
    const laneOf = channelLanes();
    const xLines = state.lines.filter((line) => line.mode === "x").slice().sort((a, b) => a.id - b.id);
    const yLines = state.lines
      .filter((line) => line.mode === "y" && line.channel >= 0 && laneOf[line.channel] >= 0)
      .slice()
      .sort((a, b) => a.id - b.id);
    for (const line of xLines) parts.push(`${line.label} ${formatTimeValue(line.time, span)}`);
    const xSorted = xLines.slice().sort((a, b) => a.time - b.time);
    if (xSorted.length >= 2) {
      for (let i = 0; i < xSorted.length - 1; i++) {
        const a = xSorted[i];
        const b = xSorted[i + 1];
        parts.push(`${a.label}–${b.label} Δt ${formatTimeValue(Math.abs(b.time - a.time), span)}`);
      }
      if (xSorted.length >= 3) {
        const a = xSorted[0];
        const b = xSorted[xSorted.length - 1];
        parts.push(`${a.label}–${b.label} 总 Δt ${formatTimeValue(Math.abs(b.time - a.time), span)}`);
      }
    }
    for (const line of yLines) parts.push(`${line.label} ${line.value.toFixed(3)}`);
    const effectiveLane = (line: CursorLine) => laneOf[line.channel];
    const laneKeys: number[] = [];
    for (const line of yLines) {
      const key = effectiveLane(line);
      if (!laneKeys.includes(key)) laneKeys.push(key);
    }
    for (const key of laneKeys) {
      const group = yLines.filter((line) => effectiveLane(line) === key).slice().sort((a, b) => a.value - b.value);
      if (group.length < 2) continue;
      for (let i = 0; i < group.length - 1; i++) {
        const a = group[i];
        const b = group[i + 1];
        parts.push(`${a.label}–${b.label} ΔV ${Math.abs(b.value - a.value).toFixed(3)}`);
      }
      if (group.length >= 3) {
        const a = group[0];
        const b = group[group.length - 1];
        parts.push(`${a.label}–${b.label} 总 ΔV ${Math.abs(b.value - a.value).toFixed(3)}`);
      }
    }
    return parts.join("；");
  });

  const cursorLabel = computed(() => {
    const ls = lanes();
    const base = ls.length > 1 ? "分轨波形图" : ls.length === 1 && ls[0].length > 1 ? "合并波形图" : "波形图";
    const m = meta();
    if (!m) return base;
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    const parts = [`${base}，视图 ${formatTimeValue(x0, span)} – ${formatTimeValue(x1, span)}`];
    const info = hoverInfo();
    if (info) {
      parts.push(`${CHANNELS[info.channel].label} ${info.value.toFixed(3)}，t = ${formatTimeValue(info.time, span)}`);
    }
    const markers = markerLabel();
    if (markers) parts.push(markers);
    return parts.join("；");
  });

  const onLaneGrant = (laneIndex: number, e: GestureResponderEvent) => {
    const entries = laneEntries();
    const entriesCount = entries.length;
    if (!(viewportH() > 0) || entriesCount <= 1) return false;
    const heights = laneHeightsPx();
    let above = 0;
    for (let i = 0; i < laneIndex; i++) above += heights[i] ?? 0;
    const rowTop = e.pageY - e.locationY;
    laneDrag = {
      from: laneIndex,
      containerTop: rowTop - above,
      heights: heights.slice(),
    };
    draggingLane.set(laneIndex);
    dropTarget.set(laneIndex);
    return true;
  };

  const onLaneMove = (e: GestureResponderEvent) => {
    const d = laneDrag;
    if (!d) return;
    const y = e.pageY - d.containerTop;
    let acc = 0;
    let target = d.heights.length - 1;
    for (let i = 0; i < d.heights.length; i++) {
      acc += d.heights[i] ?? 0;
      if (y < acc) {
        target = i;
        break;
      }
    }
    dropTarget.set(Math.max(0, Math.min(d.heights.length - 1, target)));
  };

  const onLaneRelease = () => {
    const d = laneDrag;
    const target = dropTarget();
    laneDrag = null;
    draggingLane.set(null);
    dropTarget.set(null);
    if (!d || target === null || target === d.from) return;
    const entries = laneEntries();
    const fromEntry = entries[d.from];
    const toEntry = entries[target];
    if (!fromEntry || !toEntry) return;
    const gs = props.groups().map((group) => group.slice());
    const hs = props.heights().slice();
    const fromG = fromEntry.groupIndex;
    const toG = toEntry.groupIndex;
    if (fromG < 0 || toG < 0 || fromG >= gs.length || toG >= gs.length) return;
    const oldHeights = laneHeightsPx();
    const from: Record<string, { top: number; height: number }> = {};
    let oldTop = 0;
    for (let i = 0; i < entries.length; i++) {
      const height = oldHeights[i] ?? 0;
      from[entries[i].channels.join(",")] = { top: oldTop, height };
      oldTop += height;
    }
    contentRef?.animateLayout({ type: "easeInEaseOut", duration: LANE_REORDER_MS });
    const [movedG] = gs.splice(fromG, 1);
    const [movedH] = hs.splice(fromG, 1);
    gs.splice(toG, 0, movedG);
    hs.splice(toG, 0, movedH ?? 1);
    props.groups.set(gs);
    props.heights.set(hs);
    cancelAnimationFrame(laneAnimFrame);
    laneAnim.set({ progress: 0, from });
    let start: number | null = null;
    const step = (time: number) => {
      if (start === null) start = time;
      const raw = Math.min(1, (time - start) / LANE_REORDER_MS);
      if (raw >= 1) {
        laneAnim.set(null);
        laneAnimFrame = undefined;
        return;
      }
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      laneAnim.set({ progress: eased, from });
      laneAnimFrame = requestAnimationFrame(step);
    };
    laneAnimFrame = requestAnimationFrame(step);
  };

  function onResizeGrant(laneIndex: number, e: GestureResponderEvent): boolean {
    const entries = laneEntries();
    if (laneIndex < 0 || laneIndex >= entries.length - 1) return false;
    const unit = unitPx();
    if (!(unit > 0)) return false;
    const hs = props.heights();
    const fromGroup = entries[laneIndex].groupIndex;
    const startWeight = hs[fromGroup];
    const minHeight = Math.max(
      MIN_LANE_HEIGHT,
      entries[laneIndex].channels.length * MIN_CHANNEL_ROW_HEIGHT,
    );
    resizeDrag = {
      laneIndex,
      fromGroup,
      startY: e.pageY,
      startWeight: Number.isFinite(startWeight) && startWeight > 0 ? startWeight : 1,
      unit,
      minWeight: minHeight / unit,
    };
    draggingResize.set(laneIndex);
    return true;
  }

  const onResizeMove = (e: GestureResponderEvent) => {
    const d = resizeDrag;
    if (!d) return;
    const weight = Math.max(d.minWeight, d.startWeight + (e.pageY - d.startY) / d.unit);
    const current = props.heights();
    if (Math.abs((current[d.fromGroup] ?? 1) - weight) < 1e-6) return;
    const next = current.slice();
    next[d.fromGroup] = weight;
    props.heights.set(next);
  };

  const stopResize = () => {
    resizeDrag = null;
    draggingResize.set(null);
  };

  const resizeTop = (idx: number): number => {
    const bounds = lanePixelBounds(idx);
    return bounds.top + bounds.height - 5;
  };

  const plotCursor = (): "grab" | "grabbing" | "crosshair" | "col-resize" | "row-resize" | "move" => {
    const g = plotGesture();
    if (g === "pan") return "grabbing";
    if (g === "box") return "crosshair";
    if (g === "xLine") return "col-resize";
    if (g === "yLine") return "row-resize";
    if (g === "xArrow" || g === "yArrow") return "move";
    if (props.boxZoom()) return "crosshair";
    const hit = hoverHit();
    if (hit === "xLine") return "col-resize";
    if (hit === "yLine") return "row-resize";
    if (hit === "xArrow" || hit === "yArrow") return "move";
    return "grab";
  };

  return (
    <View
      testID="scope-chart"
      style={{
        flex: 1,
        flexDirection: "column",
        borderRadius: 12,
        borderWidth: 1,
        borderColor: "rgba(127,127,127,0.14)",
        backgroundColor: "rgba(127,127,127,0.02)",
        overflow: "hidden",
      }}
    >
      <View
        testID="lanes-viewport"
        style={{ flex: 1, position: "relative" }}
        onLayout={(e) => {
          viewportH.set(e.bounds.size.height);
        }}
      >
        <Scroll style={{ flex: 1 }}>
          <View
            ref={(node) => {
              contentRef = node;
            }}
            style={{ height: contentHeight(), width: "100%", flexDirection: "row" }}
          >
        <View
          testID="channel-labels"
          style={{ width: gutterWidth(), height: contentHeight(), flexDirection: "column" }}
        >
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const info = entry();
              const channels = info.channels;
              const idx = () => laneIndex();
              const total = () => laneEntries().length;
              const many = channels.length > 1;
              return (
                <View
                  testID={`lane-label-${idx() + 1}`}
                  accessibilityLabel={channels.map((c) => CHANNELS[c].label).join(" + ")}
                  style={{
                    height: laneHeightsPx()[idx()] ?? 0,
                    position: "relative",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingLeft: 8,
                    paddingRight: 8,
                    cursor: draggingLane() === idx() ? "grabbing" : "grab",
                    transitionProperty: "background-color, border-color, opacity, transform",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                    transform: draggingLane() === idx() ? "scale(1.01)" : "none",
                    backgroundColor:
                      draggingLane() !== null && dropTarget() === idx() && draggingLane() !== idx()
                        ? "rgba(59,130,246,0.14)"
                        : "transparent",
                    opacity: draggingLane() !== null && draggingLane() !== idx() ? 0.45 : 1,
                    borderBottomWidth: idx() < total() - 1 ? 1 : 0,
                    borderBottomColor: theme().grid,
                    zIndex: draggingLane() === idx() ? 2 : 1,
                  }}
                  hoverStyle={draggingLane() === null ? { backgroundColor: "rgba(127,127,127,0.08)" } : undefined}
                  onStartShouldSetResponder={() => true}
                  onResponderGrant={(e) => onLaneGrant(idx(), e)}
                  onResponderMove={(e) => onLaneMove(e)}
                  onResponderRelease={() => onLaneRelease()}
                  onResponderTerminate={() => {
                    laneDrag = null;
                    draggingLane.set(null);
                    dropTarget.set(null);
                  }}
                >
                  <View
                    style={{
                      flexDirection: "column",
                      flex: 1,
                      alignSelf: "stretch",
                      justifyContent: "center",
                      gap: many ? 6 : 0,
                      overflow: "hidden",
                    }}
                  >
                    <Each of={channels}>
                      {(channel) => {
                        const ch = CHANNELS[channel()];
                        return (
                          <View
                            testID={`channel-label-${channel()}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "stretch",
                              gap: 6,
                              flex: many ? undefined : 1,
                              minHeight: 0,
                              overflow: "hidden",
                            }}
                          >
                            <View
                              style={{
                                width: 3,
                                borderRadius: 2,
                                backgroundColor: ch.color,
                                opacity: 0.9,
                                alignSelf: many ? "center" : "stretch",
                                height: many ? 20 : undefined,
                              }}
                            />
                            <View
                              style={{
                                flexDirection: "column",
                                flex: 1,
                                minWidth: 0,
                                justifyContent: "center",
                                gap: 1,
                                overflow: "hidden",
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 5 }}>
                                <Text style={{ fontSize: many ? 10 : 12, fontWeight: "700", color: ch.color }}>
                                  {ch.label}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: many ? 9 : 11,
                                    fontWeight: "600",
                                    color: ch.color,
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {formatReadout(channel())}
                                </Text>
                              </View>
                              <Text
                                testID={`channel-name-label-${channel()}`}
                                class="text-muted-foreground"
                                style={{ fontSize: many ? 9 : 10, fontWeight: "500" }}
                              >
                                {props.channelNames()[channel()] ?? ch.name}
                              </Text>
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              );
            }}
          </Each>
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const idx = () => laneIndex();
              const total = () => laneEntries().length;
              return (
                <If when={idx() < total() - 1}>
                  <View
                    testID={`lane-resize-${idx() + 1}`}
                    accessibilityLabel="拖动调整通道高度"
                    role="button"
                    style={{
                      position: "absolute",
                      left: 0,
                      width: gutterWidth(),
                      top: resizeTop(idx()),
                      height: 10,
                      zIndex: 4,
                      cursor: "row-resize",
                      justifyContent: "center",
                      alignItems: "center",
                      backgroundColor:
                        draggingResize() === idx()
                          ? "rgba(59,130,246,0.16)"
                          : hoveredResize() === idx()
                            ? "rgba(127,127,127,0.08)"
                            : "transparent",
                      transitionProperty: "colors",
                      transitionDuration: 140,
                      transitionTimingFunction: "ease-out",
                    }}
                    onMouseEnter={() => hoveredResize.set(idx())}
                    onMouseLeave={() => {
                      if (hoveredResize() === idx()) hoveredResize.set(null);
                    }}
                    onStartShouldSetResponder={() => true}
                    onResponderGrant={(e) => {
                      onResizeGrant(idx(), e);
                      return true;
                    }}
                    onResponderMove={(e) => onResizeMove(e)}
                    onResponderRelease={stopResize}
                    onResponderTerminate={stopResize}
                  >
                    <View
                      style={{
                        width: 34,
                        height: 3,
                        borderRadius: 2,
                        backgroundColor:
                          draggingResize() === idx()
                            ? "#3b82f6"
                            : hoveredResize() === idx()
                              ? "rgba(59,130,246,0.85)"
                              : "rgba(127,127,127,0.5)",
                        opacity: draggingResize() === idx() || hoveredResize() === idx() ? 1 : 0.78,
                        transform:
                          draggingResize() === idx()
                            ? "scale(1.55, 1.5)"
                            : hoveredResize() === idx()
                              ? "scale(1.25)"
                              : "none",
                        transitionProperty: "all",
                        transitionDuration: 140,
                        transitionTimingFunction: "ease-out",
                      }}
                    />
                  </View>
                </If>
              );
            }}
          </Each>
        </View>

        <View testID="y-axis-labels" style={{ width: Y_AXIS, height: contentHeight(), flexDirection: "column" }}>
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const idx = () => laneIndex();
              return (
                <View
                  style={{
                    height: laneHeightsPx()[idx()] ?? 0,
                    alignItems: "flex-end",
                    justifyContent: "space-between",
                    paddingRight: 4,
                    paddingTop: 1,
                    paddingBottom: 1,
                  }}
                >
                  <Text
                    testID={`y-max-${idx() + 1}`}
                    class="text-muted-foreground"
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"] }}
                  >
                    {laneRangeText(idx(), "max")}
                  </Text>
                  <Text
                    testID={`y-min-${idx() + 1}`}
                    class="text-muted-foreground"
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"] }}
                  >
                    {laneRangeText(idx(), "min")}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View style={{ flex: 1, height: contentHeight(), position: "relative" }}>
          <Canvas
            style={{ ...FILL, pointerEvents: "none" }}
            draw={(cx, { width, height }) => {
              plotWidth = width;
              plotHeight = height;
              if (!(width > 0) || !(height > 0)) return;
              const t = theme();
              const m = meta();
              if (!m) return;
              const ls = lanes();
              const ranges = laneRanges();
              const laneHs = laneHeightsPx();
              const anim = laneAnim();
              const animProgress = anim?.progress ?? 0;
              const liveTops: number[] = [];
              let liveTop = 0;
              for (let i = 0; i < ls.length; i++) {
                liveTops.push(liveTop);
                liveTop += laneHs[i] ?? 0;
              }
              const [x0, x1] = displayRange() ?? currentRange();
              const ticks = timeAxis(x0, x1, width).ticks;

              cx.lineWidth = 1;
              cx.strokeStyle = t.grid;
              cx.beginPath();
              cx.moveTo(0.5, 0);
              cx.lineTo(0.5, height);
              cx.stroke();
              for (const tick of ticks) {
                const x = Math.round(((tick.value - x0) / (x1 - x0)) * width) + 0.5;
                cx.beginPath();
                cx.moveTo(x, 0);
                cx.lineTo(x, height);
                cx.stroke();
              }

              cx.lineJoin = "round";
              cx.lineCap = "butt";

              for (let lane = 0; lane < ls.length; lane++) {
                const laneChannels = ls[lane];
                const range = ranges[lane];
                const newTop = liveTops[lane] ?? 0;
                const newHeight = laneHs[lane] ?? 0;
                const old = anim?.from[laneChannels.join(",")];
                const laneTop = old ? old.top * (1 - animProgress) + newTop * animProgress : newTop;
                const laneHeight = old ? old.height * (1 - animProgress) + newHeight * animProgress : newHeight;
                cx.strokeStyle = t.grid;
                cx.lineWidth = 1;
                if (lane > 0) {
                  const y = Math.round(laneTop) + 0.5;
                  cx.beginPath();
                  cx.moveTo(0, y);
                  cx.lineTo(width, y);
                  cx.stroke();
                }
                if (!range || !(laneHeight > 0) || !laneChannels.length) continue;
                const y0 = range.y0;
                const y1 = range.y1;
                const padY = Math.min(7, laneHeight * 0.08);
                const traceHeight = Math.max(1, laneHeight - padY * 2);
                if (y0 < 0 && y1 > 0) {
                  const zero = laneTop + padY + ((y1 - 0) / (y1 - y0)) * traceHeight;
                  cx.strokeStyle = t.grid;
                  cx.lineWidth = 1;
                  cx.setLineDash([2, 3]);
                  cx.beginPath();
                  cx.moveTo(0, Math.round(zero) + 0.5);
                  cx.lineTo(width, Math.round(zero) + 0.5);
                  cx.stroke();
                  cx.setLineDash([]);
                }
                for (const channel of laneChannels) {
                  const d = store.trace(channel, {
                    x0,
                    x1,
                    y0,
                    y1,
                    left: 0,
                    top: laneTop + padY,
                    width,
                    height: traceHeight,
                    density: pixelRatio(),
                  });
                  if (!d) continue;
                  cx.strokeStyle = CHANNELS[channel].color;
                  cx.lineWidth = laneChannels.length > 1 ? 1.35 : 1.7;
                  cx.stroke(new Path2D(d));
                }
              }
            }}
          />

          <Canvas
            testID="scope-plot"
            role="image"
            accessibilityLabel={cursorLabel()}
            style={{ ...FILL, cursor: plotCursor() }}
            onWheel={(e) => handleWheel(e)}
            onPinch={(e) => handlePinch(e.delta, e.position.x)}
            onMouseMove={(e) => updateCursor(e.position.x, e.position.y)}
            onMouseLeave={() => {
              cursorFrac.set(null);
              hoverHit.set(null);
            }}
            onContextMenu={(e) => openMeasureMenu(e.position.x, e.position.y, e.pagePosition)}
            onStartShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onResponderGrant={(e) => onGrant(e)}
            onResponderMove={(e) => onMove(e)}
            onResponderRelease={() => finishDrag(true)}
            onResponderTerminate={() => finishDrag(false)}
            draw={(cx, { width, height }) => {
              plotWidth = width;
              plotHeight = height;
              if (!(width > 0) || !(height > 0)) return;
              const t = theme();
              const m = meta();
              if (!m) return;
              const meas = props.measurement();
              const [x0, x1] = displayRange() ?? currentRange();
              const span0 = x1 - x0;
              const font = `${t.fontSize}px ${t.fontFamily}`;

              const chipAt = (text: string, desiredLeft: number, desiredTop: number, color: string) => {
                cx.font = font;
                const w = cx.measureText(text).width + 12;
                const h = 18;
                const left = Math.max(3, Math.min(width - w - 3, desiredLeft));
                const top = Math.max(3, Math.min(height - h - 3, desiredTop));
                cx.beginPath();
                cx.roundRect(left, top, w, h, 4);
                cx.globalAlpha = 0.95;
                cx.fillStyle = t.surface;
                cx.fill();
                cx.globalAlpha = 1;
                cx.strokeStyle = t.grid;
                cx.lineWidth = 1;
                cx.stroke();
                cx.fillStyle = color;
                cx.textAlign = "left";
                cx.textBaseline = "middle";
                cx.fillText(text, left + 6, top + h / 2);
              };

              if (span0 > 0 && meas.lines.length > 0) {
                const palette = ["#f97316", "#8b5cf6", "#10b981", "#e11d48", "#eab308", "#06b6d4"];
                const measureColor = "#0ea5e9";
                const xOf = (time: number) => ((time - x0) / span0) * width;
                const laneOf = channelLanes();
                const xLines = meas.lines.filter((line) => line.mode === "x").slice().sort((a, b) => a.id - b.id);
                const yLines = meas.lines
                  .filter((line) => line.mode === "y" && line.channel >= 0 && laneOf[line.channel] >= 0)
                  .slice()
                  .sort((a, b) => a.id - b.id);
                const xColor = new Map<number, string>();
                const yColor = new Map<number, string>();
                xLines.forEach((line, i) => xColor.set(line.id, palette[i % palette.length]));
                yLines.forEach((line, i) => yColor.set(line.id, palette[i % palette.length]));

                for (const line of xLines) {
                  const color = xColor.get(line.id) ?? palette[0];
                  const x = xOf(line.time);
                  cx.strokeStyle = color;
                  cx.lineWidth = 1.2;
                  cx.setLineDash([4, 3]);
                  cx.beginPath();
                  cx.moveTo(Math.round(x) + 0.5, 0);
                  cx.lineTo(Math.round(x) + 0.5, height);
                  cx.stroke();
                  cx.setLineDash([]);
                  chipAt(`${line.label} ${formatTimeValue(line.time, span0)}`, x + 6, 4, color);
                }

                const drawHArrow = (leftX: number, rightX: number, y: number, text: string, below = false) => {
                  cx.strokeStyle = measureColor;
                  cx.fillStyle = measureColor;
                  cx.lineWidth = 1.4;
                  cx.setLineDash([]);
                  cx.beginPath();
                  cx.moveTo(leftX, y);
                  cx.lineTo(rightX, y);
                  cx.stroke();
                  cx.beginPath();
                  cx.moveTo(leftX, y);
                  cx.lineTo(leftX + 8, y - 4);
                  cx.lineTo(leftX + 8, y + 4);
                  cx.closePath();
                  cx.fill();
                  cx.beginPath();
                  cx.moveTo(rightX, y);
                  cx.lineTo(rightX - 8, y - 4);
                  cx.lineTo(rightX - 8, y + 4);
                  cx.closePath();
                  cx.fill();
                  cx.font = font;
                  const w = cx.measureText(text).width + 12;
                  chipAt(text, (leftX + rightX) / 2 - w / 2, below || y < 34 ? y + 6 : y - 24, measureColor);
                };

                const xSorted = xLines.slice().sort((a, b) => a.time - b.time);
                const arrowY = meas.arrowY * height;
                if (xSorted.length >= 2) {
                  for (let i = 0; i < xSorted.length - 1; i++) {
                    const a = xSorted[i];
                    const b = xSorted[i + 1];
                    const xa = xOf(a.time);
                    const xb = xOf(b.time);
                    drawHArrow(
                      Math.min(xa, xb),
                      Math.max(xa, xb),
                      arrowY,
                      `${a.label}–${b.label} Δt ${formatTimeValue(Math.abs(b.time - a.time), span0)}`,
                      i % 2 === 1
                    );
                  }
                  if (xSorted.length >= 3) {
                    const a = xSorted[0];
                    const b = xSorted[xSorted.length - 1];
                    const xa = xOf(a.time);
                    const xb = xOf(b.time);
                    const totalY = arrowY < height * 0.6 ? Math.min(height - 12, arrowY + 32) : Math.max(12, arrowY - 32);
                    drawHArrow(
                      Math.min(xa, xb),
                      Math.max(xa, xb),
                      totalY,
                      `${a.label}–${b.label} 总 Δt ${formatTimeValue(Math.abs(b.time - a.time), span0)}`
                    );
                  }
                }

                for (const line of yLines) {
                  const color = yColor.get(line.id) ?? palette[0];
                  const y = voltToY(line.channel, line.value, height);
                  cx.strokeStyle = color;
                  cx.lineWidth = 1.2;
                  cx.setLineDash([4, 3]);
                  cx.beginPath();
                  cx.moveTo(0, Math.round(y) + 0.5);
                  cx.lineTo(width, Math.round(y) + 0.5);
                  cx.stroke();
                  cx.setLineDash([]);
                  chipAt(`${line.label} ${line.value.toFixed(3)}`, 4, y - 24, color);
                }

                const drawVArrow = (topY: number, bottomY: number, x: number, text: string, leftSide = false) => {
                  cx.strokeStyle = measureColor;
                  cx.fillStyle = measureColor;
                  cx.lineWidth = 1.4;
                  cx.setLineDash([]);
                  cx.beginPath();
                  cx.moveTo(x, topY);
                  cx.lineTo(x, bottomY);
                  cx.stroke();
                  cx.beginPath();
                  cx.moveTo(x, topY);
                  cx.lineTo(x - 4, topY + 8);
                  cx.lineTo(x + 4, topY + 8);
                  cx.closePath();
                  cx.fill();
                  cx.beginPath();
                  cx.moveTo(x, bottomY);
                  cx.lineTo(x - 4, bottomY - 8);
                  cx.lineTo(x + 4, bottomY - 8);
                  cx.closePath();
                  cx.fill();
                  cx.font = font;
                  const w = cx.measureText(text).width + 12;
                  let left = leftSide ? x - 10 - w : x + 10;
                  if (left < 3) left = x + 10;
                  if (left + w > width - 3) left = x - 10 - w;
                  chipAt(text, left, (topY + bottomY) / 2 - 9, measureColor);
                };

                const arrowX = meas.arrowX * width;
                const laneKeys: number[] = [];
                const effectiveLane = (line: CursorLine) => laneOf[line.channel];
                for (const line of yLines) {
                  const key = effectiveLane(line);
                  if (!laneKeys.includes(key)) laneKeys.push(key);
                }
                for (const key of laneKeys) {
                  const group = yLines
                    .filter((line) => effectiveLane(line) === key)
                    .slice()
                    .sort((a, b) => a.value - b.value);
                  if (group.length < 2) continue;
                  for (let i = 0; i < group.length - 1; i++) {
                    const a = group[i];
                    const b = group[i + 1];
                    const ya = voltToY(a.channel, a.value, height);
                    const yb = voltToY(b.channel, b.value, height);
                    drawVArrow(
                      Math.min(ya, yb),
                      Math.max(ya, yb),
                      arrowX,
                      `${a.label}–${b.label} ΔV ${Math.abs(b.value - a.value).toFixed(3)}`,
                      i % 2 === 1
                    );
                  }
                  if (group.length >= 3) {
                    const a = group[0];
                    const b = group[group.length - 1];
                    const ya = voltToY(a.channel, a.value, height);
                    const yb = voltToY(b.channel, b.value, height);
                    const totalX = arrowX < width * 0.6 ? Math.min(width - 110, arrowX + 32) : Math.max(110, arrowX - 32);
                    drawVArrow(
                      Math.min(ya, yb),
                      Math.max(ya, yb),
                      totalX,
                      `${a.label}–${b.label} 总 ΔV ${Math.abs(b.value - a.value).toFixed(3)}`
                    );
                  }
                }
              }

              const box = boxSelection();
              if (box) {
                const left = Math.min(box.x0, box.x1);
                const right = Math.max(box.x0, box.x1);
                const top = Math.min(box.y0, box.y1);
                const bottom = Math.max(box.y0, box.y1);
                const [x0, x1] = displayRange() ?? currentRange();
                const span = x1 - x0;
                cx.fillStyle = "rgba(59,130,246,0.14)";
                cx.fillRect(left, top, right - left, bottom - top);
                cx.strokeStyle = "#3b82f6";
                cx.lineWidth = 1.25;
                cx.setLineDash([5, 4]);
                cx.beginPath();
                cx.moveTo(Math.round(left) + 0.5, Math.round(top) + 0.5);
                cx.lineTo(Math.round(right) + 0.5, Math.round(top) + 0.5);
                cx.lineTo(Math.round(right) + 0.5, Math.round(bottom) + 0.5);
                cx.lineTo(Math.round(left) + 0.5, Math.round(bottom) + 0.5);
                cx.closePath();
                cx.stroke();
                cx.setLineDash([]);
                if (span > 0 && width > 0) {
                  const t1 = x0 + (left / width) * span;
                  const t2 = x0 + (right / width) * span;
                  chipAt(
                    `${formatTimeValue(t1, span)} – ${formatTimeValue(t2, span)}`,
                    Math.min(left + 6, width - 120),
                    Math.max(top + 5, 4),
                    "#3b82f6"
                  );
                }
              }

              const info = hoverInfo();
              if (!info) return;
              const px = info.fx * width;
              const py = info.pyFrac * height;
              const span = info.x1 - info.x0;

              cx.strokeStyle = t.cursor;
              cx.lineWidth = 1;
              cx.setLineDash([3, 3]);
              cx.beginPath();
              cx.moveTo(Math.round(px) + 0.5, 0);
              cx.lineTo(Math.round(px) + 0.5, height);
              cx.stroke();
              cx.setLineDash([]);

              cx.beginPath();
              cx.arc(px, py, 4, 0, Math.PI * 2);
              cx.fillStyle = t.surface;
              cx.fill();
              cx.beginPath();
              cx.arc(px, py, 2.6, 0, Math.PI * 2);
              cx.fillStyle = CHANNELS[info.channel].color;
              cx.fill();

              cx.font = font;
              const lines: { text: string; color: string }[] = [
                { text: `t = ${formatTimeValue(info.time, span)}`, color: t.text },
                { text: `${CHANNELS[info.channel].label}  ${info.value.toFixed(3)}`, color: CHANNELS[info.channel].color },
              ];
              let boxW = 0;
              for (const line of lines) boxW = Math.max(boxW, cx.measureText(line.text).width);
              boxW += 18;
              const lineH = 16;
              const boxH = lines.length * lineH + 10;
              let bx = px + 12;
              if (bx + boxW > width - 4) bx = px - 12 - boxW;
              bx = Math.max(4, Math.min(width - boxW - 4, bx));
              const by = Math.max(4, Math.min(height - boxH - 4, info.fy * height - boxH / 2));

              cx.beginPath();
              cx.roundRect(bx, by, boxW, boxH, 6);
              cx.globalAlpha = 0.96;
              cx.fillStyle = t.surface;
              cx.fill();
              cx.globalAlpha = 1;
              cx.strokeStyle = t.grid;
              cx.lineWidth = 1;
              cx.stroke();

              cx.textAlign = "left";
              cx.textBaseline = "middle";
              for (let i = 0; i < lines.length; i++) {
                cx.fillStyle = lines[i].color;
                cx.fillText(lines[i].text, bx + 9, by + 10 + i * lineH);
              }
            }}
          />
        </View>
          </View>
        </Scroll>
      </View>

      <Canvas
        testID="shared-x-axis"
        style={{ height: AXIS_HEIGHT }}
        draw={(cx, { width }) => {
          const t = theme();
          const m = meta();
          const plotLeft = gutterWidth() + Y_AXIS;
          if (!m || !(width > plotLeft)) return;
          const [x0, x1] = displayRange() ?? currentRange();
          const plotWidthAxis = width - plotLeft;
          const ticks = timeAxis(x0, x1, plotWidthAxis).ticks;

          cx.strokeStyle = t.grid;
          cx.lineWidth = 1;
          cx.beginPath();
          cx.moveTo(plotLeft, 0.5);
          cx.lineTo(width, 0.5);
          cx.stroke();

          cx.font = `${t.fontSize}px ${t.fontFamily}`;
          cx.fillStyle = t.muted;
          cx.textAlign = "center";
          cx.textBaseline = "top";
          for (const tick of ticks) {
            const x = plotLeft + ((tick.value - x0) / (x1 - x0)) * plotWidthAxis;
            const w = cx.measureText(tick.label).width;
            const labelX = Math.max(plotLeft + w / 2, Math.min(width - w / 2 - 2, x));
            cx.beginPath();
            cx.moveTo(Math.round(x) + 0.5, 0);
            cx.lineTo(Math.round(x) + 0.5, 4);
            cx.stroke();
            cx.fillText(tick.label, labelX, 7);
          }
        }}
      />
    </View>
  );
}
