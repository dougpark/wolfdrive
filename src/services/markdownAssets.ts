const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|heif)$/i
const PREVIEWABLE_DOC_EXT_RE = /\.(?:pdf|md|markdown|txt|srt|vtt|epub)$/i
const DOWNLOADABLE_DOC_EXT_RE = /\.(?:key|numbers|pages|docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv)$/i
const EXTERNAL_URL_RE = /^(?:https?:|mailto:|tel:|data:|blob:|#|\/\/|\/api\/|\/preview\/)/i

type LocalLinkKind = 'image' | 'preview' | 'download' | null

function classifyLocalRef(ref: string): LocalLinkKind {
    const trimmed = ref.trim().replace(/^<|>$/g, '')
    if (!trimmed || EXTERNAL_URL_RE.test(trimmed)) return null
    const withoutQueryOrHash = trimmed.split(/[?#]/)[0] ?? ''
    if (IMAGE_EXT_RE.test(withoutQueryOrHash)) return 'image'
    if (PREVIEWABLE_DOC_EXT_RE.test(withoutQueryOrHash)) return 'preview'
    if (DOWNLOADABLE_DOC_EXT_RE.test(withoutQueryOrHash)) return 'download'
    return null
}

function decodeRef(rawRef: string): string {
    const cleaned = rawRef.trim().replace(/^<|>$/g, '')
    try {
        return decodeURIComponent(cleaned)
    } catch {
        return cleaned
    }
}

function buildAssetUrl(fileId: string, rawRef: string, download = false): string {
    const decoded = decodeRef(rawRef)
    const base = `/api/files/${encodeURIComponent(fileId)}/asset?ref=${encodeURIComponent(decoded)}`
    return download ? `${base}&download=1` : base
}

function buildOpenAttachmentUrl(fileId: string, rawRef: string): string {
    const decoded = decodeRef(rawRef)
    return `/api/files/${encodeURIComponent(fileId)}/open-attachment?ref=${encodeURIComponent(decoded)}`
}

function rewriteSegment(segment: string, fileId: string): string {
    // 1. Obsidian wiki-style embeds & links: ![[file.ext]], [[file.ext]], [[dir/file.ext|Label]]
    let out = segment.replace(/(!)?\[\[([^\]\n]+)\]\]/g, (full, bang: string | undefined, inner: string) => {
        const pipeIdx = inner.indexOf('|')
        const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
        const rawAlias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : ''
        const kind = classifyLocalRef(rawTarget)
        if (!kind) return full

        const fileName = rawTarget.split(/[\\/]/).pop() ?? rawTarget
        const label = rawAlias && !/^\d+(?:x\d+)?$/i.test(rawAlias) ? rawAlias : fileName

        if (kind === 'image' && bang) {
            return `![${label}](${buildAssetUrl(fileId, rawTarget)})`
        }
        if (kind === 'image') {
            return `[${label}](${buildOpenAttachmentUrl(fileId, rawTarget)})`
        }
        if (kind === 'preview') {
            return `[${label}](${buildOpenAttachmentUrl(fileId, rawTarget)})`
        }
        return `[${label}](${buildAssetUrl(fileId, rawTarget, true)})`
    })

    // 2. Standard Markdown image & document links: ![alt](path) or [label](path)
    out = out.replace(/(!)?\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(\s+(?:"[^"]*"|'[^']*'))?\)/g, (full, bang: string | undefined, label: string, target: string, title = '') => {
        const unwrapped = target.replace(/^<|>$/g, '')
        const kind = classifyLocalRef(unwrapped)
        if (!kind) return full

        if (kind === 'image' && bang) {
            return `![${label}](${buildAssetUrl(fileId, unwrapped)}${title})`
        }
        const displayLabel = label || (decodeRef(unwrapped).split(/[\\/]/).pop() ?? unwrapped)
        if (kind === 'image' || kind === 'preview') {
            return `[${displayLabel}](${buildOpenAttachmentUrl(fileId, unwrapped)}${title})`
        }
        return `[${displayLabel}](${buildAssetUrl(fileId, unwrapped, true)}${title})`
    })

    return out
}

/**
 * Rewrites Obsidian `![[...]]` and relative Markdown `![](...)` image references
 * to `/api/files/:id/asset?ref=...` while preserving fenced and inline code blocks.
 */
export function rewriteMarkdownImageLinks(markdown: string, fileId: string): string {
    if (!markdown || !fileId) return markdown

    const lines = markdown.split('\n')
    let inFence: string | null = null
    const result: string[] = []

    for (const line of lines) {
        const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
        if (fenceMatch) {
            const marker = fenceMatch[1]![0]!
            if (!inFence) inFence = marker
            else if (inFence === marker) inFence = null
            result.push(line)
            continue
        }

        if (inFence) {
            result.push(line)
            continue
        }

        // Preserve inline code spans (`...`) on this line
        const parts = line.split(/(`+[^`]*`+)/g)
        for (let i = 0; i < parts.length; i += 2) {
            parts[i] = rewriteSegment(parts[i] ?? '', fileId)
        }
        result.push(parts.join(''))
    }

    return result.join('\n')
}
