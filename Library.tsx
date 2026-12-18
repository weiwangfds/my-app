import { createMotion, motions, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";

export interface WaveformFile {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

export interface Notice {
  kind: "info" | "error";
  text: string;
}

const primaryButton = {
  minWidth: 72,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 7,
  paddingBottom: 7,
  borderRadius: 8,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  backgroundColor: "#3b82f6",
  transitionProperty: "all",
  transitionDuration: 140,
  transitionTimingFunction: "ease-out",
} as const;

const secondaryButton = {
  minWidth: 64,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 7,
  paddingBottom: 7,
  borderRadius: 8,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  borderWidth: 1,
  borderColor: "rgba(127,127,127,0.2)",
  backgroundColor: "rgba(127,127,127,0.07)",
  transitionProperty: "all",
  transitionDuration: 140,
  transitionTimingFunction: "ease-out",
} as const;

function formatSize(bytes: number): string {
  if (!(bytes > 0)) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ms: number): string {
  if (!(ms > 0)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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
        style={{
          width: 640,
          maxWidth: "100%",
          flexDirection: "column",
          gap: 14,
          padding: 24,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: "rgba(127,127,127,0.16)",
          backgroundColor: "rgba(127,127,127,0.04)",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
          <View style={{ width: 4, height: 24, borderRadius: 2, backgroundColor: "#3b82f6" }} />
          <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700" }}>
            {props.editing ? "修改存储位置" : "欢迎使用示波器波形"}
          </Text>
        </View>
        <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
          {props.editing
            ? "选择新的波形文件存储目录。已有文件不会自动迁移。"
            : "请先指定波形文件的存储位置，之后上传的波形文件都会保存在这里。"}
        </Text>

        <View style={{ flexDirection: "column", gap: 6, marginTop: 4 }}>
          <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
            存储位置
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Input
              testID="storage-path-input"
              class="text-foreground"
              value={props.value}
              onChange={(e) => props.onChange(e.value)}
              onSubmit={() => props.onConfirm()}
              style={{
                flex: 1,
                height: 34,
                paddingLeft: 10,
                paddingRight: 10,
                fontSize: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.28)",
                backgroundColor: "rgba(127,127,127,0.05)",
              }}
            />
            <View
              role="button"
              testID="storage-pick-folder"
              accessibilityLabel="选择文件夹"
              onPress={props.onPickFolder}
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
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
            style={{
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: "rgba(239,68,68,0.3)",
              backgroundColor: "rgba(239,68,68,0.08)",
            }}
          >
            <Text style={{ fontSize: 12, color: "#ef4444" }}>{props.error}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 }}>
          {props.editing ? (
            <View
              role="button"
              testID="storage-cancel"
              accessibilityLabel="取消修改存储位置"
              onPress={props.onCancel}
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                取消
              </Text>
            </View>
          ) : null}
          <View
            role="button"
            testID="storage-confirm"
            accessibilityLabel={props.editing ? "保存存储位置" : "确认存储位置"}
            onPress={props.onConfirm}
            style={{
              ...primaryButton,
              cursor: props.saving ? "default" : "pointer",
              opacity: props.saving ? 0.6 : 1,
            }}
            hoverStyle={props.saving ? undefined : { opacity: 0.9 }}
            activeStyle={props.saving ? undefined : { transform: "scale(0.97)" }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>
              {props.saving ? "处理中…" : props.editing ? "保存位置" : "确认并继续"}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

export interface WaveLibraryProps {
  storageDir: string;
  files: WaveformFile[];
  loading: boolean;
  error: string | null;
  notice: Notice | null;
  uploading: boolean;
  onUpload: () => void;
  onRefresh: () => void;
  onChangeStorage: () => void;
  onOpen: (file: WaveformFile) => void;
}

export function WaveLibrary(props: WaveLibraryProps) {
  const motion = createMotion({ enter: { ...motions.fadeInUp, duration: 220 } });
  return (
    <View testID="home-screen" class="bg-background" style={{ ...motion.style, flex: 1 }}>
      <View style={{ flex: 1, flexDirection: "column", padding: 16, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
            <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: "#3b82f6" }} />
            <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
              示波器波形
            </Text>
            <View
              style={{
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
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                波形文件库
              </Text>
            </View>
          </View>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "rgba(127,127,127,0.14)",
            backgroundColor: "rgba(127,127,127,0.035)",
          }}
        >
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#10b981" }} />
          <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>存储位置</Text>
          <Text
            testID="storage-dir-label"
            class="text-foreground"
            style={{ flex: 1, fontSize: 12, fontWeight: "500" }}
          >
            {props.storageDir}
          </Text>
          <View
            role="button"
            testID="change-storage"
            accessibilityLabel="修改存储位置"
            onPress={props.onChangeStorage}
            style={{ ...secondaryButton, minWidth: 72, cursor: "pointer" }}
            hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
            activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
          >
            <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              修改位置
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <View
            role="button"
            testID="upload-wave"
            accessibilityLabel="上传波形"
            onPress={props.onUpload}
            style={{
              ...primaryButton,
              cursor: props.uploading ? "default" : "pointer",
              opacity: props.uploading ? 0.6 : 1,
            }}
            hoverStyle={props.uploading ? undefined : { opacity: 0.9 }}
            activeStyle={props.uploading ? undefined : { transform: "scale(0.97)" }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>
              {props.uploading ? "上传中…" : "上传波形"}
            </Text>
          </View>
          <View
            role="button"
            testID="refresh-files"
            accessibilityLabel="刷新文件列表"
            onPress={props.onRefresh}
            style={{ ...secondaryButton, cursor: "pointer" }}
            hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
            activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
          >
            <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              刷新
            </Text>
          </View>
          {props.notice ? (
            <Text
              testID="home-notice"
              style={{
                fontSize: 12,
                color: props.notice.kind === "error" ? "#ef4444" : "#10b981",
              }}
            >
              {props.notice.text}
            </Text>
          ) : null}
        </View>

        <View
          testID="wave-file-list"
          style={{
            flex: 1,
            flexDirection: "column",
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "rgba(127,127,127,0.14)",
            backgroundColor: "rgba(127,127,127,0.025)",
            overflow: "hidden",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 10,
              paddingBottom: 10,
              borderBottomWidth: 1,
              borderBottomColor: "rgba(127,127,127,0.12)",
            }}
          >
            <Text class="text-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
              波形文件
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              {props.files.length} 个文件
            </Text>
          </View>

          {props.loading ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                正在读取文件列表…
              </Text>
            </View>
          ) : props.error ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 6 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: "#ef4444" }}>
                无法读取存储位置
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {props.error}
              </Text>
            </View>
          ) : props.files.length === 0 ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 6 }}>
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "rgba(59,130,246,0.35)",
                  backgroundColor: "rgba(59,130,246,0.08)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ fontSize: 16, fontWeight: "700", color: "#3b82f6" }}>~</Text>
              </View>
              <Text class="text-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                还没有波形文件
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                点击上方「上传波形」添加 CSV 波形文件
              </Text>
            </View>
          ) : (
            <Scroll style={{ flex: 1 }}>
              <Each of={props.files} key={(file) => file.path}>
                {(file, index) => {
                  const item = file();
                  const idx = index();
                  const total = props.files.length;
                  return (
                    <View
                      testID={`wave-file-${item.name}`}
                      role="button"
                      accessibilityLabel={item.name}
                      onPress={() => props.onOpen(item)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 10,
                        paddingBottom: 10,
                        borderBottomWidth: idx < total - 1 ? 1 : 0,
                        borderBottomColor: "rgba(127,127,127,0.1)",
                        cursor: "pointer",
                        transitionProperty: "background-color",
                        transitionDuration: 140,
                        transitionTimingFunction: "ease-out",
                      }}
                      hoverStyle={{ backgroundColor: "rgba(59,130,246,0.06)" }}
                      activeStyle={{ backgroundColor: "rgba(59,130,246,0.12)" }}
                    >
                      <View
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: "rgba(59,130,246,0.28)",
                          backgroundColor: "rgba(59,130,246,0.08)",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ fontSize: 9, fontWeight: "700", color: "#3b82f6" }}>CSV</Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text
                          class="text-foreground"
                          style={{ fontSize: 13, fontWeight: "600" }}
                        >
                          {item.name}
                        </Text>
                        <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                          {`${formatSize(item.size)}${item.mtimeMs > 0 ? ` · ${formatTime(item.mtimeMs)}` : ""}`}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 12, fontWeight: "600", color: "#3b82f6" }}>打开 →</Text>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          )}
        </View>
      </View>
    </View>
  );
}
