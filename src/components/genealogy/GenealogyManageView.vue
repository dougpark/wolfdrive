<script setup lang="ts">
import { computed, ref } from 'vue'
import { MapPin, Pencil, Plus, Search } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import { describeRelationship } from '@/services/genealogyGraph'

const emit = defineEmits<{
    selectPerson: [id: string]
    editPerson: [id: string]
    addPerson: []
}>()

const { people, graphIndex, selectedPersonId, focusPersonId } = useGenealogy()

const search = ref('')
const statusFilter = ref<'all' | 'living' | 'deceased' | 'missing-dates'>('all')
const surnameFilter = ref('')
const sortBy = ref<'birth-asc' | 'birth-desc' | 'name'>('birth-asc')

const surnames = computed(() => {
    const set = new Set<string>()
    for (const p of people.value) {
        if (p.surname) set.add(p.surname)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b))
})

const filteredPeople = computed(() => {
    const q = search.value.trim().toLowerCase()
    const list = people.value.filter((p) => {
        if (statusFilter.value === 'living' && p.livingStatus !== 'living') return false
        if (statusFilter.value === 'deceased' && p.livingStatus !== 'deceased') return false
        if (statusFilter.value === 'missing-dates' && p.birthDate !== null) return false
        if (surnameFilter.value && p.surname !== surnameFilter.value) return false

        if (!q) return true
        return [
            p.displayName,
            p.givenName,
            p.middleName,
            p.surname,
            p.maidenName,
            p.nickname,
            p.primaryLocation,
            p.notes,
        ]
            .filter(Boolean)
            .some((val) => val!.toLowerCase().includes(q))
    })

    return list.slice().sort((a, b) => {
        if (sortBy.value === 'name') {
            return a.displayName.localeCompare(b.displayName)
        }
        const ay = a.birthYear ?? Number.POSITIVE_INFINITY
        const by = b.birthYear ?? Number.POSITIVE_INFINITY
        if (ay !== by) {
            return sortBy.value === 'birth-asc' ? ay - by : by - ay
        }
        return a.displayName.localeCompare(b.displayName)
    })
})

function relationLabel(personId: string): string | null {
    if (!focusPersonId.value) return null
    return describeRelationship(graphIndex.value, focusPersonId.value, personId)
}

function parentCount(personId: string): number {
    return (graphIndex.value.parentsByChild.get(personId) ?? []).length
}

function childCount(personId: string): number {
    return (graphIndex.value.childrenByParent.get(personId) ?? []).length
}

function unionCount(personId: string): number {
    return (graphIndex.value.unionsByPerson.get(personId) ?? []).length
}
</script>

<template>
    <div class="flex flex-col gap-5">
        <!-- Toolbar -->
        <div
            class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        >
            <div class="flex flex-1 flex-wrap items-center gap-3">
                <div class="relative min-w-60 flex-1">
                    <Search
                        class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext"
                    />
                    <BaseInput
                        v-model="search"
                        placeholder="Search name, maiden name, location, notes…"
                        class="pl-9"
                    />
                </div>

                <select
                    v-model="statusFilter"
                    aria-label="Filter by status"
                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                >
                    <option value="all">All Statuses</option>
                    <option value="living">Living</option>
                    <option value="deceased">Deceased</option>
                    <option value="missing-dates">Missing Birth Date</option>
                </select>

                <select
                    v-model="surnameFilter"
                    aria-label="Filter by surname"
                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                >
                    <option value="">All Surnames</option>
                    <option v-for="s in surnames" :key="s" :value="s">{{ s }}</option>
                </select>

                <select
                    v-model="sortBy"
                    aria-label="Sort order"
                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                >
                    <option value="birth-asc">Oldest First</option>
                    <option value="birth-desc">Youngest First</option>
                    <option value="name">Name (A–Z)</option>
                </select>
            </div>

            <BaseButton variant="primary" @click="emit('addPerson')">
                <Plus class="h-4 w-4" />
                Add Person
            </BaseButton>
        </div>

        <!-- Results summary -->
        <div class="px-1 text-xs font-medium text-gemini-subtext">
            Showing {{ filteredPeople.length }} of {{ people.length }} family members
        </div>

        <!-- People List -->
        <div v-if="filteredPeople.length > 0" class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div
                v-for="person in filteredPeople"
                :key="person.id"
                class="flex cursor-pointer flex-col justify-between gap-3 rounded-xl border bg-gemini-card p-4 transition-all hover:border-gemini-blue hover:shadow-md"
                :class="
                    selectedPersonId === person.id
                        ? 'border-gemini-blue bg-gemini-surface'
                        : 'border-gemini-border'
                "
                @click="emit('selectPerson', person.id)"
            >
                <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0">
                        <h3 class="truncate text-sm font-semibold text-gemini-text">
                            {{ person.displayName }}
                        </h3>
                        <p class="mt-0.5 text-xs text-gemini-subtext">
                            {{ person.birthDate ?? 'Birth unknown' }}
                            <template v-if="person.deathDate"> – {{ person.deathDate }}</template>
                            <template v-else-if="person.livingStatus === 'living'"> – Living</template>
                        </p>
                    </div>

                    <BaseButton
                        variant="secondary"
                        aria-label="Edit person"
                        @click.stop="emit('editPerson', person.id)"
                    >
                        <Pencil class="h-3.5 w-3.5" />
                    </BaseButton>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-gemini-subtext">
                    <div class="flex flex-wrap items-center gap-2">
                        <span
                            v-if="relationLabel(person.id)"
                            class="rounded-full bg-gemini-blue/10 px-2.5 py-0.5 font-medium text-gemini-blue"
                        >
                            {{ relationLabel(person.id) }}
                        </span>
                        <span v-if="person.primaryLocation" class="inline-flex items-center gap-1">
                            <MapPin class="h-3 w-3" />
                            {{ person.primaryLocation }}
                        </span>
                    </div>

                    <span>
                        {{ parentCount(person.id) }}P • {{ unionCount(person.id) }}U •
                        {{ childCount(person.id) }}C
                    </span>
                </div>
            </div>
        </div>

        <div
            v-else
            class="rounded-3xl border border-gemini-border bg-gemini-card p-10 text-center text-sm text-gemini-subtext"
        >
            No family members match the current filters.
        </div>
    </div>
</template>
