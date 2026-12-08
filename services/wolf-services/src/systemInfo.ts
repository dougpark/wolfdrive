import type { GpuStatus, OllamaLoadedModel } from './types'

export async function getGpuStatus(timeoutMs = 2000): Promise<GpuStatus | null> {
  try {
    const proc = Bun.spawn(
      [
        'nvidia-smi',
        '--query-gpu=name,memory.used,memory.total,utilization.gpu',
        '--format=csv,noheader,nounits',
      ],
      { stdout: 'pipe', stderr: 'ignore' },
    )

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // ignore
      }
    }, timeoutMs)

    const stdout = await new Response(proc.stdout).text()
    const exitCode = await proc.exited
    clearTimeout(timer)

    if (exitCode !== 0) return null
    const firstLine = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean)
    if (!firstLine) return null

    const parts = firstLine.split(',').map((p) => p.trim())
    if (parts.length < 4) return null

    const memoryUsedMb = Number(parts[1])
    const memoryTotalMb = Number(parts[2])
    const utilizationPercent = Number(parts[3])
    if (
      !Number.isFinite(memoryUsedMb) ||
      !Number.isFinite(memoryTotalMb) ||
      !Number.isFinite(utilizationPercent)
    ) {
      return null
    }

    return {
      name: parts[0] ?? 'NVIDIA GPU',
      memoryUsedMb,
      memoryTotalMb,
      utilizationPercent,
    }
  } catch {
    return null
  }
}

export async function getOllamaLoadedModels(
  ollamaBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
  timeoutMs = 1500,
): Promise<OllamaLoadedModel[]> {
  try {
    const url = `${ollamaBaseUrl.replace(/\/+$/, '')}/api/ps`
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return []
    const body = (await res.json()) as {
      models?: Array<{
        name?: string
        size?: number
        size_vram?: number
        expires_at?: string
      }>
    }
    if (!Array.isArray(body.models)) return []
    return body.models.map((m) => ({
      name: m.name ?? 'unknown',
      sizeMb: Math.round((m.size ?? 0) / (1024 * 1024)),
      sizeVramMb: Math.round((m.size_vram ?? 0) / (1024 * 1024)),
      expiresAt: m.expires_at ?? null,
    }))
  } catch {
    return []
  }
}
