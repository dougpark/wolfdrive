import { describe, expect, it } from 'bun:test'
import {
    buildCategoryTree,
    computeDragReorder,
    computeIndentReorder,
    computeOutdentReorder,
    flattenCategoryTree,
    type CategoryOrderable,
} from './categoryTree'

function cat(id: string, name: string, sortOrder: number, parentId: string | null = null): CategoryOrderable {
    return { id, name, sortOrder, parentId }
}

describe('categoryTree', () => {
    it('builds a 2-level tree ordered by sortOrder and name, promoting orphans safely', () => {
        const list = [
            cat('notes', 'AppleNotes', 2, 'docs'),
            cat('docs', 'Documents', 0, null),
            cat('obsidian', 'Obsidian', 1, 'docs'),
            cat('photos', 'Photos', 3, null),
            cat('orphan', 'Orphan', 4, 'missing-parent'),
        ]

        const tree = buildCategoryTree(list)
        expect(tree.map((n) => n.category.id)).toEqual(['docs', 'photos', 'orphan'])
        expect(tree[0]!.children.map((c) => c.id)).toEqual(['obsidian', 'notes'])
    })

    it('flattens tree with accurate depth, canIndent, and canOutdent flags', () => {
        const list = [
            cat('docs', 'Documents', 0, null),
            cat('notes', 'AppleNotes', 1, 'docs'),
            cat('photos', 'Photos', 2, null),
        ]

        const rows = flattenCategoryTree(list)
        expect(rows.map((r) => ({ id: r.category.id, depth: r.depth, canIndent: r.canIndent, canOutdent: r.canOutdent }))).toEqual([
            { id: 'docs', depth: 0, canIndent: false, canOutdent: false },
            { id: 'notes', depth: 1, canIndent: false, canOutdent: true },
            { id: 'photos', depth: 0, canIndent: true, canOutdent: false },
        ])
    })

    it('indents a top-level category under the preceding parent and refuses indenting parents with children', () => {
        const list = [
            cat('docs', 'Documents', 0, null),
            cat('notes', 'AppleNotes', 1, null),
            cat('devon', 'DevonThink', 2, null),
        ]

        expect(computeIndentReorder(list, 'docs')).toBeNull()

        const afterIndent = computeIndentReorder(list, 'notes')
        expect(afterIndent).toEqual([
            { id: 'docs', parentId: null, sortOrder: 0 },
            { id: 'notes', parentId: 'docs', sortOrder: 1 },
            { id: 'devon', parentId: null, sortOrder: 2 },
        ])

        // Cannot indent a category that already has children
        const withParentAndChild = [
            cat('photos', 'Photos', 0, null),
            cat('docs', 'Documents', 1, null),
            cat('notes', 'AppleNotes', 2, 'docs'),
        ]
        expect(computeIndentReorder(withParentAndChild, 'docs')).toBeNull()
    })

    it('outdents a subcategory to top-level immediately after its former parent', () => {
        const list = [
            cat('docs', 'Documents', 0, null),
            cat('notes', 'AppleNotes', 1, 'docs'),
            cat('obsidian', 'Obsidian', 2, 'docs'),
            cat('photos', 'Photos', 3, null),
        ]

        const afterOutdent = computeOutdentReorder(list, 'notes')
        expect(afterOutdent).toEqual([
            { id: 'docs', parentId: null, sortOrder: 0 },
            { id: 'obsidian', parentId: 'docs', sortOrder: 1 },
            { id: 'notes', parentId: null, sortOrder: 2 },
            { id: 'photos', parentId: null, sortOrder: 3 },
        ])
    })

    it('moves a parent category together with its subcategories when dragged', () => {
        const list = [
            cat('photos', 'Photos', 0, null),
            cat('docs', 'Documents', 1, null),
            cat('notes', 'AppleNotes', 2, 'docs'),
            cat('obsidian', 'Obsidian', 3, 'docs'),
        ]

        const moved = computeDragReorder(list, 'docs', 'photos', 'before')
        expect(moved).toEqual([
            { id: 'docs', parentId: null, sortOrder: 0 },
            { id: 'notes', parentId: 'docs', sortOrder: 1 },
            { id: 'obsidian', parentId: 'docs', sortOrder: 2 },
            { id: 'photos', parentId: null, sortOrder: 3 },
        ])

        // Dropping a parent onto its own child is a no-op
        expect(computeDragReorder(list, 'docs', 'notes', 'after')).toBeNull()
    })

    it('supports dragging items into subcategories, reordering subcategories, and promoting to top-level', () => {
        const list = [
            cat('docs', 'Documents', 0, null),
            cat('notes', 'AppleNotes', 1, 'docs'),
            cat('devon', 'DevonThink', 2, 'docs'),
            cat('obsidian', 'Obsidian', 3, null),
        ]

        // Drag Obsidian after DevonThink -> joins Documents as subcategory
        const nested = computeDragReorder(list, 'obsidian', 'devon', 'after')
        expect(nested).toEqual([
            { id: 'docs', parentId: null, sortOrder: 0 },
            { id: 'notes', parentId: 'docs', sortOrder: 1 },
            { id: 'devon', parentId: 'docs', sortOrder: 2 },
            { id: 'obsidian', parentId: 'docs', sortOrder: 3 },
        ])

        // Drag Obsidian right after Documents (which has children) -> first child of Documents
        const firstChild = computeDragReorder(list, 'obsidian', 'docs', 'after')
        expect(firstChild).toEqual([
            { id: 'docs', parentId: null, sortOrder: 0 },
            { id: 'obsidian', parentId: 'docs', sortOrder: 1 },
            { id: 'notes', parentId: 'docs', sortOrder: 2 },
            { id: 'devon', parentId: 'docs', sortOrder: 3 },
        ])

        // Drag AppleNotes before Documents -> promoted to top-level
        const promoted = computeDragReorder(list, 'notes', 'docs', 'before')
        expect(promoted).toEqual([
            { id: 'notes', parentId: null, sortOrder: 0 },
            { id: 'docs', parentId: null, sortOrder: 1 },
            { id: 'devon', parentId: 'docs', sortOrder: 2 },
            { id: 'obsidian', parentId: null, sortOrder: 3 },
        ])
    })
})
