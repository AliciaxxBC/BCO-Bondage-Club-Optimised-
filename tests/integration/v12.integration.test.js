/**
 * Black-box v1.2 integration tests for the built dist/bco.user.js userscript.
 *
 * These tests run the real userscript bundle in the simulated Bondage Club R135 page
 * (JSDOM + official Mod SDK v1.2.0). The simulation is not the live game and has no
 * layout engine. They do not build the bundle; run them after `npm run build` once
 * specialist source changes are integrated.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  createSim,
  bootSim,
  ALICE_MEMBER_NUMBER,
  BOB_MEMBER_NUMBER,
} from '../helpers/bc-chat-sim.js';
import { BCO_LIMITS, BCO_VERSION } from '../../src/shared/constants.js';

let activeSims = [];

function track(sim) {
  activeSims.push(sim);
  return sim;
}

afterEach(() => {
  for (const sim of activeSims) sim.close();
  activeSims = [];
});

function countersOf(sim) {
  return sim.diagnostics()?.diagnostics?.counters || {};
}

function counterOf(sim, name) {
  return countersOf(sim)[name] || 0;
}

function noteOf(sim, name) {
  return sim.diagnostics()?.diagnostics?.state?.[name];
}

function bcoErrors(sim) {
  return sim.capture.error.filter((line) => line.includes('[BCO]'));
}

/** Patch the page clock before BCO boots so networking TTLs can be tested without waiting. */
function patchPageClock(sim) {
  const win = sim.window;
  const realNow = win.Date.now.bind(win.Date);
  const clock = { offset: 0 };
  win.Date.now = () => realNow() + clock.offset;
  return clock;
}

function saveRoomCharacters(sim) {
  return sim.window.ChatRoomCharacter.slice();
}

function reenterSimulatedRoom(sim, characters) {
  const win = sim.window;
  win.ChatRoomData = { Name: 'SimRoom', Character: [] };
  win.ChatRoomCharacter = characters.slice();
  win.ChatRoomDrawFocusList = [];
  win.ChatRoomTargetMemberNumber = -1;
}

function sendFrom(sim, sender, text, msgId, extra = {}) {
  return sim.sendMessage({ sender, text, msgId, ...extra });
}

