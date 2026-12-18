import { useCallback, useState } from 'react'
import {
  createPlaylistWithSongs,
  getMyUserId,
  getRemotePlaylist,
  PlaylistError,
  updatePlaylist,
  type RemotePlaylist,
} from '../services/spotifyApi'
import type { PlaylistAccountKey, PlaylistDraft, PlaylistRemoteLink } from '../utils/storage'
import { createLogger } from '../utils/logger'

const log = createLogger('playlist')

export interface PlaylistAccount {
  key: PlaylistAccountKey
  label: string // email shown in the session (representative, not the Spotify login)
  accessToken: string | null
}

type SyncState =
  | { kind: 'idle' } // not checked yet
  | { kind: 'checking' }
  | { kind: 'saving' }
  | { kind: 'loaded'; remote: RemotePlaylist } // what the playlist looks like in Spotify
  | { kind: 'error'; message: string }

// What "Create / Update in Spotify" has to do for one account
export type SyncAction = 'create' | 'update' | 'synced' | 'busy'

const MISSING_SCOPE_MESSAGE =
  'This account has not allowed playlist changes yet. Start a new session and log in again with it.'

function errorMessage(err: unknown): string {
  if (err instanceof PlaylistError) return err.missingScope ? MISSING_SCOPE_MESSAGE : err.message
  return 'Network error, try again.'
}

function sameSongs(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((uri, i) => uri === b[i])
}

// Keeps the local draft and its Spotify playlists (one per account) in sync.
// The local draft is the source of truth: "update" makes Spotify match it.
export function usePlaylistSync(
  draft: PlaylistDraft,
  accounts: PlaylistAccount[],
  setRemote: (account: PlaylistAccountKey, link: PlaylistRemoteLink | null) => void,
) {
  const [states, setStates] = useState<Partial<Record<PlaylistAccountKey, SyncState>>>({})
  const setState = (key: PlaylistAccountKey, state: SyncState) => setStates((prev) => ({ ...prev, [key]: state }))

  const name = draft.name.trim()
  const uris = draft.songs.map((s) => s.Url)

  const actionFor = (key: PlaylistAccountKey): SyncAction => {
    const link = draft.remote?.[key]
    const state = states[key] ?? { kind: 'idle' }
    if (state.kind === 'checking' || state.kind === 'saving') return 'busy'
    if (!link) return 'create'
    if (state.kind === 'loaded') {
      return state.remote.name === name && sameSongs(state.remote.uris, uris) ? 'synced' : 'update'
    }
    return 'update' // not checked or check failed: updating is always safe
  }

  // Reads the linked playlists from Spotify to compare them with the draft
  const check = async () => {
    await Promise.all(
      accounts.map(async ({ key, accessToken }) => {
        const link = draft.remote?.[key]
        if (!link || !accessToken) return
        setState(key, { kind: 'checking' })
        try {
          // The draft outlives sessions: "guest" may now be another person
          const me = await getMyUserId(accessToken)
          if (link.ownerId && me !== link.ownerId) {
            log.info('linked playlist belongs to another account, unlinking', { account: key })
            setRemote(key, null)
            setState(key, { kind: 'idle' })
            return
          }
          const remote = await getRemotePlaylist(accessToken, link.id)
          log.info('playlist checked', { account: key, remoteSongs: remote.uris.length })
          setState(key, { kind: 'loaded', remote })
        } catch (err) {
          if (err instanceof PlaylistError && err.status === 404) {
            log.info('linked playlist no longer exists, unlinking', { account: key })
            setRemote(key, null)
            setState(key, { kind: 'idle' })
            return
          }
          log.error('playlist check failed', { account: key, err })
          setState(key, { kind: 'error', message: errorMessage(err) })
        }
      }),
    )
  }

  // Creates or updates the playlist in every given account
  const save = async (targets: PlaylistAccount[]) => {
    await Promise.all(
      targets.map(async ({ key, accessToken }) => {
        const action = actionFor(key)
        if (action === 'synced' || action === 'busy') return
        if (!accessToken) {
          setState(key, { kind: 'error', message: 'No token for this account.' })
          return
        }
        const link = draft.remote?.[key]
        const previous = states[key]
        setState(key, { kind: 'saving' })
        try {
          if (action === 'create' || !link) {
            log.info('creating playlist in Spotify', { account: key, songs: uris.length })
            const created = await createPlaylistWithSongs(accessToken, name, 'Made with Shufflerion', uris)
            setRemote(key, { id: created.id, url: created.url, ownerId: created.ownerId })
            setState(key, { kind: 'loaded', remote: { name, ownerId: created.ownerId, uris } })
          } else {
            const renamed = previous?.kind === 'loaded' ? previous.remote.name !== name : true
            log.info('updating playlist in Spotify', { account: key, songs: uris.length, renamed })
            await updatePlaylist(accessToken, link.id, renamed ? name : null, uris)
            setState(key, { kind: 'loaded', remote: { name, ownerId: link.ownerId, uris } })
          }
        } catch (err) {
          log.error('playlist save failed', { account: key, action, err })
          setState(key, { kind: 'error', message: errorMessage(err) })
        }
      }),
    )
  }

  const reset = useCallback(() => setStates({}), [])

  return { states, actionFor, check, save, reset }
}
