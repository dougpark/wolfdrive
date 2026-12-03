import { and, asc, eq, sql } from 'drizzle-orm'
import { audioProfiles, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { parsePathAudioFallback } from './audioMetadata'

type DbClient = typeof defaultDb

/** ReplayGain 2.0 / EBU R128 reference loudness target in LUFS. */
export const REPLAYGAIN_REFERENCE_LUFS = -18.0
const MIN_GAIN_DB = -24.0
const MAX_GAIN_DB = 24.0
const SILENCE_LUFS_THRESHOLD = -70.0

export interface Ebur128Measurement {
    integratedLufs: number
    truePeakDbfs: number | null
}

export interface TrackReplayGain {
    trackGainDb: number
    trackPeak: number | null
}

export interface AlbumReplayGain {
    albumGainDb: number
    albumPeak: number | null
}

export interface ReplayGainJobStatus {
    running: boolean
    phase: 'idle' | 'analyzing' | 'computing_albums' | 'completed' | 'cancelled' | 'error'
    totalTracks: number
    processedTracks: number
    failedTracks: number
    albumsUpdated: number
    currentTrack: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

function round2(value: number): number {
    return Math.round(value * 100) / 100
}

function round6(value: number): number {
    return Math.round(value * 1_000_000) / 1_000_000
}

function clampGainDb(gainDb: number): number {
    if (!Number.isFinite(gainDb)) return 0
    return Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, gainDb))
}

/**
 * Parse integrated loudness (LUFS) and true peak (dBFS) from `ffmpeg -af ebur128=peak=true` stderr output.
 */
export function parseEbur128Summary(stderr: string): Ebur128Measurement {
    const summaryIdx = stderr.lastIndexOf('Summary:')
    const section = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr

    const integratedMatch = section.match(/Integrated loudness:\s*[\r\n]+\s*I:\s*(-?\d+(?:\.\d+)?|-inf)\s*LUFS/i)
    if (!integratedMatch) {
        throw new Error('Could not parse EBU R128 integrated loudness from ffmpeg output')
    }

    const rawI = integratedMatch[1]!.toLowerCase()
    const integratedLufs = rawI === '-inf' ? -Infinity : Number(rawI)
    if (Number.isNaN(integratedLufs)) {
        throw new Error(`Invalid integrated loudness value: ${integratedMatch[1]}`)
    }

    const peakMatch = section.match(/True peak:\s*[\r\n]+\s*Peak:\s*(-?\d+(?:\.\d+)?|-inf)\s*dBFS/i)
    let truePeakDbfs: number | null = null
    if (peakMatch) {
        const rawPeak = peakMatch[1]!.toLowerCase()
        if (rawPeak !== '-inf') {
            const parsedPeak = Number(rawPeak)
            if (Number.isFinite(parsedPeak)) {
                truePeakDbfs = parsedPeak
            }
        } else {
            truePeakDbfs = -Infinity
        }
    }

    return { integratedLufs, truePeakDbfs }
}

/**
 * Convert EBU R128 integrated loudness and true peak dBFS into ReplayGain 2.0 values.
 */
export function computeTrackReplayGain(measurement: Ebur128Measurement): TrackReplayGain {
    const trackGainDb = !Number.isFinite(measurement.integratedLufs) || measurement.integratedLufs <= SILENCE_LUFS_THRESHOLD
        ? 0
        : round2(clampGainDb(REPLAYGAIN_REFERENCE_LUFS - measurement.integratedLufs))

    let trackPeak: number | null = null
    if (measurement.truePeakDbfs !== null) {
        if (measurement.truePeakDbfs === -Infinity) {
            trackPeak = 0
        } else if (Number.isFinite(measurement.truePeakDbfs)) {
            trackPeak = round6(Math.max(0, Math.pow(10, measurement.truePeakDbfs / 20)))
        }
    }

    return { trackGainDb, trackPeak }
}

/**
 * Compute album-level ReplayGain from per-track ReplayGain values via duration-weighted
 * power-domain averaging of loudness and maximum linear peak across the album.
 */
export function computeAlbumReplayGain(
    tracks: Array<{ trackGainDb: number; trackPeak: number | null; durationSec?: number | null }>,
): AlbumReplayGain | null {
    if (tracks.length === 0) return null

    let weightedPowerSum = 0
    let totalWeight = 0
    let maxPeak: number | null = null

    for (const track of tracks) {
        if (track.trackPeak !== null && Number.isFinite(track.trackPeak)) {
            maxPeak = maxPeak === null ? track.trackPeak : Math.max(maxPeak, track.trackPeak)
        }
        if (!Number.isFinite(track.trackGainDb)) continue

        const integratedLufs = REPLAYGAIN_REFERENCE_LUFS - track.trackGainDb
        const weight = track.durationSec && Number.isFinite(track.durationSec) && track.durationSec > 0
            ? track.durationSec
            : 180
        weightedPowerSum += weight * Math.pow(10, integratedLufs / 10)
        totalWeight += weight
    }

    if (totalWeight <= 0 || weightedPowerSum <= 0) {
        return {
            albumGainDb: 0,
            albumPeak: maxPeak !== null ? round6(maxPeak) : null,
        }
    }

    const albumLufs = 10 * Math.log10(weightedPowerSum / totalWeight)
    const albumGainDb = round2(clampGainDb(REPLAYGAIN_REFERENCE_LUFS - albumLufs))
    return {
        albumGainDb,
        albumPeak: maxPeak !== null ? round6(maxPeak) : null,
    }
}

