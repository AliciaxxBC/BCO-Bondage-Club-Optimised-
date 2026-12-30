/**
 * BCO predictive warm-up module (id: 'warmup').
 *
 * Observes R135 `DialogInventoryBuild(C, focusGroup, ...)` (Shell Scripts/Dialog.js:1655)
 * and, after the base call returns normally, queues the preview image URLs the
 * Appearance dialog is about to draw for the first pages of the built
 * `DialogInventory`. The actual loading is delegated to the game's own
 * `DrawGetImage` / `DrawImageCache` through the image warming controller
 * (`../images/image-warm.js`), one URL per idle callback.
 *
 * Verified R135 facts:
 * - `DrawAssetPreview` (Scripts/Drawing.js:1813) builds the preview path as
 *   `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C)}.png`, where
 *   `AssetGetPreviewPath(A)` is `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`.
 *   Hidden items (`CharacterAppearanceItemIsHidden`) draw `Icons/HiddenItem.png`
 *   instead, so they are skipped.
 * - `DialogInventoryBuild` fills `DialogInventory` and has no return value. The
 *   Appearance screen draws 9 items per page; this module selects at most
 *   `BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD` (27) items from one build.
 * - `ImageCache.get(url)` never starts a second load for the same URL, and the
 *   game owns fetch/decode/storage/purge. BCO never deletes game cache entries.
 *
 * The hook is strictly observational: it calls `next(args)` exactly once,
 * preserves `this`, returns the base result unchanged and lets base errors
 * propagate. All of BCO's own selection/enqueue work runs after the base call
 * and is guarded so it can never affect the game or another addon's hooks.
 * No DOM writes, no synchronous image loading, no UI, no public API, no
 * diagnostic counters, no console output.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { createImageWarmController } from '../images/index.js';

/** Hook target name. */
export const WARMUP_TARGET = 'DialogInventoryBuild';

/** Hook priority for the observational warm-up hook. */
export const WARMUP_PRIORITY = 0;

/** Upper bound for one preview URL (sanity guard against malformed data). */
const MAX_PREVIEW_URL_LENGTH = 512;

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
 * Accept only relative game image paths. The image warming controller applies
 * the same rule; checking here keeps malformed URLs out of the selection.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
function isWarmablePath(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_PREVIEW_URL_LENGTH) return false;
  if (!url.startsWith('Assets/') && !url.startsWith('Icons/')) return false;
  if (url.includes('\\') || url.includes('..') || url.includes('://')) return false;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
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
    try {
      const item = items[i];
      if (!item || typeof item !== 'object') continue;
      const A = item.Asset;
      if (!isObject(A)) continue;
      if (typeof A.Name !== 'string' || A.Name.length === 0) continue;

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
        if (hidden) continue;
      }

      let basePath;
      try {
        basePath = win.AssetGetPreviewPath(A);
      } catch {
        continue;
      }
      if (typeof basePath !== 'string' || basePath.length === 0) continue;
      if (basePath.includes('..') || basePath.includes('\\')) continue;

      let suffix = '';
      if (typeof A.DynamicPreviewImage === 'function') {
        let dynamic;
        try {
          dynamic = A.DynamicPreviewImage(C);
        } catch {
          continue;
        }
        if (typeof dynamic !== 'string') continue;
        suffix = dynamic;
      }

      const url = `${basePath}/${A.Name}${suffix}.png`;
      if (!isWarmablePath(url)) continue;
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    } catch {
      // A malformed item must never affect the rest of the dialog.
    }
  }
  return urls;
}

/** Stats returned before init or after disposal. */
function emptyStats() {
  return {
    hookRegistered: false,
    started: false,
    unavailable: false,
    pending: 0,
    warmed: 0,
    loaded: 0,
    failed: 0,
    timedOut: 0,
    skippedExisting: 0,
    skippedBudget: 0,
    deferred: 0,
    errors: 0,
    estimatedLoadedBytes: 0,
    trackLimit: BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
    tracked: 0,
    maxEstimatedBytes: BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
  };
}

