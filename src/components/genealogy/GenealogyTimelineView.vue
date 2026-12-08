<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Maximize2, Search, ZoomIn, ZoomOut } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import {
    computeGenerations,
    estimatePersonSpan,
    getAncestors,
    getDescendants,
    isAliveInYear,
} from '@/services/genealogyGraph'
import type { EstimatedSpan, GenealogyPerson } from '@/types/genealogy'

const emit = defineEmits<{
    selectPerson: [id: string]
}>()

const {
    people,
    unions,
    parentChild,
    stories,
    graphIndex,
    selectedPersonId,
    focusPersonId,
} = useGenealogy()

const CURRENT_YEAR = new Date().getUTCFullYear()
const PX_PER_YEAR = 11
const ROW_HEIGHT = 34
const BAR_HEIGHT = 22
const TOP_PADDING = 44
const LEFT_PADDING = 28

const search = ref('')
const branchFilter = ref<'all' | 'ancestors' | 'descendants' | 'lineage' | 'living'>('all')
const showAllEdges = ref(false)
const curtainYear = ref(1995)

// Pan & zoom state
const containerRef = ref<HTMLDivElement | null>(null)
const scale = ref(1)
const translateX = ref(0)
const translateY = ref(0)
const dragging = ref(false)
const dragStart = ref({ x: 0, y: 0, tx: 0, ty: 0 })

interface TimelineRow {
    person: GenealogyPerson
    span: EstimatedSpan
    generation: number
    startYear: number
    endYear: number
    rowIndex: number
    y: number
    storyCount: number
}

const spanByPerson = computed(() => {
    const map = new Map<string, EstimatedSpan>()
    for (const p of people.value) {
        map.set(p.id, estimatePersonSpan(graphIndex.value, p.id, CURRENT_YEAR))
    }
    return map
})

const generations = computed(() =>
    computeGenerations(graphIndex.value, focusPersonId.value ?? undefined),
)

const storyCountByPerson = computed(() => {
    const map = new Map<string, number>()
    for (const story of stories.value) {
        for (const pid of story.personIds) {
            map.set(pid, (map.get(pid) ?? 0) + 1)
        }
    }
    return map
})

const focusAncestors = computed(() =>
    focusPersonId.value ? getAncestors(graphIndex.value, focusPersonId.value) : new Set<string>(),
)

const focusDescendants = computed(() =>
    focusPersonId.value ? getDescendants(graphIndex.value, focusPersonId.value) : new Set<string>(),
)

const selectedAncestors = computed(() =>
    selectedPersonId.value
        ? getAncestors(graphIndex.value, selectedPersonId.value)
        : new Set<string>(),
)

const selectedDescendants = computed(() =>
    selectedPersonId.value
        ? getDescendants(graphIndex.value, selectedPersonId.value)
        : new Set<string>(),
)

const minYear = computed(() => {
    let min = CURRENT_YEAR - 60
    for (const span of spanByPerson.value.values()) {
        if (span.startYear !== null && span.startYear < min) {
            min = span.startYear
        }
    }
    return Math.floor((min - 5) / 10) * 10
})

const maxYear = computed(() => CURRENT_YEAR + 2)

const yearPresets = computed(() => {
    const candidates = [1880, 1900, 1930, 1965, 1995, 2010, CURRENT_YEAR]
    return candidates.filter((y) => y >= minYear.value && y <= CURRENT_YEAR)
})

