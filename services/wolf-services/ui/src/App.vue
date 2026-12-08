<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  Activity,
  Cpu,
  HardDrive,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Server,
} from 'lucide-vue-next'
import {
  ApiError,
  getStoredToken,
  setStoredToken,
  wolfApi,
  type HealthResponse,
  type ServiceStateSnapshot,
} from './api'
import ConfigModal from './components/ConfigModal.vue'
import LogModal from './components/LogModal.vue'
import ServiceCard from './components/ServiceCard.vue'

const services = ref<ServiceStateSnapshot[]>([])
const health = ref<HealthResponse | null>(null)
const busyIds = ref<Record<string, boolean>>({})
const loading = ref(true)
const refreshing = ref(false)
const bannerError = ref<string | null>(null)

const activeLogService = ref<ServiceStateSnapshot | null>(null)
const activeConfigService = ref<ServiceStateSnapshot | null>(null)

const showTokenPrompt = ref(false)
const tokenInput = ref(getStoredToken())
const hasToken = ref(Boolean(getStoredToken()))

let pollTimer: ReturnType<typeof setInterval> | null = null

const vramPercent = computed(() => {
  const gpu = health.value?.gpu
  if (!gpu || !gpu.memoryTotalMb) return 0
  return Math.min(100, Math.round((gpu.memoryUsedMb / gpu.memoryTotalMb) * 100))
})

const runningCount = computed(
  () => services.value.filter((s) => s.status === 'running').length,
)

