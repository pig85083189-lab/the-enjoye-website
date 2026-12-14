/**
 * Legacy path kept for stale clients. Semantics inverted 2026-12-14:
 * working days are open 10:00–20:30 by default and staff mark no-overtime
 * instead of opening windows. This delegates to the no-overtime handlers,
 * so old "create overtime window" calls are rejected (OVERTIME_DEPRECATED)
 * and reads return no-overtime markers, never open windows.
 */
export { GET, POST } from "../no-overtime/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
