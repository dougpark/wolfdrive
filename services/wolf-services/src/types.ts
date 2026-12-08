export type ServiceStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error'

export type ConfigFieldType = 'string' | 'number' | 'boolean'

export interface ConfigFieldSchema {
  type: ConfigFieldType
  label: string
  description?: string
  envKey?: string
  min?: number
  max?: number
  minLength?: number
  maxLength?: number
  enum?: string[]
}

export interface ServiceDefinition {
  id: string
  name: string
  description?: string
  cwd: string
  command: string
  args: string[]
  port?: number
  healthUrl?: string
  unloadUrl?: string
  resourceGroup?: string
  startupTimeoutMs?: number
  stopTimeoutMs?: number
  idleStopMinutes?: number
  envDefaults?: Record<string, string>
  secretEnvKeys?: string[]
  configSchema?: Record<string, ConfigFieldSchema>
}

export interface RegistryFile {
  services: ServiceDefinition[]
}

export type ConfigValue = string | number | boolean

export type ServiceOverrides = Record<string, ConfigValue>

export type OverridesFile = Record<string, ServiceOverrides>

export interface LogEntry {
  seq: number
  timestamp: string
  stream: 'stdout' | 'stderr' | 'system'
  line: string
}

export interface ServiceLease {
  leaseId: string
  serviceId: string
  owner: string
  acquiredAt: string
  expiresAt: string
}

export interface ServiceStateSnapshot {
  id: string
  name: string
  description: string | null
  status: ServiceStatus
  ready: boolean
  pid: number | null
  port: number | null
  resourceGroup: string | null
  startedAt: string | null
  uptimeSeconds: number | null
  lastExitCode: number | null
  lastExitSignal: string | null
  lastError: string | null
  health: Record<string, unknown> | null
  activeLease: ServiceLease | null
  queueLength: number
  idleStopMinutes: number
  restartRequired: boolean
}

export interface ServiceConfigResponse {
  id: string
  name: string
  values: Record<string, ConfigValue>
  defaults: Record<string, ConfigValue>
  schema: Record<string, ConfigFieldSchema>
  secretKeysPresent: Record<string, boolean>
  restartRequired: boolean
}

export interface GpuStatus {
  name: string
  memoryUsedMb: number
  memoryTotalMb: number
  utilizationPercent: number
}

export interface OllamaLoadedModel {
  name: string
  sizeMb: number
  sizeVramMb: number
  expiresAt: string | null
}

export interface DiskUsage {
  mount: string
  usedGb: number
  availGb: number
  totalGb: number
  usedPercent: number
}
