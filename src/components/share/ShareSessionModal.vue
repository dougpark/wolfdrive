<script setup lang="ts">
import { ref } from 'vue'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'

const props = defineProps<{
    mode: 'create' | 'rename'
    initialName?: string
}>()

const emit = defineEmits<{
    submit: [name: string]
    close: []
}>()

const nameInput = ref(props.initialName || '')

function handleSubmit() {
    if (props.mode === 'rename' && !nameInput.value.trim()) return
    emit('submit', nameInput.value.trim())
}
</script>

<template>
    <ModalShell :title="mode === 'create' ? 'New Named Session' : 'Rename Session'" @close="emit('close')">
        <template #body>
            <form class="flex flex-col gap-5" @submit.prevent="handleSubmit">
                <div class="flex flex-col gap-2">
                    <label for="share-session-name" class="text-sm font-medium text-gemini-text">
                        Session name
                    </label>
                    <BaseInput
                        id="share-session-name"
                        v-model="nameInput"
                        :placeholder="mode === 'create' ? 'e.g. Windows Setup, Tax Docs (optional)' : 'Enter session name'"
                        autofocus
                    />
                    <p v-if="mode === 'create'" class="text-xs text-gemini-subtext">
                        Each named session gets its own bookmarkable URL so you can come back to it later.
                    </p>
                </div>

                <div class="flex justify-end gap-3">
                    <BaseButton variant="secondary" @click="emit('close')">
                        Cancel
                    </BaseButton>
                    <BaseButton type="submit" variant="primary" :disabled="mode === 'rename' && !nameInput.trim()">
                        {{ mode === 'create' ? 'Create Session' : 'Save Name' }}
                    </BaseButton>
                </div>
            </form>
        </template>
    </ModalShell>
</template>
