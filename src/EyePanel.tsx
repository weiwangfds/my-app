import { Canvas, computed, effect, Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  CHANNELS,
  channelColor,
  computeEye,
  formatFrequencyHz,
  formatTimeAdaptive,
  meta,
} from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "eye-popout";
const UNIT_FACTORS = [0.001, 1, 1000];
const UNIT_LABELS = ["ns", "µs", "ms"];

const eyeGlobal = signal(true);
const eyeAuto = signal(true);
const eyeChannel = signal(0);
const eyeThresholdDraft = signal("0.5");
const eyePeriodDraft = signal("50");
const eyePeriodUnit = signal(1);

export interface EyePanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  range: Accessor<[number, number]>;
  fullRange: Accessor<[number, number]>;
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

interface EyeRecord {
  index: number;
  period: number;
  frequency: number;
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

interface EyeView {
  loading: boolean;
  noData: boolean;
  channel: number;
  eyes: EyeRecord[];
}

function sampleRange(samples: number[]): { yMin: number; yMax: number } {
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const value of samples) {
    if (Number.isFinite(value)) {
      yMin = Math.min(yMin, value);
      yMax = Math.max(yMax, value);
    }
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return { yMin: -1, yMax: 1 };
  if (yMax - yMin < 1e-9) return { yMin: yMin - 0.5, yMax: yMax + 0.5 };
  const pad = (yMax - yMin) * 0.08;
  return { yMin: yMin - pad, yMax: yMax + pad };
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

  const manualPeriodUs = computed(() => {
    const value = Number(eyePeriodDraft());
    if (!eyePeriodDraft().trim() || !Number.isFinite(value) || !(value > 0)) return null;
    return value * (UNIT_FACTORS[eyePeriodUnit()] ?? 1);
  });

  const parsed = computed(() => {
    const threshold = Number(eyeThresholdDraft());
    if (!eyeThresholdDraft().trim() || !Number.isFinite(threshold)) return null;
    if (eyeAuto()) {
      return { channel: activeChannel(), threshold, period: 0 };
    }
    const period = manualPeriodUs();
    if (period === null) return null;
    return { channel: activeChannel(), threshold, period };
  });
  const invalid = computed(() => parsed() === null);

  const request = computed<EyeRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const current = parsed();
    if (!current) return null;
    const [x0, x1] = eyeGlobal() ? props.fullRange() : props.range();
    if (!(x1 > x0)) return null;
    return {
      channel: current.channel,
      threshold: current.threshold,
      period: current.period,
      range: [x0, x1],
      key: `${current.channel}|${current.threshold}|${current.period}|${x0}|${x1}|${eyeGlobal()}`,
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
    if (!current || current.key !== job.key) {
      return { loading: true, noData: false, channel: job.channel, eyes: [] };
    }
    const values = current.values;
    if (values.length < 1) {
      return { loading: false, noData: true, channel: job.channel, eyes: [] };
    }
    const count = Math.max(0, Math.round(values[0] ?? 0));
    if (count === 0) {
      return { loading: false, noData: true, channel: job.channel, eyes: [] };
    }
    const metaRange = meta()?.ranges[job.channel];
    const fixedRange =
      metaRange && Number.isFinite(metaRange.min) && Number.isFinite(metaRange.max) && metaRange.max > metaRange.min
        ? { yMin: metaRange.min, yMax: metaRange.max }
        : null;
    const eyes: EyeRecord[] = [];
    let cursor = 1;
    for (let index = 0; index < count; index++) {
      if (cursor + 8 > values.length) break;
      const period = values[cursor];
      const frequency = values[cursor + 1];
      const rmsJitter = values[cursor + 2];
      const ppJitter = values[cursor + 3];
      const eyeHeight = values[cursor + 4];
      const eyeWidth = values[cursor + 5];
      const traceCount = Math.max(0, Math.round(values[cursor + 6]));
      const pointCount = Math.max(0, Math.round(values[cursor + 7]));
      cursor += 8;
      const sampleCount = Math.min(values.length - cursor, traceCount * pointCount);
      const samples = values.slice(cursor, cursor + sampleCount);
      cursor += sampleCount;
      if (!(sampleCount > 0) || !(traceCount > 0) || !(pointCount > 0)) continue;
      const y = fixedRange ?? sampleRange(samples);
      eyes.push({
        index: eyes.length,
        period,
        frequency,
        rmsJitter,
        ppJitter,
        eyeHeight,
        eyeWidth,
        traceCount,
        pointCount,
        samples,
        yMin: y.yMin,
        yMax: y.yMax,
      });
    }
    return {
      loading: false,
      noData: eyes.length === 0,
      channel: job.channel,
      eyes,
    };
  });

