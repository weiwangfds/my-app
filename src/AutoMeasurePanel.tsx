import { Scroll, Text, token, View, type Accessor } from "nsh";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { CHANNELS, channelColor, formatFrequencyHz } from "./scopeData";
import { defaultChannelName } from "./i18n";

export interface AutoMeasureRow {
  channel: number;
  values: number[];
}

export interface AutoMeasureView {
  loading: boolean;
  rangeLabel: string;
  rows: AutoMeasureRow[];
}

const formatVoltage = (value: number | undefined) =>
  Number.isFinite(value) ? (value as number).toFixed(3) : "—";

export interface AutoMeasurePanelProps {
  open: Accessor<boolean>;
  stats: Accessor<AutoMeasureView | null>;
  channelNames: Accessor<string[]>;
  theme: Accessor<ChartTheme>;
}

export function AutoMeasurePanel(props: AutoMeasurePanelProps) {
  return (
    <If when={props.open()}>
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
            {t("scope.autoMeasure")}
          </Text>
          <Text
            testID="auto-measure-range"
            class="text-muted-foreground"
            style={{ fontSize: 10, color: token("muted-foreground") }}
          >
            {props.stats()?.rangeLabel ?? ""}
          </Text>
        </View>
        {props.stats() === null || props.stats()?.loading ? (
          <Text testID="auto-measure-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
            {t("scope.calculating")}
          </Text>
        ) : (
          <Scroll style={{ maxHeight: 330 }}>
            <View style={{ flexDirection: "column", gap: 6 }}>
              <Each of={props.stats()?.rows ?? []} key={(row) => row.channel}>
                {(row) => {
                  const r = row();
                  const values = r.values;
                  const ink = () => channelColor(r.channel, isDark(props.theme()));
                  const name = props.channelNames()[r.channel] ?? defaultChannelName(r.channel);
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
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ink() }} />
                        <Text style={{ fontSize: 11, fontWeight: "700", color: ink() }}>
                          {CHANNELS[r.channel].label}
                        </Text>
                        <Text
                          class="text-muted-foreground"
                          style={{ fontSize: 10, color: token("muted-foreground") }}
                        >
                          {name}
                        </Text>
                      </View>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Vpp ${formatVoltage(values[2])} · Vmax ${formatVoltage(values[1])} · Vmin ${formatVoltage(values[0])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Mean ${formatVoltage(values[3])} · RMS ${formatVoltage(values[4])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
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
  );
}
