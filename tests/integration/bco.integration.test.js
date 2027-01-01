/**
 * Black-box integration tests for the built dist/bco.user.js userscript (v1.2).
 *
 * These tests run the real userscript bundle inside a simulated Bondage Club R135 page
 * (JSDOM) with the official Mod SDK v1.2.0. The simulation is not the live game and does
 * not include a layout engine. See tests/helpers/bc-chat-sim.js for the modelled behaviour.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import {
  ensureBuilt,
  bootSim,
  createSim,
  PROJECT_ROOT,
  PLAYER_MEMBER_NUMBER,
  ALICE_MEMBER_NUMBER,
  BOB_MEMBER_NUMBER,
} from '../helpers/bc-chat-sim.js';
import {
  BCO_VERSION,
  BCO_FULL_NAME,
  BCO_REPOSITORY,
  BCO_LIMITS,
} from '../../src/shared/constants.js';

const packageJson = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
const EXPECTED_MODULE_IDS = [
  'chat-retention',
  'memory',
  'rendering-text',
  'runtime',
  'networking',
  'menu-cache',
  'menu-preload',
];

let activeSims = [];

function track(sim) {
  activeSims.push(sim);
  return sim;
}

afterEach(() => {
  for (const sim of activeSims) sim.close();
  activeSims = [];
});

beforeAll(() => {
  ensureBuilt();
  if (packageJson.version !== BCO_VERSION) {
    throw new Error(`package.json version ${packageJson.version} != BCO_VERSION ${BCO_VERSION}`);
  }
}, 90000);

function bcoMessages(sim) {
  return [...sim.capture.log, ...sim.capture.info, ...sim.capture.warn, ...sim.capture.error].filter((line) =>
    line.includes('[BCO]'),
  );
}

function bcoWarnings(sim) {
  return sim.capture.warn.filter((line) => line.includes('[BCO]'));
}

function bcoErrors(sim) {
  return sim.capture.error.filter((line) => line.includes('[BCO]'));
}

function counterOf(sim, name) {
  const diag = sim.diagnostics();
  return diag && diag.diagnostics && diag.diagnostics.counters ? diag.diagnostics.counters[name] || 0 : 0;
}

function noteOf(sim, name) {
  const diag = sim.diagnostics();
  return diag && diag.diagnostics && diag.diagnostics.state ? diag.diagnostics.state[name] : undefined;
}

describe('BCO built userscript - registration and SDK integration', () => {
  it('registers once with the official Mod SDK, activates all seven modules and prints one startup line', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    expect(win.BCO).toBeTruthy();
    expect(win.BCO.status).toBe('active');
    expect(win.__BCO_LOADED__).toBe(true);
    expect(typeof win.BCO.searchChat).toBe('function');

    const diag = win.BCO.getDiagnostics();
    expect(diag.version).toBe(BCO_VERSION);
    expect(diag.status).toBe('active');
    expect(diag.modules.map((m) => m.id)).toEqual(EXPECTED_MODULE_IDS);
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);

    const registered = win.bcModSdk.getModsInfo();
    const bcoMods = registered.filter((m) => m.name === 'BCO');
    expect(bcoMods).toHaveLength(1);
    expect(bcoMods[0]).toMatchObject({
      name: 'BCO',
      fullName: BCO_FULL_NAME,
      version: BCO_VERSION,
      repository: BCO_REPOSITORY,
    });

    // The SDK must not have emitted alerts (its error/version warning channel).
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.warn.join('\n')).not.toMatch(/ModSDK|Mod SDK/);
    expect(sim.capture.error.join('\n')).not.toMatch(/ModSDK|Mod SDK/);

    // The SDK, not raw patching, must own the hooks. BCO must not use patchFunction.
    const patching = win.bcModSdk.getPatchingInfo();
    const hookedTargets = [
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
    for (const target of hookedTargets) {
      const info = patching.get(target);
      expect(info, `expected hook on ${target}`).toBeTruthy();
      expect(info.hookedByMods).toContain('BCO');
    }
    for (const info of patching.values()) {
      expect(info.patchedByMods).toEqual([]);
    }
    // v1.2 removed the sent-history trim hook: BCO must not hook ChatRoomSendChat.
    const sendChatInfo = patching.get('ChatRoomSendChat');
    expect(sendChatInfo ? sendChatInfo.hookedByMods.includes('BCO') : false).toBe(false);
    // v1.5.1 removes production preview warm-up: DialogInventoryBuild is not hooked.
    const buildInfo = patching.get('DialogInventoryBuild');
    expect(buildInfo ? buildInfo.hookedByMods.includes('BCO') : false).toBe(false);
    // v1.6.1 removes the input coalescer: the game handler runs with no BCO hook.
    const inputInfo = patching.get('ChatRoomChatInputChangeHandler');
    expect(inputInfo ? inputInfo.hookedByMods.includes('BCO') : false).toBe(false);

    // Exactly one concise startup info line with the seven-module count.
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines, `BCO info lines: ${JSON.stringify(infoLines)}`).toHaveLength(1);
    expect(infoLines[0]).toContain(`v${BCO_VERSION} active: 7/7 modules.`);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('exposes module public API through the frozen BCO handle', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(Object.isFrozen(win.BCO)).toBe(true);
    expect(Array.isArray(win.BCO.searchChat('nothing'))).toBe(true);
    expect(() => {
      win.BCO.searchChat = () => [];
    }).toThrow();
  });
});

describe('BCO built userscript - chat retention, lightweight records and history compatibility', () => {
  it('bounds the active chat display with batched prunes while preserving order and record-backed reply lookups', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const chatLog = doc.getElementById('TextAreaChatLog');

    expect(sim.countRenderedMessages()).toBe(0);

    for (let i = 0; i < 500; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `message ${i} ${'x'.repeat(40)}`,
        msgId: `m-${i}`,
      });
      if (i === 49) expect(sim.countRenderedMessages()).toBe(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
      if (i === 50) expect(sim.countRenderedMessages()).toBe(BCO_LIMITS.CHAT_ACTIVE_MESSAGES + 1);
      if (i === 73) {
        expect(sim.countRenderedMessages()).toBe(
          BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES - 1,
        );
      }
      if (i === 74) expect(sim.countRenderedMessages()).toBe(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
    }

    expect(sim.countRenderedMessages()).toBe(50);
    expect(chatLog.children.length).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(
      Array.from({ length: 50 }, (_, k) => `m-${450 + k}`),
    );

    // Active message: found in the normal DOM lookup.
    const activeMsg = win.ChatRoomMessageGetById('m-480');
    expect(activeMsg).toBeTruthy();
    expect(activeMsg.isConnected).toBe(true);
    expect(activeMsg.textContent).toContain('message 480');

    // Old message: retired from the active DOM but still resolvable from a lightweight record.
    const archivedMsg = win.ChatRoomMessageGetById('m-300');
    expect(archivedMsg).toBeTruthy();
    expect(archivedMsg.isConnected).toBe(false);
    expect(archivedMsg.textContent).toContain('message 300');
    expect(archivedMsg.querySelector('.ChatMessageName').textContent).toBe('Alice');
    expect(archivedMsg.querySelector('.chat-room-message-content').getAttribute('msgid')).toBe('m-300');
    // Lightweight: each lookup materialises a fresh detached element; no original DOM tree is kept.
    const archivedAgain = win.ChatRoomMessageGetById('m-300');
    expect(archivedAgain).not.toBe(archivedMsg);
    expect(archivedAgain.isConnected).toBe(false);

    const chatModule = sim.chatModule();
    expect(chatModule).toBeTruthy();
    expect(chatModule.stats.archiveSize).toBeLessThanOrEqual(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES);
    expect(chatModule.stats.archiveSize).toBe(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES);

    // Far older than the bounded archive: must not be retained forever.
    expect(win.ChatRoomMessageGetById('m-0')).toBeNull();

    // Replying to an archived message must still build a reply preview from the record.
    const replyDiv = sim.sendMessage({
      sender: ALICE_MEMBER_NUMBER,
      text: 'replying to an archived message',
      msgId: 'm-500',
      replyId: 'm-300',
    });
    const replyEl = replyDiv.querySelector('.chat-room-message-reply');
    expect(replyEl).toBeTruthy();
    expect(replyEl.textContent).toContain('Alice');
    expect(replyEl.textContent).toContain('message 300');
    expect(replyEl.textContent).not.toContain('No message found');

    // Reply metadata helpers still work against archived records.
    expect(win.ChatRoomMessageGetReplyName('m-300')).toBe('Alice');
    expect(win.ChatRoomMessageGetReplyContent('m-300')).toContain('message 300');
    expect(win.ChatRoomMessageGetType('m-300')).toBe('Chat');

    // Still bounded and ordered after the reply message. One append after a
    // batch prune sits above the target window until the next batch threshold.
    expect(sim.countRenderedMessages()).toBe(51);
    const ids = sim.renderedMessageIds();
    expect(ids[0]).toBe('m-450');
    expect(ids[50]).toBe('m-500');
    expect(chatLog.lastElementChild).toBe(replyDiv);

    // Setting a reply to an archived message resolves through the archive.
    win.ChatRoomMessageSetReply('m-300');
    expect(win.document.getElementById('InputChat').getAttribute('reply-id')).toBe('m-300');
    expect(win.document.querySelector('#chat-room-reply-indicator-text .button-label').textContent).toContain('Alice');
  });

  it('keeps reply data for archived whisper messages (type, data-sender, data-target, preview)', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;

    sim.sendMessage({
      sender: BOB_MEMBER_NUMBER,
      type: 'Whisper',
      target: PLAYER_MEMBER_NUMBER,
      text: 'archived whisper secret',
      msgId: 'whisper-old',
    });
    for (let i = 0; i < 100; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `later ${i}`, msgId: `later-${i}` });
    }

    const synthetic = win.ChatRoomMessageGetById('whisper-old');
    expect(synthetic).toBeTruthy();
    expect(synthetic.isConnected).toBe(false);
    expect(synthetic.classList.contains('ChatMessageWhisper')).toBe(true);
    expect(synthetic.getAttribute('data-sender')).toBe(String(BOB_MEMBER_NUMBER));
    expect(synthetic.getAttribute('data-target')).toBe(String(PLAYER_MEMBER_NUMBER));
    expect(win.ChatRoomMessageGetType('whisper-old')).toBe('Whisper');
    expect(win.ChatRoomMessageGetReplyName('whisper-old', true)).toBe('Bob');
    expect(win.ChatRoomMessageGetReplyContent('whisper-old')).toContain('archived whisper secret');

    win.ChatRoomMessageSetReply('whisper-old');
    const input = doc.getElementById('InputChat');
    expect(input.getAttribute('reply-id')).toBe('whisper-old');
    // Whisper reply handling in R135 prepares the /whisper target command for a message from another user.
    expect(input.value).toContain(`/whisper ${BOB_MEMBER_NUMBER}`);
    expect(doc.querySelector('#chat-room-reply-indicator-text .button-label').textContent).toContain('Bob');
  });

  it('preserves addon classes on archived message records without keeping the DOM node', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const sdk = win.bcModSdk;
    const addon = sdk.registerMod({
      name: 'ClassMarkerSim',
      fullName: 'Class marker simulation',
      version: '1.0.0-sim',
    });
    addon.hookFunction('ChatRoomMessageDisplay', 10, (args, next) => {
      const div = next(args);
      if (div && div.classList) div.classList.add('CRABS_mention_highlight');
      return div;
    });

    for (let i = 0; i < 80; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `marked ${i}`, msgId: `mark-${i}` });
    }
    const archived = win.ChatRoomMessageGetById('mark-10');
    expect(archived).toBeTruthy();
    expect(archived.isConnected).toBe(false);
    expect(archived.classList.contains('ChatMessage')).toBe(true);
    expect(archived.classList.contains('ChatMessageChat')).toBe(true);
    expect(archived.classList.contains('CRABS_mention_highlight')).toBe(true);
  });

  it('retires messages and orphaned separators normally when no separator is collapsed', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    const sep1 = sim.addRoomSeparator('FirstRoom');
    for (let i = 0; i < 100; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `first room ${i}`, msgId: `s-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sep1.isConnected).toBe(true);
    expect(win.ChatRoomSep.ActiveElem).toBe(sep1);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `s-${50 + k}`));

    const sep2 = sim.addRoomSeparator('SecondRoom');
    for (let i = 0; i < 75; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `second room ${i}`, msgId: `t-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sep2.isConnected).toBe(true);
    expect(win.ChatRoomSep.ActiveElem).toBe(sep2);
    expect(sep1.isConnected).toBe(false);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `t-${25 + k}`));
    expect(win.ChatRoomMessageGetById('s-70')).toBeTruthy();
  });
});

describe('BCO built userscript - collapsed room separators', () => {
  it('keeps messages in a collapsed active section, preserves counters and trims after uncollapse', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const chatLog = doc.getElementById('TextAreaChatLog');

    const sep1 = sim.addRoomSeparator('FirstRoom');
    for (let i = 0; i < 75; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `first ${i}`, msgId: `f-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `f-${25 + k}`));

    const sep2 = sim.addRoomSeparator('SecondRoom');
    expect(sim.isSeparatorCollapsed(sep2)).toBe(false);
    // Collapse through the real toggle button.
    sep2.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(sim.isSeparatorCollapsed(sep2)).toBe(true);

    for (let i = 0; i < 70; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `second ${i}`, msgId: `t-${i}` });
    }

    // All 70 messages of the collapsed section are retained and hidden; the header count is exact.
    // Protected messages do not consume the active window: the previous room's
    // 50 visible messages remain alongside the 70 hidden ones.
    expect(sim.countRenderedMessages()).toBe(120);
    expect(sim.hiddenRenderedMessages()).toHaveLength(70);
    expect(sim.visibleRenderedMessages()).toHaveLength(50);
    expect(sim.separatorMessageCount(sep2)).toBe(70);
    expect(sim.separatorHeader(sep2).dataset.messages).toBe('70');
    expect(sim.separatorHeader(sep2).textContent).toContain('70');
    expect(sep2.isConnected).toBe(true);
    expect(win.ChatRoomSep.ActiveElem).toBe(sep2);
    expect(sep1.isConnected).toBe(true);
    expect(sim.renderedMessageIds()).toEqual([
      ...Array.from({ length: 50 }, (_, k) => `f-${25 + k}`),
      ...Array.from({ length: 70 }, (_, k) => `t-${k}`),
    ]);
    // Nothing from the collapsed section was retired: the first message is still the active DOM node.
    expect(win.ChatRoomMessageGetById('t-0').isConnected).toBe(true);
    // The oldest previous-room message retired as the window filled before the collapse.
    expect(win.ChatRoomMessageGetById('f-20').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('f-20')).toBeTruthy();
    expect(win.ChatRoomMessageGetById('f-69').isConnected).toBe(true);

    // A player message uncollapses the active separator, clears the counter and stays visible.
    sim.sendMessage({ sender: PLAYER_MEMBER_NUMBER, text: 'player uncollapse', msgId: 'tp-1' });
    expect(sim.isSeparatorCollapsed(sep2)).toBe(false);
    expect(sim.separatorMessageCount(sep2)).toBe(0);
    expect(sim.hiddenRenderedMessages()).toHaveLength(0);
    expect(sim.visibleRenderedMessages()).toHaveLength(121);
    expect(sim.countRenderedMessages()).toBe(121);
    expect(win.ChatRoomMessageGetById('tp-1').isConnected).toBe(true);

    // The next append trims the now-unprotected section back to the active limit.
    sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: 'after uncollapse', msgId: 'after-1' });
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual([
      ...Array.from({ length: 48 }, (_, k) => `t-${22 + k}`),
      'tp-1',
      'after-1',
    ]);
    expect(sep2.isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('t-0')).toBeTruthy();
    expect(win.ChatRoomMessageGetById('t-0').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('t-22').isConnected).toBe(true);
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('protects a non-active collapsed section while the active room keeps its 50-message bound', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    const sepA = sim.addRoomSeparator('RoomA');
    for (let i = 0; i < 55; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `a ${i}`, msgId: `a-${i}` });
    }
    const sepB = sim.addRoomSeparator('RoomB');
    for (let i = 0; i < 20; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `b ${i}`, msgId: `b-${i}` });
    }
    // The first batch prune retires a-0..a-24; a-25..a-54 and b-0..b-19 remain.
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()[0]).toBe('a-25');
    expect(sim.renderedMessageIds()[49]).toBe('b-19');
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);

    // Collapse the older, non-active separator via its button. Only its own section (a-25..a-54) is hidden.
    sepA.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(sim.isSeparatorCollapsed(sepA)).toBe(true);
    expect(sim.hiddenRenderedMessages().map((el) => sim.msgIdOf(el))).toEqual(
      Array.from({ length: 30 }, (_, k) => `a-${25 + k}`),
    );
    expect(sim.isSeparatorCollapsed(sepB)).toBe(false);
    expect(win.ChatRoomSep.ActiveElem).toBe(sepB);

    for (let i = 0; i < 55; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `c ${i}`, msgId: `c-${i}` });
    }

    // The 30 protected RoomA messages do not consume RoomB's active window.
    expect(sim.isSeparatorCollapsed(sepA)).toBe(true);
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    expect(sim.hiddenRenderedMessages().map((el) => sim.msgIdOf(el))).toEqual(
      Array.from({ length: 30 }, (_, k) => `a-${25 + k}`),
    );
    const ids = sim.renderedMessageIds();
    expect(ids.filter((id) => id && id.startsWith('c-'))).toEqual(
      Array.from({ length: 50 }, (_, k) => `c-${5 + k}`),
    );
    expect(ids).toHaveLength(80);
    expect(win.ChatRoomMessageGetById('a-25').isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('b-0').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('b-0')).toBeTruthy();
    expect(win.ChatRoomMessageGetById('c-0').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('c-4').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('c-5').isConnected).toBe(true);

    // Uncollapsing RoomA reveals 30 more messages; nothing is pruned until the next append.
    sepA.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(sim.isSeparatorCollapsed(sepA)).toBe(false);
    expect(sim.hiddenRenderedMessages()).toHaveLength(0);
    expect(sim.countRenderedMessages()).toBe(80);

    sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: 'c 55', msgId: 'c-55' });
    expect(sim.countRenderedMessages()).toBe(50);
    // 80 unprotected + 1 new = 81; the oldest 31 (30 RoomA messages and c-5) are archived.
    expect(sim.renderedMessageIds()).toEqual(
      Array.from({ length: 50 }, (_, k) => `c-${6 + k}`),
    );
    expect(win.ChatRoomMessageGetById('a-25').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('a-25')).toBeTruthy();
    expect(win.ChatRoomMessageGetById('c-5').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('c-6').isConnected).toBe(true);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('keeps 50 active-room messages alongside more than 50 protected collapsed messages', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    const sepA = sim.addRoomSeparator('RoomA');
    const clickCollapse = (sep) =>
      sep.querySelector('.chat-room-sep-collapse').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    clickCollapse(sepA);
    expect(sim.isSeparatorCollapsed(sepA)).toBe(true);
    for (let i = 0; i < 70; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `a ${i}`, msgId: `a-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(70);
    expect(sim.hiddenRenderedMessages()).toHaveLength(70);
    expect(sim.separatorMessageCount(sepA)).toBe(70);

    // R135 treats a new room separator as a player message, so it uncollapses
    // the previous active separator. Collapsing the older section again gives a
    // non-active collapsed section with more than 50 protected messages.
    const sepB = sim.addRoomSeparator('RoomB');
    expect(sim.isSeparatorCollapsed(sepA)).toBe(false);
    expect(win.ChatRoomSep.ActiveElem).toBe(sepB);
    clickCollapse(sepA);
    expect(sim.isSeparatorCollapsed(sepA)).toBe(true);

    for (let i = 0; i < 5; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `b ${i}`, msgId: `b-${i}` });
    }
    expect(sim.renderedMessageIds()).toEqual([
      ...Array.from({ length: 70 }, (_, k) => `a-${k}`),
      ...Array.from({ length: 5 }, (_, k) => `b-${k}`),
    ]);
    expect(sim.countRenderedMessages()).toBe(75);
    expect(sim.hiddenRenderedMessages()).toHaveLength(70);
    expect(sim.visibleRenderedMessages()).toHaveLength(5);

    for (let i = 5; i < 75; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `b ${i}`, msgId: `b-${i}` });
    }
    // RoomB keeps its full 50-message active window; RoomA's 70 protected messages are extra.
    expect(sim.countRenderedMessages()).toBe(120);
    expect(sim.renderedMessageIds()).toEqual([
      ...Array.from({ length: 70 }, (_, k) => `a-${k}`),
      ...Array.from({ length: 50 }, (_, k) => `b-${25 + k}`),
    ]);
    expect(sim.visibleRenderedMessages()).toHaveLength(50);
    expect(sim.hiddenRenderedMessages()).toHaveLength(70);
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('a-0').isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('a-69').isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('b-0').isConnected).toBe(false);
    expect(win.ChatRoomMessageGetById('b-0')).toBeTruthy();
    expect(win.ChatRoomMessageGetById('b-25').isConnected).toBe(true);
    expect(win.ChatRoomMessageGetById('b-74').isConnected).toBe(true);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO built userscript - archived reply navigation', () => {
  it('restores one archived message temporarily when clicking the reply indicator', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const chatLog = doc.getElementById('TextAreaChatLog');

    for (let i = 0; i < 80; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `navigate ${i}`, msgId: `n-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(55);
    expect(win.ChatRoomMessageGetById('n-10').isConnected).toBe(false);

    win.ChatRoomMessageSetReply('n-10');
    const indicator = doc.getElementById('chat-room-reply-indicator-text');
    expect(doc.querySelector('#chat-room-reply-indicator-text .button-label').textContent).toContain('Alice');

    const nodeCountBefore = sim.chatLogNodeCount();
    indicator.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));

    const restored = sim.restoredMessages();
    expect(restored).toHaveLength(1);
    const node = restored[0];
    expect(node.getAttribute('data-bco-restored')).toBe('true');
    expect(node.classList.contains('bco-restored-message')).toBe(true);
    expect(node.classList.contains('ChatMessage')).toBe(true);
    expect(sim.msgIdOf(node)).toBe('n-10');
    expect(node.textContent).toContain('navigate 10');
    expect(chatLog.firstElementChild).toBe(node);
    expect(sim.countRenderedMessages()).toBe(55);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 55 }, (_, k) => `n-${25 + k}`));
    // Exactly one temporary node was added: its own elements and nothing else.
    expect(sim.chatLogNodeCount() - nodeCountBefore).toBe(node.querySelectorAll('*').length + 1);
    // The game's own scroll function ran on a connected target, not on a detached record node.
    const lastScroll = sim.state.scrollToReplyCalls[sim.state.scrollToReplyCalls.length - 1];
    expect(lastScroll).toEqual({ connected: true, msgId: 'n-10' });

    // Clicking for another archived message replaces the temporary node (never more than one).
    win.ChatRoomMessageSetReply('n-11');
    indicator.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(sim.restoredMessages()).toHaveLength(1);
    expect(sim.msgIdOf(sim.restoredMessages()[0])).toBe('n-11');
    expect(chatLog.firstElementChild).toBe(sim.restoredMessages()[0]);
    expect(sim.countRenderedMessages()).toBe(55);

    // The next normal chat append removes the temporary node before pruning, keeping the DOM bounded.
    sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: 'navigate 80', msgId: 'n-80' });
    expect(sim.restoredMessages()).toHaveLength(0);
    expect(sim.countRenderedMessages()).toBe(56);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 56 }, (_, k) => `n-${25 + k}`));
    expect(sim.capture.windowErrors).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
  });

  it('navigates from a reply preview button to an archived target', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;

    for (let i = 0; i < 80; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `preview ${i}`, msgId: `p-${i}` });
    }
    const replyDiv = sim.sendMessage({
      sender: BOB_MEMBER_NUMBER,
      text: 'reply to archived',
      msgId: 'p-80',
      replyId: 'p-20',
    });
    const preview = replyDiv.querySelector('.chat-room-message-reply');
    expect(preview).toBeTruthy();
    expect(preview.textContent).toContain('Alice');
    expect(preview.textContent).toContain('preview 20');

    const scrollsBefore = sim.state.scrollToReplyCalls.length;
    preview.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));

    const restored = sim.restoredMessages();
    expect(restored).toHaveLength(1);
    expect(sim.msgIdOf(restored[0])).toBe('p-20');
    expect(restored[0].isConnected).toBe(true);
    const newScrolls = sim.state.scrollToReplyCalls.slice(scrollsBefore);
    expect(newScrolls.length).toBeGreaterThanOrEqual(1);
    expect(newScrolls[0]).toEqual({ connected: true, msgId: 'p-20' });
    expect(sim.countRenderedMessages()).toBe(56);
    expect(doc.getElementById('TextAreaChatLog').firstElementChild).toBe(restored[0]);

    // No restore when the reply target is gone from both the DOM and the bounded archive.
    const input = doc.getElementById('InputChat');
    input.setAttribute('reply-id', 'never-existed');
    const indicator = doc.getElementById('chat-room-reply-indicator-text');
    const scrollsBeforeMissing = sim.state.scrollToReplyCalls.length;
    indicator.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(sim.restoredMessages()).toHaveLength(1); // previous restore is untouched by a missing target
    expect(sim.state.scrollToReplyCalls.length).toBe(scrollsBeforeMissing);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('removes a restored message on dispose', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    for (let i = 0; i < 75; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `dispose ${i}`, msgId: `d-${i}` });
    }
    win.ChatRoomMessageSetReply('d-5');
    sim.document.getElementById('chat-room-reply-indicator-text').dispatchEvent(
      new win.MouseEvent('click', { bubbles: true }),
    );
    expect(sim.restoredMessages()).toHaveLength(1);
    win.BCO.dispose();
    expect(sim.restoredMessages()).toHaveLength(0);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('rebinds archived reply navigation after PreserveChat=false recreates the chat wrapper', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    for (let i = 0; i < 60; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `before clear ${i}`, msgId: `bc-${i}` });
    }
    win.Player.ChatSettings.PreserveChat = false;
    win.ChatRoomClearAllElements();
    expect(doc.getElementById('chat-room-wrapper')).toBeNull();

    // R135 recreates the wrapper and indicator on the next chat entry.
    const wrapper = doc.createElement('div');
    wrapper.id = 'chat-room-wrapper';
    const chatDiv = doc.createElement('div');
    chatDiv.id = 'chat-room-div';
    const chatLog = doc.createElement('div');
    chatLog.id = 'TextAreaChatLog';
    chatLog.className = 'scroll-box';
    chatLog.setAttribute('role', 'log');
    const indicator = doc.createElement('div');
    indicator.id = 'chat-room-reply-indicator';
    indicator.hidden = true;
    const indicatorButton = doc.createElement('button');
    indicatorButton.id = 'chat-room-reply-indicator-text';
    const label = doc.createElement('span');
    label.className = 'button-label';
    indicatorButton.appendChild(label);
    indicator.appendChild(indicatorButton);
    const bottom = doc.createElement('div');
    bottom.id = 'chat-room-bot';
    const input = doc.createElement('textarea');
    input.id = 'InputChat';
    bottom.appendChild(input);
    chatDiv.append(chatLog, indicator, bottom);
    wrapper.appendChild(chatDiv);
    doc.body.appendChild(wrapper);

    for (let i = 0; i < 80; i++) {
      sim.sendMessage({ sender: ALICE_MEMBER_NUMBER, text: `after clear ${i}`, msgId: `ac-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(55);
    expect(win.ChatRoomMessageGetById('ac-10').isConnected).toBe(false);
    win.ChatRoomMessageSetReply('ac-10');
    indicatorButton.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));

    const restored = sim.restoredMessages();
    expect(restored).toHaveLength(1);
    expect(sim.msgIdOf(restored[0])).toBe('ac-10');
    expect(restored[0].isConnected).toBe(true);
    expect(sim.state.scrollToReplyCalls[sim.state.scrollToReplyCalls.length - 1]).toEqual({
      connected: true,
      msgId: 'ac-10',
    });
    expect(sim.capture.windowErrors).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
  });
});

describe('BCO built userscript - chat search API', () => {
  it('searches active messages and archived records without touching the DOM', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;

    for (let i = 0; i < 400; i++) {
      sim.sendMessage({
        sender: ALICE_MEMBER_NUMBER,
        text: `record-${String(i).padStart(4, '0')} common${i % 5 === 0 ? ' sparse' : ''}`,
        msgId: `sr-${i}`,
      });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()[0]).toBe('sr-350');
    // Archive holds records sr-50..sr-349; sr-10 was evicted.

    const before = {
      nodes: sim.chatLogNodeCount(),
      ids: sim.renderedMessageIds().join(','),
      log: sim.capture.log.length,
      info: sim.capture.info.length,
      warn: sim.capture.warn.length,
      error: sim.capture.error.length,
    };

    // Archived match.
    const archived = win.BCO.searchChat('record-0123');
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      msgId: 'sr-123',
      name: 'Alice',
      content: 'record-0123 common',
      archived: true,
    });
    expect(archived[0].time).toBe('12:00:00');
    expect(archived[0].nodeType).toBeUndefined();

    // Active match (newest first).
    const active = win.BCO.searchChat('record-0399');
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ msgId: 'sr-399', archived: false, name: 'Alice' });

    // Case-insensitive.
    expect(win.BCO.searchChat('RECORD-0399').map((entry) => entry.msgId)).toEqual(['sr-399']);

    // Evicted (older than the bounded archive and no longer rendered).
    expect(win.BCO.searchChat('record-0010')).toEqual([]);

    // Name search, newest first, default limit 20 (all 50 active messages match before archived ones).
    const byName = win.BCO.searchChat('alice');
    expect(byName).toHaveLength(20);
    expect(byName[0].msgId).toBe('sr-399');
    expect(byName[19].msgId).toBe('sr-380');
    expect(byName.every((entry) => entry.archived === false)).toBe(true);

    // Custom limit of 25 stays inside the 50 active messages (newest first).
    const activeOnly = win.BCO.searchChat('common', { limit: 25 });
    expect(activeOnly).toHaveLength(25);
    expect(activeOnly[0].msgId).toBe('sr-399');
    expect(activeOnly[24].msgId).toBe('sr-375');
    expect(activeOnly.every((entry) => entry.archived === false)).toBe(true);

    // Custom limit across active + archived: every 5th message has 'sparse'.
    // Active matches (newest first): sr-395, 390, ... 350 (10 matches), then archived sr-345, sr-340.
    const limited = win.BCO.searchChat('sparse', { limit: 12 });
    expect(limited).toHaveLength(12);
    expect(limited.map((entry) => entry.msgId)).toEqual([
      'sr-395', 'sr-390', 'sr-385', 'sr-380', 'sr-375',
      'sr-370', 'sr-365', 'sr-360', 'sr-355', 'sr-350',
      'sr-345', 'sr-340',
    ]);
    expect(limited.slice(0, 10).every((entry) => entry.archived === false)).toBe(true);
    expect(limited[10]).toMatchObject({ msgId: 'sr-345', archived: true });
    expect(limited[11]).toMatchObject({ msgId: 'sr-340', archived: true });

    // Limit clamp and invalid input.
    expect(win.BCO.searchChat('common', { limit: 1000 })).toHaveLength(BCO_LIMITS.CHAT_SEARCH_RESULTS);
    expect(win.BCO.searchChat('')).toEqual([]);
    expect(win.BCO.searchChat('   ')).toEqual([]);
    expect(win.BCO.searchChat(null)).toEqual([]);
    expect(win.BCO.searchChat(123)).toEqual([]);
    expect(win.BCO.searchChat('common', { limit: 0 })).toHaveLength(1);

    // Read-only: no DOM change, no restore, no console output.
    expect(sim.chatLogNodeCount()).toBe(before.nodes);
    expect(sim.renderedMessageIds().join(',')).toBe(before.ids);
    expect(sim.restoredMessages()).toHaveLength(0);
    expect(sim.capture.log.length).toBe(before.log);
    expect(sim.capture.info.length).toBe(before.info);
    expect(sim.capture.warn.length).toBe(before.warn);
    expect(sim.capture.error.length).toBe(before.error);
    expect(counterOf(sim, 'chat.searchCalls')).toBeGreaterThanOrEqual(7);
    expect(doc.getElementById('TextAreaChatLog').children.length).toBe(50);
  });
});

describe('BCO built userscript - addon coexistence', () => {
  it('coexists with CRABS-style and BCX-style ModSDK addons, including highlights, hover and hooks', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const sdk = win.bcModSdk;

    const crabs = sdk.registerMod({
      name: 'CRABSSim',
      fullName: 'CRABS-like compatibility simulation',
      version: '3.1.0.11-sim',
      repository: 'https://github.com/sin-1337/CRABS',
    });
    const bcx = sdk.registerMod({
      name: 'BCXSim',
      fullName: 'BCX-like compatibility simulation',
      version: '1.0.0-sim',
      repository: 'https://github.com/Jomshir98/bondage-club-extended',
    });

    const counts = {
      crabsDisplay: 0,
      crabsAppend: 0,
      crabsMessage: 0,
      crabsSend: 0,
      crabsServerSend: 0,
      bcxMessage: 0,
      bcxServerSend: 0,
      hover: 0,
    };
    let hoveredPlayer = null;

    // CRABS ChatManager: post-process the returned new message div at priority 10.
    crabs.hookFunction('ChatRoomMessageDisplay', 10, (args, next) => {
      const messageDiv = next(args);
      if (messageDiv && messageDiv.nodeType === 1) {
        messageDiv.classList.add('CRABS_mention_highlight');
        counts.crabsDisplay++;
      }
      return messageDiv;
    });
    // CRABS Orchestrator: pass-through beep filter at priority 10000.
    crabs.hookFunction('ChatRoomAppendChat', 10000, (args, next) => {
      counts.crabsAppend++;
      return next(args);
    });
    crabs.hookFunction('ChatRoomMessage', 10, (args, next) => {
      counts.crabsMessage++;
      return next(args);
    });
    crabs.hookFunction('ChatRoomSendChat', 10, (args, next) => {
      counts.crabsSend++;
      return next(args);
    });
    crabs.hookFunction('ServerSend', 10, (args, next) => {
      counts.crabsServerSend++;
      return next(args);
    });

    // BCX-like hooks.
    bcx.hookFunction('ChatRoomMessage', 10, (args, next) => {
      counts.bcxMessage++;
      return next(args);
    });
    bcx.hookFunction('ServerSend', 5, (args, next) => {
      counts.bcxServerSend++;
      return next(args);
    });

    // CRABS chat-log hover listeners operate on rendered .ChatMessage / .ChatMessageName nodes.
    const onMouseOver = (event) => {
      const target = event.target;
      const messageEl = target && target.closest ? target.closest('.ChatMessage') : null;
      const nameEl = target && target.closest ? target.closest('.ChatMessageName') : null;
      if (nameEl && messageEl) {
        hoveredPlayer = Number(messageEl.dataset.sender);
        counts.hover++;
      }
    };
    const onMouseOut = (event) => {
      const target = event.target;
      if (target && target.closest && target.closest('.ChatMessageName')) hoveredPlayer = null;
    };
    doc.addEventListener('mouseover', onMouseOver);
    doc.addEventListener('mouseout', onMouseOut);

    for (let i = 0; i < 120; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `coexist ${i}`,
        msgId: `c-${i}`,
      });
    }

    expect(sim.countRenderedMessages()).toBe(70);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 70 }, (_, k) => `c-${50 + k}`));
    expect(counts.crabsDisplay).toBe(120);
    expect(counts.crabsMessage).toBe(120);
    expect(counts.bcxMessage).toBe(120);
    expect(counts.crabsAppend).toBe(120);

    const rendered = sim.renderedMessages();
    for (const el of rendered) {
      expect(el.classList.contains('CRABS_mention_highlight')).toBe(true);
    }

    // Archived records keep their post-processed class, unmutated by BCO.
    const archivedOld = win.ChatRoomMessageGetById('c-20');
    expect(archivedOld).toBeTruthy();
    expect(archivedOld.isConnected).toBe(false);
    expect(archivedOld.classList.contains('CRABS_mention_highlight')).toBe(true);
    expect(win.ChatRoomMessageGetReplyContent('c-20')).toBe('coexist 20');

    // Hover works on a rendered message.
    const newest = rendered[rendered.length - 1];
    const nameEl = newest.querySelector('.ChatMessageName');
    nameEl.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true }));
    expect(hoveredPlayer).toBe(Number(newest.dataset.sender));
    expect(counts.hover).toBe(1);
    nameEl.dispatchEvent(new win.MouseEvent('mouseout', { bubbles: true }));
    expect(hoveredPlayer).toBeNull();

    // ChatRoomSendChat + ServerSend hooks from all mods run in the same chain.
    const input = doc.getElementById('InputChat');
    const before = {
      crabsSend: counts.crabsSend,
      crabsServerSend: counts.crabsServerSend,
      bcxServerSend: counts.bcxServerSend,
      serverHookSeen: sim.state.emitted.length,
    };
    input.value = 'coexist hello';
    win.ChatRoomSendChat();
    expect(counts.crabsSend).toBe(before.crabsSend + 1);
    expect(counts.crabsServerSend).toBe(before.crabsServerSend + 1);
    expect(counts.bcxServerSend).toBe(before.bcxServerSend + 1);
    expect(sim.state.emitted.length).toBe(before.serverHookSeen + 1);

    const patching = sdk.getPatchingInfo();
    expect(patching.get('ChatRoomAppendChat').hookedByMods).toEqual(expect.arrayContaining(['BCO', 'CRABSSim']));
    expect(patching.get('ChatRoomMessageDisplay').hookedByMods).toContain('CRABSSim');
    for (const info of patching.values()) {
      expect(info.patchedByMods).toEqual([]);
    }

    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('keeps the full sent history when a BCX-style command hook writes ChatRoomLastMessage at priority 10', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const sdk = win.bcModSdk;

    const bcx = sdk.registerMod({
      name: 'BCXCommandsSim',
      fullName: 'BCX-style command history simulation',
      version: '1.0.0-sim',
    });
    const state = { commands: 0, substituteBack: null };
    bcx.hookFunction('ChatRoomSendChat', 10, (args, next) => {
      const chat = doc.getElementById('InputChat');
      const msg = chat.value.trim();
      if (msg.startsWith('..')) {
        chat.value = msg.substring(1);
        state.substituteBack = chat.value;
      } else if (msg.startsWith('.')) {
        // BCX commands module: pushes history and returns WITHOUT calling next().
        win.ChatRoomLastMessage.push(msg);
        win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
        chat.value = '';
        state.commands += 1;
        return;
      }
      const result = next(args);
      if (
        state.substituteBack &&
        win.ChatRoomLastMessage.length > 0 &&
        win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1] === state.substituteBack
      ) {
        win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1] = `.${state.substituteBack}`;
      }
      state.substituteBack = null;
      return result;
    });

    const input = doc.getElementById('InputChat');
    for (let i = 0; i < 205; i++) {
      input.value = `fill-${i}`;
      win.ChatRoomSendChat();
    }
    // R135 starts with [''] and never trims. BCO v1.2 must not mutate ChatRoomLastMessage.
    expect(win.ChatRoomLastMessage).toHaveLength(206);
    expect(win.ChatRoomLastMessage[0]).toBe('');
    expect(win.ChatRoomLastMessage[1]).toBe('fill-0');
    expect(win.ChatRoomLastMessage[205]).toBe('fill-204');
    expect(win.ChatRoomLastMessageIndex).toBe(206);

    const sentBefore = sim.state.sentChat.length;
    const emittedBefore = sim.state.emitted.length;
    input.value = '.command-that-skips-base';
    win.ChatRoomSendChat();

    expect(state.commands).toBe(1);
    // Base ChatRoomSendChat was skipped by the command hook, so no chat was sent...
    expect(sim.state.sentChat.length).toBe(sentBefore);
    expect(sim.state.emitted.length).toBe(emittedBefore);
    // ...and the addon's own history entry is kept in full, with nothing silently trimmed.
    expect(win.ChatRoomLastMessage).toHaveLength(207);
    expect(win.ChatRoomLastMessage[1]).toBe('fill-0');
    expect(win.ChatRoomLastMessage[206]).toBe('.command-that-skips-base');
    expect(win.ChatRoomLastMessageIndex).toBe(207);

    // Lower-priority after-next mutation (BCX reverse substitution) is preserved in order.
    input.value = '..hello';
    win.ChatRoomSendChat();
    expect(win.ChatRoomLastMessage).toHaveLength(208);
    expect(win.ChatRoomLastMessage[207]).toBe('..hello');
    expect(win.ChatRoomLastMessageIndex).toBe(208);
    expect(sim.state.sentChat[sim.state.sentChat.length - 1]).toBe('.hello');

    // PageUp/PageDown recall reads every retained entry, including the sentinel at index 0.
    win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('..hello');
    win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('.command-that-skips-base');
    for (let i = 0; i < 205; i++) win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('fill-0');
    win.ChatRoomScrollHistory(true);
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(input.value).toBe('');
    win.ChatRoomScrollHistory(false);
    expect(win.ChatRoomLastMessageIndex).toBe(1);
    expect(input.value).toBe('fill-0');
    win.ChatRoomScrollHistory(false);
    expect(input.value).toBe('fill-1');
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO built userscript - rendering, runtime and memory', () => {
  it('runs the base chat input handler synchronously for every input event without deferral', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const input = doc.getElementById('InputChat');

    const before = sim.state.inputHandlerCalls;
    for (let i = 0; i < 5; i++) {
      input.value = `typing ${i}`;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      // The game handler ran before dispatch returned: no rAF deferral.
      expect(sim.state.inputHandlerCalls - before).toBe(i + 1);
    }
    expect(input.value).toBe('typing 4');
    expect(sim.rafPending()).toBe(0);
    const diag = win.BCO.getDiagnostics();
    expect(diag.hooks.find((hook) => hook.target === 'ChatRoomChatInputChangeHandler')).toBeUndefined();
  });

  it('leaves external chat input hooks and the base handler synchronous', async () => {
    const sim = track(createSim());
    const { window: win, document: doc } = sim;
    const addon = win.bcModSdk.registerMod({
      name: 'InputSim',
      fullName: 'Input hook compatibility simulation',
      version: '1.0.0-sim',
      repository: 'https://example.invalid/input-sim',
    });
    const order = [];
    addon.hookFunction('ChatRoomChatInputChangeHandler', 10, (args, next) => {
      order.push('addon');
      return next(args);
    });
    sim.loadBco();
    expect(await sim.waitForBco()).toBeTruthy();

    const input = doc.getElementById('InputChat');
    const before = sim.state.inputHandlerCalls;
    input.value = 'hello addon';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));

    // The external hook and the base handler both ran synchronously in the event.
    expect(order).toEqual(['addon']);
    expect(sim.state.inputHandlerCalls - before).toBe(1);
    expect(input.value).toBe('hello addon');
    expect(sim.rafPending()).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('memoises fragmentText wrap results per font/text/width with a bounded cache', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    // R135 MainCanvas is a global lexical binding, not a window property.
    expect(win.MainCanvas).toBeUndefined();
    expect(sim.evalInWindow('typeof MainCanvas')).toBe('object');

    sim.setMainCanvasFont('12px Arial');
    const text = 'the quick brown fox jumps over the lazy dog again and again';
    const width = 140;

    const baseBefore = sim.state.fragmentTextBaseCalls;
    const measureBefore = sim.state.measureTextCalls;
    const first = win.fragmentText(text, width);
    expect(Array.isArray(first)).toBe(true);
    expect(first.length).toBeGreaterThan(1);
    expect(sim.state.fragmentTextBaseCalls - baseBefore).toBe(1);
    const measureAfterFirst = sim.state.measureTextCalls - measureBefore;
    expect(measureAfterFirst).toBeGreaterThan(1);

    // Cache hit: same lines, fresh array, no base call, no measureText work.
    const second = win.fragmentText(text, width);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(sim.state.fragmentTextBaseCalls - baseBefore).toBe(1);
    expect(sim.state.measureTextCalls - measureBefore).toBe(measureAfterFirst);

    const statsAfterHit = sim.moduleStats('rendering-text');
    expect(statsAfterHit.hookRegistered).toBe(true);
    expect(statsAfterHit.misses).toBe(1);
    expect(statsAfterHit.hits).toBe(1);
    expect(statsAfterHit.cacheSize).toBe(1);
    expect(statsAfterHit.cacheLimit).toBe(BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);

    // A font change is a miss: wrapping must never reuse another font's measurements.
    sim.setMainCanvasFont('24px Arial');
    const bigFont = win.fragmentText(text, width);
    expect(bigFont).toEqual(first); // width is measured in characters (7 px each) in this simulation
    expect(sim.state.fragmentTextBaseCalls - baseBefore).toBe(2);
    expect(sim.moduleStats('rendering-text').misses).toBe(2);

    // Width and text changes are misses too.
    sim.setMainCanvasFont('12px Arial');
    win.fragmentText(text, width + 20);
    win.fragmentText(`${text} extra`, width);
    expect(sim.state.fragmentTextBaseCalls - baseBefore).toBe(4);

    const stats = sim.moduleStats('rendering-text');
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(4);
    expect(stats.cacheSize).toBe(4);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('skips idle ServerSendQueueProcess base calls while the outgoing queue is empty', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    // Idle game frames: queue empty -> BCO returns without calling the base function.
    sim.state.serverQueueProcessCalls = 0;
    for (let i = 0; i < 100; i++) win.ServerSendQueueProcess();
    expect(sim.state.serverQueueProcessCalls).toBe(0);
    const runtimeStats = sim.moduleStats('runtime');
    expect(runtimeStats.hookRegistered).toBe(true);
    expect(runtimeStats.skipped).toBe(100);
    expect(runtimeStats.basePumps).toBe(0);
    expect(counterOf(sim, 'runtime.idlePumpsSkipped')).toBe(100);

    // A real send queues a message: the base pump runs once and emits it with a MsgId.
    const result = win.ServerSend('ChatRoomChat', { Content: 'pump me', Type: 'Chat', Dictionary: [] });
    expect(result).toBeUndefined();
    expect(sim.state.serverQueueProcessCalls).toBe(1);
    expect(sim.state.emitted).toHaveLength(1);
    expect(sim.state.emitted[0].args[0].Dictionary).toEqual([
      { Tag: 'MsgId', MsgId: 'sim-out-msg-1' },
    ]);
    expect(sim.moduleStats('runtime').basePumps).toBe(1);

    // Idle frames after the queue drained are skipped again.
    for (let i = 0; i < 5; i++) win.ServerSendQueueProcess();
    expect(sim.state.serverQueueProcessCalls).toBe(1);
    expect(sim.moduleStats('runtime').skipped).toBe(105);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('does not trim ChatRoomLastMessage and preserves auto-punish length checks and PageUp state', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const input = doc.getElementById('InputChat');

    for (let i = 0; i < 300; i++) {
      input.value = `hist-${i}`;
      win.ChatRoomSendChat();
      if (i === 205) {
        // R135 auto-punish items rely on the array length changing for new speech.
        expect(win.ChatRoomLastMessage.length).toBeGreaterThan(200);
      }
    }

    expect(sim.state.sentChat).toHaveLength(300);
    const history = win.ChatRoomLastMessage;
    expect(Array.isArray(history)).toBe(true);
    // R135 initialises the array as [''] and appends one entry per sent input. BCO must not mutate it.
    expect(history).toHaveLength(301);
    expect(history[0]).toBe('');
    expect(history[1]).toBe('hist-0');
    expect(history[200]).toBe('hist-199');
    expect(history[300]).toBe('hist-299');
    expect(Number.isInteger(win.ChatRoomLastMessageIndex)).toBe(true);
    expect(win.ChatRoomLastMessageIndex).toBe(history.length);

    // PropertyAutoPunishDetectSpeech-style check: a new player message changes length and is readable.
    const lastMessageLen = history.length;
    input.value = 'punish me';
    win.ChatRoomSendChat();
    expect(history.length).toBe(lastMessageLen + 1);
    expect(history[history.length - 1]).toBe('punish me');
    expect(history.length === lastMessageLen).toBe(false);

    // PageUp/PageDown recall works across the full history.
    win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('punish me');
    win.ChatRoomScrollHistory(true);
    expect(input.value).toBe('hist-299');
    win.ChatRoomScrollHistory(false);
    expect(input.value).toBe('punish me');
    expect(history.length).toBe(302);
    expect(sim.capture.alerts).toEqual([]);
  });

  it('bounds retained Online-* characters and clears unbounded game memo caches on room leave', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(3);
    expect(win.Character.some((c) => c.AccountName === 'NPC-Maid')).toBe(true);
    expect(sim.state.cacheClears).toEqual({
      drawingTextSize: 0,
      rectFitIntoRect: 0,
      extendedItemRequirement: 0,
    });

    // A normal leave within the limit keeps cached Online-* entries for
    // R135 CharacterLoadOnline reuse on re-entry.
    win.ChatRoomLeave();

    expect(win.ChatRoomData).toBeNull();
    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(3);
    expect(win.Character.some((c) => c.AccountName === 'NPC-Maid')).toBe(true);
    expect(sim.state.leaves).toBe(1);
    expect(sim.state.cacheClears).toEqual({
      drawingTextSize: 1,
      rectFitIntoRect: 1,
      extendedItemRequirement: 1,
    });
    expect(counterOf(sim, 'memory.memoCachesCleared')).toBe(3);
    expect(counterOf(sim, 'memory.onlineCharactersReleased')).toBe(0);

    // A normal leave above the limit releases all Online-* entries via the base function.
    for (let i = 0; i < BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT; i++) {
      win.Character.push({ ID: 3000 + i, MemberNumber: 3000 + i, Name: `P${i}`, AccountName: `Online-extra-${i}` });
    }
    const cachedOnline = win.Character.filter((c) => c.AccountName.startsWith('Online-')).length;
    expect(cachedOnline).toBe(BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT + 3);
    win.ChatRoomData = { Name: 'Second', Character: [] };
    win.ChatRoomLeave();
    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(0);
    expect(win.Character.some((c) => c.AccountName === 'NPC-Maid')).toBe(true);
    expect(sim.state.leaves).toBe(2);
    expect(sim.state.cacheClears).toEqual({
      drawingTextSize: 2,
      rectFitIntoRect: 2,
      extendedItemRequirement: 2,
    });
    expect(counterOf(sim, 'memory.onlineCharactersReleased')).toBe(cachedOnline);

    // Hard leave path (base game already clears characters) keeps working and also clears caches.
    win.ChatRoomData = { Name: 'Again', Character: [] };
    win.Character = [
      { ID: 2001, MemberNumber: 2001, Name: 'Alice', AccountName: 'Online-1' },
      { ID: 9000, MemberNumber: 0, Name: 'Maid', AccountName: 'NPC-Maid' },
    ];
    expect(() => win.ChatRoomLeave(true)).not.toThrow();
    expect(sim.state.leaves).toBe(3);
    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(0);
    expect(sim.state.cacheClears).toEqual({
      drawingTextSize: 3,
      rectFitIntoRect: 3,
      extendedItemRequirement: 3,
    });
    // Hard exits use the base cleanup; BCO adds no release count.
    expect(counterOf(sim, 'memory.onlineCharactersReleased')).toBe(cachedOnline);
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO built userscript - networking reliability diagnostics', () => {
  it('observes rate-limit bursts without changing traffic and warns once per episode', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const warningsBefore = bcoWarnings(sim).length;

    for (let i = 0; i < 40; i++) {
      win.ServerSend('ChatRoomChat', { Content: `burst-${i}`, Type: 'Chat', Dictionary: [] });
    }

    expect(sim.state.emitted).toHaveLength(14);
    expect(win.ServerSendRateLimitQueue).toHaveLength(26);
    expect(sim.state.emitted.map((item) => item.args[0].Content)).toEqual(
      Array.from({ length: 14 }, (_, i) => `burst-${i}`),
    );

    const warningsAfterBurst = bcoWarnings(sim).slice(warningsBefore);
    expect(warningsAfterBurst, `warnings: ${JSON.stringify(warningsAfterBurst)}`).toHaveLength(1);
    expect(warningsAfterBurst[0]).toMatch(/rate limit|queue/i);

    // More sends while the queue is still saturated must not spam warnings or add traffic.
    for (let i = 0; i < 5; i++) {
      win.ServerSend('ChatRoomChat', { Content: `more-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(bcoWarnings(sim).slice(warningsBefore)).toHaveLength(1);
    expect(sim.state.emitted).toHaveLength(14);
    expect(win.ServerSendRateLimitQueue).toHaveLength(31);

    // Advance the game's rate-limit window: the game drains the queue in order.
    sim.advanceRateLimitWindow();
    sim.advanceRateLimitWindow();
    sim.advanceRateLimitWindow();
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);
    expect(sim.state.emitted).toHaveLength(45);
    expect(sim.state.emitted.slice(14).map((item) => item.args[0].Content)).toEqual([
      ...Array.from({ length: 26 }, (_, i) => `burst-${14 + i}`),
      ...Array.from({ length: 5 }, (_, i) => `more-${i}`),
    ]);

    // Let the previous window age out completely, then start a fresh saturation episode.
    sim.advanceRateLimitWindow();
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);
    expect(sim.state.emitted).toHaveLength(45);

    // A new saturation episode produces exactly one new warning.
    for (let i = 0; i < 40; i++) {
      win.ServerSend('ChatRoomChat', { Content: `second-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(sim.state.emitted).toHaveLength(45 + 14);
    expect(win.ServerSendRateLimitQueue).toHaveLength(26);
    expect(bcoWarnings(sim).slice(warningsBefore)).toHaveLength(2);
  });

  it('warns once when the connection drops with queued outgoing messages and sends nothing extra', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    win.ServerConnect();
    expect(sim.state.connects).toBe(1);

    for (let i = 0; i < 40; i++) {
      win.ServerSend('ChatRoomChat', { Content: `queued-${i}`, Type: 'Chat', Dictionary: [] });
    }
    const emittedBefore = sim.state.emitted.length;
    const queueBefore = win.ServerSendRateLimitQueue.length;
    const warningsBefore = bcoWarnings(sim).length;

    win.ServerDisconnect();

    expect(sim.state.disconnects).toBe(1);
    expect(sim.state.emitted.length).toBe(emittedBefore);
    expect(win.ServerSendRateLimitQueue.length).toBe(queueBefore);
    const newWarnings = bcoWarnings(sim).slice(warningsBefore);
    expect(newWarnings, `warnings: ${JSON.stringify(newWarnings)}`).toHaveLength(1);
    expect(newWarnings[0]).toMatch(/disconnect|connection|queued|pending/i);

    // Reconnect observation must not throw or send anything.
    win.ServerConnect();
    expect(sim.state.connects).toBe(2);
    expect(sim.state.emitted.length).toBe(emittedBefore);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
  });

  it('tracks echo confirmations for outbound chat without logging per message or sending extra traffic', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    win.ServerConnect();

    const warningsBefore = bcoWarnings(sim).length;
    const infoBefore = sim.capture.info.length;
    const errorBefore = sim.capture.error.length;
    const logBefore = sim.capture.log.length;

    const input = doc.getElementById('InputChat');
    input.value = 'echo one';
    win.ChatRoomSendChat();
    expect(sim.state.emitted).toHaveLength(1);
    const payload = sim.state.emitted[0].args[0];
    const msgId = payload.Dictionary.find((entry) => entry.Tag === 'MsgId').MsgId;
    expect(msgId).toBe('sim-out-msg-1');
    expect(counterOf(sim, 'net.chat.queued')).toBe(0);
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);

    // The server echo (own sender, same Dictionary/MsgId) confirms the message.
    const emittedBeforeEcho = sim.state.emitted.length;
    const echoDiv = sim.receiveServerEcho(payload);
    expect(echoDiv).toBeTruthy();
    expect(sim.msgIdOf(echoDiv)).toBe(msgId);
    expect(sim.state.emitted.length).toBe(emittedBeforeEcho);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(0);

    // Unknown MsgIds and other senders are ignored.
    win.ChatRoomMessage({
      Sender: PLAYER_MEMBER_NUMBER,
      Type: 'Chat',
      Content: 'unknown own',
      Dictionary: [{ Tag: 'MsgId', MsgId: 'not-ours' }],
    });
    win.ChatRoomMessage({
      Sender: ALICE_MEMBER_NUMBER,
      Type: 'Chat',
      Content: 'other sender',
      Dictionary: [{ Tag: 'MsgId', MsgId: msgId }],
    });
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(0);

    // R135 displays whispers to other members locally (no server echo), so they
    // are not tracked. A self-whisper is echoed by the server and is tracked.
    win.ServerSend('ChatRoomChat', {
      Sender: PLAYER_MEMBER_NUMBER,
      Target: ALICE_MEMBER_NUMBER,
      Content: 'to Alice',
      Type: 'Whisper',
      Dictionary: [],
    });
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(0);
    win.ServerSend('ChatRoomChat', {
      Sender: PLAYER_MEMBER_NUMBER,
      Target: PLAYER_MEMBER_NUMBER,
      Content: 'to self',
      Type: 'Whisper',
      Dictionary: [],
    });
    expect(noteOf(sim, 'net.chat.pending')).toBe(1);
    const selfWhisperPayload = sim.state.emitted[sim.state.emitted.length - 1].args[0];
    sim.receiveServerEcho(selfWhisperPayload);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(2);
    expect(noteOf(sim, 'net.chat.pending')).toBe(0);

    // No per-confirmation console output.
    expect(bcoWarnings(sim).length).toBe(warningsBefore);
    expect(sim.capture.info.length).toBe(infoBefore);
    expect(sim.capture.error.length).toBe(errorBefore);
    expect(sim.capture.log.length).toBe(logBefore);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('tracks queued chat payloads until they emit, evicts old pending entries and warns once on pending-only disconnect', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    win.ServerConnect();

    // 20 sends: 14 emit immediately (get MsgId), 6 stay queued without MsgId.
    for (let i = 0; i < 20; i++) {
      win.ServerSend('ChatRoomChat', { Content: `q-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(sim.state.emitted).toHaveLength(14);
    expect(win.ServerSendRateLimitQueue).toHaveLength(6);
    expect(counterOf(sim, 'net.chat.queued')).toBe(6);
    expect(noteOf(sim, 'net.chat.pending')).toBe(20);

    // Echo for an immediately emitted message confirms it.
    sim.receiveServerEcho(sim.state.emitted[0].args[0]);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(19);

    // Advance the rate-limit window: the queued payloads are emitted and gain MsgIds.
    sim.advanceRateLimitWindow();
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);
    expect(sim.state.emitted).toHaveLength(20);
    const queuedPayload = sim.state.emitted[15].args[0];
    expect(Array.isArray(queuedPayload.Dictionary)).toBe(true);
    expect(queuedPayload.Dictionary.some((entry) => entry.Tag === 'MsgId')).toBe(true);

    // Echo for the previously queued message also confirms it.
    sim.receiveServerEcho(queuedPayload);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(2);
    expect(noteOf(sim, 'net.chat.pending')).toBe(18);

    // Fill pending beyond the bound: oldest unconfirmed entries are evicted and counted.
    for (let i = 0; i < 20; i++) {
      win.ServerSend('ChatRoomChat', { Content: `more-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(noteOf(sim, 'net.chat.pending')).toBe(BCO_LIMITS.NET_PENDING_CHAT_MAX);
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBeGreaterThanOrEqual(6);

    // Pending-only disconnect (empty queue, messages still awaiting echo) warns exactly once.
    // First drain the queue so only pending confirmations remain.
    sim.advanceRateLimitWindow();
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);
    const pendingBefore = noteOf(sim, 'net.chat.pending');
    expect(pendingBefore).toBeGreaterThan(0);
    const emittedBefore = sim.state.emitted.length;
    const warningsBefore = bcoWarnings(sim).length;

    win.ServerDisconnect();

    const newWarnings = bcoWarnings(sim).slice(warningsBefore);
    expect(newWarnings, `warnings: ${JSON.stringify(newWarnings)}`).toHaveLength(1);
    expect(newWarnings[0]).toMatch(/disconnect|connection|queued|pending|confirmation|awaiting/i);
    expect(sim.state.emitted.length).toBe(emittedBefore);
    expect(noteOf(sim, 'net.chat.pending')).toBe(pendingBefore);

    // Reconnect does not resend anything or drop pending entries; a late echo can still confirm.
    win.ServerConnect();
    expect(sim.state.emitted.length).toBe(emittedBefore);
    expect(noteOf(sim, 'net.chat.pending')).toBe(pendingBefore);
    const remainingPayload = sim.state.emitted[sim.state.emitted.length - 1].args[0];
    const confirmedBeforeLateEcho = counterOf(sim, 'net.chat.confirmed');
    sim.receiveServerEcho(remainingPayload);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(confirmedBeforeLateEcho + 1);
    expect(noteOf(sim, 'net.chat.pending')).toBe(pendingBefore - 1);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('does not produce false unconfirmed counts when ChatRoomMessage is unavailable', async () => {
    const sim = track(createSim());
    delete sim.window.ChatRoomMessage;
    sim.loadBco();
    const bco = await sim.waitForBco();
    expect(bco).toBeTruthy();
    expect(bco.status).toBe('active');
    expect(sim.diagnostics().modules.filter((m) => m.status !== 'active')).toEqual([]);

    for (let i = 0; i < 40; i++) {
      sim.window.ServerSend('ChatRoomChat', { Content: `no-echo-${i}`, Type: 'Chat', Dictionary: [] });
    }
    expect(counterOf(sim, 'net.chat.unconfirmed')).toBe(0);
    expect(counterOf(sim, 'net.chat.confirmed')).toBe(0);
    expect(noteOf(sim, 'net.chat.pending') || 0).toBe(0);
    expect(counterOf(sim, 'hooks.skipped')).toBeGreaterThan(0);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO built userscript - graceful failure and duplicate protection', () => {
  it('still loads and bounds chat when optional game functions are missing', async () => {
    const sim = track(createSim({ withOptionalFunctions: false }));
    sim.loadBco();
    const bco = await sim.waitForBco();
    expect(bco).toBeTruthy();
    expect(bco.status).toBe('active');

    const diag = bco.getDiagnostics();
    expect(diag.modules.map((m) => m.id)).toEqual(EXPECTED_MODULE_IDS);
    expect(diag.modules.filter((m) => m.status === 'failed')).toEqual([]);

    // Chat still flows through ChatRoomMessageDisplay -> ChatRoomAppendChat.
    for (let i = 0; i < 120; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `fallback ${i}`, msgId: `g-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(70);
    const ids = sim.renderedMessageIds();
    expect(ids[0]).toBe('g-50');
    expect(ids[69]).toBe('g-119');

    // Missing optional targets were skipped and recorded, not treated as fatal.
    expect(diag.diagnostics.counters['hooks.skipped'] || 0).toBeGreaterThan(0);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
    expect(bcoMessages(sim).some((line) => /skip|not available|missing/i.test(line))).toBe(true);
  });

  it('fails safely with status skipped when the Mod SDK is missing', async () => {
    const sim = track(createSim({ withSdk: false }));
    expect(() => sim.loadBco()).not.toThrow();
    const bco = await sim.waitForBco(1000);
    expect(bco).toBeTruthy();
    expect(bco.status).toBe('skipped');
    expect(sim.window.__BCO_LOADED__).not.toBe(true);
    expect(sim.capture.alerts).toEqual([]);
    const messages = bcoMessages(sim);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages.some((line) => /Mod SDK|bcModSdk|SDK/i.test(line))).toBe(true);
  });

  it('ignores a duplicate load without registering a second mod', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const modsBefore = win.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO').length;
    const infoBefore = sim.capture.info.filter((line) => line.includes('[BCO]')).length;
    const warnBefore = sim.capture.warn.length;

    expect(() => sim.loadBco()).not.toThrow();
    await sim.sleep(20);

    expect(win.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO')).toHaveLength(modsBefore);
    expect(sim.capture.info.filter((line) => line.includes('[BCO]')).length).toBe(infoBefore);
    const dupWarnings = sim.capture.warn.slice(warnBefore).filter((line) => line.includes('[BCO]'));
    expect(dupWarnings, `duplicate warnings: ${JSON.stringify(dupWarnings)}`).toHaveLength(1);
    expect(sim.capture.alerts).toEqual([]);

    // Still functional after the rejected duplicate.
    for (let i = 0; i < 75; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `dup ${i}`, msgId: `d-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()[49]).toBe('d-74');
  });

  it('reports disposed status and removes hooks after BCO.dispose()', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const renderedBefore = sim.countRenderedMessages();

    expect(win.BCO.status).toBe('active');
    win.BCO.dispose();

    expect(win.BCO.status).toBe('disposed');
    expect(win.__BCO_LOADED__).toBe(false);
    const diag = win.BCO.getDiagnostics();
    expect(diag.status).toBe('disposed');
    expect(diag.modules.map((m) => m.id)).toEqual(EXPECTED_MODULE_IDS);
    expect(diag.modules.map((m) => m.status)).toEqual(EXPECTED_MODULE_IDS.map(() => 'disposed'));
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }

    // After disposal the game behaves as without BCO: chat grows unbounded again.
    for (let i = 0; i < 70; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `after dispose ${i}`, msgId: `ad-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(renderedBefore + 70);

    // Runtime skip is gone too: the base pump runs on every idle call again.
    sim.state.serverQueueProcessCalls = 0;
    for (let i = 0; i < 5; i++) win.ServerSendQueueProcess();
    expect(sim.state.serverQueueProcessCalls).toBe(5);

    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
  });
});
