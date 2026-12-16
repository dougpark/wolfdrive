import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { and, eq } from 'drizzle-orm'
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as schema from '../db/schema'
import { mediaFiles, playlists, playlistTracks } from '../db/schema'
import {
    decodeAppleMusicExport,
    matchAppleMusicTracks,
    parseAppleMusicPlaylist,
    playlistNameFromPath,
    type LibraryAudioFile,
} from '../services/appleMusicPlaylist'

interface CliOptions {
    inputs: string[]
    nameOverride: string | null
    dbPath: string | null
    apiUrl: string | null
    userId: string
    replace: boolean
    dryRun: boolean
}

function printUsage() {
    console.log(`Usage:
  bun run playlist:import-apple <file-or-dir.txt...> [options]

Options:
  --name <name>      Override playlist name (only when importing a single file)
  --db <path>        SQLite DB path (defaults to DB_PATH, ./data/wolfdrive.db, or ./data-prod/wolfdrive.db)
  --api <url>        Create/update playlists via WolfDrive HTTP API (e.g. http://localhost:3050)
  --user <userId>    Target user ID for direct DB writes (default: usr_default)
  --replace          Replace an existing playlist with the same name instead of skipping
  --dry-run          Parse and match tracks without creating or modifying playlists
  -h, --help         Show this help message`)
}

function parseArgs(argv: string[]): CliOptions {
    const options: CliOptions = {
        inputs: [],
        nameOverride: null,
        dbPath: null,
        apiUrl: null,
        userId: 'usr_default',
        replace: false,
        dryRun: false,
    }

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!
        if (arg === '-h' || arg === '--help') {
            printUsage()
            process.exit(0)
        } else if (arg === '--name') {
            options.nameOverride = argv[++i] ?? null
        } else if (arg === '--db') {
            options.dbPath = argv[++i] ?? null
        } else if (arg === '--api') {
            options.apiUrl = argv[++i] ?? null
        } else if (arg === '--user') {
            options.userId = argv[++i] ?? 'usr_default'
        } else if (arg === '--replace') {
            options.replace = true
        } else if (arg === '--dry-run') {
            options.dryRun = true
        } else if (arg.startsWith('-')) {
            throw new Error(`Unknown option: ${arg}`)
        } else {
            options.inputs.push(arg)
        }
    }

    if (options.inputs.length === 0) {
        printUsage()
        process.exit(1)
    }

    return options
}

function expandInputFiles(inputs: string[]): string[] {
    const files: string[] = []
    for (const input of inputs) {
        const resolved = resolve(input)
        if (!existsSync(resolved)) {
            throw new Error(`Input path not found: ${input}`)
        }
        const stat = statSync(resolved)
        if (stat.isDirectory()) {
            const entries = readdirSync(resolved)
                .filter((name) => name.toLowerCase().endsWith('.txt'))
                .sort((a, b) => a.localeCompare(b))
            for (const entry of entries) {
                files.push(join(resolved, entry))
            }
        } else {
            files.push(resolved)
        }
    }
    return files
}

function countAudioInDb(dbPath: string, userId: string): number {
    if (!existsSync(dbPath)) return -1
    const sqlite = new Database(dbPath, { readonly: true })
    try {
        const db = drizzle(sqlite, { schema })
        const rows = db
            .select({ id: mediaFiles.id })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
            .all()
        return rows.length
    } catch {
        return -1
    } finally {
        sqlite.close()
    }
}

function resolveDbPath(explicitPath: string | null, userId: string): string {
    if (explicitPath) {
        const resolved = resolve(explicitPath)
        if (!existsSync(resolved)) throw new Error(`Database not found: ${explicitPath}`)
        return resolved
    }

    const candidates = [
        process.env.DB_PATH,
        './data/wolfdrive.db',
        './data-prod/wolfdrive.db',
    ].filter((p): p is string => Boolean(p))

    let fallback: string | null = null
    for (const candidate of candidates) {
        const resolved = resolve(candidate)
        if (!existsSync(resolved)) continue
        if (!fallback) fallback = resolved
        if (countAudioInDb(resolved, userId) > 0) return resolved
    }

    if (fallback) return fallback
    throw new Error('No WolfDrive SQLite database found. Pass --db <path>.')
}

function isFileWritable(path: string): boolean {
    try {
        accessSync(path, constants.W_OK)
        return true
    } catch {
        return false
    }
}

function loadAudioLibrary(dbPath: string, userId: string): LibraryAudioFile[] {
    const sqlite = new Database(dbPath, { readonly: true })
    try {
        const db = drizzle(sqlite, { schema })
        return db
            .select({
                id: mediaFiles.id,
                path: mediaFiles.path,
                filename: mediaFiles.filename,
                audioTitle: mediaFiles.audioTitle,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
                audioTrackNumber: mediaFiles.audioTrackNumber,
                audioDurationSec: mediaFiles.audioDurationSec,
                sizeBytes: mediaFiles.sizeBytes,
            })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
            .all()
    } finally {
        sqlite.close()
    }
}

