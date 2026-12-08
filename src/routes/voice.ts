import { randomUUID } from 'node:crypto'
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { Hono } from 'hono'
import { asc, eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { genealogyPeople, voiceRecordings } from '../db/schema'
import type {
    VoiceExtractedMetadata,
    VoicePendingVideo,
    VoiceRecordingDetail,
    VoiceRecordingSummary,
    VoiceSegment,
    VoiceSpeakerMap,
    VoiceStoryStyle,
} from '../types/voice'
import {
    applySpeakerMapToMarkdown,
    createVoiceTranscriberClient,
    extractAudioFromVideo,
    renderTranscriptMarkdown,
    resolveVoiceAudioDir,
    slugifyFilename,
    SUPPORTED_AUDIO_EXTENSIONS,
    SUPPORTED_VIDEO_EXTENSIONS,
    type VoiceTranscriberClient,
} from '../services/voiceTranscriber'
import {
    createVoiceStoryGenerator,
    type VoiceStoryGenerator,
} from '../services/voiceStoryGenerator'

type DbClient = typeof defaultDb

const MIME_BY_EXT: Record<string, string> = {
    '.m4a': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.aac': 'audio/aac',
    '.opus': 'audio/opus',
    '.webm': 'audio/webm',
}

function getMimeType(filename: string): string {
    return MIME_BY_EXT[extname(filename).toLowerCase()] || 'application/octet-stream'
}

export interface VoiceAppOptions {
    audioDir?: string
    transcriber?: VoiceTranscriberClient
    storyGenerator?: VoiceStoryGenerator
    extractAudio?: (inputPath: string, outputPath: string) => Promise<{ mode: 'copy' | 'aac' }>
}

export function createVoiceApp(database: DbClient, options: VoiceAppOptions = {}) {
    const app = new Hono()
    const audioDir = resolveVoiceAudioDir(options.audioDir)
    const markdownDir = join(audioDir, 'markdown')
    const storiesDir = join(audioDir, 'stories')
    const transcriber = options.transcriber ?? createVoiceTranscriberClient()
    const storyGenerator = options.storyGenerator ?? createVoiceStoryGenerator()
    const extractAudio = options.extractAudio ?? extractAudioFromVideo

    const activeJobs = new Set<string>()
    const activeStoryJobs = new Set<string>()

    function ensureDirectories(): void {
        mkdirSync(audioDir, { recursive: true })
        mkdirSync(markdownDir, { recursive: true })
        mkdirSync(storiesDir, { recursive: true })
    }

    function isSafeVideoFilename(filename: string): boolean {
        if (!filename || filename !== basename(filename)) return false
        if (filename.startsWith('.') || filename.includes('/') || filename.includes('\\')) return false
        return SUPPORTED_VIDEO_EXTENSIONS.has(extname(filename).toLowerCase())
    }

    function listPendingVideos(): VoicePendingVideo[] {
        ensureDirectories()
        const entries = readdirSync(audioDir, { withFileTypes: true })
        const videos: VoicePendingVideo[] = []
        for (const entry of entries) {
            if (!entry.isFile() || entry.name.startsWith('.')) continue
            const ext = extname(entry.name).toLowerCase()
            if (!SUPPORTED_VIDEO_EXTENSIONS.has(ext)) continue
            const stats = statSync(join(audioDir, entry.name))
            const targetAudioFilename = `${entry.name.slice(0, -ext.length)}.m4a`
            videos.push({
                filename: entry.name,
                sizeBytes: stats.size,
                targetAudioFilename,
                targetAudioExists: existsSync(join(audioDir, targetAudioFilename)),
            })
        }
        videos.sort((a, b) => a.filename.localeCompare(b.filename))
        return videos
    }

    function readTextIfExists(absPath: string | null): string {
        if (!absPath || !existsSync(absPath)) return ''
        try {
            return readFileSync(absPath, 'utf-8')
        } catch {
            return ''
        }
    }

    function readSegmentsIfExists(relPath: string | null): VoiceSegment[] {
        if (!relPath) return []
        const abs = join(audioDir, relPath)
        if (!existsSync(abs)) return []
        try {
            const parsed = JSON.parse(readFileSync(abs, 'utf-8'))
            return Array.isArray(parsed) ? (parsed as VoiceSegment[]) : []
        } catch {
            return []
        }
    }

    function parseExtractedMetadata(
        raw: Record<string, unknown> | null | undefined,
    ): VoiceExtractedMetadata | null {
        if (!raw || typeof raw !== 'object') return null
        if (typeof raw.title !== 'string') return null
        return raw as unknown as VoiceExtractedMetadata
    }

    function toSummary(row: typeof voiceRecordings.$inferSelect): VoiceRecordingSummary {
        const mdAbs = row.markdownRelPath ? join(audioDir, row.markdownRelPath) : null
        const storyAbs = row.storyRelPath ? join(audioDir, row.storyRelPath) : null
        const meta = parseExtractedMetadata(row.extractedMetadataJson)
        const primarySubjectName =
            meta?.primarySubject?.matchedPersonName || meta?.primarySubject?.name || null
        return {
            id: row.id,
            slug: row.slug,
            filename: row.filename,
            sizeBytes: row.sizeBytes,
            durationSec: row.durationSec,
            status: row.status,
            engine: row.engine,
            diarizeModel: row.diarizeModel,
            speakerCount: Array.isArray(row.speakersJson) ? row.speakersJson.length : 0,
            hasMarkdown: Boolean(mdAbs && existsSync(mdAbs)),
            hasStory: Boolean(storyAbs && existsSync(storyAbs)),
            primarySubjectName,
            genealogyStoryId: row.genealogyStoryId,
            errorMessage: row.errorMessage,
            transcribedAt: row.transcribedAt,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        }
    }

    function toDetail(row: typeof voiceRecordings.$inferSelect): VoiceRecordingDetail {
        const summary = toSummary(row)
        const mdAbs = row.markdownRelPath ? join(audioDir, row.markdownRelPath) : null
        const storyAbs = row.storyRelPath ? join(audioDir, row.storyRelPath) : null
        return {
            ...summary,
            audioUrl: `/api/voice/recordings/${row.id}/audio`,
            markdownPath: row.markdownRelPath,
            storyPath: row.storyRelPath,
            markdownContent: readTextIfExists(mdAbs),
            storyContent: readTextIfExists(storyAbs),
            segments: readSegmentsIfExists(row.segmentsRelPath),
            speakers: Array.isArray(row.speakersJson) ? row.speakersJson : [],
            speakerMap: row.speakerMapJson ?? {},
            extractedMetadata: parseExtractedMetadata(row.extractedMetadataJson),
        }
    }

    async function syncRecordingsFromDisk(): Promise<(typeof voiceRecordings.$inferSelect)[]> {
        ensureDirectories()

        const existingRows = await database
            .select()
            .from(voiceRecordings)
            .orderBy(asc(voiceRecordings.filename))

        const byFilename = new Map(existingRows.map((r) => [r.filename, r]))
        const usedSlugs = new Set(existingRows.map((r) => r.slug))

        const entries = readdirSync(audioDir, { withFileTypes: true })
        for (const entry of entries) {
            if (!entry.isFile()) continue
            if (entry.name.startsWith('.')) continue
            const ext = extname(entry.name).toLowerCase()
            if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) continue

            const fullPath = join(audioDir, entry.name)
            const stats = statSync(fullPath)
            const existing = byFilename.get(entry.name)

            if (!existing) {
                const baseSlug = slugifyFilename(entry.name)
                let slug = baseSlug
                let suffix = 2
                while (usedSlugs.has(slug)) {
                    slug = `${baseSlug}-${suffix++}`
                }
                usedSlugs.add(slug)

                const mdRel = `markdown/${slug}.md`
                const segRel = `markdown/${slug}.segments.json`
                const storyRel = `stories/${slug}.md`
                const hasMd = existsSync(join(audioDir, mdRel))
                const hasStory = existsSync(join(audioDir, storyRel))

                const initialStatus = hasStory
                    ? 'story_ready'
                    : hasMd
                        ? 'transcribed'
                        : 'unprocessed'

                await database.insert(voiceRecordings).values({
                    id: randomUUID(),
                    slug,
                    filename: entry.name,
                    sizeBytes: stats.size,
                    fileMtimeMs: Math.round(stats.mtimeMs),
                    status: initialStatus,
                    markdownRelPath: hasMd ? mdRel : null,
                    segmentsRelPath: existsSync(join(audioDir, segRel)) ? segRel : null,
                    storyRelPath: hasStory ? storyRel : null,
                })
            } else if (
                existing.sizeBytes !== stats.size ||
                existing.fileMtimeMs !== Math.round(stats.mtimeMs)
            ) {
                await database
                    .update(voiceRecordings)
                    .set({
                        sizeBytes: stats.size,
                        fileMtimeMs: Math.round(stats.mtimeMs),
                        updatedAt: new Date().toISOString(),
                    })
                    .where(eq(voiceRecordings.id, existing.id))
            }
        }

        return database
            .select()
            .from(voiceRecordings)
            .orderBy(asc(voiceRecordings.filename))
    }

    async function runTranscriptionJob(
        row: typeof voiceRecordings.$inferSelect,
        opts: { diarize?: boolean; minSpeakers?: number; maxSpeakers?: number },
    ): Promise<typeof voiceRecordings.$inferSelect> {
        ensureDirectories()
        const audioPath = join(audioDir, row.filename)
        if (!existsSync(audioPath)) {
            throw new Error(`Audio file not found on disk: ${row.filename}`)
        }

        activeJobs.add(row.id)
        try {
            await database
                .update(voiceRecordings)
                .set({
                    status: 'transcribing',
                    errorMessage: null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(voiceRecordings.id, row.id))

            const result = await transcriber.transcribeFile(audioPath, row.filename, opts)
            const nowIso = new Date().toISOString()
            const mdRel = `markdown/${row.slug}.md`
            const segRel = `markdown/${row.slug}.segments.json`
            const speakerMap: VoiceSpeakerMap = row.speakerMapJson ?? {}

            const markdown = renderTranscriptMarkdown({
                filename: row.filename,
                durationSec: result.durationSec,
                engine: result.engine,
                diarizeModel: result.diarizeModel,
                transcribedAt: nowIso,
                segments: result.segments,
                speakerMap,
            })

            writeFileSync(join(audioDir, mdRel), markdown, 'utf-8')
            writeFileSync(
                join(audioDir, segRel),
                JSON.stringify(result.segments, null, 2),
                'utf-8',
            )

            const nextStatus =
                row.storyRelPath && existsSync(join(audioDir, row.storyRelPath))
                    ? row.status === 'published'
                        ? 'published'
                        : 'story_ready'
                    : 'transcribed'

            await database
                .update(voiceRecordings)
                .set({
                    durationSec: result.durationSec,
                    status: nextStatus,
                    engine: result.engine,
                    diarizeModel: result.diarizeModel,
                    markdownRelPath: mdRel,
                    segmentsRelPath: segRel,
                    speakersJson: result.speakers,
                    errorMessage: result.diarizationWarning,
                    transcribedAt: nowIso,
                    updatedAt: nowIso,
                })
                .where(eq(voiceRecordings.id, row.id))

            const [updated] = await database
                .select()
                .from(voiceRecordings)
                .where(eq(voiceRecordings.id, row.id))
            return updated!
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Transcription failed'
            await database
                .update(voiceRecordings)
                .set({
                    status: 'error',
                    errorMessage: msg,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(voiceRecordings.id, row.id))
            throw err
        } finally {
            activeJobs.delete(row.id)
        }
    }

    async function runStoryGenerationJob(
        row: typeof voiceRecordings.$inferSelect,
        opts: { model?: string; style?: VoiceStoryStyle; instructions?: string },
    ): Promise<typeof voiceRecordings.$inferSelect> {
        ensureDirectories()
        const mdAbs = row.markdownRelPath ? join(audioDir, row.markdownRelPath) : null
        const markdown = readTextIfExists(mdAbs)
        if (!markdown.trim()) {
            throw new Error('Recording has no transcript markdown yet. Transcribe the audio first.')
        }

        activeStoryJobs.add(row.id)
        try {
            await database
                .update(voiceRecordings)
                .set({
                    status: 'generating_story',
                    errorMessage: null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(voiceRecordings.id, row.id))

            // Best-effort VRAM handoff so Ollama has full GPU memory available
            await transcriber.unload().catch(() => {})

            const roster = await database
                .select({
                    id: genealogyPeople.id,
                    displayName: genealogyPeople.displayName,
                    givenName: genealogyPeople.givenName,
                    surname: genealogyPeople.surname,
                    maidenName: genealogyPeople.maidenName,
                    nickname: genealogyPeople.nickname,
                    birthYear: genealogyPeople.birthYear,
                })
                .from(genealogyPeople)
                .orderBy(asc(genealogyPeople.displayName))

            const result = await storyGenerator.generate({
                filename: row.filename,
                markdown,
                speakerMap: row.speakerMapJson ?? {},
                genealogyPeople: roster,
                model: opts.model,
                style: opts.style,
                instructions: opts.instructions,
            })

            const storyRel = row.storyRelPath || `stories/${row.slug}.md`
            writeFileSync(join(audioDir, storyRel), result.storyMarkdown, 'utf-8')

            const nextStatus = row.status === 'published' ? 'published' : 'story_ready'
            const nowIso = new Date().toISOString()

            await database
                .update(voiceRecordings)
                .set({
                    storyRelPath: storyRel,
                    extractedMetadataJson: result.metadata as unknown as Record<string, unknown>,
                    status: nextStatus,
                    errorMessage: null,
                    updatedAt: nowIso,
                })
                .where(eq(voiceRecordings.id, row.id))

            const [updated] = await database
                .select()
                .from(voiceRecordings)
                .where(eq(voiceRecordings.id, row.id))
            return updated!
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Story generation failed'
            await database
                .update(voiceRecordings)
                .set({
                    status: row.storyRelPath && existsSync(join(audioDir, row.storyRelPath))
                        ? 'story_ready'
                        : 'transcribed',
                    errorMessage: msg,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(voiceRecordings.id, row.id))
            throw err
        } finally {
            activeStoryJobs.delete(row.id)
        }
    }

    app.get('/health', async (c) => {
        const service = await transcriber.health()
        return c.json({
            audioDir,
            service,
        })
    })

    app.get('/models', async (c) => {
        const result = await storyGenerator.listModels()
        return c.json(result)
    })

    app.post('/unload', async (c) => {
        try {
            const result = await transcriber.unload()
            return c.json(result)
        } catch (err) {
            return c.json(
                { ok: false, error: err instanceof Error ? err.message : 'Unload failed' },
                502,
            )
        }
    })

    app.get('/recordings', async (c) => {
        const rows = await syncRecordingsFromDisk()
        return c.json({
            audioDir,
            recordings: rows.map(toSummary),
            pendingVideos: listPendingVideos(),
        })
    })

    app.post('/videos/extract', async (c) => {
        const body = (await c.req.json().catch(() => null)) as {
            filename?: string
            deleteOriginal?: boolean
        } | null
        const filename = typeof body?.filename === 'string' ? body.filename.trim() : ''
        if (!isSafeVideoFilename(filename)) {
            return c.json({ error: 'Invalid video filename' }, 400)
        }

        ensureDirectories()
        const inputPath = join(audioDir, filename)
        if (!existsSync(inputPath)) {
            return c.json({ error: `Video file not found: ${filename}` }, 404)
        }

        const ext = extname(filename)
        const targetAudioFilename = `${filename.slice(0, -ext.length)}.m4a`
        const finalOutputPath = join(audioDir, targetAudioFilename)
        const tempOutputPath = join(audioDir, `.${targetAudioFilename}.${Date.now()}.part.m4a`)

        try {
            const { mode } = await extractAudio(inputPath, tempOutputPath)
            if (!existsSync(tempOutputPath) || statSync(tempOutputPath).size === 0) {
                throw new Error('Extracted audio file is empty')
            }
            renameSync(tempOutputPath, finalOutputPath)

            let deletedOriginal = false
            if (body?.deleteOriginal === true) {
                unlinkSync(inputPath)
                deletedOriginal = true
            }

            const rows = await syncRecordingsFromDisk()
            const createdRow = rows.find((r) => r.filename === targetAudioFilename) ?? null

            return c.json({
                ok: true,
                mode,
                extractedFilename: targetAudioFilename,
                deletedOriginal,
                recording: createdRow ? toDetail(createdRow) : null,
                recordings: rows.map(toSummary),
                pendingVideos: listPendingVideos(),
            })
        } catch (err) {
            if (existsSync(tempOutputPath)) {
                try {
                    unlinkSync(tempOutputPath)
                } catch {
                    // ignore cleanup failure
                }
            }
            return c.json(
                { error: err instanceof Error ? err.message : 'Audio extraction failed' },
                500,
            )
        }
    })

    app.delete('/videos/:filename', async (c) => {
        const filename = c.req.param('filename')
        if (!isSafeVideoFilename(filename)) {
            return c.json({ error: 'Invalid video filename' }, 400)
        }

        const targetPath = join(audioDir, filename)
        if (!existsSync(targetPath)) {
            return c.json({ error: `Video file not found: ${filename}` }, 404)
        }

        unlinkSync(targetPath)
        return c.json({
            ok: true,
            deleted: filename,
            pendingVideos: listPendingVideos(),
        })
    })

    app.get('/recordings/:id', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }
        return c.json({ recording: toDetail(row) })
    })

    app.get('/recordings/:id/audio', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }

        const audioPath = join(audioDir, row.filename)
        if (!existsSync(audioPath)) {
            return c.json({ error: 'Audio file missing from disk' }, 404)
        }

        const file = Bun.file(audioPath)
        const totalSize = file.size
        const contentType = getMimeType(row.filename)
        const rangeHeader = c.req.header('range')

        if (rangeHeader) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
            if (!match) {
                return new Response(null, {
                    status: 416,
                    headers: { 'Content-Range': `bytes */${totalSize}` },
                })
            }

            const start = match[1] ? Number.parseInt(match[1], 10) : 0
            const end = match[2]
                ? Math.min(Number.parseInt(match[2], 10), totalSize - 1)
                : totalSize - 1

            if (
                !Number.isFinite(start) ||
                !Number.isFinite(end) ||
                start < 0 ||
                start > end ||
                start >= totalSize
            ) {
                return new Response(null, {
                    status: 416,
                    headers: { 'Content-Range': `bytes */${totalSize}` },
                })
            }

            const chunk = file.slice(start, end + 1)
            return new Response(chunk, {
                status: 206,
                headers: {
                    'Content-Type': contentType,
                    'Content-Length': String(end - start + 1),
                    'Content-Range': `bytes ${start}-${end}/${totalSize}`,
                    'Accept-Ranges': 'bytes',
                    'Cache-Control': 'private, max-age=3600',
                },
            })
        }

        return new Response(file, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Content-Length': String(totalSize),
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'private, max-age=3600',
            },
        })
    })

    app.post('/recordings/:id/transcribe', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }
        if (activeJobs.has(id)) {
            return c.json({ recording: toDetail(row), alreadyRunning: true }, 202)
        }

        const body = (await c.req.json().catch(() => ({}))) as {
            diarize?: boolean
            minSpeakers?: number
            maxSpeakers?: number
            sync?: boolean
        }

        const jobOpts = {
            diarize: body.diarize !== false,
            minSpeakers: typeof body.minSpeakers === 'number' ? body.minSpeakers : undefined,
            maxSpeakers: typeof body.maxSpeakers === 'number' ? body.maxSpeakers : undefined,
        }

        if (body.sync || c.req.query('sync') === '1') {
            try {
                const updated = await runTranscriptionJob(row, jobOpts)
                return c.json({ recording: toDetail(updated) })
            } catch (err) {
                return c.json(
                    { error: err instanceof Error ? err.message : 'Transcription failed' },
                    500,
                )
            }
        }

        // Kick off async background transcription and return 202 immediately
        await database
            .update(voiceRecordings)
            .set({
                status: 'transcribing',
                errorMessage: null,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(voiceRecordings.id, id))

        void runTranscriptionJob(row, jobOpts).catch((err) => {
            console.error(`[voice] transcription failed for ${row.filename}:`, err)
        })

        const [pending] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        return c.json({ recording: toDetail(pending!) }, 202)
    })

    app.post('/recordings/:id/generate-story', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }

        const mdAbs = row.markdownRelPath ? join(audioDir, row.markdownRelPath) : null
        if (!mdAbs || !existsSync(mdAbs) || !readTextIfExists(mdAbs).trim()) {
            return c.json(
                { error: 'Transcribe the audio first before generating a story.' },
                400,
            )
        }

        if (activeStoryJobs.has(id)) {
            return c.json({ recording: toDetail(row), alreadyRunning: true }, 202)
        }

        const body = (await c.req.json().catch(() => ({}))) as {
            model?: string
            style?: VoiceStoryStyle
            instructions?: string
            sync?: boolean
        }

        const validStyles: VoiceStoryStyle[] = ['memoir', 'oral_history', 'biography']
        const style: VoiceStoryStyle = validStyles.includes(body.style as VoiceStoryStyle)
            ? (body.style as VoiceStoryStyle)
            : 'memoir'

        const jobOpts = {
            model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
            style,
            instructions:
                typeof body.instructions === 'string' && body.instructions.trim()
                    ? body.instructions.trim()
                    : undefined,
        }

        if (body.sync || c.req.query('sync') === '1') {
            try {
                const updated = await runStoryGenerationJob(row, jobOpts)
                return c.json({ recording: toDetail(updated) })
            } catch (err) {
                return c.json(
                    { error: err instanceof Error ? err.message : 'Story generation failed' },
                    500,
                )
            }
        }

        await database
            .update(voiceRecordings)
            .set({
                status: 'generating_story',
                errorMessage: null,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(voiceRecordings.id, id))

        void runStoryGenerationJob(row, jobOpts).catch((err) => {
            console.error(`[voice] story generation failed for ${row.filename}:`, err)
        })

        const [pending] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        return c.json({ recording: toDetail(pending!) }, 202)
    })

    app.patch('/recordings/:id/speakers', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }

        const body = (await c.req.json().catch(() => null)) as {
            speakerMap?: VoiceSpeakerMap
        } | null
        if (!body || !body.speakerMap || typeof body.speakerMap !== 'object') {
            return c.json({ error: 'speakerMap object is required' }, 400)
        }

        const cleanedMap: VoiceSpeakerMap = {}
        for (const [speakerId, entry] of Object.entries(body.speakerMap)) {
            if (!entry || typeof entry !== 'object') continue
            const displayName = typeof entry.displayName === 'string' ? entry.displayName.trim() : ''
            if (!displayName) continue
            cleanedMap[speakerId] = {
                displayName,
                personId: typeof entry.personId === 'string' && entry.personId.trim()
                    ? entry.personId.trim()
                    : null,
            }
        }

        ensureDirectories()
        const previousMap = row.speakerMapJson ?? {}
        const segments = readSegmentsIfExists(row.segmentsRelPath)
        const mdRel = row.markdownRelPath || `markdown/${row.slug}.md`
        const mdAbs = join(audioDir, mdRel)
        const existingMd = readTextIfExists(mdAbs)

        if (existingMd || segments.length > 0) {
            const updatedMd = applySpeakerMapToMarkdown(existingMd, previousMap, cleanedMap, {
                filename: row.filename,
                durationSec: row.durationSec,
                engine: row.engine,
                diarizeModel: row.diarizeModel,
                transcribedAt: row.transcribedAt || new Date().toISOString(),
                segments,
                speakerMap: cleanedMap,
            })
            writeFileSync(mdAbs, updatedMd, 'utf-8')
        }

        await database
            .update(voiceRecordings)
            .set({
                speakerMapJson: cleanedMap,
                markdownRelPath: existingMd || segments.length > 0 ? mdRel : row.markdownRelPath,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(voiceRecordings.id, id))

        const [updated] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        return c.json({ recording: toDetail(updated!) })
    })

    app.put('/recordings/:id/markdown', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }

        const body = (await c.req.json().catch(() => null)) as { content?: string } | null
        if (!body || typeof body.content !== 'string') {
            return c.json({ error: 'content string is required' }, 400)
        }

        ensureDirectories()
        const mdRel = row.markdownRelPath || `markdown/${row.slug}.md`
        writeFileSync(join(audioDir, mdRel), body.content, 'utf-8')

        const nextStatus = row.status === 'unprocessed' ? 'transcribed' : row.status
        await database
            .update(voiceRecordings)
            .set({
                markdownRelPath: mdRel,
                status: nextStatus,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(voiceRecordings.id, id))

        const [updated] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        return c.json({ recording: toDetail(updated!) })
    })

    app.put('/recordings/:id/story', async (c) => {
        const id = c.req.param('id')
        const [row] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        if (!row) {
            return c.json({ error: 'Recording not found' }, 404)
        }

        const body = (await c.req.json().catch(() => null)) as { content?: string } | null
        if (!body || typeof body.content !== 'string') {
            return c.json({ error: 'content string is required' }, 400)
        }

        ensureDirectories()
        const storyRel = row.storyRelPath || `stories/${row.slug}.md`
        writeFileSync(join(audioDir, storyRel), body.content, 'utf-8')

        const nextStatus =
            row.status === 'published'
                ? 'published'
                : body.content.trim().length > 0
                    ? 'story_ready'
                    : row.markdownRelPath
                        ? 'transcribed'
                        : 'unprocessed'

        await database
            .update(voiceRecordings)
            .set({
                storyRelPath: storyRel,
                status: nextStatus,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(voiceRecordings.id, id))

        const [updated] = await database
            .select()
            .from(voiceRecordings)
            .where(eq(voiceRecordings.id, id))
        return c.json({ recording: toDetail(updated!) })
    })

    return app
}
