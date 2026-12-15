import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import {
    createOpenSubsonicApi,
    createSubsonicAccount,
    deleteSubsonicAccount,
    saveOpenSubsonicConfig,
} from './opensubsonic'
import { createArtworkManager } from './artworkStore'
import { createLyricsFetcher } from './lyricsFetcher'

let tempDir: string
let sqlite: Database
let testDb: ReturnType<typeof drizzle<typeof schema>>
let api: ReturnType<typeof createOpenSubsonicApi>

const USER = 'doug'
const PASS = 'secret-pass-42'

function authParamsFor(username: string, password: string, extra: Record<string, string | string[]> = {}) {
    const salt = 'somesalt'
    const token = new Bun.CryptoHasher('md5').update(password + salt).digest('hex')
    const params = new URLSearchParams({ u: username, t: token, s: salt, v: '1.16.1', c: 'Amperfy', f: 'json' })
    for (const [key, val] of Object.entries(extra)) {
        if (Array.isArray(val)) {
            params.delete(key)
            for (const item of val) params.append(key, item)
        } else {
            params.set(key, val)
        }
    }
    return params.toString()
}

function authParams(extra: Record<string, string | string[]> = {}) {
    return authParamsFor(USER, PASS, extra)
}

async function callJsonAs(username: string, password: string, action: string, extra: Record<string, string | string[]> = {}) {
    const res = await api.app.request(`http://localhost/${action}?${authParamsFor(username, password, extra)}`)
    expect(res.status).toBe(200)
    const body = await res.json() as { 'subsonic-response': Record<string, any> }
    return body['subsonic-response']
}

async function callJson(action: string, extra: Record<string, string | string[]> = {}) {
    return callJsonAs(USER, PASS, action, extra)
}

beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-subsonic-test-'))
    sqlite = new Database(join(tempDir, 'test.db'))
    testDb = drizzle(sqlite, { schema })
    migrate(testDb, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

    sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()

    const musicRoot = join(tempDir, 'Music')
    mkdirSync(join(musicRoot, 'Artist A', 'Soundtrack'), { recursive: true })
    mkdirSync(join(musicRoot, 'Artist B', 'Soundtrack'), { recursive: true })
    mkdirSync(join(musicRoot, 'Artist A', 'Solo'), { recursive: true })

    const track1Path = join(musicRoot, 'Artist A', 'Soundtrack', '01 - Intro.mp3')
    const track2Path = join(musicRoot, 'Artist B', 'Soundtrack', '02 - Theme.mp3')
    const track3Path = join(musicRoot, 'Artist A', 'Solo', '01 - Solo.mp3')
    writeFileSync(track1Path, '0123456789ABCDEF')
    writeFileSync(track2Path, 'FEDCBA9876543210')
    writeFileSync(track3Path, 'SOLO-AUDIO-BYTES')
    writeFileSync(join(musicRoot, 'Artist A', 'Soundtrack', 'cover.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))

    sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_music', 'usr_default', ?, 'Music', 1)").run(musicRoot)

    const insertFile = sqlite.query(`
        INSERT INTO media_files (
            id, directory_id, user_id, path, relative_path, filename, extension, mime_type,
            media_category, audio_title, audio_artist, audio_album_artist, audio_album,
            audio_track_number, audio_disc_number, audio_year, audio_duration_sec, size_bytes, mtime_ms
        ) VALUES (?, 'dir_music', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, ?, ?, ?, ?, 1, ?, ?, 16, ?)
    `)
    insertFile.run('file_t1', track1Path, 'Artist A/Soundtrack/01 - Intro.mp3', '01 - Intro.mp3', 'Intro', 'Artist A', null, 'Soundtrack', 1, 2024, 180, 1700000001000)
    insertFile.run('file_t2', track2Path, 'Artist B/Soundtrack/02 - Theme.mp3', '02 - Theme.mp3', 'Theme', 'Artist B', null, 'Soundtrack', 2, 2024, 210, 1700000002000)
    insertFile.run('file_t3', track3Path, 'Artist A/Solo/01 - Solo.mp3', '01 - Solo.mp3', 'Solo Song', 'Artist A', 'Artist A', 'Solo', 1, 2022, 240, 1700000003000)

    const artworkManager = createArtworkManager(testDb as any, {
        userId: 'usr_default',
        artworkDir: join(tempDir, 'artwork'),
    })
    const lyricsFetcher = createLyricsFetcher(testDb as any, {
        fetchFn: (async (input: string | URL | Request) => {
            const url = String(input)
            if (url.includes('track_name=Intro')) {
                return new Response(JSON.stringify({
                    id: 901,
                    trackName: 'Intro',
                    artistName: 'Artist A',
                    duration: 180,
                    instrumental: false,
                    syncedLyrics: '[00:05.50]Welcome to the intro\n[00:12.00]Second line',
                    plainLyrics: 'Welcome to the intro\nSecond line',
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }
            if (url.includes('track_name=Theme')) {
                return new Response(JSON.stringify({
                    id: 902,
                    trackName: 'Theme',
                    artistName: 'Artist B',
                    duration: 210,
                    instrumental: false,
                    syncedLyrics: null,
                    plainLyrics: 'Plain line one\nPlain line two',
                }), { status: 200, headers: { 'Content-Type': 'application/json' } })
            }
            return new Response('Not found', { status: 404 })
        }) as unknown as typeof fetch,
    })
    api = createOpenSubsonicApi(testDb as any, { userId: 'usr_default', artworkManager, lyricsFetcher })
})

afterAll(() => {
    sqlite?.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
})

describe('OpenSubsonic API', () => {
    test('rejects requests until enabled and authenticates MD5 token, hex password, XML and JSON', async () => {
        const disabled = await callJson('ping.view')
        expect(disabled.status).toBe('failed')
        expect(disabled.error.code).toBe(40)

        await saveOpenSubsonicConfig(testDb as any, { enabled: true, username: USER, password: PASS })

        const pingJson = await callJson('ping.view')
        expect(pingJson.status).toBe('ok')
        expect(pingJson.openSubsonic).toBe(true)

        // Default XML response with legacy enc:<hex> auth
        const encPass = `enc:${Buffer.from(PASS, 'utf8').toString('hex')}`
        const xmlRes = await api.app.request(`http://localhost/ping.view?u=${USER}&p=${encPass}&v=1.16.1&c=Test`)
        expect(xmlRes.status).toBe(200)
        expect(xmlRes.headers.get('content-type')).toContain('application/xml')
        const xmlText = await xmlRes.text()
        expect(xmlText).toContain('<subsonic-response')
        expect(xmlText).toContain('status="ok"')

        // POST form-urlencoded (formPost extension)
        const formRes = await api.app.request('http://localhost/getOpenSubsonicExtensions.view', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: authParams(),
        })
        const formBody = await formRes.json() as { 'subsonic-response': { status: string; openSubsonicExtensions: { name: string }[] } }
        expect(formBody['subsonic-response'].status).toBe('ok')
        expect(formBody['subsonic-response'].openSubsonicExtensions[0]?.name).toBe('formPost')
    })

    test('browses folders, artists, multi-artist albums, album lists, and search3', async () => {
        const folders = await callJson('getMusicFolders.view')
        expect(folders.musicFolders.musicFolder).toEqual([{ id: 1, name: 'Music' }])

        const artistsRes = await callJson('getArtists.view')
        const allArtists = artistsRes.artists.index.flatMap((idx: any) => idx.artist)
        const artistA = allArtists.find((a: any) => a.name === 'Artist A')
        expect(artistA).toBeDefined()
        expect(artistA.albumCount).toBe(2)

        const artistDetail = await callJson('getArtist.view', { id: artistA.id })
        const soundtrackSummary = artistDetail.artist.album.find((al: any) => al.name === 'Soundtrack')
        expect(soundtrackSummary).toBeDefined()
        expect(soundtrackSummary.artist).toBe('Various Artists')
        expect(soundtrackSummary.songCount).toBe(2)

        const albumDetail = await callJson('getAlbum.view', { id: soundtrackSummary.id })
        expect(albumDetail.album.song.map((s: any) => s.id)).toEqual(['file_t1', 'file_t2'])

        const search = await callJson('search3.view', { query: 'Solo' })
        expect(search.searchResult3.song.map((s: any) => s.id)).toEqual(['file_t3'])
    })

    test('streams with HTTP Range 206 Partial Content and serves cover art', async () => {
        const rangeRes = await api.app.request(`http://localhost/stream.view?${authParams({ id: 'file_t1' })}`, {
            headers: { Range: 'bytes=0-3' },
        })
        expect(rangeRes.status).toBe(206)
        expect(rangeRes.headers.get('accept-ranges')).toBe('bytes')
        expect(rangeRes.headers.get('content-range')).toBe('bytes 0-3/16')
        expect(await rangeRes.text()).toBe('0123')

        const artRes = await api.app.request(`http://localhost/getCoverArt.view?${authParams({ id: 'file_t1' })}`)
        expect(artRes.status).toBe(200)
        expect(artRes.headers.get('content-type')).toContain('image/jpeg')
    })

    test('syncs playlists, star ratings, and starred tracks with WolfDrive tables', async () => {
        const created = await callJson('createPlaylist.view', { name: 'iPhone Mix', songId: ['file_t1', 'file_t3'] })
        const playlistId = created.playlist.id as string
        expect(created.playlist.entry.map((e: any) => e.id)).toEqual(['file_t1', 'file_t3'])

        // Add one duplicate + one new track, remove index 0
        const updated = await callJson('updatePlaylist.view', {
            playlistId,
            songIdToAdd: ['file_t3', 'file_t2'],
            songIndexToRemove: '0',
        })
        expect(updated.status).toBe('ok')

        const fetched = await callJson('getPlaylist.view', { id: playlistId })
        expect(fetched.playlist.entry.map((e: any) => e.id)).toEqual(['file_t3', 'file_t2'])

        // setRating & star
        expect((await callJson('setRating.view', { id: 'file_t3', rating: '5' })).status).toBe('ok')
        expect((await callJson('star.view', { id: 'file_t3' })).status).toBe('ok')

        const song = await callJson('getSong.view', { id: 'file_t3' })
        expect(song.song.userRating).toBe(5)
        expect(song.song.starred).toBeTruthy()

        const starred = await callJson('getStarred2.view')
        expect(starred.starred2.song.map((s: any) => s.id)).toEqual(['file_t3'])

        expect((await callJson('deletePlaylist.view', { id: playlistId })).status).toBe('ok')
    })

    test('records scrobbles, updates playCount/played, and drives frequent/recent album lists', async () => {
        // Now-playing ping (submission=false) must NOT increment playCount
        expect((await callJson('scrobble.view', { id: 'file_t1', submission: 'false' })).status).toBe('ok')
        const before = await callJson('getSong.view', { id: 'file_t1' })
        expect(before.song.playCount).toBe(0)

        // Two completed plays on Soundtrack (t1 + t2) at earlier timestamps, one play on Solo (t3) more recently
        const tOlder = Date.parse('2026-11-29T10:00:00.000Z')
        const tMid = Date.parse('2026-11-29T11:00:00.000Z')
        const tNewest = Date.parse('2026-11-30T09:00:00.000Z')
        expect((await callJson('scrobble.view', { id: 'file_t1', time: String(tOlder) })).status).toBe('ok')
        expect((await callJson('scrobble.view', { id: 'file_t2', time: String(tMid) })).status).toBe('ok')
        expect((await callJson('scrobble.view', { id: 'file_t3', time: String(tNewest) })).status).toBe('ok')

        const songAfter = await callJson('getSong.view', { id: 'file_t1' })
        expect(songAfter.song.playCount).toBe(1)
        expect(songAfter.song.played).toBe('2026-11-29T10:00:00.000Z')

        // Frequent: Soundtrack (2 plays) comes before Solo (1 play)
        const frequent = await callJson('getAlbumList2.view', { type: 'frequent' })
        expect(frequent.albumList2.album.map((a: any) => a.name)).toEqual(['Soundtrack', 'Solo'])
        expect(frequent.albumList2.album[0].playCount).toBe(2)

        // Recent: Solo (played 2026-11-30) comes before Soundtrack (played 2026-11-29)
        const recent = await callJson('getAlbumList2.view', { type: 'recent' })
        expect(recent.albumList2.album.map((a: any) => a.name)).toEqual(['Solo', 'Soundtrack'])
        expect(recent.albumList2.album[0].played).toBe('2026-11-30T09:00:00.000Z')

        // Listening history rows persisted with client source
        const historyRows = sqlite.query('SELECT file_id, source FROM play_history ORDER BY played_at ASC').all()
        expect(historyRows).toEqual([
            { file_id: 'file_t1', source: 'Amperfy' },
            { file_id: 'file_t2', source: 'Amperfy' },
            { file_id: 'file_t3', source: 'Amperfy' },
        ])
    })

    test('isolates family accounts for playlists, ratings, stars, play counts, and supports public playlists', async () => {
        const sarahCreated = await createSubsonicAccount(testDb as any, {
            username: 'sarah',
            password: 'sarah-pass-99',
            enabled: true,
            isAdmin: false,
            linkToDefaultUser: false,
        })
        expect(sarahCreated.account).toBeDefined()
        const sarahAcc = sarahCreated.account!

        // Sarah sees the shared library, but starts with 0 play counts, 0 ratings, 0 starred
        const sarahSong = await callJsonAs('sarah', 'sarah-pass-99', 'getSong.view', { id: 'file_t3' })
        expect(sarahSong.song.playCount).toBe(0)
        expect(sarahSong.song.userRating).toBeUndefined()
        expect(sarahSong.song.starred).toBeUndefined()

        // Sarah rates & scrobbles file_t2 independently from Doug
        expect((await callJsonAs('sarah', 'sarah-pass-99', 'setRating.view', { id: 'file_t2', rating: '4' })).status).toBe('ok')
        expect((await callJsonAs('sarah', 'sarah-pass-99', 'scrobble.view', { id: 'file_t2' })).status).toBe('ok')
        const sarahT2 = await callJsonAs('sarah', 'sarah-pass-99', 'getSong.view', { id: 'file_t2' })
        expect(sarahT2.song.userRating).toBe(4)
        expect(sarahT2.song.playCount).toBe(1)

        // Doug's rating on file_t2 is still unset and his playCount on file_t2 is still 1 (not 2)
        const dougT2 = await callJson('getSong.view', { id: 'file_t2' })
        expect(dougT2.song.userRating).toBeUndefined()
        expect(dougT2.song.playCount).toBe(1)

        // Doug creates one private and one public playlist
        const dougPrivate = await callJson('createPlaylist.view', { name: 'Doug Private', songId: ['file_t1'] })
        const dougPublic = await callJson('createPlaylist.view', { name: 'Family Road Trip', public: 'true', songId: ['file_t1', 'file_t2'] })
        const sarahOwn = await callJsonAs('sarah', 'sarah-pass-99', 'createPlaylist.view', { name: 'Sarah Chill', songId: ['file_t3'] })

        // Sarah sees her own playlist + Doug's public playlist, NOT Doug's private playlist
        const sarahLists = await callJsonAs('sarah', 'sarah-pass-99', 'getPlaylists.view')
        expect(sarahLists.playlists.playlist.map((p: any) => p.name).sort()).toEqual(['Family Road Trip', 'Sarah Chill'])
        const sharedSummary = sarahLists.playlists.playlist.find((p: any) => p.name === 'Family Road Trip')
        expect(sharedSummary.owner).toBe(USER)
        expect(sharedSummary.public).toBe(true)

        // Sarah can read Doug's public playlist, cannot read his private playlist, and cannot modify/delete his public playlist
        const sharedDetail = await callJsonAs('sarah', 'sarah-pass-99', 'getPlaylist.view', { id: dougPublic.playlist.id })
        expect(sharedDetail.playlist.entry.map((e: any) => e.id)).toEqual(['file_t1', 'file_t2'])
        const forbiddenPrivate = await callJsonAs('sarah', 'sarah-pass-99', 'getPlaylist.view', { id: dougPrivate.playlist.id })
        expect(forbiddenPrivate.status).toBe('failed')
        expect(forbiddenPrivate.error.code).toBe(70)

        const forbiddenEdit = await callJsonAs('sarah', 'sarah-pass-99', 'updatePlaylist.view', {
            playlistId: dougPublic.playlist.id,
            name: 'Hacked',
        })
        expect(forbiddenEdit.status).toBe('failed')
        expect(forbiddenEdit.error.code).toBe(50)

        const forbiddenDelete = await callJsonAs('sarah', 'sarah-pass-99', 'deletePlaylist.view', { id: dougPublic.playlist.id })
        expect(forbiddenDelete.status).toBe('failed')
        expect(forbiddenDelete.error.code).toBe(50)

        // Non-admin cannot trigger startScan; admin can
        const sarahScan = await callJsonAs('sarah', 'sarah-pass-99', 'startScan.view')
        expect(sarahScan.status).toBe('failed')
        expect(sarahScan.error.code).toBe(50)
        const dougScan = await callJson('startScan.view')
        expect(dougScan.status).toBe('ok')

        // Deleting Sarah's account cleans up her playlist & user row without affecting Doug
        expect((await deleteSubsonicAccount(testDb as any, sarahAcc.id)).ok).toBe(true)
        const sarahAfterDelete = await callJsonAs('sarah', 'sarah-pass-99', 'ping.view')
        expect(sarahAfterDelete.status).toBe('failed')
        expect(sarahAfterDelete.error.code).toBe(40)
        expect((await callJson('getPlaylist.view', { id: sarahOwn.playlist.id })).status).toBe('failed')
    })

    test('supports getSimilarSongs, getSimilarSongs2, and getTopSongs', async () => {
        // Seed by song (file_t1 by Artist A on Soundtrack): excludes file_t1 itself, returns Artist A & co-artist songs
        const simSong = await callJson('getSimilarSongs2.view', { id: 'file_t1', count: '10' })
        expect(simSong.status).toBe('ok')
        const simIds = simSong.similarSongs2.song.map((s: any) => s.id)
        expect(simIds).not.toContain('file_t1')
        expect(simIds).toContain('file_t3') // same artist (Artist A)
        expect(simIds).toContain('file_t2') // co-occurring artist on Soundtrack

        // Seed by artist ID via getSimilarSongs (v1 wrapper)
        const artistsRes = await callJson('getArtists.view')
        const artistA = artistsRes.artists.index.flatMap((i: any) => i.artist).find((a: any) => a.name === 'Artist A')
        const simArtist = await callJson('getSimilarSongs.view', { id: artistA.id, count: '2' })
        expect(simArtist.status).toBe('ok')
        expect(simArtist.similarSongs.song.length).toBe(2)

        // Unknown ID returns error 70
        const missingSim = await callJson('getSimilarSongs2.view', { id: 'file_does_not_exist' })
        expect(missingSim.status).toBe('failed')
        expect(missingSim.error.code).toBe(70)

        // getTopSongs ranks Artist A's 5-star/starred song (file_t3) ahead of unrated file_t1
        const top = await callJson('getTopSongs.view', { artist: 'Artist A', count: '10' })
        expect(top.status).toBe('ok')
        expect(top.topSongs.song.map((s: any) => s.id)).toEqual(['file_t3', 'file_t1'])

        // Populate audio_profiles with embeddings, genres, and ReplayGain
        const { encodeEmbedding } = await import('./musicEnricher')
        const vecA = encodeEmbedding([1, 0, 0, 0])
        const vecB = encodeEmbedding([0.99, 0.1, 0, 0]) // very close to file_t1
        const vecC = encodeEmbedding([0, 0, 1, 0]) // orthogonal to file_t1
        sqlite.query(`
            INSERT INTO audio_profiles (file_id, genres, replay_gain_track_db, replay_gain_album_db, replay_gain_track_peak, replay_gain_album_peak, embedding, embedding_dim)
            VALUES (?, ?, ?, ?, ?, ?, ?, 4)
        `).run('file_t1', '["Post-Punk"]', -6.5, -5.0, 0.98, 0.99, vecA)
        sqlite.query(`
            INSERT INTO audio_profiles (file_id, genres, replay_gain_track_db, replay_gain_album_db, replay_gain_track_peak, replay_gain_album_peak, embedding, embedding_dim)
            VALUES (?, ?, ?, ?, ?, ?, ?, 4)
        `).run('file_t2', '["Post-Punk", "New Wave"]', -4.2, -5.0, 0.91, 0.99, vecB)
        sqlite.query(`
            INSERT INTO audio_profiles (file_id, genres, replay_gain_track_db, replay_gain_album_db, embedding, embedding_dim)
            VALUES (?, ?, ?, ?, ?, 4)
        `).run('file_t3', '["Jazz"]', -2.0, -2.0, vecC)

        // Semantic embedding similarity puts file_t2 (Artist B, cosine ~0.99) ahead of file_t3 (same artist Artist A, cosine 0)
        const semanticSim = await callJson('getSimilarSongs2.view', { id: 'file_t1', count: '10' })
        expect(semanticSim.similarSongs2.song[0]?.id).toBe('file_t2')
        expect(semanticSim.similarSongs2.song[0]?.genre).toBe('Post-Punk')
        expect(semanticSim.similarSongs2.song[0]?.replayGain?.trackGain).toBe(-4.2)
        expect(semanticSim.similarSongs2.song[0]?.replayGain?.albumPeak).toBe(0.99)

        // Verify XML format emits <replayGain .../> child element as expected by Amperfy
        const xmlRes = await api.app.request(
            `http://localhost/getSong.view?${authParams({ id: 'file_t1', f: 'xml' })}`,
        )
        const xmlText = await xmlRes.text()
        expect(xmlText).toContain('<replayGain trackGain="-6.5" albumGain="-5" trackPeak="0.98" albumPeak="0.99"/>')

        // getGenres & getSongsByGenre work off audio_profiles.genres
        const genresRes = await callJson('getGenres.view')
        expect(genresRes.genres.genre.map((g: any) => g.value)).toContain('Post-Punk')
        const byGenre = await callJson('getSongsByGenre.view', { genre: 'Jazz' })
        expect(byGenre.songsByGenre.song.map((s: any) => s.id)).toEqual(['file_t3'])

        // Phase 3 & 4: acoustic mismatch penalty + MusicBrainz artist_relations boost
        sqlite.query(`
            UPDATE audio_profiles SET mb_artist_id = ?, bpm = ?, energy = ?, brightness = ?, danceability = ?
            WHERE file_id = ?
        `).run('mb-a', 128, 0.85, 0.75, 0.8, 'file_t1')
        sqlite.query(`
            UPDATE audio_profiles SET mb_artist_id = ?, bpm = ?, energy = ?, brightness = ?, danceability = ?
            WHERE file_id = ?
        `).run('mb-b', 126, 0.82, 0.72, 0.78, 'file_t2')
        sqlite.query(`
            UPDATE audio_profiles SET mb_artist_id = ?, bpm = ?, energy = ?, brightness = ?, danceability = ?
            WHERE file_id = ?
        `).run('mb-c', 65, 0.15, 0.2, 0.1, 'file_t3')
        sqlite.query(`
            INSERT INTO artist_relations (id, source_mbid, target_mbid, target_name, relation_type, weight)
            VALUES ('rel_ab', 'mb-a', 'mb-b', 'Artist B', 'member of band', 1.0)
        `).run()

        const djSim = await callJson('getSimilarSongs2.view', { id: 'file_t1', count: '10' })
        expect(djSim.similarSongs2.song[0]?.id).toBe('file_t2')

        // Phase 7.1: When seeded with an instrumental track, findSimilarTracks (and Instant Playlist)
        // strictly returns only instrumental tracks — excluding vocal tracks even if they have higher similarity.
        sqlite.query('UPDATE audio_profiles SET vocal_score = 0.05, is_instrumental = 1 WHERE file_id = ?').run('file_t1')
        sqlite.query('UPDATE audio_profiles SET vocal_score = 0.95, is_instrumental = 0 WHERE file_id = ?').run('file_t2')
        sqlite.query('UPDATE audio_profiles SET vocal_score = 0.08, is_instrumental = 1 WHERE file_id = ?').run('file_t3')

        const instSim = await api.findSimilarTracks('usr_default', 'file_t1', 10)
        expect(instSim?.map((t) => t.row.id)).toEqual(['file_t3'])
    })

    test('exposes synced and plain lyrics via getLyricsBySongId and getLyrics (JSON and XML)', async () => {
        const ext = await callJson('getOpenSubsonicExtensions.view')
        expect(ext.openSubsonicExtensions.map((e: any) => e.name)).toContain('songLyrics')

        // Synced lyrics via getLyricsBySongId (JSON)
        const synced = await callJson('getLyricsBySongId.view', { id: 'file_t1' })
        expect(synced.lyricsList.structuredLyrics).toHaveLength(1)
        expect(synced.lyricsList.structuredLyrics[0]).toMatchObject({
            displayArtist: 'Artist A',
            displayTitle: 'Intro',
            lang: 'und',
            synced: true,
            line: [
                { start: 5500, value: 'Welcome to the intro' },
                { start: 12000, value: 'Second line' },
            ],
        })

        // Synced lyrics XML uses element text content rather than value="..." attribute
        const syncedXmlRes = await api.app.request(
            `http://localhost/getLyricsBySongId.view?${authParams({ id: 'file_t1', f: 'xml' })}`,
        )
        const syncedXml = await syncedXmlRes.text()
        expect(syncedXml).toContain('<line start="5500">Welcome to the intro</line>')
        expect(syncedXml).toContain('<line start="12000">Second line</line>')

        // Plain-only lyrics via getLyricsBySongId
        const plain = await callJson('getLyricsBySongId.view', { id: 'file_t2' })
        expect(plain.lyricsList.structuredLyrics[0]).toMatchObject({
            synced: false,
            line: [
                { value: 'Plain line one' },
                { value: 'Plain line two' },
            ],
        })

        // Not-found track returns empty structuredLyrics array
        const missing = await callJson('getLyricsBySongId.view', { id: 'file_t3' })
        expect(missing.lyricsList.structuredLyrics).toEqual([])

        // Legacy getLyrics endpoint (JSON + XML)
        const legacy = await callJson('getLyrics.view', { artist: 'Artist A', title: 'Intro' })
        expect(legacy.lyrics).toEqual({
            artist: 'Artist A',
            title: 'Intro',
            value: 'Welcome to the intro\nSecond line',
        })

        const legacyXmlRes = await api.app.request(
            `http://localhost/getLyrics.view?${authParams({ artist: 'Artist A', title: 'Intro', f: 'xml' })}`,
        )
        const legacyXml = await legacyXmlRes.text()
        expect(legacyXml).toContain('<lyrics artist="Artist A" title="Intro">Welcome to the intro\nSecond line</lyrics>')
    })

    test('separates holiday and non-holiday tracks in findSimilarTracks and auto-tags Christmas tracks', async () => {
        const { autoTagHolidayTracks, isHolidayTrack } = await import('./holidayMusic')

        // Unknown Album with leaked "Christmas" genre should not be treated as holiday unless title/tag matches
        expect(isHolidayTrack({
            title: 'Colors of the Wind',
            filename: 'Colors of the Wind.mp3',
            album: 'Unknown Album',
            relativePath: 'Unknown Artist/Unknown Album/Colors of the Wind.mp3',
            genres: ['Pop', 'Christmas', 'Country'],
        })).toBe(false)
        expect(isHolidayTrack({
            title: 'Silent Night',
            filename: 'Silent Night.mp3',
            album: 'Unknown Album',
            relativePath: 'Unknown Artist/Unknown Album/Silent Night.mp3',
            genres: [],
        })).toBe(true)

        // Add two Christmas tracks and one Unknown Album non-Christmas track with leaked genre
        sqlite.query(`
            INSERT INTO media_files (id, directory_id, user_id, path, relative_path, filename, extension, mime_type, media_category, audio_title, audio_artist, audio_album, audio_track_number, audio_year, audio_duration_sec, size_bytes, mtime_ms)
            VALUES
              ('file_xmas1', 'dir_1', 'usr_default', '/tmp/xmas1.mp3', 'Holiday/Winter/01 Silent Night.mp3', '01 Silent Night.mp3', 'mp3', 'audio/mpeg', 'audio', 'Silent Night', 'Choir A', 'Christmas Peace', 1, 2005, 190, 4096, 1700000000000),
              ('file_xmas2', 'dir_1', 'usr_default', '/tmp/xmas2.mp3', 'Holiday/Winter/02 Jingle Bells.mp3', '02 Jingle Bells.mp3', 'mp3', 'audio/mpeg', 'audio', 'Jingle Bells', 'Choir B', 'A Fresh Aire Christmas', 2, 2006, 170, 4096, 1700000000000),
              ('file_unk',   'dir_1', 'usr_default', '/tmp/unk.mp3',   'Unknown Artist/Unknown Album/Country Road.mp3', 'Country Road.mp3', 'mp3', 'audio/mpeg', 'audio', 'Country Road', 'Unknown Artist', 'Unknown Album', 1, 1995, 200, 4096, 1700000000000)
        `).run()
        sqlite.query(`
            INSERT INTO audio_profiles (file_id, genres) VALUES
              ('file_xmas1', '["Christmas", "Choral"]'),
              ('file_xmas2', '["Holiday", "Classical"]'),
              ('file_unk',   '["Other", "Christmas", "Country"]')
        `).run()

        // Holiday seed -> only holiday candidates
        const holidaySim = await api.findSimilarTracks('usr_default', 'file_xmas1', 10)
        expect(holidaySim?.map((t) => t.row.id)).toEqual(['file_xmas2'])

        // Non-holiday seed (file_t2, vocal) -> excludes holiday tracks while keeping non-holiday Unknown Album track
        const regularSim = await api.findSimilarTracks('usr_default', 'file_t2', 10)
        const regularIds = regularSim?.map((t) => t.row.id) ?? []
        expect(regularIds).not.toContain('file_xmas1')
        expect(regularIds).not.toContain('file_xmas2')
        expect(regularIds).toContain('file_unk')

        // Auto-tag creates "Christmas" tag and tags only the 2 holiday tracks idempotently
        const firstRun = await autoTagHolidayTracks(testDb as any, 'usr_default')
        expect(firstRun.tagName).toBe('Christmas')
        expect(firstRun.detectedCount).toBe(2)
        expect(firstRun.newlyTaggedCount).toBe(2)

        const secondRun = await autoTagHolidayTracks(testDb as any, 'usr_default')
        expect(secondRun.detectedCount).toBe(2)
        expect(secondRun.newlyTaggedCount).toBe(0)
        expect(secondRun.alreadyTaggedCount).toBe(2)
    })
})
