import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm'
import {
    appSettings,
    artistRelations,
    audioProfiles,
    fileTags,
    mediaDirectories,
    mediaFiles,
    playHistory,
    playlists,
    playlistTracks,
    subsonicAccounts,
    tags,
    users,
} from '../db/schema'
import type { db as defaultDb } from '../db'
import {
    isGenericAlbumArtist,
    naturalCompare,
    parsePathAudioFallback,
    sortAlbumTracks,
} from './audioMetadata'
import { isHolidayTrack } from './holidayMusic'
import {
    cosineSimilarity,
    decodeEmbedding,
    sequenceRadioDj,
} from './musicEnricher'
import {
    acousticSimilarityModifier,
    type AcousticFeatures,
} from './acousticAnalyzer'
import {
    createArtworkManager,
    type ArtworkManager,
} from './artworkStore'
import {
    createLyricsFetcher,
    normalizeLyricsMatch,
} from './lyricsFetcher'
import { parseLrc, stripLrcTimestamps } from './lrc'

type DbClient = typeof defaultDb
type AudioRow = typeof mediaFiles.$inferSelect

export const OPENSUBSONIC_SETTINGS_KEY = 'opensubsonic_config'
const SUBSONIC_API_VERSION = '1.16.1'
const SERVER_TYPE = 'WolfDrive'
const SERVER_VERSION = '1.0.0'
const RATING_TAG_NAMES = ['1-star', '2-star', '3-star', '4-star', '5-star'] as const
const RATING_TAG_PATTERN = /^([1-5])-star$/
const STARRED_TAG_NAME = 'starred'

export interface OpenSubsonicConfig {
    enabled: boolean
    username: string
    password: string
    envManaged?: boolean
}

export interface SubsonicAccountRecord {
    id: string
    userId: string
    username: string
    password: string
    enabled: boolean
    isAdmin: boolean
    isOwner: boolean
    envManaged?: boolean
    createdAt: string | null
    updatedAt: string | null
}

export interface OpenSubsonicOptions {
    userId?: string
    envUser?: string
    envPassword?: string
    triggerScan?: () => Promise<unknown>
    artworkManager?: ArtworkManager
    lyricsFetcher?: ReturnType<typeof createLyricsFetcher>
}

interface SubsonicParamBag {
    get(key: string): string | undefined
    getAll(key: string): string[]
}

interface ResolvedTrack {
    row: AudioRow
    title: string
    artist: string
    albumArtist: string
    album: string
    artistId: string
    albumArtistId: string
    albumId: string
    trackNumber: number | null
    discNumber: number | null
    year: number | null
    durationSec: number
    rating: number
    starredAt: string | null
    playCount: number
    lastPlayedAt: string | null
    genres: string[]
    mbArtistId: string | null
    embedding: Float32Array | null
    acoustics: AcousticFeatures | null
    replayGainTrackDb: number | null
    replayGainAlbumDb: number | null
    replayGainTrackPeak: number | null
    replayGainAlbumPeak: number | null
    vocalScore: number | null
    isInstrumental: boolean | null
    isHoliday: boolean
    customTags: Set<string>
    folderIndex: number
}

interface VirtualAlbum {
    id: string
    name: string
    artist: string
    artistId: string
    year: number | null
    coverArt: string
    created: string
    tracks: ResolvedTrack[]
    durationSec: number
    averageRating: number
    playCount: number
    lastPlayedAt: string | null
}

interface VirtualArtist {
    id: string
    name: string
    coverArt: string
    albums: VirtualAlbum[]
    tracks: ResolvedTrack[]
}

function stableId(prefix: string, key: string): string {
    const hash = createHash('sha256').update(key.toLowerCase()).digest('hex').slice(0, 16)
    return `${prefix}_${hash}`
}

function md5Hex(value: string): string {
    return new Bun.CryptoHasher('md5').update(value).digest('hex')
}

function safeStringEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8')
    const bufB = Buffer.from(b, 'utf8')
    if (bufA.length !== bufB.length) return false
    return timingSafeEqual(bufA, bufB)
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

function serializeXmlElement(tagName: string, value: unknown): string {
    if (value === null || value === undefined) return ''
    if (typeof value !== 'object') {
        return `<${tagName}>${escapeXml(String(value))}</${tagName}>`
    }
    if (Array.isArray(value)) {
        return value.map((item) => serializeXmlElement(tagName, item)).join('')
    }

    const attrs: string[] = []
    const children: string[] = []
    let textContent: string | null = null
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (entry === null || entry === undefined) continue
        if (key === 'value' && typeof entry !== 'object') {
            textContent = escapeXml(String(entry))
        } else if (typeof entry === 'object') {
            children.push(serializeXmlElement(key, entry))
        } else {
            attrs.push(`${key}="${escapeXml(String(entry))}"`)
        }
    }

    const attrStr = attrs.length ? ` ${attrs.join(' ')}` : ''
    if (children.length === 0 && textContent === null) return `<${tagName}${attrStr}/>`
    return `<${tagName}${attrStr}>${textContent ?? ''}${children.join('')}</${tagName}>`
}

export function formatSubsonicResponse(
    c: Context,
    format: string,
    callback: string | undefined,
    body: Record<string, unknown>,
    status: 'ok' | 'failed' = 'ok',
) {
    const envelope: Record<string, unknown> = {
        status,
        version: SUBSONIC_API_VERSION,
        type: SERVER_TYPE,
        serverVersion: SERVER_VERSION,
        openSubsonic: true,
        ...body,
    }

    const normalized = format.toLowerCase()
    if (normalized === 'json') {
        return c.json({ 'subsonic-response': envelope })
    }
    if (normalized === 'jsonp') {
        const safeCallback = (callback || 'callback').replace(/[^a-zA-Z0-9_$.]/g, '')
        return new Response(`${safeCallback}(${JSON.stringify({ 'subsonic-response': envelope })});`, {
            headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        })
    }

    const xmlEnvelope = {
        xmlns: 'http://subsonic.org/restapi',
        ...envelope,
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>${serializeXmlElement('subsonic-response', xmlEnvelope)}`
    return new Response(xml, {
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    })
}

function subsonicError(
    c: Context,
    format: string,
    callback: string | undefined,
    code: number,
    message: string,
) {
    return formatSubsonicResponse(c, format, callback, { error: { code, message } }, 'failed')
}

async function parseSubsonicParams(c: Context): Promise<SubsonicParamBag> {
    const map = new Map<string, string[]>()
    const add = (key: string, value: string) => {
        const list = map.get(key)
        if (list) list.push(value)
        else map.set(key, [value])
    }

    const url = new URL(c.req.url)
    for (const [key, value] of url.searchParams.entries()) {
        add(key, value)
    }

    if (c.req.method === 'POST') {
        const contentType = c.req.header('content-type') || ''
        if (contentType.includes('application/x-www-form-urlencoded')) {
            const raw = await c.req.text()
            const form = new URLSearchParams(raw)
            for (const [key, value] of form.entries()) {
                add(key, value)
            }
        }
    }

    return {
        get: (key: string) => map.get(key)?.[0],
        getAll: (key: string) => map.get(key) ?? [],
    }
}

export async function ensureLegacySubsonicAccountMigrated(
    db: DbClient,
    defaultUserId = 'usr_default',
): Promise<void> {
    const existingAccounts = await db
        .select({ id: subsonicAccounts.id })
        .from(subsonicAccounts)
        .limit(1)
    if (existingAccounts.length > 0) return

    const [row] = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, OPENSUBSONIC_SETTINGS_KEY))
        .limit(1)
    if (!row) return

    try {
        const parsed = JSON.parse(row.value) as Partial<OpenSubsonicConfig>
        const password = typeof parsed.password === 'string' ? parsed.password : ''
        if (!password) return
        const username = typeof parsed.username === 'string' && parsed.username.trim()
            ? parsed.username.trim()
            : 'wolfdrive'
        const now = new Date().toISOString()
        await db
            .insert(subsonicAccounts)
            .values({
                id: `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                userId: defaultUserId,
                username,
                password,
                enabled: Boolean(parsed.enabled),
                isAdmin: true,
                createdAt: now,
                updatedAt: now,
            })
            .onConflictDoNothing()
    } catch {
        // Ignore malformed legacy settings
    }
}

export async function listSubsonicAccounts(
    db: DbClient,
    options?: { defaultUserId?: string; envUser?: string; envPassword?: string },
): Promise<SubsonicAccountRecord[]> {
    const defaultUserId = options?.defaultUserId ?? 'usr_default'
    await ensureLegacySubsonicAccountMigrated(db, defaultUserId)

    const rows = await db
        .select()
        .from(subsonicAccounts)
        .orderBy(desc(subsonicAccounts.isAdmin), asc(subsonicAccounts.username))

    const accounts: SubsonicAccountRecord[] = rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        username: row.username,
        password: row.password,
        enabled: Boolean(row.enabled),
        isAdmin: Boolean(row.isAdmin),
        isOwner: row.userId === defaultUserId,
        envManaged: false,
        createdAt: row.createdAt ?? null,
        updatedAt: row.updatedAt ?? null,
    }))

    const envUser = options?.envUser?.trim()
    const envPassword = options?.envPassword
    if (envUser && envPassword && !accounts.some((a) => a.username.toLowerCase() === envUser.toLowerCase())) {
        accounts.unshift({
            id: 'sub_env',
            userId: defaultUserId,
            username: envUser,
            password: envPassword,
            enabled: true,
            isAdmin: true,
            isOwner: true,
            envManaged: true,
            createdAt: null,
            updatedAt: null,
        })
    }

    return accounts
}

