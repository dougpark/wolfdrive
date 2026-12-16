import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import {
    buildBarcodeCandidates,
    buildLocalAudioIndex,
    matchCdAgainstLibrary,
    parseExtractedTrackLine,
} from './cdPhotoChecker'
import { createCdCheckApp } from '../routes/cdCheck'

const tempDirs: string[] = []

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'wolfdrive-cd-test-'))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const d = tempDirs.pop()!
        if (existsSync(d)) rmSync(d, { recursive: true, force: true })
    }
})

function createTestDb() {
    const sqlite = new Database(':memory:')
    sqlite.exec(`
        CREATE TABLE media_files (
            id TEXT PRIMARY KEY,
            directory_id TEXT NOT NULL,
            user_id TEXT,
            path TEXT NOT NULL,
            relative_path TEXT NOT NULL,
            filename TEXT NOT NULL,
            extension TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            media_category TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            indexed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            ai_summary TEXT,
            ai_tags TEXT,
            ai_model TEXT,
            ai_indexed_mtime_ms INTEGER,
            category_id TEXT,
            category_source TEXT,
            audio_title TEXT,
            audio_artist TEXT,
            audio_album_artist TEXT,
            audio_album TEXT,
            audio_track_number INTEGER,
            audio_disc_number INTEGER,
            audio_year INTEGER,
            audio_duration_sec REAL,
            play_count INTEGER NOT NULL DEFAULT 0,
            last_played_at TEXT
        );
        CREATE TABLE cd_scans (
            id TEXT PRIMARY KEY,
            artist TEXT,
            album_title TEXT,
            year TEXT,
            label TEXT,
            catalog_number TEXT,
            barcode TEXT,
            model_used TEXT,
            verdict TEXT NOT NULL DEFAULT 'unknown',
            verdict_reason TEXT,
            total_tracks INTEGER NOT NULL DEFAULT 0,
            owned_on_album_count INTEGER NOT NULL DEFAULT 0,
            owned_by_artist_count INTEGER NOT NULL DEFAULT 0,
            owned_other_artist_count INTEGER NOT NULL DEFAULT 0,
            missing_count INTEGER NOT NULL DEFAULT 0,
            linked_album_id TEXT,
            linked_album_name TEXT,
            linked_album_artist TEXT,
            mb_release_id TEXT,
            tracklist_source TEXT NOT NULL DEFAULT 'photo',
            extraction_json TEXT,
            tracks_json TEXT,
            notes TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE cd_scan_photos (
            id TEXT PRIMARY KEY,
            scan_id TEXT NOT NULL REFERENCES cd_scans(id) ON DELETE CASCADE,
            linked_album_id TEXT,
            view_type TEXT NOT NULL DEFAULT 'unknown',
            original_filename TEXT NOT NULL,
            stored_filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
    `)
    return { sqlite, db: drizzle(sqlite, { schema }) }
}

