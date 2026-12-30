/**
 * BCO preview URL selection helpers (v1.4, shared with the v1.5 incremental
 * selector).
 *
 * Verified against Bondage Club R135 (`Scripts/Drawing.js` `DrawAssetPreview`,
 * `Scripts/Asset.js` `AssetGetPreviewPath`):
 * - The preview path is `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C) || ''}.png`.
 * - Hidden items (`CharacterAppearanceItemIsHidden(A.Name, A.DynamicGroupName || A.Group.Name)`)
 *   draw `Icons/HiddenItem.png` instead, so their own preview is not warmed.
 *
 * `selectPreviewUrl` inspects one inventory item and returns the preview URL
 * (or null). `selectPreviewUrls` is the v1.4-compatible synchronous batch
 * helper kept for tests and other callers; the incremental warm-up selector
 * uses `selectPreviewUrl` one item at a time inside bounded idle slices so it
 * follows the exact same rules without a duplicate implementation.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

/**
 * R135 `CommonIsObject`: non-null, object, not an array.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Accept only relative game image paths. Rejects absolute paths, schemes,
 * backslashes, parent segments and control characters.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function isWarmablePreviewPath(url) {
  if (
    typeof url !== 'string' ||
    url.length === 0 ||
    url.length > BCO_LIMITS.IMAGE_WARM_MAX_PREVIEW_URL_LENGTH
  ) {
    return false;
  }
  if (!url.startsWith('Assets/') && !url.startsWith('Icons/')) return false;
  if (url.includes('\\') || url.includes('..') || url.includes('://')) return false;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Build the preview URL for one dialog inventory item, using the game's own
 * helpers where available. Returns null for malformed items, hidden items,
 * items the game would not draw as a preview, and unsafe paths.
 *
 * @param {any} win
 * @param {unknown} C - Character argument of DialogInventoryBuild (args[0]).
 * @param {unknown} item - One DialogInventory entry.
 * @returns {string | null}
 */
export function selectPreviewUrl(win, C, item) {
  if (!win || typeof win.AssetGetPreviewPath !== 'function') return null;
  try {
    if (!item || typeof item !== 'object') return null;
    const A = item.Asset;
    if (!isObject(A)) return null;
    if (typeof A.Name !== 'string' || A.Name.length === 0) return null;

    // Match the game: hidden items draw Icons/HiddenItem.png, not their own
    // preview, so do not warm a preview the game will not request.
    if (typeof win.CharacterAppearanceItemIsHidden === 'function') {
      let hidden = false;
      try {
        const dynamicGroup =
          typeof A.DynamicGroupName === 'string' && A.DynamicGroupName.length > 0
            ? A.DynamicGroupName
            : isObject(A.Group) && typeof A.Group.Name === 'string'
              ? A.Group.Name
              : '';
        hidden = win.CharacterAppearanceItemIsHidden(A.Name, dynamicGroup) === true;
      } catch {
        hidden = false;
      }
      if (hidden) return null;
    }

    let basePath;
    try {
      basePath = win.AssetGetPreviewPath(A);
    } catch {
      return null;
    }
    if (typeof basePath !== 'string' || basePath.length === 0) return null;
    if (basePath.includes('..') || basePath.includes('\\')) return null;

    let suffix = '';
    if (typeof A.DynamicPreviewImage === 'function') {
      let dynamic;
      try {
        dynamic = A.DynamicPreviewImage(C);
      } catch {
        return null;
      }
      if (typeof dynamic !== 'string') return null;
      suffix = dynamic;
    }

    const url = `${basePath}/${A.Name}${suffix}.png`;
    if (!isWarmablePreviewPath(url)) return null;
    return url;
  } catch {
    // A malformed item must never affect the rest of the dialog.
    return null;
  }
}

/**
 * Select preview image URLs from dialog inventory items in display order.
 *
 * Each selected URL matches `DrawAssetPreview` so the game's own image cache
 * gets the exact key it will request later. Items the game would draw as
 * hidden, malformed items, and items whose preview path/suffix cannot be
 * derived safely are skipped. Duplicate URLs within the selection are removed.
 *
 * @param {any} win
 * @param {unknown} C - Character argument of DialogInventoryBuild (args[0]).
 * @param {unknown} items - DialogInventory array.
 * @param {number} [cap] - Maximum items inspected (default IMAGE_WARM_MAX_PER_BUILD).
 * @returns {string[]}
 */
export function selectPreviewUrls(win, C, items, cap = BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD) {
  if (!win || typeof win.AssetGetPreviewPath !== 'function') return [];
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit =
    Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD;
  const urls = [];
  const seen = new Set();
  const itemCount = Math.min(items.length, limit);

  for (let i = 0; i < itemCount; i++) {
    let url = null;
    try {
      url = selectPreviewUrl(win, C, items[i]);
    } catch {
      url = null;
    }
    if (url !== null && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}
