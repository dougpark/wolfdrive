import { and, eq, sql } from 'drizzle-orm'
import { artistMbSync, artistRelations, audioProfiles, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { normalizeGenres } from './musicEnricher'

type DbClient = typeof defaultDb

const MUSICBRAINZ_USER_AGENT = 'WolfDrive/1.0 (https://github.com/dougpark/wolfdrive)'
const DEFAULT_RATE_LIMIT_MS = 3000
const MAX_RETRY_ATTEMPTS = 5
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

const RELATION_WEIGHTS: Record<string, number> = {
    'member of band': 1.0,
    collaboration: 0.9,
    subgroup: 0.85,
    founder: 0.8,
    'supporting musician': 0.65,
    'instrumental supporting musician': 0.65,
    'vocal supporting musician': 0.65,
    producer: 0.6,
    remix: 0.6,
    'is person': 0.5,
    tribute: 0.5,
    teacher: 0.45,
    'married': 0.35,
}

export function weightForRelationType(type: string): number {
    return RELATION_WEIGHTS[type.trim().toLowerCase()] ?? 0.4
}

export interface MusicBrainzSyncStatus {
    running: boolean
    phase: 'idle' | 'syncing' | 'completed' | 'cancelled' | 'error'
    totalArtists: number
    processedArtists: number
    relationsFound: number
    currentArtist: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface MusicBrainzGraphStats {
    uniqueMbArtists: number
    syncedArtists: number
    artistRelationCount: number
    libraryConnectedRelations: number
}

interface MbArtistResponse {
    id?: string
    name?: string
    relations?: {
        type?: string
        'target-type'?: string
        artist?: {
            id?: string
            name?: string
        }
    }[]
    genres?: { name?: string; count?: number }[]
    tags?: { name?: string; count?: number }[]
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve()
            return
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        const onAbort = () => {
            clearTimeout(timer)
            resolve()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

export function createMusicBrainzSyncer(
    db: DbClient,
    options: {
        userId?: string
        rateLimitMs?: number
        retryBaseMs?: number
        fetchImpl?: typeof fetch
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const rateLimitMs = options.rateLimitMs ?? DEFAULT_RATE_LIMIT_MS
    const retryBaseMs = options.retryBaseMs ?? 2000
    const fetchFn = options.fetchImpl ?? fetch
    let abortController: AbortController | null = null

    const status: MusicBrainzSyncStatus = {
        running: false,
        phase: 'idle',
        totalArtists: 0,
        processedArtists: 0,
        relationsFound: 0,
        currentArtist: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function getStatus(): MusicBrainzSyncStatus {
        return { ...status }
    }

    async function getGraphStats(): Promise<MusicBrainzGraphStats> {
        const [mbRows, syncedRows, relRows] = await Promise.all([
            db
                .select({ mbArtistId: audioProfiles.mbArtistId })
                .from(audioProfiles)
                .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
                .where(and(
                    eq(mediaFiles.userId, userId),
                    eq(mediaFiles.mediaCategory, 'audio'),
                    sql`${audioProfiles.mbArtistId} IS NOT NULL`,
                )),
            db.select({ mbArtistId: artistMbSync.mbArtistId }).from(artistMbSync),
            db.select({ sourceMbid: artistRelations.sourceMbid, targetMbid: artistRelations.targetMbid }).from(artistRelations),
        ])

        const libraryMbids = new Set(mbRows.map((r) => r.mbArtistId!).filter(Boolean))
        const syncedInLibrary = syncedRows.filter((r) => libraryMbids.has(r.mbArtistId)).length
        const libraryConnectedRelations = relRows.filter(
            (r) => libraryMbids.has(r.sourceMbid) && libraryMbids.has(r.targetMbid),
        ).length

        return {
            uniqueMbArtists: libraryMbids.size,
            syncedArtists: syncedInLibrary,
            artistRelationCount: relRows.length,
            libraryConnectedRelations,
        }
    }

    async function runSync(params: { force: boolean }) {
        const controller = new AbortController()
        abortController = controller

        status.running = true
        status.phase = 'syncing'
        status.totalArtists = 0
        status.processedArtists = 0
        status.relationsFound = 0
        status.currentArtist = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null

        try {
            const [mbRows, syncedRows] = await Promise.all([
                db
                    .select({
                        mbArtistId: audioProfiles.mbArtistId,
                        audioArtist: mediaFiles.audioArtist,
                        audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    })
                    .from(audioProfiles)
                    .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
                    .where(and(
                        eq(mediaFiles.userId, userId),
                        eq(mediaFiles.mediaCategory, 'audio'),
                        sql`${audioProfiles.mbArtistId} IS NOT NULL`,
                    )),
                db.select({ mbArtistId: artistMbSync.mbArtistId }).from(artistMbSync),
            ])

            const artistNameByMbid = new Map<string, string>()
            for (const row of mbRows) {
                const mbid = row.mbArtistId?.trim()
                if (!mbid) continue
                if (!artistNameByMbid.has(mbid)) {
                    artistNameByMbid.set(mbid, row.audioArtist?.trim() || row.audioAlbumArtist?.trim() || mbid)
                }
            }

            const syncedSet = new Set(syncedRows.map((r) => r.mbArtistId))
            const allMbids = [...artistNameByMbid.keys()]
            status.totalArtists = allMbids.length

            const toFetch: string[] = []
            for (const mbid of allMbids) {
                if (!params.force && syncedSet.has(mbid)) {
                    status.processedArtists++
                } else {
                    toFetch.push(mbid)
                }
            }

            let lastRequestAt = 0

            for (const mbid of toFetch) {
                if (controller.signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }

                const displayName = artistNameByMbid.get(mbid) || mbid
                status.currentArtist = displayName

                const url = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(mbid)}?inc=artist-rels+genres+tags&fmt=json`
                let res: Response | null = null

                for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
                    // Respect MusicBrainz 1 req/sec rate limit
                    const elapsed = Date.now() - lastRequestAt
                    if (lastRequestAt > 0 && elapsed < rateLimitMs) {
                        await abortableSleep(rateLimitMs - elapsed, controller.signal)
                        if (controller.signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                    }
                    lastRequestAt = Date.now()

                    try {
                        res = await fetchFn(url, {
                            headers: {
                                'User-Agent': MUSICBRAINZ_USER_AGENT,
                                Accept: 'application/json',
                            },
                            signal: controller.signal,
                        })
                    } catch (err) {
                        if (controller.signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                        if (attempt === MAX_RETRY_ATTEMPTS) throw err
                        const backoffMs = retryBaseMs * Math.pow(2, attempt)
                        status.currentArtist = `${displayName} (retrying after network error...)`
                        await abortableSleep(backoffMs, controller.signal)
                        continue
                    }

                    if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_RETRY_ATTEMPTS) {
                        break
                    }

                    const retryAfterSec = Number(res.headers.get('retry-after'))
                    const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                        ? retryAfterSec * 1000
                        : retryBaseMs * Math.pow(2, attempt)
                    status.currentArtist = `${displayName} (HTTP ${res.status}, retrying in ${Math.max(1, Math.round(backoffMs / 1000))}s...)`
                    await abortableSleep(backoffMs, controller.signal)
                    if (controller.signal.aborted) {
                        status.phase = 'cancelled'
                        return
                    }
                }

                if (!res) continue

                if (res.status === 404 || res.status === 400) {
                    // Record as synced with 0 relations so we don't keep retrying stale/malformed MBIDs
                    await db
                        .insert(artistMbSync)
                        .values({
                            mbArtistId: mbid,
                            artistName: artistNameByMbid.get(mbid) || null,
                            relationCount: 0,
                            genres: [],
                            syncedAt: new Date().toISOString(),
                        })
                        .onConflictDoUpdate({
                            target: artistMbSync.mbArtistId,
                            set: { relationCount: 0, syncedAt: new Date().toISOString() },
                        })
                    status.processedArtists++
                    continue
                }

                if (!res.ok) {
                    throw new Error(`MusicBrainz HTTP ${res.status} for ${mbid}`)
                }

                const payload = await res.json() as MbArtistResponse
                const artistName = payload.name?.trim() || artistNameByMbid.get(mbid) || mbid

                const rawGenres = [
                    ...(payload.genres ?? []).filter((g) => (g.count ?? 1) > 0).map((g) => g.name || ''),
                    ...(payload.tags ?? []).filter((t) => (t.count ?? 0) >= 2).map((t) => t.name || ''),
                ].filter(Boolean)
                const mergedCommunityGenres = normalizeGenres(rawGenres).slice(0, 6)

                const edges: { targetMbid: string; targetName: string | null; relationType: string; weight: number }[] = []
                const seenEdge = new Set<string>()
                for (const rel of payload.relations ?? []) {
                    if (rel['target-type'] !== 'artist') continue
                    const targetMbid = rel.artist?.id?.trim()
                    const relationType = rel.type?.trim().toLowerCase()
                    if (!targetMbid || !relationType || targetMbid === mbid) continue
                    const edgeKey = `${targetMbid}::${relationType}`
                    if (seenEdge.has(edgeKey)) continue
                    seenEdge.add(edgeKey)
                    edges.push({
                        targetMbid,
                        targetName: rel.artist?.name?.trim() || null,
                        relationType,
                        weight: weightForRelationType(relationType),
                    })
                }

                const now = new Date().toISOString()
                db.transaction((tx) => {
                    for (const edge of edges) {
                        tx.insert(artistRelations)
                            .values({
                                id: `ar_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                                sourceMbid: mbid,
                                targetMbid: edge.targetMbid,
                                targetName: edge.targetName,
                                relationType: edge.relationType,
                                weight: edge.weight,
                                updatedAt: now,
                            })
                            .onConflictDoUpdate({
                                target: [artistRelations.sourceMbid, artistRelations.targetMbid, artistRelations.relationType],
                                set: { targetName: edge.targetName, weight: edge.weight, updatedAt: now },
                            })
                            .run()

                        // Store symmetric reverse edge so lookups from either artist work in O(1)
                        tx.insert(artistRelations)
                            .values({
                                id: `ar_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                                sourceMbid: edge.targetMbid,
                                targetMbid: mbid,
                                targetName: artistName,
                                relationType: edge.relationType,
                                weight: edge.weight,
                                updatedAt: now,
                            })
                            .onConflictDoUpdate({
                                target: [artistRelations.sourceMbid, artistRelations.targetMbid, artistRelations.relationType],
                                set: { targetName: artistName, weight: edge.weight, updatedAt: now },
                            })
                            .run()
                    }

                    tx.insert(artistMbSync)
                        .values({
                            mbArtistId: mbid,
                            artistName,
                            relationCount: edges.length,
                            genres: mergedCommunityGenres,
                            syncedAt: now,
                        })
                        .onConflictDoUpdate({
                            target: artistMbSync.mbArtistId,
                            set: {
                                artistName,
                                relationCount: edges.length,
                                genres: mergedCommunityGenres,
                                syncedAt: now,
                            },
                        })
                        .run()

                    // Enrich genres on tracks belonging to this MBID with MusicBrainz community genres
                    if (mergedCommunityGenres.length > 0) {
                        const matchingProfiles = tx
                            .select({ fileId: audioProfiles.fileId, genres: audioProfiles.genres })
                            .from(audioProfiles)
                            .where(eq(audioProfiles.mbArtistId, mbid))
                            .all()
                        for (const prof of matchingProfiles) {
                            const combined = normalizeGenres([...(prof.genres ?? []), ...mergedCommunityGenres])
                            tx.update(audioProfiles)
                                .set({ genres: combined, updatedAt: now })
                                .where(eq(audioProfiles.fileId, prof.fileId))
                                .run()
                        }
                    }
                })

                status.relationsFound += edges.length
                status.processedArtists++
            }

            status.currentArtist = null
            status.phase = 'completed'
        } catch (err) {
            if (controller.signal.aborted) {
                status.phase = 'cancelled'
            } else {
                status.phase = 'error'
                status.lastError = err instanceof Error ? err.message : String(err)
                console.error('[MusicBrainzSyncer] Sync failed:', err)
            }
        } finally {
            status.running = false
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(input?: { force?: boolean }): { started: boolean; status: MusicBrainzSyncStatus } {
        if (status.running) return { started: false, status: getStatus() }
        void runSync({ force: Boolean(input?.force) })
        return { started: true, status: getStatus() }
    }

    function cancel(): MusicBrainzSyncStatus {
        abortController?.abort()
        return getStatus()
    }

    return {
        getStatus,
        getGraphStats,
        start,
        cancel,
        runNow: runSync,
    }
}
