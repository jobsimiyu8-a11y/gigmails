import type { FullStateResponse } from "../api/client";

const CACHE_PREFIX = "gm_cache_v1_";

function getCacheKey(email: string): string {
  return `${CACHE_PREFIX}${email.trim().toLowerCase()}`;
}

export function readUserCache(email: string): FullStateResponse | null {
  if (!email) return null;
  try {
    const raw = window.localStorage.getItem(getCacheKey(email));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FullStateResponse;
    if (!parsed || !Array.isArray(parsed.gigs) || !parsed.state || !parsed.access) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeUserCache(email: string, data: FullStateResponse): void {
  if (!email) return;
  try {
    window.localStorage.setItem(getCacheKey(email), JSON.stringify(data));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function clearUserCache(email?: string): void {
  try {
    if (email) {
      window.localStorage.removeItem(getCacheKey(email));
      return;
    }
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) window.localStorage.removeItem(k);
  } catch {
    // ignore
  }
}
