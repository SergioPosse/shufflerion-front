import { useState } from 'react'
import type { PlaylistDraft } from '../utils/storage'
import { createPlaylistWithSongs, PlaylistError } from '../services/spotifyApi'
import { createLogger } from '../utils/logger'

const log = createLogger('playlist')

type AccountKey = 'host' | 'guest'

export interface PlaylistAccount {
  key: AccountKey
  label: string // email shown in the session (representative, not the Spotify login)
  accessToken: string | null
}

type CreateResult =
  | { status: 'creating' }
  | { status: 'done'; url: string }
  | { status: 'error'; message: string }

interface Props {
  draft: PlaylistDraft
  accounts: PlaylistAccount[]
  onRename: (name: string) => void
  onRemove: (uri: string) => void
  onClear: () => void
}

const MISSING_SCOPE_MESSAGE =
  'This account has not allowed playlist creation yet. Start a new session and log in again with it.'

// Left slide-out panel: the playlist being built, and "Create in Spotify" for
// the selected accounts (host selected by default).
export default function PlaylistDrawer({ draft, accounts, onRename, onRemove, onClear }: Props) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Record<AccountKey, boolean>>({ host: true, guest: false })
  const [results, setResults] = useState<Partial<Record<AccountKey, CreateResult>>>({})

  const creating = Object.values(results).some((r) => r?.status === 'creating')
  const targets = accounts.filter((a) => selected[a.key])
  const name = draft.name.trim()
  const canCreate = !creating && draft.songs.length > 0 && name.length > 0 && targets.length > 0

  async function createIn(account: PlaylistAccount) {
    if (!account.accessToken) {
      setResults((prev) => ({ ...prev, [account.key]: { status: 'error', message: 'No token for this account.' } }))
      return
    }
    setResults((prev) => ({ ...prev, [account.key]: { status: 'creating' } }))
    log.info('creating playlist in Spotify', { account: account.key, songs: draft.songs.length })
    try {
      const playlist = await createPlaylistWithSongs(
        account.accessToken,
        name,
        'Made with Shufflerion',
        draft.songs.map((s) => s.Url),
      )
      log.info('playlist created', { account: account.key, playlistId: playlist.id })
      setResults((prev) => ({ ...prev, [account.key]: { status: 'done', url: playlist.url } }))
    } catch (err) {
      const message =
        err instanceof PlaylistError
          ? err.missingScope ? MISSING_SCOPE_MESSAGE : err.message
          : 'Network error, try again.'
      log.error('playlist creation failed', { account: account.key, err })
      setResults((prev) => ({ ...prev, [account.key]: { status: 'error', message } }))
    }
  }

  async function handleCreate() {
    if (!canCreate) return
    setResults({})
    await Promise.all(targets.map(createIn))
  }

  return (
    <>
      {/* Tab on the left edge */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`absolute left-0 top-1/2 -translate-y-1/2 z-20 px-2 py-4 rounded-r-2xl
                    border border-l-0 border-void-accent/40 bg-void-surface/80 backdrop-blur-xl
                    text-xs font-semibold tracking-widest text-white/80 [writing-mode:vertical-rl] rotate-180
                    hover:text-white hover:shadow-[0_0_16px_rgba(230,57,196,0.5)] transition-all
                    ${open ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
        aria-label="Open your playlist"
      >
        PLAYLIST · {draft.songs.length}
      </button>

      {/* Backdrop */}
      <div
        onClick={() => setOpen(false)}
        className={`absolute inset-0 z-30 bg-black/50 backdrop-blur-sm transition-opacity duration-300
                    ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        aria-hidden
      />

      {/* Panel */}
      <aside
        className={`absolute left-0 top-0 bottom-0 z-40 w-[min(360px,90vw)] flex flex-col
                    border-r border-void-accent/30 bg-void-surface/95 backdrop-blur-xl
                    shadow-[0_0_40px_rgba(139,92,246,0.35)] transition-transform duration-300
                    ${open ? 'translate-x-0' : '-translate-x-full'}`}
        aria-hidden={!open}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
          <h2 className="text-sm font-black uppercase tracking-[0.2em] text-gradient">Your playlist</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="w-8 h-8 rounded-full text-void-muted hover:text-white hover:bg-white/10"
            aria-label="Close playlist panel"
          >
            ✕
          </button>
        </div>

        <div className="px-5 pb-3 shrink-0">
          <input
            value={draft.name}
            onChange={(e) => onRename(e.target.value)}
            placeholder="Playlist name"
            className="input-field w-full text-sm"
            aria-label="Playlist name"
          />
        </div>

        {/* Songs */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 space-y-1.5">
          {draft.songs.length === 0 ? (
            <p className="text-void-muted text-sm text-center mt-10 px-6">
              Add songs with the <span className="text-white">+</span> button in the song list.
            </p>
          ) : (
            draft.songs.map((song, i) => (
              <div key={song.Url} className="flex items-center gap-3 px-2 py-2 rounded-xl hover:bg-white/5">
                <span className="text-[10px] text-void-muted w-4 text-right tabular-nums">{i + 1}</span>
                <img src={song.Image} alt="" className="w-9 h-9 rounded-md object-cover shrink-0 bg-void-bg" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white/90 truncate">{song.Title}</p>
                  <p className="text-xs text-void-muted truncate">{song.Artist}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(song.Url)}
                  className="w-7 h-7 rounded-full text-void-muted hover:text-red-300 hover:bg-red-500/10 shrink-0"
                  aria-label={`Remove ${song.Title}`}
                >
                  ✕
                </button>
              </div>
            ))
          )}
        </div>

        {/* Create */}
        <div className="shrink-0 border-t border-white/10 px-5 py-4 space-y-3">
          <p className="text-[10px] uppercase tracking-[0.2em] text-void-muted">Create in</p>
          <div className="space-y-2">
            {accounts.map((account) => {
              const result = results[account.key]
              return (
                <div key={account.key}>
                  <label className="flex items-center gap-2 text-sm text-white/85 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected[account.key]}
                      disabled={creating}
                      onChange={(e) => setSelected((prev) => ({ ...prev, [account.key]: e.target.checked }))}
                      className="accent-[#e639c4] w-4 h-4"
                    />
                    <span className="truncate">{account.label}</span>
                    <span className="text-[10px] text-void-muted uppercase">{account.key}</span>
                  </label>
                  {result?.status === 'creating' && <p className="text-xs text-void-muted ml-6 mt-1">Creating…</p>}
                  {result?.status === 'done' && (
                    <a
                      href={result.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-void-accent hover:underline ml-6 mt-1 inline-block"
                    >
                      Created · open in Spotify ↗
                    </a>
                  )}
                  {result?.status === 'error' && <p className="text-xs text-red-300 ml-6 mt-1">{result.message}</p>}
                </div>
              )
            })}
          </div>

          <button type="button" onClick={handleCreate} disabled={!canCreate} className="btn-primary w-full">
            {creating ? 'Creating…' : 'Create in Spotify'}
          </button>
          {draft.songs.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onClear()
                setResults({})
              }}
              disabled={creating}
              className="w-full text-xs text-void-muted hover:text-white"
            >
              Clear playlist
            </button>
          )}
        </div>
      </aside>
    </>
  )
}
