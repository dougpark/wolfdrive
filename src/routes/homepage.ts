import { Hono } from 'hono'
import type { db as defaultDb } from '../db'
import {
    createHomepageLink,
    deleteHomepageLink,
    HomepageLinkError,
    listHomepageLinks,
    reorderHomepageLinks,
    updateHomepageLink,
} from '../services/homepage'
import type { HomepageLinkIcon, HomepageLinkInput } from '../types/homepage'

type DbClient = typeof defaultDb

export function createHomepageApp(db: DbClient) {
    const app = new Hono()

    app.get('/links', async (c) => {
        const includeHidden = c.req.query('includeHidden') === 'true'
        const links = await listHomepageLinks(db, { includeHidden })
        return c.json({ links })
    })

    app.post('/links', async (c) => {
        try {
            const body = await c.req.json<Partial<HomepageLinkInput>>().catch(() => ({} as Partial<HomepageLinkInput>))
            const created = await createHomepageLink(db, {
                title: typeof body.title === 'string' ? body.title : '',
                url: typeof body.url === 'string' ? body.url : '',
                description: typeof body.description === 'string' ? body.description : null,
                category: typeof body.category === 'string' ? body.category : undefined,
                icon: body.icon as HomepageLinkIcon | undefined,
                openInNewTab: typeof body.openInNewTab === 'boolean' ? body.openInNewTab : undefined,
                isVisible: typeof body.isVisible === 'boolean' ? body.isVisible : undefined,
                sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : undefined,
            })
            return c.json(created, 201)
        } catch (err) {
            if (err instanceof HomepageLinkError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to create link'
            return c.json({ error: message }, 500)
        }
    })

    app.put('/links/reorder', async (c) => {
        const body = await c.req.json<{ orderedIds?: unknown }>().catch(() => ({} as Record<string, unknown>))
        if (!Array.isArray(body.orderedIds)) {
            return c.json({ error: 'orderedIds array is required' }, 400)
        }
        const ids = body.orderedIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        const links = await reorderHomepageLinks(db, ids)
        return c.json({ links })
    })

    app.patch('/links/:id', async (c) => {
        try {
            const body = await c.req.json<Partial<HomepageLinkInput>>().catch(() => ({} as Partial<HomepageLinkInput>))
            const updated = await updateHomepageLink(db, c.req.param('id'), body)
            if (!updated) return c.json({ error: 'Link not found' }, 404)
            return c.json(updated)
        } catch (err) {
            if (err instanceof HomepageLinkError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to update link'
            return c.json({ error: message }, 500)
        }
    })

    app.delete('/links/:id', async (c) => {
        const deleted = await deleteHomepageLink(db, c.req.param('id'))
        if (!deleted) return c.json({ error: 'Link not found' }, 404)
        return c.json({ deleted: true })
    })

    return app
}