const visibleRows = computed<TimelineRow[]>(() => {
    const q = search.value.trim().toLowerCase()
    const list = people.value.filter((p) => {
        const span = spanByPerson.value.get(p.id)
        if (!span || span.startYear === null) return false

        if (branchFilter.value === 'ancestors') {
            if (p.id !== focusPersonId.value && !focusAncestors.value.has(p.id)) return false
        } else if (branchFilter.value === 'descendants') {
            if (p.id !== focusPersonId.value && !focusDescendants.value.has(p.id)) return false
        } else if (branchFilter.value === 'lineage') {
            if (
                p.id !== focusPersonId.value &&
                !focusAncestors.value.has(p.id) &&
                !focusDescendants.value.has(p.id)
            ) {
                return false
            }
        } else if (branchFilter.value === 'living') {
            if (!isAliveInYear(p, span, curtainYear.value)) return false
        }

        if (!q) return true
        return [p.displayName, p.surname, p.maidenName, p.primaryLocation, p.notes]
            .filter(Boolean)
            .some((val) => val!.toLowerCase().includes(q))
    })

    const sorted = list.slice().sort((a, b) => {
        const ga = generations.value.get(a.id) ?? 0
        const gb = generations.value.get(b.id) ?? 0
        if (ga !== gb) return ga - gb
        const sa = spanByPerson.value.get(a.id)?.startYear ?? 9999
        const sb = spanByPerson.value.get(b.id)?.startYear ?? 9999
        if (sa !== sb) return sa - sb
        return a.displayName.localeCompare(b.displayName)
    })

    return sorted.map((person, index) => {
        const span = spanByPerson.value.get(person.id)!
        const startYear = span.startYear ?? minYear.value
        const endYear = Math.max(startYear + 1, span.endYear ?? CURRENT_YEAR)
        return {
            person,
            span,
            generation: generations.value.get(person.id) ?? 0,
            startYear,
            endYear,
            rowIndex: index,
            y: TOP_PADDING + index * ROW_HEIGHT,
            storyCount: storyCountByPerson.value.get(person.id) ?? 0,
        }
    })
})

const rowById = computed(() => {
    const map = new Map<string, TimelineRow>()
    for (const row of visibleRows.value) {
        map.set(row.person.id, row)
    }
    return map
})

const aliveCountInCurtainYear = computed(() => {
    let count = 0
    for (const p of people.value) {
        const span = spanByPerson.value.get(p.id)
        if (span && isAliveInYear(p, span, curtainYear.value)) {
            count += 1
        }
    }
    return count
})

const contentWidth = computed(
    () => LEFT_PADDING * 2 + (maxYear.value - minYear.value) * PX_PER_YEAR + 180,
)
const contentHeight = computed(
    () => TOP_PADDING + Math.max(1, visibleRows.value.length) * ROW_HEIGHT + 40,
)

const decadeTicks = computed(() => {
    const ticks: number[] = []
    const first = Math.ceil(minYear.value / 10) * 10
    for (let y = first; y <= maxYear.value; y += 10) {
        ticks.push(y)
    }
    return ticks
})

function xForYear(year: number): number {
    return LEFT_PADDING + (year - minYear.value) * PX_PER_YEAR
}

const visibleEdges = computed(() => {
    const highlightSet = selectedPersonId.value
        ? new Set([
              selectedPersonId.value,
              ...selectedAncestors.value,
              ...selectedDescendants.value,
          ])
        : null

    if (!showAllEdges.value && !highlightSet) return []

    const edges: Array<{ id: string; path: string; highlighted: boolean }> = []
    for (const pc of parentChild.value) {
        const parentRow = rowById.value.get(pc.parentId)
        const childRow = rowById.value.get(pc.childId)
        if (!parentRow || !childRow) continue

        const isHighlighted = Boolean(
            highlightSet && highlightSet.has(pc.parentId) && highlightSet.has(pc.childId),
        )
        if (!showAllEdges.value && !isHighlighted) continue

        const x1 = xForYear(Math.min(Math.max(childRow.startYear, parentRow.startYear), parentRow.endYear))
        const y1 = parentRow.y + BAR_HEIGHT / 2
        const x2 = xForYear(childRow.startYear)
        const y2 = childRow.y + BAR_HEIGHT / 2
        const midX = (x1 + x2) / 2
        edges.push({
            id: pc.id,
            path: `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`,
            highlighted: isHighlighted,
        })
    }
    return edges
})

