// Narrowing helpers for untrusted JSON from Google APIs.

export function isRecord(u: unknown): u is Record<string, unknown> {
  return typeof u === 'object' && u !== null && !Array.isArray(u);
}

export function isArray(u: unknown): u is unknown[] {
  return Array.isArray(u);
}

export function rec(u: unknown): Record<string, unknown> {
  return isRecord(u) ? u : {};
}

export function records(u: unknown): Record<string, unknown>[] {
  return isArray(u) ? u.filter(isRecord) : [];
}

export function str(u: unknown, what: string): string {
  if (typeof u !== 'string') throw new Error(`Expected string for ${what}`);
  return u;
}

export function optStr(u: unknown): string | null {
  return typeof u === 'string' ? u : null;
}

/** YouTube sends counts as numeric strings. Missing counts (e.g. likes disabled) use the fallback. */
export function int(u: unknown, fallback?: number): number {
  if (typeof u === 'number' && Number.isFinite(u)) return Math.round(u);
  if (typeof u === 'string' && /^-?\d+(\.\d+)?$/.test(u)) return Math.round(Number(u));
  if (fallback !== undefined) return fallback;
  throw new Error(`Expected number, got ${JSON.stringify(u)}`);
}

/** Instagram insights response -> metric name -> value. Handles both total_value and values[] (summed) shapes. */
export function parseInsights(json: unknown): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of records(rec(json).data)) {
    const name = optStr(m.name);
    if (!name) continue;
    const total = rec(m.total_value).value;
    if (total !== undefined) {
      out.set(name, int(total, 0));
      continue;
    }
    const values = records(m.values);
    if (values.length) out.set(name, values.reduce((a, v) => a + int(v.value, 0), 0));
  }
  return out;
}

/**
 * Facebook Page insights (period=day) -> one row per metric per day. Each value's end_time marks the end of
 * its day (midnight Pacific, e.g. "2026-11-28T08:00:00+0000" closes Nov 27), so the day is end_time minus 24h.
 * Non-numeric values (breakdown objects) are skipped.
 */
export function parsePageInsights(json: unknown): { metric: string; day: string; value: number }[] {
  const out: { metric: string; day: string; value: number }[] = [];
  for (const m of records(rec(json).data)) {
    const metric = optStr(m.name);
    if (!metric) continue;
    for (const v of records(m.values)) {
      const end = optStr(v.end_time);
      if (!end || (typeof v.value !== 'number' && typeof v.value !== 'string')) continue;
      const t = Date.parse(end);
      if (Number.isNaN(t)) continue;
      out.push({ metric, day: new Date(t - 86_400_000).toISOString().slice(0, 10), value: int(v.value, 0) });
    }
  }
  return out;
}

export function describeError(json: unknown): string {
  const err = rec(json).error;
  if (typeof err === 'string') return `${err} ${optStr(rec(json).error_description) ?? ''}`.trim();
  return optStr(rec(err).message) ?? JSON.stringify(json).slice(0, 300);
}
