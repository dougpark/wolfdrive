import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import * as schema from '../db/schema'
import { buildGenealogyExportHtml, getGenealogyExportSummary } from '../services/genealogyExport'

interface CliOptions {
    outPath: string
    dbPath: string
    attachmentsDir: string
    title: string
    focusPersonId: string | null
    includeAttachments: boolean
    includeDrafts: boolean
}

function parseArgs(argv: string[]): CliOptions {
    const opts: CliOptions = {
        outPath: './data-prod/genealogy/family-archive.html',
        dbPath: process.env.GENEALOGY_DB_PATH || './data-prod/wolfdrive.db',
        attachmentsDir: process.env.GENEALOGY_ATTACHMENTS_DIR || './data-prod/genealogy/attachments',
        title: 'Park & Guenzel Family Archive',
        focusPersonId: null,
        includeAttachments: true,
        includeDrafts: false,
    }

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--out' && argv[i + 1]) {
            opts.outPath = argv[++i]!
        } else if (arg === '--db' && argv[i + 1]) {
            opts.dbPath = argv[++i]!
        } else if (arg === '--attachments' && argv[i + 1]) {
            opts.attachmentsDir = argv[++i]!
        } else if (arg === '--title' && argv[i + 1]) {
            opts.title = argv[++i]!
        } else if (arg === '--focus' && argv[i + 1]) {
            opts.focusPersonId = argv[++i]!
        } else if (arg === '--no-attachments') {
            opts.includeAttachments = false
        } else if (arg === '--include-drafts') {
            opts.includeDrafts = true
        } else if (arg === '--help' || arg === '-h') {
            console.log(
                [
                    'Usage: bun run src/scripts/exportGenealogy.ts [options]',
                    '',
                    'Options:',
                    '  --out <path>          Output .html file path (default: ./data-prod/genealogy/family-archive.html)',
                    '  --db <path>           SQLite database path (default: ./data-prod/wolfdrive.db)',
                    '  --attachments <path>  Attachments directory (default: ./data-prod/genealogy/attachments)',
                    '  --title <text>        Archive title (default: "Park & Guenzel Family Archive")',
                    '  --focus <personId>    Override default focus person ID',
                    '  --no-attachments      Export text-only without inline base64 attachments',
                    '  --include-drafts      Include draft stories',
                ].join('\n'),
            )
            process.exit(0)
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }

    return opts
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const opts = parseArgs(Bun.argv.slice(2))
const resolvedDbPath = resolve(opts.dbPath)
const resolvedAttachmentsDir = resolve(opts.attachmentsDir)
const resolvedOutPath = resolve(opts.outPath)

if (!existsSync(resolvedDbPath)) {
    throw new Error(`SQLite database not found at ${resolvedDbPath}`)
}

const sqlite = new Database(resolvedDbPath, { readonly: true })
try {
    const dbClient = drizzle(sqlite, { schema })
    const summary = getGenealogyExportSummary(dbClient, { includeDrafts: opts.includeDrafts })
    const html = buildGenealogyExportHtml(dbClient, resolvedAttachmentsDir, {
        title: opts.title,
        focusPersonId: opts.focusPersonId,
        includeAttachments: opts.includeAttachments,
        includeDrafts: opts.includeDrafts,
    })

    mkdirSync(dirname(resolvedOutPath), { recursive: true })
    const tmpPath = `${resolvedOutPath}.tmp`
    writeFileSync(tmpPath, html, 'utf8')
    renameSync(tmpPath, resolvedOutPath)

    const bytes = statSync(resolvedOutPath).size
    const storiesCount = opts.includeDrafts
        ? summary.publishedStoriesCount + summary.draftStoriesCount
        : summary.publishedStoriesCount

    console.log(
        `Exported genealogy archive to ${resolvedOutPath} (${formatBytes(bytes)}): ` +
            `${summary.peopleCount} people, ${summary.unionsCount} unions, ` +
            `${storiesCount} ${storiesCount === 1 ? 'story' : 'stories'}, ` +
            `${opts.includeAttachments ? summary.attachmentsCount : 0} inline attachment(s).`,
    )
} finally {
    sqlite.close()
}
