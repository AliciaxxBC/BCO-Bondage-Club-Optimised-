import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  countRenderedMessages,
  createChatRetentionModule,
} from '../../src/optimisations/chat/index.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

const CLIENT_HEIGHT = 40;
const MESSAGE_HEIGHT = 20;
const SEPARATOR_HEIGHT = 10;

/** Create a chat log element with a small simulated layout model. */
function createLayoutChatLog() {
  const chatLog = document.createElement('div');
  chatLog.id = 'TextAreaChatLog';
  const heights = new WeakMap();
  const scrollState = { top: 0 };

  const contentHeight = () => {
    let total = 0;
    for (const child of chatLog.children) total += heights.get(child) ?? 0;
    return total;
  };
  const maxScroll = () => Math.max(0, contentHeight() - CLIENT_HEIGHT);

  Object.defineProperty(chatLog, 'scrollHeight', {
    configurable: true,
    get: contentHeight,
  });
  Object.defineProperty(chatLog, 'clientHeight', {
    configurable: true,
    get: () => CLIENT_HEIGHT,
  });
  Object.defineProperty(chatLog, 'scrollTop', {
    configurable: true,
    get: () => scrollState.top,
    set: (value) => {
      const n = Number(value);
      scrollState.top = Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), maxScroll());
    },
  });

  chatLog.__heights = heights;
  chatLog.__setScrollTopRaw = (value) => {
    scrollState.top = value;
  };
  chatLog.__makeLayout = (el, height) => {
    heights.set(el, height);
    el.getBoundingClientRect = () => ({
      height,
      width: 100,
      top: 0,
      left: 0,
      right: 100,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    Object.defineProperty(el, 'offsetHeight', {
      configurable: true,
      get: () => height,
    });
    return el;
  };
  return chatLog;
}

/**
 * Simulated Bondage Club chat environment. Base functions follow the R135
 * source for ChatRoomAppendChat, ChatRoomMessageGetById,
 * ChatRoomScrollToReplyID and ChatRoomClearAllElements.
 */
function createSim({ preserveChat = true } = {}) {
  document.body.innerHTML = '';

  const wrapper = document.createElement('div');
  wrapper.id = 'chat-room-wrapper';
  const chatLog = createLayoutChatLog();
  wrapper.appendChild(chatLog);
  document.body.appendChild(wrapper);

  window.Player = { MemberNumber: 1, ChatSettings: { PreserveChat: preserveChat } };
  window.ChatRoomSep = { ActiveElem: null };

  const state = {
    wrapper,
    scrollCalls: [],
    appendCalls: 0,
    getByIdCalls: 0,
    clearCalls: 0,
    lastChildChecks: [],
    appendArgs: [],
  };

  const currentLog = () => document.getElementById('TextAreaChatLog');

  function buildMessageElement(data) {
    const div = document.createElement('div');
    const kind = data.system
      ? 'ChatMessageAction'
      : data.whisper
        ? 'ChatMessageWhisper'
        : 'ChatMessageChat';
    div.className = `ChatMessage ${kind}`;
    div.dataset.time = data.time ?? '12:00';
    div.dataset.sender = String(data.sender ?? 2);
    if (data.whisper) div.dataset.target = String(window.Player.MemberNumber);

    const name = document.createElement('button');
    name.className = 'ChatMessageName';
    name.textContent = data.name ?? 'Alice';
    const content = document.createElement('span');
    content.className = 'chat-room-message-content';
    content.setAttribute('msgid', data.id);
    content.textContent = data.text ?? `message ${data.id}`;
    div.append(name, ': ', content);

    return currentLog().__makeLayout(div, MESSAGE_HEIGHT);
  }

  const base = {
    appendChat(div) {
      state.appendCalls += 1;
      state.appendArgs.push(div);
      const log = currentLog();
      if (!log) return;

      if (
        !Array.from(div.children).some((i) => i.classList.contains('chat-room-metadata')) &&
        div.classList.contains('ChatMessage')
      ) {
        const meta = document.createElement('div');
        meta.className = 'chat-room-metadata';
        const time = document.createElement('time');
        time.textContent = div.dataset.time ?? '';
        meta.appendChild(time);
        div.prepend(meta);
      }

      const isPlayerMessage =
        div.dataset.sender === window.Player.MemberNumber.toString() &&
        !div.classList.contains('ChatMessageNonDialogue');
      const isScrolledToEnd = log.scrollHeight - log.scrollTop - log.clientHeight <= 1;
      log.appendChild(div);
      if (isPlayerMessage || isScrolledToEnd) {
        log.scrollTop = Math.max(0, log.scrollHeight - log.clientHeight);
      }
    },

    getById(id) {
      state.getByIdCalls += 1;
      const log = currentLog();
      if (!log) return null;
      return log.querySelector(`[msgid="${id}"]`)?.parentElement ?? null;
    },

    scrollToReply(msg) {
      state.scrollCalls.push(msg);
      if (!msg) return;
      if (typeof msg.scrollIntoView === 'function') {
        msg.scrollIntoView({ behavior: 'instant' });
      }
      const chatArea = currentLog();
      if (chatArea) {
        const sep = chatArea.querySelector('.chat-room-sep');
        chatArea.scrollTop -= sep ? SEPARATOR_HEIGHT : 0;
      }
    },

    clearAllElements() {
      state.clearCalls += 1;
      if (window.Player.ChatSettings?.PreserveChat ?? true) {
        state.wrapper.setAttribute('hidden', '');
      } else {
        state.wrapper.remove();
      }
    },
  };

  window.ChatRoomAppendChat = base.appendChat;
  window.ChatRoomMessageGetById = base.getById;
  window.ChatRoomScrollToReplyID = base.scrollToReply;
  window.ChatRoomClearAllElements = base.clearAllElements;

  function addSeparator(room, active = false) {
    const log = currentLog();
    const sep = document.createElement('div');
    sep.className = 'ChatMessage ChatMessageAction chat-room-sep';
    sep.dataset.time = '12:00';
    const header = document.createElement('button');
    header.className = 'chat-room-sep-header';
    header.dataset.room = room;
    header.textContent = room;
    sep.appendChild(header);
    log.__makeLayout(sep, SEPARATOR_HEIGHT);
    log.appendChild(sep);
    if (active) window.ChatRoomSep.ActiveElem = sep;
    return sep;
  }

  function displayMessage(data) {
    const div = buildMessageElement(data);
    if (data.replyTo) {
      const target = window.ChatRoomMessageGetById(data.replyTo);
      const reply = document.createElement('button');
      reply.className = 'chat-room-message-reply';
      if (target) {
        const names = target.querySelectorAll('.ChatMessageName');
        const contents = target.querySelectorAll('.chat-room-message-content');
        const name = names.length ? names[names.length - 1].textContent : '';
        const content = contents.length ? contents[contents.length - 1].textContent : '';
        reply.textContent = `${name}: ${content}`;
      } else {
        reply.textContent = 'No message found';
      }
      div.prepend(reply);
    }
    window.ChatRoomAppendChat(div);
    const log = currentLog();
    state.lastChildChecks.push(!!log && log.lastElementChild === div);
    return div;
  }

  return { state, base, addSeparator, displayMessage, currentLog };
}

/**
 * Install the chat retention module and route game functions through the
 * captured hooks, matching the SDK hook chain semantics for one hook.
 */
function installModule(options = {}, { hookImpl = null, diagnose = null } = {}) {
  const hooks = {};
  const diagnostics = { info: [], warn: [], error: [], counter: [], note: [], event: [] };
  const disposers = [];
  const diag = {
    info: (m) => diagnostics.info.push(m),
    warn: (m) => diagnostics.warn.push(m),
    error: (m, e) => diagnostics.error.push({ m, e }),
    counter: (n, d = 1) => diagnostics.counter.push({ n, d }),
    note: (n, v) => diagnostics.note.push({ n, v }),
    event: (m) => diagnostics.event.push(m),
  };
  if (diagnose) diagnose(diag);

  const ctx = {
    win: window,
    api: {},
    hook(target, priority, callback) {
      if (hookImpl) return hookImpl(target, priority, callback, hooks);
      if (typeof window[target] !== 'function') return false;
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose(fn) {
      disposers.push(fn);
    },
    diagnostics: diag,
    now: () => 0,
  };

  const mod = createChatRetentionModule(options);
  mod.init(ctx);

  for (const [target, entry] of Object.entries(hooks)) {
    const baseFn = window[target];
    window[target] = function bcoRouter(...args) {
      const self = this;
      return entry.callback.call(self, args, (nextArgs) => baseFn.apply(self, nextArgs));
    };
  }

  return { mod, ctx, hooks, diagnostics, disposers };
}

function data(i, extra = {}) {
  return { id: `m-${i}`, sender: 2, name: 'Alice', text: `message m-${i}`, ...extra };
}

function renderedIds(log) {
  return Array.from(log.children)
    .filter((el) => el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep'))
    .map((el) => {
      const node = el.querySelector('[msgid]');
      return node ? node.getAttribute('msgid') : null;
    });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  delete window.Player;
  delete window.ChatRoomSep;
  delete window.ChatRoomMessageDisplay;
});

describe('chat retention module', () => {
  it('registers the expected hooks and priorities', () => {
    const sim = createSim();
    const { hooks } = installModule();

    expect(hooks.ChatRoomAppendChat.priority).toBe(-10000);
    expect(hooks.ChatRoomMessageGetById.priority).toBe(0);
    expect(hooks.ChatRoomScrollToReplyID.priority).toBe(0);
    expect(hooks.ChatRoomClearAllElements.priority).toBe(0);
    // The simulator provides all four base functions.
    expect(Object.keys(hooks).sort()).toEqual([
      'ChatRoomAppendChat',
      'ChatRoomClearAllElements',
      'ChatRoomMessageGetById',
      'ChatRoomScrollToReplyID',
    ]);
    expect(sim.state.appendCalls).toBe(0);
  });

  it('keeps the active chat bounded to 50 rendered messages for 500 messages', () => {
    const sim = createSim();
    const { mod } = installModule();

    for (let i = 1; i <= 500; i += 1) sim.displayMessage(data(i));

    const log = sim.currentLog();
    const ids = renderedIds(log);
    expect(ids).toHaveLength(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
    expect(ids).toEqual(Array.from({ length: 50 }, (_, k) => `m-${451 + k}`));
    expect(countRenderedMessages(log)).toBe(50);
    expect(sim.state.appendCalls).toBe(500);

    const stats = mod.getStats();
    expect(stats.activeRendered).toBe(50);
    expect(stats.appended).toBe(500);
    expect(stats.retired).toBe(450);
    expect(stats.archiveSize).toBe(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES);
    expect(stats.archiveEvicted).toBe(150);
    expect(stats.pruningDisabled).toBe(false);
  });

  it('keeps archived messages reachable through ChatRoomMessageGetById', () => {
    const sim = createSim();
    installModule();

    for (let i = 1; i <= 500; i += 1) sim.displayMessage(data(i, { whisper: i === 200 }));

    // Active message: resolved by the base DOM lookup.
    const active = window.ChatRoomMessageGetById('m-480');
    expect(active).not.toBeNull();
    expect(active.isConnected).toBe(true);
    expect(active.querySelector('.chat-room-message-content').textContent).toBe('message m-480');

    // Archive boundary: retired messages m-151..m-450 are retained, m-150 and older were evicted.
    const oldestRetained = window.ChatRoomMessageGetById('m-151');
    expect(oldestRetained).not.toBeNull();
    expect(oldestRetained.isConnected).toBe(false);
    expect(oldestRetained.querySelector('.chat-room-message-content').getAttribute('msgid')).toBe('m-151');
    expect(window.ChatRoomMessageGetById('m-450')).not.toBeNull();
    expect(window.ChatRoomMessageGetById('m-150')).toBeNull();
    expect(window.ChatRoomMessageGetById('m-1')).toBeNull();

    // Reply name / content / whisper type helpers can read archived elements.
    const names = oldestRetained.querySelectorAll('.ChatMessageName');
    expect(names[names.length - 1].textContent).toBe('Alice');
    const whisper = window.ChatRoomMessageGetById('m-200');
    expect(whisper.classList.contains('ChatMessageWhisper')).toBe(true);
  });

  it('renders reply previews that point at archived messages', () => {
    const sim = createSim();
    installModule();

    for (let i = 1; i <= 130; i += 1) sim.displayMessage(data(i));
    // Retired: m-1..m-80. Archive limit 300 keeps all of them.
    const archived = window.ChatRoomMessageGetById('m-40');
    expect(archived).not.toBeNull();
    expect(archived.isConnected).toBe(false);

    const replyMessage = sim.displayMessage(data(131, { replyTo: 'm-40' }));

    const reply = replyMessage.querySelector('.chat-room-message-reply');
    expect(reply).not.toBeNull();
    expect(reply.textContent).toBe('Alice: message m-40');
    expect(renderedIds(sim.currentLog())).toHaveLength(50);
    expect(renderedIds(sim.currentLog()).at(-1)).toBe('m-131');
  });

  it('resets the archive when the chat log element is replaced', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 10 });

    for (let i = 1; i <= 6; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(sim.currentLog())).toEqual(['m-4', 'm-5', 'm-6']);
    expect(mod.getStats().archiveSize).toBe(3);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();

    // Replace the chat log with a new element (for example after the chat wrapper was rebuilt).
    const oldLog = sim.currentLog();
    oldLog.remove();
    const newLog = createLayoutChatLog();
    sim.state.wrapper.appendChild(newLog);

    // A stale archive entry must never be returned for a different chat log.
    expect(window.ChatRoomMessageGetById('m-1')).toBeNull();
    expect(mod.getStats().archiveSize).toBe(0);

    sim.displayMessage(data(7));
    expect(renderedIds(newLog)).toEqual(['m-7']);
    expect(window.ChatRoomMessageGetById('m-1')).toBeNull();
    expect(window.ChatRoomMessageGetById('m-7')).not.toBeNull();
  });

  it('keeps room separators, never retires the active separator and retires empty old separators', () => {
    const sim = createSim();
    installModule();

    const sepA = sim.addSeparator('Room A');
    for (let i = 1; i <= 40; i += 1) sim.displayMessage(data(i));
    const sepB = sim.addSeparator('Room B', true);
    for (let i = 41; i <= 70; i += 1) sim.displayMessage(data(i));

    const log = sim.currentLog();
    // Newest 50 messages are m-21..m-70; both separators are kept because sepA still has messages.
    expect(renderedIds(log)).toEqual(Array.from({ length: 50 }, (_, k) => `m-${21 + k}`));
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sepB);

    for (let i = 71; i <= 90; i += 1) sim.displayMessage(data(i));

    // All messages under sepA are now retired, so the non-active sepA is retired too.
    expect(renderedIds(log)).toEqual(Array.from({ length: 50 }, (_, k) => `m-${41 + k}`));
    expect(sepA.isConnected).toBe(false);
    expect(sepB.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sepB);
    expect(log.firstElementChild).toBe(sepB);
  });

  it('never retires the active separator even when it directly precedes a retiring message', () => {
    const sim = createSim();
    installModule({ activeLimit: 1, archiveLimit: 5 });

    const log = sim.currentLog();
    const sepActive = sim.addSeparator('Active room', true);
    sim.displayMessage(data(1));
    const sepEnd = sim.addSeparator('Next room');
    expect(window.ChatRoomSep.ActiveElem).toBe(sepActive);

    sim.displayMessage(data(2));

    expect(sepActive.isConnected).toBe(true);
    expect(sepEnd.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-2']);
    expect(log.children[0]).toBe(sepActive);
  });

  it('retires an orphaned non-active separator together with its last message', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 1, archiveLimit: 5 });

    const log = sim.currentLog();
    const sepOld = sim.addSeparator('Old room');
    sim.displayMessage(data(1));
    const sepNew = sim.addSeparator('New room', true);
    sim.displayMessage(data(2));

    sim.displayMessage(data(3)); // retires m-1 and m-2 (limit 1)

    expect(sepOld.isConnected).toBe(false);
    expect(sepNew.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sepNew);
    expect(renderedIds(log)).toEqual(['m-3']);
    expect(log.children[0]).toBe(sepNew);
    expect(log.children).toHaveLength(2);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
    expect(window.ChatRoomMessageGetById('m-2')).not.toBeNull();
    expect(mod.getStats().separatorsRetired).toBe(1);
  });

  it('preserves the scroll position when the user is scrolled up and autoscrolls at the end', () => {
    const sim = createSim();
    installModule({ activeLimit: 5, archiveLimit: 20 });
    const log = sim.currentLog();

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(log.scrollHeight).toBe(100);
    expect(log.scrollTop).toBe(60); // at the end

    // User scrolls up: one message will be retired above the viewport.
    log.__setScrollTopRaw(20);
    sim.displayMessage(data(6));

    expect(renderedIds(log)).toEqual(['m-2', 'm-3', 'm-4', 'm-5', 'm-6']);
    expect(log.scrollTop).toBe(0); // 20px above the removed 20px message

    // Back at the end: new messages keep the log pinned to the bottom.
    log.scrollTop = 60;
    sim.displayMessage(data(7));
    expect(renderedIds(log)).toEqual(['m-3', 'm-4', 'm-5', 'm-6', 'm-7']);
    expect(log.scrollTop).toBe(60);
  });

  it('does not retire when below the limit', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 20 });
    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(sim.currentLog())).toHaveLength(5);
    expect(mod.getStats().retired).toBe(0);
    expect(mod.getStats().archiveSize).toBe(0);
  });

  it('still appends when pruning fails and disables pruning after one error', () => {
    const sim = createSim();
    const { mod, diagnostics } = installModule({ activeLimit: 2, archiveLimit: 10 });
    const log = sim.currentLog();

    sim.displayMessage(data(1));
    sim.displayMessage(data(2));

    // A corrupt direct child makes the message scan throw during pruning.
    const poison = document.createElement('div');
    Object.defineProperty(poison, 'classList', {
      get() {
        throw new Error('corrupt child');
      },
    });
    log.appendChild(poison);

    expect(() => sim.displayMessage(data(3))).not.toThrow();
    expect(sim.state.appendCalls).toBe(3);
    expect(sim.state.appendArgs[2].querySelector('[msgid]').getAttribute('msgid')).toBe('m-3');
    expect(diagnostics.error).toHaveLength(1);
    expect(diagnostics.error[0].m).toContain('pruning failed');

    // Pruning is disabled, so later appends keep working without more errors.
    expect(() => sim.displayMessage(data(4))).not.toThrow();
    expect(diagnostics.error).toHaveLength(1);
    expect(mod.getStats().pruningDisabled).toBe(true);

    // Remove the corrupt child so the helper can inspect the rendered messages.
    poison.remove();
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3', 'm-4']);
  });

  it('calls the base append unchanged when there is no chat log', () => {
    const sim = createSim();
    sim.state.wrapper.remove();
    installModule({ activeLimit: 2, archiveLimit: 10 });

    const div = document.createElement('div');
    div.className = 'ChatMessage ChatMessageChat';
    div.dataset.sender = '2';

    expect(() => window.ChatRoomAppendChat(div)).not.toThrow();
    expect(sim.state.appendCalls).toBe(1);
    expect(sim.state.appendArgs[0]).toBe(div);
  });

  it('keeps the archive while the chat wrapper is only hidden, and clears it when removed', () => {
    const sim = createSim({ preserveChat: true });
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 10 });

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(mod.getStats().archiveSize).toBe(2);

    window.ChatRoomClearAllElements();
    expect(sim.state.wrapper.hasAttribute('hidden')).toBe(true);
    expect(sim.currentLog()).not.toBeNull();
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
    expect(mod.getStats().archiveSize).toBe(2);

    window.Player.ChatSettings.PreserveChat = false;
    window.ChatRoomClearAllElements();
    expect(sim.currentLog()).toBeNull();
    expect(mod.getStats().archiveSize).toBe(0);
    expect(window.ChatRoomMessageGetById('m-1')).toBeNull();
  });

  it('skips the base scroll for an archived reply target and delegates active or unknown targets', () => {
    const sim = createSim();
    installModule({ activeLimit: 3, archiveLimit: 10 });

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    sim.state.scrollCalls.length = 0;

    const archived = window.ChatRoomMessageGetById('m-1');
    expect(archived).not.toBeNull();
    expect(archived.isConnected).toBe(false);
    window.ChatRoomScrollToReplyID(archived);
    expect(sim.state.scrollCalls).toHaveLength(0);

    const active = window.ChatRoomMessageGetById('m-5');
    expect(active.isConnected).toBe(true);
    window.ChatRoomScrollToReplyID(active);
    expect(sim.state.scrollCalls).toHaveLength(1);
    expect(sim.state.scrollCalls[0]).toBe(active);

    const unrelated = document.createElement('div');
    window.ChatRoomScrollToReplyID(unrelated);
    expect(sim.state.scrollCalls).toHaveLength(2);
    expect(sim.state.scrollCalls[1]).toBe(unrelated);
  });

  it('works with CRABS-style outer hooks and keeps the new message as lastElementChild', () => {
    const sim = createSim();
    const { mod } = installModule();

    // CRABS-like pre hook on ChatRoomAppendChat (higher priority, outer wrapper).
    const bcoAppend = window.ChatRoomAppendChat;
    let outerAppendCalls = 0;
    window.ChatRoomAppendChat = function crabsLikeAppend(...args) {
      outerAppendCalls += 1;
      return bcoAppend.apply(this, args);
    };

    // CRABS-like post-processing on ChatRoomMessageDisplay (priority 10, outer hook).
    const baseDisplay = sim.displayMessage;
    let outerDisplayCalls = 0;
    window.ChatRoomMessageDisplay = function crabsLikeDisplay(d) {
      outerDisplayCalls += 1;
      const div = baseDisplay(d);
      // Post-processing runs after BCO pruned older messages and the base appended this div.
      div.classList.add('CRABS_mention_highlight');
      return div;
    };

    const created = [];
    for (let i = 1; i <= 60; i += 1) {
      created.push(window.ChatRoomMessageDisplay(data(i)));
    }

    const log = sim.currentLog();
    const rendered = Array.from(log.children).filter(
      (el) => el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep'),
    );
    expect(rendered).toHaveLength(50);
    expect(outerDisplayCalls).toBe(60);
    expect(outerAppendCalls).toBe(60);
    // Every visible message received CRABS post-processing, including the newest one.
    expect(rendered.every((el) => el.classList.contains('CRABS_mention_highlight'))).toBe(true);
    expect(log.lastElementChild).toBe(created[59]);
    expect(log.lastElementChild.classList.contains('CRABS_mention_highlight')).toBe(true);
    // The music-style lastElementChild check after each append passed for all 60 messages.
    expect(sim.state.lastChildChecks).toHaveLength(60);
    expect(sim.state.lastChildChecks.every(Boolean)).toBe(true);
    // Archived messages were processed before retirement and were not modified afterwards.
    const archived = window.ChatRoomMessageGetById('m-1');
    expect(archived.classList.contains('CRABS_mention_highlight')).toBe(true);
    expect(mod.getStats().archiveSize).toBe(10);
  });

  it('never mutates message elements or message data', () => {
    const sim = createSim();
    installModule({ activeLimit: 2, archiveLimit: 10 });

    const firstData = data(1, { id: 'keep-me' });
    const dataSnapshot = JSON.stringify(firstData);
    sim.displayMessage(firstData);

    const element = sim.currentLog().querySelector('[msgid="keep-me"]').parentElement;
    const beforeHtml = element.innerHTML;
    const beforeClass = element.className;
    const beforeAttrs = Array.from(element.attributes).map((a) => `${a.name}=${a.value}`);

    sim.displayMessage(data(2));
    sim.displayMessage(data(3)); // retires keep-me

    const archived = window.ChatRoomMessageGetById('keep-me');
    expect(archived).toBe(element);
    expect(archived.isConnected).toBe(false);
    expect(archived.innerHTML).toBe(beforeHtml);
    expect(archived.className).toBe(beforeClass);
    expect(Array.from(archived.attributes).map((a) => `${a.name}=${a.value}`)).toEqual(beforeAttrs);
    expect(JSON.stringify(firstData)).toBe(dataSnapshot);
  });

  it('skips hooks whose target is unavailable and init never throws', () => {
    const sim = createSim();
    delete window.ChatRoomMessageGetById;
    delete window.ChatRoomScrollToReplyID;

    const { hooks, mod, diagnostics } = installModule({ activeLimit: 2, archiveLimit: 10 });
    expect(Object.keys(hooks).sort()).toEqual(['ChatRoomAppendChat', 'ChatRoomClearAllElements']);

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(sim.currentLog())).toEqual(['m-4', 'm-5']);
    expect(diagnostics.error).toHaveLength(0);
    expect(mod.getStats().activeRendered).toBe(2);
  });

  it('init does not throw when no hook can be registered', () => {
    const hooks = {};
    const mod = createChatRetentionModule();
    const ctx = {
      win: { document: null },
      api: {},
      hook(target, priority, callback) {
        hooks[target] = { priority, callback };
        return false;
      },
      onDispose() {},
      diagnostics: { info() {}, warn() {}, error() {}, counter() {}, note() {}, event() {} },
      now: () => 0,
    };

    expect(() => mod.init(ctx)).not.toThrow();
    const stats = mod.getStats();
    expect(stats).not.toBeNull();
    expect(stats.activeRendered).toBe(0);
    expect(stats.appended).toBe(0);
    expect(Object.keys(hooks)).toHaveLength(4);
  });

  it('dispose callback clears archived references', () => {
    const sim = createSim();
    const { disposers, mod } = installModule({ activeLimit: 2, archiveLimit: 10 });

    for (let i = 1; i <= 4; i += 1) sim.displayMessage(data(i));
    expect(mod.getStats().archiveSize).toBe(2);
    expect(disposers).toHaveLength(1);

    disposers[0]();
    expect(mod.getStats().archiveSize).toBe(0);
  });
});
