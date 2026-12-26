/**
 * Chat DOM retention.
 *
 * Keeps `#TextAreaChatLog` bounded to the newest N rendered messages while
 * keeping older messages available for the game's DOM-based reply helpers and
 * for read-only search through a bounded list of lightweight records.
 *
 * Ordering boundary (verified against Bondage Club R135 / R136Alpha1):
 * - Pruning runs at the start of the hooked `ChatRoomAppendChat` call, before
 *   the new message is appended. Older messages were already fully processed
 *   by every display hook (CRABS post-processing, music prompt cards, etc.).
 * - The new message is never touched by BCO.
 * - Retired elements are read once into a plain record (strings only) and then
 *   detached. No detached DOM tree is kept in the archive.
 *
 * Collapsed room separators (R135 `ChatRoomSep`):
 * - A collapsed separator hides every following sibling until the next
 *   separator and `ChatRoomAppendChat` keeps counting new non-player messages
 *   in the separator header. Those messages belong to the collapsed section
 *   and stay in the DOM so uncollapsing shows the same messages (with their
 *   listeners intact) and the header counter stays correct. They are never
 *   retired while the separator is collapsed; unprotected messages retire
 *   normally. After uncollapsing, a later append trims back to the limit.
 *
 * Reply navigation:
 * - `ChatRoomMessageGetById` falls back to a freshly materialised lightweight
 *   element for an archived record. Reply name/content/type/set-reply helpers
 *   keep working, including whisper sender/target data.
 * - Clicking the reply indicator or a reply preview for an archived message
 *   restores at most one temporary message node at the top of the chat log and
 *   scrolls to it through the game's own scroll function. The temporary node is
 *   excluded from retention counts and removed on the next append, on chat log
 *   reset, on dispose, or after a single bounded timeout.
 */

import { BCO_LIMITS } from '../../shared/constants.js';
import { createMessageArchive } from './archive.js';

const CHAT_LOG_ID = 'TextAreaChatLog';
const MESSAGE_CLASS = 'ChatMessage';
const SEPARATOR_CLASS = 'chat-room-sep';
const SEPARATOR_COLLAPSE_CLASS = 'chat-room-sep-collapse';
const RESTORED_CLASS = 'bco-restored-message';
const RESTORED_ATTR = 'data-bco-restored';
const NAME_CLASS = 'ChatMessageName';
const CONTENT_CLASS = 'chat-room-message-content';
const REPLY_INDICATOR_ID = 'chat-room-reply-indicator-text';
const INPUT_ID = 'InputChat';
const DEFAULT_SEARCH_LIMIT = 20;

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isSeparator(el) {
  return !!el && !!el.classList && el.classList.contains(SEPARATOR_CLASS);
}

/**
 * Transient node created by reply navigation. It is never a normal chat
 * message for retention, archive or search.
 *
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isRestoredElement(el) {
  if (!el) return false;
  try {
    if (typeof el.getAttribute === 'function' && el.getAttribute(RESTORED_ATTR) === 'true') return true;
  } catch {
    // Fall through to the class check.
  }
  try {
    return !!(el.classList && el.classList.contains(RESTORED_CLASS));
  } catch {
    return false;
  }
}

/**
 * A rendered dialogue/system entry. Room separators and temporary restored
 * nodes are not counted as normal messages.
 *
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isMessageElement(el) {
  if (!el || !el.classList) return false;
  if (!el.classList.contains(MESSAGE_CLASS) || el.classList.contains(SEPARATOR_CLASS)) return false;
  return !isRestoredElement(el);
}

/**
 * @param {Element | null | undefined} el
 * @param {string} name
 * @returns {string | null}
 */
function getAttributeText(el, name) {
  try {
    if (!el || typeof el.getAttribute !== 'function') return null;
    const value = el.getAttribute(name);
    return value === null || value === undefined || value === '' ? null : String(value);
  } catch {
    return null;
  }
}

/**
 * @param {Element} el
 * @returns {string | null}
 */
function extractMsgId(el) {
  try {
    if (!el || typeof el.querySelector !== 'function') return null;
    const node = el.querySelector('[msgid]');
    const id = node && typeof node.getAttribute === 'function' ? node.getAttribute('msgid') : null;
    return id == null || id === '' ? null : String(id);
  } catch {
    return null;
  }
}

/**
 * Read the last matching descendant's textContent, as the game's reply helpers do.
 *
 * @param {Element} el
 * @param {string} selector
 * @returns {string | null}
 */
