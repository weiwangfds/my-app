import { createMotion, Image, motions, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import appIcon from "../icon.svg";
import { ThemeToggle } from "./appearance";
import { primaryButton, secondaryButton } from "./ui/styles";

export interface StorageSetupProps {
  editing: boolean;
  value: string;
  error: string | null;
  saving: boolean;
  onChange: (value: string) => void;
  onPickFolder: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function StorageSetup(props: StorageSetupProps) {
  const motion = createMotion({ enter: { ...motions.fadeInUp, duration: 220 } });
  return (
    <View
      testID="storage-setup"
      class="bg-background"
      style={{
        ...motion.style,
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View
        class="bg-card border border-border shadow-lg"
        style={{
          width: 680,
          maxWidth: "100%",
          flexDirection: "column",
          gap: 16,
          padding: 24,
          borderRadius: 18,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 280 }}>
            <Image src={appIcon} style={{ width: 52, height: 52, borderRadius: 13 }} />
            <View style={{ flex: 1, flexDirection: "column", gap: 4 }}>
              <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
                {props.editing ? "修改存储位置" : "欢迎使用示波器波形"}
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {props.editing
                  ? "选择新的波形文件存储目录，已有文件不会自动迁移。"
                  : "指定波形文件存储位置，上传的波形文件都会保存在这里。"}
              </Text>
            </View>
          </View>
          <ThemeToggle />
        </View>

        <View style={{ flexDirection: "column", gap: 7 }}>
          <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
            存储位置
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Input
              testID="storage-path-input"
              class="text-foreground border border-border bg-background"
              value={props.value}
              onChange={(e) => props.onChange(e.value)}
              onSubmit={() => props.onConfirm()}
              style={{
                flex: 1,
                height: 36,
                paddingLeft: 10,
                paddingRight: 10,
                fontSize: 12,
                borderRadius: 9,
              }}
            />
            <View
              role="button"
              testID="storage-pick-folder"
              accessibilityLabel="选择文件夹"
              onPress={props.onPickFolder}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                选择文件夹
              </Text>
            </View>
          </View>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            支持绝对路径或以 ~ 开头，目录不存在时会自动创建。
          </Text>
        </View>

        {props.error ? (
          <View
            testID="storage-error"
            class="border border-destructive/30 bg-destructive/10"
            style={{
              paddingLeft: 11,
              paddingRight: 11,
              paddingTop: 9,
              paddingBottom: 9,
              borderRadius: 9,
            }}
          >
            <Text class="text-destructive" style={{ fontSize: 12, color: token("destructive") }}>
              {props.error}
            </Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.editing ? (
            <View
              role="button"
              testID="storage-cancel"
              accessibilityLabel="取消修改存储位置"
              onPress={props.onCancel}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                取消
              </Text>
            </View>
          ) : null}
          <View
            role="button"
            testID="storage-confirm"
            accessibilityLabel={props.editing ? "保存存储位置" : "确认存储位置"}
            onPress={props.onConfirm}
            class="bg-primary"
            style={{
              ...primaryButton,
              cursor: props.saving ? "default" : "pointer",
              opacity: props.saving ? 0.6 : 1,
            }}
            hoverStyle={props.saving ? undefined : { opacity: 0.9 }}
            activeStyle={props.saving ? undefined : { transform: "scale(0.97)" }}
          >
            <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              {props.saving ? "处理中…" : props.editing ? "保存位置" : "确认并继续"}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
