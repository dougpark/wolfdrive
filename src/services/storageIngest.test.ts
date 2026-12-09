import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let temporary: string
let mediaPath: string
let child: ReturnType<typeof Bun.spawn>
let base: string
let sqlite: Database
let directoryId: string
let tagId: string

async function request(path: string, method = 'GET', body?: unknown) {
    return fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}

beforeAll(async () => {
    temporary = mkdtempSync(join(tmpdir(), 'wolfdrive-ingest-test-'))
    mkdirSync(join(temporary, 'data'))
    mediaPath = join(temporary, 'media')
    mkdirSync(mediaPath)
    writeFileSync(join(mediaPath, 'report.txt'), 'original')
    sqlite = new Database(join(temporary, 'data', 'wolfdrive.db'))
    migrate(drizzle(sqlite), { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })
    sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Test', 1)").run()
    const portFile = join(temporary, 'port')
    const entry = new URL('../index.ts', import.meta.url).pathname
    const script = `const app = (await import(${JSON.stringify(entry)})).default; const server = Bun.serve({ ...app, hostname: '127.0.0.1', port: 0 }); await Bun.write(process.env.TEST_PORT_FILE, String(server.port));`
    child = Bun.spawn([process.execPath, '-e', script], {
        cwd: temporary,
        env: { ...process.env, TEST_PORT_FILE: portFile, MEDIA_HOST_PATH: '/host/storage', MEDIA_CONTAINER_PATH: '/media' },
        stdout: 'ignore',
        stderr: 'inherit',
    })
    for (let i = 0; i < 100 && !existsSync(portFile); i++) {
        if (child.exitCode !== null) throw new Error(`Test server exited: ${child.exitCode}`)
        await Bun.sleep(50)
    }
    if (!existsSync(portFile)) throw new Error('Test server did not start')
    base = `http://127.0.0.1:${readFileSync(portFile, 'utf8')}`
})

afterAll(async () => {
    if (child && child.exitCode === null) {
        child.kill()
        await child.exited
    }
    sqlite?.close()
    if (temporary) rmSync(temporary, { recursive: true, force: true })
})