const daemonUptime = computed(() => {
  const s = health.value?.uptimeSeconds
  if (s === undefined) return '—'
  if (s < 60) return `${s}s`
  const mins = Math.floor(s / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
})

async function fetchAll(refreshHealth = false): Promise<void> {
  refreshing.value = true
  try {
    const [healthRes, servicesRes] = await Promise.all([
      wolfApi.getHealth(true),
      wolfApi.listServices(refreshHealth),
    ])
    health.value = healthRes
    services.value = servicesRes.services
    bannerError.value = null
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      bannerError.value = 'Authentication required — set your Bearer token to manage services.'
      showTokenPrompt.value = true
    } else {
      bannerError.value = err instanceof Error ? err.message : 'Unable to reach WolfServices'
    }
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

async function runAction(id: string, action: 'start' | 'stop' | 'restart'): Promise<void> {
  busyIds.value = { ...busyIds.value, [id]: true }
  bannerError.value = null
  try {
    if (action === 'start') {
      await wolfApi.startService(id)
    } else if (action === 'stop') {
      await wolfApi.stopService(id)
    } else {
      await wolfApi.restartService(id)
    }
    await fetchAll(true)
  } catch (err) {
    bannerError.value = err instanceof Error ? err.message : `Failed to ${action} ${id}`
    await fetchAll(false)
  } finally {
    busyIds.value = { ...busyIds.value, [id]: false }
  }
}

async function reloadRegistry(): Promise<void> {
  refreshing.value = true
  bannerError.value = null
  try {
    await wolfApi.reloadRegistry()
    await fetchAll(true)
  } catch (err) {
    bannerError.value = err instanceof Error ? err.message : 'Failed to reload registry'
  } finally {
    refreshing.value = false
  }
}

function formatDiskSize(gb: number): string {
  if (gb >= 1024) {
    return `${(gb / 1024).toFixed(1)} TB`
  }
  return `${Math.round(gb)} GB`
}

function diskChipClass(percent: number): string {
  if (percent >= 90) return 'bg-red-50 text-red-700 border-red-200'
  if (percent >= 80) return 'bg-amber-50 text-amber-800 border-amber-200'
  return 'bg-gemini-surface text-gemini-text border-gemini-border'
}

function saveToken(): void {
  setStoredToken(tokenInput.value)
  hasToken.value = Boolean(tokenInput.value.trim())
  showTokenPrompt.value = false
  void fetchAll(true)
}

onMounted(() => {
  void fetchAll(true)
  pollTimer = setInterval(() => {
    void fetchAll(false)
  }, 5000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <div class="min-h-screen bg-gemini-surface text-gemini-text">
    <div class="max-w-6xl mx-auto p-6 sm:p-8 space-y-6">
      <header class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div class="flex items-center gap-3.5">
          <div
            class="w-11 h-11 rounded-2xl bg-gemini-blue text-white flex items-center justify-center shadow-sm"
          >
            <Server class="w-5 h-5" />
          </div>
          <div>
            <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
              WolfServices
            </h1>
            <p class="text-sm text-gemini-subtext">
              Host GPU &amp; worker orchestrator · {{ runningCount }} / {{ services.length }} running · daemon up {{ daemonUptime }}
            </p>
          </div>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 bg-gemini-card border border-gemini-border px-4 py-2 rounded-full text-sm font-medium text-gemini-subtext hover:border-gemini-blue hover:text-gemini-text transition-all cursor-pointer"
            @click="showTokenPrompt = !showTokenPrompt"
          >
            <KeyRound class="w-4 h-4" />
            {{ hasToken ? 'Token Set' : 'Auth Token' }}
          </button>

          <button
            type="button"
            :disabled="refreshing"
            class="inline-flex items-center gap-1.5 bg-gemini-card border border-gemini-border px-4 py-2 rounded-full text-sm font-medium text-gemini-subtext hover:border-gemini-blue hover:text-gemini-text disabled:opacity-50 transition-all cursor-pointer"
            @click="reloadRegistry"
          >
            <RotateCcw class="w-4 h-4" />
            Reload Registry
          </button>

          <button
            type="button"
            :disabled="refreshing"
            class="inline-flex items-center gap-1.5 bg-gemini-blue text-white px-5 py-2 rounded-full text-sm font-medium hover:opacity-90 disabled:opacity-50 transition-all cursor-pointer"
            @click="fetchAll(true)"
          >
            <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': refreshing }" />
            Refresh
          </button>
        </div>
      </header>

      <section
        v-if="showTokenPrompt"
        class="bg-gemini-card border border-gemini-border rounded-3xl shadow-sm p-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
      >
        <input
          v-model="tokenInput"
          type="password"
          placeholder="Optional WOLF_SERVICES_TOKEN (leave blank if auth disabled)"
          class="flex-1 rounded-xl border border-gemini-border bg-gemini-bg px-4 py-2 text-sm focus:outline-none focus:border-gemini-blue"
          @keydown.enter="saveToken"
        />
        <button
          type="button"
          class="bg-gemini-blue text-white px-5 py-2 rounded-full text-sm font-medium hover:opacity-90 cursor-pointer"
          @click="saveToken"
        >
          Save Token
        </button>
      </section>

      <div
        v-if="bannerError"
        class="bg-red-50 border border-red-200 text-red-700 rounded-2xl px-4 py-3 text-sm"
      >
        {{ bannerError }}
      </div>

      <section
        v-if="health?.gpu || (health?.ollamaModels && health.ollamaModels.length > 0) || (health?.disks && health.disks.length > 0)"
        class="bg-gemini-card border border-gemini-border rounded-3xl shadow-sm p-6 space-y-5"
      >
        <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div v-if="health?.gpu" class="space-y-2.5">
            <div class="flex items-center justify-between text-sm">
              <span class="inline-flex items-center gap-2 font-medium text-gemini-text">
                <Cpu class="w-4 h-4 text-gemini-purple" />
                {{ health.gpu.name }}
              </span>
              <span class="font-mono text-xs text-gemini-subtext">
                {{ health.gpu.memoryUsedMb }} / {{ health.gpu.memoryTotalMb }} MB ({{ vramPercent }}%) · GPU {{ health.gpu.utilizationPercent }}%
              </span>
            </div>
            <div class="h-2.5 bg-gemini-surface rounded-full overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="vramPercent > 85 ? 'bg-red-500' : vramPercent > 60 ? 'bg-amber-500' : 'bg-gemini-blue'"
                :style="{ width: `${vramPercent}%` }"
              />
            </div>
          </div>

          <div class="space-y-2">
            <div class="flex items-center gap-2 text-sm font-medium text-gemini-text">
              <Activity class="w-4 h-4 text-gemini-sparkle" />
              Ollama Loaded Models
            </div>
            <div
              v-if="health?.ollamaModels && health.ollamaModels.length > 0"
              class="flex flex-wrap gap-2"
            >
              <span
                v-for="model in health.ollamaModels"
                :key="model.name"
                class="text-xs font-mono px-3 py-1 rounded-full bg-gemini-surface border border-gemini-border text-gemini-text"
              >
                {{ model.name }} ({{ model.sizeVramMb }} MB VRAM)
              </span>
            </div>
            <p v-else class="text-xs text-gemini-subtext">
              No Ollama models currently resident in VRAM.
            </p>
          </div>
        </div>

        <div
          v-if="health?.disks && health.disks.length > 0"
          class="pt-4 border-t border-gemini-border flex items-center gap-2.5 flex-wrap"
        >
          <span class="inline-flex items-center gap-1.5 text-xs font-medium text-gemini-subtext mr-1">
            <HardDrive class="w-3.5 h-3.5" />
            Storage
          </span>
          <span
            v-for="disk in health.disks"
            :key="disk.mount"
            :title="`${disk.mount}: ${formatDiskSize(disk.usedGb)} used / ${formatDiskSize(disk.totalGb)} total (${formatDiskSize(disk.availGb)} free)`"
            class="inline-flex items-center gap-2 text-xs font-mono px-3 py-1 rounded-full border"
            :class="diskChipClass(disk.usedPercent)"
          >
            <span class="font-semibold">{{ disk.mount }}</span>
            <span>{{ disk.usedPercent }}% full</span>
            <span class="opacity-70">({{ formatDiskSize(disk.availGb) }} free)</span>
          </span>
        </div>
      </section>

      <main>
        <div
          v-if="loading"
          class="bg-gemini-card border border-gemini-border rounded-3xl p-8 text-center text-sm text-gemini-subtext"
        >
          Loading managed services…
        </div>

        <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ServiceCard
            v-for="svc in services"
            :key="svc.id"
            :service="svc"
            :busy="Boolean(busyIds[svc.id])"
            @start="(id) => runAction(id, 'start')"
            @stop="(id) => runAction(id, 'stop')"
            @restart="(id) => runAction(id, 'restart')"
            @logs="(s) => (activeLogService = s)"
            @config="(s) => (activeConfigService = s)"
          />
        </div>
      </main>
    </div>

    <LogModal
      v-if="activeLogService"
      :service="activeLogService"
      @close="activeLogService = null"
    />

    <ConfigModal
      v-if="activeConfigService"
      :service="activeConfigService"
      @close="activeConfigService = null"
      @saved="fetchAll(false)"
      @restart="(id) => runAction(id, 'restart')"
    />
  </div>
</template>
