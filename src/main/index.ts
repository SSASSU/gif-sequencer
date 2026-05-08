import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { convertGif, decodeGif, type ConvertOptions } from './converter'

function rifeBin(): string {
  const name = process.platform === 'win32' ? 'rife-ncnn-vulkan.exe' : 'rife-ncnn-vulkan'
  return join(app.getAppPath(), 'resources', 'rife', name)
}

function modelDir(): string {
  return join(app.getAppPath(), 'resources', 'rife', 'models', 'rife-v4.6')
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width:  820,
    height: 620,
    minWidth:  700,
    minHeight: 540,
    title: 'GIF Sequencer',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      contextIsolation: true,
      sandbox: false,
      preload: join(__dirname, '../preload/index.js'),
    },
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  const win = createWindow()

  // ── GIF 선택 다이얼로그 ────────────────────────────────
  ipcMain.handle('select-gif', async () => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: 'GIF 파일 선택',
      filters: [{ name: 'GIF', extensions: ['gif'] }],
      properties: ['openFile'],
    })
    return filePaths[0] ?? null
  })

  // ── 출력 폴더 선택 ────────────────────────────────────
  ipcMain.handle('select-output-dir', async () => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: '출력 폴더 선택',
      properties: ['openDirectory', 'createDirectory'],
    })
    return filePaths[0] ?? null
  })

  // ── GIF 메타 읽기 ─────────────────────────────────────
  ipcMain.handle('read-gif-meta', (_e, gifPath: string) => {
    try {
      const { meta } = decodeGif(gifPath)
      return { ok: true, meta }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // ── RIFE 바이너리 존재 확인 ───────────────────────────
  ipcMain.handle('check-rife', () => existsSync(rifeBin()))

  // ── 변환 실행 ─────────────────────────────────────────
  ipcMain.handle('convert', async (_e, opts: Omit<ConvertOptions, 'rifeBin' | 'modelDir'>) => {
    try {
      const fullOpts: ConvertOptions = {
        ...opts,
        rifeBin:  rifeBin(),
        modelDir: modelDir(),
      }
      const outMeta = await convertGif(fullOpts, (msg, pct) => {
        win.webContents.send('progress', { msg, pct })
      })
      return { ok: true, meta: outMeta }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // ── 폴더 열기 ─────────────────────────────────────────
  ipcMain.handle('open-folder', (_e, dirPath: string) => shell.openPath(dirPath))
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