/**
 * Create the BCO `warmup` module.
 *
 * @returns {{
 *   id: string,
 *   init: (ctx: any) => void,
 *   dispose: () => void,
 *   clearCache: () => void,
 *   getStats: () => object,
 * }}
 */
export function createWarmupModule() {
  /** @type {ReturnType<typeof createImageWarmController> | null} */
  let controller = null;
  let hookRegistered = false;

  function reportError(diagnostics, message, error) {
    try {
      if (diagnostics && typeof diagnostics.error === 'function') {
        diagnostics.error(message, error);
      }
    } catch {
      // Diagnostics must never make the module fail.
    }
  }

  function disposeController() {
    const current = controller;
    controller = null;
    hookRegistered = false;
    if (current) {
      try {
        current.dispose();
      } catch {
        // Per-controller disposal problems are ignored.
      }
    }
  }

  return {
    id: 'warmup',

    init(ctx) {
      let localController = null;
      try {
        // Re-initialisation is allowed: retire any previous controller first.
        disposeController();

        const win = ctx && ctx.win ? ctx.win : null;
        const diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;
        const cacheManager = ctx && ctx.caches ? ctx.caches : null;

        localController = createImageWarmController({
          win,
          cacheManager,
        });
        controller = localController;
        hookRegistered = false;

        const hookFn = ctx && typeof ctx.hook === 'function' ? ctx.hook : null;
        if (hookFn !== null) {
          const hookCallback = function bcoWarmupDialogInventoryBuild(args, next) {
            // Observational: base runs once, result/error and `this` stay as
            // the SDK chain produced them. No warming if base throws.
            const result = next(args);

            try {
              if (controller !== localController) return result;
              if (!win) return result;
              if (win.CurrentModule !== 'Character' || win.CurrentScreen !== 'Appearance') {
                return result;
              }
              let inventory;
              try {
                inventory = win.DialogInventory;
              } catch {
                return result;
              }
              if (!Array.isArray(inventory) || inventory.length === 0) return result;

              const C = Array.isArray(args) ? args[0] : undefined;
              const urls = selectPreviewUrls(win, C, inventory);
              if (urls.length === 0) return result;
              const added = localController.enqueue(urls);
              if (added > 0) localController.start();
            } catch {
              // Selection/enqueue work is best-effort and never propagates.
            }
            return result;
          };

          try {
            const ok = hookFn.call(ctx, WARMUP_TARGET, WARMUP_PRIORITY, hookCallback);
            hookRegistered = ok === true;
          } catch (error) {
            hookRegistered = false;
            reportError(diagnostics, `Warmup hook '${WARMUP_TARGET}' failed to register.`, error);
          }
        }

        if (ctx && typeof ctx.onDispose === 'function') {
          try {
            ctx.onDispose(() => {
              if (controller === localController) {
                disposeController();
              } else {
                try {
                  localController.dispose();
                } catch {
                  // Ignore disposal problems from an older init.
                }
              }
            });
          } catch (error) {
            reportError(diagnostics, 'Warmup dispose cleanup could not be registered.', error);
          }
        }
      } catch (error) {
        try {
          if (localController) localController.dispose();
        } catch {
          // Ignore.
        }
        if (controller === localController) {
          controller = null;
          hookRegistered = false;
        }
        reportError(ctx && ctx.diagnostics, 'Warmup module failed to initialise.', error);
      }
    },

    dispose() {
      disposeController();
    },

    clearCache() {
      try {
        if (controller) controller.clearPending();
      } catch {
        // Dropping pending warm URLs must never throw.
      }
    },

    getStats() {
      if (!controller) return emptyStats();
      let base = null;
      try {
        base = controller.getStats();
      } catch {
        base = null;
      }
      if (!base || typeof base !== 'object') {
        return { ...emptyStats(), hookRegistered };
      }
      return { hookRegistered, ...base };
    },
  };
}

/** Production module list consumed by the lead's entry point. */
export const warmupModules = [createWarmupModule()];