/**
 * Measure full-track EBU R128 loudness and true peak using ffmpeg.
 */
export async function measureTrackLoudnessWithFfmpeg(
    filePath: string,
    signal?: AbortSignal,
): Promise<Ebur128Measurement> {
    const args = [
        'ffmpeg',
        '-nostdin',
        '-hide_banner',
        '-vn',
        '-sn',
        '-dn',
        '-i', filePath,
        '-af', 'ebur128=peak=true:framelog=quiet',
        '-f', 'null',
        '-',
    ]

    const proc = Bun.spawn(args, {
        stdout: 'ignore',
        stderr: 'pipe',
    })

    const onAbort = () => {
        try { proc.kill() } catch { /* ignore */ }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
        const [stderrText, exitCode] = await Promise.all([
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        if (signal?.aborted) throw new Error('Cancelled')
        if (exitCode !== 0) {
            throw new Error(stderrText.trim().split('\n').slice(-3).join(' ') || `ffmpeg exited with code ${exitCode}`)
        }
        return parseEbur128Summary(stderrText)
    } finally {
        signal?.removeEventListener('abort', onAbort)
    }
}

export function createReplayGainAnalyzer(
    db: DbClient,
    options: {
        userId?: string
        concurrency?: number
        measureFn?: (filePath: string, signal?: AbortSignal) => Promise<Ebur128Measurement>
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8))
    const measureFn = options.measureFn ?? measureTrackLoudnessWithFfmpeg
    let abortController: AbortController | null = null

    const status: ReplayGainJobStatus = {
        running: false,
        phase: 'idle',
        totalTracks: 0,
        processedTracks: 0,
        failedTracks: 0,
        albumsUpdated: 0,
        currentTrack: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function getStatus(): ReplayGainJobStatus {
        return { ...status }
    }

    async function getAnalyzedCount(): Promise<number> {
        const [row] = await db
            .select({ count: sql<number>`count(*)` })
            .from(audioProfiles)
            .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
            .where(and(
                eq(mediaFiles.userId, userId),
                eq(mediaFiles.mediaCategory, 'audio'),
                sql`${audioProfiles.replayGainTrackDb} IS NOT NULL`,
            ))
        return Number(row?.count ?? 0)
    }

    async function runAnalysis(params: { force: boolean }) {
        const controller = new AbortController()
        abortController = controller

        status.running = true
        status.phase = 'analyzing'
        status.processedTracks = 0
        status.failedTracks = 0
        status.albumsUpdated = 0
        status.currentTrack = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null

        try {
            const [audioRows, existingProfiles] = await Promise.all([
                db
                    .select({
                        id: mediaFiles.id,
                        path: mediaFiles.path,
                        relativePath: mediaFiles.relativePath,
                        filename: mediaFiles.filename,
                        audioTitle: mediaFiles.audioTitle,
                        audioArtist: mediaFiles.audioArtist,
                        audioAlbumArtist: mediaFiles.audioAlbumArtist,
                        audioAlbum: mediaFiles.audioAlbum,
                        audioDurationSec: mediaFiles.audioDurationSec,
                    })
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
                    .orderBy(asc(mediaFiles.relativePath)),
                db
                    .select({
                        fileId: audioProfiles.fileId,
                        replayGainTrackDb: audioProfiles.replayGainTrackDb,
                        replayGainAlbumDb: audioProfiles.replayGainAlbumDb,
                        replayGainTrackPeak: audioProfiles.replayGainTrackPeak,
                        replayGainAlbumPeak: audioProfiles.replayGainAlbumPeak,
                    })
                    .from(audioProfiles),
            ])

            const existingByFileId = new Map(existingProfiles.map((p) => [p.fileId, p]))
            status.totalTracks = audioRows.length

            const measuredByFileId = new Map<string, TrackReplayGain>()
            const newlyMeasuredIds = new Set<string>()

            const queue = params.force
                ? [...audioRows]
                : audioRows.filter((row) => {
                    const existing = existingByFileId.get(row.id)
                    if (existing?.replayGainTrackDb !== null && existing?.replayGainTrackDb !== undefined) {
                        measuredByFileId.set(row.id, {
                            trackGainDb: existing.replayGainTrackDb,
                            trackPeak: existing.replayGainTrackPeak ?? null,
                        })
                        status.processedTracks++
                        return false
                    }
                    return true
                })

            let cursor = 0
            async function worker() {
                while (cursor < queue.length) {
                    if (controller.signal.aborted) return
                    const row = queue[cursor++]!
                    status.currentTrack = row.audioTitle?.trim() || row.filename
                    try {
                        const measurement = await measureFn(row.path, controller.signal)
                        if (controller.signal.aborted) return
                        const rg = computeTrackReplayGain(measurement)
                        const now = new Date().toISOString()

                        await db
                            .insert(audioProfiles)
                            .values({
                                fileId: row.id,
                                replayGainTrackDb: rg.trackGainDb,
                                replayGainTrackPeak: rg.trackPeak,
                                updatedAt: now,
                            })
                            .onConflictDoUpdate({
                                target: audioProfiles.fileId,
                                set: {
                                    replayGainTrackDb: rg.trackGainDb,
                                    replayGainTrackPeak: rg.trackPeak,
                                    updatedAt: now,
                                },
                            })

                        measuredByFileId.set(row.id, rg)
                        newlyMeasuredIds.add(row.id)
                    } catch (err) {
                        if (controller.signal.aborted) return
                        status.failedTracks++
                        status.lastError = err instanceof Error ? err.message : String(err)
                    } finally {
                        if (!controller.signal.aborted) {
                            status.processedTracks++
                        }
                    }
                }
            }

            const workers = Array.from({ length: Math.min(concurrency, Math.max(1, queue.length)) }, () => worker())
            await Promise.all(workers)

            if (controller.signal.aborted) {
                status.currentTrack = null
                status.phase = 'cancelled'
                return
            }

            // Compute album-level ReplayGain across grouped album tracks
            status.phase = 'computing_albums'
            status.currentTrack = 'Computing album ReplayGain...'

            const albumGroups = new Map<string, typeof audioRows>()
            for (const row of audioRows) {
                const fallback = parsePathAudioFallback(row.relativePath || row.filename, row.filename)
                const albumName = row.audioAlbum?.trim() || fallback.fallbackAlbum || 'Singles'
                const albumArtist = row.audioAlbumArtist?.trim() || row.audioArtist?.trim() || fallback.fallbackArtist || 'Unknown Artist'
                const key = `${albumArtist.toLowerCase()}::${albumName.toLowerCase()}`
                const group = albumGroups.get(key)
                if (group) group.push(row)
                else albumGroups.set(key, [row])
            }

            const now = new Date().toISOString()
            for (const group of albumGroups.values()) {
                if (controller.signal.aborted) break

                const measuredTracks: Array<{ id: string; trackGainDb: number; trackPeak: number | null; durationSec: number | null }> = []
                let needsAlbumUpdate = params.force

                for (const row of group) {
                    const rg = measuredByFileId.get(row.id)
                    if (!rg) continue
                    measuredTracks.push({
                        id: row.id,
                        trackGainDb: rg.trackGainDb,
                        trackPeak: rg.trackPeak,
                        durationSec: row.audioDurationSec ?? null,
                    })
                    const existing = existingByFileId.get(row.id)
                    if (
                        newlyMeasuredIds.has(row.id)
                        || existing?.replayGainAlbumDb === null
                        || existing?.replayGainAlbumDb === undefined
                        || (rg.trackPeak !== null && (existing?.replayGainAlbumPeak === null || existing?.replayGainAlbumPeak === undefined))
                    ) {
                        needsAlbumUpdate = true
                    }
                }

                if (!needsAlbumUpdate || measuredTracks.length === 0) continue

                const albumRg = computeAlbumReplayGain(measuredTracks)
                if (!albumRg) continue

                for (const track of measuredTracks) {
                    await db
                        .update(audioProfiles)
                        .set({
                            replayGainAlbumDb: albumRg.albumGainDb,
                            replayGainAlbumPeak: albumRg.albumPeak,
                            updatedAt: now,
                        })
                        .where(eq(audioProfiles.fileId, track.id))
                }
                status.albumsUpdated++
            }

            status.currentTrack = null
            status.phase = controller.signal.aborted ? 'cancelled' : 'completed'
        } catch (err) {
            status.phase = controller.signal.aborted ? 'cancelled' : 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
            console.error('[ReplayGainAnalyzer] Analysis failed:', err)
        } finally {
            status.running = false
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(input?: { force?: boolean }): { started: boolean; status: ReplayGainJobStatus } {
        if (status.running) return { started: false, status: getStatus() }
        void runAnalysis({ force: Boolean(input?.force) })
        return { started: true, status: getStatus() }
    }

    function cancel(): ReplayGainJobStatus {
        abortController?.abort()
        return getStatus()
    }

    return {
        getStatus,
        getAnalyzedCount,
        start,
        cancel,
    }
}
