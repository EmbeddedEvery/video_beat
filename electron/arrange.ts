import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const VIDEO_EXTS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.webm',
  '.m4v',
  '.wmv',
  '.flv',
])

const TAG_RE = /^\[([^\]]+)\]/

export type ArrangeConfig = {
  /** 标签列表，按书写顺序循环使用（不打乱） */
  tags?: string[]
  /** @deprecated 兼容旧配置，等同 tags */
  sequence?: string[]
  videoFolder: string
  music?: string
  beatsFile?: string
  /** 丢弃过短的卡点间隔（秒），默认 5 */
  minClipSec?: number
  /** 随机种子，便于复现选片；null/省略则每次不同 */
  seed?: number | null
}

export function resolveConfigTags(config: ArrangeConfig): string[] {
  const raw = config.tags ?? config.sequence ?? []
  return raw.map((t) => String(t).trim()).filter((t) => t.length > 0)
}

export type BeatsFile = {
  /** 兼容旧字段；导出以 musicParts 为准 */
  music?: string
  duration: number
  beats: number[]
}

export type MusicPart = {
  path: string
  plays: number
  duration: number
}

export type PickedClip = {
  index: number
  tag: string
  videoPath: string
  videoName: string
  startSec: number
  durationSec: number
  timelineStart: number
  timelineEnd: number
  /** 片源短于卡点间隔时，定格补足到节奏时长（不拉长卡点） */
  pad: boolean
}

export type ArrangePlan = {
  musicParts: MusicPart[]
  duration: number
  clips: PickedClip[]
}

function parseLeadingTags(filename: string): string[] {
  const tags: string[] = []
  let rest = filename
  while (true) {
    const match = rest.match(TAG_RE)
    if (!match) break
    tags.push(match[1])
    rest = rest.slice(match[0].length)
  }
  return tags
}

function mulberry32(seed: number) {
  let t = seed >>> 0
  return () => {
    t += 0x6d2b79f5
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

function run(
  cmd: string,
  args: string[],
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }))
  })
}

function ffprobeJson(filePath: string, entries: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        entries,
        '-of',
        'json',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString()
    })
    child.stderr.on('data', (c: Buffer) => {
      err += c.toString()
    })
    child.on('error', reject)
    child.on('close', (c) => {
      if (c !== 0) {
        reject(new Error(err.trim() || `ffprobe exited ${c}`))
        return
      }
      try {
        resolve(JSON.parse(out) as unknown)
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  })
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const data = (await ffprobeJson(filePath, 'format=duration')) as {
    format?: { duration?: string }
  }
  const n = Number(data.format?.duration)
  if (!Number.isFinite(n) || n <= 0) throw new Error(`无法读取时长: ${filePath}`)
  return n
}

async function ffprobeVideoSize(
  filePath: string,
): Promise<{ width: number; height: number; fps: number }> {
  const data = (await ffprobeJson(
    filePath,
    'stream=width,height,r_frame_rate,avg_frame_rate',
  )) as {
    streams?: {
      width?: number
      height?: number
      r_frame_rate?: string
      avg_frame_rate?: string
    }[]
  }
  const stream = data.streams?.find((s) => s.width && s.height) ?? data.streams?.[0]
  const width = stream?.width ?? 1280
  const height = stream?.height ?? 720
  const rate = stream?.avg_frame_rate || stream?.r_frame_rate || '30/1'
  const [a, b] = rate.split('/').map(Number)
  let fps = b ? a / b : Number(rate)
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) fps = 30
  return { width, height, fps: Math.round(fps * 1000) / 1000 }
}

async function ffprobeHasAudio(filePath: string): Promise<boolean> {
  const data = (await ffprobeJson(filePath, 'stream=codec_type')) as {
    streams?: { codec_type?: string }[]
  }
  return Boolean(data.streams?.some((s) => s.codec_type === 'audio'))
}

export async function listTaggedVideos(folderPath: string) {
  const entries = await fs.readdir(folderPath, { withFileTypes: true })
  const videos: { name: string; path: string; tags: string[] }[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const ext = path.extname(entry.name).toLowerCase()
    if (!VIDEO_EXTS.has(ext)) continue
    const tags = parseLeadingTags(entry.name)
    videos.push({
      name: entry.name,
      path: path.join(folderPath, entry.name),
      tags,
    })
  }
  videos.sort((a, b) =>
    a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
  )
  return videos
}