test('dynamic categories, directory defaults, file-type rules, batch assign, merge, and AI metadata search work together', async () => {
    const storage = await (await request('/api/settings/storage')).json() as { hostPath: string; containerPath: string; schedule: { intervalSeconds: number | null } }
    expect(storage.hostPath).toBe('/host/storage')
    expect(storage.containerPath).toBe('/media')
    expect(storage.schedule.intervalSeconds).toBeNull()

    // Create categories & rules
    const docsRes = await request('/api/categories', 'POST', { name: 'Documents', icon: 'file-text' })
    expect(docsRes.status).toBe(201)
    const docsCat = await docsRes.json() as { id: string; slug: string }

    const booksRes = await request('/api/categories', 'POST', { name: 'Books', icon: 'book' })
    expect(booksRes.status).toBe(201)
    const booksCat = await booksRes.json() as { id: string; slug: string }

    const archiveRes = await request('/api/categories', 'POST', { name: 'Archive', icon: 'archive' })
    expect(archiveRes.status).toBe(201)
    const archiveCat = await archiveRes.json() as { id: string; slug: string }

    // File-type rule: .txt -> Documents
    const ruleRes = await request('/api/category-rules', 'POST', {
        categoryId: docsCat.id,
        matchType: 'extension',
        pattern: '.TXT',
        priority: 10,
    })
    expect(ruleRes.status).toBe(201)

    // Directory validation & creation with defaultCategoryId (folder default beats file-type rule)
    expect((await request('/api/directories', 'POST', { path: mediaPath, defaultCategoryId: 'missing' })).status).toBe(400)
    const add = await request('/api/directories', 'POST', { path: mediaPath, defaultCategoryId: booksCat.id })
    expect(add.status).toBe(201)
    directoryId = (await add.json() as { id: string }).id

    writeFileSync(join(mediaPath, 'notes.pdf'), 'pdf-bytes')
    expect((await request(`/api/scan/${directoryId}`, 'POST')).status).toBe(200)

    const list = await (await request('/api/directories')).json() as { id: string; defaultCategoryId: string | null }[]
    expect(list[0]?.defaultCategoryId).toBe(booksCat.id)

    // Both files got folder default 'Books' (not rule 'Documents')
    const booksFiles = await (await request(`/api/files?categorySlug=${booksCat.slug}`)).json() as { id: string; filename: string; categoryId: string; categorySource: string }[]
    expect(booksFiles).toHaveLength(2)
    expect(booksFiles.every((f) => f.categoryId === booksCat.id && f.categorySource === 'folder')).toBe(true)

    const reportFile = booksFiles.find((f) => f.filename === 'report.txt')!
    expect(await (await request('/api/files?search=report')).json()).toHaveLength(1)

    // Manual override survives subsequent rescan even when file content changes
    expect((await request(`/api/files/${reportFile.id}/category`, 'PUT', { categoryId: docsCat.id })).status).toBe(200)
    sqlite.query("UPDATE media_files SET ai_summary = ?, ai_tags = ?, ai_model = ?, ai_indexed_mtime_ms = mtime_ms WHERE id = ?")
        .run('Annual finances', JSON.stringify(['deductions']), 'test-model', reportFile.id)
    expect(await (await request('/api/files?search=finances')).json()).toHaveLength(1)
    expect(await (await request('/api/files?search=deductions')).json()).toHaveLength(1)

    writeFileSync(join(mediaPath, 'report.txt'), 'updated file content')
    expect((await request(`/api/scan/${directoryId}`, 'POST')).status).toBe(200)
    expect(await (await request('/api/files?search=deductions')).json()).toEqual([])
    const afterRescan = await (await request(`/api/files/${reportFile.id}`)).json() as { categoryId: string; categorySource: string }
    expect(afterRescan.categoryId).toBe(docsCat.id)
    expect(afterRescan.categorySource).toBe('manual')

    // Batch assign by filter query (moves all files in directory to Archive)
    const batchRes = await request('/api/files/category/batch', 'POST', {
        filter: { directoryId },
        categoryId: archiveCat.id,
    })
    expect(batchRes.status).toBe(200)
    expect((await batchRes.json() as { fileCount: number }).fileCount).toBe(2)
    expect(await (await request(`/api/files?categoryId=${archiveCat.id}`)).json()).toHaveLength(2)

    // Merge Archive into Documents
    expect((await request(`/api/categories/${archiveCat.id}/merge`, 'POST', { targetCategoryId: docsCat.id })).status).toBe(200)
    expect(await (await request(`/api/files?categoryId=${docsCat.id}`)).json()).toHaveLength(2)

    // Clear directory default category & batch reset to auto -> .txt uses rule (Documents), .pdf becomes uncategorized
    expect((await request(`/api/directories/${directoryId}/category`, 'PATCH', { defaultCategoryId: null })).status).toBe(200)
    expect((await request('/api/files/category/batch', 'POST', { filter: { directoryId }, mode: 'auto' })).status).toBe(200)
    expect(await (await request(`/api/files?categoryId=${docsCat.id}`)).json()).toHaveLength(1)
    expect(await (await request('/api/files?categoryId=uncategorized')).json()).toHaveLength(1)

    // Deleting a category sets its files to uncategorized
    expect((await request(`/api/categories/${docsCat.id}`, 'DELETE')).status).toBe(200)
    expect(await (await request('/api/files?categoryId=uncategorized')).json()).toHaveLength(2)

    // Clean up directory & remaining category
    expect((await request(`/api/directories/${directoryId}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/categories/${booksCat.id}`, 'DELETE')).status).toBe(200)
})

test('schedule validates input, persists, and can be disabled', async () => {
    expect((await request('/api/settings/scan-schedule', 'PUT', { intervalSeconds: 30 })).status).toBe(400)
    const response = await request('/api/settings/scan-schedule', 'PUT', { intervalSeconds: 3600 })
    expect(response.status).toBe(200)
    const storage = await (await request('/api/settings/storage')).json() as { schedule: { intervalSeconds: number } }
    expect(storage.schedule.intervalSeconds).toBe(3600)
    const disabled = await (await request('/api/settings/scan-schedule', 'PUT', { intervalSeconds: null })).json() as { nextRunAt: string | null }
    expect(disabled.nextRunAt).toBeNull()
})

