import { describe, expect, it } from 'vitest';
import { createMessageArchive } from '../../src/optimisations/chat/archive.js';

function el(name) {
  const node = document.createElement('div');
  node.textContent = name;
  return node;
}

describe('createMessageArchive', () => {
  it('stores elements and resolves them by message id', () => {
    const archive = createMessageArchive({ limit: 10 });
    const a = el('a');
    const b = el('b');

    expect(archive.put(a, 'm-1')).toBe(0);
    expect(archive.put(b, 'm-2')).toBe(0);

    expect(archive.size).toBe(2);
    expect(archive.limit).toBe(10);
    expect(archive.get('m-1')).toBe(a);
    expect(archive.get('m-2')).toBe(b);
    expect(archive.has(a)).toBe(true);
    expect(archive.has(el('other'))).toBe(false);
    expect(archive.get('missing')).toBeNull();
    expect(archive.get(null)).toBeNull();
    expect(archive.get('')).toBeNull();
  });

  it('evicts the oldest entries and removes their id mappings', () => {
    const archive = createMessageArchive({ limit: 3 });
    const nodes = [el('1'), el('2'), el('3'), el('4'), el('5')];

    nodes.forEach((node, i) => {
      archive.put(node, `m-${i + 1}`);
    });

    expect(archive.size).toBe(3);
    expect(archive.evicted).toBe(2);
    expect(archive.get('m-1')).toBeNull();
    expect(archive.get('m-2')).toBeNull();
    expect(archive.get('m-3')).toBe(nodes[2]);
    expect(archive.get('m-5')).toBe(nodes[4]);
    expect(archive.has(nodes[0])).toBe(false);
  });

  it('returns the eviction count from put', () => {
    const archive = createMessageArchive({ limit: 2 });
    expect(archive.put(el('1'), 'm-1')).toBe(0);
    expect(archive.put(el('2'), 'm-2')).toBe(0);
    expect(archive.put(el('3'), 'm-3')).toBe(1);
    expect(archive.put(el('4'), 'm-4')).toBe(1);
    expect(archive.evicted).toBe(2);
  });

  it('supports entries without a message id (for example room separators)', () => {
    const archive = createMessageArchive({ limit: 4 });
    const sep = el('sep');
    archive.put(sep, null);

    expect(archive.size).toBe(1);
    expect(archive.has(sep)).toBe(true);
    expect(archive.get(null)).toBeNull();
  });

  it('ignores duplicate puts of the same element', () => {
    const archive = createMessageArchive({ limit: 4 });
    const a = el('a');
    expect(archive.put(a, 'm-1')).toBe(0);
    expect(archive.put(a, 'm-1')).toBe(0);
    expect(archive.size).toBe(1);
  });

  it('keeps the newest mapping when a message id is reused', () => {
    const archive = createMessageArchive({ limit: 2 });
    const older = el('older');
    const newer = el('newer');
    archive.put(older, 'same-id');
    archive.put(newer, 'same-id');
    expect(archive.get('same-id')).toBe(newer);

    archive.put(el('third'), 'm-3'); // evicts the older element only
    expect(archive.get('same-id')).toBe(newer);
    expect(archive.size).toBe(2);
  });

  it('clears every held reference', () => {
    const archive = createMessageArchive({ limit: 5 });
    const a = el('a');
    archive.put(a, 'm-1');
    archive.clear();

    expect(archive.size).toBe(0);
    expect(archive.has(a)).toBe(false);
    expect(archive.get('m-1')).toBeNull();
  });

  it('sanitises invalid limits', () => {
    expect(createMessageArchive({ limit: 0 }).limit).toBe(300);
    expect(createMessageArchive({ limit: -5 }).limit).toBe(300);
    expect(createMessageArchive({ limit: Number.NaN }).limit).toBe(300);
    expect(createMessageArchive().limit).toBe(300);
  });
});
