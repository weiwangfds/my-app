import { formatTimeValue, type AnnotationBox, type AnnotationState, type WaveAnnotation } from "../scopeData";

export const ANNOTATION_COLORS = ["#f59e0b", "#22d3ee", "#a78bfa", "#34d399", "#fb7185", "#60a5fa"];
export const ANNOTATION_STORAGE_PREFIX = "waveform-annotations:";

export function emptyAnnotationState(): AnnotationState {
  return { items: [], nextId: 1 };
}

export function annotationStorageKey(path: string): string {
  return `${ANNOTATION_STORAGE_PREFIX}${path}`;
}

export function serializeAnnotationState(state: AnnotationState): string {
  return JSON.stringify({ items: state.items, nextId: state.nextId });
}

export function parseAnnotationState(raw: string | null): AnnotationState {
  if (!raw) return emptyAnnotationState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyAnnotationState();
  }
  if (!parsed || typeof parsed !== "object") return emptyAnnotationState();
  const source = parsed as { items?: unknown; nextId?: unknown };
  const rawItems = Array.isArray(source.items) ? source.items : [];
  const items: WaveAnnotation[] = [];
  const seen = new Set<number>();
  let maxId = 0;
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "number" && Number.isFinite(item.id) ? Math.floor(item.id) : NaN;
    const text = typeof item.text === "string" ? item.text.trim() : "";
    const time = typeof item.time === "number" && Number.isFinite(item.time) ? item.time : NaN;
    const endRaw = item.endTime;
    const endTime =
      typeof endRaw === "number" && Number.isFinite(endRaw) && endRaw > time ? endRaw : null;
    let box: AnnotationBox | null = null;
    if (endTime !== null && item.box && typeof item.box === "object") {
      const rawBox = item.box as Record<string, unknown>;
      const rawY0 = typeof rawBox.y0 === "number" && Number.isFinite(rawBox.y0) ? rawBox.y0 : NaN;
      const rawY1 = typeof rawBox.y1 === "number" && Number.isFinite(rawBox.y1) ? rawBox.y1 : NaN;
      if (Number.isFinite(rawY0) && Number.isFinite(rawY1)) {
        const y0 = Math.max(0, Math.min(1, Math.min(rawY0, rawY1)));
        const y1 = Math.max(0, Math.min(1, Math.max(rawY0, rawY1)));
        if (y1 > y0) box = { y0, y1 };
      }
    }
    const color =
      typeof item.color === "string" && /^#[0-9a-fA-F]{6}$/.test(item.color)
        ? item.color
        : ANNOTATION_COLORS[0];
    if (!(id > 0) || seen.has(id) || !text || !Number.isFinite(time) || time < 0) continue;
    seen.add(id);
    maxId = Math.max(maxId, id);
    items.push({ id, text, time, endTime, box, color });
  }
  items.sort((a, b) => a.time - b.time || a.id - b.id);
  const nextRaw = typeof source.nextId === "number" && Number.isFinite(source.nextId) ? Math.floor(source.nextId) : 1;
  return { items, nextId: Math.max(1, nextRaw, maxId + 1) };
}

export function annotationTimeLabel(annotation: WaveAnnotation, spanUs: number): string {
  if (annotation.endTime !== null && annotation.endTime > annotation.time) {
    return `${formatTimeValue(annotation.time, spanUs)} – ${formatTimeValue(annotation.endTime, spanUs)}`;
  }
  return formatTimeValue(annotation.time, spanUs);
}

export function visibleAnnotations(state: AnnotationState, x0: number, x1: number): WaveAnnotation[] {
  if (!(x1 > x0)) return [];
  return state.items.filter((annotation) => {
    const end = annotation.endTime !== null && annotation.endTime > annotation.time ? annotation.endTime : annotation.time;
    return end >= x0 && annotation.time <= x1;
  });
}

export interface AnnotationHitInput {
  x: number;
  y: number;
  plotWidth: number;
  plotHeight: number;
  state: AnnotationState;
  x0: number;
  x1: number;
}

export function hitTestAnnotation(input: AnnotationHitInput): WaveAnnotation | null {
  const { x, y, plotWidth, plotHeight, state, x0, x1 } = input;
  const span = x1 - x0;
  if (!(span > 0) || !(plotWidth > 0) || !state.items.length) return null;
  const xOf = (time: number) => ((time - x0) / span) * plotWidth;
  let best: WaveAnnotation | null = null;
  let bestDistance = Infinity;
  for (const annotation of state.items) {
    const startX = xOf(annotation.time);
    const isRange = annotation.endTime !== null && annotation.endTime > annotation.time;
    const endX = isRange ? xOf(annotation.endTime as number) : startX;
    const left = Math.min(startX, endX);
    const right = Math.max(startX, endX);
    if (right < -8 || left > plotWidth + 8) continue;
    let distance = Math.abs(x - startX);
    if (annotation.box) {
      const top = annotation.box.y0 * plotHeight;
      const bottom = annotation.box.y1 * plotHeight;
      const dx = x < left ? left - x : x > right ? x - right : 0;
      const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
      if ((x >= left && x <= right && y >= top && y <= bottom) || (dx <= 8 && dy <= 8)) {
        distance = Math.max(dx, dy);
      } else {
        continue;
      }
    } else if (isRange) {
      distance = x >= left && x <= right ? 0 : Math.min(Math.abs(x - left), Math.abs(x - right));
    }
    if (distance <= 8 && distance < bestDistance) {
      bestDistance = distance;
      best = annotation;
    }
  }
  return best;
}
