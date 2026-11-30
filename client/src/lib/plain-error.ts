// A4: kept free of React so the server tests can check it.

/**
 * A4: many screens pass a raw server error ("400: {\"message\":\"...\"}") straight
 * into a toast. Show only the plain sentence the server wrote.
 */
export function plainToastText(v: unknown): unknown {
  if (typeof v !== "string") return v
  const m = /^(\d{3}):\s*([\s\S]*)$/.exec(v.trim())
  if (!m) return v
  const body = m[2].trim()
  try {
    const parsed = JSON.parse(body)
    if (parsed && typeof parsed.message === "string" && parsed.message) return parsed.message
  } catch {}
  if (!body || body.startsWith("<") || body.startsWith("{")) {
    return m[1] === "401" || m[1] === "403" ? "You don't have access to do that. Try signing in again." : "Something went wrong. Please try again."
  }
  return body
}
