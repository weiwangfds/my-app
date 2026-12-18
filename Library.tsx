import {
  createMotion,
  Image,
  motions,
  Scroll,
  setColorScheme,
  signal,
  Storage,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";
import appIcon from "./icon.svg";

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

export type AppearanceMode = "light" | "dark" | "system";

const APPEARANCE_KEY = "appearance-mode";
const APPEARANCE_OPTIONS: { value: AppearanceMode; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "系统" },
];

export const appearanceMode = signal<AppearanceMode>("system");
let appearanceLoaded = false;

export function loadAppearance() {
  if (appearanceLoaded) return;
  appearanceLoaded = true;
  void Storage.getItem(APPEARANCE_KEY)
    .then((raw) => {
      if (raw === "light" || raw === "dark" || raw === "system") {
        appearanceMode.set(raw);
        setColorScheme(raw);
      }
    })
    .catch(() => {});
}

export function setAppearanceMode(mode: AppearanceMode) {
  appearanceMode.set(mode);
  setColorScheme(mode);
  void Storage.setItem(APPEARANCE_KEY, mode).catch(() => {});
}

const primaryButton = {
  minWidth: 76,
  paddingLeft: 15,
  paddingRight: 15,
  paddingTop: 8,
  paddingBottom: 8,
  borderRadius: 9,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  transitionProperty: "all",
  transitionDuration: 150,
  transitionTimingFunction: "ease-out",
} as const;

