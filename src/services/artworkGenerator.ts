import { and, desc, eq, sql } from 'drizzle-orm'
import { artworkAiMeta, artworkLookupLog, audioProfiles, entityArtwork, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { isGenericAlbumArtist, parsePathAudioFallback } from './audioMetadata'
import { computeTrackEntityIds, type ArtworkManager } from './artworkStore'
import { DEFAULT_MUSIC_LLM_MODEL } from './musicEnricher'
import { createWolfServicesClient, type WolfServicesClient } from './wolfServicesClient'

type DbClient = typeof defaultDb

export const DEFAULT_COVER_GEN_URL = (process.env.COVER_GEN_URL || 'http://127.0.0.1:7865').replace(/\/+$/, '')
export type CoverStyle = 'editorial' | 'vintage' | 'modern' | 'minimal' | 'cinematic'

const VALID_STYLES = new Set<CoverStyle>(['editorial', 'vintage', 'modern', 'minimal', 'cinematic'])

export interface CoverGenHealth {
    online: boolean
    url: string
    model: string | null
    modelLoaded: boolean
    cudaAvailable: boolean
    gpuName: string | null
    vramTotalMb: number | null
    error: string | null
}

export interface AiArtJobStatus {
    running: boolean
    phase: 'idle' | 'generating_prompts' | 'generating_images' | 'completed' | 'cancelled' | 'error'
    llmModel: string
    imageModel: string | null
    totalAlbums: number
    promptsGenerated: number
    imagesGenerated: number
    failedAlbums: number
    currentAlbum: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface AiArtGalleryItem {
    albumId: string
    artist: string
    album: string
    sampleFileId: string | null
    blobHash: string
    prompt: string
    style: string | null
    llmModel: string | null
    imageModel: string | null
    seed: number | null
    createdAt: string | null
}

export interface AlbumPromptContext {
    albumId: string
    artistId: string
    artist: string
    album: string
    year: number | null
    trackIds: string[]
    trackTitles: string[]
    genres: string[]
    moodSummaries: string[]
    avgBpm: number | null
    avgEnergy: number | null
    avgBrightness: number | null
    avgDanceability: number | null
}

export interface ArtDirectorPlan {
    prompt: string
    style: CoverStyle
}

export function buildArtDirectorPrompt(ctx: AlbumPromptContext): string {
    const lines: string[] = [
        `Artist: ${ctx.artist}`,
        `Album: ${ctx.album}`,
    ]
    if (ctx.year) lines.push(`Year: ${ctx.year}`)
    if (ctx.genres.length > 0) lines.push(`Genres: ${ctx.genres.slice(0, 8).join(', ')}`)
    if (ctx.moodSummaries.length > 0) lines.push(`Mood: ${ctx.moodSummaries[0]}`)

    const acoustics: string[] = []
    if (ctx.avgBpm !== null) acoustics.push(`tempo ~${Math.round(ctx.avgBpm)} BPM`)
    if (ctx.avgEnergy !== null) {
        acoustics.push(ctx.avgEnergy > 0.65 ? 'high energy' : ctx.avgEnergy < 0.35 ? 'calm/low energy' : 'moderate energy')
    }
    if (ctx.avgBrightness !== null) {
        acoustics.push(ctx.avgBrightness > 0.6 ? 'bright/crisp tone' : ctx.avgBrightness < 0.35 ? 'warm/dark tone' : 'balanced tone')
    }
    if (acoustics.length > 0) lines.push(`Acoustic character: ${acoustics.join(', ')}`)

    if (ctx.trackTitles.length > 0) {
        lines.push(`Track titles: ${ctx.trackTitles.slice(0, 10).join(' | ')}`)
    }

    return [
        'You are an acclaimed vinyl record sleeve art director designing an iconic square album cover.',
        'Based on the album metadata below, write a vivid, evocative visual scene description for an AI image generator.',
        '',
        'Strict rules:',
        '- NEVER include any text, letters, words, numbers, logos, signatures, or typography in the image description.',
        '- Prefer evocative environments, atmospheric landscapes, moody interiors, architecture, weather, dramatic lighting, silhouettes, or abstract art/print textures over close-ups of intricate mechanical objects (like musical instruments, fingers/hands, or bicycles).',
        '- Describe a cohesive visual subject, artistic medium (e.g., oil painting, analog 35mm film photography, woodblock print, mid-century geometric collage, textured lithograph), lighting, and color palette tailored to the era and mood.',
        '- Compose the focal point slightly above center so the lower quarter has cleaner negative space.',
        '- Return ONLY valid JSON with two keys: "prompt" (1-2 vivid sentences, max 65 words) and "style" (one of: "editorial", "vintage", "modern", "minimal", "cinematic").',
        '',
        ...lines,
    ].join('\n')
}

export function parseArtDirectorResponse(raw: string, ctx: AlbumPromptContext): ArtDirectorPlan {
    const fallbackPrompt = [
        `Evocative square vinyl album cover artwork inspired by ${ctx.genres[0] || 'eclectic'} music`,
        ctx.year ? `from the ${Math.floor(ctx.year / 10) * 10}s` : '',
        ctx.moodSummaries[0] ? `capturing ${ctx.moodSummaries[0]}` : `evoking "${ctx.album}"`,
        'rich analog texture, dramatic lighting, artistic composition with clean negative space at the bottom, no text, no letters, no words',
    ].filter(Boolean).join(', ')

    try {
        const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')
        const parsed = JSON.parse(cleaned) as { prompt?: unknown; style?: unknown }
        const rawPrompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : ''
        const rawStyle = typeof parsed.style === 'string' ? parsed.style.trim().toLowerCase() as CoverStyle : 'editorial'
        const style: CoverStyle = VALID_STYLES.has(rawStyle) ? rawStyle : 'editorial'
        if (rawPrompt.length >= 12) {
            const safePrompt = /no\s+text|textless/i.test(rawPrompt)
                ? rawPrompt
                : `${rawPrompt}, no text, no letters, no words`
            return { prompt: safePrompt.slice(0, 600), style }
        }
    } catch {
        // Fall through to deterministic fallback prompt
    }

    return { prompt: fallbackPrompt, style: ctx.year && ctx.year < 1985 ? 'vintage' : 'editorial' }
}

export function createArtworkGenerator(
    db: DbClient,
    artwork: ArtworkManager,
    options: {
        userId?: string
        ollamaBaseUrl?: string
        coverGenUrl?: string
        fetchImpl?: typeof fetch
        wolfServices?: WolfServicesClient
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const ollamaBaseUrl = (options.ollamaBaseUrl || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '')
    const coverGenUrl = (options.coverGenUrl || DEFAULT_COVER_GEN_URL).replace(/\/+$/, '')
    const fetchFn = options.fetchImpl ?? fetch
    const wolfServices = options.wolfServices ?? createWolfServicesClient()

    let abortController: AbortController | null = null

    const status: AiArtJobStatus = {
        running: false,
        phase: 'idle',
        llmModel: DEFAULT_MUSIC_LLM_MODEL,
        imageModel: null,
        totalAlbums: 0,
        promptsGenerated: 0,
        imagesGenerated: 0,
        failedAlbums: 0,
        currentAlbum: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    async function checkHealth(): Promise<CoverGenHealth> {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 3000)
        try {
            const res = await fetchFn(`${coverGenUrl}/health`, { signal: controller.signal })
            if (!res.ok) {
                return {
                    online: false,
                    url: coverGenUrl,
                    model: null,
                    modelLoaded: false,
                    cudaAvailable: false,
                    gpuName: null,
                    vramTotalMb: null,
                    error: `HTTP ${res.status}`,
                }
            }
            const data = await res.json() as Partial<CoverGenHealth>
            return {
                online: true,
                url: coverGenUrl,
                model: data.model ?? null,
                modelLoaded: Boolean(data.modelLoaded),
                cudaAvailable: Boolean(data.cudaAvailable),
                gpuName: data.gpuName ?? null,
                vramTotalMb: typeof data.vramTotalMb === 'number' ? data.vramTotalMb : null,
                error: null,
            }
        } catch (err) {
            return {
                online: false,
                url: coverGenUrl,
                model: null,
                modelLoaded: false,
                cudaAvailable: false,
                gpuName: null,
                vramTotalMb: null,
                error: err instanceof Error ? err.message : 'Service unreachable',
            }
        } finally {
            clearTimeout(timer)
        }
    }

    async function unloadGeneratorModel(): Promise<void> {
        try {
            await fetchFn(`${coverGenUrl}/unload`, { method: 'POST' })
        } catch {
            // Best-effort VRAM release
        }
    }

    async function loadAlbumContexts(filterAlbumIds?: Set<string>): Promise<Map<string, AlbumPromptContext>> {
        const rows = await db
            .select({
                id: mediaFiles.id,
                relativePath: mediaFiles.relativePath,
                filename: mediaFiles.filename,
                audioTitle: mediaFiles.audioTitle,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
                audioYear: mediaFiles.audioYear,
                genres: audioProfiles.genres,
                moodSummary: audioProfiles.moodSummary,
                bpm: audioProfiles.bpm,
                energy: audioProfiles.energy,
                brightness: audioProfiles.brightness,
                danceability: audioProfiles.danceability,
            })
            .from(mediaFiles)
            .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        const grouped = new Map<string, {
            ctx: AlbumPromptContext
            genreSet: Set<string>
            moodSet: Set<string>
            bpms: number[]
            energies: number[]
            brightnesses: number[]
            danceabilities: number[]
        }>()

        for (const row of rows) {
            const { albumId, artistId } = computeTrackEntityIds(row)
            if (filterAlbumIds && !filterAlbumIds.has(albumId)) continue

            const { fallbackTitle, fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
            const artist = (!isGenericAlbumArtist(row.audioAlbumArtist) ? row.audioAlbumArtist?.trim() : null)
                || row.audioArtist?.trim()
                || fallbackArtist
                || 'Unknown Artist'
            const album = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
            const title = row.audioTitle?.trim() || fallbackTitle

            let entry = grouped.get(albumId)
            if (!entry) {
                entry = {
                    ctx: {
                        albumId,
                        artistId,
                        artist,
                        album,
                        year: row.audioYear ?? null,
                        trackIds: [],
                        trackTitles: [],
                        genres: [],
                        moodSummaries: [],
                        avgBpm: null,
                        avgEnergy: null,
                        avgBrightness: null,
                        avgDanceability: null,
                    },
                    genreSet: new Set(),
                    moodSet: new Set(),
                    bpms: [],
                    energies: [],
                    brightnesses: [],
                    danceabilities: [],
                }
                grouped.set(albumId, entry)
            }

            entry.ctx.trackIds.push(row.id)
            if (title) entry.ctx.trackTitles.push(title)
            if (!entry.ctx.year && row.audioYear) entry.ctx.year = row.audioYear
            if (Array.isArray(row.genres)) {
                for (const g of row.genres) {
                    if (typeof g === 'string' && g.trim()) entry.genreSet.add(g.trim())
                }
            }
            if (row.moodSummary?.trim()) entry.moodSet.add(row.moodSummary.trim())
            if (typeof row.bpm === 'number' && Number.isFinite(row.bpm)) entry.bpms.push(row.bpm)
            if (typeof row.energy === 'number' && Number.isFinite(row.energy)) entry.energies.push(row.energy)
            if (typeof row.brightness === 'number' && Number.isFinite(row.brightness)) entry.brightnesses.push(row.brightness)
            if (typeof row.danceability === 'number' && Number.isFinite(row.danceability)) entry.danceabilities.push(row.danceability)
        }

        const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null)
        const result = new Map<string, AlbumPromptContext>()
        for (const [albumId, entry] of grouped.entries()) {
            entry.ctx.genres = [...entry.genreSet]
            entry.ctx.moodSummaries = [...entry.moodSet]
            entry.ctx.avgBpm = avg(entry.bpms)
            entry.ctx.avgEnergy = avg(entry.energies)
            entry.ctx.avgBrightness = avg(entry.brightnesses)
            entry.ctx.avgDanceability = avg(entry.danceabilities)
            result.set(albumId, entry.ctx)
        }
        return result
    }

    async function generatePromptWithOllama(
        ctx: AlbumPromptContext,
        llmModel: string,
        keepAlive: string | number,
        signal?: AbortSignal,
    ): Promise<ArtDirectorPlan> {
        const prompt = buildArtDirectorPrompt(ctx)
        try {
            const res = await fetchFn(`${ollamaBaseUrl}/api/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: llmModel,
                    prompt,
                    format: 'json',
                    stream: false,
                    keep_alive: keepAlive,
                }),
                signal,
            })
            if (!res.ok) {
                return parseArtDirectorResponse('', ctx)
            }
            const data = await res.json() as { response?: string }
            return parseArtDirectorResponse(data.response || '', ctx)
        } catch {
            return parseArtDirectorResponse('', ctx)
        }
    }

    async function renderImageWithCoverGen(
        ctx: AlbumPromptContext,
        plan: ArtDirectorPlan,
        opts: { seed?: number; overlayText: boolean; watermark: boolean },
        signal?: AbortSignal,
    ): Promise<{ bytes: Uint8Array; seed: number | null; imageModel: string | null }> {
        const res = await fetchFn(`${coverGenUrl}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt: plan.prompt,
                title: ctx.album,
                artist: ctx.artist,
                year: ctx.year,
                style: plan.style,
                seed: opts.seed ?? null,
                width: 1024,
                height: 1024,
                overlay_text: opts.overlayText,
                watermark: opts.watermark,
            }),
            signal,
        })
        if (!res.ok) {
            const detail = await res.text().catch(() => `HTTP ${res.status}`)
            throw new Error(`Cover generator failed (${res.status}): ${detail.slice(0, 200)}`)
        }
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (bytes.byteLength < 1024) {
            throw new Error('Cover generator returned an empty or invalid image')
        }
        const seedHeader = res.headers.get('x-seed')
        const parsedSeed = seedHeader ? Number.parseInt(seedHeader, 10) : null
        const seed = parsedSeed !== null && Number.isFinite(parsedSeed) ? parsedSeed : null
        const imageModel = res.headers.get('x-model') || null
        return { bytes, seed, imageModel }
    }

    async function persistGeneratedCover(
        ctx: AlbumPromptContext,
        plan: ArtDirectorPlan,
        rendered: { bytes: Uint8Array; seed: number | null; imageModel: string | null },
        llmModel: string,
        opts: { overwriteExistingTracks: boolean; prewarmThumbnails: boolean },
        signal?: AbortSignal,
    ): Promise<string> {
        const stored = await artwork.storeBlob(rendered.bytes, 'image/jpeg', 'ai')

        await artwork.linkEntityArtwork('album', ctx.albumId, stored.hash, 'ai', {
            role: 'cover',
            respectLock: true,
            overwriteExisting: true,
        })

        for (const trackId of ctx.trackIds) {
            await artwork.linkEntityArtwork('track', trackId, stored.hash, 'ai', {
                role: 'cover',
                respectLock: true,
                overwriteExisting: opts.overwriteExistingTracks,
            })
        }

        await artwork.linkEntityArtwork('artist', ctx.artistId, stored.hash, 'ai', {
            role: 'cover',
            respectLock: true,
            overwriteExisting: false,
        })

        await db
            .insert(artworkAiMeta)
            .values({
                blobHash: stored.hash,
                albumId: ctx.albumId,
                artist: ctx.artist,
                album: ctx.album,
                prompt: plan.prompt,
                style: plan.style,
                llmModel,
                imageModel: rendered.imageModel,
                seed: rendered.seed,
            })
            .onConflictDoUpdate({
                target: artworkAiMeta.blobHash,
                set: {
                    albumId: ctx.albumId,
                    artist: ctx.artist,
                    album: ctx.album,
                    prompt: plan.prompt,
                    style: plan.style,
                    llmModel,
                    imageModel: rendered.imageModel,
                    seed: rendered.seed,
                },
            })

        const lookupId = `album:${ctx.albumId}`
        const displayName = `${ctx.artist} — ${ctx.album}`
        const now = new Date().toISOString()
        await db
            .insert(artworkLookupLog)
            .values({
                id: lookupId,
                entityType: 'album',
                entityId: ctx.albumId,
                displayName,
                status: 'found',
                source: 'ai',
                errorMessage: null,
                attemptedAt: now,
            })
            .onConflictDoUpdate({
                target: artworkLookupLog.id,
                set: {
                    displayName,
                    status: 'found',
                    source: 'ai',
                    errorMessage: null,
                    attemptedAt: now,
                },
            })

        if (opts.prewarmThumbnails) {
            await artwork.prewarmBlobThumbnails(stored.hash, stored.ext, stored.width, stored.height, signal)
        }

        return stored.hash
    }

    async function collectTargetAlbums(opts: { force: boolean; limit?: number }): Promise<AlbumPromptContext[]> {
        const [allContexts, existingAlbumCovers, notFoundRows] = await Promise.all([
            loadAlbumContexts(),
            db
                .select({
                    entityId: entityArtwork.entityId,
                    source: entityArtwork.source,
                    isLocked: entityArtwork.isLocked,
                })
                .from(entityArtwork)
                .where(and(eq(entityArtwork.entityType, 'album'), eq(entityArtwork.role, 'cover'))),
            db
                .select({ entityId: artworkLookupLog.entityId })
                .from(artworkLookupLog)
                .where(and(eq(artworkLookupLog.entityType, 'album'), eq(artworkLookupLog.status, 'not_found'))),
        ])

        const coverByAlbum = new Map(existingAlbumCovers.map((r) => [r.entityId, r]))
        const notFoundSet = new Set(notFoundRows.map((r) => r.entityId))

        const targets: AlbumPromptContext[] = []
        for (const ctx of allContexts.values()) {
            if (ctx.album.toLowerCase() === 'unknown album') continue
            const existing = coverByAlbum.get(ctx.albumId)
            if (existing?.isLocked) continue

            if (opts.force) {
                // With force: target missing albums AND previously AI-generated albums
                if (!existing || existing.source === 'ai') {
                    targets.push(ctx)
                }
            } else {
                // Default: prioritize unfindable albums from Phase 5b, plus any album still without cover art
                if (!existing && (notFoundSet.size === 0 || notFoundSet.has(ctx.albumId))) {
                    targets.push(ctx)
                }
            }
        }

        targets.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album))
        if (opts.limit && opts.limit > 0) {
            return targets.slice(0, opts.limit)
        }
        return targets
    }

    async function runBatch(
        opts: {
            llmModel: string
            force: boolean
            limit?: number
            overlayText: boolean
            watermark: boolean
            prewarmThumbnails: boolean
        },
        signal: AbortSignal,
    ) {
        try {
            await wolfServices.withServiceLease(
                'cover-gen',
                { owner: 'wolfdrive:cover-gen-batch', ttlMs: 30 * 60 * 1000, wait: true },
                async () => {
                    const health = await checkHealth()
                    if (!health.online) {
                        throw new Error(`Local cover generator is offline at ${coverGenUrl} (${health.error || 'unreachable'}). Start services/cover-gen/server.py first.`)
                    }
                    status.imageModel = health.model

                    const targets = await collectTargetAlbums({ force: opts.force, limit: opts.limit })
                    status.totalAlbums = targets.length

                    if (targets.length === 0) {
                        status.phase = 'completed'
                        return
                    }

                    // Pass 1: Generate all art-director prompts with Ollama, unloading Ollama on the final item
                    // so the full 16GB VRAM is available for Pass 2 diffusion.
                    status.phase = 'generating_prompts'
                    const planned: { ctx: AlbumPromptContext; plan: ArtDirectorPlan }[] = []

                    for (let i = 0; i < targets.length; i++) {
                        if (signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                        const ctx = targets[i]!
                        const isLast = i === targets.length - 1
                        status.currentAlbum = `${ctx.artist} — ${ctx.album}`
                        const plan = await generatePromptWithOllama(ctx, opts.llmModel, isLast ? 0 : '2m', signal)
                        planned.push({ ctx, plan })
                        status.promptsGenerated += 1
                    }

                    // Pass 2: Render all images + Pillow overlays sequentially on the GPU
                    status.phase = 'generating_images'
                    for (const { ctx, plan } of planned) {
                        if (signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                        status.currentAlbum = `${ctx.artist} — ${ctx.album}`
                        try {
                            const rendered = await renderImageWithCoverGen(
                                ctx,
                                plan,
                                { overlayText: opts.overlayText, watermark: opts.watermark },
                                signal,
                            )
                            if (rendered.imageModel) status.imageModel = rendered.imageModel
                            await persistGeneratedCover(
                                ctx,
                                plan,
                                rendered,
                                opts.llmModel,
                                {
                                    overwriteExistingTracks: opts.force,
                                    prewarmThumbnails: opts.prewarmThumbnails,
                                },
                                signal,
                            )
                            status.imagesGenerated += 1
                        } catch (err) {
                            status.failedAlbums += 1
                            status.lastError = err instanceof Error ? err.message : String(err)
                        }
                    }

                    await unloadGeneratorModel()
                    status.phase = 'completed'
                },
            )
        } catch (err) {
            status.phase = 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
        } finally {
            status.running = false
            status.currentAlbum = null
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    async function regenerateAlbum(opts: {
        albumId: string
        customPrompt?: string | null
        style?: CoverStyle
        llmModel?: string
        seed?: number
        overlayText?: boolean
        watermark?: boolean
    }): Promise<{ blobHash: string; prompt: string; style: CoverStyle; seed: number | null; imageModel: string | null }> {
        const contexts = await loadAlbumContexts(new Set([opts.albumId]))
        const ctx = contexts.get(opts.albumId)
        if (!ctx) {
            throw new Error(`Album ${opts.albumId} not found in library`)
        }

        const llmModel = opts.llmModel?.trim() || DEFAULT_MUSIC_LLM_MODEL
        const customPrompt = opts.customPrompt?.trim()
        const plan: ArtDirectorPlan = customPrompt
            ? { prompt: customPrompt, style: opts.style && VALID_STYLES.has(opts.style) ? opts.style : 'editorial' }
            : await generatePromptWithOllama(ctx, llmModel, 0)

        const rendered = await wolfServices.withServiceLease(
            'cover-gen',
            { owner: 'wolfdrive:cover-gen-single', ttlMs: 5 * 60 * 1000, wait: true },
            () =>
                renderImageWithCoverGen(ctx, plan, {
                    seed: opts.seed,
                    overlayText: opts.overlayText ?? true,
                    watermark: opts.watermark ?? true,
                }),
        )

        // Replace AI art on album + any tracks that currently have AI or no art
        for (const trackId of ctx.trackIds) {
            await artwork.unlinkEntityArtwork('track', trackId, { role: 'cover', onlySource: 'ai' })
        }

        const blobHash = await persistGeneratedCover(ctx, plan, rendered, llmModel, {
            overwriteExistingTracks: false,
            prewarmThumbnails: true,
        })

        return {
            blobHash,
            prompt: plan.prompt,
            style: plan.style,
            seed: rendered.seed,
            imageModel: rendered.imageModel,
        }
    }

    async function replaceWithUpload(opts: {
        albumId: string
        bytes: Uint8Array
        mimeType?: string | null
    }): Promise<{ blobHash: string; trackCount: number }> {
        const contexts = await loadAlbumContexts(new Set([opts.albumId]))
        const ctx = contexts.get(opts.albumId)
        if (!ctx) {
            throw new Error(`Album ${opts.albumId} not found in library`)
        }

        const stored = await artwork.storeBlob(opts.bytes, opts.mimeType, 'upload')
        await artwork.linkEntityArtwork('album', ctx.albumId, stored.hash, 'upload', {
            role: 'cover',
            respectLock: false,
            overwriteExisting: true,
            isLocked: true,
        })

        for (const trackId of ctx.trackIds) {
            await artwork.linkEntityArtwork('track', trackId, stored.hash, 'upload', {
                role: 'cover',
                respectLock: false,
                overwriteExisting: true,
                isLocked: true,
            })
        }

        const lookupId = `album:${ctx.albumId}`
        const displayName = `${ctx.artist} — ${ctx.album}`
        const now = new Date().toISOString()
        await db
            .insert(artworkLookupLog)
            .values({
                id: lookupId,
                entityType: 'album',
                entityId: ctx.albumId,
                displayName,
                status: 'found',
                source: 'upload',
                errorMessage: null,
                attemptedAt: now,
            })
            .onConflictDoUpdate({
                target: artworkLookupLog.id,
                set: {
                    displayName,
                    status: 'found',
                    source: 'upload',
                    errorMessage: null,
                    attemptedAt: now,
                },
            })

        await artwork.prewarmBlobThumbnails(stored.hash, stored.ext, stored.width, stored.height)
        return { blobHash: stored.hash, trackCount: ctx.trackIds.length }
    }

    async function removeAiArt(albumId: string): Promise<{ removed: boolean }> {
        const contexts = await loadAlbumContexts(new Set([albumId]))
        const ctx = contexts.get(albumId)

        await artwork.unlinkEntityArtwork('album', albumId, { role: 'cover', onlySource: 'ai' })
        if (ctx) {
            for (const trackId of ctx.trackIds) {
                await artwork.unlinkEntityArtwork('track', trackId, { role: 'cover', onlySource: 'ai' })
            }
            const lookupId = `album:${albumId}`
            await db
                .update(artworkLookupLog)
                .set({
                    status: 'not_found',
                    source: null,
                    attemptedAt: new Date().toISOString(),
                })
                .where(eq(artworkLookupLog.id, lookupId))
        }
        return { removed: true }
    }

    async function listAiArt(opts: { query?: string; limit?: number; offset?: number } = {}): Promise<{
        total: number
        items: AiArtGalleryItem[]
    }> {
        const query = (opts.query || '').trim().toLowerCase()
        const limit = Math.min(Math.max(opts.limit ?? 60, 1), 200)
        const offset = Math.max(opts.offset ?? 0, 0)

        const [rows, audioRows] = await Promise.all([
            db
                .select({
                    albumId: entityArtwork.entityId,
                    blobHash: entityArtwork.blobHash,
                    updatedAt: entityArtwork.updatedAt,
                    artist: artworkAiMeta.artist,
                    album: artworkAiMeta.album,
                    prompt: artworkAiMeta.prompt,
                    style: artworkAiMeta.style,
                    llmModel: artworkAiMeta.llmModel,
                    imageModel: artworkAiMeta.imageModel,
                    seed: artworkAiMeta.seed,
                    createdAt: artworkAiMeta.createdAt,
                })
                .from(entityArtwork)
                .leftJoin(artworkAiMeta, eq(artworkAiMeta.blobHash, entityArtwork.blobHash))
                .where(and(
                    eq(entityArtwork.entityType, 'album'),
                    eq(entityArtwork.role, 'cover'),
                    eq(entityArtwork.source, 'ai'),
                ))
                .orderBy(desc(entityArtwork.updatedAt)),
            db
                .select({
                    id: mediaFiles.id,
                    relativePath: mediaFiles.relativePath,
                    filename: mediaFiles.filename,
                    audioArtist: mediaFiles.audioArtist,
                    audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    audioAlbum: mediaFiles.audioAlbum,
                })
                .from(mediaFiles)
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio'))),
        ])

        const sampleByAlbum = new Map<string, string>()
        for (const row of audioRows) {
            const { albumId } = computeTrackEntityIds(row)
            if (!sampleByAlbum.has(albumId)) sampleByAlbum.set(albumId, row.id)
        }

        const mapped: AiArtGalleryItem[] = rows.map((r) => ({
            albumId: r.albumId,
            artist: r.artist || 'Unknown Artist',
            album: r.album || 'Unknown Album',
            sampleFileId: sampleByAlbum.get(r.albumId) ?? null,
            blobHash: r.blobHash,
            prompt: r.prompt || '',
            style: r.style ?? null,
            llmModel: r.llmModel ?? null,
            imageModel: r.imageModel ?? null,
            seed: r.seed ?? null,
            createdAt: r.createdAt ?? r.updatedAt ?? null,
        }))

        const filtered = query
            ? mapped.filter((item) =>
                item.artist.toLowerCase().includes(query)
                || item.album.toLowerCase().includes(query)
                || item.prompt.toLowerCase().includes(query)
                || (item.style || '').toLowerCase().includes(query),
            )
            : mapped

        return {
            total: filtered.length,
            items: filtered.slice(offset, offset + limit),
        }
    }

    async function getAiArtCount(): Promise<number> {
        const [row] = await db
            .select({ count: sql<number>`count(*)` })
            .from(entityArtwork)
            .where(and(
                eq(entityArtwork.entityType, 'album'),
                eq(entityArtwork.role, 'cover'),
                eq(entityArtwork.source, 'ai'),
            ))
        return Number(row?.count ?? 0)
    }

    function resetStatus(llmModel: string) {
        status.running = true
        status.phase = 'generating_prompts'
        status.llmModel = llmModel
        status.imageModel = null
        status.totalAlbums = 0
        status.promptsGenerated = 0
        status.imagesGenerated = 0
        status.failedAlbums = 0
        status.currentAlbum = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null
    }

    function getStatus(): AiArtJobStatus {
        return { ...status }
    }

    function cancel(): AiArtJobStatus {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort()
        }
        return getStatus()
    }

    function start(opts: {
        llmModel?: string
        force?: boolean
        limit?: number
        overlayText?: boolean
        watermark?: boolean
        prewarmThumbnails?: boolean
    } = {}): { started: boolean; status: AiArtJobStatus } {
        if (status.running) {
            return { started: false, status: getStatus() }
        }
        const llmModel = opts.llmModel?.trim() || DEFAULT_MUSIC_LLM_MODEL
        abortController = new AbortController()
        resetStatus(llmModel)
        void runBatch(
            {
                llmModel,
                force: Boolean(opts.force),
                limit: opts.limit,
                overlayText: opts.overlayText ?? true,
                watermark: opts.watermark ?? true,
                prewarmThumbnails: opts.prewarmThumbnails ?? true,
            },
            abortController.signal,
        )
        return { started: true, status: getStatus() }
    }

    return {
        coverGenUrl,
        checkHealth,
        start,
        cancel,
        getStatus,
        getAiArtCount,
        listAiArt,
        regenerateAlbum,
        replaceWithUpload,
        removeAiArt,
        runSync: async (opts: {
            llmModel?: string
            force?: boolean
            limit?: number
            overlayText?: boolean
            watermark?: boolean
            prewarmThumbnails?: boolean
        } = {}) => {
            const controller = new AbortController()
            const llmModel = opts.llmModel?.trim() || DEFAULT_MUSIC_LLM_MODEL
            resetStatus(llmModel)
            await runBatch(
                {
                    llmModel,
                    force: Boolean(opts.force),
                    limit: opts.limit,
                    overlayText: opts.overlayText ?? true,
                    watermark: opts.watermark ?? true,
                    prewarmThumbnails: opts.prewarmThumbnails ?? true,
                },
                controller.signal,
            )
            return getStatus()
        },
    }
}

export type ArtworkGenerator = ReturnType<typeof createArtworkGenerator>
