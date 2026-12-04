import { and, asc, eq, sql } from 'drizzle-orm'
import { audioProfiles, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'

type DbClient = typeof defaultDb

export const DEFAULT_VOCAL_ANALYZER_URL = (process.env.VOCAL_ANALYZER_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '')
export const VOCAL_INSTRUMENTAL_THRESHOLD = 0.5

export interface VocalAnalyzerHealth {
    online: boolean
    url: string
    model: string | null
    modelsLoaded: boolean
    threshold: number | null
    error: string | null
}

export interface VocalStats {
    tracksWithVocalAnalysis: number
    vocalTracks: number
    instrumentalTracks: number
}

export interface VocalJobStatus {
    running: boolean
    phase: 'idle' | 'checking_sidecar' | 'analyzing' | 'completed' | 'cancelled' | 'error'
    totalTracks: number
    processedTracks: number
    failedTracks: number
    vocalCount: number
    instrumentalCount: number
    currentTrack: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface VocalAnalysisResult {
    vocalScore: number
    isInstrumental: boolean
    windows?: number[]
    model: string
}

export function translatePathForSidecar(
    filePath: string,
    hostPrefix = process.env.MEDIA_HOST_PATH || '',
    containerPrefix = process.env.MEDIA_CONTAINER_PATH || '/media',
): string {
    const cleanHost = hostPrefix.trim().replace(/\/+$/, '')
    const cleanContainer = containerPrefix.trim().replace(/\/+$/, '')
    if (!cleanHost || !cleanContainer || cleanHost === cleanContainer) {
        return filePath
    }
    if (filePath === cleanHost) return cleanContainer
    if (filePath.startsWith(`${cleanHost}/`)) {
        return `${cleanContainer}${filePath.slice(cleanHost.length)}`
    }
    return filePath
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0
    return Math.max(0, Math.min(1, value))
}

export function createVocalAnalyzer(
    db: DbClient,
    options?: {
        userId?: string
        baseUrl?: string
        fetchFn?: typeof fetch
        hostMediaPath?: string
        containerMediaPath?: string
    },
) {
    const userId = options?.userId ?? 'usr_default'
    const baseUrl = (options?.baseUrl ?? DEFAULT_VOCAL_ANALYZER_URL).replace(/\/+$/, '')
    const fetchFn = options?.fetchFn ?? fetch
    const hostMediaPath = options?.hostMediaPath ?? process.env.MEDIA_HOST_PATH ?? ''
    const containerMediaPath = options?.containerMediaPath ?? process.env.MEDIA_CONTAINER_PATH ?? '/media'

    let status: VocalJobStatus = {
        running: false,
        phase: 'idle',
        totalTracks: 0,
        processedTracks: 0,
        failedTracks: 0,
        vocalCount: 0,
        instrumentalCount: 0,
        currentTrack: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }
    let abortController: AbortController | null = null

    async function checkHealth(): Promise<VocalAnalyzerHealth> {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 5000)
        try {
            const res = await fetchFn(`${baseUrl}/health`, { signal: controller.signal })
            if (!res.ok) {
                return {
                    online: false,
                    url: baseUrl,
                    model: null,
                    modelsLoaded: false,
                    threshold: null,
                    error: `Sidecar responded with HTTP ${res.status}`,
                }
            }
            const data = await res.json() as {
                ok?: boolean
                model?: string
                modelsLoaded?: boolean
                threshold?: number
            }
            return {
                online: Boolean(data.ok),
                url: baseUrl,
                model: data.model ?? null,
                modelsLoaded: Boolean(data.modelsLoaded),
                threshold: typeof data.threshold === 'number' ? data.threshold : VOCAL_INSTRUMENTAL_THRESHOLD,
                error: data.ok ? null : 'Sidecar models not ready',
            }
        } catch (err) {
            return {
                online: false,
                url: baseUrl,
                model: null,
                modelsLoaded: false,
                threshold: null,
                error: err instanceof Error ? err.message : 'Unable to reach vocal-analyzer sidecar',
            }
        } finally {
            clearTimeout(timer)
        }
    }

    async function analyzeTrackViaSidecar(
        filePath: string,
        durationSec: number | null,
        threshold: number,
        signal?: AbortSignal,
    ): Promise<VocalAnalysisResult> {
        const sidecarPath = translatePathForSidecar(filePath, hostMediaPath, containerMediaPath)
        const res = await fetchFn(`${baseUrl}/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: sidecarPath,
                durationSec,
                threshold,
            }),
            signal,
        })
        if (!res.ok) {
            const detail = await res.text().catch(() => '')
            throw new Error(`Sidecar error (${res.status}): ${detail.slice(0, 200) || res.statusText}`)
        }
        const payload = await res.json() as {
            vocalScore?: unknown
            isInstrumental?: unknown
            windows?: unknown
            model?: unknown
        }
        if (typeof payload.vocalScore !== 'number' || !Number.isFinite(payload.vocalScore)) {
            throw new Error('Sidecar returned invalid vocalScore')
        }
        const vocalScore = Math.round(clamp01(payload.vocalScore) * 10000) / 10000
        const isInstrumental = typeof payload.isInstrumental === 'boolean'
            ? payload.isInstrumental
            : vocalScore < threshold
        const model = typeof payload.model === 'string' && payload.model.trim()
            ? payload.model.trim()
            : 'voice_instrumental-discogs-effnet-1'
        return {
            vocalScore,
            isInstrumental,
            windows: Array.isArray(payload.windows) ? payload.windows.filter((v): v is number => typeof v === 'number') : undefined,
            model,
        }
    }

    async function getStats(): Promise<VocalStats> {
        const [row] = await db
            .select({
                analyzed: sql<number>`count(${audioProfiles.isInstrumental})`,
                instrumental: sql<number>`coalesce(sum(case when ${audioProfiles.isInstrumental} = 1 then 1 else 0 end), 0)`,
                vocal: sql<number>`coalesce(sum(case when ${audioProfiles.isInstrumental} = 0 then 1 else 0 end), 0)`,
            })
            .from(audioProfiles)
            .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        return {
            tracksWithVocalAnalysis: Number(row?.analyzed ?? 0),
            vocalTracks: Number(row?.vocal ?? 0),
            instrumentalTracks: Number(row?.instrumental ?? 0),
        }
    }

    async function run(opts: { force?: boolean; threshold?: number }): Promise<void> {
        const force = Boolean(opts.force)
        const threshold = typeof opts.threshold === 'number' && Number.isFinite(opts.threshold)
            ? clamp01(opts.threshold)
            : VOCAL_INSTRUMENTAL_THRESHOLD

        abortController = new AbortController()
        const signal = abortController.signal

        status = {
            running: true,
            phase: 'checking_sidecar',
            totalTracks: 0,
            processedTracks: 0,
            failedTracks: 0,
            vocalCount: 0,
            instrumentalCount: 0,
            currentTrack: null,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            lastError: null,
        }

        try {
            const health = await checkHealth()
            if (!health.online) {
                throw new Error(
                    `Vocal analyzer sidecar is offline (${baseUrl}). Start it with: docker compose --profile vocal-analysis up -d`,
                )
            }

            status.phase = 'analyzing'
            const rows = await db
                .select({
                    id: mediaFiles.id,
                    path: mediaFiles.path,
                    filename: mediaFiles.filename,
                    audioTitle: mediaFiles.audioTitle,
                    audioArtist: mediaFiles.audioArtist,
                    audioDurationSec: mediaFiles.audioDurationSec,
                    isInstrumental: audioProfiles.isInstrumental,
                })
                .from(mediaFiles)
                .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
                .orderBy(asc(mediaFiles.relativePath))

            const targets = force ? rows : rows.filter((r) => r.isInstrumental === null)
            status.totalTracks = targets.length

            for (const track of targets) {
                if (signal.aborted) break

                const label = track.audioTitle
                    ? `${track.audioArtist ? `${track.audioArtist} — ` : ''}${track.audioTitle}`
                    : track.filename
                status.currentTrack = label

                try {
                    const result = await analyzeTrackViaSidecar(track.path, track.audioDurationSec, threshold, signal)
                    const now = new Date().toISOString()

                    await db
                        .insert(audioProfiles)
                        .values({
                            fileId: track.id,
                            vocalScore: result.vocalScore,
                            isInstrumental: result.isInstrumental,
                            vocalModel: result.model,
                            vocalAnalyzedAt: now,
                            updatedAt: now,
                        })
                        .onConflictDoUpdate({
                            target: audioProfiles.fileId,
                            set: {
                                vocalScore: result.vocalScore,
                                isInstrumental: result.isInstrumental,
                                vocalModel: result.model,
                                vocalAnalyzedAt: now,
                                updatedAt: now,
                            },
                        })

                    if (result.isInstrumental) status.instrumentalCount++
                    else status.vocalCount++
                } catch (err) {
                    if (signal.aborted) break
                    status.failedTracks++
                    status.lastError = `${label}: ${err instanceof Error ? err.message : String(err)}`
                }

                status.processedTracks++
            }

            status.phase = signal.aborted ? 'cancelled' : 'completed'
        } catch (err) {
            status.phase = 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
        } finally {
            status.running = false
            status.currentTrack = null
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(opts: { force?: boolean; threshold?: number } = {}): { started: boolean; status: VocalJobStatus } {
        if (status.running) {
            return { started: false, status: { ...status } }
        }
        void run(opts)
        return { started: true, status: { ...status } }
    }

    function cancel(): VocalJobStatus {
        if (abortController) {
            abortController.abort()
        }
        return { ...status }
    }

    function getStatus(): VocalJobStatus {
        return { ...status }
    }

    return {
        checkHealth,
        getStats,
        start,
        cancel,
        getStatus,
    }
}
