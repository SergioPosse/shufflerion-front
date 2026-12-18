import { config } from '../config'
import type { TokenPair } from '../types'
import { createLogger } from '../utils/logger'

const SPOTIFY_API = 'https://api.spotify.com/v1'
const MAX_ERROR_BODY_CHARS = 300

const log = createLogger('spotify-api')
const authLog = createLogger('auth')

async function readErrorBody(res: Response): Promise<string> {
  try {
    return (await res.clone().text()).slice(0, MAX_ERROR_BODY_CHARS)
  } catch {
    return ''
  }
}

// fetch wrapper that logs method, path, status, duration and Spotify's error body.
// Network errors are logged and re-thrown, so callers behave as before.
async function spotifyFetch(label: string, url: string, init: RequestInit): Promise<Response> {
  const path = url.replace(SPOTIFY_API, '')
  const started = performance.now()
  log.debug(`${label} → request`, { method: init.method, path })
  try {
    const res = await fetch(url, init)
    const ms = Math.round(performance.now() - started)
    if (res.ok) {
      log.debug(`${label} ← ok`, { status: res.status, ms })
    } else {
      log.warn(`${label} ← failed`, { status: res.status, ms, body: await readErrorBody(res) })
    }
    return res
  } catch (err) {
    log.error(`${label} ← network error`, { err, ms: Math.round(performance.now() - started) })
    throw err
  }
}

// Transfer playback to the SDK device before issuing play commands
export async function activateDevice(accessToken: string, deviceId: string): Promise<void> {
  await spotifyFetch('transfer playback', `${SPOTIFY_API}/me/player`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ device_ids: [deviceId], play: false }),
  })
}

// Play a list of Spotify URIs on the SDK device, starting with the first one.
// Spotify then plays the rest in order by itself, like a playlist.
// `positionMs` starts the first song at that second (used to resume the mix).
export async function playTracks(
  accessToken: string,
  deviceId: string,
  uris: string[],
  positionMs = 0,
): Promise<boolean> {
  const res = await spotifyFetch('play', `${SPOTIFY_API}/me/player/play?device_id=${deviceId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ uris, position_ms: positionMs, offset: { position: 0 } }),
  })
  return res.ok
}

// Turn off repeat and shuffle on the SDK device. The device inherits these
// settings from the user's Spotify account; with repeat on, a track restarts
// instead of ending, so Shufflerion would never advance to the next song.
// Best effort: a failure here must never block playback.
export async function disableRepeatAndShuffle(
  accessToken: string,
  deviceId: string,
): Promise<void> {
  const headers = { Authorization: `Bearer ${accessToken}` }
  await Promise.allSettled([
    spotifyFetch('repeat off', `${SPOTIFY_API}/me/player/repeat?state=off&device_id=${deviceId}`, {
      method: 'PUT',
      headers,
    }),
    spotifyFetch('shuffle off', `${SPOTIFY_API}/me/player/shuffle?state=false&device_id=${deviceId}`, {
      method: 'PUT',
      headers,
    }),
  ])
}

// Set volume (0–100)
export async function setSpotifyVolume(
  accessToken: string,
  deviceId: string,
  volume: number,
): Promise<void> {
  await spotifyFetch(
    'volume',
    `${SPOTIFY_API}/me/player/volume?volume_percent=${Math.round(volume)}&device_id=${deviceId}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  )
}

