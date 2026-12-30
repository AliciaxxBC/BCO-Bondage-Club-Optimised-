/**
 * Unit tests for the addon compatibility gate against the official Mod SDK
 * v1.2.0 release file and fake SDK metadata. No src/core imports.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  ADDON_COMPAT_SELF_NAME,
  createAddonCompatGate,
  targetIsExclusive,
} from '../../src/shared/addon-compat.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SDK_SOURCE = fs.readFileSync(path.join(ROOT, 'tests', 'vendor', 'bcmodsdk-1.2.0.js'), 'utf8');

/** Evaluate the real vendored Mod SDK on a fresh page window. */
function loadRealSdk() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://www.bondageprojects.elementfx.com/R135/BondageClub/',
    runScripts: 'dangerously',
  });
  const win = dom.window;
  win.alert = () => {};
  if (typeof win.TextEncoder === 'undefined') win.TextEncoder = TextEncoder;
  win.eval(SDK_SOURCE);
  expect(win.bcModSdk && win.bcModSdk.version).toBe('1.2.0');
  return { dom, win, sdk: win.bcModSdk };
}

function closeDom(dom) {
  try {
    dom.window.close();
  } catch {
    // Ignore teardown errors.
  }
}

function registerMod(win, name) {
  return win.bcModSdk.registerMod({ name, fullName: `${name} Test Addon`, version: '1.0.0' });
}

function defineTarget(win, name) {
  win[name] = function targetFunction(...args) {
    return `base:${name}:${args.length}`;
  };
}