/** 严格按卡点切段：保留所有相邻卡点间隔（极短的 <0.12s 合并跳过） */
function buildSegments(
  beats: number[],
  duration: number,
): { start: number; end: number }[] {
  const points = [
    0,
    ...beats.filter((t) => t > 0.05 && t < duration - 0.05),
    duration,
  ]
  const uniq: number[] = []
  for (const t of points) {
    const rounded = Number(t.toFixed(4))
    if (uniq.length === 0 || rounded - uniq[uniq.length - 1] >= 0.01) {
      uniq.push(rounded)
    }
  }
  const segments: { start: number; end: number }[] = []
  for (let i = 0; i < uniq.length - 1; i++) {
    const start = uniq[i]
    const end = uniq[i + 1]
    if (end - start >= 0.12) segments.push({ start, end })
  }
  return segments
}

export async function buildArrangePlan(
  config: ArrangeConfig,
  beats: BeatsFile,
  musicParts: MusicPart[],
): Promise<ArrangePlan> {
  const tags = resolveConfigTags(config)
  if (tags.length === 0) throw new Error('配置 tags 不能为空，例如 ["阳光","阴天"]')
  if (!config.videoFolder) throw new Error('配置缺少 videoFolder')
  if (!musicParts.length) throw new Error('缺少音乐')

  const segments = buildSegments(beats.beats, beats.duration)
  if (segments.length === 0) throw new Error('卡点过密或无效，没有可用片段')

  const videos = await listTaggedVideos(config.videoFolder)
  if (videos.length === 0) throw new Error('视频文件夹中没有视频')

  const byTag = new Map<string, typeof videos>()
  for (const v of videos) {
    for (const tag of v.tags) {
      const list = byTag.get(tag) ?? []
      list.push(v)
      byTag.set(tag, list)
    }
  }

  for (const tag of tags) {
    if (!byTag.has(tag) || (byTag.get(tag)?.length ?? 0) === 0) {
      throw new Error(`找不到带标签 [${tag}] 的视频`)
    }
  }

  const rand =
    config.seed === null || config.seed === undefined
      ? Math.random
      : mulberry32(Number(config.seed) || 1)

  const durationCache = new Map<string, number>()
  async function durationOf(p: string) {
    const cached = durationCache.get(p)
    if (cached !== undefined) return cached
    const d = await ffprobeDuration(p)
    durationCache.set(p, d)
    return d
  }

  const recent = new Set<string>()
  const clips: PickedClip[] = []

  for (let i = 0; i < segments.length; i++) {
    // 严格按 JSON 里的 tags 顺序循环，不打乱
    const tag = tags[i % tags.length]
    const pool = byTag.get(tag) ?? []
    const seg = segments[i]
    const need = seg.end - seg.start

    /** 裁掉片头/片尾各 5%，只用中间 90% */
    const EDGE_TRIM = 0.05
    const scored: { video: (typeof pool)[0]; dur: number; usable: number }[] =
      []
    for (const v of pool) {
      const dur = await durationOf(v.path)
      const usable = Math.max(0, dur * (1 - EDGE_TRIM * 2))
      scored.push({ video: v, dur, usable })
    }
    scored.sort((a, b) => b.usable - a.usable)

    const longEnough = scored.filter((s) => s.usable >= need - 0.02)
    const preferLong = longEnough.filter((s) => !recent.has(s.video.path))
    const preferAny = scored.filter((s) => !recent.has(s.video.path))
    const pickPool =
      preferLong.length > 0
        ? preferLong
        : longEnough.length > 0
          ? longEnough
          : preferAny.length > 0
            ? preferAny
            : scored
    const chosen = pickPool[Math.floor(rand() * pickPool.length)]
    if (!chosen || chosen.dur <= 0.1) {
      throw new Error(`标签 [${tag}] 没有可用视频`)
    }

    const picked = chosen.video
    const vdur = chosen.dur
    const usableStart = vdur * EDGE_TRIM
    const usableEnd = vdur * (1 - EDGE_TRIM)
    const usableLen = Math.max(0, usableEnd - usableStart)
    recent.add(picked.path)
    if (recent.size > Math.min(8, pool.length)) {
      const first = recent.values().next().value
      if (first) recent.delete(first)
    }

    // 严格卡点时长：只在中间 90% 内取 need 秒；不够则从可用起点截并定格补足
    let startSec = usableStart
    let pad = false
    if (usableLen >= need - 0.02) {
      const slack = usableLen - need
      startSec = slack > 0.05 ? usableStart + rand() * slack : usableStart
      pad = false
    } else {
      startSec = usableStart
      pad = true
    }

    clips.push({
      index: i,
      tag,
      videoPath: picked.path,
      videoName: picked.name,
      startSec: Number(startSec.toFixed(3)),
      durationSec: Number(need.toFixed(3)),
      timelineStart: seg.start,
      timelineEnd: seg.end,
      pad,
    })
  }

  return {
    musicParts,
    duration: beats.duration,
    clips,
  }
}

