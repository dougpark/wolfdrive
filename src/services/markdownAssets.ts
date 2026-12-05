const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i
const EXTERNAL_URL_RE = /^(?:https?:|data:|blob:|\/\/|\/api\/)/i

function isLocalImageRef(ref: string): boolean {
    const trimmed = ref.trim()
    if (!trimmed || EXTERNAL_URL_RE.test(trimmed)) return false
    const withoutQueryOrHash = trimmed.split(/[?#]/)[0] ?? ''
    return IMAGE_EXT_RE.test(withoutQueryOrHash)
}

function buildAssetUrl(fileId: string, rawRef: string): string {
    const cleaned = rawRef.trim().replace(/^<|>$/g, '')
    let decoded = cleaned
    try {
        decoded = decodeURIComponent(cleaned)
    } catch {
        decoded = cleaned
    }
    return `/api/files/${encodeURIComponent(fileId)}/asset?ref=${encodeURIComponent(decoded)}`
}

function rewriteSegment(segment: string, fileId: string): string {
    // 1. Obsidian wiki-style embeds: ![[image.png]], ![[dir/image.png|300]], ![[image.png|Alt text]]
    let out = segment.replace(/!\[\[([^\]\n]+)\]\]/g, (full, inner: string) => {
        const pipeIdx = inner.indexOf('|')
        const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
        const rawAlias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : ''
        if (!isLocalImageRef(rawTarget)) return full

        const alt = rawAlias && !/^\d+(?:x\d+)?$/i.test(rawAlias)
            ? rawAlias
            : (rawTarget.split('/').pop() ?? rawTarget)
        const url = buildAssetUrl(fileId, rawTarget)
        return `![${alt}](${url})`
    })

    // 2. Standard Markdown image links: ![alt](path/to/image.png "optional title") or ![alt](<path with spaces.png>)
    out = out.replace(/!\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(\s+(?:"[^"]*"|'[^']*'))?\)/g, (full, alt: string, target: string, title = '') => {
        const unwrapped = target.replace(/^<|>$/g, '')
        if (!isLocalImageRef(unwrapped)) return full
        const url = buildAssetUrl(fileId, unwrapped)
        return `![${alt}](${url}${title})`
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
