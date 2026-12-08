import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'
import { createVoiceApp } from './voice'
import type { VoiceTranscriberClient } from '../services/voiceTranscriber'
import type {
    VoicePendingVideo,
    VoiceRecordingDetail,
    VoiceRecordingSummary,
} from '../types/voice'

const tempDirs: string[] = []

function createMockTranscriber(): VoiceTranscriberClient {
    return {
        baseUrl: 'http://mock-transcriber:7866',
        async health() {
            return {
                reachable: true,
                url: 'http://mock-transcriber:7866',
                asrModel: 'nvidia/parakeet-tdt-0.6b-v2',
                diarizeModel: 'pyannote/speaker-diarization-community-1',
                asrLoaded: true,
                diarizeLoaded: true,
                hfTokenConfigured: true,
                cudaAvailable: true,
                gpuName: 'Mock RTX 5060 Ti',
                vramFreeMb: 12000,
                vramTotalMb: 16311,
            }
        },
        async unload() {
            return { ok: true, unloaded: true }
        },
        async transcribeFile() {
            return {
                ok: true,
                engine: 'nvidia/parakeet-tdt-0.6b-v2',
                diarizeModel: 'pyannote/speaker-diarization-community-1',
                diarizationWarning: null,
                durationSec: 42.5,
                elapsedSec: 1.2,
                segments: [
                    {
                        id: 0,
                        start: 0.5,
                        end: 6.2,
                        speaker: 'SPEAKER_00',
                        text: 'Tell me about moving to El Paso.',
                    },
                    {
                        id: 1,
                        start: 6.8,
                        end: 18.4,
                        speaker: 'SPEAKER_01',
                        text: 'We drove out there in the summer of 1958 in an old Ford.',
                    },
                ],
                speakers: [
                    {
                        speaker: 'SPEAKER_00',
                        segmentCount: 1,
                        totalSeconds: 5.7,
                        sampleStart: 0.5,
                        sampleEnd: 6.2,
                    },
                    {
                        speaker: 'SPEAKER_01',
                        segmentCount: 1,
                        totalSeconds: 11.6,
                        sampleStart: 6.8,
                        sampleEnd: 14.8,
                    },
                ],
            }
        },
    }
}

function createTestContext() {
    const sqlite = new Database(':memory:')
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: './drizzle' })
    const audioDir = mkdtempSync(join(tmpdir(), 'wolfdrive-voice-test-'))
    tempDirs.push(audioDir)
    writeFileSync(join(audioDir, 'Grandad elPaso.m4a'), Buffer.from('0123456789abcdef'))
    const app = createVoiceApp(db, {
        audioDir,
        transcriber: createMockTranscriber(),
        async extractAudio(_inputPath, outputPath) {
            writeFileSync(outputPath, Buffer.from('mock-m4a-audio-bytes'))
            return { mode: 'copy' }
        },
    })
    return { app, db, audioDir }
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
})