export type ExportOptions = {
  /** 预览：更快编码参数（仅在无损失败回退时用） */
  preview?: boolean
}

function even(n: number) {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

/** 仅读取关键帧时间戳（LosslessCut 同类思路） */
async function ffprobeKeyframes(filePath: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-skip_frame',
        'nokey',
        '-show_entries',
        'frame=pts_time',
        '-of',
        'csv=p=0',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString()
    })
    child.stderr.on('data', (c: Buffer) => {
      err += c.toString()
    })
    child.on('error', reject)
    child.on('close', (c) => {
      if (c !== 0) {
        reject(new Error(err.trim() || `ffprobe keyframes failed`))
        return
      }
      const keys = out
        .split(/\r?\n/)
        .map((l) => Number(l.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0)
      resolve(keys)
    })
  })
}

function snapToKeyframeStart(t: number, keys: number[]): number {
  if (keys.length === 0) return Math.max(0, t)
  let best = keys[0]
  for (const k of keys) {
    if (k <= t + 0.001) best = k
    else break
  }
  return best
}

function snapToKeyframeEnd(
  t: number,
  keys: number[],
  fileDuration: number,
): number {
  if (keys.length === 0) return Math.min(fileDuration, t)
  for (const k of keys) {
    if (k >= t - 0.001) return k
  }
  return fileDuration
}

async function buildConcatAudio(
  parts: MusicPart[],
  outPath: string,
  tmp: string,
  onProgress?: (message: string) => void,
  audioBitrate = '320k',
) {
  if (parts.length === 0) throw new Error('没有音乐')
  onProgress?.('拼接音乐轨…')
  const normalized: string[] = []
  let n = 0
  for (const part of parts) {
    const plays = Math.max(1, Math.floor(part.plays))
    for (let p = 0; p < plays; p++) {
      const wav = path.join(tmp, `audio_${String(n).padStart(4, '0')}.wav`)
      const { code, stderr } = await run('ffmpeg', [
        '-y',
        '-i',
        part.path,
        '-ac',
        '2',
        '-ar',
        '44100',
        wav,
      ])
      if (code !== 0) {
        throw new Error(`音乐转码失败: ${stderr.slice(-300)}`)
      }
      normalized.push(wav)
      n++
    }
  }
  const listFile = path.join(tmp, 'audio-concat.txt')
  await fs.writeFile(
    listFile,
    normalized.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf8',
  )
  const { code, stderr } = await run('ffmpeg', [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listFile,
    '-c:a',
    'aac',
    '-b:a',
    audioBitrate,
    outPath,
  ])
  if (code !== 0) throw new Error(`音乐拼接失败: ${stderr.slice(-400)}`)
}

/** copy 切开的 MP4 直接 concat 会卡在第一段：先转 MPEG-TS 再拼（LosslessCut 同思路） */
async function remuxToMpegTs(input: string, output: string): Promise<boolean> {
  const attempts = [
    ['-c', 'copy', '-bsf:v', 'h264_mp4toannexb'],
    ['-c', 'copy', '-bsf:v', 'hevc_mp4toannexb'],
    ['-c', 'copy'],
  ] as const
  for (const extra of attempts) {
    const r = await run('ffmpeg', [
      '-y',
      '-i',
      input,
      ...extra,
      '-f',
      'mpegts',
      output,
    ])
    if (r.code === 0) return true
  }
  // 最后退路：轻量重编码成 TS
  const enc = await run('ffmpeg', [
    '-y',
    '-i',
    input,
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-f',
    'mpegts',
    output,
  ])
  return enc.code === 0
}

async function concatMpegTsToMp4(
  tsFiles: string[],
  outMp4: string,
  tmp: string,
): Promise<void> {
  const listFile = path.join(tmp, 'ts-concat.txt')
  await fs.writeFile(
    listFile,
    tsFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf8',
  )
  let r = await run('ffmpeg', [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listFile,
    '-c',
    'copy',
    '-bsf:a',
    'aac_adtstoasc',
    '-movflags',
    '+faststart',
    outMp4,
  ])
  if (r.code !== 0) {
    r = await run('ffmpeg', [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-preset',
      'fast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outMp4,
    ])
  }
  if (r.code !== 0) {
    throw new Error(`片段拼接失败: ${r.stderr.slice(-500)}`)
  }
}

