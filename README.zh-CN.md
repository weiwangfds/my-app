# Waveform Viewer

[English](README.md) | [简体中文](README.zh-CN.md)

[![Build and Release](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

离线示波器波形查看器，基于 [NSH](https://nsh.dev)（TSX + Rust）构建，支持 macOS、Windows 和 Linux。可导入多通道 CSV 波形，并在后台转换为带 M4 min/max 金字塔的磁盘存储 `.wfm` 文件，在原生桌面界面中流畅浏览超大波形。

<p align="center">
  <img src="docs/screenshots/waveform-zoom-pan.gif" alt="波形查看器放大缩小与拖动演示" width="100%" />
</p>
<p align="center"><sub>七通道波形的滚轮深度缩放（纳秒级细节）、拖动平移与平滑缩回全览演示。</sub></p>

## 界面截图

<img src="docs/screenshots/waveform.png" alt="七通道示波器波形界面" width="100%" />

## 核心亮点

- **大文件依旧流畅**：CSV 在 UI 线程之外完成解析与转换；查看器只查询当前可见时间窗口，不把整个波形文件加载进内存。
- **顺滑的缩放与拖动**：M4 min/max 金字塔分块、缓存列查询和手势期间的降采样预览渲染，让千万到亿级采样点的波形也能流畅交互（已用 1.36 亿采样点数据验证）。
- **示波器视觉习惯**：最多 7 个通道，采用泰克风格通道配色、主题感知对比度、清晰迹线宽度，并支持上下分轨布局与拖动调整。
- **完整分析工作流**：文件库管理、光标测量、自动测量，以及右键快速绘制的草图标注（按文件持久化）。
- **默认英文、支持中英切换**：可随时切换 English / 简体中文，并记住上次选择的语言。

## 功能特性

- 异步上传 CSV 波形，显示单文件解析构建进度，支持重试与失败恢复
- 支持原生文件选择器，并在不可用时回退到内置文件选择器
- 多通道分轨显示或合并叠加显示，最多 7 通道，采用泰克风格配色顺序（黄、青、红、绿、橙、蓝、洋红），适配明暗主题并保持示波器风格迹线宽度
- 拖动通道调整顺序、拖动分隔线调整轨道高度、重命名通道、隐藏或合并通道
- 滚轮缩放、拖动平移、框选放大、重置视图，以及按通道自动设置电压范围
- 磁盘存储的 `.wfm` 格式，包含 M4 min/max 金字塔和可见窗口查询，适合超大波形文件
- 测量光标线（X 时间 / Y 电压），显示 Δt、ΔV 与频率读数
- 可见区域自动测量：Vpp、Vmax、Vmin、Mean、RMS、AC RMS、Frequency、Duty、Period、上升/下降时间、正负脉冲宽度、Top/Base/Vamp、过冲/预冲与边沿计数
- 按可见通道离线计算 FFT 频谱：支持矩形、Hann、Hamming、Blackman-Harris、Flat-top 窗，显示 dBV 曲线、峰值频率/幅度与 THD
- 虚拟数学通道 M：支持 A+B、A−B、A×B、A÷B、−A、|A|、A² 运算，结果可用于波形分轨、游标、自动测量、FFT、事件触发和直方图
- 离线示波器风格事件触发搜索（全波形扫描）：支持单通道电平（> < =）或跳变（从 X 到 Y）条件、多通道 AND/OR 组合，点击触发点跳转到对应位置并显示虚线标记，同时提供按通道幅度直方图（当前视窗或全局）
- 眼图与抖动分析：默认根据 CH0 频率自动计算周期并去除 idle 段，多频率时显示多个眼图；支持全局/当前视窗范围、手动填写 UI 时间及 ns/µs/ms 单位，输出抖动 RMS、峰峰值、眼高与眼宽
- 自动测量、FFT 频谱、事件触发、直方图、眼图与数学通道面板支持拖动、调整大小，并可在独立窗口中查看
- 右键草图标注：文字、时间区间、矩形、椭圆、箭头、自由画笔，支持实时预览、颜色选择、撤销、编辑、删除和按文件持久化
- 文件库管理：重命名、删除、上传时间、标签与备注，本地持久化保存
- 使用 NSH 官方 `nsh/i18n` 与 `locales/` 实现中英文界面；默认英文，并保留上次选择的语言
- 浅色 / 深色 / 跟随系统外观，通道配置与显示设置本地持久化

## 实现方式

- **原生解析与存储**（`ext/waveform-viewer-native`）：Rust 将 CSV 流式写入 `.wfm` 中间文件，包含文件头、有界分块存储和每通道 M4 min/max 金字塔层。
- **可见窗口查询**：TSX 查看器按当前时间范围和轨道宽度向 Rust 查询聚合后的 min/max 列，即使面对多 GB 级波形也能控制内存占用。
- **Canvas 渲染**（`src/ScopeChart.tsx`、`src/scope/`）：缓存分块、手势期间的自适应预览、通道轨道与坐标轴、标注图层均通过 Canvas 绘制，保证缩放和拖动流畅。
- **本地持久化**：通道名称、布局设置、标注、文件库元数据与语言偏好均保存在本地。

## 下载

从 [GitHub Releases](https://github.com/weiwangfds/waveform-viewer/releases) 获取最新构建包：

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip`（使用 Inno Setup 构建时附带 `-setup.exe` 安装包）
- **Linux**：`.tar.gz`

## 开发

需要安装 [NSH](https://nsh.dev/docs/installation) 和 Rust 工具链（应用在 `ext/waveform-viewer-native` 中自带 Rust crate）。平台打包还需要参考 NSH 文档安装对应宿主工具。

```sh
nsh run          # 在当前桌面运行，支持热重载
nsh check        # 检查 TSX 与 Rust crate 类型
nsh test         # 运行应用测试与 Rust 测试
nsh package --target macos    # 或 linux / windows
```

Linux 的 GTK/WebKit 开发包和 Windows 构建工具请参考 [NSH 安装与打包文档](https://nsh.dev/docs/installation)。

### 项目结构

```text
App.tsx                         应用入口
src/                            TSX 模块（查看器、文件库、渲染、标注等）
locales/                        中英文翻译（rust-i18n 格式）
ext/waveform-viewer-native/     Rust 原生模块（CSV 解析、.wfm 读取、金字塔查询）
docs/screenshots/               README 截图与缩放/拖动演示 GIF
nsh.json                        应用元数据与依赖
.github/workflows/release.yml   跨平台构建与 GitHub Release 工作流
```

## 发布

推送类似 `v1.0.0` 的 tag（或手动运行 **Build and Release** workflow）会在 macOS、Linux 和 Windows 上构建安装包，并发布到 GitHub Release。

```sh
git tag v1.0.0
git push origin v1.0.0
```

## 许可证

[MIT](LICENSE)
