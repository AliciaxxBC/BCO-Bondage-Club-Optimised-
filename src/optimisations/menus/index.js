/**
 * BCO menu-cache module (id: 'menu-cache').
 *
 * Five narrow, verified caches for frequent Bondage Club R135 menu work:
 * 1. `AssetGetAllAppearanceForCharacter`: bounded map cache keyed by every
 *    input the R135 function reads (family, inventory names, module/screen,
 *    chat space, in-chat-room flag, Asset.length).
 * 2. `DialogInventorySort`: one reused `Intl.Collator` with the same options
 *    as R135's per-comparison `localeCompare`, for string SortOrder arrays.
 * 3. `InventoryReplaceAppearance`: skip redundant rebuilds of the shared
 *    `"InventoryAllow"` helper character for identical valid input.
 * 4. `CharacterLoadEffect`: reuse the helper's Effect/Attribute results only
 *    when the helper appearance and effect/attribute inputs are unchanged.
 * 5. `PoseRefresh`: reuse the helper's AllowedActivePoseMapping/PoseMapping
 *    results only when the helper appearance, active pose and previous pose
 *    mapping inputs are unchanged.
 *
 * All hooks are priority 0. Every fallback or internal error delegates to the
 * base function with `next(args)` exactly once; base errors propagate. When
 * `ctx.compat` reports that another mod hooks one of these targets, that hook
 * delegates to the normal chain instead of taking the fast path. No UI, no
 * public API, no timers, no network activity.
 */

import { BCO_LIMITS } from '../../shared/constants.js';
import {
  APPEARANCE_MAP_TARGET,
  createAppearanceMapCache,
} from './appearance-map-cache.js';
import {
  INVENTORY_SORT_TARGET,
  createInventorySortController,
} from './inventory-sort.js';
import {
  REPLACE_APPEARANCE_TARGET,
  createReplaceAppearanceController,
} from './replace-appearance.js';
import {
  CHARACTER_LOAD_EFFECT_TARGET,
  POSE_REFRESH_TARGET,
  createHelperDerivedCache,
} from './helper-derived-cache.js';

/** Hook priority for all menu-cache targets. */
export const MENU_CACHE_PRIORITY = 0;

export {
  APPEARANCE_MAP_TARGET,
  createAppearanceMapCache,
} from './appearance-map-cache.js';
export {
  INVENTORY_SORT_TARGET,
  createInventorySortController,
} from './inventory-sort.js';
export {
  REPLACE_APPEARANCE_TARGET,
  createReplaceAppearanceController,
} from './replace-appearance.js';
export {
  CHARACTER_LOAD_EFFECT_TARGET,
  POSE_REFRESH_TARGET,
  createHelperDerivedCache,
} from './helper-derived-cache.js';

/**
 * Create the `menu-cache` module.
 *
 * @returns {{
 *   id: string,
 *   init: (ctx: any) => void,
 *   dispose: () => void,
 *   clearCache: () => void,
 *   getStats: () => {
 *     hooks: { appearanceMap: boolean, inventorySort: boolean, replaceAppearance: boolean, characterLoadEffect: boolean, poseRefresh: boolean },
 *     appearance: { size: number, limit: number, hits: number, misses: number, evictions: number, bypasses: number, estimatedBytes: number },
 *     inventorySort: { fastSorts: number, delegated: number },
 *     replaceAppearance: { fastPathHits: number, baseCalls: number, estimatedBytes: number },
 *     helperDerived: {
 *       effect: { fastPathHits: number, baseCalls: number },
 *       pose: { fastPathHits: number, baseCalls: number },
 *       estimatedBytes: number,
 *     },
 *   },
 * }}
 */
