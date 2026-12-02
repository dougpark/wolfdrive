import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { computeTrackEntityIds, createArtworkManager } from './artworkStore'
import {
    buildArtDirectorPrompt,
    createArtworkGenerator,
    parseArtDirectorResponse,
} from './artworkGenerator'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>

function makeFakeJpeg(seed: number): ArrayBuffer {
    const buf = new ArrayBuffer(1800)
    const bytes = new Uint8Array(buf)
    bytes[0] = 0xff
    bytes[1] = 0xd8
    bytes[2] = 0xff
    bytes[3] = 0xc0
    bytes[4] = 0x00
    bytes[5] = 0x0b
    bytes[6] = 0x08
    bytes[7] = 0x04 // 1024
    bytes[8] = 0x00
    bytes[9] = 0x04 // 1024
    bytes[10] = 0x00
    bytes[11] = 0x01
    bytes[12] = 0x01
    bytes[13] = 0x11
    bytes[14] = 0x00
    for (let i = 15; i < bytes.length - 2; i++) bytes[i] = (seed + i) & 0xff
    bytes[bytes.length - 2] = 0xff
    bytes[bytes.length - 1] = 0xd9
    return buf
}

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-artgen-test-'))
    sqlite = new Database(join(tempDir, 'test.db'))
    testDb = drizzle(sqlite, { schema })
    migrate(testDb, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

    sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
    sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_m', 'usr_default', '/music', 'Music', 1)").run()

    const insertFile = sqlite.query(`
        INSERT INTO media_files (
            id, directory_id, user_id, path, relative_path, filename, extension, mime_type,
            media_category, audio_title, audio_artist, audio_album_artist, audio_album,
            audio_track_number, audio_disc_number, audio_year, audio_duration_sec, size_bytes, mtime_ms
        ) VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, ?, 180, 100, 1700000001000)
    `)

    insertFile.run('f_1', '/music/A/1.mp3', 'Midnight Quartet/Blue Nocturne/1.mp3', '1.mp3', 'Rain on Brass', 'Midnight Quartet', 'Midnight Quartet', 'Blue Nocturne', 1, 1968)
    insertFile.run('f_2', '/music/A/2.mp3', 'Midnight Quartet/Blue Nocturne/2.mp3', '2.mp3', 'Velvet Alley', 'Midnight Quartet', 'Midnight Quartet', 'Blue Nocturne', 2, 1968)
    sqlite.query(`
        INSERT INTO audio_profiles (file_id, genres, mood_summary, bpm, energy, brightness, danceability)
        VALUES ('f_1', '["Jazz","Modal Jazz"]', 'Smoky late-night jazz quartet', 88, 0.28, 0.31, 0.42)
    `).run()

    insertFile.run('f_3', '/music/B/1.mp3', 'Synth Nomad/Desert Signal/1.mp3', '1.mp3', 'Solar Wind', 'Synth Nomad', 'Synth Nomad', 'Desert Signal', 1, 2021)
    sqlite.query(`
        INSERT INTO audio_profiles (file_id, genres, mood_summary, bpm, energy, brightness, danceability)
        VALUES ('f_3', '["Ambient","Electronic"]', 'Shimmering desert synthesizer horizons', 112, 0.55, 0.72, 0.58)
    `).run()

    const alb1 = computeTrackEntityIds({
        relativePath: 'Midnight Quartet/Blue Nocturne/1.mp3',
        filename: '1.mp3',
        audioArtist: 'Midnight Quartet',
        audioAlbumArtist: 'Midnight Quartet',
        audioAlbum: 'Blue Nocturne',
    }).albumId
    const alb2 = computeTrackEntityIds({
        relativePath: 'Synth Nomad/Desert Signal/1.mp3',
        filename: '1.mp3',
        audioArtist: 'Synth Nomad',
        audioAlbumArtist: 'Synth Nomad',
        audioAlbum: 'Desert Signal',
    }).albumId

    const now = new Date().toISOString()
    sqlite.query(`
        INSERT INTO artwork_lookup_log (id, entity_type, entity_id, display_name, status, attempted_at)
        VALUES (?, 'album', ?, 'Midnight Quartet — Blue Nocturne', 'not_found', ?),
               (?, 'album', ?, 'Synth Nomad — Desert Signal', 'not_found', ?)
    `).run(`album:${alb1}`, alb1, now, `album:${alb2}`, alb2, now)
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('AI Cover Art Generator (Phase 5.5)', () => {
    test('builds rich art-director prompts and parses JSON responses safely', () => {
        const ctx = {
            albumId: 'al_test',
            artistId: 'ar_test',
            artist: 'Midnight Quartet',
            album: 'Blue Nocturne',
            year: 1968,
            trackIds: ['f_1'],
            trackTitles: ['Rain on Brass'],
            genres: ['Jazz'],
            moodSummaries: ['Smoky late-night jazz'],
            avgBpm: 88,
            avgEnergy: 0.25,
            avgBrightness: 0.3,
            avgDanceability: 0.4,
        }
        const prompt = buildArtDirectorPrompt(ctx)
        expect(prompt).toContain('Midnight Quartet')
        expect(prompt).toContain('Rain on Brass')
        expect(prompt).toContain('88 BPM')
        expect(prompt).toContain('NEVER include any text')

        const parsed = parseArtDirectorResponse('```json\n{"prompt":"Moody blue vinyl jazz club silhouette","style":"vintage"}\n```', ctx)
        expect(parsed.style).toBe('vintage')
        expect(parsed.prompt).toContain('no text')

        const fallback = parseArtDirectorResponse('not json at all', ctx)
        expect(fallback.style).toBe('vintage')
        expect(fallback.prompt).toContain('no text')
    })

    test('runs two-pass Ollama -> Diffusion pipeline, unloads VRAM between passes, supports search, upload replace, and delete', async () => {
        const events: string[] = []
        const ollamaKeepAlives: (string | number)[] = []
        let genCounter = 0

        const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

            if (url === 'http://covergen.test/health') {
                return Response.json({
                    status: 'ok',
                    model: 'black-forest-labs/FLUX.1-schnell',
                    modelLoaded: false,
                    cudaAvailable: true,
                    gpuName: 'NVIDIA GeForce RTX 5060 Ti',
                    vramTotalMb: 16311,
                })
            }
            if (url === 'http://ollama.test/api/generate') {
                const body = JSON.parse(String(init?.body || '{}')) as { prompt: string; keep_alive: string | number }
                events.push('ollama')
                ollamaKeepAlives.push(body.keep_alive)
                const isJazz = body.prompt.includes('Blue Nocturne')
                return Response.json({
                    response: JSON.stringify({
                        prompt: isJazz
                            ? 'Moody cobalt blue analog 35mm film photo of a brass trumpet in rain reflections'
                            : 'Minimalist sunlit terracotta desert dunes under violet twilight sky, screenprint texture',
                        style: isJazz ? 'vintage' : 'modern',
                    }),
                })
            }
            if (url === 'http://covergen.test/generate') {
                events.push('generate')
                genCounter += 1
                const body = JSON.parse(String(init?.body || '{}')) as { overlay_text: boolean; watermark: boolean }
                expect(body.overlay_text).toBe(true)
                expect(body.watermark).toBe(true)
                return new Response(makeFakeJpeg(genCounter * 17), {
                    status: 200,
                    headers: {
                        'Content-Type': 'image/jpeg',
                        'X-Seed': String(1000 + genCounter),
                        'X-Model': 'black-forest-labs/FLUX.1-schnell',
                    },
                })
            }
            if (url === 'http://covergen.test/unload') {
                events.push('unload')
                return Response.json({ unloaded: true })
            }
            return new Response('Not Found', { status: 404 })
        }) as unknown as typeof fetch

        const artwork = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir: join(tempDir, 'artwork'),
            ffmpegPath: '/nonexistent/ffmpeg',
        })
        const generator = createArtworkGenerator(testDb as any, artwork, {
            userId: 'usr_default',
            ollamaBaseUrl: 'http://ollama.test',
            coverGenUrl: 'http://covergen.test',
            fetchImpl: mockFetch,
        })

        const job = await generator.runSync({
            llmModel: 'gemma4:12b',
            force: false,
            overlayText: true,
            watermark: true,
            prewarmThumbnails: false,
        })

        expect(job.phase).toBe('completed')
        expect(job.totalAlbums).toBe(2)
        expect(job.promptsGenerated).toBe(2)
        expect(job.imagesGenerated).toBe(2)
        expect(job.failedAlbums).toBe(0)

        // Verify strict two-pass ordering: all Ollama prompts first, unloading on last, then all diffusion renders, then unload
        expect(events).toEqual(['ollama', 'ollama', 'generate', 'generate', 'unload'])
        expect(ollamaKeepAlives).toEqual(['2m', 0])

        // Verify searchable AI gallery
        const allAi = await generator.listAiArt()
        expect(allAi.total).toBe(2)

        const jazzSearch = await generator.listAiArt({ query: 'trumpet' })
        expect(jazzSearch.total).toBe(1)
        expect(jazzSearch.items[0]!.album).toBe('Blue Nocturne')
        expect(jazzSearch.items[0]!.style).toBe('vintage')
        expect(jazzSearch.items[0]!.sampleFileId).toBe('f_1')

        const desertAlbumId = allAi.items.find((i) => i.album === 'Desert Signal')!.albumId
        const jazzAlbumId = jazzSearch.items[0]!.albumId

        // Replace one AI cover with a real uploaded image (locks it and removes from AI gallery)
        await generator.replaceWithUpload({
            albumId: jazzAlbumId,
            bytes: new Uint8Array(makeFakeJpeg(99)),
            mimeType: 'image/jpeg',
        })
        expect(await generator.getAiArtCount()).toBe(1)

        // Remove the remaining AI cover and verify lookup log returns to not_found
        await generator.removeAiArt(desertAlbumId)
        expect(await generator.getAiArtCount()).toBe(0)
        const [logRow] = sqlite.query("SELECT status, source FROM artwork_lookup_log WHERE entity_id = ?").all(desertAlbumId) as { status: string; source: string | null }[]
        expect(logRow?.status).toBe('not_found')
        expect(logRow?.source).toBeNull()
    })
})
