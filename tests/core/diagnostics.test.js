import { describe, expect, it, vi } from 'vitest';
import { createDiagnostics } from '../../src/core/diagnostics.js';

function makeLogger() {
  const calls = [];
  const logger = {
    calls,
    info: vi.fn(function (...args) { calls.push(['info', this, args]); }),
    warn: vi.fn(function (...args) { calls.push(['warn', this, args]); }),
    error: vi.fn(function (...args) { calls.push(['error', this, args]); }),
  };
  return logger;
}

describe('createDiagnostics', () => {
  it('prefixes console output and keeps the logger as this', () => {
    const logger = makeLogger();
    const diag = createDiagnostics({ logger, now: () => 10 });
    diag.info('hello');
    diag.warn('careful');
    diag.error('broken', new Error('x'));
    expect(logger.info).toHaveBeenCalledWith('[BCO] hello');
    expect(logger.warn).toHaveBeenCalledWith('[BCO] careful');
    expect(logger.error).toHaveBeenCalledWith('[BCO] broken', expect.any(Error));
    for (const [, thisArg] of logger.calls) expect(thisArg).toBe(logger);
  });

  it('adds events for warnings, errors, and explicit events only', () => {
    const diag = createDiagnostics({ logger: makeLogger(), now: () => 5 });
    diag.info('not an event');
    diag.event('plain');
    diag.warn('watch out');
    diag.error('bad');
    const { events } = diag.snapshot();
    expect(events).toEqual([
      { time: 5, level: 'event', message: 'plain' },
      { time: 5, level: 'warn', message: 'watch out' },
      { time: 5, level: 'error', message: 'bad' },
    ]);
  });

  it('keeps only the newest events up to maxEvents', () => {
    const diag = createDiagnostics({ logger: makeLogger(), now: () => 1, maxEvents: 3 });
    for (let i = 0; i < 10; i++) diag.event(`e${i}`);
    const { events } = diag.snapshot();
    expect(events.map((e) => e.message)).toEqual(['e7', 'e8', 'e9']);
  });

  it('bounds the number of counter and state keys', () => {
    const diag = createDiagnostics({ logger: makeLogger(), maxKeys: 2 });
    diag.counter('a');
    diag.counter('b', 2);
    diag.counter('c');
    diag.counter('a', 4);
    diag.note('x', 1);
    diag.note('y', 2);
    diag.note('z', 3);
    const snap = diag.snapshot();
    expect(snap.counters).toEqual({ a: 5, b: 2 });
    expect(snap.state).toEqual({ x: 1, y: 2 });
  });

  it('sanitises non-finite counter deltas and clock failures', () => {
    const diag = createDiagnostics({ logger: makeLogger(), now: () => { throw new Error('clock'); } });
    diag.counter('a', Number.NaN);
    diag.event('x');
    const snap = diag.snapshot();
    expect(snap.counters.a).toBe(1);
    expect(snap.events[0].time).toBe(0);
  });

  it('returns detached copies from snapshot()', () => {
    const diag = createDiagnostics({ logger: makeLogger(), now: () => 7 });
    diag.counter('c');
    diag.note('obj', { nested: { value: 1 } });
    diag.event('kept');
    const first = diag.snapshot();
    first.counters.c = 99;
    first.state.obj.nested.value = 99;
    first.events[0].message = 'changed';
    first.events.push({ time: 0, level: 'x', message: 'injected' });
    const second = diag.snapshot();
    expect(second.counters.c).toBe(1);
    expect(second.state.obj.nested.value).toBe(1);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].message).toBe('kept');
  });

  it('ignores logger failures', () => {
    const logger = {
      info: () => { throw new Error('broken logger'); },
      warn: () => { throw new Error('broken logger'); },
      error: () => { throw new Error('broken logger'); },
    };
    const diag = createDiagnostics({ logger });
    expect(() => {
      diag.info('a');
      diag.warn('b');
      diag.error('c', new Error('d'));
    }).not.toThrow();
    expect(diag.snapshot().events).toHaveLength(2);
  });
});
