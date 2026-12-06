import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

const HEIC_EXTENSIONS = new Set(['.heic', '.heif'])

export const DEFAULT_HEIC_CACHE_DIR = process.env.HEIC_CACHE_DIR || './data/heic-cache'

export function isHeicPath(filePath: string): boolean {
    return HEIC_EXTENSIONS.has(extname(filePath).toLowerCase())
}

export interface HeicConverterOptions {
    cacheDir?: string
    runCommand?: (cmd: string[]) => Promise<number>
}

async function defaultRunCommand(cmd: string[]): Promise<number> {
    try {
        const proc = Bun.spawn(cmd, {
            stdout: 'ignore',
            stderr: 'ignore',
        })
        return await proc.exited
    } catch {
        return -1
    }
}

/**
 * Converts `.heic` / `.heif` images to cached `.jpg` files on demand so they render
 * reliably across Safari, Chrome, Firefox, and Edge.
 *
 * Uses `heif-convert` (libheif-tools) first, falling back to `ffmpeg`.
 * Returns `null` if neither tool is available or conversion fails, allowing callers
 * to fall back to serving the raw HEIC bytes.
 */
export function createHeicConverter(options: HeicConverterOptions = {}) {
    const cacheDir = options.cacheDir ?? DEFAULT_HEIC_CACHE_DIR
    const runCommand = options.runCommand ?? defaultRunCommand
    const inflight = new Map<string, Promise<string | null>>()

    function cacheKeyFor(filePath: string): string | null {
        try {
            const st = statSync(filePath)
            if (!st.isFile()) return null
            return createHash('sha256')
                .update(`${filePath}:${st.size}:${st.mtimeMs}`)
                .digest('hex')
        } catch {
            return null
        }
    }

    async function convertToJpeg(sourcePath: string): Promise<string | null> {
        if (!isHeicPath(sourcePath)) return null

        const key = cacheKeyFor(sourcePath)
        if (!key) return null

        mkdirSync(cacheDir, { recursive: true })
        const cachedPath = join(cacheDir, `${key}.jpg`)
        if (existsSync(cachedPath)) return cachedPath

        const pending = inflight.get(key)
        if (pending) return pending

        const work = (async (): Promise<string | null> => {
            const workDir = mkdtempSync(join(cacheDir, '.tmp-'))
            const outTarget = join(workDir, 'out.jpg')
            try {
                // 1. Try heif-convert (fast, handles Apple HEIC color profiles & orientation)
                const heifExit = await runCommand(['heif-convert', '-q', '88', sourcePath, outTarget])
                let produced: string | null = null
                if (heifExit === 0) {
                    if (existsSync(outTarget)) {
                        produced = outTarget
                    } else {
                        // Multi-image HEICs emit out-1.jpg, out-2.jpg, ...
                        const firstJpg = readdirSync(workDir)
                            .filter((name) => name.toLowerCase().endsWith('.jpg') && !name.includes('depth'))
                            .sort()[0]
                        if (firstJpg) produced = join(workDir, firstJpg)
                    }
                }

                // 2. Fallback to ffmpeg if heif-convert isn't installed or failed
                if (!produced) {
                    const ffExit = await runCommand([
                        'ffmpeg',
                        '-y',
                        '-loglevel',
                        'error',
                        '-i',
                        sourcePath,
                        '-frames:v',
                        '1',
                        '-q:v',
                        '3',
                        outTarget,
                    ])
                    if (ffExit === 0 && existsSync(outTarget)) {
                        produced = outTarget
                    }
                }

                if (!produced) return null

                renameSync(produced, cachedPath)
                return cachedPath
            } catch {
                return null
            } finally {
                rmSync(workDir, { recursive: true, force: true })
            }
        })()

        inflight.set(key, work)
        try {
            return await work
        } finally {
            inflight.delete(key)
        }
    }

    return {
        convertToJpeg,
    }
}
