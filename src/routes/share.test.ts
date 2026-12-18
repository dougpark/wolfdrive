import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '../db/schema'
import { createShareApp } from './share'
import { ShareBroadcaster } from '../services/share'
import type { ShareItem, ShareSessionSummary, ShareSessionsResponse, ShareSseEvent } from '../types/share'

const tempDirs: string[] = []

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'wolfdrive-share-test-'))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
})

function createTestDb() {
    const sqlite = new Database(':memory:')
    sqlite.exec('PRAGMA foreign_keys = ON;')
    sqlite.exec(`
        CREATE TABLE share_sessions (
            id TEXT PRIMARY KEY NOT NULL,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            is_default INTEGER DEFAULT 0 NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
        );
        CREATE UNIQUE INDEX share_sessions_slug_idx ON share_sessions (slug);
        CREATE INDEX share_sessions_updated_at_idx ON share_sessions (updated_at);
        CREATE TABLE share_items (
            id TEXT PRIMARY KEY NOT NULL,
            session_id TEXT NOT NULL REFERENCES share_sessions(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            content TEXT,
            original_filename TEXT,
            stored_filename TEXT,
            mime_type TEXT,
            size_bytes INTEGER,
            sender_label TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
        );
        CREATE INDEX share_items_session_created_idx ON share_items (session_id, created_at);
    `)
    return drizzle(sqlite, { schema })
}

describe('Share API', () => {
    it('auto-creates the default Quick Share session and manages named sessions', async () => {
        const db = createTestDb()
        const shareDir = makeTempDir()
        const app = createShareApp(db, { shareDir })

        const listRes = await app.request('/sessions')
        expect(listRes.status).toBe(200)
        const listData = await listRes.json() as ShareSessionsResponse
        expect(listData.sessions).toHaveLength(1)
        expect(listData.sessions[0]!.slug).toBe('quick-share')
        expect(listData.sessions[0]!.isDefault).toBe(true)

        // Default session cannot be deleted
        const delDefaultRes = await app.request(`/sessions/${listData.sessions[0]!.id}`, { method: 'DELETE' })
        expect(delDefaultRes.status).toBe(400)

        // Create named session
        const createRes = await app.request('/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Windows Setup' }),
        })
        expect(createRes.status).toBe(201)
        const created = await createRes.json() as ShareSessionSummary
        expect(created.slug).toBe('windows-setup')
        expect(created.isDefault).toBe(false)

        // Rename session
        const renameRes = await app.request(`/sessions/${created.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Windows 11 Setup' }),
        })
        expect(renameRes.status).toBe(200)
        const renamed = await renameRes.json() as ShareSessionSummary
        expect(renamed.name).toBe('Windows 11 Setup')

        // Delete named session
        const delRes = await app.request(`/sessions/${created.id}`, { method: 'DELETE' })
        expect(delRes.status).toBe(200)

        const afterRes = await app.request('/sessions')
        const afterData = await afterRes.json() as ShareSessionsResponse
        expect(afterData.sessions).toHaveLength(1)
    })

    it('shares text and files, serves downloads, and cleans up disk files on delete/clear', async () => {
        const db = createTestDb()
        const shareDir = makeTempDir()
        const broadcaster = new ShareBroadcaster()
        const app = createShareApp(db, { shareDir, broadcaster })

        const createRes = await app.request('/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Mac to Win' }),
        })
        const session = await createRes.json() as ShareSessionSummary

        const receivedEvents: ShareSseEvent[] = []
        const unsubscribe = broadcaster.subscribe(session.id, (evt) => receivedEvents.push(evt))

        // Post text
        const textRes = await app.request(`/sessions/${session.id}/text`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: 'https://example.com/setup', senderLabel: "Doug's Mac" }),
        })
        expect(textRes.status).toBe(201)
        const textItem = await textRes.json() as ShareItem
        expect(textItem.kind).toBe('text')
        expect(textItem.senderLabel).toBe("Doug's Mac")

        // Upload a PNG image + a regular file
        const form = new FormData()
        form.append('senderLabel', 'Windows Desktop')
        form.append('files', new File([new Uint8Array([137, 80, 78, 71])], 'screenshot.png', { type: 'image/png' }))
        form.append('files', new File(['hello world'], 'notes.txt', { type: 'text/plain' }))

        const uploadRes = await app.request(`/sessions/${session.id}/files`, {
            method: 'POST',
            body: form,
        })
        expect(uploadRes.status).toBe(201)
        const uploaded = await uploadRes.json() as { items: ShareItem[] }
        expect(uploaded.items).toHaveLength(2)

        const pngItem = uploaded.items.find((i) => i.originalFilename === 'screenshot.png')!
        const txtItem = uploaded.items.find((i) => i.originalFilename === 'notes.txt')!
        expect(pngItem.previewUrl).toBe(`/api/share/items/${pngItem.id}/download?inline=1`)
        expect(txtItem.previewUrl).toBeNull()

        // Download as attachment
        const dlRes = await app.request(`/items/${txtItem.id}/download`)
        expect(dlRes.status).toBe(200)
        expect(dlRes.headers.get('content-disposition')).toContain('attachment')
        expect(await dlRes.text()).toBe('hello world')

        // Inline image preview
        const inlineRes = await app.request(`/items/${pngItem.id}/download?inline=1`)
        expect(inlineRes.status).toBe(200)
        expect(inlineRes.headers.get('content-disposition')).toContain('inline')

        // Lookup by slug works for bookmarked URLs
        const itemsRes = await app.request(`/sessions/${session.slug}/items`)
        expect(itemsRes.status).toBe(200)
        const itemsData = await itemsRes.json() as { session: ShareSessionSummary; items: ShareItem[] }
        expect(itemsData.items).toHaveLength(3)
        expect(itemsData.session.fileCount).toBe(2)

        const sessionDiskDir = join(shareDir, session.id)
        expect(readdirSync(sessionDiskDir)).toHaveLength(2)

        // Delete one file item -> unlinked from disk
        const delItemRes = await app.request(`/items/${txtItem.id}`, { method: 'DELETE' })
        expect(delItemRes.status).toBe(200)
        expect(readdirSync(sessionDiskDir)).toHaveLength(1)

        // Clear session -> removes remaining items and directory
        const clearRes = await app.request(`/sessions/${session.id}/clear`, { method: 'POST' })
        expect(clearRes.status).toBe(200)
        expect(existsSync(sessionDiskDir)).toBe(false)

        // Events were published for text + 2 files + delete + clear
        expect(receivedEvents.map((e) => e.type)).toEqual([
            'item_added',
            'item_added',
            'item_added',
            'item_deleted',
            'session_cleared',
        ])

        unsubscribe()
    })
})
