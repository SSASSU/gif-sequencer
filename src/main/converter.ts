import { parseGIF, decompressFrames } from 'gifuct-js'
import { PNG } from 'pngjs'
import {
  readFileSync, writeFileSync, mkdirSync,
  readdirSync, existsSync, rmSync
} from 'fs'
import { join, extname, basename } from 'path'
import { tmpdir } from 'os'
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'

export interface ConvertOptions {
  gifPath:    string
  outputDir:  string
  targetFps:  number
  rifeBin:    string   // rife-ncnn-vulkan 실행파일 경로
  modelDir:   string   // rife 모델 디렉토리 경로
}

export interface GifMeta {
  width:      number
  height:     number
  frameCount: number
  durationMs: number
  fps:        number
}

export type ProgressCb = (msg: string, pct: number) => void

// ── GIF 합성 ──────────────────────────────────────────────
function composite(
  raw: ReturnType<typeof decompressFrames>,
  W: number, H: number
): { rgba: Uint8ClampedArray; delay: number }[] {
  const canvas = new Uint8ClampedArray(W * H * 4)
  const result: { rgba: Uint8ClampedArray; delay: number }[] = []
  let prevDisposal = 2
  let snapshot: Uint8ClampedArray | null = null

  for (const f of raw) {
    if      (prevDisposal === 2)             canvas.fill(0)
    else if (prevDisposal === 3 && snapshot) canvas.set(snapshot)
    if ((f.disposalType ?? 0) === 3) snapshot = canvas.slice()

    const { left, top, width, height } = f.dims
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4
        const di = ((top + y) * W + (left + x)) * 4
        if (f.patch[si + 3] === 0) continue
        canvas[di]     = f.patch[si]
        canvas[di + 1] = f.patch[si + 1]
        canvas[di + 2] = f.patch[si + 2]
        canvas[di + 3] = f.patch[si + 3]
      }
    }
    result.push({
      rgba:  canvas.slice(),
      delay: Math.max((f.delay ?? 10) * 10, 20),
    })
    prevDisposal = f.disposalType ?? 0
  }
  return result
}

function savePng(rgba: Uint8ClampedArray, W: number, H: number, path: string): void {
  const png = new PNG({ width: W, height: H })
  png.data  = Buffer.from(rgba)
  writeFileSync(path, PNG.sync.write(png))
}

// ── GIF → 임시 PNG 프레임 ────────────────────────────────
export function decodeGif(gifPath: string): { frames: { rgba: Uint8ClampedArray; delay: number }[]; meta: GifMeta } {
  const raw = readFileSync(gifPath)
  const ab  = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
  const gif = parseGIF(ab)
  const rawFrames = decompressFrames(gif, true)

  const W = gif.lsd.width
  const H = gif.lsd.height
  const frames = composite(rawFrames, W, H)
  const durationMs = frames.reduce((s, f) => s + f.delay, 0)

  return {
    frames,
    meta: {
      width: W, height: H,
      frameCount: frames.length,
      durationMs,
      fps: Math.round((frames.length / durationMs) * 1000 * 10) / 10,
    }
  }
}

// ── RIFE 1패스 실행 ──────────────────────────────────────
function runRife(
  rifeBin: string, modelDir: string,
  inputDir: string, outputDir: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    mkdirSync(outputDir, { recursive: true })
    const proc = spawn(rifeBin, [
      '-i', inputDir,
      '-o', outputDir,
      '-m', modelDir,
    ])
    let stderr = ''
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`rife exit ${code}: ${stderr.slice(-300)}`))
    })
    proc.on('error', reject)
  })
}

// ── 픽셀 선형 보간 폴백 ──────────────────────────────────
function interpolateLerp(
  frames: { rgba: Uint8ClampedArray; delay: number }[],
  targetFps: number
): { rgba: Uint8ClampedArray; delay: number }[] {
  const targetDelay = Math.round(1000 / targetFps)
  const out: { rgba: Uint8ClampedArray; delay: number }[] = []
  const len = frames.length

  for (let i = 0; i < len; i++) {
    const a = frames[i]
    const b = frames[(i + 1) % len]
    const steps = Math.max(1, Math.round(a.delay / targetDelay))
    for (let s = 0; s < steps; s++) {
      const t  = s / steps
      const px = new Uint8ClampedArray(a.rgba.length)
      for (let j = 0; j < px.length; j++) {
        px[j] = Math.round(a.rgba[j] * (1 - t) + b.rgba[j] * t)
      }
      out.push({ rgba: px, delay: targetDelay })
    }
  }
  return out
}