export async function createSubsonicAccount(
    db: DbClient,
    input: {
        username: string
        password: string
        enabled?: boolean
        isAdmin?: boolean
        linkToDefaultUser?: boolean
        defaultUserId?: string
    },
): Promise<{ account?: SubsonicAccountRecord; error?: string; status?: 400 | 409 }> {
    const defaultUserId = input.defaultUserId ?? 'usr_default'
    await ensureLegacySubsonicAccountMigrated(db, defaultUserId)

    const username = input.username.trim()
    const password = input.password
    if (!username) return { error: 'Username is required.', status: 400 }
    if (!password) return { error: 'Password is required.', status: 400 }

    const [conflict] = await db
        .select({ id: subsonicAccounts.id })
        .from(subsonicAccounts)
        .where(eq(sql`lower(${subsonicAccounts.username})`, username.toLowerCase()))
        .limit(1)
    if (conflict) return { error: `Username "${username}" already exists.`, status: 409 }

    const now = new Date().toISOString()
    const accountId = `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    const userId = input.linkToDefaultUser
        ? defaultUserId
        : `usr_sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

    db.transaction((tx) => {
        if (!input.linkToDefaultUser) {
            tx.insert(users).values({
                id: userId,
                name: username,
                isDefault: false,
                createdAt: now,
            }).run()
        }
        tx.insert(subsonicAccounts).values({
            id: accountId,
            userId,
            username,
            password,
            enabled: input.enabled !== undefined ? Boolean(input.enabled) : true,
            isAdmin: input.isAdmin !== undefined ? Boolean(input.isAdmin) : Boolean(input.linkToDefaultUser),
            createdAt: now,
            updatedAt: now,
        }).run()
    })

    const [created] = await db.select().from(subsonicAccounts).where(eq(subsonicAccounts.id, accountId)).limit(1)
    return {
        account: {
            id: created!.id,
            userId: created!.userId,
            username: created!.username,
            password: created!.password,
            enabled: Boolean(created!.enabled),
            isAdmin: Boolean(created!.isAdmin),
            isOwner: created!.userId === defaultUserId,
            envManaged: false,
            createdAt: created!.createdAt ?? null,
            updatedAt: created!.updatedAt ?? null,
        },
    }
}

export async function updateSubsonicAccount(
    db: DbClient,
    id: string,
    input: {
        username?: string
        password?: string
        enabled?: boolean
        isAdmin?: boolean
        defaultUserId?: string
    },
): Promise<{ account?: SubsonicAccountRecord; error?: string; status?: 400 | 404 | 409 }> {
    const defaultUserId = input.defaultUserId ?? 'usr_default'
    const [existing] = await db
        .select()
        .from(subsonicAccounts)
        .where(eq(subsonicAccounts.id, id))
        .limit(1)
    if (!existing) return { error: 'Account not found.', status: 404 }

    const nextUsername = input.username !== undefined ? input.username.trim() : existing.username
    if (!nextUsername) return { error: 'Username is required.', status: 400 }

    const nextPassword = input.password !== undefined ? input.password : existing.password
    if (!nextPassword) return { error: 'Password is required.', status: 400 }

    if (nextUsername.toLowerCase() !== existing.username.toLowerCase()) {
        const [conflict] = await db
            .select({ id: subsonicAccounts.id })
            .from(subsonicAccounts)
            .where(eq(sql`lower(${subsonicAccounts.username})`, nextUsername.toLowerCase()))
            .limit(1)
        if (conflict && conflict.id !== id) {
            return { error: `Username "${nextUsername}" already exists.`, status: 409 }
        }
    }

    const nextEnabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(existing.enabled)
    const nextIsAdmin = input.isAdmin !== undefined ? Boolean(input.isAdmin) : Boolean(existing.isAdmin)
    const now = new Date().toISOString()

    db.transaction((tx) => {
        tx.update(subsonicAccounts)
            .set({
                username: nextUsername,
                password: nextPassword,
                enabled: nextEnabled,
                isAdmin: nextIsAdmin,
                updatedAt: now,
            })
            .where(eq(subsonicAccounts.id, id))
            .run()

        if (existing.userId !== defaultUserId && nextUsername !== existing.username) {
            tx.update(users)
                .set({ name: nextUsername })
                .where(eq(users.id, existing.userId))
                .run()
        }
    })

    const [updated] = await db.select().from(subsonicAccounts).where(eq(subsonicAccounts.id, id)).limit(1)
    return {
        account: {
            id: updated!.id,
            userId: updated!.userId,
            username: updated!.username,
            password: updated!.password,
            enabled: Boolean(updated!.enabled),
            isAdmin: Boolean(updated!.isAdmin),
            isOwner: updated!.userId === defaultUserId,
            envManaged: false,
            createdAt: updated!.createdAt ?? null,
            updatedAt: updated!.updatedAt ?? null,
        },
    }
}

export async function deleteSubsonicAccount(
    db: DbClient,
    id: string,
    defaultUserId = 'usr_default',
): Promise<{ ok: boolean; error?: string; status?: 404 }> {
    const [existing] = await db
        .select()
        .from(subsonicAccounts)
        .where(eq(subsonicAccounts.id, id))
        .limit(1)
    if (!existing) return { ok: false, error: 'Account not found.', status: 404 }

    db.transaction((tx) => {
        tx.delete(subsonicAccounts).where(eq(subsonicAccounts.id, id)).run()
        // Family accounts own a dedicated user row; clean up their playlists, tags, and play history.
        if (existing.userId !== defaultUserId) {
            const userPlaylists = tx
                .select({ id: playlists.id })
                .from(playlists)
                .where(eq(playlists.userId, existing.userId))
                .all()
            if (userPlaylists.length) {
                tx.delete(playlistTracks).where(inArray(playlistTracks.playlistId, userPlaylists.map((p) => p.id))).run()
            }
            tx.delete(playlists).where(eq(playlists.userId, existing.userId)).run()
            const userTags = tx
                .select({ id: tags.id })
                .from(tags)
                .where(eq(tags.userId, existing.userId))
                .all()
            if (userTags.length) {
                tx.delete(fileTags).where(inArray(fileTags.tagId, userTags.map((t) => t.id))).run()
            }
            tx.delete(tags).where(eq(tags.userId, existing.userId)).run()
            tx.delete(playHistory).where(eq(playHistory.userId, existing.userId)).run()
            tx.delete(users).where(eq(users.id, existing.userId)).run()
        }
    })

    return { ok: true }
}

export async function getOpenSubsonicConfig(
    db: DbClient,
    options?: { envUser?: string; envPassword?: string },
): Promise<OpenSubsonicConfig> {
    const envUser = options?.envUser?.trim()
    const envPassword = options?.envPassword
    if (envUser && envPassword) {
        return {
            enabled: true,
            username: envUser,
            password: envPassword,
            envManaged: true,
        }
    }

    const accounts = await listSubsonicAccounts(db)
    const primary = accounts.find((a) => a.isOwner) ?? accounts[0]
    if (primary) {
        return {
            enabled: primary.enabled,
            username: primary.username,
            password: primary.password,
            envManaged: false,
        }
    }

    return { enabled: false, username: 'wolfdrive', password: '', envManaged: false }
}

export async function saveOpenSubsonicConfig(
    db: DbClient,
    config: { enabled: boolean; username: string; password: string },
    defaultUserId = 'usr_default',
): Promise<OpenSubsonicConfig> {
    const clean: OpenSubsonicConfig = {
        enabled: Boolean(config.enabled),
        username: config.username.trim() || 'wolfdrive',
        password: config.password,
        envManaged: false,
    }
    const serialized = JSON.stringify({
        enabled: clean.enabled,
        username: clean.username,
        password: clean.password,
    })
    await db
        .insert(appSettings)
        .values({ key: OPENSUBSONIC_SETTINGS_KEY, value: serialized, updatedAt: new Date().toISOString() })
        .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: serialized, updatedAt: new Date().toISOString() },
        })

    // Keep primary owner account in subsonic_accounts in sync.
    const [existingPrimary] = await db
        .select()
        .from(subsonicAccounts)
        .where(eq(subsonicAccounts.userId, defaultUserId))
        .limit(1)

    if (existingPrimary) {
        await updateSubsonicAccount(db, existingPrimary.id, {
            username: clean.username,
            password: clean.password,
            enabled: clean.enabled,
            isAdmin: true,
            defaultUserId,
        })
    } else if (clean.password) {
        await createSubsonicAccount(db, {
            username: clean.username,
            password: clean.password,
            enabled: clean.enabled,
            isAdmin: true,
            linkToDefaultUser: true,
            defaultUserId,
        })
    }

    return clean
}

function verifyPasswordForAccount(params: SubsonicParamBag, password: string): boolean {
    if (!password) return false

    const token = params.get('t')
    const salt = params.get('s')
    if (token && salt) {
        const expected = md5Hex(password + salt)
        return safeStringEqual(token.toLowerCase(), expected)
    }

    const rawPassword = params.get('p')
    if (rawPassword) {
        const decoded = rawPassword.startsWith('enc:')
            ? Buffer.from(rawPassword.slice(4), 'hex').toString('utf8')
            : rawPassword
        return safeStringEqual(decoded, password)
    }

    return false
}

async function authenticateSubsonicAccount(
    db: DbClient,
    params: SubsonicParamBag,
    options: { defaultUserId: string; envUser?: string; envPassword?: string },
): Promise<SubsonicAccountRecord | null> {
    const u = params.get('u')?.trim()
    if (!u) return null

    const accounts = await listSubsonicAccounts(db, options)
    const candidate = accounts.find((a) => a.enabled && a.username.toLowerCase() === u.toLowerCase())
    if (!candidate) return null

    return verifyPasswordForAccount(params, candidate.password) ? candidate : null
}

/** Stream a file with full HTTP Range (206 Partial Content) support required by iOS AVPlayer. */
export async function streamFileWithRange(
    c: Context,
    filePath: string,
    mimeType: string,
    filename: string,
    disposition: 'inline' | 'attachment' = 'inline',
): Promise<Response> {
    const diskFile = Bun.file(filePath)
    if (!(await diskFile.exists())) {
        return new Response('File not found', { status: 404 })
    }

    const totalSize = diskFile.size
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '')
    const contentDisposition = `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    const rangeHeader = c.req.header('range')

    if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
        if (!match) {
            return new Response(null, {
                status: 416,
                headers: { 'Content-Range': `bytes */${totalSize}` },
            })
        }

        let start = match[1] ? Number.parseInt(match[1], 10) : 0
        let end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1

        if (!match[1] && match[2]) {
            // Suffix byte range: bytes=-N
            const suffix = Number.parseInt(match[2], 10)
            start = Math.max(0, totalSize - suffix)
            end = totalSize - 1
        }

        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= totalSize || end < start) {
            return new Response(null, {
                status: 416,
                headers: { 'Content-Range': `bytes */${totalSize}` },
            })
        }

        end = Math.min(end, totalSize - 1)
        const chunkLength = end - start + 1

        return new Response(diskFile.slice(start, end + 1), {
            status: 206,
            headers: {
                'Content-Type': mimeType || 'application/octet-stream',
                'Content-Length': String(chunkLength),
                'Content-Range': `bytes ${start}-${end}/${totalSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Disposition': contentDisposition,
            },
        })
    }

    return new Response(diskFile, {
        status: 200,
        headers: {
            'Content-Type': mimeType || 'application/octet-stream',
            'Content-Length': String(totalSize),
            'Accept-Ranges': 'bytes',
            'Content-Disposition': contentDisposition,
        },
    })
}

function formatIsoDate(value: string | number | null | undefined): string {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return new Date(value).toISOString()
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value)
        if (!Number.isNaN(parsed)) return new Date(parsed).toISOString()
    }
    return new Date().toISOString()
}

