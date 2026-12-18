import { useState, useRef, useCallback, useEffect } from 'react'
import type { Song } from '../types'
import { activateDevice, disableRepeatAndShuffle, playTracks } from '../services/spotifyApi'
import { createLogger } from '../utils/logger'

// Playback model: "Spotify owns the queue".
//
// - Two sources can be played: the MIX (the accumulated list of every batch
//   fetched in this session: batch 1 = indexes 0..29, batch 2 = 30..59, ...;
//   batches are appended, never replaced) and the user's PLAYLIST draft.
// - Every play request sends the songs from the chosen index onwards (the
//   "context"). Spotify plays them in order by itself: no song-end race.
// - The app follows which song is playing (by URI) to update the UI, so
//   next/previous from the phone or media keys stay in sync too.
// - Only the end of a context is handled by the app: wait for the SDK to settle,
//   then play the next song (fetching a new batch for the mix). The playlist is
//   a closed list: it just stops at its end.
// - Switching to the playlist remembers the mix song and second; going back to
//   the mix continues from there.
// - Every play is confirmed: the requested song must really be playing, or the
//   play request is sent again.
// - Song changes are requests where the latest one wins: next/prev move the UI
//   at once, rapid clicks are merged, and an older request still running stops
//   at its next step instead of blocking the new one.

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
const NAV_DEBOUNCE_MS = 350 // rapid next/prev clicks are merged into a single play request

const log = createLogger('player')

export type PlaybackSource = 'mix' | 'playlist'

type PlayReason = 'start' | 'manual-next' | 'manual-prev' | 'context-ended' | 'switch-source' | 'pick'

interface PlaybackContext {
  source: PlaybackSource
  start: number // index in the source list of the first URI sent
  songs: Song[] // snapshot of the songs sent (the playlist can be edited while it plays)
  uris: string[]
}

interface SongRequest {
  source: PlaybackSource
  index: number
  positionMs: number
  reason: PlayReason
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
  songs: Song[] // the mix
  playlistSongs: Song[] // the user's playlist draft
  resumeIndex?: number // position of a resumed session; Start plays from here
  resumeFurthestIndex?: number // furthest song reached in a resumed session
  // Fetches a new batch, appends it to `songs` and returns the new songs only
  onSongsExhausted: () => Promise<Song[]>
}

