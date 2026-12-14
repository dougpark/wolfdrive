<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Maximize2, Minimize2, PlusSquare, ZoomIn, ZoomOut } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import { getDerivedRelatives } from '@/services/genealogyGraph'
import type { GenealogyPerson, GenealogyUnion } from '@/types/genealogy'

const emit = defineEmits<{
    selectPerson: [id: string]
    setFocus: [id: string]
}>()

const { people, graphIndex, selectedPersonId, focusPersonId } = useGenealogy()

type TreeMode = 'hourglass' | 'ancestors' | 'descendants'

const CARD_W = 168
const CARD_H = 58
const PARTNER_GAP = 16
const SIBLING_GAP = 28
const LEVEL_GAP = 112

const mode = ref<TreeMode>('hourglass')
const maxDepth = ref<number>(4)
const collapsedUp = ref<Set<string>>(new Set())
const collapsedDown = ref<Set<string>>(new Set())

// Pan & zoom state
const containerRef = ref<HTMLDivElement | null>(null)
const scale = ref(1)
const translateX = ref(0)
const translateY = ref(0)
const dragging = ref(false)
const dragStart = ref({ x: 0, y: 0, tx: 0, ty: 0 })

interface PositionedPerson {
    id: string
    person: GenealogyPerson
    x: number // center x
    y: number // center y
    isFocus: boolean
    isPartner: boolean
    hasHiddenUp: boolean
    hasVisibleUp: boolean
    hasHiddenDown: boolean
    hasVisibleDown: boolean
}

interface PositionedEdge {
    id: string
    path: string
    kind: 'parent-child' | 'union-active' | 'union-dashed'
}

interface DescendantUnit {
    person: GenealogyPerson
    partners: Array<{ partner: GenealogyPerson; union: GenealogyUnion }>
    children: DescendantUnit[]
    unitWidth: number
    subtreeWidth: number
    hasMoreChildren: boolean
    collapsed: boolean
}

interface AncestorUnit {
    person: GenealogyPerson
    parents: AncestorUnit[]
    subtreeWidth: number
    hasMoreParents: boolean
    collapsed: boolean
}

const rootPerson = computed<GenealogyPerson | null>(() => {
    if (focusPersonId.value) {
        return graphIndex.value.personById.get(focusPersonId.value) ?? people.value[0] ?? null
    }
    return people.value[0] ?? null
})

function buildDescendantTree(
    personId: string,
    depth: number,
    visited: Set<string>,
): DescendantUnit | null {
    const person = graphIndex.value.personById.get(personId)
    if (!person || visited.has(personId)) return null
    visited.add(personId)

    const relatives = getDerivedRelatives(graphIndex.value, personId)
    const partners = relatives.unions
        .filter((u): u is { union: GenealogyUnion; partner: GenealogyPerson } => u.partner !== null)
        .map((u) => ({ partner: u.partner, union: u.union }))

    const unitWidth =
        CARD_W + partners.length * (CARD_W + PARTNER_GAP)

    const allChildren = relatives.children.map((c) => c.person)
    const isCollapsed = collapsedDown.value.has(personId)
    const canExpand = depth < maxDepth.value && !isCollapsed

    const childUnits: DescendantUnit[] = []
    if (canExpand) {
        for (const child of allChildren) {
            const sub = buildDescendantTree(child.id, depth + 1, visited)
            if (sub) childUnits.push(sub)
        }
    }

    const childrenTotalWidth =
        childUnits.length > 0
            ? childUnits.reduce((sum, c) => sum + c.subtreeWidth, 0) +
              (childUnits.length - 1) * SIBLING_GAP
            : 0

    return {
        person,
        partners,
        children: childUnits,
        unitWidth,
        subtreeWidth: Math.max(unitWidth, childrenTotalWidth),
        hasMoreChildren: allChildren.length > 0 && childUnits.length === 0,
        collapsed: isCollapsed,
    }
}

function buildAncestorTree(
    personId: string,
    depth: number,
    visited: Set<string>,
): AncestorUnit | null {
    const person = graphIndex.value.personById.get(personId)
    if (!person || visited.has(personId)) return null
    visited.add(personId)

    const relatives = getDerivedRelatives(graphIndex.value, personId)
    const allParents = relatives.parents.map((p) => p.person)
    const isCollapsed = collapsedUp.value.has(personId)
    const canExpand = depth < maxDepth.value && !isCollapsed

    const parentUnits: AncestorUnit[] = []
    if (canExpand) {
        for (const parent of allParents) {
            const sub = buildAncestorTree(parent.id, depth + 1, visited)
            if (sub) parentUnits.push(sub)
        }
    }

    const parentsTotalWidth =
        parentUnits.length > 0
            ? parentUnits.reduce((sum, p) => sum + p.subtreeWidth, 0) +
              (parentUnits.length - 1) * SIBLING_GAP
            : 0

    return {
        person,
        parents: parentUnits,
        subtreeWidth: Math.max(CARD_W, parentsTotalWidth),
        hasMoreParents: allParents.length > 0 && parentUnits.length === 0,
        collapsed: isCollapsed,
    }
}

