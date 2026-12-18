import { useEffect, useRef, useState, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  loadHostTokens,
  loadPlaybackProgress,
  saveHostTokens,
  savePlaybackProgress,
} from '../utils/storage'
import { getSession, fetchSongs, updateSession } from '../services/backendApi'
import { refreshAccessToken } from '../services/spotifyApi'
import { useSpotifyPlayer } from '../hooks/useSpotifyPlayer'
import { usePlayerState } from '../hooks/usePlayerState'
import { useTokenRefresh } from '../hooks/useTokenRefresh'
import { useKeepAlive } from '../hooks/useKeepAlive'
import NowPlaying from '../components/NowPlaying'
import PlayerControls from '../components/PlayerControls'
import ProgressBar from '../components/ProgressBar'
import PlaylistDrawer from '../components/PlaylistDrawer'
import { usePlaylistDraft } from '../hooks/usePlaylistDraft'
import VolumeControl from '../components/VolumeControl'
import SongList from '../components/SongList'
import WaveVisualizer from '../components/WaveVisualizer'
import type { Song, TokenPair, Session } from '../types'
import { createLogger } from '../utils/logger'

const log = createLogger('player-page')

type LoadState = 'loading' | 'ready' | 'error'

// Access tokens last one hour, so a resumed session usually has expired ones.
// Refresh on every load; if Spotify refuses, keep the stored token and let the
// next call fail visibly.
async function refreshOrKeep(role: 'host' | 'guest', tokens: TokenPair): Promise<TokenPair> {
  if (!tokens.refreshToken) return tokens
  try {
    const fresh = await refreshAccessToken(tokens)
    log.info('bootstrap: token refreshed', { role })
    return fresh
  } catch (err) {
    log.warn('bootstrap: token refresh failed, using stored token', { role, err })
    return tokens
  }
}

