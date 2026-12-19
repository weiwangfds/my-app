import {
  dataRevision,
  installWaveBackend,
  type OpenedWave,
  type WaveBackend,
  type WaveEngine,
} from "./waveEngine";

export type MathSlotConfig = {
  enabled: boolean;
  op: number;
  a: number;
  b: number;
};

export type ReferenceConfig = {
  enabled: boolean;
  path: string;
  channel: number;
};

export interface WebBackendOptions {
  /** API base URL, `/api` by default (same origin deployment). */
  apiBase?: string;
}

const DEFAULT_TOTAL_CHANNELS = 10;
const TRACE_CACHE_LIMIT = 192;
const VALUES_CACHE_LIMIT = 96;
const SAMPLE_CACHE_LIMIT = 512;
const EXTENT_CACHE_LIMIT = 128;

function errorFromBody(body: string, status: number): string {
  if (!body) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    // Use the raw body below.
  }
  return body.trim() || `HTTP ${status}`;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as T;
}

function putOldest<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
}

class WebWaveEngine implements WaveEngine {
  private readonly id: string;
  private readonly apiBase: string;
  private readonly rows: number;
  private readonly step: number;
  private readonly span: number;
  private readonly initialRanges: Array<[number, number]>;
  private readonly mathSlots: MathSlotConfig[];
  private referenceConfig: ReferenceConfig;
  private configVersion = 0;
  private disposed = false;
  private readonly traceCache = new Map<string, string>();
  private readonly tracePending = new Set<string>();
  private readonly valuesCache = new Map<string, number[]>();
  private readonly valuesPending = new Set<string>();
  private readonly sampleCache = new Map<string, number>();
  private readonly samplePending = new Set<string>();
  private readonly extentCache = new Map<string, [number, number]>();
  private readonly extentPending = new Set<string>();

  constructor(id: string, apiBase: string, values: number[]) {
    this.id = id;
    this.apiBase = apiBase;
    this.rows = Math.max(0, Math.floor(values[0] ?? 0));
    this.step = Number.isFinite(values[3]) && (values[3] ?? 0) > 0 ? values[3] : 0;
    this.span = Number.isFinite(values[2]) ? values[2] : 0;
    this.initialRanges = Array.from({ length: DEFAULT_TOTAL_CHANNELS }, (_, index) => {
      const min = values[5 + index * 2];
      const max = values[6 + index * 2];
      return [
        Number.isFinite(min) ? min : 0,
        Number.isFinite(max) ? max : 1,
      ] as [number, number];
    });
    this.mathSlots = [
      { enabled: false, op: 0, a: 0, b: 1 },
      { enabled: false, op: 0, a: 0, b: 1 },
    ];
    this.referenceConfig = { enabled: false, path: "", channel: 0 };
  }

  private url(path: string): string {
    return `${this.apiBase}/files/${encodeURIComponent(this.id)}/${path}`;
  }

  private configPayload(): { math: MathSlotConfig[]; reference: ReferenceConfig } {
    return {
      math: this.mathSlots.map((slot) => ({ ...slot })),
      reference: { ...this.referenceConfig },
    };
  }

  private configKey(): string {
    return `${this.configVersion}`;
  }

  private bump(): void {
    if (!this.disposed) dataRevision.update((value) => value + 1);
  }

