/**
 * Mod SDK hook registration with a central ownership registry and safety guards.
 *
 * Rules:
 * - Only hooks that already exist as functions are registered.
 * - Only `api.hookFunction` is used. BCO never patches function source text.
 * - One active hook per target: a second module hooking an owned target is
 *   rejected (`hooks.conflicts`) instead of installing a conflicting wrapper.
 * - Each hook record tracks owner, target, module, priority, purpose,
 *   dependencies, lifecycle/state, failure and cleanup.
 * - The default defensive adapter reports and disables a failing BCO callback
 *   once; the base game call still runs. Base game errors propagate unchanged.
 * - Production modules opt into the light adapter (`lightHooks: true`). Its
 *   callbacks are audited to isolate their own BCO work errors and delegate to
 *   `next(args)` exactly once (or take an internally guarded fast path), so the
 *   adapter needs no per-call tracking closure or try/catch. Base and external
 *   hook-chain errors still propagate unchanged.
 */

/**
 * Central hook ownership metadata for production targets.
 * The lead owns this table; update it with the module contract when a module
 * adds, removes or transfers a hook target.
 */
export const HOOK_POLICIES = Object.freeze({
  ChatRoomAppendChat: Object.freeze({
    module: 'chat-retention',
    purpose: 'Retire or protect chat messages after the base append in bounded batches',
    dependencies: Object.freeze([]),
  }),
  ChatRoomMessageGetById: Object.freeze({
    module: 'chat-retention',
    purpose: 'Resolve retained archived messages as lightweight elements after the base DOM lookup',
    dependencies: Object.freeze(['chat archive']),
  }),
  ChatRoomScrollToReplyID: Object.freeze({
    module: 'chat-retention',
    purpose: 'Restore a retained archived reply target before scrolling',
    dependencies: Object.freeze(['chat archive']),
  }),
  ChatRoomClearAllElements: Object.freeze({
    module: 'chat-retention',
    purpose: 'Clear archive state and any temporary restored reply node',
    dependencies: Object.freeze([]),
  }),
  ChatRoomLeave: Object.freeze({
    module: 'memory',
    purpose: 'Release online characters and clear R135 memo caches when the room is gone',
    dependencies: Object.freeze(['ChatRoomData']),
  }),
  fragmentText: Object.freeze({
    module: 'rendering-text',
    purpose: 'Cache wrapped text line arrays keyed by font, text and width',
    dependencies: Object.freeze(['MainCanvas']),
  }),
  GetWrapTextSize: Object.freeze({
    module: 'rendering-text',
    purpose: 'Cache the resulting canvas font for wrapped text that fits a maximum line count',
    dependencies: Object.freeze(['MainCanvas', 'fragmentText']),
  }),
  ServerSendQueueProcess: Object.freeze({
    module: 'runtime',
    purpose: 'Skip the base queue pump while the send queue is readable and empty',
    dependencies: Object.freeze(['ServerSendRateLimitQueue']),
  }),
  ServerSend: Object.freeze({
    module: 'networking',
    purpose: 'Observe outbound sends and add bounded pending chat echo entries',
    dependencies: Object.freeze([]),
  }),
  ChatRoomMessage: Object.freeze({
    module: 'networking',
    purpose: 'Observe own message echoes to confirm pending chat entries',
    dependencies: Object.freeze(['networking echo tracker']),
  }),
  ServerConnect: Object.freeze({
    module: 'networking',
    purpose: 'Track connection state and reconnect observations',
    dependencies: Object.freeze([]),
  }),
  ServerDisconnect: Object.freeze({
    module: 'networking',
    purpose: 'Count at-risk pending chat and warn once with queue/pending counts',
    dependencies: Object.freeze(['networking echo tracker']),
  }),
  ServerReconnecting: Object.freeze({
    module: 'networking',
    purpose: 'Count reconnect attempts without sending or altering traffic',
    dependencies: Object.freeze([]),
  }),
  AssetGetAllAppearanceForCharacter: Object.freeze({
    module: 'menu-cache',
    purpose: 'Cache the grouped appearance asset map keyed by inventory, screen and chat-space state',
    dependencies: Object.freeze(['Character.Inventory', 'CurrentModule', 'CurrentScreen', 'ChatSearchGetSpace', 'ServerPlayerIsInChatRoom', 'Asset']),
  }),
  DialogInventorySort: Object.freeze({
    module: 'menu-cache',
    purpose: 'Sort the inventory dialog with a reused ICU collator for string sort orders',
    dependencies: Object.freeze(['DialogInventory']),
  }),
  InventoryReplaceAppearance: Object.freeze({
    module: 'menu-cache',
    purpose: 'Skip redundant rebuilds of the shared InventoryAllow check character for identical valid input',
    dependencies: Object.freeze(['InventoryAllow helper character', 'Asset']),
  }),
  CharacterLoadEffect: Object.freeze({
    module: 'menu-cache',
    purpose: 'Reuse the InventoryAllow helper Effect and Attribute results only for an unchanged helper appearance snapshot',
    dependencies: Object.freeze(['InventoryAllow helper character', 'Character.IsPlayer', 'Item.Property', 'Item.Asset']),
  }),
  PoseRefresh: Object.freeze({
    module: 'menu-cache',
    purpose: 'Reuse the InventoryAllow helper pose mappings only for an unchanged helper appearance and pose input snapshot',
    dependencies: Object.freeze(['InventoryAllow helper character', 'Character.ActivePose', 'Character.PoseMapping', 'Item.Property', 'Item.Asset', 'PoseRecord', 'PoseFemale3DCG']),
  }),
  DialogInventoryBuild: Object.freeze({
    module: 'warmup',
    purpose: 'Observe built inventory dialogs and queue bounded idle warming of likely preview images',
    dependencies: Object.freeze(['DialogInventory', 'AssetGetPreviewPath', 'DrawGetImage', 'DrawImageCache']),
  }),
});