const layout = computed(() => {
    const nodes: PositionedPerson[] = []
    const edges: PositionedEdge[] = []
    const root = rootPerson.value
    if (!root) {
        return { nodes, edges, minX: 0, maxX: 600, minY: 0, maxY: 400 }
    }

    const showUp = mode.value === 'hourglass' || mode.value === 'ancestors'
    const showDown = mode.value === 'hourglass' || mode.value === 'descendants'

    const descTree = showDown
        ? buildDescendantTree(root.id, 0, new Set<string>())
        : buildDescendantTree(root.id, maxDepth.value, new Set<string>()) // root + partners only

    const ancTree = showUp ? buildAncestorTree(root.id, 0, new Set<string>()) : null

    const placedIds = new Set<string>()

    function placeDescendant(unit: DescendantUnit, centerX: number, y: number, isRoot: boolean): void {
        const startLeft = centerX - unit.unitWidth / 2
        const primaryX = startLeft + CARD_W / 2

        const relatives = getDerivedRelatives(graphIndex.value, unit.person.id)
        const hasParents = relatives.parents.length > 0

        if (!placedIds.has(unit.person.id)) {
            placedIds.add(unit.person.id)
            nodes.push({
                id: unit.person.id,
                person: unit.person,
                x: primaryX,
                y,
                isFocus: isRoot,
                isPartner: false,
                hasHiddenUp: isRoot && showUp && Boolean(ancTree?.hasMoreParents),
                hasVisibleUp: isRoot && showUp && Boolean(ancTree && ancTree.parents.length > 0),
                hasHiddenDown: showDown && unit.hasMoreChildren,
                hasVisibleDown: showDown && unit.children.length > 0,
            })
        }

        // Place partners to the right of the primary person
        let partnerAnchorX = primaryX
        unit.partners.forEach(({ partner, union }, idx) => {
            const px = primaryX + (idx + 1) * (CARD_W + PARTNER_GAP)
            if (idx === 0) {
                partnerAnchorX = (primaryX + px) / 2
            }
            if (!placedIds.has(partner.id)) {
                placedIds.add(partner.id)
                nodes.push({
                    id: partner.id,
                    person: partner,
                    x: px,
                    y,
                    isFocus: false,
                    isPartner: true,
                    hasHiddenUp: false,
                    hasVisibleUp: false,
                    hasHiddenDown: false,
                    hasVisibleDown: false,
                })
            }

            const prevX = primaryX + idx * (CARD_W + PARTNER_GAP)
            edges.push({
                id: `union-${union.id}`,
                path: `M ${prevX + CARD_W / 2} ${y} L ${px - CARD_W / 2} ${y}`,
                kind:
                    union.unionType === 'coparent' || union.status === 'divorced'
                        ? 'union-dashed'
                        : 'union-active',
            })
        })

        // Place children below
        if (unit.children.length > 0) {
            const childrenTotalWidth =
                unit.children.reduce((sum, c) => sum + c.subtreeWidth, 0) +
                (unit.children.length - 1) * SIBLING_GAP
            let cursorX = centerX - childrenTotalWidth / 2
            const childY = y + LEVEL_GAP
            const midY = y + LEVEL_GAP / 2
            const dropX = unit.partners.length === 1 ? partnerAnchorX : primaryX

            for (const child of unit.children) {
                const childCenterX = cursorX + child.subtreeWidth / 2
                const childPrimaryX = childCenterX - child.unitWidth / 2 + CARD_W / 2
                edges.push({
                    id: `pc-down-${unit.person.id}-${child.person.id}`,
                    path: `M ${dropX} ${y + CARD_H / 2} L ${dropX} ${midY} L ${childPrimaryX} ${midY} L ${childPrimaryX} ${childY - CARD_H / 2}`,
                    kind: 'parent-child',
                })
                placeDescendant(child, childCenterX, childY, false)
                cursorX += child.subtreeWidth + SIBLING_GAP
            }
        }

        // If root has ancestors to place above, anchor them directly above primaryX
        if (isRoot && ancTree && ancTree.parents.length > 0) {
            placeAncestors(ancTree, primaryX, y)
        } else if (isRoot && !showUp && hasParents) {
            // No ancestor nodes rendered in descendants-only mode
        }
    }

    function placeAncestors(unit: AncestorUnit, childX: number, childY: number): void {
        if (unit.parents.length === 0) return

        const parentsTotalWidth =
            unit.parents.reduce((sum, p) => sum + p.subtreeWidth, 0) +
            (unit.parents.length - 1) * SIBLING_GAP
        let cursorX = childX - parentsTotalWidth / 2
        const parentY = childY - LEVEL_GAP
        const midY = childY - LEVEL_GAP / 2

        for (const parent of unit.parents) {
            const parentCenterX = cursorX + parent.subtreeWidth / 2
            if (!placedIds.has(parent.person.id)) {
                placedIds.add(parent.person.id)
                nodes.push({
                    id: parent.person.id,
                    person: parent.person,
                    x: parentCenterX,
                    y: parentY,
                    isFocus: false,
                    isPartner: false,
                    hasHiddenUp: parent.hasMoreParents,
                    hasVisibleUp: parent.parents.length > 0,
                    hasHiddenDown: false,
                    hasVisibleDown: false,
                })
            }

            edges.push({
                id: `pc-up-${parent.person.id}-${unit.person.id}`,
                path: `M ${childX} ${childY - CARD_H / 2} L ${childX} ${midY} L ${parentCenterX} ${midY} L ${parentCenterX} ${parentY + CARD_H / 2}`,
                kind: 'parent-child',
            })

            placeAncestors(parent, parentCenterX, parentY)
            cursorX += parent.subtreeWidth + SIBLING_GAP
        }
    }

    if (descTree) {
        placeDescendant(descTree, 0, 0, true)
    }

    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    for (const node of nodes) {
        minX = Math.min(minX, node.x - CARD_W / 2 - 40)
        maxX = Math.max(maxX, node.x + CARD_W / 2 + 40)
        minY = Math.min(minY, node.y - CARD_H / 2 - 40)
        maxY = Math.max(maxY, node.y + CARD_H / 2 + 40)
    }

    if (!Number.isFinite(minX)) {
        minX = -200
        maxX = 200
        minY = -120
        maxY = 120
    }

    return { nodes, edges, minX, maxX, minY, maxY }
})

