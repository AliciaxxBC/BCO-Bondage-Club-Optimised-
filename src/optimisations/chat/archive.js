/**
 * Bounded archive for chat message elements that were retired from the
 * active `#TextAreaChatLog` DOM.
 *
 * Retirement keeps the element object intact (never mutated) so that the
 * game's DOM-based reply helpers can still read the sender name, message
 * content, whisper class and message id. Elements are detached from the
 * document, so they cost no layout or paint work.
 *
 * The archive is a strict FIFO with a hard entry limit. When the limit is
 * exceeded, the oldest entry and its message-id mapping are removed.
 */

/**
 * @typedef {Object} ArchivedEntry
 * @property {Element} el
 * @property {string | null} msgId
 */

/**
 * Create a bounded message archive.
 *
 * @param {{ limit?: number }} [options]
 * @returns {{
 *   readonly limit: number,
 *   readonly size: number,
 *   readonly evicted: number,
 *   put(el: Element, msgId?: string | null): number,
 *   get(msgId: string | number | null | undefined): Element | null,
 *   has(el: Element | null | undefined): boolean,
 *   clear(): void,
 * }}
 */
export function createMessageArchive({ limit = 300 } = {}) {
  const maxEntries = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 300;

  /** @type {ArchivedEntry[]} */
  const entries = [];
  /** @type {Map<string, ArchivedEntry>} */
  const byMsgId = new Map();
  /** @type {Set<Element>} */
  const elements = new Set();
  let evicted = 0;

  return {
    get limit() {
      return maxEntries;
    },
    get size() {
      return entries.length;
    },
    get evicted() {
      return evicted;
    },

    /**
     * Add a retired element. Returns how many entries were evicted.
     * Re-adding an element that is already archived is ignored.
     *
     * @param {Element} el
     * @param {string | null} [msgId]
     * @returns {number}
     */
    put(el, msgId = null) {
      if (!el || elements.has(el)) return 0;
      const entry = {
        el,
        msgId: msgId == null || msgId === '' ? null : String(msgId),
      };
      entries.push(entry);
      elements.add(el);
      if (entry.msgId !== null) {
        byMsgId.set(entry.msgId, entry);
      }

      let removed = 0;
      while (entries.length > maxEntries) {
        const old = entries.shift();
        if (!old) break;
        elements.delete(old.el);
        if (old.msgId !== null && byMsgId.get(old.msgId) === old) {
          byMsgId.delete(old.msgId);
        }
        evicted += 1;
        removed += 1;
      }
      return removed;
    },

    /**
     * Look up an archived message element by its message id.
     *
     * @param {string | number | null | undefined} msgId
     * @returns {Element | null}
     */
    get(msgId) {
      if (msgId == null || msgId === '') return null;
      const entry = byMsgId.get(String(msgId));
      return entry ? entry.el : null;
    },

    /**
     * @param {Element | null | undefined} el
     * @returns {boolean}
     */
    has(el) {
      return !!el && elements.has(el);
    },

    /** Release every held element reference. */
    clear() {
      entries.length = 0;
      byMsgId.clear();
      elements.clear();
    },
  };
}
