import { config } from '../config'
import type { Session, Song, TokenPair } from '../types'
import { createLogger, type LogData } from '../utils/logger'

const base = config.backendUrl
const log = createLogger('backend-api')

// fetch wrapper that logs the call, status and duration. Bodies are never
// logged because they carry Spotify tokens.
async function backendFetch(
  label: string,
  path: string,
  init?: RequestInit,
  data?: LogData,
): Promise<Response> {
  const started = performance.now()
  log.debug(`${label} → request`, { method: init?.method ?? 'GET', path: path.split('?')[0], ...data })
  try {
    const res = await fetch(`${base}${path}`, init)
    const ms = Math.round(performance.now() - started)
    if (res.ok) log.debug(`${label} ← ok`, { status: res.status, ms })
    else log.warn(`${label} ← failed`, { status: res.status, ms })
    return res
  } catch (err) {
    log.error(`${label} ← network error`, { err, ms: Math.round(performance.now() - started) })
    throw err
  }
}

// Exchange a Spotify auth code for tokens via the backend (keeps client_secret on the server)
export async function exchangeCode(code: string): Promise<TokenPair> {
  const res = await backendFetch('exchange code', '/auth/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code1: code }),
  })
  if (!res.ok) throw new Error(`auth/tokens failed: ${res.status}`)
  const data = (await res.json()) as Array<{ access_token: string; refresh_token: string }>
  const first = data[0]
  if (!first) throw new Error('Empty token response')
  return { accessToken: first.access_token, refreshToken: first.refresh_token }
}

export async function createSession(
  sessionId: string,
  hostEmail: string,
  hostTokens: TokenPair,
): Promise<Session> {
  const res = await backendFetch(
    'create session',
    '/session/create',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sessionId,
        host: {
          email: hostEmail,
          tokens: {
            accessToken: hostTokens.accessToken,
            refreshToken: hostTokens.refreshToken,
          },
        },
      }),
    },
    { sessionId },
  )
  if (!res.ok) throw new Error(`session/create failed: ${res.status}`)
  return res.json() as Promise<Session>
}

export async function getSession(sessionId: string): Promise<Session> {
  // Route is /session/{id} but controller reads from query param ?id=
  // so we need both: path segment + query param
  const res = await backendFetch(
    'get session',
    `/session/${encodeURIComponent(sessionId)}?id=${encodeURIComponent(sessionId)}`,
    undefined,
    { sessionId },
  )
  if (!res.ok) throw new Error(`session/get failed: ${res.status}`)
  return res.json() as Promise<Session>
}

export async function updateSession(
  sessionId: string,
  guestEmail: string,
  guestTokens: TokenPair,
): Promise<void> {
  const res = await backendFetch(
    'update session',
    '/session/update',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sessionId,
        guest: {
          email: guestEmail,
          tokens: {
            accessToken: guestTokens.accessToken,
            refreshToken: guestTokens.refreshToken,
          },
        },
      }),
    },
    { sessionId },
  )
  if (!res.ok) throw new Error(`session/update failed: ${res.status}`)
}

export async function fetchSongs(accessToken1: string, accessToken2: string): Promise<Song[]> {
  const res = await backendFetch('fetch songs', '/songs/random', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token1: accessToken1, access_token2: accessToken2 }),
  })
  if (!res.ok) throw new Error(`songs/random failed: ${res.status}`)
  const songs = (await res.json()) as Song[]
  log.info('songs received', { count: songs.length, titles: songs.map((s) => s.Title) })
  return songs
}
