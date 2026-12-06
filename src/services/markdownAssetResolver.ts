import { existsSync, statSync } from 'node:fs'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'

const ASSET_MIME_BY_EXT: Record<string, string> = {
    // Images
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    // Previewable documents
    '.pdf': 'application/pdf',
    '.md': 'text/markdown; charset=utf-8',
    '.markdown': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
    '.epub': 'application/epub+zip',
    // Apple iWork & Office documents (downloaded to open in local app)
    '.key': 'application/vnd.apple.keynote',
    '.numbers': 'application/vnd.apple.numbers',
    '.pages': 'application/vnd.apple.pages',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.odt': 'application/vnd.oasis.opendocument.text',
    '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
    '.odp': 'application/vnd.oasis.opendocument.presentation',
    '.rtf': 'application/rtf',
    '.csv': 'text/csv; charset=utf-8',
}

const DOWNLOAD_ONLY_EXTENSIONS = new Set([
    '.key',
    '.numbers',
    '.pages',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.ppt',
    '.pptx',
    '.odt',
    '.ods',
    '.odp',
    '.rtf',
    '.csv',
])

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
    '.heic',
    '.heif',
])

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

export function getAssetMimeType(filePath: string): string {
    return ASSET_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

export function getImageMimeType(filePath: string): string {
    return getAssetMimeType(filePath)
}

export function isDownloadOnlyAsset(filePath: string): boolean {
    return DOWNLOAD_ONLY_EXTENSIONS.has(extname(filePath).toLowerCase())
}

const ASSET_SUBFOLDERS = ['Attachments', 'attachments', 'Images', 'images'] as const

/**
 * Resolves an Obsidian/Markdown local asset reference (image, PDF, Office/iWork doc, etc.)
 * relative to `mdFilePath`, strictly confined within `rootDirPath`:
 * 1. Same folder as the `.md` file
 * 2. `Attachments/`, `attachments/`, `Images/`, or `images/` at the same level as the `.md` file
 * 3. Root directory and root `Attachments/` / `Images/` fallback
 */
export function resolveMarkdownAssetPath(
    mdFilePath: string,
    rootDirPath: string,
    rawRef: string,
    opts: { imagesOnly?: boolean } = {},
): string | null {
    const trimmed = rawRef.trim().replace(/^<|>$/g, '').split(/[?#]/)[0]?.trim() ?? ''
    if (!trimmed) return null

    // Normalize backslashes for cross-platform Obsidian vaults
    const normalizedRef = trimmed.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalizedRef) return null

    const ext = extname(normalizedRef).toLowerCase()
    if (opts.imagesOnly) {
        if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) return null
    } else if (!(ext in ASSET_MIME_BY_EXT)) {
        return null
    }

    const rootAbs = resolve(rootDirPath)
    const mdDir = dirname(resolve(mdFilePath))
    const fileNameOnly = basename(normalizedRef)

    const candidates = [
        // 1. Same folder as the .md file (handles both "file.pdf" and "sub/file.pdf")
        resolve(mdDir, normalizedRef),
        // 2. Sibling Attachments / Images folders at the same level as the .md file
        ...ASSET_SUBFOLDERS.flatMap((dir) => [
            resolve(mdDir, dir, normalizedRef),
            resolve(mdDir, dir, fileNameOnly),
        ]),
        // 3. Vault / scan directory root fallback
        resolve(rootAbs, normalizedRef),
        ...ASSET_SUBFOLDERS.flatMap((dir) => [
            resolve(rootAbs, dir, normalizedRef),
            resolve(rootAbs, dir, fileNameOnly),
        ]),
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

export function resolveMarkdownImagePath(
    mdFilePath: string,
    rootDirPath: string,
    rawRef: string,
): string | null {
    return resolveMarkdownAssetPath(mdFilePath, rootDirPath, rawRef, { imagesOnly: true })
}
