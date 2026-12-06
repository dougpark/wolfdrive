import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHeicConverter, isHeicPath } from './heicConverter'

let tempDir: string
let cacheDir: string

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-heic-test-'))
    cacheDir = join(tempDir, 'cache')
    writeFileSync(join(tempDir, 'photo.heic'), 'fake-heic-bytes')
    writeFileSync(join(tempDir, 'multi.HEIC'), 'fake-multi-heic-bytes')
    writeFileSync(join(tempDir, 'fallback.heif'), 'fake-heif-bytes')
    writeFileSync(join(tempDir, 'normal.jpg'), 'already-jpg')
})

afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true })
})

describe('heicConverter', () => {
    test('detects .heic and .heif extensions case-insensitively', () => {
        expect(isHeicPath('/a/b/photo.heic')).toBe(true)
        expect(isHeicPath('/a/b/PHOTO.HEIF')).toBe(true)
        expect(isHeicPath('/a/b/photo.jpg')).toBe(false)
    })

    test('converts via heif-convert and serves subsequent calls from disk cache', async () => {
        let calls = 0
        const converter = createHeicConverter({
            cacheDir,
            runCommand: async (cmd) => {
                calls++
                expect(cmd[0]).toBe('heif-convert')
                const outPath = cmd[cmd.length - 1]!
                writeFileSync(outPath, 'converted-jpeg-1')
                return 0
            },
        })

        const src = join(tempDir, 'photo.heic')
        const first = await converter.convertToJpeg(src)
        expect(first).not.toBeNull()
        expect(existsSync(first!)).toBe(true)
        expect(readFileSync(first!, 'utf8')).toBe('converted-jpeg-1')
        expect(calls).toBe(1)

        // Second call hits cache without invoking CLI
        const second = await converter.convertToJpeg(src)
        expect(second).toBe(first)
        expect(calls).toBe(1)
    })

    test('handles multi-image heif-convert output (out-1.jpg) and falls back to ffmpeg', async () => {
        const multiConverter = createHeicConverter({
            cacheDir,
            runCommand: async (cmd) => {
                const outPath = cmd[cmd.length - 1]!
                writeFileSync(outPath.replace(/\.jpg$/, '-1.jpg'), 'primary-frame')
                writeFileSync(outPath.replace(/\.jpg$/, '-depth.jpg'), 'depth-map')
                return 0
            },
        })

        const multiOut = await multiConverter.convertToJpeg(join(tempDir, 'multi.HEIC'))
        expect(multiOut).not.toBeNull()
        expect(readFileSync(multiOut!, 'utf8')).toBe('primary-frame')

        const seenCmds: string[] = []
        const ffConverter = createHeicConverter({
            cacheDir,
            runCommand: async (cmd) => {
                seenCmds.push(cmd[0]!)
                if (cmd[0] === 'heif-convert') return -1
                const outPath = cmd[cmd.length - 1]!
                writeFileSync(outPath, 'ffmpeg-jpeg')
                return 0
            },
        })

        const ffOut = await ffConverter.convertToJpeg(join(tempDir, 'fallback.heif'))
        expect(seenCmds).toEqual(['heif-convert', 'ffmpeg'])
        expect(ffOut).not.toBeNull()
        expect(readFileSync(ffOut!, 'utf8')).toBe('ffmpeg-jpeg')
    })

    test('returns null gracefully for non-HEIC files or when conversion fails', async () => {
        const converter = createHeicConverter({
            cacheDir,
            runCommand: async () => -1,
        })
        expect(await converter.convertToJpeg(join(tempDir, 'normal.jpg'))).toBeNull()
        expect(await converter.convertToJpeg(join(tempDir, 'missing.heic'))).toBeNull()
    })
})
