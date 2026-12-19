import { computed, platform, signal, Text, View, type Accessor, type GestureResponderEvent, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { Hint, Icon } from "./ui/Icon";

export interface FloatingPanelBounds {
  width: number;
  height: number;
}

export interface FloatingPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  title: string;
  testID: string;
  container: Accessor<FloatingPanelBounds>;
  defaultWidth: number;
  defaultHeight: number;
  minWidth: number;
  minHeight: number;
  headerExtra?: () => JSX.Element | null;
  onPopout?: () => void;
  content: () => JSX.Element;
}

interface DragStart {
  pointerX: number;
  pointerY: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function FloatingPanel(props: FloatingPanelProps) {
  const geometry = signal<{ x: number; y: number; width: number; height: number } | null>(null);
  const active = signal<"drag" | "resize" | null>(null);
  let dragStart: DragStart | null = null;

  const bounds = computed(() => {
    const container = props.container();
    const safeWidth = container.width > 0 ? container.width : props.defaultWidth + 20;
    const safeHeight = container.height > 0 ? container.height : props.defaultHeight + 20;
    const maxWidth = Math.max(props.minWidth, safeWidth - 16);
    const maxHeight = Math.max(props.minHeight, safeHeight - 16);
    const layout = geometry();
    const width = Math.min(maxWidth, Math.max(props.minWidth, layout?.width ?? props.defaultWidth));
    const height = Math.min(maxHeight, Math.max(props.minHeight, layout?.height ?? props.defaultHeight));
    const defaultX = Math.max(8, safeWidth - width - 10);
    const maxX = Math.max(0, safeWidth - width);
    const maxY = Math.max(0, safeHeight - height);
    return {
      x: Math.min(maxX, Math.max(0, layout?.x ?? defaultX)),
      y: Math.min(maxY, Math.max(0, layout?.y ?? 10)),
      width,
      height,
    };
  });

  const beginDrag = (e: GestureResponderEvent) => {
    const current = bounds();
    dragStart = {
      pointerX: e.pageX,
      pointerY: e.pageY,
      x: current.x,
      y: current.y,
      width: current.width,
      height: current.height,
    };
    active.set("drag");
    return true;
  };

  const moveDrag = (e: GestureResponderEvent) => {
    if (!dragStart) return;
    const container = props.container();
    const maxX = Math.max(0, container.width - dragStart.width);
    const maxY = Math.max(0, container.height - dragStart.height);
    geometry.set({
      x: Math.min(maxX, Math.max(0, dragStart.x + (e.pageX - dragStart.pointerX))),
      y: Math.min(maxY, Math.max(0, dragStart.y + (e.pageY - dragStart.pointerY))),
      width: dragStart.width,
      height: dragStart.height,
    });
  };

  const beginResize = (e: GestureResponderEvent) => {
    const current = bounds();
    dragStart = {
      pointerX: e.pageX,
      pointerY: e.pageY,
      x: current.x,
      y: current.y,
      width: current.width,
      height: current.height,
    };
    active.set("resize");
    return true;
  };

  const moveResize = (e: GestureResponderEvent) => {
    if (!dragStart) return;
    const container = props.container();
    const maxWidth = Math.max(props.minWidth, container.width - dragStart.x);
    const maxHeight = Math.max(props.minHeight, container.height - dragStart.y);
    geometry.set({
      x: dragStart.x,
      y: dragStart.y,
      width: Math.min(maxWidth, Math.max(props.minWidth, dragStart.width + (e.pageX - dragStart.pointerX))),
      height: Math.min(maxHeight, Math.max(props.minHeight, dragStart.height + (e.pageY - dragStart.pointerY))),
    });
  };

  const finishInteraction = () => {
    dragStart = null;
    active.set(null);
  };

  if (props.mode === "window") {
    return (
      <View
        testID={props.testID}
        class="bg-background"
        style={{
          flex: 1,
          width: "100%",
          height: "100%",
          flexDirection: "column",
          gap: 6,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 10,
          paddingBottom: 10,
          overflow: "hidden",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text class="text-foreground" style={{ fontSize: 13, fontWeight: "700", flexShrink: 0 }}>
            {props.title}
          </Text>
          <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>{props.headerExtra?.()}</View>
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>{props.content()}</View>
      </View>
    );
  }

  return (
    <If when={props.open()}>
      <View
        testID={props.testID}
        class="bg-card border border-border shadow-lg"
        style={{
          position: "absolute",
          left: bounds().x,
          top: bounds().y,
          width: bounds().width,
          height: bounds().height,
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            testID={`${props.testID}-drag`}
            role="button"
            accessibilityLabel={t("scope.panelDrag")}
            onStartShouldSetResponder={() => true}
            onResponderGrant={beginDrag}
            onResponderMove={moveDrag}
            onResponderRelease={finishInteraction}
            onResponderTerminate={finishInteraction}
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingTop: 2,
              paddingBottom: 2,
              cursor: active() === "drag" ? "grabbing" : "grab",
            }}
          >
            <Text class="text-card-foreground" style={{ fontSize: 12, fontWeight: "700", flexShrink: 0 }}>
              {props.title}
            </Text>
            <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>{props.headerExtra?.()}</View>
          </View>
          <If when={props.onPopout !== undefined && platform.name !== "web"}>
            <View
              role="button"
              testID={`${props.testID}-popout`}
              accessibilityLabel={t("scope.popout")}
              tooltip={<Hint label={t("scope.popout")} />}
              onPress={() => props.onPopout?.()}
              style={{
                width: 22,
                height: 22,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.18)",
                backgroundColor: "rgba(127,127,127,0.06)",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.16)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.95)" }}
            >
              <Icon name="popout" size={12} color="muted" />
            </View>
          </If>
        </View>

        <View style={{ flex: 1, minHeight: 0, paddingRight: 4, paddingBottom: 4 }}>{props.content()}</View>

        <View
          testID={`${props.testID}-resize`}
          role="button"
          accessibilityLabel={t("scope.panelResize")}
          onStartShouldSetResponder={() => true}
          onResponderGrant={beginResize}
          onResponderMove={moveResize}
          onResponderRelease={finishInteraction}
          onResponderTerminate={finishInteraction}
          style={{
            position: "absolute",
            right: 0,
            bottom: 0,
            width: 16,
            height: 16,
            cursor: "nwse-resize",
            zIndex: 2,
            alignItems: "flex-end",
            justifyContent: "flex-end",
            paddingRight: 3,
            paddingBottom: 3,
            backgroundColor: active() === "resize" ? "rgba(59,130,246,0.18)" : "transparent",
          }}
          hoverStyle={{ backgroundColor: "rgba(59,130,246,0.12)" }}
        >
          <View
            style={{
              width: 7,
              height: 7,
              borderRightWidth: 1.5,
              borderBottomWidth: 1.5,
              borderColor: active() === "resize" ? "#3b82f6" : "rgba(127,127,127,0.55)",
            }}
          />
        </View>
      </View>
    </If>
  );
}
