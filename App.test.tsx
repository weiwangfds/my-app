import { expect, open, test, type App } from "nsh/test";

const openScope = async (storage?: Record<string, string>) => {
  const app = await open("./App.tsx", { platform: "macos", width: 1080, height: 800, storage });
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  return app;
};

const plotLabel = (app: App) => app.accessibility("id:scope-plot")?.label ?? "";
const viewRange = (app: App) => {
  const match = /视图 [^；]+/.exec(plotLabel(app));
  return match ? match[0] : "";
};
const readouts = (app: App) => app.texts().filter((t) => /^-?\d+\.\d{3}$/.test(t));

const addLine = async (app: App, label: string) => {
  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem(label);
};

const onlyChannel = async (app: App, keep: number) => {
  for (let i = 0; i < 7; i++) {
    if (i !== keep) await app.press(`id:channel-toggle-${i}`);
  }
};

test("loads offline act.csv waveforms in stacked lanes with labels on the left", async () => {
  const app = await openScope();
  expect(app.texts()).toContain("示波器波形");
  expect(app.texts().some((t) => t.includes("离线数据 act.csv") && t.includes("80001 点") && t.includes("7 通道"))).toBe(true);
  expect(app.shows("id:scope-chart")).toBe(true);
  expect(app.shows("id:scope-plot")).toBe(true);
  expect(app.shows("id:shared-x-axis")).toBe(true);
  expect(app.shows("id:channel-legend")).toBe(true);
  expect(app.shows("id:channel-labels")).toBe(true);
  for (let i = 0; i < 7; i++) {
    expect(app.shows(`id:channel-toggle-${i}`)).toBe(true);
    expect(app.shows(`id:channel-label-${i}`)).toBe(true);
  }
  expect(app.texts()).toContain("CH0");
  expect(app.texts()).toContain("信号 0");
  expect(app.texts()).toContain("CH6");
  expect(app.texts()).toContain("信号 6");
  expect(readouts(app).length).toBe(21);
  expect(app.shows("id:y-axis-labels")).toBe(true);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-7")).toBe(true);
  expect(app.texts()).toContain("0.637");
  expect(app.texts()).toContain("-0.626");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
});

test("channel legend toggles channel visibility", async () => {
  const app = await openScope();
  expect(app.shows("id:channel-toggle-0")).toBe(true);
  expect(app.shows("id:channel-label-1")).toBe(true);

  await app.press("id:channel-toggle-0");
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-toggle-0")).toBe(true);
  expect(app.shows("id:channel-label-1")).toBe(true);

  await app.press("id:mode-merged");
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-label-1")).toBe(true);
  expect(app.shows("id:lane-label-2")).toBe(false);
  await app.press("id:mode-separate");
  await app.press("id:channel-toggle-0");
  expect(app.shows("id:channel-label-0")).toBe(true);

  for (let i = 0; i < 7; i++) await app.press(`id:channel-toggle-${i}`);
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-label-6")).toBe(false);
  await app.press("id:channel-toggle-2");
  expect(app.shows("id:channel-label-2")).toBe(true);
  expect(app.shows("id:channel-label-0")).toBe(false);
});

test("hidden channels in the legend turn gray", async () => {
  const app = await openScope();
  const shown = app.viewStyle("id:channel-toggle-0");
  expect(shown?.borderColors?.[0] ?? "").toContain("fbbf24");

  await app.press("id:channel-toggle-0");
  const hidden = app.viewStyle("id:channel-toggle-0");
  expect(hidden?.borderColors?.[0] ?? "").toContain("7f7f7f");
  expect(app.shows("id:channel-label-0")).toBe(false);
});

test("channel names can be edited and persist", async () => {
  const app = await openScope();
  expect(app.texts()).toContain("信号 0");

  await app.press("id:channel-name-0");
  expect(app.shows("id:channel-name-editor")).toBe(true);
  expect(app.value("id:channel-name-input")).toBe("信号 0");
  await app.clear("id:channel-name-input");
  await app.type("id:channel-name-input", "母线电压");
  await app.press("id:channel-name-save");
  expect(app.shows("id:channel-name-editor")).toBe(false);
  expect(app.texts()).toContain("母线电压");
  await app.waitUntil(() => (app.storage()["channel-names"] ?? "").includes("母线电压"));

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.texts().includes("母线电压"));
  expect(reopened.texts()).toContain("母线电压");
});