  private indexForTime(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows, x / this.step));
  }

  length(): number {
    return this.rows;
  }

  lowerBound(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows, Math.ceil(x / this.step - 1e-9)));
  }

  upperBound(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return this.rows;
    return Math.max(0, Math.min(this.rows, Math.floor(x / this.step + 1e-9) + 1));
  }

  nearest(x: number): number {
    if (!(this.rows > 0)) return -1;
    if (!(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows - 1, Math.round(x / this.step)));
  }

  extent(channel: number, i0: number, i1: number): number[] {
    const base = this.initialRanges[channel] ?? [0, 1];
    const key = `${channel}|${i0}|${i1}|${this.configKey()}`;
    const cached = this.extentCache.get(key);
    if (cached) return cached;
    // Avoid flooding the API with per-hover-pixel extent checks; exact range
    // queries are useful for auto-range / large visible windows.
    const count = Math.abs(i1 - i0);
    const minSamples = Math.max(1, Math.floor(this.rows / 2000));
    if (!this.disposed && count >= minSamples && !this.extentPending.has(key)) {
      this.extentPending.add(key);
      void postJson<{ values: number[] }>(this.url("extent"), {
        channel,
        i0,
        i1,
        ...this.configPayload(),
      })
        .then((response) => {
          if (this.disposed) return;
          const lo = response.values[0];
          const hi = response.values[1];
          if (Number.isFinite(lo) && Number.isFinite(hi)) {
            putOldest(this.extentCache, key, [lo, hi], EXTENT_CACHE_LIMIT);
            this.bump();
          }
        })
        .catch(() => {})
        .finally(() => this.extentPending.delete(key));
    }
    return base;
  }

  y(): number {
    return NaN;
  }

  valuesAt(time: number): number[] {
    const key = `${time}|${this.configKey()}`;
    const cached = this.valuesCache.get(key);
    if (cached) return cached;
    if (!this.disposed && !this.valuesPending.has(key)) {
      this.valuesPending.add(key);
      void postJson<{ values: number[] }>(this.url("values-at"), {
        time,
        ...this.configPayload(),
      })
        .then((response) => {
          if (this.disposed) return;
          putOldest(this.valuesCache, key, response.values, VALUES_CACHE_LIMIT);
          this.bump();
        })
        .catch(() => {})
        .finally(() => this.valuesPending.delete(key));
    }
    return Array.from({ length: DEFAULT_TOTAL_CHANNELS }, () => NaN);
  }

  sample(channel: number, time: number): number {
    const key = `${channel}|${time}|${this.configKey()}`;
    const cached = this.sampleCache.get(key);
    if (cached !== undefined) return cached;
    if (!this.disposed && !this.samplePending.has(key)) {
      this.samplePending.add(key);
      void postJson<{ value: number }>(this.url("sample"), {
        channel,
        time,
        ...this.configPayload(),
      })
        .then((response) => {
          if (this.disposed) return;
          putOldest(this.sampleCache, key, response.value, SAMPLE_CACHE_LIMIT);
          this.bump();
        })
        .catch(() => {})
        .finally(() => this.samplePending.delete(key));
    }
    return NaN;
  }

  trace(channel: number, options: number[]): string {
    const key = `${channel}|${options.join(",")}|${this.configKey()}`;
    const cached = this.traceCache.get(key);
    if (cached !== undefined) return cached;
    if (!this.disposed && !this.tracePending.has(key)) {
      this.tracePending.add(key);
      void postJson<{ trace: string }>(this.url("trace"), {
        channel,
        opts: options,
        ...this.configPayload(),
      })
        .then((response) => {
          if (this.disposed) return;
          putOldest(this.traceCache, key, response.trace, TRACE_CACHE_LIMIT);
          this.bump();
        })
        .catch(() => {
          if (this.disposed) return;
          putOldest(this.traceCache, key, "", TRACE_CACHE_LIMIT);
          this.bump();
        })
        .finally(() => this.tracePending.delete(key));
    }
    return "";
  }

  async stats(channels: number[], x0: number, x1: number): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("stats"), {
      channels,
      x0,
      x1,
      ...this.configPayload(),
    });
    return response.values;
  }

  async spectrum(channel: number, x0: number, x1: number, window: number): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("spectrum"), {
      channel,
      x0,
      x1,
      window,
      ...this.configPayload(),
    });
    return response.values;
  }

  async triggerSearch(
    conditions: number[],
    logic: number,
    x0: number,
    x1: number,
  ): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("trigger"), {
      conditions,
      logic,
      x0,
      x1,
      ...this.configPayload(),
    });
    return response.values;
  }

  async histogram(channel: number, x0: number, x1: number, bins: number): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("histogram"), {
      channel,
      x0,
      x1,
      bins,
      ...this.configPayload(),
    });
    return response.values;
  }

  prefetch(): Promise<void> {
    return Promise.resolve();
  }

  setMathChannel(slot: number, enabled: number, op: number, a: number, b: number): void {
    const index = Math.round(slot);
    if (index < 0 || index >= this.mathSlots.length) return;
    this.mathSlots[index] = {
      enabled: Number.isFinite(enabled) && enabled !== 0,
      op: Number.isFinite(op) ? op : 0,
      a: Number.isFinite(a) ? a : 0,
      b: Number.isFinite(b) ? b : 0,
    };
    this.configVersion += 1;
    this.clearSyncCaches();
  }

  setReference(enabled: number, path: string, channel: number): void {
    this.referenceConfig = {
      enabled: Number.isFinite(enabled) && enabled !== 0 && path.length > 0,
      path: Number.isFinite(enabled) && enabled !== 0 ? path : "",
      channel: Number.isFinite(channel) ? channel : 0,
    };
    this.configVersion += 1;
    this.clearSyncCaches();
  }

  private clearSyncCaches(): void {
    this.traceCache.clear();
    this.valuesCache.clear();
    this.sampleCache.clear();
    this.extentCache.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clearSyncCaches();
    this.tracePending.clear();
    this.valuesPending.clear();
    this.samplePending.clear();
    this.extentPending.clear();
  }
}

export function createWebWaveBackend(options: WebBackendOptions = {}): WaveBackend {
  const apiBase = (options.apiBase ?? "/api").replace(/\/+$/, "");
  return {
    async open(path: string): Promise<OpenedWave> {
      const id = path.split(/[\\/]/).pop() ?? path;
      const response = await postJson<{ values: number[] }>(
        `${apiBase}/files/${encodeURIComponent(id)}/open`,
        {},
      );
      return {
        engine: new WebWaveEngine(id, apiBase, response.values),
        values: response.values,
        displayPath: id,
      };
    },
  };
}

export function installWebWaveBackend(options: WebBackendOptions = {}): void {
  installWaveBackend(createWebWaveBackend(options));
}

export interface WebFileInfo {
  name: string;
  size: number;
  mtimeMs: number;
}

export async function fetchWebFiles(apiBase = "/api"): Promise<WebFileInfo[]> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files`);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  const payload = (await response.json()) as { files?: WebFileInfo[] };
  return Array.isArray(payload.files) ? payload.files : [];
}

export async function uploadWebFile(apiBase: string, file: File, name: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const form = new FormData();
  form.append("file", file, name);
  const response = await fetch(`${base}/files/upload`, { method: "POST", body: form });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}

export async function fetchWebProgress(
  apiBase: string,
  name: string,
): Promise<{ status: string; progress: number; error: string | null }> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}/progress`);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as { status: string; progress: number; error: string | null };
}

export async function renameWebFile(apiBase: string, name: string, nextName: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: nextName }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}

export async function deleteWebFile(apiBase: string, name: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}
