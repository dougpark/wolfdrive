<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Save, Search, Trash2, UserPlus } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import GenealogyPersonPickerModal from './GenealogyPersonPickerModal.vue'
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
const relNotice = ref<string | null>(null)
const confirmingDelete = ref(false)

// Quick Add Person modal state
const showQuickAddModal = ref(false)
const quickAddName = ref('')
const quickAddSaving = ref(false)
const quickAddError = ref<string | null>(null)

// Track last synced person version so background graph reloads don't wipe unsaved edits
const lastSyncedPersonId = ref<string | null>(null)
const lastSyncedUpdatedAt = ref<string | null>(null)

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
    ([nextId, person]) => {
        const samePerson =
            nextId === lastSyncedPersonId.value &&
            (person?.updatedAt ?? null) === lastSyncedUpdatedAt.value
        if (samePerson && nextId !== null) {
            return
        }
        lastSyncedPersonId.value = nextId
        lastSyncedUpdatedAt.value = person?.updatedAt ?? null

        formError.value = null
        relError.value = null
        relNotice.value = null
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

const LIVING_STATUS_OPTIONS: Array<{ value: LivingStatus; label: string }> = [
    { value: 'living', label: 'Living' },
    { value: 'deceased', label: 'Deceased' },
    { value: 'unknown', label: 'Unknown' },
]

// Searchable person picker modal target
const activePickerTarget = ref<'parent' | 'partner' | 'child' | null>(null)

const otherPeople = computed(() =>
    people.value
        .filter((p) => p.id !== props.personId)
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
)

const isPersonFormDirty = computed(() => {
    const person = currentPerson.value
    if (!person) return form.displayName.trim().length > 0
    return (
        form.displayName.trim() !== person.displayName ||
        form.givenName.trim() !== (person.givenName ?? '') ||
        form.middleName.trim() !== (person.middleName ?? '') ||
        form.surname.trim() !== (person.surname ?? '') ||
        form.maidenName.trim() !== (person.maidenName ?? '') ||
        form.nickname.trim() !== (person.nickname ?? '') ||
        form.birthDate.trim() !== (person.birthDate ?? '') ||
        form.deathDate.trim() !== (person.deathDate ?? '') ||
        form.livingStatus !== person.livingStatus ||
        form.primaryLocation.trim() !== (person.primaryLocation ?? '') ||
        form.notes.trim() !== (person.notes ?? '')
    )
})

function personLabelById(id: string, placeholder: string): string {
    if (!id) return placeholder
    const p = graphIndex.value.personById.get(id)
    if (!p) return placeholder
    return p.birthYear ? `${p.displayName} (${p.birthYear})` : p.displayName
}

const activePickerTitle = computed(() => {
    if (activePickerTarget.value === 'parent') return 'Select Parent'
    if (activePickerTarget.value === 'partner') return 'Select Partner / Spouse'
    if (activePickerTarget.value === 'child') return 'Select Child'
    return 'Select Person'
})

const activePickerSelectedId = computed(() => {
    if (activePickerTarget.value === 'parent') return newParentId.value || null
    if (activePickerTarget.value === 'partner') return newPartnerId.value || null
    if (activePickerTarget.value === 'child') return newChildId.value || null
    return null
})

function handlePickerConfirm(personId: string | null): void {
    const target = activePickerTarget.value
    activePickerTarget.value = null
    if (!personId || !target) return
    if (target === 'parent') newParentId.value = personId
    else if (target === 'partner') newPartnerId.value = personId
    else if (target === 'child') newChildId.value = personId
}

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

function openQuickAddModal(): void {
    quickAddName.value = ''
    quickAddError.value = null
    showQuickAddModal.value = true
}

function closeQuickAddModal(): void {
    if (quickAddSaving.value) return
    showQuickAddModal.value = false
    quickAddError.value = null
}

async function handleQuickAddPerson(): Promise<void> {
    const trimmed = quickAddName.value.trim()
    if (!trimmed) {
        quickAddError.value = 'Full Name is required.'
        return
    }
    quickAddSaving.value = true
    quickAddError.value = null
    try {
        const created = await createPerson({ displayName: trimmed })
        showQuickAddModal.value = false
        quickAddName.value = ''
        relError.value = null
        relNotice.value = `Added "${created.displayName}" — now available in Parent, Spouse, and Child pickers.`
    } catch (err) {
        quickAddError.value = err instanceof Error ? err.message : 'Failed to add person'
    } finally {
        quickAddSaving.value = false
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

                        <div class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                            <span>Living Status</span>
                            <div
                                class="flex flex-wrap items-center gap-1.5 pt-0.5"
                                role="radiogroup"
                                aria-label="Living Status"
                            >
                                <BaseButton
                                    v-for="opt in LIVING_STATUS_OPTIONS"
                                    :key="opt.value"
                                    :variant="form.livingStatus === opt.value ? 'primary' : 'secondary'"
                                    class="!rounded-full !px-3.5 !py-1.5 text-xs"
                                    :aria-pressed="form.livingStatus === opt.value"
                                    @click="form.livingStatus = opt.value"
                                >
                                    {{ opt.label }}
                                </BaseButton>
                            </div>
                        </div>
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
                            <span
                                v-if="isPersonFormDirty && isEditMode"
                                class="rounded-full bg-gemini-blue/15 px-2.5 py-1 text-xs font-medium text-gemini-blue"
                            >
                                Unsaved changes
                            </span>
                            <BaseButton variant="secondary" @click="emit('close')">
                                Cancel
                            </BaseButton>
                            <BaseButton
                                variant="primary"
                                type="submit"
                                :disabled="saving"
                                :class="isPersonFormDirty ? 'ring-2 ring-gemini-blue/30' : ''"
                            >
                                <Save class="h-4 w-4" />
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
                    <p
                        v-if="relNotice"
                        class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5 text-xs font-medium text-gemini-blue"
                    >
                        {{ relNotice }}
                    </p>

                    <!-- Quick Add Person Row (clearly separated from Delete Person above) -->
                    <div
                        class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gemini-border bg-gemini-surface px-4 py-3"
                    >
                        <div class="min-w-0">
                            <p class="text-sm font-semibold tracking-tight text-gemini-text">
                                Family Relationships
                            </p>
                            <p class="text-xs text-gemini-subtext">
                                Need to link a parent, spouse, or child who isn't in the tree yet?
                            </p>
                        </div>
                        <BaseButton variant="primary" @click="openQuickAddModal">
                            <UserPlus class="h-4 w-4" />
                            Add Person
                        </BaseButton>
                    </div>

                    <!-- Parents -->
                    <section class="flex flex-col gap-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                                Parents
                            </h3>
                            <span
                                v-if="newParentId"
                                class="rounded-full bg-gemini-blue/15 px-2.5 py-0.5 text-xs font-medium text-gemini-blue"
                            >
                                Ready — click Save Parent
                            </span>
                        </div>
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
                        <div
                            class="flex flex-wrap gap-2 rounded-2xl border p-2.5 transition-colors"
                            :class="newParentId
                                ? 'border-gemini-blue bg-gemini-blue/5'
                                : 'border-gemini-border bg-gemini-surface/50'"
                        >
                            <BaseButton
                                variant="secondary"
                                class="min-w-48 flex-1 !justify-start"
                                @click="activePickerTarget = 'parent'"
                            >
                                <Search class="h-4 w-4 shrink-0 text-gemini-subtext" />
                                <span class="truncate">{{ personLabelById(newParentId, 'Select parent…') }}</span>
                            </BaseButton>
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
                            <BaseButton
                                :variant="newParentId ? 'primary' : 'secondary'"
                                :disabled="!newParentId"
                                :class="newParentId ? 'ring-2 ring-gemini-blue/30' : ''"
                                @click="handleAddParent"
                            >
                                <Save class="h-4 w-4" />
                                Save Parent
                            </BaseButton>
                        </div>
                    </section>

                    <!-- Unions -->
                    <section class="flex flex-col gap-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                                Partners &amp; Unions
                            </h3>
                            <span
                                v-if="newPartnerId"
                                class="rounded-full bg-gemini-blue/15 px-2.5 py-0.5 text-xs font-medium text-gemini-blue"
                            >
                                Ready — click Save Union
                            </span>
                        </div>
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
                        <div
                            class="flex flex-col gap-2 rounded-2xl border p-2.5 transition-colors"
                            :class="newPartnerId
                                ? 'border-gemini-blue bg-gemini-blue/5'
                                : 'border-gemini-border bg-gemini-surface/50'"
                        >
                            <div class="grid grid-cols-1 gap-2 md:grid-cols-3">
                                <BaseButton
                                    variant="secondary"
                                    class="!justify-start md:col-span-2"
                                    @click="activePickerTarget = 'partner'"
                                >
                                    <Search class="h-4 w-4 shrink-0 text-gemini-subtext" />
                                    <span class="truncate">{{ personLabelById(newPartnerId, 'Select partner…') }}</span>
                                </BaseButton>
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
                                <BaseButton
                                    :variant="newPartnerId ? 'primary' : 'secondary'"
                                    :disabled="!newPartnerId"
                                    :class="newPartnerId ? 'ring-2 ring-gemini-blue/30' : ''"
                                    @click="handleAddUnion"
                                >
                                    <Save class="h-4 w-4" />
                                    Save Union
                                </BaseButton>
                            </div>
                        </div>
                    </section>

                    <!-- Children -->
                    <section class="flex flex-col gap-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                                Children
                            </h3>
                            <span
                                v-if="newChildId"
                                class="rounded-full bg-gemini-blue/15 px-2.5 py-0.5 text-xs font-medium text-gemini-blue"
                            >
                                Ready — click Save Child
                            </span>
                        </div>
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
                        <div
                            class="flex flex-wrap gap-2 rounded-2xl border p-2.5 transition-colors"
                            :class="newChildId
                                ? 'border-gemini-blue bg-gemini-blue/5'
                                : 'border-gemini-border bg-gemini-surface/50'"
                        >
                            <BaseButton
                                variant="secondary"
                                class="min-w-48 flex-1 !justify-start"
                                @click="activePickerTarget = 'child'"
                            >
                                <Search class="h-4 w-4 shrink-0 text-gemini-subtext" />
                                <span class="truncate">{{ personLabelById(newChildId, 'Select child…') }}</span>
                            </BaseButton>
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
                            <BaseButton
                                :variant="newChildId ? 'primary' : 'secondary'"
                                :disabled="!newChildId"
                                :class="newChildId ? 'ring-2 ring-gemini-blue/30' : ''"
                                @click="handleAddChild"
                            >
                                <Save class="h-4 w-4" />
                                Save Child
                            </BaseButton>
                        </div>
                    </section>

                    <!-- Life Events -->
                    <section class="flex flex-col gap-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                                Life Events
                            </h3>
                            <span
                                v-if="newEventTitle.trim()"
                                class="rounded-full bg-gemini-blue/15 px-2.5 py-0.5 text-xs font-medium text-gemini-blue"
                            >
                                Ready — click Save Event
                            </span>
                        </div>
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
                        <div
                            class="grid grid-cols-1 gap-2 rounded-2xl border p-2.5 transition-colors md:grid-cols-3"
                            :class="newEventTitle.trim()
                                ? 'border-gemini-blue bg-gemini-blue/5'
                                : 'border-gemini-border bg-gemini-surface/50'"
                        >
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
                            <BaseButton
                                :variant="newEventTitle.trim() ? 'primary' : 'secondary'"
                                :disabled="!newEventTitle.trim()"
                                :class="newEventTitle.trim() ? 'ring-2 ring-gemini-blue/30' : ''"
                                @click="handleAddEvent"
                            >
                                <Save class="h-4 w-4" />
                                Save Event
                            </BaseButton>
                        </div>
                    </section>
                </div>

                <!-- Searchable Person Picker Modal -->
                <GenealogyPersonPickerModal
                    v-if="activePickerTarget"
                    :title="activePickerTitle"
                    :people="otherPeople"
                    :selected-id="activePickerSelectedId"
                    @close="activePickerTarget = null"
                    @confirm="handlePickerConfirm"
                />

                <!-- Quick Add Person Modal -->
                <ModalShell
                    v-if="showQuickAddModal"
                    title="Quick Add Person"
                    @close="closeQuickAddModal"
                >
                    <template #header>
                        <div>
                            <h2 class="text-lg font-semibold tracking-tight text-gemini-text">
                                Quick Add Person
                            </h2>
                            <p class="mt-0.5 text-xs text-gemini-subtext">
                                Create a quick record so you can link them as a parent, spouse, or child right away.
                            </p>
                        </div>
                    </template>

                    <template #body>
                        <form class="flex flex-col gap-4" @submit.prevent="handleQuickAddPerson">
                            <p
                                v-if="quickAddError"
                                class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-2.5 text-sm font-medium text-gemini-purple"
                            >
                                {{ quickAddError }}
                            </p>

                            <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                                Full Name *
                                <BaseInput
                                    v-model="quickAddName"
                                    placeholder="e.g. Mary Elizabeth Park"
                                    required
                                />
                            </label>

                            <div class="flex items-center justify-end gap-2 pt-2">
                                <BaseButton
                                    variant="secondary"
                                    :disabled="quickAddSaving"
                                    @click="closeQuickAddModal"
                                >
                                    Cancel
                                </BaseButton>
                                <BaseButton
                                    variant="primary"
                                    type="submit"
                                    :disabled="quickAddSaving || !quickAddName.trim()"
                                >
                                    <UserPlus class="h-4 w-4" />
                                    {{ quickAddSaving ? 'Adding…' : 'Add Person' }}
                                </BaseButton>
                            </div>
                        </form>
                    </template>
                </ModalShell>
            </div>
        </template>
    </ModalShell>
</template>
