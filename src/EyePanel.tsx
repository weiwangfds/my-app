import { Canvas, computed, effect, signal, Text, token, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  CHANNELS,
  channelColor,
  computeEye,
  formatTimeAdaptive,
  meta,
} from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "eye-popout";

const eyeChannel = signal(0);
const eyeThresholdDraft = signal("0.5");
const eyePeriodDraft = signal("50");

export interface EyePanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  range: Accessor<[number, number]>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onOpenChange?: (open: boolean) => void;
}

interface EyeRequest {
  channel: number;
  threshold: number;
  period: number;
  range: [number, number];
  key: string;
}

interface EyeView {
  loading: boolean;
  noData: boolean;
  channel: number;
  period: number;
  rmsJitter: number;
  ppJitter: number;
  eyeHeight: number;
  eyeWidth: number;
  traceCount: number;
  pointCount: number;
  samples: number[];
  yMin: number;
  yMax: number;
}

export function EyePanel(props: EyePanelProps) {
  const data = signal<{ key: string; values: number[] } | null>(null);

  const activeChannel = computed(() => {
    const visible = props.visibleChannels();
    const current = eyeChannel();
    if (visible[current]) return current;
    const first = visible.findIndex(Boolean);
    return first >= 0 ? first : current;
  });

  const parsed = computed(() => {
    const threshold = Number(eyeThresholdDraft());
    const period = Number(eyePeriodDraft());
    if (
      !eyeThresholdDraft().trim() ||
      !eyePeriodDraft().trim() ||
      !Number.isFinite(threshold) ||
      !Number.isFinite(period) ||
      !(period > 0)
    ) {
      return null;
    }
    return { channel: activeChannel(), threshold, period };
  });
  const invalid = computed(() => parsed() === null);

  const request = computed<EyeRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const current = parsed();
    if (!current) return null;
    const [x0, x1] = props.range();
    if (!(x1 > x0)) return null;
    return {
      channel: current.channel,
      threshold: current.threshold,
      period: current.period,
      range: [x0, x1],
      key: `${current.channel}|${current.threshold}|${current.period}|${x0}|${x1}`,
    };
  });

  let timer: number | undefined;
  let busy = false;
  let pending: EyeRequest | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const values = await computeEye(
          job.channel,
          job.threshold,
          job.period,
          job.range[0],
          job.range[1],
        );
        if (!pending) data.set({ key: job.key, values });
      }
    } finally {
      busy = false;
      if (pending) void runQueue();
    }
  };
  effect(() => {
    const job = request();
    clearTimeout(timer);
    if (!job) {
      pending = null;
      return;
    }
    pending = job;
    timer = setTimeout(() => {
      void runQueue();
    }, 180);
  });
  effect(() => () => clearTimeout(timer));
  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const view = computed<EyeView | null>(() => {
    const job = request();
    if (!job) return null;
    const current = data();
    if (!current || current.key !== job.key || current.values.length < 1) {
      return {
        loading: true,
        noData: false,
        channel: job.channel,
        period: job.period,
        rmsJitter: NaN,
        ppJitter: NaN,
        eyeHeight: NaN,
        eyeWidth: NaN,
        traceCount: 0,
        pointCount: 0,
        samples: [],
        yMin: -1,
        yMax: 1,
      };
    }
    const values = current.values;
    if (values.length < 7) {
      return {
        loading: false,
        noData: true,
        channel: job.channel,
        period: job.period,
        rmsJitter: NaN,
        ppJitter: NaN,
        eyeHeight: NaN,
        eyeWidth: NaN,
        traceCount: 0,
        pointCount: 0,
        samples: [],
        yMin: -1,
        yMax: 1,
      };
    }
    const period = values[0];
    const traceCount = Math.max(0, Math.round(values[5]));
    const pointCount = Math.max(0, Math.round(values[6]));
    const sampleCount = Math.min(values.length - 7, traceCount * pointCount);
    const samples = values.slice(7, 7 + sampleCount);
    let yMin = meta()?.ranges[job.channel]?.min ?? Number.POSITIVE_INFINITY;
    let yMax = meta()?.ranges[job.channel]?.max ?? Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || !(yMax > yMin)) {
      yMin = Number.POSITIVE_INFINITY;
      yMax = Number.NEGATIVE_INFINITY;
      for (const value of samples) {
        if (Number.isFinite(value)) {
          yMin = Math.min(yMin, value);
          yMax = Math.max(yMax, value);
        }
      }
      if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
        yMin = -1;
        yMax = 1;
      } else if (yMax - yMin < 1e-9) {
        yMin -= 0.5;
        yMax += 0.5;
      } else {
        const pad = (yMax - yMin) * 0.08;
        yMin -= pad;
        yMax += pad;
      }
    }
    return {
      loading: false,
      noData: traceCount === 0 || pointCount === 0 || sampleCount === 0,
      channel: job.channel,
      period,
      rmsJitter: values[1],
      ppJitter: values[2],
      eyeHeight: values[3],
      eyeWidth: values[4],
      traceCount,
      pointCount,
      samples,
      yMin,
      yMax,
    };
  });

  const summary = computed(() => {
    if (invalid()) return "—";
    const v = view();
    if (!v) return "";
    if (v.loading) return t("scope.calculating");
    if (v.noData) return "—";
    return t("scope.eyeTraces", { count: `${v.traceCount}` });
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <EyePanel
            open={props.open}
            mode="window"
            range={props.range}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.eye"),
          defaultSize: { width: 540, height: 560 },
          minSize: { width: 400, height: 340 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.eye")}
      testID={props.mode === "window" ? "eye-window" : "eye-panel"}
      container={props.container}
      defaultWidth={540}
      defaultHeight={560}
      minWidth={400}
      minHeight={340}
      headerExtra={() => (
        <Text
          testID="eye-summary"
          class="text-muted-foreground"
          style={{ fontSize: 10, color: token("muted-foreground") }}
        >
          {summary()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.eyeChannel")}
            </Text>
            <Each of={CHANNELS.map((_, index) => index).filter((index) => props.visibleChannels()[index])}>
              {(index) => {
                const idx = index();
                const active = () => activeChannel() === idx;
                return (
                  <View
                    role="button"
                    testID={`eye-channel-${idx}`}
                    accessibilityLabel={`${CHANNELS[idx].label} ${t("scope.eyeChannel")}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => eyeChannel.set(idx)}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 7,
                      paddingTop: 3,
                      paddingBottom: 3,
                      borderRadius: 5,
                      cursor: "pointer",
                      borderWidth: 1,
                      borderColor: active() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.18)",
                      backgroundColor: active() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.06)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: "700",
                        color: active() ? "#ffffff" : token("foreground"),
                      }}
                    >
                      {CHANNELS[idx].label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.eyeThreshold")}
            </Text>
            <Input
              testID="eye-threshold"
              class="text-foreground border border-border bg-background"
              defaultValue={eyeThresholdDraft()}
              onChange={(event) => eyeThresholdDraft.set(event.value)}
              style={{ width: 64, height: 24, paddingLeft: 6, paddingRight: 6, fontSize: 10, borderRadius: 5 }}
            />
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.eyePeriod")}
            </Text>
            <Input
              testID="eye-period"
              class="text-foreground border border-border bg-background"
              defaultValue={eyePeriodDraft()}
              onChange={(event) => eyePeriodDraft.set(event.value)}
              style={{ width: 72, height: 24, paddingLeft: 6, paddingRight: 6, fontSize: 10, borderRadius: 5 }}
            />
          </View>

          {invalid() ? (
            <Text testID="eye-invalid" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {t("scope.eyeInvalid")}
            </Text>
          ) : (() => {
            const v = view();
            if (!v || v.loading) {
              return (
                <Text testID="eye-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
                  {t("scope.calculating")}
                </Text>
              );
            }
            if (v.noData) {
              return (
                <Text testID="eye-empty" class="text-muted-foreground" style={{ fontSize: 11 }}>
                  {t("scope.eyeNoData")}
                </Text>
              );
            }
            const stat = (testID: string, label: string, value: string) => (
              <View
                testID={testID}
                style={{
                  flexDirection: "column",
                  gap: 1,
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 4,
                  paddingBottom: 4,
                  borderRadius: 5,
                  backgroundColor: "rgba(127,127,127,0.06)",
                  alignItems: "center",
                }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 9, color: token("muted-foreground") }}>
                  {label}
                </Text>
                <Text class="text-foreground" style={{ fontSize: 11, fontWeight: "700", color: token("foreground") }}>
                  {value}
                </Text>
              </View>
            );
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
                <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                  {stat("eye-stat-rms", t("scope.eyeRmsJitter"), `${v.rmsJitter.toFixed(3)} µs`)}
                  {stat("eye-stat-pp", t("scope.eyePpJitter"), `${v.ppJitter.toFixed(3)} µs`)}
                  {stat("eye-stat-height", t("scope.eyeHeight"), v.eyeHeight.toFixed(3))}
                  {stat("eye-stat-width", t("scope.eyeWidth"), `${v.eyeWidth.toFixed(2)} µs`)}
                </View>
                <Canvas
                  testID="eye-canvas"
                  role="image"
                  accessibilityLabel={t("scope.eye")}
                  style={{ flex: 1, width: "100%", minHeight: 160 }}
                  draw={(cx, { width, height }) => {
                    const current = view();
                    const theme = props.theme();
                    if (!current || current.loading || current.noData) return;
                    const dark = isDark(theme);
                    const padLeft = 44;
                    const padRight = 12;
                    const padTop = 10;
                    const padBottom = 24;
                    const plotW = width - padLeft - padRight;
                    const plotH = height - padTop - padBottom;
                    if (!(plotW > 0) || !(plotH > 0)) return;
                    const { yMin, yMax, period, traceCount, pointCount, samples } = current;
                    const ySpan = yMax - yMin;
                    if (!(ySpan > 0)) return;
                    cx.font = `${theme.fontSize}px ${theme.fontFamily}`;
                    cx.lineWidth = 1;
                    cx.strokeStyle = theme.grid;
                    cx.fillStyle = theme.muted;
                    cx.textBaseline = "middle";
                    cx.textAlign = "right";
                    for (let i = 0; i <= 4; i++) {
                      const y = Math.round(padTop + (i / 4) * plotH) + 0.5;
                      cx.beginPath();
                      cx.moveTo(padLeft, y);
                      cx.lineTo(padLeft + plotW, y);
                      cx.stroke();
                      const value = yMax - (i / 4) * ySpan;
                      cx.fillText(value.toFixed(2), padLeft - 6, y);
                    }
                    cx.textAlign = "center";
                    cx.textBaseline = "top";
                    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
                      const x = Math.round(padLeft + fraction * plotW) + 0.5;
                      cx.beginPath();
                      cx.moveTo(x, padTop);
                      cx.lineTo(x, padTop + plotH);
                      cx.stroke();
                      const label = formatTimeAdaptive(fraction * period * 2);
                      cx.fillText(label, x, padTop + plotH + 5);
                    }
                    cx.strokeStyle = dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.22)";
                    for (const fraction of [0.25, 0.75]) {
                      const x = Math.round(padLeft + fraction * plotW) + 0.5;
                      cx.setLineDash([4, 3]);
                      cx.beginPath();
                      cx.moveTo(x, padTop);
                      cx.lineTo(x, padTop + plotH);
                      cx.stroke();
                      cx.setLineDash([]);
                    }
                    const color = channelColor(current.channel, dark);
                    cx.strokeStyle = color;
                    cx.globalAlpha = 0.32;
                    cx.lineWidth = 1;
                    for (let trace = 0; trace < traceCount; trace++) {
                      const offset = trace * pointCount;
                      if (offset + pointCount > samples.length) break;
                      let started = false;
                      cx.beginPath();
                      for (let point = 0; point < pointCount; point++) {
                        const value = samples[offset + point];
                        if (!Number.isFinite(value)) {
                          started = false;
                          continue;
                        }
                        const x = padLeft + (point / (pointCount - 1)) * plotW;
                        const y = padTop + ((yMax - value) / ySpan) * plotH;
                        if (!started) {
                          cx.moveTo(x, y);
                          started = true;
                        } else {
                          cx.lineTo(x, y);
                        }
                      }
                      cx.stroke();
                    }
                    cx.globalAlpha = 1;
                  }}
                />
              </View>
            );
          })()}
        </View>
      )}
    />
  );
}
