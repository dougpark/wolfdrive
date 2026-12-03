import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'
import {
    computeAlbumReplayGain,
    computeTrackReplayGain,
    createReplayGainAnalyzer,
    parseEbur128Summary,
} from './replayGainAnalyzer'

describe('replayGainAnalyzer', () => {
    it('parses standard ffmpeg ebur128 summary output including positive true peak', () => {
        const stderr = `
[Parsed_ebur128_0 @ 0x7bf38387da00] Summary:

  Integrated loudness:
    I:         -22.0 LUFS
    Threshold: -33.0 LUFS

  Loudness range:
    LRA:        17.1 LU
    Threshold: -42.9 LUFS
    LRA low:   -36.8 LUFS
    LRA high:  -19.7 LUFS

  True peak:
    Peak:        1.1 dBFS
`
        const parsed = parseEbur128Summary(stderr)
        expect(parsed.integratedLufs).toBe(-22.0)
        expect(parsed.truePeakDbfs).toBe(1.1)

        const rg = computeTrackReplayGain(parsed)
        expect(rg.trackGainDb).toBe(4.0) // -18.0 - (-22.0)
        expect(rg.trackPeak).toBeCloseTo(1.135011, 5)
    })

    it('handles quiet/silent tracks and clamps extreme gains safely', () => {
        const silentStderr = `
Summary:
  Integrated loudness:
    I:         -70.0 LUFS
  True peak:
    Peak:      -inf dBFS
`
        const silent = computeTrackReplayGain(parseEbur128Summary(silentStderr))
        expect(silent.trackGainDb).toBe(0)
        expect(silent.trackPeak).toBe(0)

        const loud = computeTrackReplayGain({ integratedLufs: -9.5, truePeakDbfs: -0.2 })
        expect(loud.trackGainDb).toBe(-8.5)
        expect(loud.trackPeak).toBeCloseTo(0.977237, 5)
    })

    it('computes duration-weighted album ReplayGain and max album peak', () => {
        const album = computeAlbumReplayGain([
            { trackGainDb: -8.0, trackPeak: 0.98, durationSec: 200 }, // -10 LUFS
            { trackGainDb: -2.0, trackPeak: 0.82, durationSec: 200 }, // -16 LUFS
        ])
        expect(album).not.toBeNull()
        // Power average of -10 LUFS and -16 LUFS = 10*log10((0.1 + 0.025119)/2) = -12.037 LUFS => gain = -5.96 dB
        expect(album!.albumGainDb).toBeCloseTo(-5.96, 2)
        expect(album!.albumPeak).toBe(0.98)
    })

    it('analyzes tracks, persists track + album ReplayGain, and skips existing unless forced', async () => {
        const sqlite = new Database(':memory:')
        const db = drizzle(sqlite, { schema })
        migrate(db, { migrationsFolder: './drizzle' })

        sqlite.query(`INSERT INTO users (id, email, name) VALUES ('usr_default', 'test@local', 'Test')`).run()
        sqlite.query(`INSERT INTO media_directories (id, user_id, path, label) VALUES ('dir_1', 'usr_default', '/music', 'Music')`).run()
        sqlite.query(`
            INSERT INTO media_files (
                id, user_id, directory_id, path, relative_path, filename, extension,
                mime_type, media_category, size_bytes, mtime_ms,
                audio_title, audio_artist, audio_album_artist, audio_album, audio_duration_sec
            ) VALUES
            ('f1', 'usr_default', 'dir_1', '/music/a/1.mp3', 'a/1.mp3', '1.mp3', 'mp3', 'audio/mpeg', 'audio', 1000, 1, 'Track 1', 'Band', 'Band', 'Album One', 200),
            ('f2', 'usr_default', 'dir_1', '/music/a/2.mp3', 'a/2.mp3', '2.mp3', 'mp3', 'audio/mpeg', 'audio', 1000, 1, 'Track 2', 'Band', 'Band', 'Album One', 200)
        `).run()

        // Seed f1 with an existing ReplayGain value to verify non-force skips it
        sqlite.query(`
            INSERT INTO audio_profiles (file_id, replay_gain_track_db, replay_gain_track_peak)
            VALUES ('f1', -6.0, 0.95)
        `).run()

        const measuredPaths: string[] = []
        const analyzer = createReplayGainAnalyzer(db as any, {
            userId: 'usr_default',
            concurrency: 2,
            measureFn: async (filePath) => {
                measuredPaths.push(filePath)
                if (filePath.endsWith('1.mp3')) return { integratedLufs: -10.0, truePeakDbfs: -0.1 }
                return { integratedLufs: -14.0, truePeakDbfs: -0.5 }
            },
        })

        // First run (force: false): should only measure f2, then compute album gain across f1 + f2
        const start1 = analyzer.start({ force: false })
        expect(start1.started).toBe(true)
        while (analyzer.getStatus().running) {
            await Bun.sleep(10)
        }

        expect(measuredPaths).toEqual(['/music/a/2.mp3'])
        expect(analyzer.getStatus().phase).toBe('completed')
        expect(analyzer.getStatus().albumsUpdated).toBe(1)
        expect(await analyzer.getAnalyzedCount()).toBe(2)

        const rows1 = sqlite.query(`
            SELECT file_id, replay_gain_track_db, replay_gain_album_db, replay_gain_track_peak, replay_gain_album_peak
            FROM audio_profiles ORDER BY file_id
        `).all() as Array<Record<string, number | string | null>>
        expect(rows1[0]?.replay_gain_track_db).toBe(-6.0)
        expect(rows1[1]?.replay_gain_track_db).toBe(-4.0)
        expect(rows1[0]?.replay_gain_album_db).toBe(rows1[1]?.replay_gain_album_db)
        expect(rows1[0]?.replay_gain_album_peak).toBe(0.95)
        expect(rows1[1]?.replay_gain_album_peak).toBe(0.95)

        // Second run (force: true): should re-measure both tracks
        measuredPaths.length = 0
        analyzer.start({ force: true })
        while (analyzer.getStatus().running) {
            await Bun.sleep(10)
        }
        expect(measuredPaths.sort()).toEqual(['/music/a/1.mp3', '/music/a/2.mp3'])
        const f1After = sqlite.query(`SELECT replay_gain_track_db FROM audio_profiles WHERE file_id = 'f1'`).get() as { replay_gain_track_db: number }
        expect(f1After.replay_gain_track_db).toBe(-8.0)

        sqlite.close()
    })
})
