export interface CategoryOrderable {
    id: string
    parentId: string | null
    sortOrder: number
    name: string
}

export interface CategoryTreeNode<T extends CategoryOrderable> {
    category: T
    children: T[]
}

export interface FlattenedCategoryRow<T extends CategoryOrderable> {
    category: T
    depth: 0 | 1
    hasChildren: boolean
    canIndent: boolean
    canOutdent: boolean
}

export interface CategoryReorderItem {
    id: string
    parentId: string | null
    sortOrder: number
}

function compareCategories<T extends CategoryOrderable>(a: T, b: T): number {
    return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
}

/**
 * Organizes flat categories into a 2-level tree (top-level parents + direct subcategories)
 * ordered by sortOrder ASC, name ASC. Any orphaned or over-nested category is promoted
 * to top-level so no category is ever hidden.
 */
export function buildCategoryTree<T extends CategoryOrderable>(items: readonly T[]): CategoryTreeNode<T>[] {
    const sorted = [...items].sort(compareCategories)
    const byId = new Map(sorted.map((item) => [item.id, item]))

    const topLevelIds = new Set<string>()
    for (const item of sorted) {
        if (item.parentId === null) {
            topLevelIds.add(item.id)
        } else {
            const parent = byId.get(item.parentId)
            if (!parent || parent.id === item.id || parent.parentId !== null) {
                topLevelIds.add(item.id)
            }
        }
    }

    const childrenByParent = new Map<string, T[]>()
    for (const item of sorted) {
        if (!topLevelIds.has(item.id) && item.parentId && topLevelIds.has(item.parentId)) {
            const list = childrenByParent.get(item.parentId) ?? []
            list.push(item)
            childrenByParent.set(item.parentId, list)
        }
    }

    const nodes: CategoryTreeNode<T>[] = []
    for (const item of sorted) {
        if (topLevelIds.has(item.id)) {
            nodes.push({
                category: item,
                children: childrenByParent.get(item.id) ?? [],
            })
        }
    }
    return nodes
}

/**
 * Flattens the category tree into visual row order with depth and indent/outdent capabilities.
 */
export function flattenCategoryTree<T extends CategoryOrderable>(items: readonly T[]): FlattenedCategoryRow<T>[] {
    const tree = buildCategoryTree(items)
    const rows: FlattenedCategoryRow<T>[] = []

    tree.forEach((node, index) => {
        rows.push({
            category: node.category,
            depth: 0,
            hasChildren: node.children.length > 0,
            canIndent: index > 0 && node.children.length === 0,
            canOutdent: false,
        })
        for (const child of node.children) {
            rows.push({
                category: child,
                depth: 1,
                hasChildren: false,
                canIndent: false,
                canOutdent: true,
            })
        }
    })

    return rows
}

function serializeTree<T extends CategoryOrderable>(nodes: CategoryTreeNode<T>[]): CategoryReorderItem[] {
    const result: CategoryReorderItem[] = []
    let order = 0
    for (const node of nodes) {
        result.push({ id: node.category.id, parentId: null, sortOrder: order++ })
        for (const child of node.children) {
            result.push({ id: child.id, parentId: node.category.id, sortOrder: order++ })
        }
    }
    return result
}

/**
 * Indents a childless top-level category to become the last subcategory of the
 * immediately preceding top-level category.
 */
export function computeIndentReorder<T extends CategoryOrderable>(
    items: readonly T[],
    categoryId: string,
): CategoryReorderItem[] | null {
    const nodes = buildCategoryTree(items)
    const idx = nodes.findIndex((node) => node.category.id === categoryId)
    if (idx <= 0) return null

    const targetNode = nodes[idx]!
    if (targetNode.children.length > 0) return null

    const prevNode = nodes[idx - 1]!
    nodes.splice(idx, 1)
    prevNode.children.push(targetNode.category)

    return serializeTree(nodes)
}

/**
 * Outdents a subcategory to become a top-level category placed immediately after its former parent.
 */
export function computeOutdentReorder<T extends CategoryOrderable>(
    items: readonly T[],
    categoryId: string,
): CategoryReorderItem[] | null {
    const nodes = buildCategoryTree(items)
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]!
        const childIdx = node.children.findIndex((child) => child.id === categoryId)
        if (childIdx !== -1) {
            const [child] = node.children.splice(childIdx, 1)
            nodes.splice(i + 1, 0, { category: child!, children: [] })
            return serializeTree(nodes)
        }
    }
    return null
}

/**
 * Computes the next order and parent hierarchy when dragging `draggedId` before or after `targetId`.
 * - Top-level categories that have subcategories move together with their subcategories.
 * - Single items (subcategories or childless top-level categories) can reorder within a parent,
 *   move into another parent's subcategories, or move to the top level.
 */
export function computeDragReorder<T extends CategoryOrderable>(
    items: readonly T[],
    draggedId: string,
    targetId: string,
    position: 'before' | 'after',
): CategoryReorderItem[] | null {
    if (draggedId === targetId) return null

    const nodes = buildCategoryTree(items)
    const draggedTopIdx = nodes.findIndex((node) => node.category.id === draggedId)

    // Case A: Dragging a top-level category that has children (moves as a block)
    if (draggedTopIdx !== -1 && nodes[draggedTopIdx]!.children.length > 0) {
        const draggedNode = nodes[draggedTopIdx]!
        if (draggedNode.children.some((child) => child.id === targetId)) {
            return null
        }

        nodes.splice(draggedTopIdx, 1)

        const targetTopIdx = nodes.findIndex(
            (node) => node.category.id === targetId || node.children.some((child) => child.id === targetId),
        )
        if (targetTopIdx === -1) return null

        const insertIdx = position === 'before' ? targetTopIdx : targetTopIdx + 1
        nodes.splice(insertIdx, 0, draggedNode)
        return serializeTree(nodes)
    }

    // Case B: Dragging a single item (childless top-level or subcategory)
    let draggedItem: T | null = null
    if (draggedTopIdx !== -1) {
        draggedItem = nodes.splice(draggedTopIdx, 1)[0]!.category
    } else {
        for (const node of nodes) {
            const childIdx = node.children.findIndex((child) => child.id === draggedId)
            if (childIdx !== -1) {
                draggedItem = node.children.splice(childIdx, 1)[0]!
                break
            }
        }
    }
    if (!draggedItem) return null

    // Find target in remaining tree
    const targetTopIdx = nodes.findIndex((node) => node.category.id === targetId)
    if (targetTopIdx !== -1) {
        const targetNode = nodes[targetTopIdx]!
        if (position === 'before') {
            nodes.splice(targetTopIdx, 0, { category: draggedItem, children: [] })
        } else if (targetNode.children.length > 0) {
            // Visually right after a parent with children is the first child slot
            targetNode.children.unshift(draggedItem)
        } else {
            nodes.splice(targetTopIdx + 1, 0, { category: draggedItem, children: [] })
        }
        return serializeTree(nodes)
    }

    for (const node of nodes) {
        const targetChildIdx = node.children.findIndex((child) => child.id === targetId)
        if (targetChildIdx !== -1) {
            const insertIdx = position === 'before' ? targetChildIdx : targetChildIdx + 1
            node.children.splice(insertIdx, 0, draggedItem)
            return serializeTree(nodes)
        }
    }

    return null
}
