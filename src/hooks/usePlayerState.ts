import { useState, useRef, useCallback, useEffect } from 'react'
import type { Song } from '../types'
import { activateDevice, disableRepeatAndShuffle, playTracks } from '../services/spotifyApi'
import { createLogger } from '../utils/logger'

// Playback model: "Spotify owns the queue".
//
// - `songs` is the accumulated list of every batch fetched in this session
//   (batch 1 = indexes 0..29, batch 2 = 30..59, ...). Batches are appended,
//   never replaced, so next/previous work across batches.
// - Every play request sends the songs from the chosen index onwards (the
//   "context"). Spotify plays them in order by itself: no song-end race.
// - The app follows which song is playing (by URI) to update the UI, so
//   next/previous from the phone or media keys stay in sync too.
// - Only the end of a context is handled by the app: wait for the SDK to settle,
//   fetch more songs if needed, and play the next context.
// - Every play is confirmed: the requested song must really be playing, or the
//   play request is sent again.

const MAX_PLAY_ATTEMPTS = 3
const RETRY_DELAY_MS = 800
const TRANSFER_SETTLE_MS = 1500 // wait after a fallback transfer so it cannot override `play`
const MAX_CONTEXT_TRACKS = 100 // songs sent per play request
const MAX_CONSECUTIVE_FAILURES = 5 // stop skipping if too many songs fail in a row
const CONTEXT_END_SETTLE_MS = 2000 // let the SDK finish its own end-of-context reset before playing
const CONFIRM_POLL_MS = 250
const CONFIRM_TIMEOUT_MS = 7000 // max wait for the requested song to be audibly playing
const CONFIRM_MIN_POSITION_MS = 1200 // song must have played this long to count as confirmed
const MAX_REPLAYS = 2 // re-send play when the SDK did not switch to the requested song

const log = createLogger('player')

type PlayReason = 'start' | 'manual-next' | 'manual-prev' | 'context-ended'

