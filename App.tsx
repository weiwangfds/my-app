import { effect, mount, Picker, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { mkdir, readdir, stat } from "fs/promises";
import { homedir } from "os";
import { basename, isAbsolute, join } from "path";
import { WaveFiles } from "my-app-native";
import { WaveLibrary, type Notice, type WaveformFile } from "./src/Library";
import { StorageSetup } from "./src/StorageSetup";
import { loadAppearance } from "./src/appearance";
import { WaveformViewer } from "./src/WaveformViewer";
import { waveCachePath } from "./src/scopeData";

const STORAGE_DIR_KEY = "waveform-storage-dir";
const WAVE_CACHE_DIR = ".waveforms";
const DEFAULT_STORAGE_DIR = (() => {
  try {
    return join(homedir(), "Waveforms");
  } catch {
    return "/tmp/Waveforms";
  }
})();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function App() {
  loadAppearance();
  const storageLoaded = signal(false);
  const storageDir = signal<string | null>(null);
  const screen = signal<"home" | "viewer" | "settings">("home");
  const selectedPath = signal<string | null>(null);
  const files = signal<WaveformFile[]>([]);
  const filesLoading = signal(false);
  const filesError = signal<string | null>(null);
  const notice = signal<Notice | null>(null);
  const uploading = signal(false);
  const storageDraft = signal(DEFAULT_STORAGE_DIR);
  const storageError = signal<string | null>(null);
  const storageSaving = signal(false);

  const loadFiles = async (dir: string) => {
    filesLoading.set(true);
    try {
      const byName = new Map<string, WaveformFile>();
      const cacheDir = join(dir, WAVE_CACHE_DIR);
      try {
        const cached = await readdir(cacheDir, { withFileTypes: true });
        for (const entry of cached) {
          if (entry.isDirectory() || !entry.name.toLowerCase().endsWith(".wfm")) continue;
          const path = join(cacheDir, entry.name);
          try {
            const info = await stat(path);
            if (!info.isFile()) continue;
            const name = entry.name.slice(0, -4);
            byName.set(name, { name, path, size: info.size, mtimeMs: info.mtimeMs });
          } catch {
            // Ignore files removed while listing.
          }
        }
      } catch {
        // No cache directory yet.
      }
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() || !entry.name.toLowerCase().endsWith(".csv")) continue;
        const path = join(dir, entry.name);
        let size = 0;
        let mtimeMs = 0;
        try {
          const info = await stat(path);
          if (!info.isFile()) continue;
          size = info.size;
          mtimeMs = info.mtimeMs;
        } catch {
          continue;
        }
        const existing = byName.get(entry.name);
        if (existing && existing.mtimeMs >= mtimeMs) continue;
        byName.set(entry.name, { name: entry.name, path, size, mtimeMs });
      }
      const items = Array.from(byName.values());
      items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
      files.set(items);
      filesError.set(null);
    } catch (error) {
      files.set([]);
      filesError.set(errorText(error));
    } finally {
      filesLoading.set(false);
    }
  };

  effect(() => {
    void (async () => {
      let saved: string | null = null;
      try {
        saved = await Storage.getItem(STORAGE_DIR_KEY);
      } catch {
        saved = null;
      }
      const dir = saved && saved.trim() ? saved.trim() : null;
      storageDir.set(dir);
      storageDraft.set(dir ?? DEFAULT_STORAGE_DIR);
      storageLoaded.set(true);
      if (dir) {
        try {
          await mkdir(dir, { recursive: true });
        } catch {
          // loadFiles reports unreadable folders.
        }
        await loadFiles(dir);
      }
    })();
  });

  const confirmStorage = async () => {
    const raw = storageDraft().trim();
    let dir = raw;
    if (raw === "~") dir = homedir();
    else if (raw.startsWith("~/") || raw.startsWith("~\\")) dir = join(homedir(), raw.slice(2));
    if (!dir || !isAbsolute(dir)) {
      storageError.set("请输入有效的绝对路径，或使用 ~ 开头的用户目录路径。");
      return;
    }
    storageSaving.set(true);
    storageError.set(null);
    try {
      await mkdir(dir, { recursive: true });
      await Storage.setItem(STORAGE_DIR_KEY, dir);
      storageDir.set(dir);
      screen.set("home");
      notice.set(null);
      await loadFiles(dir);
    } catch (error) {
      storageError.set(errorText(error));
    } finally {
      storageSaving.set(false);
    }
  };

  const pickStorageFolder = async () => {
    storageError.set(null);
    try {
      const picked = await WaveFiles.pickFolder(storageDraft().trim() || null);
      if (picked) storageDraft.set(picked);
    } catch (error) {
      storageError.set(errorText(error));
    }
  };

  const uploadWaveforms = async () => {
    const dir = storageDir();
    if (!dir || uploading()) return;
    uploading.set(true);
    notice.set(null);
    try {
      const errors: string[] = [];
      let saved = 0;
      let nativePaths: string[] | null | undefined;
      try {
        nativePaths = await WaveFiles.pickCsvFiles();
      } catch {
        // Headless/unsupported desktop dialogs fall back to the byte picker.
        nativePaths = undefined;
      }
      if (nativePaths !== undefined) {
        if (!nativePaths || nativePaths.length === 0) return;
        for (const sourcePath of nativePaths) {
          const name = basename(sourcePath);
          if (!name.toLowerCase().endsWith(".csv")) {
            errors.push(`${sourcePath}：仅支持 CSV 波形文件`);
            continue;
          }
          try {
            await WaveFiles.convertCsv(sourcePath, waveCachePath(join(dir, name)));
            saved += 1;
          } catch (error) {
            errors.push(`${name}：${errorText(error)}`);
          }
        }
      } else {
        const picked = await Picker.pickFiles({
          multiple: true,
          limit: 20,
          filters: [{ name: "波形文件 (CSV)", extensions: ["csv"] }],
        });
        if (!picked.length) return;
        for (const item of picked) {
          if (item.status !== "read" || !item.file) {
            errors.push(`${item.name}：文件过大`);
            continue;
          }
          const name = basename(item.name);
          if (!name.toLowerCase().endsWith(".csv")) {
            errors.push(`${item.name}：仅支持 CSV 波形文件`);
            continue;
          }
          try {
            const bytes = await item.file.bytes();
            const csvPath = join(dir, name);
            await WaveFiles.saveFile(csvPath, bytes);
            await WaveFiles.convertCsv(csvPath, waveCachePath(csvPath));
            saved += 1;
          } catch (error) {
            errors.push(`${name}：${errorText(error)}`);
          }
        }
      }
      await loadFiles(dir);
      if (errors.length) {
        notice.set({
          kind: saved > 0 ? "info" : "error",
          text: `${saved > 0 ? `已导入 ${saved} 个文件；` : ""}${errors.join("；")}`,
        });
      } else if (saved > 0) {
        notice.set({ kind: "info", text: `已导入并预计算 ${saved} 个波形文件` });
      }
    } catch (error) {
      notice.set({ kind: "error", text: errorText(error) });
    } finally {
      uploading.set(false);
    }
  };

  const changeStorage = () => {
    storageDraft.set(storageDir() ?? DEFAULT_STORAGE_DIR);
    storageError.set(null);
    screen.set("settings");
  };

  const openFile = (file: WaveformFile) => {
    selectedPath.set(file.path);
    screen.set("viewer");
  };

  const backHome = () => {
    screen.set("home");
    const dir = storageDir();
    if (dir) void loadFiles(dir);
  };

  return (
    <View style={{ flex: 1 }} class="bg-background">
      <If
        when={!storageLoaded()}
        else={
          <If
            when={storageDir() === null}
            else={
              <If
                when={screen() === "settings"}
                else={
                  <If
                    when={screen() === "viewer" && selectedPath() !== null}
                    else={
                      <WaveLibrary
                        storageDir={storageDir() ?? ""}
                        files={files()}
                        loading={filesLoading()}
                        error={filesError()}
                        notice={notice()}
                        uploading={uploading()}
                        onUpload={() => void uploadWaveforms()}
                        onRefresh={() => {
                          const dir = storageDir();
                          if (dir) void loadFiles(dir);
                        }}
                        onChangeStorage={changeStorage}
                        onOpen={openFile}
                      />
                    }
                  >
                    <WaveformViewer path={selectedPath() ?? ""} onBack={backHome} />
                  </If>
                }
              >
                <StorageSetup
                  editing
                  value={storageDraft()}
                  error={storageError()}
                  saving={storageSaving()}
                  onChange={(value) => storageDraft.set(value)}
                  onPickFolder={() => void pickStorageFolder()}
                  onConfirm={() => void confirmStorage()}
                  onCancel={() => {
                    storageError.set(null);
                    screen.set("home");
                  }}
                />
              </If>
            }
          >
            <StorageSetup
              editing={false}
              value={storageDraft()}
              error={storageError()}
              saving={storageSaving()}
              onChange={(value) => storageDraft.set(value)}
              onPickFolder={() => void pickStorageFolder()}
              onConfirm={() => void confirmStorage()}
              onCancel={() => {}}
            />
          </If>
        }
      >
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text testID="app-loading" class="text-muted-foreground" style={{ fontSize: 13 }}>
            正在加载…
          </Text>
        </View>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" defaultSize={{ width: 1080, height: 820 }}>
    {App}
  </Window>
));
