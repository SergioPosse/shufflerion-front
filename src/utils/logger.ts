// Lightweight scoped logger used across the app to trace the whole flow.
//
// - Every entry is kept in an in-memory ring buffer (last MAX_ENTRIES lines).
// - Entries are printed to the console in development, or in any environment
//   when localStorage has `shufflerion_debug` = `1`.
// - The buffer survives reloads and the OAuth redirects of the same tab
//   (saved to sessionStorage when the page is hidden or unloaded).
// - Export it with the "Export session logs" button, or in the browser console
//   run `copy(shufflerionLogs())`.
//
// Never pass access or refresh tokens in log data.

type Level = 'debug' | 'info' | 'warn' | 'error'
export type LogData = Record<string, unknown>

const MAX_ENTRIES = 3000
const DEBUG_FLAG_KEY = 'shufflerion_debug'
const STORAGE_KEY = 'shufflerion_logs'
const entries: string[] = []

declare global {
  interface Window {
    shufflerionLogs?: () => string
    shufflerionClearLogs?: () => void
  }
}

function isConsoleEnabled(): boolean {
  if (import.meta.env.DEV) return true
  try {
    return localStorage.getItem(DEBUG_FLAG_KEY) === '1'
  } catch {
    return false
  }
}

function timestamp(): string {
  return new Date().toISOString().slice(11, 23) // HH:mm:ss.SSS (UTC)
}

function serialize(data?: LogData): string {
  if (!data) return ''
  try {
    return (
      ' ' +
      JSON.stringify(data, (_key, value: unknown) =>
        value instanceof Error ? { name: value.name, message: value.message } : value,
      )
    )
  } catch {
    return ' [unserializable data]'
  }
}

function write(level: Level, scope: string, message: string, data?: LogData) {
  const line = `${timestamp()} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}${serialize(data)}`
  entries.push(line)
  if (entries.length > MAX_ENTRIES) entries.shift()

  if (!isConsoleEnabled()) return
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export function createLogger(scope: string) {
  return {
    debug: (message: string, data?: LogData) => write('debug', scope, message, data),
    info: (message: string, data?: LogData) => write('info', scope, message, data),
    warn: (message: string, data?: LogData) => write('warn', scope, message, data),
    error: (message: string, data?: LogData) => write('error', scope, message, data),
  }
}

export function getLogText(): string {
  return entries.join('\n')
}

// Downloads the buffer as a .txt file
export function downloadLogs() {
  const blob = new Blob([getLogText()], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `shufflerion-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000) // let the download start first
}

function restoreEntries() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as unknown
    if (Array.isArray(saved)) {
      entries.push(...saved.filter((e): e is string => typeof e === 'string'))
      if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
    }
  } catch {
    sessionStorage.removeItem(STORAGE_KEY)
  }
}

function persistEntries() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // storage full or unavailable: logs stay in memory only
  }
}

// Call once at startup: restores the buffer, exposes helpers and logs uncaught errors.
export function initLogging() {
  restoreEntries()
  const log = createLogger('app')
  window.shufflerionLogs = getLogText
  window.shufflerionClearLogs = () => {
    entries.length = 0
    sessionStorage.removeItem(STORAGE_KEY)
  }
  window.addEventListener('pagehide', persistEntries)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistEntries()
  })
  window.addEventListener('error', (event) => {
    log.error('uncaught error', { message: event.message, source: event.filename, line: event.lineno })
  })
  window.addEventListener('unhandledrejection', (event) => {
    log.error('unhandled promise rejection', { reason: String(event.reason) })
  })
  log.info('app started', { path: window.location.pathname, consoleLogging: isConsoleEnabled() })
}
