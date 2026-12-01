import { and, asc, eq, sql } from 'drizzle-orm'
import { audioProfiles, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'

type DbClient = typeof defaultDb

const SAMPLE_RATE = 22050
const FFT_SIZE = 1024
const HOP_SIZE = 512
const MAX_ANALYZE_SECONDS = 60

export interface AcousticFeatures {
    bpm: number
    energy: number
    brightness: number
    danceability: number
}

export interface AcousticJobStatus {
    running: boolean
    phase: 'idle' | 'analyzing' | 'completed' | 'cancelled' | 'error'
    totalTracks: number
    processedTracks: number
    failedTracks: number
    currentTrack: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

function clamp01(v: number): number {
    if (!Number.isFinite(v)) return 0
    return Math.max(0, Math.min(1, v))
}

/** Normalize raw BPM (60..180) into 0.0..1.0 for 4D Euclidean distance. */
export function normalizeBpm(bpm: number): number {
    return clamp01((bpm - 60) / 120)
}

/** 4D Euclidean distance on normalized (bpm, energy, brightness, danceability), range [0, 2]. */
export function acousticDistance(a: AcousticFeatures, b: AcousticFeatures): number {
    const db = normalizeBpm(a.bpm) - normalizeBpm(b.bpm)
    const de = a.energy - b.energy
    const dr = a.brightness - b.brightness
    const dd = a.danceability - b.danceability
    return Math.sqrt(db * db + de * de + dr * dr + dd * dd)
}

/** Smooth Radio DJ sonic modifier: +20 for close match down to -25 for stark tempo/energy mismatch. */
export function acousticSimilarityModifier(a: AcousticFeatures, b: AcousticFeatures): number {
    const d = acousticDistance(a, b)
    return Math.max(-25, Math.min(20, 20 - d * 37.5))
}

// Precomputed Hann window and bit-reversal table for fast 1024-point FFT
const HANN_WINDOW = new Float32Array(FFT_SIZE)
for (let i = 0; i < FFT_SIZE; i++) {
    HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)))
}

function fftInPlace(re: Float32Array, im: Float32Array): void {
    const n = re.length
    // Bit-reversal permutation
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1
        for (; j & bit; bit >>= 1) j ^= bit
        j ^= bit
        if (i < j) {
            const tr = re[i]!
            re[i] = re[j]!
            re[j] = tr
            const ti = im[i]!
            im[i] = im[j]!
            im[j] = ti
        }
    }

    // Cooley-Tukey radix-2 butterfly
    for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1
        const angle = (-2 * Math.PI) / len
        const wLenRe = Math.cos(angle)
        const wLenIm = Math.sin(angle)
        for (let i = 0; i < n; i += len) {
            let wRe = 1
            let wIm = 0
            for (let j = 0; j < half; j++) {
                const uRe = re[i + j]!
                const uIm = im[i + j]!
                const vRe = re[i + j + half]! * wRe - im[i + j + half]! * wIm
                const vIm = re[i + j + half]! * wIm + im[i + j + half]! * wRe
                re[i + j] = uRe + vRe
                im[i + j] = uIm + vIm
                re[i + j + half] = uRe - vRe
                im[i + j + half] = uIm - vIm
                const nextWRe = wRe * wLenRe - wIm * wLenIm
                wIm = wRe * wLenIm + wIm * wLenRe
                wRe = nextWRe
            }
        }
    }
}

/**
 * Compute BPM, RMS Energy, Spectral Centroid (brightness), and Danceability from mono Float32 PCM samples.
 * Pure DSP function — deterministic and testable without external audio files.
 */
