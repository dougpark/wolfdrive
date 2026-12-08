<script setup lang="ts">
import { ref } from 'vue'
import {
    AlertTriangle,
    Bold,
    Code,
    Eye,
    FileText,
    Heading,
    Image as ImageIcon,
    Info,
    Italic,
    LayoutGrid,
    Link as LinkIcon,
    List,
    ListTodo,
    MessageSquareQuote,
    OctagonAlert,
    StickyNote,
    Table as TableIcon,
    Underline,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import type { MarkdownCommand } from '@/services/genealogyMarkdown'

defineProps<{
    showPreview: boolean
}>()

const emit = defineEmits<{
    command: [name: MarkdownCommand]
    togglePreview: []
    insertText: [text: string]
}>()

const isCalloutMenuOpen = ref(false)

const SNIPPETS_STORAGE_KEY = 'wolfdrive.genealogy.snippets'
const DEFAULT_SNIPPETS = '::: info\nFamily memory note...\n:::'
const isSnippetsOpen = ref(false)
const snippets = ref(
    typeof localStorage !== 'undefined'
        ? (localStorage.getItem(SNIPPETS_STORAGE_KEY) ?? DEFAULT_SNIPPETS)
        : DEFAULT_SNIPPETS,
)
const snippetsBox = ref<HTMLTextAreaElement | null>(null)
const copied = ref(false)

function saveSnippets(): void {
    if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SNIPPETS_STORAGE_KEY, snippets.value)
    }
}

function snippetText(): string {
    const box = snippetsBox.value
    if (box && box.selectionStart !== box.selectionEnd) {
        return box.value.slice(box.selectionStart, box.selectionEnd)
    }
    return snippets.value
}

async function copySnippet(): Promise<void> {
    await navigator.clipboard.writeText(snippetText())
    copied.value = true
    setTimeout(() => {
        copied.value = false
    }, 1500)
}

function insertSnippet(): void {
    emit('insertText', snippetText())
    isSnippetsOpen.value = false
}

const buttons: Array<{ name: MarkdownCommand; label: string; icon: unknown }> = [
    { name: 'bold', label: 'Bold', icon: Bold },
    { name: 'italic', label: 'Italic', icon: Italic },
    { name: 'underline', label: 'Underline', icon: Underline },
    { name: 'heading', label: 'Heading (H1 → H2 → H3 → plain)', icon: Heading },
    { name: 'code', label: 'Code', icon: Code },
    { name: 'link', label: 'Link', icon: LinkIcon },
    { name: 'image', label: 'Image', icon: ImageIcon },
    { name: 'table', label: 'Table', icon: TableIcon },
    { name: 'bullet', label: 'Bullet list', icon: List },
    { name: 'checklist', label: 'Checklist', icon: ListTodo },
]

function selectCallout(type: 'info' | 'warning' | 'danger' | 'document'): void {
    isCalloutMenuOpen.value = false
    emit('command', `callout-${type}`)
}
</script>

