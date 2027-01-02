/**
 * How old this copy is. The app never updates itself and never asks a server
 * (a compromised Astrolabe must not be able to push a build), so the only
 * honest signal is the time of the commit it was built from.
 */

/** Set by scripts/build.mjs from SOURCE_DATE_EPOCH (seconds); null in development builds. */
declare const __BUILD_EPOCH__: number | null;
export const BUILD_EPOCH: number | null = __BUILD_EPOCH__;

/** Electron supports a major version for about six months. */
export const OLD_AFTER_DAYS = 180;

export type CopyAge = { old: boolean; builtAt: string | null };

export function copyAge(buildEpoch: number | null, now: number = Date.now()): CopyAge {
  if (buildEpoch === null) return { old: false, builtAt: null };
  const builtMs = buildEpoch * 1000;
  return { old: now - builtMs > OLD_AFTER_DAYS * 86_400_000, builtAt: new Date(builtMs).toISOString() };
}
