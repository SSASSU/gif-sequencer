import { contextBridge, ipcRenderer } from 'electron'
import type { GifMeta, ConvertOptions } from '../main/converter'

type ProgressPayload = { msg: string; pct: number }
type MetaResult = { ok: boolean; meta?: GifMeta; error?: string }
type ConvertResult = { ok: boolean; meta?: GifMeta; error?: string }

contextBridge.exposeInMainWorld('api', {
  selectGif:       (): Promise<string | null> =>
    ipcRenderer.invoke('select-gif'),

  selectOutputDir: (): Promise<string | null> =>
    ipcRenderer.invoke('select-output-dir'),

  readGifMeta: (p: string): Promise<MetaResult> =>
    ipcRenderer.invoke('read-gif-meta', p),

  checkRife: (): Promise<boolean> =>
    ipcRenderer.invoke('check-rife'),

  convert: (opts: Omit<ConvertOptions, 'rifeBin' | 'modelDir'>): Promise<ConvertResult> =>
    ipcRenderer.invoke('convert', opts),

  openFolder: (p: string): Promise<void> =>
    ipcRenderer.invoke('open-folder', p),

  onProgress: (cb: (payload: ProgressPayload) => void): void => {
    ipcRenderer.on('progress', (_e, payload) => cb(payload))
  },
})