describe('addon compatibility gate (official Mod SDK v1.2.0)', () => {
  it('reports targets exclusive when no other addon hooked or patched them', () => {
    const { dom, win } = loadRealSdk();
    try {
      defineTarget(win, 'TargetA');
      defineTarget(win, 'TargetBcoOnly');
      const bco = registerMod(win, 'BCO');
      const bcoHook = vi.fn((args, next) => next(args));
      bco.hookFunction('TargetBcoOnly', 0, bcoHook);

      const gate = createAddonCompatGate({ win, now: () => 1000 });
      expect(ADDON_COMPAT_SELF_NAME).toBe('BCO');
      expect(gate.isTargetExclusive('TargetA')).toBe(true);
      expect(gate.isTargetExclusive('TargetBcoOnly')).toBe(true);
      expect(gate.isTargetExclusive('NeverTouchedBySdk')).toBe(true);
      expect(gate.hasExternalHooks('TargetA')).toBe(false);
      expect(gate.hasExternalHooks('TargetBcoOnly')).toBe(false);
      expect(gate.snapshot()).toEqual({
        available: true,
        checkedAt: 1000,
        externalTargets: [],
      });
    } finally {
      closeDom(dom);
    }
  });

  it('flags external hooks registered before or after BCO, at any priority, per target', () => {
    const { dom, win } = loadRealSdk();
    try {
      for (const name of ['Inner', 'Outer', 'SamePriorityAfterBco', 'BcoOnly', 'Clean']) {
        defineTarget(win, name);
      }
      const bco = registerMod(win, 'BCO');
      const bcoHook = (args, next) => next(args);
      bco.hookFunction('Inner', 0, bcoHook);
      bco.hookFunction('Outer', 0, bcoHook);
      bco.hookFunction('SamePriorityAfterBco', 0, bcoHook);
      bco.hookFunction('BcoOnly', 0, bcoHook);

      const ext = registerMod(win, 'ExternalAddon');
      const extHook = vi.fn((args, next) => next(args));
      ext.hookFunction('Inner', -50, extHook);
      ext.hookFunction('Outer', 50, extHook);
      // Registered after BCO with the same priority: inner to BCO's hook.
      ext.hookFunction('SamePriorityAfterBco', 0, extHook);

      const gate = createAddonCompatGate({ win, now: () => 5000 });
      expect(gate.isTargetExclusive('Inner')).toBe(false);
      expect(gate.isTargetExclusive('Outer')).toBe(false);
      expect(gate.isTargetExclusive('SamePriorityAfterBco')).toBe(false);
      expect(gate.isTargetExclusive('BcoOnly')).toBe(true);
      expect(gate.isTargetExclusive('Clean')).toBe(true);
      expect(gate.hasExternalHooks('Inner')).toBe(true);
      expect(gate.hasExternalHooks('BcoOnly')).toBe(false);
      expect(gate.snapshot()).toEqual({
        available: true,
        checkedAt: 5000,
        externalTargets: ['Inner', 'Outer', 'SamePriorityAfterBco'],
      });

      // The SDK really orders the equal-priority external hook after BCO.
      const info = win.bcModSdk.getPatchingInfo();
      expect(info.get('SamePriorityAfterBco').hookedByMods).toEqual(['BCO', 'ExternalAddon']);
    } finally {
      closeDom(dom);
    }
  });

  it('treats external SDK patches as non-exclusive and ignores BCO-only or lookup-only entries', () => {
    const { dom, win } = loadRealSdk();
    try {
      win.PatchedTarget = function PatchedTarget() { return 1; };
      defineTarget(win, 'BcoHookOnly');
      defineTarget(win, 'LookupOnly');
      defineTarget(win, 'NeverTouched');

      const bco = registerMod(win, 'BCO');
      bco.hookFunction('BcoHookOnly', 0, (args, next) => next(args));

      const patcher = registerMod(win, 'PatchAddon');
      patcher.patchFunction('PatchedTarget', { 'return 1;': 'return 2;' });
      expect(win.PatchedTarget()).toBe(2);

      const reader = registerMod(win, 'LookupAddon');
      expect(reader.callOriginal('LookupOnly', [])).toBe('base:LookupOnly:0');
      const info = win.bcModSdk.getPatchingInfo();
      expect(info.get('LookupOnly')).toMatchObject({ hookedByMods: [], patchedByMods: [] });

      const gate = createAddonCompatGate({ win, now: () => 100 });
      expect(gate.isTargetExclusive('PatchedTarget')).toBe(false);
      expect(gate.isTargetExclusive('BcoHookOnly')).toBe(true);
      expect(gate.isTargetExclusive('LookupOnly')).toBe(true);
      expect(gate.isTargetExclusive('NeverTouched')).toBe(true);
      expect(gate.snapshot().externalTargets).toEqual(['PatchedTarget']);
    } finally {
      closeDom(dom);
    }
  });

  it('sees external hooks appear, get removed and vanish on mod unload after refresh', () => {
    const { dom, win } = loadRealSdk();
    try {
      defineTarget(win, 'Target');
      const ext = registerMod(win, 'ExternalAddon');
      const removeHook = ext.hookFunction('Target', -10, (args, next) => next(args));
      let clock = 1000;
      const gate = createAddonCompatGate({ win, now: () => clock });
      expect(gate.isTargetExclusive('Target')).toBe(false);

      // Removing the hook is not visible until the refresh interval elapses.
      removeHook();
      expect(win.bcModSdk.getPatchingInfo().get('Target').hookedByMods).toEqual([]);
      clock += BCO_LIMITS.ADDON_COMPAT_REFRESH_MS - 1;
      expect(gate.isTargetExclusive('Target')).toBe(false);

      clock += 1;
      expect(gate.isTargetExclusive('Target')).toBe(true);

      // A hook added later is seen after the next lazy refresh or a forced one.
      ext.hookFunction('Target', 0, (args, next) => next(args));
      expect(gate.isTargetExclusive('Target')).toBe(true);
      gate.refresh();
      expect(gate.isTargetExclusive('Target')).toBe(false);

      // Unloading the other mod removes all its hooks from the SDK chain.
      ext.unload();
      expect(win.bcModSdk.getPatchingInfo().get('Target').hookedByMods).toEqual([]);
      gate.refresh();
      expect(gate.isTargetExclusive('Target')).toBe(true);
      expect(gate.hasExternalHooks('Target')).toBe(false);
    } finally {
      closeDom(dom);
    }
  });

  it('honours a custom selfName and treats hooks from other mod names as external', () => {
    const { dom, win } = loadRealSdk();
    try {
      defineTarget(win, 'Target');
      const own = registerMod(win, 'CustomSelf');
      own.hookFunction('Target', 0, (args, next) => next(args));
      const gate = createAddonCompatGate({ win, now: () => 10, selfName: 'CustomSelf' });
      expect(gate.isTargetExclusive('Target')).toBe(true);

      const other = registerMod(win, 'AnotherMod');
      other.hookFunction('Target', -1, (args, next) => next(args));
      gate.refresh();
      expect(gate.isTargetExclusive('Target')).toBe(false);
      expect(gate.hasExternalHooks('Target')).toBe(true);
    } finally {
      closeDom(dom);
    }
  });
});