describe('cdPhotoChecker pure helpers', () => {
    it('builds zero-padded UPC/EAN barcode candidates', () => {
        const candidates = buildBarcodeCandidates('7599-23883-2')
        expect(candidates).toContain('7599238832')
        expect(candidates).toContain('007599238832')
        expect(candidates).toContain('0007599238832')
    })

    it('parses numbered track lines with durations and preserves titles starting with numbers', () => {
        const t1 = parseExtractedTrackLine('1. BURNING DOWN THE HOUSE 4:00', 1)
        expect(t1).toEqual({ discNumber: 1, trackNumber: 1, title: 'BURNING DOWN THE HOUSE', durationSec: 240 })

        const t2 = parseExtractedTrackLine('3 WOMEN WALKING', 3)
        expect(t2?.title).toBe('3 WOMEN WALKING')
        expect(t2?.trackNumber).toBe(3)
    })

    it('classifies compilation ownership (Fresh Aire 4 + Seasons) and skips buying', () => {
        const index = buildLocalAudioIndex([
            { id: 'f1', path: '/m/fa4/01.mp3', filename: '01.mp3', audioTitle: 'G Major Toccata', audioArtist: 'Mannheim Steamroller', audioAlbumArtist: 'Mannheim Steamroller', audioAlbum: 'Fresh Aire 4', audioTrackNumber: 1, audioDiscNumber: 1, audioYear: 1981 },
            { id: 'f2', path: '/m/fa4/02.mp3', filename: '02.mp3', audioTitle: 'Crystal', audioArtist: 'Mannheim Steamroller', audioAlbumArtist: 'Mannheim Steamroller', audioAlbum: 'Fresh Aire 4', audioTrackNumber: 2, audioDiscNumber: 1, audioYear: 1981 },
            { id: 'f3', path: '/m/seasons/06.mp3', filename: '06.mp3', audioTitle: 'Dancing Flames', audioArtist: 'Mannheim Steamroller', audioAlbumArtist: 'Mannheim Steamroller', audioAlbum: 'Seasons', audioTrackNumber: 6, audioDiscNumber: 1, audioYear: 1990 },
        ])

        const result = matchCdAgainstLibrary(
            {
                artist: 'Mannheim Steamroller',
                albumTitle: 'Fresh Aire 4',
                tracks: [
                    { discNumber: 1, trackNumber: 1, title: 'G Major Toccata', durationSec: null },
                    { discNumber: 1, trackNumber: 2, title: 'Crystal', durationSec: null },
                    { discNumber: 1, trackNumber: 6, title: 'Dancing Flames', durationSec: null },
                ],
            },
            index,
        )

        expect(result.verdict).toBe('skip')
        expect(result.ownedOnAlbumCount).toBe(2)
        expect(result.ownedByArtistCount).toBe(1)
        expect(result.missingCount).toBe(0)
        expect(result.linkedAlbumName).toBe('Fresh Aire 4')
        expect(result.tracks[2]?.tier).toBe('owned_by_artist')
        expect(result.tracks[2]?.matchedAlbum).toBe('Seasons')
    })

    it('distinguishes other-artist covers (holiday standards) as optional', () => {
        const index = buildLocalAudioIndex([
            { id: 'c1', path: '/m/xmas/01.mp3', filename: '01.mp3', audioTitle: 'Jingle Bells', audioArtist: 'Bing Crosby', audioAlbumArtist: 'Bing Crosby', audioAlbum: 'Christmas Favorites', audioTrackNumber: 1, audioDiscNumber: 1, audioYear: 1955 },
            { id: 'c2', path: '/m/xmas/02.mp3', filename: '02.mp3', audioTitle: 'Joy to the World', audioArtist: 'Percy Faith', audioAlbumArtist: 'Percy Faith', audioAlbum: 'Holiday', audioTrackNumber: 2, audioDiscNumber: 1, audioYear: 1960 },
        ])

        const result = matchCdAgainstLibrary(
            {
                artist: 'Audio Treasures',
                albumTitle: 'Christmas Sing Along Vol. 2',
                tracks: [
                    { discNumber: 1, trackNumber: 1, title: 'Jingle Bells', durationSec: null },
                    { discNumber: 1, trackNumber: 2, title: 'Joy To The World', durationSec: null },
                ],
            },
            index,
        )

        expect(result.verdict).toBe('optional')
        expect(result.ownedOnAlbumCount).toBe(0)
        expect(result.ownedOtherArtistCount).toBe(2)
        expect(result.missingCount).toBe(0)
    })

    it('matches classical movements on a linked album and flags missing movements as buy', () => {
        const index = buildLocalAudioIndex([
            { id: 'v2', path: '/m/v/02.m4a', filename: '02.m4a', audioTitle: 'The Four Seasons: Spring: II. Largo e pianissimo sempre', audioArtist: 'Antonio Vivaldi', audioAlbumArtist: 'Antonio Vivaldi', audioAlbum: 'The Four Seasons', audioTrackNumber: 2, audioDiscNumber: 1, audioYear: 1988 },
            { id: 'v3', path: '/m/v/03.m4a', filename: '03.m4a', audioTitle: 'The Four Seasons: Spring: III. Allegro', audioArtist: 'Antonio Vivaldi', audioAlbumArtist: 'Antonio Vivaldi', audioAlbum: 'The Four Seasons', audioTrackNumber: 3, audioDiscNumber: 1, audioYear: 1988 },
        ])

        const result = matchCdAgainstLibrary(
            {
                artist: 'Antonio Vivaldi',
                albumTitle: 'The Four Seasons',
                tracks: [
                    { discNumber: 1, trackNumber: 1, title: 'Allegro', durationSec: null },
                    { discNumber: 1, trackNumber: 2, title: 'Largo', durationSec: null },
                    { discNumber: 1, trackNumber: 3, title: 'Allegro', durationSec: null },
                    { discNumber: 1, trackNumber: 4, title: 'Allegro non molto', durationSec: null },
                ],
            },
            index,
        )

        expect(result.linkedAlbumName).toBe('The Four Seasons')
        expect(result.ownedOnAlbumCount).toBe(2)
        expect(result.missingCount).toBe(2)
        expect(result.verdict).toBe('buy')
    })
})

