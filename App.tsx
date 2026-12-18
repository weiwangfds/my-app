import { computed, createMotion, effect, LayoutAnimation, motions, mount, signal, Storage, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { Window } from "nsh/desktop";
import { ScopeChart } from "./ScopeChart";
import {
  CHANNELS,
  emptyMeasureState,
  ensureLoaded,
  formatTimeValue,
  loadError,
  meta,
  type MeasureState,
} from "./scopeData";

const buttonStyle = {
  minWidth: 34,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 6,
  paddingBottom: 6,
  borderRadius: 8,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

const segmentedStyle = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 2,
  padding: 3,
  borderRadius: 10,
  borderWidth: 1,
  borderColor: "rgba(127,127,127,0.14)",
  backgroundColor: "rgba(127,127,127,0.07)",
};

const segmentButtonStyle = {
  minWidth: 36,
  paddingLeft: 11,
  paddingRight: 11,
  paddingTop: 5,
  paddingBottom: 5,
  borderRadius: 7,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

const CHANNEL_IDS = CHANNELS.map((_, index) => index);
const CHANNEL_NAMES_KEY = "channel-names";
const AUTO_RANGE_KEY = "auto-range";
const LANE_TRANSITION = {
  duration: 220,
  create: { type: "easeOut" as const, property: "opacity" as const, duration: 180 },
  update: { type: "easeInEaseOut" as const, duration: 220 },
  delete: { type: "easeIn" as const, property: "opacity" as const, duration: 140 },
};

const activeWeightSum = (gs: number[][], hs: number[], flags: boolean[]) => {
  let sum = 0;
  for (let gi = 0; gi < gs.length; gi++) {
    if (!gs[gi].some((channel) => flags[channel])) continue;
    const w = hs[gi];
    sum += Number.isFinite(w) && w > 0 ? w : 1;
  }
  return sum > 0 ? sum : 1;
};

function App() {
  const groups = signal<number[][]>(CHANNEL_IDS.map((index) => [index]));
  const heights = signal<number[]>(CHANNEL_IDS.map(() => 1));
  const fitUnits = signal<number>(CHANNELS.length);
  const view = signal<[number, number] | null>(null);
  const measurement = signal<MeasureState>(emptyMeasureState());
  const visibleChannels = signal<boolean[]>(CHANNELS.map(() => true));
  const mergeMode = signal(false);
  const mergeSelection = signal<number[]>([]);
  const channelNames = signal<string[]>(CHANNELS.map((channel) => channel.name));
  const editingChannel = signal<number | null>(null);
  const draftName = signal("");
  const nameBeforeEdit = signal("");
  const autoRange = signal(false);
  const boxZoom = signal(false);
  const mergeMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });
  const renameMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });

  effect(() => {
    ensureLoaded();
  });

  effect(() => {
    void Storage.getItem(AUTO_RANGE_KEY)
      .then((raw) => {
        if (raw === "1") autoRange.set(true);
        else if (raw === "0") autoRange.set(false);
      })
      .catch(() => {});
  });

  effect(() => {
    void Storage.getItem(CHANNEL_NAMES_KEY)
      .then((raw) => {
        if (!raw) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (!Array.isArray(parsed)) return;
        channelNames.update((names) =>
          names.map((name, index) => {
            const saved = parsed[index];
            return typeof saved === "string" && saved.trim() ? saved : name;
          }),
        );
      })
      .catch(() => {});
  });

  const datasetInfo = computed(() => {
    const m = meta();
    if (!m) return "正在加载离线数据…";
    return `离线数据 act.csv · ${m.rows} 点 · ${m.channels} 通道 · ${formatTimeValue(m.span, m.span)}`;
  });

  const allSeparate = computed(() => groups().every((group) => group.length <= 1));
  const allMerged = computed(() => groups().length <= 1);
  const mergeGroupCount = computed(() => {
    const selection = mergeSelection();
    return groups().filter((group) => group.some((channel) => selection.includes(channel))).length;
  });

  const toggleChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    visibleChannels.update((flags) => flags.map((on, i) => (i === index ? !on : on)));
    fitUnits.set(activeWeightSum(groups(), heights(), visibleChannels()));
  };

  const mergeChannels = (a: number, b: number) => {
    const next = groups().map((group) => group.slice());
    const ga = next.findIndex((group) => group.includes(a));
    const gb = next.findIndex((group) => group.includes(b));
    if (ga < 0 || gb < 0 || ga === gb) return;
    const target = Math.min(ga, gb);
    const other = Math.max(ga, gb);
    next[target] = [...next[target], ...next[other]].sort((x, y) => x - y);
    next.splice(other, 1);
    const nextHeights = heights().slice();
    nextHeights[target] = (nextHeights[target] ?? 1) + (nextHeights[other] ?? 1);
    nextHeights.splice(other, 1);
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(next);
    heights.set(nextHeights);
    fitUnits.set(activeWeightSum(next, nextHeights, visibleChannels()));
  };

  const splitChannel = (channel: number) => {
    const next = groups().map((group) => group.slice());
    const gi = next.findIndex((group) => group.includes(channel));
    if (gi < 0 || next[gi].length <= 1) return;
    const count = next[gi].length;
    const totalWeight = heights()[gi] ?? 1;
    next[gi] = next[gi].filter((c) => c !== channel);
    next.splice(gi + 1, 0, [channel]);
    const nextHeights = heights().slice();
    nextHeights[gi] = (totalWeight * (count - 1)) / count;
    nextHeights.splice(gi + 1, 0, totalWeight / count);
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(next);
    heights.set(nextHeights);
    fitUnits.set(activeWeightSum(next, nextHeights, visibleChannels()));
  };

  const separateAll = () => {
    const gs = groups();
    const hs = heights();
    const flatGroups: number[][] = [];
    const flatHeights: number[] = [];
    for (let gi = 0; gi < gs.length; gi++) {
      const group = gs[gi];
      const w = (hs[gi] ?? 1) / Math.max(1, group.length);
      for (const channel of group) {
        flatGroups.push([channel]);
        flatHeights.push(w);
      }
    }
    if (!flatGroups.length) return;
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(flatGroups);
    heights.set(flatHeights);
    fitUnits.set(activeWeightSum(flatGroups, flatHeights, visibleChannels()));
  };

  const mergeAll = () => {
    const flat = groups().flat();
    if (!flat.length) return;
    const totalWeight = heights().reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 1), 0);
    const nextHeights = [Math.max(1, totalWeight)];
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set([flat]);
    heights.set(nextHeights);
    fitUnits.set(activeWeightSum([flat], nextHeights, visibleChannels()));
  };

  const persistChannelNames = (names: string[]) => {
    void Storage.setItem(CHANNEL_NAMES_KEY, JSON.stringify(names)).catch(() => {});
  };

  const setChannelName = (index: number, name: string) => {
    if ((channelNames()[index] ?? CHANNELS[index].name) === name) return;
    const next = channelNames().slice();
    next[index] = name;
    channelNames.set(next);
    persistChannelNames(next);
  };

  const startRenameChannel = (index: number) => {
    const current = channelNames()[index] ?? CHANNELS[index].name;
    renameMotion.reset();
    editingChannel.set(index);
    draftName.set(current);
    nameBeforeEdit.set(current);
    void renameMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const changeChannelName = (value: string) => {
    draftName.set(value);
    const index = editingChannel();
    if (index === null) return;
    const name = value.trim();
    if (name) setChannelName(index, name);
  };

  const commitRenameChannel = () => {
    const index = editingChannel();
    if (index === null) return;
    setChannelName(index, draftName().trim() || CHANNELS[index].name);
    editingChannel.set(null);
  };

  const cancelRenameChannel = () => {
    const index = editingChannel();
    if (index !== null) setChannelName(index, nameBeforeEdit() || CHANNELS[index].name);
    editingChannel.set(null);
  };

  const toggleAutoRange = () => {
    const next = !autoRange();
    autoRange.set(next);
    void Storage.setItem(AUTO_RANGE_KEY, next ? "1" : "0").catch(() => {});
  };

  const toggleMergeMode = () => {
    if (mergeMode()) {
      cancelMerge();
      return;
    }
    mergeMotion.reset();
    mergeMode.set(true);
    mergeSelection.set([]);
    void mergeMotion.play({ ...motions.fadeInDown, duration: 180 });
  };

  const cancelMerge = () => {
    mergeMode.set(false);
    mergeSelection.set([]);
  };

  const toggleMergeChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    const group = groups().find((members) => members.includes(index)) ?? [index];
    mergeSelection.update((selection) => {
      if (group.every((channel) => selection.includes(channel))) {
        return selection.filter((channel) => !group.includes(channel));
      }
      const next = new Set(selection);
      for (const channel of group) next.add(channel);
      return [...next].sort((a, b) => a - b);
    });
  };

  const mergeSelected = () => {
    const selection = mergeSelection();
    if (selection.length < 2) return;
    const current = groups();
    const currentHeights = heights();
    const selectedGroups: number[] = [];
    for (let i = 0; i < current.length; i++) {
      if (current[i].some((channel) => selection.includes(channel))) selectedGroups.push(i);
    }
    if (selectedGroups.length < 2) return;
    const target = selectedGroups[0];
    const combinedChannels = selectedGroups.flatMap((gi) => current[gi]).sort((a, b) => a - b);
    const combinedWeight = selectedGroups.reduce((sum, gi) => {
      const w = currentHeights[gi];
      return sum + (Number.isFinite(w) && w > 0 ? w : 1);
    }, 0);
    const nextGroups: number[][] = [];
    const nextHeights: number[] = [];
    for (let i = 0; i < current.length; i++) {
      if (i === target) {
        nextGroups.push(combinedChannels);
        nextHeights.push(combinedWeight);
      } else if (!selectedGroups.includes(i)) {
        nextGroups.push(current[i].slice());
        nextHeights.push(currentHeights[i] ?? 1);
      }
    }
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(nextGroups);
    heights.set(nextHeights);
    fitUnits.set(activeWeightSum(nextGroups, nextHeights, visibleChannels()));
    cancelMerge();
  };

  const openChannelMenu = (index: number, at: { x: number; y: number }) => {
    const current = groups();
    const group = current.find((g) => g.includes(index)) ?? [];
    const items: MenuItem[] = [];
    for (let j = 0; j < CHANNELS.length; j++) {
      if (j === index || group.includes(j)) continue;
      items.push({ label: `与 ${CHANNELS[j].label} 合并`, onSelect: () => mergeChannels(index, j) });
    }
    if (group.length > 1) {
      if (items.length) items.push({ type: "separator" });
      items.push({ label: "取消合并", onSelect: () => splitChannel(index) });
    }
    if (items.length) void Menu.popup(items, at).catch(() => {});
  };

  return (
    <View style={{ flex: 1 }} class="bg-background">
      <View style={{ flex: 1, flexDirection: "column", padding: 16, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
            <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: "#3b82f6" }} />
            <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
              示波器波形
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingLeft: 9,
                paddingRight: 9,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.14)",
                backgroundColor: "rgba(127,127,127,0.05)",
              }}
            >
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#10b981" }} />
              <Text testID="dataset-info" class="text-muted-foreground" style={{ fontSize: 11 }}>
                {datasetInfo()}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>显示</Text>
              <View style={{ ...segmentedStyle }}>
                <View
                  role="button"
                  testID="mode-separate"
                  accessibilityLabel="全部分开显示"
                  onPress={separateAll}
                  style={{
                    ...segmentButtonStyle,
                    cursor: "pointer",
                    transitionProperty: "all",
                    transitionDuration: 140,
                    transitionTimingFunction: "ease-out",
                    backgroundColor: allSeparate() ? "#3b82f6" : "transparent",
                  }}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "600", color: allSeparate() ? "#ffffff" : undefined }}>
                    分开
                  </Text>
                </View>
                <View
                  role="button"
                  testID="mode-merged"
                  accessibilityLabel="全部合并显示"
                  onPress={mergeAll}
                  style={{
                    ...segmentButtonStyle,
                    cursor: "pointer",
                    transitionProperty: "all",
                    transitionDuration: 140,
                    transitionTimingFunction: "ease-out",
                    backgroundColor: allMerged() ? "#3b82f6" : "transparent",
                  }}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "600", color: allMerged() ? "#ffffff" : undefined }}>
                    合并
                  </Text>
                </View>
              </View>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>量程</Text>
              <View style={{ ...segmentedStyle }}>
                <View
                  role="button"
                  testID="auto-range"
                  accessibilityLabel={autoRange() ? "关闭自动量程" : "开启自动量程"}
                  accessibilityState={{ selected: autoRange() }}
                  onPress={toggleAutoRange}
                  style={{
                    ...segmentButtonStyle,
                    minWidth: 52,
                    cursor: "pointer",
                    transitionProperty: "all",
                    transitionDuration: 140,
                    transitionTimingFunction: "ease-out",
                    backgroundColor: autoRange() ? "#3b82f6" : "transparent",
                  }}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Text style={{ fontSize: 11, fontWeight: "700", color: autoRange() ? "#ffffff" : undefined }}>
                    AUTO
                  </Text>
                </View>
              </View>
            </View>

            <View
              role="button"
              testID="box-zoom"
              accessibilityLabel={boxZoom() ? "退出框选放大" : "框选放大"}
              accessibilityState={{ selected: boxZoom() }}
              onPress={() => boxZoom.set(!boxZoom())}
              style={{
                ...buttonStyle,
                minWidth: 52,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: boxZoom() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: boxZoom() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: boxZoom() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: boxZoom() ? "#ffffff" : undefined,
                }}
                class="text-foreground"
              >
                框选
              </Text>
            </View>
            <View
              role="button"
              testID="view-reset"
              accessibilityLabel="重置视图"
              onPress={() => {
                view.set(null);
                measurement.set(emptyMeasureState());
                boxZoom.set(false);
              }}
              style={{
                ...buttonStyle,
                minWidth: 52,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.18)",
                backgroundColor: "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.16)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>重置</Text>
            </View>
          </View>
        </View>

        <View
          testID="channel-legend"
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "rgba(127,127,127,0.14)",
            backgroundColor: "rgba(127,127,127,0.035)",
          }}
        >
          <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600", marginRight: 1 }}>通道</Text>
          <Each of={CHANNEL_IDS}>
            {(index) => {
              const idx = index();
              const ch = CHANNELS[idx];
              const selectedForMerge = () => mergeMode() && mergeSelection().includes(idx);
              return (
                <View
                  testID={`channel-legend-item-${idx}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 1 }}
                >
                  <View
                    role="button"
                    testID={`channel-toggle-${idx}`}
                    accessibilityLabel={
                      mergeMode()
                        ? `${ch.label} ${mergeSelection().includes(idx) ? "取消选择" : "选择合并"}`
                        : `${ch.label} ${visibleChannels()[idx] ? "隐藏" : "显示"}`
                    }
                    accessibilityState={{
                      selected: mergeMode() ? mergeSelection().includes(idx) : visibleChannels()[idx],
                    }}
                    onPress={() => {
                      if (mergeMode()) toggleMergeChannel(idx);
                      else toggleChannel(idx);
                    }}
                    onContextMenu={(e) => openChannelMenu(idx, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 4,
                      paddingBottom: 4,
                      borderRadius: 6,
                      borderWidth: 1,
                      cursor: "pointer",
                      transitionProperty: "all",
                      transitionDuration: 150,
                      transitionTimingFunction: "ease-out",
                      borderColor: visibleChannels()[idx] ? ch.color : "rgba(127,127,127,0.45)",
                      backgroundColor: selectedForMerge()
                        ? "rgba(59,130,246,0.18)"
                        : visibleChannels()[idx]
                          ? "rgba(127,127,127,0.12)"
                          : "rgba(127,127,127,0.06)",
                      opacity: 1,
                    }}
                    hoverStyle={{ transform: "scale(1.03)" }}
                    activeStyle={{ transform: "scale(0.97)" }}
                  >
                    <View
                      style={{
                        width: 9,
                        height: 9,
                        borderRadius: 5,
                        backgroundColor: visibleChannels()[idx] ? ch.color : "rgba(127,127,127,0.55)",
                      }}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: visibleChannels()[idx] ? ch.color : "rgba(127,127,127,0.85)",
                      }}
                    >
                      {ch.label}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`channel-name-${idx}`}
                    accessibilityLabel={`重命名 ${channelNames()[idx] ?? ch.name}`}
                    onPress={() => startRenameChannel(idx)}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 8,
                      paddingTop: 5,
                      paddingBottom: 5,
                      borderRadius: 7,
                      cursor: "pointer",
                      transitionProperty: "all",
                      transitionDuration: 140,
                      transitionTimingFunction: "ease-out",
                      backgroundColor: editingChannel() === idx ? "rgba(59,130,246,0.16)" : "transparent",
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                    activeStyle={{ backgroundColor: "rgba(127,127,127,0.2)" }}
                  >
                    <Text
                      class="text-foreground"
                      style={{
                        fontSize: 12,
                        fontWeight: "500",
                        opacity: visibleChannels()[idx] ? 0.82 : 0.42,
                      }}
                    >
                      {channelNames()[idx] ?? ch.name}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>
          <View
            role="button"
            testID="channel-merge"
            accessibilityLabel={mergeMode() ? "退出合并模式" : "合并通道"}
            accessibilityState={{ selected: mergeMode() }}
            onPress={toggleMergeMode}
            style={{
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 5,
              paddingBottom: 5,
              borderRadius: 8,
              borderWidth: 1,
              cursor: "pointer",
              transitionProperty: "all",
              transitionDuration: 150,
              transitionTimingFunction: "ease-out",
              borderColor: mergeMode() ? "#3b82f6" : "rgba(127,127,127,0.32)",
              backgroundColor: mergeMode() ? "rgba(59,130,246,0.14)" : "rgba(127,127,127,0.06)",
            }}
            hoverStyle={{ backgroundColor: mergeMode() ? "rgba(59,130,246,0.2)" : "rgba(127,127,127,0.14)" }}
            activeStyle={{ transform: "scale(0.97)" }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: mergeMode() ? "#3b82f6" : undefined,
              }}
            >
              {mergeMode() ? "退出合并" : "合并通道…"}
            </Text>
          </View>
          <If when={mergeMode()}>
            <View
              style={{
                ...mergeMotion.style,
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
            <Text testID="merge-hint" class="text-muted-foreground" style={{ fontSize: 11, marginLeft: 2 }}>
              点选要合并的通道
            </Text>
            <If when={mergeSelection().length > 0}>
              <View
                testID="merge-selected"
                style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>已选：</Text>
                <Each of={mergeSelection()}>
                  {(channel) => {
                    const ci = channel();
                    const selected = CHANNELS[ci];
                    return (
                      <View
                        testID={`merge-selected-${ci}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 4,
                          paddingBottom: 4,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: selected.color,
                          backgroundColor: "rgba(127,127,127,0.07)",
                        }}
                      >
                        <View
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 4,
                            backgroundColor: selected.color,
                          }}
                        />
                        <Text style={{ fontSize: 11, fontWeight: "600", color: selected.color }}>
                          {selected.label}
                        </Text>
                        <Text style={{ fontSize: 11, color: "rgba(127,127,127,0.95)" }}>
                          {channelNames()[ci] ?? selected.name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
            <View
              role="button"
              testID="merge-apply"
              accessibilityLabel="合并所选通道"
              accessibilityState={{ disabled: mergeGroupCount() < 2 }}
              onPress={mergeSelected}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 5,
                paddingBottom: 5,
                borderRadius: 8,
                cursor: mergeGroupCount() < 2 ? "default" : "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                backgroundColor: mergeGroupCount() < 2 ? "rgba(127,127,127,0.16)" : "#3b82f6",
              }}
              hoverStyle={mergeGroupCount() < 2 ? undefined : { opacity: 0.88 }}
              activeStyle={mergeGroupCount() < 2 ? undefined : { transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: mergeGroupCount() < 2 ? "rgba(127,127,127,0.75)" : "#ffffff",
                }}
              >
                {mergeGroupCount() >= 2 ? `合并所选 (${mergeSelection().length})` : "合并所选"}
              </Text>
            </View>
            </View>
          </If>
        </View>

        <If when={editingChannel() !== null}>
          <View
            testID="channel-name-editor"
            style={{
              ...renameMotion.style,
              flexDirection: "row",
              alignItems: "center",
              alignSelf: "flex-start",
              gap: 9,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: "rgba(59,130,246,0.28)",
              backgroundColor: "rgba(59,130,246,0.06)",
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: CHANNELS[editingChannel() ?? 0].color,
              }}
            />
            <Text testID="channel-name-editor-label" class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              重命名 {CHANNELS[editingChannel() ?? 0].label}
            </Text>
            <Input
              testID="channel-name-input"
              class="text-foreground"
              value={draftName()}
              autoFocus
              selectTextOnFocus
              maxLength={24}
              onChange={(e) => changeChannelName(e.value)}
              onSubmit={() => commitRenameChannel()}
              style={{
                width: 220,
                height: 30,
                paddingLeft: 9,
                paddingRight: 9,
                fontSize: 12,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: "rgba(59,130,246,0.38)",
                backgroundColor: "rgba(127,127,127,0.06)",
              }}
            />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#10b981" }} />
              <Text testID="channel-name-autosave" class="text-muted-foreground" style={{ fontSize: 11 }}>
                已自动保存
              </Text>
            </View>
            <View
              role="button"
              testID="channel-name-save"
              accessibilityLabel="完成重命名"
              onPress={commitRenameChannel}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
                borderRadius: 7,
                cursor: "pointer",
                backgroundColor: "#3b82f6",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ opacity: 0.88 }}
              activeStyle={{ transform: "scale(0.97)" }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>完成</Text>
            </View>
            <View
              role="button"
              testID="channel-name-cancel"
              accessibilityLabel="取消重命名"
              onPress={cancelRenameChannel}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.2)",
                cursor: "pointer",
                backgroundColor: "rgba(127,127,127,0.06)",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ transform: "scale(0.97)" }}
            >
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>取消</Text>
            </View>
          </View>
        </If>

        <If
          when={meta()}
          else={
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              <Text testID="scope-loading" class="text-muted-foreground" style={{ fontSize: 13 }}>
                {loadError() ? `加载失败：${loadError()}` : "正在加载离线数据…"}
              </Text>
            </View>
          }
        >
          <ScopeChart
            groups={groups}
            heights={heights}
            visibleChannels={visibleChannels}
            fitUnits={fitUnits}
            channelNames={channelNames}
            view={view}
            measurement={measurement}
            autoRange={autoRange}
            boxZoom={boxZoom}
          />
        </If>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" defaultSize={{ width: 1080, height: 820 }}>
    {App}
  </Window>
));