test('ignore review previews, cancels, detects stale changes, and applies without touching source files', async () => {
    const vault = join(temporary, 'review-vault')
    mkdirSync(vault)
    mkdirSync(join(vault, '.obsidian'))
    const excluded = join(vault, '.obsidian', 'workspace.json')
    const changed = join(vault, 'changed.txt')
    const missing = join(vault, 'missing.txt')
    const added = join(vault, 'new.txt')
    writeFileSync(excluded, 'settings')
    writeFileSync(changed, 'before')
    writeFileSync(missing, 'old')
    const folderResponse = await request('/api/directories', 'POST', { path: vault })
    const folder = await folderResponse.json() as { id: string }
    expect((await request(`/api/scan/${folder.id}`, 'POST')).status).toBe(200)
    const rows = sqlite.query('SELECT id, path FROM media_files WHERE directory_id = ?').all(folder.id) as { id: string; path: string }[]
    const excludedId = rows.find((row) => row.path === excluded)!.id
    const changedId = rows.find((row) => row.path === changed)!.id
    const tag = await (await request('/api/tags', 'POST', { name: 'Research' })).json() as { id: string }
    expect((await request(`/api/files/${excludedId}/tags`, 'PUT', { tagIds: [tag.id] })).status).toBe(200)
    const reviewCat = await (await request('/api/categories', 'POST', { name: 'Research' })).json() as { id: string }
    expect((await request(`/api/files/${excludedId}/category`, 'PUT', { categoryId: reviewCat.id })).status).toBe(200)
    sqlite.query("INSERT INTO reading_state (id, user_id, file_id, percent_read) VALUES ('review-reading', 'usr_default', ?, 40)").run(excludedId)
    sqlite.query('UPDATE media_files SET ai_summary = ?, ai_tags = ? WHERE id = ?')
        .run('Important research summary', '["archive"]', excludedId)
    sqlite.query('UPDATE media_files SET ai_summary = ? WHERE id = ?').run('Old summary', changedId)
    writeFileSync(changed, 'changed to different content')
    unlinkSync(missing)
    writeFileSync(added, 'new content')
    const oldRules = await (await request('/api/settings/ignore')).json()
    const body = { patterns: ['.obsidian'] }
    expect((await request('/api/settings/ignore', 'POST', body)).status).toBe(409)

    async function preview() {
        const response = await request('/api/settings/ignore/preview', 'POST', body)
        expect(response.status).toBe(200)
        return await response.json() as { id: string; counts: { added: number; changed: number; removed: number }; missingCount: number }
    }
    const first = await preview()
    expect(first.counts).toEqual({ added: 1, changed: 1, removed: 2 })
    expect(first.missingCount).toBe(1)
    const page = await (await request(`/api/settings/ignore/preview/${first.id}?kind=removed`)).json() as {
        items: { path: string; impact: { tags: string[]; categories: string[]; aiSummary: string; aiTags: string[]; hasReadingProgress: boolean } }[]
    }
    const excludedChange = page.items.find((item) => item.path === excluded)!
    expect(excludedChange.impact).toEqual({
        tags: ['Research'], categories: ['Research'], aiSummary: 'Important research summary',
        aiTags: ['archive'], hasReadingProgress: true,
    })
    expect(await (await request('/api/settings/ignore')).json()).toEqual(oldRules)
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE id = ?').get(excludedId)).toEqual({ count: 1 })
    expect((await request(`/api/settings/ignore/preview/${first.id}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/settings/ignore/preview/${first.id}/accept`, 'POST')).status).toBe(404)

    const databaseStale = await preview()
    sqlite.query('UPDATE media_files SET ai_summary = ? WHERE id = ?').run('Updated research', excludedId)
    expect((await request(`/api/settings/ignore/preview/${databaseStale.id}/accept`, 'POST')).status).toBe(409)
    expect(await (await request('/api/settings/ignore')).json()).toEqual(oldRules)

    const filesystemStale = await preview()
    const extra = join(vault, 'late.txt')
    writeFileSync(extra, 'late')
    expect((await request(`/api/settings/ignore/preview/${filesystemStale.id}/accept`, 'POST')).status).toBe(409)
    unlinkSync(extra)

    const approved = await preview()
    sqlite.exec("CREATE TRIGGER deny_review_delete BEFORE DELETE ON media_files BEGIN SELECT RAISE(ABORT, 'test failure'); END")
    expect((await request(`/api/settings/ignore/preview/${approved.id}/accept`, 'POST')).status).toBe(500)
    expect(await (await request('/api/settings/ignore')).json()).toEqual(oldRules)
    expect(sqlite.query('SELECT count(*) AS count FROM file_tags WHERE file_id = ?').get(excludedId)).toEqual({ count: 1 })
    expect(sqlite.query('SELECT count(*) AS count FROM reading_state WHERE file_id = ?').get(excludedId)).toEqual({ count: 1 })
    sqlite.exec('DROP TRIGGER deny_review_delete')
    expect((await request(`/api/settings/ignore/preview/${approved.id}/accept`, 'POST')).status).toBe(200)
    expect(await (await request('/api/settings/ignore')).json()).toEqual(['.obsidian'])
    expect(existsSync(excluded)).toBe(true)
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE id = ?').get(excludedId)).toEqual({ count: 0 })
    expect(sqlite.query('SELECT count(*) AS count FROM file_tags WHERE file_id = ?').get(excludedId)).toEqual({ count: 0 })
    expect(sqlite.query('SELECT count(*) AS count FROM reading_state WHERE file_id = ?').get(excludedId)).toEqual({ count: 0 })
    expect(sqlite.query('SELECT count(*) AS count FROM tags WHERE id = ?').get(tag.id)).toEqual({ count: 1 })
    expect(sqlite.query('SELECT ai_summary FROM media_files WHERE id = ?').get(changedId)).toEqual({ ai_summary: null })
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE path = ?').get(added)).toEqual({ count: 1 })
    expect((await request(`/api/scan/${folder.id}`, 'POST')).status).toBe(200)
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE path = ?').get(excluded)).toEqual({ count: 0 })
})