function readLastText(el, selector) {
  try {
    if (!el || typeof el.querySelectorAll !== 'function') return null;
    const nodes = el.querySelectorAll(selector);
    if (!nodes || nodes.length === 0) return null;
    const text = nodes[nodes.length - 1].textContent;
    return text == null ? null : String(text);
  } catch {
    return null;
  }
}

/**
 * Extract a plain record from a message element before it is detached. Nothing
 * on the element is changed.
 *
 * @param {Element} el
 * @returns {import('./archive.js').MessageRecord}
 */
export function extractRecord(el) {
  const className = typeof el.className === 'string' ? el.className : '';
  return {
    msgId: extractMsgId(el),
    className,
    sender: getAttributeText(el, 'data-sender'),
    target: getAttributeText(el, 'data-target'),
    time: getAttributeText(el, 'data-time'),
    name: readLastText(el, `.${NAME_CLASS}`),
    content: readLastText(el, `.${CONTENT_CLASS}`),
  };
}

/**
 * Build a small detached element from a record. Used for archived reply
 * lookups and for the single temporary restored message.
 *
 * @param {Document} doc
 * @param {Partial<import('./archive.js').MessageRecord> | null | undefined} record
 * @param {boolean} [restore]
 * @returns {Element}
 */
export function materialiseRecord(doc, record, restore = false) {
  const source = record || {};
  const div = doc.createElement('div');

  const tokens = String(source.className || '')
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.includes(MESSAGE_CLASS)) tokens.unshift(MESSAGE_CLASS);
  if (restore && !tokens.includes(RESTORED_CLASS)) tokens.push(RESTORED_CLASS);
  div.className = tokens.join(' ');

  if (source.sender !== null && source.sender !== undefined) {
    div.setAttribute('data-sender', String(source.sender));
  }
  if (source.target !== null && source.target !== undefined) {
    div.setAttribute('data-target', String(source.target));
  }
  if (source.time !== null && source.time !== undefined) {
    div.setAttribute('data-time', String(source.time));
  }
  if (restore) {
    div.setAttribute(RESTORED_ATTR, 'true');
    if (source.time !== null && source.time !== undefined && source.time !== '') {
      const meta = doc.createElement('div');
      meta.className = 'chat-room-metadata';
      const timeEl = doc.createElement('time');
      timeEl.className = 'chat-room-time';
      timeEl.setAttribute('datetime', String(source.time));
      timeEl.textContent = String(source.time);
      meta.appendChild(timeEl);
      if (source.sender !== null && source.sender !== undefined) {
        const senderEl = doc.createElement('span');
        senderEl.className = 'chat-room-sender';
        senderEl.textContent = String(source.sender);
        meta.appendChild(senderEl);
      }
      div.appendChild(meta);
    }
  }

  const nameEl = doc.createElement('button');
  nameEl.className = NAME_CLASS;
  nameEl.setAttribute('tabindex', '-1');
  nameEl.textContent = source.name === null || source.name === undefined ? '' : String(source.name);
  div.appendChild(nameEl);
  div.appendChild(doc.createTextNode(': '));

  const contentEl = doc.createElement('span');
  contentEl.className = CONTENT_CLASS;
  if (source.msgId !== null && source.msgId !== undefined && source.msgId !== '') {
    contentEl.setAttribute('msgid', String(source.msgId));
  }
  contentEl.textContent = source.content === null || source.content === undefined ? '' : String(source.content);
  div.appendChild(contentEl);

  return div;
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
 * Separators and temporary restored nodes are not counted.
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
 * Escape a message id for use inside a double-quoted attribute selector.
 *
 * @param {string} id
 * @returns {string}
 */
