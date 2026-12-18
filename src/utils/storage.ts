import type { PendingAuth, Song, TokenPair } from '../types'

// pendingAuth lives in sessionStorage: it only has to survive the OAuth
// redirect inside the same tab.
// Everything else lives in localStorage so the host can resume the last
// session after closing the tab, restarting the dev server or a new deploy.
// The guest's tokens are not stored here: the backend keeps them in MongoDB.
const KEYS = {
  pendingAuth: 'shufflerion_pending_auth',
  hostTokens: 'shufflerion_host_tokens',
  sessionId: 'shufflerion_session_id',
  guestEmail: 'shufflerion_guest_email',
  playback: 'shufflerion_playback',
  playlistDraft: 'shufflerion_playlist_draft',
  playlistCounter: 'shufflerion_playlist_counter',
} as const

export interface PlaybackProgress {
  sessionId: string
  songs: Song[]
  index: number
  furthestIndex?: number // furthest song reached; songs up to it stay visible in the list
}

function readJson<T>(storage: Storage, key: string): T | null {
  const raw = storage.getItem(key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    storage.removeItem(key)
    return null
  }
}

export function savePendingAuth(data: PendingAuth): void {
  sessionStorage.setItem(KEYS.pendingAuth, JSON.stringify(data))
}

export function loadPendingAuth(): PendingAuth | null {
  return readJson<PendingAuth>(sessionStorage, KEYS.pendingAuth)
}

export function clearPendingAuth(): void {
  sessionStorage.removeItem(KEYS.pendingAuth)
}

export function saveHostTokens(tokens: TokenPair): void {
  localStorage.setItem(KEYS.hostTokens, JSON.stringify(tokens))
}

export function loadHostTokens(): TokenPair | null {
  return readJson<TokenPair>(localStorage, KEYS.hostTokens)
}

export function updateHostAccessToken(accessToken: string): void {
  const current = loadHostTokens()
  if (current) {
    saveHostTokens({ ...current, accessToken })
  }
}

export function saveSessionId(id: string): void {
  localStorage.setItem(KEYS.sessionId, id)
}

export function loadSessionId(): string | null {
  return localStorage.getItem(KEYS.sessionId)
}

export function saveGuestEmail(email: string): void {
  localStorage.setItem(KEYS.guestEmail, email)
}

export function loadGuestEmail(): string {
  return localStorage.getItem(KEYS.guestEmail) ?? ''
}

// Song list + current position of a session, so a resumed session continues
// from the same song instead of fetching a new random batch.
export function savePlaybackProgress(progress: PlaybackProgress): void {
  localStorage.setItem(KEYS.playback, JSON.stringify(progress))
}

export function loadPlaybackProgress(sessionId: string): PlaybackProgress | null {
  const progress = readJson<PlaybackProgress>(localStorage, KEYS.playback)
  if (!progress || progress.sessionId !== sessionId || progress.songs.length === 0) return null
  const last = progress.songs.length - 1
  const index = Math.min(Math.max(0, progress.index), last)
  const furthestIndex = Math.min(Math.max(index, progress.furthestIndex ?? index), last)
  return { ...progress, index, furthestIndex }
}

// Forget the saved host session (used by "Forget" on the home page).
export function clearSession(): void {
  localStorage.removeItem(KEYS.hostTokens)
  localStorage.removeItem(KEYS.sessionId)
  localStorage.removeItem(KEYS.guestEmail)
  localStorage.removeItem(KEYS.playback)
}

// Playlist being built from the song list. Not tied to a session and not
// removed by clearSession: it survives "Forget saved session" and new sessions.
export type PlaylistAccountKey = 'host' | 'guest'

// The Spotify playlist a draft was created as, per account
export interface PlaylistRemoteLink {
  id: string
  url: string
  ownerId: string // Spotify user id, to notice when "guest" is now another person
}

export interface PlaylistDraft {
  name: string
  songs: Song[]
  createdOn?: string // dd/mm/yyyy, used for the automatic name
  number?: number // #N of the day, used for the automatic name
  remote?: Partial<Record<PlaylistAccountKey, PlaylistRemoteLink>>
}

export function savePlaylistDraft(draft: PlaylistDraft): void {
  localStorage.setItem(KEYS.playlistDraft, JSON.stringify(draft))
}

export function loadPlaylistDraft(): PlaylistDraft | null {
  const draft = readJson<PlaylistDraft>(localStorage, KEYS.playlistDraft)
  if (!draft || !Array.isArray(draft.songs)) return null
  return { ...draft, name: typeof draft.name === 'string' ? draft.name : '', remote: draft.remote ?? {} }
}

// Daily counter for automatic playlist names: "Shufflerion 18/12/2026 #2"
interface PlaylistCounter {
  date: string
  count: number
}

export function peekNextPlaylistNumber(date: string): number {
  const counter = readJson<PlaylistCounter>(localStorage, KEYS.playlistCounter)
  return counter?.date === date ? counter.count + 1 : 1
}

// Idempotent (keeps the highest number), so calling it twice is harmless
export function commitPlaylistNumber(date: string, number: number): void {
  const counter = readJson<PlaylistCounter>(localStorage, KEYS.playlistCounter)
  if (counter?.date === date && counter.count >= number) return
  localStorage.setItem(KEYS.playlistCounter, JSON.stringify({ date, count: number }))
}
