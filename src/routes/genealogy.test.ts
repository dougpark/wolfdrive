import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'
import { createGenealogyApp } from './genealogy'

const tempDirs: string[] = []

function createTestContext() {
    const sqlite = new Database(':memory:')
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: './drizzle' })
    const attachmentsDir = mkdtempSync(join(tmpdir(), 'wolfdrive-genealogy-test-'))
    tempDirs.push(attachmentsDir)
    const app = createGenealogyApp(db, attachmentsDir)
    return { app, db, attachmentsDir }
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        rmSync(dir, { recursive: true, force: true })
    }
})

describe('genealogy API routes', () => {
    test('manages people, unions, parent-child links, and prevents ancestry cycles', async () => {
        const { app } = createTestContext()

        const createPerson = async (payload: Record<string, unknown>) => {
            const res = await app.request('/people', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            })
            expect(res.status).toBe(201)
            return ((await res.json()) as { person: { id: string; displayName: string } }).person
        }

        const parentA = await createPerson({ displayName: 'Alice Park', birthDate: '1930' })
        const parentB = await createPerson({ displayName: 'Bob Park', birthDate: '1929-02-04' })
        const child = await createPerson({ displayName: 'Charlie Park', birthDate: '1960-05-12' })

        // Create union
        const unionRes = await app.request('/unions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                partnerAId: parentA.id,
                partnerBId: parentB.id,
                unionType: 'marriage',
                status: 'active',
                startDate: '1955-06-10',
            }),
        })
        expect(unionRes.status).toBe(201)
        const { union } = (await unionRes.json()) as { union: { id: string; startYear: number } }
        expect(union.startYear).toBe(1955)

        // Link parentA -> child
        const pcRes = await app.request('/parent-child', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parentId: parentA.id, childId: child.id, unionId: union.id }),
        })
        expect(pcRes.status).toBe(201)

        // Reject duplicate parent-child link
        const dupRes = await app.request('/parent-child', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parentId: parentA.id, childId: child.id }),
        })
        expect(dupRes.status).toBe(409)

        // Reject cycle: child -> parentA
        const cycleRes = await app.request('/parent-child', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parentId: child.id, childId: parentA.id }),
        })
        expect(cycleRes.status).toBe(400)

        // Fetch full graph
        const graphRes = await app.request('/graph')
        expect(graphRes.status).toBe(200)
        const graph = (await graphRes.json()) as {
            people: unknown[]
            unions: unknown[]
            parentChild: unknown[]
        }
        expect(graph.people.length).toBe(3)
        expect(graph.unions.length).toBe(1)
        expect(graph.parentChild.length).toBe(1)
    })

    test('manages stories, person links, and local attachment upload/serve/delete with disk cleanup', async () => {
        const { app, attachmentsDir } = createTestContext()

        const pRes = await app.request('/people', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ displayName: 'Douglas Park', birthDate: '1964-04-09' }),
        })
        const { person } = (await pRes.json()) as { person: { id: string } }

        // Create story linked to person
        const sRes = await app.request('/stories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Abilene Reunion',
                bodyMd: 'Great stories from the family reunion.',
                eventDate: '1995-06',
                isDraft: false,
                personIds: [person.id],
            }),
        })
        expect(sRes.status).toBe(201)
        const { story } = (await sRes.json()) as {
            story: { id: string; slug: string; eventYear: number; personIds: string[] }
        }
        expect(story.slug).toBe('abilene-reunion')
        expect(story.eventYear).toBe(1995)
        expect(story.personIds).toEqual([person.id])

        // Upload a local image attachment
        const form = new FormData()
        form.append('file', new File(['fake-png-bytes'], 'reunion.png', { type: 'image/png' }))
        form.append('storyId', story.id)
        form.append('caption', 'Reunion Photo')

        const uploadRes = await app.request('/attachments', {
            method: 'POST',
            body: form,
        })
        expect(uploadRes.status).toBe(201)
        const { attachment, snippet } = (await uploadRes.json()) as {
            attachment: { id: string; storedFilename: string; kind: string }
            snippet: string
        }
        expect(attachment.kind).toBe('image')
        expect(snippet).toBe(`![Reunion Photo](/api/genealogy/attachments/${attachment.id})`)
        const storedPath = join(attachmentsDir, attachment.storedFilename)
        expect(existsSync(storedPath)).toBe(true)

        // Serve attachment bytes back
        const serveRes = await app.request(`/attachments/${attachment.id}`)
        expect(serveRes.status).toBe(200)
        expect(serveRes.headers.get('content-type')).toBe('image/png')
        expect(await serveRes.text()).toBe('fake-png-bytes')

        // Deleting the story cleans up attachment file on disk too
        const delStoryRes = await app.request(`/stories/${story.id}`, { method: 'DELETE' })
        expect(delStoryRes.status).toBe(200)
        expect(existsSync(storedPath)).toBe(false)
    })

    test('exports self-contained HTML archive with draft filtering, safe JSON escaping, and inline/text-only attachment modes', async () => {
        const { app } = createTestContext()

        const pRes = await app.request('/people', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                displayName: 'Edgar Park',
                birthDate: '1890-05-27',
                notes: 'Safe test </script><script>alert(1)</script>',
            }),
        })
        const { person } = (await pRes.json()) as { person: { id: string } }

        // Published story with an uploaded image attachment
        const pubRes = await app.request('/stories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Published Farm Story',
                bodyMd: 'Placeholder',
                isDraft: false,
                personIds: [person.id],
            }),
        })
        const { story: pubStory } = (await pubRes.json()) as { story: { id: string } }

        const form = new FormData()
        form.append('file', new File(['PNGDATA'], 'farm.png', { type: 'image/png' }))
        form.append('storyId', pubStory.id)
        const upRes = await app.request('/attachments', { method: 'POST', body: form })
        const { attachment, snippet } = (await upRes.json()) as {
            attachment: { id: string }
            snippet: string
        }

        const pdfForm = new FormData()
        pdfForm.append('file', new File(['%PDF-1.4'], 'deed.pdf', { type: 'application/pdf' }))
        pdfForm.append('storyId', pubStory.id)
        const pdfRes = await app.request('/attachments', { method: 'POST', body: pdfForm })
        const { snippet: pdfSnippet } = (await pdfRes.json()) as {
            snippet: string
        }

        await app.request(`/stories/${pubStory.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bodyMd: `Look at this photo:\n\n${snippet}\n\n${pdfSnippet}` }),
        })

        // Draft story (should be excluded by default)
        await app.request('/stories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Secret Unfinished Draft',
                bodyMd: 'Work in progress',
                isDraft: true,
                personIds: [person.id],
            }),
        })

        // Summary endpoint (drafts excluded by default)
        const sumRes = await app.request('/export/summary')
        expect(sumRes.status).toBe(200)
        const { summary } = (await sumRes.json()) as {
            summary: {
                peopleCount: number
                publishedStoriesCount: number
                draftStoriesCount: number
                attachmentsCount: number
            }
        }
        expect(summary.peopleCount).toBe(1)
        expect(summary.publishedStoriesCount).toBe(1)
        expect(summary.draftStoriesCount).toBe(1)
        expect(summary.attachmentsCount).toBe(2)

        // Default HTML export: light theme, inline base64 image, excludes draft, escapes </script>
        const htmlRes = await app.request('/export/html?title=Vault%20Test')
        expect(htmlRes.status).toBe(200)
        expect(htmlRes.headers.get('content-type')).toContain('text/html')
        expect(htmlRes.headers.get('content-disposition')).toContain('vault-test-')
        const html = await htmlRes.text()

        expect(html).toContain('data-theme="light"')
        expect(html).toContain('id="theme-toggle"')
        expect(html).toContain('<button type="button" data-tab="tree" class="primary">Tree</button>')
        expect(html).toContain("let activeTab = 'tree';")
        expect(html).toContain('Published Farm Story')
        expect(html).not.toContain('Secret Unfinished Draft')
        expect(html).toContain('data:image/png;base64,UE5HREFUQQ==')
        expect(html).toContain('data:application/pdf;base64,')
        expect(html).toContain('target=\\"_blank\\"')
        expect(html).toContain('function dataUrlToBlobUrl(dataUrl)')
        expect(html).not.toContain('</script><script>alert(1)')

        // Include drafts + text-only mode
        const textOnlyRes = await app.request(
            `/export/html?includeAttachments=false&includeDrafts=true`,
        )
        expect(textOnlyRes.status).toBe(200)
        const textOnlyHtml = await textOnlyRes.text()
        expect(textOnlyHtml).toContain('Secret Unfinished Draft')
        expect(textOnlyHtml).not.toContain('data:image/png;base64,')

        // Verify the embedded JSON parses cleanly and bodyHtml omits the attachment URL
        const jsonMatch = textOnlyHtml.match(
            /<script type="application\/json" id="genealogy-archive">([\s\S]*?)<\/script>/,
        )
        expect(jsonMatch).not.toBeNull()
        const parsedArchive = JSON.parse(jsonMatch![1]!) as {
            stories: Array<{ title: string; bodyHtml: string }>
        }
        const exportedPub = parsedArchive.stories.find((s) => s.title === 'Published Farm Story')!
        expect(exportedPub.bodyHtml).toContain('[Image omitted in text-only export: farm.png]')
        expect(exportedPub.bodyHtml).not.toContain(`/api/genealogy/attachments/${attachment.id}`)

        // Default focus person resolves to Elton Allen Park (1930) when present
        const eltonRes = await app.request('/people', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                displayName: 'Elton Allen Park',
                birthDate: '1930-05-10',
                livingStatus: 'deceased',
            }),
        })
        expect(eltonRes.status).toBe(201)
        const { person: elton } = (await eltonRes.json()) as { person: { id: string } }

        const eltonHtmlRes = await app.request('/export/html')
        expect(eltonHtmlRes.status).toBe(200)
        const eltonHtml = await eltonHtmlRes.text()
        const eltonJsonMatch = eltonHtml.match(
            /<script type="application\/json" id="genealogy-archive">([\s\S]*?)<\/script>/,
        )
        expect(eltonJsonMatch).not.toBeNull()
        const eltonArchive = JSON.parse(eltonJsonMatch![1]!) as { focusPersonId: string | null }
        expect(eltonArchive.focusPersonId).toBe(elton.id)
    })
})
