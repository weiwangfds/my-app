import { computed, effect, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { CHANNELS, MAX_CHANNELS, channelColor } from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "math-popout";
const OPS = [
  { id: 0, label: "+" },
  { id: 1, label: "−" },
  { id: 2, label: "×" },
  { id: 3, label: "÷" },
  { id: 4, label: "−A" },
  { id: 5, label: "|A|" },
  { id: 6, label: "A²" },
] as const;

export interface MathPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  enabled: Accessor<boolean>;
  op: Accessor<number>;
  a: Accessor<number>;
  b: Accessor<number>;
  container: Accessor<FloatingPanelBounds>;
  theme: Accessor<ChartTheme>;
  onOpenChange?: (open: boolean) => void;
  onEnabledChange: (enabled: boolean) => void;
  onOpChange: (op: number) => void;
  onAChange: (channel: number) => void;
  onBChange: (channel: number) => void;
}

export function MathPanel(props: MathPanelProps) {
  const expression = computed(() => {
    const op = props.op();
    const a = CHANNELS[props.a()]?.label ?? "?";
    const b = CHANNELS[props.b()]?.label ?? "?";
    const right =
      op === 0 ? `${a} + ${b}` : op === 1 ? `${a} − ${b}` : op === 2 ? `${a} × ${b}` : op === 3 ? `${a} ÷ ${b}` : op === 4 ? `−${a}` : op === 5 ? `|${a}|` : `${a}²`;
    return `M = ${right}`;
  });

  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <MathPanel
            open={props.open}
            mode="window"
            enabled={props.enabled}
            op={props.op}
            a={props.a}
            b={props.b}
            container={props.container}
            theme={props.theme}
            onEnabledChange={props.onEnabledChange}
            onOpChange={props.onOpChange}
            onAChange={props.onAChange}
            onBChange={props.onBChange}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.math"),
          defaultSize: { width: 380, height: 300 },
          minSize: { width: 280, height: 230 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  const channelRow = (which: "a" | "b") => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
        {which === "a" ? "A" : "B"}
      </Text>
      <Each of={Array.from({ length: MAX_CHANNELS }, (_, index) => index)}>
        {(index) => {
          const idx = index();
          const active = () => (which === "a" ? props.a() : props.b()) === idx;
          return (
            <View
              role="button"
              testID={`math-${which}-${idx}`}
              accessibilityLabel={`${which.toUpperCase()} ${CHANNELS[idx].label}`}
              accessibilityState={{ selected: active() }}
              onPress={() => (which === "a" ? props.onAChange(idx) : props.onBChange(idx))}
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
  );

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.math")}
      testID={props.mode === "window" ? "math-window" : "math-panel"}
      container={props.container}
      defaultWidth={360}
      defaultHeight={290}
      minWidth={280}
      minHeight={230}
      headerExtra={() => (
        <Text testID="math-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {expression()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              role="button"
              testID="math-enable"
              accessibilityLabel={props.enabled() ? t("scope.mathDisable") : t("scope.mathEnable")}
              accessibilityState={{ selected: props.enabled() }}
              onPress={() => props.onEnabledChange(!props.enabled())}
              style={{
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 5,
                paddingBottom: 5,
                borderRadius: 6,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: props.enabled() ? "#3b82f6" : "rgba(127,127,127,0.2)",
                backgroundColor: props.enabled() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{ opacity: 0.88 }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "700",
                  color: props.enabled() ? "#ffffff" : token("foreground"),
                }}
              >
                {props.enabled() ? t("scope.mathDisable") : t("scope.mathEnable")}
              </Text>
            </View>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {expression()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.mathOperation")}
            </Text>
            <Each of={OPS}>
              {(item) => {
                const option = item();
                const active = () => props.op() === option.id;
                return (
                  <View
                    role="button"
                    testID={`math-op-${option.id}`}
                    accessibilityLabel={`${t("scope.mathOperation")} ${option.label}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => props.onOpChange(option.id)}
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
                      {option.label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          {channelRow("a")}
          <If when={props.op() <= 3}>{channelRow("b")}</If>
        </View>
      )}
    />
  );
}
