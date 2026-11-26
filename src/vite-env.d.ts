/// <reference types="vite/client" />

interface BeatDetectResult {
  music: string
  duration: number
  sampleRate: number
  beats: number[]
  bpmEstimate: number | null
  minIntervalSec?: number
  maxIntervalSec?: number
}

interface ArrangeConfig {
  tags?: string[]
  sequence?: string[]
  videoFolder: string
  music?: string
  beatsFile?: string
  minClipSec?: number
  seed?: number | null
}

interface BeatsFile {
  music?: string
  duration: number
  beats: number[]
}

interface MusicPart {
  path: string
  plays: number
  duration: number
}

interface PickedClip {
  index: number
  tag: string
  videoPath: string
  videoName: string
  startSec: number
  durationSec: number
  timelineStart: number
  timelineEnd: number
  pad: boolean
}

interface ArrangePlan {
  musicParts: MusicPart[]
  duration: number
  clips: PickedClip[]
}

interface MusicTrack {
  id: string
  path: string
  name: string
  plays: number
}

interface ComposeTimelineResult {
  duration: number
  beats: number[]
  parts: MusicPart[]
}

interface WindowApi {
  selectMusic: () => Promise<string[]>
  selectFolder: () => Promise<string | null>
  selectJson: () => Promise<string | null>
  saveVideo: (defaultName: string) => Promise<string | null>
  detectBeats: (
    musicPath: string,
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => Promise<{ ok: true; result: BeatDetectResult } | { ok: false; error: string }>
  composeTimeline: (
    tracks: { path: string; plays: number }[],
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => Promise<
    | { ok: true; duration: number; beats: number[]; parts: MusicPart[] }
    | { ok: false; error: string }
  >
  readJson: (
    filePath: string,
  ) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>
  pathKind: (
    targetPath: string,
  ) => Promise<
    | { ok: true; kind: 'file' | 'dir' }
    | { ok: false; error: string }
  >
  listVideos: (
    folderPath: string,
  ) => Promise<
    | {
        ok: true
        videos: { name: string; path: string; tags: string[] }[]
      }
    | { ok: false; error: string }
  >
  buildPlan: (
    config: ArrangeConfig,
    beats: BeatsFile,
    musicParts: MusicPart[],
  ) => Promise<{ ok: true; plan: ArrangePlan } | { ok: false; error: string }>
  exportPlan: (
    plan: ArrangePlan,
    outputPath: string,
  ) => Promise<
    { ok: true; outputPath: string } | { ok: false; error: string }
  >
  previewPlan: (
    plan: ArrangePlan,
  ) => Promise<
    | { ok: true; path: string; url: string }
    | { ok: false; error: string }
  >
  getPathForFile: (file: File) => string
  onExportProgress: (cb: (message: string) => void) => () => void
}

interface Window {
  api: WindowApi
}
