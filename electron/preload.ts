import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('api', {
  selectMusic: () => ipcRenderer.invoke('select-music') as Promise<string[]>,
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectJson: () => ipcRenderer.invoke('select-json'),
  saveVideo: (defaultName: string) =>
    ipcRenderer.invoke('save-video', defaultName),
  detectBeats: (
    musicPath: string,
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => ipcRenderer.invoke('detect-beats', musicPath, options),
  composeTimeline: (
    tracks: { path: string; plays: number }[],
    options: {
      sensitivity?: number
      minIntervalSec?: number
      maxIntervalSec?: number
    },
  ) => ipcRenderer.invoke('compose-timeline', tracks, options),
  readJson: (filePath: string) => ipcRenderer.invoke('read-json', filePath),
  pathKind: (targetPath: string) => ipcRenderer.invoke('path-kind', targetPath),
  listVideos: (folderPath: string) =>
    ipcRenderer.invoke('list-videos', folderPath),
  buildPlan: (config: unknown, beats: unknown, musicParts: unknown) =>
    ipcRenderer.invoke('build-plan', config, beats, musicParts),
  exportPlan: (plan: unknown, outputPath: string) =>
    ipcRenderer.invoke('export-plan', plan, outputPath),
  previewPlan: (plan: unknown) => ipcRenderer.invoke('preview-plan', plan),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onExportProgress: (cb: (message: string) => void) => {
    const listener = (_event: unknown, message: string) => cb(message)
    ipcRenderer.on('export-progress', listener)
    return () => ipcRenderer.removeListener('export-progress', listener)
  },
})
