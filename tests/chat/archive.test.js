import { describe, expect, it } from 'vitest';
import { createMessageArchive } from '../../src/optimisations/chat/archive.js';

function record(msgId, extra = {}) {
  return {
    msgId,
    className: 'ChatMessage ChatMessageChat',
    sender: '2',
    target: null,
    time: '12:00',
    name: 'Alice',
    content: `message ${msgId}`,
    ...extra,
  };
}

describe('createMessageArchive', () => {
  it('stores plain records and resolves them by message id', () => {
    const archive = createMessageArchive({ limit: 10 });
    const a = record('m-1');
    const b = record('m-2', { content: 'second' });

    expect(archive.put(a)).toBe(0);
    expect(archive.put(b)).toBe(0);

    expect(archive.size).toBe(2);
    expect(archive.limit).toBe(10);
    expect(archive.get('m-1')).toEqual({
      msgId: 'm-1',
      className: 'ChatMessage ChatMessageChat',
      sender: '2',
      target: null,
      time: '12:00',
      name: 'Alice',
      content: 'message m-1',
    });
    expect(archive.get(2)).toBeNull();
    expect(archive.get('m-2')).toEqual(b);
    expect(archive.hasRecord('m-1')).toBe(true);
    expect(archive.hasRecord('missing')).toBe(false);
    expect(archive.get('missing')).toBeNull();
    expect(archive.get(null)).toBeNull();
    expect(archive.get('')).toBeNull();
  });

  it('normalises record fields to bounded strings and ignores invalid input', () => {
    const archive = createMessageArchive({ limit: 5 });
    expect(archive.put(null)).toBe(0);
    expect(archive.put(undefined)).toBe(0);
    expect(archive.put('text')).toBe(0);
    expect(archive.put(42)).toBe(0);
    expect(archive.size).toBe(0);

    archive.put({
      msgId: 77,
      className: 123,
      sender: 0,
      target: '',
      time: undefined,
      name: null,
      content: '',
    });
    expect(archive.get('77')).toEqual({
      msgId: '77',
      className: '',
      sender: '0',
      target: null,
      time: null,
      name: null,
      content: null,
    });
  });

  it('evicts the oldest records and removes their id mappings', () => {
    const archive = createMessageArchive({ limit: 3 });
    for (let i = 1; i <= 5; i += 1) archive.put(record(`m-${i}`));

    expect(archive.size).toBe(3);
    expect(archive.evicted).toBe(2);
    expect(archive.get('m-1')).toBeNull();
    expect(archive.get('m-2')).toBeNull();
    expect(archive.get('m-3')).toEqual(record('m-3'));
    expect(archive.get('m-5')).toEqual(record('m-5'));
  });

  it('returns the eviction count from put', () => {
    const archive = createMessageArchive({ limit: 2 });
    expect(archive.put(record('m-1'))).toBe(0);
    expect(archive.put(record('m-2'))).toBe(0);
    expect(archive.put(record('m-3'))).toBe(1);
    expect(archive.put(record('m-4'))).toBe(1);
    expect(archive.evicted).toBe(2);
  });

  it('supports records without a message id', () => {
    const archive = createMessageArchive({ limit: 4 });
    archive.put(record(null, { content: 'system note' }));

    expect(archive.size).toBe(1);
    expect(archive.hasRecord(null)).toBe(false);
    expect(archive.get(null)).toBeNull();
    const seen = [];
    archive.scanNewest((entry) => {
      seen.push(entry.content);
    });
    expect(seen).toEqual(['system note']);
  });

  it('keeps the newest mapping when a message id is reused', () => {
    const archive = createMessageArchive({ limit: 2 });
    const older = record('same-id', { content: 'older' });
    const newer = record('same-id', { content: 'newer' });
    archive.put(older);
    archive.put(newer);
    expect(archive.get('same-id')).toEqual(newer);

    archive.put(record('m-3')); // evicts the older record only
    expect(archive.get('same-id')).toEqual(newer);
    expect(archive.size).toBe(2);

    archive.put(record('m-4')); // evicts the newer record now
    expect(archive.get('same-id')).toBeNull();
    expect(archive.get('m-4')).not.toBeNull();
  });

  it('scans records newest first and stops when the visitor returns false', () => {
    const archive = createMessageArchive({ limit: 5 });
    archive.put(record('m-1'));
    archive.put(record('m-2'));
    archive.put(record('m-3'));

    const all = [];
    archive.scanNewest((entry) => {
      all.push(entry.msgId);
    });
    expect(all).toEqual(['m-3', 'm-2', 'm-1']);

    const limited = [];
    archive.scanNewest((entry) => {
      limited.push(entry.msgId);
      return limited.length < 2;
    });
    expect(limited).toEqual(['m-3', 'm-2']);
  });

  it('never exposes internal record objects to visitors', () => {
    const archive = createMessageArchive({ limit: 3 });
    archive.put(record('m-1'));
    const seen = [];
    archive.scanNewest((entry) => {
      seen.push(entry);
      entry.msgId = 'mutated';
      entry.content = 'mutated';
    });
    expect(seen).toHaveLength(1);
    // The visitor got a copy: the stored record and its id mapping are intact.
    expect(archive.get('m-1')).toEqual(record('m-1'));
    expect(archive.get('mutated')).toBeNull();
  });

  it('clears every held reference and keeps the cumulative eviction count', () => {
    const archive = createMessageArchive({ limit: 2 });
    archive.put(record('m-1'));
    archive.put(record('m-2'));
    archive.put(record('m-3'));
    expect(archive.evicted).toBe(1);
    archive.clear();

    expect(archive.size).toBe(0);
    expect(archive.get('m-1')).toBeNull();
    expect(archive.get('m-2')).toBeNull();
    expect(archive.get('m-3')).toBeNull();
    expect(archive.evicted).toBe(1);
  });

  it('stores a freshly extracted normalised record without a second copy', () => {
    const archive = createMessageArchive({ limit: 2 });
    const extracted = {
      msgId: 'x-1',
      className: 'ChatMessage ChatMessageChat',
      sender: null,
      target: null,
      time: '09:00',
      name: 'Alice',
      content: 'hello',
    };
    expect(archive.putExtracted(null)).toBe(0);
    expect(archive.putExtracted(undefined)).toBe(0);
    expect(archive.putExtracted('text')).toBe(0);
    expect(archive.putExtracted(extracted)).toBe(0);
    expect(archive.putExtracted(record('x-2'))).toBe(0);
    expect(archive.putExtracted(record('x-3'))).toBe(1);

    expect(archive.size).toBe(2);
    expect(archive.evicted).toBe(1);
    expect(archive.get('x-1')).toBeNull();
    expect(archive.get('x-2')).toEqual(record('x-2'));
    expect(archive.get('x-3')).toEqual(record('x-3'));
  });

  it('sanitises invalid limits', () => {
    expect(createMessageArchive({ limit: 0 }).limit).toBe(300);
    expect(createMessageArchive({ limit: -5 }).limit).toBe(300);
    expect(createMessageArchive({ limit: Number.NaN }).limit).toBe(300);
    expect(createMessageArchive().limit).toBe(300);
  });

  it('wraps around its bounded ring many times while keeping oldest/newest order and eviction counts', () => {
    const archive = createMessageArchive({ limit: 4 });
    for (let i = 1; i <= 10; i += 1) archive.put(record(`m-${i}`));

    expect(archive.size).toBe(4);
    expect(archive.evicted).toBe(6);
    expect(archive.get('m-6')).toBeNull();
    expect(archive.get('m-7')).toEqual(record('m-7'));
    expect(archive.get('m-10')).toEqual(record('m-10'));

    const newest = [];
    archive.scanNewest((entry) => {
      newest.push(entry.msgId);
    });
    expect(newest).toEqual(['m-10', 'm-9', 'm-8', 'm-7']);

    const raw = [];
    archive.scanNewestReadOnly((entry) => {
      raw.push(entry);
      return raw.length < 2;
    });
    expect(raw.map((entry) => entry.msgId)).toEqual(['m-10', 'm-9']);

    // A duplicate id still maps to the newest copy across wraparound evictions.
    archive.put(record('m-8', { content: 'newer copy' }));
    expect(archive.get('m-8').content).toBe('newer copy');
    expect(archive.size).toBe(4);
    expect(archive.evicted).toBe(7);
    expect(archive.get('m-7')).toBeNull();
    expect(archive.get('m-9')).not.toBeNull();

    archive.clear();
    expect(archive.size).toBe(0);
    expect(archive.get('m-10')).toBeNull();
    archive.put(record('m-11'));
    expect(archive.size).toBe(1);
    expect(archive.get('m-11')).toEqual(record('m-11'));
  });
});
