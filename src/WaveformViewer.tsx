import { colorScheme, computed, createMotion, effect, LayoutAnimation, motions, signal, Storage, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { basename } from "path";
import { ThemeToggle } from "./appearance";
import { ScopeChart } from "./ScopeChart";
import { Hint, Icon } from "./ui/Icon";
import {
  CHANNELS,
  channelColor,
  emptyMeasureState,
  ensureLoaded,
  formatTimeValue,
  loadError,
  meta,
  type AnnotationBox,
  type AnnotationDrawTool,
  type AnnotationPoint,
  type AnnotationShape,
  type AnnotationShapeDraft,
  type AnnotationState,
  type MeasureState,
  type WaveAnnotation,
} from "./scopeData";
import {
  ANNOTATION_COLORS,
  annotationShapeLabel,
  annotationStorageKey,
  emptyAnnotationState,
  parseAnnotationState,
  serializeAnnotationState,
} from "./scope/annotations";
import {
  AUTO_RANGE_KEY,
  CHANNEL_IDS,
  CHANNEL_NAMES_KEY,
  LANE_TRANSITION,
  buttonStyle,
  iconButtonStyle,
  iconSegmentButtonStyle,
  segmentedStyle,
} from "./viewer/config";
import {
  activeWeightSum,
  countMergeGroups,
  mergeAllGroups,
  mergeChannelPair,
  mergeSelectedGroups,
  separateAllGroups,
  splitChannelGroup,
  toggleChannelVisibility,
  toggleMergeSelection as toggleMergeSelectionState,
} from "./viewer/model";

interface AnnotationDraft {
  id: number | null;
  shape: AnnotationShape;
  text: string;
  timeText: string;
  endText: string;
  labelFy: number | null;
  color: string;
  box: AnnotationBox | null;
  points: AnnotationPoint[] | null;
}

const formatAnnotationTimeInput = (us: number): string =>
  Number.isFinite(us) ? String(Math.round(us * 1e4) / 1e4) : "0";

export function WaveformViewer(props: { path: string; onBack: () => void }) {
  const channelInk = (index: number) => channelColor(index, colorScheme() === "dark");
  const groups = signal<number[][]>(CHANNEL_IDS.map((index) => [index]));
  const heights = signal<number[]>(CHANNEL_IDS.map(() => 1));
  const fitUnits = signal<number>(CHANNELS.length);
  const view = signal<[number, number] | null>(null);
  const measurement = signal<MeasureState>(emptyMeasureState());
  const annotations = signal<AnnotationState>(emptyAnnotationState());
  const annotationsOpen = signal(false);
  const annotationDraft = signal<AnnotationDraft | null>(null);
  const annotationError = signal<string | null>(null);
  const annotationTool = signal<AnnotationDrawTool | null>(null);
  let annotationLoadSeq = 0;
  let annotationTouched = false;
  const visibleChannels = signal<boolean[]>(CHANNELS.map(() => true));
  const mergeMode = signal(false);
  const mergeSelection = signal<number[]>([]);
  const channelNames = signal<string[]>(CHANNELS.map((channel) => channel.name));
  const editingChannel = signal<number | null>(null);
  const draftName = signal("");
  const nameBeforeEdit = signal("");
  const autoRange = signal(false);
  const boxZoom = signal(false);
  const statsOpen = signal(false);
  const mergeMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });
  const renameMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });
  const annotationMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });

  void ensureLoaded(props.path);

  effect(() => {
    const key = annotationStorageKey(props.path);
    const seq = ++annotationLoadSeq;
    void Storage.getItem(key)
      .then((raw) => {
        if (seq !== annotationLoadSeq || annotationTouched) return;
        annotations.set(parseAnnotationState(raw));
      })
      .catch(() => {});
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
    return `离线数据 ${basename(m.path)} · ${m.rows} 点 · ${m.channels} 通道 · ${formatTimeValue(m.span, m.span)}`;
  });

  const allSeparate = computed(() => groups().every((group) => group.length <= 1));
  const allMerged = computed(() => groups().length <= 1);
  const mergeGroupCount = computed(() => countMergeGroups(groups(), mergeSelection()));

  const applyLayout = (next: { groups: number[][]; heights: number[] }) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(next.groups);
    heights.set(next.heights);
    fitUnits.set(activeWeightSum(next.groups, next.heights, visibleChannels()));
  };

  const toggleChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    const flags = toggleChannelVisibility(visibleChannels(), index);
    visibleChannels.set(flags);
    fitUnits.set(activeWeightSum(groups(), heights(), flags));
  };

  const mergeChannels = (a: number, b: number) => {
    const next = mergeChannelPair(groups(), heights(), a, b);
    if (next) applyLayout(next);
  };

  const splitChannel = (channel: number) => {
    const next = splitChannelGroup(groups(), heights(), channel);
    if (next) applyLayout(next);
  };

  const separateAll = () => {
    const next = separateAllGroups(groups(), heights());
    if (next.groups.length) applyLayout(next);
  };

  const mergeAll = () => {
    const next = mergeAllGroups(groups(), heights());
    if (next) applyLayout(next);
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

  const commitAnnotations = (next: AnnotationState) => {
    annotationTouched = true;
    annotations.set(next);
    void Storage.setItem(annotationStorageKey(props.path), serializeAnnotationState(next)).catch(() => {});
  };

  const updateAnnotationDraft = (patch: Partial<AnnotationDraft>) => {
    annotationError.set(null);
    annotationDraft.update((draft) => (draft ? { ...draft, ...patch } : draft));
  };

  const openAnnotationEditor = (time: number, endTime: number | null = null, labelFy: number | null = null) => {
    annotationError.set(null);
    annotationTool.set(null);
    annotationMotion.reset();
    annotationDraft.set({
      id: null,
      shape: "text",
      text: "",
      timeText: formatAnnotationTimeInput(time),
      endText: endTime !== null ? formatAnnotationTimeInput(endTime) : "",
      labelFy,
      color: ANNOTATION_COLORS[annotations().items.length % ANNOTATION_COLORS.length] ?? ANNOTATION_COLORS[0],
      box: null,
      points: null,
    });
    void annotationMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const openShapeAnnotationEditor = (draft: AnnotationShapeDraft) => {
    annotationError.set(null);
    annotationTool.set(null);
    annotationMotion.reset();
    annotationDraft.set({
      id: null,
      shape: draft.shape,
      text: "",
      timeText: formatAnnotationTimeInput(draft.time),
      endText: draft.endTime !== null ? formatAnnotationTimeInput(draft.endTime) : "",
      labelFy: null,
      color: ANNOTATION_COLORS[annotations().items.length % ANNOTATION_COLORS.length] ?? ANNOTATION_COLORS[0],
      box: draft.box,
      points: draft.points,
    });
    void annotationMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const editAnnotation = (id: number) => {
    const item = annotations().items.find((annotation) => annotation.id === id);
    if (!item) return;
    annotationError.set(null);
    annotationTool.set(null);
    annotationMotion.reset();
    annotationDraft.set({
      id: item.id,
      shape: item.shape,
      text: item.text,
      timeText: formatAnnotationTimeInput(item.time),
      endText: item.endTime !== null ? formatAnnotationTimeInput(item.endTime) : "",
      labelFy: item.labelFy,
      color: item.color,
      box: item.box,
      points: item.points,
    });
    void annotationMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const deleteAnnotation = (id: number) => {
    const state = annotations();
    commitAnnotations({
      items: state.items.filter((annotation) => annotation.id !== id),
      nextId: state.nextId,
    });
    if (annotationDraft()?.id === id) {
      annotationDraft.set(null);
      annotationError.set(null);
    }
  };

  const clearAnnotations = () => {
    commitAnnotations(emptyAnnotationState());
    annotationDraft.set(null);
    annotationError.set(null);
  };

  const saveAnnotationDraft = () => {
    const draft = annotationDraft();
    if (!draft) return;
    const text = draft.text.trim();
    if (draft.shape === "text" && !text) {
      annotationError.set("请输入标注文字");
      return;
    }
    const startText = draft.timeText.trim();
    if (!startText) {
      annotationError.set("请输入时间（µs）");
      return;
    }
    const startRaw = Number(startText);
    if (!Number.isFinite(startRaw) || startRaw < 0) {
      annotationError.set("请输入有效的时间（µs）");
      return;
    }
    const m = meta();
    if (m && startRaw > m.span) {
      annotationError.set("开始时间超出波形范围");
      return;
    }
    const needsEnd = draft.shape === "range" || draft.shape === "rect" || draft.shape === "ellipse";
    let endTime: number | null = null;
    const endText = draft.endText.trim();
    if (needsEnd && !endText) {
      annotationError.set("请输入结束时间");
      return;
    }
    if (endText) {
      const end = Number(endText);
      if (!Number.isFinite(end)) {
        annotationError.set("请输入有效的结束时间（µs）");
        return;
      }
      if (end <= startRaw) {
        if (draft.shape === "arrow" || draft.shape === "pen") {
          endTime = null;
        } else {
          annotationError.set("结束时间必须大于开始时间");
          return;
        }
      } else {
        if (m && end > m.span) {
          annotationError.set("结束时间超出波形范围");
          return;
        }
        endTime = end;
      }
    }
    const state = annotations();
    const labelFy = draft.shape === "text" ? draft.labelFy : null;
    const box = draft.shape === "rect" || draft.shape === "ellipse" ? draft.box : null;
    const points = draft.shape === "arrow" || draft.shape === "pen" ? draft.points : null;
    if (draft.id !== null) {
      commitAnnotations({
        items: state.items.map((annotation) =>
          annotation.id === draft.id
            ? {
                ...annotation,
                text,
                shape: draft.shape,
                time: startRaw,
                endTime,
                labelFy,
                box,
                points,
                color: draft.color,
              }
            : annotation,
        ),
        nextId: state.nextId,
      });
    } else {
      const item: WaveAnnotation = {
        id: state.nextId,
        text,
        shape: draft.shape,
        time: startRaw,
        endTime,
        labelFy,
        box,
        points,
        color: draft.color,
      };
      commitAnnotations({ items: [...state.items, item], nextId: state.nextId + 1 });
    }
    annotationDraft.set(null);
    annotationError.set(null);
  };

  const toggleMergeChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    mergeSelection.update((selection) => toggleMergeSelectionState(groups(), selection, index));
  };

  const mergeSelected = () => {
    const next = mergeSelectedGroups(groups(), heights(), mergeSelection());
    if (!next) return;
    applyLayout(next);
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
            <View
              role="button"
              testID="back-home"
              accessibilityLabel="返回文件列表"
              tooltip={<Hint label="返回文件列表" />}
              onPress={props.onBack}
              style={{
                ...iconButtonStyle,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.18)",
                backgroundColor: "rgba(127,127,127,0.07)",
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="back" size={16} />
            </View>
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
              <Text testID="dataset-info" class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
                {datasetInfo()}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <View style={{ ...segmentedStyle }}>
              <View
                role="button"
                testID="mode-separate"
                accessibilityLabel="全部分开显示"
                accessibilityState={{ selected: allSeparate() }}
                tooltip={<Hint label="分开显示" />}
                onPress={separateAll}
                style={{
                  ...iconSegmentButtonStyle,
                  cursor: "pointer",
                  transitionProperty: "all",
                  transitionDuration: 140,
                  transitionTimingFunction: "ease-out",
                  backgroundColor: allSeparate() ? "#3b82f6" : "transparent",
                }}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
              >
                <Icon name="separate" size={15} color={allSeparate() ? "inverse" : "foreground"} />
              </View>
              <View
                role="button"
                testID="mode-merged"
                accessibilityLabel="全部合并显示"
                accessibilityState={{ selected: allMerged() }}
                tooltip={<Hint label="合并显示" />}
                onPress={mergeAll}
                style={{
                  ...iconSegmentButtonStyle,
                  cursor: "pointer",
                  transitionProperty: "all",
                  transitionDuration: 140,
                  transitionTimingFunction: "ease-out",
                  backgroundColor: allMerged() ? "#3b82f6" : "transparent",
                }}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
              >
                <Icon name="merge" size={15} color={allMerged() ? "inverse" : "foreground"} />
              </View>
            </View>

            <View
              role="button"
              testID="auto-range"
              accessibilityLabel={autoRange() ? "关闭自动量程" : "开启自动量程"}
              accessibilityState={{ selected: autoRange() }}
              tooltip={<Hint label={autoRange() ? "关闭自动量程" : "开启自动量程"} />}
              onPress={toggleAutoRange}
              style={{
                ...iconButtonStyle,
                borderWidth: 1,
                borderColor: autoRange() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: autoRange() ? "#3b82f6" : "rgba(127,127,127,0.08)",
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{
                backgroundColor: autoRange() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="auto" size={15} color={autoRange() ? "inverse" : "foreground"} />
            </View>

            <View
              role="button"
              testID="box-zoom"
              accessibilityLabel={boxZoom() ? "退出框选放大" : "框选放大"}
              accessibilityState={{ selected: boxZoom() }}
              tooltip={<Hint label={boxZoom() ? "退出框选放大" : "框选放大"} />}
              onPress={() => boxZoom.set(!boxZoom())}
              style={{
                ...iconButtonStyle,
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
              <Icon name="box" size={15} color={boxZoom() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="stats-toggle"
              accessibilityLabel={statsOpen() ? "隐藏自动测量" : "显示自动测量"}
              accessibilityState={{ selected: statsOpen() }}
              tooltip={<Hint label={statsOpen() ? "隐藏自动测量" : "自动测量"} />}
              onPress={() => {
                const next = !statsOpen();
                statsOpen.set(next);
                if (next) {
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: statsOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: statsOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: statsOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="measure" size={15} color={statsOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="view-reset"
              accessibilityLabel="重置视图"
              tooltip={<Hint label="重置视图" />}
              onPress={() => {
                view.set(null);
                measurement.set(emptyMeasureState());
                boxZoom.set(false);
                annotationTool.set(null);
              }}
              style={{
                ...iconButtonStyle,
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
              <Icon name="reset" size={15} />
            </View>
            <ThemeToggle />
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
                      borderColor: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.45)",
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
                        backgroundColor: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.55)",
                      }}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.85)",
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
                        color: token("foreground"),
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
            tooltip={<Hint label={mergeMode() ? "退出合并模式" : "合并通道"} />}
            onPress={toggleMergeMode}
            style={{
              ...iconButtonStyle,
              height: 26,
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
            <Icon name="merge" size={15} color={mergeMode() ? "inverse" : "foreground"} />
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
                    const ink = () => channelInk(ci);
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
                          borderColor: ink(),
                          backgroundColor: "rgba(127,127,127,0.07)",
                        }}
                      >
                        <View
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 4,
                            backgroundColor: ink(),
                          }}
                        />
                        <Text style={{ fontSize: 11, fontWeight: "600", color: ink() }}>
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
                backgroundColor: channelInk(editingChannel() ?? 0),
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

        <If when={annotationDraft() !== null}>
          <View
            testID="annotation-editor"
            style={{
              ...annotationMotion.style,
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              alignSelf: "flex-start",
              gap: 8,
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
                backgroundColor: annotationDraft()?.color ?? ANNOTATION_COLORS[0],
              }}
            />
            <Text
              testID="annotation-editor-label"
              class="text-foreground"
              style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}
            >
              {`${annotationDraft()?.id !== null ? "编辑" : "添加"}${annotationShapeLabel(annotationDraft()?.shape ?? "text")}`}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Each of={ANNOTATION_COLORS}>
                {(color, index) => {
                  const swatch = color();
                  const i = index();
                  const selected = () => annotationDraft()?.color === swatch;
                  return (
                    <View
                      role="button"
                      testID={`annotation-color-${i}`}
                      accessibilityLabel={`标注颜色 ${i + 1}`}
                      accessibilityState={{ selected: selected() }}
                      onPress={() => updateAnnotationDraft({ color: swatch })}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 9,
                        backgroundColor: swatch,
                        borderWidth: 2,
                        borderColor: selected() ? token("foreground") : "transparent",
                        cursor: "pointer",
                        transform: selected() ? "scale(1.12)" : "none",
                        transitionProperty: "all",
                        transitionDuration: 120,
                        transitionTimingFunction: "ease-out",
                      }}
                    />
                  );
                }}
              </Each>
            </View>
            <Input
              testID="annotation-input"
              class="text-foreground border border-border bg-background"
              value={annotationDraft()?.text ?? ""}
              autoFocus
              maxLength={80}
              placeholder={annotationDraft()?.shape === "text" ? "输入标注文字" : "输入标注文字（可选）"}
              onChange={(e) => updateAnnotationDraft({ text: e.value })}
              onSubmit={saveAnnotationDraft}
              style={{
                width: 250,
                height: 30,
                paddingLeft: 9,
                paddingRight: 9,
                fontSize: 12,
                borderRadius: 7,
              }}
            />
            <If when={annotationDraft()?.shape !== "arrow" && annotationDraft()?.shape !== "pen"}>
              <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
                时间 µs
              </Text>
              <Input
                testID="annotation-start-input"
                class="text-foreground border border-border bg-background"
                value={annotationDraft()?.timeText ?? ""}
                onChange={(e) => updateAnnotationDraft({ timeText: e.value })}
                style={{
                  width: 92,
                  height: 30,
                  paddingLeft: 8,
                  paddingRight: 8,
                  fontSize: 12,
                  borderRadius: 7,
                }}
              />
              <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
                结束 µs
              </Text>
              <Input
                testID="annotation-end-input"
                class="text-foreground border border-border bg-background"
                value={annotationDraft()?.endText ?? ""}
                placeholder={annotationDraft()?.shape === "text" ? "可选" : ""}
                onChange={(e) => updateAnnotationDraft({ endText: e.value })}
                style={{
                  width: 92,
                  height: 30,
                  paddingLeft: 8,
                  paddingRight: 8,
                  fontSize: 12,
                  borderRadius: 7,
                }}
              />
            </If>
            <If when={annotationError() !== null}>
              <Text
                testID="annotation-error"
                class="text-destructive"
                style={{ fontSize: 11, color: token("destructive") }}
              >
                {annotationError()}
              </Text>
            </If>
            <View
              role="button"
              testID="annotation-save"
              accessibilityLabel="保存标注"
              onPress={saveAnnotationDraft}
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
              <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>保存</Text>
            </View>
            <View
              role="button"
              testID="annotation-cancel"
              accessibilityLabel="取消标注"
              onPress={() => {
                annotationDraft.set(null);
                annotationError.set(null);
              }}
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
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}>
                取消
              </Text>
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
            annotations={annotations}
            annotationsOpen={annotationsOpen}
            onAddAnnotation={openAnnotationEditor}
            onAddShapeAnnotation={openShapeAnnotationEditor}
            onEditAnnotation={editAnnotation}
            onDeleteAnnotation={deleteAnnotation}
            onClearAnnotations={clearAnnotations}
            autoRange={autoRange}
            annotationTool={annotationTool}
            boxZoom={boxZoom}
            showStats={statsOpen}
          />
        </If>
      </View>
    </View>
  );
}
