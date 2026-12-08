<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Plus, Trash2 } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import { getDerivedRelatives } from '@/services/genealogyGraph'
import type {
    GenealogyEventType,
    LivingStatus,
    ParentChildType,
    UnionStatus,
    UnionType,
} from '@/types/genealogy'

const props = defineProps<{
    personId: string | null
}>()

const emit = defineEmits<{
    close: []
    saved: [personId: string]
    deleted: [personId: string]
}>()

const {
    people,
    events,
    graphIndex,
    createPerson,
    updatePerson,
    deletePerson,
    createUnion,
    deleteUnion,
    createParentChild,
    deleteParentChild,
    createEvent,
    deleteEvent,
} = useGenealogy()

const isEditMode = computed(() => props.personId !== null)
const currentPerson = computed(() =>
    props.personId ? (graphIndex.value.personById.get(props.personId) ?? null) : null,
)
const relatives = computed(() =>
    props.personId ? getDerivedRelatives(graphIndex.value, props.personId) : null,
)
const personEvents = computed(() =>
    props.personId ? events.value.filter((e) => e.personId === props.personId) : [],
)

const form = reactive({
    displayName: '',
    givenName: '',
    middleName: '',
    surname: '',
    maidenName: '',
    nickname: '',
    birthDate: '',
    deathDate: '',
    livingStatus: 'unknown' as LivingStatus,
    primaryLocation: '',
    notes: '',
})

const saving = ref(false)
const formError = ref<string | null>(null)
const relError = ref<string | null>(null)
const confirmingDelete = ref(false)

// Inline relationship form states
const newParentId = ref('')
const newParentType = ref<ParentChildType>('biological')

const newChildId = ref('')
const newChildType = ref<ParentChildType>('biological')

const newPartnerId = ref('')
const newUnionType = ref<UnionType>('marriage')
const newUnionStatus = ref<UnionStatus>('active')
const newUnionStartDate = ref('')
const newUnionEndDate = ref('')
const newUnionLocation = ref('')

const newEventTitle = ref('')
const newEventType = ref<GenealogyEventType>('residence')
const newEventDate = ref('')
const newEventLocation = ref('')

watch(
    () => [props.personId, currentPerson.value] as const,
    ([, person]) => {
        formError.value = null
        relError.value = null
        confirmingDelete.value = false
        if (person) {
            form.displayName = person.displayName
            form.givenName = person.givenName ?? ''
            form.middleName = person.middleName ?? ''
            form.surname = person.surname ?? ''
            form.maidenName = person.maidenName ?? ''
            form.nickname = person.nickname ?? ''
            form.birthDate = person.birthDate ?? ''
            form.deathDate = person.deathDate ?? ''
            form.livingStatus = person.livingStatus
            form.primaryLocation = person.primaryLocation ?? ''
            form.notes = person.notes ?? ''
        } else {
            form.displayName = ''
            form.givenName = ''
            form.middleName = ''
            form.surname = ''
            form.maidenName = ''
            form.nickname = ''
            form.birthDate = ''
            form.deathDate = ''
            form.livingStatus = 'unknown'
            form.primaryLocation = ''
            form.notes = ''
        }
    },
    { immediate: true },
)

const otherPeople = computed(() =>
    people.value
        .filter((p) => p.id !== props.personId)
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
)

async function handleSave(): Promise<void> {
    if (!form.displayName.trim()) {
        formError.value = 'Full / Display Name is required.'
        return
    }
    saving.value = true
    formError.value = null
    try {
        const payload = {
            displayName: form.displayName.trim(),
            givenName: form.givenName.trim() || null,
            middleName: form.middleName.trim() || null,
            surname: form.surname.trim() || null,
            maidenName: form.maidenName.trim() || null,
            nickname: form.nickname.trim() || null,
            birthDate: form.birthDate.trim() || null,
            deathDate: form.deathDate.trim() || null,
            livingStatus: form.livingStatus,
            primaryLocation: form.primaryLocation.trim() || null,
            notes: form.notes.trim() || null,
        }

        if (props.personId) {
            const updated = await updatePerson(props.personId, payload)
            emit('saved', updated.id)
        } else {
            const created = await createPerson(payload)
            emit('saved', created.id)
        }
    } catch (err) {
        formError.value = err instanceof Error ? err.message : 'Failed to save person'
    } finally {
        saving.value = false
    }
}

async function handleDeletePerson(): Promise<void> {
    if (!props.personId) return
    saving.value = true
    formError.value = null
    try {
        const id = props.personId
        await deletePerson(id)
        emit('deleted', id)
    } catch (err) {
        formError.value = err instanceof Error ? err.message : 'Failed to delete person'
    } finally {
        saving.value = false
    }
}