interface PlaybackContext {
  start: number // index in `songs` of the first URI sent
  uris: string[]
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function describeState(state: Spotify.PlaybackState) {
  return {
    track: state.track_window.current_track.name,
    paused: state.paused,
    loading: state.loading,
    position: state.position,
    duration: state.duration,
    repeat: state.repeat_mode,
    shuffle: state.shuffle,
  }
}

// Same track? Spotify may relink a track to another version available in the
// market; the requested URI is then kept in `linked_from`.
function trackMatchesUri(track: Spotify.Track, uri: string): boolean {
  return track.uri === uri || track.linked_from?.uri === uri
}

function normalizeTitle(title: string): string {
  return title.trim().toLocaleLowerCase()
}

// Is the SDK's current track the song we asked for? URI first: titles are not
// reliable (capitalization differs between backend and SDK). Title is a last resort.
function isExpectedTrack(track: Spotify.Track, expected: Song): boolean {
  return trackMatchesUri(track, expected.Url) || normalizeTitle(track.name) === normalizeTitle(expected.Title)
}

// Position of the current track inside the context, searching forward from the
// current song first (the same song can appear twice in a session).
function findInContext(context: PlaybackContext, track: Spotify.Track, fromRelative: number): number {
  const { uris } = context
  for (let i = Math.max(0, fromRelative); i < uris.length; i++) {
    if (trackMatchesUri(track, uris[i])) return i
  }
  for (let i = 0; i < Math.min(fromRelative, uris.length); i++) {
    if (trackMatchesUri(track, uris[i])) return i
  }
  return -1
}

interface UsePlayerStateOptions {
  player: Spotify.Player | null
  deviceId: string | null
  accessToken: string | null
  songs: Song[]
  resumeIndex?: number // position of a resumed session; Start plays from here
  // Fetches a new batch, appends it to `songs` and returns the new songs only
  onSongsExhausted: () => Promise<Song[]>
}

export function usePlayerState({
  player,
  deviceId,
  accessToken,
  songs,
  resumeIndex,
  onSongsExhausted,
}: UsePlayerStateOptions) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentSongIndex, setCurrentSongIndex] = useState(0)
  const [furthestIndex, setFurthestIndex] = useState(0)
  const [hasStarted, setHasStarted] = useState(false)
  const [failedIndices, setFailedIndices] = useState<Set<number>>(new Set())

  const isPlayingRef = useRef(false)
  const currentSongIndexRef = useRef(0)
  const songsRef = useRef<Song[]>(songs)
  const contextRef = useRef<PlaybackContext | null>(null)
  const transitionRef = useRef(false) // true while the app is changing songs itself
  const accessTokenRef = useRef<string | null>(accessToken)
  const deviceIdRef = useRef<string | null>(deviceId)
  const playerRef = useRef<Spotify.Player | null>(player)

  useEffect(() => { songsRef.current = songs }, [songs])
  useEffect(() => { accessTokenRef.current = accessToken }, [accessToken])
  useEffect(() => { deviceIdRef.current = deviceId }, [deviceId])
  useEffect(() => { playerRef.current = player }, [player])

  const setCurrent = useCallback((index: number) => {
    currentSongIndexRef.current = index
    setCurrentSongIndex(index)
    setFurthestIndex((prev) => Math.max(prev, index))
  }, [])

  // Before the first Start, point the player at the resumed song
  useEffect(() => {
    if (hasStarted || resumeIndex === undefined) return
    setCurrent(resumeIndex)
  }, [resumeIndex, hasStarted, setCurrent])

  // Waits until the SDK reports the expected song audibly playing.
  const confirmPlaying = useCallback(async (song: Song): Promise<boolean> => {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS
    while (Date.now() < deadline) {
      await sleep(CONFIRM_POLL_MS)
      const state = await playerRef.current?.getCurrentState()
      if (
        state &&
        !state.paused &&
        state.position >= CONFIRM_MIN_POSITION_MS &&
        isExpectedTrack(state.track_window.current_track, song)
      ) {
        return true
      }
    }
    const state = await playerRef.current?.getCurrentState()
    log.warn('playback not confirmed', {
      expectedTitle: song.Title,
      expectedUri: song.Url,
      actualUri: state?.track_window.current_track.uri ?? null,
      ...(state ? describeState(state) : { state: null }),
    })
    return false
  }, [])

  // One play request, with retries. A transfer (PUT /me/player) is applied by
  // Spotify asynchronously and can land AFTER `play`, restoring the previous
  // track; it is only used as a fallback after a failed play, then left to settle.
  const sendPlay = useCallback(async (uris: string[], index: number): Promise<boolean> => {
    const token = accessTokenRef.current
    const device = deviceIdRef.current
    if (!token || !device) {
      log.warn('play aborted: missing token or device', { hasToken: !!token, hasDevice: !!device })
      return false
    }
    for (let attempt = 1; attempt <= MAX_PLAY_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        log.info('play failed before: transferring playback to the device first', { index, attempt })
        await activateDevice(token, device)
        await sleep(TRANSFER_SETTLE_MS)
      }
      if (await playTracks(token, device, uris)) {
        // Re-applied on every play: repeat would loop the queue, shuffle would break the host/guest order
        await disableRepeatAndShuffle(token, device)
        return true
      }
      log.warn('play attempt failed', { index, attempt })
      if (attempt < MAX_PLAY_ATTEMPTS) await sleep(RETRY_DELAY_MS)
    }
    return false
  }, [])

  // Plays songs[index] followed by the rest of the list as Spotify's queue.
  // Returns false only when the play request itself keeps failing.
  const startAt = useCallback(async (index: number, reason: PlayReason): Promise<boolean> => {
    const song = songsRef.current[index]
    if (!song) return false
    const uris = songsRef.current.slice(index, index + MAX_CONTEXT_TRACKS).map((s) => s.Url)
    log.info('play from', { index, title: song.Title, reason, queued: uris.length, total: songsRef.current.length })

    for (let replay = 0; replay <= MAX_REPLAYS; replay++) {
      if (replay > 0) log.warn('requested song is not playing, sending play again', { index, replay })
      if (!(await sendPlay(uris, index))) {
        log.error('song failed after all play attempts', { index, title: song.Title })
        return false
      }
      contextRef.current = { start: index, uris }
      setCurrent(index)
      if (await confirmPlaying(song)) {
        log.info('song confirmed playing', { index, title: song.Title })
        return true
      }
    }
    // Do not skip a song that may be fine: leave it selected so the user can press play
    log.error('could not confirm playback after replays', { index, title: song.Title })
    return true
  }, [sendPlay, confirmPlaying, setCurrent])

  // Moves playback to `index`, fetching and appending a new batch when needed,
  // and skipping songs whose play request keeps failing.
  const playFrom = useCallback(async (index: number, reason: PlayReason): Promise<void> => {
    if (transitionRef.current) {
      log.info('song change ignored: another one is in progress', { index, reason })
      return
    }
    transitionRef.current = true
    try {
      let target = Math.max(0, index)
      let failures = 0
      while (failures < MAX_CONSECUTIVE_FAILURES) {
        if (target >= songsRef.current.length) {
          log.info('end of the list, fetching a new batch', { total: songsRef.current.length })
          const newSongs = await onSongsExhausted()
          if (newSongs.length === 0) {
            log.error('new batch is empty, playback stops')
            return
          }
          songsRef.current = [...songsRef.current, ...newSongs]
        }
        if (await startAt(target, reason)) return
        setFailedIndices((prev) => new Set([...prev, target]))
        failures++
        target++
      }
      log.error('too many consecutive failures, giving up', { failures })
    } finally {
      transitionRef.current = false
    }
  }, [startAt, onSongsExhausted])

  // Spotify stopped after the last queued song: let the SDK finish its own reset
  // (it reloads a song paused at 0 and can override a play sent too early),
  // then continue with the next song.
  const handleContextEnd = useCallback(async () => {
    const next = currentSongIndexRef.current + 1
    log.info('queue finished, continuing', { next, waitMs: CONTEXT_END_SETTLE_MS })
    transitionRef.current = true
    await sleep(CONTEXT_END_SETTLE_MS)
    transitionRef.current = false
    await playFrom(next, 'context-ended')
  }, [playFrom])

  const handleNext = useCallback(() => {
    log.info('next pressed', { from: currentSongIndexRef.current })
    return playFrom(currentSongIndexRef.current + 1, 'manual-next')
  }, [playFrom])

  const handlePrev = useCallback(() => {
    log.info('previous pressed', { from: currentSongIndexRef.current })
    return playFrom(currentSongIndexRef.current - 1, 'manual-prev')
  }, [playFrom])

  const handleStart = useCallback(async () => {
    if (!player) {
      log.warn('start ignored: no player yet')
      return
    }
    if (!hasStarted) {
      const firstIndex = currentSongIndexRef.current // 0, or the resumed position
      log.info('start pressed', { index: firstIndex })
      setHasStarted(true)
      await playFrom(firstIndex, 'start')
    } else {
      log.info('start pressed: toggle play')
      await player.togglePlay()
    }
  }, [player, hasStarted, playFrom])

  const handleTogglePlay = useCallback(async () => {
    if (!player) return
    log.info('toggle play pressed', { wasPlaying: isPlayingRef.current })
    await player.togglePlay()
  }, [player])

  // Follow what Spotify is playing
  useEffect(() => {
    if (!player) return

    const onStateChange = (state: Spotify.PlaybackState | null) => {
      if (!state) {
        log.debug('state event: null (playback moved away from this device?)')
        return
      }

      const { paused, position } = state
      const track = state.track_window.current_track
      const wasPlaying = isPlayingRef.current
      isPlayingRef.current = !paused
      setIsPlaying(!paused)

      const context = contextRef.current
      const currentIndex = currentSongIndexRef.current
      const currentRelative = context ? currentIndex - context.start : -1
      const relative = context ? findInContext(context, track, currentRelative) : -1

      log.debug('state event', {
        ...describeState(state),
        wasPlaying,
        transition: transitionRef.current,
        currentIndex,
        playingIndex: context && relative >= 0 ? context.start + relative : null,
      })

      // While the app changes songs itself, confirmPlaying is in charge
      if (transitionRef.current || !context) return

      // The last queued song ended: Spotify stops (and may reload a song paused at 0)
      const atLastQueued = currentRelative === context.uris.length - 1
      if (atLastQueued && wasPlaying && paused && position === 0) {
        void handleContextEnd()
        return
      }

      // Spotify moved to another queued song (natural end, or next/prev from the phone)
      if (relative >= 0) {
        const playingIndex = context.start + relative
        if (playingIndex === currentIndex) return
        // A late event of the previous song (paused/loading) must not move the UI
        // back; a real "previous" from the phone arrives as an actually playing song.
        if (playingIndex < currentIndex && (state.paused || state.loading)) {
          log.debug('ignored stale event of an earlier song', { playingIndex, currentIndex })
          return
        }
        if (playingIndex > currentIndex + 1) {
          const skipped = Array.from({ length: playingIndex - currentIndex - 1 }, (_, i) => currentIndex + 1 + i)
          log.info('Spotify skipped songs (unavailable?)', { from: currentIndex, to: playingIndex, skipped })
          setFailedIndices((prev) => new Set([...prev, ...skipped]))
        }
        log.info('now playing', { index: playingIndex, title: songsRef.current[playingIndex]?.Title })
        setCurrent(playingIndex)
      }
    }

    player.addListener('player_state_changed', onStateChange)
    log.debug('state listener attached')
    return () => {
      player.removeListener('player_state_changed', onStateChange)
      log.debug('state listener detached')
    }
  }, [player, handleContextEnd, setCurrent])

  return {
    isPlaying,
    currentSongIndex,
    furthestIndex,
    hasStarted,
    failedIndices,
    handleStart,
    handleNext,
    handlePrev,
    handleTogglePlay,
  }
}
