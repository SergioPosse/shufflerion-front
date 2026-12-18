import { useEffect, useMemo, useRef } from 'react'

// Decorative audio visualizer.
// The Spotify Web Playback SDK plays DRM-protected audio inside a cross-origin
// iframe, so the real waveform cannot be read (and Spotify's audio-analysis
// endpoint is no longer available). This draws a procedural animation instead:
// a unique pattern per song (seeded by its URI) that comes alive while playing
// and settles down when paused.

const BAR_COUNT = 72
const IDLE_ENERGY = 0.06
const ENERGY_EASING = 0.05

interface Props {
  isPlaying: boolean
  seed: string
  className?: string
}

interface BarParams {
  f1: number
  f2: number
  ph1: number
  ph2: number
}

function hashString(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

// Small deterministic PRNG so the same song always gets the same pattern
function mulberry32(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildParams(seed: string) {
  const random = mulberry32(hashString(seed || 'shufflerion'))
  const bars: BarParams[] = Array.from({ length: BAR_COUNT }, () => ({
    f1: 1.5 + random() * 3.5,
    f2: 3 + random() * 6,
    ph1: random() * Math.PI * 2,
    ph2: random() * Math.PI * 2,
  }))
  const bpm = 88 + random() * 44
  return { bars, bpm }
}

export default function WaveVisualizer({ isPlaying, seed, className = '' }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const playingRef = useRef(isPlaying)
  const params = useMemo(() => buildParams(seed), [seed])
  const paramsRef = useRef(params)

  useEffect(() => { playingRef.current = isPlaying }, [isPlaying])
  useEffect(() => { paramsRef.current = params }, [params])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timeScale = reducedMotion ? 0.25 : 1
    let width = 0
    let height = 0
    let energy = IDLE_ENERGY
    let frame = 0

    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      width = rect.width
      height = rect.height
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    const draw = (now: number) => {
      const { bars, bpm } = paramsRef.current
      const time = (now / 1000) * timeScale
      const target = playingRef.current ? 1 : IDLE_ENERGY
      energy += (target - energy) * ENERGY_EASING

      ctx.clearRect(0, 0, width, height)
      if (width === 0 || height === 0) {
        frame = requestAnimationFrame(draw)
        return
      }

      const gradient = ctx.createLinearGradient(0, 0, width, 0)
      gradient.addColorStop(0, '#6d28d9')
      gradient.addColorStop(0.5, '#e639c4')
      gradient.addColorStop(1, '#6d28d9')

      // Pulse that imitates a beat at the song's pseudo-tempo
      const beat = 0.72 + 0.28 * Math.pow(0.5 + 0.5 * Math.sin(time * Math.PI * 2 * (bpm / 60)), 6)
      const mid = height / 2

      // Soft background wave
      ctx.beginPath()
      ctx.moveTo(0, mid)
      for (let x = 0; x <= width; x += 6) {
        const p = x / width
        const y =
          Math.sin(p * Math.PI * 4 + time * 1.6) * 0.5 +
          Math.sin(p * Math.PI * 9 - time * 2.3) * 0.3
        ctx.lineTo(x, mid + y * mid * 0.55 * energy * Math.sin(p * Math.PI))
      }
      ctx.strokeStyle = gradient
      ctx.globalAlpha = 0.35
      ctx.lineWidth = 2
      ctx.shadowBlur = 0
      ctx.stroke()
      ctx.globalAlpha = 1

      // Mirrored bars, taller towards the center
      const barWidth = width / bars.length
      const gap = barWidth * 0.38
      ctx.beginPath()
      bars.forEach((bar, i) => {
        const centerWeight = 0.3 + 0.7 * Math.sin((Math.PI * (i + 0.5)) / bars.length)
        const wave =
          (0.5 + 0.5 * Math.sin(time * bar.f1 + bar.ph1)) * 0.6 +
          (0.5 + 0.5 * Math.sin(time * bar.f2 + bar.ph2)) * 0.4
        const barHeight = Math.max(2, wave * centerWeight * beat * energy * height * 0.92)
        const w = barWidth - gap
        ctx.roundRect(i * barWidth + gap / 2, mid - barHeight / 2, w, barHeight, w / 2)
      })
      ctx.fillStyle = gradient
      ctx.shadowColor = 'rgba(230, 57, 196, 0.8)'
      ctx.shadowBlur = 14
      ctx.fill()

      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  return <canvas ref={canvasRef} className={`block w-full ${className}`} aria-hidden />
}
