import { useCallback, useEffect, useState } from 'react'
import type { Song } from '../types'
import { loadPlaylistDraft, savePlaylistDraft, type PlaylistDraft } from '../utils/storage'
import { createLogger } from '../utils/logger'

const log = createLogger('playlist')

function defaultName(): string {
  const date = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  return `Shufflerion · ${date}`
}

// Playlist built song by song from the list, persisted in localStorage.
// A song is identified by its URI, so it can be added only once.
export function usePlaylistDraft() {
  const [draft, setDraft] = useState<PlaylistDraft>(
    () => loadPlaylistDraft() ?? { name: defaultName(), songs: [] },
  )

  useEffect(() => { savePlaylistDraft(draft) }, [draft])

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

  const clear = useCallback(() => {
    log.info('playlist draft cleared')
    setDraft({ name: defaultName(), songs: [] })
  }, [])

  return { draft, has, toggle, remove, rename, clear }
}
