import { existsSync, statSync } from 'node:fs'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'

const ALLOWED_IMAGE_EXTENSIONS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.svg',
    '.avif',
    '.bmp',
    '.ico',
])

const IMAGE_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
}

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
    const rel = relative(rootPath, candidatePath)
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith(`..${sep}`) && rel !== '..'
}

function isReadableFile(filePath: string): boolean {
    try {
        return existsSync(filePath) && statSync(filePath).isFile()
    } catch {
        return false
    }
}

export function getImageMimeType(filePath: string): string {
    return IMAGE_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Resolves an Obsidian/Markdown local image reference relative to `mdFilePath`,
 * strictly confined within `rootDirPath`:
 * 1. Same folder as the `.md` file
 * 2. `Attachments/` (or `attachments/`) folder at the same level as the `.md` file
 * 3. Root directory and root `Attachments/` (or `attachments/`) fallback
 */
export function resolveMarkdownImagePath(
    mdFilePath: string,
    rootDirPath: string,
    rawRef: string,
): string | null {
    const trimmed = rawRef.trim().replace(/^<|>$/g, '').split(/[?#]/)[0]?.trim() ?? ''
    if (!trimmed) return null

    // Normalize backslashes for cross-platform Obsidian vaults
    const normalizedRef = trimmed.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalizedRef) return null

    const ext = extname(normalizedRef).toLowerCase()
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) return null

    const rootAbs = resolve(rootDirPath)
    const mdDir = dirname(resolve(mdFilePath))
    const fileNameOnly = basename(normalizedRef)

    const candidates = [
        // 1. Same folder as the .md file (handles both "img.png" and "sub/img.png")
        resolve(mdDir, normalizedRef),
        // 2. Sibling Attachments / attachments folder at the same level as the .md file
        resolve(mdDir, 'Attachments', normalizedRef),
        resolve(mdDir, 'attachments', normalizedRef),
        resolve(mdDir, 'Attachments', fileNameOnly),
        resolve(mdDir, 'attachments', fileNameOnly),
        // 3. Vault / scan directory root fallback
        resolve(rootAbs, normalizedRef),
        resolve(rootAbs, 'Attachments', normalizedRef),
        resolve(rootAbs, 'attachments', normalizedRef),
        resolve(rootAbs, 'Attachments', fileNameOnly),
        resolve(rootAbs, 'attachments', fileNameOnly),
    ]

    const seen = new Set<string>()
    for (const candidate of candidates) {
        if (seen.has(candidate)) continue
        seen.add(candidate)
        if (!isWithinRoot(rootAbs, candidate)) continue
        if (isReadableFile(candidate)) return candidate
    }

    return null
}
