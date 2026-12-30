import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  countRenderedMessages,
  createChatRetentionModule,
} from '../../src/optimisations/chat/index.js';
import { extractRecord } from '../../src/optimisations/chat/retention.js';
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
    // Like a real browser, reading scrollTop clamps to the current content.
    get: () => Math.min(scrollState.top, maxScroll()),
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

/** R135-style separator collapse helpers (DOM control is authoritative). */
function isCollapsedDom(sep) {
  const button = sep && sep.querySelector ? sep.querySelector('.chat-room-sep-collapse') : null;
  return !!button && button.getAttribute('aria-expanded') === 'false';
}

function toggleSiblingsAfterSep(sep, hidden) {
  const log = sep.parentElement;
  if (!log) return;
  let sibling = sep.nextSibling;
  while (sibling && !(sibling.classList && sibling.classList.contains('chat-room-sep'))) {
    if (sibling.nodeType === 1) sibling.toggleAttribute('hidden', hidden);
    sibling = sibling.nextSibling;
  }
}

function collapseSep(sep) {
  const button = sep.querySelector('.chat-room-sep-collapse');
  if (!button) return;
  button.setAttribute('aria-expanded', 'false');
  toggleSiblingsAfterSep(sep, true);
}

function uncollapseSep(sep) {
  const button = sep.querySelector('.chat-room-sep-collapse');
  if (!button) return;
  button.setAttribute('aria-expanded', 'true');
  toggleSiblingsAfterSep(sep, false);
  const header = sep.querySelector('.chat-room-sep-header');
  if (header) header.dataset.messages = '';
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
  window.ChatRoomSep = {
    ActiveElem: null,
    IsCollapsed(sep) {
      return isCollapsedDom(sep);
    },
    Collapse(sep) {
      if (sep) collapseSep(sep);
    },
    Uncollapse(sep) {
      if (sep) uncollapseSep(sep);
    },
  };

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

      // R135 ChatRoomAppendChat: while the active separator is collapsed,
      // player messages uncollapse it and other messages are hidden and counted.
      const activeSep = window.ChatRoomSep && window.ChatRoomSep.ActiveElem;
      if (activeSep && isCollapsedDom(activeSep)) {
        if (isPlayerMessage) {
          uncollapseSep(activeSep);
        } else {
          div.setAttribute('hidden', '');
          const header = activeSep.querySelector('.chat-room-sep-header');
          if (header) {
            const count = Number.parseInt(header.dataset.messages ?? '', 10) || 0;
            header.dataset.messages = String(count + 1);
          }
        }
      }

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

  function addSeparator(room, active = false, collapsed = false) {
    const log = currentLog();
    const sep = document.createElement('div');
    sep.className = 'ChatMessage ChatMessageAction chat-room-sep';
    sep.dataset.time = '12:00';
    const inner = document.createElement('div');
    inner.className = 'chat-room-sep-div';
    const collapse = document.createElement('button');
    collapse.className = 'chat-room-sep-collapse';
    collapse.setAttribute('aria-expanded', 'true');
    const header = document.createElement('button');
    header.className = 'chat-room-sep-header';
    header.dataset.room = room;
    header.textContent = room;
    inner.append(collapse, header);
    sep.appendChild(inner);
    log.__makeLayout(sep, SEPARATOR_HEIGHT);
    log.appendChild(sep);
    if (active) window.ChatRoomSep.ActiveElem = sep;
    if (collapsed) collapseSep(sep);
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

  return { state, base, addSeparator, displayMessage, currentLog, collapseSep, uncollapseSep };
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
  delete window.ChatRoomMessageGetReplyId;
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

    for (let i = 1; i <= 150; i += 1) sim.displayMessage(data(i));
    // A prune batch at m-150 retired m-1..m-100. The archive keeps all of them.
    const archived = window.ChatRoomMessageGetById('m-40');
    expect(archived).not.toBeNull();
    expect(archived.isConnected).toBe(false);

    const replyMessage = sim.displayMessage(data(151, { replyTo: 'm-40' }));

    const reply = replyMessage.querySelector('.chat-room-message-reply');
    expect(reply).not.toBeNull();
    expect(reply.textContent).toBe('Alice: message m-40');
    // One message after a batch prune can sit above the target window until the
    // next batch threshold; the rendered log stays bounded by limit + batch - 1.
    const rendered = renderedIds(sim.currentLog());
    expect(rendered).toHaveLength(51);
    expect(rendered.length).toBeLessThan(BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES);
    expect(rendered.at(-1)).toBe('m-151');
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
    // No prune batch has triggered yet (threshold is 50 + 25), so all messages
    // and both separators are still rendered.
    expect(renderedIds(log)).toEqual(Array.from({ length: 70 }, (_, k) => `m-${1 + k}`));
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sepB);

    for (let i = 71; i <= 100; i += 1) sim.displayMessage(data(i));

    // Prune batches at m-75 and m-100 retire all messages under sepA, so the
    // non-active sepA is retired too; sepB stays active and the window is 50.
    expect(renderedIds(log)).toEqual(Array.from({ length: 50 }, (_, k) => `m-${51 + k}`));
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

  it('keeps the archive while the chat wrapper is only hidden, removes the restored node on clear, and clears the archive when removed', () => {
    const sim = createSim({ preserveChat: true });
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 10 });

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(mod.getStats().archiveSize).toBe(2);

    // Restore an archived reply target, then clear while PreserveChat hides the wrapper.
    const archivedTarget = window.ChatRoomMessageGetById('m-1');
    window.ChatRoomScrollToReplyID(archivedTarget);
    expect(mod.getStats().restoredVisible).toBe(true);
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);

    window.ChatRoomClearAllElements();
    expect(sim.state.wrapper.hasAttribute('hidden')).toBe(true);
    expect(sim.currentLog()).not.toBeNull();
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);
    expect(mod.getStats().restoredVisible).toBe(false);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
    expect(mod.getStats().archiveSize).toBe(2);

    window.Player.ChatSettings.PreserveChat = false;
    window.ChatRoomClearAllElements();
    expect(sim.currentLog()).toBeNull();
    expect(mod.getStats().archiveSize).toBe(0);
    expect(window.ChatRoomMessageGetById('m-1')).toBeNull();
  });

  it('restores one temporary node for an archived reply target and delegates active or unknown targets', () => {
    const sim = createSim();
    const { mod, disposers } = installModule({ activeLimit: 3, archiveLimit: 10 });

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    sim.state.scrollCalls.length = 0;
    const log = sim.currentLog();

    const archived = window.ChatRoomMessageGetById('m-1');
    expect(archived).not.toBeNull();
    expect(archived.isConnected).toBe(false);
    window.ChatRoomScrollToReplyID(archived);

    // The archived record is restored as one temporary node and the base scroll
    // receives that connected node instead of the detached archive node.
    expect(sim.state.scrollCalls).toHaveLength(1);
    const restored = sim.state.scrollCalls[0];
    expect(restored).not.toBe(archived);
    expect(restored.isConnected).toBe(true);
    expect(restored.getAttribute('data-bco-restored')).toBe('true');
    expect(restored.classList.contains('bco-restored-message')).toBe(true);
    expect(restored.querySelector('[msgid]').getAttribute('msgid')).toBe('m-1');
    expect(log.firstElementChild).toBe(restored);
    expect(log.querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);
    expect(countRenderedMessages(log)).toBe(3);
    expect(mod.getStats().activeRendered).toBe(3);
    expect(mod.getStats().restored).toBe(1);
    expect(mod.getStats().restoredVisible).toBe(true);
    expect(mod.getStats().archiveSize).toBe(2);

    // A second archived target replaces the previous temporary node.
    window.ChatRoomScrollToReplyID(window.ChatRoomMessageGetById('m-2'));
    expect(sim.state.scrollCalls).toHaveLength(2);
    const restoredSecond = sim.state.scrollCalls[1];
    expect(restoredSecond.getAttribute('data-bco-restored')).toBe('true');
    expect(restoredSecond.querySelector('[msgid]').getAttribute('msgid')).toBe('m-2');
    expect(log.querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);
    expect(restored.isConnected).toBe(false);
    expect(mod.getStats().restored).toBe(2);

    // Active targets and unrelated detached elements are delegated unchanged.
    const active = window.ChatRoomMessageGetById('m-5');
    expect(active.isConnected).toBe(true);
    window.ChatRoomScrollToReplyID(active);
    expect(sim.state.scrollCalls).toHaveLength(3);
    expect(sim.state.scrollCalls[2]).toBe(active);

    const unrelated = document.createElement('div');
    window.ChatRoomScrollToReplyID(unrelated);
    expect(sim.state.scrollCalls).toHaveLength(4);
    expect(sim.state.scrollCalls[3]).toBe(unrelated);
    expect(mod.getStats().restored).toBe(2);

    // Search sees the archived record once and never counts the temporary copy.
    const found = mod.publicApi.searchChat('message m-2');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ msgId: 'm-2', archived: true });

    // The next append removes the temporary node before pruning and appends normally.
    sim.displayMessage(data(6));
    expect(log.querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);
    expect(renderedIds(log)).toEqual(['m-4', 'm-5', 'm-6']);
    expect(mod.getStats().restoredVisible).toBe(false);
    expect(mod.getStats().archiveSize).toBe(3);
    disposers[0]();
  });

  it('restores a message when the base scroll gets a detached original element', () => {
    const sim = createSim();
    const { mod, disposers } = installModule({ activeLimit: 1, archiveLimit: 10 });

    sim.displayMessage(data(1));
    const original = sim.currentLog().querySelector('[msgid="m-1"]').parentElement;
    sim.displayMessage(data(2));
    expect(original.isConnected).toBe(false);
    sim.state.scrollCalls.length = 0;

    window.ChatRoomScrollToReplyID(original);

    expect(sim.state.scrollCalls).toHaveLength(1);
    const restored = sim.state.scrollCalls[0];
    expect(restored.isConnected).toBe(true);
    expect(restored).not.toBe(original);
    expect(restored.getAttribute('data-bco-restored')).toBe('true');
    expect(restored.querySelector('[msgid]').getAttribute('msgid')).toBe('m-1');
    expect(mod.getStats().restored).toBe(1);
    disposers[0]();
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
    for (let i = 1; i <= 100; i += 1) {
      created.push(window.ChatRoomMessageDisplay(data(i)));
    }

    const log = sim.currentLog();
    const rendered = Array.from(log.children).filter(
      (el) => el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep'),
    );
    expect(rendered).toHaveLength(50);
    expect(outerDisplayCalls).toBe(100);
    expect(outerAppendCalls).toBe(100);
    // Every visible message received CRABS post-processing, including the newest one.
    expect(rendered.every((el) => el.classList.contains('CRABS_mention_highlight'))).toBe(true);
    expect(log.lastElementChild).toBe(created[99]);
    expect(log.lastElementChild.classList.contains('CRABS_mention_highlight')).toBe(true);
    // The music-style lastElementChild check after each append passed for all 100 messages.
    expect(sim.state.lastChildChecks).toHaveLength(100);
    expect(sim.state.lastChildChecks.every(Boolean)).toBe(true);
    // Archived messages were processed before retirement and were not modified afterwards.
    const archived = window.ChatRoomMessageGetById('m-1');
    expect(archived.classList.contains('CRABS_mention_highlight')).toBe(true);
    expect(mod.getStats().archiveSize).toBe(50);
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

    // The original element is detached with its processed DOM untouched...
    expect(element.isConnected).toBe(false);
    expect(element.innerHTML).toBe(beforeHtml);
    expect(element.className).toBe(beforeClass);
    expect(Array.from(element.attributes).map((a) => `${a.name}=${a.value}`)).toEqual(beforeAttrs);

    // ...and the archive returns a fresh lightweight copy, not the original DOM tree.
    const archived = window.ChatRoomMessageGetById('keep-me');
    expect(archived).not.toBeNull();
    expect(archived).not.toBe(element);
    expect(archived.isConnected).toBe(false);
    expect(archived.className).toBe(beforeClass);
    expect(archived.querySelector('[msgid]').getAttribute('msgid')).toBe('keep-me');
    expect(archived.querySelector('.chat-room-message-content').textContent).toBe('message m-1');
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

describe('chat retention v1.1 - lightweight records and collapsed separators', () => {
  it('materialises lightweight archived nodes on demand with reply data intact', () => {
    const sim = createSim();
    installModule({ activeLimit: 1, archiveLimit: 10 });

    const original = sim.displayMessage(data(1, { whisper: true, name: 'Alice', text: 'secret hello' }));
    sim.displayMessage(data(2)); // retires m-1

    const first = window.ChatRoomMessageGetById('m-1');
    const second = window.ChatRoomMessageGetById('m-1');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    expect(first).not.toBe(original);
    expect(first.isConnected).toBe(false);
    expect(first.classList.contains('ChatMessage')).toBe(true);
    expect(first.classList.contains('ChatMessageWhisper')).toBe(true);
    expect(first.getAttribute('data-sender')).toBe('2');
    expect(first.getAttribute('data-target')).toBe('1');
    expect(first.getAttribute('data-time')).toBe('12:00');
    expect(first.querySelectorAll('.ChatMessageName')).toHaveLength(1);
    expect(first.querySelector('.ChatMessageName').textContent).toBe('Alice');
    const content = first.querySelector('.chat-room-message-content');
    expect(content.getAttribute('msgid')).toBe('m-1');
    expect(content.textContent).toBe('secret hello');
    expect(first.textContent).toBe('Alice: secret hello');
    expect(original.isConnected).toBe(false);
  });

  it('keeps every message under a collapsed separator and its counter, then trims after uncollapse', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 50, archiveLimit: 400 });
    const log = sim.currentLog();

    const sepOld = sim.addSeparator('Old room');
    for (let i = 1; i <= 30; i += 1) sim.displayMessage(data(i));
    const sepRoom = sim.addSeparator('Collapsed room', true);
    sim.collapseSep(sepRoom);
    for (let i = 31; i <= 100; i += 1) sim.displayMessage(data(i));

    const header = sepRoom.querySelector('.chat-room-sep-header');
    expect(header.dataset.messages).toBe('70');
    // The 30 older messages are unprotected and still fit the 50-message active
    // window, so they stay on top of the 70 protected collapsed messages.
    expect(sepOld.isConnected).toBe(true);
    expect(mod.getStats().retired).toBe(0);
    expect(renderedIds(log)).toEqual(Array.from({ length: 100 }, (_, k) => `m-${1 + k}`));
    expect(mod.getStats().activeRendered).toBe(100);
    expect(document.querySelector('[msgid="m-1"]').parentElement.hasAttribute('hidden')).toBe(false);
    expect(document.querySelector('[msgid="m-31"]').parentElement.hasAttribute('hidden')).toBe(true);
    expect(sepRoom.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sepRoom);
    expect(header.dataset.messages).toBe('70');
    expect(mod.getStats().archiveSize).toBe(0);
    expect(window.ChatRoomMessageGetById('m-1').isConnected).toBe(true);

    // Uncollapse restores the game's own hidden messages and clears the counter.
    sim.uncollapseSep(sepRoom);
    expect(header.dataset.messages).toBe('');
    expect(renderedIds(log)).toHaveLength(100);
    for (const el of Array.from(log.children)) {
      if (el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep')) {
        expect(el.hasAttribute('hidden')).toBe(false);
      }
    }

    // The next append trims back to the configured active window.
    sim.displayMessage(data(101));
    expect(renderedIds(log)).toEqual(Array.from({ length: 50 }, (_, k) => `m-${52 + k}`));
    expect(header.dataset.messages).toBe('');
    expect(mod.getStats().activeRendered).toBe(50);
    expect(mod.getStats().archiveSize).toBe(51);
  });

  it('protects a collapsed older section while the active section is pruned', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 50 });
    const log = sim.currentLog();

    const sepA = sim.addSeparator('Room A');
    for (let i = 1; i <= 4; i += 1) sim.displayMessage(data(i));
    sim.collapseSep(sepA);
    const sepB = sim.addSeparator('Room B', true);
    for (let i = 5; i <= 12; i += 1) sim.displayMessage(data(i));

    expect(renderedIds(log)).toEqual([
      'm-1', 'm-2', 'm-3', 'm-4',
      'm-8', 'm-9', 'm-10', 'm-11', 'm-12',
    ]);
    expect(mod.getStats().archiveSize).toBe(3);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    const hiddenA = document.querySelector('[msgid="m-1"]').parentElement;
    expect(hiddenA.hasAttribute('hidden')).toBe(true);

    sim.uncollapseSep(sepA);
    sim.displayMessage(data(13));
    expect(renderedIds(log)).toEqual(['m-9', 'm-10', 'm-11', 'm-12', 'm-13']);
    expect(mod.getStats().activeRendered).toBe(5);
    expect(mod.getStats().archiveSize).toBe(8);
  });

  it('preserves player-message uncollapse and trims the transient excess on the next append', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 2, archiveLimit: 20 });
    const log = sim.currentLog();

    const sep = sim.addSeparator('Room', true);
    sim.collapseSep(sep);
    sim.displayMessage(data(1));
    sim.displayMessage(data(2));
    sim.displayMessage(data(3));
    const header = sep.querySelector('.chat-room-sep-header');
    expect(header.dataset.messages).toBe('3');
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(mod.getStats().retired).toBe(0);

    // A player message uncollapses the active separator (R135 base behaviour).
    sim.displayMessage(data(4, { sender: 1, name: 'SimPlayer' }));
    expect(header.dataset.messages).toBe('');
    expect(isCollapsedDom(sep)).toBe(false);
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3', 'm-4']);
    for (const el of Array.from(log.children)) {
      if (el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep')) {
        expect(el.hasAttribute('hidden')).toBe(false);
      }
    }
    expect(mod.getStats().activeRendered).toBe(4);

    // The next append trims the transient excess back to the active limit.
    sim.displayMessage(data(5));
    expect(renderedIds(log)).toEqual(['m-4', 'm-5']);
    expect(mod.getStats().archiveSize).toBe(3);
    expect(mod.getStats().activeRendered).toBe(2);
  });

  it('does not let protected collapsed messages consume the active-room window', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 100 });
    const log = sim.currentLog();

    const sepA = sim.addSeparator('Room A', true);
    sim.collapseSep(sepA);
    for (let i = 1; i <= 12; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toHaveLength(12);
    expect(sepA.querySelector('.chat-room-sep-header').dataset.messages).toBe('12');

    const sepB = sim.addSeparator('Room B', true);
    for (let i = 13; i <= 20; i += 1) sim.displayMessage(data(i));

    // All 12 protected messages stay, and Room B still keeps its 5-message window.
    expect(renderedIds(log)).toEqual([
      ...Array.from({ length: 12 }, (_, k) => `m-${1 + k}`),
      ...Array.from({ length: 5 }, (_, k) => `m-${16 + k}`),
    ]);
    expect(mod.getStats().activeRendered).toBe(17);
    expect(mod.getStats().archiveSize).toBe(3);
    expect(mod.getStats().retired).toBe(3);
    expect(sepA.isConnected).toBe(true);
    expect(sepB.isConnected).toBe(true);
    expect(sepA.querySelector('.chat-room-sep-header').dataset.messages).toBe('12');
    expect(window.ChatRoomMessageGetById('m-12').isConnected).toBe(true);
    expect(window.ChatRoomMessageGetById('m-13').isConnected).toBe(false);
    expect(window.ChatRoomMessageGetById('m-13')).not.toBeNull();

    for (let i = 21; i <= 30; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual([
      ...Array.from({ length: 12 }, (_, k) => `m-${1 + k}`),
      ...Array.from({ length: 5 }, (_, k) => `m-${26 + k}`),
    ]);
    expect(mod.getStats().activeRendered).toBe(17);
    expect(mod.getStats().archiveSize).toBe(13);
    expect(sepA.querySelector('.chat-room-sep-header').dataset.messages).toBe('12');
  });
});

