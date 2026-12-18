import { useEffect } from 'react'
import { config } from '../config'
import { createLogger } from '../utils/logger'

const PING_INTERVAL = 4 * 60 * 1000 // 4 minutes — Render sleeps after 15 min inactivity

const log = createLogger('keep-alive')

export function useKeepAlive() {
  useEffect(() => {
    async function ping() {
      try {
        const res = await fetch(`${config.backendUrl}/health`)
        log.debug('health ping', { status: res.status })
      } catch (err) {
        // if the server is down we'll notice on the next real request
        log.warn('health ping failed', { err })
      }
    }

    ping() // ping immediately on mount
    const interval = setInterval(ping, PING_INTERVAL)
    return () => clearInterval(interval)
  }, [])
}