test('review handles overlapping folders and rejects incomplete scans', async () => {
    const root = join(temporary, 'overlap')
    const childFolder = join(root, 'child')
    mkdirSync(root)
    mkdirSync(childFolder)
    const file = join(childFolder, 'item.txt')
    writeFileSync(file, 'research')
    const parent = await (await request('/api/directories', 'POST', { path: root })).json() as { id: string }
    expect((await request(`/api/scan/${parent.id}`, 'POST')).status).toBe(200)
    const fileRow = sqlite.query('SELECT id FROM media_files WHERE path = ?').get(file) as { id: string }
    const childDirectory = await (await request('/api/directories', 'POST', { path: childFolder })).json() as { id: string }
    const parentCat = await (await request('/api/categories', 'POST', { name: 'Parent folder' })).json() as { id: string }
    const childCat = await (await request('/api/categories', 'POST', { name: 'Child folder' })).json() as { id: string }
    await request(`/api/directories/${parent.id}/category`, 'PATCH', { defaultCategoryId: parentCat.id })
    await request(`/api/directories/${childDirectory.id}/category`, 'PATCH', { defaultCategoryId: childCat.id })
    const result = await request('/api/settings/ignore/preview', 'POST', { patterns: ['overlap/child/'] })
    expect(result.status).toBe(200)
    const preview = await result.json() as { id: string }
    const changes = await (await request(`/api/settings/ignore/preview/${preview.id}?kind=changed`)).json() as {
        items: { path: string; after: { directoryId: string } }[]
    }
    const reassignment = changes.items.find((item) => item.path === file)!
    expect(reassignment.after.directoryId).toBe(childDirectory.id)
    await request(`/api/directories/${childDirectory.id}/category`, 'PATCH', { defaultCategoryId: null })
    expect((await request(`/api/settings/ignore/preview/${preview.id}/accept`, 'POST')).status).toBe(409)
    const revised = await (await request('/api/settings/ignore/preview', 'POST', { patterns: ['overlap/child/'] })).json() as { id: string }
    expect((await request(`/api/settings/ignore/preview/${revised.id}/accept`, 'POST')).status).toBe(200)
    expect(sqlite.query('SELECT directory_id FROM media_files WHERE id = ?').get(fileRow.id)).toEqual({ directory_id: childDirectory.id })

    const absent = await (await request('/api/directories', 'POST', { path: join(temporary, 'not-mounted') })).json() as { id: string }
    const failed = await request('/api/settings/ignore/preview', 'POST', { patterns: ['*.txt'] })
    expect(failed.status).toBe(500)
    expect(await (await request('/api/settings/ignore')).json()).toEqual(['overlap/child/'])
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE id = ?').get(fileRow.id)).toEqual({ count: 1 })
    await request(`/api/directories/${absent.id}`, 'DELETE')
})

test('review pages large removal lists and leaves disabled folders untouched', async () => {
    const bulk = join(temporary, 'bulk')
    const disabled = join(temporary, 'disabled')
    mkdirSync(bulk)
    mkdirSync(disabled)
    for (let i = 0; i < 55; i++) writeFileSync(join(bulk, `file-${i}.txt`), 'bulk')
    const disabledFile = join(disabled, 'disabled.txt')
    writeFileSync(disabledFile, 'keep')
    const bulkDir = await (await request('/api/directories', 'POST', { path: bulk })).json() as { id: string }
    const disabledDir = await (await request('/api/directories', 'POST', { path: disabled })).json() as { id: string }
    expect((await request(`/api/scan/${bulkDir.id}`, 'POST')).status).toBe(200)
    expect((await request(`/api/scan/${disabledDir.id}`, 'POST')).status).toBe(200)
    sqlite.query('UPDATE media_directories SET enabled = 0 WHERE id = ?').run(disabledDir.id)
    const response = await request('/api/settings/ignore/preview', 'POST', { patterns: ['bulk/', 'disabled/'] })
    expect(response.status).toBe(200)
    const review = await response.json() as { id: string; counts: { removed: number }; disabledDirectories: string[] }
    expect(review.counts.removed).toBe(55)
    expect(review.disabledDirectories).toContain(disabled)
    const first = await (await request(`/api/settings/ignore/preview/${review.id}?kind=removed&offset=0`)).json() as { items: unknown[]; total: number }
    const second = await (await request(`/api/settings/ignore/preview/${review.id}?kind=removed&offset=50`)).json() as { items: unknown[]; total: number }
    expect([first.items.length, second.items.length, first.total, second.total]).toEqual([50, 5, 55, 55])
    expect((await request(`/api/settings/ignore/preview/${review.id}/accept`, 'POST')).status).toBe(200)
    expect(sqlite.query('SELECT count(*) AS count FROM media_files WHERE path = ?').get(disabledFile)).toEqual({ count: 1 })
    expect(existsSync(join(bulk, 'file-0.txt'))).toBe(true)
})