describe('chat retention v1.1 - archived reply navigation and search', () => {
  it('navigates from the reply indicator click to an archived message before the native handler queries the log', () => {
    const sim = createSim();
    const { mod, disposers, diagnostics } = installModule({ activeLimit: 2, archiveLimit: 10 });

    const input = document.createElement('textarea');
    input.id = 'InputChat';
    document.body.appendChild(input);
    window.ChatRoomMessageGetReplyId = () => input.getAttribute('reply-id');

    const indicator = document.createElement('div');
    indicator.id = 'chat-room-reply-indicator';
    const button = document.createElement('button');
    button.id = 'chat-room-reply-indicator-text';
    const label = document.createElement('span');
    label.className = 'button-label';
    button.appendChild(label);
    indicator.appendChild(button);
    document.body.appendChild(indicator);

    const nativeTargets = [];
    button.addEventListener('click', () => {
      const found = document.querySelector(`#TextAreaChatLog [msgid="${input.getAttribute('reply-id')}"]`);
      const msg = found ? found.parentElement : null;
      if (!msg) return;
      nativeTargets.push(msg);
      window.ChatRoomScrollToReplyID(msg);
      msg.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    for (let i = 1; i <= 4; i += 1) sim.displayMessage(data(i));
    sim.state.scrollCalls.length = 0;

    input.setAttribute('reply-id', 'm-1');
    label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    expect(nativeTargets).toHaveLength(1);
    const restored = nativeTargets[0];
    expect(restored.getAttribute('data-bco-restored')).toBe('true');
    expect(restored.querySelector('[msgid]').getAttribute('msgid')).toBe('m-1');
    expect(restored.isConnected).toBe(true);
    expect(sim.state.scrollCalls.length).toBeGreaterThanOrEqual(1);
    expect(sim.state.scrollCalls.every((call) => call === restored)).toBe(true);
    expect(sim.currentLog().firstElementChild).toBe(restored);
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);
    expect(mod.getStats().restored).toBe(1);

    // Clicking again for the same target reuses the rendered temporary node.
    label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(nativeTargets).toHaveLength(2);
    expect(nativeTargets[1]).toBe(restored);
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);
    expect(mod.getStats().restored).toBe(1);

    // Unknown/evicted reply id: nothing is restored and the native handler finds nothing.
    input.setAttribute('reply-id', 'gone');
    label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(nativeTargets).toHaveLength(2);
    expect(mod.getStats().restored).toBe(1);

    // Active target: no restore; the native handler gets the rendered message.
    input.setAttribute('reply-id', 'm-4');
    label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(nativeTargets).toHaveLength(3);
    expect(nativeTargets[2].isConnected).toBe(true);
    expect(nativeTargets[2].getAttribute('data-bco-restored')).toBeNull();
    expect(mod.getStats().restored).toBe(1);

    // Dispose removes the listener and the temporary node.
    disposers[0]();
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);
    input.setAttribute('reply-id', 'm-2');
    label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(nativeTargets).toHaveLength(3);
    expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);
    expect(diagnostics.error).toHaveLength(0);
  });

  it('rebinds the reply listener after chat clear recreates the indicator element', () => {
    const sim = createSim();
    const { mod, disposers } = installModule({ activeLimit: 2, archiveLimit: 10 });

    const input = document.createElement('textarea');
    input.id = 'InputChat';
    document.body.appendChild(input);
    window.ChatRoomMessageGetReplyId = () => input.getAttribute('reply-id');

    const makeIndicator = () => {
      const indicator = document.createElement('div');
      indicator.id = 'chat-room-reply-indicator';
      const button = document.createElement('button');
      button.id = 'chat-room-reply-indicator-text';
      indicator.appendChild(button);
      document.body.appendChild(indicator);
      button.addEventListener('click', () => {
        const found = document.querySelector(`#TextAreaChatLog [msgid="${input.getAttribute('reply-id')}"]`);
        const msg = found ? found.parentElement : null;
        if (msg) window.ChatRoomScrollToReplyID(msg);
      });
      return { indicator, button };
    };

    const first = makeIndicator();
    for (let i = 1; i <= 4; i += 1) sim.displayMessage(data(i));
    first.indicator.remove();
    window.ChatRoomClearAllElements();

    // The game recreated the wrapper/indicator; the next append must bind the new one.
    const second = makeIndicator();
    sim.displayMessage(data(5));
    input.setAttribute('reply-id', 'm-1');
    second.button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(mod.getStats().restored).toBe(1);
    expect(sim.currentLog().querySelector('[data-bco-restored="true"]')).toBeTruthy();
    disposers[0]();
  });

  it('removes the restored message on its single bounded timeout and clears the timer on removal', () => {
    const sim = createSim();
    const originalSetTimeout = window.setTimeout;
    const originalClearTimeout = window.clearTimeout;
    const timeouts = [];
    const cleared = [];
    window.setTimeout = (fn, ms) => {
      timeouts.push({ fn, ms });
      return 9000 + timeouts.length;
    };
    window.clearTimeout = (id) => {
      cleared.push(id);
    };

    let disposers = [];
    try {
      const installed = installModule({ activeLimit: 2, archiveLimit: 10 });
      disposers = installed.disposers;
      const { mod } = installed;

      for (let i = 1; i <= 4; i += 1) sim.displayMessage(data(i));
      window.ChatRoomScrollToReplyID(window.ChatRoomMessageGetById('m-1'));
      expect(timeouts).toHaveLength(1);
      expect(timeouts[0].ms).toBe(BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS);
      expect(mod.getStats().restoredVisible).toBe(true);

      // The one-shot timeout removes the temporary node.
      timeouts[0].fn();
      expect(mod.getStats().restoredVisible).toBe(false);
      expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);

      // Restoring a new target clears the old timer and keeps only one node.
      window.ChatRoomScrollToReplyID(window.ChatRoomMessageGetById('m-1'));
      expect(timeouts).toHaveLength(2);
      window.ChatRoomScrollToReplyID(window.ChatRoomMessageGetById('m-2'));
      expect(timeouts).toHaveLength(3);
      expect(cleared).toContain(9000 + 2);
      expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(1);

      // Dispose removes the node and clears the pending timer; no new timers start.
      disposers[0]();
      expect(cleared).toContain(9000 + 3);
      expect(sim.currentLog().querySelectorAll('[data-bco-restored="true"]')).toHaveLength(0);
      expect(timeouts).toHaveLength(3);
      expect(mod.getStats().restoredVisible).toBe(false);
    } finally {
      if (disposers[0]) disposers[0]();
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
    }
  });

  it('exposes read-only bounded search over active messages and archived records', () => {
    const sim = createSim();
    const { mod, disposers } = installModule({ activeLimit: 5, archiveLimit: 6 });

    for (let i = 1; i <= 12; i += 1) {
      sim.displayMessage(
        data(i, {
          sender: i % 2 ? 2 : 3,
          name: i === 7 ? 'Bob' : 'Alice',
          text: i === 1 ? 'evicted needle' : `message m-${i}`,
        }),
      );
    }
    // Active: m-8..m-12 ; archived retained: m-2..m-7 (m-1 evicted by archiveLimit 6).
    expect(typeof mod.publicApi).toBe('object');
    expect(typeof mod.publicApi.searchChat).toBe('function');

    const active = mod.publicApi.searchChat('message m-10');
    expect(active).toEqual([
      { msgId: 'm-10', name: 'Alice', content: 'message m-10', time: '12:00', archived: false },
    ]);

    const archived = mod.publicApi.searchChat('MESSAGE M-4');
    expect(archived).toEqual([
      { msgId: 'm-4', name: 'Alice', content: 'message m-4', time: '12:00', archived: true },
    ]);

    const byName = mod.publicApi.searchChat('bob');
    expect(byName.map((r) => r.msgId)).toEqual(['m-7']);
    expect(byName[0].archived).toBe(true);

    // Newest first: active messages in reverse order, then archived records newest first.
    const all = mod.publicApi.searchChat('message m-', { limit: 10 });
    expect(all.map((r) => r.msgId)).toEqual([
      'm-12', 'm-11', 'm-10', 'm-9', 'm-8', 'm-7', 'm-6', 'm-5', 'm-4', 'm-3',
    ]);
    expect(all.slice(0, 5).every((r) => r.archived === false)).toBe(true);
    expect(all.slice(5).every((r) => r.archived === true)).toBe(true);
    expect(all.every((r) => typeof r === 'object' && r.nodeType === undefined)).toBe(true);
    expect(Object.keys(all[0]).sort()).toEqual(['archived', 'content', 'msgId', 'name', 'time']);

    // Limit clamps: minimum 1, maximum BCO_LIMITS.CHAT_SEARCH_RESULTS.
    expect(mod.publicApi.searchChat('message m-', { limit: 0 })).toHaveLength(1);
    expect(mod.publicApi.searchChat('message m-', { limit: -5 })).toHaveLength(1);
    expect(mod.publicApi.searchChat('message m-', { limit: 1000 })).toHaveLength(11);
    expect(mod.publicApi.searchChat('message m-', { limit: Number.NaN })).toHaveLength(11);
    expect(mod.publicApi.searchChat('message m-', null)).toHaveLength(11);
    expect(mod.publicApi.searchChat('message m-').length).toBeLessThanOrEqual(20);

    // Empty, invalid and absent queries never match and never throw.
    expect(mod.publicApi.searchChat('')).toEqual([]);
    expect(mod.publicApi.searchChat('   ')).toEqual([]);
    expect(mod.publicApi.searchChat(null)).toEqual([]);
    expect(mod.publicApi.searchChat(42)).toEqual([]);
    expect(mod.publicApi.searchChat({})).toEqual([]);
    expect(mod.publicApi.searchChat('not present')).toEqual([]);
    expect(mod.publicApi.searchChat('evicted needle')).toEqual([]);

    // Search never mutates the chat log or archive.
    const beforeIds = renderedIds(sim.currentLog());
    const beforeArchive = mod.getStats().archiveSize;
    mod.publicApi.searchChat('message m-');
    expect(renderedIds(sim.currentLog())).toEqual(beforeIds);
    expect(mod.getStats().archiveSize).toBe(beforeArchive);

    // Valid non-empty queries are counted; empty/invalid ones are not.
    // Valid calls above: message m-10, MESSAGE M-4, bob, all, limit 0,
    // limit -5, limit 1000, NaN, null options, default limit, not present,
    // evicted needle, final message m- = 13.
    expect(mod.getStats().searchCalls).toBe(13);
    disposers[0]();
    expect(mod.publicApi.searchChat('message')).toEqual([]);
  });
});

