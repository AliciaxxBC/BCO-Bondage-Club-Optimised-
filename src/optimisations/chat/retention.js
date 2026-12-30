/**
 * Chat DOM retention.
 *
 * Keeps `#TextAreaChatLog` bounded to the newest N rendered messages while
 * keeping older messages available for the game's DOM-based reply helpers and
 * for read-only search through a bounded list of lightweight records.
 *
 * Ordering boundary (verified against Bondage Club R135 / R136Alpha1):
 * - Pruning runs after the base `ChatRoomAppendChat` call has appended,
 *   scrolled and restored focus. This avoids a forced chat reflow inside the
 *   base append and keeps the game's own layout reads identical to plain R135.
 * - Older messages were already fully processed by every display hook (CRABS
 *   post-processing, music prompt cards, etc.) before they retire. The new
 *   message is never touched by BCO.
 * - Retired elements are read once into a plain record (strings only) and then
 *   detached. No detached DOM tree is kept in the archive.
 *
 * v1.2 steady-state shortcuts (all verify cheap anchors and fall back to the
 * full child scan on any mismatch):
 * - Pure-log fast path: when every direct child is a normal unprotected
 *   message, the expected child count and first/last anchors are checked and
 *   the oldest excess children are removed directly. Any separator, wrapper,
 *   restored node, owner/clear reset or external DOM change falls back.
 * - Separator paths: the collapse control is cached per separator element, so
 *   checking collapsed state does not run a selector query on every append.
 * - Records use getElementsByClassName with selector fallbacks; the archive is
 *   a fixed-size ring buffer (O(1) append instead of shifting 300 entries).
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

const MESSAGE_TOKEN_RE = /(?:^|\s)ChatMessage(?:\s|$)/;
const SEPARATOR_TOKEN_RE = /(?:^|\s)chat-room-sep(?:\s|$)/;
const RESTORED_TOKEN_RE = /(?:^|\s)bco-restored-message(?:\s|$)/;

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function isSeparator(el) {
  if (!el) return false;
  const cn = el.className;
  // A non-empty className string is much cheaper than classList.contains in
  // DOM implementations. Empty classes, SVG className objects and corrupt
  // nodes keep the classList path (which also preserves error isolation).
  if (typeof cn === 'string' && cn.length > 0) return SEPARATOR_TOKEN_RE.test(cn);
  return !!(el.classList && el.classList.contains(SEPARATOR_CLASS));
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
    const cn = el.className;
    if (typeof cn === 'string' && cn.length > 0) {
      if (RESTORED_TOKEN_RE.test(cn)) return true;
    } else if (el.classList && el.classList.contains(RESTORED_CLASS)) {
      return true;
    }
    return typeof el.getAttribute === 'function' && el.getAttribute(RESTORED_ATTR) === 'true';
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
  if (!el) return false;
  const cn = el.className;
  if (typeof cn === 'string' && cn.length > 0) {
    if (!MESSAGE_TOKEN_RE.test(cn) || SEPARATOR_TOKEN_RE.test(cn) || RESTORED_TOKEN_RE.test(cn)) {
      return false;
    }
    try {
      return !(typeof el.getAttribute === 'function' && el.getAttribute(RESTORED_ATTR) === 'true');
    } catch {
      return true;
    }
  }
  if (!el.classList) return false;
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
 * Normalise extracted text the same way `createMessageArchive.put` does:
 * missing or empty text becomes null, everything else is a string.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function toNullableText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text === '' ? null : text;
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
    return toNullableText(text);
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
  // R135 puts the msgid attribute on the last .chat-room-message-content
  // element. getElementsByClassName avoids parsing three CSS selectors per
  // retired message; selector lookups remain as fallbacks for unusual markup
  // (for example LocalMessage innerHTML or addon-modified messages).
  let contentNode = null;
  let nameNode = null;
  try {
    if (el && typeof el.getElementsByClassName === 'function') {
      const contents = el.getElementsByClassName(CONTENT_CLASS);
      if (contents && contents.length > 0) contentNode = contents[contents.length - 1];
      const names = el.getElementsByClassName(NAME_CLASS);
      if (names && names.length > 0) nameNode = names[names.length - 1];
    }
  } catch {
    contentNode = null;
    nameNode = null;
  }

  let msgId = null;
  if (contentNode && typeof contentNode.getAttribute === 'function') {
    try {
      const id = contentNode.getAttribute('msgid');
      if (id !== null && id !== undefined && id !== '') msgId = String(id);
    } catch {
      msgId = null;
    }
  }
  if (msgId === null) msgId = extractMsgId(el);

  let content = null;
  if (contentNode) {
    content = toNullableText(contentNode.textContent);
  } else {
    content = readLastText(el, `.${CONTENT_CLASS}`);
  }

  let name = null;
  if (nameNode) {
    name = toNullableText(nameNode.textContent);
  } else {
    name = readLastText(el, `.${NAME_CLASS}`);
  }

  return {
    msgId,
    className,
    sender: getAttributeText(el, 'data-sender'),
    target: getAttributeText(el, 'data-target'),
    time: getAttributeText(el, 'data-time'),
    name,
    content,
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
  pruneBatch = null,
}) {
  const limit =
    Number.isFinite(activeLimit) && activeLimit >= 1
      ? Math.floor(activeLimit)
      : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
  // Batch pruning only for the full production window; small custom windows
  // (tests, embedders) keep trimming every message as before.
  const defaultBatch =
    limit >= BCO_LIMITS.CHAT_ACTIVE_MESSAGES ? BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES : 1;
  const batch =
    Number.isFinite(pruneBatch) && pruneBatch >= 1
      ? Math.min(Math.floor(pruneBatch), Math.max(1, limit))
      : defaultBatch;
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
  let listenerTarget = null;
  let indicatorListenerPending = true;
  let disposed = false;
  let pruningDisabled = false;
  /**
   * Steady-state shortcut for a log that holds one collapsed separator followed
   * only by its protected messages. While it is valid there is nothing to
   * retire, so the per-append child scan can be skipped. Any other append, a
   * change in child count, a replaced/uncollapsed separator or a log reset
   * invalidates it and falls back to the full scan.
   * @type {{ separator: Element, button: Element | null, childCount: number } | null}
   */
  let protectedFastPath = null;
  /**
   * Steady-state shortcut for a log whose direct children are only normal,
   * unprotected messages (no separators, wrappers or restored nodes). The
   * cached count plus first/last anchors are checked on every append; any
   * mismatch falls back to the full child scan. Pure logs need no per-append
   * scan because every child is a message and excess messages sit at the front.
   * @type {{ count: number, first: Element | null, last: Element | null } | null}
   */
  let pureState = null;
  /**
   * Steady-state shortcut for the common room log shape: one expanded leading
   * separator followed only by normal unprotected messages. The cached count,
   * separator and last-message anchor are verified on every append; any
   * mismatch or collapse falls back to the full child scan. This avoids an
   * O(n) child scan and Set allocation on every append in a normal room.
   * @type {{ separator: Element, button: Element, messageCount: number, last: Element | null } | null}
   */
  let leadingSeparatorState = null;
  /** Scratch list reused by the pure/leading steady-state retire paths. */
  const retireScratch = [];
  /** Cached collapse control per separator (the DOM control is authoritative). */
  const collapseButtons = new WeakMap();
  /** Shared empty list for retireElements when there are no orphan separators. */
  const NO_SEPARATORS = Object.freeze([]);
  let reported = false;
  let lastNotedArchiveSize = -1;
  let appended = 0;
  let retired = 0;
  let separatorsRetired = 0;
  let restored = 0;
  let searchCalls = 0;
  let lastNotedEvicted = 0;

  // Resolve and bind the diagnostics methods once at creation so ordinary
  // appends do not repeat property/type checks. Diagnostics are isolated.
  let counterFn = null;
  let noteFn = null;
  let errorFn = null;
  try {
    if (diagnostics && typeof diagnostics.counter === 'function') {
      counterFn = diagnostics.counter.bind(diagnostics);
    }
    if (diagnostics && typeof diagnostics.note === 'function') {
      noteFn = diagnostics.note.bind(diagnostics);
    }
    if (diagnostics && typeof diagnostics.error === 'function') {
      errorFn = diagnostics.error.bind(diagnostics);
    }
  } catch {
    // Diagnostics must never break chat.
  }

  function counter(name, delta = 1) {
    if (counterFn === null) return;
    try {
      counterFn(name, delta);
    } catch {
      /* diagnostics must never break chat */
    }
  }

  function note(name, value) {
    if (noteFn === null) return;
    try {
      noteFn(name, value);
    } catch {
      /* diagnostics must never break chat */
    }
  }

  /** Update the diagnostics archive-size note only when the size changes. */
  function syncArchiveSizeNote() {
    const size = archive.size;
    if (size === lastNotedArchiveSize) return;
    lastNotedArchiveSize = size;
    note('chat.archiveSize', size);
  }

  function reportError(message, error) {
    if (reported) return;
    reported = true;
    if (errorFn === null) return;
    try {
      errorFn(message, error);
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
    // The owner element stays valid while it is connected to the same document.
    if (owner) {
      try {
        if (owner.id === CHAT_LOG_ID && owner.ownerDocument === doc && owner.isConnected !== false) {
          return owner;
        }
      } catch {
        // Fall back to a fresh document lookup.
      }
    }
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
   * Return the collapse button of a separator, caching it per separator
   * element. If the cached control was detached while the separator is still
   * connected (for example an addon rebuilt the button), it is resolved again.
   *
   * @param {Element | null | undefined} sep
   * @returns {Element | null}
   */
  function readCollapseButton(sep) {
    if (!sep) return null;
    try {
      const cached = collapseButtons.get(sep);
      if (cached && typeof cached.getAttribute === 'function') {
        if (cached.isConnected !== false || sep.isConnected === false) return cached;
      }
    } catch {
      // Resolve below.
    }
    let found = null;
    try {
      if (typeof sep.querySelector === 'function') {
        found = sep.querySelector(`.${SEPARATOR_COLLAPSE_CLASS}`);
      }
    } catch {
      found = null;
    }
    if (found) {
      try {
        collapseButtons.set(sep, found);
      } catch {
        // WeakMap failures are non-fatal; use the button without caching.
      }
    }
    return found;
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
      const button = readCollapseButton(sep);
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
    // Removing the temporary first child changes the cached log shape.
    pureState = null;
    protectedFastPath = null;
    leadingSeparatorState = null;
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
    pureState = null;
    leadingSeparatorState = null;
    lastNotedEvicted = archive.evicted;
    removeRestoredNode();
    lastNotedArchiveSize = 0;
    note('chat.archiveSize', 0);
  }

  /** @param {Element} chatLog */
  function ensureOwner(chatLog) {
    if (owner !== chatLog) {
      archive.clear();
      protectedFastPath = null;
      pureState = null;
      leadingSeparatorState = null;
      removeRestoredNode();
      owner = chatLog;
      lastNotedEvicted = archive.evicted;
      lastNotedArchiveSize = 0;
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
    // Inserting the temporary first child breaks both cached log shapes.
    pureState = null;
    protectedFastPath = null;
    leadingSeparatorState = null;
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
      listenerTarget = doc;
      listenerAttached = true;
    } catch {
      listenerAttached = false;
      listenerTarget = null;
    }
  }

  /**
   * Move the reply-indicator listener onto the indicator element once the
   * chat UI exists. This keeps BCO out of every unrelated document click
   * (menus, inventory, action items, canvas clicks) while keeping the capture
   * order ahead of the game's own reply-button handler. Called at most once
   * per append while the indicator is still missing.
   */
  function bindIndicatorListener() {
    if (disposed || !listenerAttached || !indicatorListenerPending) return;
    try {
      const doc = getDocument();
      const indicator =
        doc && typeof doc.getElementById === 'function' ? doc.getElementById(REPLY_INDICATOR_ID) : null;
      if (!indicator || indicator === listenerTarget) {
        if (indicator && indicator === listenerTarget) indicatorListenerPending = false;
        return;
      }
      if (listenerTarget && typeof listenerTarget.removeEventListener === 'function') {
        listenerTarget.removeEventListener('click', onDocumentClick, true);
      }
      if (typeof indicator.addEventListener !== 'function') return;
      indicator.addEventListener('click', onDocumentClick, true);
      listenerTarget = indicator;
      indicatorListenerPending = false;
    } catch {
      // Keep the current listener target on any failure.
    }
  }

  function detachListener() {
    if (!listenerAttached) return;
    listenerAttached = false;
    const target = listenerTarget;
    listenerTarget = null;
    try {
      if (target && typeof target.removeEventListener === 'function') {
        target.removeEventListener('click', onDocumentClick, true);
      }
    } catch {
      // Best effort cleanup.
    }
  }

  /**
   * Read retired messages into plain records, detach them (and any planned
   * orphan separators) and preserve the scroll position when the user is
   * scrolled up. Records only hold strings, so the DOM tree can be garbage
   * collected.
   *
   * @param {Element} chatLog
   * @param {Element[]} retiring
   * @param {Element[]} plannedSeparators
   * @returns {number} Number of message elements actually retired.
   */
  function retireElements(chatLog, retiring, plannedSeparators) {
    const previousScrollTop = chatLog.scrollTop;
    const wasAtEnd = chatLog.scrollHeight - previousScrollTop - chatLog.clientHeight <= 1;

    // When the user is scrolled up, measure before any removal to compensate
    // the viewport for content removed above it. At the bottom no scroll write
    // is needed: the base append already pinned the log, and the browser
    // clamps scrollTop to the new maximum without forcing another layout.
    let removedHeight = 0;
    if (!wasAtEnd) {
      for (let i = 0; i < retiring.length; i += 1) removedHeight += measureHeight(retiring[i]);
      for (let i = 0; i < plannedSeparators.length; i += 1) {
        removedHeight += measureHeight(plannedSeparators[i]);
      }
    }

    let removedMessages = 0;
    for (let i = 0; i < retiring.length; i += 1) {
      const el = retiring[i];
      if (el.parentNode !== chatLog) continue;
      archive.putExtracted(extractRecord(el));
      el.remove();
      removedMessages += 1;
      retired += 1;
    }
    let removedSeparators = 0;
    for (let i = 0; i < plannedSeparators.length; i += 1) {
      const sep = plannedSeparators[i];
      if (sep.parentNode !== chatLog) continue;
      sep.remove();
      removedSeparators += 1;
      separatorsRetired += 1;
    }
    if (removedMessages > 0) counter('chat.retired', removedMessages);
    if (removedSeparators > 0) counter('chat.separatorsRetired', removedSeparators);

    if (!wasAtEnd && removedHeight > 0) {
      chatLog.scrollTop = Math.max(0, previousScrollTop - removedHeight);
    }

    const evictedDelta = archive.evicted - lastNotedEvicted;
    if (evictedDelta > 0) {
      lastNotedEvicted = archive.evicted;
      counter('chat.archiveEvicted', evictedDelta);
    }
    syncArchiveSizeNote();
    return removedMessages;
  }

  /**
   * Prune a pure log after the base append. Returns true when the cached
   * shape still matched and pruning ran; any mismatch falls back to the full
   * scan. The cached shape counts the log before the append. Validating the
   * new child first keeps the common path O(1) without touching layout.
   *
   * @param {Element} chatLog
   * @param {Element | null} appendedEl
   * @returns {boolean}
   */
  function prunePureAfterAppend(chatLog, appendedEl) {
    const state = pureState;
    let valid = false;
    try {
      valid =
        !!state &&
        appendedEl !== null &&
        appendedEl.parentNode === chatLog &&
        chatLog.lastElementChild === appendedEl &&
        chatLog.children.length === state.count + 1 &&
        isMessageElement(appendedEl) &&
        !(typeof appendedEl.hasAttribute === 'function' && appendedEl.hasAttribute('hidden')) &&
        (state.count === 0
          ? chatLog.firstElementChild === appendedEl
          : chatLog.firstElementChild === state.first &&
            state.first !== null &&
            state.first.parentNode === chatLog);
    } catch {
      valid = false;
    }
    if (!valid) {
      pureState = null;
      return false;
    }
    const excess = state.count + 1 - limit;
    if (excess >= batch) {
      retireScratch.length = 0;
      try {
        let el = chatLog.firstElementChild;
        while (el && retireScratch.length < excess) {
          const next = el.nextElementSibling;
          retireScratch.push(el);
          el = next;
        }
        if (retireScratch.length > 0) retireElements(chatLog, retireScratch, NO_SEPARATORS);
      } finally {
        retireScratch.length = 0;
      }
    }
    protectedFastPath = null;
    leadingSeparatorState = null;
    pureState = {
      count: chatLog.children.length,
      first: chatLog.firstElementChild,
      last: chatLog.lastElementChild,
    };
    return true;
  }

  /**
   * Prune the steady-state shape of one expanded leading separator followed
   * only by normal messages, after the base append. Returns true when the
   * cached shape still matched.
   *
   * @param {Element} chatLog
   * @param {Element | null} appendedEl
   * @returns {boolean}
   */
  function pruneLeadingAfterAppend(chatLog, appendedEl) {
    const state = leadingSeparatorState;
    const sep = state ? state.separator : null;
    let valid = false;
    try {
      valid =
        !!state &&
        !!sep &&
        sep.parentNode === chatLog &&
        chatLog.firstElementChild === sep &&
        sep.isConnected !== false &&
        appendedEl !== null &&
        appendedEl.parentNode === chatLog &&
        chatLog.lastElementChild === appendedEl &&
        chatLog.children.length === state.messageCount + 2 &&
        isMessageElement(appendedEl) &&
        !(typeof appendedEl.hasAttribute === 'function' && appendedEl.hasAttribute('hidden'));
    } catch {
      valid = false;
    }
    if (!valid) {
      leadingSeparatorState = null;
      return false;
    }
    try {
      const button = state.button;
      if (!button || button.isConnected === false || button.getAttribute('aria-expanded') !== 'true') {
        leadingSeparatorState = null;
        return false;
      }
    } catch {
      leadingSeparatorState = null;
      return false;
    }
    const excess = state.messageCount + 1 - limit;
    let retireSeparator = false;
    if (excess >= batch) {
      // Pre-append pruning retired a non-active leading separator when it
      // emptied that separator's old section before appending the new message.
      // In the post-append DOM the new message follows it, so include the
      // separator explicitly in that case. An active separator stays.
      retireSeparator = state.messageCount - excess <= 0 && sep !== getActiveSeparator();
      retireScratch.length = 0;
      try {
        let el = sep.nextElementSibling;
        while (el && retireScratch.length < excess) {
          const next = el.nextElementSibling;
          if (!isMessageElement(el)) {
            leadingSeparatorState = null;
            return false;
          }
          retireScratch.push(el);
          el = next;
        }
        if (retireScratch.length < excess) {
          leadingSeparatorState = null;
          return false;
        }
        retireElements(chatLog, retireScratch, retireSeparator ? [sep] : NO_SEPARATORS);
      } finally {
        retireScratch.length = 0;
      }
    }
    protectedFastPath = null;
    pureState = null;
    if (retireSeparator) {
      leadingSeparatorState = null;
      if (chatLog.firstElementChild) {
        pureState = {
          count: chatLog.children.length,
          first: chatLog.firstElementChild,
          last: chatLog.lastElementChild,
        };
      }
      return true;
    }
    leadingSeparatorState = {
      separator: sep,
      button: state.button,
      messageCount: chatLog.children.length - 1,
      last: chatLog.lastElementChild,
    };
    return true;
  }

  /**
   * Verify the cached collapsed-separator shape before the base append. When
   * it is valid, a later mismatch after the base append means the base itself
   * changed that state (for example uncollapsed the separator after a player
   * message); that append keeps its transient excess, as before.
   *
   * @param {Element} chatLog
   * @returns {boolean}
   */
  function protectedShapeMatches(chatLog) {
    const state = protectedFastPath;
    const sep = state ? state.separator : null;
    let valid = false;
    try {
      valid =
        !!state &&
        !!sep &&
        sep.parentNode === chatLog &&
        chatLog.firstElementChild === sep &&
        sep.isConnected !== false &&
        chatLog.children.length === state.childCount;
    } catch {
      valid = false;
    }
    if (!valid) return false;
    try {
      const button = state.button;
      if (button && button.isConnected !== false && typeof button.getAttribute === 'function') {
        return button.getAttribute('aria-expanded') === 'false';
      }
      return isSeparatorCollapsed(sep);
    } catch {
      return false;
    }
  }

  /**
   * Keep the collapsed-separator shortcut after a normal protected message
   * was appended. Returns true when the shape is unchanged.
   *
   * @param {Element} chatLog
   * @param {Element | null} appendedEl
   * @returns {boolean}
   */
  function keepProtectedAfterAppend(chatLog, appendedEl) {
    const state = protectedFastPath;
    const sep = state ? state.separator : null;
    let valid = false;
    try {
      valid =
        !!state &&
        !!sep &&
        sep.parentNode === chatLog &&
        chatLog.firstElementChild === sep &&
        sep.isConnected !== false &&
        appendedEl !== null &&
        appendedEl.parentNode === chatLog &&
        chatLog.lastElementChild === appendedEl &&
        chatLog.children.length === state.childCount + 1 &&
        isMessageElement(appendedEl);
    } catch {
      valid = false;
    }
    if (valid) {
      try {
        const button = state.button;
        if (button && button.isConnected !== false && typeof button.getAttribute === 'function') {
          valid = button.getAttribute('aria-expanded') === 'false';
        } else {
          valid = isSeparatorCollapsed(sep);
          state.button = readCollapseButton(sep);
        }
      } catch {
        valid = false;
      }
    }
    if (!valid) {
      protectedFastPath = null;
      return false;
    }
    state.childCount += 1;
    pureState = null;
    leadingSeparatorState = null;
    return true;
  }

  /**
   * Move retired messages (and empty non-active separators) out of the active
   * chat log into the bounded record archive after the base append. Messages
   * in collapsed separator sections stay in the DOM untouched.
   *
   * @param {Element} chatLog
   * @param {Element | null} appendedEl
   */
  function pruneAfterAppend(chatLog, appendedEl) {
    if (pruningDisabled) {
      protectedFastPath = null;
      pureState = null;
      leadingSeparatorState = null;
      return;
    }

    // Steady-state shortcuts. Each validates the shape including the message
    // the base append just added; any mismatch falls through to one full scan.
    if (pureState && prunePureAfterAppend(chatLog, appendedEl)) return;
    if (leadingSeparatorState && pruneLeadingAfterAppend(chatLog, appendedEl)) return;
    if (protectedFastPath && keepProtectedAfterAppend(chatLog, appendedEl)) return;

    // Count messages, retirable (unprotected) messages and separators in one
    // pass. No array is allocated while the active window is still filling, and
    // a collapsed section with nothing retirable returns after this one pass.
    const children = chatLog.children;
    const childCount = children.length;
    let messageCount = 0;
    let retirableCount = 0;
    let separatorCount = 0;
    let collapsed = false;
    for (let i = 0; i < childCount; i += 1) {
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
    const allMessages = separatorCount === 0 && messageCount === childCount;

    // The active-room bound applies only to unprotected messages. Messages in
    // a collapsed section stay in the DOM on top of this window so uncollapse
    // restores the game's own messages and listeners.
    const excess = retirableCount - limit;
    if (excess < batch) {
      protectedFastPath = null;
      pureState = null;
      leadingSeparatorState = null;
      if (allMessages) {
        pureState = {
          count: childCount,
          first: chatLog.firstElementChild,
          last: chatLog.lastElementChild,
        };
      } else {
        const first = chatLog.firstElementChild;
        if (
          retirableCount === 0 &&
          separatorCount === 1 &&
          isSeparator(first) &&
          isSeparatorCollapsed(/** @type {Element} */ (first))
        ) {
          protectedFastPath = {
            separator: /** @type {Element} */ (first),
            button: readCollapseButton(/** @type {Element} */ (first)),
            childCount,
          };
        } else if (
          messageCount > 0 &&
          separatorCount === 1 &&
          retirableCount === messageCount &&
          childCount === messageCount + 1 &&
          isSeparator(first)
        ) {
          const sep = /** @type {Element} */ (first);
          const button = readCollapseButton(sep);
          let expanded = false;
          try {
            expanded =
              !!button &&
              button.isConnected !== false &&
              typeof button.getAttribute === 'function' &&
              button.getAttribute('aria-expanded') === 'true';
          } catch {
            expanded = false;
          }
          if (expanded && button) {
            leadingSeparatorState = {
              separator: sep,
              button,
              messageCount,
              last: chatLog.lastElementChild,
            };
          }
        }
      }
      return;
    }

    // Remember whether the current log is the expanded-separator shape; after
    // retirement it can be cached so later appends stay O(1).
    const firstBeforePrune = chatLog.firstElementChild;
    const leadingShapeBeforePrune =
      !allMessages &&
      separatorCount === 1 &&
      retirableCount === messageCount &&
      childCount === messageCount + 1 &&
      !collapsed &&
      isSeparator(firstBeforePrune);

    // Collect the oldest unprotected messages. Messages under a collapsed
    // separator belong to that collapsed section and must stay so uncollapsing
    // restores the game's own messages and keeps the header counter correct.
    /** @type {Element[]} */
    const retiring = [];
    let inCollapsedSection = false;
    for (let i = 0; i < childCount && retiring.length < excess; i += 1) {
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

    const removedMessages = retireElements(chatLog, retiring, plannedSeparators);
    protectedFastPath = null;
    pureState = null;
    leadingSeparatorState = null;

    if (allMessages) {
      // No separators or wrappers existed; only messages were removed, so the
      // remaining children are still all normal messages.
      pureState = {
        count: Math.max(0, childCount - removedMessages),
        first: chatLog.firstElementChild,
        last: chatLog.lastElementChild,
      };
      return;
    }
    if (leadingShapeBeforePrune) {
      const first = chatLog.firstElementChild;
      const sep = first && isSeparator(first) ? /** @type {Element} */ (first) : null;
      const button = sep ? readCollapseButton(sep) : null;
      let expanded = false;
      try {
        expanded =
          !!button &&
          button.isConnected !== false &&
          typeof button.getAttribute === 'function' &&
          button.getAttribute('aria-expanded') === 'true';
      } catch {
        expanded = false;
      }
      if (sep && button && expanded) {
        leadingSeparatorState = {
          separator: sep,
          button,
          messageCount: Math.max(0, messageCount - removedMessages),
          last: chatLog.lastElementChild,
        };
      }
    }
  }

  function handlePruneFailure(error) {
    pruningDisabled = true;
    pureState = null;
    protectedFastPath = null;
    leadingSeparatorState = null;
    reportError(
      'Chat retention pruning failed; pruning is disabled for this session.',
      error,
    );
  }

  /**
   * Hook for ChatRoomAppendChat (priority -10000): let the base game append,
   * scroll and restore focus first, then retire old messages before returning.
   * This avoids a forced layout between pruning and the base append's own
   * layout reads, which made every chat message slower.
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
    let wasProtected = false;
    let collapsedActiveBefore = null;
    if (chatLog) {
      try {
        // Keep the archive bound to the current chat log even in degraded mode.
        ensureOwner(chatLog);
        // A temporary restored message never survives an append.
        if (restoredNode !== null) removeRestoredNode();
        if (protectedFastPath) {
          wasProtected = protectedShapeMatches(chatLog);
          if (!wasProtected) protectedFastPath = null;
        }
        // Always resolve the active separator for the uncollapse check, but
        // skip the per-separator collapse query only when the cached leading
        // separator is proven expanded and is that active separator. Any other
        // shape (pure log, new separator, unreadable/missing control) still
        // runs isSeparatorCollapsed, preserving uncollapse grace.
        if (!wasProtected) {
          try {
            const activeSep = getActiveSeparator();
            if (activeSep) {
              const leading = leadingSeparatorState;
              // The cached leading separator is proven expanded. If it is also
              // the active separator, it cannot uncollapse during this append,
              // so the normal DOM collapse check can be skipped. Any other
              // shape or unreadable control uses the normal check (conservative).
              if (
                leading !== null &&
                activeSep === leading.separator &&
                leading.button &&
                leading.button.isConnected !== false &&
                leading.button.getAttribute('aria-expanded') === 'true'
              ) {
                // Expanded leading separator: no uncollapse can occur.
              } else if (isSeparatorCollapsed(activeSep)) {
                collapsedActiveBefore = activeSep;
              }
            }
          } catch {
            collapsedActiveBefore = null;
          }
        }
      } catch (error) {
        handlePruneFailure(error);
        chatLog = null;
      }
    }
    let result;
    try {
      result = next(args);
    } catch (error) {
      // The base append threw: drop cached shapes so the next append rescans.
      pureState = null;
      leadingSeparatorState = null;
      protectedFastPath = null;
      throw error;
    }
    appended += 1;
    if (indicatorListenerPending) bindIndicatorListener();
    counter('chat.appended');
    if (!chatLog) return result;
    try {
      // The owner element stays valid while it is connected to the same
      // document; avoid a second document lookup on the common path.
      let currentLog = null;
      try {
        if (owner === chatLog && chatLog.isConnected !== false && chatLog.id === CHAT_LOG_ID) {
          currentLog = chatLog;
        }
      } catch {
        currentLog = null;
      }
      if (currentLog === null) currentLog = getChatLog();
      if (currentLog && currentLog === chatLog && currentLog.isConnected !== false) {
        const appendedEl = args && args.length ? args[0] : null;
        if (collapsedActiveBefore) {
          // A player message (or a new room separator) uncollapsed the active
          // section during the base append. Keep this append's transient excess
          // and trim on the next append, matching the game's uncollapse order.
          let uncollapsed = false;
          try {
            uncollapsed =
              getActiveSeparator() !== collapsedActiveBefore ||
              !isSeparatorCollapsed(collapsedActiveBefore);
          } catch {
            uncollapsed = false;
          }
          if (uncollapsed) {
            protectedFastPath = null;
            pureState = null;
            leadingSeparatorState = null;
            return result;
          }
        }
        if (wasProtected && protectedFastPath) {
          if (keepProtectedAfterAppend(currentLog, appendedEl)) return result;
          // The base uncollapsed the separator or changed its shape during
          // this append. Keep the transient excess for this append and let
          // the next append trim it, matching pre-append pruning semantics.
          protectedFastPath = null;
          pureState = null;
          leadingSeparatorState = null;
          return result;
        }
        pruneAfterAppend(currentLog, appendedEl);
      } else {
        pureState = null;
        leadingSeparatorState = null;
        protectedFastPath = null;
      }
    } catch (error) {
      handlePruneFailure(error);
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
   * Hook for ChatRoomClearAllElements (priority 0): always remove the temporary
   * restored reply node, including when PreserveChat only hides the wrapper.
   * Drop archived references only when the chat log is actually gone; while
   * the wrapper is only hidden, the archive stays valid.
   *
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function onClearAllElements(args, next) {
    const result = next(args);
    try {
      removeRestoredNode();
      // PreserveChat=false removes the wrapper (and its reply indicator);
      // rebuild the indicator listener on the next append when that happens.
      indicatorListenerPending = true;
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
        archive.scanNewestReadOnly((record) => {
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
 * @param {{ activeLimit?: number, archiveLimit?: number, restoreVisibleMs?: number, pruneBatch?: number }} [options]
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
          pruneBatch: options.pruneBatch,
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
