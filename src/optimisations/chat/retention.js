/**
 * Chat DOM retention.
 *
 * Keeps `#TextAreaChatLog` bounded to the newest N rendered messages while
 * keeping older messages available for the game's DOM-based reply helpers
 * through a bounded detached archive.
 *
 * Ordering boundary (verified against Bondage Club R135 / R136Alpha1):
 * - Pruning runs at the start of the hooked `ChatRoomAppendChat` call, before
 *   the new message is appended. Older messages were already fully processed
 *   by every display hook (CRABS post-processing, music prompt cards, etc.).
 * - The new message is never touched by BCO.
 * - `ChatRoomMessageGetById` is augmented so reply name/content/type lookups
 *   still work for archived messages. Reply previews of archived messages
 *   therefore render normally; scrolling to an archived target is skipped
 *   instead of applying the game's separator-height scroll offset to a
 *   detached node.
 */

import { BCO_LIMITS } from '../../shared/constants.js';
import { createMessageArchive } from './archive.js';

const CHAT_LOG_ID = 'TextAreaChatLog';
const MESSAGE_CLASS = 'ChatMessage';
const SEPARATOR_CLASS = 'chat-room-sep';

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isSeparator(el) {
  return !!el && !!el.classList && el.classList.contains(SEPARATOR_CLASS);
}

/**
 * A rendered dialogue/system entry. Room separators are structural markers
 * and are not counted as messages.
 *
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isMessageElement(el) {
  return (
    !!el &&
    !!el.classList &&
    el.classList.contains(MESSAGE_CLASS) &&
    !el.classList.contains(SEPARATOR_CLASS)
  );
}

/**
 * @param {Element} el
 * @returns {string | null}
 */
function extractMsgId(el) {
  try {
    const node = typeof el.querySelector === 'function' ? el.querySelector('[msgid]') : null;
    const id = node && typeof node.getAttribute === 'function' ? node.getAttribute('msgid') : null;
    return id == null || id === '' ? null : id;
  } catch {
    return null;
  }
}

/**
 * Height of an element in CSS pixels, or 0 when unavailable (for example in
 * layout-less test environments).
 *
 * @param {Element} el
 * @returns {number}
 */
function measureHeight(el) {
  try {
    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect && typeof rect.height === 'number' && rect.height > 0) return rect.height;
    }
    const height = el.offsetHeight;
    return typeof height === 'number' && height > 0 ? height : 0;
  } catch {
    return 0;
  }
}

/**
 * Count direct-child dialogue/system messages in a chat log element.
 *
 * @param {Element | null | undefined} chatLog
 * @returns {number}
 */
export function countRenderedMessages(chatLog) {
  if (!chatLog) return 0;
  let count = 0;
  const children = chatLog.children;
  for (let i = 0; i < children.length; i += 1) {
    if (isMessageElement(children[i])) count += 1;
  }
  return count;
}

/**
 * Create the chat retention controller.
 *
 * @param {{
 *   win: Window,
 *   diagnostics?: {
 *     error?: (message: string, error?: unknown) => void,
 *     counter?: (name: string, delta?: number) => void,
 *     note?: (name: string, value: unknown) => void,
 *   },
 *   activeLimit?: number,
 *   archiveLimit?: number,
 * }} options
 */
