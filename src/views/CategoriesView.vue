<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
    ArrowRight,
    Check,
    CornerDownRight,
    FolderCog,
    GitMerge,
    GripVertical,
    IndentDecrease,
    IndentIncrease,
    Pencil,
    Plus,
    RefreshCw,
    Sliders,
    Trash2,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import { useCategories } from '@/composables/useCategories'
import {
    computeDragReorder,
    computeIndentReorder,
    computeOutdentReorder,
    flattenCategoryTree,
} from '@/composables/categoryTree'
import { CATEGORY_ICON_OPTIONS, resolveCategoryIcon } from '@/config/libraryCategories'
import type { Category, CategoryRuleMatchType } from '@/types/media'

const router = useRouter()
const route = useRoute()
const {
    allCategories,
    isLoading,
    loadError,
    fetchCategories,
    createCategory,
    updateCategory,
    reorderCategories,
    deleteCategory,
    mergeCategory,
    createRule,
    deleteRule,
    applyRules,
} = useCategories()

// Create category form
const newName = ref('')
const newIcon = ref('folder')
const isCreating = ref(false)
const actionError = ref('')
const statusMessage = ref('')

// Inline edit category
const editingId = ref<string | null>(null)
const editingName = ref('')
const editingIcon = ref('folder')
const editingDefaultFilter = ref('')

// Delete confirmation
const deletingId = ref<string | null>(null)

// Drag-and-drop & hierarchy ordering
const isReordering = ref(false)
const draggingId = ref<string | null>(null)
const dragOverId = ref<string | null>(null)
const dragOverPosition = ref<'before' | 'after'>('before')

const flattenedCategories = computed(() => flattenCategoryTree(allCategories.value))

// Merge modal
const mergingSource = ref<Category | null>(null)
const mergeTargetId = ref('')
const isMerging = ref(false)

// Auto-categorization rule form
const ruleMatchType = ref<CategoryRuleMatchType>('path_contains')
const rulePattern = ref('')
const ruleCategoryId = ref('')
const isAddingRule = ref(false)
const isApplyingRules = ref(false)

const rulePlaceholder = computed(() => {
    if (ruleMatchType.value === 'path_contains') return 'applenotes, Scan2Archive, exports/mail'
    if (ruleMatchType.value === 'extension') return 'epub, pdf, mkv'
    return 'image/, video/, audio/'
})

function formatRulePattern(matchType: CategoryRuleMatchType, pattern: string): string {
    if (matchType === 'path_contains') return `/${pattern}/`
    if (matchType === 'extension') return `.${pattern}`
    return `${pattern}*`
}

const mergeTargets = computed(() =>
    flattenedCategories.value.filter((row) => row.category.id !== mergingSource.value?.id),
)

const allRules = computed(() =>
    allCategories.value
        .flatMap((cat) =>
            cat.rules.map((rule) => ({
                ...rule,
                categoryName: cat.name,
                categoryIcon: cat.icon,
            })),
        )
        .sort((a, b) => {
            const tierA = a.matchType === 'path_contains' ? 0 : 1
            const tierB = b.matchType === 'path_contains' ? 0 : 1
            return tierA - tierB || a.priority - b.priority || a.pattern.localeCompare(b.pattern)
        }),
)

async function handleCreateCategory() {
    const name = newName.value.trim()
    if (!name || isCreating.value) return
    actionError.value = ''
    statusMessage.value = ''
    isCreating.value = true
    try {
        const res = await createCategory({ name, icon: newIcon.value })
        if (res.error) {
            actionError.value = res.error
            return
        }
        newName.value = ''
        newIcon.value = 'folder'
        statusMessage.value = `Created category "${name}".`
    } finally {
        isCreating.value = false
    }
}

function startEdit(cat: Category) {
    editingId.value = cat.id
    editingName.value = cat.name
    editingIcon.value = cat.icon || 'folder'
    editingDefaultFilter.value = cat.defaultFilter ?? ''
    deletingId.value = null
}

async function confirmEdit() {
    if (!editingId.value) return
    const name = editingName.value.trim()
    if (!name) return
    actionError.value = ''
    const res = await updateCategory(editingId.value, {
        name,
        icon: editingIcon.value,
        defaultFilter: editingDefaultFilter.value.trim() || null,
    })
    if (res.error) {
        actionError.value = res.error
        return
    }
    editingId.value = null
}

async function confirmDelete(id: string) {
    actionError.value = ''
    const res = await deleteCategory(id)
    if (!res.ok) {
        actionError.value = res.error ?? 'Failed to delete category'
        return
    }
    deletingId.value = null
}