export function analyzePcmSamples(samples: Float32Array, sampleRate = SAMPLE_RATE): AcousticFeatures {
    const numFrames = Math.floor((samples.length - FFT_SIZE) / HOP_SIZE)
    if (numFrames < 8) {
        return { bpm: 110, energy: 0, brightness: 0.5, danceability: 0 }
    }

    const halfBins = FFT_SIZE >> 1
    const binHz = sampleRate / FFT_SIZE
    const re = new Float32Array(FFT_SIZE)
    const im = new Float32Array(FFT_SIZE)
    const prevMag = new Float32Array(halfBins)
    const flux = new Float32Array(numFrames)

    let rmsSumSq = 0
    let centroidWeightedSum = 0
    let centroidWeightTotal = 0

    for (let f = 0; f < numFrames; f++) {
        const offset = f * HOP_SIZE
        let frameSq = 0
        for (let i = 0; i < FFT_SIZE; i++) {
            const s = samples[offset + i]!
            frameSq += s * s
            re[i] = s * HANN_WINDOW[i]!
            im[i] = 0
        }
        const frameRms = Math.sqrt(frameSq / FFT_SIZE)
        rmsSumSq += frameRms * frameRms

        fftInPlace(re, im)

        let magSum = 0
        let freqMagSum = 0
        let frameFlux = 0

        for (let k = 1; k < halfBins; k++) {
            const mag = Math.hypot(re[k]!, im[k]!)
            magSum += mag
            freqMagSum += k * binHz * mag
            const diff = mag - prevMag[k]!
            if (diff > 0) frameFlux += diff
            prevMag[k] = mag
        }

        if (magSum > 1e-6) {
            centroidWeightedSum += (freqMagSum / magSum) * frameRms
            centroidWeightTotal += frameRms
        }
        flux[f] = frameFlux
    }

    // 1. RMS Energy normalized from [-36 dBFS, -6 dBFS] -> [0, 1]
    const meanRms = Math.sqrt(rmsSumSq / numFrames)
    const db = 20 * Math.log10(meanRms + 1e-9)
    const energy = clamp01((db + 36) / 30)

    // 2. Spectral Centroid (brightness) normalized from [400 Hz, 4500 Hz] -> [0, 1]
    const meanCentroidHz = centroidWeightTotal > 0 ? centroidWeightedSum / centroidWeightTotal : 1500
    const brightness = clamp01((meanCentroidHz - 400) / 4100)

    // 3. Tempo (BPM) & Danceability via autocorrelation of the smoothed, zero-mean onset flux envelope
    // A 3-frame [0.25, 0.5, 0.25] smoothing kernel avoids sub-frame impulse misalignment at fractional lags.
    const smoothedFlux = new Float32Array(numFrames)
    for (let i = 0; i < numFrames; i++) {
        const prev = i > 0 ? flux[i - 1]! : flux[i]!
        const curr = flux[i]!
        const next = i + 1 < numFrames ? flux[i + 1]! : flux[i]!
        smoothedFlux[i] = 0.25 * prev + 0.5 * curr + 0.25 * next
    }

    let fluxMean = 0
    for (let i = 0; i < numFrames; i++) fluxMean += smoothedFlux[i]!
    fluxMean /= numFrames

    const centered = new Float32Array(numFrames)
    let zeroLag = 0
    for (let i = 0; i < numFrames; i++) {
        const v = smoothedFlux[i]! - fluxMean
        centered[i] = v
        zeroLag += v * v
    }

    const fps = sampleRate / HOP_SIZE
    const minLag = Math.max(2, Math.floor((fps * 60) / 180))
    const maxLag = Math.min(numFrames - 2, Math.ceil((fps * 60) / 60))

    let bestLag = Math.round((fps * 60) / 120)
    let bestWeightedScore = -Infinity
    let bestRawCorr = 0

    if (zeroLag > 1e-9 && maxLag > minLag) {
        for (let lag = minLag; lag <= maxLag; lag++) {
            let corr = 0
            const limit = numFrames - lag
            for (let i = 0; i < limit; i++) {
                corr += centered[i]! * centered[i + lag]!
            }
            const normalizedCorr = corr / zeroLag
            const candidateBpm = (fps * 60) / lag
            // Perceptual tempo prior centered around 120 BPM to favor true tempo over half/double octaves
            const prior = Math.exp(-0.5 * Math.pow((candidateBpm - 120) / 38, 2))
            const weighted = normalizedCorr * (0.55 + 0.45 * prior)
            if (weighted > bestWeightedScore) {
                bestWeightedScore = weighted
                bestLag = lag
                bestRawCorr = normalizedCorr
            }
        }
    }

    const rawBpm = (fps * 60) / bestLag
    const bpm = Math.round(Math.max(60, Math.min(180, rawBpm)) * 10) / 10
    // Periodic rhythmic tracks yield autocorrelation peaks around 0.15-0.65; ambient tracks sit near 0
    const danceability = clamp01(bestRawCorr * 1.8)

    return {
        bpm,
        energy: Math.round(energy * 1000) / 1000,
        brightness: Math.round(brightness * 1000) / 1000,
        danceability: Math.round(danceability * 1000) / 1000,
    }
}

