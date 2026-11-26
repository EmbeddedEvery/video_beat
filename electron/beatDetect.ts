import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'

export type BeatDetectOptions = {
  /** 相对灵敏度，越大候选峰越多。默认 1 */
  sensitivity?: number
  /** 两个卡点最小间隔（秒），默认 5 */
  minIntervalSec?: number
  /** 两个卡点最大间隔（秒），默认 30；超过则强制补点 */
  maxIntervalSec?: number
}

export type BeatDetectResult = {
  music: string
  duration: number
  sampleRate: number
  beats: number[]
  bpmEstimate: number | null
  minIntervalSec: number
  maxIntervalSec: number
}

function runFfmpegRawMono(filePath: string, sampleRate: number): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const ff = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        'f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let err = ''
    ff.stdout.on('data', (c: Buffer) => chunks.push(c))
    ff.stderr.on('data', (c: Buffer) => {
      err += c.toString()
    })
    ff.on('error', reject)
    ff.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(err.trim() || `ffmpeg exited ${code}`))
        return
      }
      const buf = Buffer.concat(chunks)
      resolve(
        new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4),
      )
    })
  })
}

function estimateBpm(beats: number[]): number | null {
  if (beats.length < 4) return null
  const intervals: number[] = []
  for (let i = 1; i < beats.length; i++) {
    const d = beats[i] - beats[i - 1]
    if (d > 0.2 && d < 2.5) intervals.push(d)
  }
  if (intervals.length < 3) return null
  intervals.sort((a, b) => a - b)
  const mid = intervals[Math.floor(intervals.length / 2)]
  const bpm = 60 / mid
  if (bpm < 60 || bpm > 200) return null
  return Math.round(bpm)
}

type Peak = { time: number; strength: number }

/**
 * 在 [min, max] 间隔约束下挑选卡点：
 * - 相邻至少 minSec
 * - 相邻至多 maxSec（窗口内无峰则取该段能量最强处补点）
 */
function selectSpacedBeats(
  peaks: Peak[],
  fluxTimes: number[],
  fluxValues: number[],
  duration: number,
  minSec: number,
  maxSec: number,
): number[] {
  const strengthAt = (t: number) => {
    if (fluxTimes.length === 0) return 0
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < fluxTimes.length; i++) {
      const d = Math.abs(fluxTimes[i] - t)
      if (d < bestDist) {
        bestDist = d
        best = fluxValues[i]
      }
    }
    return best
  }

  const strongestInWindow = (from: number, to: number): Peak | null => {
    const start = Math.max(0, from)
    const end = Math.min(duration, to)
    if (end - start < 0.05) return null

    let bestPeak: Peak | null = null
    for (const p of peaks) {
      if (p.time < start || p.time > end) continue
      if (!bestPeak || p.strength > bestPeak.strength) bestPeak = p
    }
    if (bestPeak) return bestPeak

    // 无检测峰：在窗口内找能量通量最大帧
    let bestIdx = -1
    let bestVal = -1
    for (let i = 0; i < fluxTimes.length; i++) {
      const t = fluxTimes[i]
      if (t < start || t > end) continue
      if (fluxValues[i] > bestVal) {
        bestVal = fluxValues[i]
        bestIdx = i
      }
    }
    if (bestIdx < 0) {
      const mid = Number((((start + end) / 2)).toFixed(4))
      return { time: mid, strength: strengthAt(mid) }
    }
    return {
      time: Number(fluxTimes[bestIdx].toFixed(4)),
      strength: fluxValues[bestIdx],
    }
  }

  const selected: number[] = []

  // 第一个卡点：开场后 [0.3, maxSec] 内最强
  const first = strongestInWindow(0.3, Math.min(maxSec, duration * 0.5))
  if (first && first.time < duration - 0.5) {
    selected.push(first.time)
  } else if (duration > minSec) {
    selected.push(Number(Math.min(minSec, duration / 3).toFixed(4)))
  }

  while (selected.length > 0) {
    const last = selected[selected.length - 1]
    const windowStart = last + minSec
    const windowEnd = last + maxSec
    if (windowStart >= duration - 0.4) break

    const next = strongestInWindow(windowStart, Math.min(windowEnd, duration - 0.2))
    if (!next) break
    if (next.time - last < minSec - 0.01) break
    selected.push(next.time)
  }

  return selected
}

/**
 * 基于短时能量峰值的卡点检测，并强制稀疏到 min～max 秒间隔。
 */
export async function detectBeats(
  musicPath: string,
  options: BeatDetectOptions = {},
): Promise<BeatDetectResult> {
  await fs.access(musicPath)
  const sensitivity = options.sensitivity ?? 1
  let minIntervalSec = options.minIntervalSec ?? 5
  let maxIntervalSec = options.maxIntervalSec ?? 30
  if (minIntervalSec < 0.5) minIntervalSec = 0.5
  if (maxIntervalSec < minIntervalSec + 0.5) {
    maxIntervalSec = minIntervalSec + 0.5
  }

  const sampleRate = 22050
  const hop = 512
  const samples = await runFfmpegRawMono(musicPath, sampleRate)
  const duration = samples.length / sampleRate
  if (samples.length < hop * 8) {
    throw new Error('音频过短，无法检测卡点')
  }

  const energies: number[] = []
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let sum = 0
    for (let j = 0; j < hop; j++) {
      const v = samples[i + j]
      sum += v * v
    }
    energies.push(Math.sqrt(sum / hop))
  }

  const flux: number[] = [0]
  for (let i = 1; i < energies.length; i++) {
    flux.push(Math.max(0, energies[i] - energies[i - 1]))
  }

  const fluxTimes = flux.map((_, i) => (i * hop) / sampleRate)

  // 先找出较密的候选峰，再按 5～30s 稀疏化
  const win = Math.max(8, Math.round(sampleRate / hop / 2))
  const rawPeaks: Peak[] = []
  const denseMinHop = Math.max(1, Math.round((0.25 * sampleRate) / hop))

  for (let i = 2; i < flux.length - 2; i++) {
    let mean = 0
    let count = 0
    const a = Math.max(0, i - win)
    const b = Math.min(flux.length, i + win)
    for (let k = a; k < b; k++) {
      mean += flux[k]
      count++
    }
    mean = count ? mean / count : 0
    const threshold = mean * (1.35 / Math.max(0.4, sensitivity)) + 1e-5
    const v = flux[i]
    if (
      v > threshold &&
      v >= flux[i - 1] &&
      v >= flux[i + 1] &&
      v >= flux[i - 2] &&
      v >= flux[i + 2]
    ) {
      rawPeaks.push({
        time: Number(fluxTimes[i].toFixed(4)),
        strength: v,
      })
    }
  }

  // 抑制 0.25s 内过近峰
  const peaks: Peak[] = []
  for (const p of rawPeaks) {
    const last = peaks[peaks.length - 1]
    if (!last) {
      peaks.push(p)
      continue
    }
    const gapHop = ((p.time - last.time) * sampleRate) / hop
    if (gapHop >= denseMinHop) {
      peaks.push(p)
    } else if (p.strength > last.strength) {
      peaks[peaks.length - 1] = p
    }
  }

  const beats = selectSpacedBeats(
    peaks,
    fluxTimes,
    flux,
    duration,
    minIntervalSec,
    maxIntervalSec,
  )

  return {
    music: musicPath,
    duration: Number(duration.toFixed(4)),
    sampleRate,
    beats,
    bpmEstimate: estimateBpm(peaks.map((p) => p.time)),
    minIntervalSec,
    maxIntervalSec,
  }
}
