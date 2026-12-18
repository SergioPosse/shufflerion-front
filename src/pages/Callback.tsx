import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { loadPendingAuth, clearPendingAuth, saveHostTokens, saveSessionId, saveGuestEmail } from '../utils/storage'
import { exchangeCode, createSession, updateSession } from '../services/backendApi'
import { createLogger } from '../utils/logger'

const log = createLogger('callback')

type Step = 'exchanging' | 'saving-session' | 'done' | 'error'

export default function Callback() {
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>('exchanging')
  const [guestSuccess, setGuestSuccess] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true

    const params = new URLSearchParams(window.location.search)
    const code = params.get('code')
    const errorParam = params.get('error')

    if (errorParam) {
      log.warn('Spotify authorization denied', { error: errorParam })
      setErrorMsg(`Spotify authorization denied: ${errorParam}`)
      setStep('error')
      return
    }

    if (!code) {
      log.warn('callback without authorization code')
      setErrorMsg('No authorization code received from Spotify.')
      setStep('error')
      return
    }

    const pending = loadPendingAuth()
    if (!pending) {
      log.warn('callback without pending auth in sessionStorage')
      setErrorMsg('Session data lost. Please start again.')
      setStep('error')
      return
    }

    async function finish() {
      try {
        log.info('exchanging code', { role: pending!.type, sessionId: pending!.sessionId })
        setStep('exchanging')
        const tokens = await exchangeCode(code!)

        setStep('saving-session')

        if (pending!.type === 'host') {
          log.info('host logged in, creating session', { sessionId: pending!.sessionId })
          // Host: create the session with host tokens, then wait for guest
          saveHostTokens(tokens)
          saveGuestEmail(pending!.guestEmail)
          await createSession(pending!.sessionId, pending!.hostEmail, tokens)
          saveSessionId(pending!.sessionId)
          clearPendingAuth()
          log.info('session created, going to waiting room', { sessionId: pending!.sessionId })
          navigate(`/waiting/${pending!.sessionId}`, { replace: true })

        } else {
          // Guest: update the existing session with guest tokens, then show success
          log.info('guest logged in, joining session', { sessionId: pending!.sessionId })
          await updateSession(pending!.sessionId, pending!.guestEmail, tokens)
          clearPendingAuth()
          setGuestSuccess(true)
          setStep('done')
          log.info('guest joined, done')
        }
      } catch (err) {
        log.error('callback failed', { err })
        setErrorMsg(err instanceof Error ? err.message : 'Unknown error')
        setStep('error')
      }
    }

    finish()
  }, [navigate])

  if (step === 'error') {
    return (
      <div className="h-full flex items-center justify-center p-4 overflow-y-auto">
        <div className="card max-w-md w-full text-center space-y-4">
          <p className="text-2xl">⚠️</p>
          <p className="text-white font-semibold">Something went wrong</p>
          <p className="text-void-muted text-sm">{errorMsg}</p>
          <a href="/" className="btn-primary inline-block">
            Start over
          </a>
        </div>
      </div>
    )
  }

  // Guest success screen
  if (guestSuccess) {
    return (
      <div className="h-full flex items-center justify-center p-4 overflow-y-auto">
        <div className="card max-w-md w-full text-center space-y-4">
          <p className="text-5xl">✅</p>
          <p className="text-white text-xl font-bold">¡Listo!</p>
          <p className="text-void-muted">
            Your account is connected. Wait for your partner to start the music.
          </p>
        </div>
      </div>
    )
  }

  const label =
    step === 'exchanging' ? 'Connecting to Spotify…' : 'Setting up session…'

  return (
    <div className="h-full flex items-center justify-center">
      <div className="text-center space-y-4">
        <div className="w-10 h-10 border-4 border-void-accent border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-void-muted">{label}</p>
      </div>
    </div>
  )
}
