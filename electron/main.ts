import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildArrangePlan,
  exportArrangement,
  listTaggedVideos,
  type ArrangeConfig,
  type ArrangePlan,
  type BeatsFile,
  type MusicPart,
} from './arrange'
import { detectBeats } from './beatDetect'
import { serveMediaFile, toMediaUrl } from './mediaProtocol'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
])

let lastPreviewPath: string | null = null

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: '卡点编排导出',
    backgroundColor: '#12141a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(() => {
  protocol.handle('media', (request) => serveMediaFile(request))
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

ipcMain.handle('select-music', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Audio',
        extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'wma'],
      },
    ],
  })
  if (result.canceled || result.filePaths.length === 0) return []
  return result.filePaths
})

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle('select-json', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle(
  'save-json',
  async (_event, defaultName: string, data: unknown) => {
    const result = await dialog.showSaveDialog({
      defaultPath: defaultName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return null
    await fs.writeFile(
      result.filePath,
      JSON.stringify(data, null, 2),
      'utf8',
    )
    return result.filePath
  },
)

ipcMain.handle('save-video', async (_event, defaultName: string) => {
  const result = await dialog.showSaveDialog({
    defaultPath: defaultName,
    filters: [{ name: 'MP4', extensions: ['mp4'] }],
  })
  if (result.canceled || !result.filePath) return null
  return result.filePath
})

ipcMain.handle(
  'detect-beats',
  async (
    _event,
    musicPath: string,
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => {
    try {
      const result = await detectBeats(musicPath, options)
      return { ok: true as const, result }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle(
  'compose-timeline',
  async (
    _event,
    tracks: { path: string; plays: number }[],
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => {
    try {
      if (!tracks.length) throw new Error('请先添加音乐')
      const cache = new Map<
        string,
        Awaited<ReturnType<typeof detectBeats>>
      >()
      let offset = 0
      const beats: number[] = []
      const parts: MusicPart[] = []

      for (const track of tracks) {
        const plays = Math.max(1, Math.floor(Number(track.plays) || 1))
        let det = cache.get(track.path)
        if (!det) {
          det = await detectBeats(track.path, options)
          cache.set(track.path, det)
        }
        for (let p = 0; p < plays; p++) {
          for (const b of det.beats) {
            beats.push(Number((b + offset).toFixed(4)))
          }
          offset = Number((offset + det.duration).toFixed(4))
        }
        parts.push({
          path: track.path,
          plays,
          duration: det.duration,
        })
      }

      return {
        ok: true as const,
        duration: offset,
        beats,
        parts,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle('read-json', async (_event, filePath: string) => {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    return { ok: true as const, data: JSON.parse(raw) as unknown }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false as const, error: message }
  }
})

ipcMain.handle('path-kind', async (_event, targetPath: string) => {
  try {
    const stat = await fs.stat(targetPath)
    if (stat.isDirectory()) return { ok: true as const, kind: 'dir' as const }
    if (stat.isFile()) return { ok: true as const, kind: 'file' as const }
    return { ok: false as const, error: '不是文件或文件夹' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false as const, error: message }
  }
})

ipcMain.handle('list-videos', async (_event, folderPath: string) => {
  try {
    const videos = await listTaggedVideos(folderPath)
    return { ok: true as const, videos }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false as const, error: message }
  }
})

ipcMain.handle(
  'build-plan',
  async (
    _event,
    config: ArrangeConfig,
    beats: BeatsFile,
    musicParts: MusicPart[],
  ) => {
    try {
      const plan = await buildArrangePlan(config, beats, musicParts)
      return { ok: true as const, plan }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle(
  'export-plan',
  async (event, plan: ArrangePlan, outputPath: string) => {
    try {
      await exportArrangement(plan, outputPath, (message) => {
        event.sender.send('export-progress', message)
      })
      return { ok: true as const, outputPath }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false as const, error: message }
    }
  },
)

ipcMain.handle('preview-plan', async (event, plan: ArrangePlan) => {
  try {
    if (lastPreviewPath) {
      await fs.rm(lastPreviewPath, { force: true }).catch(() => undefined)
      lastPreviewPath = null
    }
    const outputPath = path.join(
      os.tmpdir(),
      `beat-arranger-preview-${Date.now()}.mp4`,
    )
    await exportArrangement(
      plan,
      outputPath,
      (message) => {
        event.sender.send('export-progress', message)
      },
      { preview: true },
    )
    lastPreviewPath = outputPath
    return {
      ok: true as const,
      path: outputPath,
      url: toMediaUrl(outputPath),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false as const, error: message }
  }
})

app.on('before-quit', () => {
  if (lastPreviewPath) {
    void fs.rm(lastPreviewPath, { force: true })
  }
})