const visibleMarriageMarkers = computed(() => {
    const markers: Array<{ id: string; x: number; y1: number; y2: number; year: number }> = []
    for (const u of unions.value) {
        if (!u.startYear) continue
        const rowA = rowById.value.get(u.partnerAId)
        const rowB = rowById.value.get(u.partnerBId)
        if (!rowA || !rowB) continue
        markers.push({
            id: u.id,
            x: xForYear(u.startYear),
            y1: rowA.y + BAR_HEIGHT / 2,
            y2: rowB.y + BAR_HEIGHT / 2,
            year: u.startYear,
        })
    }
    return markers
})

function barRole(personId: string): 'selected' | 'ancestor' | 'descendant' | 'focus' | 'dimmed' | 'normal' {
    if (selectedPersonId.value) {
        if (personId === selectedPersonId.value) return 'selected'
        if (selectedAncestors.value.has(personId)) return 'ancestor'
        if (selectedDescendants.value.has(personId)) return 'descendant'
        return 'dimmed'
    }
    if (personId === focusPersonId.value) return 'focus'
    return 'normal'
}

function fitAll(): void {
    const el = containerRef.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const sx = (rect.width - 24) / contentWidth.value
    const sy = (rect.height - 24) / contentHeight.value
    const nextScale = Math.max(0.35, Math.min(1.2, Math.min(sx, sy)))
    scale.value = nextScale
    translateX.value = Math.max(12, (rect.width - contentWidth.value * nextScale) / 2)
    translateY.value = 12
}

function zoomBy(factor: number): void {
    const el = containerRef.value
    const nextScale = Math.max(0.3, Math.min(2.5, scale.value * factor))
    if (!el) {
        scale.value = nextScale
        return
    }
    const rect = el.getBoundingClientRect()
    const cx = rect.width / 2
    const cy = rect.height / 2
    translateX.value = cx - ((cx - translateX.value) / scale.value) * nextScale
    translateY.value = cy - ((cy - translateY.value) / scale.value) * nextScale
    scale.value = nextScale
}

function onWheel(event: WheelEvent): void {
    event.preventDefault()
    const factor = event.deltaY < 0 ? 1.12 : 0.89
    zoomBy(factor)
}