function escapeAttributeSelectorValue(id) {
  return String(id).replace(/["\\]/g, '\\$&');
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
 *   restoreVisibleMs?: number,
 * }} options
 */
export function createChatRetention({
  win,
  diagnostics = {},
  activeLimit = BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
  archiveLimit = BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
  restoreVisibleMs = BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS,
}) {
  const limit =
    Number.isFinite(activeLimit) && activeLimit >= 1
      ? Math.floor(activeLimit)
      : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
  const restoreMs =
    Number.isFinite(restoreVisibleMs) && restoreVisibleMs > 0
      ? Math.floor(restoreVisibleMs)
      : BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS;
  const archive = createMessageArchive({ limit: archiveLimit });

  /** @type {Element | null} */
  let owner = null;
  /** @type {WeakSet<Element>} */
  const archivedNodes = new WeakSet();
  /** @type {Element | null} */
  let restoredNode = null;
  /** @type {ReturnType<typeof setTimeout> | number | null} */
  let restoreTimer = null;
  let listenerAttached = false;
  let disposed = false;
  let pruningDisabled = false;
  /**
   * Steady-state shortcut for a log that holds one collapsed separator followed
   * only by its protected messages. While it is valid there is nothing to
   * retire, so the per-append child scan can be skipped. Any other append, a
   * change in child count, a replaced/uncollapsed separator or a log reset
   * invalidates it and falls back to the full scan.
   * @type {{ separator: Element, childCount: number } | null}
   */
  let protectedFastPath = null;
  let reported = false;
  let appended = 0;
  let retired = 0;
  let separatorsRetired = 0;
  let restored = 0;
  let searchCalls = 0;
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

  function getActiveSeparator() {
    try {
      const sep = win && win.ChatRoomSep;
      return sep && sep.ActiveElem ? sep.ActiveElem : null;
    } catch {
      return null;
    }
  }

  /**
   * Is this room separator currently collapsed? The DOM control is
   * authoritative; the game helper is a fallback when the control is absent.
   *
   * @param {Element | null | undefined} sep
   * @returns {boolean}
   */
  function isSeparatorCollapsed(sep) {
    if (!sep) return false;
    try {
      const button = typeof sep.querySelector === 'function'
        ? sep.querySelector(`.${SEPARATOR_COLLAPSE_CLASS}`)
        : null;
      if (button && typeof button.getAttribute === 'function') {
        const expanded = button.getAttribute('aria-expanded');
        if (expanded === 'false') return true;
        if (expanded === 'true') return false;
      }
    } catch {
      // Fall through to the game helper.
    }
    try {
      const sepApi = win && win.ChatRoomSep;
      if (sepApi && typeof sepApi.IsCollapsed === 'function') return !!sepApi.IsCollapsed(sep);
    } catch {
      // Treat unknown as not collapsed.
    }
    return false;
  }

  function clearRestoreTimer() {
    if (restoreTimer === null) return;
    const id = restoreTimer;
    restoreTimer = null;
    try {
      if (win && typeof win.clearTimeout === 'function') win.clearTimeout(id);
    } catch {
      // Best effort cleanup.
    }
  }

  function removeRestoredNode() {
    clearRestoreTimer();
    if (!restoredNode) return;
    const node = restoredNode;
    restoredNode = null;
    try {
      if (node.parentNode) node.parentNode.removeChild(node);
    } catch {
      // The node may already be detached.
    }
  }

  function scheduleRestoreTimer() {
    clearRestoreTimer();
    if (!win || typeof win.setTimeout !== 'function') return;
    try {
      restoreTimer = win.setTimeout(() => {
        restoreTimer = null;
        removeRestoredNode();
      }, restoreMs);
    } catch {
      restoreTimer = null;
    }
  }

  function resetArchive() {
    archive.clear();
    owner = null;
    protectedFastPath = null;
    lastNotedEvicted = archive.evicted;
    removeRestoredNode();
    note('chat.archiveSize', 0);
  }

  /** @param {Element} chatLog */
  function ensureOwner(chatLog) {
    if (owner !== chatLog) {
      archive.clear();
      protectedFastPath = null;
      removeRestoredNode();
      owner = chatLog;
      lastNotedEvicted = archive.evicted;
      note('chat.archiveSize', 0);
    }
  }

  /**
   * Find a rendered message element in the active chat log by message id
   * (same lookup the game's reply indicator uses).
   *
   * @param {Element} chatLog
   * @param {string} id
   * @returns {Element | null}
   */
  function findRenderedMessageElement(chatLog, id) {
    try {
      const found = chatLog.querySelector(`[msgid="${escapeAttributeSelectorValue(id)}"]`);
      return found ? found.parentElement : null;
    } catch {
      return null;
    }
  }

  /**
   * Insert one temporary restored message node for an archived record. Any
   * previous restored node and timer are released first, so there is never
   * more than one restored node in the chat log.
   *
   * @param {import('./archive.js').MessageRecord} record
   * @returns {Element | null}
   */
  function restoreRecord(record) {
    if (disposed || !record) return null;
    const chatLog = getChatLog();
    const doc = getDocument();
    if (!chatLog || !doc || chatLog.isConnected === false) return null;
    if (owner !== chatLog) return null;

    removeRestoredNode();
    const node = materialiseRecord(doc, record, true);
    archivedNodes.add(node);
    const first = chatLog.firstElementChild;
    if (first) chatLog.insertBefore(node, first);
    else chatLog.appendChild(node);
    restoredNode = node;
    restored += 1;
    counter('chat.restored');
    scheduleRestoreTimer();
    return node;
  }

  /** @param {Element | null} node */
  function scrollToRestored(node) {
    if (!node) return;
    try {
      if (win && typeof win.ChatRoomScrollToReplyID === 'function') {
        win.ChatRoomScrollToReplyID(node);
        return;
      }
    } catch {
      // Fall back to a direct scroll below.
    }
    try {
      if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ behavior: 'instant' });
    } catch {
      // Layout-less environment: nothing else to do.
    }
  }

  /**
   * Resolve the retained record for a detached reply target.
   *
   * @param {unknown} target
   * @returns {import('./archive.js').MessageRecord | null}
   */
  function recordForDetachedTarget(target) {
    if (!target || typeof target !== 'object') return null;
    try {
      if (target.isConnected === true) return null;
      if (typeof target.querySelector !== 'function') return null;
      const id = extractMsgId(/** @type {Element} */ (target));
      if (!id) return null;
      return archive.get(id);
    } catch {
      return null;
    }
  }

  function getReplyId() {
    try {
      if (win && typeof win.ChatRoomMessageGetReplyId === 'function') {
        const id = win.ChatRoomMessageGetReplyId();
        return id === null || id === undefined || String(id) === '' ? null : String(id);
      }
    } catch {
      // Fall back to the reply-id attribute on the input.
    }
    try {
      const doc = getDocument();
      const input = doc && typeof doc.getElementById === 'function' ? doc.getElementById(INPUT_ID) : null;
      const id = input && typeof input.getAttribute === 'function' ? input.getAttribute('reply-id') : null;
      return id === null || id === undefined || id === '' ? null : String(id);
    } catch {
      return null;
    }
  }

  /**
   * Passive capture listener for the reply indicator. If the indicator points
   * at an archived record, the record is restored before the game's own button
   * handler runs its direct DOM query. The event is never stopped or cancelled.
   *
   * @param {Event} event
   */
  function onDocumentClick(event) {
    if (disposed) return;
    try {
      let target = event ? /** @type {any} */ (event.target) : null;
      if (target && target.nodeType !== 1) target = target.parentElement || null;
      if (!target || typeof target.closest !== 'function') return;
      const indicator = target.closest(`#${REPLY_INDICATOR_ID}`);
      if (!indicator) return;

      const id = getReplyId();
      if (!id) return;
      const chatLog = getChatLog();
      if (!chatLog || chatLog.isConnected === false || owner !== chatLog) return;
      // Active targets are handled by the game's own click handler.
      if (findRenderedMessageElement(chatLog, id)) return;

      const record = archive.get(id);
      if (!record) return;
      const node = restoreRecord(record);
      if (node) scrollToRestored(node);
    } catch (error) {
      reportError('Chat retention reply navigation failed.', error);
    }
  }

  function attachListener() {
    if (disposed || listenerAttached) return;
    const doc = getDocument();
    if (!doc || typeof doc.addEventListener !== 'function') return;
    try {
      doc.addEventListener('click', onDocumentClick, true);
      listenerAttached = true;
    } catch {
      listenerAttached = false;
    }
  }

  function detachListener() {
    if (!listenerAttached) return;
    listenerAttached = false;
    try {
      const doc = getDocument();
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('click', onDocumentClick, true);
      }
    } catch {
      // Best effort cleanup.
    }
  }

  /**
   * Move retired messages (and empty non-active separators) out of the active
   * chat log into the bounded record archive, preserving scroll position.
   * Messages in collapsed separator sections stay in the DOM untouched.
   *
   * @param {Element} chatLog
   */
  function pruneBeforeAppend(chatLog) {
    // Keep the archive bound to the current chat log even in degraded mode.
    ensureOwner(chatLog);
    // A temporary restored message never survives an append.
    removeRestoredNode();
    if (pruningDisabled) {
      protectedFastPath = null;
      return;
    }

    // Steady state: one collapsed separator followed only by its protected
    // messages. There is nothing retirable, so skip the child scan as long as
    // the DOM still matches the cached shape exactly.
    if (protectedFastPath) {
      const sep = protectedFastPath.separator;
      const stillValid =
        sep &&
        chatLog.firstElementChild === sep &&
        sep.parentNode === chatLog &&
        sep.isConnected !== false &&
        chatLog.children.length === protectedFastPath.childCount &&
        isSeparatorCollapsed(sep);
      if (stillValid) return;
      protectedFastPath = null;
    }

    // Count messages, retirable (unprotected) messages and separators in one
    // pass. No array is allocated while the active window is still filling, and
    // a collapsed section with nothing retirable returns after this one pass.
    const children = chatLog.children;
    let messageCount = 0;
    let retirableCount = 0;
    let separatorCount = 0;
    let collapsed = false;
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (isSeparator(el)) {
        separatorCount += 1;
        collapsed = isSeparatorCollapsed(el);
        continue;
      }
      if (!isMessageElement(el)) continue;
      messageCount += 1;
      if (!collapsed) retirableCount += 1;
    }

    // The active-room bound applies only to unprotected messages. Messages in
    // a collapsed section stay in the DOM on top of this window so uncollapse
    // restores the game's own messages and listeners. After the upcoming append
    // the unprotected count must be at most `limit`.
    const excess = retirableCount + 1 - limit;
    if (excess <= 0) {
      // Nothing retirable needs to be removed. If the whole log is one
      // collapsed separator followed only by its protected messages, cache
      // that shape so later appends skip the scan while it stays unchanged.
      const first = chatLog.firstElementChild;
      if (
        retirableCount === 0 &&
        separatorCount === 1 &&
        isSeparator(first) &&
        first === children[0] &&
        isSeparatorCollapsed(/** @type {Element} */ (first))
      ) {
        protectedFastPath = { separator: /** @type {Element} */ (first), childCount: children.length };
      }
      return;
    }

    // Collect the oldest unprotected messages. Messages under a collapsed
    // separator belong to that collapsed section and must stay so uncollapsing
    // restores the game's own messages and keeps the header counter correct.
    /** @type {Element[]} */
    const retiring = [];
    let inCollapsedSection = false;
    for (let i = 0; i < children.length && retiring.length < excess; i += 1) {
      const el = children[i];
      if (isSeparator(el)) {
        inCollapsedSection = isSeparatorCollapsed(el);
        continue;
      }
      if (!isMessageElement(el)) continue;
      if (inCollapsedSection) continue;
      retiring.push(el);
    }
    if (retiring.length === 0) return;

    const activeSeparator = getActiveSeparator();

    // Plan orphaned separator removal before touching the DOM so heights can
    // be measured in one pass. A separator is retired only when it directly
    // precedes a retiring message, no message remains under it, it is not the
    // active separator and it is not collapsed (a collapsed section keeps its
    // boundary and its protected messages).
    const planned = new Set(retiring);
    /** @type {Element[]} */
    const plannedSeparators = [];
    for (const el of retiring) {
      let prev = el.previousElementSibling;
      while (prev && planned.has(prev)) prev = prev.previousElementSibling;
      let next = el.nextElementSibling;
      while (next && planned.has(next)) next = next.nextElementSibling;
      if (
        isSeparator(prev) &&
        prev !== activeSeparator &&
        !isSeparatorCollapsed(prev) &&
        (!next || isSeparator(next))
      ) {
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

    // Read each element into a plain record and detach it. Records only hold
    // strings, so the DOM tree can be garbage collected.
    for (const el of retiring) {
      if (el.parentNode !== chatLog) continue;
      archive.put(extractRecord(el));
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
    if (protectedFastPath) {
      // The base append just added one element. Only a normal message keeps
      // the protected shape (the separator is still collapsed and first); any
      // separator or other node invalidates the shortcut.
      const appendedEl = args && args.length ? args[0] : null;
      if (isMessageElement(appendedEl)) {
        protectedFastPath.childCount += 1;
      } else {
        protectedFastPath = null;
      }
    }
    return result;
  }

  /**
   * Hook for ChatRoomMessageGetById (priority 0): base DOM lookup first, then
   * a lightweight materialised element built from the bounded record archive.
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
      const record = archive.get(String(id));
      if (!record) return result;
      const doc = getDocument();
      if (!doc) return result;
      const node = materialiseRecord(doc, record, false);
      archivedNodes.add(node);
      return node;
    } catch (error) {
      reportError('Chat retention reply lookup failed.', error);
      return result;
    }
  }

  /**
   * Hook for ChatRoomScrollToReplyID (priority 0): for a detached archived
   * reply target, restore one temporary message node and let the base scroll
   * to the connected node. Everything else is delegated unchanged.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function onScrollToReply(args, next) {
    let restoredTarget = null;
    try {
      const target = args && args.length ? args[0] : null;
      if (target && typeof target === 'object' && /** @type {any} */ (target).isConnected !== true) {
        const chatLog = getChatLog();
        if (chatLog && chatLog.isConnected !== false && owner === chatLog) {
          const record = recordForDetachedTarget(target);
          if (record) restoredTarget = restoreRecord(record);
        }
      }
    } catch (error) {
      reportError('Chat retention reply navigation failed.', error);
      restoredTarget = null;
    }
    if (restoredTarget) return next([restoredTarget]);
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

  /**
   * Read-only bounded search over active rendered messages and archived
   * records. This is the supported alternative to browser find, which still
   * only sees the active chat DOM.
   *
   * @param {unknown} query
   * @param {{ limit?: number }} [options]
   * @returns {{ msgId: string | null, name: string | null, content: string | null, time: string | null, archived: boolean }[]}
   */
  function searchChat(query, options = {}) {
    /** @type {{ msgId: string | null, name: string | null, content: string | null, time: string | null, archived: boolean }[]} */
    const results = [];
    try {
      if (disposed || typeof query !== 'string') return results;
      const needle = query.trim().toLowerCase();
      if (!needle) return results;

      let requested = DEFAULT_SEARCH_LIMIT;
      if (options && typeof options === 'object' && options.limit !== undefined) {
        requested = Number(options.limit);
      }
      if (!Number.isFinite(requested)) requested = DEFAULT_SEARCH_LIMIT;
      requested = Math.floor(requested);
      const maxLimit = BCO_LIMITS.CHAT_SEARCH_RESULTS;
      const limit = Math.min(Math.max(requested, 1), maxLimit);

      searchCalls += 1;
      counter('chat.searchCalls');

      const matches = (name, content) => {
        if (typeof name === 'string' && name.toLowerCase().includes(needle)) return true;
        if (typeof content === 'string' && content.toLowerCase().includes(needle)) return true;
        return false;
      };

      const chatLog = getChatLog();
      if (chatLog && chatLog.children) {
        for (let i = chatLog.children.length - 1; i >= 0 && results.length < limit; i -= 1) {
          const el = chatLog.children[i];
          if (!isMessageElement(el)) continue; // excludes separators and restored nodes
          const record = extractRecord(el);
          if (matches(record.name, record.content)) {
            results.push({
              msgId: record.msgId,
              name: record.name,
              content: record.content,
              time: record.time,
              archived: false,
            });
          }
        }
      }

      if (results.length < limit) {
        archive.scanNewest((record) => {
          if (matches(record.name, record.content)) {
            results.push({
              msgId: record.msgId,
              name: record.name,
              content: record.content,
              time: record.time,
              archived: true,
            });
          }
          return results.length < limit;
        });
      }
      return results;
    } catch (error) {
      reportError('Chat history search failed.', error);
      return results;
    }
  }

  function start() {
    attachListener();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detachListener();
    removeRestoredNode();
    resetArchive();
  }

  return {
    archive,
    start,
    dispose,
    onAppend,
    onGetById,
    onScrollToReply,
    onClearAllElements,
    resetArchive,
    searchChat,
    isArchivedNode: (el) => !!el && archivedNodes.has(el),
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
          restored,
          restoredVisible: restoredNode !== null,
          searchCalls,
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
          restored,
          restoredVisible: restoredNode !== null,
          searchCalls,
          pruningDisabled,
        };
      }
    },
  };
}

/**
 * Create the BCO chat retention module.
 *
 * @param {{ activeLimit?: number, archiveLimit?: number, restoreVisibleMs?: number }} [options]
 */
export function createChatRetentionModule(options = {}) {
  /** @type {ReturnType<typeof createChatRetention> | null} */
  let controller = null;

  return {
    id: 'chat-retention',
    publicApi: {
      searchChat(query, searchOptions) {
        return controller ? controller.searchChat(query, searchOptions) : [];
      },
    },
    init(ctx) {
      try {
        if (controller) controller.dispose();
        controller = createChatRetention({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          activeLimit: options.activeLimit ?? BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
          archiveLimit: options.archiveLimit ?? BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
          restoreVisibleMs: options.restoreVisibleMs ?? BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS,
        });
        controller.start();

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
            if (controller) controller.dispose();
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
    dispose() {
      if (controller) controller.dispose();
    },
    getStats() {
      return controller ? controller.getStats() : null;
    },
  };
}
