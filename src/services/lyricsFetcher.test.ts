import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { cleanTrackTitle, createLyricsFetcher, pickBestLrclibCandidate } from './lyricsFetcher'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>

function makeAudioRow(overrides: Partial<typeof schema.mediaFiles.$inferSelect>): typeof schema.mediaFiles.$inferSelect {
    return {
        id: 'f_default',
        directoryId: 'dir_m',
        userId: 'usr_default',
        path: join(tempDir, 'missing.mp3'),
        relativePath: 'Artist/Album/01 Track.mp3',
        filename: '01 Track.mp3',
        extension: 'mp3',
        mimeType: 'audio/mpeg',
        mediaCategory: 'audio',
        categoryId: null,
        categorySource: null,
        aiSummary: null,
        aiTags: null,
        aiModel: null,
        aiIndexedMtimeMs: null,
        audioTitle: 'Track',
        audioArtist: 'Artist',
        audioAlbumArtist: 'Artist',
        audioAlbum: 'Album',
        audioTrackNumber: 1,
        audioDiscNumber: 1,
        audioYear: 2020,
        audioDurationSec: 200,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 1000,
        mtimeMs: 1700000000000,
        indexedAt: null,
        ...overrides,
    }
}

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-lyrics-test-'))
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
        ) VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, 1, 1, 2020, ?, 1000, 1700000000000)
    `)

    const sidecarAudioPath = join(tempDir, 'sidecar-song.mp3')
    writeFileSync(sidecarAudioPath, 'fake')
    writeFileSync(join(tempDir, 'sidecar-song.lrc'), '[00:02.00]From local sidecar\n[00:08.00]Second line')
    insertFile.run('f_sidecar', sidecarAudioPath, 'Local/Album/sidecar-song.mp3', 'sidecar-song.mp3', 'Sidecar Song', 'Local Artist', 'Local Artist', 'Album', 180)

    insertFile.run('f_exact', join(tempDir, 'exact.mp3'), 'Pink Floyd/DSOTM/Time.mp3', 'Time.mp3', 'Time', 'Pink Floyd', 'Pink Floyd', 'The Dark Side of the Moon', 413)
    insertFile.run('f_search', join(tempDir, 'search.mp3'), 'Fleetwood Mac/Rumours/Dreams.mp3', 'Dreams.mp3', 'Dreams (2004 Remaster)', 'Fleetwood Mac', 'Fleetwood Mac', 'Rumours (Deluxe)', 257)
    insertFile.run('f_inst', join(tempDir, 'inst.mp3'), 'Boards of Canada/Geogaddi/Music.mp3', 'Music.mp3', 'Gyroscope', 'Boards of Canada', 'Boards of Canada', 'Geogaddi', 214)
    insertFile.run('f_miss', join(tempDir, 'miss.mp3'), 'Unknown/Tape/Jam.mp3', 'Jam.mp3', 'Basement Jam', 'Obscure Band', 'Obscure Band', 'Lost Tape', 190)
    insertFile.run('f_err', join(tempDir, 'err.mp3'), 'Flaky/Album/Song.mp3', 'Song.mp3', 'Flaky Song', 'Flaky Artist', 'Flaky Artist', 'Flaky Album', 200)
})

afterAll(() => {
    sqlite.close()
    rmSync(tempDir, { recursive: true, force: true })
})

describe('lyricsFetcher helpers', () => {
    test('cleanTrackTitle strips remaster and deluxe suffixes', () => {
        expect(cleanTrackTitle('Dreams (2004 Remaster)')).toBe('Dreams')
        expect(cleanTrackTitle('Heroes - 2017 Remastered Version')).toBe('Heroes')
        expect(cleanTrackTitle('Paranoid Android [Deluxe Edition]')).toBe('Paranoid Android')
    })

    test('pickBestLrclibCandidate prefers close duration and synced lyrics', () => {
        const best = pickBestLrclibCandidate(
            [
                { id: 1, trackName: 'Dreams', artistName: 'Fleetwood Mac', duration: 360, plainLyrics: 'Live version' },
                { id: 2, trackName: 'Dreams', artistName: 'Fleetwood Mac', duration: 257, plainLyrics: 'Plain only' },
                { id: 3, trackName: 'Dreams', artistName: 'Fleetwood Mac', duration: 258, syncedLyrics: '[00:05.00]Now here you go again', plainLyrics: 'Now here you go again' },
            ],
            { title: 'Dreams (2004 Remaster)', artist: 'Fleetwood Mac', album: 'Rumours', durationSec: 257 },
        )
        expect(best?.id).toBe(3)
    })
})

describe('createLyricsFetcher', () => {
    test('prefers local sidecar .lrc without calling LRCLIB', async () => {
        let networkCalls = 0
        const fetcher = createLyricsFetcher(testDb, {
            fetchFn: (async () => {
                networkCalls++
                return new Response('{}', { status: 200 })
            }) as unknown as typeof fetch,
        })

        const row = makeAudioRow({
            id: 'f_sidecar',
            path: join(tempDir, 'sidecar-song.mp3'),
            audioTitle: 'Sidecar Song',
            audioArtist: 'Local Artist',
        })

        const res = await fetcher.getLyricsForTrack(row)
        expect(networkCalls).toBe(0)
        expect(res.status).toBe('found')
        expect(res.source).toBe('sidecar')
        expect(res.syncedLyrics).toContain('[00:02.00]From local sidecar')
        expect(res.plainLyrics).toBe('From local sidecar\nSecond line')
        expect(res.cached).toBe(false)

        // Second call serves from SQLite cache
        const cached = await fetcher.getLyricsForTrack(row)
        expect(cached.cached).toBe(true)
        expect(cached.source).toBe('sidecar')
    })

    test('fetches exact match from LRCLIB /api/get and caches in SQLite', async () => {
        const seenUrls: string[] = []
        const fetcher = createLyricsFetcher(testDb, {
            fetchFn: (async (input: string | URL | Request) => {
                const url = String(input)
                seenUrls.push(url)
                return new Response(JSON.stringify({
                    id: 101,
                    trackName: 'Time',
                    artistName: 'Pink Floyd',
                    duration: 413,
                    instrumental: false,
                    plainLyrics: 'Ticking away the moments',
                    syncedLyrics: '[02:27.00]Ticking away the moments',
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }) as unknown as typeof fetch,
        })

        const row = makeAudioRow({
            id: 'f_exact',
            path: join(tempDir, 'exact.mp3'),
            audioTitle: 'Time',
            audioArtist: 'Pink Floyd',
            audioAlbum: 'The Dark Side of the Moon',
            audioDurationSec: 413,
        })

        const first = await fetcher.getLyricsForTrack(row)
        expect(first.status).toBe('found')
        expect(first.source).toBe('lrclib')
        expect(first.lrclibId).toBe(101)
        expect(first.syncedLyrics).toBe('[02:27.00]Ticking away the moments')
        expect(seenUrls.length).toBe(1)
        expect(seenUrls[0]).toContain('/api/get?')

        const second = await fetcher.getLyricsForTrack(row)
        expect(second.cached).toBe(true)
        expect(seenUrls.length).toBe(1)

        const refreshed = await fetcher.getLyricsForTrack(row, { forceRefresh: true })
        expect(refreshed.cached).toBe(false)
        expect(seenUrls.length).toBe(2)
    })

    test('falls back to /api/search with cleaned title when /api/get returns 404', async () => {
        const seenUrls: string[] = []
        const fetcher = createLyricsFetcher(testDb, {
            fetchFn: (async (input: string | URL | Request) => {
                const url = String(input)
                seenUrls.push(url)
                if (url.includes('/api/get?')) {
                    return new Response('Not found', { status: 404 })
                }
                return new Response(JSON.stringify([
                    {
                        id: 202,
                        trackName: 'Dreams',
                        artistName: 'Fleetwood Mac',
                        albumName: 'Rumours',
                        duration: 257,
                        instrumental: false,
                        syncedLyrics: '[00:15.00]Now here you go again',
                        plainLyrics: 'Now here you go again',
                    },
                ]), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }) as unknown as typeof fetch,
        })

        const row = makeAudioRow({
            id: 'f_search',
            path: join(tempDir, 'search.mp3'),
            audioTitle: 'Dreams (2004 Remaster)',
            audioArtist: 'Fleetwood Mac',
            audioAlbum: 'Rumours (Deluxe)',
            audioDurationSec: 257,
        })

        const res = await fetcher.getLyricsForTrack(row)
        expect(res.status).toBe('found')
        expect(res.lrclibId).toBe(202)
        expect(seenUrls[0]).toContain('/api/get?')
        expect(seenUrls[1]).toContain('/api/search?')
        expect(seenUrls[1]).toContain('track_name=Dreams')
    })

    test('records instrumental and not_found statuses and retries transient errors', async () => {
        let errAttempts = 0
        const fetcher = createLyricsFetcher(testDb, {
            fetchFn: (async (input: string | URL | Request) => {
                const url = String(input)
                if (url.includes('Gyroscope')) {
                    return new Response(JSON.stringify({
                        id: 303,
                        instrumental: true,
                        plainLyrics: null,
                        syncedLyrics: null,
                    }), { status: 200 })
                }
                if (url.includes('Basement')) {
                    return new Response('Not found', { status: 404 })
                }
                if (url.includes('Flaky')) {
                    errAttempts++
                    if (errAttempts === 1) throw new Error('network timeout')
                    return new Response(JSON.stringify({
                        id: 404,
                        plainLyrics: 'Recovered lyrics',
                        syncedLyrics: null,
                    }), { status: 200 })
                }
                return new Response('[]', { status: 200 })
            }) as unknown as typeof fetch,
        })

        const inst = await fetcher.getLyricsForTrack(makeAudioRow({
            id: 'f_inst',
            path: join(tempDir, 'inst.mp3'),
            audioTitle: 'Gyroscope',
            audioArtist: 'Boards of Canada',
        }))
        expect(inst.status).toBe('instrumental')
        expect(inst.source).toBe('lrclib')

        const miss = await fetcher.getLyricsForTrack(makeAudioRow({
            id: 'f_miss',
            path: join(tempDir, 'miss.mp3'),
            audioTitle: 'Basement Jam',
            audioArtist: 'Obscure Band',
        }))
        expect(miss.status).toBe('not_found')

        const flakyRow = makeAudioRow({
            id: 'f_err',
            path: join(tempDir, 'err.mp3'),
            audioTitle: 'Flaky Song',
            audioArtist: 'Flaky Artist',
        })
        const firstErr = await fetcher.getLyricsForTrack(flakyRow)
        expect(firstErr.status).toBe('error')
        expect(firstErr.errorMessage).toContain('network timeout')

        // Cached error status should automatically retry on the next call
        const recovered = await fetcher.getLyricsForTrack(flakyRow)
        expect(recovered.status).toBe('found')
        expect(recovered.plainLyrics).toBe('Recovered lyrics')
        expect(errAttempts).toBe(2)

        // Stats reflect all cached tracks so far: 3 synced (sidecar, exact, search), 1 plain (flaky), 1 instrumental, 1 not_found
        const stats = await fetcher.getStats('usr_default')
        expect(stats).toEqual({
            tracksWithLyrics: 4,
            syncedLyricsTracks: 3,
            plainLyricsTracks: 1,
            lyricsCheckedTracks: 6,
        })
    })
})