test('excludeTags filters out files with excluded tags while keeping untagged and other-tagged files', async () => {
    const dir = join(temporary, 'tag-exclude')
    mkdirSync(dir)
    writeFileSync(join(dir, 'one-star.txt'), 'a')
    writeFileSync(join(dir, 'five-star.txt'), 'b')
    writeFileSync(join(dir, 'both.txt'), 'c')
    writeFileSync(join(dir, 'untagged.txt'), 'd')

    const folder = await (await request('/api/directories', 'POST', { path: dir })).json() as { id: string }
    expect((await request(`/api/scan/${folder.id}`, 'POST')).status).toBe(200)

    const files = await (await request(`/api/files?directoryId=${folder.id}`)).json() as { id: string; filename: string }[]
    const byName = new Map(files.map((f) => [f.filename, f.id]))

    const oneStar = await (await request('/api/tags', 'POST', { name: '1-Star' })).json() as { id: string }
    const fiveStar = await (await request('/api/tags', 'POST', { name: '5-Star' })).json() as { id: string }
    const fav = await (await request('/api/tags', 'POST', { name: 'Favorite' })).json() as { id: string }

    expect((await request(`/api/files/${byName.get('one-star.txt')}/tags`, 'PUT', { tagIds: [oneStar.id] })).status).toBe(200)
    expect((await request(`/api/files/${byName.get('five-star.txt')}/tags`, 'PUT', { tagIds: [fiveStar.id, fav.id] })).status).toBe(200)
    expect((await request(`/api/files/${byName.get('both.txt')}/tags`, 'PUT', { tagIds: [oneStar.id, fav.id] })).status).toBe(200)

    // Exclude 1-Star: keeps five-star.txt and untagged.txt, drops one-star.txt and both.txt
    const notOneStar = await (await request(`/api/files?directoryId=${folder.id}&excludeTags=${oneStar.id}`)).json() as { filename: string }[]
    expect(notOneStar.map((f) => f.filename).sort()).toEqual(['five-star.txt', 'untagged.txt'])

    // Combine include (Favorite) + exclude (1-Star): keeps only five-star.txt
    const favNotOneStar = await (await request(`/api/files?directoryId=${folder.id}&tags=${fav.id}&excludeTags=${oneStar.id}`)).json() as { filename: string }[]
    expect(favNotOneStar.map((f) => f.filename)).toEqual(['five-star.txt'])

    // Exclude multiple tags (1-Star, 5-Star): keeps only untagged.txt
    const neitherStar = await (await request(`/api/files?directoryId=${folder.id}&excludeTags=${oneStar.id},${fiveStar.id}`)).json() as { filename: string }[]
    expect(neitherStar.map((f) => f.filename)).toEqual(['untagged.txt'])

    // Boolean search query: OR, NOT, -, quotes, parentheses, and field qualifiers (including rows with NULL ai_summary)
    const searchOr = await (await request(`/api/files?directoryId=${folder.id}&search=${encodeURIComponent('one-star OR untagged')}`)).json() as { filename: string }[]
    expect(searchOr.map((f) => f.filename).sort()).toEqual(['one-star.txt', 'untagged.txt'])

    const searchNotTag = await (await request(`/api/files?directoryId=${folder.id}&search=${encodeURIComponent('-tag:1-Star')}`)).json() as { filename: string }[]
    expect(searchNotTag.map((f) => f.filename).sort()).toEqual(['five-star.txt', 'untagged.txt'])

    const searchNotPlain = await (await request(`/api/files?directoryId=${folder.id}&search=${encodeURIComponent('NOT 1-Star')}`)).json() as { filename: string }[]
    expect(searchNotPlain.map((f) => f.filename).sort()).toEqual(['five-star.txt', 'untagged.txt'])

    const searchGrouped = await (await request(`/api/files?directoryId=${folder.id}&search=${encodeURIComponent('(tag:Favorite OR untagged) -tag:1-Star ext:txt')}`)).json() as { filename: string }[]
    expect(searchGrouped.map((f) => f.filename).sort()).toEqual(['five-star.txt', 'untagged.txt'])

    expect((await request(`/api/directories/${folder.id}`, 'DELETE')).status).toBe(200)
})