function toggleUp(personId: string): void {
    const next = new Set(collapsedUp.value)
    if (next.has(personId)) next.delete(personId)
    else next.add(personId)
    collapsedUp.value = next
}

function toggleDown(personId: string): void {
    const next = new Set(collapsedDown.value)
    if (next.has(personId)) next.delete(personId)
    else next.add(personId)
    collapsedDown.value = next
}

function expandAll(): void {
    collapsedUp.value = new Set()
    collapsedDown.value = new Set()
    maxDepth.value = 8
}

function collapseToTwoGenerations(): void {
    collapsedUp.value = new Set()
    collapsedDown.value = new Set()
    maxDepth.value = 2
}

function fitAll(): void {
    const el = containerRef.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const width = Math.max(1, layout.value.maxX - layout.value.minX)
    const height = Math.max(1, layout.value.maxY - layout.value.minY)
    const sx = (rect.width - 32) / width
    const sy = (rect.height - 32) / height
    const nextScale = Math.max(0.3, Math.min(1.15, Math.min(sx, sy)))

    scale.value = nextScale
    const cx = (layout.value.minX + layout.value.maxX) / 2
    const cy = (layout.value.minY + layout.value.maxY) / 2
    translateX.value = rect.width / 2 - cx * nextScale
    translateY.value = rect.height / 2 - cy * nextScale
}

function zoomBy(factor: number, origin?: { x: number; y: number }): void {
    const el = containerRef.value
    const nextScale = Math.max(0.25, Math.min(2.2, scale.value * factor))
    if (!el) {
        scale.value = nextScale
        return
    }
    const rect = el.getBoundingClientRect()
    const cx = origin ? origin.x - rect.left : rect.width / 2
    const cy = origin ? origin.y - rect.top : rect.height / 2
    translateX.value = cx - ((cx - translateX.value) / scale.value) * nextScale
    translateY.value = cy - ((cy - translateY.value) / scale.value) * nextScale
    scale.value = nextScale
}

