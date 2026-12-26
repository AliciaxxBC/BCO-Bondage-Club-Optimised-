/**
 * Mod SDK resolution and BCO registration.
 *
 * Bondage Club ships the official Mod SDK v1.2.0 as `window.bcModSdk`.
 * BCO uses that copy and never bundles or bootstraps a second SDK.
 */

/**
 * Return the game-provided Mod SDK when it is usable by BCO.
 *
 * @param {Window | undefined | null} win
 * @returns {object | null}
 */
export function getGameSdk(win) {
  try {
    const sdk = win && win.bcModSdk;
    if (!sdk || typeof sdk !== 'object') return null;
    if (typeof sdk.registerMod !== 'function') return null;
    if (sdk.apiVersion !== 1) return null;
    return sdk;
  } catch {
    return null;
  }
}

/**
 * Register BCO with the Mod SDK exactly once.
 *
 * @param {object | null | undefined} sdk
 * @param {{ name: string, fullName: string, version: string, repository?: string }} info
 * @returns {{ ok: true, api: object } | { ok: false, reason: 'sdk-unavailable' | 'duplicate' | 'sdk-error', error?: unknown }}
 */
export function registerBcoMod(sdk, info) {
  if (!sdk || typeof sdk.registerMod !== 'function') {
    return { ok: false, reason: 'sdk-unavailable' };
  }
  try {
    if (typeof sdk.getModsInfo === 'function') {
      const mods = sdk.getModsInfo();
      if (Array.isArray(mods) && mods.some((mod) => mod && mod.name === info.name)) {
        return { ok: false, reason: 'duplicate' };
      }
    }
    const modInfo = {
      name: info.name,
      fullName: info.fullName,
      version: info.version,
    };
    if (typeof info.repository === 'string' && info.repository.length > 0) {
      modInfo.repository = info.repository;
    }
    const api = sdk.registerMod(modInfo);
    if (!api || typeof api !== 'object') {
      return { ok: false, reason: 'sdk-error', error: new Error('Mod SDK returned no API object') };
    }
    return { ok: true, api };
  } catch (error) {
    return { ok: false, reason: 'sdk-error', error };
  }
}
