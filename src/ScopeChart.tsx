import { Canvas, computed, effect, pixelRatio, Scroll, signal, Text, token, View, type Accessor, type GestureResponderEvent, type Signal, type ViewRef, type WheelEvent } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { resolveTheme } from "nsh-o11y";
import {
  CHANNELS,
  clampView,
  computeChannelStats,
  emptyMeasureState,
  formatFrequencyHz,
  formatTimeValue,
  meta,
  prefetchView,
  sampleChannel,
  store,
  zoomRange,
  type CursorLine,
  type MeasureState,
} from "./scopeData";
import {
  AXIS_HEIGHT,
  LANE_REORDER_MS,
  MIN_CHANNEL_ROW_HEIGHT,
  MIN_LANE_HEIGHT,
  Y_AXIS,
} from "./scope/constants";
import { drawScopeOverlay, drawSharedXAxis, drawWaveLanes } from "./scope/draw";
import {
  buildCursorLabel,
  buildHoverInfo,
  buildMarkerLabel,
  hitTestMeasurement,
  hitsWaveformEnvelope,
} from "./scope/labels";
import {
  buildChannelLanes,
  buildLaneEntries,
  computeLaneRanges,
  computeUnitPx,
  laneAtHeight,
  laneEntriesFor,
  laneWeightsFor,
  measureGutterWidth,
  measureLaneBounds,
  scaleLaneHeights,
  totalLaneHeight,
} from "./scope/model";
import type { HoverInfo, LaneEntry, PlotHit, PlotRange } from "./scope/types";

const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 };

const formatStatVoltage = (value: number | undefined) =>
  Number.isFinite(value) ? (value as number).toFixed(3) : "—";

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
  showStats: Accessor<boolean>;
}

