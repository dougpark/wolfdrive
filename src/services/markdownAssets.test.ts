import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rewriteMarkdownImageLinks } from './markdownAssets'
import { isDownloadOnlyAsset, resolveMarkdownAssetPath, resolveMarkdownImagePath } from './markdownAssetResolver'

let tempDir: string

beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolfdrive-md-assets-test-'))
    mkdirSync(join(tempDir, 'vault', 'Notes', 'Attachments'), { recursive: true })
    mkdirSync(join(tempDir, 'vault', 'Notes', 'images'), { recursive: true })
    mkdirSync(join(tempDir, 'vault', 'Attachments'), { recursive: true })
    mkdirSync(join(tempDir, 'vault', 'images'), { recursive: true })
    mkdirSync(join(tempDir, 'outside'), { recursive: true })

    writeFileSync(join(tempDir, 'vault', 'Notes', 'my-note.md'), '# Note')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'local.png'), 'png')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'Attachments', 'Pasted image 1.png'), 'png')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'images', 'apple-note-photo.jpg'), 'jpg')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'images', 'E28DE996.heic'), 'heic')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'Attachments', 'Manual.pdf'), '%PDF-1.4')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'Attachments', 'Slides.key'), 'keynote')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'Attachments', 'Budget.numbers'), 'numbers')
    writeFileSync(join(tempDir, 'vault', 'Attachments', 'root-att.jpg'), 'jpg')
    writeFileSync(join(tempDir, 'vault', 'images', 'root-img.png'), 'png')
    writeFileSync(join(tempDir, 'outside', 'secret.png'), 'nope')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'secret.txt'), 'not-an-image')
    writeFileSync(join(tempDir, 'vault', 'Notes', 'script.sh'), '#!/bin/sh')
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
            '![Apple HEIC](images/E28DE996.heic)',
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
        expect(out).toContain('![Apple HEIC](/api/files/file_123/asset?ref=images%2FE28DE996.heic)')
        expect(out).toContain('![Encoded](/api/files/file_123/asset?ref=Attachments%2FPasted%20image%201.png)')
        expect(out).toContain('![External](https://example.com/pic.png)')
        expect(out).toContain('Inline `![[code-ignore.png]]` stays untouched.')
        expect(out).toContain('![[fenced-ignore.png]]')
    })
    test('rewrites PDF links to WolfDrive viewer and Keynote/Numbers links to download while leaving web links untouched', () => {
        const md = [
            '![[Manual.pdf]]',
            '[[Manual.pdf|Owner Manual]]',
            '[Read PDF](Attachments/Manual.pdf)',
            '[[Slides.key]]',
            '[[Budget.numbers|2026 Budget]]',
            '[Spreadsheet](Attachments/Budget.numbers)',
            '[Website](https://example.com/docs/Manual.pdf)',
        ].join('\n')

        const out = rewriteMarkdownImageLinks(md, 'file_99')
        expect(out).toContain('[Manual.pdf](/api/files/file_99/open-attachment?ref=Manual.pdf)')
        expect(out).toContain('[Owner Manual](/api/files/file_99/open-attachment?ref=Manual.pdf)')
        expect(out).toContain('[Read PDF](/api/files/file_99/open-attachment?ref=Attachments%2FManual.pdf)')
        expect(out).toContain('[Slides.key](/api/files/file_99/asset?ref=Slides.key&download=1)')
        expect(out).toContain('[2026 Budget](/api/files/file_99/asset?ref=Budget.numbers&download=1)')
        expect(out).toContain('[Spreadsheet](/api/files/file_99/asset?ref=Attachments%2FBudget.numbers&download=1)')
        expect(out).toContain('[Website](https://example.com/docs/Manual.pdf)')
    })
})

describe('resolveMarkdownImagePath & resolveMarkdownAssetPath', () => {
    test('checks same folder first, then sibling Attachments/, then root Attachments/, and blocks traversal', () => {
        const vaultRoot = join(tempDir, 'vault')
        const mdPath = join(vaultRoot, 'Notes', 'my-note.md')

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'local.png'))
            .toBe(join(vaultRoot, 'Notes', 'local.png'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'Pasted image 1.png'))
            .toBe(join(vaultRoot, 'Notes', 'Attachments', 'Pasted image 1.png'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'apple-note-photo.jpg'))
            .toBe(join(vaultRoot, 'Notes', 'images', 'apple-note-photo.jpg'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'images/E28DE996.heic'))
            .toBe(join(vaultRoot, 'Notes', 'images', 'E28DE996.heic'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'root-att.jpg'))
            .toBe(join(vaultRoot, 'Attachments', 'root-att.jpg'))

        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'root-img.png'))
            .toBe(join(vaultRoot, 'images', 'root-img.png'))

        expect(resolveMarkdownAssetPath(mdPath, vaultRoot, 'Manual.pdf'))
            .toBe(join(vaultRoot, 'Notes', 'Attachments', 'Manual.pdf'))
        expect(resolveMarkdownAssetPath(mdPath, vaultRoot, 'Slides.key'))
            .toBe(join(vaultRoot, 'Notes', 'Attachments', 'Slides.key'))
        expect(resolveMarkdownAssetPath(mdPath, vaultRoot, 'Budget.numbers'))
            .toBe(join(vaultRoot, 'Notes', 'Attachments', 'Budget.numbers'))

        expect(isDownloadOnlyAsset('Manual.pdf')).toBe(false)
        expect(isDownloadOnlyAsset('Slides.key')).toBe(true)
        expect(isDownloadOnlyAsset('Budget.numbers')).toBe(true)

        // Blocks traversal outside scan directory and disallowed extensions
        expect(resolveMarkdownImagePath(mdPath, vaultRoot, '../../outside/secret.png')).toBeNull()
        expect(resolveMarkdownImagePath(mdPath, vaultRoot, 'secret.txt')).toBeNull()
        expect(resolveMarkdownAssetPath(mdPath, vaultRoot, 'script.sh')).toBeNull()
    })
})
