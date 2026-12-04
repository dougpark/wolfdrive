import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { createVocalAnalyzer, translatePathForSidecar } from './vocalAnalyzer'

describe('vocalAnalyzer', () => {
    test('translatePathForSidecar maps host media prefix to container prefix cleanly', () => {
        expect(
            translatePathForSidecar('/mnt/world/Production/Music/track.mp3', '/mnt/world/Production', '/media'),
        ).toBe('/media/Music/track.mp3')

        // Already container path — untouched
        expect(
            translatePathForSidecar('/media/Music/track.mp3', '/mnt/world/Production', '/media'),
        ).toBe('/media/Music/track.mp3')

        // Similar prefix without directory boundary — untouched
        expect(
            translatePathForSidecar('/mnt/world/Production2/track.mp3', '/mnt/world/Production', '/media'),
        ).toBe('/mnt/world/Production2/track.mp3')
    })

    test('classifies tracks via sidecar, skips already analyzed unless forced, and reports stats', async () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-vocal-test-'))
        const sqlite = new Database(join(tempDir, 'test.db'))

        try {
            const db = drizzle(sqlite, { schema })
            migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

            sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
            sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_m', 'usr_default', '/media/Music', 'Music', 1)").run()

            const ins = sqlite.query(`
                INSERT INTO media_files (id, directory_id, user_id, path, relative_path, filename, extension, mime_type, media_category, audio_title, audio_duration_sec, size_bytes, mtime_ms)
                VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', ?, 200, 1000, 1000)
            `)
            ins.run('f_vocal', '/media/Music/vocal.mp3', 'vocal.mp3', 'vocal.mp3', 'Vocal Song')
            ins.run('f_inst', '/media/Music/inst.mp3', 'inst.mp3', 'inst.mp3', 'Piano Piece')

            const analyzedPaths: string[] = []
            const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
                const urlStr = String(url)
                if (urlStr.endsWith('/health')) {
                    return new Response(JSON.stringify({
                        ok: true,
                        model: 'voice_instrumental-discogs-effnet-1',
                        modelsLoaded: true,
                        threshold: 0.5,
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
                }
                if (urlStr.endsWith('/analyze')) {
                    const body = JSON.parse(String(init?.body ?? '{}')) as { path: string }
                    analyzedPaths.push(body.path)
                    const isInst = body.path.includes('inst.mp3')
                    return new Response(JSON.stringify({
                        vocalScore: isInst ? 0.08 : 0.93,
                        isInstrumental: isInst,
                        windows: isInst ? [0.05, 0.08, 0.04] : [0.81, 0.93, 0.89],
                        model: 'voice_instrumental-discogs-effnet-1',
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
                }
                return new Response('Not Found', { status: 404 })
            }) as typeof fetch

            const analyzer = createVocalAnalyzer(db, {
                userId: 'usr_default',
                baseUrl: 'http://vocal-analyzer:8090',
                fetchFn: mockFetch,
                hostMediaPath: '',
                containerMediaPath: '/media',
            })

            const health = await analyzer.checkHealth()
            expect(health.online).toBe(true)
            expect(health.model).toBe('voice_instrumental-discogs-effnet-1')

            const started = analyzer.start({ force: false })
            expect(started.started).toBe(true)

            // Wait for background job to finish
            for (let i = 0; i < 50 && analyzer.getStatus().running; i++) {
                await Bun.sleep(10)
            }

            const finalStatus = analyzer.getStatus()
            expect(finalStatus.phase).toBe('completed')
            expect(finalStatus.processedTracks).toBe(2)
            expect(finalStatus.vocalCount).toBe(1)
            expect(finalStatus.instrumentalCount).toBe(1)
            expect(finalStatus.failedTracks).toBe(0)
            expect(analyzedPaths.sort()).toEqual(['/media/Music/inst.mp3', '/media/Music/vocal.mp3'])

            const stats = await analyzer.getStats()
            expect(stats).toEqual({
                tracksWithVocalAnalysis: 2,
                vocalTracks: 1,
                instrumentalTracks: 1,
            })

            // Second non-forced run should skip all already-analyzed tracks
            analyzedPaths.length = 0
            analyzer.start({ force: false })
            for (let i = 0; i < 50 && analyzer.getStatus().running; i++) {
                await Bun.sleep(10)
            }
            expect(analyzer.getStatus().totalTracks).toBe(0)
            expect(analyzedPaths.length).toBe(0)
        } finally {
            sqlite.close()
            rmSync(tempDir, { recursive: true, force: true })
        }
    })
})
