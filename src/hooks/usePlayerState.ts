import { useState, useRef, useCallback, useEffect } from 'react'
import type { Song } from '../types'
import { activateDevice, disableRepeatAndShuffle, playSong } from '../services/spotifyApi'
import { createLogger } from '../utils/logger'

const MAX_RETRIES = 3
const RETRY_DELAY_MS = 800
const TRANSFER_SETTLE_MS = 1500 // wait after a fallback transfer so it cannot override `play`
const MAX_CONSECUTIVE_FAILURES = 5 // stop skipping if too many songs fail in a row
const LOOP_TOLERANCE_MS = 3000 // window around track end/start used to detect a repeat loop
const POST_PLAY_CHECK_MS = 2500 // diagnostic: verify the song is really playing after `play`

const log = createLogger('player')

type AdvanceReason = 'manual-next' | 'song-ended' | 'repeat-loop'

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

interface LastPlaybackState {
  trackUri: string
  position: number
  paused: boolean
  receivedAt: number
}

function normalizeTitle(title: string): string {
  return title.trim().toLocaleLowerCase()
}

// Is the SDK's current track the song we asked Spotify to play?
// Compares the URI first: titles are not reliable (the backend and the SDK can
// differ in capitalization, e.g. "eines" vs "Eines"). When Spotify relinks a
// track to another version available in the market, the requested URI is kept
// in `linked_from`. The case-insensitive title is only a last resort.
function isExpectedTrack(track: Spotify.Track, expected: Song | null): boolean {
  if (!expected) return false
  if (track.uri === expected.Url || track.linked_from?.uri === expected.Url) return true
  return normalizeTitle(track.name) === normalizeTitle(expected.Title)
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

// Detects a track that restarted on its own because repeat is enabled
// (e.g. re-enabled from another Spotify app mid-session). In that case the SDK
// never reports a pause, so the regular song-end check never fires.
function isRepeatLoop(
  last: LastPlaybackState | null,
  state: Spotify.PlaybackState,
  now: number,
): boolean {
  if (!last || last.paused || state.paused || state.duration <= 0) return false
  if (last.trackUri !== state.track_window.current_track.uri) return false

  const estimatedPosition = last.position + (now - last.receivedAt)
  const wasAtEnd = estimatedPosition >= state.duration - LOOP_TOLERANCE_MS
  const isAtStart = state.position < LOOP_TOLERANCE_MS
  return wasAtEnd && isAtStart
}

interface UsePlayerStateOptions {
  player: Spotify.Player | null
  deviceId: string | null
  accessToken: string | null
  songs: Song[]
  resumeIndex?: number // position of a resumed session; Start plays from here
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
  const [hasStarted, setHasStarted] = useState(false)
  const [failedIndices, setFailedIndices] = useState<Set<number>>(new Set())

  const isPlayingRef = useRef(false)
  const currentSongIndexRef = useRef(0)
  const songsRef = useRef<Song[]>(songs)
  const expectedSongRef = useRef<Song | null>(null) // song we last asked Spotify to play
  const endedRef = useRef(false)
  const accessTokenRef = useRef<string | null>(accessToken)
  const deviceIdRef = useRef<string | null>(deviceId)
  const lastStateRef = useRef<LastPlaybackState | null>(null)
  const playerRef = useRef<Spotify.Player | null>(player)

  useEffect(() => { songsRef.current = songs }, [songs])
  useEffect(() => { accessTokenRef.current = accessToken }, [accessToken])
  useEffect(() => { deviceIdRef.current = deviceId }, [deviceId])
  useEffect(() => { playerRef.current = player }, [player])

  // Before the first Start, point the player at the resumed song
  useEffect(() => {
    if (hasStarted || resumeIndex === undefined) return
    setCurrentSongIndex(resumeIndex)
    currentSongIndexRef.current = resumeIndex
  }, [resumeIndex, hasStarted])

  // Diagnostic only: a few seconds after `play` succeeded, ask the SDK what it
  // is actually doing. Flags the case "UI moved to the song but nothing plays".
  const schedulePostPlayCheck = useCallback((index: number, expected: Song) => {
    setTimeout(async () => {
      if (currentSongIndexRef.current !== index) return // already moved on
      const state = await playerRef.current?.getCurrentState()
      if (!state) {
        log.warn('post-play check: SDK returned no state (device not active?)', { index, expectedTitle: expected.Title })
        return
      }
      const current = describeState(state)
      const matchesExpected = isExpectedTrack(state.track_window.current_track, expected)
      if (state.paused || !matchesExpected) {
        log.warn('post-play check: song is NOT playing as expected', {
          index,
          expectedTitle: expected.Title,
          expectedUri: expected.Url,
          actualUri: state.track_window.current_track.uri,
          matchesExpected,
          ...current,
        })
      } else {
        log.debug('post-play check: ok', { index, ...current })
      }
    }, POST_PLAY_CHECK_MS)
  }, [])

  // Tries to play a song with up to MAX_RETRIES attempts.
  // Returns true on success, false if all attempts fail.
  const startSong = useCallback(async (index: number): Promise<boolean> => {
    const token = accessTokenRef.current
    const device = deviceIdRef.current
    const song = songsRef.current[index]
    log.info('startSong', { index, title: song?.Title, total: songsRef.current.length })
    if (!token || !device || !song) {
      log.warn('startSong aborted: missing data', {
        hasToken: !!token,
        hasDevice: !!device,
        hasSong: !!song,
      })
      return false
    }

    // `play?device_id=` already moves playback to the SDK device, so no transfer
    // is needed. A transfer (PUT /me/player) is applied asynchronously by
    // Spotify and can land AFTER `play`, restoring the previous track, position
    // and paused state. Only use it as a fallback when `play` fails, and give it
    // time to settle before playing again.
    let ok = false
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      log.debug('play attempt', { index, attempt })
      if (attempt > 1) {
        log.info('play failed before: transferring playback to the device first', { index, attempt })
        await activateDevice(token, device)
        await sleep(TRANSFER_SETTLE_MS)
      }
      ok = await playSong(token, device, song.Url)
      if (ok) break
      log.warn('play attempt failed', { index, attempt })
      if (attempt < MAX_RETRIES) await sleep(RETRY_DELAY_MS)
    }

    if (ok) {
      // Re-applied on every song in case repeat/shuffle was re-enabled elsewhere.
      await disableRepeatAndShuffle(token, device)
      expectedSongRef.current = song
      lastStateRef.current = null
      endedRef.current = false
      setCurrentSongIndex(index)
      currentSongIndexRef.current = index
      log.info('song started, end detection re-armed', { index, title: song.Title, uri: song.Url })
      schedulePostPlayCheck(index, song)
    } else {
      log.error('song failed after all retries', { index, title: song.Title })
      setFailedIndices((prev) => new Set([...prev, index]))
    }

    return ok
  }, [schedulePostPlayCheck])

  const advance = useCallback(async (reason: AdvanceReason) => {
    // Block the SDK listener immediately — when we skip, Spotify fires
    // player_state_changed (paused + position=0) for the interrupted song, which
    // looks identical to a natural song end and would cause a double-trigger + 403.
    endedRef.current = true
    log.info('advance', { reason, from: currentSongIndexRef.current, total: songsRef.current.length })

    let nextIndex = currentSongIndexRef.current + 1
    let failures = 0

    while (failures < MAX_CONSECUTIVE_FAILURES) {
      if (nextIndex >= songsRef.current.length) {
        // Ran out of songs — fetch a new batch
        log.info('song list exhausted, fetching a new batch')
        const newSongs = await onSongsExhausted()
        if (newSongs.length === 0) {
          log.error('new batch is empty, playback stops (end detection stays disarmed)')
          return
        }
        songsRef.current = newSongs
        setFailedIndices(new Set())
        nextIndex = 0
      }

      const ok = await startSong(nextIndex)
      if (ok) return

      // Song failed — skip it and try the next one
      failures++
      nextIndex++
    }
    log.error('too many consecutive failures, giving up (end detection stays disarmed)', { failures })
  }, [startSong, onSongsExhausted])

  const handleNext = useCallback(() => advance('manual-next'), [advance])

  const handlePrev = useCallback(async () => {
    endedRef.current = true // same guard as advance
    const prevIndex = Math.max(0, currentSongIndexRef.current - 1)
    log.info('previous', { from: currentSongIndexRef.current, to: prevIndex })
    await startSong(prevIndex)
  }, [startSong])

  const handleStart = useCallback(async () => {
    if (!player) {
      log.warn('start ignored: no player yet')
      return
    }
    if (!hasStarted) {
      const firstIndex = currentSongIndexRef.current // 0, or the resumed position
      log.info('start pressed: first song', { index: firstIndex })
      setHasStarted(true)
      setIsPlaying(true)
      isPlayingRef.current = true
      await startSong(firstIndex)
    } else {
      log.info('start pressed: toggle play')
      await player.togglePlay()
    }
  }, [player, hasStarted, startSong])

  const handleTogglePlay = useCallback(async () => {
    if (!player) return
    log.info('toggle play pressed', { wasPlaying: isPlayingRef.current })
    await player.togglePlay()
  }, [player])

  useEffect(() => {
    if (!player) return

    const onStateChange = async (state: Spotify.PlaybackState | null) => {
      if (!state) {
        log.debug('state event: null (playback moved away from this device?)')
        return
      }

      const { paused, position, track_window } = state
      const currentTrack = track_window.current_track
      const currentName = currentTrack.name
      const isExpected = isExpectedTrack(currentTrack, expectedSongRef.current)

      const wasPlaying = isPlayingRef.current
      const now = Date.now()
      const lastState = lastStateRef.current
      lastStateRef.current = { trackUri: currentTrack.uri, position, paused, receivedAt: now }

      log.debug('state event', {
        ...describeState(state),
        wasPlaying,
        endDetectionDisarmed: endedRef.current,
        expectedTrack: expectedSongRef.current?.Title ?? '',
        isExpected,
      })

      setIsPlaying(!paused)
      isPlayingRef.current = !paused

      // --- Repeat-loop detection ---
      // Safety net for when repeat is on despite disableRepeatAndShuffle.
      if (!endedRef.current && isExpected && isRepeatLoop(lastState, state, now)) {
        log.info('repeat loop detected → next song', { track: currentName })
        endedRef.current = true
        await advance('repeat-loop')
        return
      }

      // --- Song-end detection ---
      // The expected track was playing and is now paused at position 0.
      // position === 0 tells a natural end apart from a manual pause.
      if (!endedRef.current && wasPlaying && paused && position === 0 && isExpected) {
        log.info('song end detected → next song', { track: currentName })
        endedRef.current = true
        await advance('song-ended')
      }
    }

    player.addListener('player_state_changed', onStateChange)
    log.debug('state listener attached')
    return () => {
      player.removeListener('player_state_changed', onStateChange)
      log.debug('state listener detached')
    }
  }, [player, advance])

  return {
    isPlaying,
    currentSongIndex,
    hasStarted,
    failedIndices,
    handleStart,
    handleNext,
    handlePrev,
    handleTogglePlay,
  }
}