/** Decode a representative up-to-60s mono PCM window from an audio file using ffmpeg. */
export async function decodeAudioWithFfmpeg(
    filePath: string,
    durationSec?: number | null,
    signal?: AbortSignal,
): Promise<Float32Array> {
    const startSec = durationSec && durationSec > 90
        ? Math.floor(durationSec * 0.25)
        : 0

    const args = [
        'ffmpeg',
        '-v', 'error',
        '-nostdin',
        ...(startSec > 0 ? ['-ss', String(startSec)] : []),
        '-i', filePath,
        '-t', String(MAX_ANALYZE_SECONDS),
        '-ac', '1',
        '-ar', String(SAMPLE_RATE),
        '-f', 'f32le',
        'pipe:1',
    ]

    const proc = Bun.spawn(args, {
        stdout: 'pipe',
        stderr: 'pipe',
    })

    const onAbort = () => {
        try { proc.kill() } catch { /* ignore */ }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
        const [stdoutBuf, stderrText, exitCode] = await Promise.all([
            new Response(proc.stdout).arrayBuffer(),
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        if (signal?.aborted) throw new Error('Cancelled')
        if (exitCode !== 0) {
            throw new Error(stderrText.trim() || `ffmpeg exited with code ${exitCode}`)
        }
        const byteLen = stdoutBuf.byteLength - (stdoutBuf.byteLength % 4)
        return new Float32Array(stdoutBuf, 0, byteLen / 4)
    } finally {
        signal?.removeEventListener('abort', onAbort)
    }
}

export function createAcousticAnalyzer(
    db: DbClient,
    options: {
        userId?: string
        concurrency?: number
        decodeFn?: (filePath: string, durationSec?: number | null, signal?: AbortSignal) => Promise<Float32Array>
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8))
    const decodeFn = options.decodeFn ?? decodeAudioWithFfmpeg
    let abortController: AbortController | null = null

    const status: AcousticJobStatus = {
        running: false,
        phase: 'idle',
        totalTracks: 0,
        processedTracks: 0,
        failedTracks: 0,
        currentTrack: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function getStatus(): AcousticJobStatus {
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
                sql`${audioProfiles.energy} IS NOT NULL`,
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
                        filename: mediaFiles.filename,
                        audioTitle: mediaFiles.audioTitle,
                        audioDurationSec: mediaFiles.audioDurationSec,
                    })
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
                    .orderBy(asc(mediaFiles.relativePath)),
                db
                    .select({
                        fileId: audioProfiles.fileId,
                        energy: audioProfiles.energy,
                    })
                    .from(audioProfiles),
            ])

            const analyzedIds = new Set(
                existingProfiles.filter((p) => p.energy !== null && p.energy !== undefined).map((p) => p.fileId),
            )
            status.totalTracks = audioRows.length

            const queue = params.force
                ? [...audioRows]
                : audioRows.filter((row) => {
                    if (analyzedIds.has(row.id)) {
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
                        const samples = await decodeFn(row.path, row.audioDurationSec, controller.signal)
                        if (controller.signal.aborted) return
                        const features = analyzePcmSamples(samples, SAMPLE_RATE)
                        const now = new Date().toISOString()
                        await db
                            .insert(audioProfiles)
                            .values({
                                fileId: row.id,
                                bpm: features.bpm,
                                energy: features.energy,
                                brightness: features.brightness,
                                danceability: features.danceability,
                                updatedAt: now,
                            })
                            .onConflictDoUpdate({
                                target: audioProfiles.fileId,
                                set: {
                                    bpm: features.bpm,
                                    energy: features.energy,
                                    brightness: features.brightness,
                                    danceability: features.danceability,
                                    updatedAt: now,
                                },
                            })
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

            status.currentTrack = null
            status.phase = controller.signal.aborted ? 'cancelled' : 'completed'
        } catch (err) {
            status.phase = controller.signal.aborted ? 'cancelled' : 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
            console.error('[AcousticAnalyzer] Analysis failed:', err)
        } finally {
            status.running = false
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(input?: { force?: boolean }): { started: boolean; status: AcousticJobStatus } {
        if (status.running) return { started: false, status: getStatus() }
        void runAnalysis({ force: Boolean(input?.force) })
        return { started: true, status: getStatus() }
    }

    function cancel(): AcousticJobStatus {
        abortController?.abort()
        return getStatus()
    }

    return {
        getStatus,
        getAnalyzedCount,
        start,
        cancel,
        runNow: runAnalysis,
    }
}
