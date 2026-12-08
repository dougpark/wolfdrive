<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Copy, Check, RefreshCw, X } from 'lucide-vue-next'
import { wolfApi, type LogEntry, type ServiceStateSnapshot } from '../api'

const props = defineProps<{
  service: ServiceStateSnapshot
}>()

const emit = defineEmits<{
  close: []
}>()

const logs = ref<LogEntry[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const streamFilter = ref<'all' | 'stdout' | 'stderr' | 'system'>('all')
const autoRefresh = ref(true)
const copied = ref(false)
const logContainer = ref<HTMLElement | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

const filteredLogs = computed(() => {
  if (streamFilter.value === 'all') return logs.value
  return logs.value.filter((entry) => entry.stream === streamFilter.value)
})

async function fetchLogs(scrollToBottom = false): Promise<void> {
  try {
    const res = await wolfApi.getLogs(props.service.id, 400)
    logs.value = res.logs
    error.value = null
    if (scrollToBottom) {
      await nextTick()
      if (logContainer.value) {
        logContainer.value.scrollTop = logContainer.value.scrollHeight
      }
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to load logs'
  } finally {
    loading.value = false
  }
}

async function copyLogs(): Promise<void> {
  const text = filteredLogs.value
    .map((e) => `[${e.timestamp}] [${e.stream}] ${e.line}`)
    .join('\n')
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    // ignore clipboard errors
  }
}

function streamBadgeClass(stream: LogEntry['stream']): string {
  switch (stream) {
    case 'stderr':
      return 'text-red-400'
    case 'system':
      return 'text-sky-400'
    default:
      return 'text-emerald-400'
  }
}

watch(autoRefresh, (enabled) => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (enabled) {
    timer = setInterval(() => {
      void fetchLogs(true)
    }, 2000)
  }
})

onMounted(() => {
  void fetchLogs(true)
  if (autoRefresh.value) {
    timer = setInterval(() => {
      void fetchLogs(true)
    }, 2000)
  }
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
    @click.self="emit('close')"
  >
    <div
      class="bg-gemini-card border border-gemini-border rounded-3xl shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden"
    >
      <header class="px-6 py-4 border-b border-gemini-border flex items-center justify-between gap-4">
        <div>
          <h3 class="text-lg font-semibold tracking-tight text-gemini-text">
            {{ service.name }} — Logs
          </h3>
          <p class="text-xs text-gemini-subtext font-mono">{{ service.id }}</p>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-gemini-border text-xs font-medium text-gemini-subtext hover:border-gemini-blue hover:text-gemini-text cursor-pointer"
            @click="copyLogs"
          >
            <Check v-if="copied" class="w-3.5 h-3.5 text-emerald-600" />
            <Copy v-else class="w-3.5 h-3.5" />
            {{ copied ? 'Copied' : 'Copy' }}
          </button>

          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-gemini-border text-xs font-medium text-gemini-subtext hover:border-gemini-blue hover:text-gemini-text cursor-pointer"
            @click="fetchLogs(true)"
          >
            <RefreshCw class="w-3.5 h-3.5" />
            Refresh
          </button>

          <button
            type="button"
            aria-label="Close logs"
            class="p-1.5 rounded-xl text-gemini-subtext hover:bg-gemini-surface cursor-pointer"
            @click="emit('close')"
          >
            <X class="w-5 h-5" />
          </button>
        </div>
      </header>

      <div class="px-6 py-3 bg-gemini-surface border-b border-gemini-border flex items-center justify-between gap-3 flex-wrap text-xs">
        <div class="flex items-center gap-1.5">
          <button
            v-for="tab in (['all', 'stdout', 'stderr', 'system'] as const)"
            :key="tab"
            type="button"
            class="px-3 py-1 rounded-full font-medium capitalize transition-all cursor-pointer"
            :class="
              streamFilter === tab
                ? 'bg-gemini-blue text-white'
                : 'bg-gemini-card text-gemini-subtext border border-gemini-border hover:border-gemini-blue'
            "
            @click="streamFilter = tab"
          >
            {{ tab }}
          </button>
        </div>

        <label class="inline-flex items-center gap-2 text-gemini-subtext cursor-pointer select-none">
          <input v-model="autoRefresh" type="checkbox" class="rounded accent-gemini-blue" />
          Auto-refresh (2s)
        </label>
      </div>

      <div
        ref="logContainer"
        class="flex-1 overflow-auto bg-[#121417] text-slate-100 p-4 font-mono text-xs leading-relaxed"
      >
        <p v-if="loading" class="text-slate-400">Loading logs…</p>
        <p v-else-if="error" class="text-red-400">{{ error }}</p>
        <p v-else-if="filteredLogs.length === 0" class="text-slate-400">
          No log lines captured yet.
        </p>
        <div v-else class="space-y-0.5">
          <div v-for="entry in filteredLogs" :key="entry.seq" class="flex gap-2 whitespace-pre-wrap break-all">
            <span class="text-slate-500 shrink-0">{{ entry.timestamp.slice(11, 19) }}</span>
            <span class="uppercase w-14 shrink-0" :class="streamBadgeClass(entry.stream)">
              {{ entry.stream }}
            </span>
            <span class="text-slate-100">{{ entry.line }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