async function writePlaylistViaApi(
    apiUrl: string,
    name: string,
    description: string,
    fileIds: string[],
    replace: boolean
): Promise<{ action: 'created' | 'replaced' | 'skipped'; id: string; trackCount: number }> {
    const base = apiUrl.replace(/\/+$/, '')
    const listRes = await fetch(`${base}/api/playlists`)
    if (!listRes.ok) {
        throw new Error(`GET ${base}/api/playlists failed (${listRes.status})`)
    }
    const existingList = (await listRes.json()) as Array<{ id: string; name: string; trackCount: number }>
    const existing = existingList.find((pl) => pl.name === name)

    if (existing && !replace) {
        return { action: 'skipped', id: existing.id, trackCount: existing.trackCount }
    }

    if (existing && replace) {
        const delRes = await fetch(`${base}/api/playlists/${encodeURIComponent(existing.id)}`, {
            method: 'DELETE',
        })
        if (!delRes.ok) {
            throw new Error(`DELETE ${base}/api/playlists/${existing.id} failed (${delRes.status})`)
        }
    }

    const createRes = await fetch(`${base}/api/playlists`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, fileIds }),
    })
    if (!createRes.ok) {
        const errBody = await createRes.text()
        throw new Error(`POST ${base}/api/playlists failed (${createRes.status}): ${errBody}`)
    }

    const created = (await createRes.json()) as { id: string; trackCount: number }
    return {
        action: existing ? 'replaced' : 'created',
        id: created.id,
        trackCount: created.trackCount,
    }
}

function writePlaylistDirectDb(
    dbPath: string,
    userId: string,
    name: string,
    description: string,
    fileIds: string[],
    replace: boolean
): { action: 'created' | 'replaced' | 'skipped'; id: string; trackCount: number } {
    const sqlite = new Database(dbPath)
    try {
        const db = drizzle(sqlite, { schema })
        const existing = db
            .select({ id: playlists.id })
            .from(playlists)
            .where(and(eq(playlists.userId, userId), eq(playlists.name, name)))
            .get()

        if (existing && !replace) {
            const countRows = db
                .select({ id: playlistTracks.id })
                .from(playlistTracks)
                .where(eq(playlistTracks.playlistId, existing.id))
                .all()
            return { action: 'skipped', id: existing.id, trackCount: countRows.length }
        }

        const now = new Date().toISOString()
        const playlistId = existing?.id ?? `pl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

        db.transaction((tx) => {
            if (existing) {
                tx.update(playlists)
                    .set({ description, updatedAt: now })
                    .where(eq(playlists.id, playlistId))
                    .run()
                tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, playlistId)).run()
            } else {
                tx.insert(playlists)
                    .values({
                        id: playlistId,
                        userId,
                        name,
                        description,
                        isPublic: false,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .run()
            }

            fileIds.forEach((fileId, index) => {
                tx.insert(playlistTracks)
                    .values({
                        id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                        playlistId,
                        fileId,
                        position: index,
                        addedAt: now,
                    })
                    .run()
            })
        })

        return {
            action: existing ? 'replaced' : 'created',
            id: playlistId,
            trackCount: fileIds.length,
        }
    } finally {
        sqlite.close()
    }
}

async function main() {
    const options = parseArgs(Bun.argv.slice(2))
    const files = expandInputFiles(options.inputs)
    if (files.length === 0) {
        console.log('No .txt playlist files found.')
        return
    }
    if (options.nameOverride && files.length > 1) {
        throw new Error('--name can only be used when importing a single playlist file.')
    }

    const dbPath = resolveDbPath(options.dbPath, options.userId)
    const library = loadAudioLibrary(dbPath, options.userId)
    console.log(`Loaded ${library.length} audio tracks from ${dbPath} (user: ${options.userId})`)

    let apiUrl = options.apiUrl
    if (!options.dryRun && !apiUrl && !isFileWritable(dbPath)) {
        apiUrl = process.env.WOLFDRIVE_API_URL || 'http://localhost:3050'
        console.log(`Database is read-only for current user; using live API at ${apiUrl}`)
    }

    for (const filePath of files) {
        const playlistName = options.nameOverride?.trim() || playlistNameFromPath(filePath)
        const bytes = new Uint8Array(await Bun.file(filePath).arrayBuffer())
        const decoded = decodeAppleMusicExport(bytes)
        const tracks = parseAppleMusicPlaylist(decoded)
        const matchResult = matchAppleMusicTracks(tracks, library)

        const strategySummary = Object.entries(matchResult.strategyCounts)
            .filter(([, count]) => count > 0)
            .map(([strategy, count]) => `${strategy}=${count}`)
            .join(', ')

        console.log(`\n=== ${playlistName} (${filePath}) ===`)
        console.log(
            `Rows: ${tracks.length} | Matched: ${matchResult.matched.length}` +
                (strategySummary ? ` (${strategySummary})` : '') +
                ` | Duplicates skipped: ${matchResult.duplicates.length}` +
                ` | Unmatched: ${matchResult.unmatched.length}`
        )

        if (matchResult.duplicates.length > 0) {
            for (const dup of matchResult.duplicates) {
                console.log(`  [dup row ${dup.track.rowNumber}] ${dup.track.name} — ${dup.track.artist}`)
            }
        }

        if (matchResult.unmatched.length > 0) {
            for (const missing of matchResult.unmatched) {
                console.log(
                    `  [unmatched row ${missing.rowNumber}] ${missing.name} — ${missing.artist} (${missing.album || 'Unknown Album'})`
                )
            }
        }

        if (options.dryRun) {
            console.log(`  [dry-run] Would save "${playlistName}" with ${matchResult.matched.length} tracks.`)
            continue
        }

        const fileIds = matchResult.matched.map((m) => m.file.id)
        const description = `Imported from Apple Music (${playlistName}.txt)`
        const result = apiUrl
            ? await writePlaylistViaApi(apiUrl, playlistName, description, fileIds, options.replace)
            : writePlaylistDirectDb(dbPath, options.userId, playlistName, description, fileIds, options.replace)

        if (result.action === 'skipped') {
            console.log(
                `  Skipped "${playlistName}" (already exists as ${result.id} with ${result.trackCount} tracks; pass --replace to overwrite).`
            )
        } else {
            console.log(`  ${result.action === 'replaced' ? 'Replaced' : 'Created'} "${playlistName}" (${result.id}) with ${result.trackCount} tracks.`)
        }
    }
}

await main()
