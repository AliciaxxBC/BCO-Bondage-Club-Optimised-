import { describe, expect, it, vi } from 'vitest';
import { createQueuePumpSkipper } from '../../src/optimisations/runtime/index.js';

/**
 * Faithful deterministic model of R135 `Scripts/Server.js` (`ServerSend` and
 * `ServerSendQueueProcess`) used to prove that BCO's idle-pump skip never
 * changes emission order, rate limiting, duplicate sends or capacity checks.
 *
 * R135 facts modelled (Server.js:359-420):
 * - `ServerSendRateLimit = 14`, `ServerSendRateLimitInterval = 1200` ms.
 * - `ServerSend` pushes `{ Message, args }` and calls `ServerSendQueueProcess`
 *   directly ("Pump the queue manually to fight back against background tab
 *   throttling").
 * - `ServerSendQueueProcess` rebuilds `ServerSendRateLimitTimes` with entries
 *   younger than the interval, then shifts and emits queue items while the
 *   window has room, appending `Date.now()` per emitted message.
 * - Chat/Emote/Whisper `ChatRoomChat` payloads receive a `Tag: "MsgId"`
 *   dictionary entry only when they are emitted.
 */
function createR135QueueModel({ limit = 14, interval = 1200, clock }) {
  const queue = [];
  let times = [];
  let nextId = 1;
  const emitted = [];
  const emittedAt = [];

  function process() {
    times = times.filter((t) => clock.now - t < interval);
    while (times.length < limit && queue.length > 0) {
      const item = queue.shift();
      if (!item) continue;
      if (item.Message === 'ChatRoomChat') {
        const [data] = item.args;
        if (
          data &&
          ['Chat', 'Emote', 'Whisper'].includes(data.Type) &&
          (Array.isArray(data.Dictionary) || data.Dictionary === undefined)
        ) {
          data.Dictionary = data.Dictionary ?? [];
          data.Dictionary.push({ Tag: 'MsgId', MsgId: `msg-${nextId++}` });
        }
      }
      emitted.push(item);
      emittedAt.push(clock.now);
      times.push(clock.now);
    }
  }

  return {
    queue,
    get times() {
      return times;
    },
    emitted,
    emittedAt,
    process,
    send(message, ...args) {
      const item = { Message: message, args };
      queue.push(item);
      process();
    },
    snapshotTimes() {
      return times.slice();
    },
  };
}

function createFakeDiagnostics() {
  const counters = new Map();
  return {
    counter: vi.fn((name, delta = 1) => {
      counters.set(name, (counters.get(name) || 0) + delta);
    }),
    counters,
  };
}

/**
 * Wrap the model's process function the way the Mod SDK wraps a hooked
 * function: BCO's hook receives `(args, next)` where `next(args)` calls the
 * base game function with the same `this`.
 */
function createHookedPump(model) {
  const skipper = createQueuePumpSkipper({
    win: { ServerSendRateLimitQueue: model.queue },
    diagnostics: createFakeDiagnostics(),
  });
  let baseCalls = 0;
  const base = function baseServerSendQueueProcess() {
    baseCalls += 1;
    return model.process();
  };
  function pump() {
    const args = [];
    return skipper.hook.call({}, args, (nextArgs) => base.apply({}, nextArgs));
  }
  return {
    pump,
    skipper,
    get baseCalls() {
      return baseCalls;
    },
  };
}

function chatMessage(index) {
  return ['ChatRoomChat', { Type: 'Chat', Content: `message ${index}` }];
}

