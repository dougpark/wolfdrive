import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type {
    VoiceSegment,
    VoiceServiceHealth,
    VoiceSpeakerMap,
    VoiceSpeakerStat,
} from '../types/voice'
import { createWolfServicesClient, type WolfServicesClient } from './wolfServicesClient'

export const DEFAULT_VOICE_TRANSCRIBE_URL = (
    process.env.VOICE_TRANSCRIBE_URL || 'http://127.0.0.1:7866'
).replace(/\/+$/, '')

export function resolveVoiceAudioDir(overrideDir?: string): string {
    if (overrideDir) return resolve(overrideDir)
    if (process.env.VOICE_AUDIO_DIR) return resolve(process.env.VOICE_AUDIO_DIR)
    if (existsSync('/app/data')) return resolve('/app/data/audio')
    return resolve('./data-prod/audio')
}

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
    '.m4a',
    '.mp3',
    '.wav',
    '.flac',
    '.ogg',
    '.aac',
    '.opus',
    '.webm',
])

export const SUPPORTED_VIDEO_EXTENSIONS = new Set([
    '.mov',
    '.mp4',
    '.m4v',
    '.mkv',
    '.avi',
])

async function runFfmpeg(args: string[]): Promise<{ ok: boolean; stderr: string }> {
    let proc: ReturnType<typeof Bun.spawn>
    try {
        proc = Bun.spawn(['ffmpeg', ...args], {
            stdout: 'ignore',
            stderr: 'pipe',
        })
    } catch (err) {
        return {
            ok: false,
            stderr: err instanceof Error ? err.message : 'ffmpeg not found on PATH',
        }
    }
    const stderrStream = proc.stderr
    const stderrText =
        stderrStream && typeof stderrStream !== 'number'
            ? await new Response(stderrStream).text()
            : ''
    const exitCode = await proc.exited
    return { ok: exitCode === 0, stderr: stderrText.trim() }
}

/**
 * Extract the audio track from a video container into an .m4a file.
 * Attempts a fast lossless stream copy first (-c:a copy), falling back to AAC transcoding
 * if the source audio codec is incompatible with the MP4/M4A container.
 */
export async function extractAudioFromVideo(
    inputPath: string,
    outputPath: string,
): Promise<{ mode: 'copy' | 'aac' }> {
    const copyAttempt = await runFfmpeg([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        '-vn',
        '-c:a',
        'copy',
        '-movflags',
        '+faststart',
        outputPath,
    ])
    if (copyAttempt.ok) {
        return { mode: 'copy' }
    }

    const aacAttempt = await runFfmpeg([
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        '-vn',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        outputPath,
    ])
    if (aacAttempt.ok) {
        return { mode: 'aac' }
    }

    throw new Error(
        aacAttempt.stderr || copyAttempt.stderr || 'ffmpeg failed to extract audio from video',
    )
}

export function slugifyFilename(filename: string): string {
    const stem = filename.replace(/\.[^.]+$/, '')
    const base = stem
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
    return base || 'recording'
}

export function formatTimestamp(seconds: number): string {
    const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
    const hrs = Math.floor(safe / 3600)
    const mins = Math.floor((safe % 3600) / 60)
    const secs = safe % 60
    const mm = String(mins).padStart(2, '0')
    const ss = String(secs).padStart(2, '0')
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`
}

export function resolveSpeakerLabel(speakerId: string, speakerMap: VoiceSpeakerMap): string {
    const mapped = speakerMap[speakerId]?.displayName?.trim()
    return mapped || speakerId
}

export interface TranscriptMarkdownInput {
    filename: string
    durationSec: number | null
    engine: string | null
    diarizeModel: string | null
    transcribedAt: string
    segments: VoiceSegment[]
    speakerMap: VoiceSpeakerMap
}

export function renderTranscriptMarkdown(input: TranscriptMarkdownInput): string {
    const title = input.filename.replace(/\.[^.]+$/, '')
    const uniqueSpeakers = Array.from(new Set(input.segments.map((s) => s.speaker)))
    const speakerNames = uniqueSpeakers.map((id) => resolveSpeakerLabel(id, input.speakerMap))

    const frontmatterLines = [
        '---',
        `title: ${JSON.stringify(title)}`,
        `source_audio: ${JSON.stringify(input.filename)}`,
        `duration_sec: ${input.durationSec !== null ? Math.round(input.durationSec) : 0}`,
        `engine: ${JSON.stringify(input.engine || 'unknown')}`,
        `diarization: ${JSON.stringify(input.diarizeModel || 'none')}`,
        `speakers: ${JSON.stringify(speakerNames)}`,
        `transcribed_at: ${JSON.stringify(input.transcribedAt)}`,
        '---',
        '',
        `# ${title}`,
        '',
    ]

    if (input.segments.length === 0) {
        frontmatterLines.push('_No speech detected in this recording._', '')
        return frontmatterLines.join('\n')
    }

    for (const seg of input.segments) {
        const ts = formatTimestamp(seg.start)
        const label = resolveSpeakerLabel(seg.speaker, input.speakerMap)
        frontmatterLines.push(`**[${ts}] ${label}:** ${seg.text}`, '')
    }

    return frontmatterLines.join('\n')
}

/**
 * Replace speaker labels in an existing transcript markdown while preserving manual text edits.
 * Falls back to re-rendering from segments if no timestamped speaker lines are present.
 */
