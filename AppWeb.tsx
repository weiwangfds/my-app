import { effect, mount, Picker, signal, Storage, View } from "nsh";
import { Head } from "nsh/web";
import { t } from "nsh/i18n";
import { WaveLibrary, type BuildTask, type Notice, type WaveFileMeta, type WaveformFile } from "./src/Library";
import { WaveformViewer } from "./src/WaveformViewer";
import { loadAppearance } from "./src/appearance";
import { loadLanguage } from "./src/i18n";
import { annotationStorageKey } from "./src/scope/annotations";
import {
  deleteWebFile,
  fetchWebFiles,
  fetchWebProgress,
  installWebWaveBackend,
  renameWebFile,
  uploadWebFile,
} from "./src/webWaveBackend";

const API_BASE = "/api";
const FILE_META_KEY = "waveform-file-meta";

installWebWaveBackend({ apiBase: API_BASE });

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function AppWeb() {
  loadAppearance();
  loadLanguage();
  const screen = signal<"home" | "viewer">("home");
  const selectedName = signal<string | null>(null);
  const files = signal<WaveformFile[]>([]);
  const filesLoading = signal(false);
  const filesError = signal<string | null>(null);
  const fileMeta = signal<Record<string, WaveFileMeta>>({});
  const builds = signal<BuildTask[]>([]);
  const notice = signal<Notice | null>(null);
  const uploading = signal(false);

  const loadFiles = async (silent = false) => {
    if (!silent) filesLoading.set(true);
    try {
      const remote = await fetchWebFiles(API_BASE);
      files.set(
        remote.map((file) => ({
          name: file.name,
          path: file.name,
          size: file.size,
          mtimeMs: file.mtimeMs,
        })),
      );
      filesError.set(null);
    } catch (error) {
      files.set([]);
      filesError.set(errorText(error));
    } finally {
      if (!silent) filesLoading.set(false);
    }
  };

  effect(() => {
    void Storage.getItem(FILE_META_KEY)
      .then((raw) => {
        if (!raw) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        const next: Record<string, WaveFileMeta> = {};
        for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const record = value as { remark?: unknown; tags?: unknown };
          const remark = typeof record.remark === "string" ? record.remark.slice(0, 300) : "";
          const tags = Array.isArray(record.tags)
            ? record.tags
                .filter((tag): tag is string => typeof tag === "string")
                .map((tag) => tag.trim().replace(/^#+/, ""))
                .filter((tag, index, all) => tag.length > 0 && all.indexOf(tag) === index)
                .slice(0, 20)
            : [];
          if (remark || tags.length) next[name] = { remark, tags };
        }
        fileMeta.set(next);
      })
      .catch(() => {});
    void loadFiles();
  });

  const persistFileMeta = (next: Record<string, WaveFileMeta>) => {
    fileMeta.set(next);
    void Storage.setItem(FILE_META_KEY, JSON.stringify(next)).catch(() => {});
  };

  const patchBuild = (id: string, patch: Partial<BuildTask>) => {
    builds.update((list) => list.map((build) => (build.id === id ? { ...build, ...patch } : build)));
  };

  const removeBuild = (id: string) => {
    builds.update((list) => list.filter((build) => build.id !== id));
  };

  const finishBuild = async (name: string): Promise<boolean> => {
    for (;;) {
      await delay(250);
      let progress: { status: string; progress: number; error: string | null };
      try {
        progress = await fetchWebProgress(API_BASE, name);
      } catch (error) {
        patchBuild(name, { status: "error", error: errorText(error) });
        return false;
      }
      if (progress.status === "ready") {
        patchBuild(name, { progress: 1 });
        removeBuild(name);
        return true;
      }
      if (progress.status === "error" || progress.status === "missing") {
        patchBuild(name, {
          status: "error",
          error: progress.error ?? t("app.error.parseFailed"),
        });
        return false;
      }
      patchBuild(name, {
        progress: Number.isFinite(progress.progress) ? Math.max(0, Math.min(1, progress.progress)) : 0,
      });
    }
  };

  const uploadWaveforms = async () => {
    if (uploading()) return;
    uploading.set(true);
    notice.set(null);
    try {
      const picked = await Picker.pickFiles({
        multiple: true,
        limit: 20,
        filters: [{ name: t("app.picker.csvFilter"), extensions: ["csv"] }],
      });
      if (!picked.length) return;
      const errors: string[] = [];
      let saved = 0;
      const uploadedAt = Date.now();
      for (const item of picked) {
        const name = item.name.split(/[\\/]/).pop() ?? item.name;
        if (!name.toLowerCase().endsWith(".csv")) {
          errors.push(t("app.parse.error", { name: item.name, error: t("app.error.csvOnly") }));
          continue;
        }
        if (item.status !== "read" || !item.file) {
          errors.push(t("app.parse.error", { name: item.name, error: t("app.error.fileTooLarge") }));
          continue;
        }
        const task: BuildTask = {
          id: name,
          name,
          sourcePath: name,
          destPath: name,
          size: item.size,
          uploadedAt,
          status: "queued",
          progress: 0,
          error: null,
        };
        builds.update((list) => [...list.filter((build) => build.id !== name), task]);
        try {
          await uploadWebFile(API_BASE, item.file, name);
          patchBuild(name, { status: "converting", progress: 0, error: null });
          const ok = await finishBuild(name);
          if (ok) saved += 1;
          else {
            const failed = builds().find((build) => build.id === name);
            errors.push(
              t("app.parse.error", {
                name,
                error: failed?.error ?? t("app.error.parseFailed"),
              }),
            );
          }
        } catch (error) {
          const message = errorText(error);
          patchBuild(name, { status: "error", error: message });
          errors.push(t("app.parse.error", { name, error: message }));
        }
      }
      await loadFiles(true);
      if (errors.length) {
        notice.set({
          kind: saved > 0 ? "info" : "error",
          text: `${saved > 0 ? t("app.import.summary", { count: saved }) : ""}${errors.join(t("common.listSeparator"))}`,
        });
      } else if (saved > 0) {
        notice.set({ kind: "info", text: t("app.import.done", { count: saved }) });
      }
    } catch (error) {
      notice.set({ kind: "error", text: errorText(error) });
    } finally {
      uploading.set(false);
    }
  };

  const renameWaveFile = async (file: WaveformFile, nextNameRaw: string) => {
    let raw = nextNameRaw.trim();
    if (!raw) {
      notice.set({ kind: "error", text: t("app.file.nameRequired") });
      return;
    }
    const nextName = raw.toLowerCase().endsWith(".csv") ? raw : `${raw}.csv`;
    if (nextName === "." || nextName === ".." || /[\\/]/.test(nextName)) {
      notice.set({ kind: "error", text: t("app.file.nameInvalid") });
      return;
    }
    if (nextName === file.name) return;
    try {
      await renameWebFile(API_BASE, file.name, nextName);
      const current = fileMeta();
      if (current[file.name]) {
        const next = { ...current };
        next[nextName] = next[file.name];
        delete next[file.name];
        persistFileMeta(next);
      }
      try {
        const oldKey = annotationStorageKey(file.name);
        const newKey = annotationStorageKey(nextName);
        const savedAnnotations = await Storage.getItem(oldKey);
        if (savedAnnotations) {
          await Storage.setItem(newKey, savedAnnotations);
          await Storage.removeItem(oldKey);
        }
      } catch {
        // Annotation migration is best-effort.
      }
      await loadFiles(true);
      notice.set({ kind: "info", text: t("app.file.renamed", { name: nextName }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.renameFailed", { error: errorText(error) }) });
    }
  };

  const deleteWaveFile = async (file: WaveformFile) => {
    try {
      await deleteWebFile(API_BASE, file.name);
      const current = fileMeta();
      if (current[file.name]) {
        const next = { ...current };
        delete next[file.name];
        persistFileMeta(next);
      }
      await Storage.removeItem(annotationStorageKey(file.name)).catch(() => {});
      await loadFiles(true);
      notice.set({ kind: "info", text: t("app.file.deleted", { name: file.name }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.deleteFailed", { error: errorText(error) }) });
    }
  };

  const saveFileMeta = (file: WaveformFile, nextMeta: WaveFileMeta) => {
    const next = { ...fileMeta() };
    const remark = nextMeta.remark.trim().slice(0, 300);
    const tags = nextMeta.tags.slice(0, 20);
    if (!remark && tags.length === 0) delete next[file.name];
    else next[file.name] = { remark, tags };
    persistFileMeta(next);
    notice.set({ kind: "info", text: t("app.meta.saved", { name: file.name }) });
  };

  const openFile = (file: WaveformFile) => {
    selectedName.set(file.name);
    screen.set("viewer");
  };

  const backHome = () => {
    screen.set("home");
    void loadFiles();
  };

  return (
    <View style={{ flex: 1, height: "100%" }} class="bg-background">
      <Head title="Waveform Viewer Web" lang="zh-CN" />
      <If
        when={screen() === "viewer" && selectedName() !== null}
        else={
          <WaveLibrary
            hideStorage
            storageDir="server"
            files={files()
              .filter(
                (file) => !builds().some((build) => build.name === file.name && build.status !== "error"),
              )
              .map((file) => ({ ...file, meta: fileMeta()[file.name] }))}
            loading={filesLoading()}
            error={filesError()}
            notice={notice()}
            uploading={uploading()}
            builds={builds()}
            onUpload={() => void uploadWaveforms()}
            onRefresh={() => void loadFiles()}
            onChangeStorage={() => {}}
            onOpen={openFile}
            onRename={(file, nextName) => void renameWaveFile(file, nextName)}
            onDelete={(file) => void deleteWaveFile(file)}
            onSaveMeta={saveFileMeta}
            onRetryBuild={(task) => removeBuild(task.id)}
            onDismissBuild={(task) => removeBuild(task.id)}
          />
        }
      >
        <WaveformViewer
          path={selectedName() ?? ""}
          onBack={backHome}
          files={files().map((file) => ({ name: file.name, path: file.name }))}
        />
      </If>
    </View>
  );
}

mount(AppWeb);
