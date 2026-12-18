import { useRef, useState, type MouseEvent } from 'react'
import type { Song } from '../types'

const MAX_TILT_DEG = 12

interface Props {
  song: Song | null
  isPlaying: boolean
}

// Album cover with ambient glow and a 3D parallax tilt that follows the mouse
export default function NowPlaying({ song, isPlaying }: Props) {
  const coverRef = useRef<HTMLDivElement>(null)
  const [tilt, setTilt] = useState({ x: 0, y: 0, shineX: 50, shineY: 50 })

  function handleMouseMove(e: MouseEvent<HTMLDivElement>) {
    const rect = coverRef.current?.getBoundingClientRect()
    if (!rect) return
    const px = (e.clientX - rect.left) / rect.width
    const py = (e.clientY - rect.top) / rect.height
    setTilt({
      x: (0.5 - py) * MAX_TILT_DEG * 2,
      y: (px - 0.5) * MAX_TILT_DEG * 2,
      shineX: px * 100,
      shineY: py * 100,
    })
  }

  function resetTilt() {
    setTilt({ x: 0, y: 0, shineX: 50, shineY: 50 })
  }

  return (
    <div className="w-full flex flex-col items-center gap-6">
      {/* Cover */}
      <div className={`relative w-[min(100%,46vh)] aspect-square ${isPlaying ? 'animate-float' : ''}`}>
        {/* Ambient glow: blurred copy of the cover */}
        {song?.Image && (
          <img
            src={song.Image}
            alt=""
            aria-hidden
            className={`absolute inset-0 w-full h-full object-cover rounded-3xl blur-3xl saturate-150 scale-110
                        transition-opacity duration-700 ${isPlaying ? 'opacity-70' : 'opacity-35'}`}
          />
        )}

        <div style={{ perspective: '1000px' }} className="relative w-full h-full">
          <div
            ref={coverRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={resetTilt}
            style={{ transform: `rotateX(${tilt.x}deg) rotateY(${tilt.y}deg)` }}
            className={`relative w-full h-full rounded-3xl overflow-hidden bg-void-surface
                        border border-white/10 transition-transform duration-200 ease-out
                        ${isPlaying && song ? 'animate-glow' : ''}`}
          >
            {song?.Image ? (
              <img
                key={song.Url}
                src={song.Image}
                alt={`${song.Title} album art`}
                style={{ transform: `translate(${-tilt.y * 0.6}px, ${tilt.x * 0.6}px) scale(1.08)` }}
                className="w-full h-full object-cover transition-transform duration-200 ease-out"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <MusicNote />
              </div>
            )}

            {/* Light reflection that follows the mouse */}
            <div
              className="absolute inset-0 pointer-events-none mix-blend-overlay"
              style={{
                background: `radial-gradient(circle at ${tilt.shineX}% ${tilt.shineY}%, rgba(255,255,255,0.35), transparent 55%)`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Track info */}
      <div className="w-full text-center px-4">
        {song ? (
          <>
            <p className="font-black text-3xl text-white truncate drop-shadow-[0_0_18px_rgba(230,57,196,0.45)]">
              {song.Title}
            </p>
            <p className="text-void-muted text-base truncate mt-1">
              {song.Artist}
              {song.Explicit && (
                <span className="ml-2 align-middle text-[10px] border border-void-muted/40 px-1.5 py-0.5 rounded">
                  E
                </span>
              )}
            </p>
          </>
        ) : (
          <p className="text-void-muted">No song playing</p>
        )}
      </div>
    </div>
  )
}

function MusicNote() {
  return (
    <svg viewBox="0 0 24 24" className="w-16 h-16 text-void-muted fill-current" aria-hidden>
      <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
    </svg>
  )
}
