import { useEffect, useRef, useState } from 'react'

interface Props {
  player: Spotify.Player | null
  isPlaying: boolean
}

const SYNC_MS = 1000 // read the real position from the SDK (local call, no network)
const TICK_MS = 250 // interpolate between syncs so the bar moves smoothly

interface Snapshot {
  position: number
  duration: number
  paused: boolean
  at: number // Date.now() when the snapshot was taken
}

// Song progress with seeking. The SDK has no progress event, so the position is
// read periodically and interpolated in between.
export default function ProgressBar({ player, isPlaying }: Props) {
  const snapshotRef = useRef<Snapshot>({ position: 0, duration: 0, paused: true, at: Date.now() })
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [dragValue, setDragValue] = useState<number | null>(null)

  useEffect(() => {
    if (!player) return
    let cancelled = false

    const sync = async () => {
      const state = await player.getCurrentState()
      if (cancelled || !state) return
      snapshotRef.current = { position: state.position, duration: state.duration, paused: state.paused, at: Date.now() }
      setDuration(state.duration)
    }
    const tick = () => {
      const s = snapshotRef.current
      const elapsed = s.paused ? 0 : Date.now() - s.at
      setPosition(Math.min(s.position + elapsed, s.duration))
    }

    void sync()
    const syncId = setInterval(sync, SYNC_MS)
    const tickId = setInterval(tick, TICK_MS)
    return () => {
      cancelled = true
      clearInterval(syncId)
      clearInterval(tickId)
    }
  }, [player, isPlaying])

  async function handleRelease() {
    if (dragValue === null || !player) return
    const target = dragValue
    setDragValue(null)
    snapshotRef.current = { ...snapshotRef.current, position: target, at: Date.now() }
    setPosition(target)
    await player.seek(target)
  }

  const shown = dragValue ?? position
  const percent = duration > 0 ? (shown / duration) * 100 : 0

  return (
    <div className="w-full max-w-md flex items-center gap-3">
      <span className="text-xs text-void-muted tabular-nums w-10 text-right">{formatTime(shown)}</span>
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={1000}
        value={shown}
        disabled={duration === 0}
        onChange={(e) => setDragValue(Number(e.target.value))}
        onMouseUp={handleRelease}
        onTouchEnd={handleRelease}
        onKeyUp={handleRelease}
        style={{
          background: `linear-gradient(to right, #8b5cf6, #e639c4 ${percent}%, rgba(255,255,255,0.15) ${percent}%)`,
        }}
        className="flex-1 h-1 rounded-full appearance-none cursor-pointer disabled:cursor-default
                   [&::-webkit-slider-thumb]:appearance-none
                   [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3
                   [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:rounded-full
                   [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(230,57,196,0.9)]"
        aria-label="Song progress"
      />
      <span className="text-xs text-void-muted tabular-nums w-10">{formatTime(duration)}</span>
    </div>
  )
}

function formatTime(ms: number): string {
  const totalSec = Math.floor(ms / 1000)
  return `${Math.floor(totalSec / 60)}:${(totalSec % 60).toString().padStart(2, '0')}`
}
