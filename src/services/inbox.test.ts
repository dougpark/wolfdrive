import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as schema from '../db/schema'
import {
    classifyInboxItem,
    isWritableLibraryFile,
    renameWritableLibraryFile,
    saveMarkdownAttachment,
    writeWritableLibraryFile,
} from './inbox'
import { createInboxApp } from '../routes/inbox'
import { createBookmarksApp } from '../routes/bookmarks'

const tempDirs: string[] = []

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'wolfdrive-inbox-test-'))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const d = tempDirs.pop()!
        if (existsSync(d)) rmSync(d, { recursive: true, force: true })
    }
})

function createTestDb() {
    const sqlite = new Database(':memory:')
    sqlite.exec(`
        CREATE TABLE app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE inbox_items (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT 'bookmark',
            title TEXT,
            url TEXT,
            content TEXT,
            site_name TEXT,
            favicon_url TEXT,
            preview_image_url TEXT,
            stored_filename TEXT,
            original_filename TEXT,
            mime_type TEXT,
            size_bytes INTEGER,
            tags TEXT NOT NULL DEFAULT '[]',
            source TEXT NOT NULL DEFAULT 'ios-shortcut',
            is_pinned INTEGER NOT NULL DEFAULT 0,
            is_archived INTEGER NOT NULL DEFAULT 0,
            filed_target TEXT,
            filed_category_id TEXT,
            filed_category_name TEXT,
            filed_media_file_id TEXT,
            filed_bookmark_id TEXT,
            filed_at TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE bookmarks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            url TEXT NOT NULL,
            description TEXT,
            site_name TEXT,
            favicon_url TEXT,
            preview_image_url TEXT,
            folder TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            is_favorite INTEGER NOT NULL DEFAULT 0,
            is_archived INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'inbox',
            inbox_item_id TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT,
            avatar_url TEXT,
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE categories (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            parent_id TEXT,
            name TEXT NOT NULL,
            slug TEXT NOT NULL,
            icon TEXT NOT NULL DEFAULT 'folder',
            color TEXT,
            default_filter TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE media_directories (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            path TEXT NOT NULL,
            label TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            last_scanned_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            default_category_id TEXT
        );
        CREATE TABLE media_files (
            id TEXT PRIMARY KEY,
            directory_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            path TEXT NOT NULL UNIQUE,
            relative_path TEXT NOT NULL,
            filename TEXT NOT NULL,
            extension TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            media_category TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            indexed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            ai_summary TEXT,
            ai_tags TEXT,
            ai_model TEXT,
            ai_indexed_mtime_ms INTEGER,
            category_id TEXT,
            category_source TEXT,
            audio_title TEXT,
            audio_artist TEXT,
            audio_album_artist TEXT,
            audio_album TEXT,
            audio_track_number INTEGER,
            audio_disc_number INTEGER,
            audio_year INTEGER,
            audio_duration_sec REAL,
            play_count INTEGER NOT NULL DEFAULT 0,
            last_played_at TEXT
        );
        CREATE TABLE tags (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            slug TEXT NOT NULL,
            color TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE file_tags (
            file_id TEXT NOT NULL,
            tag_id TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
    `)
    return { sqlite, db: drizzle(sqlite, { schema }) }
}

describe('inbox classification', () => {
    it('classifies bookmarks, music URLs, images, files, and plain text', () => {
        expect(classifyInboxItem({ content: 'Check this out https://news.ycombinator.com/item?id=123' })).toEqual({
            kind: 'bookmark',
            resolvedUrl: 'https://news.ycombinator.com/item?id=123',
            siteName: 'news.ycombinator.com',
        })
        expect(classifyInboxItem({ url: 'https://music.apple.com/us/album/speaking-in-tongues/123' }).kind).toBe('music')
        expect(classifyInboxItem({ url: 'https://open.spotify.com/track/abc' }).kind).toBe('music')
        expect(classifyInboxItem({ hasFile: true, mimeType: 'image/jpeg', filename: 'photo.jpg' }).kind).toBe('image')
        expect(classifyInboxItem({ hasFile: true, mimeType: 'application/pdf', filename: 'doc.pdf' }).kind).toBe('file')
        expect(classifyInboxItem({ content: 'Remember to buy milk' }).kind).toBe('text')
    })
})

