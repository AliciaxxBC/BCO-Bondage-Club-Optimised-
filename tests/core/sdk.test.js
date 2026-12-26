import { describe, expect, it, vi } from 'vitest';
import { getGameSdk, registerBcoMod } from '../../src/core/sdk.js';

const INFO = {
  name: 'BCO',
  fullName: 'Bondage Club Optimised',
  version: '1.0.0',
  repository: 'https://example.test/BCO',
};

describe('getGameSdk', () => {
  it('returns null for a missing or invalid SDK', () => {
    expect(getGameSdk(undefined)).toBeNull();
    expect(getGameSdk(null)).toBeNull();
    expect(getGameSdk({})).toBeNull();
    expect(getGameSdk({ bcModSdk: null })).toBeNull();
    expect(getGameSdk({ bcModSdk: { registerMod: 'nope', apiVersion: 1 } })).toBeNull();
    expect(getGameSdk({ bcModSdk: { registerMod: () => ({}), apiVersion: 2 } })).toBeNull();
  });

  it('returns the official game SDK object', () => {
    const sdk = { registerMod: vi.fn(), apiVersion: 1, version: '1.2.0' };
    expect(getGameSdk({ bcModSdk: sdk })).toBe(sdk);
  });
});

describe('registerBcoMod', () => {
  it('reports sdk-unavailable when the SDK is missing', () => {
    expect(registerBcoMod(null, INFO)).toEqual({ ok: false, reason: 'sdk-unavailable' });
    expect(registerBcoMod({}, INFO)).toEqual({ ok: false, reason: 'sdk-unavailable' });
  });

  it('refuses to register twice when BCO is already known to the SDK', () => {
    const sdk = {
      getModsInfo: vi.fn(() => [{ name: 'CRABS', fullName: 'CRABS', version: '3.1.0' }, { name: 'BCO' }]),
      registerMod: vi.fn(),
    };
    expect(registerBcoMod(sdk, INFO)).toEqual({ ok: false, reason: 'duplicate' });
    expect(sdk.registerMod).not.toHaveBeenCalled();
  });

  it('registers once with the exact info and no replace option', () => {
    const api = { unload: vi.fn(), hookFunction: vi.fn() };
    const sdk = {
      getModsInfo: vi.fn(() => [{ name: 'BCX' }]),
      registerMod: vi.fn(() => api),
    };
    const result = registerBcoMod(sdk, INFO);
    expect(result).toEqual({ ok: true, api });
    expect(sdk.registerMod).toHaveBeenCalledTimes(1);
    expect(sdk.registerMod).toHaveBeenCalledWith({
      name: 'BCO',
      fullName: 'Bondage Club Optimised',
      version: '1.0.0',
      repository: 'https://example.test/BCO',
    });
    expect(sdk.registerMod.mock.calls[0]).toHaveLength(1);
  });

  it('omits an empty repository field', () => {
    const sdk = { registerMod: vi.fn(() => ({})), getModsInfo: () => [] };
    registerBcoMod(sdk, { name: 'BCO', fullName: 'x', version: '1.0.0' });
    expect(sdk.registerMod).toHaveBeenCalledWith({ name: 'BCO', fullName: 'x', version: '1.0.0' });
  });

  it('catches SDK registration errors', () => {
    const error = new Error('register failed');
    const sdk = { getModsInfo: () => [], registerMod: vi.fn(() => { throw error; }) };
    expect(registerBcoMod(sdk, INFO)).toEqual({ ok: false, reason: 'sdk-error', error });
  });

  it('treats a missing API result as an SDK error', () => {
    const sdk = { getModsInfo: () => [], registerMod: vi.fn(() => null) };
    const result = registerBcoMod(sdk, INFO);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('sdk-error');
  });

  it('does not fail when getModsInfo throws before registration', () => {
    const sdk = {
      getModsInfo: () => { throw new Error('broken'); },
      registerMod: vi.fn(),
    };
    const result = registerBcoMod(sdk, INFO);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('sdk-error');
    expect(sdk.registerMod).not.toHaveBeenCalled();
  });
});
