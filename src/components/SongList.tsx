import { useEffect, useRef } from 'react'
import type { Song } from '../types'

interface Props {
  songs: Song[]
  currentIndex: number
  furthestIndex: number // songs are revealed up to the furthest one reached (going back keeps them visible)
  hasStarted: boolean
  failedIndices: Set<number>
  isInPlaylist: (uri: string) => boolean
  onTogglePlaylist: (song: Song) => void
}

export default function SongList({
  songs,
  currentIndex,
  furthestIndex,
  hasStarted,
  failedIndices,
  isInPlaylist,
  onTogglePlaylist,
}: Props) {
  const currentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    currentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [currentIndex])

  if (!hasStarted || songs.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-void-muted text-sm">Songs will appear here as they play</p>
      </div>
    )
  }

  const revealedSongs = songs.slice(0, Math.max(furthestIndex, currentIndex) + 1)

  return (
    <div className="flex flex-col h-full">
      <p className="text-xs text-void-muted uppercase tracking-[0.2em] mb-2 px-3 shrink-0">
        Played · {revealedSongs.length} song{revealedSongs.length !== 1 ? 's' : ''}
      </p>

      {/* Padding inside the scroll area keeps the glow of the current row from being clipped */}
      <div className="overflow-y-auto flex-1 space-y-2 p-4">
        {revealedSongs.map((song, i) => {
          const isCurrent = i === currentIndex
          const isFailed = failedIndices.has(i)

          return (
            <div
              key={`${song.Url}-${i}`}
              ref={isCurrent ? currentRef : undefined}
              className={`
                flex items-center gap-3 px-3 py-2.5 rounded-2xl border transition-all duration-300
                ${isCurrent
                  ? 'border-void-accent/70 bg-gradient-to-r from-void-violet/25 via-void-accent/15 to-transparent animate-glow-row'
                  : ''}
                ${isFailed ? 'border-red-800/50 bg-red-900/20 opacity-60' : ''}
                ${!isCurrent && !isFailed ? 'border-white/5 bg-white/[0.03] hover:bg-white/[0.06]' : ''}
              `}
            >
              {/* Thumbnail */}
              <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-void-surface">
                {song.Image ? (
                  <img src={song.Image} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-void-muted text-xs">♪</div>
                )}
                {isCurrent && !isFailed && (
                  <div className="absolute inset-0 bg-black/50 flex items-end justify-center gap-[2px] pb-2">
                    <EqualizerBars />
                  </div>
                )}
                {isFailed && (
                  <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                    <span className="text-red-400 text-xs">✕</span>
                  </div>
                )}
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <p
                  className={`text-sm font-semibold truncate ${
                    isCurrent ? 'text-gradient' : isFailed ? 'text-red-400/70' : 'text-white/80'
                  }`}
                >
                  {song.Title}
                </p>
                <p className="text-xs truncate text-void-muted">{song.Artist}</p>
                {isFailed && <p className="text-xs text-red-400/60 mt-0.5">Not available</p>}
              </div>

              {/* Right side */}
              {!isFailed && (
                <div className="flex items-center gap-2 shrink-0">
                  {song.Explicit && (
                    <span className="text-[10px] border border-void-muted/40 text-void-muted px-1.5 py-0.5 rounded">
                      E
                    </span>
                  )}
                  <span className="text-xs text-void-muted tabular-nums">{formatDuration(song.Duration)}</span>
                  <PlaylistToggle added={isInPlaylist(song.Url)} onClick={() => onTogglePlaylist(song)} />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function PlaylistToggle({ added, onClick }: { added: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={added ? 'Remove from your playlist' : 'Add to your playlist'}
      aria-label={added ? 'Remove from your playlist' : 'Add to your playlist'}
      aria-pressed={added}
      className={`w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold transition-all duration-200
        ${added
          ? 'bg-gradient-to-br from-void-violet to-void-accent text-white shadow-[0_0_12px_rgba(230,57,196,0.7)]'
          : 'border border-white/15 text-void-muted hover:text-white hover:border-void-accent/70 hover:shadow-[0_0_10px_rgba(230,57,196,0.5)]'}`}
    >
      {added ? '✓' : '+'}
    </button>
  )
}

// Tiny animated bars shown over the thumbnail of the current song
function EqualizerBars() {
  return (
    <>
      {[0, 0.2, 0.4].map((delay) => (
        <span
          key={delay}
          className="w-[3px] h-4 rounded-full bg-gradient-to-t from-void-violet to-void-accent origin-bottom animate-pulse"
          style={{ animationDelay: `${delay}s`, animationDuration: '0.9s' }}
        />
      ))}
    </>
  )
}

function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000)
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${min}:${sec.toString().padStart(2, '0')}`
}