/**
 * Resolve a dotted function path against the game window.
 *
 * @param {Window | undefined | null} win
 * @param {unknown} target
 * @returns {{ found: boolean, value: unknown }}
 */
export function resolvePath(win, target) {
  if (!win || typeof target !== 'string' || target.length === 0) {
    return { found: false, value: undefined };
  }
  const parts = target.split('.');
  let context = win;
  for (const part of parts) {
    if (context === null || context === undefined || part.length === 0) {
      return { found: false, value: undefined };
    }
    try {
      context = context[part];
    } catch {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: context };
}

/**
 * True when the dotted path resolves to a function on the game window.
 *
 * @param {Window | undefined | null} win
 * @param {string} target
 * @returns {boolean}
 */
export function isFunctionPath(win, target) {
  return typeof resolvePath(win, target).value === 'function';
}

/**
 * @param {{
 *   win: Window,
 *   api: object,
 *   diagnostics: ReturnType<typeof import('./diagnostics.js').createDiagnostics>,
 *   lightHooks?: boolean,
 * }} options
 *
 * `lightHooks` defaults to false (defensive adapter). Production bootstrap sets
 * it to true for the audited module hooks. A light callback must be synchronous,
 * isolate its own BCO work errors, preserve `this`/arguments/return values and
 * call `next(args)` once unless it takes an internally guarded fast path.
 */
export function createHookManager({ win, api, diagnostics, lightHooks = false }) {
  /**
   * @typedef {{
   *   owner: string,
   *   target: string,
   *   priority: number,
   *   moduleId: string | null,
   *   purpose: string,
   *   dependencies: string[],
   *   remover: (() => void) | null,
   *   state: 'active' | 'disabled' | 'removed',
   *   failure: string | null,
   * }} HookRecord
   */
  /** @type {HookRecord[]} */
  const records = [];
  /** @type {Set<string>} */
  const skippedLogged = new Set();

  const callRemover = (record) => {
    if (typeof record.remover !== 'function') return;
    try {
      record.remover();
    } catch {
      diagnostics.event(`Hook removal failed for '${record.target}'.`);
    } finally {
      record.remover = null;
    }
  };

  /**
   * Register one hook. Returns true when registered, false when skipped.
   *
   * @param {string} target
   * @param {number} priority
   * @param {(args: unknown[], next: (args: unknown[]) => unknown) => unknown} callback
   * @param {string | null} [moduleId]
   * @returns {boolean}
   */
  function hook(target, priority, callback, moduleId = null) {
    if (typeof target !== 'string' || target.length === 0 || typeof callback !== 'function' || !Number.isFinite(priority)) {
      diagnostics.counter('hooks.invalid');
      return false;
    }
    if (!api || typeof api.hookFunction !== 'function') {
      diagnostics.counter('hooks.failed');
      return false;
    }
    if (!isFunctionPath(win, target)) {
      diagnostics.counter('hooks.skipped');
      if (!skippedLogged.has(target)) {
        skippedLogged.add(target);
        diagnostics.info(`Optional hook skipped: ${target} is not available in this game version.`);
      }
      return false;
    }

    // Central ownership: one active hook per target, one owning module.
    const existing = records.find((record) => record.target === target);
    if (existing) {
      diagnostics.counter('hooks.conflicts');
      diagnostics.event(
        `Hook conflict: '${target}' is already owned by '${existing.moduleId ?? 'unknown'}'; '${moduleId ?? 'unknown'}' was rejected.`,
      );
      return false;
    }
    const policy = HOOK_POLICIES[target];
    if (policy && moduleId !== null && policy.module !== moduleId) {
      diagnostics.counter('hooks.conflicts');
      diagnostics.event(
        `Hook ownership mismatch: '${target}' belongs to '${policy.module}', not '${moduleId}'.`,
      );
      return false;
    }

    /** @type {HookRecord} */
    const record = {
      owner: 'BCO',
      target,
      priority,
      moduleId: moduleId ?? null,
      purpose: policy ? policy.purpose : 'Unregistered hook target (no central policy entry)',
      dependencies: policy ? [...policy.dependencies] : [],
      remover: null,
      state: 'active',
      failure: null,
    };

    /**
     * Error-isolating hook adapter. It mirrors the Mod SDK hook signature and
     * preserves `this`, arguments, `next`, and the return value. This is the
     * default for generic callers and tests, and is kept for hooks that may
     * throw or need central failure isolation.
     *
     * @this {unknown}
     * @param {unknown[]} args
     * @param {(args: unknown[]) => unknown} next
     */
    const isolatedHook = function bcoIsolatedHook(args, next) {
      if (record.state === 'disabled') return next(args);

      let nextCalled = false;
      let nextResult;
      let baseErrorThrown = false;
      let baseError;

      const trackedNext = (nextArgs) => {
        nextCalled = true;
        try {
          nextResult = next(nextArgs);
          return nextResult;
        } catch (error) {
          baseErrorThrown = true;
          baseError = error;
          throw error;
        }
      };

      try {
        return callback.call(this, args, trackedNext);
      } catch (error) {
        if (baseErrorThrown) throw baseError;
        record.state = 'disabled';
        record.failure = error && typeof error.message === 'string' ? error.message : String(error);
        diagnostics.counter('hooks.errors');
        diagnostics.error(`Hook '${target}' failed and was disabled for this session.`, error);
        if (nextCalled) return nextResult;
        return next(args);
      }
    };

    /**
     * Allocation-free light hook adapter for audited production callbacks.
     * No tracking closure, state flags or try/catch are added per call. The
     * callback owns its BCO error isolation and always delegates `next(args)`
     * once (or returns through an internally guarded fast path), so base and
     * external-chain exceptions pass through unchanged.
     *
     * @this {unknown}
     * @param {unknown[]} args
     * @param {(args: unknown[]) => unknown} next
     */
    const lightHook = function bcoLightHook(args, next) {
      if (record.state === 'disabled') return next(args);
      return callback.call(this, args, next);
    };

    const wrapped = lightHooks === true ? lightHook : isolatedHook;

    try {
      const remover = api.hookFunction(target, priority, wrapped);
      record.remover = typeof remover === 'function' ? remover : null;
      records.push(record);
      return true;
    } catch (error) {
      diagnostics.counter('hooks.failed');
      const detail = error && typeof error.message === 'string' ? error.message : String(error);
      diagnostics.warn(`Could not register hook '${target}': ${detail}`);
      return false;
    }
  }

  /**
   * Remove every hook owned by one module.
   *
   * @param {string | null} moduleId
   */
  function removeModule(moduleId) {
    if (moduleId === null || moduleId === undefined) return;
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (record.moduleId !== moduleId) continue;
      records.splice(i, 1);
      record.state = 'removed';
      callRemover(record);
    }
  }

  /** Remove every hook registered through this manager. */
  function removeAll() {
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      records.splice(i, 1);
      record.state = 'removed';
      callRemover(record);
    }
  }

  /**
   * Snapshot the central hook registry (metadata only, no functions/SDK
   * remover references) for diagnostics and tests.
   *
   * @returns {{ owner: string, module: string | null, target: string, priority: number, purpose: string, dependencies: string[], lifecycle: string, failure: string | null, cleanup: string }[]}
   */
  function describe() {
    return records.map((record) => ({
      owner: record.owner,
      module: record.moduleId,
      target: record.target,
      priority: record.priority,
      purpose: record.purpose,
      dependencies: [...record.dependencies],
      lifecycle: record.state,
      failure: record.failure,
      cleanup: record.remover ? 'sdk-remover' : 'none',
    }));
  }

  return {
    hook,
    removeModule,
    removeAll,
    describe,
    size: () => records.length,
  };
}