test("visible merge entry merges selected channels", async () => {
  const app = await openScope();
  expect(app.shows("id:channel-merge")).toBe(true);

  await app.press("id:channel-merge");
  expect(app.shows("id:merge-hint")).toBe(true);
  await app.press("id:channel-toggle-1");
  expect(app.shows("id:merge-selected-1")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "").toContain("22d3ee");
  await app.press("id:channel-toggle-3");
  await app.press("id:channel-toggle-5");
  expect(app.shows("id:merge-selected-3")).toBe(true);
  expect(app.shows("id:merge-selected-5")).toBe(true);
  await app.press("id:merge-apply");
  expect(app.shows("id:merge-hint")).toBe(false);
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH1 + CH3 + CH5");
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.shows("id:channel-name-label-1")).toBe(true);
  expect(app.shows("id:channel-name-label-3")).toBe(true);
  expect(app.shows("id:channel-name-label-5")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "").toContain("22d3ee");

  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-0");
  await app.press("id:channel-toggle-1");
  await app.press("id:merge-apply");
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0 + CH1 + CH3 + CH5");
});

test("exiting merge mode restores channels", async () => {
  const app = await openScope();
  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-0");
  await app.press("id:channel-toggle-2");
  expect(app.shows("id:merge-selected-0")).toBe(true);
  expect(app.shows("id:merge-selected-2")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-0")?.backgroundColor ?? "").toContain("3b82f6");

  await app.press("id:channel-merge");
  expect(app.shows("id:merge-hint")).toBe(false);
  expect(app.shows("id:merge-selected-0")).toBe(false);
  expect(app.shows("id:merge-selected-2")).toBe(false);
  expect(app.accessibility("id:channel-toggle-0")?.label).toBe("CH0 隐藏");
  expect(app.viewStyle("id:channel-toggle-0")?.backgroundColor ?? "").not.toContain("3b82f6");
  expect(app.viewStyle("id:channel-toggle-0")?.borderColors?.[0] ?? "").toContain("fbbf24");
  expect(app.shows("id:channel-label-0")).toBe(true);
  expect(app.shows("id:channel-label-2")).toBe(true);
});

test("channels can be merged and split again", async () => {
  const app = await openScope();
  expect(app.shows("id:lane-label-7")).toBe(true);
  expect(app.shows("id:channel-label-0")).toBe(true);

  await app.press("id:mode-merged");
  expect(app.shows("id:lane-label-1")).toBe(true);
  expect(app.shows("id:lane-label-2")).toBe(false);
  expect(app.accessibility("id:lane-label-1")?.label).toContain("CH0 + CH1 + CH2");
  expect(app.accessibility("id:lane-label-1")?.label).toContain("CH6");
  expect(app.texts()).toContain("CH0");
  expect(app.texts()).toContain("CH6");
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-max-1-6")).toBe(true);
  expect(app.shows("id:y-min-1-6")).toBe(true);

  await app.press("id:channel-toggle-6");
  expect(app.shows("id:channel-label-6")).toBe(false);
  expect(app.shows("id:channel-label-0")).toBe(true);

  await app.press("id:mode-separate");
  expect(app.shows("id:lane-label-2")).toBe(true);
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.shows("id:channel-label-0")).toBe(true);
  expect(app.shows("id:channel-label-6")).toBe(false);
});

