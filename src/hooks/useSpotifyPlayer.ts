import { useState, useEffect, useRef } from 'react'
import { createLogger } from '../utils/logger'

const log = createLogger('sdk')

export function useSpotifyPlayer(accessToken: string | null) {
  const [player, setPlayer] = useState<Spotify.Player | null>(null)
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [sdkReady, setSdkReady] = useState(false)

  // Keep a ref so getOAuthToken always uses the latest token
  // without needing to recreate the player on every token refresh
  const tokenRef = useRef<string | null>(accessToken)
  useEffect(() => {
    tokenRef.current = accessToken
  }, [accessToken])

  // Load the SDK script once
  useEffect(() => {
    if (document.getElementById('spotify-sdk')) {
      log.debug('SDK script already present', { loaded: !!window.Spotify })
      if (window.Spotify) setSdkReady(true)
      return
    }
    window.onSpotifyWebPlaybackSDKReady = () => {
      log.info('SDK script loaded')
      setSdkReady(true)
    }
    const script = document.createElement('script')
    script.id = 'spotify-sdk'
    script.src = 'https://sdk.scdn.co/spotify-player.js'
    script.async = true
    script.onerror = () => log.error('SDK script failed to load')
    document.body.appendChild(script)
    log.debug('SDK script requested')
  }, [])

  // Create and connect the player once the SDK is ready and we have a token
  useEffect(() => {
    if (!sdkReady || !accessToken) return

    const p = new window.Spotify.Player({
      name: 'Shufflerion',
      getOAuthToken: (cb) => {
        log.debug('SDK requested OAuth token', { hasToken: !!tokenRef.current })
        if (tokenRef.current) cb(tokenRef.current)
      },
      volume: 0.5,
    })
    log.info('player created')

    p.addListener('ready', ({ device_id }) => {
      log.info('device ready', { deviceId: device_id })
      setDeviceId(device_id)
    })

    p.addListener('not_ready', ({ device_id }) => {
      log.warn('device went offline', { deviceId: device_id })
      setDeviceId(null)
    })

    p.addListener('initialization_error', ({ message }) => {
      log.error('SDK initialization error', { message })
    })

    p.addListener('authentication_error', ({ message }) => {
      log.error('SDK authentication error', { message })
    })

    p.addListener('account_error', ({ message }) => {
      log.error('SDK account error (Premium required?)', { message })
    })

    p.addListener('playback_error', ({ message }) => {
      log.error('SDK playback error', { message })
    })

    // Fired when the browser blocks audio that did not start from a user gesture
    p.addListener('autoplay_failed', () => {
      log.error('SDK autoplay failed: browser blocked audio without a user gesture')
    })

    p.connect().then((connected) => log.info('player connect()', { connected }))
    setPlayer(p)

    return () => {
      log.info('player disconnected (cleanup)')
      p.disconnect()
    }
    // Only create the player once (when SDK + first token are both ready)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sdkReady, !!accessToken])

  return { player, deviceId }
}
