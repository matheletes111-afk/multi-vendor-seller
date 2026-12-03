export const DEFAULT_GEMINI_MODELS = [
  "gemini-3-flash-preview",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const

/**
 * Resolves the server-side Gemini API key from supported environment variables.
 */
export function getGeminiApiKey(): string {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    process.env.GOOGLE_AI_KEY ||
    ""
  ).trim()
}

/**
 * Resolves the ordered list of Gemini model IDs to attempt, optionally overridden via GEMINI_MODELS.
 */
export function getGeminiModels(): string[] {
  const configured = (process.env.GEMINI_MODELS || process.env.AI_GEMINI_MODELS || "").trim()
  if (configured) {
    const parsed = Array.from(
      new Set(
        configured
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean)
      )
    )
    if (parsed.length > 0) return parsed
  }
  return [...DEFAULT_GEMINI_MODELS]
}

/**
 * Extracts and parses the first brace-balanced JSON object from a Gemini text response.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (!text) return null
  const stripped = text
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim()

  for (let start = 0; start < stripped.length; start++) {
    if (stripped[start] !== "{") continue

    let depth = 0
    let inString = false
    let escaped = false

    for (let end = start; end < stripped.length; end++) {
      const ch = stripped[end]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === "\\" && inString) {
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = !inString
        continue
      }
      if (inString) continue

      if (ch === "{") {
        depth++
      } else if (ch === "}") {
        depth--
        if (depth === 0) {
          const candidate = stripped.slice(start, end + 1)
          try {
            const parsed = JSON.parse(candidate)
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>
            }
          } catch {
            // Keep scanning for next candidate object
          }
          break
        }
      }
    }
  }

  return null
}

function extractGeminiResponseText(body: unknown): string {
  const parts = (body as any)?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return ""

  const nonThoughtTexts = parts
    .filter((p) => p?.thought !== true && typeof p?.text === "string" && p.text.trim().length > 0)
    .map((p) => String(p.text))

  const texts = nonThoughtTexts.length > 0
    ? nonThoughtTexts
    : parts
        .filter((p) => typeof p?.text === "string" && p.text.trim().length > 0)
        .map((p) => String(p.text))

  return texts.join("\n").trim()
}

export interface GeminiGenerateJsonOptions<T> {
  contents: unknown[]
  apiKey?: string
  models?: string[]
  timeoutMs?: number
  totalTimeoutMs?: number
  validate?: (parsed: Record<string, unknown>) => T | null
  logPrefix?: string
}

/**
 * Calls Google Gemini generateContent across configured fallback models with timeout budget and JSON validation.
 */
export async function generateGeminiJson<T = Record<string, unknown>>(
  options: GeminiGenerateJsonOptions<T>
): Promise<{ data: T | null; model: string | null }> {
  const apiKey = options.apiKey?.trim() || getGeminiApiKey()
  if (!apiKey) {
    return { data: null, model: null }
  }

  const models = options.models?.length ? options.models : getGeminiModels()
  const perAttemptMs = Math.max(1000, options.timeoutMs ?? 6000)
  const totalBudgetMs = Math.max(perAttemptMs, options.totalTimeoutMs ?? 12000)
  const deadline = Date.now() + totalBudgetMs

  for (const model of models) {
    const remainingMs = deadline - Date.now()
    if (remainingMs < 1000) break

    const attemptTimeoutMs = Math.min(perAttemptMs, remainingMs)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs)

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
      const supportsJsonMime = !model.toLowerCase().startsWith("gemma")
      const requestBody: Record<string, unknown> = {
        contents: options.contents,
        ...(supportsJsonMime
          ? { generationConfig: { responseMimeType: "application/json" } }
          : {}),
      }

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      })

      if (!res.ok) {
        if (options.logPrefix) {
          console.warn(`${options.logPrefix} Model ${model} returned HTTP ${res.status}`)
        }
        // Fail fast only on invalid API key/permissions so custom/Gemma models can fall back cleanly
        if (res.status === 401 || res.status === 403) {
          break
        }
        continue
      }

      const body = await res.json()
      const text = extractGeminiResponseText(body)
      if (!text) {
        continue
      }

      const parsed = extractJsonObject(text)
      if (!parsed) {
        continue
      }

      const validated = options.validate ? options.validate(parsed) : (parsed as unknown as T)
      if (validated !== null && validated !== undefined) {
        return { data: validated, model }
      }
    } catch (err) {
      if (options.logPrefix) {
        const msg = err instanceof Error ? err.message : String(err)
        console.warn(`${options.logPrefix} Model ${model} request error: ${msg}`)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return { data: null, model: null }
}