test('audio album playlists group multi-artist albums and artist playlists gather all artist tracks', async () => {
    const musicDir = join(temporary, 'music-playlists')
    mkdirSync(join(musicDir, 'Artist A', 'Movie Soundtrack'), { recursive: true })
    mkdirSync(join(musicDir, 'Artist B', 'Movie Soundtrack'), { recursive: true })
    mkdirSync(join(musicDir, 'Artist A', 'Solo Album'), { recursive: true })
    mkdirSync(join(musicDir, 'Queen', 'Greatest Hits'), { recursive: true })
    mkdirSync(join(musicDir, 'Elton John', 'Greatest Hits'), { recursive: true })

    writeFileSync(join(musicDir, 'Artist A', 'Movie Soundtrack', '01 - Intro.mp3'), 'mp3-a')
    writeFileSync(join(musicDir, 'Artist B', 'Movie Soundtrack', '02 - Theme.mp3'), 'mp3-b')
    writeFileSync(join(musicDir, 'Artist A', 'Solo Album', '01 - Solo.mp3'), 'mp3-solo')
    writeFileSync(join(musicDir, 'Queen', 'Greatest Hits', '01 - Bohemian.mp3'), 'mp3-q')
    writeFileSync(join(musicDir, 'Elton John', 'Greatest Hits', '01 - Rocket.mp3'), 'mp3-e')

    const folder = await (await request('/api/directories', 'POST', { path: musicDir })).json() as { id: string }
    expect((await request(`/api/scan/${folder.id}`, 'POST')).status).toBe(200)

    const files = await (await request(`/api/files?directoryId=${folder.id}`)).json() as { id: string; filename: string; audioArtist: string | null; audioAlbum: string | null }[]
    const byName = new Map(files.map((f) => [f.filename, f]))

    // Scanner falls back to artist/album/title folder structure when audio tags aren't present
    expect(byName.get('01 - Intro.mp3')?.audioArtist).toBe('Artist A')
    expect(byName.get('01 - Intro.mp3')?.audioAlbum).toBe('Movie Soundtrack')

    // Give Queen & Elton John explicit albumArtist tags to verify same-named albums stay separate
    sqlite.query('UPDATE media_files SET audio_album_artist = ? WHERE id = ?').run('Queen', byName.get('01 - Bohemian.mp3')!.id)
    sqlite.query('UPDATE media_files SET audio_album_artist = ? WHERE id = ?').run('Elton John', byName.get('01 - Rocket.mp3')!.id)

    // Multi-artist album playlist includes both Artist A and Artist B tracks on Movie Soundtrack
    const soundtrack = await (await request(`/api/audio/${byName.get('01 - Intro.mp3')!.id}/album`)).json() as { filename: string }[]
    expect(soundtrack.map((t) => t.filename)).toEqual(['01 - Intro.mp3', '02 - Theme.mp3'])

    // Artist playlist for Artist A spans both Movie Soundtrack and Solo Album
    const artistA = await (await request(`/api/audio/${byName.get('01 - Intro.mp3')!.id}/artist`)).json() as { filename: string }[]
    expect(artistA.map((t) => t.filename)).toEqual(['01 - Intro.mp3', '01 - Solo.mp3'])

    // Explicit ?artist= override lets clicking another artist on a compilation build their playlist
    const artistB = await (await request(`/api/audio/${byName.get('01 - Intro.mp3')!.id}/artist?artist=${encodeURIComponent('Artist B')}`)).json() as { filename: string }[]
    expect(artistB.map((t) => t.filename)).toEqual(['02 - Theme.mp3'])

    // Distinct single-artist albums sharing the title "Greatest Hits" do not mix
    const queenAlbum = await (await request(`/api/audio/${byName.get('01 - Bohemian.mp3')!.id}/album`)).json() as { filename: string }[]
    expect(queenAlbum.map((t) => t.filename)).toEqual(['01 - Bohemian.mp3'])

    // Dedicated playlists: create across multiple artists/albums, prevent duplicates, reorder, remove, delete
    const createdPlRes = await request('/api/playlists', 'POST', {
        name: 'Road Trip',
        description: 'Favorites for driving',
        fileIds: [byName.get('01 - Bohemian.mp3')!.id, byName.get('01 - Intro.mp3')!.id],
    })
    expect(createdPlRes.status).toBe(201)
    const pl = await createdPlRes.json() as { id: string; name: string; trackCount: number }
    expect(pl.name).toBe('Road Trip')
    expect(pl.trackCount).toBe(2)

    // Adding a mix of duplicate and new tracks skips duplicates and preserves order
    const addRes = await request(`/api/playlists/${pl.id}/tracks`, 'POST', {
        fileIds: [byName.get('01 - Intro.mp3')!.id, byName.get('01 - Rocket.mp3')!.id],
    })
    expect(addRes.status).toBe(200)
    expect(await addRes.json()).toEqual({ addedCount: 1, skippedDuplicates: 1, trackCount: 3 })

    // Reorder tracks and verify persisted order
    const reorderedIds = [
        byName.get('01 - Rocket.mp3')!.id,
        byName.get('01 - Bohemian.mp3')!.id,
        byName.get('01 - Intro.mp3')!.id,
    ]
    const reorderRes = await request(`/api/playlists/${pl.id}/tracks/reorder`, 'PUT', { fileIds: reorderedIds })
    expect(reorderRes.status).toBe(200)
    const detailAfterReorder = await (await request(`/api/playlists/${pl.id}`)).json() as { tracks: { id: string }[] }
    expect(detailAfterReorder.tracks.map((t) => t.id)).toEqual(reorderedIds)

    // Remove a track and verify remaining tracks stay ordered
    expect((await request(`/api/playlists/${pl.id}/tracks/${byName.get('01 - Bohemian.mp3')!.id}`, 'DELETE')).status).toBe(200)
    const detailAfterRemove = await (await request(`/api/playlists/${pl.id}`)).json() as { tracks: { id: string }[]; trackCount: number }
    expect(detailAfterRemove.trackCount).toBe(2)
    expect(detailAfterRemove.tracks.map((t) => t.id)).toEqual([
        byName.get('01 - Rocket.mp3')!.id,
        byName.get('01 - Intro.mp3')!.id,
    ])

    // Search by artist: and album: qualifiers
    const byArtistSearch = await (await request(`/api/files?directoryId=${folder.id}&search=${encodeURIComponent('artist:"Artist A"')}`)).json() as { filename: string }[]
    expect(byArtistSearch.map((f) => f.filename).sort()).toEqual(['01 - Intro.mp3', '01 - Solo.mp3'])

    // Web scrobble & listening history
    const scrobbleRes = await request(`/api/audio/${byName.get('01 - Intro.mp3')!.id}/scrobble`, 'POST', { source: 'web' })
    expect(scrobbleRes.status).toBe(200)
    const scrobbleBody = await scrobbleRes.json() as { playCount: number; lastPlayedAt: string }
    expect(scrobbleBody.playCount).toBe(1)
    expect(scrobbleBody.lastPlayedAt).toBeTruthy()

    const historyRes = await request('/api/audio/history?limit=5')
    expect(historyRes.status).toBe(200)
    const history = await historyRes.json() as { source: string; file: { id: string } }[]
    expect(history[0]?.file.id).toBe(byName.get('01 - Intro.mp3')!.id)
    expect(history[0]?.source).toBe('web')

    expect((await request(`/api/playlists/${pl.id}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/playlists/${pl.id}`)).status).toBe(404)

    // Instant Playlist from a seed song creates "{song title} YYYY-MM-DD" with seed song first + similar tracks
    const instantRes = await request('/api/playlists/instant', 'POST', {
        fileId: byName.get('01 - Intro.mp3')!.id,
        count: 10,
    })
    expect(instantRes.status).toBe(201)
    const instantPl = await instantRes.json() as { id: string; name: string; trackCount: number }
    expect(instantPl.name).toMatch(/^01 - Intro \d{4}-\d{2}-\d{2}$/)
    expect(instantPl.trackCount).toBeGreaterThanOrEqual(2)
    const instantDetail = await (await request(`/api/playlists/${instantPl.id}`)).json() as { tracks: { id: string }[] }
    expect(instantDetail.tracks[0]?.id).toBe(byName.get('01 - Intro.mp3')!.id)
    expect(instantDetail.tracks.map((t) => t.id)).toContain(byName.get('01 - Solo.mp3')!.id)
    expect((await request(`/api/playlists/${instantPl.id}`, 'DELETE')).status).toBe(200)

    // Song Info profile endpoint returns track info, AI profile fields, embedding preview, and nearest neighbors
    const { encodeEmbedding } = await import('./musicEnricher')
    const introId = byName.get('01 - Intro.mp3')!.id
    const soloId = byName.get('01 - Solo.mp3')!.id
    sqlite.query(`
        INSERT INTO audio_profiles (file_id, genres, mood_summary, llm_model, embedding_model, embedding, embedding_dim, has_embedded_art, has_folder_art, replay_gain_track_db)
        VALUES (?, '["Synth-Pop"]', 'Warm analog synth intro.', 'gemma4:12b', 'bge-m3', ?, 4, 0, 0, -5.25)
    `).run(introId, encodeEmbedding([1, 0, 0, 0]))
    sqlite.query(`
        INSERT INTO audio_profiles (file_id, genres, mood_summary, llm_model, embedding_model, embedding, embedding_dim)
        VALUES (?, '["Synth-Pop"]', 'Upbeat synth track.', 'gemma4:12b', 'bge-m3', ?, 4)
    `).run(soloId, encodeEmbedding([0.98, 0.2, 0, 0]))

    const profileRes = await request(`/api/audio/${introId}/profile`)
    expect(profileRes.status).toBe(200)
    const profileBody = await profileRes.json() as {
        track: { id: string }
        profile: { genres: string[]; moodSummary: string; embeddingDim: number; embeddingPreview: number[]; replayGainTrackDb: number }
        nearestNeighbors: { id: string; similarity: number }[]
    }
    expect(profileBody.track.id).toBe(introId)
    expect(profileBody.profile.genres).toEqual(['Synth-Pop'])
    expect(profileBody.profile.moodSummary).toBe('Warm analog synth intro.')
    expect(profileBody.profile.embeddingDim).toBe(4)
    expect(profileBody.profile.embeddingPreview).toHaveLength(4)
    expect(profileBody.profile.replayGainTrackDb).toBe(-5.25)
    expect(profileBody.nearestNeighbors[0]?.id).toBe(soloId)
    expect(profileBody.nearestNeighbors[0]?.similarity).toBeGreaterThan(0.95)

    expect((await request(`/api/directories/${folder.id}`, 'DELETE')).status).toBe(200)
})