export default function Player() {
  const { sessionId } = useParams<{ sessionId: string }>()
  const navigate = useNavigate()

  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [errorMsg, setErrorMsg] = useState('')
  const [songs, setSongs] = useState<Song[]>([])
  const [session, setSession] = useState<Session | null>(null)
  const [hostTokens, setHostTokens] = useState<TokenPair | null>(null)
  const [hostAccessToken, setHostAccessToken] = useState<string | null>(null)
  const [guestAccessToken, setGuestAccessToken] = useState<string | null>(null)
  const [resumeIndex, setResumeIndex] = useState<number | undefined>(undefined)
  const [resumeFurthestIndex, setResumeFurthestIndex] = useState<number | undefined>(undefined)

  const sessionRef = useRef<Session | null>(null)
  const hostTokensRef = useRef<TokenPair | null>(null)
  const guestAccessTokenRef = useRef<string | null>(null)

  useEffect(() => { sessionRef.current = session }, [session])
  useEffect(() => { hostTokensRef.current = hostTokens }, [hostTokens])
  useEffect(() => { guestAccessTokenRef.current = guestAccessToken }, [guestAccessToken])

  // Bootstrap: load session + songs
  useEffect(() => {
    if (!sessionId) return

    async function bootstrap() {
      try {
        log.info('bootstrap: loading session', { sessionId })
        // Get fresh session (has both host and guest tokens)
        const s = await getSession(sessionId!)

        // Host tokens: prefer localStorage (may have been refreshed), else use session
        const stored = loadHostTokens()
        log.info('bootstrap: session loaded', {
          hostTokenSource: stored ? 'localStorage' : 'session',
          hasGuestToken: !!s.Guest?.Tokens?.AccessToken,
        })
        const tokens = await refreshOrKeep(
          'host',
          stored ?? { accessToken: s.Host.Tokens.AccessToken, refreshToken: s.Host.Tokens.RefreshToken },
        )
        saveHostTokens(tokens)

        // Guest tokens live in MongoDB: refresh them and store the new pair there too
        const storedGuest: TokenPair = {
          accessToken: s.Guest?.Tokens?.AccessToken ?? '',
          refreshToken: s.Guest?.Tokens?.RefreshToken ?? '',
        }
        const guestTokens = await refreshOrKeep('guest', storedGuest)
        if (guestTokens !== storedGuest) {
          try {
            await updateSession(sessionId!, s.Guest.Email, guestTokens)
          } catch (err) {
            log.warn('bootstrap: could not save refreshed guest token', { err })
          }
        }

        setSession({
          ...s,
          Guest: {
            ...s.Guest,
            Tokens: { AccessToken: guestTokens.accessToken, RefreshToken: guestTokens.refreshToken },
          },
        })
        setHostTokens(tokens)
        setHostAccessToken(tokens.accessToken)
        setGuestAccessToken(guestTokens.accessToken)

        // Resume the saved song list and position, or fetch a new batch
        const progress = loadPlaybackProgress(sessionId!)
        if (progress) {
          log.info('bootstrap: resuming saved playback', {
            songs: progress.songs.length,
            index: progress.index,
            furthestIndex: progress.furthestIndex,
          })
          setSongs(progress.songs)
          setResumeIndex(progress.index)
          setResumeFurthestIndex(progress.furthestIndex)
        } else {
          const initialSongs = await fetchSongs(tokens.accessToken, guestTokens.accessToken)
          setSongs(initialSongs)
        }
        setLoadState('ready')
        log.info('bootstrap: ready')
      } catch (err) {
        log.error('bootstrap failed', { err })
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load session')
        setLoadState('error')
      }
    }

    bootstrap()
  }, [sessionId])

  // Fetch a new batch when the list runs out. It is APPENDED, never replacing
  // the previous batches, so previous/next keep working across batches.
  const handleSongsExhausted = useCallback(async (): Promise<Song[]> => {
    if (!sessionRef.current || !hostTokensRef.current) {
      log.warn('cannot fetch more songs: session or host tokens missing')
      return []
    }
    const newSongs = await fetchSongs(
      hostTokensRef.current.accessToken,
      guestAccessTokenRef.current ?? sessionRef.current.Guest.Tokens.AccessToken,
    )
    setSongs((prev) => {
      log.info('new batch appended', { added: newSongs.length, total: prev.length + newSongs.length })
      return [...prev, ...newSongs]
    })
    return newSongs
  }, [])

  // Token refresh — updates hostAccessToken so the SDK getOAuthToken callback stays fresh
  // Receives the whole refreshed pair so a rotated refresh token is not lost
  const handleHostTokenRefreshed = useCallback((refreshed: TokenPair) => {
    setHostAccessToken(refreshed.accessToken)
    setHostTokens(refreshed)
    saveHostTokens(refreshed)
  }, [])

  const handleGuestTokenRefreshed = useCallback((newToken: string) => {
    setGuestAccessToken(newToken)
    guestAccessTokenRef.current = newToken
  }, [])

  useKeepAlive()

  const playlist = usePlaylistDraft()

  useTokenRefresh({
    hostTokens,
    guestRefreshToken: session?.Guest.Tokens.RefreshToken ?? null,
    sessionId: sessionId ?? null,
    guestEmail: session?.Guest.Email ?? null,
    onHostTokenRefreshed: handleHostTokenRefreshed,
    onGuestTokenRefreshed: handleGuestTokenRefreshed,
  })

  const { player, deviceId } = useSpotifyPlayer(hostAccessToken)

  const {
    isPlaying,
    source,
    currentSongIndex,
    playlistIndex,
    playlistSong,
    furthestIndex,
    hasStarted,
    failedIndices,
    handleStart,
    handleNext,
    handlePrev,
    handleTogglePlay,
    playPlaylist,
    backToMix,
  } = usePlayerState({
    player,
    deviceId,
    accessToken: hostAccessToken,
    songs,
    playlistSongs: playlist.draft.songs,
    resumeIndex,
    resumeFurthestIndex,
    onSongsExhausted: handleSongsExhausted,
  })

  // Persist the list and position so "Resume last session" continues from here
  useEffect(() => {
    if (!sessionId || !hasStarted || songs.length === 0) return
    savePlaybackProgress({ sessionId, songs, index: currentSongIndex, furthestIndex })
  }, [sessionId, hasStarted, songs, currentSongIndex, furthestIndex])

  if (loadState === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="w-10 h-10 border-4 border-void-accent border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-void-muted">Loading your mix…</p>
        </div>
      </div>
    )
  }

  if (loadState === 'error') {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="card max-w-md text-center space-y-4">
          <p className="text-2xl">⚠️</p>
          <p className="text-white font-semibold">Failed to load</p>
          <p className="text-void-muted text-sm">{errorMsg}</p>
          <button onClick={() => navigate('/')} className="btn-primary">
            Start over
          </button>
        </div>
      </div>
    )
  }

  const currentSong = source === 'playlist' ? playlistSong : songs[currentSongIndex] ?? null
  const sdkReady = !!deviceId

  return (
    <div className="relative h-full flex flex-col overflow-hidden">
      {/* Backdrop: blurred cover of the current song + drifting nebulas */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
        {currentSong?.Image && (
          <img
            key={currentSong.Url}
            src={currentSong.Image}
            alt=""
            className="absolute inset-0 w-full h-full object-cover blur-3xl saturate-150 scale-125 opacity-20"
          />
        )}
        <div className="absolute -top-48 -left-48 w-[42rem] h-[42rem] rounded-full bg-void-violet/20 blur-3xl animate-nebula" />
        <div
          className="absolute -bottom-56 right-0 w-[38rem] h-[38rem] rounded-full bg-void-accent/10 blur-3xl animate-nebula"
          style={{ animationDelay: '-14s' }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-void-bg/30 via-transparent to-void-bg/80" />
      </div>

      <PlaylistDrawer
        draft={playlist.draft}
        accounts={[
          { key: 'host', label: session?.Host.Email || 'Host', accessToken: hostAccessToken },
          { key: 'guest', label: session?.Guest.Email || 'Guest', accessToken: guestAccessToken },
        ]}
        canPlay={!!deviceId}
        playingIndex={source === 'playlist' ? playlistIndex : null}
        onPlay={(index) => void playPlaylist(index)}
        onRename={playlist.rename}
        onRemove={playlist.remove}
        onClear={playlist.clear}
        setRemote={playlist.setRemote}
      />

      {/* Header */}
      <header className="relative z-10 flex items-center justify-between px-6 py-4 border-b border-white/5 shrink-0">
        <h1 className="text-lg font-black tracking-tight">
          Shuffler<span className="text-gradient">ion</span>
        </h1>
        <span className="text-[10px] text-void-muted/60 font-mono">{sessionId}</span>
      </header>

      {/* Main content */}
      <div className="relative z-10 flex-1 min-h-0 flex flex-col lg:flex-row gap-6 p-6 overflow-hidden">
        {/* Left: now playing, visualizer and controls */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col items-center">
          {/* my-auto centers vertically without clipping the top when content overflows */}
          <div className="w-full max-w-2xl my-auto flex flex-col items-center gap-5 py-4">
            <NowPlaying song={currentSong} isPlaying={isPlaying} />

            <WaveVisualizer
              isPlaying={isPlaying}
              seed={currentSong?.Url ?? ''}
              className="h-20 max-w-xl"
            />

            {!hasStarted && (
              <button
                onClick={handleStart}
                disabled={!sdkReady || songs.length === 0}
                className="btn-primary w-full max-w-sm"
              >
                {!sdkReady
                  ? 'Connecting to Spotify…'
                  : resumeIndex
                    ? `Resume from song ${resumeIndex + 1}`
                    : 'Start Shufflerion'}
              </button>
            )}

            {hasStarted && (
              <>
                <SourceBadge source={source} onBackToMix={backToMix} />
                <ProgressBar player={player} isPlaying={isPlaying} />
                <PlayerControls
                  isPlaying={isPlaying}
                  onPrev={handlePrev}
                  onTogglePlay={handleTogglePlay}
                  onNext={handleNext}
                />
                {hostAccessToken && deviceId && (
                  <div className="w-full max-w-xs">
                    <VolumeControl accessToken={hostAccessToken} deviceId={deviceId} />
                  </div>
                )}
              </>
            )}

            {/* Who is listening */}
            {session && (
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                <span className="px-3 py-1 rounded-full border border-void-violet/40 bg-void-violet/10 text-white/80">
                  {session.Host.Email}
                </span>
                <span className="text-void-accent drop-shadow-[0_0_6px_rgba(230,57,196,0.9)]">✦</span>
                <span className="px-3 py-1 rounded-full border border-void-accent/40 bg-void-accent/10 text-white/80">
                  {session.Guest.Email}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right: song list — narrower glass panel that scrolls independently */}
        <div className="h-64 lg:h-auto lg:w-[360px] xl:w-[420px] shrink-0 min-h-0 overflow-hidden rounded-3xl
                        border border-white/10 bg-void-surface/50 backdrop-blur-xl pt-4">
          <SongList
            songs={songs}
            currentIndex={source === 'mix' ? currentSongIndex : -1}
            furthestIndex={furthestIndex}
            hasStarted={hasStarted}
            failedIndices={failedIndices}
            isInPlaylist={playlist.has}
            onTogglePlaylist={playlist.toggle}
          />
        </div>
      </div>
    </div>
  )
}

// Which list is playing; from the playlist, a way back to the mix
function SourceBadge({ source, onBackToMix }: { source: 'mix' | 'playlist'; onBackToMix: () => void }) {
  if (source === 'mix') {
    return <p className="text-[10px] uppercase tracking-[0.25em] text-void-muted">Playing the mix</p>
  }
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="px-3 py-1 rounded-full border border-void-accent/50 bg-void-accent/10 text-white/90
                       shadow-[0_0_12px_rgba(230,57,196,0.4)] uppercase tracking-[0.2em] text-[10px]">
        Playing your playlist
      </span>
      <button type="button" onClick={onBackToMix} className="text-void-accent hover:text-white hover:underline">
        ← Back to the mix
      </button>
    </div>
  )
}