describe('chat retention v1.2 - pure-log shortcut, invalidation and extraction', () => {
  it('keeps addon wrappers and falls back to scanning when the pure-log shape changes', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 20 });
    const log = sim.currentLog();

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3', 'm-4', 'm-5']);

    // An addon appends a non-message wrapper directly to the chat log.
    const wrapper = document.createElement('div');
    wrapper.className = 'crabs-wrapper';
    log.appendChild(wrapper);

    sim.displayMessage(data(6));
    expect(wrapper.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-2', 'm-3', 'm-4', 'm-5', 'm-6']);
    expect(log.firstElementChild.querySelector('[msgid]').getAttribute('msgid')).toBe('m-2');
    expect(log.children).toHaveLength(6);

    for (let i = 7; i <= 10; i += 1) sim.displayMessage(data(i));
    expect(wrapper.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-6', 'm-7', 'm-8', 'm-9', 'm-10']);
    expect(mod.getStats().activeRendered).toBe(5);
    expect(mod.getStats().archiveSize).toBe(5);
  });

  it('falls back cleanly after an external message removal inside a pure log', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 20 });
    const log = sim.currentLog();

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    const middle = log.querySelector('[msgid="m-3"]').parentElement;
    middle.remove();

    sim.displayMessage(data(6));
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-4', 'm-5', 'm-6']);
    expect(mod.getStats().retired).toBe(0);

    sim.displayMessage(data(7));
    expect(renderedIds(log)).toEqual(['m-2', 'm-4', 'm-5', 'm-6', 'm-7']);
    expect(mod.getStats().retired).toBe(1);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
  });

  it('detects a replaced first child even when the child count is unchanged', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 20 });
    const log = sim.currentLog();

    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    const first = log.querySelector('[msgid="m-1"]').parentElement;
    const wrapper = document.createElement('div');
    wrapper.className = 'addon-banner';
    log.replaceChild(wrapper, first);

    sim.displayMessage(data(6));
    // 4 real messages + wrapper: no message needs to retire yet.
    expect(wrapper.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-2', 'm-3', 'm-4', 'm-5', 'm-6']);
    expect(mod.getStats().retired).toBe(0);

    sim.displayMessage(data(7));
    expect(wrapper.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-3', 'm-4', 'm-5', 'm-6', 'm-7']);
    expect(mod.getStats().retired).toBe(1);
  });

  it('invalidates the pure shortcut when a separator is appended and keeps the separator active', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 20 });
    const log = sim.currentLog();

    for (let i = 1; i <= 3; i += 1) sim.displayMessage(data(i));
    const sep = sim.addSeparator('Next room', true);
    expect(sep.isConnected).toBe(true);

    for (let i = 4; i <= 7; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual(['m-5', 'm-6', 'm-7']);
    expect(sep.isConnected).toBe(true);
    expect(window.ChatRoomSep.ActiveElem).toBe(sep);
    expect(log.children).toHaveLength(4);
    expect(mod.getStats().activeRendered).toBe(3);
    expect(mod.getStats().separatorsRetired).toBe(0);
  });

  it('refreshes the cached separator collapse control when the game replaces the button', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 20 });
    const log = sim.currentLog();

    const sep = sim.addSeparator('Room', true);
    sim.collapseSep(sep);
    for (let i = 1; i <= 3; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toHaveLength(3);

    // Replace the collapse control; the cached button is now detached.
    const oldButton = sep.querySelector('.chat-room-sep-collapse');
    const newButton = document.createElement('button');
    newButton.className = 'chat-room-sep-collapse';
    newButton.setAttribute('aria-expanded', 'false');
    oldButton.replaceWith(newButton);

    sim.displayMessage(data(4));
    const hiddenIds = Array.from(log.children)
      .filter((el) => el.classList.contains('ChatMessage') && !el.classList.contains('chat-room-sep') && el.hasAttribute('hidden'))
      .map((el) => el.querySelector('[msgid]').getAttribute('msgid'));
    expect(hiddenIds).toEqual(['m-1', 'm-2', 'm-3', 'm-4']);
    expect(sep.querySelector('.chat-room-sep-header').dataset.messages).toBe('4');
    expect(mod.getStats().retired).toBe(0);

    // Uncollapse through the replacement control and trim on the next append.
    sim.uncollapseSep(sep);
    sim.displayMessage(data(5));
    expect(renderedIds(log)).toEqual(['m-3', 'm-4', 'm-5']);
    expect(sep.querySelector('.chat-room-sep-header').dataset.messages).toBe('');
    expect(mod.getStats().archiveSize).toBe(2);
  });

  it('extracts records from standard and nested addon markup with selector fallbacks', () => {
    const standard = document.createElement('div');
    standard.className = 'ChatMessage ChatMessageWhisper CRABS_mention_highlight';
    standard.dataset.sender = '2';
    standard.dataset.target = '1';
    standard.dataset.time = '12:34';
    standard.innerHTML =
      '<span class="chat-room-message-content" msgid="first">first</span>' +
      '<button class="ChatMessageName">Old</button>' +
      '<button class="ChatMessageName">Alice</button>' +
      '<span class="chat-room-message-content" msgid="last">last <b>bold</b></span>';
    expect(extractRecord(standard)).toEqual({
      msgId: 'last',
      className: 'ChatMessage ChatMessageWhisper CRABS_mention_highlight',
      sender: '2',
      target: '1',
      time: '12:34',
      name: 'Alice',
      content: 'last bold',
    });

    // LocalMessage-style innerHTML: content/name nested deeper; msgid fallback
    // finds the first [msgid] descendant when the content element has none.
    const nested = document.createElement('div');
    nested.className = 'ChatMessage ChatMessageLocalMessage';
    nested.innerHTML =
      '<div><span class="ChatMessageName">Nested</span>' +
      '<span class="chat-room-message-content">content</span>' +
      '<i msgid="fallback-id"></i></div>';
    expect(extractRecord(nested)).toMatchObject({
      msgId: 'fallback-id',
      name: 'Nested',
      content: 'content',
    });

    const plain = document.createElement('div');
    plain.className = 'ChatMessage ChatMessageSystem';
    plain.textContent = 'system text';
    expect(extractRecord(plain)).toMatchObject({ msgId: null, name: null, content: null });
  });
});