type PlotGesture = "pan" | "box" | "xLine" | "yLine" | "xArrow" | "yArrow";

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
  const plotWidthPx = signal(0);
  const draggingLane = signal<number | null>(null);
  const dropTarget = signal<number | null>(null);
  const draggingResize = signal<number | null>(null);
  const hoveredResize = signal<number | null>(null);
  const plotGesture = signal<PlotGesture | null>(null);
  const hoverHit = signal<PlotHit["kind"] | null>(null);
  const laneAnim = signal<{ progress: number; from: Record<string, { top: number; height: number }> } | null>(null);
  let laneAnimFrame: number | undefined;
  const displayRange = signal<[number, number] | null>(null);
  const interactive = signal(false);
  let interactiveTimer: number | undefined;
  const markInteractive = () => {
    if (!interactive()) interactive.set(true);
    clearTimeout(interactiveTimer);
    interactiveTimer = setTimeout(() => {
      interactive.set(false);
      interactiveTimer = undefined;
    }, 180);
  };
  let viewAnimFrame: number | undefined;
  let viewAnimTarget: [number, number] | null = null;
  effect(() => () => clearTimeout(interactiveTimer));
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

  const gutterWidth = computed(() => measureGutterWidth(props.channelNames()));

  const laneEntries = computed<LaneEntry[]>(() =>
    buildLaneEntries(props.groups(), props.visibleChannels(), props.heights()),
  );

  const lanes = computed(() => laneEntriesFor(laneEntries()));

  const laneWeights = computed(() => laneWeightsFor(laneEntries()));

  const unitPx = computed(() => computeUnitPx(viewportH(), props.fitUnits(), laneEntries()));

  const laneHeightsPx = computed(() => scaleLaneHeights(laneWeights(), unitPx()));

  const contentHeight = computed(() => Math.max(viewportH(), totalLaneHeight(laneHeightsPx())));

  const lanePixelBounds = (lane: number): { top: number; height: number } =>
    measureLaneBounds(laneHeightsPx(), lane);

  const laneAtY = (y: number): number => laneAtHeight(laneHeightsPx(), y);

  const currentRange = (): [number, number] => {
    const m = meta();
    if (!m || !(m.span > 0)) return [0, 1];
    return props.view() ?? [0, m.span];
  };

  effect(() => {
    const m = meta();
    const width = plotWidthPx();
    if (!m || !(m.span > 0) || !(width > 0)) return;
    const current = currentRange();
    const [x0, x1] = displayRange() ?? current;
    const center = (current[0] + current[1]) / 2;
    prefetchView(x0, x1, width, pixelRatio(), center);
  });

  const setViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    markInteractive();
    props.view.set(clampView(a, b, m.span, m.step));
  };

  const animateViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    const target = clampView(a, b, m.span, m.step);
    const start = currentRange();
    if (Math.abs(target[0] - start[0]) < 1e-9 && Math.abs(target[1] - start[1]) < 1e-9) return;
    cancelAnimationFrame(viewAnimFrame);
    viewAnimTarget = target;
    markInteractive();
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
      markInteractive();
      const eased = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      displayRange.set([
        start[0] + (target[0] - start[0]) * eased,
        start[1] + (target[1] - start[1]) * eased,
      ]);
      viewAnimFrame = requestAnimationFrame(step);
    };
    viewAnimFrame = requestAnimationFrame(step);
  };

  const laneRanges = computed<PlotRange[]>(() => {
    const m = meta();
    if (!m) return [];
    return computeLaneRanges(m, lanes(), props.autoRange(), currentRange());
  });

  const channelLanes = computed<number[]>(() => buildChannelLanes(CHANNELS.length, lanes()));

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
    markInteractive();
    props.view.set(zoomRange(currentRange(), m.span, factor, fraction, m.step));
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
    if (!meta()) return null;
    return hitTestMeasurement({
      x,
      y,
      plotWidth,
      plotHeight,
      state: props.measurement(),
      laneOf: channelLanes(),
      timeToX,
      voltToY,
    });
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

  const centerValues = computed(() => {
    if (!meta() || !store.length()) return [] as number[];
    const [x0, x1] = currentRange();
    return store.valuesAt((x0 + x1) / 2);
  });

  const formatReadout = (channel: number) => {
    const value = centerValues()[channel];
    return Number.isFinite(value) ? value.toFixed(3) : "–";
  };

  const statsRequest = computed(() => {
    if (!props.showStats()) return null;
    const m = meta();
    if (!m) return null;
    const [x0, x1] = currentRange();
    const channels = CHANNELS.map((_, index) => index).filter((index) => props.visibleChannels()[index]);
    return { range: [x0, x1] as [number, number], channels, key: `${x0}|${x1}|${channels.join(",")}` };
  });
  const statsData = signal<{
    key: string;
    range: [number, number];
    channels: number[];
    values: number[][];
  } | null>(null);
  let statsTimer: number | undefined;
  let statsBusy = false;
  let statsPending: { key: string; range: [number, number]; channels: number[] } | null = null;
  const runStatsQueue = async () => {
    if (statsBusy) return;
    statsBusy = true;
    try {
      while (statsPending) {
        const request = statsPending;
        statsPending = null;
        const values = await computeChannelStats(request.channels, request.range[0], request.range[1]);
        if (!statsPending) {
          statsData.set({
            key: request.key,
            range: request.range,
            channels: request.channels,
            values,
          });
        }
      }
    } finally {
      statsBusy = false;
      if (statsPending) void runStatsQueue();
    }
  };
  effect(() => {
    const request = statsRequest();
    clearTimeout(statsTimer);
    if (!request) {
      statsPending = null;
      return;
    }
    statsPending = request;
    statsTimer = setTimeout(() => {
      void runStatsQueue();
    }, 220);
  });
  effect(() => () => clearTimeout(statsTimer));

  const statsView = computed(() => {
    const request = statsRequest();
    if (!request) return null;
    const data = statsData();
    const ready = data !== null && data.key === request.key;
    const span = request.range[1] - request.range[0];
    return {
      loading: !ready,
      rangeLabel: `${formatTimeValue(request.range[0], span)} – ${formatTimeValue(request.range[1], span)}`,
      rows: ready
        ? data.channels.map((channel, index) => ({
            channel,
            values: data.values[index] ?? [],
          }))
        : [],
    };
  });

  const hoverInfo = computed<HoverInfo | null>(() => {
    const [x0, x1] = currentRange();
    return buildHoverInfo({
      frac: cursorFrac(),
      meta: meta(),
      dataLength: store.length(),
      plotWidth,
      plotHeight,
      lanes: lanes(),
      laneAtY,
      laneRanges: laneRanges(),
      lanePixelBounds,
      x0,
      x1,
      sample: sampleChannel,
    });
  });

  const overWaveform = computed(() => {
    const [x0, x1] = currentRange();
    return hitsWaveformEnvelope({
      frac: cursorFrac(),
      meta: meta(),
      plotWidth,
      plotHeight,
      lanes: lanes(),
      laneAtY,
      laneRanges: laneRanges(),
      lanePixelBounds,
      x0,
      x1,
      sample: sampleChannel,
      extent: (channel, time, halfSpan) => {
        const i0 = store.lowerBound(time - halfSpan);
        const i1 = store.upperBound(time + halfSpan);
        if (!(i1 > i0)) return [NaN, NaN];
        return store.extent(channel, i0, i1);
      },
    });
  });

  const markerLabel = computed(() => {
    if (!meta()) return "";
    const [x0, x1] = currentRange();
    return buildMarkerLabel(props.measurement(), channelLanes(), x0, x1);
  });

  const cursorLabel = computed(() => {
    const [x0, x1] = currentRange();
    return buildCursorLabel(lanes(), meta() !== null, x0, x1, hoverInfo(), markerLabel());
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
    if (overWaveform()) return "crosshair";
    return "grab";
  };

  return (
    <View
      testID="scope-chart"
      style={{
        flex: 1,
        flexDirection: "column",
        position: "relative",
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
                                style={{ fontSize: many ? 9 : 10, fontWeight: "500", color: token("muted-foreground") }}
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
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}
                  >
                    {laneRangeText(idx(), "max")}
                  </Text>
                  <Text
                    testID={`y-min-${idx() + 1}`}
                    class="text-muted-foreground"
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}
                  >
                    {laneRangeText(idx(), "min")}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View
          style={{ flex: 1, height: contentHeight(), position: "relative" }}
          onLayout={(e) => {
            plotWidthPx.set(e.bounds.size.width);
          }}
        >
          <Canvas
            style={{ ...FILL, pointerEvents: "none" }}
            draw={(cx, { width, height }) => {
              plotWidth = width;
              plotHeight = height;
              if (!(width > 0) || !(height > 0) || !meta()) return;
              drawWaveLanes(cx, width, height, {
                theme,
                meta,
                lanes,
                laneRanges,
                laneHeightsPx,
                laneAnim,
                displayRange,
                currentRange,
                interactive,
              });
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
              if (!(width > 0) || !(height > 0) || !meta()) return;
              drawScopeOverlay(cx, {
                width,
                height,
                theme,
                meta,
                measurement: () => props.measurement(),
                displayRange,
                currentRange,
                channelLanes,
                voltToY,
                boxSelection,
                hoverInfo,
              });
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
          drawSharedXAxis(cx, {
            width,
            theme,
            meta,
            gutterWidth,
            displayRange,
            currentRange,
          });
        }}
      />

      <If when={props.showStats()}>
        <View
          testID="auto-measure-panel"
          class="bg-card border border-border shadow-lg"
          style={{
            position: "absolute",
            right: 10,
            top: 10,
            width: 318,
            maxHeight: 420,
            flexDirection: "column",
            gap: 6,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 9,
            paddingBottom: 9,
            borderRadius: 10,
            overflow: "hidden",
            zIndex: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text class="text-card-foreground" style={{ fontSize: 12, fontWeight: "700" }}>
              自动测量
            </Text>
            <Text testID="auto-measure-range" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {statsView()?.rangeLabel ?? ""}
            </Text>
          </View>
          {statsView() === null || statsView()?.loading ? (
            <Text testID="auto-measure-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
              正在计算当前视图统计…
            </Text>
          ) : (
            <Scroll style={{ maxHeight: 330 }}>
              <View style={{ flexDirection: "column", gap: 6 }}>
                <Each of={statsView()?.rows ?? []} key={(row) => row.channel}>
                  {(row) => {
                    const r = row();
                    const values = r.values;
                    const name = props.channelNames()[r.channel] ?? CHANNELS[r.channel].name;
                    return (
                      <View
                        testID={`auto-measure-${r.channel}`}
                        style={{
                          flexDirection: "column",
                          gap: 1,
                          paddingBottom: 5,
                          borderBottomWidth: 1,
                          borderBottomColor: "rgba(127,127,127,0.14)",
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 4,
                              backgroundColor: CHANNELS[r.channel].color,
                            }}
                          />
                          <Text style={{ fontSize: 11, fontWeight: "700", color: CHANNELS[r.channel].color }}>
                            {CHANNELS[r.channel].label}
                          </Text>
                          <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
                            {name}
                          </Text>
                        </View>
                        <Text class="text-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                          {`Vpp ${formatStatVoltage(values[2])} · Vmax ${formatStatVoltage(values[1])} · Vmin ${formatStatVoltage(values[0])}`}
                        </Text>
                        <Text class="text-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                          {`Mean ${formatStatVoltage(values[3])} · RMS ${formatStatVoltage(values[4])}`}
                        </Text>
                        <Text class="text-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                          {`Freq ${formatFrequencyHz(values[5] ?? NaN)} · Duty ${
                            Number.isFinite(values[6]) ? `${(values[6] as number).toFixed(1)}%` : "—"
                          }`}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          )}
        </View>
      </If>
    </View>
  );
}
