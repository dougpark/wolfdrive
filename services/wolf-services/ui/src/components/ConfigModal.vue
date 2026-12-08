<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { KeyRound, RotateCw, Save, X } from 'lucide-vue-next'
import {
  ApiError,
  wolfApi,
  type ConfigValue,
  type ServiceConfigResponse,
  type ServiceStateSnapshot,
} from '../api'

const props = defineProps<{
  service: ServiceStateSnapshot
}>()

const emit = defineEmits<{
  close: []
  saved: []
  restart: [id: string]
}>()

const config = ref<ServiceConfigResponse | null>(null)
const draft = ref<Record<string, ConfigValue>>({})
const loading = ref(true)
const saving = ref(false)
const error = ref<string | null>(null)
const errorDetails = ref<string[]>([])
const savedNotice = ref(false)

async function loadConfig(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const res = await wolfApi.getConfig(props.service.id)
    config.value = res.config
    draft.value = { ...res.config.values }
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to load configuration'
  } finally {
    loading.value = false
  }
}

async function saveConfig(): Promise<void> {
  if (!config.value) return
  saving.value = true
  error.value = null
  errorDetails.value = []
  savedNotice.value = false

  try {
    const payload: Record<string, ConfigValue> = {}
    for (const [key, field] of Object.entries(config.value.schema)) {
      const val = draft.value[key]
      if (field.type === 'number') {
        payload[key] = Number(val)
      } else if (field.type === 'boolean') {
        payload[key] = Boolean(val)
      } else {
        payload[key] = String(val ?? '')
      }
    }

    const res = await wolfApi.updateConfig(props.service.id, payload)
    config.value = res.config
    draft.value = { ...res.config.values }
    savedNotice.value = true
    emit('saved')
  } catch (err) {
    if (err instanceof ApiError) {
      error.value = err.message
      errorDetails.value = err.details ?? []
    } else {
      error.value = err instanceof Error ? err.message : 'Failed to save configuration'
    }
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void loadConfig()
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
    @click.self="emit('close')"
  >
    <div
      class="bg-gemini-card border border-gemini-border rounded-3xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
    >
      <header class="px-6 py-4 border-b border-gemini-border flex items-center justify-between gap-4">
        <div>
          <h3 class="text-lg font-semibold tracking-tight text-gemini-text">
            {{ service.name }} — Configuration
          </h3>
          <p class="text-xs text-gemini-subtext font-mono">{{ service.id }}</p>
        </div>

        <button
          type="button"
          aria-label="Close config"
          class="p-1.5 rounded-xl text-gemini-subtext hover:bg-gemini-surface cursor-pointer"
          @click="emit('close')"
        >
          <X class="w-5 h-5" />
        </button>
      </header>

      <div class="p-6 overflow-auto space-y-5">
        <p v-if="loading" class="text-sm text-gemini-subtext">Loading configuration…</p>

        <template v-else-if="config">
          <div
            v-if="error"
            class="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3.5 space-y-1"
          >
            <p class="font-medium">{{ error }}</p>
            <ul v-if="errorDetails.length > 0" class="list-disc pl-4">
              <li v-for="detail in errorDetails" :key="detail">{{ detail }}</li>
            </ul>
          </div>

          <div
            v-if="savedNotice"
            class="flex items-center justify-between gap-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3.5"
          >
            <span>
              Configuration saved.
              <template v-if="config.restartRequired">
                Restart the service to apply changes.
              </template>
            </span>
            <button
              v-if="config.restartRequired"
              type="button"
              class="inline-flex items-center gap-1 bg-gemini-blue text-white px-3 py-1.5 rounded-full font-medium hover:opacity-90 cursor-pointer shrink-0"
              @click="emit('restart', service.id); emit('close')"
            >
              <RotateCw class="w-3.5 h-3.5" />
              Restart Now
            </button>
          </div>

          <div
            v-if="Object.keys(config.secretKeysPresent).length > 0"
            class="bg-gemini-surface border border-gemini-border rounded-2xl p-4 space-y-2"
          >
            <div class="flex items-center gap-1.5 text-xs font-medium text-gemini-text">
              <KeyRound class="w-4 h-4 text-gemini-subtext" />
              Environment Secrets (read-only from host .env)
            </div>
            <div class="flex flex-wrap gap-2">
              <span
                v-for="(present, key) in config.secretKeysPresent"
                :key="key"
                class="text-xs font-mono px-2.5 py-1 rounded-full border"
                :class="
                  present
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                "
              >
                {{ key }}: {{ present ? 'configured' : 'missing' }}
              </span>
            </div>
          </div>

          <div v-if="Object.keys(config.schema).length === 0" class="text-sm text-gemini-subtext">
            No editable configuration fields defined for this service.
          </div>

          <form v-else class="space-y-4" @submit.prevent="saveConfig">
            <div
              v-for="(field, key) in config.schema"
              :key="key"
              class="space-y-1.5"
            >
              <label :for="`cfg-${key}`" class="block text-sm font-medium text-gemini-text">
                {{ field.label }}
              </label>
              <p v-if="field.description" class="text-xs text-gemini-subtext">
                {{ field.description }}
              </p>

              <select
                v-if="field.type === 'string' && field.enum"
                :id="`cfg-${key}`"
                v-model="draft[key]"
                class="w-full rounded-xl border border-gemini-border bg-gemini-bg px-3.5 py-2 text-sm text-gemini-text focus:outline-none focus:border-gemini-blue"
              >
                <option v-for="opt in field.enum" :key="opt" :value="opt">{{ opt }}</option>
              </select>

              <input
                v-else-if="field.type === 'string'"
                :id="`cfg-${key}`"
                v-model="draft[key]"
                type="text"
                class="w-full rounded-xl border border-gemini-border bg-gemini-bg px-3.5 py-2 text-sm font-mono text-gemini-text focus:outline-none focus:border-gemini-blue"
              />

              <input
                v-else-if="field.type === 'number'"
                :id="`cfg-${key}`"
                v-model.number="draft[key]"
                type="number"
                :min="field.min"
                :max="field.max"
                class="w-full rounded-xl border border-gemini-border bg-gemini-bg px-3.5 py-2 text-sm font-mono text-gemini-text focus:outline-none focus:border-gemini-blue"
              />

              <label
                v-else-if="field.type === 'boolean'"
                class="inline-flex items-center gap-2 text-sm text-gemini-text cursor-pointer"
              >
                <input
                  :id="`cfg-${key}`"
                  v-model="draft[key]"
                  type="checkbox"
                  class="rounded accent-gemini-blue"
                />
                Enabled
              </label>

              <p class="text-[11px] text-gemini-subtext font-mono">
                Default: {{ config.defaults[key] }}
                <template v-if="field.type === 'number' && field.min !== undefined && field.max !== undefined">
                  · Range: {{ field.min }}–{{ field.max }}
                </template>
              </p>
            </div>
          </form>
        </template>
      </div>

      <footer class="px-6 py-4 border-t border-gemini-border flex items-center justify-end gap-2">
        <button
          type="button"
          class="px-4 py-2 rounded-full border border-gemini-border text-sm font-medium text-gemini-subtext hover:border-gemini-blue hover:text-gemini-text cursor-pointer"
          @click="emit('close')"
        >
          Close
        </button>

        <button
          v-if="config && Object.keys(config.schema).length > 0"
          type="button"
          :disabled="saving"
          class="inline-flex items-center gap-1.5 bg-gemini-blue text-white px-5 py-2 rounded-full text-sm font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
          @click="saveConfig"
        >
          <Save class="w-4 h-4" />
          {{ saving ? 'Saving…' : 'Save Changes' }}
        </button>
      </footer>
    </div>
  </div>
</template>