function openMergeModal(cat: Category) {
    mergingSource.value = cat
    mergeTargetId.value = allCategories.value.find((c) => c.id !== cat.id)?.id ?? ''
    actionError.value = ''
}

async function confirmMerge() {
    if (!mergingSource.value || !mergeTargetId.value || isMerging.value) return
    isMerging.value = true
    actionError.value = ''
    statusMessage.value = ''
    try {
        const sourceName = mergingSource.value.name
        const targetName = allCategories.value.find((c) => c.id === mergeTargetId.value)?.name ?? ''
        const res = await mergeCategory(mergingSource.value.id, mergeTargetId.value)
        if (!res.ok) {
            actionError.value = res.error ?? 'Failed to merge categories'
            return
        }
        mergingSource.value = null
        statusMessage.value = `Merged "${sourceName}" into "${targetName}".`
    } finally {
        isMerging.value = false
    }
}

async function handleCreateRule() {
    const pattern = rulePattern.value.trim()
    const categoryId = ruleCategoryId.value || allCategories.value[0]?.id || ''
    if (!pattern || !categoryId || isAddingRule.value) return
    actionError.value = ''
    statusMessage.value = ''
    isAddingRule.value = true
    try {
        const res = await createRule({
            categoryId,
            matchType: ruleMatchType.value,
            pattern,
        })
        if (res.error) {
            actionError.value = res.error
            return
        }
        rulePattern.value = ''
        statusMessage.value = 'Added auto-categorization rule.'
    } finally {
        isAddingRule.value = false
    }
}

async function handleDeleteRule(ruleId: string) {
    actionError.value = ''
    const res = await deleteRule(ruleId)
    if (!res.ok) actionError.value = res.error ?? 'Failed to delete rule'
}

async function handleApplyRules(scope: 'uncategorized' | 'non_manual') {
    if (isApplyingRules.value) return
    isApplyingRules.value = true
    actionError.value = ''
    statusMessage.value = ''
    try {
        const res = await applyRules(scope)
        if (!res.ok) {
            actionError.value = res.error ?? 'Failed to apply rules'
            return
        }
        statusMessage.value = `Updated ${res.updatedCount ?? 0} of ${res.evaluatedCount ?? 0} evaluated files.`
    } finally {
        isApplyingRules.value = false
    }
}

async function persistReorder(items: Array<{ id: string; parentId: string | null; sortOrder: number }> | null) {
    if (!items || isReordering.value) return
    isReordering.value = true
    actionError.value = ''
    try {
        const res = await reorderCategories(items)
        if (!res.ok) {
            actionError.value = res.error ?? 'Failed to save category order'
        }
    } finally {
        isReordering.value = false
    }
}

async function handleIndent(categoryId: string) {
    await persistReorder(computeIndentReorder(allCategories.value, categoryId))
}

async function handleOutdent(categoryId: string) {
    await persistReorder(computeOutdentReorder(allCategories.value, categoryId))
}

function handleDragStart(event: DragEvent, categoryId: string) {
    if (editingId.value === categoryId || isReordering.value) {
        event.preventDefault()
        return
    }
    draggingId.value = categoryId
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', categoryId)
    }
}

function handleDragOver(event: DragEvent, targetId: string) {
    if (!draggingId.value || draggingId.value === targetId) return
    event.preventDefault()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
    }
    const targetEl = event.currentTarget as HTMLElement | null
    if (!targetEl) return
    const rect = targetEl.getBoundingClientRect()
    const midpoint = rect.top + rect.height / 2
    dragOverId.value = targetId
    dragOverPosition.value = event.clientY < midpoint ? 'before' : 'after'
}

function handleDragLeave(event: DragEvent, targetId: string) {
    const current = event.currentTarget as HTMLElement | null
    const related = event.relatedTarget as Node | null
    if (current && related && current.contains(related)) return
    if (dragOverId.value === targetId) {
        dragOverId.value = null
    }
}

async function handleDrop(event: DragEvent, targetId: string) {
    event.preventDefault()
    const sourceId = draggingId.value || event.dataTransfer?.getData('text/plain') || null
    const position = dragOverPosition.value
    clearDragState()
    if (!sourceId || sourceId === targetId) return
    await persistReorder(computeDragReorder(allCategories.value, sourceId, targetId, position))
}

function clearDragState() {
    draggingId.value = null
    dragOverId.value = null
}

function viewCategory(slug: string) {
    router.push(`/categories/${encodeURIComponent(slug)}`)
}