function onPointerDown(event: PointerEvent): void {
    if ((event.target as HTMLElement | null)?.closest('[data-person-bar]')) return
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

watch(
    () => [visibleRows.value.length, branchFilter.value],
    () => {
        if (visibleRows.value.length > 0) {
            requestAnimationFrame(() => fitAll())
        }
    },
)

onMounted(() => {
    requestAnimationFrame(() => fitAll())
})
</script>

<template>
    <div class="flex flex-col gap-4">
        <!-- Controls Bar -->
        <div
            class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        >
            <div class="flex flex-1 flex-wrap items-center gap-3">
                <div class="relative min-w-52 flex-1">
                    <Search
                        class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext"
                    />
                    <BaseInput
                        v-model="search"
                        placeholder="Filter timeline by name, location, note…"
                        class="pl-9"
                    />
                </div>

                <select
                    v-model="branchFilter"
                    aria-label="Filter timeline branch"
                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                >
                    <option value="all">All People</option>
                    <option value="lineage">Focus Lineage (Ancestors &amp; Descendants)</option>
                    <option value="ancestors">Ancestors of Focus</option>
                    <option value="descendants">Descendants of Focus</option>
                    <option value="living">Living in {{ curtainYear }}</option>
                </select>

                <BaseButton
                    :variant="showAllEdges ? 'primary' : 'secondary'"
                    @click="showAllEdges = !showAllEdges"
                >
                    {{ showAllEdges ? 'Hide Links' : 'Show Links' }}
                </BaseButton>
            </div>

            <div class="flex flex-wrap items-center gap-2">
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

        <!-- Time Curtain Scrubber -->
        <div
            class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card px-5 py-4 shadow-sm md:flex-row md:items-center"
        >
            <div class="flex items-center gap-3 whitespace-nowrap">
                <span class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                    Time Curtain
                </span>
                <span
                    class="rounded-lg bg-gemini-blue/10 px-2.5 py-1 text-sm font-semibold tabular-nums text-gemini-blue"
                >
                    {{ curtainYear }}
                </span>
                <span class="text-xs text-gemini-subtext">
                    <strong class="font-semibold text-gemini-text">{{ aliveCountInCurtainYear }}</strong>
                    alive
                </span>
            </div>

            <input
                v-model.number="curtainYear"
                type="range"
                :min="minYear"
                :max="CURRENT_YEAR"
                aria-label="Time Curtain Year"
                class="flex-1 cursor-pointer accent-gemini-blue"
            />

            <div class="flex flex-wrap gap-1.5">
                <BaseButton
                    v-for="yr in yearPresets"
                    :key="yr"
                    :variant="curtainYear === yr ? 'primary' : 'secondary'"
                    class="px-2.5 py-1 text-xs"
                    @click="curtainYear = yr"
                >
                    {{ yr }}
                </BaseButton>
            </div>
        </div>

        <!-- Interactive SVG Timeline Canvas -->
        <div
            ref="containerRef"
            class="timeline-canvas relative h-[62vh] min-h-96 overflow-hidden rounded-3xl border border-gemini-border bg-gemini-card shadow-sm"
            :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
            @wheel="onWheel"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointerleave="onPointerUp"
        >
            <svg class="h-full w-full select-none">
                <g :transform="`translate(${translateX}, ${translateY}) scale(${scale})`">
                    <!-- Decade Grid Lines -->
                    <g v-for="yr in decadeTicks" :key="yr">
                        <line
                            :x1="xForYear(yr)"
                            :y1="TOP_PADDING - 16"
                            :x2="xForYear(yr)"
                            :y2="contentHeight"
                            class="timeline-grid-line"
                        />
                        <text
                            :x="xForYear(yr)"
                            :y="TOP_PADDING - 22"
                            text-anchor="middle"
                            class="timeline-year-label"
                        >
                            {{ yr }}
                        </text>
                    </g>

                    <!-- Marriage / Union Connectors -->
                    <g v-for="m in visibleMarriageMarkers" :key="m.id">
                        <line
                            :x1="m.x"
                            :y1="m.y1"
                            :x2="m.x"
                            :y2="m.y2"
                            class="timeline-union-line"
                        />
                    </g>

                    <!-- Parent-Child Curves -->
                    <g v-for="edge in visibleEdges" :key="edge.id">
                        <path
                            :d="edge.path"
                            fill="none"
                            :class="edge.highlighted ? 'timeline-edge-highlight' : 'timeline-edge'"
                        />
                    </g>

                    <!-- Time Curtain Vertical Line -->
                    <line
                        :x1="xForYear(curtainYear)"
                        :y1="TOP_PADDING - 18"
                        :x2="xForYear(curtainYear)"
                        :y2="contentHeight"
                        class="timeline-curtain-line"
                    />

                    <!-- Lifespan Bars -->
                    <g
                        v-for="row in visibleRows"
                        :key="row.person.id"
                        data-person-bar="true"
                        class="cursor-pointer"
                        @click.stop="emit('selectPerson', row.person.id)"
                    >
                        <rect
                            :x="xForYear(row.startYear)"
                            :y="row.y"
                            :width="Math.max(12, (row.endYear - row.startYear) * PX_PER_YEAR)"
                            :height="BAR_HEIGHT"
                            rx="6"
                            :class="[
                                'timeline-bar',
                                `timeline-bar--${barRole(row.person.id)}`,
                                row.span.isStartEstimated ? 'timeline-bar--estimated' : '',
                            ]"
                        />
                        <text
                            :x="xForYear(row.startYear) + 8"
                            :y="row.y + BAR_HEIGHT / 2 + 4"
                            :class="[
                                'timeline-bar-label',
                                barRole(row.person.id) === 'dimmed' ? 'timeline-bar-label--dimmed' : '',
                            ]"
                        >
                            {{ row.person.displayName }}
                            ({{ row.span.isStartEstimated ? '~' : '' }}{{ row.startYear }}–{{
                                row.person.deathYear ?? (row.person.livingStatus === 'living' ? '' : '?')
                            }}){{ row.storyCount > 0 ? ` • ${row.storyCount} story` : '' }}
                        </text>
                    </g>
                </g>
            </svg>

            <!-- Compact Legend -->
            <div
                class="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-2xl border border-gemini-border bg-gemini-card/95 px-3.5 py-2 text-xs text-gemini-subtext shadow-sm"
            >
                <span class="inline-flex items-center gap-1.5">
                    <span class="h-2.5 w-2.5 rounded-xs bg-gemini-blue" />
                    Selected / Focus
                </span>
                <span class="inline-flex items-center gap-1.5">
                    <span class="h-2.5 w-2.5 rounded-xs bg-gemini-sparkle" />
                    Direct Ancestor
                </span>
                <span class="inline-flex items-center gap-1.5">
                    <span class="h-2.5 w-2.5 rounded-xs bg-gemini-purple" />
                    Direct Descendant
                </span>
                <span class="inline-flex items-center gap-1.5">
                    <span class="h-2.5 w-2.5 rounded-xs border border-dashed border-gemini-subtext" />
                    Estimated Birth
                </span>
            </div>
        </div>
    </div>
