import { DragEvent, useEffect, useMemo, useState } from 'react'
import './App.css'

function isJsonFile(name: string) {
  return name.toLowerCase().endsWith('.json')
}

const AUDIO_EXTS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.flac',
  '.ogg',
  '.wma',
])

function isAudioFile(name: string) {
  const i = name.lastIndexOf('.')
  if (i < 0) return false
  return AUDIO_EXTS.has(name.slice(i).toLowerCase())
}

function basename(p: string) {
  const parts = p.split(/[/\\]/)
  return parts[parts.length - 1] || p
}

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export default function App() {
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [sensitivity, setSensitivity] = useState(1)
  const [minInterval, setMinInterval] = useState(5)
  const [maxInterval, setMaxInterval] = useState(30)
  const [timeline, setTimeline] = useState<ComposeTimelineResult | null>(null)
  const [tagsPath, setTagsPath] = useState<string | null>(null)
  const [tags, setTags] = useState<string[]>([])
  const [videoFolder, setVideoFolder] = useState<string | null>(null)
  const [plan, setPlan] = useState<ArrangePlan | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [status, setStatus] = useState('添加多首音乐并设置播放次数，检测卡点后编排')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [dragOver, setDragOver] = useState<'music' | 'tags' | null>(null)

  useEffect(() => {
    return window.api.onExportProgress((message) => setProgress(message))
  }, [])

  const beatPreview = useMemo(() => {
    if (!timeline) return []
    return timeline.beats.slice(0, 40)
  }, [timeline])

  const totalPlays = useMemo(
    () => tracks.reduce((s, t) => s + Math.max(1, t.plays), 0),
    [tracks],
  )

  function addMusicPaths(paths: string[]) {
    if (paths.length === 0) return
    setTracks((prev) => {
      const next = [...prev]
      for (const p of paths) {
        const exist = next.find((t) => t.path === p)
        if (exist) {
          exist.plays += 1
        } else {
          next.push({ id: newId(), path: p, name: basename(p), plays: 1 })
        }
      }
      return next.map((t) => ({ ...t }))
    })
    setTimeline(null)
    setPlan(null)
    setPreviewUrl(null)
    setStatus(`已加入 ${paths.length} 首音乐`)
  }

  async function pickMusic() {
    const paths = await window.api.selectMusic()
    addMusicPaths(paths)
  }

  function setPlays(id: string, plays: number) {
    const n = Math.max(1, Math.min(99, Math.floor(plays) || 1))
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, plays: n } : t)))
    setTimeline(null)
    setPlan(null)
    setPreviewUrl(null)
  }

  function removeTrack(id: string) {
    setTracks((prev) => prev.filter((t) => t.id !== id))
    setTimeline(null)
    setPlan(null)
    setPreviewUrl(null)
  }

  async function runDetect() {
    if (tracks.length === 0) {
      setStatus('请先添加音乐')
      return
    }
    setBusy(true)
    setProgress('分析多首音乐卡点…')
    try {
      const result = await window.api.composeTimeline(
        tracks.map((t) => ({ path: t.path, plays: t.plays })),
        {
          sensitivity,
          minIntervalSec: minInterval,
          maxIntervalSec: maxInterval,
        },
      )
      if (!result.ok) {
        setStatus(result.error)
        return
      }
      setTimeline({
        duration: result.duration,
        beats: result.beats,
        parts: result.parts,
      })
      setPlan(null)
      const gaps: number[] = []
      for (let i = 1; i < result.beats.length; i++) {
        gaps.push(result.beats[i] - result.beats[i - 1])
      }
      const avg =
        gaps.length > 0 ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0
      setStatus(
        `卡点 ${result.beats.length} 个，总时长 ${result.duration.toFixed(1)}s` +
          (avg > 0 ? `，平均间隔 ${avg.toFixed(1)}s` : ''),
      )
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  function parseTagsPayload(data: unknown): string[] | null {
    let raw: unknown
    if (Array.isArray(data)) {
      raw = data
    } else if (data && typeof data === 'object') {
      const obj = data as Partial<ArrangeConfig>
      raw = obj.tags ?? obj.sequence
    } else {
      return null
    }
    if (!Array.isArray(raw) || raw.length === 0) return null
    // 保留 JSON 书写顺序（含重复项），不打乱、不去重
    const list = raw.map(String).map((t) => t.trim()).filter(Boolean)
    return list.length > 0 ? list : null
  }

  async function applyTagsFromPath(path: string) {
    const result = await window.api.readJson(path)
    if (!result.ok) {
      setStatus(result.error)
      return
    }
    const next = parseTagsPayload(result.data)
    if (!next) {
      setStatus('无效 tags 文件，请用 {"tags":["阳光","阴天"]}')
      return
    }
    setTagsPath(path)
    setTags(next)
    setPlan(null)
    setStatus(`已加载 ${next.length} 个标签`)
  }

  async function loadTags() {
    const path = await window.api.selectJson()
    if (!path) return
    await applyTagsFromPath(path)
  }

  function droppedPaths(event: DragEvent): string[] {
    const files = event.dataTransfer?.files
    if (!files?.length) return []
    const paths: string[] = []
    for (let i = 0; i < files.length; i++) {
      try {
        const p = window.api.getPathForFile(files[i])
        if (p) paths.push(p)
      } catch {
        /* ignore */
      }
    }
    return paths
  }

  function onDragOverZone(zone: 'music' | 'tags', event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (!busy) setDragOver(zone)
  }

  function onDragLeaveZone(zone: 'music' | 'tags', event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    setDragOver((cur) => (cur === zone ? null : cur))
  }

  async function applyVideoFolder(folder: string) {
    setVideoFolder(folder)
    setPlan(null)
    setStatus(`视频目录：${folder}`)
  }

  async function onDropMusic(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    setDragOver(null)
    if (busy) return
    const files = event.dataTransfer?.files
    if (!files?.length) return
    const audioPaths: string[] = []
    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      if (!isAudioFile(f.name)) continue
      try {
        const p = window.api.getPathForFile(f)
        if (p) audioPaths.push(p)
      } catch {
        /* ignore */
      }
    }
    if (audioPaths.length === 0) {
      setStatus('左侧请拖入音乐文件（可多选）')
      return
    }
    addMusicPaths(audioPaths)
  }

  async function onDropTags(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    setDragOver(null)
    if (busy) return
    const paths = droppedPaths(event)
    if (paths.length === 0) {
      setStatus('无法读取拖入路径')
      return
    }
    const path = paths[0]
    const kind = await window.api.pathKind(path)
    if (kind.ok && kind.kind === 'dir') {
      await applyVideoFolder(path)
      return
    }
    const file = event.dataTransfer?.files?.[0]
    if (file && isJsonFile(file.name)) {
      await applyTagsFromPath(path)
      return
    }
    setStatus('右侧请拖入 tags JSON，或拖入视频文件夹')
  }

  async function pickVideoFolder() {
    const folder = await window.api.selectFolder()
    if (!folder) return
    await applyVideoFolder(folder)
  }

  async function buildPlan() {
    if (tags.length === 0) {
      setStatus('请先加载 tags')
      return
    }
    if (!timeline) {
      setStatus('请先检测卡点')
      return
    }
    if (!videoFolder) {
      setStatus('请先选择视频目录')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.buildPlan(
        { tags, videoFolder },
        {
          duration: timeline.duration,
          beats: timeline.beats,
        },
        timeline.parts,
      )
      if (!result.ok) {
        setStatus(result.error)
        return
      }
      setPlan(result.plan)
      setPreviewUrl(null)
      setStatus(`编排完成：${result.plan.clips.length} 个片段（严格卡点截断）`)
    } finally {
      setBusy(false)
    }
  }

  async function previewVideo() {
    if (!plan) {
      setStatus('请先生成编排计划')
      return
    }
    setBusy(true)
    setProgress('生成预览…')
    try {
      const result = await window.api.previewPlan(plan)
      if (!result.ok) {
        setStatus(result.error)
        return
      }
      setPreviewUrl(result.url)
      setStatus('预览已生成（尽量无损/关键帧对齐），确认无误后再导出成片')
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  async function exportVideo() {
    if (!plan) {
      setStatus('请先生成编排计划')
      return
    }
    const output = await window.api.saveVideo('beat-arranged.mp4')
    if (!output) return
    setBusy(true)
    setProgress('准备导出…')
    try {
      const result = await window.api.exportPlan(plan, output)
      if (!result.ok) {
        setStatus(result.error)
        return
      }
      setStatus(`导出完成：${result.outputPath}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" />
          <div>
            <h1>卡点编排导出</h1>
            <p>多音乐 × 播放次数 → 卡点节奏截断视频 → 导出</p>
          </div>
        </div>
        <p className="status">{progress || status}</p>
      </header>

      <main className="layout">
        <section
          className={dragOver === 'music' ? 'panel drop-active' : 'panel'}
          onDragOver={(e) => onDragOverZone('music', e)}
          onDragLeave={(e) => onDragLeaveZone('music', e)}
          onDrop={(e) => void onDropMusic(e)}
        >
          <div className="panel-head">
            <h2>1. 音乐与卡点</h2>
          </div>
          <div
            className={dragOver === 'music' ? 'drop-zone active' : 'drop-zone'}
            onDragOver={(e) => onDragOverZone('music', e)}
            onDrop={(e) => void onDropMusic(e)}
          >
            拖拽多首音乐到这里（可重复拖入以增加播放次数）
          </div>
          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void pickMusic()}
            >
              添加音乐
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || tracks.length === 0}
              onClick={() => {
                setTracks([])
                setTimeline(null)
                setPlan(null)
              }}
            >
              清空
            </button>
          </div>

          {tracks.length > 0 && (
            <ul className="music-list">
              {tracks.map((t, i) => (
                <li key={t.id}>
                  <span className="music-idx">#{i + 1}</span>
                  <span className="music-name" title={t.path}>
                    {t.name}
                  </span>
                  <label className="plays">
                    播放
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={t.plays}
                      disabled={busy}
                      onChange={(e) => setPlays(t.id, Number(e.target.value))}
                    />
                    次
                  </label>
                  <button
                    type="button"
                    className="btn tiny"
                    disabled={busy}
                    onClick={() => removeTrack(t.id)}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="path">
            {tracks.length === 0
              ? '未添加音乐'
              : `${tracks.length} 首，合计播放 ${totalPlays} 次`}
          </p>

          <label className="field">
            <span>灵敏度 {sensitivity.toFixed(2)}</span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={sensitivity}
              onChange={(e) => setSensitivity(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>最小间隔 {minInterval.toFixed(0)}s</span>
            <input
              type="range"
              min={3}
              max={20}
              step={1}
              value={minInterval}
              onChange={(e) => {
                const v = Number(e.target.value)
                setMinInterval(v)
                if (maxInterval < v + 1) setMaxInterval(v + 1)
              }}
            />
          </label>
          <label className="field">
            <span>最大间隔 {maxInterval.toFixed(0)}s</span>
            <input
              type="range"
              min={8}
              max={45}
              step={1}
              value={maxInterval}
              onChange={(e) => {
                const v = Number(e.target.value)
                setMaxInterval(v)
                if (minInterval > v - 1) setMinInterval(Math.max(3, v - 1))
              }}
            />
          </label>

          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={busy || tracks.length === 0}
              onClick={() => void runDetect()}
            >
              检测卡点
            </button>
          </div>

          {timeline && (
            <div className="beat-box">
              <div className="beat-meta">
                <span>{timeline.beats.length} 个卡点</span>
                <span>总时长 {timeline.duration.toFixed(1)}s</span>
              </div>
              <div className="beat-list">
                {beatPreview.map((t) => (
                  <span key={t} className="beat-chip">
                    {t.toFixed(2)}s
                  </span>
                ))}
                {timeline.beats.length > beatPreview.length && (
                  <span className="muted">
                    …还有 {timeline.beats.length - beatPreview.length} 个
                  </span>
                )}
              </div>
            </div>
          )}
        </section>

        <section
          className={dragOver === 'tags' ? 'panel drop-active' : 'panel'}
          onDragOver={(e) => onDragOverZone('tags', e)}
          onDragLeave={(e) => onDragLeaveZone('tags', e)}
          onDrop={(e) => void onDropTags(e)}
        >
          <div className="panel-head">
            <h2>2. 标签编排</h2>
          </div>
          <div
            className={dragOver === 'tags' ? 'drop-zone active' : 'drop-zone'}
            onDragOver={(e) => onDragOverZone('tags', e)}
            onDrop={(e) => void onDropTags(e)}
          >
            拖拽 tags JSON 或视频文件夹到这里
          </div>
          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void loadTags()}
            >
              加载 tags
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void pickVideoFolder()}
            >
              选择视频目录
            </button>
          </div>
          <p className="path">{tagsPath ?? '未加载 tags'}</p>
          <p className="path">
            {videoFolder ? `视频：${videoFolder}` : '未选择视频目录'}
          </p>

          {tags.length > 0 && (
            <div className="seq">
              <span className="muted">tags（按顺序循环，不打乱）</span>
              <div className="seq-tags">
                {tags.map((tag) => (
                  <span key={tag} className="tag-chip">
                    [{tag}]
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={busy || tags.length === 0 || !timeline || !videoFolder}
              onClick={() => void buildPlan()}
            >
              按卡点选片
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !plan}
              onClick={() => void previewVideo()}
            >
              预览编排
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !plan}
              onClick={() => void exportVideo()}
            >
              导出成片
            </button>
          </div>

          {previewUrl && (
            <div className="preview-box">
              <div className="beat-meta">
                <span>预览播放（节奏与成片一致，画质为加速预览）</span>
              </div>
              <video
                key={previewUrl}
                className="preview-video"
                src={previewUrl}
                controls
                autoPlay
                playsInline
              />
            </div>
          )}

          {plan && (
            <div className="plan-box">
              <div className="beat-meta">
                <span>{plan.clips.length} 片段</span>
                <span>成片 {plan.duration.toFixed(1)}s</span>
              </div>
              <ul className="plan-list">
                {plan.clips.slice(0, 80).map((clip) => (
                  <li key={clip.index}>
                    <span className="idx">#{clip.index + 1}</span>
                    <span className="tag">[{clip.tag}]</span>
                    <span className="time">
                      {clip.timelineStart.toFixed(2)}–
                      {clip.timelineEnd.toFixed(2)}s
                    </span>
                    <span className="name" title={clip.videoName}>
                      {clip.videoName}
                      {clip.pad ? ' ·定格补足' : ''}
                    </span>
                  </li>
                ))}
                {plan.clips.length > 80 && (
                  <li className="muted">…还有 {plan.clips.length - 80} 个片段</li>
                )}
              </ul>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
