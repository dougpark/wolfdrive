<script setup lang="ts">
import { computed } from 'vue'
import {
    BookOpen,
    Calendar,
    Crosshair,
    Heart,
    MapPin,
    Pencil,
    Users,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import {
    describeRelationship,
    estimatePersonSpan,
    getDerivedRelatives,
} from '@/services/genealogyGraph'

const props = defineProps<{
    personId: string
}>()

const emit = defineEmits<{
    close: []
    selectPerson: [id: string]
    editPerson: [id: string]
    setFocus: [id: string]
    openStory: [storyId: string]
}>()

const { graphIndex, focusPersonId, events, stories } = useGenealogy()

const person = computed(() => graphIndex.value.personById.get(props.personId) ?? null)

const relatives = computed(() => getDerivedRelatives(graphIndex.value, props.personId))

const span = computed(() => estimatePersonSpan(graphIndex.value, props.personId))

const relationshipToFocus = computed(() => {
    if (!focusPersonId.value) return null
    return describeRelationship(graphIndex.value, focusPersonId.value, props.personId)
})

const focusPersonName = computed(() => {
    if (!focusPersonId.value) return null
    return graphIndex.value.personById.get(focusPersonId.value)?.displayName ?? null
})

const personEvents = computed(() => {
    const unionIds = new Set(relatives.value.unions.map((u) => u.union.id))
    return events.value.filter(
        (e) => e.personId === props.personId || (e.unionId !== null && unionIds.has(e.unionId)),
    )
})

const linkedStories = computed(() =>
    stories.value.filter((s) => s.personIds.includes(props.personId)),
)

const lifespanText = computed(() => {
    if (!person.value) return 'Unknown'
    const birth = person.value.birthDate
        ? person.value.birthDate
        : span.value.startYear
            ? `~${span.value.startYear} (est.)`
            : 'Unknown'
    if (person.value.deathDate) {
        return `${birth} – ${person.value.deathDate}`
    }
    if (person.value.livingStatus === 'living') {
        return `${birth} – Living`
    }
    if (person.value.livingStatus === 'deceased') {
        return `${birth} – Deceased`
    }
    return birth
})

function formatUnionMeta(union: {
    unionType: string
    status: string
    startDate: string | null
    endDate: string | null
}): string {
    const parts: string[] = []
    if (union.unionType === 'coparent') parts.push('Co-parents')
    else if (union.unionType === 'partnership') parts.push('Partner')
    else if (union.unionType === 'marriage') parts.push('Married')
    else parts.push('Union')

    if (union.startDate) parts.push(union.startDate)
    if (union.status === 'divorced') {
        parts.push(union.endDate ? `Divorced ${union.endDate}` : 'Divorced')
    }
    return parts.join(' • ')
}
</script>

<template>
    <aside
        v-if="person"
        class="flex h-full w-full flex-col gap-5 overflow-y-auto rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm"
    >
        <!-- Header -->
        <div class="flex items-start justify-between gap-3 border-b border-gemini-border pb-4">
            <div class="min-w-0">
                <h2 class="text-lg font-semibold tracking-tight text-gemini-text">
                    {{ person.displayName }}
                </h2>
                <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-gemini-subtext">
                    <span
                        class="rounded-full bg-gemini-surface px-2.5 py-0.5 font-medium capitalize text-gemini-text"
                    >
                        {{ person.livingStatus }}
                    </span>
                    <span
                        v-if="relationshipToFocus && focusPersonName"
                        class="rounded-full bg-gemini-blue/10 px-2.5 py-0.5 font-medium text-gemini-blue"
                    >
                        {{
                            relationshipToFocus === 'Self'
                                ? 'Focus person'
                                : `${relationshipToFocus} of ${focusPersonName}`
                        }}
                    </span>
                </div>
            </div>
            <BaseButton aria-label="Close inspector" @click="emit('close')">
                <X class="h-4 w-4" />
            </BaseButton>
        </div>

        <!-- Quick Actions -->
        <div class="flex flex-wrap gap-2">
            <BaseButton variant="primary" @click="emit('editPerson', person.id)">
                <Pencil class="h-4 w-4" />
                Edit Person
            </BaseButton>
            <BaseButton
                v-if="focusPersonId !== person.id"
                variant="secondary"
                @click="emit('setFocus', person.id)"
            >
                <Crosshair class="h-4 w-4" />
                Set as Focus
            </BaseButton>
        </div>

        <!-- Key Details -->
        <div class="flex flex-col gap-2.5 rounded-2xl bg-gemini-surface p-4 text-sm">
            <div class="flex items-center gap-2.5 text-gemini-text">
                <Calendar class="h-4 w-4 shrink-0 text-gemini-subtext" />
                <span>{{ lifespanText }}</span>
            </div>
            <div v-if="person.primaryLocation" class="flex items-center gap-2.5 text-gemini-text">
                <MapPin class="h-4 w-4 shrink-0 text-gemini-subtext" />
                <span>{{ person.primaryLocation }}</span>
            </div>
            <div v-if="person.maidenName" class="text-xs text-gemini-subtext">
                Maiden / Former name:
                <span class="font-medium text-gemini-text">{{ person.maidenName }}</span>
            </div>
            <div v-if="person.nickname" class="text-xs text-gemini-subtext">
                Nickname:
                <span class="font-medium text-gemini-text">{{ person.nickname }}</span>
            </div>
        </div>

        <!-- Notes -->
        <div v-if="person.notes" class="flex flex-col gap-1.5">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                Notes
            </h3>
            <p
                class="whitespace-pre-wrap rounded-2xl border border-gemini-border bg-gemini-surface p-3.5 text-sm leading-relaxed text-gemini-text"
            >
                {{ person.notes }}
            </p>
        </div>

        <!-- Parents -->
        <div class="flex flex-col gap-2">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                Parents ({{ relatives.parents.length }})
            </h3>
            <div v-if="relatives.parents.length > 0" class="flex flex-col gap-1.5">
                <BaseButton
                    v-for="{ edge, person: parent } in relatives.parents"
                    :key="edge.id"
                    variant="secondary"
                    class="w-full justify-between text-left"
                    @click="emit('selectPerson', parent.id)"
                >
                    <span class="truncate font-medium">{{ parent.displayName }}</span>
                    <span class="shrink-0 text-xs text-gemini-subtext">
                        {{ parent.birthYear ?? '—' }}
                    </span>
                </BaseButton>
            </div>
            <p v-else class="text-xs text-gemini-subtext">No parents linked yet.</p>
        </div>

        <!-- Unions -->
        <div class="flex flex-col gap-2">
            <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                <Heart class="h-3.5 w-3.5" />
                Partners &amp; Unions ({{ relatives.unions.length }})
            </h3>
            <div v-if="relatives.unions.length > 0" class="flex flex-col gap-1.5">
                <BaseButton
                    v-for="{ union, partner } in relatives.unions"
                    :key="union.id"
                    variant="secondary"
                    class="w-full justify-between text-left"
                    :disabled="!partner"
                    @click="partner && emit('selectPerson', partner.id)"
                >
                    <span class="flex min-w-0 flex-col items-start">
                        <span class="truncate font-medium">
                            {{ partner?.displayName ?? 'Unknown partner' }}
                        </span>
                        <span class="text-xs font-normal text-gemini-subtext">
                            {{ formatUnionMeta(union) }}
                        </span>
                    </span>
                </BaseButton>
            </div>
            <p v-else class="text-xs text-gemini-subtext">No unions recorded.</p>
        </div>

        <!-- Children -->
        <div class="flex flex-col gap-2">
            <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                <Users class="h-3.5 w-3.5" />
                Children ({{ relatives.children.length }})
            </h3>
            <div v-if="relatives.children.length > 0" class="flex flex-col gap-1.5">
                <BaseButton
                    v-for="{ edge, person: child } in relatives.children"
                    :key="edge.id"
                    variant="secondary"
                    class="w-full justify-between text-left"
                    @click="emit('selectPerson', child.id)"
                >
                    <span class="truncate font-medium">{{ child.displayName }}</span>
                    <span class="shrink-0 text-xs text-gemini-subtext">
                        {{ child.birthYear ?? '—' }}
                    </span>
                </BaseButton>
            </div>
            <p v-else class="text-xs text-gemini-subtext">No children linked.</p>
        </div>

        <!-- Siblings (Derived) -->
        <div v-if="relatives.siblings.length > 0" class="flex flex-col gap-2">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                Siblings ({{ relatives.siblings.length }})
            </h3>
            <div class="flex flex-col gap-1.5">
                <BaseButton
                    v-for="sib in relatives.siblings"
                    :key="sib.person.id"
                    variant="secondary"
                    class="w-full justify-between text-left"
                    @click="emit('selectPerson', sib.person.id)"
                >
                    <span class="truncate font-medium">{{ sib.person.displayName }}</span>
                    <span class="shrink-0 text-xs text-gemini-subtext">
                        {{ sib.kind === 'half' ? 'Half • ' : '' }}{{ sib.person.birthYear ?? '—' }}
                    </span>
                </BaseButton>
            </div>
        </div>

        <!-- Life Events -->
        <div v-if="personEvents.length > 0" class="flex flex-col gap-2">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                Life Events ({{ personEvents.length }})
            </h3>
            <div class="flex flex-col gap-2">
                <div
                    v-for="ev in personEvents"
                    :key="ev.id"
                    class="rounded-xl border border-gemini-border bg-gemini-surface p-3 text-xs"
                >
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-medium text-gemini-text">{{ ev.title }}</span>
                        <span class="text-gemini-subtext">{{ ev.eventDate ?? '—' }}</span>
                    </div>
                    <p v-if="ev.location" class="mt-1 text-gemini-subtext">{{ ev.location }}</p>
                </div>
            </div>
        </div>

        <!-- Linked Stories -->
        <div class="flex flex-col gap-2">
            <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                <BookOpen class="h-3.5 w-3.5" />
                Stories ({{ linkedStories.length }})
            </h3>
            <div v-if="linkedStories.length > 0" class="flex flex-col gap-1.5">
                <BaseButton
                    v-for="story in linkedStories"
                    :key="story.id"
                    variant="secondary"
                    class="w-full justify-between text-left"
                    @click="emit('openStory', story.id)"
                >
                    <span class="truncate font-medium">{{ story.title }}</span>
                    <span class="shrink-0 text-xs text-gemini-subtext">
                        {{ story.eventYear ?? '—' }}
                    </span>
                </BaseButton>
            </div>
            <p v-else class="text-xs text-gemini-subtext">No stories linked yet.</p>
        </div>
    </aside>
</template>