export function usePlayerState({
  player,
  deviceId,
  accessToken,
  songs,
  playlistSongs,
  resumeIndex,
  resumeFurthestIndex,
  onSongsExhausted,
}: UsePlayerStateOptions) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [source, setSourceState] = useState<PlaybackSource>('mix')
  const [currentSongIndex, setCurrentSongIndex] = useState(0) // mix position
  const [furthestIndex, setFurthestIndex] = useState(0)
  const [playlistIndex, setPlaylistIndex] = useState(-1) // playlist position (index in the draft)
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null) // song playing from the playlist
  const [hasStarted, setHasStarted] = useState(false)
  const [failedIndices, setFailedIndices] = useState<Set<number>>(new Set())

  const isPlayingRef = useRef(false)
  const sourceRef = useRef<PlaybackSource>('mix')
  const currentSongIndexRef = useRef(0)
  const playlistIndexRef = useRef(-1)
  const songsRef = useRef<Song[]>(songs)
  const playlistSongsRef = useRef<Song[]>(playlistSongs)
  const contextRef = useRef<PlaybackContext | null>(null)
  const contextPosRef = useRef(0) // position of the playing song inside the context
  const mixResumeRef = useRef<{ index: number; positionMs: number } | null>(null)
  const transitionRef = useRef(false) // true while the app is changing songs itself
  const requestIdRef = useRef(0) // id of the latest song-change request; older ones stop
  const targetRef = useRef<{ source: PlaybackSource; index: number } | null>(null) // requested, not confirmed yet
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fetchRef = useRef<Promise<number> | null>(null) // batch fetch in flight, shared by requests
  const accessTokenRef = useRef<string | null>(accessToken)
  const deviceIdRef = useRef<string | null>(deviceId)
  const playerRef = useRef<Spotify.Player | null>(player)

  useEffect(() => { songsRef.current = songs }, [songs])
  useEffect(() => { playlistSongsRef.current = playlistSongs }, [playlistSongs])
  useEffect(() => { accessTokenRef.current = accessToken }, [accessToken])
  useEffect(() => { deviceIdRef.current = deviceId }, [deviceId])
  useEffect(() => { playerRef.current = player }, [player])

  const listFor = (src: PlaybackSource) => (src === 'mix' ? songsRef.current : playlistSongsRef.current)
  const indexFor = (src: PlaybackSource) => (src === 'mix' ? currentSongIndexRef.current : playlistIndexRef.current)

  const setSource = useCallback((src: PlaybackSource) => {
    sourceRef.current = src
    setSourceState(src)
  }, [])

  // Points the UI at a song of a source
  const setCurrent = useCallback((src: PlaybackSource, index: number, song?: Song) => {
    if (src === 'mix') {
      currentSongIndexRef.current = index
      setCurrentSongIndex(index)
      setFurthestIndex((prev) => Math.max(prev, index))
    } else {
      playlistIndexRef.current = index
      setPlaylistIndex(index)
      setPlaylistSong(song ?? playlistSongsRef.current[index] ?? null)
    }
  }, [])

  // The playlist was edited: keep pointing at the same song by URI
  useEffect(() => {
    if (!playlistSong) return
    const index = playlistSongs.findIndex((s) => s.Url === playlistSong.Url)
    if (index >= 0 && index !== playlistIndexRef.current) {
      playlistIndexRef.current = index
      setPlaylistIndex(index)
    }
  }, [playlistSongs, playlistSong])

  // Before the first Start, point the player at the resumed song
  useEffect(() => {
    if (hasStarted || resumeIndex === undefined) return
    setCurrent('mix', resumeIndex)
    if (resumeFurthestIndex !== undefined) setFurthestIndex((prev) => Math.max(prev, resumeFurthestIndex))
  }, [resumeIndex, resumeFurthestIndex, hasStarted, setCurrent])

  useEffect(() => () => {
    if (navTimerRef.current) clearTimeout(navTimerRef.current)
  }, [])

  // Waits until the SDK reports the expected song audibly playing.
  const confirmPlaying = useCallback(async (song: Song, isStale: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS
    while (Date.now() < deadline) {
      await sleep(CONFIRM_POLL_MS)
      if (isStale()) return true // a newer request took over; nothing left to confirm here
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
  const sendPlay = useCallback(async (
    uris: string[],
    positionMs: number,
    index: number,
    isStale: () => boolean,
  ): Promise<boolean> => {
    const token = accessTokenRef.current
    const device = deviceIdRef.current
    if (!token || !device) {
      log.warn('play aborted: missing token or device', { hasToken: !!token, hasDevice: !!device })
      return false
    }
    for (let attempt = 1; attempt <= MAX_PLAY_ATTEMPTS; attempt++) {
      if (isStale()) return true // never send an old play after a newer one
      if (attempt > 1) {
        log.info('play failed before: transferring playback to the device first', { index, attempt })
        await activateDevice(token, device)
        await sleep(TRANSFER_SETTLE_MS)
        if (isStale()) return true
      }
      if (await playTracks(token, device, uris, positionMs)) {
        // Re-applied on every play: repeat would loop the queue, shuffle would break the host/guest order
        await disableRepeatAndShuffle(token, device)
        return true
      }
      log.warn('play attempt failed', { index, attempt })
      if (attempt < MAX_PLAY_ATTEMPTS) await sleep(RETRY_DELAY_MS)
    }
    return false
  }, [])

  // Plays list[index] followed by the rest of the list as Spotify's queue.
  // Returns false only when the play request itself keeps failing.
  const startAt = useCallback(async (request: SongRequest, isStale: () => boolean): Promise<boolean> => {
    const { source: src, index, positionMs, reason } = request
    const list = src === 'mix' ? songsRef.current : playlistSongsRef.current
    const song = list[index]
    if (!song) return false
    const queued = list.slice(index, index + MAX_CONTEXT_TRACKS)
    const uris = queued.map((s) => s.Url)
    log.info('play from', { source: src, index, title: song.Title, reason, positionMs, queued: uris.length, total: list.length })

    for (let replay = 0; replay <= MAX_REPLAYS; replay++) {
      if (replay > 0) log.warn('requested song is not playing, sending play again', { source: src, index, replay })
      const ok = await sendPlay(uris, positionMs, index, isStale)
      if (isStale()) return true // superseded: the newer request decides what plays
      if (!ok) {
        log.error('song failed after all play attempts', { source: src, index, title: song.Title })
        return false
      }
      contextRef.current = { source: src, start: index, songs: queued, uris }
      contextPosRef.current = 0
      setSource(src)
      setCurrent(src, index, song)
      if (await confirmPlaying(song, isStale)) {
        if (!isStale()) log.info('song confirmed playing', { source: src, index, title: song.Title })
        return true
      }
    }
    // Do not skip a song that may be fine: leave it selected so the user can press play
    log.error('could not confirm playback after replays', { source: src, index, title: song.Title })
    return true
  }, [sendPlay, confirmPlaying, setSource, setCurrent])

  // Makes sure songs[index] of the mix exists, fetching and appending batches if
  // needed. Concurrent requests share one fetch so a batch is never appended twice.
  const ensureMixLoaded = useCallback(async (index: number): Promise<boolean> => {
    while (index >= songsRef.current.length) {
      if (!fetchRef.current) {
        log.info('end of the mix, fetching a new batch', { total: songsRef.current.length })
        fetchRef.current = onSongsExhausted()
          .then((newSongs) => {
            songsRef.current = [...songsRef.current, ...newSongs]
            return newSongs.length
          })
          .finally(() => { fetchRef.current = null })
      }
      if ((await fetchRef.current) === 0) {
        log.error('new batch is empty, playback stops')
        return false
      }
    }
    return true
  }, [onSongsExhausted])

  // Moves playback to the requested song, skipping songs whose play request
  // keeps failing. Stops at its next step as soon as a newer request exists.
  const playFrom = useCallback(async (request: SongRequest, requestId: number): Promise<void> => {
    const isStale = () => requestId !== requestIdRef.current
    try {
      let target = Math.max(0, request.index)
      let positionMs = request.positionMs
      let failures = 0
      while (failures < MAX_CONSECUTIVE_FAILURES) {
        if (request.source === 'mix') {
          if (!(await ensureMixLoaded(target))) return
        } else if (target >= playlistSongsRef.current.length) {
          log.info('end of your playlist')
          return
        }
        if (isStale()) return
        if (await startAt({ ...request, index: target, positionMs }, isStale)) return
        if (isStale()) return
        if (request.source === 'mix') setFailedIndices((prev) => new Set([...prev, target]))
        failures++
        target++
        positionMs = 0
      }
      log.error('too many consecutive failures, giving up', { failures })
    } finally {
      if (!isStale()) {
        transitionRef.current = false
        targetRef.current = null
      }
    }
  }, [ensureMixLoaded, startAt])

  // Every song change goes through here. The UI moves at once; the play request
  // is sent after `delayMs`, and a newer request replaces a pending or running one.
  const requestSong = useCallback((request: SongRequest, delayMs: number) => {
    const requestId = ++requestIdRef.current
    transitionRef.current = true
    targetRef.current = { source: request.source, index: request.index }
    if (request.index < (request.source === 'mix' ? songsRef.current : playlistSongsRef.current).length) {
      setSource(request.source)
      setCurrent(request.source, request.index)
    }
    if (navTimerRef.current) clearTimeout(navTimerRef.current)
    navTimerRef.current = setTimeout(() => {
      navTimerRef.current = null
      void playFrom(request, requestId)
    }, delayMs)
  }, [playFrom, setSource, setCurrent])

  // Spotify stopped after the last queued song: let the SDK finish its own reset
  // (it reloads a song paused at 0 and can override a play sent too early),
  // then continue with the next song.
  const handleContextEnd = useCallback((src: PlaybackSource) => {
    const next = indexFor(src) + 1
    if (src === 'playlist' && next >= playlistSongsRef.current.length) {
      log.info('your playlist finished')
      return
    }
    log.info('queue finished, continuing', { source: src, next, waitMs: CONTEXT_END_SETTLE_MS })
    requestSong({ source: src, index: next, positionMs: 0, reason: 'context-ended' }, CONTEXT_END_SETTLE_MS)
  }, [requestSong])

  // Next/previous move inside the source that is playing, counting from the song
  // already requested, so two quick clicks move two songs. In the mix, next can go
  // one song past the loaded list (a new batch); the playlist ends at its last song.
  const handleNext = useCallback(() => {
    const src = targetRef.current?.source ?? sourceRef.current
    const base = targetRef.current?.index ?? indexFor(src)
    const length = listFor(src).length
    if (src === 'playlist' && base + 1 >= length) {
      log.info('next ignored: last song of your playlist')
      return
    }
    const target = Math.min(base + 1, length)
    log.info('next pressed', { source: src, from: base, to: target })
    requestSong({ source: src, index: target, positionMs: 0, reason: 'manual-next' }, NAV_DEBOUNCE_MS)
  }, [requestSong])

  const handlePrev = useCallback(() => {
    const src = targetRef.current?.source ?? sourceRef.current
    const base = targetRef.current?.index ?? indexFor(src)
    const target = Math.max(0, base - 1)
    log.info('previous pressed', { source: src, from: base, to: target })
    requestSong({ source: src, index: target, positionMs: 0, reason: 'manual-prev' }, NAV_DEBOUNCE_MS)
  }, [requestSong])

  const handleStart = useCallback(async () => {
    if (!player) {
      log.warn('start ignored: no player yet')
      return
    }
    if (!hasStarted) {
      const firstIndex = currentSongIndexRef.current // 0, or the resumed position
      log.info('start pressed', { index: firstIndex })
      setHasStarted(true)
      requestSong({ source: 'mix', index: firstIndex, positionMs: 0, reason: 'start' }, 0)
    } else {
      log.info('start pressed: toggle play')
      await player.togglePlay()
    }
  }, [player, hasStarted, requestSong])

  // Plays the playlist draft from `index`. Coming from the mix, remembers the mix
  // song and second so "back to the mix" continues from there.
  const playPlaylist = useCallback(async (index = 0) => {
    if (!playerRef.current || playlistSongsRef.current.length === 0) return
    const wasOnMix = (targetRef.current?.source ?? sourceRef.current) === 'mix'
    if (wasOnMix && hasStarted) {
      const mixIndex = targetRef.current?.index ?? currentSongIndexRef.current
      const mixSong = songsRef.current[mixIndex]
      const state = await playerRef.current.getCurrentState()
      const positionMs =
        state && mixSong && isExpectedTrack(state.track_window.current_track, mixSong) ? state.position : 0
      mixResumeRef.current = { index: mixIndex, positionMs }
      log.info('switching to your playlist, mix position saved', mixResumeRef.current)
    }
    setHasStarted(true)
    requestSong({ source: 'playlist', index, positionMs: 0, reason: wasOnMix ? 'switch-source' : 'pick' }, 0)
  }, [hasStarted, requestSong])

  // Back from the playlist to the mix, at the song and second where it was left
  const backToMix = useCallback(() => {
    const resume = mixResumeRef.current ?? { index: currentSongIndexRef.current, positionMs: 0 }
    mixResumeRef.current = null
    log.info('back to the mix', resume)
    requestSong({ source: 'mix', index: resume.index, positionMs: resume.positionMs, reason: 'switch-source' }, 0)
  }, [requestSong])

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
      const pos = contextPosRef.current
      const relative = context ? findInContext(context, track, pos) : -1

      log.debug('state event', {
        ...describeState(state),
        wasPlaying,
        transition: transitionRef.current,
        source: context?.source ?? null,
        contextPos: pos,
        playingPos: relative,
      })

      // While the app changes songs itself, confirmPlaying is in charge
      if (transitionRef.current || !context) return

      // The last queued song ended: Spotify stops (and may reload a song paused at 0)
      if (pos === context.uris.length - 1 && wasPlaying && paused && position === 0) {
        handleContextEnd(context.source)
        return
      }

      // Spotify moved to another queued song (natural end, or next/prev from the phone)
      if (relative < 0 || relative === pos) return
      // A late event of the previous song (paused/loading) must not move the UI
      // back; a real "previous" from the phone arrives as an actually playing song.
      if (relative < pos && (paused || state.loading)) {
        log.debug('ignored stale event of an earlier song', { relative, pos })
        return
      }
      contextPosRef.current = relative
      const song = context.songs[relative]

      if (context.source === 'mix') {
        const playingIndex = context.start + relative
        if (relative > pos + 1) {
          const skipped = Array.from({ length: relative - pos - 1 }, (_, i) => context.start + pos + 1 + i)
          log.info('Spotify skipped songs (unavailable?)', { to: playingIndex, skipped })
          setFailedIndices((prev) => new Set([...prev, ...skipped]))
        }
        log.info('now playing', { source: 'mix', index: playingIndex, title: song?.Title })
        setCurrent('mix', playingIndex)
      } else {
        // The draft may have been edited since: find the song by URI
        const index = playlistSongsRef.current.findIndex((s) => s.Url === song?.Url)
        log.info('now playing', { source: 'playlist', index, title: song?.Title })
        setCurrent('playlist', index >= 0 ? index : playlistIndexRef.current, song)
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
    source,
    currentSongIndex,
    furthestIndex,
    playlistIndex,
    playlistSong,
    hasStarted,
    failedIndices,
    handleStart,
    handleNext,
    handlePrev,
    handleTogglePlay,
    playPlaylist,
    backToMix,
  }
}
