import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import {
    cosineSimilarity,
    createMusicEnricher,
    decodeEmbedding,
    encodeEmbedding,
    sequenceRadioDj,
} from './musicEnricher'
import {
    acousticDistance,
    acousticSimilarityModifier,
    analyzePcmSamples,
    createAcousticAnalyzer,
} from './acousticAnalyzer'
import { createMusicBrainzSyncer } from './musicBrainzGraph'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-enrich-test-'))
    sqlite = new Database(join(tempDir, 'test.db'))
    testDb = drizzle(sqlite, { schema })
    migrate(testDb, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

    sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
    const musicRoot = join(tempDir, 'Music')
    mkdirSync(join(musicRoot, 'The Cure', 'Disintegration'), { recursive: true })
    mkdirSync(join(musicRoot, 'Depeche Mode', 'Violator'), { recursive: true })

    const p1 = join(musicRoot, 'The Cure', 'Disintegration', '01 - Plainsong.mp3')
    const p2 = join(musicRoot, 'The Cure', 'Disintegration', '02 - Pictures of You.mp3')
    const p3 = join(musicRoot, 'Depeche Mode', 'Violator', '01 - World in My Eyes.mp3')
    writeFileSync(p1, 'audio-1')
    writeFileSync(p2, 'audio-2')
    writeFileSync(p3, 'audio-3')
    // Only The Cure album has folder art; Depeche Mode is missing art
    writeFileSync(join(musicRoot, 'The Cure', 'Disintegration', 'cover.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))

    sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_1', 'usr_default', ?, 'Music', 1)").run(musicRoot)
    const insertFile = sqlite.query(`
        INSERT INTO media_files (
            id, directory_id, user_id, path, relative_path, filename, extension, mime_type,
            media_category, audio_title, audio_artist, audio_album_artist, audio_album,
            audio_track_number, audio_disc_number, audio_year, audio_duration_sec, size_bytes, mtime_ms
        ) VALUES (?, 'dir_1', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, ?, 200, 10, 1700000000000)
    `)
    insertFile.run('f1', p1, 'The Cure/Disintegration/01 - Plainsong.mp3', '01 - Plainsong.mp3', 'Plainsong', 'The Cure', 'The Cure', 'Disintegration', 1, 1989)
    insertFile.run('f2', p2, 'The Cure/Disintegration/02 - Pictures of You.mp3', '02 - Pictures of You.mp3', 'Pictures of You', 'The Cure', 'The Cure', 'Disintegration', 2, 1989)
    insertFile.run('f3', p3, 'Depeche Mode/Violator/01 - World in My Eyes.mp3', '01 - World in My Eyes.mp3', 'World in My Eyes', 'Depeche Mode', 'Depeche Mode', 'Violator', 1, 1990)
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('musicEnricher', () => {
    test('encodes/decodes L2-normalized Float32Array embeddings and computes cosine similarity', () => {
        const a = decodeEmbedding(encodeEmbedding([3, 4, 0]))!
        const b = decodeEmbedding(encodeEmbedding([6, 8, 0]))!
        const c = decodeEmbedding(encodeEmbedding([0, 0, 5]))!
        expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5)
        expect(cosineSimilarity(a, c)).toBeCloseTo(0, 5)
    })

    test('sequenceRadioDj enforces 4-track artist cooldown and 8-track album cooldown', () => {
        const candidates = [
            { item: 'A1', artistKey: 'A', albumKey: 'al1', score: 100, related: true },
            { item: 'A2', artistKey: 'A', albumKey: 'al1', score: 99, related: true },
            { item: 'B1', artistKey: 'B', albumKey: 'al2', score: 90, related: true },
            { item: 'C1', artistKey: 'C', albumKey: 'al3', score: 85, related: true },
            { item: 'D1', artistKey: 'D', albumKey: 'al4', score: 80, related: true },
            { item: 'E1', artistKey: 'E', albumKey: 'al5', score: 75, related: true },
            { item: 'A3', artistKey: 'A', albumKey: 'al6', score: 70, related: true },
        ]
        const ordered = sequenceRadioDj(candidates, 6, { artistCooldown: 4, albumCooldown: 8 })
        // First 5 slots must be distinct artists (A, B, C, D, E) before artist A can reappear at index 5
        expect(ordered.slice(0, 5)).toEqual(['A1', 'B1', 'C1', 'D1', 'E1'])
        // At index 5, A3 (different album al6) is preferred over A2 (same album al1 within 8-track window)
        expect(ordered[5]).toBe('A3')
    })

    test('sequenceRadioDj respects initialRecentArtists and initialRecentAlbums for seed track variety', () => {
        const candidates = [
            { item: 'seedAlbumTrack2', artistKey: 'SeedArtist', albumKey: 'seed-album', score: 100, related: true },
            { item: 'seedAlbumDiffArtist', artistKey: 'OtherArtist', albumKey: 'seed-album', score: 98, related: true },
            { item: 'B1', artistKey: 'B', albumKey: 'al2', score: 90, related: true },
            { item: 'C1', artistKey: 'C', albumKey: 'al3', score: 85, related: true },
            { item: 'D1', artistKey: 'D', albumKey: 'al4', score: 80, related: true },
        ]
        const ordered = sequenceRadioDj(candidates, 3, {
            artistCooldown: 4,
            albumCooldown: 8,
            initialRecentArtists: ['SeedArtist'],
            initialRecentAlbums: ['seed-album'],
        })
        // None of the first 3 recommended tracks (positions 1..3 after seed) should repeat seed-album
        expect(ordered).toEqual(['B1', 'C1', 'D1'])
    })

    test('batches albums through Ollama, stores embeddings, skips completed tracks on resume, and tracks missing art', async () => {
        let generateCalls = 0
        let embedCalls = 0

        const mockFetch = (async (url: string | URL, init?: RequestInit) => {
            const urlStr = String(url)
            const body = JSON.parse(String(init?.body || '{}'))
            if (urlStr.endsWith('/api/generate')) {
                generateCalls++
                return new Response(JSON.stringify({
                    response: JSON.stringify({
                        albumGenres: ['Post-Punk', 'Synth-Pop'],
                        albumMood: 'Atmospheric dark wave with lush synths and melancholic vocals.',
                        tracks: {},
                    }),
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }
            if (urlStr.endsWith('/api/embed')) {
                embedCalls++
                const inputs: string[] = body.input
                return new Response(JSON.stringify({
                    embeddings: inputs.map((_, i) => [1, i * 0.1, 0.5, 0.2]),
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }
            throw new Error(`Unexpected URL: ${urlStr}`)
        }) as unknown as typeof fetch

        const enricher = createMusicEnricher(testDb as any, {
            userId: 'usr_default',
            ollamaBaseUrl: 'http://127.0.0.1:11434',
            fetchImpl: mockFetch,
        })

        await enricher.runNow({
            mode: 'full',
            force: false,
            llmModel: 'gemma4:12b',
            embeddingModel: 'bge-m3',
        })

        // 3 tracks across 2 albums => 2 generate calls and 2 batch embed calls
        expect(generateCalls).toBe(2)
        expect(embedCalls).toBe(2)
        expect(enricher.getStatus().phase).toBe('completed')

        const stats = await enricher.getLibraryStats()
        expect(stats.totalAudioTracks).toBe(3)
        expect(stats.embeddedTracks).toBe(3)
        expect(stats.tracksWithArt).toBe(2)
        expect(stats.tracksWithFolderArt).toBe(2)
        expect(stats.tracksWithEmbeddedArt).toBe(0)
        expect(stats.tracksWithOnlineArt).toBe(0)
        expect(stats.tracksWithAiArt).toBe(0)
        expect(stats.tracksMissingArt).toBe(1)
        expect(stats.tracksWithGenres).toBe(3)

        const missingArt = await enricher.getMissingArtAlbums()
        expect(missingArt).toHaveLength(1)
        expect(missingArt[0]?.album).toBe('Violator')

        // Linking cached artwork by source (embedded, online, AI) updates Cover Art Coverage counts
        sqlite.query("INSERT INTO artwork_blobs (hash, mime_type, ext, byte_size, source) VALUES ('h_emb', 'image/jpeg', 'jpg', 100, 'embedded')").run()
        sqlite.query("INSERT INTO artwork_blobs (hash, mime_type, ext, byte_size, source) VALUES ('h_web', 'image/jpeg', 'jpg', 100, 'itunes')").run()
        sqlite.query("INSERT INTO artwork_blobs (hash, mime_type, ext, byte_size, source) VALUES ('h_ai', 'image/png', 'png', 100, 'ai')").run()
        sqlite.query("INSERT INTO entity_artwork (id, entity_type, entity_id, role, blob_hash, source) VALUES ('track:f1:cover', 'track', 'f1', 'cover', 'h_emb', 'embedded')").run()
        sqlite.query("INSERT INTO entity_artwork (id, entity_type, entity_id, role, blob_hash, source) VALUES ('track:f2:cover', 'track', 'f2', 'cover', 'h_web', 'itunes')").run()
        sqlite.query("INSERT INTO entity_artwork (id, entity_type, entity_id, role, blob_hash, source) VALUES ('track:f3:cover', 'track', 'f3', 'cover', 'h_ai', 'ai')").run()

        const artStats = await enricher.getLibraryStats()
        expect(artStats.tracksWithArt).toBe(3)
        expect(artStats.tracksWithEmbeddedArt).toBe(1)
        expect(artStats.tracksWithOnlineArt).toBe(1)
        expect(artStats.tracksWithAiArt).toBe(1)
        expect(artStats.tracksMissingArt).toBe(0)

        // Second run without force resumes and makes 0 Ollama calls
        await enricher.runNow({
            mode: 'full',
            force: false,
            llmModel: 'gemma4:12b',
            embeddingModel: 'bge-m3',
        })
        expect(generateCalls).toBe(2)
        expect(embedCalls).toBe(2)
    })

    test('acousticAnalyzer distinguishes high-energy bright rhythmic pulse from quiet low-frequency tone and persists features', async () => {
        const sr = 22050
        const len = sr * 8 // 8 seconds

        // Track A: loud, bright, 120 BPM rhythmic bursts (2 beats/sec)
        const loudPulse = new Float32Array(len)
        const beatSamples = Math.round(sr * 0.5)
        for (let i = 0; i < len; i++) {
            const posInBeat = i % beatSamples
            const env = posInBeat < sr * 0.08 ? Math.exp(-posInBeat / (sr * 0.025)) : 0.02
            loudPulse[i] = env * 0.7 * (Math.sin((2 * Math.PI * 2400 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 3600 * i) / sr))
        }

        // Track B: quiet, dark, steady 220 Hz ambient drone
        const quietAmbient = new Float32Array(len)
        for (let i = 0; i < len; i++) {
            quietAmbient[i] = 0.04 * Math.sin((2 * Math.PI * 220 * i) / sr)
        }

        const featLoud = analyzePcmSamples(loudPulse, sr)
        const featQuiet = analyzePcmSamples(quietAmbient, sr)

        expect(featLoud.energy).toBeGreaterThan(featQuiet.energy)
        expect(featLoud.brightness).toBeGreaterThan(featQuiet.brightness)
        expect(featLoud.danceability).toBeGreaterThan(featQuiet.danceability)
        expect(Math.abs(featLoud.bpm - 120)).toBeLessThanOrEqual(8)
        expect(acousticDistance(featLoud, featLoud)).toBe(0)
        expect(acousticSimilarityModifier(featLoud, featLoud)).toBe(20)
        expect(acousticSimilarityModifier(featLoud, featQuiet)).toBeLessThan(0)

        // End-to-end resumable analyzer job with stubbed decoder
        let decodeCalls = 0
        const analyzer = createAcousticAnalyzer(testDb as any, {
            userId: 'usr_default',
            concurrency: 2,
            decodeFn: async (path) => {
                decodeCalls++
                return path.includes('Violator') ? quietAmbient : loudPulse
            },
        })
        await analyzer.runNow({ force: false })
        expect(analyzer.getStatus().phase).toBe('completed')
        expect(decodeCalls).toBe(3)
        expect(await analyzer.getAnalyzedCount()).toBe(3)

        // Second run without force skips already-analyzed tracks
        await analyzer.runNow({ force: false })
        expect(decodeCalls).toBe(3)
    })

    test('musicBrainzSyncer fetches artist relations, stores symmetric edges, and resumes cleanly', async () => {
        const mbCure = 'mb-cure-001'
        const mbDepeche = 'mb-depeche-002'
        sqlite.query('UPDATE audio_profiles SET mb_artist_id = ? WHERE file_id IN (?, ?)').run(mbCure, 'f1', 'f2')
        sqlite.query('UPDATE audio_profiles SET mb_artist_id = ? WHERE file_id = ?').run(mbDepeche, 'f3')

        let mbCalls = 0
        let returned503Once = false
        const mockMbFetch = (async (url: string | URL) => {
            mbCalls++
            const urlStr = String(url)
            if (urlStr.includes(mbCure)) {
                if (!returned503Once) {
                    returned503Once = true
                    return new Response('Rate limited', { status: 503 })
                }
                return new Response(JSON.stringify({
                    id: mbCure,
                    name: 'The Cure',
                    genres: [{ name: 'Gothic Rock', count: 10 }],
                    relations: [
                        { type: 'collaboration', 'target-type': 'artist', artist: { id: mbDepeche, name: 'Depeche Mode' } },
                    ],
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }
            return new Response(JSON.stringify({
                id: mbDepeche,
                name: 'Depeche Mode',
                genres: [{ name: 'Dark Wave', count: 8 }],
                relations: [],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }) as unknown as typeof fetch

        const syncer = createMusicBrainzSyncer(testDb as any, {
            userId: 'usr_default',
            rateLimitMs: 0,
            retryBaseMs: 1,
            fetchImpl: mockMbFetch,
        })

        await syncer.runNow({ force: false })
        expect(syncer.getStatus().phase).toBe('completed')
        expect(mbCalls).toBe(3) // 1 transient 503 + 2 successful artist fetches

        const graphStats = await syncer.getGraphStats()
        expect(graphStats.uniqueMbArtists).toBe(2)
        expect(graphStats.syncedArtists).toBe(2)
        expect(graphStats.artistRelationCount).toBe(2) // symmetric A->B and B->A
        expect(graphStats.libraryConnectedRelations).toBe(2)

        // Second run skips already-synced MBIDs
        await syncer.runNow({ force: false })
        expect(mbCalls).toBe(3)
    })
})