async function muxMixedAudio(
  videoFile: string,
  musicPath: string,
  outputPath: string,
  audioBitrate: string,
): Promise<{ code: number; stderr: string }> {
  return run('ffmpeg', [
    '-y',
    '-i',
    videoFile,
    '-i',
    musicPath,
    '-filter_complex',
    '[0:a][1:a]amix=inputs=2:duration=shortest:dropout_transition=0:weights=0.7|1:normalize=0[a]',
    '-map',
    '0:v:0',
    '-map',
    '[a]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    audioBitrate,
    '-shortest',
    '-fflags',
    '+genpts',
    '-movflags',
    '+faststart',
    outputPath,
  ])
}

/**
 * LosslessCut 风格：切点吸附关键帧，优先 -c copy；失败再回退重编码。
 * 卡点可能略有偏移，可接受。
 */
export async function exportArrangement(
  plan: ArrangePlan,
  outputPath: string,
  onProgress?: (message: string) => void,
  options: ExportOptions = {},
): Promise<void> {
  if (plan.clips.length === 0) throw new Error('没有可导出的片段')
  if (!plan.musicParts?.length) throw new Error('没有音乐轨')

  const preview = Boolean(options.preview)
  const audioBitrate = preview ? '160k' : '320k'
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'beat-arranger-'))

  try {
    onProgress?.('关键帧分析（尽量无损剪切）…')
    const keyCache = new Map<string, number[]>()
    const durCache = new Map<string, number>()
    const audioCache = new Map<string, boolean>()

    async function keysOf(p: string) {
      let k = keyCache.get(p)
      if (!k) {
        try {
          k = await ffprobeKeyframes(p)
        } catch {
          k = []
        }
        keyCache.set(p, k)
      }
      return k
    }
    async function durOf(p: string) {
      let d = durCache.get(p)
      if (d === undefined) {
        d = await ffprobeDuration(p)
        durCache.set(p, d)
      }
      return d
    }
    async function hasAud(p: string) {
      let h = audioCache.get(p)
      if (h === undefined) {
        h = await ffprobeHasAudio(p)
        audioCache.set(p, h)
      }
      return h
    }

    const clipFiles: string[] = []
    let copyOkCount = 0

    for (const clip of plan.clips) {
      const out = path.join(
        tmp,
        `clip_${String(clip.index).padStart(4, '0')}.mp4`,
      )
      const fileDur = await durOf(clip.videoPath)
      const keys = await keysOf(clip.videoPath)
      const hasAudio = await hasAud(clip.videoPath)

      // 吸附关键帧：起点取 ≤ 目标的最近关键帧，终点取 ≥ 目标的最近关键帧
      const desiredStart = clip.startSec
      const desiredEnd = Math.min(
        fileDur,
        clip.startSec + clip.durationSec,
      )
      let start = snapToKeyframeStart(desiredStart, keys)
      let end = snapToKeyframeEnd(desiredEnd, keys, fileDur)
      if (end <= start + 0.05) {
        // 关键帧过稀：至少切出一小段
        end = Math.min(fileDur, start + Math.max(0.2, clip.durationSec))
      }
      let dur = Number((end - start).toFixed(3))

      let usedCopy = false
      if (!clip.pad) {
        // 优先无损 copy（LosslessCut 核心）
        const copyArgs = [
          '-y',
          '-ss',
          String(start),
          '-i',
          clip.videoPath,
          '-t',
          String(dur),
          '-c',
          'copy',
          '-avoid_negative_ts',
          'make_zero',
          ...(hasAudio ? [] : ['-an']),
          out,
        ]
        const copied = await run('ffmpeg', copyArgs)
        if (copied.code === 0) {
          // 重置时间戳，避免 concat 后卡在第一段
          const reset = path.join(
            tmp,
            `clip_${String(clip.index).padStart(4, '0')}_reset.mp4`,
          )
          const resetRun = await run('ffmpeg', [
            '-y',
            '-i',
            out,
            '-c',
            'copy',
            '-fflags',
            '+genpts',
            '-avoid_negative_ts',
            'make_zero',
            '-muxpreload',
            '0',
            '-muxdelay',
            '0',
            reset,
          ])
          if (resetRun.code === 0) {
            await fs.rename(reset, out)
          }

          if (!hasAudio) {
            const withSilence = path.join(
              tmp,
              `clip_${String(clip.index).padStart(4, '0')}_a.mp4`,
            )
            const sil = await run('ffmpeg', [
              '-y',
              '-i',
              out,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=channel_layout=stereo:sample_rate=44100',
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '128k',
              '-shortest',
              withSilence,
            ])
            if (sil.code === 0) {
              await fs.rename(withSilence, out)
              usedCopy = true
            }
          } else {
            usedCopy = true
          }
        }
      }

      if (!usedCopy) {
        // 回退重编码（定格补足 / copy 失败）
        const ref = await ffprobeVideoSize(clip.videoPath)
        let width = even(ref.width)
        let height = even(ref.height)
        if (preview && width > 1280) {
          height = even((height * 1280) / width)
          width = 1280
        }
        const fps = preview ? Math.min(ref.fps, 30) : ref.fps
        const crf = preview ? '26' : '18'
        const preset = preview ? 'veryfast' : 'fast'
        const baseVf =
          `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
          `fps=${fps},format=yuv420p`
        const vf = clip.pad
          ? `${baseVf},tpad=stop_mode=clone:stop_duration=${clip.durationSec}`
          : baseVf
        const afBase =
          'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo'
        const af = clip.pad
          ? `${afBase},apad=whole_dur=${clip.durationSec}`
          : afBase
        // pad 场景仍按计划卡点时长；其它回退用吸附后的 dur
        const cutStart = clip.pad ? clip.startSec : start
        const cutDur = clip.pad ? clip.durationSec : dur

        const args = hasAudio
          ? [
              '-y',
              '-ss',
              String(cutStart),
              '-i',
              clip.videoPath,
              '-t',
              String(cutDur),
              '-vf',
              vf,
              '-af',
              af,
              '-c:v',
              'libx264',
              '-crf',
              crf,
              '-preset',
              preset,
              '-pix_fmt',
              'yuv420p',
              '-c:a',
              'aac',
              '-b:a',
              '192k',
              '-ar',
              '44100',
              '-ac',
              '2',
              '-movflags',
              '+faststart',
              out,
            ]
          : [
              '-y',
              '-ss',
              String(cutStart),
              '-i',
              clip.videoPath,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=channel_layout=stereo:sample_rate=44100',
              '-t',
              String(cutDur),
              '-vf',
              vf,
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'libx264',
              '-crf',
              crf,
              '-preset',
              preset,
              '-pix_fmt',
              'yuv420p',
              '-c:a',
              'aac',
              '-b:a',
              '192k',
              '-shortest',
              '-movflags',
              '+faststart',
              out,
            ]
        const enc = await run('ffmpeg', args)
        if (enc.code !== 0) {
          throw new Error(
            `切割失败 ${clip.videoName}: ${enc.stderr.slice(-500)}`,
          )
        }
      } else {
        copyOkCount++
      }

      clipFiles.push(out)
      onProgress?.(
        `片段 ${clip.index + 1}/${plan.clips.length} [${clip.tag}]` +
          (usedCopy ? ' ·无损' : ' ·重编码'),
      )
    }

    onProgress?.('MPEG-TS 中转拼接（修复 copy 后卡顿）…')
    const tsFiles: string[] = []
    for (let i = 0; i < clipFiles.length; i++) {
      const ts = path.join(tmp, `seg_${String(i).padStart(4, '0')}.ts`)
      const ok = await remuxToMpegTs(clipFiles[i], ts)
      if (!ok) {
        throw new Error(`片段转 TS 失败: #${i + 1}`)
      }
      tsFiles.push(ts)
    }

    const joined = path.join(tmp, 'joined.mp4')
    await concatMpegTsToMp4(tsFiles, joined, tmp)

    const audioPath = path.join(tmp, 'music.m4a')
    await buildConcatAudio(
      plan.musicParts,
      audioPath,
      tmp,
      onProgress,
      audioBitrate,
    )

    onProgress?.(
      `合成（原片音频70%+音乐；无损切 ${copyOkCount}/${plan.clips.length}）…`,
    )
    const mux = await muxMixedAudio(
      joined,
      audioPath,
      outputPath,
      audioBitrate,
    )
    if (mux.code !== 0) {
      // 视频 copy + amix 失败时整段重编码混音
      onProgress?.('混音回退重编码…')
      const fallback = await run('ffmpeg', [
        '-y',
        '-i',
        joined,
        '-i',
        audioPath,
        '-filter_complex',
        '[0:a][1:a]amix=inputs=2:duration=shortest:dropout_transition=0:weights=0.7|1:normalize=0[a]',
        '-map',
        '0:v:0',
        '-map',
        '[a]',
        '-c:v',
        'libx264',
        '-crf',
        preview ? '26' : '18',
        '-preset',
        preview ? 'veryfast' : 'fast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        audioBitrate,
        '-shortest',
        '-movflags',
        '+faststart',
        outputPath,
      ])
      if (fallback.code !== 0) {
        throw new Error(`导出失败: ${fallback.stderr.slice(-600)}`)
      }
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
  }
}