test('folder-path segment rules override folder defaults and file-type rules and re-categorize non-manual files on rescan', async () => {
    const root = join(temporary, 'path-rules')
    mkdirSync(join(root, 'AppleNotes', '2025'), { recursive: true })
    mkdirSync(join(root, 'Mail', 'Inbox'), { recursive: true })
    mkdirSync(join(root, 'thumbnails'), { recursive: true })
    mkdirSync(join(root, 'voicemail'), { recursive: true })
    mkdirSync(join(root, 'Other'), { recursive: true })

    writeFileSync(join(root, 'AppleNotes', '2025', 'note.pdf'), 'note')
    writeFileSync(join(root, 'AppleNotes', '2025', 'manual.pdf'), 'manual-note')
    writeFileSync(join(root, 'Mail', 'Inbox', 'msg.txt'), 'mail')
    writeFileSync(join(root, 'thumbnails', 'thumb.txt'), 'thumb')
    writeFileSync(join(root, 'voicemail', 'vm.txt'), 'vm')
    writeFileSync(join(root, 'Other', 'mail.pdf'), 'filename-only')

    const docsCat = await (await request('/api/categories', 'POST', { name: 'PathDocs', icon: 'file-text' })).json() as { id: string }
    const notesCat = await (await request('/api/categories', 'POST', { name: 'AppleNotes', icon: 'folder' })).json() as { id: string }
    const mailCat = await (await request('/api/categories', 'POST', { name: 'Mail', icon: 'folder' })).json() as { id: string }

    // Initial scan with folder default = PathDocs (before path_contains rules exist)
    const dir = await (await request('/api/directories', 'POST', { path: root, defaultCategoryId: docsCat.id })).json() as { id: string }
    expect((await request(`/api/scan/${dir.id}`, 'POST')).status).toBe(200)

    const initialFiles = await (await request(`/api/files?directoryId=${dir.id}`)).json() as { id: string; filename: string; categoryId: string | null; categorySource: string | null }[]
    expect(initialFiles).toHaveLength(6)
    expect(initialFiles.every((f) => f.categoryId === docsCat.id && f.categorySource === 'folder')).toBe(true)

    // Manually pin manual.pdf to PathDocs so rescan must not overwrite it
    const manualFile = initialFiles.find((f) => f.filename === 'manual.pdf')!
    expect((await request(`/api/files/${manualFile.id}/category`, 'PUT', { categoryId: docsCat.id })).status).toBe(200)

    // Add folder-path rules (with mixed case and slashes to verify normalization)
    const notesRuleRes = await request('/api/category-rules', 'POST', {
        categoryId: notesCat.id,
        matchType: 'path_contains',
        pattern: '/AppleNotes/',
    })
    expect(notesRuleRes.status).toBe(201)
    expect((await notesRuleRes.json() as { pattern: string }).pattern).toBe('applenotes')

    const mailRuleRes = await request('/api/category-rules', 'POST', {
        categoryId: mailCat.id,
        matchType: 'path_contains',
        pattern: 'Mail',
    })
    expect(mailRuleRes.status).toBe(201)

    // Rescan: non-manual files in matching folder segments are re-categorized;
    // partial folder names (thumbnails, voicemail), filenames (mail.pdf), and manual files are untouched.
    expect((await request(`/api/scan/${dir.id}`, 'POST')).status).toBe(200)
    const afterRescan = await (await request(`/api/files?directoryId=${dir.id}`)).json() as { filename: string; categoryId: string | null; categorySource: string | null }[]
    const byName = new Map(afterRescan.map((f) => [f.filename, f]))

    expect(byName.get('note.pdf')).toMatchObject({ categoryId: notesCat.id, categorySource: 'rule' })
    expect(byName.get('manual.pdf')).toMatchObject({ categoryId: docsCat.id, categorySource: 'manual' })
    expect(byName.get('msg.txt')).toMatchObject({ categoryId: mailCat.id, categorySource: 'rule' })
    expect(byName.get('thumb.txt')).toMatchObject({ categoryId: docsCat.id, categorySource: 'folder' })
    expect(byName.get('vm.txt')).toMatchObject({ categoryId: docsCat.id, categorySource: 'folder' })
    expect(byName.get('mail.pdf')).toMatchObject({ categoryId: docsCat.id, categorySource: 'folder' })

    expect((await request(`/api/directories/${dir.id}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/categories/${docsCat.id}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/categories/${notesCat.id}`, 'DELETE')).status).toBe(200)
    expect((await request(`/api/categories/${mailCat.id}`, 'DELETE')).status).toBe(200)
})


