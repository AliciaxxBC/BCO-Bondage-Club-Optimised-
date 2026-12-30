import { describe, expect, it, vi } from 'vitest';
import {
  INVENTORY_SORT_TARGET,
  createInventorySortController,
} from '../../src/optimisations/menus/index.js';
import { invokeHook } from './fake-ctx.js';

function referenceSort(values) {
  return values
    .slice()
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

describe('DialogInventorySort collator controller', () => {
  it('uses the contract target', () => {
    expect(INVENTORY_SORT_TARGET).toBe('DialogInventorySort');
    expect(createInventorySortController({ win: {} }).getStats()).toEqual({
      fastSorts: 0,
      delegated: 0,
    });
  });

  it('sorts in place with the same order as R135 localeCompare', () => {
    const samples = [
      'Cloth',
      'Cloth1',
      'Cloth2',
      'cloth',
      'Cloth10',
      'ItemArms',
      'itemarms',
      'École',
      'ecole',
      'e\u0301cole',
      'A2',
      'a10',
      'a02',
      'Z',
      'z',
      '_x',
      '-y',
      '  a',
      'a b',
      'ab',
      '10',
      '2',
    ];
    const expectedValues = referenceSort(samples);
    const entries = samples.map((SortOrder, id) => ({ SortOrder, id }));
    // Add equal SortOrder entries to verify stable relative order, matching the
    // base Array.prototype.sort comparator behaviour.
    entries.push({ SortOrder: 'Cloth', id: 'dup-a' }, { SortOrder: 'cloth', id: 'dup-b' });
    const expectedIds = entries
      .slice()
      .sort((a, b) => a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }))
      .map((entry) => entry.id);

    const list = entries.slice();
    const win = { DialogInventory: list };
    const controller = createInventorySortController({ win });
    const base = vi.fn(() => 'base-called');
    const thisArg = { marker: 'this' };

    const result = invokeHook(controller.hook, base, [], thisArg);

    expect(result).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(win.DialogInventory).toBe(list);
    expect(list.map((entry) => entry.SortOrder)).toEqual(
      expectedIds.map((id) => entries.find((entry) => entry.id === id).SortOrder),
    );
    expect(list.map((entry) => entry.id)).toEqual(expectedIds);
    expect(expectedValues.length).toBe(samples.length);
    expect(controller.getStats()).toEqual({ fastSorts: 1, delegated: 0 });
  });

  it('fast-sorts an empty or single-item string list', () => {
    const win = { DialogInventory: [] };
    const controller = createInventorySortController({ win });
    const base = vi.fn(() => 'base-called');

    expect(invokeHook(controller.hook, base, [])).toBeUndefined();

    win.DialogInventory = [{ SortOrder: 'Only' }];
    expect(invokeHook(controller.hook, base, [])).toBeUndefined();

    expect(base).not.toHaveBeenCalled();
    expect(controller.getStats()).toEqual({ fastSorts: 2, delegated: 0 });
  });

  it.each([
    ['undefined DialogInventory', (win) => { win.DialogInventory = undefined; }],
    ['null DialogInventory', (win) => { win.DialogInventory = null; }],
    ['non-array DialogInventory', (win) => { win.DialogInventory = { length: 0 }; }],
    ['null element', (win) => { win.DialogInventory = [null]; }],
    ['primitive element', (win) => { win.DialogInventory = ['x']; }],
    ['undefined SortOrder', (win) => { win.DialogInventory = [{ SortOrder: undefined }]; }],
    ['numeric SortOrder', (win) => { win.DialogInventory = [{ SortOrder: 5 }]; }],
    ['boxed String SortOrder', (win) => { win.DialogInventory = [{ SortOrder: new String('x') }]; }],
    ['one bad element among good ones', (win) => {
      win.DialogInventory = [{ SortOrder: 'a' }, { SortOrder: 'b' }, { SortOrder: null }, { SortOrder: 'c' }];
    }],
  ])('delegates to base for %s', (_name, setup) => {
    const win = {};
    setup(win);
    const snapshot = Array.isArray(win.DialogInventory) ? win.DialogInventory.slice() : win.DialogInventory;
    const controller = createInventorySortController({ win });
    const thisArg = { marker: 'delegate-this' };
    const args = ['original-arg'];
    const base = vi.fn(function baseCall(a) {
      expect(this).toBe(thisArg);
      expect(a).toBe('original-arg');
      return 'base-result';
    });

    const result = invokeHook(controller.hook, base, args, thisArg);

    expect(result).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0][0]).toBe('original-arg');
    if (Array.isArray(win.DialogInventory)) {
      expect(win.DialogInventory).toEqual(snapshot);
    }
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('delegates without a window', () => {
    const controller = createInventorySortController({ win: null });
    const base = vi.fn(() => 'base-result');

    expect(invokeHook(controller.hook, base, [])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('propagates base errors when delegating', () => {
    const win = { DialogInventory: [{ SortOrder: 1 }] };
    const controller = createInventorySortController({ win });
    const boom = new Error('base sort failed');
    const base = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(controller.hook, base, [])).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('delegates when Intl.Collator throws and keeps delegating', () => {
    const list = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const win = {
      DialogInventory: list,
      Intl: {
        Collator: function ThrowingCollator() {
          throw new Error('no ICU');
        },
      },
    };
    const controller = createInventorySortController({ win });
    const base = vi.fn(() => 'base-result');

    expect(invokeHook(controller.hook, base, [])).toBe('base-result');
    expect(invokeHook(controller.hook, base, [])).toBe('base-result');

    expect(base).toHaveBeenCalledTimes(2);
    expect(list.map((item) => item.SortOrder)).toEqual(['b', 'a']);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 2 });
  });

  it('delegates when reading win.Intl throws', () => {
    const list = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const win = { DialogInventory: list };
    Object.defineProperty(win, 'Intl', {
      configurable: true,
      get() {
        throw new Error('Intl getter failed');
      },
    });
    const controller = createInventorySortController({ win });
    const base = vi.fn(() => 'base-result');

    expect(invokeHook(controller.hook, base, [])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(list.map((item) => item.SortOrder)).toEqual(['b', 'a']);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('delegates once when the fast sort throws before completion', () => {
    const list = [{ SortOrder: 'c' }, { SortOrder: 'b' }, { SortOrder: 'a' }];
    let compares = 0;
    const win = {
      DialogInventory: list,
      Intl: {
        Collator: function PartialCollator() {
          return {
            compare() {
              compares += 1;
              if (compares > 1) throw new Error('compare failed');
              return 0;
            },
          };
        },
      },
    };
    const controller = createInventorySortController({ win });
    const thisArg = { marker: 'sort-fallback' };
    const args = ['arg'];
    const base = vi.fn(function baseSort(a) {
      expect(this).toBe(thisArg);
      expect(a).toBe('arg');
      return 'base-after-sort-error';
    });

    const result = invokeHook(controller.hook, base, args, thisArg);

    expect(result).toBe('base-after-sort-error');
    expect(base).toHaveBeenCalledTimes(1);
    expect(compares).toBeGreaterThan(1);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('clear is a safe no-op and dispose resets state and delegates late calls', () => {
    const win = { DialogInventory: [{ SortOrder: 'b' }, { SortOrder: 'a' }] };
    const controller = createInventorySortController({ win });
    const base = vi.fn(() => 'base-result');

    expect(() => controller.clear()).not.toThrow();
    invokeHook(controller.hook, base, []);
    expect(controller.getStats()).toEqual({ fastSorts: 1, delegated: 0 });

    controller.dispose();
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 0 });

    const before = win.DialogInventory.map((item) => item.SortOrder);
    expect(invokeHook(controller.hook, base, [])).toBe('base-result');
    expect(invokeHook(controller.hook, base, [])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(2);
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(before);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 0 });
    expect(() => controller.dispose()).not.toThrow();
  });

  it('can be re-created and works after a disposed controller', () => {
    const win = { DialogInventory: [{ SortOrder: 'b' }, { SortOrder: 'a' }] };
    const first = createInventorySortController({ win });
    first.dispose();
    const second = createInventorySortController({ win });
    const base = vi.fn();

    expect(invokeHook(second.hook, base, [])).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['a', 'b']);
    expect(second.getStats()).toEqual({ fastSorts: 1, delegated: 0 });
  });
});

describe('DialogInventorySort addon compatibility gate', () => {
  it('delegates to the normal chain when compat reports external hooks', () => {
    const list = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const win = { DialogInventory: list };
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const controller = createInventorySortController({ win, compat });
    const thisArg = { marker: 'gate-this' };
    const args = ['original'];
    const base = vi.fn(function baseSort(arg) {
      expect(this).toBe(thisArg);
      expect(arg).toBe('original');
      return 'base-sorted';
    });

    const result = invokeHook(controller.hook, base, args, thisArg);

    expect(result).toBe('base-sorted');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(list.map((item) => item.SortOrder)).toEqual(['b', 'a']);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(INVENTORY_SORT_TARGET);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('delegates conservatively when the compat check throws and base errors propagate', () => {
    const list = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const win = { DialogInventory: list };
    const compat = {
      isTargetExclusive() {
        throw new Error('compat failed');
      },
    };
    const controller = createInventorySortController({ win, compat });
    const boom = new Error('base sort failed');
    const base = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(controller.hook, base, [])).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
    expect(list.map((item) => item.SortOrder)).toEqual(['b', 'a']);
    expect(controller.getStats()).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('fast-sorts normally when compat reports the target is exclusive', () => {
    const list = [{ SortOrder: 'Cloth10' }, { SortOrder: 'Cloth2' }];
    const win = { DialogInventory: list };
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const controller = createInventorySortController({ win, compat });
    const base = vi.fn();

    expect(invokeHook(controller.hook, base, [])).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(list.map((item) => item.SortOrder)).toEqual(['Cloth2', 'Cloth10']);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(INVENTORY_SORT_TARGET);
    expect(controller.getStats()).toEqual({ fastSorts: 1, delegated: 0 });
  });
});