describe('addon compatibility gate (lazy refresh and conservative fallback)', () => {
  function makeFakeSdk(initialMap) {
    const state = { map: initialMap, calls: 0, throws: false };
    const win = {
      bcModSdk: {
        getPatchingInfo: vi.fn(() => {
          state.calls += 1;
          if (state.throws) throw new Error('SDK read failed');
          return state.map;
        }),
      },
    };
    return { win, state };
  }

  function hookEntry(...mods) {
    return { name: 'Target', hookedByMods: mods, patchedByMods: [] };
  }

  it('reads the SDK metadata at most once per refresh interval and on forced refresh', () => {
    const { win, state } = makeFakeSdk(new Map([['Target', hookEntry('External')]]));
    let clock = 1000;
    const gate = createAddonCompatGate({ win, now: () => clock });
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(state.calls).toBe(1);
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(state.calls).toBe(1);

    clock += BCO_LIMITS.ADDON_COMPAT_REFRESH_MS - 1;
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(state.calls).toBe(1);

    clock += 1;
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(state.calls).toBe(2);

    gate.refresh();
    expect(state.calls).toBe(3);
    gate.snapshot();
    expect(state.calls).toBe(3);

    // A backwards clock jump also refreshes instead of trusting a stale cache.
    clock -= 5000;
    gate.isTargetExclusive('Target');
    expect(state.calls).toBe(4);
    expect(gate.snapshot().checkedAt).toBe(clock);
  });

  it('is conservative when metadata is missing, throws or returns non-map data', () => {
    // No SDK / no getPatchingInfo.
    const emptyGate = createAddonCompatGate({ win: {}, now: () => 50 });
    expect(emptyGate.isTargetExclusive('Target')).toBe(false);
    expect(emptyGate.hasExternalHooks('Target')).toBe(true);
    expect(emptyGate.snapshot()).toEqual({ available: false, checkedAt: 50, externalTargets: [] });

    const noFnGate = createAddonCompatGate({ win: { bcModSdk: {} }, now: () => 50 });
    expect(noFnGate.isTargetExclusive('Target')).toBe(false);

    // Throwing getPatchingInfo: never throws, retries only after the interval.
    const { win, state } = makeFakeSdk(new Map());
    state.throws = true;
    let clock = 100;
    const gate = createAddonCompatGate({ win, now: () => clock });
    expect(() => gate.isTargetExclusive('Target')).not.toThrow();
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(gate.hasExternalHooks('Target')).toBe(true);
    expect(state.calls).toBe(1);
    clock += BCO_LIMITS.ADDON_COMPAT_REFRESH_MS;
    gate.isTargetExclusive('Target');
    expect(state.calls).toBe(2);

    // Non-map return value.
    const nonMapGate = createAddonCompatGate({
      win: { bcModSdk: { getPatchingInfo: () => 'not-a-map' } },
      now: () => 10,
    });
    expect(nonMapGate.isTargetExclusive('Target')).toBe(false);
    expect(nonMapGate.snapshot().available).toBe(false);

    // A throwing forEach is also treated as unavailable.
    const throwingForEachGate = createAddonCompatGate({
      win: {
        bcModSdk: {
          getPatchingInfo: () => ({ forEach() { throw new Error('bad map'); } }),
        },
      },
      now: () => 10,
    });
    expect(throwingForEachGate.isTargetExclusive('Target')).toBe(false);
    expect(throwingForEachGate.snapshot().available).toBe(false);
  });

  it('treats malformed hook entries as external but allows empty metadata entries', () => {
    const map = new Map([
      ['Malformed', { name: 'Malformed' }],
      ['BadHooks', { name: 'BadHooks', hookedByMods: 'External', patchedByMods: [] }],
      ['Empty', { name: 'Empty', hookedByMods: [], patchedByMods: [] }],
      ['BcoOnly', { name: 'BcoOnly', hookedByMods: ['BCO'], patchedByMods: [] }],
      ['External', { name: 'External', hookedByMods: ['Ext'], patchedByMods: ['Ext'] }],
    ]);
    const gate = createAddonCompatGate({
      win: { bcModSdk: { getPatchingInfo: () => map } },
      now: () => 10,
    });
    expect(gate.isTargetExclusive('Malformed')).toBe(false);
    expect(gate.isTargetExclusive('BadHooks')).toBe(false);
    expect(gate.isTargetExclusive('Empty')).toBe(true);
    expect(gate.isTargetExclusive('BcoOnly')).toBe(true);
    expect(gate.isTargetExclusive('External')).toBe(false);
    expect(gate.isTargetExclusive('Absent')).toBe(true);
    expect(gate.snapshot()).toEqual({
      available: true,
      checkedAt: 10,
      externalTargets: ['BadHooks', 'External', 'Malformed'],
    });
  });

  it('returns detached snapshots and stops reading the SDK after dispose', () => {
    const { win, state } = makeFakeSdk(new Map([['Target', hookEntry('External')]]));
    const gate = createAddonCompatGate({ win, now: () => 10 });
    expect(gate.isTargetExclusive('Target')).toBe(false);
    const first = gate.snapshot();
    first.externalTargets.push('Injected');
    expect(gate.snapshot().externalTargets).toEqual(['Target']);
    expect(state.calls).toBe(1);

    const callsBeforeDispose = state.calls;
    gate.dispose();
    gate.dispose();
    expect(gate.isTargetExclusive('Target')).toBe(false);
    expect(gate.hasExternalHooks('Target')).toBe(true);
    expect(gate.hasExternalHooks('')).toBe(true);
    expect(gate.isTargetExclusive('')).toBe(false);
    expect(gate.snapshot()).toEqual({ available: false, checkedAt: null, externalTargets: [] });
    gate.refresh();
    gate.snapshot();
    expect(state.calls).toBe(callsBeforeDispose);
  });
});