describe('cdCheck Hono routes', () => {
    it('analyzes upload, saves photos, links to album, serves album photos, and deletes cleanly', async () => {
        const { db } = createTestDb()
        const photosDir = makeTempDir()

        await db.insert(schema.mediaFiles).values([
            {
                id: 'track-1',
                directoryId: 'dir-1',
                userId: 'user-1',
                path: '/music/Talking Heads/Speaking in Tongues/01.mp3',
                relativePath: 'Talking Heads/Speaking in Tongues/01.mp3',
                filename: '01.mp3',
                extension: '.mp3',
                mimeType: 'audio/mpeg',
                mediaCategory: 'audio',
                sizeBytes: 1000,
                mtimeMs: 1000,
                audioTitle: 'Burning Down the House',
                audioArtist: 'Talking Heads',
                audioAlbumArtist: 'Talking Heads',
                audioAlbum: 'Speaking in Tongues',
                audioTrackNumber: 1,
                audioDiscNumber: 1,
                audioYear: 1983,
            },
        ])

        const fakeFetch: typeof fetch = (async (url: string | URL | Request) => {
            const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
            if (href.includes('/api/chat')) {
                return new Response(
                    JSON.stringify({
                        message: {
                            content: JSON.stringify({
                                view_types: ['back'],
                                artist: 'Talking Heads',
                                album_title: 'Speaking in Tongues',
                                year: '1983',
                                label: 'Sire',
                                catalog_number: '9 23883-2',
                                barcode: null,
                                tracks: [
                                    { disc_number: 1, track_number: 1, title: 'Burning Down the House', duration: '4:00' },
                                ],
                                confidence: 'high',
                                notes: 'Clear back cover',
                            }),
                        },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                )
            }
            return new Response(JSON.stringify({ releases: [] }), { status: 200 })
        }) as typeof fetch

        const app = createCdCheckApp(db as unknown as typeof import('../db').db, {
            photosDir,
            ollamaBaseUrl: 'http://ollama.test',
            fetchFn: fakeFetch,
        })

        // 1. Analyze upload
        const form = new FormData()
        form.append('photos', new File([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], 'cd-back.jpg', { type: 'image/jpeg' }))
        const analyzeRes = await app.request('/analyze', { method: 'POST', body: form })
        expect(analyzeRes.status).toBe(201)
        const detail = await analyzeRes.json() as any
        expect(detail.verdict).toBe('skip')
        expect(detail.ownedOnAlbumCount).toBe(1)
        expect(detail.linkedAlbumId).toBeTruthy()
        expect(detail.photos.length).toBe(1)

        // 2. Fetch photos via albumId and via trackFileId
        const byTrackRes = await app.request('/by-track/track-1/photos')
        expect(byTrackRes.status).toBe(200)
        const byTrack = await byTrackRes.json() as any
        expect(byTrack.photos.length).toBe(1)
        expect(byTrack.albumId).toBe(detail.linkedAlbumId)

        // 3. Serve photo bytes
        const photoId = detail.photos[0].id
        const imgRes = await app.request(`/photos/${photoId}/image`)
        expect(imgRes.status).toBe(200)
        expect(imgRes.headers.get('content-type')).toBe('image/jpeg')

        // 4. Unlink and verify album photo gallery empties
        const unlinkRes = await app.request(`/scans/${detail.id}/link`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ albumId: null }),
        })
        expect(unlinkRes.status).toBe(200)
        const afterUnlink = await (await app.request(`/albums/${detail.linkedAlbumId}/photos`)).json() as any
        expect(afterUnlink.photos.length).toBe(0)

        // 5. Delete scan and verify disk cleanup
        const delRes = await app.request(`/scans/${detail.id}`, { method: 'DELETE' })
        expect(delRes.status).toBe(200)
        expect(existsSync(join(photosDir, detail.id))).toBe(false)
    })
})
