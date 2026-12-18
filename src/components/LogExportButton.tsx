import { downloadLogs } from '../utils/logger'

// Discreet bottom-right button to download the session logs for debugging
export default function LogExportButton() {
  return (
    <button
      type="button"
      onClick={downloadLogs}
      title="Download the logs of this browser tab as a .txt file"
      className="fixed bottom-2 right-3 z-50 text-[10px] text-void-muted opacity-40 hover:opacity-100 transition-opacity"
    >
      Export session logs
    </button>
  )
}
