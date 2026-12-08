import { randomUUID } from 'node:crypto'
import type { Subprocess } from 'bun'
import { ConfigStore } from './configStore'
import { ServiceLogBuffer } from './logs'
import type {
  ConfigValue,
  LogEntry,
  ServiceConfigResponse,
  ServiceDefinition,
  ServiceLease,
  ServiceStateSnapshot,
  ServiceStatus,
} from './types'

export class ServiceNotFoundError extends Error {
  constructor(id: string) {
    super(`Service "${id}" not found`)
    this.name = 'ServiceNotFoundError'
  }
}

export class ServiceConflictError extends Error {
  readonly busyBy: string
  readonly owner: string
  readonly acquiredAt: string
  readonly expiresAt: string
  readonly queueLength: number

  constructor(lease: ServiceLease, queueLength: number) {
    super(
      `Resource group is currently busy with "${lease.serviceId}" (owner: ${lease.owner}, expires: ${lease.expiresAt})`,
    )
    this.name = 'ServiceConflictError'
    this.busyBy = lease.serviceId
    this.owner = lease.owner
    this.acquiredAt = lease.acquiredAt
    this.expiresAt = lease.expiresAt
    this.queueLength = queueLength
  }
}

export class ServiceTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ServiceTimeoutError'
  }
}

interface ServiceRuntime {
  status: ServiceStatus
  ready: boolean
  proc: Subprocess<'ignore', 'pipe', 'pipe'> | null
  startedAt: number | null
  lastExitCode: number | null
  lastExitSignal: string | null
  lastError: string | null
  health: Record<string, unknown> | null
  restartRequired: boolean
  logs: ServiceLogBuffer
  idleTimer: ReturnType<typeof setTimeout> | null
  startPromise: Promise<ServiceStateSnapshot> | null
  stopPromise: Promise<ServiceStateSnapshot> | null
}

interface ResourceWaiter {
  serviceId: string
  owner: string
  resolve: () => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface ResourceGroupState {
  activeLease: {
    lease: ServiceLease
    timer: ReturnType<typeof setTimeout>
  } | null
  waitQueue: ResourceWaiter[]
}

export interface StartServiceOptions {
  wait?: boolean
  timeoutMs?: number
  waitForResource?: boolean
  resourceWaitTimeoutMs?: number
  skipResourceCheck?: boolean
}

export interface AcquireLeaseOptions {
  owner?: string
  ttlMs?: number
  wait?: boolean
  waitTimeoutMs?: number
  startIfStopped?: boolean
}

const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000 // 10 minutes
const MAX_LEASE_TTL_MS = 60 * 60 * 1000 // 60 minutes
const DEFAULT_RESOURCE_WAIT_MS = 5 * 60 * 1000 // 5 minutes

export class ServiceManager {
  readonly configStore: ConfigStore
  private runtimes = new Map<string, ServiceRuntime>()
  private resourceGroups = new Map<string, ResourceGroupState>()
  private readonly logMaxLines: number
  private readonly healthPollIntervalMs: number

  constructor(
    configStore: ConfigStore,
    options?: {
      logMaxLines?: number
      healthPollIntervalMs?: number
    },
  ) {
    this.configStore = configStore
    this.logMaxLines = options?.logMaxLines ?? 1000
    this.healthPollIntervalMs = options?.healthPollIntervalMs ?? 300
    this.syncRuntimesFromRegistry()
  }

  private syncRuntimesFromRegistry(): void {
    for (const def of this.configStore.listDefinitions()) {
      if (!this.runtimes.has(def.id)) {
        this.runtimes.set(def.id, {
          status: 'stopped',
          ready: false,
          proc: null,
          startedAt: null,
          lastExitCode: null,
          lastExitSignal: null,
          lastError: null,
          health: null,
          restartRequired: false,
          logs: new ServiceLogBuffer(this.logMaxLines),
          idleTimer: null,
          startPromise: null,
          stopPromise: null,
        })
      }
      if (def.resourceGroup && !this.resourceGroups.has(def.resourceGroup)) {
        this.resourceGroups.set(def.resourceGroup, {
          activeLease: null,
          waitQueue: [],
        })
      }
    }
  }

  reloadRegistry(): { serviceIds: string[] } {
    this.configStore.load()
    this.syncRuntimesFromRegistry()
    return {
      serviceIds: this.configStore.listDefinitions().map((d) => d.id),
    }
  }

