import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import * as schema from '../db/schema'
import {
    computeTrackEntityIds,
    createArtworkManager,
    normalizeSizeBucket,
    parseImageDimensions,
} from './artworkStore'
import { createOpenSubsonicApi, saveOpenSubsonicConfig } from './opensubsonic'

let tempDir: string
let artworkDir: string
let musicRoot: string
let fakeFfmpegPath: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>
let largePngBytes: Uint8Array
let smallPngBytes: Uint8Array

function crc32(buf: Uint8Array): number {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) {
        c ^= buf[i]!
        for (let j = 0; j < 8; j++) {
            c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
        }
    }
    return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length, false)
    out.set(Buffer.from(type, 'ascii'), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
}

/** Generate a valid minimal PNG of arbitrary dimensions in pure TypeScript (no external binary required). */
function generateTestPng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ihdr = new Uint8Array(13)
    const ihdrView = new DataView(ihdr.buffer)
    ihdrView.setUint32(0, width, false)
    ihdrView.setUint32(4, height, false)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 2 // RGB
    ihdr[10] = 0
    ihdr[11] = 0
    ihdr[12] = 0

    // 1 filter byte + 3 RGB bytes per pixel per row
    const rowSize = 1 + width * 3
    const raw = new Uint8Array(rowSize * height)
    for (let y = 0; y < height; y++) {
        const rowStart = y * rowSize
        raw[rowStart] = 0
        for (let x = 0; x < width; x++) {
            raw[rowStart + 1 + x * 3] = rgb[0]
            raw[rowStart + 2 + x * 3] = rgb[1]
            raw[rowStart + 3 + x * 3] = rgb[2]
        }
    }
    const idat = new Uint8Array(deflateSync(raw))
    const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))]
    const total = chunks.reduce((sum, c) => sum + c.length, 0)
    const result = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        result.set(chunk, offset)
        offset += chunk.length
    }
    return result
}

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-artwork-test-'))
    artworkDir = join(tempDir, 'artwork')
    musicRoot = join(tempDir, 'Music')
    mkdirSync(join(musicRoot, 'Artist A', 'Album One'), { recursive: true })
    mkdirSync(join(musicRoot, 'Artist B', 'No Art Album'), { recursive: true })

    // Minimal fake ffmpeg executable that writes a valid minimal JPEG with SOF0 dimensions
    // parsed from the `-vf scale='min(SIZE,iw)...'` argument.
    fakeFfmpegPath = join(tempDir, 'fake-ffmpeg.ts')
    writeFileSync(
        fakeFfmpegPath,
        `#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const vfIdx = args.indexOf('-vf')
const vf = vfIdx >= 0 ? args[vfIdx + 1] : ''
const match = vf.match(/min\\((\\d+),iw\\)/)
const size = match ? Number(match[1]) : 256
const outPath = args[args.length - 1]
// Minimal valid JPEG SOI + SOF0 (width=size, height=size) + EOI
const hi = (size >> 8) & 0xff
const lo = size & 0xff
const jpg = new Uint8Array([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x0b, 0x08, hi, lo, hi, lo, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xd9,
])
writeFileSync(outPath, jpg)
`,
    )
    chmodSync(fakeFfmpegPath, 0o755)

    largePngBytes = generateTestPng(800, 800, [30, 100, 220])
    smallPngBytes = generateTestPng(100, 100, [220, 40, 40])

    // Put cover.png in Album One so both tracks share the same folder cover
    writeFileSync(join(musicRoot, 'Artist A', 'Album One', 'cover.png'), largePngBytes)
    writeFileSync(join(musicRoot, 'Artist A', 'Album One', '01 - First.mp3'), 'DUMMY-MP3-1')
    writeFileSync(join(musicRoot, 'Artist A', 'Album One', '02 - Second.mp3'), 'DUMMY-MP3-2')
    writeFileSync(join(musicRoot, 'Artist B', 'No Art Album', '01 - Empty.mp3'), 'DUMMY-MP3-3')

    sqlite = new Database(join(tempDir, 'test.db'))
    testDb = drizzle(sqlite, { schema })
    migrate(testDb, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

    sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
    sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_music', 'usr_default', ?, 'Music', 1)").run(musicRoot)

    const insertFile = sqlite.query(`
        INSERT INTO media_files (
            id, directory_id, user_id, path, relative_path, filename, extension, mime_type,
            media_category, audio_title, audio_artist, audio_album_artist, audio_album,
            audio_track_number, audio_disc_number, audio_year, audio_duration_sec, size_bytes, mtime_ms
        ) VALUES (?, 'dir_music', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, 2024, 180, 11, 1700000001000)
    `)
    insertFile.run(
        'file_a1',
        join(musicRoot, 'Artist A', 'Album One', '01 - First.mp3'),
        'Artist A/Album One/01 - First.mp3',
        '01 - First.mp3',
        'First',
        'Artist A',
        'Artist A',
        'Album One',
        1,
    )
    insertFile.run(
        'file_a2',
        join(musicRoot, 'Artist A', 'Album One', '02 - Second.mp3'),
        'Artist A/Album One/02 - Second.mp3',
        '02 - Second.mp3',
        'Second',
        'Artist A',
        'Artist A',
        'Album One',
        2,
    )
    insertFile.run(
        'file_b1',
        join(musicRoot, 'Artist B', 'No Art Album', '01 - Empty.mp3'),
        'Artist B/No Art Album/01 - Empty.mp3',
        '01 - Empty.mp3',
        'Empty',
        'Artist B',
        'Artist B',
        'No Art Album',
        1,
    )
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('Artwork Store (Phase 5a)', () => {
    test('normalizes requested sizes into cache buckets and parses image dimensions', () => {
        expect(normalizeSizeBucket(null)).toBeNull()
        expect(normalizeSizeBucket(0)).toBeNull()
        expect(normalizeSizeBucket(80)).toBe(128)
        expect(normalizeSizeBucket(256)).toBe(256)
        expect(normalizeSizeBucket(300)).toBe(512)
        expect(normalizeSizeBucket(900)).toBe(1024)
        expect(normalizeSizeBucket(2000)).toBeNull()

        expect(parseImageDimensions(largePngBytes)).toEqual({ width: 800, height: 800 })
        expect(parseImageDimensions(smallPngBytes)).toEqual({ width: 100, height: 100 })
    })

    test('extracts folder art, deduplicates blobs across tracks, pre-warms ffmpeg thumbnails, and serves ETag/304', async () => {
        const manager = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir,
            ffmpegPath: fakeFfmpegPath,
        })

        const jobStatus = await manager.runSync({ force: false, prewarmThumbnails: true })
        expect(jobStatus.phase).toBe('completed')
        expect(jobStatus.totalTracks).toBe(3)
        expect(jobStatus.extractedTracks).toBe(2)
        expect(jobStatus.missingTracks).toBe(1)
        expect(jobStatus.uniqueBlobsCreated).toBe(1)
        expect(jobStatus.thumbnailsWarmed).toBe(2) // 256 and 512

        const stats = await manager.getStats()
        expect(stats.uniqueBlobs).toBe(1)
        expect(stats.cachedTracks).toBe(2)
        expect(stats.cachedAlbums).toBe(1)
        expect(stats.cachedArtists).toBe(1)

        // Verify resized 256px JPEG was created by ffmpeg and has dimensions <= 256
        const res256 = await manager.serveEntityArt('track', 'file_a1', { size: 200 })
        expect(res256).not.toBeNull()
        expect(res256!.status).toBe(200)
        expect(res256!.headers.get('Content-Type')).toBe('image/jpeg')
        const etag = res256!.headers.get('ETag')
        expect(etag).toContain('-256"')

        const resizedBytes = new Uint8Array(await res256!.arrayBuffer())
        const resizedDims = parseImageDimensions(resizedBytes)
        expect(resizedDims).toEqual({ width: 256, height: 256 })

        // Verify 304 Not Modified when If-None-Match matches
        const res304 = await manager.serveEntityArt('track', 'file_a1', { size: 200, ifNoneMatch: etag })
        expect(res304).not.toBeNull()
        expect(res304!.status).toBe(304)

        // Verify original PNG is served when no size is requested
        const resOrig = await manager.serveEntityArt('track', 'file_a2')
        expect(resOrig).not.toBeNull()
        expect(resOrig!.headers.get('Content-Type')).toBe('image/png')
        expect(resOrig!.headers.get('ETag')).toContain('-orig"')

        // Re-running without force skips already-cached tracks
        const secondRun = await manager.runSync({ force: false, prewarmThumbnails: false })
        expect(secondRun.skippedTracks).toBe(2)
        expect(secondRun.extractedTracks).toBe(0)
        expect(secondRun.missingTracks).toBe(1)
    })

    test('respects isLocked on custom artwork and does not upscale small images', async () => {
        const manager = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir,
            ffmpegPath: fakeFfmpegPath,
        })
        const storedSmall = await manager.storeBlob(smallPngBytes, 'image/png', 'upload')
        expect(storedSmall.width).toBe(100)
        expect(storedSmall.height).toBe(100)

        const { albumId } = computeTrackEntityIds({
            relativePath: 'Artist A/Album One/01 - First.mp3',
            filename: '01 - First.mp3',
            audioArtist: 'Artist A',
            audioAlbumArtist: 'Artist A',
            audioAlbum: 'Album One',
        })

        // Lock the small custom upload onto the album
        const linked = await manager.linkEntityArtwork('album', albumId, storedSmall.hash, 'upload', {
            isLocked: true,
            respectLock: false,
            overwriteExisting: true,
        })
        expect(linked).toBe(true)

        // Force re-extraction must NOT overwrite the locked album cover
        await manager.runSync({ force: true, prewarmThumbnails: false })
        const albumBlob = await manager.getEntityBlob('album', albumId)
        expect(albumBlob?.hash).toBe(storedSmall.hash)

        // Requesting size=512 for a 100x100 image must serve the original (no upscaling)
        const res = await manager.serveEntityArt('album', albumId, { size: 512 })
        expect(res).not.toBeNull()
        expect(res!.headers.get('Content-Type')).toBe('image/png')
        expect(res!.headers.get('ETag')).toBe(`"${storedSmall.hash}-orig"`)
        expect(existsSync(manager.cachePathFor(storedSmall.hash, 512))).toBe(false)
    })

    test('OpenSubsonic getCoverArt serves cached album and resized track art directly', async () => {
        const manager = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir,
            ffmpegPath: fakeFfmpegPath,
        })
        await saveOpenSubsonicConfig(testDb as any, { enabled: true, username: 'doug', password: 'pw' })
        const api = createOpenSubsonicApi(testDb as any, { userId: 'usr_default', artworkManager: manager })

        const salt = 'abc'
        const token = new Bun.CryptoHasher('md5').update('pw' + salt).digest('hex')
        const qs = (extra: Record<string, string>) =>
            new URLSearchParams({ u: 'doug', t: token, s: salt, v: '1.16.1', c: 'Amperfy', f: 'json', ...extra }).toString()

        const trackRes = await api.app.request(`http://localhost/getCoverArt.view?${qs({ id: 'file_a1', size: '300' })}`)
        expect(trackRes.status).toBe(200)
        expect(trackRes.headers.get('Content-Type')).toBe('image/jpeg')
        const bytes = new Uint8Array(await trackRes.arrayBuffer())
        expect(parseImageDimensions(bytes)).toEqual({ width: 512, height: 512 })

        const missingRes = await api.app.request(`http://localhost/getCoverArt.view?${qs({ id: 'file_b1' })}`)
        expect(missingRes.status).toBe(404)
    })

    test('gracefully falls back to original image when ffmpeg is unavailable', async () => {
        const manager = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir: join(tempDir, 'artwork-no-ffmpeg'),
            ffmpegPath: '/nonexistent/ffmpeg',
        })
        const stored = await manager.storeBlob(largePngBytes, 'image/png', 'upload')
        await manager.linkEntityArtwork('track', 'file_fallback', stored.hash, 'upload')

        const res = await manager.serveEntityArt('track', 'file_fallback', { size: 256 })
        expect(res).not.toBeNull()
        expect(res!.status).toBe(200)
        expect(res!.headers.get('Content-Type')).toBe('image/png')
        expect(res!.headers.get('ETag')).toBe(`"${stored.hash}-orig"`)
    })
})