describe('voice-to-text API routes', () => {
    test('discovers audio files, streams byte ranges, transcribes, renames speakers, and saves story', async () => {
        const { app, audioDir } = createTestContext()

        // 1. Discover recordings
        const listRes = await app.request('/recordings')
        expect(listRes.status).toBe(200)
        const listBody = (await listRes.json()) as { recordings: VoiceRecordingSummary[] }
        expect(listBody.recordings).toHaveLength(1)
        const rec = listBody.recordings[0]!
        expect(rec.filename).toBe('Grandad elPaso.m4a')
        expect(rec.slug).toBe('grandad-elpaso')
        expect(rec.status).toBe('unprocessed')

        // 2. Range audio streaming
        const rangeRes = await app.request(`/recordings/${rec.id}/audio`, {
            headers: { Range: 'bytes=0-3' },
        })
        expect(rangeRes.status).toBe(206)
        expect(rangeRes.headers.get('content-range')).toBe('bytes 0-3/16')
        expect(await rangeRes.text()).toBe('0123')

        // 3. Synchronous transcription writes markdown + segments JSON
        const txRes = await app.request(`/recordings/${rec.id}/transcribe?sync=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ diarize: true }),
        })
        expect(txRes.status).toBe(200)
        const txBody = (await txRes.json()) as { recording: VoiceRecordingDetail }
        expect(txBody.recording.status).toBe('transcribed')
        expect(txBody.recording.segments).toHaveLength(2)
        expect(txBody.recording.speakers).toHaveLength(2)
        expect(txBody.recording.markdownContent).toContain('**[00:00] SPEAKER_00:**')
        expect(txBody.recording.markdownContent).toContain('**[00:06] SPEAKER_01:**')
        expect(existsSync(join(audioDir, 'markdown', 'grandad-elpaso.md'))).toBe(true)

        // 4. Manual markdown edit is preserved when speakers are renamed
        const editedMd = txBody.recording.markdownContent.replace('old Ford', 'old 1955 Ford')
        const saveMdRes = await app.request(`/recordings/${rec.id}/markdown`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: editedMd }),
        })
        expect(saveMdRes.status).toBe(200)

        const speakerRes = await app.request(`/recordings/${rec.id}/speakers`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                speakerMap: {
                    SPEAKER_00: { displayName: 'Doug' },
                    SPEAKER_01: { displayName: 'Grandad' },
                },
            }),
        })
        expect(speakerRes.status).toBe(200)
        const speakerBody = (await speakerRes.json()) as { recording: VoiceRecordingDetail }
        expect(speakerBody.recording.markdownContent).toContain('**[00:00] Doug:**')
        expect(speakerBody.recording.markdownContent).toContain('**[00:06] Grandad:**')
        expect(speakerBody.recording.markdownContent).toContain('old 1955 Ford')

        // 5. Save story draft into stories folder
        const storyRes = await app.request(`/recordings/${rec.id}/story`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: '# Summer of 1958\n\nGrandad drove to El Paso.' }),
        })
        expect(storyRes.status).toBe(200)
        const storyBody = (await storyRes.json()) as { recording: VoiceRecordingDetail }
        expect(storyBody.recording.status).toBe('story_ready')
        expect(readFileSync(join(audioDir, 'stories', 'grandad-elpaso.md'), 'utf-8')).toContain(
            'Summer of 1958',
        )
    })

    test('detects .mov videos, extracts .m4a audio, supports deleting original video, and rejects invalid filenames', async () => {
        const { app, audioDir } = createTestContext()
        writeFileSync(join(audioDir, 'Carl Georgetown.mov'), Buffer.from('fake-mov-video-bytes'))

        const listRes = await app.request('/recordings')
        expect(listRes.status).toBe(200)
        const listBody = (await listRes.json()) as {
            recordings: VoiceRecordingSummary[]
            pendingVideos: VoicePendingVideo[]
        }
        expect(listBody.pendingVideos).toHaveLength(1)
        expect(listBody.pendingVideos[0]!.filename).toBe('Carl Georgetown.mov')
        expect(listBody.pendingVideos[0]!.targetAudioFilename).toBe('Carl Georgetown.m4a')
        expect(listBody.pendingVideos[0]!.targetAudioExists).toBe(false)

        // Extract without deleting original
        const extractRes = await app.request('/videos/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'Carl Georgetown.mov', deleteOriginal: false }),
        })
        expect(extractRes.status).toBe(200)
        const extractBody = (await extractRes.json()) as {
            extractedFilename: string
            deletedOriginal: boolean
            recording: VoiceRecordingDetail | null
            pendingVideos: VoicePendingVideo[]
        }
        expect(extractBody.extractedFilename).toBe('Carl Georgetown.m4a')
        expect(extractBody.deletedOriginal).toBe(false)
        expect(extractBody.recording?.filename).toBe('Carl Georgetown.m4a')
        expect(existsSync(join(audioDir, 'Carl Georgetown.m4a'))).toBe(true)
        expect(existsSync(join(audioDir, 'Carl Georgetown.mov'))).toBe(true)
        expect(extractBody.pendingVideos[0]!.targetAudioExists).toBe(true)

        // Reject path traversal & non-video deletion
        const badRes = await app.request('/videos/..%2FGrandad%20elPaso.m4a', { method: 'DELETE' })
        expect(badRes.status).toBe(400)
        const nonVideoRes = await app.request('/videos/Grandad%20elPaso.m4a', { method: 'DELETE' })
        expect(nonVideoRes.status).toBe(400)

        // Delete original video file
        const delRes = await app.request('/videos/Carl%20Georgetown.mov', { method: 'DELETE' })
        expect(delRes.status).toBe(200)
        const delBody = (await delRes.json()) as { pendingVideos: VoicePendingVideo[] }
        expect(delBody.pendingVideos).toHaveLength(0)
        expect(existsSync(join(audioDir, 'Carl Georgetown.mov'))).toBe(false)
        expect(existsSync(join(audioDir, 'Carl Georgetown.m4a'))).toBe(true)
    })
})
