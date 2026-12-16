/**
 * Client for ZUT's Anti-Hallucination Verifier - confirmed contract (Dec 2026):
 *
 *   POST https://zutonline.com/api/public/verify
 *   Authorization: Bearer <agent_token>   (REQUIRED - 401 agent_token_required without it)
 *   Body: { "items": [ { "target": "express", "type": "npm_package" }, ... ] }   (1-10 items)
 *
 * Response: array of { target, exists, status, created_at?, age_in_days?,
 *   is_newly_created?, warning? } in the same order as the request.
 *
 * Known caveat (from the documented behaviour, not a guess): a 404, an
 * unpublished package AND a registry timeout are all reported the same way
 * (status "HALLUCINATION_DETECTED"), so a transient network hiccup on the
 * registry side can look identical to a genuinely nonexistent package. The
 * diagnostic message in extension.ts is worded to reflect that, instead of
 * stating flatly that the package does not exist.
 */

export type Ecosystem = "npm" | "pypi";

type ApiType = "npm_package" | "pypi_package";

interface ApiItem {
  target: string;
  exists: boolean;
  status: "VALID" | "HALLUCINATION_DETECTED" | string;
  created_at?: string;
  age_in_days?: number;
  is_newly_created?: boolean;
  warning?: string;
}

export interface VerifyResult {
  name: string;
  ecosystem: Ecosystem;
  status: "verified_real" | "not_found_or_unreachable" | "needs_token" | "error";
  detail?: string;
}

const VERIFY_URL = "https://zutonline.com/api/public/verify";
const MAX_BATCH = 10;

function toApiType(eco: Ecosystem): ApiType {
  return eco === "npm" ? "npm_package" : "pypi_package";
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Verifies many (name, ecosystem) pairs in as few batched calls as the API allows. */
export async function verifyPackagesBatch(
  pairs: { name: string; ecosystem: Ecosystem }[],
  token: string | undefined,
): Promise<Map<string, VerifyResult>> {
  const results = new Map<string, VerifyResult>();
  if (!token) {
    for (const p of pairs) {
      results.set(`${p.ecosystem}:${p.name}`, { name: p.name, ecosystem: p.ecosystem, status: "needs_token" });
    }
    return results;
  }

  for (const batch of chunk(pairs, MAX_BATCH)) {
    try {
      const res = await fetch(VERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          items: batch.map((p) => ({ target: p.name, type: toApiType(p.ecosystem) })),
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (res.status === 401) {
        for (const p of batch) {
          results.set(`${p.ecosystem}:${p.name}`, { name: p.name, ecosystem: p.ecosystem, status: "needs_token", detail: "token rejected (401)" });
        }
        continue;
      }
      if (!res.ok) {
        for (const p of batch) {
          results.set(`${p.ecosystem}:${p.name}`, { name: p.name, ecosystem: p.ecosystem, status: "error", detail: `HTTP ${res.status}` });
        }
        continue;
      }

      const data = (await res.json()) as ApiItem[];
      batch.forEach((p, i) => {
        const item = data[i];
        const key = `${p.ecosystem}:${p.name}`;
        if (!item) {
          results.set(key, { name: p.name, ecosystem: p.ecosystem, status: "error", detail: "missing from response" });
          return;
        }
        const status = item.status === "VALID" ? "verified_real" : "not_found_or_unreachable";
        const detail = item.is_newly_created
          ? `Published ${item.age_in_days ?? "?"} day(s) ago - very new, double-check it.`
          : item.warning;
        results.set(key, { name: p.name, ecosystem: p.ecosystem, status, detail });
      });
    } catch (e: any) {
      for (const p of batch) {
        results.set(`${p.ecosystem}:${p.name}`, { name: p.name, ecosystem: p.ecosystem, status: "error", detail: e?.message ?? String(e) });
      }
    }
  }
  return results;
}

/**
 * In-memory, session-only cache so the same package name is not re-checked
 * on every keystroke/save. "needs_token" and "error" are never cached, so
 * connecting (or a transient failure clearing up) takes effect immediately.
 */
const cache = new Map<string, VerifyResult>();

export async function verifyPackagesCached(
  pairs: { name: string; ecosystem: Ecosystem }[],
  token: string | undefined,
): Promise<Map<string, VerifyResult>> {
  const toFetch = pairs.filter((p) => !cache.has(`${p.ecosystem}:${p.name}`));
  if (toFetch.length > 0) {
    const fresh = await verifyPackagesBatch(toFetch, token);
    for (const [key, result] of fresh) {
      if (result.status === "verified_real" || result.status === "not_found_or_unreachable") {
        cache.set(key, result);
      }
    }
  }
  const out = new Map<string, VerifyResult>();
  for (const p of pairs) {
    const key = `${p.ecosystem}:${p.name}`;
    out.set(key, cache.get(key) ?? { name: p.name, ecosystem: p.ecosystem, status: "needs_token" });
  }
  return out;
}

export function clearVerifierCache(): void {
  cache.clear();
}