<template>
    <div
        class="flex flex-wrap items-center gap-1 rounded-xl border border-gemini-border bg-gemini-surface p-2"
        role="toolbar"
        aria-label="Markdown formatting"
    >
        <BaseButton
            v-for="btn in buttons"
            :key="btn.name"
            variant="secondary"
            :title="btn.label"
            :aria-label="btn.label"
            class="h-9 w-9 !px-0 !py-0"
            @click="emit('command', btn.name)"
        >
            <component :is="btn.icon" class="h-4 w-4 shrink-0" />
        </BaseButton>

        <div class="mx-1 h-5 w-px bg-gemini-border" aria-hidden="true" />

        <!-- Callout Dropdown -->
        <div class="relative">
            <BaseButton
                variant="secondary"
                title="Insert Callout Box"
                aria-label="Insert Callout Box"
                :aria-expanded="isCalloutMenuOpen"
                class="h-9 w-9 !px-0 !py-0"
                @click="isCalloutMenuOpen = !isCalloutMenuOpen"
            >
                <MessageSquareQuote class="h-4 w-4 shrink-0" />
            </BaseButton>

            <div
                v-if="isCalloutMenuOpen"
                class="absolute left-0 top-full z-30 mt-1 flex w-48 flex-col gap-1 rounded-xl border border-gemini-border bg-gemini-card p-1.5 shadow-sm"
            >
                <BaseButton
                    variant="secondary"
                    class="w-full justify-start border-0 text-xs"
                    @click="selectCallout('info')"
                >
                    <Info class="h-3.5 w-3.5 text-gemini-blue" />
                    Info Box
                </BaseButton>
                <BaseButton
                    variant="secondary"
                    class="w-full justify-start border-0 text-xs"
                    @click="selectCallout('warning')"
                >
                    <AlertTriangle class="h-3.5 w-3.5 text-gemini-purple" />
                    Note / Caution
                </BaseButton>
                <BaseButton
                    variant="secondary"
                    class="w-full justify-start border-0 text-xs"
                    @click="selectCallout('danger')"
                >
                    <OctagonAlert class="h-3.5 w-3.5 text-gemini-purple" />
                    Correction
                </BaseButton>
                <BaseButton
                    variant="secondary"
                    class="w-full justify-start border-0 text-xs"
                    @click="selectCallout('document')"
                >
                    <FileText class="h-3.5 w-3.5 text-gemini-sparkle" />
                    Document Card
                </BaseButton>
            </div>
        </div>

        <!-- Image Row -->
        <BaseButton
            variant="secondary"
            title="Insert Image Row (::: row)"
            aria-label="Insert Image Row"
            class="h-9 w-9 !px-0 !py-0"
            @click="emit('command', 'row')"
        >
            <LayoutGrid class="h-4 w-4 shrink-0" />
        </BaseButton>

        <!-- Snippets Scratchpad -->
        <div class="relative">
            <BaseButton
                :variant="isSnippetsOpen ? 'primary' : 'secondary'"
                title="Snippets scratchpad"
                aria-label="Snippets scratchpad"
                :aria-expanded="isSnippetsOpen"
                class="h-9 w-9 !px-0 !py-0"
                @click="isSnippetsOpen = !isSnippetsOpen"
            >
                <StickyNote class="h-4 w-4 shrink-0" />
            </BaseButton>

            <div
                v-if="isSnippetsOpen"
                class="absolute left-0 top-full z-30 mt-1 w-80 rounded-2xl border border-gemini-border bg-gemini-card p-3 shadow-sm"
            >
                <div class="mb-2 flex items-center justify-between gap-2">
                    <p class="text-xs font-medium text-gemini-subtext">
                        Snippets — select text or insert all
                    </p>
                    <BaseButton
                        variant="secondary"
                        aria-label="Close snippets"
                        class="h-7 w-7 !px-0 !py-0"
                        @click="isSnippetsOpen = false"
                    >
                        <X class="h-3.5 w-3.5 shrink-0" />
                    </BaseButton>
                </div>
                <textarea
                    ref="snippetsBox"
                    v-model="snippets"
                    rows="5"
                    spellcheck="false"
                    aria-label="Snippets"
                    class="w-full rounded-xl border border-gemini-border bg-gemini-surface p-2 font-mono text-xs text-gemini-text focus:border-gemini-blue focus:outline-none"
                    @input="saveSnippets"
                />
                <div class="mt-2 flex justify-end gap-2">
                    <BaseButton variant="secondary" @click="copySnippet">
                        {{ copied ? 'Copied' : 'Copy' }}
                    </BaseButton>
                    <BaseButton variant="primary" @click="insertSnippet">
                        Insert
                    </BaseButton>
                </div>
            </div>
        </div>

        <!-- Preview Toggle -->
        <div class="ml-auto">
            <BaseButton
                :variant="showPreview ? 'primary' : 'secondary'"
                :aria-pressed="showPreview"
                @click="emit('togglePreview')"
            >
                <Eye class="h-4 w-4" />
                Preview
            </BaseButton>
        </div>
    </div>
</template>
