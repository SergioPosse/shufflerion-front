import { useCallback, useEffect, useState } from 'react'
import type { Song } from '../types'
import {
  commitPlaylistNumber,
  loadPlaylistDraft,
  peekNextPlaylistNumber,
  savePlaylistDraft,
  type PlaylistAccountKey,
  type PlaylistDraft,
  type PlaylistRemoteLink,
} from '../utils/storage'
import { createLogger } from '../utils/logger'

const log = createLogger('playlist')

function today(): string {
  const d = new Date()
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  return `${dd}/${mm}/${d.getFullYear()}`
}

// New empty draft named "Shufflerion 18/12/2026 #N", N counting the drafts started that day
function newDraft(): PlaylistDraft {
  const createdOn = today()
  const number = peekNextPlaylistNumber(createdOn)
  return { name: `Shufflerion ${createdOn} #${number}`, songs: [], createdOn, number, remote: {} }
}

// Playlist built song by song from the list, persisted in localStorage.
// A song is identified by its URI, so it can be added only once.
export function usePlaylistDraft() {
  const [draft, setDraft] = useState<PlaylistDraft>(() => loadPlaylistDraft() ?? newDraft())

  useEffect(() => { savePlaylistDraft(draft) }, [draft])

  // Reserve the #N of the day once the draft exists (idempotent, safe in StrictMode)
  useEffect(() => {
    if (draft.createdOn === today() && draft.number) commitPlaylistNumber(draft.createdOn, draft.number)
  }, [draft.createdOn, draft.number])

  const has = useCallback((uri: string) => draft.songs.some((s) => s.Url === uri), [draft.songs])

  const toggle = useCallback((song: Song) => {
    setDraft((prev) => {
      const exists = prev.songs.some((s) => s.Url === song.Url)
      log.info(exists ? 'song removed from playlist' : 'song added to playlist', {
        title: song.Title,
        total: prev.songs.length + (exists ? -1 : 1),
      })
      return {
        ...prev,
        songs: exists ? prev.songs.filter((s) => s.Url !== song.Url) : [...prev.songs, song],
      }
    })
  }, [])

  const remove = useCallback((uri: string) => {
    setDraft((prev) => ({ ...prev, songs: prev.songs.filter((s) => s.Url !== uri) }))
  }, [])

  const rename = useCallback((name: string) => {
    setDraft((prev) => ({ ...prev, name }))
  }, [])

  // Remember (or forget) which Spotify playlist this draft was created as
  const setRemote = useCallback((account: PlaylistAccountKey, link: PlaylistRemoteLink | null) => {
    setDraft((prev) => {
      const remote = { ...prev.remote }
      if (link) remote[account] = link
      else delete remote[account]
      return { ...prev, remote }
    })
  }, [])

  // Starts a new playlist. Playlists already created stay in Spotify.
  const clear = useCallback(() => {
    log.info('new playlist draft started')
    setDraft(newDraft())
  }, [])

  return { draft, has, toggle, remove, rename, setRemote, clear }
}