  private requireService(id: string): { def: ServiceDefinition; rt: ServiceRuntime } {
    const def = this.configStore.getDefinition(id)
    if (!def) throw new ServiceNotFoundError(id)
    let rt = this.runtimes.get(id)
    if (!rt) {
      this.syncRuntimesFromRegistry()
      rt = this.runtimes.get(id)!
    }
    return { def, rt }
  }

  private getGroupState(groupName: string): ResourceGroupState {
    let state = this.resourceGroups.get(groupName)
    if (!state) {
      state = { activeLease: null, waitQueue: [] }
      this.resourceGroups.set(groupName, state)
    }
    return state
  }

  private getActiveLeaseForService(def: ServiceDefinition): ServiceLease | null {
    const groupKey = def.resourceGroup ?? `service:${def.id}`
    const state = this.resourceGroups.get(groupKey)
    if (!state?.activeLease) return null
    if (state.activeLease.lease.serviceId !== def.id) return null
    return state.activeLease.lease
  }

  private getQueueLengthForService(def: ServiceDefinition): number {
    const groupKey = def.resourceGroup ?? `service:${def.id}`
    return this.resourceGroups.get(groupKey)?.waitQueue.length ?? 0
  }

  private buildSnapshot(def: ServiceDefinition, rt: ServiceRuntime): ServiceStateSnapshot {
    const uptimeSeconds =
      rt.startedAt !== null && (rt.status === 'running' || rt.status === 'starting')
        ? Math.max(0, Math.floor((Date.now() - rt.startedAt) / 1000))
        : null

    return {
      id: def.id,
      name: def.name,
      description: def.description ?? null,
      status: rt.status,
      ready: rt.ready,
      pid: rt.proc?.pid ?? null,
      port: def.port ?? null,
      resourceGroup: def.resourceGroup ?? null,
      startedAt: rt.startedAt !== null ? new Date(rt.startedAt).toISOString() : null,
      uptimeSeconds,
      lastExitCode: rt.lastExitCode,
      lastExitSignal: rt.lastExitSignal,
      lastError: rt.lastError,
      health: rt.health,
      activeLease: this.getActiveLeaseForService(def),
      queueLength: this.getQueueLengthForService(def),
      idleStopMinutes: this.configStore.getIdleStopMinutes(def.id),
      restartRequired: rt.restartRequired,
    }
  }

  listServices(): ServiceStateSnapshot[] {
    return this.configStore.listDefinitions().map((def) => {
      const { rt } = this.requireService(def.id)
      return this.buildSnapshot(def, rt)
    })
  }

  getService(id: string): ServiceStateSnapshot {
    const { def, rt } = this.requireService(id)
    return this.buildSnapshot(def, rt)
  }

  async refreshHealth(id: string): Promise<ServiceStateSnapshot> {
    const { def, rt } = this.requireService(id)
    if (def.healthUrl && (rt.status === 'running' || rt.status === 'starting')) {
      const probe = await this.probeHealth(def.healthUrl, 1500)
      if (probe.ok) {
        rt.health = probe.body
        rt.ready = true
        if (rt.status === 'starting') {
          rt.status = 'running'
        }
      }
    }
    return this.buildSnapshot(def, rt)
  }

  getLogs(id: string, tail = 200): LogEntry[] {
    const { rt } = this.requireService(id)
    return rt.logs.tail(tail)
  }

  subscribeLogs(id: string, listener: (entry: LogEntry) => void): () => void {
    const { rt } = this.requireService(id)
    return rt.logs.subscribe(listener)
  }

  getConfig(id: string): ServiceConfigResponse {
    const { rt } = this.requireService(id)
    return this.configStore.getConfigResponse(id, rt.restartRequired)
  }

  updateConfig(id: string, incoming: Record<string, unknown>): ServiceConfigResponse {
    const { rt } = this.requireService(id)
    this.configStore.updateConfig(id, incoming)
    if (rt.status === 'running' || rt.status === 'starting') {
      rt.restartRequired = true
      this.scheduleIdleStop(id)
    }
    rt.logs.appendLine('system', 'Configuration updated via API')
    return this.configStore.getConfigResponse(id, rt.restartRequired)
  }

  private clearIdleTimer(rt: ServiceRuntime): void {
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
  }

  private scheduleIdleStop(id: string): void {
    const { def, rt } = this.requireService(id)
    this.clearIdleTimer(rt)
    if (rt.status !== 'running') return
    if (this.getActiveLeaseForService(def)) return

    const minutes = this.configStore.getIdleStopMinutes(id)
    if (minutes <= 0) return

    rt.idleTimer = setTimeout(() => {
      rt.idleTimer = null
      if (rt.status === 'running' && !this.getActiveLeaseForService(def)) {
        rt.logs.appendLine(
          'system',
          `Auto-stopping "${id}" after ${minutes} minute(s) idle`,
        )
        void this.stopService(id)
      }
    }, minutes * 60 * 1000)
  }

