/**
 * Bounded archive of retired chat message records.
 *
 * v1.1 stores lightweight plain records (strings only) instead of detached DOM
 * elements. A retired element is read once at retirement, the record is kept
 * in a strict FIFO with a hard entry limit, and the element can be detached and
 * garbage collected. Reply lookups materialise a small detached element on
 * demand from the record (see retention.js).
 *
 * When the limit is exceeded, the oldest record and its message-id mapping are
 * removed. Reusing a message id keeps the newest mapping while both records
 * stay in the FIFO until they age out.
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
 *   clear(): void,
 * }}
 */
export function createMessageArchive({ limit = 300 } = {}) {
  const maxEntries = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 300;

  /** @type {MessageRecord[]} */
  const entries = [];
  /** @type {Map<string, MessageRecord>} */
  const byMsgId = new Map();
  let evicted = 0;

  const toNullableString = (value) => {
    if (value === null || value === undefined) return null;
    const text = String(value);
    return text === '' ? null : text;
  };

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
      entries.push(entry);
      if (entry.msgId !== null) {
        byMsgId.set(entry.msgId, entry);
      }

      let removed = 0;
      while (entries.length > maxEntries) {
        const old = entries.shift();
        if (!old) break;
        if (old.msgId !== null && byMsgId.get(old.msgId) === old) {
          byMsgId.delete(old.msgId);
        }
        evicted += 1;
        removed += 1;
      }
      return removed;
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
     * Visit records newest first without exposing the internal array. The
     * visitor may return `false` to stop early. Read-only: callers must not
     * mutate the record they receive.
     *
     * @param {(record: MessageRecord) => boolean | void} visitor
     */
    scanNewest(visitor) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        // Hand out a shallow copy so a visitor cannot mutate stored records.
        if (visitor({ ...entries[i] }) === false) return;
      }
    },

    /** Release every held record reference. */
    clear() {
      entries.length = 0;
      byMsgId.clear();
    },
  };
}
