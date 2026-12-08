<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { Check, Search, User } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import type { GenealogyPerson } from '@/types/genealogy'

const props = withDefaults(
    defineProps<{
        title: string
        people: GenealogyPerson[]
        selectedId?: string | null
        allowClear?: boolean
        clearLabel?: string
        confirmLabel?: string
        placeholder?: string
    }>(),
    {
        selectedId: null,
        allowClear: false,
        clearLabel: 'All Family Members',
        confirmLabel: 'OK',
        placeholder: 'Search by name, maiden name, nickname, location, or year…',
    },
)

const emit = defineEmits<{
    close: []
    confirm: [personId: string | null]
}>()

const query = ref('')
const draftId = ref<string | null>(props.selectedId ?? null)
const searchWrapper = ref<HTMLElement | null>(null)

const filteredPeople = computed(() => {
    const sorted = props.people
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
    const q = query.value.trim().toLowerCase()
    if (!q) return sorted
    return sorted.filter((p) => {
        const haystack = [
            p.displayName,
            p.givenName,
            p.middleName,
            p.surname,
            p.maidenName,
            p.nickname,
            p.primaryLocation,
            p.birthDate,
            p.birthYear ? String(p.birthYear) : null,
            p.deathYear ? String(p.deathYear) : null,
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
        return haystack.includes(q)
    })
})

const canConfirm = computed(() => props.allowClear || Boolean(draftId.value))

function formatYears(person: GenealogyPerson): string {
    const b = person.birthYear ?? (person.birthDate || null)
    const d = person.deathYear ?? (person.deathDate || null)
    if (b && d) return `${b} – ${d}`
    if (b && person.livingStatus === 'living') return `${b} – Living`
    if (b) return `b. ${b}`
    if (person.livingStatus === 'living') return 'Living'
    if (person.livingStatus === 'deceased') return 'Deceased'
    return ''
}

function handleConfirm(): void {
    if (!canConfirm.value) return
    emit('confirm', draftId.value)
}

function handleDoubleClick(personId: string | null): void {
    draftId.value = personId
    emit('confirm', personId)
}

onMounted(async () => {
    await nextTick()
    const input = searchWrapper.value?.querySelector('input')
    input?.focus()
})
</script>

<template>
    <ModalShell :title="title" @close="emit('close')">
        <template #body>
            <div class="flex flex-col gap-4">
                <!-- Live Search Input -->
                <div ref="searchWrapper" class="relative">
                    <Search
                        class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext"
                    />
                    <BaseInput
                        v-model="query"
                        :placeholder="placeholder"
                        class="pl-9"
                        @keydown.enter.prevent="handleConfirm"
                    />
                </div>

                <!-- Matching People List -->
                <div
                    class="flex max-h-80 flex-col gap-1.5 overflow-y-auto rounded-2xl border border-gemini-border bg-gemini-surface p-2"
                    role="listbox"
                    :aria-label="title"
                >
                    <button
                        v-if="allowClear"
                        type="button"
                        role="option"
                        :aria-selected="draftId === null"
                        class="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors"
                        :class="draftId === null
                            ? 'border-gemini-blue bg-gemini-blue/10 font-medium text-gemini-blue'
                            : 'border-transparent bg-gemini-card text-gemini-text hover:border-gemini-blue/50'"
                        @click="draftId = null"
                        @dblclick="handleDoubleClick(null)"
                    >
                        <span>{{ clearLabel }}</span>
                        <Check v-if="draftId === null" class="h-4 w-4 shrink-0 text-gemini-blue" />
                    </button>

                    <button
                        v-for="person in filteredPeople"
                        :key="person.id"
                        type="button"
                        role="option"
                        :aria-selected="draftId === person.id"
                        class="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors"
                        :class="draftId === person.id
                            ? 'border-gemini-blue bg-gemini-blue/10'
                            : 'border-transparent bg-gemini-card hover:border-gemini-blue/50'"
                        @click="draftId = person.id"
                        @dblclick="handleDoubleClick(person.id)"
                    >
                        <div class="flex min-w-0 items-center gap-2.5">
                            <User
                                class="h-4 w-4 shrink-0"
                                :class="draftId === person.id ? 'text-gemini-blue' : 'text-gemini-subtext'"
                            />
                            <div class="min-w-0">
                                <p
                                    class="truncate text-sm font-medium"
                                    :class="draftId === person.id ? 'text-gemini-blue' : 'text-gemini-text'"
                                >
                                    {{ person.displayName }}
                                    <span
                                        v-if="person.nickname"
                                        class="font-normal text-gemini-subtext"
                                    >
                                        “{{ person.nickname }}”
                                    </span>
                                </p>
                                <p
                                    v-if="formatYears(person) || person.primaryLocation"
                                    class="truncate text-xs text-gemini-subtext"
                                >
                                    {{ formatYears(person) }}
                                    <template v-if="formatYears(person) && person.primaryLocation"> • </template>
                                    {{ person.primaryLocation }}
                                </p>
                            </div>
                        </div>

                        <Check
                            v-if="draftId === person.id"
                            class="h-4 w-4 shrink-0 text-gemini-blue"
                        />
                    </button>

                    <p
                        v-if="filteredPeople.length === 0"
                        class="px-3 py-6 text-center text-sm text-gemini-subtext"
                    >
                        No family members match “{{ query }}”.
                    </p>
                </div>

                <!-- Footer Actions -->
                <div class="flex items-center justify-between gap-3 pt-1">
                    <span class="text-xs text-gemini-subtext">
                        {{ filteredPeople.length }} of {{ people.length }} shown • Double-click a person to select
                    </span>
                    <div class="flex items-center gap-2">
                        <BaseButton variant="secondary" @click="emit('close')">
                            Cancel
                        </BaseButton>
                        <BaseButton variant="primary" :disabled="!canConfirm" @click="handleConfirm">
                            {{ confirmLabel }}
                        </BaseButton>
                    </div>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
