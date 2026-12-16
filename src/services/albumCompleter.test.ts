import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import {
    buildStoreSearchLinks,
    createAlbumCompleter,
    normalizeTrackTitle,
    reconcileAlbumTracks,
} from './albumCompleter'
import { computeTrackEntityIds } from './artworkStore'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-album-complete-test-'))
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
        ) VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, ?, ?, 100, 1700000001000)
    `)

    // Album 1: Has mb_release_id, owns 2 of 3 tracks -> incomplete
    insertFile.run('f_a1_1', '/music/A1/01.mp3', 'Khruangbin/Mordechai/01.mp3', '01.mp3', 'First Class', 'Khruangbin', 'Khruangbin', 'Mordechai', 1, 2020, 285)
    insertFile.run('f_a1_2', '/music/A1/02.mp3', 'Khruangbin/Mordechai/02.mp3', '02.mp3', 'Time (You and I)', 'Khruangbin', 'Khruangbin', 'Mordechai', 2, 2020, 342)
    sqlite.query("INSERT INTO audio_profiles (file_id, mb_release_id) VALUES ('f_a1_1', 'mb-rel-mordechai')").run()

    // Album 2: No mb_release_id -> found via search, owns 2 of 2 tracks -> complete
    insertFile.run('f_a2_1', '/music/A2/01.mp3', 'Boards of Canada/Twoism/01.mp3', '01.mp3', 'Sixtyniner', 'Boards of Canada', 'Boards of Canada', 'Twoism', 1, 1995, 340)
    insertFile.run('f_a2_2', '/music/A2/02.mp3', 'Boards of Canada/Twoism/02.mp3', '02.mp3', 'Oirectine', 'Boards of Canada', 'Boards of Canada', 'Twoism', 2, 1995, 311)

    // Album 3: Mismatched tracks -> needs_review
    insertFile.run('f_a3_1', '/music/A3/01.mp3', 'Mystery Band/Sessions/01.mp3', '01.mp3', 'Completely Different Track A', 'Mystery Band', 'Mystery Band', 'Sessions', 1, 2018, 210)
    insertFile.run('f_a3_2', '/music/A3/02.mp3', 'Mystery Band/Sessions/02.mp3', '02.mp3', 'Completely Different Track B', 'Mystery Band', 'Mystery Band', 'Sessions', 2, 2018, 220)
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('Album Completer (Phase 6)', () => {
    test('normalizes track titles, builds labeled store search links, and reconciles tracks', () => {
        expect(normalizeTrackTitle('01 - First Class (Remastered 2020)')).toBe('first class')
        expect(normalizeTrackTitle('Time (feat. Someone)')).toBe('time')

        const links = buildStoreSearchLinks('Khruangbin', 'Mordechai', 'Connaissais de Face')
        expect(links.length).toBe(5)
        expect(links.every((l) => l.kind === 'search')).toBe(true)
        expect(links.find((l) => l.storeId === 'qobuz')?.url).toContain('qobuz.com')
        expect(links.find((l) => l.storeId === 'amazon')?.url).toContain('i=digital-music')

        const reconciled = reconcileAlbumTracks(
            'Khruangbin',
            'Mordechai',
            [
                { discNumber: 1, trackNumber: 1, position: '1', title: 'First Class', durationSec: 285, recordingMbid: 'rec-1' },
                { discNumber: 1, trackNumber: 2, position: '2', title: 'Time (You and I)', durationSec: 342, recordingMbid: 'rec-2' },
                { discNumber: 1, trackNumber: 3, position: '3', title: 'Connaissais de Face', durationSec: 260, recordingMbid: 'rec-3' },
            ],
            [
                { fileId: 'f1', title: '01 - First Class (Album Version)', artist: 'Khruangbin', discNumber: 1, trackNumber: 1, durationSec: 286, filename: '01.mp3' },
                { fileId: 'f2', title: 'Track 02', artist: 'Khruangbin', discNumber: 1, trackNumber: 2, durationSec: 340, filename: '02.mp3' },
            ],
        )

        expect(reconciled.ownedCount).toBe(2)
        expect(reconciled.missingCount).toBe(1)
        expect(reconciled.tracks[0]?.owned).toBe(true)
        expect(reconciled.tracks[1]?.owned).toBe(true)
        expect(reconciled.tracks[2]?.owned).toBe(false)
        expect(reconciled.tracks[2]?.purchaseLinks.length).toBe(5)
    })

    test('matches releases via MusicBrainz, flags needs_review, supports edition change, manual owned, dismiss, and live re-reconciliation', async () => {
        const mockFetch = (async (input: RequestInfo | URL) => {
            const url = String(input)

            if (url.includes('/ws/2/release/mb-rel-mordechai?')) {
                return new Response(JSON.stringify({
                    id: 'mb-rel-mordechai',
                    title: 'Mordechai',
                    status: 'Official',
                    date: '2020-06-26',
                    country: 'US',
                    'artist-credit': [{ name: 'Khruangbin' }],
                    'release-group': { id: 'rg-mordechai' },
                    media: [{
                        position: 1,
                        format: 'CD',
                        tracks: [
                            { position: 1, number: '1', title: 'First Class', length: 285000, recording: { id: 'rec-m1' } },
                            { position: 2, number: '2', title: 'Time (You and I)', length: 342000, recording: { id: 'rec-m2' } },
                            { position: 3, number: '3', title: 'Connaissais de Face', length: 260000, recording: { id: 'rec-m3' } },
                        ],
                    }],
                }), { status: 200 })
            }

            if (url.includes('/ws/2/release/?query=') && decodeURIComponent(url).includes('Twoism')) {
                return new Response(JSON.stringify({
                    releases: [
                        {
                            id: 'mb-rel-twoism-single',
                            title: 'Twoism',
                            status: 'Official',
                            date: '1995',
                            country: 'GB',
                            'track-count': 1,
                            'artist-credit': [{ name: 'Boards of Canada' }],
                            media: [{ format: '7" Vinyl', 'track-count': 1 }],
                        },
                        {
                            id: 'mb-rel-twoism-cd',
                            title: 'Twoism',
                            status: 'Official',
                            date: '1995',
                            country: 'US',
                            'track-count': 2,
                            'artist-credit': [{ name: 'Boards of Canada' }],
                            media: [{ format: 'CD', 'track-count': 2 }],
                        },
                    ],
                }), { status: 200 })
            }

            if (url.includes('/ws/2/release/mb-rel-twoism-cd')) {
                return new Response(JSON.stringify({
                    id: 'mb-rel-twoism-cd',
                    title: 'Twoism',
                    status: 'Official',
                    date: '1995',
                    country: 'US',
                    'artist-credit': [{ name: 'Boards of Canada' }],
                    'release-group': { id: 'rg-twoism' },
                    media: [{
                        position: 1,
                        format: 'CD',
                        tracks: [
                            { position: 1, number: '1', title: 'Sixtyniner', length: 340000, recording: { id: 'rec-t1' } },
                            { position: 2, number: '2', title: 'Oirectine', length: 311000, recording: { id: 'rec-t2' } },
                        ],
                    }],
                }), { status: 200 })
            }

            if (url.includes('/ws/2/release/?query=') && decodeURIComponent(url).includes('Sessions')) {
                return new Response(JSON.stringify({
                    releases: [
                        {
                            id: 'mb-rel-sessions-wrong',
                            title: 'Sessions',
                            status: 'Official',
                            date: '2018',
                            country: 'US',
                            'track-count': 3,
                            'artist-credit': [{ name: 'Mystery Band' }],
                            media: [{ format: 'CD', 'track-count': 3 }],
                        },
                    ],
                }), { status: 200 })
            }

            if (url.includes('/ws/2/release/mb-rel-sessions-wrong')) {
                return new Response(JSON.stringify({
                    id: 'mb-rel-sessions-wrong',
                    title: 'Sessions',
                    status: 'Official',
                    date: '2018',
                    country: 'US',
                    'artist-credit': [{ name: 'Mystery Band' }],
                    media: [{
                        position: 1,
                        format: 'CD',
                        tracks: [
                            { position: 1, number: '1', title: 'Unrelated Alpha', length: 400000 },
                            { position: 2, number: '2', title: 'Unrelated Beta', length: 410000 },
                            { position: 3, number: '3', title: 'Unrelated Gamma', length: 420000 },
                        ],
                    }],
                }), { status: 200 })
            }

            if (url.includes('/ws/2/release/mb-rel-mordechai-deluxe')) {
                return new Response(JSON.stringify({
                    id: 'mb-rel-mordechai-deluxe',
                    title: 'Mordechai (Deluxe)',
                    status: 'Official',
                    date: '2020-06-26',
                    country: 'XW',
                    disambiguation: 'deluxe edition',
                    'artist-credit': [{ name: 'Khruangbin' }],
                    media: [{
                        position: 1,
                        format: 'Digital Media',
                        tracks: [
                            { position: 1, number: '1', title: 'First Class', length: 285000 },
                            { position: 2, number: '2', title: 'Time (You and I)', length: 342000 },
                            { position: 3, number: '3', title: 'Connaissais de Face', length: 260000 },
                            { position: 4, number: '4', title: 'Bonus Dub', length: 230000 },
                        ],
                    }],
                }), { status: 200 })
            }

            return new Response('Not Found', { status: 404 })
        }) as unknown as typeof fetch

        const completer = createAlbumCompleter(testDb, {
            rateLimitMs: 0,
            retryBaseMs: 1,
            fetchImpl: mockFetch,
        })

        const { albumId: mordechaiId } = computeTrackEntityIds({
            relativePath: 'Khruangbin/Mordechai/01.mp3',
            filename: '01.mp3',
            audioArtist: 'Khruangbin',
            audioAlbumArtist: 'Khruangbin',
            audioAlbum: 'Mordechai',
        })
        const { albumId: twoismId } = computeTrackEntityIds({
            relativePath: 'Boards of Canada/Twoism/01.mp3',
            filename: '01.mp3',
            audioArtist: 'Boards of Canada',
            audioAlbumArtist: 'Boards of Canada',
            audioAlbum: 'Twoism',
        })
        const { albumId: sessionsId } = computeTrackEntityIds({
            relativePath: 'Mystery Band/Sessions/01.mp3',
            filename: '01.mp3',
            audioArtist: 'Mystery Band',
            audioAlbumArtist: 'Mystery Band',
            audioAlbum: 'Sessions',
        })

        // 1. Check all 3 albums
        const mordechai = await completer.checkSingleAlbum(mordechaiId)
        expect(mordechai?.status).toBe('incomplete')
        expect(mordechai?.ownedTrackCount).toBe(2)
        expect(mordechai?.missingTrackCount).toBe(1)
        expect(mordechai?.tracks[2]?.purchaseLinks.length).toBe(5)

        const twoism = await completer.checkSingleAlbum(twoismId)
        expect(twoism?.status).toBe('complete')
        expect(twoism?.mbReleaseId).toBe('mb-rel-twoism-cd')

        const sessions = await completer.checkSingleAlbum(sessionsId)
        expect(sessions?.status).toBe('needs_review')
        expect(sessions?.unmatchedLocalTracks.length).toBe(2)

        // 2. Manual owned toggle flips incomplete -> complete
        const afterManual = await completer.toggleManualOwned(mordechaiId, '1:3', true)
        expect(afterManual?.status).toBe('complete')
        expect(afterManual?.tracks[2]?.ownedBy).toBe('manual')

        // Undo manual toggle -> back to incomplete
        const afterUndo = await completer.toggleManualOwned(mordechaiId, '1:3', false)
        expect(afterUndo?.status).toBe('incomplete')

        // 3. Switch edition manually to deluxe (4 tracks -> 2 missing)
        const deluxe = await completer.selectEdition(mordechaiId, 'mb-rel-mordechai-deluxe')
        expect(deluxe?.canonicalTrackCount).toBe(4)
        expect(deluxe?.missingTrackCount).toBe(2)
        expect(deluxe?.matchMethod).toBe('manual')

        // 4. Dismiss & restore
        const dismissed = await completer.setDismissed(sessionsId, true)
        expect(dismissed?.status).toBe('dismissed')
        const restored = await completer.setDismissed(sessionsId, false)
        expect(restored?.status).toBe('needs_review')

        // 5. Simulate user buying the missing tracks and scanning library -> live reconciliation marks album complete without re-querying MusicBrainz
        const insertFile = sqlite.query(`
            INSERT INTO media_files (
                id, directory_id, user_id, path, relative_path, filename, extension, mime_type,
                media_category, audio_title, audio_artist, audio_album_artist, audio_album,
                audio_track_number, audio_disc_number, audio_year, audio_duration_sec, size_bytes, mtime_ms
            ) VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'flac', 'audio/flac', 'audio', ?, 'Khruangbin', 'Khruangbin', 'Mordechai', ?, 1, 2020, ?, 100, 1700000002000)
        `)
        insertFile.run('f_a1_3', '/music/A1/03.flac', 'Khruangbin/Mordechai/03.flac', '03.flac', 'Connaissais de Face', 3, 260)
        insertFile.run('f_a1_4', '/music/A1/04.flac', 'Khruangbin/Mordechai/04.flac', '04.flac', 'Bonus Dub', 4, 230)

        const refreshed = await completer.getAlbumDetail(mordechaiId)
        expect(refreshed?.status).toBe('complete')
        expect(refreshed?.ownedTrackCount).toBe(4)
        expect(refreshed?.missingTrackCount).toBe(0)
    })
})