describe('shared fast-path gate helper', () => {
  it('allows the fast path only with no compat service or a true exclusive result', () => {
    expect(targetIsExclusive(null, 'Target')).toBe(true);
    expect(targetIsExclusive(undefined, 'Target')).toBe(true);
    expect(targetIsExclusive({ isTargetExclusive: () => true }, 'Target')).toBe(true);
    expect(targetIsExclusive({ isTargetExclusive: () => false }, 'Target')).toBe(false);
    expect(targetIsExclusive({ isTargetExclusive: () => 'yes' }, 'Target')).toBe(false);
    const calls = [];
    const compat = {
      isTargetExclusive(target) {
        calls.push(target);
        return true;
      },
    };
    expect(targetIsExclusive(compat, 'fragmentText')).toBe(true);
    expect(calls).toEqual(['fragmentText']);
  });

  it('delegates when the compat service is malformed or throws', () => {
    expect(targetIsExclusive(false, 'Target')).toBe(false);
    expect(targetIsExclusive(42, 'Target')).toBe(false);
    expect(targetIsExclusive({}, 'Target')).toBe(false);
    expect(targetIsExclusive({ isTargetExclusive: 'nope' }, 'Target')).toBe(false);
    expect(
      targetIsExclusive(
        {
          isTargetExclusive() {
            throw new Error('gate failed');
          },
        },
        'Target',
      ),
    ).toBe(false);
  });
});
