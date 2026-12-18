<script setup lang="ts">
import { ref } from 'vue'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { detectDefaultDeviceName } from '@/composables/useShare'
import { Laptop } from 'lucide-vue-next'

const props = defineProps<{
    initialName: string
    isFirstLaunch: boolean
}>()

const emit = defineEmits<{
    save: [name: string]
    close: []
}>()

const suggested = detectDefaultDeviceName()
const nameInput = ref(props.initialName || suggested)

function handleSubmit() {
    const value = nameInput.value.trim() || suggested
    emit('save', value)
}

function handleClose() {
    if (props.isFirstLaunch) {
        emit('save', nameInput.value.trim() || suggested)
        return
    }
    emit('close')
}
</script>

<template>
    <ModalShell :title="isFirstLaunch ? 'Welcome to Quick Share' : 'Change Device Name'" @close="handleClose">
        <template #header>
            <div class="flex items-center gap-3">
                <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-gemini-blue/10 text-gemini-blue">
                    <Laptop class="h-5 w-5" />
                </div>
                <div>
                    <h2 class="text-lg font-semibold tracking-tight text-gemini-text">
                        {{ isFirstLaunch ? 'Welcome to Quick Share' : 'Device Name' }}
                    </h2>
                    <p class="text-xs text-gemini-subtext">
                        Stored in this browser so others can see which device shared an item.
                    </p>
                </div>
            </div>
        </template>

        <template #body>
            <form class="flex flex-col gap-5" @submit.prevent="handleSubmit">
                <div class="flex flex-col gap-2">
                    <label for="share-device-name" class="text-sm font-medium text-gemini-text">
                        Your name or device
                    </label>
                    <BaseInput
                        id="share-device-name"
                        v-model="nameInput"
                        placeholder="e.g. Doug's MacBook, Windows Desktop"
                        autofocus
                    />
                    <p class="text-xs text-gemini-subtext">
                        Detected device: <span class="font-medium text-gemini-text">{{ suggested }}</span>
                    </p>
                </div>

                <div class="flex justify-end gap-3">
                    <BaseButton v-if="!isFirstLaunch" variant="secondary" @click="emit('close')">
                        Cancel
                    </BaseButton>
                    <BaseButton type="submit" variant="primary">
                        {{ isFirstLaunch ? 'Start Sharing' : 'Save Name' }}
                    </BaseButton>
                </div>
            </form>
        </template>
    </ModalShell>
</template>