export function createChatRetention({
  win,
  diagnostics = {},
  activeLimit = BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
  archiveLimit = BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
}) {
  const limit =
    Number.isFinite(activeLimit) && activeLimit >= 1
      ? Math.floor(activeLimit)
      : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
  const archive = createMessageArchive({ limit: archiveLimit });

  /** @type {Element | null} */
  let owner = null;
  let pruningDisabled = false;
  let reported = false;
  let appended = 0;
  let retired = 0;
  let separatorsRetired = 0;
  let lastNotedEvicted = 0;

  function counter(name, delta = 1) {
    try {
      if (typeof diagnostics.counter === 'function') diagnostics.counter(name, delta);
    } catch {
      /* diagnostics must never break chat */
    }
  }

  function note(name, value) {
    try {
      if (typeof diagnostics.note === 'function') diagnostics.note(name, value);
    } catch {
      /* diagnostics must never break chat */
    }
  }

  function reportError(message, error) {
    if (reported) return;
    reported = true;
    try {
      if (typeof diagnostics.error === 'function') diagnostics.error(message, error);
    } catch {
      /* diagnostics must never break chat */
    }
  }

  /** @returns {Document | null} */
  function getDocument() {
    try {
      return win && win.document ? win.document : null;
    } catch {
      return null;
    }
  }

  /** @returns {Element | null} */
  function getChatLog() {
    const doc = getDocument();
    if (!doc || typeof doc.getElementById !== 'function') return null;
    return doc.getElementById(CHAT_LOG_ID);
  }

  function resetArchive() {
    archive.clear();
    owner = null;
    lastNotedEvicted = archive.evicted;
    note('chat.archiveSize', 0);
  }

  /** @param {Element} chatLog */
  function ensureOwner(chatLog) {
    if (owner !== chatLog) {
      archive.clear();
      owner = chatLog;
      lastNotedEvicted = archive.evicted;
      note('chat.archiveSize', 0);
    }
  }

  function getActiveSeparator() {
    try {
      const sep = win && win.ChatRoomSep;
      return sep && sep.ActiveElem ? sep.ActiveElem : null;
    } catch {
      return null;
    }
  }

  /**
   * Move retired messages (and empty non-active room separators) out of the
   * active chat log into the bounded archive, preserving scroll position.
   *
   * @param {Element} chatLog
   */
  function pruneBeforeAppend(chatLog) {
    // Keep the archive bound to the current chat log even in degraded mode.
    ensureOwner(chatLog);
    if (pruningDisabled) return;

    // Count first, then collect only the oldest entries that must retire.
    // No array is allocated while the active window is still filling.
    const children = chatLog.children;
    let messageCount = 0;
    for (let i = 0; i < children.length; i += 1) {
      if (isMessageElement(children[i])) messageCount += 1;
    }

    // After the upcoming append the log must hold at most `limit` messages.
    const excess = messageCount + 1 - limit;
    if (excess <= 0) return;

    /** @type {Element[]} */
    const retiring = [];
    for (let i = 0; i < children.length && retiring.length < excess; i += 1) {
      if (isMessageElement(children[i])) retiring.push(children[i]);
    }
    const activeSeparator = getActiveSeparator();

    // Plan orphaned separator removal before touching the DOM so heights can
    // be measured in one pass. A separator is retired only when it directly
    // precedes a retiring message, no message remains under it, and it is
    // not the active separator.
    const planned = new Set(retiring);
    /** @type {Element[]} */
    const plannedSeparators = [];
    for (const el of retiring) {
      let prev = el.previousElementSibling;
      while (prev && planned.has(prev)) prev = prev.previousElementSibling;
      let next = el.nextElementSibling;
      while (next && planned.has(next)) next = next.nextElementSibling;
      if (isSeparator(prev) && prev !== activeSeparator && (!next || isSeparator(next))) {
        planned.add(prev);
        plannedSeparators.push(prev);
      }
    }

    const previousScrollTop = chatLog.scrollTop;
    const wasAtEnd =
      chatLog.scrollHeight - previousScrollTop - chatLog.clientHeight <= 1;

    // Layout reads are only needed when the user is scrolled up: removing
    // entries above the viewport must be compensated to keep the visible
    // content in place. At the bottom the game autoscrolls to the new message.
    let removedHeight = 0;
    if (!wasAtEnd) {
      for (const el of retiring) removedHeight += measureHeight(el);
      for (const sep of plannedSeparators) removedHeight += measureHeight(sep);
    }

    // Retire messages into the archive first, then detach them.
    for (const el of retiring) {
      if (el.parentNode !== chatLog) continue;
      archive.put(el, extractMsgId(el));
      el.remove();
      retired += 1;
      counter('chat.retired');
    }
    for (const sep of plannedSeparators) {
      if (sep.parentNode !== chatLog) continue;
      sep.remove();
      separatorsRetired += 1;
      counter('chat.separatorsRetired');
    }

    if (!wasAtEnd && removedHeight > 0) {
      chatLog.scrollTop = Math.max(0, previousScrollTop - removedHeight);
    }

    const evictedDelta = archive.evicted - lastNotedEvicted;
    if (evictedDelta > 0) {
      lastNotedEvicted = archive.evicted;
      counter('chat.archiveEvicted', evictedDelta);
    }
    note('chat.archiveSize', archive.size);
  }

  function handlePruneFailure(error) {
    pruningDisabled = true;
    reportError(
      'Chat retention pruning failed; pruning is disabled for this session.',
      error,
    );
  }

  /**
   * Hook for ChatRoomAppendChat (priority -10000): prune before the base game
   * appends the new message, then let the base append run untouched.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function onAppend(args, next) {
    let chatLog = null;
    try {
      chatLog = getChatLog();
    } catch {
      chatLog = null;
    }
    if (chatLog) {
      try {
        pruneBeforeAppend(chatLog);
      } catch (error) {
        handlePruneFailure(error);
      }
    }
    const result = next(args);
    appended += 1;
    counter('chat.appended');
    return result;
  }

  /**
   * Hook for ChatRoomMessageGetById (priority 0): base DOM lookup first, then
   * the bounded archive.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => Element | null} next
   * @returns {Element | null}
   */
  function onGetById(args, next) {
    const result = next(args);
    if (result) return result;
    try {
      const id = args[0];
      if (id == null || id === '') return result;
      const chatLog = getChatLog();
      if (!chatLog || chatLog.isConnected === false) {
        if (owner) resetArchive();
        return result;
      }
      if (owner !== chatLog) {
        // The archive belongs to a previous chat log element, never reuse it.
        resetArchive();
        return result;
      }
      const archived = archive.get(/** @type {string} */ (String(id)));
      return archived || result;
    } catch (error) {
      reportError('Chat retention reply lookup failed.', error);
      return result;
    }
  }

  /**
   * Hook for ChatRoomScrollToReplyID (priority 0): skip the base scroll for an
   * archived (detached) reply target; delegate everything else.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function onScrollToReply(args, next) {
    try {
      const target = /** @type {Element | null} */ (args[0] || null);
      if (target && archive.has(target) && target.isConnected !== true) {
        return undefined;
      }
    } catch {
      /* fall through to the base function */
    }
    return next(args);
  }

  /**
   * Hook for ChatRoomClearAllElements (priority 0): drop archived references
   * when the chat log is actually gone. When PreserveChat only hides the
   * wrapper, the archive stays valid.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function onClearAllElements(args, next) {
    const result = next(args);
    try {
      const chatLog = getChatLog();
      if (!chatLog || chatLog.isConnected === false) {
        resetArchive();
      }
    } catch (error) {
      reportError('Chat retention cleanup failed.', error);
    }
    return result;
  }

  return {
    archive,
    onAppend,
    onGetById,
    onScrollToReply,
    onClearAllElements,
    resetArchive,
    countActive: () => countRenderedMessages(getChatLog()),
    getStats() {
      try {
        return {
          activeRendered: countRenderedMessages(getChatLog()),
          activeLimit: limit,
          archiveSize: archive.size,
          archiveLimit: archive.limit,
          archiveEvicted: archive.evicted,
          appended,
          retired,
          separatorsRetired,
          pruningDisabled,
        };
      } catch {
        return {
          activeRendered: 0,
          activeLimit: limit,
          archiveSize: archive.size,
          archiveLimit: archive.limit,
          archiveEvicted: archive.evicted,
          appended,
          retired,
          separatorsRetired,
          pruningDisabled,
        };
      }
    },
  };
}

/**
 * Create the BCO chat retention module.
 *
 * @param {{ activeLimit?: number, archiveLimit?: number }} [options]
 */
export function createChatRetentionModule(options = {}) {
  /** @type {ReturnType<typeof createChatRetention> | null} */
  let controller = null;

  return {
    id: 'chat-retention',
    init(ctx) {
      try {
        controller = createChatRetention({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          activeLimit: options.activeLimit ?? BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
          archiveLimit: options.archiveLimit ?? BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
        });

        ctx.hook('ChatRoomAppendChat', -10000, (args, next) =>
          controller.onAppend(args, next),
        );
        ctx.hook('ChatRoomMessageGetById', 0, (args, next) =>
          controller.onGetById(args, next),
        );
        ctx.hook('ChatRoomScrollToReplyID', 0, (args, next) =>
          controller.onScrollToReply(args, next),
        );
        ctx.hook('ChatRoomClearAllElements', 0, (args, next) =>
          controller.onClearAllElements(args, next),
        );

        if (typeof ctx.onDispose === 'function') {
          ctx.onDispose(() => {
            if (controller) controller.resetArchive();
          });
        }
      } catch (error) {
        // init must never throw into the core registry
        try {
          if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Chat retention failed to initialise.', error);
          }
        } catch {
          /* ignore */
        }
      }
    },
    getStats() {
      return controller ? controller.getStats() : null;
    },
  };
}
