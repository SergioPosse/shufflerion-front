import { useState } from 'react'
import { setSpotifyVolume } from '../services/spotifyApi'

interface Props {
  accessToken: string
  deviceId: string
}

export default function VolumeControl({ accessToken, deviceId }: Props) {
  const [volume, setVolume] = useState(50)

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    setVolume(Number(e.target.value))
  }

  async function handleRelease() {
    await setSpotifyVolume(accessToken, deviceId, volume)
  }

  return (
    <div className="w-full flex items-center gap-3">
      <VolumeIcon muted={volume === 0} />
      <input
        type="range"
        min={0}
        max={100}
        value={volume}
        onChange={handleChange}
        onMouseUp={handleRelease}
        onTouchEnd={handleRelease}
        style={{
          // Filled part of the track: violet → fuchsia up to the current volume
          background: `linear-gradient(to right, #8b5cf6, #e639c4 ${volume}%, rgba(255,255,255,0.15) ${volume}%)`,
        }}
        className="flex-1 h-1 rounded-full appearance-none cursor-pointer
                   [&::-webkit-slider-thumb]:appearance-none
                   [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5
                   [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:rounded-full
                   [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(230,57,196,0.9)]"
        aria-label="Volume"
      />
      <span className="text-xs text-void-muted w-7 text-right">{volume}</span>
    </div>
  )
}

function VolumeIcon({ muted }: { muted: boolean }) {
  return muted ? (
    <svg viewBox="0 0 24 24" className="w-5 h-5 text-void-muted fill-current shrink-0" aria-hidden>
      <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="w-5 h-5 text-void-muted fill-current shrink-0" aria-hidden>
      <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
    </svg>
  )
}