describe('BCO v1.2 - hook registry and startup', () => {
  it('keeps seven modules and the expected hook set, without hooking ChatRoomSendChat or DialogInventoryBuild', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const diag = win.BCO.getDiagnostics();

    expect(diag.version).toBe(BCO_VERSION);
    expect(diag.modules.map((m) => m.id)).toEqual([
      'chat-retention',
      'memory',
      'rendering-text',
      'runtime',
      'networking',
      'menu-cache',
      'menu-preload',
    ]);
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);

    const requiredTargets = [
      'ChatRoomAppendChat',
      'ChatRoomMessageGetById',
      'ChatRoomScrollToReplyID',
      'ChatRoomClearAllElements',
      'ChatRoomLeave',
      'fragmentText',
      'GetWrapTextSize',
      'ServerSendQueueProcess',
      'ServerSend',
      'ChatRoomMessage',
      'ServerConnect',
      'ServerDisconnect',
      'ServerReconnecting',
      'AssetGetAllAppearanceForCharacter',
      'DialogInventorySort',
      'InventoryReplaceAppearance',
      'CharacterLoadEffect',
      'PoseRefresh',
    ];
    const hooks = Array.isArray(diag.hooks) ? diag.hooks : [];
    const targets = hooks.map((h) => h.target);
    expect(hooks).toHaveLength(18);
    expect(new Set(targets).size).toBe(targets.length);
    for (const target of requiredTargets) expect(targets).toContain(target);
    expect(targets).not.toContain('ChatRoomSendChat');
    expect(targets).not.toContain('DialogInventoryBuild');
    for (const hook of hooks) {
      expect(hook.owner).toBe('BCO');
      expect(hook.lifecycle).toBe('active');
    }
    const byTarget = Object.fromEntries(hooks.map((h) => [h.target, h]));
    expect(byTarget.ChatRoomAppendChat.module).toBe('chat-retention');
    expect(byTarget.ChatRoomAppendChat.priority).toBe(-10000);
    expect(byTarget.ChatRoomLeave.module).toBe('memory');
    expect(byTarget.ChatRoomLeave.priority).toBe(-100);
    expect(byTarget.ServerSendQueueProcess.module).toBe('runtime');
    expect(byTarget.ServerSendQueueProcess.priority).toBe(-10000);
    expect(byTarget.fragmentText.module).toBe('rendering-text');
    expect(byTarget.GetWrapTextSize.module).toBe('rendering-text');
    expect(byTarget.GetWrapTextSize.priority).toBe(0);
    expect(byTarget.ChatRoomMessage.module).toBe('networking');
    expect(byTarget.AssetGetAllAppearanceForCharacter.module).toBe('menu-cache');
    expect(byTarget.AssetGetAllAppearanceForCharacter.priority).toBe(0);
    expect(byTarget.DialogInventorySort.module).toBe('menu-cache');
    expect(byTarget.DialogInventorySort.priority).toBe(0);
    expect(byTarget.InventoryReplaceAppearance.module).toBe('menu-cache');
    expect(byTarget.InventoryReplaceAppearance.priority).toBe(0);
    expect(byTarget.CharacterLoadEffect.module).toBe('menu-cache');
    expect(byTarget.CharacterLoadEffect.priority).toBe(0);
    expect(byTarget.PoseRefresh.module).toBe('menu-cache');
    expect(byTarget.PoseRefresh.priority).toBe(0);

    const patching = win.bcModSdk.getPatchingInfo();
    for (const info of patching.values()) expect(info.patchedByMods).toEqual([]);
    const sendChatInfo = patching.get('ChatRoomSendChat');
    expect(sendChatInfo ? sendChatInfo.hookedByMods.includes('BCO') : false).toBe(false);
    expect(win.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO')).toHaveLength(1);

    // One concise startup line and no BCO errors.
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain(`v${BCO_VERSION} active: 7/7 modules.`);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);

    // Diagnostics remain bounded.
    expect(Object.keys(countersOf(sim)).length).toBeLessThanOrEqual(BCO_LIMITS.DIAGNOSTIC_KEYS);
    expect(sim.diagnostics().diagnostics.events.length).toBeLessThanOrEqual(BCO_LIMITS.DIAGNOSTIC_EVENTS);
  });
});

