import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import MarkdownIt from 'markdown-it'
import markdownItContainer from 'markdown-it-container'
import { asc, desc } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import {
    genealogyAttachments,
    genealogyEvents,
    genealogyParentChild,
    genealogyPeople,
    genealogyStories,
    genealogyStoryPeople,
    genealogyUnions,
} from '../db/schema'

type DbClient = typeof defaultDb

export interface GenealogyExportOptions {
    title?: string
    focusPersonId?: string | null
    includeAttachments?: boolean
    includeDrafts?: boolean
}

export interface GenealogyExportSummary {
    peopleCount: number
    unionsCount: number
    parentChildCount: number
    eventsCount: number
    publishedStoriesCount: number
    draftStoriesCount: number
    attachmentsCount: number
    attachmentsBytes: number
    estimatedTextOnlyBytes: number
    estimatedWithAttachmentsBytes: number
}

interface ExportAttachmentEntry {
    id: string
    originalFilename: string
    mimeType: string
    sizeBytes: number
    kind: string
    caption: string | null
    dataUrl: string | null
}

interface ExportStoryEntry {
    id: string
    slug: string
    title: string
    bodyMd: string
    bodyHtml: string
    eventDate: string | null
    eventYear: number | null
    isDraft: boolean
    personIds: string[]
    attachments: ExportAttachmentEntry[]
    updatedAt: string
}

const serverMd = (() => {
    const md = new MarkdownIt({
        html: false,
        linkify: true,
        typographer: true,
    })

    for (const kind of ['info', 'warning', 'danger', 'document', 'row'] as const) {
        md.use(markdownItContainer, kind, {
            render(tokens: Array<{ nesting: number }>, idx: number) {
                const token = tokens[idx]
                if (token && token.nesting === 1) {
                    return `<div class="md-block md-${kind}">\n`
                }
                return '</div>\n'
            },
        })
    }

    return md
})()

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Safely embeds JSON inside a <script type="application/json"> tag so sequences
 * like `</script>` or `<!--` in user notes/stories cannot break HTML parsing.
 */
function serializeSafeJson(payload: unknown): string {
    return JSON.stringify(payload)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

function renderStoryHtmlForExport(
    bodyMd: string,
    attachmentDataUrlById: Map<string, string>,
    attachmentNameById: Map<string, string>,
    includeAttachments: boolean,
): string {
    // Allow <u>...</u> from the toolbar safely by tokenizing before html:false rendering
    const withUnderlineTokens = (bodyMd ?? '').replace(
        /<u>([\s\S]*?)<\/u>/gi,
        '@@UNDERLINE_OPEN@@$1@@UNDERLINE_CLOSE@@',
    )
    let html = serverMd.render(withUnderlineTokens)
    html = html
        .replace(/@@UNDERLINE_OPEN@@/g, '<u>')
        .replace(/@@UNDERLINE_CLOSE@@/g, '</u>')

    // Rewrite /api/genealogy/attachments/:id URLs
    html = html.replace(
        /(src|href)="\/api\/genealogy\/attachments\/([a-zA-Z0-9-]+)"/g,
        (fullMatch, attr: string, attId: string) => {
            if (includeAttachments) {
                const dataUrl = attachmentDataUrlById.get(attId)
                if (dataUrl) {
                    if (attr === 'href') {
                        return `href="${dataUrl}" target="_blank" rel="noopener noreferrer"`
                    }
                    return `${attr}="${dataUrl}"`
                }
            }
            const name = attachmentNameById.get(attId) ?? 'attachment'
            if (attr === 'src') {
                return `src="" data-omitted-attachment="${escapeHtml(name)}"`
            }
            return `href="#attachment-${escapeHtml(attId)}" data-omitted-attachment="${escapeHtml(name)}"`
        },
    )

    if (!includeAttachments) {
        // Replace broken empty-src <img> tags with a clean archival placeholder box
        html = html.replace(
            /<img[^>]*data-omitted-attachment="([^"]*)"[^>]*>/g,
            '<span class="omitted-attachment">[Image omitted in text-only export: $1]</span>',
        )
    }

    return html
}

export function getGenealogyExportSummary(
    dbClient: DbClient,
    options: { includeDrafts?: boolean } = {},
): GenealogyExportSummary {
    const includeDrafts = options.includeDrafts ?? false

    const people = dbClient.select({ id: genealogyPeople.id }).from(genealogyPeople).all()
    const unions = dbClient.select({ id: genealogyUnions.id }).from(genealogyUnions).all()
    const parentChild = dbClient
        .select({ id: genealogyParentChild.id })
        .from(genealogyParentChild)
        .all()
    const events = dbClient.select({ id: genealogyEvents.id }).from(genealogyEvents).all()
    const stories = dbClient
        .select({ id: genealogyStories.id, isDraft: genealogyStories.isDraft })
        .from(genealogyStories)
        .all()

    const includedStoryIds = new Set(
        stories.filter((s) => includeDrafts || !s.isDraft).map((s) => s.id),
    )
    const publishedStoriesCount = stories.filter((s) => !s.isDraft).length
    const draftStoriesCount = stories.filter((s) => s.isDraft).length

    const allAttachments = dbClient
        .select({
            id: genealogyAttachments.id,
            storyId: genealogyAttachments.storyId,
            sizeBytes: genealogyAttachments.sizeBytes,
        })
        .from(genealogyAttachments)
        .all()

    const relevantAttachments = allAttachments.filter(
        (att) => !att.storyId || includedStoryIds.has(att.storyId),
    )
    const attachmentsBytes = relevantAttachments.reduce((sum, a) => sum + a.sizeBytes, 0)

    const estimatedTextOnlyBytes =
        42_000 +
        people.length * 420 +
        unions.length * 220 +
        parentChild.length * 120 +
        events.length * 220 +
        includedStoryIds.size * 2_000

    // Base64 expands binary payloads by ~4/3
    const estimatedWithAttachmentsBytes =
        estimatedTextOnlyBytes + Math.ceil((attachmentsBytes * 4) / 3)

    return {
        peopleCount: people.length,
        unionsCount: unions.length,
        parentChildCount: parentChild.length,
        eventsCount: events.length,
        publishedStoriesCount,
        draftStoriesCount,
        attachmentsCount: relevantAttachments.length,
        attachmentsBytes,
        estimatedTextOnlyBytes,
        estimatedWithAttachmentsBytes,
    }
}

