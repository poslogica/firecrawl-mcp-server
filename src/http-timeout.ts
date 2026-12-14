/**
 * Deadlines for the request paths that call `fetch` directly instead of going
 * through the SDK client. Without one, an instance that accepts a connection
 * and then stalls hangs the whole MCP tool call until the client's own
 * deadline (and a client without one hangs forever).
 *
 * FIRECRAWL_MCP_REQUEST_TIMEOUT_MS overrides the default for every raw path;
 * the SDK-backed paths have their own 300 s default and are unaffected.
 */

export function requestTimeoutSignal(fallbackMs = 30_000): AbortSignal | undefined {
  const raw = Number(process.env.FIRECRAWL_MCP_REQUEST_TIMEOUT_MS ?? fallbackMs);
  const ms = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallbackMs;
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}
