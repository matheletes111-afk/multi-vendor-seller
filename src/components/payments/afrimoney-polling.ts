export const AFRIMONEY_POLL_TIMEOUT_SECONDS = 300 // 5 minutes
export const AFRIMONEY_POLL_INTERVAL_MS = 10000 // Poll DB/backup every 10 seconds instead of hammering every 3s
export const AFRIMONEY_POLL_MAX_ATTEMPTS = Math.ceil(
  (AFRIMONEY_POLL_TIMEOUT_SECONDS * 1000) / AFRIMONEY_POLL_INTERVAL_MS
) // 30 attempts = 300s (5 minutes)

/** Format remaining polling seconds as m:ss (e.g. "5:00", "0:45"). */
export function formatPollingCountdown(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.ceil(totalSeconds))
  const minutes = Math.floor(safeSeconds / 60)
  const seconds = safeSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}
