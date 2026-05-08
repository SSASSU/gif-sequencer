import type { GifMeta, ConvertOptions } from '../main/converter'

interface API {
  selectGif():       Promise<string | null>
  selectOutputDir(): Promise<string | null>
  readGifMeta(p: string): Promise<{ ok: boolean; meta?: GifMeta; error?: string }>
  checkRife(): Promise<boolean>
  convert(opts: Omit<ConvertOptions, 'rifeBin' | 'modelDir'>): Promise<{ ok: boolean; meta?: GifMeta; error?: string }>
  openFolder(p: string): Promise<void>
  onProgress(cb: (payload: { msg: string; pct: number }) => void): void
}

declare const window: Window & { api: API }

// ── 상태 ─────────────────────────────────────────────────
let gifPath:   string | null = null
let outputDir: string | null = null
let gifMeta:   GifMeta | null = null
let rifeAvail  = false
let converting = false

// ── DOM 참조 ─────────────────────────────────────────────
const dropzone      = document.getElementById('dropzone')!
const dropzoneInner = document.getElementById('dropzone-inner')!
const gifPreview    = document.getElementById('gif-preview') as HTMLImageElement
const gifMetaEl     = document.getElementById('gif-meta')!
const metaSize      = document.getElementById('meta-size')!
const metaFrames    = document.getElementById('meta-frames')!
const metaDur       = document.getElementById('meta-dur')!
const metaFps       = document.getElementById('meta-fps')!
const targetFpsInput= document.getElementById('target-fps') as HTMLInputElement
const outputDirInput= document.getElementById('output-dir') as HTMLInputElement
const btnSelectDir  = document.getElementById('btn-select-dir')!
const btnConvert    = document.getElementById('btn-convert') as HTMLButtonElement
const rifeBadge     = document.getElementById('rife-badge')!
const estimateEl    = document.getElementById('estimate')!
const estFrames     = document.getElementById('est-frames')!
const estPasses     = document.getElementById('est-passes')!
const progressCard  = document.getElementById('progress-card')!
const progressBar   = document.getElementById('progress-bar') as HTMLElement
const progressMsg   = document.getElementById('progress-msg')!
const doneCard      = document.getElementById('done-card')!
const doneMsg       = document.getElementById('done-msg')!
const btnOpenFolder = document.getElementById('btn-open-folder')!

// ── 유틸 ─────────────────────────────────────────────────
function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}초` : `${ms}ms`
}

function calcPasses(srcFps: number, tgtFps: number): number {
  return Math.max(1, Math.ceil(Math.log2(tgtFps / srcFps)))
}

function calcOutputFrames(srcFrames: number, srcFps: number, tgtFps: number): number {
  const passes = calcPasses(srcFps, tgtFps)
  // 각 패스마다 2N-1 → 근사: 2^passes × N
  return srcFrames * Math.pow(2, passes)
}

// ── 추정치 업데이트 ───────────────────────────────────────
function updateEstimate(): void {
  if (!gifMeta) { estimateEl.classList.add('hidden'); return }
  const tgtFps = Number(targetFpsInput.value) || 60
  const passes = calcPasses(gifMeta.fps, tgtFps)
  const outN   = calcOutputFrames(gifMeta.frameCount, gifMeta.fps, tgtFps)
  estFrames.textContent = String(outN)
  estPasses.textContent = rifeAvail ? `RIFE ${passes}패스` : `픽셀 보간`
  estimateEl.classList.remove('hidden')
}

// ── GIF 로드 ─────────────────────────────────────────────
async function loadGif(path: string): Promise<void> {
  gifPath = path
  gifPreview.src = `file://${path}`
  gifPreview.classList.remove('hidden')
  dropzoneInner.classList.add('hidden')

  const res = await window.api.readGifMeta(path)
  if (!res.ok || !res.meta) { alert('GIF 읽기 실패: ' + res.error); return }
  gifMeta = res.meta

  metaSize.textContent   = `${gifMeta.width}×${gifMeta.height}`
  metaFrames.textContent = `${gifMeta.frameCount}프레임`
  metaDur.textContent    = fmtMs(gifMeta.durationMs)
  metaFps.textContent    = `${gifMeta.fps}fps`
  gifMetaEl.classList.remove('hidden')

  updateEstimate()
  refreshConvertButton()
}

// ── 변환 버튼 활성 여부 ───────────────────────────────────
function refreshConvertButton(): void {
  btnConvert.disabled = !gifPath || !outputDir || converting
}

// ── 드롭존 이벤트 ────────────────────────────────────────
dropzone.addEventListener('click', async () => {
  if (converting) return
  const p = await window.api.selectGif()
  if (p) loadGif(p)
})

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault()
  dropzone.classList.add('drag-over')
})
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'))
dropzone.addEventListener('drop', (e) => {
  e.preventDefault()
  dropzone.classList.remove('drag-over')
  const file = e.dataTransfer?.files[0]
  if (file && file.name.endsWith('.gif')) loadGif(file.path)
})

// ── 출력 폴더 선택 ────────────────────────────────────────
btnSelectDir.addEventListener('click', async () => {
  const p = await window.api.selectOutputDir()
  if (p) {
    outputDir = p
    outputDirInput.value = p
    refreshConvertButton()
  }
})

// ── FPS 프리셋 ────────────────────────────────────────────
document.querySelectorAll('.fps-presets button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.fps-presets button').forEach(b => b.classList.remove('active'))
    btn.classList.add('active')
    targetFpsInput.value = (btn as HTMLElement).dataset['fps'] ?? '60'
    updateEstimate()
  })
})
targetFpsInput.addEventListener('input', () => {
  document.querySelectorAll('.fps-presets button').forEach(b => b.classList.remove('active'))
  updateEstimate()
})

// ── 변환 실행 ─────────────────────────────────────────────
btnConvert.addEventListener('click', async () => {
  if (!gifPath || !outputDir || converting) return
  converting = true
  refreshConvertButton()

  progressCard.classList.remove('hidden')
  doneCard.classList.add('hidden')
  progressBar.style.width = '0%'
  progressMsg.textContent = '시작 중...'

  const res = await window.api.convert({
    gifPath,
    outputDir,
    targetFps: Number(targetFpsInput.value) || 60,
  })

  converting = false
  refreshConvertButton()

  if (res.ok && res.meta) {
    progressBar.style.width = '100%'
    doneCard.classList.remove('hidden')
    doneMsg.textContent =
      `완료! ${res.meta.frameCount}프레임 @ ${res.meta.fps}fps → ${outputDir}`
  } else {
    progressMsg.textContent = '오류: ' + res.error
    progressBar.style.background = '#e57373'
  }
})

// ── 진행률 수신 ───────────────────────────────────────────
window.api.onProgress(({ msg, pct }) => {
  progressBar.style.width = `${pct}%`
  progressMsg.textContent = msg
})

// ── 출력 폴더 열기 ────────────────────────────────────────
btnOpenFolder.addEventListener('click', () => {
  if (outputDir) window.api.openFolder(outputDir)
})

// ── 초기화 ───────────────────────────────────────────────
window.api.checkRife().then(ok => {
  rifeAvail = ok
  rifeBadge.textContent = ok ? 'RIFE 사용 가능' : 'RIFE 없음 (픽셀 보간 폴백)'
  rifeBadge.className   = `rife-badge ${ok ? 'ok' : 'warn'}`
  updateEstimate()
})
