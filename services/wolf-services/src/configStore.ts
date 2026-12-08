import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import type {
  ConfigFieldSchema,
  ConfigValue,
  OverridesFile,
  RegistryFile,
  ServiceConfigResponse,
  ServiceDefinition,
  ServiceOverrides,
} from './types'

export class ConfigValidationError extends Error {
  readonly details: string[]

  constructor(message: string, details: string[] = []) {
    super(message)
    this.name = 'ConfigValidationError'
    this.details = details
  }
}

function parseDotEnvFile(envPath: string): Record<string, string> {
  if (!existsSync(envPath)) return {}
  const result: Record<string, string> = {}
  const content = readFileSync(envPath, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) continue
    const key = line.slice(0, eqIndex).trim()
    let value = line.slice(eqIndex + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (key) {
      result[key] = value
    }
  }
  return result
}

export class ConfigStore {
  readonly registryPath: string
  readonly overridesPath: string
  readonly repoEnvPath: string
  private definitions = new Map<string, ServiceDefinition>()
  private overrides: OverridesFile = {}

  constructor(options: {
    registryPath: string
    overridesPath: string
    repoEnvPath?: string
  }) {
    this.registryPath = resolve(options.registryPath)
    this.overridesPath = resolve(options.overridesPath)
    this.repoEnvPath = options.repoEnvPath
      ? resolve(options.repoEnvPath)
      : resolve(dirname(this.registryPath), '../../..', '.env')
    this.load()
  }

  load(): void {
    const raw = readFileSync(this.registryPath, 'utf8')
    const parsed = JSON.parse(raw) as RegistryFile
    if (!parsed || !Array.isArray(parsed.services)) {
      throw new Error(`Invalid services registry at ${this.registryPath}: expected { services: [...] }`)
    }

    const baseDir = dirname(this.registryPath)
    const nextMap = new Map<string, ServiceDefinition>()
    for (const def of parsed.services) {
      if (!def.id || typeof def.id !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/i.test(def.id)) {
        throw new Error(`Invalid service id in registry: "${String(def.id)}"`)
      }
      if (nextMap.has(def.id)) {
        throw new Error(`Duplicate service id in registry: "${def.id}"`)
      }
      const resolvedCwd = isAbsolute(def.cwd) ? def.cwd : resolve(baseDir, '..', def.cwd)
      nextMap.set(def.id, {
        ...def,
        cwd: resolvedCwd,
        args: Array.isArray(def.args) ? [...def.args] : [],
        envDefaults: def.envDefaults ? { ...def.envDefaults } : {},
        secretEnvKeys: def.secretEnvKeys ? [...def.secretEnvKeys] : [],
        configSchema: def.configSchema ? { ...def.configSchema } : {},
      })
    }
    this.definitions = nextMap

    if (existsSync(this.overridesPath)) {
      try {
        const rawOverrides = readFileSync(this.overridesPath, 'utf8')
        const parsedOverrides = JSON.parse(rawOverrides) as OverridesFile
        this.overrides = parsedOverrides && typeof parsedOverrides === 'object' ? parsedOverrides : {}
      } catch {
        this.overrides = {}
      }
    } else {
      this.overrides = {}
    }
  }

  listDefinitions(): ServiceDefinition[] {
    return Array.from(this.definitions.values())
  }

  getDefinition(id: string): ServiceDefinition | undefined {
    return this.definitions.get(id)
  }

  private getDefaults(def: ServiceDefinition): Record<string, ConfigValue> {
    const defaults: Record<string, ConfigValue> = {}
    const schema = def.configSchema ?? {}
    for (const [key, field] of Object.entries(schema)) {
      if (key === 'idleStopMinutes') {
        defaults[key] = def.idleStopMinutes ?? 0
        continue
      }
      const envKey = field.envKey ?? key
      const rawDefault = def.envDefaults?.[envKey]
      if (rawDefault !== undefined) {
        if (field.type === 'number') {
          const n = Number(rawDefault)
          defaults[key] = Number.isFinite(n) ? n : 0
        } else if (field.type === 'boolean') {
          defaults[key] = rawDefault === 'true' || rawDefault === '1'
        } else {
          defaults[key] = rawDefault
        }
      } else if (field.type === 'number') {
        defaults[key] = field.min ?? 0
      } else if (field.type === 'boolean') {
        defaults[key] = false
      } else {
        defaults[key] = ''
      }
    }
    return defaults
  }

  getEffectiveConfigValues(id: string): Record<string, ConfigValue> {
    const def = this.definitions.get(id)
    if (!def) throw new Error(`Unknown service: ${id}`)
    const defaults = this.getDefaults(def)
    const saved = this.overrides[id] ?? {}
    const schema = def.configSchema ?? {}
    const effective: Record<string, ConfigValue> = { ...defaults }
    for (const [key, value] of Object.entries(saved)) {
      if (key in schema) {
        effective[key] = value
      }
    }
    return effective
  }

