import type { LogEntry } from './types'

export type LogListener = (entry: LogEntry) => void

export class ServiceLogBuffer {
  private readonly maxLines: number
  private entries: LogEntry[] = []
  private nextSeq = 1
  private partials: Record<'stdout' | 'stderr', string> = {
    stdout: '',
    stderr: '',
  }
  private listeners = new Set<LogListener>()

  constructor(maxLines = 1000) {
    this.maxLines = Math.max(10, maxLines)
  }

  appendLine(stream: LogEntry['stream'], line: string): LogEntry {
    const entry: LogEntry = {
      seq: this.nextSeq++,
      timestamp: new Date().toISOString(),
      stream,
      line,
    }
    this.entries.push(entry)
    if (this.entries.length > this.maxLines) {
      this.entries.splice(0, this.entries.length - this.maxLines)
    }
    for (const listener of this.listeners) {
      try {
        listener(entry)
      } catch {
        // Ignore subscriber errors so logging never breaks process management
      }
    }
    return entry
  }

  appendChunk(stream: 'stdout' | 'stderr', chunk: string): void {
    const combined = this.partials[stream] + chunk
    const normalized = combined.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const parts = normalized.split('\n')
    this.partials[stream] = parts.pop() ?? ''
    for (const line of parts) {
      this.appendLine(stream, line)
    }
  }

  flush(stream?: 'stdout' | 'stderr'): void {
    const streams: Array<'stdout' | 'stderr'> = stream ? [stream] : ['stdout', 'stderr']
    for (const s of streams) {
      if (this.partials[s].length > 0) {
        this.appendLine(s, this.partials[s])
        this.partials[s] = ''
      }
    }
  }

  tail(limit = 200): LogEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, this.maxLines))
    if (this.entries.length <= safeLimit) {
      return [...this.entries]
    }
    return this.entries.slice(this.entries.length - safeLimit)
  }

  clear(): void {
    this.entries = []
    this.partials.stdout = ''
    this.partials.stderr = ''
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
