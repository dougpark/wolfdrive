import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { classifyInboxItem } from './inbox'
import { createInboxApp } from '../routes/inbox'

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
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
})