// Refresh via backend — keeps client_secret on the server
export async function refreshAccessToken(tokens: TokenPair): Promise<TokenPair> {
  authLog.debug('token refresh → request')
  const res = await fetch(`${config.backendUrl}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: tokens.refreshToken }),
  })
  if (!res.ok) {
    authLog.warn('token refresh ← failed', { status: res.status })
    throw new Error(`Token refresh failed: ${res.status}`)
  }
  const data = (await res.json()) as { access_token: string; refresh_token: string }
  authLog.debug('token refresh ← ok', { refreshTokenRotated: !!data.refresh_token })
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? tokens.refreshToken,
  }
}

const MAX_PLAYLIST_ITEMS_PER_REQUEST = 100

export interface CreatedPlaylist {
  id: string
  url: string // open.spotify.com link
  ownerId: string
}

// What a playlist looks like in Spotify right now: used to tell whether the
// local draft has changes that are not in Spotify yet.
export interface RemotePlaylist {
  name: string
  ownerId: string
  uris: string[]
}

// Error from a playlist call. `missingScope` means the token was issued before
// the playlist scopes were added: the account has to log in again.
export class PlaylistError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly missingScope: boolean,
  ) {
    super(message)
    this.name = 'PlaylistError'
  }
}

async function toPlaylistError(action: string, res: Response): Promise<PlaylistError> {
  const body = await readErrorBody(res)
  const missingScope = res.status === 403 && /scope/i.test(body)
  return new PlaylistError(`${action} failed (${res.status})`, res.status, missingScope)
}

function jsonHeaders(accessToken: string) {
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
}

// Adds songs at the end, in chunks of 100 (Spotify's limit per request).
async function appendItems(accessToken: string, playlistId: string, uris: string[]): Promise<void> {
  for (let i = 0; i < uris.length; i += MAX_PLAYLIST_ITEMS_PER_REQUEST) {
    const res = await spotifyFetch('add playlist items', `${SPOTIFY_API}/playlists/${playlistId}/items`, {
      method: 'POST',
      headers: jsonHeaders(accessToken),
      body: JSON.stringify({ uris: uris.slice(i, i + MAX_PLAYLIST_ITEMS_PER_REQUEST) }),
    })
    if (!res.ok) throw await toPlaylistError('Add songs', res)
  }
}

// Spotify user id of the account that owns the token
export async function getMyUserId(accessToken: string): Promise<string> {
  const res = await spotifyFetch('get me', `${SPOTIFY_API}/me`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) throw await toPlaylistError('Read account', res)
  return ((await res.json()) as { id: string }).id
}

// Creates a private playlist in the account that owns the token, then adds the
// songs in order. Uses the endpoints introduced in February 2026:
// POST /me/playlists and POST /playlists/{id}/items.
export async function createPlaylistWithSongs(
  accessToken: string,
  name: string,
  description: string,
  uris: string[],
): Promise<CreatedPlaylist> {
  const res = await spotifyFetch('create playlist', `${SPOTIFY_API}/me/playlists`, {
    method: 'POST',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify({ name, description, public: false }),
  })
  if (!res.ok) throw await toPlaylistError('Create playlist', res)
  const playlist = (await res.json()) as { id: string; external_urls?: { spotify?: string }; owner?: { id?: string } }

  await appendItems(accessToken, playlist.id, uris)

  return {
    id: playlist.id,
    url: playlist.external_urls?.spotify ?? `https://open.spotify.com/playlist/${playlist.id}`,
    ownerId: playlist.owner?.id ?? '',
  }
}

// Reads the name, owner and songs (in order) of a playlist.
// Since February 2026 each entry holds the track in `item` (`track` is deprecated).
export async function getRemotePlaylist(accessToken: string, playlistId: string): Promise<RemotePlaylist> {
  const auth = { Authorization: `Bearer ${accessToken}` }
  const infoRes = await spotifyFetch(
    'get playlist',
    `${SPOTIFY_API}/playlists/${playlistId}?fields=name,owner(id)`,
    { method: 'GET', headers: auth },
  )
  if (!infoRes.ok) throw await toPlaylistError('Read playlist', infoRes)
  const info = (await infoRes.json()) as { name?: string; owner?: { id?: string } }

  type Entry = { item?: { uri?: string } | null; track?: { uri?: string } | null }
  const uris: string[] = []
  let url: string | null = `${SPOTIFY_API}/playlists/${playlistId}/items?limit=${MAX_PLAYLIST_ITEMS_PER_REQUEST}`
  while (url) {
    const res = await spotifyFetch('get playlist items', url, { method: 'GET', headers: auth })
    if (!res.ok) throw await toPlaylistError('Read playlist songs', res)
    const page = (await res.json()) as { items?: Entry[]; next?: string | null }
    for (const entry of page.items ?? []) {
      const uri = entry.item?.uri ?? entry.track?.uri
      if (uri) uris.push(uri)
    }
    url = page.next ?? null
  }

  return { name: info.name ?? '', ownerId: info.owner?.id ?? '', uris }
}

// Makes the Spotify playlist match the local draft: renames it if needed and
// replaces its songs (PUT replaces the first 100, the rest are appended).
export async function updatePlaylist(
  accessToken: string,
  playlistId: string,
  name: string | null,
  uris: string[],
): Promise<void> {
  if (name !== null) {
    const res = await spotifyFetch('rename playlist', `${SPOTIFY_API}/playlists/${playlistId}`, {
      method: 'PUT',
      headers: jsonHeaders(accessToken),
      body: JSON.stringify({ name }),
    })
    if (!res.ok) throw await toPlaylistError('Rename playlist', res)
  }

  const res = await spotifyFetch('replace playlist items', `${SPOTIFY_API}/playlists/${playlistId}/items`, {
    method: 'PUT',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify({ uris: uris.slice(0, MAX_PLAYLIST_ITEMS_PER_REQUEST) }),
  })
  if (!res.ok) throw await toPlaylistError('Update songs', res)
  await appendItems(accessToken, playlistId, uris.slice(MAX_PLAYLIST_ITEMS_PER_REQUEST))
}