describe('inbox Hono routes', () => {
    it('enforces Bearer token auth, ingests JSON/text/multipart shares, and supports rotation + cleanup', async () => {
        const { db } = createTestDb()
        const inboxDir = makeTempDir()
        const app = createInboxApp(db as unknown as typeof import('../db').db, {
            inboxDir,
            skipMetadataFetch: true,
        })

        // 1. Fetch auto-generated token
        const tokenRes = await app.request('/token')
        expect(tokenRes.status).toBe(200)
        const { token } = await tokenRes.json() as { token: string }
        expect(token.startsWith('wd_inbox_')).toBe(true)

        // 2. Reject missing/invalid Bearer token
        const unauthRes = await app.request('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.com' }),
        })
        expect(unauthRes.status).toBe(401)

        // 3. Accept JSON bookmark share with Bearer token
        const bmRes = await app.request('/', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ url: 'https://example.com/article', title: 'Great Article', tags: 'reading,tech' }),
        })
        expect(bmRes.status).toBe(201)
        const bmJson = await bmRes.json() as any
        expect(bmJson.ok).toBe(true)
        expect(bmJson.item.kind).toBe('bookmark')
        expect(bmJson.item.tags).toEqual(['reading', 'tech'])

        // 4. Accept raw plain-text share (Apple Shortcut simple body)
        const txtRes = await app.request('/', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'text/plain',
            },
            body: 'https://open.spotify.com/track/42',
        })
        expect(txtRes.status).toBe(201)
        const txtJson = await txtRes.json() as any
        expect(txtJson.item.kind).toBe('music')

        // 4b. Accept application/x-www-form-urlencoded (Apple Shortcut Form with text-only fields)
        const urlEncRes = await app.request('/', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: 'item=https%3A%2F%2Fwww.tcu.edu%2Fnews%2F2026%2Ftcu-expert-explains-the-many-faces-of-ai.php',
        })
        expect(urlEncRes.status).toBe(201)
        const urlEncJson = await urlEncRes.json() as any
        expect(urlEncJson.item.kind).toBe('bookmark')
        expect(urlEncJson.item.url).toBe('https://www.tcu.edu/news/2026/tcu-expert-explains-the-many-faces-of-ai.php')

        // 5. Accept multipart image upload & serve it back
        const form = new FormData()
        form.append('item', new File([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], 'snap.jpg', { type: 'image/jpeg' }))
        const imgShareRes = await app.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: form,
        })
        expect(imgShareRes.status).toBe(201)
        const imgJson = await imgShareRes.json() as any
        expect(imgJson.item.kind).toBe('image')

        const fileRes = await app.request(`/items/${imgJson.item.id}/file`)
        expect(fileRes.status).toBe(200)
        expect(fileRes.headers.get('content-type')).toBe('image/jpeg')

        // 5b. Unwrap macOS Safari Share Sheet .html export into a clean bookmark
        const safariHtml = `<!doctype html><html><head>
            <title>TCU News</title>
            <link rel="canonical" href="https://www.tcu.edu/news/2026/reuben-burch.php" />
            <meta property="og:title" content="TCU's Reuben Burch named 2026 NAI Fellow" />
            <meta property="og:description" content="National Academy of Inventors honor" />
            <meta property="og:image" content="https://www.tcu.edu/img/burch.jpg" />
        </head><body></body></html>`
        const htmlForm = new FormData()
        htmlForm.append('file', new File([Buffer.from(safariHtml)], 'TCU.html', { type: 'text/html;charset=utf-8' }))
        const htmlShareRes = await app.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: htmlForm,
        })
        expect(htmlShareRes.status).toBe(201)
        const htmlJson = await htmlShareRes.json() as any
        expect(htmlJson.item.kind).toBe('bookmark')
        expect(htmlJson.item.url).toBe('https://www.tcu.edu/news/2026/reuben-burch.php')
        expect(htmlJson.item.title).toBe("TCU's Reuben Burch named 2026 NAI Fellow")
        expect(htmlJson.item.previewImageUrl).toBe('https://www.tcu.edu/img/burch.jpg')
        expect(htmlJson.item.fileUrl).toBeNull()

        // 5c. Accept raw binary image/jpeg body (iOS Shortcuts Request Body = "File")
        const rawJpegRes = await app.request('/', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'image/jpeg',
            },
            body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]),
        })
        expect(rawJpegRes.status).toBe(201)
        const rawJpegJson = await rawJpegRes.json() as any
        expect(rawJpegJson.item.kind).toBe('image')
        expect(rawJpegJson.item.mimeType).toBe('image/jpeg')
        expect(rawJpegJson.item.fileUrl).toBeTruthy()

        // 6. List items & counts
        const listRes = await app.request('/items')
        const listJson = await listRes.json() as any
        expect(listJson.counts.all).toBe(6)
        expect(listJson.counts.bookmark).toBe(3)
        expect(listJson.counts.music).toBe(1)
        expect(listJson.counts.image).toBe(2)

        // 7. Rotate token invalidates old token
        const rotRes = await app.request('/token/regenerate', { method: 'POST' })
        const { token: newToken } = await rotRes.json() as { token: string }
        expect(newToken).not.toBe(token)

        const oldTokenRes = await app.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
            body: 'hello',
        })
        expect(oldTokenRes.status).toBe(401)

        // 8. Delete image item removes file on disk
        const delRes = await app.request(`/items/${imgJson.item.id}`, { method: 'DELETE' })
        expect(delRes.status).toBe(200)
        expect(existsSync(join(inboxDir, imgJson.item.id))).toBe(false)
    })

    it('downloads direct image URLs shared from iOS Safari into local Image items', async () => {
        const { db } = createTestDb()
        const inboxDir = makeTempDir()
        const fakeFetch: typeof fetch = (async () =>
            new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
                status: 200,
                headers: { 'Content-Type': 'image/jpeg' },
            })) as unknown as typeof fetch

        const app = createInboxApp(db as unknown as typeof import('../db').db, {
            inboxDir,
            fetchFn: fakeFetch,
        })
        const { token } = await (await app.request('/token')).json() as { token: string }

        const res = await app.request('/', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'text/plain',
            },
            body: 'https://www.tcu.edu/images/subscribe-500x334.jpg',
        })
        expect(res.status).toBe(201)
        const json = await res.json() as any
        expect(json.item.kind).toBe('image')
        expect(json.item.url).toBe('https://www.tcu.edu/images/subscribe-500x334.jpg')
        expect(json.item.fileUrl).toBeTruthy()
        expect(json.item.previewImageUrl).toBe(json.item.fileUrl)
    })

    it('files bookmarks to /api/bookmarks and photos/notes into library directory + media_files, archiving inbox rows', async () => {
        const { db } = createTestDb()
        const inboxDir = makeTempDir()
        const inboxLibraryDir = makeTempDir()

        await db.insert(schema.users).values({ id: 'usr_default', name: 'Doug', isDefault: true })
        await db.insert(schema.categories).values([
            { id: 'cat_photos', userId: 'usr_default', name: 'Photos', slug: 'photos', icon: 'image' },
            { id: 'cat_docs', userId: 'usr_default', name: 'Documents', slug: 'documents', icon: 'file-text' },
        ])

        const inboxApp = createInboxApp(db as unknown as typeof import('../db').db, {
            inboxDir,
            inboxLibraryDir,
            skipMetadataFetch: true,
        })
        const bookmarksApp = createBookmarksApp(db as unknown as typeof import('../db').db, {
            skipMetadataFetch: true,
        })
        const { token } = await (await inboxApp.request('/token')).json() as { token: string }

        // 1. Share bookmark -> file to Bookmarks
        const bmShare = await (await inboxApp.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.com/guide', title: 'Guide' }),
        })).json() as any

        const fileBmRes = await inboxApp.request(`/items/${bmShare.item.id}/file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'bookmarks', tags: 'reference,reading' }),
        })
        expect(fileBmRes.status).toBe(200)
        const fileBmJson = await fileBmRes.json() as any
        expect(fileBmJson.item.isArchived).toBe(true)
        expect(fileBmJson.item.filedTarget).toBe('bookmarks')
        expect(fileBmJson.bookmarkId).toBeTruthy()

        const bmList = await (await bookmarksApp.request('/')).json() as any
        expect(bmList.counts.all).toBe(1)
        expect(bmList.bookmarks[0].url).toBe('https://example.com/guide')
        expect(bmList.bookmarks[0].tags).toEqual(['reference', 'reading'])

        // 2. Share image -> file as raw image to Photos (asMarkdown: false)
        const form = new FormData()
        form.append('file', new File([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], 'sunset.jpg', { type: 'image/jpeg' }))
        const imgShare = await (await inboxApp.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: form,
        })).json() as any

        const fileImgRes = await inboxApp.request(`/items/${imgShare.item.id}/file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'library', categoryId: 'cat_photos', tags: 'vacation', asMarkdown: false }),
        })
        expect(fileImgRes.status).toBe(200)
        const fileImgJson = await fileImgRes.json() as any
        expect(fileImgJson.item.isArchived).toBe(true)
        expect(fileImgJson.item.filedTarget).toBe('library')
        expect(fileImgJson.item.filedCategoryName).toBe('Photos')
        expect(fileImgJson.mediaFileId).toBeTruthy()

        const indexed = await db.select().from(schema.mediaFiles)
        expect(indexed.length).toBe(1)
        expect(indexed[0]!.categoryId).toBe('cat_photos')
        expect(indexed[0]!.categorySource).toBe('manual')
        expect(indexed[0]!.extension).toBe('jpg')
        expect(indexed[0]!.mediaCategory).toBe('image')
        expect(existsSync(indexed[0]!.path)).toBe(true)
        // Staging folder should be cleaned up
        expect(existsSync(join(inboxDir, imgShare.item.id))).toBe(false)

        // 2b. Share image -> default filing as Markdown document in Documents with ./attachments/ image + YAML frontmatter
        const mdForm = new FormData()
        mdForm.append('file', new File([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], 'diagram.jpg', { type: 'image/jpeg' }))
        const imgMdShare = await (await inboxApp.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: mdForm,
        })).json() as any

        const fileImgMdRes = await inboxApp.request(`/items/${imgMdShare.item.id}/file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'library', categoryId: 'cat_docs', title: 'Whiteboard Diagram', tags: 'arch,notes' }),
        })
        expect(fileImgMdRes.status).toBe(200)
        const afterMd = await db.select().from(schema.mediaFiles)
        const mdFile = afterMd[1]!
        expect(mdFile.extension).toBe('md')
        expect(mdFile.mediaCategory).toBe('document')
        expect(mdFile.categoryId).toBe('cat_docs')
        const mdText = readFileSync(mdFile.path, 'utf8')
        expect(mdText).toContain('---')
        expect(mdText).toContain('title: Whiteboard Diagram')
        expect(mdText).toContain('tags: [arch, notes]')
        expect(mdText).toContain('![Whiteboard Diagram](./attachments/')
        const attachMatch = mdText.match(/\.\/attachments\/([^\)]+)/)
        expect(attachMatch?.[1]).toBeTruthy()
        expect(existsSync(join(dirname(mdFile.path), 'attachments', attachMatch![1]!))).toBe(true)

        // Verify writable guard, atomic save, and extra attachment upload
        expect(isWritableLibraryFile(mdFile.path, inboxLibraryDir)).toBe(true)
        expect(isWritableLibraryFile('/media/personal/readonly.md', inboxLibraryDir)).toBe(false)
        expect(isWritableLibraryFile(indexed[0]!.path, inboxLibraryDir)).toBe(false)

        const savedMeta = writeWritableLibraryFile(mdFile.path, `${mdText}\nAdded follow-up notes.\n`, inboxLibraryDir)
        expect(savedMeta.sizeBytes).toBeGreaterThan(mdText.length)
        expect(readFileSync(mdFile.path, 'utf8')).toContain('Added follow-up notes.')

        const extraAttach = await saveMarkdownAttachment(
            mdFile.path,
            { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), filename: 'extra.png', mimeType: 'image/png' },
            inboxLibraryDir,
        )
        expect(extraAttach.relativeRef.startsWith('./attachments/')).toBe(true)
        expect(existsSync(join(dirname(mdFile.path), 'attachments', extraAttach.filename))).toBe(true)

        // Verify rename preserves date prefix, updates frontmatter + heading, and leaves attachments intact
        const renamed = renameWritableLibraryFile(mdFile.path, 'Kitchen Remodel Notes', {
            customLibraryDir: inboxLibraryDir,
            updateFrontmatter: true,
        })
        expect(renamed.newFilename).toMatch(/^\d{4}-\d{2}-\d{2}-kitchen-remodel-notes\.md$/)
        expect(existsSync(renamed.newPath)).toBe(true)
        expect(existsSync(mdFile.path)).toBe(false)
        const renamedText = readFileSync(renamed.newPath, 'utf8')
        expect(renamedText).toContain('title: Kitchen Remodel Notes')
        expect(renamedText).toContain('# Kitchen Remodel Notes')
        expect(existsSync(join(dirname(renamed.newPath), 'attachments', attachMatch![1]!))).toBe(true)

        // 3. Share plain text note -> file to Documents (writes .md file with YAML frontmatter)
        const noteShare = await (await inboxApp.request('/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
            body: 'Remember to renew domain next month',
        })).json() as any

        const fileNoteRes = await inboxApp.request(`/items/${noteShare.item.id}/file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'library', categoryId: 'cat_docs' }),
        })
        expect(fileNoteRes.status).toBe(200)
        const allMedia = await db.select().from(schema.mediaFiles)
        expect(allMedia.length).toBe(3)
        expect(allMedia[2]!.extension).toBe('md')
        expect(existsSync(allMedia[2]!.path)).toBe(true)
        expect(readFileSync(allMedia[2]!.path, 'utf8')).toContain('Remember to renew domain next month')
    })
})