  const summary = computed(() => {
    if (invalid()) return "—";
    const v = view();
    if (!v) return "";
    if (v.loading) return t("scope.calculating");
    if (v.noData) return "—";
    if (v.eyes.length === 1) {
      return t("scope.eyeTraces", { count: `${v.eyes[0]?.traceCount ?? 0}` });
    }
    const traces = v.eyes.reduce((sum, eye) => sum + eye.traceCount, 0);
    return t("scope.eyeMultiSummary", { eyes: v.eyes.length, traces });
  });

  const autoFrequency = computed(() => {
    const v = view();
    if (!v) return "";
    if (v.loading) return t("scope.calculating");
    if (v.noData || !v.eyes.length) return "—";
    return v.eyes.map((eye) => formatFrequencyHz(eye.frequency)).join(" / ");
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <EyePanel
            open={props.open}
            mode="window"
            range={props.range}
            fullRange={props.fullRange}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.eye"),
          defaultSize: { width: 560, height: 600 },
          minSize: { width: 420, height: 360 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  const optionButton = (
    testID: string,
    label: string,
    active: () => boolean,
    onPress: () => void,
  ) => (
    <View
      role="button"
      testID={testID}
      accessibilityLabel={label}
      accessibilityState={{ selected: active() }}
      onPress={onPress}
      style={{
        paddingLeft: 7,
        paddingRight: 7,
        paddingTop: 3,
        paddingBottom: 3,
        borderRadius: 5,
        cursor: "pointer",
        borderWidth: 1,
        borderColor: active() ? "#3b82f6" : "rgba(127,127,127,0.18)",
        backgroundColor: active() ? "#3b82f6" : "rgba(127,127,127,0.06)",
      }}
    >
      <Text
        style={{
          fontSize: 10,
          fontWeight: active() ? "700" : "500",
          color: active() ? "#ffffff" : token("muted-foreground"),
        }}
      >
        {label}
      </Text>
    </View>
  );

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.eye")}
      testID={props.mode === "window" ? "eye-window" : "eye-panel"}
      container={props.container}
      defaultWidth={560}
      defaultHeight={600}
      minWidth={420}
      minHeight={360}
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

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.histogramScope")}
            </Text>
            {optionButton(
              "eye-scope-visible",
              t("scope.histogramVisible"),
              () => !eyeGlobal(),
              () => eyeGlobal.set(false),
            )}
            {optionButton(
              "eye-scope-global",
              t("scope.histogramGlobal"),
              () => eyeGlobal(),
              () => eyeGlobal.set(true),
            )}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.eyeThreshold")}
            </Text>
            <Input
              testID="eye-threshold"
              class="text-foreground border border-border bg-background"
              defaultValue={eyeThresholdDraft()}
              onChange={(event) => eyeThresholdDraft.set(event.value)}
              style={{ width: 58, height: 24, paddingLeft: 6, paddingRight: 6, fontSize: 10, borderRadius: 5 }}
            />
            {optionButton(
              "eye-mode-auto",
              t("scope.eyeAuto"),
              () => eyeAuto(),
              () => eyeAuto.set(true),
            )}
            {optionButton(
              "eye-mode-manual",
              t("scope.eyeManual"),
              () => !eyeAuto(),
              () => eyeAuto.set(false),
            )}
            <Input
              testID="eye-period"
              class="text-foreground border border-border bg-background"
              defaultValue={eyePeriodDraft()}
              onChange={(event) => {
                eyePeriodDraft.set(event.value);
                eyeAuto.set(false);
              }}
              style={{ width: 66, height: 24, paddingLeft: 6, paddingRight: 6, fontSize: 10, borderRadius: 5 }}
            />
            <Each of={UNIT_LABELS}>
              {(label, index) => {
                const unit = index();
                return optionButton(
                  `eye-unit-${unit}`,
                  label(),
                  () => eyePeriodUnit() === unit,
                  () => {
                    eyePeriodUnit.set(unit);
                    eyeAuto.set(false);
                  },
                );
              }}
            </Each>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.eyeAutoFrequency")}
            </Text>
            <Text
              testID="eye-auto-frequency"
              class="text-foreground"
              style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}
            >
              {eyeAuto() ? autoFrequency() : "—"}
            </Text>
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
                  paddingTop: 3,
                  paddingBottom: 3,
                  borderRadius: 5,
                  backgroundColor: "rgba(127,127,127,0.06)",
                  alignItems: "center",
                }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 9, color: token("muted-foreground") }}>
                  {label}
                </Text>
                <Text class="text-foreground" style={{ fontSize: 10, fontWeight: "700", color: token("foreground") }}>
                  {value}
                </Text>
              </View>
            );
            return (
              <Scroll style={{ flex: 1 }}>
                <View style={{ flexDirection: "column", gap: 8 }}>
                  <Each of={v.eyes} key={(eye) => `${eye.index}:${eye.period}`}>
                    {(item) => {
                      const eye = item();
                      return (
                        <View style={{ flexDirection: "column", gap: 4 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <Text
                              testID={`eye-title-${eye.index}`}
                              class="text-foreground"
                              style={{ fontSize: 11, fontWeight: "700", color: token("foreground") }}
                            >
                              {formatFrequencyHz(eye.frequency)}
                            </Text>
                            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
                              {formatTimeAdaptive(eye.period)}
                            </Text>
                            <Text
                              class="text-muted-foreground"
                              style={{ marginLeft: "auto", fontSize: 10, color: token("muted-foreground") }}
                            >
                              {t("scope.eyeTraces", { count: eye.traceCount })}
                            </Text>
                          </View>
                          <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
                            {stat(`eye-stat-rms-${eye.index}`, t("scope.eyeRmsJitter"), `${eye.rmsJitter.toFixed(3)} µs`)}
                            {stat(`eye-stat-pp-${eye.index}`, t("scope.eyePpJitter"), `${eye.ppJitter.toFixed(3)} µs`)}
                            {stat(`eye-stat-height-${eye.index}`, t("scope.eyeHeight"), eye.eyeHeight.toFixed(3))}
                            {stat(`eye-stat-width-${eye.index}`, t("scope.eyeWidth"), `${eye.eyeWidth.toFixed(2)} µs`)}
                          </View>
                          <Canvas
                            testID={`eye-canvas-${eye.index}`}
                            role="image"
                            accessibilityLabel={`${t("scope.eye")} ${formatFrequencyHz(eye.frequency)}`}
                            style={{ height: 178, width: "100%" }}
                            draw={(cx, { width, height }) => {
                              const theme = props.theme();
                              if (!(width > 0) || !(height > 0)) return;
                              const dark = isDark(theme);
                              const padLeft = 44;
                              const padRight = 12;
                              const padTop = 10;
                              const padBottom = 24;
                              const plotW = width - padLeft - padRight;
                              const plotH = height - padTop - padBottom;
                              if (!(plotW > 0) || !(plotH > 0)) return;
                              const { yMin, yMax, period, traceCount, pointCount, samples } = eye;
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
                                cx.fillText(
                                  formatTimeAdaptive(fraction * period * 2),
                                  x,
                                  padTop + plotH + 5,
                                );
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
                              const color = channelColor(v.channel, dark);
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
                    }}
                  </Each>
                </View>
              </Scroll>
            );
          })()}
        </View>
      )}
    />
  );
}