onMounted(async () => {
    await fetchCategories(true)
    if (typeof route.query.edit === 'string') {
        const category = allCategories.value.find((cat) => cat.id === route.query.edit)
        if (category) startEdit(category)
    }
    if (!ruleCategoryId.value && allCategories.value.length > 0) {
        ruleCategoryId.value = allCategories.value[0]!.id
    }
})
</script>

<template>
    <div class="bg-gemini-bg text-gemini-text transition-colors duration-200">
        <main class="mx-auto w-full max-w-4xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
            <!-- Header -->
            <div class="flex items-center gap-3">
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gemini-surface">
                    <FolderCog class="h-5 w-5 text-gemini-blue" />
                </span>
                <div>
                    <h1 class="text-xl font-semibold tracking-tight text-gemini-text">Manage Categories</h1>
                    <p class="text-sm text-gemini-subtext">
                        Create, edit, merge, and delete library categories, and configure automatic folder-path and file-type rules.
                    </p>
                </div>
            </div>

            <p v-if="actionError || loadError" role="alert"
                class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
                {{ actionError || loadError }}
            </p>
            <p v-if="statusMessage"
                class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-3 text-sm text-gemini-blue">
                {{ statusMessage }}
            </p>

            <!-- Create Category -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm space-y-4">
                <h2 class="text-base font-semibold tracking-tight text-gemini-text">Create Category</h2>
                <form class="flex flex-col gap-3 sm:flex-row sm:items-center" @submit.prevent="handleCreateCategory">
                    <BaseInput v-model="newName" placeholder="Category name (e.g. Comics, Home Videos, Audiobooks)"
                        aria-label="New category name" class="flex-1" />
                    <select v-model="newIcon" aria-label="Category icon"
                        class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                        <option v-for="opt in CATEGORY_ICON_OPTIONS" :key="opt.key" :value="opt.key">
                            {{ opt.label }}
                        </option>
                    </select>
                    <BaseButton type="submit" variant="primary" :disabled="isCreating || !newName.trim()">
                        <Plus class="h-4 w-4" />
                        <span>Add Category</span>
                    </BaseButton>
                </form>
            </section>

            <!-- Categories List -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h2 class="text-base font-semibold tracking-tight text-gemini-text">Categories</h2>
                        <p class="text-xs text-gemini-subtext">
                            Drag the handle to set sidebar order, or indent a category to nest it under the category above it.
                        </p>
                    </div>
                    <span class="font-mono text-xs text-gemini-subtext">{{ allCategories.length }} total</span>
                </div>

                <div v-if="isLoading && !allCategories.length" class="space-y-2">
                    <div v-for="n in 5" :key="n" class="h-14 animate-pulse rounded-xl bg-gemini-surface"></div>
                </div>

                <div v-else-if="!allCategories.length"
                    class="rounded-2xl border border-dashed border-gemini-border p-8 text-center">
                    <p class="text-sm text-gemini-subtext">No categories yet. Create one above to organize your library.</p>
                </div>

                <div v-else class="divide-y divide-gemini-border rounded-2xl border border-gemini-border overflow-hidden">
                    <div v-for="row in flattenedCategories" :key="row.category.id"
                        :draggable="editingId !== row.category.id && !isReordering"
                        @dragstart="handleDragStart($event, row.category.id)"
                        @dragover="handleDragOver($event, row.category.id)"
                        @dragleave="handleDragLeave($event, row.category.id)"
                        @drop="handleDrop($event, row.category.id)"
                        @dragend="clearDragState"
                        class="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors"
                        :class="[
                            row.depth === 1 ? 'bg-gemini-surface/40 pl-10' : '',
                            draggingId === row.category.id ? 'opacity-40' : '',
                            dragOverId === row.category.id && dragOverPosition === 'before' ? 'border-t-2 border-t-gemini-blue' : '',
                            dragOverId === row.category.id && dragOverPosition === 'after' ? 'border-b-2 border-b-gemini-blue' : '',
                        ]">
                        <template v-if="editingId === row.category.id">
                            <BaseInput v-model="editingName" aria-label="Edit category name" class="min-w-40 flex-1"
                                @keydown.enter.prevent="confirmEdit" @keydown.esc="editingId = null" />
                            <select v-model="editingIcon" aria-label="Edit category icon"
                                class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                                <option v-for="opt in CATEGORY_ICON_OPTIONS" :key="opt.key" :value="opt.key">
                                    {{ opt.label }}
                                </option>
                            </select>
                            <BaseButton variant="primary" aria-label="Save category" @click="confirmEdit">
                                <Check class="h-4 w-4" />
                            </BaseButton>
                            <BaseButton aria-label="Cancel edit" @click="editingId = null">
                                <X class="h-4 w-4" />
                            </BaseButton>
                            <div class="w-full space-y-1">
                                <label :for="`default-filter-${row.category.id}`" class="text-sm font-medium text-gemini-text">Default view filter</label>
                                <BaseInput :id="`default-filter-${row.category.id}`" v-model="editingDefaultFilter"
                                    placeholder='e.g. -path:"/Attachments/" AND -path:"/images/"'
                                    @keydown.enter.prevent="confirmEdit" @keydown.esc="editingId = null" />
                                <p class="text-xs text-gemini-subtext">
                                    Uses search syntax; applies only to this category view. Leave blank for no default filter.
                                </p>
                            </div>
                        </template>

                        <template v-else>
                            <span
                                class="flex h-8 w-6 shrink-0 cursor-grab items-center justify-center rounded-lg text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text active:cursor-grabbing"
                                :title="`Drag to reorder ${row.category.name}`"
                                :aria-label="`Drag to reorder ${row.category.name}`">
                                <GripVertical class="h-4 w-4" />
                            </span>
                            <CornerDownRight v-if="row.depth === 1"
                                class="h-3.5 w-3.5 shrink-0 text-gemini-subtext" aria-hidden="true" />
                            <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gemini-surface">
                                <component :is="resolveCategoryIcon(row.category.icon)" class="h-4 w-4 text-gemini-blue" />
                            </span>
                            <button type="button"
                                class="min-w-0 flex-1 cursor-pointer truncate text-left text-sm font-medium text-gemini-text hover:text-gemini-blue"
                                @click="viewCategory(row.category.slug)">
                                {{ row.category.name }}
                            </button>
                            <span class="shrink-0 font-mono text-xs text-gemini-subtext">
                                {{ row.category.fileCount.toLocaleString() }} {{ row.category.fileCount === 1 ? 'file' : 'files' }}
                            </span>
                            <BaseButton v-if="row.depth === 0"
                                :disabled="!row.canIndent || isReordering"
                                aria-label="Make subcategory"
                                :title="row.hasChildren ? 'Categories with subcategories cannot be indented' : row.canIndent ? 'Indent as subcategory' : 'Move below another category to indent'"
                                @click="handleIndent(row.category.id)">
                                <IndentIncrease class="h-4 w-4" />
                            </BaseButton>
                            <BaseButton v-else
                                :disabled="isReordering"
                                aria-label="Move to top level"
                                title="Outdent to top level"
                                @click="handleOutdent(row.category.id)">
                                <IndentDecrease class="h-4 w-4" />
                            </BaseButton>
                            <BaseButton aria-label="Edit category" title="Edit category" @click="startEdit(row.category)">
                                <Pencil class="h-4 w-4" />
                            </BaseButton>
                            <BaseButton v-if="allCategories.length > 1" aria-label="Merge category"
                                title="Merge into another category" @click="openMergeModal(row.category)">
                                <GitMerge class="h-4 w-4" />
                            </BaseButton>
                            <BaseButton v-if="deletingId !== row.category.id" aria-label="Delete category" title="Delete category"
                                @click="deletingId = row.category.id">
                                <Trash2 class="h-4 w-4" />
                            </BaseButton>
                            <template v-else>
                                <span class="text-xs text-gemini-subtext">Delete?</span>
                                <BaseButton variant="primary" @click="confirmDelete(row.category.id)">Yes</BaseButton>
                                <BaseButton @click="deletingId = null">No</BaseButton>
                            </template>
                        </template>
                    </div>
                </div>
            </section>

            <!-- Auto-Categorization Rules -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm space-y-5">
                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div class="flex items-center gap-2.5">
                        <Sliders class="h-5 w-5 text-gemini-blue" />
                        <div>
                            <h2 class="text-base font-semibold tracking-tight text-gemini-text">Auto-Categorization Rules</h2>
                            <p class="text-xs text-gemini-subtext">
                                Folder path rules match exact folder names (case-insensitive) and take priority over folder defaults and file-type rules. Applied on every manual or scheduled rescan without overwriting manual categories.
                            </p>
                        </div>
                    </div>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton :disabled="isApplyingRules" @click="handleApplyRules('uncategorized')">
                            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isApplyingRules }" />
                            <span>Apply to Uncategorized</span>
                        </BaseButton>
                        <BaseButton :disabled="isApplyingRules" @click="handleApplyRules('non_manual')">
                            <span>Re-apply All Auto</span>
                        </BaseButton>
                    </div>
                </div>

                <!-- Add Rule Form -->
                <form class="grid grid-cols-1 gap-3 rounded-2xl border border-gemini-border bg-gemini-surface p-4 sm:grid-cols-12"
                    @submit.prevent="handleCreateRule">
                    <select v-model="ruleMatchType" aria-label="Rule match type"
                        class="sm:col-span-3 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                        <option value="path_contains">Folder path (e.g. applenotes)</option>
                        <option value="extension">Extension (e.g. epub)</option>
                        <option value="mime_prefix">MIME prefix (e.g. image/)</option>
                    </select>
                    <BaseInput v-model="rulePattern" :placeholder="rulePlaceholder"
                        aria-label="Rule pattern" class="sm:col-span-4" />
                    <select v-model="ruleCategoryId" aria-label="Target category"
                        class="sm:col-span-3 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                        <option v-for="row in flattenedCategories" :key="row.category.id" :value="row.category.id">
                            {{ row.depth === 1 ? `↳ ${row.category.name}` : row.category.name }}
                        </option>
                    </select>
                    <BaseButton type="submit" variant="primary" class="sm:col-span-2"
                        :disabled="isAddingRule || !rulePattern.trim() || !allCategories.length">
                        <Plus class="h-4 w-4" />
                        <span>Add Rule</span>
                    </BaseButton>
                </form>

                <!-- Rules List -->
                <div v-if="!allRules.length"
                    class="rounded-2xl border border-dashed border-gemini-border p-6 text-center text-sm text-gemini-subtext">
                    No auto-categorization rules configured. Add rules above or set default categories per folder in Settings.
                </div>

                <div v-else class="divide-y divide-gemini-border rounded-2xl border border-gemini-border">
                    <div v-for="rule in allRules" :key="rule.id" class="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                        <div class="flex min-w-0 items-center gap-3">
                            <span class="rounded-lg bg-gemini-surface px-2.5 py-1 font-mono text-xs text-gemini-text">
                                {{ formatRulePattern(rule.matchType, rule.pattern) }}
                            </span>
                            <ArrowRight class="h-3.5 w-3.5 shrink-0 text-gemini-subtext" />
                            <span class="flex items-center gap-2 font-medium text-gemini-text">
                                <component :is="resolveCategoryIcon(rule.categoryIcon)" class="h-4 w-4 text-gemini-blue" />
                                {{ rule.categoryName }}
                            </span>
                        </div>
                        <div class="flex items-center gap-3">
                            <span class="font-mono text-xs text-gemini-subtext">
                                {{ rule.matchType === 'path_contains' ? 'folder · ' : '' }}priority {{ rule.priority }}
                            </span>
                            <BaseButton aria-label="Delete rule" title="Delete rule" @click="handleDeleteRule(rule.id)">
                                <Trash2 class="h-4 w-4" />
                            </BaseButton>
                        </div>
                    </div>
                </div>
            </section>
        </main>

        <!-- Merge Category Modal -->
        <ModalShell v-if="mergingSource" :title="`Merge '${mergingSource.name}'`" @close="mergingSource = null">
            <template #body>
                <div class="space-y-4">
                    <p class="text-sm leading-relaxed text-gemini-subtext">
                        All {{ mergingSource.fileCount.toLocaleString() }} file(s), folder defaults, and file-type rules
                        assigned to <strong class="text-gemini-text">{{ mergingSource.name }}</strong> will be moved into
                        the target category, and <strong class="text-gemini-text">{{ mergingSource.name }}</strong> will be deleted.
                    </p>
                    <div class="space-y-1.5">
                        <label for="merge-target" class="block text-sm font-medium text-gemini-text">Target category</label>
                        <select id="merge-target" v-model="mergeTargetId"
                            class="w-full rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                            <option v-for="row in mergeTargets" :key="row.category.id" :value="row.category.id">
                                {{ row.depth === 1 ? `↳ ${row.category.name}` : row.category.name }} ({{ row.category.fileCount.toLocaleString() }} files)
                            </option>
                        </select>
                    </div>
                    <div class="flex justify-end gap-3 pt-2">
                        <BaseButton @click="mergingSource = null">Cancel</BaseButton>
                        <BaseButton variant="primary" :disabled="isMerging || !mergeTargetId" @click="confirmMerge">
                            <GitMerge class="h-4 w-4" />
                            <span>{{ isMerging ? 'Merging…' : 'Merge Categories' }}</span>
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </div>
</template>