export function buildGenealogyExportHtml(
    dbClient: DbClient,
    attachmentsDir: string,
    options: GenealogyExportOptions = {},
): string {
    const includeAttachments = options.includeAttachments ?? true
    const includeDrafts = options.includeDrafts ?? false
    const title = options.title?.trim() || 'WolfDrive Family Archive'

    const people = dbClient
        .select()
        .from(genealogyPeople)
        .orderBy(asc(genealogyPeople.birthYear), asc(genealogyPeople.displayName))
        .all()
    const unions = dbClient.select().from(genealogyUnions).all()
    const parentChild = dbClient.select().from(genealogyParentChild).all()
    const events = dbClient
        .select()
        .from(genealogyEvents)
        .orderBy(asc(genealogyEvents.eventYear), asc(genealogyEvents.eventDate))
        .all()

    const rawStories = dbClient
        .select()
        .from(genealogyStories)
        .orderBy(desc(genealogyStories.updatedAt))
        .all()
        .filter((s) => includeDrafts || !s.isDraft)

    const storyPeopleLinks = dbClient
        .select()
        .from(genealogyStoryPeople)
        .orderBy(asc(genealogyStoryPeople.sortOrder))
        .all()

    const personIdsByStory = new Map<string, string[]>()
    for (const link of storyPeopleLinks) {
        const list = personIdsByStory.get(link.storyId) ?? []
        list.push(link.personId)
        personIdsByStory.set(link.storyId, list)
    }

    const allAttachments = dbClient
        .select()
        .from(genealogyAttachments)
        .orderBy(desc(genealogyAttachments.createdAt))
        .all()

    const attachmentDataUrlById = new Map<string, string>()
    const attachmentNameById = new Map<string, string>()
    const attachmentsByStory = new Map<string, ExportAttachmentEntry[]>()

    for (const att of allAttachments) {
        attachmentNameById.set(att.id, att.originalFilename)
        let dataUrl: string | null = null
        if (includeAttachments) {
            const filePath = join(attachmentsDir, att.storedFilename)
            if (existsSync(filePath)) {
                const bytes = readFileSync(filePath)
                dataUrl = `data:${att.mimeType};base64,${bytes.toString('base64')}`
                attachmentDataUrlById.set(att.id, dataUrl)
            }
        }
        if (att.storyId) {
            const list = attachmentsByStory.get(att.storyId) ?? []
            list.push({
                id: att.id,
                originalFilename: att.originalFilename,
                mimeType: att.mimeType,
                sizeBytes: att.sizeBytes,
                kind: att.kind,
                caption: att.caption,
                dataUrl,
            })
            attachmentsByStory.set(att.storyId, list)
        }
    }

    const stories: ExportStoryEntry[] = rawStories.map((story) => ({
        id: story.id,
        slug: story.slug,
        title: story.title,
        bodyMd: story.bodyMd,
        bodyHtml: renderStoryHtmlForExport(
            story.bodyMd,
            attachmentDataUrlById,
            attachmentNameById,
            includeAttachments,
        ),
        eventDate: story.eventDate,
        eventYear: story.eventYear,
        isDraft: story.isDraft,
        personIds: personIdsByStory.get(story.id) ?? [],
        attachments: attachmentsByStory.get(story.id) ?? [],
        updatedAt: story.updatedAt,
    }))

    const defaultFocusPerson =
        people.find((p) => p.externalKey === 'EltonPark1930') ??
        people.find(
            (p) =>
                p.displayName.trim().toLowerCase() === 'elton allen park' &&
                p.birthYear === 1930,
        ) ??
        people.find((p) => p.displayName.trim().toLowerCase() === 'elton allen park') ??
        people[0]

    const resolvedFocusId =
        options.focusPersonId && people.some((p) => p.id === options.focusPersonId)
            ? options.focusPersonId
            : (defaultFocusPerson?.id ?? null)

    const archivePayload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        title,
        includeAttachments,
        includeDrafts,
        focusPersonId: resolvedFocusId,
        people,
        unions,
        parentChild,
        events,
        stories,
    }

    const safeTitle = escapeHtml(title)
    const jsonText = serializeSafeJson(archivePayload)

    return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
  :root, [data-theme="light"] {
    --bg: #ffffff;
    --surface: #f0f4f9;
    --card: #ffffff;
    --border: #e1e3e1;
    --text: #1f1f1f;
    --subtext: #444746;
    --blue: #1a73e8;
    --purple: #7c4dff;
    --sparkle: #0b57d0;
    --shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
  }
  [data-theme="dark"] {
    --bg: #0f141c;
    --surface: #182130;
    --card: #131b27;
    --border: #263348;
    --text: #e8eef7;
    --subtext: #94a3b8;
    --blue: #60a5fa;
    --purple: #a78bfa;
    --sparkle: #38bdf8;
    --shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    line-height: 1.6;
  }
  .shell { max-width: 1440px; margin: 0 auto; padding: 24px; display: flex; flex-direction: column; gap: 18px; }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 24px;
    padding: 20px 24px;
    box-shadow: var(--shadow);
  }
  .header-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; }
  h1 { font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
  .meta { font-size: 13px; color: var(--subtext); margin-top: 2px; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  button, select, input[type="search"] {
    font-family: inherit;
    font-size: 13px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    padding: 8px 13px;
    outline: none;
  }
  input[type="search"]:focus, select:focus { border-color: var(--blue); }
  button { cursor: pointer; font-weight: 500; transition: opacity 0.15s, background 0.15s, border-color 0.15s; }
  button:hover { background: var(--surface); }
  button.primary { background: var(--blue); color: #ffffff; border-color: var(--blue); }
  button.primary:hover { opacity: 0.92; background: var(--blue); }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; }
  .workspace { display: grid; grid-template-columns: 1fr; gap: 18px; }
  .workspace.has-inspector { grid-template-columns: minmax(0, 1fr) 360px; }
  @media (max-width: 1024px) {
    .workspace.has-inspector { grid-template-columns: 1fr; }
  }
  .canvas-wrap {
    position: relative;
    height: 62vh;
    min-height: 400px;
    overflow: hidden;
    border-radius: 24px;
    border: 1px solid var(--border);
    background: var(--card);
    cursor: grab;
  }
  .canvas-wrap.dragging { cursor: grabbing; }
  .canvas-wrap svg { width: 100%; height: 100%; display: block; user-select: none; }
  .scrubber { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
  .scrubber input[type="range"] { flex: 1; min-width: 180px; accent-color: var(--blue); cursor: pointer; }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    background: var(--surface);
    color: var(--text);
  }
  .badge.accent { background: color-mix(in srgb, var(--blue) 14%, transparent); color: var(--blue); }
  .grid-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
  .person-tile {
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 14px;
    background: var(--card);
    cursor: pointer;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  .person-tile:hover, .person-tile.selected { border-color: var(--blue); box-shadow: var(--shadow); }
  .person-tile h3 { font-size: 14px; font-weight: 600; }
  .person-tile p { font-size: 12px; color: var(--subtext); margin-top: 3px; }
  .inspector { display: flex; flex-direction: column; gap: 14px; max-height: 78vh; overflow-y: auto; }
  .inspector-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; border-bottom: 1px solid var(--border); padding-bottom: 12px; }
  .section-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--subtext); margin-bottom: 6px; }
  .chip-list { display: flex; flex-direction: column; gap: 6px; }
  .chip-btn { width: 100%; text-align: left; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 12px; }
  .notes-box { background: var(--surface); border-radius: 14px; padding: 12px; font-size: 13px; white-space: pre-wrap; }
  .story-article { display: flex; flex-direction: column; gap: 14px; }
  .story-body h1, .story-body h2, .story-body h3 { margin: 14px 0 6px; font-weight: 600; }
  .story-body p { margin-bottom: 10px; }
  .story-body ul, .story-body ol { margin: 0 0 10px 20px; }
  .story-body img { max-width: 100%; border-radius: 12px; margin: 10px 0; display: block; }
  .story-body a { color: var(--blue); }
  .story-body table { width: 100%; border-collapse: collapse; margin: 10px 0; }
  .story-body th, .story-body td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; }
  .story-body .md-block { border: 1px solid var(--border); border-left: 4px solid var(--blue); border-radius: 12px; padding: 10px 14px; margin: 10px 0; background: var(--surface); }
  .story-body .md-warning, .story-body .md-danger, .story-body .md-document { border-left-color: var(--purple); }
  .story-body .md-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; border-left-width: 1px; }
  .omitted-attachment { display: inline-block; padding: 4px 10px; border-radius: 8px; background: var(--surface); color: var(--subtext); font-size: 12px; font-style: italic; }
  .legend {
    position: absolute; bottom: 12px; left: 12px;
    background: var(--card); border: 1px solid var(--border); border-radius: 14px;
    padding: 6px 12px; font-size: 11px; color: var(--subtext);
    display: flex; flex-wrap: wrap; gap: 10px; pointer-events: none;
  }
  .swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; vertical-align: middle; margin-right: 4px; }
  @media print {
    .tabs, .controls, .scrubber, .legend { display: none !important; }
    .card { box-shadow: none; border-color: #cccccc; }
  }
</style>
</head>
<body>
<div class="shell">
  <header class="card">
    <div class="header-row">
      <div>
        <h1 id="archive-title">${safeTitle}</h1>
        <p class="meta" id="archive-meta"></p>
      </div>
      <div class="controls">
        <label style="font-size:12px;color:var(--subtext);display:flex;align-items:center;gap:6px;">
          Focus
          <select id="focus-select"></select>
        </label>
        <button type="button" id="theme-toggle">Dark Theme</button>
      </div>
    </div>
  </header>

  <nav class="tabs" id="tab-bar" aria-label="Archive views">
    <button type="button" data-tab="timeline">Timeline</button>
    <button type="button" data-tab="tree" class="primary">Tree</button>
    <button type="button" data-tab="directory">Directory</button>
    <button type="button" data-tab="stories">Stories</button>
  </nav>

  <div class="workspace" id="workspace">
    <main id="main-view"></main>
    <aside class="card inspector" id="inspector" style="display:none;"></aside>
  </div>
</div>

<script type="application/json" id="genealogy-archive">${jsonText}</script>
<script>
(function() {
  const archive = JSON.parse(document.getElementById('genealogy-archive').textContent);
  const CURRENT_YEAR = new Date().getUTCFullYear();
  const people = archive.people || [];
  const unions = archive.unions || [];
  const parentChild = archive.parentChild || [];
  const events = archive.events || [];
  const stories = archive.stories || [];

  const personById = new Map(people.map(p => [p.id, p]));
  const parentsByChild = new Map();
  const childrenByParent = new Map();
  const unionsByPerson = new Map();
  const partnersByPerson = new Map();

  for (const e of parentChild) {
    if (!parentsByChild.has(e.childId)) parentsByChild.set(e.childId, []);
    parentsByChild.get(e.childId).push(e);
    if (!childrenByParent.has(e.parentId)) childrenByParent.set(e.parentId, []);
    childrenByParent.get(e.parentId).push(e);
  }
  for (const u of unions) {
    if (!unionsByPerson.has(u.partnerAId)) unionsByPerson.set(u.partnerAId, []);
    unionsByPerson.get(u.partnerAId).push(u);
    if (!unionsByPerson.has(u.partnerBId)) unionsByPerson.set(u.partnerBId, []);
    unionsByPerson.get(u.partnerBId).push(u);
    if (!partnersByPerson.has(u.partnerAId)) partnersByPerson.set(u.partnerAId, new Set());
    partnersByPerson.get(u.partnerAId).add(u.partnerBId);
    if (!partnersByPerson.has(u.partnerBId)) partnersByPerson.set(u.partnerBId, new Set());
    partnersByPerson.get(u.partnerBId).add(u.partnerAId);
  }

  let activeTab = 'tree';
  let focusId = archive.focusPersonId || (people[0] && people[0].id) || null;
  let selectedId = null;
  let activeStoryId = null;
  let curtainYear = 1995;
  let timelineFilter = 'all';
  let timelineSearch = '';
  let showAllLinks = false;
  let treeMode = 'hourglass';
  let treeDepth = 4;
  const collapsedUp = new Set();
  const collapsedDown = new Set();
  let dirSearch = '';
  let dirStatus = 'all';

  function esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function estimateSpan(id) {
    const p = personById.get(id);
    if (!p) return { startYear: null, endYear: null, est: false };
    let startYear = p.birthYear;
    let est = false;
    if (startYear == null) {
      const cy = (childrenByParent.get(id) || []).map(e => personById.get(e.childId)?.birthYear).filter(y => y != null);
      if (cy.length) { startYear = Math.min(...cy) - 26; est = true; }
    }
    if (startYear == null) {
      const py = [...(partnersByPerson.get(id) || [])].map(pid => personById.get(pid)?.birthYear).filter(y => y != null);
      if (py.length) { startYear = Math.round(py.reduce((a,b)=>a+b,0)/py.length); est = true; }
    }
    if (startYear == null) {
      const py = (parentsByChild.get(id) || []).map(e => personById.get(e.parentId)?.birthYear).filter(y => y != null);
      if (py.length) { startYear = Math.max(...py) + 26; est = true; }
    }
    let endYear = p.deathYear;
    if (endYear == null) {
      if (p.livingStatus === 'living') endYear = CURRENT_YEAR;
      else if (startYear != null) endYear = Math.min(CURRENT_YEAR, startYear + 82);
    }
    return { startYear, endYear, est };
  }

  const spanById = new Map(people.map(p => [p.id, estimateSpan(p.id)]));

  function isAlive(p, yr) {
    const s = spanById.get(p.id);
    if (!s || s.startYear == null || yr < s.startYear) return false;
    if (p.deathYear != null) return yr <= p.deathYear;
    if (p.livingStatus === 'living') return true;
    return s.endYear != null ? yr <= s.endYear : false;
  }

  function getAncestors(id) {
    const set = new Set();
    const q = [id];
    while (q.length) {
      const cur = q.shift();
      for (const e of parentsByChild.get(cur) || []) {
        if (!set.has(e.parentId)) { set.add(e.parentId); q.push(e.parentId); }
      }
    }
    return set;
  }

  function getDescendants(id) {
    const set = new Set();
    const q = [id];
    while (q.length) {
      const cur = q.shift();
      for (const e of childrenByParent.get(cur) || []) {
        if (!set.has(e.childId)) { set.add(e.childId); q.push(e.childId); }
      }
    }
    return set;
  }

  function getRelatives(id) {
    const pEdges = parentsByChild.get(id) || [];
    const cEdges = childrenByParent.get(id) || [];
    const uList = unionsByPerson.get(id) || [];
    const parents = pEdges.map(e => personById.get(e.parentId)).filter(Boolean);
    const children = cEdges.map(e => personById.get(e.childId)).filter(Boolean)
      .sort((a,b) => (a.birthYear ?? 9999) - (b.birthYear ?? 9999));
    const partnerRows = uList.map(u => ({
      union: u,
      partner: personById.get(u.partnerAId === id ? u.partnerBId : u.partnerAId) || null
    }));
    const pIds = new Set(pEdges.map(e => e.parentId));
    const counts = new Map();
    for (const pid of pIds) {
      for (const e of childrenByParent.get(pid) || []) {
        if (e.childId !== id) counts.set(e.childId, (counts.get(e.childId) || 0) + 1);
      }
    }
    const siblings = [];
    for (const [sid, cnt] of counts.entries()) {
      const sp = personById.get(sid);
      if (sp) siblings.push({ person: sp, half: pIds.size >= 2 && cnt < 2 });
    }
    siblings.sort((a,b) => (a.person.birthYear ?? 9999) - (b.person.birthYear ?? 9999));
    return { parents, children, partnerRows, siblings };
  }

  function computeGenerations(rootId) {
    const gens = new Map();
    const seeds = rootId && personById.has(rootId) ? [rootId, ...people.map(p => p.id)] : people.map(p => p.id);
    for (const s of seeds) {
      if (gens.has(s)) continue;
      gens.set(s, 0);
      const q = [s];
      while (q.length) {
        const cur = q.shift();
        const g = gens.get(cur);
        for (const e of parentsByChild.get(cur) || []) if (!gens.has(e.parentId)) { gens.set(e.parentId, g - 1); q.push(e.parentId); }
        for (const e of childrenByParent.get(cur) || []) if (!gens.has(e.childId)) { gens.set(e.childId, g + 1); q.push(e.childId); }
        for (const pid of partnersByPerson.get(cur) || []) if (!gens.has(pid)) { gens.set(pid, g); q.push(pid); }
      }
    }
    return gens;
  }

  // Header setup
  const exportDate = archive.exportedAt ? new Date(archive.exportedAt).toLocaleDateString() : '';
  document.getElementById('archive-meta').textContent =
    people.length + ' family members • ' + unions.length + ' unions • ' + stories.length + ' stories • Archived ' + exportDate;

  const focusSelect = document.getElementById('focus-select');
  people.slice().sort((a,b) => a.displayName.localeCompare(b.displayName)).forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.displayName + (p.birthYear ? ' (' + p.birthYear + ')' : '');
    if (p.id === focusId) opt.selected = true;
    focusSelect.appendChild(opt);
  });
  focusSelect.addEventListener('change', () => { focusId = focusSelect.value; render(); });

  const themeBtn = document.getElementById('theme-toggle');
  themeBtn.addEventListener('click', () => {
    const root = document.documentElement;
    const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    themeBtn.textContent = next === 'dark' ? 'Light Theme' : 'Dark Theme';
  });

  document.getElementById('tab-bar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    activeTab = btn.getAttribute('data-tab');
    document.querySelectorAll('#tab-bar button').forEach(b => b.classList.toggle('primary', b === btn));
    render();
  });

  function selectPerson(id) {
    selectedId = id;
    render();
  }

  function openStory(storyId) {
    activeStoryId = storyId;
    activeTab = 'stories';
    document.querySelectorAll('#tab-bar button').forEach(b => b.classList.toggle('primary', b.getAttribute('data-tab') === 'stories'));
    render();
  }

  function renderInspector() {
    const el = document.getElementById('inspector');
    const ws = document.getElementById('workspace');
    if (!selectedId || !personById.has(selectedId)) {
      el.style.display = 'none';
      ws.classList.remove('has-inspector');
      return;
    }
    const p = personById.get(selectedId);
    const s = spanById.get(p.id);
    const rel = getRelatives(p.id);
    const pStories = stories.filter(st => st.personIds.includes(p.id));
    const unionIds = new Set(rel.partnerRows.map(r => r.union.id));
    const pEvents = events.filter(ev => ev.personId === p.id || (ev.unionId && unionIds.has(ev.unionId)));

    ws.classList.add('has-inspector');
    el.style.display = 'flex';
    const birth = p.birthDate || (s && s.startYear ? '~' + s.startYear + ' (est.)' : 'Unknown');
    const life = p.deathDate ? birth + ' – ' + p.deathDate : (p.livingStatus === 'living' ? birth + ' – Living' : birth);

    const chipGroup = (title, items) => {
      if (!items.length) return '';
      return '<div><div class="section-title">' + esc(title) + '</div><div class="chip-list">' +
        items.map(it => '<button type="button" class="chip-btn" data-select="' + esc(it.id) + '"><span>' + esc(it.label) + '</span><span style="font-size:11px;color:var(--subtext);">' + esc(it.sub) + '</span></button>').join('') +
        '</div></div>';
    };

    el.innerHTML =
      '<div class="inspector-head"><div><h2 style="font-size:17px;font-weight:600;">' + esc(p.displayName) + '</h2>' +
      '<div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;"><span class="badge">' + esc(p.livingStatus) + '</span>' +
      (p.id === focusId ? '<span class="badge accent">Focus</span>' : '') + '</div></div>' +
      '<button type="button" id="ins-close" aria-label="Close">✕</button></div>' +
      (p.id !== focusId ? '<div><button type="button" id="ins-focus">Set as Focus Person</button></div>' : '') +
      '<div class="notes-box"><div><strong>Lifespan:</strong> ' + esc(life) + '</div>' +
      (p.primaryLocation ? '<div><strong>Location:</strong> ' + esc(p.primaryLocation) + '</div>' : '') +
      (p.maidenName ? '<div><strong>Maiden Name:</strong> ' + esc(p.maidenName) + '</div>' : '') +
      (p.nickname ? '<div><strong>Nickname:</strong> ' + esc(p.nickname) + '</div>' : '') + '</div>' +
      (p.notes ? '<div><div class="section-title">Notes</div><div class="notes-box">' + esc(p.notes) + '</div></div>' : '') +
      chipGroup('Parents (' + rel.parents.length + ')', rel.parents.map(x => ({ id: x.id, label: x.displayName, sub: x.birthYear || '—' }))) +
      chipGroup('Partners & Unions (' + rel.partnerRows.length + ')', rel.partnerRows.filter(x => x.partner).map(x => ({
        id: x.partner.id,
        label: x.partner.displayName,
        sub: [x.union.unionType, x.union.startDate, x.union.status === 'divorced' ? 'Divorced' : ''].filter(Boolean).join(' • ')
      }))) +
      chipGroup('Children (' + rel.children.length + ')', rel.children.map(x => ({ id: x.id, label: x.displayName, sub: x.birthYear || '—' }))) +
      chipGroup('Siblings (' + rel.siblings.length + ')', rel.siblings.map(x => ({ id: x.person.id, label: x.person.displayName, sub: (x.half ? 'Half • ' : '') + (x.person.birthYear || '—') }))) +
      (pEvents.length ? '<div><div class="section-title">Life Events</div><div class="chip-list">' +
        pEvents.map(ev => '<div class="notes-box" style="padding:8px 10px;"><strong>' + esc(ev.title) + '</strong>' + (ev.eventDate ? ' • ' + esc(ev.eventDate) : '') + (ev.location ? '<div style="font-size:12px;color:var(--subtext);">' + esc(ev.location) + '</div>' : '') + '</div>').join('') +
        '</div></div>' : '') +
      (pStories.length ? '<div><div class="section-title">Stories (' + pStories.length + ')</div><div class="chip-list">' +
        pStories.map(st => '<button type="button" class="chip-btn" data-story="' + esc(st.id) + '"><span>' + esc(st.title) + '</span><span style="font-size:11px;color:var(--subtext);">' + esc(st.eventYear || '—') + '</span></button>').join('') +
        '</div></div>' : '');

    el.querySelector('#ins-close')?.addEventListener('click', () => { selectedId = null; render(); });
    el.querySelector('#ins-focus')?.addEventListener('click', () => { focusId = p.id; focusSelect.value = p.id; render(); });
    el.querySelectorAll('[data-select]').forEach(btn => btn.addEventListener('click', () => selectPerson(btn.getAttribute('data-select'))));
    el.querySelectorAll('[data-story]').forEach(btn => btn.addEventListener('click', () => openStory(btn.getAttribute('data-story'))));
  }

  function setupPanZoom(wrap, group, bounds) {
    let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
    function apply() { group.setAttribute('transform', 'translate(' + tx + ',' + ty + ') scale(' + scale + ')'); }
    function fit() {
      const r = wrap.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const w = Math.max(1, bounds.maxX - bounds.minX);
      const h = Math.max(1, bounds.maxY - bounds.minY);
      scale = Math.max(0.28, Math.min(1.15, Math.min((r.width - 28) / w, (r.height - 28) / h)));
      tx = r.width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale;
      ty = bounds.alignTop ? 16 - bounds.minY * scale : r.height / 2 - ((bounds.minY + bounds.maxY) / 2) * scale;
      apply();
    }
    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.deltaY === 0) return;
      let delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 16;
      else if (e.deltaMode === 2) delta *= 240;
      const clamped = Math.max(-80, Math.min(80, delta));
      const sensitivity = e.ctrlKey ? 0.004 : 0.0012;
      const factor = Math.exp(-clamped * sensitivity);
      const next = Math.max(0.25, Math.min(2.5, scale * factor));
      const r = wrap.getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      tx = cx - ((cx - tx) / scale) * next;
      ty = cy - ((cy - ty) / scale) * next;
      scale = next;
      apply();
    }, { passive: false });
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-node]')) return;
      dragging = true; wrap.classList.add('dragging');
      sx = e.clientX; sy = e.clientY; stx = tx; sty = ty;
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      tx = stx + (e.clientX - sx); ty = sty + (e.clientY - sy);
      apply();
    });
    window.addEventListener('pointerup', () => { dragging = false; wrap.classList.remove('dragging'); });
    requestAnimationFrame(fit);
    return { fit, zoom: (f) => { scale = Math.max(0.25, Math.min(2.5, scale * f)); apply(); } };
  }

  function renderTimeline(main) {
    let minYr = CURRENT_YEAR - 60;
    for (const s of spanById.values()) if (s.startYear != null && s.startYear < minYr) minYr = s.startYear;
    minYr = Math.floor((minYr - 5) / 10) * 10;
    const maxYr = CURRENT_YEAR + 2;
    const pxYr = 10.5, rowH = 34, barH = 22, topPad = 42, leftPad = 24;
    const gens = computeGenerations(focusId);
    const fAnc = focusId ? getAncestors(focusId) : new Set();
    const fDesc = focusId ? getDescendants(focusId) : new Set();
    const sAnc = selectedId ? getAncestors(selectedId) : new Set();
    const sDesc = selectedId ? getDescendants(selectedId) : new Set();

    const q = timelineSearch.trim().toLowerCase();
    const rows = people.filter(p => {
      const s = spanById.get(p.id);
      if (!s || s.startYear == null) return false;
      if (timelineFilter === 'ancestors' && p.id !== focusId && !fAnc.has(p.id)) return false;
      if (timelineFilter === 'descendants' && p.id !== focusId && !fDesc.has(p.id)) return false;
      if (timelineFilter === 'living' && !isAlive(p, curtainYear)) return false;
      if (!q) return true;
      return [p.displayName, p.primaryLocation, p.notes].filter(Boolean).some(v => v.toLowerCase().includes(q));
    }).sort((a,b) => {
      const ga = gens.get(a.id) ?? 0, gb = gens.get(b.id) ?? 0;
      if (ga !== gb) return ga - gb;
      return (spanById.get(a.id).startYear ?? 9999) - (spanById.get(b.id).startYear ?? 9999);
    }).map((p, idx) => {
      const s = spanById.get(p.id);
      return { p, s, start: s.startYear, end: Math.max(s.startYear + 1, s.endYear ?? CURRENT_YEAR), y: topPad + idx * rowH };
    });

    const rowMap = new Map(rows.map(r => [r.p.id, r]));
    const aliveCount = people.filter(p => isAlive(p, curtainYear)).length;
    const xFor = (yr) => leftPad + (yr - minYr) * pxYr;
    const totalH = topPad + Math.max(1, rows.length) * rowH + 36;
    const totalW = leftPad * 2 + (maxYr - minYr) * pxYr + 200;

    main.innerHTML =
      '<div class="card" style="margin-bottom:14px;">' +
      '<div class="header-row" style="margin-bottom:12px;">' +
      '<div class="controls" style="flex:1;">' +
      '<input type="search" id="tl-search" placeholder="Filter timeline..." value="' + esc(timelineSearch) + '" style="min-width:200px;flex:1;" />' +
      '<select id="tl-filter"><option value="all">All People</option><option value="ancestors">Ancestors of Focus</option><option value="descendants">Descendants of Focus</option><option value="living">Living in ' + curtainYear + '</option></select>' +
      '<button type="button" id="tl-links" class="' + (showAllLinks ? 'primary' : '') + '">' + (showAllLinks ? 'Hide Links' : 'Show Links') + '</button>' +
      '</div><div class="controls"><button type="button" id="tl-fit">Fit All</button></div></div>' +
      '<div class="scrubber"><span class="badge accent" id="tl-year-badge">' + curtainYear + '</span>' +
      '<span style="font-size:12px;color:var(--subtext);"><strong id="tl-alive">' + aliveCount + '</strong> alive</span>' +
      '<input type="range" id="tl-slider" min="' + minYr + '" max="' + CURRENT_YEAR + '" value="' + curtainYear + '" /></div></div>' +
      '<div class="canvas-wrap" id="tl-wrap"><svg><g id="tl-vp"></g></svg>' +
      '<div class="legend"><span><span class="swatch" style="background:var(--blue)"></span>Selected / Focus</span>' +
      '<span><span class="swatch" style="background:var(--sparkle)"></span>Ancestor</span>' +
      '<span><span class="swatch" style="background:var(--purple)"></span>Descendant</span></div></div>';

    const sel = main.querySelector('#tl-filter');
    sel.value = timelineFilter;
    sel.addEventListener('change', () => { timelineFilter = sel.value; render(); });
    main.querySelector('#tl-search').addEventListener('input', (e) => { timelineSearch = e.target.value; render(); });
    main.querySelector('#tl-links').addEventListener('click', () => { showAllLinks = !showAllLinks; render(); });
    main.querySelector('#tl-slider').addEventListener('input', (e) => { curtainYear = Number(e.target.value); render(); });

    const vp = main.querySelector('#tl-vp');
    const parts = [];
    for (let yr = Math.ceil(minYr / 10) * 10; yr <= maxYr; yr += 10) {
      const x = xFor(yr);
      parts.push('<line x1="' + x + '" y1="' + (topPad - 14) + '" x2="' + x + '" y2="' + totalH + '" stroke="var(--border)" stroke-width="1" />');
      parts.push('<text x="' + x + '" y="' + (topPad - 20) + '" text-anchor="middle" fill="var(--subtext)" font-size="11">' + yr + '</text>');
    }

    const hiSet = selectedId ? new Set([selectedId, ...sAnc, ...sDesc]) : null;
    if (showAllLinks || hiSet) {
      for (const e of parentChild) {
        const pr = rowMap.get(e.parentId), cr = rowMap.get(e.childId);
        if (!pr || !cr) continue;
        const hi = hiSet && hiSet.has(e.parentId) && hiSet.has(e.childId);
        if (!showAllLinks && !hi) continue;
        const x1 = xFor(Math.min(Math.max(cr.start, pr.start), pr.end)), y1 = pr.y + barH / 2;
        const x2 = xFor(cr.start), y2 = cr.y + barH / 2, mx = (x1 + x2) / 2;
        parts.push('<path d="M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2 + '" fill="none" stroke="' + (hi ? 'var(--blue)' : 'var(--border)') + '" stroke-width="' + (hi ? 2 : 1.2) + '" />');
      }
    }

    const cx = xFor(curtainYear);
    parts.push('<line x1="' + cx + '" y1="' + (topPad - 16) + '" x2="' + cx + '" y2="' + totalH + '" stroke="var(--blue)" stroke-width="2" stroke-dasharray="5 4" />');

    for (const r of rows) {
      const x = xFor(r.start), w = Math.max(14, (r.end - r.start) * pxYr);
      let fill = 'var(--surface)', stroke = 'var(--border)', txt = 'var(--text)', op = 1;
      if (selectedId) {
        if (r.p.id === selectedId) { fill = 'var(--blue)'; stroke = 'var(--blue)'; txt = '#ffffff'; }
        else if (sAnc.has(r.p.id)) { fill = 'var(--sparkle)'; stroke = 'var(--sparkle)'; txt = '#ffffff'; }
        else if (sDesc.has(r.p.id)) { fill = 'var(--purple)'; stroke = 'var(--purple)'; txt = '#ffffff'; }
        else { op = 0.35; }
      } else if (r.p.id === focusId) {
        fill = 'var(--blue)'; stroke = 'var(--blue)'; txt = '#ffffff';
      }
      const dash = r.s.est ? ' stroke-dasharray="4 3"' : '';
      const label = r.p.displayName + ' (' + (r.s.est ? '~' : '') + r.start + '–' + (r.p.deathYear ?? (r.p.livingStatus === 'living' ? '' : '?')) + ')';
      parts.push('<g data-node="' + esc(r.p.id) + '" style="cursor:pointer;opacity:' + op + ';">' +
        '<rect x="' + x + '" y="' + r.y + '" width="' + w + '" height="' + barH + '" rx="6" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.25"' + dash + ' />' +
        '<text x="' + (x + 8) + '" y="' + (r.y + 15) + '" fill="' + txt + '" font-size="11" font-weight="500">' + esc(label) + '</text></g>');
    }

    vp.innerHTML = parts.join('');
    vp.querySelectorAll('[data-node]').forEach(g => g.addEventListener('click', () => selectPerson(g.getAttribute('data-node'))));
    const pz = setupPanZoom(main.querySelector('#tl-wrap'), vp, { minX: 0, maxX: totalW, minY: 0, maxY: totalH, alignTop: true });
    main.querySelector('#tl-fit').addEventListener('click', pz.fit);
  }

  function renderTree(main) {
    const CARD_W = 166, CARD_H = 54, P_GAP = 14, S_GAP = 26, L_GAP = 108;
    const root = personById.get(focusId) || people[0];
    if (!root) { main.innerHTML = '<div class="card">No people in archive.</div>'; return; }

    function buildDesc(id, depth, vis) {
      const p = personById.get(id);
      if (!p || vis.has(id)) return null;
      vis.add(id);
      const rel = getRelatives(id);
      const partners = rel.partnerRows.filter(r => r.partner);
      const unitW = CARD_W + partners.length * (CARD_W + P_GAP);
      const col = collapsedDown.has(id);
      const kids = [];
      if (depth < treeDepth && !col) {
        for (const c of rel.children) { const sub = buildDesc(c.id, depth + 1, vis); if (sub) kids.push(sub); }
      }
      const kidsW = kids.length ? kids.reduce((s,c)=>s+c.subW,0) + (kids.length-1)*S_GAP : 0;
      return { p, partners, kids, unitW, subW: Math.max(unitW, kidsW), more: rel.children.length > 0 && kids.length === 0 };
    }

    function buildAnc(id, depth, vis) {
      const p = personById.get(id);
      if (!p || vis.has(id)) return null;
      vis.add(id);
      const rel = getRelatives(id);
      const col = collapsedUp.has(id);
      const pars = [];
      if (depth < treeDepth && !col) {
        for (const par of rel.parents) { const sub = buildAnc(par.id, depth + 1, vis); if (sub) pars.push(sub); }
      }
      const parsW = pars.length ? pars.reduce((s,x)=>s+x.subW,0) + (pars.length-1)*S_GAP : 0;
      return { p, pars, subW: Math.max(CARD_W, parsW), more: rel.parents.length > 0 && pars.length === 0 };
    }

    const showUp = treeMode === 'hourglass' || treeMode === 'ancestors';
    const showDown = treeMode === 'hourglass' || treeMode === 'descendants';
    const dTree = buildDesc(root.id, showDown ? 0 : treeDepth, new Set());
    const aTree = showUp ? buildAnc(root.id, 0, new Set()) : null;
    const nodes = [], edges = [], placed = new Set();

    function placeAnc(u, cx, cy) {
      if (!u.pars.length) return;
      const tot = u.pars.reduce((s,x)=>s+x.subW,0) + (u.pars.length-1)*S_GAP;
      let cur = cx - tot / 2;
      const py = cy - L_GAP, midY = cy - L_GAP / 2;
      for (const par of u.pars) {
        const px = cur + par.subW / 2;
        if (!placed.has(par.p.id)) {
          placed.add(par.p.id);
          nodes.push({ p: par.p, x: px, y: py, isFocus: false, upVis: par.pars.length > 0, upHid: par.more, dnVis: false, dnHid: false });
        }
        edges.push({ d: 'M '+cx+' '+(cy-CARD_H/2)+' L '+cx+' '+midY+' L '+px+' '+midY+' L '+px+' '+(py+CARD_H/2), kind: 'pc' });
        placeAnc(par, px, py);
        cur += par.subW + S_GAP;
      }
    }

    function placeDesc(u, cx, cy, isRoot) {
      const px = cx - u.unitW / 2 + CARD_W / 2;
      if (!placed.has(u.p.id)) {
        placed.add(u.p.id);
        nodes.push({ p: u.p, x: px, y: cy, isFocus: isRoot, upVis: isRoot && showUp && aTree && aTree.pars.length > 0, upHid: isRoot && showUp && aTree && aTree.more, dnVis: showDown && u.kids.length > 0, dnHid: showDown && u.more });
      }
      let anchorX = px;
      u.partners.forEach((pr, idx) => {
        const rx = px + (idx + 1) * (CARD_W + P_GAP);
        if (idx === 0) anchorX = (px + rx) / 2;
        if (!placed.has(pr.partner.id)) {
          placed.add(pr.partner.id);
          nodes.push({ p: pr.partner, x: rx, y: cy, isFocus: false, partner: true, upVis: false, upHid: false, dnVis: false, dnHid: false });
        }
        const prevX = px + idx * (CARD_W + P_GAP);
        edges.push({ d: 'M '+(prevX+CARD_W/2)+' '+cy+' L '+(rx-CARD_W/2)+' '+cy, kind: pr.union.status === 'divorced' || pr.union.unionType === 'coparent' ? 'dash' : 'union' });
      });
      if (u.kids.length) {
        const tot = u.kids.reduce((s,c)=>s+c.subW,0) + (u.kids.length-1)*S_GAP;
        let cur = cx - tot / 2;
        const ky = cy + L_GAP, midY = cy + L_GAP / 2;
        const dropX = u.partners.length === 1 ? anchorX : px;
        for (const kid of u.kids) {
          const kcx = cur + kid.subW / 2;
          const kpx = kcx - kid.unitW / 2 + CARD_W / 2;
          edges.push({ d: 'M '+dropX+' '+(cy+CARD_H/2)+' L '+dropX+' '+midY+' L '+kpx+' '+midY+' L '+kpx+' '+(ky-CARD_H/2), kind: 'pc' });
          placeDesc(kid, kcx, ky, false);
          cur += kid.subW + S_GAP;
        }
      }
      if (isRoot && aTree && aTree.pars.length) placeAnc(aTree, px, cy);
    }

    placeDesc(dTree, 0, 0, true);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - CARD_W/2 - 36); maxX = Math.max(maxX, n.x + CARD_W/2 + 36);
      minY = Math.min(minY, n.y - CARD_H/2 - 36); maxY = Math.max(maxY, n.y + CARD_H/2 + 36);
    }

    main.innerHTML =
      '<div class="card" style="margin-bottom:14px;"><div class="header-row"><div class="controls">' +
      '<button type="button" data-mode="hourglass" class="' + (treeMode==='hourglass'?'primary':'') + '">Hourglass</button>' +
      '<button type="button" data-mode="ancestors" class="' + (treeMode==='ancestors'?'primary':'') + '">Ancestors</button>' +
      '<button type="button" data-mode="descendants" class="' + (treeMode==='descendants'?'primary':'') + '">Descendants</button>' +
      '<select id="tr-depth"><option value="2">2 Gen</option><option value="3">3 Gen</option><option value="4">4 Gen</option><option value="8">All</option></select>' +
      '</div><div class="controls"><button type="button" id="tr-fit">Fit All</button></div></div></div>' +
      '<div class="canvas-wrap" id="tr-wrap"><svg><g id="tr-vp"></g></svg>' +
      '<div class="legend">Click person to inspect • Double-click to re-center • Click + / − to expand or collapse</div></div>';

    main.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { treeMode = b.getAttribute('data-mode'); render(); }));
    const dep = main.querySelector('#tr-depth'); dep.value = String(treeDepth);
    dep.addEventListener('change', () => { treeDepth = Number(dep.value); render(); });

    const vp = main.querySelector('#tr-vp');
    const parts = edges.map(e => {
      const st = e.kind === 'union' ? 'stroke="var(--blue)" stroke-width="2"' : e.kind === 'dash' ? 'stroke="var(--purple)" stroke-width="1.75" stroke-dasharray="4 3"' : 'stroke="var(--border)" stroke-width="1.75"';
      return '<path d="' + e.d + '" fill="none" ' + st + ' />';
    });
    for (const n of nodes) {
      const fill = n.isFocus ? 'var(--blue)' : 'var(--surface)';
      const stroke = selectedId === n.p.id ? 'var(--sparkle)' : n.isFocus ? 'var(--blue)' : n.partner ? 'var(--purple)' : 'var(--border)';
      const sw = selectedId === n.p.id ? 2.5 : 1.5;
      const txt = n.isFocus ? '#ffffff' : 'var(--text)';
      const subTxt = n.isFocus ? '#ffffff' : 'var(--subtext)';
      const name = n.p.displayName.length > 21 ? n.p.displayName.slice(0, 20) + '…' : n.p.displayName;
      const yrs = n.p.deathYear ? (n.p.birthYear || '?') + ' – ' + n.p.deathYear : (n.p.birthYear ? 'b. ' + n.p.birthYear : 'Dates unknown');
      let toggles = '';
      if (n.upVis || n.upHid) {
        toggles += '<g data-up="' + esc(n.p.id) + '" style="cursor:pointer;"><circle cx="' + n.x + '" cy="' + (n.y - CARD_H/2) + '" r="9" fill="var(--card)" stroke="var(--blue)" stroke-width="1.5" />' +
          '<text x="' + n.x + '" y="' + (n.y - CARD_H/2 + 4) + '" text-anchor="middle" fill="var(--blue)" font-size="12" font-weight="700">' + (n.upVis ? '−' : '+') + '</text></g>';
      }
      if (n.dnVis || n.dnHid) {
        toggles += '<g data-dn="' + esc(n.p.id) + '" style="cursor:pointer;"><circle cx="' + n.x + '" cy="' + (n.y + CARD_H/2) + '" r="9" fill="var(--card)" stroke="var(--blue)" stroke-width="1.5" />' +
          '<text x="' + n.x + '" y="' + (n.y + CARD_H/2 + 4) + '" text-anchor="middle" fill="var(--blue)" font-size="12" font-weight="700">' + (n.dnVis ? '−' : '+') + '</text></g>';
      }
      parts.push('<g data-node="' + esc(n.p.id) + '" style="cursor:pointer;">' +
        '<rect x="' + (n.x - CARD_W/2) + '" y="' + (n.y - CARD_H/2) + '" width="' + CARD_W + '" height="' + CARD_H + '" rx="12" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '" />' +
        '<text x="' + n.x + '" y="' + (n.y - 4) + '" text-anchor="middle" fill="' + txt + '" font-size="12" font-weight="600">' + esc(name) + '</text>' +
        '<text x="' + n.x + '" y="' + (n.y + 14) + '" text-anchor="middle" fill="' + subTxt + '" font-size="10.5">' + esc(yrs) + '</text>' + toggles + '</g>');
    }
    vp.innerHTML = parts.join('');
    vp.querySelectorAll('[data-up]').forEach(g => g.addEventListener('click', (e) => { e.stopPropagation(); const id = g.getAttribute('data-up'); collapsedUp.has(id) ? collapsedUp.delete(id) : collapsedUp.add(id); render(); }));
    vp.querySelectorAll('[data-dn]').forEach(g => g.addEventListener('click', (e) => { e.stopPropagation(); const id = g.getAttribute('data-dn'); collapsedDown.has(id) ? collapsedDown.delete(id) : collapsedDown.add(id); render(); }));
    vp.querySelectorAll('[data-node]').forEach(g => {
      g.addEventListener('click', () => selectPerson(g.getAttribute('data-node')));
      g.addEventListener('dblclick', () => { focusId = g.getAttribute('data-node'); focusSelect.value = focusId; render(); });
    });
    const pz = setupPanZoom(main.querySelector('#tr-wrap'), vp, { minX, maxX, minY, maxY });
    main.querySelector('#tr-fit').addEventListener('click', pz.fit);
  }

  function renderDirectory(main) {
    const q = dirSearch.trim().toLowerCase();
    const list = people.filter(p => {
      if (dirStatus === 'living' && p.livingStatus !== 'living') return false;
      if (dirStatus === 'deceased' && p.livingStatus !== 'deceased') return false;
      if (!q) return true;
      return [p.displayName, p.surname, p.maidenName, p.primaryLocation, p.notes].filter(Boolean).some(v => v.toLowerCase().includes(q));
    });
    main.innerHTML =
      '<div class="card" style="margin-bottom:14px;"><div class="controls">' +
      '<input type="search" id="dir-search" placeholder="Search name, location, notes..." value="' + esc(dirSearch) + '" style="flex:1;min-width:220px;" />' +
      '<select id="dir-status"><option value="all">All Statuses</option><option value="living">Living</option><option value="deceased">Deceased</option></select>' +
      '<span class="meta">' + list.length + ' of ' + people.length + '</span></div></div>' +
      '<div class="grid-list">' + list.map(p =>
        '<div class="person-tile ' + (selectedId === p.id ? 'selected' : '') + '" data-select="' + esc(p.id) + '">' +
        '<h3>' + esc(p.displayName) + '</h3>' +
        '<p>' + esc(p.birthDate || 'Birth unknown') + (p.deathDate ? ' – ' + esc(p.deathDate) : (p.livingStatus === 'living' ? ' – Living' : '')) + '</p>' +
        (p.primaryLocation ? '<p>' + esc(p.primaryLocation) + '</p>' : '') + '</div>'
      ).join('') + '</div>';
    const st = main.querySelector('#dir-status'); st.value = dirStatus;
    st.addEventListener('change', () => { dirStatus = st.value; render(); });
    main.querySelector('#dir-search').addEventListener('input', (e) => { dirSearch = e.target.value; render(); });
    main.querySelectorAll('[data-select]').forEach(t => t.addEventListener('click', () => selectPerson(t.getAttribute('data-select'))));
  }

  const blobUrlCache = new Map();
  function dataUrlToBlobUrl(dataUrl) {
    if (blobUrlCache.has(dataUrl)) return blobUrlCache.get(dataUrl);
    const comma = dataUrl.indexOf(',');
    if (comma === -1) return null;
    const header = dataUrl.slice(0, comma);
    const payload = dataUrl.slice(comma + 1);
    const mimeMatch = header.match(/^data:([^;,]+)/i);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const isBase64 = /;base64$/i.test(header);
    let blob;
    if (isBase64) {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      blob = new Blob([bytes], { type: mime });
    } else {
      blob = new Blob([decodeURIComponent(payload)], { type: mime });
    }
    const url = URL.createObjectURL(blob);
    blobUrlCache.set(dataUrl, url);
    return url;
  }

  function renderStories(main) {
    if (activeStoryId) {
      const st = stories.find(s => s.id === activeStoryId);
      if (!st) { activeStoryId = null; render(); return; }
      const linked = st.personIds.map(id => personById.get(id)).filter(Boolean);
      const attHtml = st.attachments.length ? '<div style="margin-top:14px;border-top:1px solid var(--border);padding-top:12px;"><div class="section-title">Attachments</div><div class="controls">' +
        st.attachments.map(a => a.dataUrl
          ? '<a href="' + a.dataUrl + '" download="' + esc(a.originalFilename) + '" class="badge accent" style="text-decoration:none;">Download: ' + esc(a.originalFilename) + '</a>'
          : '<span class="badge">' + esc(a.originalFilename) + ' (omitted)</span>').join('') + '</div></div>' : '';
      main.innerHTML =
        '<div class="card story-article">' +
        '<div><button type="button" id="st-back">← All Stories</button></div>' +
        '<div><h2 style="font-size:22px;font-weight:600;">' + esc(st.title) + '</h2>' +
        (st.eventDate ? '<p class="meta">' + esc(st.eventDate) + '</p>' : '') + '</div>' +
        (linked.length ? '<div class="controls">' + linked.map(p => '<button type="button" data-select="' + esc(p.id) + '">' + esc(p.displayName) + '</button>').join('') + '</div>' : '') +
        '<div class="story-body">' + st.bodyHtml + '</div>' + attHtml + '</div>';
      main.querySelector('#st-back').addEventListener('click', () => { activeStoryId = null; render(); });
      main.querySelectorAll('[data-select]').forEach(b => b.addEventListener('click', () => selectPerson(b.getAttribute('data-select'))));
      main.querySelectorAll('.story-body a[href^="data:"]').forEach(a => {
        if (a.hasAttribute('download')) return;
        a.addEventListener('click', (e) => {
          const dataUrl = a.getAttribute('href');
          const blobUrl = dataUrl ? dataUrlToBlobUrl(dataUrl) : null;
          if (!blobUrl) return;
          e.preventDefault();
          window.open(blobUrl, '_blank', 'noopener,noreferrer');
        });
      });
      return;
    }

    if (!stories.length) {
      main.innerHTML = '<div class="card"><p class="meta">No stories included in this archive.</p></div>';
      return;
    }
    main.innerHTML = '<div class="grid-list">' + stories.map(st => {
      const names = st.personIds.map(id => personById.get(id)?.displayName).filter(Boolean).join(', ');
      return '<div class="person-tile" data-story="' + esc(st.id) + '"><h3>' + esc(st.title) + '</h3>' +
        (st.eventDate ? '<p>' + esc(st.eventDate) + '</p>' : '') +
        (names ? '<p>' + esc(names) + '</p>' : '') + '</div>';
    }).join('') + '</div>';
    main.querySelectorAll('[data-story]').forEach(t => t.addEventListener('click', () => openStory(t.getAttribute('data-story'))));
  }

  function render() {
    const main = document.getElementById('main-view');
    if (activeTab === 'timeline') renderTimeline(main);
    else if (activeTab === 'tree') renderTree(main);
    else if (activeTab === 'directory') renderDirectory(main);
    else renderStories(main);
    renderInspector();
  }

  render();
})();
</script>
</body>
</html>
`
}
