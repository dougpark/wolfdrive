import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import * as schema from '../db/schema'
import { buildCombinedSearchCondition, buildSearchCondition, parseSearchQuery } from './searchQuery'

describe('category default search filters', () => {
    test('combines default and user queries independently and supports pausing', async () => {
        const sqlite = new Database(':memory:')
        try {
            const db = drizzle(sqlite, { schema })
            migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })
            sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('u', 'User', 1)").run()
            sqlite.query("INSERT INTO media_directories (id, user_id, path, enabled) VALUES ('d', 'u', '/notes', 1)").run()
            sqlite.query("INSERT INTO categories (id, user_id, name, slug, default_filter) VALUES ('c', 'u', 'Notes', 'notes', ?)").run('-path:"/Attachments/"')
            const insert = sqlite.query(`
                INSERT INTO media_files (id, directory_id, user_id, category_id, path, relative_path, filename, extension, mime_type, media_category, size_bytes, mtime_ms)
                VALUES (?, 'd', 'u', 'c', ?, ?, ?, 'md', 'text/markdown', 'document', 1, 1)
            `)
            insert.run('one', '/notes/one.md', 'one.md', 'one.md')
            insert.run('two', '/notes/two.md', 'two.md', 'two.md')
            insert.run('attachment', '/notes/Attachments/two.md', 'Attachments/two.md', 'two.md')

            const [category] = await db.select().from(schema.categories).where(eq(schema.categories.id, 'c'))
            const queryIds = async (defaultFilter: string | null, search: string | null) => {
                const rows = await db.select({ id: schema.mediaFiles.id }).from(schema.mediaFiles).where(and(
                    eq(schema.mediaFiles.categoryId, 'c'),
                    buildCombinedSearchCondition('u', defaultFilter, search),
                ))
                return rows.map((row) => row.id).sort()
            }

            expect(category?.defaultFilter).toBe('-path:"/Attachments/"')
            expect(await queryIds(category!.defaultFilter, 'name:one OR name:two')).toEqual(['one', 'two'])
            expect(await queryIds(category!.defaultFilter, 'name:one OR (name:two')).toEqual(['one', 'two'])
            expect(await queryIds(category!.defaultFilter, null)).toEqual(['one', 'two'])
            expect(await queryIds(null, 'name:two')).toEqual(['attachment', 'two'])
            expect(await queryIds(null, null)).toEqual(['attachment', 'one', 'two'])
        } finally {
            sqlite.close()
        }
    })
})

