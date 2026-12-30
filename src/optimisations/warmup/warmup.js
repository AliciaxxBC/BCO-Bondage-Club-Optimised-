/**
 * BCO predictive warm-up module (id: 'warmup').
 *
 * Observes R135 `DialogInventoryBuild(C, focusGroup, ...)` (Shell Scripts/Dialog.js:1655)
 * and, after the base call returns normally, records a lightweight selection
 * request for the preview image URLs the Appearance dialog is about to draw.
 * The selection itself, URL construction and the image requests happen later
 * in bounded idle slices through the image warming controller
 * (`../images/image-warm.js`), which uses the game's own `DrawGetImage` /
 * `DrawImageCache` and never creates `Image` objects.
 *
 * Verified R135 facts:
 * - `DrawAssetPreview` (Scripts/Drawing.js:1813) builds the preview path as
 *   `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C)}.png`, where
 *   `AssetGetPreviewPath(A)` is `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`.
 *   Hidden items (`CharacterAppearanceItemIsHidden`) draw `Icons/HiddenItem.png`
 *   instead, so they are skipped.
 * - `DialogInventoryBuild` fills `DialogInventory` and has no return value. The
 *   Appearance screen draws 9 items per page; the selector inspects at most
 *   `BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD` (27) candidates from one build.
 * - R135 `DialogInventoryBuild` also runs synchronously after every Appearance
 *   equip click (`Screens/Character/Appearance/Appearance.js:1541-1563`) and
 *   after dialog grid reloads. v1.4 constructed all preview URLs and queued
 *   them inside this hook; v1.5 records the request only and lets idle slices
 *   select incrementally and respect user interaction.
 *
 * The hook is strictly observational: it calls `next(args)` exactly once,
 * preserves `this`, returns the base result unchanged and lets base errors
 * propagate. All of BCO's own work is guarded so it can never affect the game
 * or another addon's hooks. No DOM writes, no synchronous image loading, no UI,
 * no public API, no diagnostic counters, no console output.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { createImageWarmController } from '../images/index.js';
import { selectPreviewUrls } from '../images/preview-url.js';

export { selectPreviewUrls };

/** Hook target name. */
export const WARMUP_TARGET = 'DialogInventoryBuild';

/** Hook priority for the observational warm-up hook. */
export const WARMUP_PRIORITY = 0;

/** Stats returned before init or after disposal. */
function emptyStats() {
  return {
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
    selectionPending: 0,
    selectionCancelled: 0,
    taskSlices: 0,
    maxTaskMs: 0,
    avgTaskMs: 0,
    budgetExceeded: 0,
    deferredInteraction: 0,
    deferredBusy: 0,
    deferredNoIdle: 0,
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
              // A cheap availability check only; no URL construction happens here.
              if (typeof win.AssetGetPreviewPath !== 'function') return result;

              let focusGroup = null;
              try {
                const group = Array.isArray(args) ? args[1] : undefined;
                if (group && typeof group === 'object' && typeof group.Name === 'string') {
                  focusGroup = group.Name;
                } else if (typeof group === 'string' && group.length > 0) {
                  focusGroup = group;
                }
              } catch {
                focusGroup = null;
              }
              const C = Array.isArray(args) ? args[0] : undefined;
              if (typeof localController.requestSelection === 'function') {
                // Records the request only; selection and warming run later in
                // bounded idle slices (see warmup-scheduler.js).
                localController.requestSelection({ C, items: inventory, focusGroup });
              }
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
      if (!controller) return { ...emptyStats(), hookRegistered };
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
