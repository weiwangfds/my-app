import { computed, effect, Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { CHANNELS, channelColor, computeChannelEvents, formatTimeValue, mathRevision } from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "search-popout";
const KINDS = [
  { id: 0, key: "scope.eventRising" },
  { id: 1, key: "scope.eventFalling" },
  { id: 2, key: "scope.eventPositivePulse" },
  { id: 3, key: "scope.eventNegativePulse" },
] as const;

export interface SearchPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  range: Accessor<[number, number]>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onJump: (time: number, width: number) => void;
  onOpenChange?: (open: boolean) => void;
}

interface SearchRequest {
  channel: number;
  kind: number;
  range: [number, number];
  key: string;
}

export function SearchPanel(props: SearchPanelProps) {
  const channel = signal(0);
  const kind = signal(0);
  const data = signal<{ key: string; values: number[] } | null>(null);
  const activeChannel = computed(() => {
    const visible = props.visibleChannels();
    const current = channel();
    if (visible[current]) return current;
    const first = visible.findIndex(Boolean);
    return first >= 0 ? first : current;
  });
  const request = computed<SearchRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const [x0, x1] = props.range();
    if (!(x1 > x0)) return null;
    const ch = activeChannel();
    const eventKind = kind();
    const revision = mathRevision();
    return {
      channel: ch,
      kind: eventKind,
      range: [x0, x1],
      key: `${x0}|${x1}|${ch}|${eventKind}|${revision}`,
    };
  });

  let timer: number | undefined;
  let busy = false;
  let pending: SearchRequest | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const values = await computeChannelEvents(job.channel, job.range[0], job.range[1], job.kind);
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

  const view = computed(() => {
    const job = request();
    if (!job) return null;
    const current = data();
    if (!current || current.key !== job.key || current.values.length < 1) {
      return { loading: true, job, truncated: false, events: [] as { index: number; time: number; width: number }[] };
    }
    const values = current.values;
    const truncated = values[0] === 1;
    const events: { index: number; time: number; width: number }[] = [];
    for (let i = 1; i + 1 < values.length; i += 2) {
      events.push({ index: (i - 1) / 2, time: values[i], width: values[i + 1] });
    }
    return { loading: false, job, truncated, events };
  });

  const summary = computed(() => {
    const v = view();
    if (!v) return "";
    if (v.loading) return t("scope.calculating");
    return t("scope.searchCount", { count: `${v.events.length}${v.truncated ? "+" : ""}` });
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <SearchPanel
            open={props.open}
            mode="window"
            range={props.range}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
            onJump={props.onJump}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.search"),
          defaultSize: { width: 380, height: 420 },
          minSize: { width: 280, height: 240 },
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
      title={t("scope.search")}
      testID={props.mode === "window" ? "search-window" : "search-panel"}
      container={props.container}
      defaultWidth={360}
      defaultHeight={420}
      minWidth={280}
      minHeight={240}
      headerExtra={() => (
        <Text testID="search-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {summary()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => {
        const v = view();
        return (
          <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
              <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
                {t("viewer.channels")}
              </Text>
              <Each of={CHANNELS.map((_, index) => index).filter((index) => props.visibleChannels()[index])}>
                {(index) => {
                  const idx = index();
                  const active = () => activeChannel() === idx;
                  return (
                    <View
                      role="button"
                      testID={`search-channel-${idx}`}
                      accessibilityLabel={`${CHANNELS[idx].label} ${t("viewer.channels")}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => channel.set(idx)}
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
                {t("scope.searchKind")}
              </Text>
              <Each of={KINDS}>
                {(item) => {
                  const option = item();
                  const active = () => kind() === option.id;
                  return (
                    <View
                      role="button"
                      testID={`search-kind-${option.id}`}
                      accessibilityLabel={t(option.key)}
                      accessibilityState={{ selected: active() }}
                      onPress={() => kind.set(option.id)}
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
                        {t(option.key)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>

            {!v || v.loading ? (
              <Text testID="search-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
                {t("scope.calculating")}
              </Text>
            ) : v.events.length === 0 ? (
              <Text testID="search-empty" class="text-muted-foreground" style={{ fontSize: 11 }}>
                {t("scope.noEvents")}
              </Text>
            ) : (
              <Scroll style={{ flex: 1 }}>
                <View style={{ flexDirection: "column", gap: 2 }}>
                  <Each of={v.events} key={(event) => event.index}>
                    {(item) => {
                      const event = item();
                      const span = v.job.range[1] - v.job.range[0];
                      return (
                        <View
                          role="button"
                          testID={`search-event-${event.index}`}
                          accessibilityLabel={`${t("scope.search")} ${event.index + 1} ${formatTimeValue(event.time, span)}`}
                          onPress={() => props.onJump(event.time, event.width)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                            paddingLeft: 6,
                            paddingRight: 6,
                            paddingTop: 4,
                            paddingBottom: 4,
                            borderRadius: 5,
                            cursor: "pointer",
                            backgroundColor: "rgba(127,127,127,0.04)",
                          }}
                          hoverStyle={{ backgroundColor: "rgba(127,127,127,0.12)" }}
                          activeStyle={{ opacity: 0.75 }}
                        >
                          <Text class="text-muted-foreground" style={{ fontSize: 10, width: 30, color: token("muted-foreground") }}>
                            {`#${event.index + 1}`}
                          </Text>
                          <Text class="text-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                            {formatTimeValue(event.time, span)}
                          </Text>
                          <If when={v.job.kind >= 2}>
                            <Text class="text-muted-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}>
                              {`Δt ${formatTimeValue(event.width, span)}`}
                            </Text>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            )}
          </View>
        );
      }}
    />
  );
}
