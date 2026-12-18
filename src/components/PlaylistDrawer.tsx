import { useEffect, useState } from 'react'
import type { PlaylistAccountKey, PlaylistDraft, PlaylistRemoteLink } from '../utils/storage'
import { usePlaylistSync, type PlaylistAccount, type SyncAction } from '../hooks/usePlaylistSync'

export type { PlaylistAccount }

interface Props {
  draft: PlaylistDraft
  accounts: PlaylistAccount[]
  canPlay: boolean // the Spotify player is ready
  playingIndex: number | null // index of the draft song playing, when the playlist is the source
  onPlay: (index: number) => void
  onRename: (name: string) => void
  onRemove: (uri: string) => void
  onClear: () => void
  setRemote: (account: PlaylistAccountKey, link: PlaylistRemoteLink | null) => void
}

const STATUS_TEXT: Record<SyncAction, string> = {
  create: 'Not in Spotify yet',
  update: 'Local changes not in Spotify',
  synced: 'Up to date in Spotify',
  busy: '',
}

// Left slide-out panel: the playlist being built. It can be played, and created
// or updated in Spotify for the selected accounts (host selected by default).
export default function PlaylistDrawer({
  draft,
  accounts,
  canPlay,
  playingIndex,
  onPlay,
  onRename,
  onRemove,
  onClear,
  setRemote,
}: Props) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Record<PlaylistAccountKey, boolean>>(() => ({
    host: true,
    guest: !!draft.remote?.guest,
  }))
  const sync = usePlaylistSync(draft, accounts, setRemote)

  // Compare with Spotify every time the panel opens
  useEffect(() => {
    if (open) void sync.check()
    // Only on open: checking on every edit would call Spotify on each keystroke
  }, [open])

  const name = draft.name.trim()
  const targets = accounts.filter((a) => selected[a.key])
  const actions = targets.map((a) => sync.actionFor(a.key))
  const busy = accounts.some((a) => sync.actionFor(a.key) === 'busy')
  const needsWork = actions.filter((a) => a === 'create' || a === 'update')
  const canSave = !busy && draft.songs.length > 0 && name.length > 0 && needsWork.length > 0

  const buttonLabel = busy
    ? 'Working…'
    : targets.length === 0
      ? 'Select an account'
      : needsWork.length === 0
        ? 'Up to date in Spotify ✓'
        : actions.includes('update')
          ? 'Update playlist in Spotify'
          : 'Create in Spotify'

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
                    ${playingIndex !== null ? 'shadow-[0_0_18px_rgba(230,57,196,0.6)] text-white' : ''}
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
        className={`absolute left-0 top-0 bottom-0 z-40 w-[min(380px,90vw)] flex flex-col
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

        <div className="px-5 pb-3 shrink-0 flex gap-2">
          <input
            value={draft.name}
            onChange={(e) => onRename(e.target.value)}
            placeholder="Playlist name"
            className="input-field flex-1 min-w-0 text-sm"
            aria-label="Playlist name"
          />
          <button
            type="button"
            onClick={() => onPlay(0)}
            disabled={!canPlay || draft.songs.length === 0}
            className="btn-primary px-4 shrink-0"
            title="Play your playlist from the first song"
          >
            ▶ Play
          </button>
        </div>

        {/* Songs */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 space-y-1.5">
          {draft.songs.length === 0 ? (
            <p className="text-void-muted text-sm text-center mt-10 px-6">
              Add songs with the <span className="text-white">+</span> button in the song list.
            </p>
          ) : (
            draft.songs.map((song, i) => {
              const isPlayingRow = playingIndex === i
              return (
                <div
                  key={song.Url}
                  className={`group flex items-center gap-3 px-2 py-2 rounded-xl border transition-all
                    ${isPlayingRow
                      ? 'border-void-accent/60 bg-gradient-to-r from-void-violet/25 via-void-accent/10 to-transparent animate-glow-row'
                      : 'border-transparent hover:bg-white/5'}`}
                >
                  <button
                    type="button"
                    onClick={() => onPlay(i)}
                    disabled={!canPlay}
                    className="flex flex-1 min-w-0 items-center gap-3 text-left disabled:cursor-default"
                    title={`Play your playlist from "${song.Title}"`}
                  >
                    <span className="text-[10px] text-void-muted w-4 text-right tabular-nums">
                      <span className={isPlayingRow ? 'hidden' : 'group-hover:hidden'}>{i + 1}</span>
                      <span className={isPlayingRow ? 'text-void-accent' : 'hidden group-hover:inline text-white'}>▶</span>
                    </span>
                    <img src={song.Image} alt="" className="w-9 h-9 rounded-md object-cover shrink-0 bg-void-bg" />
                    <span className="flex-1 min-w-0">
                      <span className={`block text-sm truncate ${isPlayingRow ? 'text-gradient font-semibold' : 'text-white/90'}`}>
                        {song.Title}
                      </span>
                      <span className="block text-xs text-void-muted truncate">{song.Artist}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(song.Url)}
                    className="w-7 h-7 rounded-full text-void-muted hover:text-red-300 hover:bg-red-500/10 shrink-0"
                    aria-label={`Remove ${song.Title}`}
                  >
                    ✕
                  </button>
                </div>
              )
            })
          )}
        </div>

        {/* Save to Spotify */}
        <div className="shrink-0 border-t border-white/10 px-5 py-4 space-y-3">
          <p className="text-[10px] uppercase tracking-[0.2em] text-void-muted">Save in Spotify</p>
          <div className="space-y-2">
            {accounts.map((account) => {
              const state = sync.states[account.key]
              const action = sync.actionFor(account.key)
              const link = draft.remote?.[account.key]
              return (
                <div key={account.key}>
                  <label className="flex items-center gap-2 text-sm text-white/85 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected[account.key]}
                      disabled={busy}
                      onChange={(e) => setSelected((prev) => ({ ...prev, [account.key]: e.target.checked }))}
                      className="accent-[#e639c4] w-4 h-4"
                    />
                    <span className="truncate">{account.label}</span>
                    <span className="text-[10px] text-void-muted uppercase">{account.key}</span>
                  </label>
                  <div className="ml-6 mt-1 text-xs flex flex-wrap items-center gap-x-2">
                    {state?.kind === 'checking' && <span className="text-void-muted">Checking Spotify…</span>}
                    {state?.kind === 'saving' && <span className="text-void-muted">Saving…</span>}
                    {state?.kind === 'error' && <span className="text-red-300">{state.message}</span>}
                    {state?.kind !== 'checking' && state?.kind !== 'saving' && state?.kind !== 'error' && (
                      <span className={action === 'synced' ? 'text-emerald-300/90' : action === 'update' ? 'text-amber-200/90' : 'text-void-muted'}>
                        {STATUS_TEXT[action]}
                      </span>
                    )}
                    {link && (
                      <a href={link.url} target="_blank" rel="noreferrer" className="text-void-accent hover:underline">
                        open ↗
                      </a>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          <button
            type="button"
            onClick={() => void sync.save(targets)}
            disabled={!canSave}
            className="btn-primary w-full"
          >
            {buttonLabel}
          </button>
          <button
            type="button"
            onClick={() => {
              onClear()
              sync.reset()
            }}
            disabled={busy}
            className="w-full text-xs text-void-muted hover:text-white"
            title="Start a new empty playlist. Playlists already saved stay in Spotify."
          >
            Start a new playlist
          </button>
        </div>
      </aside>
    </>
  )
}