async function handleAddParent(): Promise<void> {
    if (!props.personId || !newParentId.value) return
    relError.value = null
    try {
        await createParentChild({
            parentId: newParentId.value,
            childId: props.personId,
            relationshipType: newParentType.value,
        })
        newParentId.value = ''
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to link parent'
    }
}

async function handleAddChild(): Promise<void> {
    if (!props.personId || !newChildId.value) return
    relError.value = null
    try {
        await createParentChild({
            parentId: props.personId,
            childId: newChildId.value,
            relationshipType: newChildType.value,
        })
        newChildId.value = ''
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to link child'
    }
}

async function handleRemoveParentChild(edgeId: string): Promise<void> {
    relError.value = null
    try {
        await deleteParentChild(edgeId)
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to remove link'
    }
}

async function handleAddUnion(): Promise<void> {
    if (!props.personId || !newPartnerId.value) return
    relError.value = null
    try {
        await createUnion({
            partnerAId: props.personId,
            partnerBId: newPartnerId.value,
            unionType: newUnionType.value,
            status: newUnionStatus.value,
            startDate: newUnionStartDate.value.trim() || null,
            endDate: newUnionEndDate.value.trim() || null,
            location: newUnionLocation.value.trim() || null,
        })
        newPartnerId.value = ''
        newUnionStartDate.value = ''
        newUnionEndDate.value = ''
        newUnionLocation.value = ''
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to add union'
    }
}

async function handleRemoveUnion(unionId: string): Promise<void> {
    relError.value = null
    try {
        await deleteUnion(unionId)
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to remove union'
    }
}

async function handleAddEvent(): Promise<void> {
    if (!props.personId || !newEventTitle.value.trim()) return
    relError.value = null
    try {
        await createEvent({
            personId: props.personId,
            eventType: newEventType.value,
            title: newEventTitle.value.trim(),
            eventDate: newEventDate.value.trim() || null,
            location: newEventLocation.value.trim() || null,
        })
        newEventTitle.value = ''
        newEventDate.value = ''
        newEventLocation.value = ''
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to add event'
    }
}

async function handleRemoveEvent(eventId: string): Promise<void> {
    relError.value = null
    try {
        await deleteEvent(eventId)
    } catch (err) {
        relError.value = err instanceof Error ? err.message : 'Failed to remove event'
    }
}
</script>

