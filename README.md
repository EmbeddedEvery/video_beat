# 卡点编排导出

音乐卡点检测 + 按标签序列随机选片编排导出。

## 快速开始

```bash
npm install
npm run dev
```

## 依赖

- 本机需安装 `ffmpeg` / `ffprobe`

## 流程

1. **导入音乐** — 拖入音频轨，点选切点定位，双击/刀片/S 键分割，可裁末尾静音，拖拽排序
2. **标签轨** — 选择视频目录，扫描文件名 `[标签]`，搜索后加入标签轨（可重复排序）
3. **检测卡点** → **按卡点选片**（片头片尾各去 5%）→ **预览** → **导出**

## 节奏与导出

- 成片时间轴 = 音频轨各段按 in/out 顺序拼接
- 切点关键帧对齐；优先 `-c copy`，失败或定格时重编码
- 混音以视频时长为准，原片音频约 70% + 背景音乐
- 素材在 NAS 上时建议先拷到本地再导出

## 技术栈

React 19 / Electron 35 / Vite 6 / TypeScript / vite-plugin-electron / FFmpeg

## 项目结构

```
beat-arranger/
  electron/     Electron 主进程（卡点检测 / 选片 / FFmpeg 导出）
  src/          双轨时间轴 UI
  examples/     示例 tags / beats 配置
  scripts/      Electron 安装修复脚本
  index.html
  package.json
  vite.config.ts
```

## 许可证

MIT