function onWheel(event: WheelEvent): void {
    event.preventDefault()
    if (event.deltaY === 0) return

    let delta = event.deltaY
    if (event.deltaMode === 1) delta *= 16
    else if (event.deltaMode === 2) delta *= 240

    const clamped = Math.max(-80, Math.min(80, delta))
    const sensitivity = event.ctrlKey ? 0.004 : 0.0012
    const factor = Math.exp(-clamped * sensitivity)
    zoomBy(factor, { x: event.clientX, y: event.clientY })
}

function onPointerDown(event: PointerEvent): void {
    if ((event.target as HTMLElement | null)?.closest('[data-tree-node]')) return
    dragging.value = true
    dragStart.value = {
        x: event.clientX,
        y: event.clientY,
        tx: translateX.value,
        ty: translateY.value,
    }
}

function onPointerMove(event: PointerEvent): void {
    if (!dragging.value) return
    translateX.value = dragStart.value.tx + (event.clientX - dragStart.value.x)
    translateY.value = dragStart.value.ty + (event.clientY - dragStart.value.y)
}

function onPointerUp(): void {
    dragging.value = false
}

function truncate(text: string, max = 21): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function yearsLabel(person: GenealogyPerson): string {
    const b = person.birthYear ?? '?'
    if (person.deathYear) return `${b} – ${person.deathYear}`
    if (person.livingStatus === 'living') return `b. ${b}`
    return person.birthYear ? `b. ${b}` : 'Dates unknown'
}

watch(
    () => [focusPersonId.value, mode.value, maxDepth.value, people.value.length],
    () => {
        requestAnimationFrame(() => fitAll())
    },
)

onMounted(() => {
    requestAnimationFrame(() => fitAll())
})
</script>

