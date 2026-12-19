import { Input } from "nsh/base";
import { Text, token, View, type Accessor, type ViewStyle } from "nsh";
import { t } from "nsh/i18n";
import { ANNOTATION_COLORS, annotationShapeLabel } from "./scope/annotations";
import type { AnnotationDraft } from "./viewer/annotationDraft";

export interface AnnotationEditorProps {
  draft: Accessor<AnnotationDraft | null>;
  error: Accessor<string | null>;
  style: ViewStyle;
  onChange: (patch: Partial<AnnotationDraft>) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function AnnotationEditor(props: AnnotationEditorProps) {
  const shape = () => props.draft()?.shape ?? "text";
  return (
    <If when={props.draft() !== null}>
      <View
        testID="annotation-editor"
        style={{
          ...props.style,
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
            backgroundColor: props.draft()?.color ?? ANNOTATION_COLORS[0],
          }}
        />
        <Text
          testID="annotation-editor-label"
          class="text-foreground"
          style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}
        >
          {props.draft()?.id !== null
            ? t("viewer.editorEdit", { shape: annotationShapeLabel(shape()) })
            : t("viewer.editorAdd", { shape: annotationShapeLabel(shape()) })}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Each of={ANNOTATION_COLORS}>
            {(color, index) => {
              const swatch = color();
              const i = index();
              const selected = () => props.draft()?.color === swatch;
              return (
                <View
                  role="button"
                  testID={`annotation-color-${i}`}
                  accessibilityLabel={t("viewer.annotationColor", { index: i + 1 })}
                  accessibilityState={{ selected: selected() }}
                  onPress={() => props.onChange({ color: swatch })}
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
          value={props.draft()?.text ?? ""}
          autoFocus
          maxLength={80}
          placeholder={
            shape() === "text" ? t("viewer.annotationPlaceholder") : t("viewer.annotationPlaceholderOptional")
          }
          onChange={(e) => props.onChange({ text: e.value })}
          onSubmit={props.onSave}
          style={{
            width: 250,
            height: 30,
            paddingLeft: 9,
            paddingRight: 9,
            fontSize: 12,
            borderRadius: 7,
          }}
        />
        <If when={shape() !== "arrow" && shape() !== "pen"}>
          <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
            {t("viewer.timeUs")}
          </Text>
          <Input
            testID="annotation-start-input"
            class="text-foreground border border-border bg-background"
            value={props.draft()?.timeText ?? ""}
            onChange={(e) => props.onChange({ timeText: e.value })}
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
            {t("viewer.endUs")}
          </Text>
          <Input
            testID="annotation-end-input"
            class="text-foreground border border-border bg-background"
            value={props.draft()?.endText ?? ""}
            placeholder={shape() === "text" ? t("viewer.optional") : ""}
            onChange={(e) => props.onChange({ endText: e.value })}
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
        <If when={props.error() !== null}>
          <Text testID="annotation-error" class="text-destructive" style={{ fontSize: 11, color: token("destructive") }}>
            {props.error()}
          </Text>
        </If>
        <View
          role="button"
          testID="annotation-save"
          accessibilityLabel={t("viewer.saveAnnotation")}
          onPress={props.onSave}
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
          <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>{t("common.save")}</Text>
        </View>
        <View
          role="button"
          testID="annotation-cancel"
          accessibilityLabel={t("viewer.cancelAnnotation")}
          onPress={props.onCancel}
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
            {t("common.cancel")}
          </Text>
        </View>
      </View>
    </If>
  );
}
