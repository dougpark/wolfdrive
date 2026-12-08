import type {
  ConfigValue,
  DiskUsage,
  GpuStatus,
  LogEntry,
  OllamaLoadedModel,
  ServiceConfigResponse,
  ServiceStateSnapshot,
} from '../../src/types'

export type {
  ConfigValue,
  DiskUsage,
  GpuStatus,
  LogEntry,
  OllamaLoadedModel,
  ServiceConfigResponse,
  ServiceStateSnapshot,
}

export interface HealthResponse {
  ok: boolean
  service: string
  uptimeSeconds: number
  services: Record<
    string,
    {
      status: string
      ready: boolean
      pid: number | null
      port: number | null
      busy: boolean
    }
  >
  gpu?: GpuStatus | null
  ollamaModels?: OllamaLoadedModel[]
  disks?: DiskUsage[]
}

const TOKEN_STORAGE_KEY = 'wolf_services_bearer_token'

export function getStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function setStoredToken(token: string): void {
  try {
    const trimmed = token.trim()
    if (trimmed) {
      localStorage.setItem(TOKEN_STORAGE_KEY, trimmed)
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY)
    }
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly details?: string[]
  readonly busyBy?: string

  constructor(message: string, status: number, extra?: { details?: string[]; busyBy?: string }) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = extra?.details
    this.busyBy = extra?.busyBy
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const token = getStoredToken()
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, { ...init, headers })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { error: text }
    }
  }

  if (!res.ok) {
    const message =
      typeof parsed.error === 'string' ? parsed.error : `Request failed (${res.status})`
    throw new ApiError(message, res.status, {
      details: Array.isArray(parsed.details) ? (parsed.details as string[]) : undefined,
      busyBy: typeof parsed.busyBy === 'string' ? parsed.busyBy : undefined,
    })
  }

  return parsed as T
}

export const wolfApi = {
  getHealth(telemetry = true): Promise<HealthResponse> {
    return requestJson<HealthResponse>(`/health?telemetry=${telemetry ? '1' : '0'}`)
  },
  listServices(refresh = false): Promise<{ services: ServiceStateSnapshot[] }> {
    return requestJson(`/api/v1/services?refresh=${refresh ? '1' : '0'}`)
  },
  startService(id: string): Promise<{ service: ServiceStateSnapshot }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/start?wait=true`, {
      method: 'POST',
    })
  },
  stopService(id: string): Promise<{ service: ServiceStateSnapshot }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    })
  },
  restartService(id: string): Promise<{ service: ServiceStateSnapshot }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/restart?wait=true`, {
      method: 'POST',
    })
  },
  getLogs(id: string, tail = 300): Promise<{ id: string; logs: LogEntry[] }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/logs?tail=${tail}`)
  },
  getConfig(id: string): Promise<{ config: ServiceConfigResponse }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/config`)
  },
  updateConfig(
    id: string,
    values: Record<string, ConfigValue>,
  ): Promise<{ config: ServiceConfigResponse }> {
    return requestJson(`/api/v1/services/${encodeURIComponent(id)}/config`, {
      method: 'PUT',
      body: JSON.stringify({ values }),
    })
  },
  reloadRegistry(): Promise<{ ok: boolean; serviceIds: string[] }> {
    return requestJson('/api/v1/reload', { method: 'POST' })
  },
}