<template>
    <div class="flex flex-col gap-4">
        <!-- Tree Controls -->
        <div
            class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        >
            <div class="flex flex-wrap items-center gap-2">
                <BaseButton
                    :variant="mode === 'hourglass' ? 'primary' : 'secondary'"
                    @click="mode = 'hourglass'"
                >
                    Hourglass
                </BaseButton>
                <BaseButton
                    :variant="mode === 'ancestors' ? 'primary' : 'secondary'"
                    @click="mode = 'ancestors'"
                >
                    Ancestors
                </BaseButton>
                <BaseButton
                    :variant="mode === 'descendants' ? 'primary' : 'secondary'"
                    @click="mode = 'descendants'"
                >
                    Descendants
                </BaseButton>

                <label class="ml-2 flex items-center gap-2 text-xs font-medium text-gemini-subtext">
                    Depth
                    <select
                        v-model.number="maxDepth"
                        class="rounded-xl border border-gemini-border bg-gemini-card px-2.5 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                    >
                        <option :value="2">2 Generations</option>
                        <option :value="3">3 Generations</option>
                        <option :value="4">4 Generations</option>
                        <option :value="8">All</option>
                    </select>
                </label>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <BaseButton variant="secondary" @click="expandAll">
                    <PlusSquare class="h-4 w-4" />
                    Expand All
                </BaseButton>
                <BaseButton variant="secondary" @click="collapseToTwoGenerations">
                    <Minimize2 class="h-4 w-4" />
                    Compact
                </BaseButton>
                <BaseButton variant="secondary" aria-label="Zoom out" @click="zoomBy(0.85)">
                    <ZoomOut class="h-4 w-4" />
                </BaseButton>
                <BaseButton variant="secondary" aria-label="Zoom in" @click="zoomBy(1.18)">
                    <ZoomIn class="h-4 w-4" />
                </BaseButton>
                <BaseButton variant="secondary" @click="fitAll">
                    <Maximize2 class="h-4 w-4" />
                    Fit All
                </BaseButton>
            </div>
        </div>

        <!-- Interactive SVG Tree Canvas -->
        <div
            ref="containerRef"
            class="relative h-[64vh] min-h-96 overflow-hidden rounded-3xl border border-gemini-border bg-gemini-card shadow-sm"
            :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
            @wheel="onWheel"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointerleave="onPointerUp"
        >
            <svg class="h-full w-full select-none">
                <g :transform="`translate(${translateX}, ${translateY}) scale(${scale})`">
                    <!-- Edges -->
                    <path
                        v-for="edge in layout.edges"
                        :key="edge.id"
                        :d="edge.path"
                        fill="none"
                        :class="`tree-edge tree-edge--${edge.kind}`"
                    />

                    <!-- Person Nodes -->
                    <g
                        v-for="node in layout.nodes"
                        :key="node.id"
                        data-tree-node="true"
                        class="cursor-pointer"
                        @click.stop="emit('selectPerson', node.id)"
                        @dblclick.stop="emit('setFocus', node.id)"
                    >
                        <rect
                            :x="node.x - CARD_W / 2"
                            :y="node.y - CARD_H / 2"
                            :width="CARD_W"
                            :height="CARD_H"
                            rx="12"
                            :class="[
                                'tree-card',
                                selectedPersonId === node.id ? 'tree-card--selected' : '',
                                node.isFocus ? 'tree-card--focus' : '',
                                node.isPartner ? 'tree-card--partner' : '',
                            ]"
                        />

                        <text
                            :x="node.x"
                            :y="node.y - 5"
                            text-anchor="middle"
                            :class="[
                                'tree-card-name',
                                node.isFocus ? 'tree-card-text--on-accent' : '',
                            ]"
                        >
                            {{ truncate(node.person.displayName) }}
                        </text>

                        <text
                            :x="node.x"
                            :y="node.y + 14"
                            text-anchor="middle"
                            :class="[
                                'tree-card-sub',
                                node.isFocus ? 'tree-card-text--on-accent' : '',
                            ]"
                        >
                            {{ yearsLabel(node.person) }}
                        </text>

                        <!-- Expand / Collapse Ancestors Toggle (Top Edge) -->
                        <g
                            v-if="node.hasVisibleUp || node.hasHiddenUp"
                            class="cursor-pointer"
                            @click.stop="toggleUp(node.id)"
                        >
                            <circle
                                :cx="node.x"
                                :cy="node.y - CARD_H / 2"
                                r="9"
                                class="tree-toggle-circle"
                            />
                            <text
                                :x="node.x"
                                :y="node.y - CARD_H / 2 + 3.5"
                                text-anchor="middle"
                                class="tree-toggle-symbol"
                            >
                                {{ node.hasVisibleUp ? '−' : '+' }}
                            </text>
                        </g>

                        <!-- Expand / Collapse Descendants Toggle (Bottom Edge) -->
                        <g
                            v-if="node.hasVisibleDown || node.hasHiddenDown"
                            class="cursor-pointer"
                            @click.stop="toggleDown(node.id)"
                        >
                            <circle
                                :cx="node.x"
                                :cy="node.y + CARD_H / 2"
                                r="9"
                                class="tree-toggle-circle"
                            />
                            <text
                                :x="node.x"
                                :y="node.y + CARD_H / 2 + 3.5"
                                text-anchor="middle"
                                class="tree-toggle-symbol"
                            >
                                {{ node.hasVisibleDown ? '−' : '+' }}
                            </text>
                        </g>
                    </g>
                </g>
            </svg>

            <!-- Hint Pill -->
            <div
                class="pointer-events-none absolute bottom-3 left-3 rounded-2xl border border-gemini-border bg-gemini-card/95 px-3.5 py-2 text-xs text-gemini-subtext shadow-sm"
            >
                Click a person to inspect • Double-click to re-center tree • Click + / − to expand or collapse branches
            </div>
        </div>
    </div>
</template>

<style scoped>
.tree-edge--parent-child {
    stroke: var(--color-gemini-border);
    stroke-width: 1.75;
}

.tree-edge--union-active {
    stroke: var(--color-gemini-blue);
    stroke-width: 2;
}

.tree-edge--union-dashed {
    stroke: var(--color-gemini-purple);
    stroke-width: 1.75;
    stroke-dasharray: 4 3;
}

.tree-card {
    fill: var(--color-gemini-surface);
    stroke: var(--color-gemini-border);
    stroke-width: 1.5;
    transition: stroke 0.15s ease;
}

.tree-card--partner {
    stroke: var(--color-gemini-purple);
}

.tree-card--focus {
    fill: var(--color-gemini-blue);
    stroke: var(--color-gemini-blue);
}

.tree-card--selected {
    stroke: var(--color-gemini-sparkle);
    stroke-width: 2.5;
}

.tree-card-name {
    fill: var(--color-gemini-text);
    font-size: 12px;
    font-weight: 600;
    pointer-events: none;
}

.tree-card-sub {
    fill: var(--color-gemini-subtext);
    font-size: 10.5px;
    pointer-events: none;
}

.tree-card-text--on-accent {
    fill: #ffffff;
}

.tree-toggle-circle {
    fill: var(--color-gemini-card);
    stroke: var(--color-gemini-blue);
    stroke-width: 1.5;
}

.tree-toggle-symbol {
    fill: var(--color-gemini-blue);
    font-size: 12px;
    font-weight: 700;
    pointer-events: none;
}
</style>
