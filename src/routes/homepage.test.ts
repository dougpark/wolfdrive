import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import * as schema from '../db/schema'
import { createHomepageApp } from './homepage'
import type { HomepageLink } from '../types/homepage'

function createTestDb() {
    const sqlite = new Database(':memory:')
    sqlite.exec(`
        CREATE TABLE app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE homepage_links (
            id TEXT PRIMARY KEY NOT NULL,
            title TEXT NOT NULL,
            url TEXT NOT NULL,
            description TEXT,
            category TEXT DEFAULT 'Homelab' NOT NULL,
            icon TEXT DEFAULT 'link' NOT NULL,
            open_in_new_tab INTEGER DEFAULT 1 NOT NULL,
            is_pinned INTEGER DEFAULT 0 NOT NULL,
            is_visible INTEGER DEFAULT 1 NOT NULL,
            sort_order INTEGER DEFAULT 0 NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
        );
        CREATE INDEX homepage_links_sort_order_idx ON homepage_links (sort_order);
    `)
    return drizzle(sqlite, { schema })
}

describe('Homepage Links API', () => {
    it('auto-seeds default links once and supports CRUD + reorder + URL validation', async () => {
        const db = createTestDb()
        const app = createHomepageApp(db)

        const seedRes = await app.request('/links')
        expect(seedRes.status).toBe(200)
        const seeded = (await seedRes.json()) as { links: HomepageLink[] }
        expect(seeded.links.length).toBeGreaterThanOrEqual(5)
        expect(seeded.links[0]!.url).toBe('/share')

        // Reject unsafe URL protocol
        const badRes = await app.request('/links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: 'Bad', url: 'javascript:alert(1)' }),
        })
        expect(badRes.status).toBe(400)

        // Create a new link
        const createRes = await app.request('/links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Router Admin',
                url: 'http://192.168.1.1',
                description: 'Home router',
                category: 'Network',
                icon: 'globe',
            }),
        })
        expect(createRes.status).toBe(201)
        const created = (await createRes.json()) as HomepageLink
        expect(created.title).toBe('Router Admin')

        // Hide the link and check public vs includeHidden
        const patchRes = await app.request(`/links/${created.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isVisible: false, description: 'Updated router' }),
        })
        expect(patchRes.status).toBe(200)
        const patched = (await patchRes.json()) as HomepageLink
        expect(patched.isVisible).toBe(false)
        expect(patched.description).toBe('Updated router')

        const publicRes = await app.request('/links')
        const publicData = (await publicRes.json()) as { links: HomepageLink[] }
        expect(publicData.links.some((l) => l.id === created.id)).toBe(false)

        const allRes = await app.request('/links?includeHidden=true')
        const allData = (await allRes.json()) as { links: HomepageLink[] }
        expect(allData.links.some((l) => l.id === created.id)).toBe(true)

        // Reorder: move created link to the top
        const reversed = [created.id, ...allData.links.filter((l) => l.id !== created.id).map((l) => l.id)]
        const reorderRes = await app.request('/links/reorder', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderedIds: reversed }),
        })
        expect(reorderRes.status).toBe(200)
        const reordered = (await reorderRes.json()) as { links: HomepageLink[] }
        expect(reordered.links[0]!.id).toBe(created.id)

        // Delete link
        const delRes = await app.request(`/links/${created.id}`, { method: 'DELETE' })
        expect(delRes.status).toBe(200)

        // Bulk import skips duplicates (including :3000 vs http://aistation.local:3000) and imports new links
        const importRes = await app.request('/links/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                links: [
                    { title: 'Duplicate WebUI', url: 'http://aistation.local:3000', category: 'AIStation Services' },
                    { title: 'Pi-hole', url: 'http://pihole.local/admin', category: 'Home Network', icon: 'shield' },
                ],
            }),
        })
        expect(importRes.status).toBe(201)
        const importData = (await importRes.json()) as { imported: HomepageLink[]; skipped: number }
        expect(importData.imported).toHaveLength(1)
        expect(importData.imported[0]!.title).toBe('Pi-hole')
        expect(importData.skipped).toBe(1)
    })
})