</template>

<style scoped>
.timeline-grid-line {
    stroke: var(--color-gemini-border);
    stroke-width: 1;
}

.timeline-year-label {
    fill: var(--color-gemini-subtext);
    font-size: 11px;
    font-weight: 500;
}

.timeline-curtain-line {
    stroke: var(--color-gemini-blue);
    stroke-width: 2;
    stroke-dasharray: 5 4;
    opacity: 0.85;
}

.timeline-union-line {
    stroke: var(--color-gemini-purple);
    stroke-width: 1.5;
    stroke-dasharray: 3 3;
    opacity: 0.45;
}

.timeline-edge {
    stroke: var(--color-gemini-border);
    stroke-width: 1.25;
    opacity: 0.7;
}

.timeline-edge-highlight {
    stroke: var(--color-gemini-blue);
    stroke-width: 2;
    opacity: 0.85;
}

.timeline-bar {
    fill: var(--color-gemini-surface);
    stroke: var(--color-gemini-border);
    stroke-width: 1.25;
    transition: opacity 0.15s ease;
}

.timeline-bar--focus,
.timeline-bar--selected {
    fill: var(--color-gemini-blue);
    stroke: var(--color-gemini-blue);
}

.timeline-bar--ancestor {
    fill: var(--color-gemini-sparkle);
    stroke: var(--color-gemini-sparkle);
    opacity: 0.85;
}

.timeline-bar--descendant {
    fill: var(--color-gemini-purple);
    stroke: var(--color-gemini-purple);
    opacity: 0.85;
}

.timeline-bar--dimmed {
    opacity: 0.3;
}

.timeline-bar--estimated {
    stroke-dasharray: 4 3;
}

.timeline-bar-label {
    fill: var(--color-gemini-text);
    font-size: 11px;
    font-weight: 500;
    pointer-events: none;
}

.timeline-bar--selected + .timeline-bar-label,
.timeline-bar--focus + .timeline-bar-label,
.timeline-bar--ancestor + .timeline-bar-label,
.timeline-bar--descendant + .timeline-bar-label {
    fill: #ffffff;
}

.timeline-bar-label--dimmed {
    opacity: 0.45;
}
</style>