test("legend right-click merges arbitrary channels and splits them again", async () => {
  const app = await openScope();

  await app.rightClick("id:channel-toggle-1");
  const mergeLabels = (app.menu() ?? []).map((entry) => entry.label);
  expect(mergeLabels).toContain("与 CH0 合并");
  await app.chooseMenuItem("与 CH0 合并");
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0 + CH1");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH2");

  await app.rightClick("id:channel-toggle-3");
  await app.chooseMenuItem("与 CH2 合并");
  expect(app.shows("id:lane-label-5")).toBe(true);
  expect(app.shows("id:lane-label-6")).toBe(false);
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH2 + CH3");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH4");

  await app.rightClick("id:channel-toggle-1");
  const splitLabels = (app.menu() ?? []).map((entry) => entry.label);
  expect(splitLabels).toContain("取消合并");
  expect(splitLabels).not.toContain("与 CH0 合并");
  await app.chooseMenuItem("取消合并");
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH1");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH2 + CH3");
});

test("channel lanes can be reordered by dragging their labels", async () => {
  const app = await openScope();
  const first = app.layout("id:channel-label-0");
  const second = app.layout("id:channel-label-1");
  const lane = app.layout("id:lane-label-1");
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(lane).not.toBeNull();
  expect((first?.y ?? 0) < (second?.y ?? 0)).toBe(true);

  await app.drag("id:lane-label-1", { x: 0, y: (lane?.height ?? 0) + 10 });
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH1");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH0");
  const firstAfter = app.layout("id:channel-label-0");
  const secondAfter = app.layout("id:channel-label-1");
  expect((firstAfter?.y ?? 0) > (secondAfter?.y ?? 0)).toBe(true);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
});

test("channel lane height can be adjusted by dragging the lane boundary", async () => {
  const app = await openScope();
  const before = Array.from({ length: 7 }, (_, index) => app.layout(`id:lane-label-${index + 1}`));
  expect(before.every((lane) => lane !== null)).toBe(true);

  await app.drag("id:lane-resize-1", { x: 0, y: 70 });
  const after = Array.from({ length: 7 }, (_, index) => app.layout(`id:lane-label-${index + 1}`));
  expect((after[0]?.height ?? 0) > (before[0]?.height ?? 0) + 30).toBe(true);
  for (let i = 1; i < 7; i++) {
    expect(Math.abs((after[i]?.height ?? 0) - (before[i]?.height ?? 0)) <= 1).toBe(true);
    expect((after[i]?.y ?? 0) > (before[i]?.y ?? 0)).toBe(true);
  }
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-max-2")).toBe(true);
});

test("mouse wheel zooms, dragging pans, and reset returns to the full view", async () => {
  const app = await openScope();
  const yBefore = readouts(app);
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");

  await app.wheel("id:scope-plot", { y: -60 });
  const zoomed = viewRange(app);
  expect(zoomed).not.toBe("视图 0.00 µs – 10.00 µs");
  expect(readouts(app)).not.toEqual(yBefore);

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  const panned = viewRange(app);
  expect(panned).not.toBe(zoomed);
  expect(panned).not.toBe("视图 0.00 µs – 10.00 µs");

  await app.press("id:mode-merged");
  expect(viewRange(app)).toBe(panned);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-2")).toBe(false);

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
});

test("right-click menu adds X and Y cursor lines and measures intervals", async () => {
  const app = await openScope();

  await app.rightClick("id:scope-plot");
  const menu = app.menu();
  expect(menu).not.toBeNull();
  const labels = (menu ?? []).map((entry) => entry.label);
  expect(labels).toContain("添加 X 光标线（时间）");
  expect(labels).toContain("添加 Y 光标线（电压）");
  expect(labels).toContain("清除全部标记");
  await app.chooseMenuItem("添加 X 光标线（时间）");
  expect(plotLabel(app)).toContain("X1 5.00 µs");
  expect(plotLabel(app)).not.toContain("Δt ");

  await app.wheel("id:scope-plot", { y: -60 });
  await app.drag("id:scope-plot", { x: 120, y: 0 });
  await addLine(app, "添加 X 光标线（时间）");
  let label = plotLabel(app);
  expect(label).toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain(" Δt ");

  await app.press("id:view-reset");
  expect(plotLabel(app)).not.toContain("X1 ");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");

  await onlyChannel(app, 0);
  await addLine(app, "添加 Y 光标线（电压）");
  expect(plotLabel(app)).toContain("Y1 ");
  await app.wheel("id:scope-plot", { y: -60 });
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("Y2 ");
  expect(label).toContain(" ΔV ");
  expect(label).not.toContain("总 ΔV");
  await app.wheel("id:scope-plot", { y: -60 });
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("Y3 ");
  expect(label).toContain("总 ΔV");
});

