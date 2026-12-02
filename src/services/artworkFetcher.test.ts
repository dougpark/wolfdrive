import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { createArtworkManager } from './artworkStore'
import {
    cleanSearchTitle,
    createArtworkFetcher,
    isAlbumCandidateMatch,
    normalizeForMatch,
} from './artworkFetcher'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>

/** Builds a >1KB valid JPEG header + padding so isValidImageContent accepts it. */
function makeFakeJpeg(seed: number): ArrayBuffer {
    const buf = new ArrayBuffer(1600)
    const bytes = new Uint8Array(buf)
    bytes[0] = 0xff
    bytes[1] = 0xd8
    bytes[2] = 0xff
    bytes[3] = 0xc0
    bytes[4] = 0x00
    bytes[5] = 0x0b
    bytes[6] = 0x08
    bytes[7] = 0x02 // height 600
    bytes[8] = 0x58
    bytes[9] = 0x02 // width 600
    bytes[10] = 0x58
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
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-artfetch-test-'))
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
        ) VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, 2020, 180, 100, 1700000001000)
    `)

    // Album 1: has MB release ID -> Cover Art Archive
    insertFile.run('f_caa_1', '/music/CAA/1.mp3', 'Boards of Canada/Geogaddi/1.mp3', '1.mp3', 'Ready', 'Boards of Canada', 'Boards of Canada', 'Geogaddi', 1)
    sqlite.query("INSERT INTO audio_profiles (file_id, mb_release_id, has_embedded_art, has_folder_art) VALUES ('f_caa_1', 'mb-rel-geogaddi', 0, 0)").run()

    // Album 2: iTunes hit (2 tracks)
    insertFile.run('f_it_1', '/music/IT/1.mp3', 'Khruangbin/Con Todo El Mundo/1.mp3', '1.mp3', 'Como Me Quieres', 'Khruangbin', 'Khruangbin', 'Con Todo El Mundo (Deluxe Edition)', 1)
    insertFile.run('f_it_2', '/music/IT/2.mp3', 'Khruangbin/Con Todo El Mundo/2.mp3', '2.mp3', 'Lady and Man', 'Khruangbin', 'Khruangbin', 'Con Todo El Mundo (Deluxe Edition)', 2)

    // Album 3: misses iTunes, hits Deezer
    insertFile.run('f_dz_1', '/music/DZ/1.mp3', 'Mulatu Astatke/Ethio Jazz/1.mp3', '1.mp3', 'Tezeta', 'Mulatu Astatke', 'Mulatu Astatke', 'Éthio Jazz', 1)

    // Album 4: misses iTunes & Deezer, hits MusicBrainz RG -> Cover Art Archive
    insertFile.run('f_mb_1', '/music/MB/1.mp3', 'Obscure Vinyl Collective/Midnight Tape/1.mp3', '1.mp3', 'Side A', 'Obscure Vinyl Collective', 'Obscure Vinyl Collective', 'Midnight Tape [FLAC]', 1)

    // Album 5: unfindable anywhere
    insertFile.run('f_none_1', '/music/None/1.mp3', 'Basement Tapes 1987/Lost Jam/1.mp3', '1.mp3', 'Jam 1', 'Basement Tapes 1987', 'Basement Tapes 1987', 'Lost Jam', 1)
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('Artwork Fetcher (Phase 5b)', () => {
    test('cleans rip/edition suffixes and validates album/artist matches accurately', () => {
        expect(cleanSearchTitle('Geogaddi (Remastered 2013) [FLAC]')).toBe('Geogaddi')
        expect(cleanSearchTitle('The Wall (Disc 1)')).toBe('The Wall')
        expect(normalizeForMatch('The Velvet Underground & Nico')).toBe('velvet underground and nico')

        expect(isAlbumCandidateMatch('Khruangbin', 'Con Todo El Mundo (Deluxe Edition)', 'Khruangbin', 'Con Todo El Mundo').matched).toBe(true)
        expect(isAlbumCandidateMatch('Mulatu Astatke', 'Éthio Jazz', 'Mulatu Astatke', 'Ethio Jazz').matched).toBe(true)
        expect(isAlbumCandidateMatch('Various Artists', 'Pulp Fiction Soundtrack', 'Various Artists', 'Pulp Fiction').matched).toBe(true)
        expect(isAlbumCandidateMatch('Boards of Canada', 'Geogaddi', 'Totally Different Band', 'Greatest Hits').matched).toBe(false)
    })

    test('cascades across Cover Art Archive, iTunes, Deezer, MusicBrainz RG, logs unfindables, and fetches artist portraits', async () => {
        const caaImg = makeFakeJpeg(1)
        const itunesImg = makeFakeJpeg(2)
        const deezerImg = makeFakeJpeg(3)
        const mbRgImg = makeFakeJpeg(4)
        const artistImg = makeFakeJpeg(5)
        const requestedUrls: string[] = []

        const mockFetch = (async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
            requestedUrls.push(url)

            if (url === 'https://coverartarchive.org/release/mb-rel-geogaddi/front-1200') {
                return new Response(caaImg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
            }
            if (url.startsWith('https://itunes.apple.com/search')) {
                if (url.includes('Khruangbin')) {
                    return Response.json({
                        results: [{
                            artistName: 'Khruangbin',
                            collectionName: 'Con Todo El Mundo',
                            artworkUrl100: 'https://cdn.itunes.test/khruangbin/100x100bb.jpg',
                        }],
                    })
                }
                return Response.json({ results: [] })
            }
            if (url === 'https://cdn.itunes.test/khruangbin/1000x1000bb.jpg') {
                return new Response(itunesImg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
            }
            if (url.startsWith('https://api.deezer.com/search/album')) {
                if (url.includes('Mulatu')) {
                    return Response.json({
                        data: [{
                            title: 'Ethio Jazz',
                            artist: { name: 'Mulatu Astatke' },
                            cover_xl: 'https://cdn.deezer.test/mulatu-xl.jpg',
                        }],
                    })
                }
                return Response.json({ data: [] })
            }
            if (url === 'https://cdn.deezer.test/mulatu-xl.jpg') {
                return new Response(deezerImg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
            }
            if (url.startsWith('https://musicbrainz.org/ws/2/release-group/')) {
                if (url.includes('Midnight')) {
                    return Response.json({
                        'release-groups': [{
                            id: 'rg-midnight-tape',
                            title: 'Midnight Tape',
                            'artist-credit': [{ name: 'Obscure Vinyl Collective' }],
                        }],
                    })
                }
                return Response.json({ 'release-groups': [] })
            }
            if (url === 'https://coverartarchive.org/release-group/rg-midnight-tape/front-1200') {
                return new Response(mbRgImg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
            }
            if (url.startsWith('https://api.deezer.com/search/artist')) {
                if (url.includes('Khruangbin')) {
                    return Response.json({
                        data: [{ name: 'Khruangbin', picture_xl: 'https://cdn.deezer.test/artist-khruangbin.jpg' }],
                    })
                }
                if (url.includes('Mulatu')) {
                    // Placeholder silhouette URL should be ignored
                    return Response.json({
                        data: [{ name: 'Mulatu Astatke', picture_xl: 'https://e-cdns-images.dzcdn.net/images/artist//1000x1000.jpg' }],
                    })
                }
                return Response.json({ data: [] })
            }
            if (url === 'https://cdn.deezer.test/artist-khruangbin.jpg') {
                return new Response(artistImg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
            }
            return new Response('Not Found', { status: 404 })
        }) as unknown as typeof fetch

        const artwork = createArtworkManager(testDb as any, {
            userId: 'usr_default',
            artworkDir: join(tempDir, 'artwork'),
            ffmpegPath: '/nonexistent/ffmpeg',
        })
        const fetcher = createArtworkFetcher(testDb as any, artwork, {
            userId: 'usr_default',
            fetchImpl: mockFetch,
            requestDelayMs: 0,
            mbDelayMs: 0,
        })

        const firstRun = await fetcher.runSync({ force: false, includeArtists: true, prewarmThumbnails: false })
        expect(firstRun.phase).toBe('completed')
        expect(firstRun.totalAlbums).toBe(5)
        expect(firstRun.foundAlbums).toBe(4)
        expect(firstRun.notFoundAlbums).toBe(1)
        expect(firstRun.bySource.coverartarchive).toBe(2) // Geogaddi (MBID) + Midnight Tape (MB RG)
        expect(firstRun.bySource.itunes).toBe(1) // Khruangbin
        expect(firstRun.bySource.deezer).toBe(2) // Mulatu album + Khruangbin artist portrait
        expect(firstRun.foundArtists).toBe(1)

        // Both tracks of the iTunes album should now resolve directly from cache
        expect(await artwork.getEntityBlob('track', 'f_it_1')).not.toBeNull()
        expect(await artwork.getEntityBlob('track', 'f_it_2')).not.toBeNull()
        expect(await artwork.getEntityBlob('track', 'f_caa_1')).not.toBeNull()
        expect(await artwork.getEntityBlob('track', 'f_dz_1')).not.toBeNull()
        expect(await artwork.getEntityBlob('track', 'f_mb_1')).not.toBeNull()
        expect(await artwork.getEntityBlob('track', 'f_none_1')).toBeNull()

        // Unfindable album is recorded for Phase 5.5
        const unfindable = await fetcher.getUnfindableAlbums()
        expect(unfindable).toHaveLength(1)
        expect(unfindable[0]!.displayName).toContain('Lost Jam')

        // Second run without force should skip the already-attempted unfindable album (zero new network calls for it)
        const countBefore = requestedUrls.length
        const secondRun = await fetcher.runSync({ force: false, includeArtists: false, prewarmThumbnails: false })
        expect(secondRun.totalAlbums).toBe(1)
        expect(secondRun.skippedAlbums).toBe(1)
        expect(requestedUrls.length).toBe(countBefore)
    })
})