describe('parseSearchQuery', () => {
    test('parses implicit AND, explicit AND/OR, NOT/-, quotes, and precedence', () => {
        expect(parseSearchQuery('vacation 2025')).toEqual({
            type: 'and',
            children: [
                { type: 'term', value: 'vacation' },
                { type: 'term', value: '2025' },
            ],
        })

        expect(parseSearchQuery('(invoice OR receipt) 2025 -draft')).toEqual({
            type: 'and',
            children: [
                {
                    type: 'or',
                    children: [
                        { type: 'term', value: 'invoice' },
                        { type: 'term', value: 'receipt' },
                    ],
                },
                { type: 'term', value: '2025' },
                { type: 'not', child: { type: 'term', value: 'draft' } },
            ],
        })

        expect(parseSearchQuery('NOT "1-Star"')).toEqual({
            type: 'not',
            child: { type: 'term', value: '1-Star' },
        })

        // Lowercase and/or/not remain literal search terms
        expect(parseSearchQuery('rock and roll')).toEqual({
            type: 'and',
            children: [
                { type: 'term', value: 'rock' },
                { type: 'term', value: 'and' },
                { type: 'term', value: 'roll' },
            ],
        })
    })

    test('parses field qualifiers and preserves unknown colons as terms', () => {
        expect(parseSearchQuery('ext:pdf -tag:"1-Star" cat:books 12:30')).toEqual({
            type: 'and',
            children: [
                { type: 'field', field: 'ext', value: 'pdf' },
                { type: 'not', child: { type: 'field', field: 'tag', value: '1-Star' } },
                { type: 'field', field: 'cat', value: 'books' },
                { type: 'term', value: '12:30' },
            ],
        })
    })

    test('recovers gracefully from incomplete input while typing', () => {
        expect(parseSearchQuery('   ')).toBeNull()
        expect(parseSearchQuery('NOT')).toBeNull()
        expect(parseSearchQuery('invoice OR')).toEqual({ type: 'term', value: 'invoice' })
        expect(parseSearchQuery('(invoice OR receipt')).toEqual({
            type: 'or',
            children: [
                { type: 'term', value: 'invoice' },
                { type: 'term', value: 'receipt' },
            ],
        })
    })

    test('parses and executes art: / cover: qualifiers against entity_artwork', async () => {
        expect(parseSearchQuery('art:ai -cover:missing')).toEqual({
            type: 'and',
            children: [
                { type: 'field', field: 'art', value: 'ai' },
                { type: 'not', child: { type: 'field', field: 'art', value: 'missing' } },
            ],
        })

        const tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-search-art-'))
        const sqlite = new Database(join(tempDir, 'test.db'))
        try {
            const db = drizzle(sqlite, { schema })
            migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

            sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
            sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_m', 'usr_default', '/music', 'Music', 1)").run()
            sqlite.query("INSERT INTO artwork_blobs (hash, mime_type, ext, byte_size, source) VALUES ('h_ai', 'image/jpeg', 'jpg', 100, 'ai'), ('h_emb', 'image/jpeg', 'jpg', 100, 'embedded'), ('h_it', 'image/jpeg', 'jpg', 100, 'itunes')").run()

            const ins = sqlite.query(`
                INSERT INTO media_files (id, directory_id, user_id, path, relative_path, filename, extension, mime_type, media_category, size_bytes, mtime_ms)
                VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', 100, 1000)
            `)
            ins.run('f_ai', '/music/ai.mp3', 'ai.mp3', 'ai.mp3')
            ins.run('f_emb', '/music/emb.mp3', 'emb.mp3', 'emb.mp3')
            ins.run('f_it', '/music/it.mp3', 'it.mp3', 'it.mp3')
            ins.run('f_none', '/music/none.mp3', 'none.mp3', 'none.mp3')

            sqlite.query(`
                INSERT INTO entity_artwork (id, entity_type, entity_id, role, blob_hash, source, is_locked)
                VALUES ('track:f_ai:cover', 'track', 'f_ai', 'cover', 'h_ai', 'ai', 0),
                       ('track:f_emb:cover', 'track', 'f_emb', 'cover', 'h_emb', 'embedded', 0),
                       ('track:f_it:cover', 'track', 'f_it', 'cover', 'h_it', 'itunes', 0)
            `).run()

            const queryIds = async (q: string) => {
                const cond = buildSearchCondition('usr_default', q)!
                const rows = await db.select({ id: schema.mediaFiles.id }).from(schema.mediaFiles).where(cond)
                return rows.map((r) => r.id).sort()
            }

            expect(await queryIds('art:ai')).toEqual(['f_ai'])
            expect(await queryIds('-art:ai')).toEqual(['f_emb', 'f_it', 'f_none'])
            expect(await queryIds('art:missing')).toEqual(['f_none'])
            expect(await queryIds('art:online')).toEqual(['f_it'])
            expect(await queryIds('art:local')).toEqual(['f_emb'])
            expect(await queryIds('art:any')).toEqual(['f_ai', 'f_emb', 'f_it'])
        } finally {
            sqlite.close()
            rmSync(tempDir, { recursive: true, force: true })
        }
    })

    test('parses and executes vocals: / instrumental: qualifiers against audio_profiles', async () => {
        expect(parseSearchQuery('vocals:no OR instrumental:yes')).toEqual({
            type: 'or',
            children: [
                { type: 'field', field: 'vocals', value: 'no' },
                { type: 'field', field: 'instrumental', value: 'yes' },
            ],
        })

        const tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-search-vocals-'))
        const sqlite = new Database(join(tempDir, 'test.db'))
        try {
            const db = drizzle(sqlite, { schema })
            migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })

            sqlite.query("INSERT INTO users (id, name, is_default) VALUES ('usr_default', 'Doug', 1)").run()
            sqlite.query("INSERT INTO media_directories (id, user_id, path, label, enabled) VALUES ('dir_m', 'usr_default', '/music', 'Music', 1)").run()

            const ins = sqlite.query(`
                INSERT INTO media_files (id, directory_id, user_id, path, relative_path, filename, extension, mime_type, media_category, size_bytes, mtime_ms)
                VALUES (?, 'dir_m', 'usr_default', ?, ?, ?, 'mp3', 'audio/mpeg', 'audio', 100, 1000)
            `)
            ins.run('f_vocal', '/music/vocal.mp3', 'vocal.mp3', 'vocal.mp3')
            ins.run('f_inst', '/music/inst.mp3', 'inst.mp3', 'inst.mp3')
            ins.run('f_unanalyzed', '/music/unknown.mp3', 'unknown.mp3', 'unknown.mp3')

            sqlite.query(`
                INSERT INTO audio_profiles (file_id, vocal_score, is_instrumental)
                VALUES ('f_vocal', 0.92, 0),
                       ('f_inst', 0.05, 1)
            `).run()

            const queryIds = async (q: string) => {
                const cond = buildSearchCondition('usr_default', q)!
                const rows = await db.select({ id: schema.mediaFiles.id }).from(schema.mediaFiles).where(cond)
                return rows.map((r) => r.id).sort()
            }

            expect(await queryIds('vocals:yes')).toEqual(['f_vocal'])
            expect(await queryIds('vocals:no')).toEqual(['f_inst'])
            expect(await queryIds('vocals:instrumental')).toEqual(['f_inst'])
            expect(await queryIds('instrumental:yes')).toEqual(['f_inst'])
            expect(await queryIds('instrumental:no')).toEqual(['f_vocal'])
            expect(await queryIds('vocals:unknown')).toEqual(['f_unanalyzed'])
            expect(await queryIds('vocals:any')).toEqual(['f_inst', 'f_vocal'])
        } finally {
            sqlite.close()
            rmSync(tempDir, { recursive: true, force: true })
        }
    })
})