test("X and Y multi-line measurements coexist and accumulate", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);

  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  let label = plotLabel(app);
  expect(label).toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain("Y1 ");
  expect(label).toContain("Y2 ");
  expect(label).toContain(" Δt ");
  expect(label).toContain(" ΔV ");
  expect(label).not.toContain("总 Δt");
  expect(label).not.toContain("总 ΔV");

  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("X3 ");
  expect(label).toContain("Y3 ");
  expect(label).toContain("总 Δt");
  expect(label).toContain("总 ΔV");
  expect(label.split("X1 ").length - 1).toBe(1);
  expect(label.split("Y1 ").length - 1).toBe(1);
});

test("cursor lines can be deleted one by one or all cleared", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");

  await app.rightClick("id:scope-plot");
  const labels = (app.menu() ?? []).map((entry) => entry.label);
  expect(labels).toContain("删除 X1");
  expect(labels).toContain("删除 X2");
  expect(labels).toContain("删除 Y1");
  expect(labels).toContain("删除 Y2");
  expect(labels).toContain("清除全部标记");
  await app.chooseMenuItem("删除 X1");
  let label = plotLabel(app);
  expect(label).not.toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain("Y1 ");
  expect(label).toContain("Y2 ");

  await addLine(app, "添加 X 光标线（时间）");
  expect(plotLabel(app)).toContain("X3 ");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("清除全部标记");
  label = plotLabel(app);
  expect(label).not.toContain("X2 ");
  expect(label).not.toContain("X3 ");
  expect(label).not.toContain("Y1 ");
  expect(label).not.toContain("Y2 ");
});

test("measurement cursor lines can be dragged", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);

  await addLine(app, "添加 X 光标线（时间）");
  const xLine = () => /X1 ([^；]+)/.exec(plotLabel(app))?.[1] ?? "";
  expect(xLine()).toBe("5.00 µs");
  await app.drag("id:scope-plot", { x: 100, y: 0 });
  expect(xLine()).not.toBe("5.00 µs");

  await app.press("id:view-reset");
  await addLine(app, "添加 Y 光标线（电压）");
  const yLine = () => /Y1 ([^；]+)/.exec(plotLabel(app))?.[1] ?? "";
  const beforeY = yLine();
  await app.drag("id:scope-plot", { x: 0, y: 80 });
  expect(yLine()).not.toBe(beforeY);
});

test("hovering shows only the channel under the pointer with interpolated voltage", async () => {
  const app = await openScope();

  // The middle of the 4-lane plot has no waveform under the pointer.
  await app.hover("id:scope-plot");
  expect(plotLabel(app)).not.toContain("t = ");

  // Show one channel, then drag vertically (no horizontal pan) onto its trace at the middle time.
  await onlyChannel(app, 0);
  const layout = app.layout("id:scope-plot");
  expect(layout).not.toBeNull();
  const height = layout ? layout.height : 0;
  expect(height).toBeGreaterThan(0);
  const readout = readouts(app)[0];
  const value = Number(readout);
  const min = -0.6264;
  const max = 0.6369;
  const rawSpan = max - min;
  const y0 = min - rawSpan * 0.08;
  const y1 = max + rawSpan * 0.08;
  const padY = Math.min(7, height * 0.08);
  const waveY = padY + ((y1 - value) / (y1 - y0)) * (height - padY * 2);
  await app.drag("id:scope-plot", { x: 0, y: waveY - height / 2 });

  const label = plotLabel(app);
  expect(label).toContain("t = ");
  expect(label).toContain("µs");
  expect(label).toContain("CH0");
  expect(label).not.toContain("CH1");

  // Wheel-zoom far enough that the axis unit switches to ns, then ps.
  for (let i = 0; i < 12; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ns");
  for (let i = 0; i < 28; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ps");

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
});
