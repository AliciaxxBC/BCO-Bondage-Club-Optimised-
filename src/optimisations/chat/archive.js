/**
 * Bounded archive of retired chat message records.
 *
 * v1.1 stores lightweight plain records (strings only) instead of detached DOM
 * elements. A retired element is read once at retirement, the record is kept
 * in a strict FIFO with a hard entry limit, and the element can be detached and
 * garbage collected. Reply lookups materialise a small detached element on
 * demand from the record (see retention.js).
 *
 * v1.2 uses a fixed-size ring buffer instead of shifting a bounded array on
 * every append. Appending a record after the archive is full overwrites the
 * oldest slot in O(1), so archive maintenance never becomes O(n) per message.
 * The public API and FIFO/duplicate-id semantics are unchanged.
 *
 * When the limit is exceeded, the oldest record and its message-id mapping are
 * removed. Reusing a message id keeps the newest mapping while both records
 * stay in the ring until they age out.
 */

/**
 * @typedef {Object} MessageRecord
 * @property {string | null} msgId
 * @property {string} className
 * @property {string | null} sender
 * @property {string | null} target
 * @property {string | null} time
 * @property {string | null} name
 * @property {string | null} content
 */

/**
 * Create a bounded message-record archive.
 *
 * @param {{ limit?: number }} [options]
 * @returns {{
 *   readonly limit: number,
 *   readonly size: number,
 *   readonly evicted: number,
 *   put(record: Partial<MessageRecord> | null | undefined): number,
 *   get(msgId: string | number | null | undefined): MessageRecord | null,
 *   hasRecord(msgId: string | number | null | undefined): boolean,
 *   scanNewest(visitor: (record: MessageRecord) => boolean | void): void,
 *   scanNewestReadOnly(visitor: (record: MessageRecord) => boolean | void): void,
 *   clear(): void,
 * }}
 */
export function createMessageArchive({ limit = 300 } = {}) {
  const maxEntries = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 300;

  /** @type {(MessageRecord | null)[]} */
  const slots = new Array(maxEntries).fill(null);
  /** @type {Map<string, MessageRecord>} */
  const byMsgId = new Map();
  /** Index in `slots` of the oldest record while count > 0. */
  let start = 0;
  /** Number of records currently stored (0..maxEntries). */
  let count = 0;
  let evicted = 0;

  const toNullableString = (value) => {
    if (value === null || value === undefined) return null;
    const text = String(value);
    return text === '' ? null : text;
  };

  /**
   * Insert an already-normalised, freshly allocated record into the ring.
   * The archive takes ownership of the object; callers must not retain or
   * mutate it afterwards. Returns the number of evicted entries (0 or 1).
   *
   * @param {MessageRecord} entry
   * @returns {number}
   */
  function insertEntry(entry) {
    let removed = 0;
    if (count === maxEntries) {
      const old = slots[start];
      if (old) {
        if (old.msgId !== null && byMsgId.get(old.msgId) === old) {
          byMsgId.delete(old.msgId);
        }
        evicted += 1;
        removed = 1;
      }
      slots[start] = entry;
      start = (start + 1) % maxEntries;
    } else {
      slots[(start + count) % maxEntries] = entry;
      count += 1;
    }
    if (entry.msgId !== null) {
      byMsgId.set(entry.msgId, entry);
    }
    return removed;
  }

  return {
    get limit() {
      return maxEntries;
    },
    get size() {
      return count;
    },
    get evicted() {
      return evicted;
    },

    /**
     * Add a retired message record. Returns how many entries were evicted.
     * Non-object input is ignored.
     *
     * @param {Partial<MessageRecord> | null | undefined} record
   * @returns {number}
   */
    put(record) {
      if (!record || typeof record !== 'object') return 0;
      /** @type {MessageRecord} */
      const entry = {
        msgId: toNullableString(record.msgId),
        className: typeof record.className === 'string' ? record.className : '',
        sender: toNullableString(record.sender),
        target: toNullableString(record.target),
        time: toNullableString(record.time),
        name: toNullableString(record.name),
        content: toNullableString(record.content),
      };
      return insertEntry(entry);
    },

    /**
     * Internal fast path for records just built by `extractRecord` (all fields
     * are already normalised strings or null and the object is not shared).
     * Takes ownership of the record and avoids a second allocation per retired
     * message. Returns the number of evicted entries (0 or 1).
     *
     * @param {MessageRecord | null | undefined} record
     * @returns {number}
     */
    putExtracted(record) {
      if (!record || typeof record !== 'object') return 0;
      return insertEntry(record);
    },

    /**
     * Look up an archived message record by its message id.
     *
     * @param {string | number | null | undefined} msgId
     * @returns {MessageRecord | null}
     */
    get(msgId) {
      if (msgId === null || msgId === undefined || msgId === '') return null;
      const entry = byMsgId.get(String(msgId));
      return entry || null;
    },

    /**
     * @param {string | number | null | undefined} msgId
     * @returns {boolean}
     */
    hasRecord(msgId) {
      return this.get(msgId) !== null;
    },

    /**
     * Visit records newest first without exposing the internal record objects.
     * The visitor may return `false` to stop early. Each visitor call receives
     * a shallow copy, so callers cannot mutate stored records.
     *
     * @param {(record: MessageRecord) => boolean | void} visitor
     */
    scanNewest(visitor) {
      for (let offset = count - 1; offset >= 0; offset -= 1) {
        const entry = slots[(start + offset) % maxEntries];
        if (!entry) continue;
        if (visitor({ ...entry }) === false) return;
      }
    },

    /**
     * Internal zero-copy newest-first scan for BCO-owned read-only callers
     * (chat search). The visitor must not mutate the record it receives.
     *
     * @param {(record: MessageRecord) => boolean | void} visitor
     */
    scanNewestReadOnly(visitor) {
      for (let offset = count - 1; offset >= 0; offset -= 1) {
        const entry = slots[(start + offset) % maxEntries];
        if (!entry) continue;
        if (visitor(entry) === false) return;
      }
    },

    /** Release every held record reference. */
    clear() {
      slots.fill(null);
      start = 0;
      count = 0;
      byMsgId.clear();
    },
  };
}
