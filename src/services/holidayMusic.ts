import crypto from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db as defaultDb } from '../db'
import { audioProfiles, fileTags, mediaFiles, tags } from '../db/schema'

type DbClient = typeof defaultDb

export const CHRISTMAS_TAG_NAME = 'Christmas'
export const CHRISTMAS_TAG_SLUG = 'christmas'

const HOLIDAY_TAGS = new Set([
    'christmas',
    'holiday',
    'xmas',
    'x-mas',
    'christmas music',
    'holiday music',
])

const HOLIDAY_GENRE_PATTERN = /\b(christmas|xmas|x-mas|holiday)\b/i

const HOLIDAY_TRACK_PATTERN = /\b(christmas|xmas|x-mas|yuletide|noel|noël|santa\s+claus|santa|jingle\s+bells?|silent\s+night|winter\s+wonderland|frosty\s+the\s+snowman|rudolph|mistletoe|sleigh\s+(ride|bells?)|deck\s+the\s+halls|oh?\s+holy\s+night|joy\s+to\s+the\s+world|we\s+three\s+kings|god\s+rest\s+ye\s+merry|little\s+drummer\s+boy|silver\s+bells|hark!?\s+the\s+herald|away\s+in\s+a\s+manger|o\s+come,?\s+all\s+ye\s+faithful|feliz\s+navidad|auld\s+lang\s+syne|carol\s+of\s+the\s+bells|chestnuts\s+roasting|let\s+it\s+snow|rockin['’]?\s+around\s+the\s+christmas|all\s+i\s+want\s+for\s+christmas|it['’]?s\s+beginning\s+to\s+look\s+a\s+lot\s+like|most\s+wonderful\s+time\s+of\s+the\s+year|do\s+you\s+hear\s+what\s+i\s+hear|what\s+child\s+is\s+this|angels\s+we\s+have\s+heard\s+on\s+high|we\s+wish\s+you\s+a\s+merry|have\s+yourself\s+a\s+merry|holly\s+jolly|nutcracker)\b/i

const HOLIDAY_ALBUM_PATTERN = /\b(christmas|xmas|x-mas|holiday|holidays|yuletide|noel|noël|carols?|advent|nativity|winter\s+wonderland|sleigh|santa)\b/i

const HOLIDAY_FOLDER_PATTERN = /\b(christmas|xmas|x-mas|holiday|holidays|yuletide)\b/i

export interface HolidayTrackSignals {
    title?: string | null
    filename?: string | null
    album?: string | null
    relativePath?: string | null
    genres?: string[] | null
    tags?: Iterable<string> | null
}

function isUnknownAlbum(album: string | null | undefined): boolean {
    const normalized = (album ?? '').trim().toLowerCase()
    return !normalized || normalized === 'unknown album'
}

/**
 * Classifies whether an audio track is Christmas/holiday music.
 * Checks explicit user tags first, then track title/filename, and finally
 * album-level metadata (album name, folder path, and genres) while skipping
 * album-level inheritance for "Unknown Album" buckets where mixed folders
 * can leak holiday genres onto unrelated tracks.
 */
export function isHolidayTrack(track: HolidayTrackSignals): boolean {
    if (track.tags) {
        for (const tag of track.tags) {
            if (HOLIDAY_TAGS.has(tag.trim().toLowerCase())) return true
        }
    }

    if (track.title && HOLIDAY_TRACK_PATTERN.test(track.title)) return true
    if (track.filename && HOLIDAY_TRACK_PATTERN.test(track.filename)) return true

    if (!isUnknownAlbum(track.album)) {
        if (track.album && HOLIDAY_ALBUM_PATTERN.test(track.album)) return true

        if (track.relativePath) {
            const lastSlash = track.relativePath.lastIndexOf('/')
            if (lastSlash > 0) {
                const folderPath = track.relativePath.slice(0, lastSlash)
                if (HOLIDAY_FOLDER_PATTERN.test(folderPath)) return true
            }
        }

        if (Array.isArray(track.genres)) {
            for (const genre of track.genres) {
                if (typeof genre === 'string' && HOLIDAY_GENRE_PATTERN.test(genre)) {
                    return true
                }
            }
        }
    }

    return false
}

export interface AutoTagHolidayResult {
    tagId: string
    tagName: string
    totalAudio: number
    detectedCount: number
    newlyTaggedCount: number
    alreadyTaggedCount: number
}

/**
 * Ensures a "Christmas" tag exists for the user and tags all detected
 * holiday audio tracks idempotently.
 */
export async function autoTagHolidayTracks(
    db: DbClient = defaultDb,
    userId = 'usr_default',
): Promise<AutoTagHolidayResult> {
    let [christmasTag] = await db
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.slug, CHRISTMAS_TAG_SLUG)))
        .limit(1)

    if (!christmasTag) {
        const id = `tag_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        await db.insert(tags).values({
            id,
            userId,
            name: CHRISTMAS_TAG_NAME,
            slug: CHRISTMAS_TAG_SLUG,
            color: null,
        })
        christmasTag = { id, name: CHRISTMAS_TAG_NAME }
    }

    const audioRows = await db
        .select({
            id: mediaFiles.id,
            filename: mediaFiles.filename,
            relativePath: mediaFiles.relativePath,
            audioTitle: mediaFiles.audioTitle,
            audioAlbum: mediaFiles.audioAlbum,
            aiTags: mediaFiles.aiTags,
            genres: audioProfiles.genres,
        })
        .from(mediaFiles)
        .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
        .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

    const existingTagRows = await db
        .select({ fileId: fileTags.fileId })
        .from(fileTags)
        .where(eq(fileTags.tagId, christmasTag.id))

    const alreadyTagged = new Set(existingTagRows.map((r) => r.fileId))

    const toTag: string[] = []
    let detectedCount = 0

    for (const row of audioRows) {
        const matched = isHolidayTrack({
            title: row.audioTitle,
            filename: row.filename,
            album: row.audioAlbum,
            relativePath: row.relativePath,
            genres: row.genres,
            tags: row.aiTags,
        })
        if (!matched) continue
        detectedCount++
        if (!alreadyTagged.has(row.id)) {
            toTag.push(row.id)
        }
    }

    if (toTag.length > 0) {
        db.transaction((tx) => {
            for (const fileId of toTag) {
                tx.insert(fileTags)
                    .values({ fileId, tagId: christmasTag!.id })
                    .onConflictDoNothing()
                    .run()
            }
        })
    }

    return {
        tagId: christmasTag.id,
        tagName: christmasTag.name,
        totalAudio: audioRows.length,
        detectedCount,
        newlyTaggedCount: toTag.length,
        alreadyTaggedCount: detectedCount - toTag.length,
    }
}