function indexBucketForName(name: string): string {
    const cleaned = name.replace(/^(the|a|an)\s+/i, '').trim()
    const first = (cleaned[0] || '#').toUpperCase()
    return /^[A-Z]$/.test(first) ? first : '#'
}

export function recordAudioPlay(
    db: DbClient,
    params: { userId: string; libraryOwnerId?: string; fileId: string; playedAt?: string; source?: string },
): { playCount: number; lastPlayedAt: string } | null {
    const libraryOwnerId = params.libraryOwnerId ?? 'usr_default'
    const [existing] = db
        .select({ id: mediaFiles.id, playCount: mediaFiles.playCount, lastPlayedAt: mediaFiles.lastPlayedAt })
        .from(mediaFiles)
        .where(and(
            eq(mediaFiles.id, params.fileId),
            eq(mediaFiles.userId, libraryOwnerId),
            eq(mediaFiles.mediaCategory, 'audio'),
        ))
        .limit(1)
        .all()

    if (!existing) return null

    const playedAt = params.playedAt || new Date().toISOString()
    const source = (params.source || 'web').slice(0, 64)

    let nextPlayCount = 0
    let nextLastPlayedAt = playedAt

    db.transaction((tx) => {
        tx.insert(playHistory).values({
            id: `ph_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
            userId: params.userId,
            fileId: params.fileId,
            playedAt,
            source,
        }).run()

        const [agg] = tx
            .select({
                count: sql<number>`count(*)`,
                latest: sql<string | null>`max(${playHistory.playedAt})`,
            })
            .from(playHistory)
            .where(and(eq(playHistory.userId, params.userId), eq(playHistory.fileId, params.fileId)))
            .all()

        nextPlayCount = Number(agg?.count ?? 1)
        nextLastPlayedAt = agg?.latest || playedAt

        // Keep media_files summary columns updated for the library owner (used by web UI).
        if (params.userId === libraryOwnerId) {
            tx.update(mediaFiles)
                .set({
                    playCount: nextPlayCount,
                    lastPlayedAt: nextLastPlayedAt,
                })
                .where(and(eq(mediaFiles.id, params.fileId), eq(mediaFiles.userId, libraryOwnerId)))
                .run()
        }
    })

    return { playCount: nextPlayCount, lastPlayedAt: nextLastPlayedAt }
}

function toSubsonicSong(track: ResolvedTrack) {
    const ext = track.row.extension.toLowerCase()
    const hasReplayGain = track.replayGainTrackDb !== null || track.replayGainAlbumDb !== null
    return {
        id: track.row.id,
        parent: track.albumId,
        isDir: false,
        title: track.title,
        album: track.album,
        artist: track.artist,
        track: track.trackNumber ?? undefined,
        discNumber: track.discNumber ?? undefined,
        year: track.year ?? undefined,
        genre: track.genres[0] ?? undefined,
        coverArt: track.row.id,
        size: track.row.sizeBytes,
        contentType: track.row.mimeType || 'audio/mpeg',
        suffix: ext,
        duration: Math.round(track.durationSec),
        path: track.row.relativePath,
        created: formatIsoDate(track.row.mtimeMs || track.row.indexedAt),
        albumId: track.albumId,
        artistId: track.artistId,
        type: 'music',
        mediaType: 'song',
        playCount: track.playCount,
        played: track.lastPlayedAt ?? undefined,
        userRating: track.rating > 0 ? track.rating : undefined,
        starred: track.starredAt ?? undefined,
        ...(hasReplayGain
            ? {
                replayGain: {
                    trackGain: track.replayGainTrackDb ?? undefined,
                    albumGain: track.replayGainAlbumDb ?? undefined,
                    trackPeak: track.replayGainTrackPeak ?? undefined,
                    albumPeak: track.replayGainAlbumPeak ?? undefined,
                },
            }
            : {}),
    }
}

function toSubsonicAlbum(album: VirtualAlbum) {
    return {
        id: album.id,
        name: album.name,
        artist: album.artist,
        artistId: album.artistId,
        coverArt: album.coverArt,
        songCount: album.tracks.length,
        duration: Math.round(album.durationSec),
        created: album.created,
        year: album.year ?? undefined,
        genre: album.tracks.find((t) => t.genres.length > 0)?.genres[0] ?? undefined,
        playCount: album.playCount,
        played: album.lastPlayedAt ?? undefined,
        userRating: album.averageRating > 0 ? Math.round(album.averageRating) : undefined,
    }
}

function toSubsonicAlbumAsDirectory(album: VirtualAlbum) {
    return {
        id: album.id,
        parent: album.artistId,
        isDir: true,
        title: album.name,
        name: album.name,
        album: album.name,
        artist: album.artist,
        artistId: album.artistId,
        coverArt: album.coverArt,
        songCount: album.tracks.length,
        duration: Math.round(album.durationSec),
        created: album.created,
        year: album.year ?? undefined,
        playCount: album.playCount,
        played: album.lastPlayedAt ?? undefined,
    }
}

export function createOpenSubsonicApi(db: DbClient, options: OpenSubsonicOptions = {}) {
    const libraryOwnerId = options.userId ?? 'usr_default'
    const artwork = options.artworkManager ?? createArtworkManager(db, { userId: libraryOwnerId })
    const lyricsFetcher = options.lyricsFetcher ?? createLyricsFetcher(db)
    const app = new Hono()
    let isScanning = false

    async function loadAudioLibrary(activeUserId: string, musicFolderFilter?: number) {
        const [dirs, audioRows, tagRows, playRows, profileRows] = await Promise.all([
            db
                .select()
                .from(mediaDirectories)
                .where(and(eq(mediaDirectories.userId, libraryOwnerId), eq(mediaDirectories.enabled, true)))
                .orderBy(asc(mediaDirectories.path)),
            db
                .select()
                .from(mediaFiles)
                .where(and(eq(mediaFiles.userId, libraryOwnerId), eq(mediaFiles.mediaCategory, 'audio'))),
            db
                .select({
                    fileId: fileTags.fileId,
                    tagName: tags.name,
                    createdAt: fileTags.createdAt,
                })
                .from(fileTags)
                .innerJoin(tags, eq(tags.id, fileTags.tagId))
                .where(eq(tags.userId, activeUserId)),
            db
                .select({
                    fileId: playHistory.fileId,
                    playCount: sql<number>`count(*)`,
                    lastPlayedAt: sql<string | null>`max(${playHistory.playedAt})`,
                })
                .from(playHistory)
                .where(eq(playHistory.userId, activeUserId))
                .groupBy(playHistory.fileId),
            db
                .select({
                    fileId: audioProfiles.fileId,
                    genres: audioProfiles.genres,
                    mbArtistId: audioProfiles.mbArtistId,
                    embedding: audioProfiles.embedding,
                    bpm: audioProfiles.bpm,
                    energy: audioProfiles.energy,
                    brightness: audioProfiles.brightness,
                    danceability: audioProfiles.danceability,
                    replayGainTrackDb: audioProfiles.replayGainTrackDb,
                    replayGainAlbumDb: audioProfiles.replayGainAlbumDb,
                    replayGainTrackPeak: audioProfiles.replayGainTrackPeak,
                    replayGainAlbumPeak: audioProfiles.replayGainAlbumPeak,
                    vocalScore: audioProfiles.vocalScore,
                    isInstrumental: audioProfiles.isInstrumental,
                })
                .from(audioProfiles),
        ])

        const profileByFile = new Map(profileRows.map((row) => [row.fileId, row]))

        const playByFile = new Map(
            playRows.map((row) => [
                row.fileId,
                { playCount: Number(row.playCount ?? 0), lastPlayedAt: row.lastPlayedAt ?? null },
            ]),
        )

        const dirIdsWithAudio = new Set(audioRows.map((row) => row.directoryId))
        const musicFolders = dirs
            .filter((dir) => dirIdsWithAudio.has(dir.id))
            .map((dir, index) => ({
                id: index + 1,
                directoryId: dir.id,
                name: dir.label || dir.path.split('/').filter(Boolean).pop() || dir.path,
            }))
        const folderIndexByDirId = new Map(musicFolders.map((f) => [f.directoryId, f.id]))

        const ratingByFile = new Map<string, number>()
        const starredByFile = new Map<string, string>()
        const customTagsByFile = new Map<string, Set<string>>()
        for (const row of tagRows) {
            const match = RATING_TAG_PATTERN.exec(row.tagName)
            if (match) {
                ratingByFile.set(row.fileId, Number(match[1]))
            } else if (row.tagName.toLowerCase() === STARRED_TAG_NAME) {
                starredByFile.set(row.fileId, formatIsoDate(row.createdAt))
            } else {
                const lower = row.tagName.trim().toLowerCase()
                if (lower) {
                    let set = customTagsByFile.get(row.fileId)
                    if (!set) {
                        set = new Set()
                        customTagsByFile.set(row.fileId, set)
                    }
                    set.add(lower)
                }
            }
        }

        const filteredRows = musicFolderFilter
            ? audioRows.filter((row) => folderIndexByDirId.get(row.directoryId) === musicFolderFilter)
            : audioRows

        // Resolve tracks into virtual albums and artists.
        const rawTracks: ResolvedTrack[] = filteredRows.map((row) => {
            const { fallbackTitle, fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
            const title = row.audioTitle?.trim() || fallbackTitle
            const artist = row.audioArtist?.trim() || row.audioAlbumArtist?.trim() || fallbackArtist || 'Unknown Artist'
            const album = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
            const rawAlbumArtist = row.audioAlbumArtist?.trim() || ''
            const specificAlbumArtist = !isGenericAlbumArtist(rawAlbumArtist) ? rawAlbumArtist : ''
            const albumKey = specificAlbumArtist ? `${specificAlbumArtist}::${album}` : `album::${album}`
            const albumId = stableId('al', albumKey)
            const artistId = stableId('ar', artist)
            const albumArtist = specificAlbumArtist || artist
            const albumArtistId = stableId('ar', albumArtist)

            const customTags = new Set(customTagsByFile.get(row.id) ?? [])
            if (Array.isArray(row.aiTags)) {
                for (const aiTag of row.aiTags) {
                    const normalized = typeof aiTag === 'string' ? aiTag.trim().toLowerCase() : ''
                    if (normalized) customTags.add(normalized)
                }
            }

            const profile = profileByFile.get(row.id)
            const genres = Array.isArray(profile?.genres) ? profile.genres.filter((g): g is string => typeof g === 'string' && g.trim().length > 0) : []
            const acoustics: AcousticFeatures | null = (
                profile
                && typeof profile.bpm === 'number'
                && typeof profile.energy === 'number'
                && typeof profile.brightness === 'number'
                && typeof profile.danceability === 'number'
            )
                ? {
                    bpm: profile.bpm,
                    energy: profile.energy,
                    brightness: profile.brightness,
                    danceability: profile.danceability,
                }
                : null

            return {
                row,
                title,
                artist,
                albumArtist,
                album,
                artistId,
                albumArtistId,
                albumId,
                trackNumber: row.audioTrackNumber ?? null,
                discNumber: row.audioDiscNumber ?? null,
                year: row.audioYear ?? null,
                durationSec: row.audioDurationSec ?? 0,
                rating: ratingByFile.get(row.id) ?? 0,
                starredAt: starredByFile.get(row.id) ?? null,
                playCount: playByFile.get(row.id)?.playCount ?? 0,
                lastPlayedAt: playByFile.get(row.id)?.lastPlayedAt ?? null,
                genres,
                mbArtistId: profile?.mbArtistId ?? null,
                embedding: decodeEmbedding(profile?.embedding),
                acoustics,
                replayGainTrackDb: profile?.replayGainTrackDb ?? null,
                replayGainAlbumDb: profile?.replayGainAlbumDb ?? null,
                replayGainTrackPeak: profile?.replayGainTrackPeak ?? null,
                replayGainAlbumPeak: profile?.replayGainAlbumPeak ?? null,
                vocalScore: profile?.vocalScore ?? null,
                isInstrumental: profile?.isInstrumental ?? null,
                isHoliday: isHolidayTrack({
                    title,
                    filename: row.filename,
                    album,
                    relativePath: row.relativePath,
                    genres,
                    tags: customTags,
                }),
                customTags,
                folderIndex: folderIndexByDirId.get(row.directoryId) ?? 1,
            }
        })

        const tracksById = new Map<string, ResolvedTrack>()
        const albumGroups = new Map<string, ResolvedTrack[]>()
        for (const track of rawTracks) {
            tracksById.set(track.row.id, track)
            const list = albumGroups.get(track.albumId)
            if (list) list.push(track)
            else albumGroups.set(track.albumId, [track])
        }

        const albumsById = new Map<string, VirtualAlbum>()
        for (const [albumId, tracks] of albumGroups.entries()) {
            const sorted = sortAlbumTracks(tracks.map((t) => ({
                ...t,
                filename: t.row.filename,
                relativePath: t.row.relativePath,
                audioAlbum: t.album,
                audioDiscNumber: t.discNumber,
                audioTrackNumber: t.trackNumber,
            })))

            const distinctArtists = new Set(sorted.map((t) => t.artist.toLowerCase()))
            const explicitAlbumArtist = sorted.find((t) => !isGenericAlbumArtist(t.row.audioAlbumArtist))?.row.audioAlbumArtist?.trim()
            const albumDisplayArtist = explicitAlbumArtist
                || (distinctArtists.size > 1 ? 'Various Artists' : sorted[0]!.artist)
            const albumDisplayArtistId = stableId('ar', albumDisplayArtist)

            const ratedTracks = sorted.filter((t) => t.rating > 0)
            const averageRating = ratedTracks.length
                ? ratedTracks.reduce((sum, t) => sum + t.rating, 0) / ratedTracks.length
                : 0

            const newestMtime = sorted.reduce((max, t) => Math.max(max, t.row.mtimeMs), 0)
            const totalPlayCount = sorted.reduce((sum, t) => sum + t.playCount, 0)
            const latestPlayedAt = sorted.reduce<string | null>((latest, t) => {
                if (!t.lastPlayedAt) return latest
                return !latest || t.lastPlayedAt > latest ? t.lastPlayedAt : latest
            }, null)

            albumsById.set(albumId, {
                id: albumId,
                name: sorted[0]!.album,
                artist: albumDisplayArtist,
                artistId: albumDisplayArtistId,
                year: sorted.find((t) => t.year)?.year ?? null,
                coverArt: sorted[0]!.row.id,
                created: formatIsoDate(newestMtime),
                tracks: sorted,
                durationSec: sorted.reduce((sum, t) => sum + t.durationSec, 0),
                averageRating,
                playCount: totalPlayCount,
                lastPlayedAt: latestPlayedAt,
            })
        }

        const artistsById = new Map<string, VirtualArtist>()
        const ensureArtist = (id: string, name: string, coverArt: string): VirtualArtist => {
            let artist = artistsById.get(id)
            if (!artist) {
                artist = { id, name, coverArt, albums: [], tracks: [] }
                artistsById.set(id, artist)
            }
            return artist
        }

        for (const track of rawTracks) {
            const artist = ensureArtist(track.artistId, track.artist, track.row.id)
            artist.tracks.push(track)
        }

        for (const album of albumsById.values()) {
            // Link album to its album artist AND to every contributing track artist
            // so clicking any artist on a multi-artist album shows that album too.
            const linkedArtistIds = new Set<string>([album.artistId])
            ensureArtist(album.artistId, album.artist, album.coverArt)
            for (const track of album.tracks) {
                linkedArtistIds.add(track.artistId)
            }
            for (const artistId of linkedArtistIds) {
                const artist = artistsById.get(artistId)
                if (artist) artist.albums.push(album)
            }
        }

        for (const artist of artistsById.values()) {
            artist.albums.sort((a, b) => naturalCompare(a.name, b.name))
        }

        return {
            musicFolders,
            tracks: rawTracks,
            tracksById,
            albums: [...albumsById.values()],
            albumsById,
            artists: [...artistsById.values()],
            artistsById,
        }
    }

    async function findOrCreateUserTag(activeUserId: string, tagName: string) {
        const slug = tagName.trim().toLowerCase()
        const [existing] = await db
            .select()
            .from(tags)
            .where(and(eq(tags.userId, activeUserId), eq(tags.slug, slug)))
            .limit(1)
        if (existing) return existing
        const id = `tag_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        await db.insert(tags).values({ id, userId: activeUserId, name: tagName, slug })
        const [created] = await db.select().from(tags).where(eq(tags.id, id)).limit(1)
        return created!
    }

    async function resolveOwnerNameMap(): Promise<Map<string, string>> {
        const [accountRows, userRows] = await Promise.all([
            db.select({ userId: subsonicAccounts.userId, username: subsonicAccounts.username }).from(subsonicAccounts),
            db.select({ id: users.id, name: users.name }).from(users),
        ])
        const map = new Map<string, string>()
        for (const u of userRows) map.set(u.id, u.name)
        for (const a of accountRows) map.set(a.userId, a.username)
        return map
    }

    async function getPlaylistResponse(
        playlistId: string,
        account: SubsonicAccountRecord,
        library: Awaited<ReturnType<typeof loadAudioLibrary>>,
        ownerNames?: Map<string, string>,
    ) {
        const [pl] = await db
            .select()
            .from(playlists)
            .where(and(
                eq(playlists.id, playlistId),
                or(eq(playlists.userId, account.userId), eq(playlists.isPublic, true)),
            ))
            .limit(1)
        if (!pl) return null

        const rows = await db
            .select({ fileId: playlistTracks.fileId })
            .from(playlistTracks)
            .where(eq(playlistTracks.playlistId, pl.id))
            .orderBy(asc(playlistTracks.position))

        const entries = rows
            .map((r) => library.tracksById.get(r.fileId))
            .filter((t): t is ResolvedTrack => Boolean(t))

        const names = ownerNames ?? await resolveOwnerNameMap()
        const duration = Math.round(entries.reduce((sum, t) => sum + t.durationSec, 0))
        return {
            id: pl.id,
            name: pl.name,
            comment: pl.description || undefined,
            owner: names.get(pl.userId) || account.username,
            public: Boolean(pl.isPublic),
            songCount: entries.length,
            duration,
            created: formatIsoDate(pl.createdAt),
            changed: formatIsoDate(pl.updatedAt || pl.createdAt),
            coverArt: entries[0]?.row.id,
            entry: entries.map(toSubsonicSong),
        }
    }

    async function findSimilarTracks(activeUserId: string, id: string, count = 50): Promise<ResolvedTrack[] | null> {
        const library = await loadAudioLibrary(activeUserId)

        const seedArtistIds = new Set<string>()
        const seedMbArtistIds = new Set<string>()
        const seedAlbumIds = new Set<string>()
        const seedTags = new Set<string>()
        const seedGenres = new Set<string>()
        const seedYears: number[] = []
        const seedEmbeddings: Float32Array[] = []
        const seedAcousticList: AcousticFeatures[] = []
        const seedInstrumentalFlags: boolean[] = []
        const seedHolidayFlags: boolean[] = []
        let excludeTrackId: string | null = null

        const seedTrack = library.tracksById.get(id)
        const seedAlbum = !seedTrack ? library.albumsById.get(id) : undefined
        const seedArtist = !seedTrack && !seedAlbum ? library.artistsById.get(id) : undefined

        if (seedTrack) {
            excludeTrackId = seedTrack.row.id
            seedArtistIds.add(seedTrack.artistId)
            if (seedTrack.mbArtistId) seedMbArtistIds.add(seedTrack.mbArtistId)
            seedAlbumIds.add(seedTrack.albumId)
            if (seedTrack.year) seedYears.push(seedTrack.year)
            if (seedTrack.embedding) seedEmbeddings.push(seedTrack.embedding)
            if (seedTrack.acoustics) seedAcousticList.push(seedTrack.acoustics)
            if (seedTrack.isInstrumental !== null) seedInstrumentalFlags.push(seedTrack.isInstrumental)
            seedHolidayFlags.push(seedTrack.isHoliday)
            for (const tag of seedTrack.customTags) seedTags.add(tag)
            for (const g of seedTrack.genres) seedGenres.add(g.toLowerCase())
        } else if (seedAlbum) {
            seedAlbumIds.add(seedAlbum.id)
            if (seedAlbum.year) seedYears.push(seedAlbum.year)
            for (const t of seedAlbum.tracks) {
                seedArtistIds.add(t.artistId)
                if (t.mbArtistId) seedMbArtistIds.add(t.mbArtistId)
                if (t.embedding) seedEmbeddings.push(t.embedding)
                if (t.acoustics) seedAcousticList.push(t.acoustics)
                if (t.isInstrumental !== null) seedInstrumentalFlags.push(t.isInstrumental)
                seedHolidayFlags.push(t.isHoliday)
                for (const tag of t.customTags) seedTags.add(tag)
                for (const g of t.genres) seedGenres.add(g.toLowerCase())
            }
        } else if (seedArtist) {
            seedArtistIds.add(seedArtist.id)
            for (const t of seedArtist.tracks) {
                seedAlbumIds.add(t.albumId)
                if (t.mbArtistId) seedMbArtistIds.add(t.mbArtistId)
                if (t.year) seedYears.push(t.year)
                if (t.embedding) seedEmbeddings.push(t.embedding)
                if (t.acoustics) seedAcousticList.push(t.acoustics)
                if (t.isInstrumental !== null) seedInstrumentalFlags.push(t.isInstrumental)
                seedHolidayFlags.push(t.isHoliday)
                for (const tag of t.customTags) seedTags.add(tag)
                for (const g of t.genres) seedGenres.add(g.toLowerCase())
            }
        } else {
            return null
        }

        // Phase 7.1: If the seed is instrumental-only, strictly restrict recommendations to instrumental tracks.
        const requireInstrumentalOnly = seedInstrumentalFlags.length > 0 && seedInstrumentalFlags.every((flag) => flag === true)
        const preferVocalTracks = seedInstrumentalFlags.length > 0 && seedInstrumentalFlags.every((flag) => flag === false)

        // Keep holiday and non-holiday recommendations strictly separated.
        const requireHolidayOnly = seedHolidayFlags.length > 0 && seedHolidayFlags.every((flag) => flag === true)
        const excludeHolidayTracks = seedHolidayFlags.length > 0 && seedHolidayFlags.every((flag) => flag === false)

        // Mean acoustic profile across seed tracks
        const seedAcoustics: AcousticFeatures | null = seedAcousticList.length > 0
            ? {
                bpm: seedAcousticList.reduce((s, a) => s + a.bpm, 0) / seedAcousticList.length,
                energy: seedAcousticList.reduce((s, a) => s + a.energy, 0) / seedAcousticList.length,
                brightness: seedAcousticList.reduce((s, a) => s + a.brightness, 0) / seedAcousticList.length,
                danceability: seedAcousticList.reduce((s, a) => s + a.danceability, 0) / seedAcousticList.length,
            }
            : null

        // Phase 4: MusicBrainz artist relationship weights (1-hop direct + 2-hop shared bandmates/producers)
        const mbRelationWeightByMbid = new Map<string, number>()
        if (seedMbArtistIds.size > 0) {
            const hop1Rows = await db
                .select({
                    sourceMbid: artistRelations.sourceMbid,
                    targetMbid: artistRelations.targetMbid,
                    weight: artistRelations.weight,
                })
                .from(artistRelations)
                .where(inArray(artistRelations.sourceMbid, [...seedMbArtistIds]))

            const hop1Neighbors = new Map<string, number>()
            for (const row of hop1Rows) {
                if (seedMbArtistIds.has(row.targetMbid)) continue
                const prev = hop1Neighbors.get(row.targetMbid) ?? 0
                if (row.weight > prev) hop1Neighbors.set(row.targetMbid, row.weight)
                const best = mbRelationWeightByMbid.get(row.targetMbid) ?? 0
                if (row.weight > best) mbRelationWeightByMbid.set(row.targetMbid, row.weight)
            }

            if (hop1Neighbors.size > 0) {
                const hop2Rows = await db
                    .select({
                        sourceMbid: artistRelations.sourceMbid,
                        targetMbid: artistRelations.targetMbid,
                        weight: artistRelations.weight,
                    })
                    .from(artistRelations)
                    .where(inArray(artistRelations.sourceMbid, [...hop1Neighbors.keys()]))

                for (const row of hop2Rows) {
                    if (seedMbArtistIds.has(row.targetMbid)) continue
                    const w1 = hop1Neighbors.get(row.sourceMbid) ?? 0
                    const hop2Weight = 0.4 * Math.min(w1, row.weight)
                    const best = mbRelationWeightByMbid.get(row.targetMbid) ?? 0
                    if (hop2Weight > best) mbRelationWeightByMbid.set(row.targetMbid, hop2Weight)
                }
            }
        }

        // Centroid embedding across seed tracks (handles single song, album, or artist seeds)
        let seedCentroid: Float32Array | null = null
        if (seedEmbeddings.length > 0) {
            const dim = seedEmbeddings[0]!.length
            const acc = new Float32Array(dim)
            let validCount = 0
            for (const vec of seedEmbeddings) {
                if (vec.length !== dim) continue
                for (let i = 0; i < dim; i++) acc[i] = acc[i]! + vec[i]!
                validCount++
            }
            if (validCount > 0) {
                let normSq = 0
                for (let i = 0; i < dim; i++) {
                    acc[i] = acc[i]! / validCount
                    normSq += acc[i]! * acc[i]!
                }
                const norm = Math.sqrt(normSq)
                if (norm > 0) {
                    for (let i = 0; i < dim; i++) acc[i] = acc[i]! / norm
                    seedCentroid = acc
                }
            }
        }

        // Co-occurring artists: artists sharing an album or a visible playlist with the seed.
        const coArtistIds = new Set<string>()
        for (const albumId of seedAlbumIds) {
            const album = library.albumsById.get(albumId)
            if (!album) continue
            for (const t of album.tracks) {
                if (!seedArtistIds.has(t.artistId)) coArtistIds.add(t.artistId)
            }
        }

        const visiblePlaylists = await db
            .select({ id: playlists.id })
            .from(playlists)
            .where(or(eq(playlists.userId, activeUserId), eq(playlists.isPublic, true)))
        if (visiblePlaylists.length > 0) {
            const plTrackRows = await db
                .select({ playlistId: playlistTracks.playlistId, fileId: playlistTracks.fileId })
                .from(playlistTracks)
                .where(inArray(playlistTracks.playlistId, visiblePlaylists.map((p) => p.id)))

            const tracksByPlaylist = new Map<string, ResolvedTrack[]>()
            for (const row of plTrackRows) {
                const track = library.tracksById.get(row.fileId)
                if (!track) continue
                const list = tracksByPlaylist.get(row.playlistId)
                if (list) list.push(track)
                else tracksByPlaylist.set(row.playlistId, [track])
            }

            for (const plTracks of tracksByPlaylist.values()) {
                const hasSeed = plTracks.some((t) =>
                    t.row.id === excludeTrackId || seedArtistIds.has(t.artistId),
                )
                if (!hasSeed) continue
                for (const t of plTracks) {
                    if (!seedArtistIds.has(t.artistId)) coArtistIds.add(t.artistId)
                }
            }
        }

        const avgSeedYear = seedYears.length
            ? seedYears.reduce((sum, y) => sum + y, 0) / seedYears.length
            : null

        const candidates = library.tracks
            .filter((t) => {
                if (t.row.id === excludeTrackId) return false
                if (requireInstrumentalOnly && t.isInstrumental !== true) return false
                if (requireHolidayOnly && !t.isHoliday) return false
                if (excludeHolidayTracks && t.isHoliday) return false
                return true
            })
            .map((t) => {
                let score = 0

                // Dense semantic embedding cosine similarity (primary signal when enriched)
                if (seedCentroid && t.embedding) {
                    const sim = cosineSimilarity(seedCentroid, t.embedding)
                    if (sim > 0) score += sim * 100
                }

                // Rebalanced Radio DJ metadata bonuses so stations explore beyond the seed's album
                if (seedArtistIds.has(t.artistId)) score += 18
                else if (coArtistIds.has(t.artistId)) score += 25
                if (seedAlbumIds.has(t.albumId)) score += 5

                // Phase 4: MusicBrainz artist relationship boost (band members, collaborations, producers)
                if (t.mbArtistId && mbRelationWeightByMbid.has(t.mbArtistId)) {
                    score += mbRelationWeightByMbid.get(t.mbArtistId)! * 25
                }

                // Phase 3: Acoustic feature similarity (+20 for close match down to -25 for stark mismatch)
                const acousticMod = seedAcoustics && t.acoustics
                    ? acousticSimilarityModifier(seedAcoustics, t.acoustics)
                    : 0
                score += acousticMod

                // Phase 7.1: Gentle vocal affinity when seeded with vocal tracks
                if (preferVocalTracks && t.isInstrumental === true) {
                    score -= 15
                }

                if (seedGenres.size > 0 && t.genres.length > 0) {
                    let genreBonus = 0
                    for (const g of t.genres) {
                        if (seedGenres.has(g.toLowerCase())) genreBonus += 12
                    }
                    score += Math.min(genreBonus, 36)
                }

                if (seedTags.size > 0 && t.customTags.size > 0) {
                    let tagBonus = 0
                    for (const tag of t.customTags) {
                        if (seedTags.has(tag)) tagBonus += 15
                    }
                    score += Math.min(tagBonus, 30)
                }

                if (avgSeedYear !== null && t.year !== null) {
                    const yearDiff = Math.abs(t.year - avgSeedYear)
                    if (yearDiff <= 5) score += 12
                    else if (yearDiff <= 10) score += 6
                }

                // Star ratings act as a multiplier (not a flat add) so they break ties without hijacking relevance
                const ratingMultiplier = t.rating === 1 || t.rating === 2
                    ? 0.7
                    : t.rating >= 4
                        ? 1.2
                        : 1.0
                const starredMultiplier = t.starredAt ? 1.1 : 1.0
                const finalScore = score * ratingMultiplier * starredMultiplier + Math.random() * 5

                return {
                    item: t,
                    artistKey: t.artistId,
                    albumKey: t.album.trim().toLowerCase() || t.albumId,
                    score: finalScore,
                    related: score > 0,
                    acoustics: t.acoustics,
                }
            })

        return sequenceRadioDj(candidates, count, {
            artistCooldown: 4,
            albumCooldown: 8,
            poolSize: Math.max(200, count * 4),
            seedAcoustics,
            initialRecentArtists: seedTrack ? [seedTrack.artistId] : undefined,
            initialRecentAlbums: seedTrack ? [seedTrack.album.trim().toLowerCase() || seedTrack.albumId] : undefined,
        })
    }

    async function handleCoverArt(
        c: Context,
        account: SubsonicAccountRecord,
        id: string,
        size: number | null = null,
    ): Promise<Response> {
        const ifNoneMatch = c.req.header('if-none-match') ?? null
        const serveOpts = { size, ifNoneMatch }

        // Fast path: serve directly from content-addressed /app/data/artwork cache
        // without loading the full library or parsing audio files on /media.
        if (id.startsWith('al_')) {
            const cached = await artwork.serveEntityArt('album', id, serveOpts)
            if (cached) return cached
        } else if (id.startsWith('ar_')) {
            const cached = await artwork.serveEntityArt('artist', id, serveOpts)
            if (cached) return cached
        } else if (id.startsWith('pl_')) {
            const [pl] = await db
                .select({ id: playlists.id })
                .from(playlists)
                .where(and(
                    eq(playlists.id, id),
                    or(eq(playlists.userId, account.userId), eq(playlists.isPublic, true)),
                ))
                .limit(1)
            if (!pl) return new Response('Cover art not found', { status: 404 })

            const cachedPlaylist = await artwork.serveEntityArt('playlist', pl.id, serveOpts)
            if (cachedPlaylist) return cachedPlaylist

            const [first] = await db
                .select({ fileId: playlistTracks.fileId })
                .from(playlistTracks)
                .where(eq(playlistTracks.playlistId, pl.id))
                .orderBy(asc(playlistTracks.position))
                .limit(1)
            if (!first) return new Response('Cover art not found', { status: 404 })

            const cachedFirstTrack = await artwork.serveEntityArt('track', first.fileId, serveOpts)
            if (cachedFirstTrack) return cachedFirstTrack

            const [row] = await db
                .select()
                .from(mediaFiles)
                .where(and(
                    eq(mediaFiles.id, first.fileId),
                    eq(mediaFiles.userId, libraryOwnerId),
                    eq(mediaFiles.mediaCategory, 'audio'),
                ))
                .limit(1)
            if (!row) return new Response('Cover art not found', { status: 404 })
            const extracted = await artwork.serveOrExtractTrackArt(row, serveOpts)
            return extracted ?? new Response('Cover art not found', { status: 404 })
        } else {
            const cachedTrack = await artwork.serveEntityArt('track', id, serveOpts)
            if (cachedTrack) return cachedTrack

            const [row] = await db
                .select()
                .from(mediaFiles)
                .where(and(
                    eq(mediaFiles.id, id),
                    eq(mediaFiles.userId, libraryOwnerId),
                    eq(mediaFiles.mediaCategory, 'audio'),
                ))
                .limit(1)
            if (!row) return new Response('Cover art not found', { status: 404 })
            const extracted = await artwork.serveOrExtractTrackArt(row, serveOpts)
            return extracted ?? new Response('Cover art not found', { status: 404 })
        }

        // Cache-miss fallback for al_* and ar_* IDs: resolve representative track, extract & cache.
        const library = await loadAudioLibrary(account.userId)
        const track: ResolvedTrack | undefined = id.startsWith('al_')
            ? library.albumsById.get(id)?.tracks[0]
            : library.artistsById.get(id)?.tracks[0]

        if (!track) {
            return new Response('Cover art not found', { status: 404 })
        }

        const extracted = await artwork.serveOrExtractTrackArt(track.row, serveOpts)
        return extracted ?? new Response('Cover art not found', { status: 404 })
    }

    async function dispatch(c: Context) {
        const rawAction = c.req.param('action') || ''
        const action = rawAction.replace(/\.view$/i, '')
        const params = await parseSubsonicParams(c)
        const format = params.get('f') || 'xml'
        const callback = params.get('callback')

        const account = await authenticateSubsonicAccount(db, params, {
            defaultUserId: libraryOwnerId,
            envUser: options.envUser,
            envPassword: options.envPassword,
        })

        if (!account) {
            return subsonicError(c, format, callback, 40, 'Wrong username or password.')
        }

        const activeUserId = account.userId
        const ok = (body: Record<string, unknown> = {}) => formatSubsonicResponse(c, format, callback, body, 'ok')
        const fail = (code: number, message: string) => subsonicError(c, format, callback, code, message)

        switch (action) {
            case 'ping':
                return ok()

            case 'getLicense':
                return ok({
                    license: {
                        valid: true,
                        email: `${account.username}@wolfdrive.local`,
                        licenseExpires: '2099-12-31T23:59:59.000Z',
                    },
                })

            case 'getOpenSubsonicExtensions':
                return ok({
                    openSubsonicExtensions: [
                        { name: 'formPost', versions: [1] },
                        { name: 'songLyrics', versions: [1] },
                    ],
                })

            case 'getUser':
                return ok({
                    user: {
                        username: account.username,
                        email: `${account.username}@wolfdrive.local`,
                        scrobblingEnabled: true,
                        adminRole: account.isAdmin,
                        settingsRole: account.isAdmin,
                        downloadRole: true,
                        uploadRole: false,
                        playlistRole: true,
                        coverArtRole: true,
                        commentRole: false,
                        podcastRole: false,
                        streamRole: true,
                        jukeboxRole: false,
                        shareRole: false,
                        videoConversionRole: false,
                    },
                })

            case 'getMusicFolders': {
                const library = await loadAudioLibrary(activeUserId)
                return ok({
                    musicFolders: {
                        musicFolder: library.musicFolders.map((f) => ({ id: f.id, name: f.name })),
                    },
                })
            }

            case 'getArtists':
            case 'getIndexes': {
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)
                const buckets = new Map<string, VirtualArtist[]>()
                for (const artist of library.artists) {
                    const letter = indexBucketForName(artist.name)
                    const list = buckets.get(letter)
                    if (list) list.push(artist)
                    else buckets.set(letter, [artist])
                }

                const sortedKeys = [...buckets.keys()].sort((a, b) => {
                    if (a === '#') return 1
                    if (b === '#') return -1
                    return a.localeCompare(b)
                })

                const index = sortedKeys.map((name) => ({
                    name,
                    artist: buckets.get(name)!
                        .sort((a, b) => naturalCompare(a.name, b.name))
                        .map((a) => ({
                            id: a.id,
                            name: a.name,
                            coverArt: a.coverArt,
                            albumCount: a.albums.length,
                        })),
                }))

                if (action === 'getIndexes') {
                    return ok({
                        indexes: {
                            lastModified: Date.now(),
                            ignoredArticles: 'The El La Los Las Le Les',
                            index,
                        },
                    })
                }
                return ok({
                    artists: {
                        ignoredArticles: 'The El La Los Las Le Les',
                        index,
                    },
                })
            }

            case 'getArtist': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const artist = library.artistsById.get(id)
                if (!artist) return fail(70, 'Artist not found.')
                return ok({
                    artist: {
                        id: artist.id,
                        name: artist.name,
                        coverArt: artist.coverArt,
                        albumCount: artist.albums.length,
                        album: artist.albums.map(toSubsonicAlbum),
                    },
                })
            }

            case 'getAlbum': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const album = library.albumsById.get(id)
                if (!album) return fail(70, 'Album not found.')
                return ok({
                    album: {
                        ...toSubsonicAlbum(album),
                        song: album.tracks.map(toSubsonicSong),
                    },
                })
            }

            case 'getMusicDirectory': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const artist = library.artistsById.get(id)
                if (artist) {
                    return ok({
                        directory: {
                            id: artist.id,
                            name: artist.name,
                            child: artist.albums.map(toSubsonicAlbumAsDirectory),
                        },
                    })
                }
                const album = library.albumsById.get(id)
                if (album) {
                    return ok({
                        directory: {
                            id: album.id,
                            parent: album.artistId,
                            name: album.name,
                            child: album.tracks.map(toSubsonicSong),
                        },
                    })
                }
                return fail(70, 'Directory not found.')
            }

            case 'getSong': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const track = library.tracksById.get(id)
                if (!track) return fail(70, 'Song not found.')
                return ok({ song: toSubsonicSong(track) })
            }

            case 'getLyricsBySongId': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const track = library.tracksById.get(id)
                if (!track) return fail(70, 'Song not found.')

                const result = await lyricsFetcher.getLyricsForTrack(track.row)
                if (result.status !== 'found') {
                    return ok({ lyricsList: { structuredLyrics: [] } })
                }

                const parsedSynced = parseLrc(result.syncedLyrics)
                if (parsedSynced.length > 0) {
                    return ok({
                        lyricsList: {
                            structuredLyrics: [
                                {
                                    displayArtist: track.artist,
                                    displayTitle: track.title,
                                    lang: 'und',
                                    offset: 0,
                                    synced: true,
                                    line: parsedSynced.map((entry) => ({
                                        start: Math.round(entry.timeSec * 1000),
                                        value: entry.text,
                                    })),
                                },
                            ],
                        },
                    })
                }

                const plain = result.plainLyrics?.trim()
                if (!plain) {
                    return ok({ lyricsList: { structuredLyrics: [] } })
                }

                return ok({
                    lyricsList: {
                        structuredLyrics: [
                            {
                                displayArtist: track.artist,
                                displayTitle: track.title,
                                lang: 'und',
                                synced: false,
                                line: plain.split(/\r?\n/).map((lineText) => ({
                                    value: lineText,
                                })),
                            },
                        ],
                    },
                })
            }

            case 'getLyrics': {
                const reqArtist = (params.get('artist') || '').trim()
                const reqTitle = (params.get('title') || '').trim()
                if (!reqTitle && !reqArtist) {
                    return ok({ lyrics: {} })
                }

                const normArtist = normalizeLyricsMatch(reqArtist)
                const normTitle = normalizeLyricsMatch(reqTitle)
                const library = await loadAudioLibrary(activeUserId)

                const matched = library.tracks.find((t) => {
                    const titleOk = !normTitle || normalizeLyricsMatch(t.title) === normTitle
                    const artistOk = !normArtist || normalizeLyricsMatch(t.artist) === normArtist
                    return titleOk && artistOk
                }) ?? library.tracks.find((t) => {
                    const tTitle = normalizeLyricsMatch(t.title)
                    const tArtist = normalizeLyricsMatch(t.artist)
                    const titleOk = !normTitle || tTitle.includes(normTitle) || normTitle.includes(tTitle)
                    const artistOk = !normArtist || tArtist.includes(normArtist) || normArtist.includes(tArtist)
                    return titleOk && artistOk
                })

                if (!matched) {
                    return ok({
                        lyrics: {
                            ...(reqArtist ? { artist: reqArtist } : {}),
                            ...(reqTitle ? { title: reqTitle } : {}),
                        },
                    })
                }

                const result = await lyricsFetcher.getLyricsForTrack(matched.row)
                const plain = result.status === 'found'
                    ? (result.plainLyrics?.trim() || (result.syncedLyrics ? stripLrcTimestamps(result.syncedLyrics) : ''))
                    : ''

                return ok({
                    lyrics: {
                        artist: matched.artist,
                        title: matched.title,
                        ...(plain ? { value: plain } : {}),
                    },
                })
            }

            case 'getAlbumList':
            case 'getAlbumList2': {
                const type = params.get('type') || 'alphabeticalByName'
                const size = Math.min(Math.max(Number(params.get('size') || 20), 1), 500)
                const offset = Math.max(Number(params.get('offset') || 0), 0)
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)

                let list = [...library.albums]
                if (type === 'alphabeticalByName') {
                    list.sort((a, b) => naturalCompare(a.name, b.name))
                } else if (type === 'alphabeticalByArtist') {
                    list.sort((a, b) => naturalCompare(a.artist, b.artist) || naturalCompare(a.name, b.name))
                } else if (type === 'newest') {
                    list.sort((a, b) => b.created.localeCompare(a.created))
                } else if (type === 'recent') {
                    list = list
                        .filter((a) => Boolean(a.lastPlayedAt))
                        .sort((a, b) => (b.lastPlayedAt ?? '').localeCompare(a.lastPlayedAt ?? ''))
                } else if (type === 'frequent') {
                    list = list
                        .filter((a) => a.playCount > 0)
                        .sort((a, b) => b.playCount - a.playCount || (b.lastPlayedAt ?? '').localeCompare(a.lastPlayedAt ?? ''))
                } else if (type === 'highest') {
                    list = list.filter((a) => a.averageRating > 0).sort((a, b) => b.averageRating - a.averageRating)
                } else if (type === 'starred') {
                    list = list.filter((a) => a.tracks.some((t) => Boolean(t.starredAt)))
                } else if (type === 'byYear') {
                    const fromYear = Number(params.get('fromYear') || 0)
                    const toYear = Number(params.get('toYear') || 9999)
                    const minY = Math.min(fromYear, toYear)
                    const maxY = Math.max(fromYear, toYear)
                    list = list.filter((a) => a.year !== null && a.year >= minY && a.year <= maxY)
                    list.sort((a, b) => fromYear <= toYear
                        ? (a.year ?? 0) - (b.year ?? 0)
                        : (b.year ?? 0) - (a.year ?? 0))
                } else if (type === 'random') {
                    for (let i = list.length - 1; i > 0; i--) {
                        const j = Math.floor(Math.random() * (i + 1))
                        ;[list[i], list[j]] = [list[j]!, list[i]!]
                    }
                } else if (type === 'byGenre') {
                    const genre = params.get('genre')?.trim().toLowerCase()
                    list = genre
                        ? list.filter((a) => a.tracks.some((t) => t.genres.some((g) => g.toLowerCase() === genre)))
                        : []
                }

                const slice = list.slice(offset, offset + size)
                const wrapperKey = action === 'getAlbumList2' ? 'albumList2' : 'albumList'
                return ok({
                    [wrapperKey]: {
                        album: action === 'getAlbumList2'
                            ? slice.map(toSubsonicAlbum)
                            : slice.map(toSubsonicAlbumAsDirectory),
                    },
                })
            }

            case 'getRandomSongs': {
                const size = Math.min(Math.max(Number(params.get('size') || 20), 1), 500)
                const fromYear = params.get('fromYear') ? Number(params.get('fromYear')) : undefined
                const toYear = params.get('toYear') ? Number(params.get('toYear')) : undefined
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)

                let pool = library.tracks
                if (fromYear !== undefined && Number.isFinite(fromYear)) {
                    pool = pool.filter((t) => t.year !== null && t.year >= fromYear)
                }
                if (toYear !== undefined && Number.isFinite(toYear)) {
                    pool = pool.filter((t) => t.year !== null && t.year <= toYear)
                }

                const shuffled = [...pool]
                for (let i = shuffled.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1))
                    ;[shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]
                }

                return ok({
                    randomSongs: {
                        song: shuffled.slice(0, size).map(toSubsonicSong),
                    },
                })
            }

            case 'getStarred':
            case 'getStarred2': {
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)
                const starredSongs = library.tracks.filter((t) => Boolean(t.starredAt)).map(toSubsonicSong)
                const key = action === 'getStarred2' ? 'starred2' : 'starred'
                return ok({ [key]: { song: starredSongs } })
            }

            case 'getGenres': {
                const library = await loadAudioLibrary(activeUserId)
                const genreStats = new Map<string, { value: string; songCount: number; albums: Set<string> }>()
                for (const track of library.tracks) {
                    for (const g of track.genres) {
                        const key = g.toLowerCase()
                        let entry = genreStats.get(key)
                        if (!entry) {
                            entry = { value: g, songCount: 0, albums: new Set() }
                            genreStats.set(key, entry)
                        }
                        entry.songCount++
                        entry.albums.add(track.albumId)
                    }
                }
                const list = [...genreStats.values()]
                    .sort((a, b) => b.songCount - a.songCount || naturalCompare(a.value, b.value))
                    .map((g) => ({ value: g.value, songCount: g.songCount, albumCount: g.albums.size }))
                return ok({ genres: { genre: list } })
            }

            case 'getSongsByGenre': {
                const genre = params.get('genre')?.trim().toLowerCase()
                if (!genre) return fail(10, 'Required parameter "genre" is missing.')
                const count = Math.min(Math.max(Number(params.get('count') || 20), 1), 500)
                const offset = Math.max(Number(params.get('offset') || 0), 0)
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)
                const matched = library.tracks
                    .filter((t) => t.genres.some((g) => g.toLowerCase() === genre))
                    .sort((a, b) => naturalCompare(a.title, b.title))
                    .slice(offset, offset + count)
                return ok({ songsByGenre: { song: matched.map(toSubsonicSong) } })
            }

            case 'getArtistInfo':
            case 'getArtistInfo2': {
                const key = action === 'getArtistInfo2' ? 'artistInfo2' : 'artistInfo'
                return ok({ [key]: {} })
            }

            case 'getAlbumInfo':
            case 'getAlbumInfo2':
                return ok({ albumInfo: {} })

            case 'getTopSongs': {
                const artistName = params.get('artist')?.trim()
                if (!artistName) return fail(10, 'Required parameter "artist" is missing.')
                const count = Math.min(Math.max(Number(params.get('count') || 50), 1), 500)
                const library = await loadAudioLibrary(activeUserId)
                const lowerArtist = artistName.toLowerCase()

                const artistTracks = library.tracks
                    .filter((t) =>
                        t.artist.toLowerCase() === lowerArtist ||
                        t.albumArtist.toLowerCase() === lowerArtist,
                    )
                    .sort((a, b) => {
                        if (b.rating !== a.rating) return b.rating - a.rating
                        const starDiff = (b.starredAt ? 1 : 0) - (a.starredAt ? 1 : 0)
                        if (starDiff !== 0) return starDiff
                        if (b.playCount !== a.playCount) return b.playCount - a.playCount
                        const playedDiff = (b.lastPlayedAt ?? '').localeCompare(a.lastPlayedAt ?? '')
                        if (playedDiff !== 0) return playedDiff
                        return naturalCompare(a.title, b.title)
                    })
                    .slice(0, count)

                return ok({
                    topSongs: {
                        song: artistTracks.map(toSubsonicSong),
                    },
                })
            }

            case 'getSimilarSongs':
            case 'getSimilarSongs2': {
                const id = params.get('id')?.trim()
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const count = Math.min(Math.max(Number(params.get('count') || 50), 1), 500)
                const similar = await findSimilarTracks(activeUserId, id, count)
                if (!similar) return fail(70, 'Item not found.')

                const key = action === 'getSimilarSongs2' ? 'similarSongs2' : 'similarSongs'
                return ok({ [key]: { song: similar.map(toSubsonicSong) } })
            }

            case 'search2':
            case 'search3': {
                const rawQuery = (params.get('query') || '').trim().replace(/^"+|"+$/g, '').toLowerCase()
                const artistCount = Math.min(Math.max(Number(params.get('artistCount') ?? 20), 0), 500)
                const artistOffset = Math.max(Number(params.get('artistOffset') ?? 0), 0)
                const albumCount = Math.min(Math.max(Number(params.get('albumCount') ?? 20), 0), 500)
                const albumOffset = Math.max(Number(params.get('albumOffset') ?? 0), 0)
                const songCount = Math.min(Math.max(Number(params.get('songCount') ?? 20), 0), 500)
                const songOffset = Math.max(Number(params.get('songOffset') ?? 0), 0)
                const folderId = params.get('musicFolderId') ? Number(params.get('musicFolderId')) : undefined
                const library = await loadAudioLibrary(activeUserId, Number.isFinite(folderId) ? folderId : undefined)

                const matches = (value: string) => !rawQuery || value.toLowerCase().includes(rawQuery)

                const matchedArtists = library.artists
                    .filter((a) => matches(a.name))
                    .sort((a, b) => naturalCompare(a.name, b.name))
                    .slice(artistOffset, artistOffset + artistCount)
                    .map((a) => ({ id: a.id, name: a.name, coverArt: a.coverArt, albumCount: a.albums.length }))

                const matchedAlbumsSlice = library.albums
                    .filter((a) => matches(a.name) || matches(a.artist))
                    .sort((a, b) => naturalCompare(a.name, b.name))
                    .slice(albumOffset, albumOffset + albumCount)
                const matchedAlbums = action === 'search3'
                    ? matchedAlbumsSlice.map(toSubsonicAlbum)
                    : matchedAlbumsSlice.map(toSubsonicAlbumAsDirectory)

                const matchedSongs = library.tracks
                    .filter((t) => matches(t.title) || matches(t.artist) || matches(t.album) || matches(t.row.filename))
                    .sort((a, b) => naturalCompare(a.title, b.title))
                    .slice(songOffset, songOffset + songCount)
                    .map(toSubsonicSong)

                const key = action === 'search3' ? 'searchResult3' : 'searchResult2'
                return ok({
                    [key]: {
                        artist: matchedArtists,
                        album: matchedAlbums,
                        song: matchedSongs,
                    },
                })
            }

            case 'getPlaylists': {
                const [library, ownerNames, allPls] = await Promise.all([
                    loadAudioLibrary(activeUserId),
                    resolveOwnerNameMap(),
                    db
                        .select()
                        .from(playlists)
                        .where(or(eq(playlists.userId, activeUserId), eq(playlists.isPublic, true)))
                        .orderBy(desc(playlists.updatedAt), asc(playlists.name)),
                ])

                const items = []
                for (const pl of allPls) {
                    const detail = await getPlaylistResponse(pl.id, account, library, ownerNames)
                    if (detail) {
                        const { entry: _entry, ...summary } = detail
                        items.push(summary)
                    }
                }
                return ok({ playlists: { playlist: items } })
            }

            case 'getPlaylist': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const library = await loadAudioLibrary(activeUserId)
                const detail = await getPlaylistResponse(id, account, library)
                if (!detail) return fail(70, 'Playlist not found.')
                return ok({ playlist: detail })
            }

            case 'createPlaylist': {
                const playlistId = params.get('playlistId')
                const name = params.get('name')?.trim()
                const publicParam = params.get('public')
                const isPublic = publicParam !== undefined ? publicParam.toLowerCase() === 'true' : undefined
                const songIds = [...new Set(params.getAll('songId').map((s) => s.trim()).filter(Boolean))]
                const now = new Date().toISOString()

                let validSongIds: string[] = []
                if (songIds.length > 0) {
                    const owned = await db
                        .select({ id: mediaFiles.id })
                        .from(mediaFiles)
                        .where(and(
                            eq(mediaFiles.userId, libraryOwnerId),
                            eq(mediaFiles.mediaCategory, 'audio'),
                            inArray(mediaFiles.id, songIds),
                        ))
                    const ownedSet = new Set(owned.map((r) => r.id))
                    validSongIds = songIds.filter((id) => ownedSet.has(id))
                }

                let targetId = playlistId || ''
                if (targetId) {
                    const [existing] = await db
                        .select()
                        .from(playlists)
                        .where(eq(playlists.id, targetId))
                        .limit(1)
                    if (!existing) return fail(70, 'Playlist not found.')
                    if (existing.userId !== activeUserId) return fail(50, 'User is not authorized to modify this playlist.')
                    db.transaction((tx) => {
                        tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, targetId)).run()
                        validSongIds.forEach((fileId, index) => {
                            tx.insert(playlistTracks).values({
                                id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                                playlistId: targetId,
                                fileId,
                                position: index,
                                addedAt: now,
                            }).run()
                        })
                        tx.update(playlists)
                            .set({
                                ...(name ? { name } : {}),
                                ...(isPublic !== undefined ? { isPublic } : {}),
                                updatedAt: now,
                            })
                            .where(eq(playlists.id, targetId))
                            .run()
                    })
                } else {
                    if (!name) return fail(10, 'Required parameter "name" is missing.')
                    targetId = `pl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
                    db.transaction((tx) => {
                        tx.insert(playlists).values({
                            id: targetId,
                            userId: activeUserId,
                            name,
                            description: null,
                            isPublic: isPublic ?? false,
                            createdAt: now,
                            updatedAt: now,
                        }).run()
                        validSongIds.forEach((fileId, index) => {
                            tx.insert(playlistTracks).values({
                                id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                                playlistId: targetId,
                                fileId,
                                position: index,
                                addedAt: now,
                            }).run()
                        })
                    })
                }

                const library = await loadAudioLibrary(activeUserId)
                const detail = await getPlaylistResponse(targetId, account, library)
                return ok({ playlist: detail })
            }

            case 'updatePlaylist': {
                const playlistId = params.get('playlistId')
                if (!playlistId) return fail(10, 'Required parameter "playlistId" is missing.')
                const [existing] = await db
                    .select()
                    .from(playlists)
                    .where(eq(playlists.id, playlistId))
                    .limit(1)
                if (!existing) return fail(70, 'Playlist not found.')
                if (existing.userId !== activeUserId) return fail(50, 'User is not authorized to modify this playlist.')

                const name = params.get('name')?.trim()
                const comment = params.get('comment')
                const publicParam = params.get('public')
                const isPublic = publicParam !== undefined ? publicParam.toLowerCase() === 'true' : undefined
                const toAdd = [...new Set(params.getAll('songIdToAdd').map((s) => s.trim()).filter(Boolean))]
                const toRemoveIndexes = new Set(
                    params.getAll('songIndexToRemove')
                        .map((v) => Number.parseInt(v, 10))
                        .filter((n) => Number.isInteger(n) && n >= 0),
                )

                const ownedAddIds = toAdd.length
                    ? new Set((await db
                        .select({ id: mediaFiles.id })
                        .from(mediaFiles)
                        .where(and(
                            eq(mediaFiles.userId, libraryOwnerId),
                            eq(mediaFiles.mediaCategory, 'audio'),
                            inArray(mediaFiles.id, toAdd),
                        ))).map((r) => r.id))
                    : new Set<string>()

                const now = new Date().toISOString()
                db.transaction((tx) => {
                    const current = tx
                        .select({ id: playlistTracks.id, fileId: playlistTracks.fileId })
                        .from(playlistTracks)
                        .where(eq(playlistTracks.playlistId, playlistId))
                        .orderBy(asc(playlistTracks.position))
                        .all()

                    const keptFileIds = current
                        .filter((_, idx) => !toRemoveIndexes.has(idx))
                        .map((row) => row.fileId)
                    const keptSet = new Set(keptFileIds)

                    for (const fileId of toAdd) {
                        if (ownedAddIds.has(fileId) && !keptSet.has(fileId)) {
                            keptFileIds.push(fileId)
                            keptSet.add(fileId)
                        }
                    }

                    if (toRemoveIndexes.size > 0 || toAdd.length > 0) {
                        tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, playlistId)).run()
                        keptFileIds.forEach((fileId, index) => {
                            tx.insert(playlistTracks).values({
                                id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                                playlistId,
                                fileId,
                                position: index,
                                addedAt: now,
                            }).run()
                        })
                    }

                    tx.update(playlists)
                        .set({
                            ...(name ? { name } : {}),
                            ...(comment !== undefined ? { description: comment.trim() || null } : {}),
                            ...(isPublic !== undefined ? { isPublic } : {}),
                            updatedAt: now,
                        })
                        .where(eq(playlists.id, playlistId))
                        .run()
                })

                return ok()
            }

            case 'deletePlaylist': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const [existing] = await db
                    .select({ id: playlists.id, userId: playlists.userId })
                    .from(playlists)
                    .where(eq(playlists.id, id))
                    .limit(1)
                if (!existing) return fail(70, 'Playlist not found.')
                if (existing.userId !== activeUserId) return fail(50, 'User is not authorized to delete this playlist.')

                db.transaction((tx) => {
                    tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, id)).run()
                    tx.delete(playlists).where(and(eq(playlists.id, id), eq(playlists.userId, activeUserId))).run()
                })
                return ok()
            }

            case 'stream':
            case 'download': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const [file] = await db
                    .select()
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, libraryOwnerId), eq(mediaFiles.mediaCategory, 'audio')))
                    .limit(1)
                if (!file) return fail(70, 'Song not found.')
                return streamFileWithRange(
                    c,
                    file.path,
                    file.mimeType || 'audio/mpeg',
                    file.filename,
                    action === 'download' ? 'attachment' : 'inline',
                )
            }

            case 'getCoverArt': {
                const id = params.get('id')
                if (!id) return fail(10, 'Required parameter "id" is missing.')
                const rawSize = params.get('size')
                const parsedSize = rawSize ? Number.parseInt(rawSize, 10) : null
                const size = parsedSize !== null && Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null
                return handleCoverArt(c, account, id, size)
            }

            case 'setRating': {
                const id = params.get('id')
                const rawRating = params.get('rating')
                if (!id || rawRating === undefined) return fail(10, 'Required parameters "id" and "rating" are missing.')
                const rating = Number.parseInt(rawRating, 10)
                if (!Number.isInteger(rating) || rating < 0 || rating > 5) {
                    return fail(0, 'rating must be between 0 and 5.')
                }

                const [file] = await db
                    .select({ id: mediaFiles.id })
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, libraryOwnerId)))
                    .limit(1)
                if (!file) return fail(70, 'Song not found.')

                const ratingTags = await db
                    .select({ id: tags.id })
                    .from(tags)
                    .where(and(eq(tags.userId, activeUserId), inArray(tags.name, [...RATING_TAG_NAMES])))
                const ratingTagIds = ratingTags.map((t) => t.id)
                const targetTag = rating > 0 ? await findOrCreateUserTag(activeUserId, `${rating}-star`) : null

                db.transaction((tx) => {
                    if (ratingTagIds.length) {
                        tx.delete(fileTags).where(and(eq(fileTags.fileId, id), inArray(fileTags.tagId, ratingTagIds))).run()
                    }
                    if (targetTag) {
                        tx.insert(fileTags).values({ fileId: id, tagId: targetTag.id }).run()
                    }
                })
                return ok()
            }

            case 'star':
            case 'unstar': {
                const ids = params.getAll('id').map((v) => v.trim()).filter(Boolean)
                if (ids.length === 0) return ok()
                const starredTag = await findOrCreateUserTag(activeUserId, STARRED_TAG_NAME)
                if (action === 'star') {
                    const owned = await db
                        .select({ id: mediaFiles.id })
                        .from(mediaFiles)
                        .where(and(eq(mediaFiles.userId, libraryOwnerId), inArray(mediaFiles.id, ids)))
                    db.transaction((tx) => {
                        for (const row of owned) {
                            tx.insert(fileTags)
                                .values({ fileId: row.id, tagId: starredTag.id })
                                .onConflictDoNothing()
                                .run()
                        }
                    })
                } else {
                    await db
                        .delete(fileTags)
                        .where(and(eq(fileTags.tagId, starredTag.id), inArray(fileTags.fileId, ids)))
                }
                return ok()
            }

            case 'scrobble': {
                const ids = params.getAll('id').map((v) => v.trim()).filter(Boolean)
                if (ids.length === 0) return fail(10, 'Required parameter "id" is missing.')
                const submissionParam = params.get('submission')
                const isSubmission = submissionParam === undefined || submissionParam.toLowerCase() !== 'false'
                if (isSubmission) {
                    const times = params.getAll('time')
                    const clientName = params.get('c')?.trim() || 'opensubsonic'
                    ids.forEach((fileId, index) => {
                        const rawTime = times[index]
                        const parsedMs = rawTime ? Number(rawTime) : NaN
                        const playedAt = Number.isFinite(parsedMs) && parsedMs > 0
                            ? new Date(parsedMs).toISOString()
                            : new Date().toISOString()
                        recordAudioPlay(db, {
                            userId: activeUserId,
                            libraryOwnerId,
                            fileId,
                            playedAt,
                            source: clientName,
                        })
                    })
                }
                return ok()
            }

            case 'getScanStatus': {
                const [countRow] = await db
                    .select({ count: sql<number>`count(*)` })
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.userId, libraryOwnerId), eq(mediaFiles.mediaCategory, 'audio')))
                return ok({
                    scanStatus: {
                        scanning: isScanning,
                        count: Number(countRow?.count ?? 0),
                    },
                })
            }

            case 'startScan': {
                if (!account.isAdmin) {
                    return fail(50, 'User is not authorized to start a scan.')
                }
                if (!isScanning && options.triggerScan) {
                    isScanning = true
                    void options.triggerScan().finally(() => { isScanning = false })
                }
                const [countRow] = await db
                    .select({ count: sql<number>`count(*)` })
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.userId, libraryOwnerId), eq(mediaFiles.mediaCategory, 'audio')))
                return ok({
                    scanStatus: {
                        scanning: isScanning,
                        count: Number(countRow?.count ?? 0),
                    },
                })
            }

            default:
                return fail(0, `Unsupported OpenSubsonic endpoint: ${action}`)
        }
    }

    app.all('/:action', dispatch)
    return { app, findSimilarTracks }
}
