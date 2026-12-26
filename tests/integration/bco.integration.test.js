/**
 * Black-box integration tests for the built dist/bco.user.js userscript.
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

describe('BCO built userscript - registration and SDK integration', () => {
  it('registers once with the official Mod SDK without SDK warnings or alerts', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    expect(win.BCO).toBeTruthy();
    expect(win.BCO.status).toBe('active');
    expect(win.__BCO_LOADED__).toBe(true);

    const diag = win.BCO.getDiagnostics();
    expect(diag.version).toBe(BCO_VERSION);
    expect(diag.status).toBe('active');
    expect(Array.isArray(diag.modules)).toBe(true);
    expect(diag.modules.length).toBeGreaterThanOrEqual(4);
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
    const appendInfo = patching.get('ChatRoomAppendChat');
    expect(appendInfo).toBeTruthy();
    expect(appendInfo.hookedByMods).toContain('BCO');
    for (const info of patching.values()) {
      expect(info.patchedByMods).toEqual([]);
    }

    // Exactly one concise startup info line.
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines, `BCO info lines: ${JSON.stringify(infoLines)}`).toHaveLength(1);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });
});

describe('BCO built userscript - chat retention and history compatibility', () => {
  it('bounds the active chat display to 50 messages while preserving order and archive reply lookups', async () => {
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
      if (i === 50) expect(sim.countRenderedMessages()).toBe(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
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

    // Old message: retired from the active DOM but still resolvable from the bounded archive.
    const archivedMsg = win.ChatRoomMessageGetById('m-300');
    expect(archivedMsg).toBeTruthy();
    expect(archivedMsg.isConnected).toBe(false);
    expect(archivedMsg.textContent).toContain('message 300');

    const chatModule = sim.chatModule();
    if (chatModule && chatModule.stats && typeof chatModule.stats.archiveSize === 'number') {
      expect(chatModule.stats.archiveSize).toBeLessThanOrEqual(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES);
      expect(chatModule.stats.archiveSize).toBeGreaterThan(0);
    }

    // Far older than the bounded archive: must not be retained forever.
    expect(win.ChatRoomMessageGetById('m-0')).toBeNull();

    // Replying to an archived message must still build a reply preview from the archive element.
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

    // Reply metadata helpers still work against archived elements.
    expect(win.ChatRoomMessageGetReplyName('m-300')).toBe('Alice');
    expect(win.ChatRoomMessageGetReplyContent('m-300')).toContain('message 300');
    expect(win.ChatRoomMessageGetType('m-300')).toBe('Chat');

    // Still bounded and ordered after the reply message.
    expect(sim.countRenderedMessages()).toBe(50);
    const ids = sim.renderedMessageIds();
    expect(ids[0]).toBe('m-451');
    expect(ids[49]).toBe('m-500');
    expect(chatLog.lastElementChild).toBe(replyDiv);

    // Setting a reply to an archived message resolves through the archive.
    win.ChatRoomMessageSetReply('m-300');
    expect(win.document.getElementById('InputChat').getAttribute('reply-id')).toBe('m-300');
    expect(win.document.querySelector('#chat-room-reply-indicator-text .button-label').textContent).toContain('Alice');
  });

  it('keeps room separators and never retires the active separator', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    const sep1 = sim.addRoomSeparator('FirstRoom');
    for (let i = 0; i < 80; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `first room ${i}`, msgId: `s-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sep1.isConnected).toBe(true);
    expect(win.ChatRoomSep.ActiveElem).toBe(sep1);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `s-${30 + k}`));

    const sep2 = sim.addRoomSeparator('SecondRoom');
    for (let i = 0; i < 70; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `second room ${i}`, msgId: `t-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sep2.isConnected).toBe(true);
    expect(win.ChatRoomSep.ActiveElem).toBe(sep2);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `t-${20 + k}`));
    expect(win.ChatRoomMessageGetById('s-70')).toBeTruthy();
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

    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()).toEqual(Array.from({ length: 50 }, (_, k) => `c-${70 + k}`));
    expect(counts.crabsDisplay).toBe(120);
    expect(counts.crabsMessage).toBe(120);
    expect(counts.bcxMessage).toBe(120);
    expect(counts.crabsAppend).toBe(120);

    const rendered = sim.renderedMessages();
    for (const el of rendered) {
      expect(el.classList.contains('CRABS_mention_highlight')).toBe(true);
    }

    // Archived elements keep their post-processed content and class, unmutated by BCO.
    const archivedOld = win.ChatRoomMessageGetById('c-20');
    expect(archivedOld).toBeTruthy();
    expect(archivedOld.isConnected).toBe(false);
    expect(archivedOld.classList.contains('CRABS_mention_highlight')).toBe(true);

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

    expect(sim.capture.error).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO built userscript - rendering, memory and networking', () => {
  it('coalesces chat input resize work to one base handler pass per frame', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const input = doc.getElementById('InputChat');

    const before = sim.state.inputHandlerCalls;
    for (let i = 0; i < 5; i++) {
      input.value = `typing ${i}`;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    }
    // Flush the frame (rAF) and allow a timer fallback to run, if one is used.
    const flushed = sim.flushRaf(16);
    await sim.sleep(40);
    const afterFirstBurst = sim.state.inputHandlerCalls;
    expect(afterFirstBurst - before, `flush count ${flushed}`).toBe(1);
    expect(input.value).toBe('typing 4');

    for (let i = 0; i < 3; i++) {
      input.value = `more ${i}`;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    }
    sim.flushRaf(32);
    await sim.sleep(40);
    expect(sim.state.inputHandlerCalls - afterFirstBurst).toBe(1);

    // No permanent animation loop: after the pending pass runs, nothing stays scheduled.
    sim.flushRaf(48);
    await sim.sleep(20);
    expect(sim.rafPending()).toBe(0);
  });

  it('caps ChatRoomLastMessage at the bounded history limit without breaking PageUp state', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    const input = doc.getElementById('InputChat');

    for (let i = 0; i < 300; i++) {
      input.value = `hist-${i}`;
      win.ChatRoomSendChat();
    }

    expect(sim.state.sentChat).toHaveLength(300);
    const history = win.ChatRoomLastMessage;
    expect(Array.isArray(history)).toBe(true);
    expect(history.length).toBe(BCO_LIMITS.SENT_MESSAGE_HISTORY);
    expect(history[0]).toBe('hist-100');
    expect(history[history.length - 1]).toBe('hist-299');
    expect(Number.isInteger(win.ChatRoomLastMessageIndex)).toBe(true);
    expect(win.ChatRoomLastMessageIndex).toBeGreaterThanOrEqual(0);
    expect(win.ChatRoomLastMessageIndex).toBeLessThanOrEqual(history.length);
    expect(sim.capture.alerts).toEqual([]);
  });

  it('releases Online-* characters when leaving a chat room', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(3);
    expect(win.Character.some((c) => c.AccountName === 'NPC-Maid')).toBe(true);

    win.ChatRoomLeave();

    expect(win.ChatRoomData).toBeNull();
    expect(win.Character.filter((c) => c.AccountName.startsWith('Online-'))).toHaveLength(0);
    expect(win.Character.some((c) => c.AccountName === 'NPC-Maid')).toBe(true);
    expect(sim.state.leaves).toBe(1);

    // Hard leave path (base game already clears characters) keeps working.
    win.ChatRoomData = { Name: 'Again', Character: [] };
    expect(() => win.ChatRoomLeave(true)).not.toThrow();
    expect(sim.state.leaves).toBe(2);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('observes outbound rate-limit bursts without changing traffic and warns once per episode', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const warningsBefore = bcoWarnings(sim).length;

    for (let i = 0; i < 40; i++) {
      win.ServerSend('ChatRoomChat', { Content: `burst-${i}`, Type: 'Chat' });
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
      win.ServerSend('ChatRoomChat', { Content: `more-${i}`, Type: 'Chat' });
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
      win.ServerSend('ChatRoomChat', { Content: `second-${i}`, Type: 'Chat' });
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
      win.ServerSend('ChatRoomChat', { Content: `queued-${i}`, Type: 'Chat' });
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
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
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
    expect(diag.modules.filter((m) => m.status === 'failed')).toEqual([]);

    // Chat still flows through ChatRoomMessageDisplay -> ChatRoomAppendChat.
    for (let i = 0; i < 120; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `fallback ${i}`, msgId: `g-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    const ids = sim.renderedMessageIds();
    expect(ids[0]).toBe('g-70');
    expect(ids[49]).toBe('g-119');

    // Missing optional targets were skipped and recorded, not treated as fatal.
    expect(diag.diagnostics.counters['hooks.skipped'] || 0).toBeGreaterThan(0);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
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
    for (let i = 0; i < 60; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `dup ${i}`, msgId: `d-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(50);
    expect(sim.renderedMessageIds()[49]).toBe('d-59');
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
    expect(diag.modules.map((m) => m.status)).toEqual(['disposed', 'disposed', 'disposed', 'disposed']);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }

    // After disposal the game behaves as without BCO: chat grows unbounded again.
    for (let i = 0; i < 70; i++) {
      sim.sendMessage({ sender: BOB_MEMBER_NUMBER, text: `after dispose ${i}`, msgId: `ad-${i}` });
    }
    expect(sim.countRenderedMessages()).toBe(renderedBefore + 70);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
    expect(sim.capture.alerts).toEqual([]);
  });
});

