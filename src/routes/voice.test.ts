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
import {
    extractJsonObject,
    matchGenealogyPerson,
    type VoiceStoryGenerator,
} from '../services/voiceStoryGenerator'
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

function createMockStoryGenerator(): VoiceStoryGenerator {
    return {
        async listModels() {
            return {
                defaultModel: 'gemma4:12b',
                reachable: true,
                models: [
                    {
                        name: 'gemma4:12b',
                        sizeBytes: 8_000_000_000,
                        parameterSize: '11.9B',
                        contextLength: 262144,
                    },
                ],
            }
        },
        async generate(input) {
            const matched = matchGenealogyPerson('Elton Park', input.genealogyPeople)
            return {
                storyMarkdown: `# Missiles Over El Paso\n\nIn the late 1950s, Elton Park watched a missile test near El Paso.\n`,
                metadata: {
                    title: 'Missiles Over El Paso',
                    summary: 'Elton Park recalls a dramatic missile test near El Paso.',
                    primarySubject: {
                        name: 'Elton Park',
                        matchedPersonId: matched?.id ?? null,
                        matchedPersonName: matched?.displayName ?? null,
                        confidence: 'high',
                        reason: 'Elton Park is the main storyteller and subject.',
                    },
                    mentionedPeople: [
                        {
                            name: 'Elton Park',
                            role: 'storyteller',
                            matchedPersonId: matched?.id ?? null,
                            matchedPersonName: matched?.displayName ?? null,
                        },
                    ],
                    timePeriod: { eventDate: '1958', eventYear: 1958, label: 'Late 1950s' },
                    locations: ['El Paso, Texas', 'Red Canyon'],
                    keyEvents: [
                        {
                            title: 'VIP Missile Test',
                            approximateDate: 'Late 1950s',
                            location: 'El Paso, Texas',
                            summary: 'A redesigned missile turned back low over the VIP beach.',
                        },
                    ],
                    notableQuotes: ['Four-star generals were digging foxholes with their hands.'],
                    possibleTranscriptCorrections: [
                        {
                            heard: 'box holes',
                            suggested: 'foxholes',
                            context: 'Soldiers digging shelter in the sand',
                        },
                    ],
                    model: input.model || 'gemma4:12b',
                    style: input.style || 'memoir',
                    generatedAt: new Date().toISOString(),
                },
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
        storyGenerator: createMockStoryGenerator(),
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

    test('lists Ollama models, generates story + grounded genealogy analysis, and strips thinking fences', async () => {
        const { app, db, audioDir } = createTestContext()

        // Seed a genealogy person so subject matching can resolve Elton Park
        await db.insert(schema.genealogyPeople).values({
            id: 'person-elton',
            displayName: 'Elton Park',
            givenName: 'Elton',
            surname: 'Park',
            nickname: 'Grandad',
            birthYear: 1932,
        })

        // Verify JSON parser handles <think> blocks and fenced JSON
        const parsed = extractJsonObject('<think>reasoning</think>\n```json\n{"title":"Test"}\n```')
        expect(parsed.title).toBe('Test')

        // Models endpoint
        const modelsRes = await app.request('/models')
        expect(modelsRes.status).toBe(200)
        const modelsBody = (await modelsRes.json()) as {
            defaultModel: string
            reachable: boolean
            models: Array<{ name: string }>
        }
        expect(modelsBody.reachable).toBe(true)
        expect(modelsBody.defaultModel).toBe('gemma4:12b')

        // Discover & transcribe first
        const listRes = await app.request('/recordings')
        const { recordings } = (await listRes.json()) as { recordings: VoiceRecordingSummary[] }
        const recId = recordings[0]!.id

        // Reject story generation before transcript exists
        const earlyRes = await app.request(`/recordings/${recId}/generate-story?sync=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ style: 'memoir' }),
        })
        expect(earlyRes.status).toBe(400)

        await app.request(`/recordings/${recId}/transcribe?sync=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ diarize: true }),
        })

        // Generate story synchronously
        const genRes = await app.request(`/recordings/${recId}/generate-story?sync=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gemma4:12b', style: 'memoir' }),
        })
        expect(genRes.status).toBe(200)
        const genBody = (await genRes.json()) as { recording: VoiceRecordingDetail }
        expect(genBody.recording.status).toBe('story_ready')
        expect(genBody.recording.storyContent).toContain('# Missiles Over El Paso')
        expect(genBody.recording.extractedMetadata?.primarySubject?.matchedPersonId).toBe(
            'person-elton',
        )
        expect(genBody.recording.primarySubjectName).toBe('Elton Park')
        expect(readFileSync(join(audioDir, 'stories', 'grandad-elpaso.md'), 'utf-8')).toContain(
            'Missiles Over El Paso',
        )
    })

    test('workflow status defaults to new, auto-advances to in_work, and updates via PATCH', async () => {
        const { app } = createTestContext()

        const listRes = await app.request('/recordings')
        const listBody = (await listRes.json()) as { recordings: VoiceRecordingSummary[] }
        expect(listBody.recordings).toHaveLength(1)
        const recId = listBody.recordings[0]!.id
        expect(listBody.recordings[0]!.workflowStatus).toBe('new')

        // Editing markdown auto-advances new -> in_work
        const mdRes = await app.request(`/recordings/${recId}/markdown`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: '# Draft notes\n' }),
        })
        expect(mdRes.status).toBe(200)
        const mdBody = (await mdRes.json()) as { recording: VoiceRecordingDetail }
        expect(mdBody.recording.workflowStatus).toBe('in_work')

        // Explicit workflow status transitions
        for (const nextStatus of ['completed', 'rejected', 'new', 'in_work'] as const) {
            const wfRes = await app.request(`/recordings/${recId}/workflow`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ workflowStatus: nextStatus }),
            })
            expect(wfRes.status).toBe(200)
            const wfBody = (await wfRes.json()) as { recording: VoiceRecordingDetail }
            expect(wfBody.recording.workflowStatus).toBe(nextStatus)
        }

        // Invalid workflowStatus returns 400
        const badRes = await app.request(`/recordings/${recId}/workflow`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workflowStatus: 'archived' }),
        })
        expect(badRes.status).toBe(400)

        // Marking completed is preserved on subsequent edits
        await app.request(`/recordings/${recId}/workflow`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workflowStatus: 'completed' }),
        })
        const mdRes2 = await app.request(`/recordings/${recId}/markdown`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: '# Updated after complete\n' }),
        })
        const mdBody2 = (await mdRes2.json()) as { recording: VoiceRecordingDetail }
        expect(mdBody2.recording.workflowStatus).toBe('completed')
    })

    test('DELETE /recordings/:id removes audio, markdown, segments, story, and DB row', async () => {
        const { app, audioDir } = createTestContext()

        const listRes = await app.request('/recordings')
        const listBody = (await listRes.json()) as { recordings: VoiceRecordingSummary[] }
        const recId = listBody.recordings[0]!.id

        await app.request(`/recordings/${recId}/transcribe?sync=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ diarize: true }),
        })
        await app.request(`/recordings/${recId}/story`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: '# Story to delete\n' }),
        })

        expect(existsSync(join(audioDir, 'Grandad elPaso.m4a'))).toBe(true)
        expect(existsSync(join(audioDir, 'markdown', 'grandad-elpaso.md'))).toBe(true)
        expect(existsSync(join(audioDir, 'markdown', 'grandad-elpaso.segments.json'))).toBe(true)
        expect(existsSync(join(audioDir, 'stories', 'grandad-elpaso.md'))).toBe(true)

        const delRes = await app.request(`/recordings/${recId}`, { method: 'DELETE' })
        expect(delRes.status).toBe(200)
        expect(existsSync(join(audioDir, 'Grandad elPaso.m4a'))).toBe(false)
        expect(existsSync(join(audioDir, 'markdown', 'grandad-elpaso.md'))).toBe(false)
        expect(existsSync(join(audioDir, 'markdown', 'grandad-elpaso.segments.json'))).toBe(false)
        expect(existsSync(join(audioDir, 'stories', 'grandad-elpaso.md'))).toBe(false)

        // Subsequent list does not resurrect the recording
        const afterRes = await app.request('/recordings')
        const afterBody = (await afterRes.json()) as { recordings: VoiceRecordingSummary[] }
        expect(afterBody.recordings).toHaveLength(0)
    })

    test('chunked audio upload writes file, auto-renames collisions, and supports cancellation', async () => {
        const { app, audioDir } = createTestContext()
        writeFileSync(join(audioDir, 'interview.m4a'), 'existing-audio')

        const payload = new TextEncoder().encode('chunk-one-chunk-two')
        const part1 = payload.slice(0, 10)
        const part2 = payload.slice(10)

        const initRes = await app.request('/uploads/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'interview.m4a', sizeBytes: payload.byteLength }),
        })
        expect(initRes.status).toBe(200)
        const { uploadId, isVideo } = (await initRes.json()) as {
            uploadId: string
            isVideo: boolean
        }
        expect(isVideo).toBe(false)

        // Offset mismatch returns 409
        const badOffsetRes = await app.request(`/uploads/${uploadId}/chunk`, {
            method: 'POST',
            headers: { 'X-Chunk-Offset': '5' },
            body: part1,
        })
        expect(badOffsetRes.status).toBe(409)

        const c1 = await app.request(`/uploads/${uploadId}/chunk`, {
            method: 'POST',
            headers: { 'X-Chunk-Offset': '0' },
            body: part1,
        })
        expect(c1.status).toBe(200)

        const c2 = await app.request(`/uploads/${uploadId}/chunk`, {
            method: 'POST',
            headers: { 'X-Chunk-Offset': String(part1.byteLength) },
            body: part2,
        })
        expect(c2.status).toBe(200)

        const compRes = await app.request(`/uploads/${uploadId}/complete`, { method: 'POST' })
        expect(compRes.status).toBe(201)
        const compBody = (await compRes.json()) as {
            filename: string
            extractedFromVideo: boolean
            recording: VoiceRecordingDetail | null
        }
        expect(compBody.filename).toBe('interview-2.m4a')
        expect(compBody.extractedFromVideo).toBe(false)
        expect(compBody.recording?.workflowStatus).toBe('new')
        expect(readFileSync(join(audioDir, 'interview-2.m4a'), 'utf-8')).toBe('chunk-one-chunk-two')

        // Cancelled upload removes temporary file
        const cancelInit = await app.request('/uploads/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'abort-me.mp3', sizeBytes: 100 }),
        })
        const { uploadId: cancelId } = (await cancelInit.json()) as { uploadId: string }
        expect(existsSync(join(audioDir, `.upload-${cancelId}.mp3`))).toBe(true)

        const cancelRes = await app.request(`/uploads/${cancelId}`, { method: 'DELETE' })
        expect(cancelRes.status).toBe(200)
        expect(existsSync(join(audioDir, `.upload-${cancelId}.mp3`))).toBe(false)
    })

    test('chunked video upload auto-extracts to .m4a and immediately deletes temp video', async () => {
        const { app, audioDir } = createTestContext()

        const payload = new TextEncoder().encode('raw-video-bytes')
        const initRes = await app.request('/uploads/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'Family Reunion.mov', sizeBytes: payload.byteLength }),
        })
        expect(initRes.status).toBe(200)
        const { uploadId, isVideo } = (await initRes.json()) as {
            uploadId: string
            isVideo: boolean
        }
        expect(isVideo).toBe(true)

        const chunkRes = await app.request(`/uploads/${uploadId}/chunk`, {
            method: 'POST',
            headers: { 'X-Chunk-Offset': '0' },
            body: payload,
        })
        expect(chunkRes.status).toBe(200)

        const compRes = await app.request(`/uploads/${uploadId}/complete`, { method: 'POST' })
        expect(compRes.status).toBe(201)
        const compBody = (await compRes.json()) as {
            filename: string
            extractedFromVideo: boolean
            extractionMode: string
            recording: VoiceRecordingDetail | null
            pendingVideos: VoicePendingVideo[]
        }

        expect(compBody.filename).toBe('Family Reunion.m4a')
        expect(compBody.extractedFromVideo).toBe(true)
        expect(compBody.extractionMode).toBe('copy')
        expect(compBody.recording?.filename).toBe('Family Reunion.m4a')
        expect(compBody.pendingVideos).toHaveLength(0)
        expect(existsSync(join(audioDir, `.upload-${uploadId}.mov`))).toBe(false)
        expect(existsSync(join(audioDir, 'Family Reunion.mov'))).toBe(false)
        expect(readFileSync(join(audioDir, 'Family Reunion.m4a'), 'utf-8')).toBe(
            'mock-m4a-audio-bytes',
        )
    })
})