describe('chat retention v1.6 - expanded leading separator shortcut', () => {
  it('keeps one expanded leading separator and bounds the active window across many appends', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 5, archiveLimit: 20 });
    const log = sim.currentLog();

    const sep = sim.addSeparator('Room', true);
    for (let i = 1; i <= 5; i += 1) sim.displayMessage(data(i));
    // The fifth message fills the window below the limit and caches the shape.
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3', 'm-4', 'm-5']);
    expect(log.children).toHaveLength(6);

    for (let i = 6; i <= 40; i += 1) sim.displayMessage(data(i));

    expect(renderedIds(log)).toEqual(['m-36', 'm-37', 'm-38', 'm-39', 'm-40']);
    expect(sep.isConnected).toBe(true);
    expect(log.firstElementChild).toBe(sep);
    expect(log.children).toHaveLength(6);
    expect(mod.getStats().activeRendered).toBe(5);
    expect(mod.getStats().appended).toBe(40);
    expect(mod.getStats().retired).toBe(35);
    expect(mod.getStats().separatorsRetired).toBe(0);
    expect(mod.getStats().archiveSize).toBe(20);
    expect(mod.getStats().pruningDisabled).toBe(false);

    // Archived messages are still reachable and searchable after fast-path pruning.
    expect(window.ChatRoomMessageGetById('m-16')).not.toBeNull();
    expect(window.ChatRoomMessageGetById('m-15')).toBeNull();
    expect(mod.publicApi.searchChat('message m-36')[0]).toMatchObject({ msgId: 'm-36', archived: false });
    expect(sim.state.lastChildChecks.every(Boolean)).toBe(true);
  });

  it('falls back when the leading separator is collapsed and trims after uncollapse', () => {
    const sim = createSim();
    const { mod, diagnostics } = installModule({ activeLimit: 3, archiveLimit: 20 });
    const log = sim.currentLog();
    const sep = sim.addSeparator('Room', true);

    for (let i = 1; i <= 3; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3']);

    sim.collapseSep(sep);
    sim.displayMessage(data(4));
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3', 'm-4']);
    expect(sep.querySelector('.chat-room-sep-header').dataset.messages).toBe('1');
    expect(mod.getStats().retired).toBe(0);

    sim.uncollapseSep(sep);
    sim.displayMessage(data(5));
    // General path handles the uncollapsed excess of two messages.
    expect(renderedIds(log)).toEqual(['m-3', 'm-4', 'm-5']);
    expect(log.firstElementChild).toBe(sep);
    expect(log.children).toHaveLength(4);
    expect(sep.querySelector('.chat-room-sep-header').dataset.messages).toBe('');
    expect(mod.getStats().retired).toBe(2);
    expect(mod.getStats().archiveSize).toBe(2);
    expect(diagnostics.error).toHaveLength(0);

    // The shortcut is re-established for later appends.
    for (let i = 6; i <= 9; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual(['m-7', 'm-8', 'm-9']);
    expect(log.firstElementChild).toBe(sep);
    expect(diagnostics.error).toHaveLength(0);
  });

  it('falls back cleanly when the cached separator or its collapse control is replaced', () => {
    const sim = createSim();
    const { mod, diagnostics } = installModule({ activeLimit: 3, archiveLimit: 20 });
    const log = sim.currentLog();
    const sep = sim.addSeparator('Room', true);

    for (let i = 1; i <= 3; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toEqual(['m-1', 'm-2', 'm-3']);

    // Replace the collapse control: the cached button is detached.
    const oldButton = sep.querySelector('.chat-room-sep-collapse');
    const newButton = document.createElement('button');
    newButton.className = 'chat-room-sep-collapse';
    newButton.setAttribute('aria-expanded', 'true');
    oldButton.replaceWith(newButton);

    sim.displayMessage(data(4));
    expect(renderedIds(log)).toEqual(['m-2', 'm-3', 'm-4']);
    expect(log.firstElementChild).toBe(sep);
    expect(mod.getStats().retired).toBe(1);

    // Replace the separator itself with a new expanded separator.
    const newSep = document.createElement('div');
    newSep.className = 'ChatMessage ChatMessageAction chat-room-sep';
    newSep.innerHTML =
      '<div class="chat-room-sep-div"><button class="chat-room-sep-collapse" aria-expanded="true"></button>' +
      '<button class="chat-room-sep-header" data-room="New">New</button></div>';
    log.replaceChild(newSep, sep);
    window.ChatRoomSep.ActiveElem = newSep;

    sim.displayMessage(data(5));
    expect(renderedIds(log)).toEqual(['m-3', 'm-4', 'm-5']);
    expect(log.firstElementChild).toBe(newSep);
    expect(log.children).toHaveLength(4);
    expect(mod.getStats().retired).toBe(2);
    expect(diagnostics.error).toHaveLength(0);
  });

  it('keeps a leading active separator at activeLimit 1 and retires a non-active orphan separator', () => {
    const activeSim = createSim();
    installModule({ activeLimit: 1, archiveLimit: 10 });
    const activeLog = activeSim.currentLog();
    const activeSep = activeSim.addSeparator('Active', true);
    activeSim.displayMessage(data(1));
    activeSim.displayMessage(data(2));
    activeSim.displayMessage(data(3));
    expect(renderedIds(activeLog)).toEqual(['m-3']);
    expect(activeLog.firstElementChild).toBe(activeSep);
    expect(activeSep.isConnected).toBe(true);
    expect(activeLog.children).toHaveLength(2);

    // Fresh simulation for a non-active leading separator.
    const oldSim = createSim();
    const { mod } = installModule({ activeLimit: 1, archiveLimit: 10 });
    const oldLog = oldSim.currentLog();
    const oldSep = oldSim.addSeparator('Old', false);
    oldSim.displayMessage(data(1));
    oldSim.displayMessage(data(2));
    expect(renderedIds(oldLog)).toEqual(['m-2']);
    expect(oldSep.isConnected).toBe(false);
    expect(oldLog.firstElementChild.textContent).toContain('m-2');
    expect(mod.getStats().separatorsRetired).toBe(1);
    expect(window.ChatRoomMessageGetById('m-1')).not.toBeNull();
  });

  it('notes archive size only when it changes instead of on every retired message', () => {
    const sim = createSim();
    const { diagnostics } = installModule();
    for (let i = 1; i <= 500; i += 1) sim.displayMessage(data(i));
    const sizeNotes = diagnostics.note.filter((entry) => entry.n === 'chat.archiveSize');
    // Prunes retire batches of 25, so archive size changes only at batch
    // boundaries until the archive is full (300 / 25 = 12 changes).
    expect(sizeNotes).toHaveLength(
      1 + Math.ceil(BCO_LIMITS.CHAT_ARCHIVE_ENTRIES / BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES),
    );
    for (let i = 1; i < sizeNotes.length; i += 1) {
      expect(sizeNotes[i].v).toBeGreaterThan(sizeNotes[i - 1].v);
    }
    expect(sizeNotes[sizeNotes.length - 1]).toEqual({ n: 'chat.archiveSize', v: 300 });
  });

  it('prunes in batches while keeping the active window and archive bounded', () => {
    const sim = createSim();
    const { mod } = installModule();
    const log = sim.currentLog();

    for (let i = 1; i <= BCO_LIMITS.CHAT_ACTIVE_MESSAGES; i += 1) sim.displayMessage(data(i));
    expect(renderedIds(log)).toHaveLength(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
    expect(mod.getStats().retired).toBe(0);

    // Below the batch threshold nothing is removed, so ordinary messages do
    // not invalidate the chat layout.
    for (let i = 51; i < BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES; i += 1) {
      sim.displayMessage(data(i));
      expect(mod.getStats().retired).toBe(0);
    }
    expect(renderedIds(log)).toHaveLength(
      BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES - 1,
    );

    // The threshold append retires one full batch and returns to the active limit.
    sim.displayMessage(data(BCO_LIMITS.CHAT_ACTIVE_MESSAGES + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES));
    expect(renderedIds(log)).toHaveLength(BCO_LIMITS.CHAT_ACTIVE_MESSAGES);
    expect(renderedIds(log)[0]).toBe(
      `m-${1 + BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES}`,
    );
    expect(mod.getStats().retired).toBe(BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES);
    expect(mod.getStats().archiveSize).toBe(BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES);
  });

  it('keeps addon wrappers and falls back when the leading-separator shape changes', () => {
    const sim = createSim();
    const { mod } = installModule({ activeLimit: 3, archiveLimit: 20 });
    const log = sim.currentLog();
    const sep = sim.addSeparator('Room', true);

    for (let i = 1; i <= 3; i += 1) sim.displayMessage(data(i));
    const wrapper = document.createElement('div');
    wrapper.className = 'CRABS_wrapper addon-wrapper';
    log.appendChild(wrapper);

    sim.displayMessage(data(4));
    expect(wrapper.isConnected).toBe(true);
    expect(wrapper.parentNode).toBe(log);
    expect(renderedIds(log)).toEqual(['m-2', 'm-3', 'm-4']);
    expect(sep.isConnected).toBe(true);

    for (let i = 5; i <= 8; i += 1) sim.displayMessage(data(i));
    expect(wrapper.isConnected).toBe(true);
    expect(renderedIds(log)).toEqual(['m-6', 'm-7', 'm-8']);
    expect(mod.getStats().activeRendered).toBe(3);
    expect(mod.getStats().retired).toBe(5);
    expect(sim.state.lastChildChecks.every(Boolean)).toBe(true);
  });

  it('normalises empty extracted name and content to null for the fast archive path', () => {
    const empty = document.createElement('div');
    empty.className = 'ChatMessage ChatMessageChat';
    empty.innerHTML =
      '<button class="ChatMessageName"></button><span class="chat-room-message-content" msgid="empty-1"></span>';
    expect(extractRecord(empty)).toMatchObject({ msgId: 'empty-1', name: null, content: null });
  });
});