<template>
    <ModalShell :title="isEditMode ? 'Edit Family Member' : 'Add Family Member'" @close="emit('close')">
        <template #header>
            <div>
                <h2 class="text-lg font-semibold tracking-tight text-gemini-text">
                    {{ isEditMode ? 'Edit Family Member' : 'Add Family Member' }}
                </h2>
                <p class="mt-0.5 text-xs text-gemini-subtext">
                    Dates accept YYYY-MM-DD, YYYY-MM, YYYY, or "abt YYYY".
                </p>
            </div>
        </template>

        <template #body>
            <div class="flex flex-col gap-6">
                <p
                    v-if="formError"
                    class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm font-medium text-gemini-purple"
                >
                    {{ formError }}
                </p>

                <!-- Core Person Form -->
                <form class="flex flex-col gap-4" @submit.prevent="handleSave">
                    <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext md:col-span-2">
                            Display / Full Name *
                            <BaseInput
                                v-model="form.displayName"
                                placeholder="e.g. Mary Elizabeth Park (Guenzel)"
                                required
                            />
                        </label>

                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Given Name
                            <BaseInput v-model="form.givenName" placeholder="First name" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Middle Name
                            <BaseInput v-model="form.middleName" placeholder="Middle name" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Surname
                            <BaseInput v-model="form.surname" placeholder="Last name" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Maiden / Former Surname
                            <BaseInput v-model="form.maidenName" placeholder="Optional" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Nickname
                            <BaseInput v-model="form.nickname" placeholder="e.g. Doc, Kam" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Primary Location
                            <BaseInput v-model="form.primaryLocation" placeholder="e.g. Fort Worth, Tx" />
                        </label>

                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Birth Date
                            <BaseInput v-model="form.birthDate" placeholder="1964-04-09 or 1900" />
                        </label>
                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Death Date
                            <BaseInput v-model="form.deathDate" placeholder="Leave blank if living" />
                        </label>

                        <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            Living Status
                            <select
                                v-model="form.livingStatus"
                                class="w-full rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="living">Living</option>
                                <option value="deceased">Deceased</option>
                                <option value="unknown">Unknown</option>
                            </select>
                        </label>
                    </div>

                    <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                        Notes
                        <textarea
                            v-model="form.notes"
                            rows="3"
                            placeholder="Biographical notes, occupation, remarks..."
                            class="w-full rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                        />
                    </label>

                    <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
                        <div v-if="isEditMode" class="flex items-center gap-2">
                            <BaseButton
                                v-if="!confirmingDelete"
                                variant="secondary"
                                @click="confirmingDelete = true"
                            >
                                <Trash2 class="h-4 w-4" />
                                Delete Person
                            </BaseButton>
                            <template v-else>
                                <span class="text-xs font-medium text-gemini-subtext">
                                    Remove person &amp; links?
                                </span>
                                <BaseButton variant="primary" :disabled="saving" @click="handleDeletePerson">
                                    Confirm Delete
                                </BaseButton>
                                <BaseButton variant="secondary" @click="confirmingDelete = false">
                                    Cancel
                                </BaseButton>
                            </template>
                        </div>
                        <div v-else />

                        <div class="flex items-center gap-2">
                            <BaseButton variant="secondary" @click="emit('close')">
                                Cancel
                            </BaseButton>
                            <BaseButton variant="primary" type="submit" :disabled="saving">
                                {{ saving ? 'Saving…' : isEditMode ? 'Save Changes' : 'Create Person' }}
                            </BaseButton>
                        </div>
                    </div>
                </form>

                <!-- Inline Relationships & Events (Edit mode only) -->
                <div
                    v-if="isEditMode && relatives"
                    class="flex flex-col gap-6 border-t border-gemini-border pt-6"
                >
                    <p
                        v-if="relError"
                        class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm font-medium text-gemini-purple"
                    >
                        {{ relError }}
                    </p>

                    <!-- Parents -->
                    <section class="flex flex-col gap-3">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Parents
                        </h3>
                        <div v-if="relatives.parents.length > 0" class="flex flex-col gap-2">
                            <div
                                v-for="{ edge, person } in relatives.parents"
                                :key="edge.id"
                                class="flex items-center justify-between rounded-xl border border-gemini-border bg-gemini-surface px-3.5 py-2 text-sm"
                            >
                                <span>
                                    {{ person.displayName }}
                                    <span class="ml-2 text-xs capitalize text-gemini-subtext">
                                        ({{ edge.relationshipType }})
                                    </span>
                                </span>
                                <BaseButton
                                    aria-label="Remove parent link"
                                    @click="handleRemoveParentChild(edge.id)"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                        <div class="flex flex-wrap gap-2">
                            <select
                                v-model="newParentId"
                                class="min-w-48 flex-1 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="">Select parent…</option>
                                <option v-for="p in otherPeople" :key="p.id" :value="p.id">
                                    {{ p.displayName }}{{ p.birthYear ? ` (${p.birthYear})` : '' }}
                                </option>
                            </select>
                            <select
                                v-model="newParentType"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="biological">Biological</option>
                                <option value="adoptive">Adoptive</option>
                                <option value="step">Step</option>
                                <option value="foster">Foster</option>
                                <option value="unknown">Unknown</option>
                            </select>
                            <BaseButton :disabled="!newParentId" @click="handleAddParent">
                                <Plus class="h-4 w-4" />
                                Add Parent
                            </BaseButton>
                        </div>
                    </section>

                    <!-- Unions -->
                    <section class="flex flex-col gap-3">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Partners &amp; Unions
                        </h3>
                        <div v-if="relatives.unions.length > 0" class="flex flex-col gap-2">
                            <div
                                v-for="{ union, partner } in relatives.unions"
                                :key="union.id"
                                class="flex items-center justify-between rounded-xl border border-gemini-border bg-gemini-surface px-3.5 py-2 text-sm"
                            >
                                <div>
                                    <span class="font-medium">
                                        {{ partner?.displayName ?? 'Unknown partner' }}
                                    </span>
                                    <span class="ml-2 text-xs capitalize text-gemini-subtext">
                                        {{ union.unionType }} • {{ union.status }}
                                        <template v-if="union.startDate"> • {{ union.startDate }}</template>
                                        <template v-if="union.endDate"> – {{ union.endDate }}</template>
                                    </span>
                                </div>
                                <BaseButton
                                    aria-label="Remove union"
                                    @click="handleRemoveUnion(union.id)"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 gap-2 md:grid-cols-3">
                            <select
                                v-model="newPartnerId"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none md:col-span-2"
                            >
                                <option value="">Select partner…</option>
                                <option v-for="p in otherPeople" :key="p.id" :value="p.id">
                                    {{ p.displayName }}{{ p.birthYear ? ` (${p.birthYear})` : '' }}
                                </option>
                            </select>
                            <select
                                v-model="newUnionType"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="marriage">Marriage</option>
                                <option value="partnership">Partnership</option>
                                <option value="coparent">Co-parents</option>
                                <option value="other">Other</option>
                            </select>
                            <select
                                v-model="newUnionStatus"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="active">Active</option>
                                <option value="divorced">Divorced</option>
                                <option value="widowed">Widowed</option>
                                <option value="separated">Separated</option>
                                <option value="unknown">Unknown</option>
                            </select>
                            <BaseInput v-model="newUnionStartDate" placeholder="Start date (e.g. 1995-06-10)" />
                            <BaseInput v-model="newUnionEndDate" placeholder="End / divorce date" />
                        </div>
                        <div class="flex flex-wrap gap-2">
                            <BaseInput
                                v-model="newUnionLocation"
                                placeholder="Location (optional)"
                                class="flex-1"
                            />
                            <BaseButton :disabled="!newPartnerId" @click="handleAddUnion">
                                <Plus class="h-4 w-4" />
                                Add Union
                            </BaseButton>
                        </div>
                    </section>

                    <!-- Children -->
                    <section class="flex flex-col gap-3">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Children
                        </h3>
                        <div v-if="relatives.children.length > 0" class="flex flex-col gap-2">
                            <div
                                v-for="{ edge, person } in relatives.children"
                                :key="edge.id"
                                class="flex items-center justify-between rounded-xl border border-gemini-border bg-gemini-surface px-3.5 py-2 text-sm"
                            >
                                <span>
                                    {{ person.displayName }}
                                    <span class="ml-2 text-xs capitalize text-gemini-subtext">
                                        ({{ edge.relationshipType }})
                                    </span>
                                </span>
                                <BaseButton
                                    aria-label="Remove child link"
                                    @click="handleRemoveParentChild(edge.id)"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                        <div class="flex flex-wrap gap-2">
                            <select
                                v-model="newChildId"
                                class="min-w-48 flex-1 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="">Select child…</option>
                                <option v-for="p in otherPeople" :key="p.id" :value="p.id">
                                    {{ p.displayName }}{{ p.birthYear ? ` (${p.birthYear})` : '' }}
                                </option>
                            </select>
                            <select
                                v-model="newChildType"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="biological">Biological</option>
                                <option value="adoptive">Adoptive</option>
                                <option value="step">Step</option>
                                <option value="foster">Foster</option>
                                <option value="unknown">Unknown</option>
                            </select>
                            <BaseButton :disabled="!newChildId" @click="handleAddChild">
                                <Plus class="h-4 w-4" />
                                Add Child
                            </BaseButton>
                        </div>
                    </section>

                    <!-- Life Events -->
                    <section class="flex flex-col gap-3">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Life Events
                        </h3>
                        <div v-if="personEvents.length > 0" class="flex flex-col gap-2">
                            <div
                                v-for="ev in personEvents"
                                :key="ev.id"
                                class="flex items-center justify-between rounded-xl border border-gemini-border bg-gemini-surface px-3.5 py-2 text-sm"
                            >
                                <div>
                                    <span class="font-medium">{{ ev.title }}</span>
                                    <span class="ml-2 text-xs text-gemini-subtext">
                                        {{ ev.eventDate ?? 'No date' }}
                                        <template v-if="ev.location"> • {{ ev.location }}</template>
                                    </span>
                                </div>
                                <BaseButton
                                    aria-label="Remove event"
                                    @click="handleRemoveEvent(ev.id)"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 gap-2 md:grid-cols-3">
                            <BaseInput
                                v-model="newEventTitle"
                                placeholder="Event title (e.g. Moved to Fort Worth)"
                                class="md:col-span-2"
                            />
                            <select
                                v-model="newEventType"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            >
                                <option value="residence">Residence</option>
                                <option value="occupation">Occupation</option>
                                <option value="education">Education</option>
                                <option value="military">Military</option>
                                <option value="migration">Migration</option>
                                <option value="burial">Burial</option>
                                <option value="other">Other</option>
                            </select>
                            <BaseInput v-model="newEventDate" placeholder="Date (YYYY-MM-DD or YYYY)" />
                            <BaseInput v-model="newEventLocation" placeholder="Location" />
                            <BaseButton :disabled="!newEventTitle.trim()" @click="handleAddEvent">
                                <Plus class="h-4 w-4" />
                                Add Event
                            </BaseButton>
                        </div>
                    </section>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