// ── 메인 변환 ─────────────────────────────────────────────
export async function convertGif(
  opts: ConvertOptions,
  progress: ProgressCb
): Promise<GifMeta> {
  const { gifPath, outputDir, targetFps, rifeBin, modelDir } = opts
  const tmpBase = join(tmpdir(), `gif-seq-${randomUUID()}`)

  try {
    // 1. GIF 디코딩
    progress('GIF 디코딩 중...', 5)
    const { frames, meta } = decodeGif(gifPath)
    mkdirSync(outputDir, { recursive: true })

    const useRife = existsSync(rifeBin)
    let finalFrames: { rgba: Uint8ClampedArray; delay: number }[]

    if (useRife) {
      // 2a. RIFE 경로: GIF 프레임 → PNG 저장 → RIFE 패스 반복
      const passesNeeded = Math.ceil(Math.log2(targetFps / meta.fps))
      const totalPasses  = Math.max(1, passesNeeded)

      let currentDir = join(tmpBase, 'pass_0')
      mkdirSync(currentDir, { recursive: true })

      progress('프레임 추출 중...', 10)
      for (let i = 0; i < frames.length; i++) {
        const fname = `frame_${String(i).padStart(4, '0')}.png`
        savePng(frames[i].rgba, meta.width, meta.height, join(currentDir, fname))
      }

      for (let p = 0; p < totalPasses; p++) {
        const nextDir = join(tmpBase, `pass_${p + 1}`)
        const pct = 10 + Math.round((p / totalPasses) * 75)
        progress(`RIFE 패스 ${p + 1}/${totalPasses} 실행 중...`, pct)
        await runRife(rifeBin, modelDir, currentDir, nextDir)
        currentDir = nextDir
      }

      // 3a. 출력 프레임 → PNG 복사 + timeline.json
      progress('출력 파일 정리 중...', 88)
      const outFiles = readdirSync(currentDir)
        .filter(f => extname(f).toLowerCase() === '.png')
        .sort()

      const delay = Math.round(1000 / targetFps)
      const timelineFrames: { image: string; duration_ms: number }[] = []

      for (let i = 0; i < outFiles.length; i++) {
        const src  = join(currentDir, outFiles[i])
        const name = `frame_${String(i).padStart(4, '0')}.png`
        const dst  = join(outputDir, name)
        // Buffer 복사 (fs.copyFileSync 없이)
        writeFileSync(dst, readFileSync(src))
        timelineFrames.push({ image: name, duration_ms: delay })
      }

      const outMeta = {
        ...meta,
        frameCount: outFiles.length,
        fps: targetFps,
        durationMs: outFiles.length * delay,
      }

      writeFileSync(
        join(outputDir, 'timeline.json'),
        JSON.stringify({
          name:   basename(outputDir),
          width:  meta.width,
          height: meta.height,
          loop:   true,
          frames: timelineFrames,
        }, null, 2)
      )

      progress('완료!', 100)
      return outMeta

    } else {
      // 2b. 폴백: 픽셀 lerp 보간
      progress(`RIFE 없음 → 픽셀 보간으로 폴백 (${targetFps}fps)`, 20)
      finalFrames = interpolateLerp(frames, targetFps)

      progress('PNG 저장 중...', 50)
      const timelineFrames: { image: string; duration_ms: number }[] = []
      for (let i = 0; i < finalFrames.length; i++) {
        const name = `frame_${String(i).padStart(4, '0')}.png`
        savePng(finalFrames[i].rgba, meta.width, meta.height, join(outputDir, name))
        timelineFrames.push({ image: name, duration_ms: finalFrames[i].delay })
        if (i % 30 === 0) {
          progress(`PNG 저장 중... ${i + 1}/${finalFrames.length}`, 50 + Math.round((i / finalFrames.length) * 40))
        }
      }

      writeFileSync(
        join(outputDir, 'timeline.json'),
        JSON.stringify({
          name:   basename(outputDir),
          width:  meta.width,
          height: meta.height,
          loop:   true,
          frames: timelineFrames,
        }, null, 2)
      )

      progress('완료!', 100)
      return { ...meta, frameCount: finalFrames.length, fps: targetFps }
    }

  } finally {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true, force: true })
  }
}
