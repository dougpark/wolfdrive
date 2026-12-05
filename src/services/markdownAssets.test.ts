import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rewriteMarkdownImageLinks } from './markdownAssets'
import { resolveMarkdownImagePath } from './markdownAssetResolver'

let tempDir: string

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-md-assets-test-'))
    mkdirSync(join(tempDir, 'vault', 'Notes', 'Attachments'), { recursive: true })
    mkdirSync(join(tempDir, 'vault', 'Attachments'), { recursive: true })
    mkdirSync(join(tempDir, 'outside'), { recursive: true })

    writeFileSync(join(tempDir, 'vault', 'Notes', 'my-note.md'), '# Note')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'local.png'), 'png')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'Attachments', 'Pasted image 1.png'), 'png')
    writeFileSync(join(tempDir, 'vault', 'Attachments', 'root-att.jpg'), 'jpg')
    writeFileSync(join(tempDir, 'outside', 'secret.png'), 'nope')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'secret.txt'), 'not-an-image')
})

afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true })
})

describe('rewriteMarkdownImageLinks', () => {
    test('rewrites Obsidian wiki-embeds and relative markdown images while preserving external URLs and code', () => {
        const md = [
            '![[Pasted image 1.png]]',
            '![[Pasted image 1.png|400]]',
            '![[diagram.webp|System Diagram]]',
            '![[Other Note]]',
            '![Local](local.png)',
            '![Encoded](Attachments/Pasted%20image%201.png)',
            '![External](https://example.com/pic.png)',
            'Inline `![[code-ignore.png]]` stays untouched.',
            '```md',
            '![[fenced-ignore.png]]',
            '```',
        ].join('\n')

        const out = rewriteMarkdownImageLinks(md, 'file_123')
        expect(out).toContain('![Pasted image 1.png](/api/files/file_123/asset?ref=Pasted%20image%201.png)')
        expect(out).toContain('![System Diagram](/api/files/file_123/asset?ref=diagram.webp)')
        expect(out).toContain('![[Other Note]]')
        expect(out).toContain('![Local](/api/files/file_123/asset?ref=local.png)')
        expect(out).toContain('![Encoded](/api/files/file_123/asset?ref=Attachments%2FPasted%20image%201.png)')
        expect(out).toContain('![External](https://example.com/pic.png)')
        expect(out).toContain('Inline `![[code-ignore.png]]` stays untouched.')
        expect(out).toContain('![[fenced-ignore.png]]')
    })
})

describe('resolveMarkdownImagePath', () => {
    test('checks same folder first, then sibling Attachments/, then root Attachments/, and blocks traversal', () => {
        const vaultRoot = join(tempDir, 'vault')
        const mdPath = join(vaultRoot, 'Notes', 'my-note.md')

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'local.png'))
            .toBe(join(vaultRoot, 'Notes', 'local.png'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'Pasted image 1.png'))
            .toBe(join(vaultRoot, 'Notes', 'Attachments', 'Pasted image 1.png'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'root-att.jpg'))
            .toBe(join(vaultRoot, 'Attachments', 'root-att.jpg'))

        // Blocks traversal outside scan directory and non-image files
        expect(resolveMarkdownImagePath(mdPath, vaultRoot, '../../outside/secret.png')).toBeNull()
        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'secret.txt')).toBeNull()
    })
})