describe('BCO v1.2 - chat history regression fix', () => {
  it('leaves ChatRoomLastMessage untouched past 200 messages and keeps PageUp recall intact', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const input = doc.getElementById('InputChat');
    const history = win.ChatRoomLastMessage;

    for (let i = 0; i < 250; i++) {
      input.value = `keep-${i}`;
      win.ChatRoomSendChat();
    }

    expect(win.ChatRoomLastMessage).toBe(history);
    expect(history).toHaveLength(251);
    expect(history[0]).toBe('');
    expect(history[1]).toBe('keep-0');
    expect(history[200]).toBe('keep-199');
    expect(history[250]).toBe('keep-249');
    expect(win.ChatRoomLastMessageIndex).toBe(251);

    // R135 auto-punish items rely on the array length changing when the player speaks.
    const lastLen = history.length;
    input.value = 'auto-punish speech';
    win.ChatRoomSendChat();
    expect(history.length).toBe(lastLen + 1);
    expect(history[history.length - 1]).toBe('auto-punish speech');

    // Recall still reaches the newest entry and earlier entries.
    win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('auto-punish speech');
    for (let i = 0; i < 50; i++) win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('keep-200');
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.2 - chat fast paths, wrappers and archive ring', () => {
  it('keeps the newest 50 messages and recovers when an addon removes a rendered message', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const chatLog = sim.document.getElementById('TextAreaChatLog');

    for (let i = 0; i < 125; i++) {
      sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `message ${i}`, `m-${i}`);
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `m-${75 + k}`));
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(75);

    // External DOM removal while the pure-log fast path is active.
    const removed = sim.findRenderedMessageElement('m-75');
    expect(removed).toBeTruthy();
    removed.remove();
    expect(sim.countRenderedMessages()).toBe(49);

    // One new message fills the gap without a prune batch; the removed message is not archived.
    sendFrom(sim, ALICE_MEMBER_NUMBER, 'message 125', 'm-125');
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `m-${76 + k}`));
    expect(win.ChatRoomMessageGetById('m-75')).toBeNull();
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(75);

    // Subsequent appends resume normal retirement from the true oldest rendered node.
    for (let i = 126; i <= 150; i += 1) {
      sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `message ${i}`, `m-${i}`);
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `m-${101 + k}`));
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(100);
    const archived = win.ChatRoomMessageGetById('m-76');
    expect(archived).toBeTruthy();
    expect(archived.textContent).toContain('message 76');
    expect(win.ChatRoomMessageGetById('m-75')).toBeNull();
    expect(chatLog.isConnected).toBe(true);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('does not count, prune or archive addon wrappers appended to the chat log', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const chatLog = doc.getElementById('TextAreaChatLog');

    for (let i = 0; i < 100; i++) {
      sendFrom(sim, ALICE_MEMBER_NUMBER, `early ${i}`, `e-${i}`);
    }
    const wrapper = doc.createElement('div');
    wrapper.className = 'CRABS_wrapper addon-wrapper';
    const nested = doc.createElement('div');
    nested.className = 'ChatMessage CRABS_nested';
    nested.textContent = 'addon content';
    wrapper.appendChild(nested);
    chatLog.appendChild(wrapper);

    for (let i = 0; i < 50; i++) {
      sendFrom(sim, BOB_MEMBER_NUMBER, `wrap ${i}`, `w-${i}`);
    }

    expect(wrapper.isConnected).toBe(true);
    expect(wrapper.parentNode).toBe(chatLog);
    expect(nested.isConnected).toBe(true);
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `w-${k}`));
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(100);
    expect(win.BCO.searchChat('addon content')).toEqual([]);

    // Removing the wrapper lets the log become pure again without losing retention.
    wrapper.remove();
    for (let i = 0; i < 25; i++) {
      sendFrom(sim, ALICE_MEMBER_NUMBER, `after ${i}`, `a-${i}`);
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()[49]).toBe('a-24');
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('evicts the oldest ring records, keeps the newest duplicate msgId mapping and bounds search', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    for (let i = 0; i < 400; i++) {
      sendFrom(sim, ALICE_MEMBER_NUMBER, `dup ${i}`, 'dup');
    }
    for (let i = 0; i < 50; i++) {
      sendFrom(sim, BOB_MEMBER_NUMBER, `unique ${i}`, `uniq-${i}`);
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `uniq-${k}`));
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(300);

    const dupRecord = win.ChatRoomMessageGetById('dup');
    expect(dupRecord).toBeTruthy();
    expect(dupRecord.isConnected).toBe(false);
    expect(dupRecord.textContent).toContain('dup 399');
    expect(win.BCO.searchChat('dup 399').some((r) => r.archived && r.msgId === 'dup')).toBe(true);
    expect(win.BCO.searchChat('dup 99')).toEqual([]);
    expect(win.BCO.searchChat('dup 100').some((r) => r.content === 'dup 100')).toBe(true);

    // 50 more appends evict the 50 oldest duplicate records; the newest mapping must survive.
    for (let i = 0; i < 50; i++) {
      sendFrom(sim, ALICE_MEMBER_NUMBER, `extra ${i}`, `extra-${i}`);
    }
    expect(sim.moduleStats('chat-retention').archiveSize).toBe(300);
    const dupAfterEvict = win.ChatRoomMessageGetById('dup');
    expect(dupAfterEvict).toBeTruthy();
    expect(dupAfterEvict.textContent).toContain('dup 399');
    expect(counterOf(sim, 'chat.archiveEvicted')).toBe(150);

    // Search returns newest-first results across active and archived messages, bounded by the limit.
    const many = win.BCO.searchChat('e', { limit: 10 });
    expect(many).toHaveLength(10);
    expect(many[0].archived).toBe(false);
    expect(win.BCO.searchChat('e', { limit: 9999 }).length).toBeLessThanOrEqual(BCO_LIMITS.CHAT_SEARCH_RESULTS);
    expect(win.BCO.searchChat('', { limit: 5 })).toEqual([]);
    expect(win.BCO.searchChat(123)).toEqual([]);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('searches active messages newest-first, then archived records, and clamps limits', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    for (let i = 0; i < 125; i++) {
      sendFrom(sim, BOB_MEMBER_NUMBER, i % 2 === 0 ? `match ${i}` : `other ${i}`, `s-${i}`);
    }
    const limited = win.BCO.searchChat('match', { limit: 30 });
    expect(limited).toHaveLength(30);
    expect(limited[0]).toMatchObject({ content: 'match 124', archived: false });
    expect(limited[24]).toMatchObject({ content: 'match 76', archived: false });
    expect(limited[25]).toMatchObject({ content: 'match 74', archived: true });
    expect(win.BCO.searchChat('match', { limit: 0 })).toHaveLength(1);
    expect(win.BCO.searchChat('match', { limit: 0 })[0].content).toBe('match 124');
    expect(win.BCO.searchChat('match', { limit: 9999 })).toHaveLength(50);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('keeps the collapsed protected-only fast path valid and trims to 50 after programmatic and click uncollapse', async () => {
    const first = track(await bootSim());
    let win = first.window;
    let sep = first.addRoomSeparator('CollapsedA');
    first.collapseSeparator(sep);
    for (let i = 0; i < 100; i++) {
      sendFrom(first, BOB_MEMBER_NUMBER, `hidden ${i}`, `h-${i}`);
    }
    expect(first.countRenderedMessages()).toBe(100);
    expect(first.hiddenRenderedMessages()).toHaveLength(100);
    expect(first.separatorMessageCount(sep)).toBe(100);
    expect(first.moduleStats('chat-retention').archiveSize).toBe(0);
    expect(first.moduleStats('chat-retention').retired).toBe(0);

    // Programmatic uncollapse (not a click) must invalidate the cached collapsed state.
    win.ChatRoomSep.Uncollapse(sep);
    expect(first.isSeparatorCollapsed(sep)).toBe(false);
    expect(first.hiddenRenderedMessages()).toHaveLength(0);
    sendFrom(first, ALICE_MEMBER_NUMBER, 'after uncollapse', 'after-0');
    expect(first.countRenderedMessages()).toBe(50);
    expect(first.renderedMessageIds()).toEqual(
      Array.from({ length: 49 }, (_, k) => `h-${51 + k}`).concat('after-0'),
    );
    expect(first.moduleStats('chat-retention').archiveSize).toBe(51);
    expect(first.separatorMessageCount(sep)).toBe(0);

    // Clicking the collapse toggle to uncollapse a second section behaves the same way.
    const second = track(await bootSim());
    win = second.window;
    sep = second.addRoomSeparator('CollapsedB');
    second.collapseSeparator(sep);
    for (let i = 0; i < 75; i++) {
      sendFrom(second, BOB_MEMBER_NUMBER, `click hidden ${i}`, `c-${i}`);
    }
    expect(second.countRenderedMessages()).toBe(75);
    expect(second.hiddenRenderedMessages()).toHaveLength(75);
    sep.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(second.isSeparatorCollapsed(sep)).toBe(false);
    expect(second.hiddenRenderedMessages()).toHaveLength(0);
    sendFrom(second, ALICE_MEMBER_NUMBER, 'click after', 'click-after');
    expect(second.countRenderedMessages()).toBe(50);
    expect(second.renderedMessageIds()[49]).toBe('click-after');
    expect(second.moduleStats('chat-retention').archiveSize).toBe(26);
    expect(bcoErrors(first)).toEqual([]);
    expect(bcoErrors(second)).toEqual([]);
  });

  it('handles a new room separator while the previous section is collapsed', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const sep1 = sim.addRoomSeparator('One');
    sim.collapseSeparator(sep1);
    for (let i = 0; i < 60; i++) {
      sendFrom(sim, BOB_MEMBER_NUMBER, `h ${i}`, `h-${i}`);
    }
    expect(sim.separatorMessageCount(sep1)).toBe(60);

    // Creating a new separator is a player message for R135: it uncollapses sep1 first.
    const sep2 = sim.addRoomSeparator('Two');
    expect(win.ChatRoomSep.ActiveElem).toBe(sep2);
    expect(sim.isSeparatorCollapsed(sep1)).toBe(false);
    expect(sim.hiddenRenderedMessages()).toHaveLength(0);
    expect(sim.countRenderedMessages()).toBe(60);

    for (let i = 0; i < 15; i++) {
      sendFrom(sim, ALICE_MEMBER_NUMBER, `n ${i}`, `n-${i}`);
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual([
      ...Array.from({ length: 35 }, (_, k) => `h-${25 + k}`),
      ...Array.from({ length: 15 }, (_, k) => `n-${k}`),
    ]);
    expect(sim.separatorMessageCount(sep1)).toBe(0);
    expect(sep2.isConnected).toBe(true);
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.2 - networking lazy echo expiry', () => {
  it('expires emitted pending entries after the TTL on a later send without resending', async () => {
    const sim = track(createSim({ withSdk: true }));
    const clock = patchPageClock(sim);
    sim.loadBco();
    const bco = await sim.waitForBco();
    expect(bco?.status).toBe('active');
    const { window: win } = sim;
    win.ServerConnect();

    win.ServerSend('ChatRoomChat', { Content: 'ttl-1', Type: 'Chat', Dictionary: [] });
    expect(sim.state.emitted).toHaveLength(1);
    expect(counterOf(sim, 'net.chat.queued')).toBe(0);
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);

    clock.offset += BCO_LIMITS.NET_PENDING_CHAT_TTL_MS + 1000;
    win.ServerSend('ChatRoomChat', { Content: 'ttl-2', Type: 'Chat', Dictionary: [] });

    expect(sim.state.emitted.map((item) => item.args[0].Content)).toEqual(['ttl-1', 'ttl-2']);
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBe(1);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(0);
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);

    // A real echo still confirms the new entry; the expired one is never resent or confirmed.
    sim.receiveServerEcho(sim.state.emitted[1].args[0]);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(1);
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(0);
    expect(sim.state.emitted).toHaveLength(2);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('keeps queued entries without a MsgId, expires only emitted entries on stats, and adds no timers', async () => {
    const sim = track(createSim({ withSdk: true }));
    const clock = patchPageClock(sim);
    sim.loadBco();
    const bco = await sim.waitForBco();
    expect(bco?.status).toBe('active');
    const { window: win } = sim;

    // 15 sends: 14 emit immediately (gain MsgId), 1 stays queued without MsgId.
    for (let i = 0; i < 15; i++) {
      win.ServerSend('ChatRoomChat', { Content: `q-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(sim.state.emitted).toHaveLength(14);
    expect(win.ServerSendRateLimitQueue).toHaveLength(1);
    expect(counterOf(sim, 'net.chat.queued')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(15);

    // Network expiry must be lazy: no timer or interval is created.
    let timeouts = 0;
    let intervals = 0;
    const realSetTimeout = win.setTimeout.bind(win);
    const realSetInterval = win.setInterval.bind(win);
    win.setTimeout = (...args) => {
      timeouts += 1;
      return realSetTimeout(...args);
    };
    win.setInterval = (...args) => {
      intervals += 1;
      return realSetInterval(...args);
    };

    clock.offset += BCO_LIMITS.NET_PENDING_CHAT_TTL_MS + 1000;
    const stats1 = sim.moduleStats('networking');
    expect(stats1.echoTracking).toBe(true);
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBe(14);
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);

    // The queued payload is still queued and untouched: no resend, drop or reorder.
    expect(win.ServerSendRateLimitQueue).toHaveLength(1);
    expect(sim.state.emitted).toHaveLength(14);
    expect(win.ServerSendRateLimitQueue[0].args[0].Content).toBe('q-14');
    expect(
      Array.isArray(win.ServerSendRateLimitQueue[0].args[0].Dictionary) &&
        win.ServerSendRateLimitQueue[0].args[0].Dictionary.some((e) => e.Tag === 'MsgId'),
    ).toBe(false);

    // Repeated observation does not double count expired entries.
    sim.moduleStats('networking');
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBe(14);
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);
    expect(timeouts).toBe(0);
    expect(intervals).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('releases pending payload references on dispose', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    for (let i = 0; i < 3; i++) {
      win.ServerSend('ChatRoomChat', { Content: `dispose-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(noteOf(sim, 'net.chat.pending')).toBeGreaterThan(0);
    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    expect(noteOf(sim, 'net.chat.pending') || 0).toBe(0);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.2 - accelerated simulated long session', () => {
  it('keeps DOM, archive, hooks and diagnostics bounded across room cycles', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const characters = saveRoomCharacters(sim);
    const hookCount = win.BCO.getDiagnostics().hooks.length;
    const nodeCounts = [];
    let messageIndex = 0;

    for (let cycle = 0; cycle < 6; cycle++) {
      const sep = sim.addRoomSeparator(`Cycle${cycle}`);
      sim.collapseSeparator(sep);
      for (let i = 0; i < 60; i++) {
        sendFrom(sim, i % 3 === 0 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `cycle ${cycle} msg ${i}`, `c${cycle}-${messageIndex++}`);
      }
      expect(sim.hiddenRenderedMessages()).toHaveLength(60);
      expect(sim.separatorMessageCount(sep)).toBe(60);
      sep.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      for (let i = 0; i < 6; i++) {
        sendFrom(sim, ALICE_MEMBER_NUMBER, `cycle ${cycle} after ${i}`, `c${cycle}-after-${i}`);
      }
      if (cycle % 2 === 1) {
        win.ChatRoomLeave();
        expect(win.ChatRoomData).toBeNull();
        // 3 cached Online-* entries are below the v1.7.1 retention limit and
        // stay available for R135 CharacterLoadOnline reuse on re-entry.
        expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(3);
        reenterSimulatedRoom(sim, characters);
      }

      expect(sim.countRenderedMessages()).toBeLessThanOrEqual(
        BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES - 1,
      );
      expect(sim.hiddenRenderedMessages()).toHaveLength(0);
      expect(sim.restoredMessages()).toHaveLength(0);
      expect(sim.moduleStats('chat-retention').archiveSize).toBeLessThanOrEqual(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES);
      expect(win.BCO.getDiagnostics().hooks).toHaveLength(hookCount);
      expect(Object.keys(countersOf(sim)).length).toBeLessThanOrEqual(BCO_LIMITS.DIAGNOSTIC_KEYS);
      expect(sim.diagnostics().diagnostics.events.length).toBeLessThanOrEqual(BCO_LIMITS.DIAGNOSTIC_EVENTS);
      nodeCounts.push(sim.chatLogNodeCount());
    }

    expect(Math.max(...nodeCounts)).toBeLessThanOrEqual(Math.min(...nodeCounts) + 120);
    expect(sim.state.cacheClears.extendedItemRequirement).toBeGreaterThanOrEqual(3);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});