  private async stopIdleSiblingsInGroup(def: ServiceDefinition): Promise<void> {
    if (!def.resourceGroup) return
    const siblings = this.configStore
      .listDefinitions()
      .filter((other) => other.id !== def.id && other.resourceGroup === def.resourceGroup)

    for (const sibling of siblings) {
      const siblingRt = this.runtimes.get(sibling.id)
      if (!siblingRt) continue
      if (siblingRt.status === 'running' || siblingRt.status === 'starting') {
        siblingRt.logs.appendLine(
          'system',
          `Stopping idle "${sibling.id}" to free resource group "${def.resourceGroup}" for "${def.id}"`,
        )
        await this.stopService(sibling.id)
      }
    }
  }

  private async waitForResourceGroup(
    groupName: string,
    serviceId: string,
    owner: string,
    timeoutMs: number,
  ): Promise<void> {
    const state = this.getGroupState(groupName)
    if (!state.activeLease) return

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const waiter: ResourceWaiter = {
        serviceId,
        owner,
        resolve: () => {
          clearTimeout(waiter.timer)
          resolvePromise()
        },
        reject: (err: Error) => {
          clearTimeout(waiter.timer)
          rejectPromise(err)
        },
        timer: setTimeout(() => {
          const idx = state.waitQueue.indexOf(waiter)
          if (idx >= 0) state.waitQueue.splice(idx, 1)
          rejectPromise(
            new ServiceTimeoutError(
              `Timed out after ${timeoutMs}ms waiting for resource group "${groupName}"`,
            ),
          )
        }, timeoutMs),
      }
      state.waitQueue.push(waiter)
    })
  }

  private wakeNextResourceWaiter(groupName: string): void {
    const state = this.resourceGroups.get(groupName)
    if (!state || state.activeLease) return
    const next = state.waitQueue.shift()
    if (next) {
      next.resolve()
    }
  }

  async startService(id: string, options: StartServiceOptions = {}): Promise<ServiceStateSnapshot> {
    const { def, rt } = this.requireService(id)
    const wait = options.wait ?? true
    const timeoutMs = options.timeoutMs ?? def.startupTimeoutMs ?? 45000

    if (rt.status === 'running' && rt.ready) {
      this.scheduleIdleStop(id)
      return this.buildSnapshot(def, rt)
    }

    if (rt.startPromise) {
      return wait ? rt.startPromise : this.buildSnapshot(def, rt)
    }

    if (rt.stopPromise) {
      await rt.stopPromise
    }

    if (def.resourceGroup && !options.skipResourceCheck) {
      const groupState = this.getGroupState(def.resourceGroup)
      while (
        groupState.activeLease &&
        groupState.activeLease.lease.serviceId !== def.id
      ) {
        if (!options.waitForResource) {
          throw new ServiceConflictError(
            groupState.activeLease.lease,
            groupState.waitQueue.length,
          )
        }
        await this.waitForResourceGroup(
          def.resourceGroup,
          def.id,
          'start-request',
          options.resourceWaitTimeoutMs ?? DEFAULT_RESOURCE_WAIT_MS,
        )
      }
      await this.stopIdleSiblingsInGroup(def)
    }

    const doStart = async (): Promise<ServiceStateSnapshot> => {
      rt.status = 'starting'
      rt.ready = false
      rt.lastError = null
      rt.lastExitCode = null
      rt.lastExitSignal = null
      rt.health = null
      rt.restartRequired = false
      rt.startedAt = Date.now()
      this.clearIdleTimer(rt)

      const env = this.configStore.buildSpawnEnv(def.id)
      rt.logs.appendLine('system', `Starting "${def.id}" (${def.command} ${def.args.join(' ')})`)

      let proc: Subprocess<'ignore', 'pipe', 'pipe'>
      try {
        proc = Bun.spawn([def.command, ...def.args], {
          cwd: def.cwd,
          env,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        })
      } catch (err) {
        rt.status = 'error'
        rt.startedAt = null
        rt.lastError = err instanceof Error ? err.message : String(err)
        rt.logs.appendLine('system', `Failed to spawn "${def.id}": ${rt.lastError}`)
        return this.buildSnapshot(def, rt)
      }

      rt.proc = proc
      void this.pipeStream(proc.stdout, 'stdout', rt.logs)
      void this.pipeStream(proc.stderr, 'stderr', rt.logs)

      void proc.exited.then((exitCode) => {
        rt.logs.flush()
        const wasStopping = rt.status === 'stopping'
        rt.proc = null
        rt.ready = false
        rt.lastExitCode = exitCode
        rt.lastExitSignal = proc.signalCode ? String(proc.signalCode) : null
        this.clearIdleTimer(rt)

        if (wasStopping) {
          rt.status = 'stopped'
          rt.logs.appendLine('system', `Stopped "${def.id}" (exit code ${exitCode})`)
        } else {
          rt.status = 'error'
          rt.lastError = `Process exited unexpectedly (code=${exitCode}${rt.lastExitSignal ? `, signal=${rt.lastExitSignal}` : ''})`
          rt.logs.appendLine('system', rt.lastError)
        }

        // Release any active lease held by this service so queued waiters unblock
        const activeLease = this.getActiveLeaseForService(def)
        if (activeLease) {
          this.releaseLease(def.id, activeLease.leaseId)
        }
      })

      if (def.healthUrl) {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          if (rt.proc !== proc) {
            return this.buildSnapshot(def, rt)
          }
          const probe = await this.probeHealth(def.healthUrl, 1500)
          if (probe.ok) {
            rt.health = probe.body
            rt.ready = true
            rt.status = 'running'
            rt.logs.appendLine('system', `Service "${def.id}" is ready`)
            this.scheduleIdleStop(def.id)
            return this.buildSnapshot(def, rt)
          }
          await Bun.sleep(this.healthPollIntervalMs)
        }

        rt.lastError = `Health check timed out after ${timeoutMs}ms (${def.healthUrl})`
        rt.logs.appendLine('system', rt.lastError)
        await this.stopService(def.id)
        rt.status = 'error'
        return this.buildSnapshot(def, rt)
      }

      // No healthUrl configured: wait briefly to ensure process didn't exit immediately
      await Bun.sleep(150)
      if (rt.proc === proc) {
        rt.ready = true
        rt.status = 'running'
        rt.logs.appendLine('system', `Service "${def.id}" is running (pid ${proc.pid})`)
        this.scheduleIdleStop(def.id)
      }
      return this.buildSnapshot(def, rt)
    }

    const promise = doStart().finally(() => {
      if (rt.startPromise === promise) {
        rt.startPromise = null
      }
    })
    rt.startPromise = promise

    return wait ? promise : this.buildSnapshot(def, rt)
  }

  async stopService(id: string): Promise<ServiceStateSnapshot> {
    const { def, rt } = this.requireService(id)
    if (rt.stopPromise) return rt.stopPromise
    if (!rt.proc) {
      rt.status = 'stopped'
      rt.ready = false
      this.clearIdleTimer(rt)
      return this.buildSnapshot(def, rt)
    }

    const doStop = async (): Promise<ServiceStateSnapshot> => {
      const proc = rt.proc
      if (!proc) {
        rt.status = 'stopped'
        rt.ready = false
        return this.buildSnapshot(def, rt)
      }

      rt.status = 'stopping'
      rt.ready = false
      this.clearIdleTimer(rt)
      rt.logs.appendLine('system', `Stopping "${def.id}" (pid ${proc.pid})`)

      if (def.unloadUrl) {
        try {
          await fetch(def.unloadUrl, {
            method: 'POST',
            signal: AbortSignal.timeout(3000),
          })
        } catch {
          // Best-effort VRAM unload before SIGTERM
        }
      }

      try {
        proc.kill('SIGTERM')
      } catch {
        // Process may already have exited
      }

      const stopTimeoutMs = def.stopTimeoutMs ?? 10000
      const exitedInTime = await Promise.race([
        proc.exited.then(() => true),
        Bun.sleep(stopTimeoutMs).then(() => false),
      ])

      if (!exitedInTime) {
        rt.logs.appendLine(
          'system',
          `Service "${def.id}" did not exit within ${stopTimeoutMs}ms; sending SIGKILL`,
        )
        try {
          proc.kill('SIGKILL')
        } catch {
          // ignore
        }
        await proc.exited
      }

      rt.status = 'stopped'
      rt.ready = false
      rt.startedAt = null
      rt.health = null
      return this.buildSnapshot(def, rt)
    }

    const promise = doStop().finally(() => {
      if (rt.stopPromise === promise) {
        rt.stopPromise = null
      }
    })
    rt.stopPromise = promise
    return promise
  }

  async restartService(id: string, options: StartServiceOptions = {}): Promise<ServiceStateSnapshot> {
    await this.stopService(id)
    return this.startService(id, options)
  }

  async acquireLease(
    id: string,
    options: AcquireLeaseOptions = {},
  ): Promise<{ lease: ServiceLease; service: ServiceStateSnapshot }> {
    const { def, rt } = this.requireService(id)
    const groupKey = def.resourceGroup ?? `service:${def.id}`
    const groupState = this.getGroupState(groupKey)
    const owner = (options.owner || 'anonymous').trim().slice(0, 120)
    const ttlMs = Math.max(
      5000,
      Math.min(options.ttlMs ?? DEFAULT_LEASE_TTL_MS, MAX_LEASE_TTL_MS),
    )
    const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_RESOURCE_WAIT_MS

    while (groupState.activeLease) {
      if (!options.wait) {
        throw new ServiceConflictError(
          groupState.activeLease.lease,
          groupState.waitQueue.length,
        )
      }
      await this.waitForResourceGroup(groupKey, def.id, owner, waitTimeoutMs)
    }

    const now = Date.now()
    const lease: ServiceLease = {
      leaseId: randomUUID(),
      serviceId: def.id,
      owner,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    }

    const timer = setTimeout(() => {
      rt.logs.appendLine(
        'system',
        `Lease ${lease.leaseId} (${owner}) expired automatically after ${ttlMs}ms`,
      )
      this.releaseLease(def.id, lease.leaseId)
    }, ttlMs)

    groupState.activeLease = { lease, timer }
    this.clearIdleTimer(rt)
    rt.logs.appendLine('system', `Lease acquired by "${owner}" (${lease.leaseId})`)

    try {
      await this.stopIdleSiblingsInGroup(def)
      const startIfStopped = options.startIfStopped ?? true
      const service = startIfStopped
        ? await this.startService(def.id, { wait: true, skipResourceCheck: true })
        : this.buildSnapshot(def, rt)

      if (startIfStopped && service.status !== 'running') {
        this.releaseLease(def.id, lease.leaseId)
        throw new Error(service.lastError || `Service "${def.id}" failed to start`)
      }

      return { lease, service }
    } catch (err) {
      this.releaseLease(def.id, lease.leaseId)
      throw err
    }
  }

  releaseLease(id: string, leaseId: string): boolean {
    const { def, rt } = this.requireService(id)
    const groupKey = def.resourceGroup ?? `service:${def.id}`
    const groupState = this.resourceGroups.get(groupKey)
    if (!groupState?.activeLease) return false
    if (
      groupState.activeLease.lease.serviceId !== def.id ||
      groupState.activeLease.lease.leaseId !== leaseId
    ) {
      return false
    }

    clearTimeout(groupState.activeLease.timer)
    const owner = groupState.activeLease.lease.owner
    groupState.activeLease = null
    rt.logs.appendLine('system', `Lease released by "${owner}" (${leaseId})`)
    this.scheduleIdleStop(def.id)
    this.wakeNextResourceWaiter(groupKey)
    return true
  }

  async shutdownAll(): Promise<void> {
    for (const state of this.resourceGroups.values()) {
      if (state.activeLease) {
        clearTimeout(state.activeLease.timer)
        state.activeLease = null
      }
      while (state.waitQueue.length > 0) {
        const waiter = state.waitQueue.shift()!
        waiter.reject(new Error('WolfServices is shutting down'))
      }
    }

    const ids = Array.from(this.runtimes.keys())
    await Promise.all(ids.map((id) => this.stopService(id)))
  }

  private async pipeStream(
    stream: ReadableStream<Uint8Array> | null | undefined,
    kind: 'stdout' | 'stderr',
    buffer: ServiceLogBuffer,
  ): Promise<void> {
    if (!stream) return
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) {
          buffer.appendChunk(kind, decoder.decode(value, { stream: true }))
        }
      }
      const remaining = decoder.decode()
      if (remaining) {
        buffer.appendChunk(kind, remaining)
      }
    } catch {
      // Stream closed during shutdown
    } finally {
      reader.releaseLock()
    }
  }

  private async probeHealth(
    url: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; body: Record<string, unknown> | null }> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) return { ok: false, body: null }
      try {
        const json = (await res.json()) as Record<string, unknown>
        return { ok: true, body: json }
      } catch {
        return { ok: true, body: null }
      }
    } catch {
      return { ok: false, body: null }
    }
  }
}