  getIdleStopMinutes(id: string): number {
    const def = this.definitions.get(id)
    if (!def) return 0
    const effective = this.getEffectiveConfigValues(id)
    const val = effective.idleStopMinutes
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return val
    }
    return def.idleStopMinutes ?? 0
  }

  getSecretKeysPresent(def: ServiceDefinition): Record<string, boolean> {
    const repoEnv = parseDotEnvFile(this.repoEnvPath)
    const result: Record<string, boolean> = {}
    for (const key of def.secretEnvKeys ?? []) {
      const val = process.env[key] ?? repoEnv[key]
      result[key] = Boolean(val && val.trim().length > 0)
    }
    return result
  }

  getConfigResponse(id: string, restartRequired: boolean): ServiceConfigResponse {
    const def = this.definitions.get(id)
    if (!def) throw new Error(`Unknown service: ${id}`)
    return {
      id: def.id,
      name: def.name,
      values: this.getEffectiveConfigValues(id),
      defaults: this.getDefaults(def),
      schema: def.configSchema ?? {},
      secretKeysPresent: this.getSecretKeysPresent(def),
      restartRequired,
    }
  }

  updateConfig(id: string, incoming: Record<string, unknown>): Record<string, ConfigValue> {
    const def = this.definitions.get(id)
    if (!def) throw new Error(`Unknown service: ${id}`)

    const schema = def.configSchema ?? {}
    const secretSet = new Set(def.secretEnvKeys ?? [])
    const errors: string[] = []
    const validated: ServiceOverrides = { ...(this.overrides[id] ?? {}) }

    for (const [key, rawValue] of Object.entries(incoming)) {
      if (secretSet.has(key)) {
        errors.push(`"${key}" is a secret environment key and cannot be updated via the API`)
        continue
      }
      const field = schema[key]
      if (!field) {
        errors.push(`Unknown or non-editable configuration key "${key}"`)
        continue
      }
      const check = validateFieldValue(key, rawValue, field)
      if (!check.ok) {
        errors.push(check.error)
      } else {
        validated[key] = check.value
      }
    }

    if (errors.length > 0) {
      throw new ConfigValidationError('Invalid configuration update', errors)
    }

    this.overrides[id] = validated
    this.saveOverrides()
    return this.getEffectiveConfigValues(id)
  }

  buildSpawnEnv(id: string): Record<string, string> {
    const def = this.definitions.get(id)
    if (!def) throw new Error(`Unknown service: ${id}`)

    const repoEnv = parseDotEnvFile(this.repoEnvPath)
    const env: Record<string, string> = {}

    // Inherit host environment so CUDA, PATH, HOME, and HuggingFace cache dirs work natively
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v
    }

    // Ensure Python logs flush immediately and CUDA avoids fragmentation
    env.PYTHONUNBUFFERED = '1'
    env.PYTORCH_CUDA_ALLOC_CONF ??= 'expandable_segments:True'

    // Apply service defaults
    for (const [k, v] of Object.entries(def.envDefaults ?? {})) {
      env[k] = v
    }

    // Apply validated overrides mapped to envKey
    const effective = this.getEffectiveConfigValues(id)
    const schema = def.configSchema ?? {}
    for (const [key, field] of Object.entries(schema)) {
      if (!field.envKey) continue
      const val = effective[key]
      if (val !== undefined) {
        env[field.envKey] = String(val)
      }
    }

    // Inject allowed secret keys from process.env or repo .env
    for (const secretKey of def.secretEnvKeys ?? []) {
      const val = process.env[secretKey] ?? repoEnv[secretKey]
      if (val && val.trim().length > 0) {
        env[secretKey] = val.trim()
      }
    }

    return env
  }

  private saveOverrides(): void {
    const dir = dirname(this.overridesPath)
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(this.overridesPath, `${JSON.stringify(this.overrides, null, 2)}\n`, 'utf8')
  }
}

function validateFieldValue(
  key: string,
  rawValue: unknown,
  field: ConfigFieldSchema,
): { ok: true; value: ConfigValue } | { ok: false; error: string } {
  if (field.type === 'string') {
    if (typeof rawValue !== 'string') {
      return { ok: false, error: `"${key}" must be a string` }
    }
    const trimmed = rawValue.trim()
    if (field.minLength !== undefined && trimmed.length < field.minLength) {
      return { ok: false, error: `"${key}" must be at least ${field.minLength} characters` }
    }
    if (field.maxLength !== undefined && trimmed.length > field.maxLength) {
      return { ok: false, error: `"${key}" must be at most ${field.maxLength} characters` }
    }
    if (field.enum && !field.enum.includes(trimmed)) {
      return { ok: false, error: `"${key}" must be one of: ${field.enum.join(', ')}` }
    }
    if (/[\r\n\0]/.test(trimmed)) {
      return { ok: false, error: `"${key}" cannot contain control or newline characters` }
    }
    return { ok: true, value: trimmed }
  }

  if (field.type === 'number') {
    const num = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && rawValue.trim() !== '' ? Number(rawValue) : NaN
    if (!Number.isFinite(num)) {
      return { ok: false, error: `"${key}" must be a valid number` }
    }
    if (field.min !== undefined && num < field.min) {
      return { ok: false, error: `"${key}" must be >= ${field.min}` }
    }
    if (field.max !== undefined && num > field.max) {
      return { ok: false, error: `"${key}" must be <= ${field.max}` }
    }
    return { ok: true, value: num }
  }

  if (field.type === 'boolean') {
    if (typeof rawValue === 'boolean') {
      return { ok: true, value: rawValue }
    }
    return { ok: false, error: `"${key}" must be a boolean` }
  }

  return { ok: false, error: `Unsupported field type for "${key}"` }
}