describe('R135 queue behaviour with BCO idle pump skip', () => {
  it('keeps FIFO order, rate limit and no duplicate sends across frames', () => {
    const clock = { now: 0 };
    const model = createR135QueueModel({ clock });
    const { pump } = createHookedPump(model);

    // 30 sends at t=0: base ServerSend pumps immediately each time.
    for (let i = 0; i < 30; i++) {
      model.send(...chatMessage(i));
    }
    expect(model.emitted).toHaveLength(14);
    expect(model.queue).toHaveLength(16);
    expect(model.emitted.map((item) => item.args[0].Content)).toEqual(
      Array.from({ length: 14 }, (_, i) => `message ${i}`),
    );

    // Just before the window expires nothing more may emit.
    clock.now = 1199;
    pump();
    expect(model.emitted).toHaveLength(14);
    expect(model.queue).toHaveLength(16);

    // When the window frees capacity, the next frame pump (queue non-empty ->
    // BCO delegates) emits the next 14 in order.
    clock.now = 1200;
    pump();
    expect(model.emitted).toHaveLength(28);
    expect(model.queue).toHaveLength(2);
    expect(model.emittedAt.slice(14)).toEqual(Array(14).fill(1200));

    // The last two wait for the next window and keep their order.
    clock.now = 2399;
    pump();
    expect(model.emitted).toHaveLength(28);
    clock.now = 2400;
    pump();
    expect(model.emitted).toHaveLength(30);
    expect(model.queue).toHaveLength(0);

    // Every sent message was emitted exactly once in send order.
    const sentOrder = Array.from({ length: 30 }, (_, i) => `message ${i}`);
    expect(model.emitted.map((item) => item.args[0].Content)).toEqual(sentOrder);
    // Timestamps were filtered on each real pump and hold at most the window limit.
    expect(model.times.every((t) => t === 2400 || t === 1200)).toBe(true);
    expect(model.times.length).toBeLessThanOrEqual(14);

    // MsgId was added exactly once per emitted chat message, only at emission,
    // and queued messages had none before emission.
    for (const item of model.emitted) {
      const entries = item.args[0].Dictionary.filter((entry) => entry.Tag === 'MsgId');
      expect(entries).toHaveLength(1);
    }
  });

  it('never exceeds the R135 window limit even when idle frames are skipped', () => {
    const clock = { now: 10000 };
    const model = createR135QueueModel({ clock, limit: 14, interval: 1200 });
    const { pump } = createHookedPump(model);

    for (let i = 0; i < 50; i++) model.send(...chatMessage(i));
    expect(model.emitted).toHaveLength(14);

    // 50 idle frames over 1.1 s: queue is non-empty, so BCO delegates each
    // frame and the faithful base re-filters timestamps; still rate limited.
    let emittedBefore = model.emitted.length;
    for (let f = 0; f < 50; f++) {
      clock.now = 10000 + f * 22;
      pump();
    }
    expect(model.emitted.length).toBe(emittedBefore);
    // At most 14 timestamps exist and all are within the window.
    expect(model.times.length).toBe(14);
    expect(model.times.every((t) => clock.now - t < 1200)).toBe(true);

    // Cross the window boundary: exactly 14 more emit, no burst over the cap.
    clock.now = 11200;
    pump();
    expect(model.emitted.length).toBe(28);
    expect(model.times.every((t) => t === 11200)).toBe(true);
  });

  it('skips only empty-queue pumps and leaves the base timestamp filtering intact', () => {
    const clock = { now: 0 };
    const model = createR135QueueModel({ clock });
    const { pump, skipper } = createHookedPump(model);

    // Empty queue: BCO returns undefined without calling the base function.
    const base = vi.fn(() => 'base-result');
    for (let i = 0; i < 5; i++) {
      expect(skipper.hook.call({}, [], base)).toBeUndefined();
    }
    expect(base).not.toHaveBeenCalled();
    expect(skipper.getStats()).toEqual({ skipped: 5, basePumps: 0, disposed: false });

    // Send 14 messages at t=0 (window full). Timestamps stay in the base's
    // private array; idle BCO-skipped frames do not need to filter them.
    for (let i = 0; i < 14; i++) model.send(...chatMessage(i));
    expect(model.emitted).toHaveLength(14);
    expect(model.times).toEqual(Array(14).fill(0));
    const timesBeforeIdle = model.snapshotTimes();

    clock.now = 5000;
    // Many empty-queue skipped frames at t=5000 must not touch the model.
    for (let i = 0; i < 20; i++) pump();
    expect(model.snapshotTimes()).toEqual(timesBeforeIdle);
    expect(model.emitted).toHaveLength(14);

    // The next real pump (queue non-empty) re-filters expired timestamps and
    // emits immediately; skipping idle pumps did not keep stale capacity.
    model.send(...chatMessage(14));
    expect(model.emitted).toHaveLength(15);
    expect(model.emitted[14].args[0].Content).toBe('message 14');
    expect(model.times).toEqual([5000]);
    expect(model.emittedAt[14]).toBe(5000);
  });

  it('emits queued messages at the ServerSend manual pump as soon as capacity exists', () => {
    const clock = { now: 0 };
    const model = createR135QueueModel({ clock });

    // Fill the window: 16 sends -> 14 emitted, 2 queued without MsgId.
    for (let i = 0; i < 16; i++) model.send(...chatMessage(i));
    expect(model.emitted).toHaveLength(14);
    expect(model.queue).toHaveLength(2);
    expect(model.queue[0].args[0].Dictionary).toBeUndefined();

    // No frame pumps happen (background-tab throttling). At t=1300 the game's
    // own ServerSend manual pump runs when a new message is sent: the expired
    // window frees capacity and all three queued messages emit in FIFO order.
    clock.now = 1300;
    model.send(...chatMessage(16));
    expect(model.queue).toHaveLength(0);
    expect(model.emitted).toHaveLength(17);
    expect(model.emitted.slice(14).map((item) => item.args[0].Content)).toEqual([
      'message 14',
      'message 15',
      'message 16',
    ]);
    expect(model.emittedAt.slice(14)).toEqual([1300, 1300, 1300]);
    for (const item of model.emitted.slice(14)) {
      expect(item.args[0].Dictionary).toEqual([{ Tag: 'MsgId', MsgId: expect.any(String) }]);
    }
  });

  it('BCO hook passes the base result through and propagates base errors unchanged', () => {
    const clock = { now: 0 };
    const model = createR135QueueModel({ clock });
    model.queue.push({ Message: 'Ping', args: [] });
    const skipper = createQueuePumpSkipper({ win: { ServerSendRateLimitQueue: model.queue } });

    const sentinel = { ok: true };
    const args = ['arg'];
    let receivedArgs = null;
    let receivedThis = null;
    const baseThis = { marker: 'base-this' };
    // The Mod SDK passes `next` as an arrow closure that preserves the base
    // function's `this`; mirror that shape here.
    const baseFn = function basePump() {
      receivedThis = this;
      return sentinel;
    };
    const result = skipper.hook.call({ marker: 'hook-this' }, args, (nextArgs) => {
      receivedArgs = nextArgs;
      return baseFn.apply(baseThis, nextArgs);
    });
    expect(result).toBe(sentinel);
    expect(receivedArgs).toBe(args);
    expect(receivedThis).toBe(baseThis);

    const boom = new Error('base process failed');
    expect(() =>
      skipper.hook.call({}, args, () => {
        throw boom;
      }),
    ).toThrow(boom);
    expect(skipper.getStats()).toEqual({ skipped: 0, basePumps: 2, disposed: false });
  });
});