const secondaryButton = {
  minWidth: 68,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 8,
  paddingBottom: 8,
  borderRadius: 9,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  borderWidth: 1,
  transitionProperty: "all",
  transitionDuration: 150,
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

export function ThemeToggle() {
  return (
    <View
      testID="theme-toggle"
      accessibilityLabel={`主题：${appearanceMode() === "light" ? "浅色" : appearanceMode() === "dark" ? "深色" : "跟随系统"}`}
      class="border border-border bg-muted/60"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: 10,
      }}
    >
      <Each of={APPEARANCE_OPTIONS} key={(option) => option.value}>
        {(option) => {
          const item = option();
          const active = () => appearanceMode() === item.value;
          return (
            <View
              role="button"
              testID={`theme-${item.value}`}
              accessibilityLabel={`使用${item.label}主题`}
              accessibilityState={{ selected: active() }}
              onPress={() => setAppearanceMode(item.value)}
              class={active() ? "bg-primary" : "bg-transparent"}
              style={{
                paddingLeft: 9,
                paddingRight: 9,
                paddingTop: 5,
                paddingBottom: 5,
                borderRadius: 7,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 150,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={active() ? undefined : { backgroundColor: "rgba(127,127,127,0.1)" }}
              activeStyle={{ opacity: 0.75, transform: "scale(0.97)" }}
            >
              <Text
                class={active() ? "text-primary-foreground" : "text-muted-foreground"}
                style={{ fontSize: 11, fontWeight: "600" }}
              >
                {item.label}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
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
            <Text class="text-destructive" style={{ fontSize: 12 }}>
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
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Image src={appIcon} style={{ width: 38, height: 38, borderRadius: 10 }} />
            <View style={{ flexDirection: "column", gap: 1 }}>
              <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
                示波器波形
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                波形文件库 · 上传并管理离线波形
              </Text>
            </View>
          </View>
          <ThemeToggle />
        </View>

        <View
          class="bg-card border border-border"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
            borderRadius: 12,
          }}
        >
          <View
            class="bg-accent border border-border"
            style={{
              width: 34,
              height: 34,
              borderRadius: 9,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>
              DIR
            </Text>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, fontWeight: "600" }}>
              存储位置
            </Text>
            <Text
              testID="storage-dir-label"
              class="text-foreground"
              style={{ fontSize: 12, fontWeight: "500" }}
            >
              {props.storageDir}
            </Text>
          </View>
          <View
            role="button"
            testID="change-storage"
            accessibilityLabel="修改存储位置"
            onPress={props.onChangeStorage}
            class="bg-secondary border border-border"
            style={{ ...secondaryButton, cursor: "pointer" }}
            hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
            activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              修改位置
            </Text>
          </View>
        </View>

        <View
          class="bg-card border border-border"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            padding: 12,
            borderRadius: 12,
            flexWrap: "wrap",
          }}
        >
          <View
            class="bg-accent"
            style={{
              width: 42,
              height: 42,
              borderRadius: 11,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text class="text-accent-foreground" style={{ fontSize: 22, fontWeight: "500", lineHeight: 22 }}>
              +
            </Text>
          </View>
          <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
            <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
              上传波形
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              选择 CSV 波形文件，保存到当前存储位置并加入列表
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              role="button"
              testID="upload-wave"
              accessibilityLabel="上传波形"
              onPress={props.onUpload}
              class="bg-primary"
              style={{
                ...primaryButton,
                cursor: props.uploading ? "default" : "pointer",
                opacity: props.uploading ? 0.6 : 1,
              }}
              hoverStyle={props.uploading ? undefined : { opacity: 0.9 }}
              activeStyle={props.uploading ? undefined : { transform: "scale(0.97)" }}
            >
              <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {props.uploading ? "上传中…" : "上传波形"}
              </Text>
            </View>
            <View
              role="button"
              testID="refresh-files"
              accessibilityLabel="刷新文件列表"
              onPress={props.onRefresh}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                刷新
              </Text>
            </View>
          </View>
        </View>

        {props.notice ? (
          <View
            class={
              props.notice.kind === "error"
                ? "bg-destructive/10 border border-destructive/30"
                : "bg-primary/10 border border-border"
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              paddingLeft: 11,
              paddingRight: 11,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 9,
            }}
          >
            <View
              class={props.notice.kind === "error" ? "bg-destructive" : "bg-primary"}
              style={{ width: 6, height: 6, borderRadius: 3 }}
            />
            <Text
              testID="home-notice"
              class={props.notice.kind === "error" ? "text-destructive" : "text-foreground"}
              style={{ fontSize: 12 }}
            >
              {props.notice.text}
            </Text>
          </View>
        ) : null}

        <View
          testID="wave-file-list"
          class="bg-card border border-border"
          style={{
            flex: 1,
            flexDirection: "column",
            borderRadius: 12,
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
              paddingTop: 11,
              paddingBottom: 11,
              borderBottomWidth: 1,
              borderBottomColor: "rgba(127,127,127,0.14)",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                波形文件
              </Text>
              <View
                class="bg-muted"
                style={{
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderRadius: 999,
                }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 10, fontWeight: "600" }}>
                  {props.files.length}
                </Text>
              </View>
            </View>
          </View>

          {props.loading ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                正在读取文件列表…
              </Text>
            </View>
          ) : props.error ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 6 }}>
              <View
                class="bg-destructive/10 border border-destructive/30"
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text class="text-destructive" style={{ fontSize: 18, fontWeight: "700" }}>
                  !
                </Text>
              </View>
              <Text class="text-destructive" style={{ fontSize: 13, fontWeight: "600" }}>
                无法读取存储位置
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {props.error}
              </Text>
            </View>
          ) : props.files.length === 0 ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 7 }}>
              <Image src={appIcon} style={{ width: 64, height: 64, opacity: 0.4 }} />
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                还没有波形文件
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                点击上方「上传波形」添加 CSV 波形文件
              </Text>
            </View>
          ) : (
            <Scroll style={{ flex: 1 }}>
              <View style={{ flexDirection: "column", gap: 8, padding: 8 }}>
                <Each of={props.files} key={(file) => file.path}>
                  {(file) => {
                    const item = file();
                    return (
                      <View
                        testID={`wave-file-${item.name}`}
                        role="button"
                        accessibilityLabel={item.name}
                        onPress={() => props.onOpen(item)}
                        class="bg-background border border-border"
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 10,
                          paddingBottom: 10,
                          borderRadius: 10,
                          cursor: "pointer",
                          transitionProperty: "background-color, border-color, transform",
                          transitionDuration: 150,
                          transitionTimingFunction: "ease-out",
                        }}
                        hoverStyle={{ backgroundColor: "rgba(59,130,246,0.06)" }}
                        activeStyle={{ opacity: 0.78, transform: "scale(0.995)" }}
                      >
                        <View
                          class="bg-accent border border-border"
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 10,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>
                            CSV
                          </Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                            {item.name}
                          </Text>
                          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                            {`${formatSize(item.size)}${item.mtimeMs > 0 ? ` · ${formatTime(item.mtimeMs)}` : ""}`}
                          </Text>
                        </View>
                        <Text class="text-primary" style={{ fontSize: 12, fontWeight: "600" }}>
                          打开 →
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          )}
        </View>
      </View>
    </View>
  );
}