export function createMenuCacheModule() {
  let win = null;
  let diagnostics = null;
  let appearance = null;
  let inventorySort = null;
  let replaceAppearance = null;
  let helperDerived = null;
  let hooks = {
    appearanceMap: false,
    inventorySort: false,
    replaceAppearance: false,
    characterLoadEffect: false,
    poseRefresh: false,
  };

  /**
   * @param {string} message
   * @param {unknown} error
   */
  function reportError(message, error) {
    try {
      if (diagnostics && typeof diagnostics.error === 'function') {
        diagnostics.error(message, error);
      }
    } catch {
      // Diagnostics must never make the module fail.
    }
  }

  /** @param {{ appearance?: any, inventorySort?: any, replaceAppearance?: any, helperDerived?: any } | null} set */
  function disposeSet(set) {
    if (!set) return;
    try {
      if (set.appearance) set.appearance.dispose();
    } catch {
      // Ignore per-controller disposal problems.
    }
    try {
      if (set.inventorySort) set.inventorySort.dispose();
    } catch {
      // Ignore per-controller disposal problems.
    }
    try {
      if (set.replaceAppearance) set.replaceAppearance.dispose();
    } catch {
      // Ignore per-controller disposal problems.
    }
    try {
      if (set.helperDerived) set.helperDerived.dispose();
    } catch {
      // Ignore per-controller disposal problems.
    }
  }

  function disposeControllers() {
    const set = { appearance, inventorySort, replaceAppearance, helperDerived };
    appearance = null;
    inventorySort = null;
    replaceAppearance = null;
    helperDerived = null;
    hooks = {
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    };
    disposeSet(set);
  }

  return {
    id: 'menu-cache',

    init(ctx) {
      let localSet = null;
      try {
        // Re-initialisation is allowed: retire any previous controllers first.
        disposeControllers();

        win = ctx && ctx.win ? ctx.win : null;
        diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;
        const cacheManager = ctx && ctx.caches ? ctx.caches : null;
        const compat = ctx && ctx.compat ? ctx.compat : null;

        appearance = createAppearanceMapCache({ win, cacheManager, compat });
        inventorySort = createInventorySortController({ win, compat });
        replaceAppearance = createReplaceAppearanceController({ win, cacheManager, compat });
        helperDerived = createHelperDerivedCache({ win, cacheManager, compat });
        localSet = { appearance, inventorySort, replaceAppearance, helperDerived };
        hooks = {
          appearanceMap: false,
          inventorySort: false,
          replaceAppearance: false,
          characterLoadEffect: false,
          poseRefresh: false,
        };

        const hookFn = ctx && typeof ctx.hook === 'function' ? ctx.hook : null;
        /** @param {string} target @param {any} controller @param {'appearanceMap'|'inventorySort'|'replaceAppearance'|'characterLoadEffect'|'poseRefresh'} key */
        const register = (target, controller, key) => {
          if (hookFn === null) return;
          try {
            const ok = hookFn.call(ctx, target, MENU_CACHE_PRIORITY, controller);
            hooks[key] = ok === true;
          } catch (error) {
            hooks[key] = false;
            reportError(`Menu cache hook '${target}' failed to register.`, error);
          }
        };

        // Register each hook independently: one failing target must not stop
        // the other hooks.
        register(APPEARANCE_MAP_TARGET, appearance.hook, 'appearanceMap');
        register(INVENTORY_SORT_TARGET, inventorySort.hook, 'inventorySort');
        register(REPLACE_APPEARANCE_TARGET, replaceAppearance.hook, 'replaceAppearance');
        register(CHARACTER_LOAD_EFFECT_TARGET, helperDerived.hookEffect, 'characterLoadEffect');
        register(POSE_REFRESH_TARGET, helperDerived.hookPose, 'poseRefresh');

        if (ctx && typeof ctx.onDispose === 'function') {
          const capturedSet = localSet;
          try {
            ctx.onDispose(() => {
              // Only dispose the controllers created by this init call; an
              // older cleanup must not disturb a later re-initialisation.
              if (appearance === capturedSet.appearance) {
                disposeControllers();
              } else {
                disposeSet(capturedSet);
              }
            });
          } catch (error) {
            reportError('Menu cache dispose cleanup could not be registered.', error);
          }
        }
      } catch (error) {
        disposeControllers();
        if (localSet) disposeSet(localSet);
        reportError('Menu cache module failed to initialise.', error);
      }
    },

    dispose() {
      disposeControllers();
    },

    clearCache() {
      try {
        if (appearance) appearance.clear();
      } catch {
        // Ignore cache-clear problems.
      }
      try {
        if (replaceAppearance) replaceAppearance.clear();
      } catch {
        // Ignore cache-clear problems.
      }
      try {
        if (helperDerived) helperDerived.clear();
      } catch {
        // Ignore cache-clear problems.
      }
    },

    getStats() {
      const appearanceStats = appearance
        ? appearance.getStats()
        : {
            size: 0,
            limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
            hits: 0,
            misses: 0,
            evictions: 0,
            bypasses: 0,
            estimatedBytes: 0,
          };
      const sortStats = inventorySort ? inventorySort.getStats() : { fastSorts: 0, delegated: 0 };
      const replaceStats = replaceAppearance
        ? replaceAppearance.getStats()
        : { fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 };
      const helperStats = helperDerived
        ? helperDerived.getStats()
        : {
            effect: { fastPathHits: 0, baseCalls: 0 },
            pose: { fastPathHits: 0, baseCalls: 0 },
            estimatedBytes: 0,
          };

      return {
        hooks: {
          appearanceMap: hooks.appearanceMap === true,
          inventorySort: hooks.inventorySort === true,
          replaceAppearance: hooks.replaceAppearance === true,
          characterLoadEffect: hooks.characterLoadEffect === true,
          poseRefresh: hooks.poseRefresh === true,
        },
        appearance: {
          size: appearanceStats.size,
          limit: appearanceStats.limit,
          hits: appearanceStats.hits,
          misses: appearanceStats.misses,
          evictions: appearanceStats.evictions,
          bypasses: appearanceStats.bypasses,
          estimatedBytes: appearanceStats.estimatedBytes,
        },
        inventorySort: {
          fastSorts: sortStats.fastSorts,
          delegated: sortStats.delegated,
        },
        replaceAppearance: {
          fastPathHits: replaceStats.fastPathHits,
          baseCalls: replaceStats.baseCalls,
          estimatedBytes: replaceStats.estimatedBytes,
        },
        helperDerived: {
          effect: {
            fastPathHits: helperStats.effect.fastPathHits,
            baseCalls: helperStats.effect.baseCalls,
          },
          pose: {
            fastPathHits: helperStats.pose.fastPathHits,
            baseCalls: helperStats.pose.baseCalls,
          },
          estimatedBytes: helperStats.estimatedBytes,
        },
      };
    },
  };
}

/** Production module list consumed by the lead's entry point. */
export const menuCacheModules = [createMenuCacheModule()];