export function applySpeakerMapToMarkdown(
    existingMarkdown: string,
    previousMap: VoiceSpeakerMap,
    nextMap: VoiceSpeakerMap,
    fallbackInput: TranscriptMarkdownInput,
): string {
    if (!existingMarkdown.trim()) {
        return renderTranscriptMarkdown({ ...fallbackInput, speakerMap: nextMap })
    }

    const speakerIds = Array.from(
        new Set([
            ...fallbackInput.segments.map((s) => s.speaker),
            ...Object.keys(previousMap),
            ...Object.keys(nextMap),
        ]),
    )

    let updated = existingMarkdown
    let matchedAny = false

    for (const speakerId of speakerIds) {
        const oldLabel = resolveSpeakerLabel(speakerId, previousMap)
        const newLabel = resolveSpeakerLabel(speakerId, nextMap)
        if (oldLabel === newLabel) continue

        const escapedOld = oldLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const pattern = new RegExp(`(\\*\\*\\[[0-9:]+\\] )${escapedOld}(:\\*\\*)`, 'g')
        if (pattern.test(updated)) {
            matchedAny = true
            updated = updated.replace(pattern, `$1${newLabel}$2`)
        }
    }

    if (matchedAny) {
        const speakerNames = Array.from(new Set(fallbackInput.segments.map((s) => s.speaker))).map(
            (id) => resolveSpeakerLabel(id, nextMap),
        )
        updated = updated.replace(/^speakers: .*$/m, `speakers: ${JSON.stringify(speakerNames)}`)
        return updated
    }

    return renderTranscriptMarkdown({ ...fallbackInput, speakerMap: nextMap })
}

export interface TranscribeRemoteResponse {
    ok: boolean
    engine: string
    diarizeModel: string | null
    diarizationWarning: string | null
    durationSec: number
    elapsedSec: number
    segments: VoiceSegment[]
    speakers: VoiceSpeakerStat[]
}

export interface VoiceTranscriberClient {
    baseUrl: string
    health(): Promise<VoiceServiceHealth>
    unload(): Promise<{ ok: boolean; unloaded: boolean }>
    transcribeFile(
        audioPath: string,
        filename: string,
        options?: { diarize?: boolean; minSpeakers?: number; maxSpeakers?: number },
    ): Promise<TranscribeRemoteResponse>
}

export function createVoiceTranscriberClient(
    baseUrl: string = DEFAULT_VOICE_TRANSCRIBE_URL,
    wolfServices: WolfServicesClient = createWolfServicesClient(),
): VoiceTranscriberClient {
    const normalized = baseUrl.replace(/\/+$/, '')

    return {
        baseUrl: normalized,

        async health(): Promise<VoiceServiceHealth> {
            try {
                const res = await fetch(`${normalized}/health`, {
                    signal: AbortSignal.timeout(4000),
                })
                if (!res.ok) {
                    return {
                        reachable: false,
                        url: normalized,
                        error: `HTTP ${res.status}`,
                    }
                }
                const data = (await res.json()) as Record<string, unknown>
                return {
                    reachable: Boolean(data.ok),
                    url: normalized,
                    asrModel: typeof data.asrModel === 'string' ? data.asrModel : undefined,
                    diarizeModel: typeof data.diarizeModel === 'string' ? data.diarizeModel : undefined,
                    asrLoaded: Boolean(data.asrLoaded),
                    diarizeLoaded: Boolean(data.diarizeLoaded),
                    hfTokenConfigured: Boolean(data.hfTokenConfigured),
                    cudaAvailable: Boolean(data.cudaAvailable),
                    gpuName: typeof data.gpuName === 'string' ? data.gpuName : null,
                    vramFreeMb: typeof data.vramFreeMb === 'number' ? data.vramFreeMb : null,
                    vramTotalMb: typeof data.vramTotalMb === 'number' ? data.vramTotalMb : null,
                }
            } catch (err) {
                return {
                    reachable: false,
                    url: normalized,
                    error: err instanceof Error ? err.message : 'Service unreachable',
                }
            }
        },

        async unload(): Promise<{ ok: boolean; unloaded: boolean }> {
            const res = await fetch(`${normalized}/unload`, {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
            })
            if (!res.ok) {
                throw new Error(`Unload failed with HTTP ${res.status}`)
            }
            return (await res.json()) as { ok: boolean; unloaded: boolean }
        },

        async transcribeFile(
            audioPath: string,
            filename: string,
            options?: { diarize?: boolean; minSpeakers?: number; maxSpeakers?: number },
        ): Promise<TranscribeRemoteResponse> {
            return wolfServices.withServiceLease(
                'voice-transcribe',
                { owner: 'wolfdrive:voice-transcribe', ttlMs: 20 * 60 * 1000, wait: true },
                async () => {
                    const form = new FormData()
                    form.append('file', Bun.file(audioPath), filename)
                    form.append('diarize', options?.diarize === false ? 'false' : 'true')
                    if (options?.minSpeakers && options.minSpeakers > 0) {
                        form.append('min_speakers', String(options.minSpeakers))
                    }
                    if (options?.maxSpeakers && options.maxSpeakers > 0) {
                        form.append('max_speakers', String(options.maxSpeakers))
                    }

                    const res = await fetch(`${normalized}/transcribe`, {
                        method: 'POST',
                        body: form,
                    })

                    if (!res.ok) {
                        const errText = await res.text().catch(() => '')
                        throw new Error(
                            `Voice transcription service error (${res.status}): ${errText || res.statusText}`,
                        )
                    }

                    return (await res.json()) as TranscribeRemoteResponse
                },
            )
        },
    }
}
