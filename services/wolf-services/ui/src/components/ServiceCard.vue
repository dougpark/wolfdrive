<script setup lang="ts">
import { computed } from 'vue'
import {
  Cpu,
  FileText,
  Play,
  RotateCw,
  Settings2,
  Square,
  AlertTriangle,
  Lock,
} from 'lucide-vue-next'
import type { ServiceStateSnapshot } from '../api'

const props = defineProps<{
  service: ServiceStateSnapshot
  busy: boolean
}>()

const emit = defineEmits<{
  start: [id: string]
  stop: [id: string]
  restart: [id: string]
  logs: [service: ServiceStateSnapshot]
  config: [service: ServiceStateSnapshot]
}>()

const statusClasses = computed(() => {
  switch (props.service.status) {
    case 'running':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200'
    case 'starting':
    case 'stopping':
      return 'bg-amber-50 text-amber-700 border-amber-200'
    case 'error':
      return 'bg-red-50 text-red-700 border-red-200'
    default:
      return 'bg-gemini-surface text-gemini-subtext border-gemini-border'
  }
})

const dotClasses = computed(() => {
  switch (props.service.status) {
    case 'running':
      return 'bg-emerald-500'
    case 'starting':
    case 'stopping':
      return 'bg-amber-500 animate-pulse'
    case 'error':
      return 'bg-red-500'
    default:
      return 'bg-gemini-subtext/50'
  }
})

const formattedUptime = computed(() => {
  const s = props.service.uptimeSeconds
  if (s === null) return '—'
  if (s < 60) return `${s}s`
  const mins = Math.floor(s / 60)
  if (mins < 60) return `${mins}m ${s % 60}s`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
})

const healthModel = computed(() => {
  const h = props.service.health
  if (!h) return null
  if (typeof h.model === 'string') return h.model
  if (typeof h.asr_model === 'string') return h.asr_model
  return null
})

const isRunningOrStarting = computed(
  () => props.service.status === 'running' || props.service.status === 'starting',
)
</script>

<template>
  <article
    class="bg-gemini-card border border-gemini-border rounded-3xl shadow-sm p-6 flex flex-col gap-5 hover:border-gemini-blue/60 transition-all"
  >
    <div class="flex items-start justify-between gap-4">
      <div class="min-w-0">
        <div class="flex items-center gap-2.5 flex-wrap">
          <h2 class="text-lg font-semibold tracking-tight text-gemini-text truncate">
            {{ service.name }}
          </h2>
          <span
            class="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border capitalize"
            :class="statusClasses"
          >
            <span class="w-2 h-2 rounded-full" :class="dotClasses" />
            {{ service.status }}
          </span>
        </div>
        <p v-if="service.description" class="text-sm text-gemini-subtext mt-1">
          {{ service.description }}
        </p>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <span
          v-if="service.resourceGroup"
          class="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-xl bg-gemini-surface text-gemini-purple border border-gemini-border uppercase"
        >
          <Cpu class="w-3.5 h-3.5" />
          {{ service.resourceGroup }}
        </span>
        <span
          v-if="service.port"
          class="text-xs font-mono px-2.5 py-1 rounded-xl bg-gemini-surface text-gemini-subtext border border-gemini-border"
        >
          :{{ service.port }}
        </span>
      </div>
    </div>

    <div
      v-if="service.restartRequired"
      class="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2"
    >
      <AlertTriangle class="w-4 h-4 shrink-0" />
      <span>Configuration updated while running — restart to apply changes.</span>
    </div>

    <div
      v-if="service.activeLease"
      class="flex items-center gap-2 text-xs text-gemini-sparkle bg-gemini-surface border border-gemini-blue/30 rounded-xl px-3.5 py-2"
    >
      <Lock class="w-4 h-4 shrink-0" />
      <span class="truncate">
        Busy lease held by <strong>{{ service.activeLease.owner }}</strong>
        <template v-if="service.queueLength > 0">
          · {{ service.queueLength }} waiting in queue
        </template>
      </span>
    </div>

    <div
      v-if="service.lastError"
      class="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2 break-words"
    >
      {{ service.lastError }}
    </div>

    <dl class="grid grid-cols-3 gap-3 bg-gemini-surface rounded-2xl p-4 text-xs">
      <div>
        <dt class="text-gemini-subtext">PID</dt>
        <dd class="font-mono font-medium text-gemini-text mt-0.5">
          {{ service.pid ?? '—' }}
        </dd>
      </div>
      <div>
        <dt class="text-gemini-subtext">Uptime</dt>
        <dd class="font-medium text-gemini-text mt-0.5">{{ formattedUptime }}</dd>
      </div>
      <div>
        <dt class="text-gemini-subtext">Idle Auto-Stop</dt>
        <dd class="font-medium text-gemini-text mt-0.5">
          {{ service.idleStopMinutes > 0 ? `${service.idleStopMinutes} min` : 'Disabled' }}
        </dd>
      </div>
      <div v-if="healthModel" class="col-span-3 pt-2 border-t border-gemini-border">
        <dt class="text-gemini-subtext">Active Model</dt>
        <dd class="font-mono text-gemini-text truncate mt-0.5">{{ healthModel }}</dd>
      </div>
    </dl>

    <div class="flex items-center justify-between gap-2 flex-wrap pt-1">
      <div class="flex items-center gap-2">
        <button
          v-if="!isRunningOrStarting"
          type="button"
          :disabled="busy"
          class="inline-flex items-center gap-1.5 bg-gemini-blue text-white px-4 py-2 rounded-full text-sm font-medium hover:opacity-90 disabled:opacity-50 transition-all cursor-pointer"
          @click="emit('start', service.id)"
        >
          <Play class="w-4 h-4" />
          {{ busy ? 'Starting…' : 'Start' }}
        </button>

        <template v-else>
          <button
            type="button"
            :disabled="busy"
            class="inline-flex items-center gap-1.5 bg-red-600 text-white px-4 py-2 rounded-full text-sm font-medium hover:opacity-90 disabled:opacity-50 transition-all cursor-pointer"
            @click="emit('stop', service.id)"
          >
            <Square class="w-3.5 h-3.5" />
            {{ busy ? 'Working…' : 'Stop' }}
          </button>

          <button
            type="button"
            :disabled="busy"
            class="inline-flex items-center gap-1.5 bg-gemini-surface text-gemini-text border border-gemini-border px-4 py-2 rounded-full text-sm font-medium hover:border-gemini-blue disabled:opacity-50 transition-all cursor-pointer"
            @click="emit('restart', service.id)"
          >
            <RotateCw class="w-4 h-4" :class="{ 'animate-spin': busy }" />
            Restart
          </button>
        </template>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 bg-gemini-card text-gemini-subtext border border-gemini-border px-3.5 py-2 rounded-xl text-sm font-medium hover:border-gemini-blue hover:text-gemini-text transition-all cursor-pointer"
          @click="emit('logs', service)"
        >
          <FileText class="w-4 h-4" />
          Logs
        </button>

        <button
          type="button"
          class="inline-flex items-center gap-1.5 bg-gemini-card text-gemini-subtext border border-gemini-border px-3.5 py-2 rounded-xl text-sm font-medium hover:border-gemini-blue hover:text-gemini-text transition-all cursor-pointer"
          @click="emit('config', service)"
        >
          <Settings2 class="w-4 h-4" />
          Config
        </button>
      </div>
    </div>
  </article>
</template>
