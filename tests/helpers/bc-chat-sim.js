/**
 * BCO simulated Bondage Club (R135-like) environment for integration tests and benchmarks.
 *
 * IMPORTANT: This is a simulation. It reproduces the relevant R135 chat, memory and
 * networking behaviours inside JSDOM. It is not the real game and it has no layout engine.
 * The official Mod SDK v1.2.0 release file is evaluated unmodified as the SDK under test.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const DIST_PATH = path.join(PROJECT_ROOT, 'dist', 'bco.user.js');
export const SDK_PATH = path.join(PROJECT_ROOT, 'tests', 'vendor', 'bcmodsdk-1.2.0.js');
export const BUILD_SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'build.mjs');

export const SIM_URL = 'https://www.bondageprojects.elementfx.com/R135/BondageClub/';
export const PLAYER_MEMBER_NUMBER = 1000;
export const ALICE_MEMBER_NUMBER = 2001;
export const BOB_MEMBER_NUMBER = 2002;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Path of the userscript under test. `BCO_DIST_OVERRIDE` is a development/test-only
 * escape hatch for testing a temporary bundle before the release build exists.
 */
export function resolveDistPath() {
  const override = process.env.BCO_DIST_OVERRIDE;
  if (override && fs.existsSync(override)) return path.resolve(override);
  return DIST_PATH;
}

/**
 * Builds dist/bco.user.js when the lead's build script exists.
 * Throws a readable error when the build fails or the artifact is missing.
 */
export function ensureBuilt() {
  if (resolveDistPath() !== DIST_PATH) return resolveDistPath();
  if (!fs.existsSync(BUILD_SCRIPT)) {
    if (!fs.existsSync(DIST_PATH)) {
      throw new Error('Neither scripts/build.mjs nor dist/bco.user.js exists yet.');
    }
    return DIST_PATH;
  }

  try {
    execFileSync(process.execPath, [BUILD_SCRIPT], {
      cwd: PROJECT_ROOT,
      stdio: 'pipe',
      timeout: 60000,
    });
  } catch (error) {
    const stdout = error.stdout ? String(error.stdout) : '';
    const stderr = error.stderr ? String(error.stderr) : '';
    throw new Error(`scripts/build.mjs failed.\n${stdout}\n${stderr}`.trim());
  }

  if (!fs.existsSync(DIST_PATH)) {
    throw new Error('scripts/build.mjs completed but dist/bco.user.js is missing.');
  }
  return DIST_PATH;
}

export function readDistCode() {
  const distPath = resolveDistPath();
  if (!fs.existsSync(distPath)) {
    throw new Error('dist/bco.user.js not found. Run `npm run build` first.');
  }
  return fs.readFileSync(distPath, 'utf8');
}

const SIM_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Bondage Club Sim</title></head>
<body>
  <div id="chat-room-wrapper">
    <div id="chat-room-div">
      <div id="TextAreaChatLog" class="scroll-box" role="log"></div>
      <div id="chat-room-reply-indicator" hidden>
        <button id="chat-room-reply-indicator-text"><span class="button-label"></span></button>
      </div>
      <div id="chat-room-bot">
        <textarea id="InputChat" name="InputChat" maxlength="10000" autocomplete="off"></textarea>
        <span id="InputChatLength"></span>
      </div>
    </div>
  </div>
</body>
</html>`;

const OPTIONAL_FUNCTIONS = [
  'ChatRoomMessage',
  'ChatRoomMessageGetById',
  'ChatRoomMessageGetReplyName',
  'ChatRoomMessageGetReplyContent',
  'ChatRoomMessageGetType',
  'ChatRoomMessageSetReply',
  'ChatRoomScrollToReplyID',
  'ChatRoomInputResize',
  'ChatRoomChatInputChangeHandler',
  'ChatRoomSendChat',
  'ChatRoomClearAllElements',
  'ChatRoomLeave',
  'ChatRoomGetMetadataElem',
  'ElementWrap',
  'ElementIsScrolledToEnd',
  'ElementScrollToEnd',
  'ElementFocus',
  'CharacterDeleteAllOnline',
  'ServerSend',
  'ServerSendQueueProcess',
  'ServerConnect',
  'ServerDisconnect',
  'ServerReconnecting',
];

/**
 * Creates a fresh simulated Bondage Club page.
 *
 * @param {object} [options]
 * @param {boolean} [options.withSdk=true] Evaluate the official Mod SDK release in the page.
 * @param {boolean} [options.withOptionalFunctions=true] Define optional game functions.
 * @returns {object} simulation handle
 */
export function createSim(options = {}) {
  const { withSdk = true, withOptionalFunctions = true } = options;

  const capture = { log: [], info: [], warn: [], error: [], alerts: [], jsdomErrors: [], windowErrors: [] };
  const rafQueue = new Map();
  let nextRafId = 1;

  const formatArg = (arg) => {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  };

  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    capture.jsdomErrors.push(String((error && error.message) || error));
  });

  const dom = new JSDOM(SIM_HTML, {
    url: SIM_URL,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const logger = {};
      for (const level of ['log', 'info', 'warn', 'error']) {
        logger[level] = (...args) => capture[level].push(args.map(formatArg).join(' '));
      }
      try {
        window.console = logger;
      } catch {
        for (const level of ['log', 'info', 'warn', 'error']) window.console[level] = logger[level];
      }

      window.alert = (message) => capture.alerts.push(String(message));
      if (typeof window.TextEncoder === 'undefined') window.TextEncoder = TextEncoder;

      // Deterministic animation frames: callbacks run only when the harness flushes them.
      window.requestAnimationFrame = (callback) => {
        const id = nextRafId++;
        rafQueue.set(id, callback);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        rafQueue.delete(id);
      };

      window.addEventListener('error', (event) => {
        capture.windowErrors.push(String(event.message || event.error || 'window error'));
      });
      window.addEventListener('unhandledrejection', (event) => {
        capture.windowErrors.push(`unhandledrejection: ${String(event.reason)}`);
      });
    },
  });

  const win = dom.window;
  const doc = win.document;

  const state = {
    appendCalls: 0,
    messagesIn: 0,
    inputHandlerCalls: 0,
    inputResizeCalls: 0,
    prevInputHeight: undefined,
    sentChat: [],
    leaves: 0,
    deletedOnline: 0,
    emitted: [],
    rateTimes: [],
    clockOffset: 0,
    connects: 0,
    disconnects: 0,
    reconnectAttempts: 0,
    lastDisconnectReason: null,
    pendingMeta: null,
    msgCounter: 0,
    outboundSequence: 0,
  };
  win.__sim = state;

  const mk = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  };

  // ── Game state ────────────────────────────────────────────────────────────
  const player = {
    MemberNumber: PLAYER_MEMBER_NUMBER,
    Name: 'SimPlayer',
    Nickname: null,
    CharacterID: 'sim-char',
    LabelColor: '#00aaff',
    ChatSettings: {
      PreserveChat: true,
      ColorNames: true,
      ShowActivities: true,
      DisplayTimestamps: true,
    },
    GameplaySettings: {},
    ImmersionSettings: {},
    IsPlayer() {
      return true;
    },
  };
  const alice = {
    MemberNumber: ALICE_MEMBER_NUMBER,
    Name: 'Alice',
    Nickname: null,
    CharacterID: 'online-2001',
    LabelColor: '#ff66cc',
    IsPlayer() {
      return false;
    },
  };
  const bob = {
    MemberNumber: BOB_MEMBER_NUMBER,
    Name: 'Bob',
    Nickname: null,
    CharacterID: 'online-2002',
    LabelColor: '#66ffcc',
    IsPlayer() {
      return false;
    },
  };

  win.Player = player;
  win.ChatRoomData = { Name: 'SimRoom', Character: [] };
  win.ChatRoomCharacter = [player, alice, bob];
  win.ChatRoomDrawFocusList = [];
  win.ChatRoomTargetMemberNumber = -1;
  win.ChatRoomLastMessage = [''];
  win.ChatRoomLastMessageIndex = 0;
  win.ChatRoomChatLog = [];
  win.Character = [
    { ID: 2001, MemberNumber: 2001, Name: 'Alice', AccountName: 'Online-1' },
    { ID: 2002, MemberNumber: 2002, Name: 'Bob', AccountName: 'Online-2' },
    { ID: 2003, MemberNumber: 2003, Name: 'Cara', AccountName: 'Online-3' },
    { ID: 9000, MemberNumber: 0, Name: 'Maid', AccountName: 'NPC-Maid' },
  ];
  win.ChatRoomSep = {
    ActiveElem: null,
    IsCollapsed(el) {
      return !!el && el.getAttribute('data-collapsed') === 'true';
    },
    Uncollapse(el) {
      if (el) el.removeAttribute('data-collapsed');
    },
    GetDisplayName() {
      return [];
    },
  };

  // ── Chat DOM helpers (modelled on R135 ChatRoom.js) ───────────────────────
  const fn = {};

  fn.ElementWrap = (elementOrId) =>
    typeof elementOrId === 'string' ? doc.getElementById(elementOrId) : elementOrId || null;

  fn.ElementIsScrolledToEnd = (elementOrId) => {
    const el = fn.ElementWrap(elementOrId);
    return el != null && el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
  };

  fn.ElementScrollToEnd = (elementOrId) => {
    const el = fn.ElementWrap(elementOrId);
    if (el) el.scrollTop = el.scrollHeight;
  };

  fn.ElementFocus = (elementOrId) => {
    const el = fn.ElementWrap(elementOrId);
    if (el && typeof el.focus === 'function') el.focus();
  };

  fn.ChatRoomGetMetadataElem = (time, sender = null) => {
    const meta = mk('div', 'chat-room-metadata');
    const timeEl = mk('time', 'chat-room-time', String(time ?? ''));
    timeEl.setAttribute('datetime', String(time ?? ''));
    const senderEl = mk('span', 'chat-room-sender', sender == null ? '' : String(sender));
    meta.append(timeEl, senderEl);
    return meta;
  };

  fn.ChatRoomAppendChat = function ChatRoomAppendChat(div) {
    state.appendCalls++;
    const chatLog = doc.getElementById('TextAreaChatLog');
    if (!chatLog) return;

    if (
      !Array.from(div.children).some((i) => i.classList.contains('chat-room-metadata')) &&
      div.classList.contains('ChatMessage')
    ) {
      div.prepend(fn.ChatRoomGetMetadataElem(div.dataset.time ?? '', div.dataset.sender));
    }

    const isPlayerMessage =
      div.dataset.sender === String(win.Player.MemberNumber) &&
      !div.classList.contains('ChatMessageNonDialogue');

    const activeSep = win.ChatRoomSep && win.ChatRoomSep.ActiveElem;
    if (activeSep && win.ChatRoomSep.IsCollapsed(activeSep)) {
      if (isPlayerMessage) {
        win.ChatRoomSep.Uncollapse(activeSep);
      } else {
        div.toggleAttribute('hidden', true);
        const button = activeSep.querySelector('.chat-room-sep-header');
        if (button) {
          button.dataset.messages = String((Number.parseInt(button.dataset.messages ?? '', 10) || 0) + 1);
        }
      }
    }

    const isScrolledToEnd = fn.ElementIsScrolledToEnd('TextAreaChatLog');
    chatLog.appendChild(div);
    if (isPlayerMessage || isScrolledToEnd) fn.ElementScrollToEnd('TextAreaChatLog');
    if (doc.activeElement && doc.activeElement.id === 'InputChat') fn.ElementFocus('InputChat');
  };

  fn.ChatRoomMessageGetById = function ChatRoomMessageGetById(id) {
    const chatLog = doc.getElementById('TextAreaChatLog');
    if (!chatLog) return null;
    const safeId = String(id).replace(/["\\]/g, '\\$&');
    const found = chatLog.querySelector(`[msgid="${safeId}"]`);
    return found ? found.parentElement : null;
  };

  fn.ChatRoomMessageGetReplyName = function ChatRoomMessageGetReplyName(msgId, isWhisper = false) {
    const message = typeof win.ChatRoomMessageGetById === 'function' ? win.ChatRoomMessageGetById(msgId) : null;
    if (!message) return null;
    if (isWhisper) {
      const sender = Number(message.getAttribute('data-sender'));
      const char = (win.ChatRoomCharacter || []).find((C) => C.MemberNumber === sender);
      if (char) return char.Nickname || char.Name;
    }
    const names = message.querySelectorAll('.ChatMessageName');
    const name = names[names.length - 1];
    return name ? name.textContent : null;
  };

  fn.ChatRoomMessageGetReplyContent = function ChatRoomMessageGetReplyContent(msgId) {
    const message = typeof win.ChatRoomMessageGetById === 'function' ? win.ChatRoomMessageGetById(msgId) : null;
    if (!message) return null;
    const contents = message.querySelectorAll('.chat-room-message-content');
    const content = contents[contents.length - 1];
    return content ? content.textContent : null;
  };

  fn.ChatRoomMessageGetType = function ChatRoomMessageGetType(msgId) {
    if (!msgId) return 'Chat';
    const message = typeof win.ChatRoomMessageGetById === 'function' ? win.ChatRoomMessageGetById(msgId) : null;
    return message && message.classList && message.classList.contains('ChatMessageWhisper') ? 'Whisper' : 'Chat';
  };

  fn.ChatRoomMessageSetReply = function ChatRoomMessageSetReply(msgId) {
    const chatInput = doc.getElementById('InputChat');
    const replyMessage = typeof win.ChatRoomMessageGetById === 'function' ? win.ChatRoomMessageGetById(msgId) : null;
    if (!chatInput || !replyMessage) return;
    chatInput.setAttribute('reply-id', msgId);
    const replyName = typeof win.ChatRoomMessageGetReplyName === 'function'
      ? win.ChatRoomMessageGetReplyName(msgId, win.ChatRoomMessageGetType(msgId) === 'Whisper')
      : null;
    const replyIndicator = doc.getElementById('chat-room-reply-indicator');
    const replyIndicatorText = doc.querySelector('#chat-room-reply-indicator-text .button-label');
    if (replyIndicatorText) replyIndicatorText.textContent = `Reply: ${replyName || 'a message'}`;
    if (replyIndicator) replyIndicator.toggleAttribute('hidden', false);
    if (typeof chatInput.focus === 'function') chatInput.focus();
  };

  fn.ChatRoomScrollToReplyID = function ChatRoomScrollToReplyID(msg) {
    if (!msg) return;
    if (typeof msg.scrollIntoView === 'function') {
      try {
        msg.scrollIntoView({ behavior: 'instant' });
      } catch {
        // The simulation has no layout; ignore scroll errors from JSDOM.
      }
    }
    const chatArea = doc.getElementById('TextAreaChatLog');
    if (chatArea) {
      const sep = chatArea.querySelector('.chat-room-sep-div');
      chatArea.scrollTop -= sep ? sep.clientHeight : 0;
    }
  };

  fn.ChatRoomInputResize = function ChatRoomInputResize(chatInput) {
    state.inputResizeCalls++;
    void chatInput;
  };

  fn.ChatRoomChatInputChangeHandler = function ChatRoomChatInputChangeHandler(event) {
    state.inputHandlerCalls++;
    void event;
    const label = doc.getElementById('InputChatLength');
    if (!label) return;

    const length = this.value.length;
    if (length <= 900) {
      label.textContent = '';
    } else {
      label.textContent = `${1000 - length}`;
      if (length > 1000) label.classList.add('invalid');
      else label.classList.remove('invalid');
    }

    this.style.height = '100%';
    this.style.height = `${this.scrollHeight}px`;

    const inputHeight = this.clientHeight;
    if (inputHeight === state.prevInputHeight) return;
    state.prevInputHeight = inputHeight;
    fn.ChatRoomInputResize(this);
  };

  fn.ChatRoomMessageDisplay = function ChatRoomMessageDisplay(data, msg, SenderCharacter, metadata) {
    metadata = metadata || {};
    const time = '12:00:00';
    const type = data && data.Type ? data.Type : 'Chat';

    const div = doc.createElement('div');
    div.classList.add('ChatMessage', `ChatMessage${type}`);
    if (type !== 'Chat' && type !== 'Whisper' && type !== 'Emote') {
      div.classList.add('ChatMessageNonDialogue');
    }
    div.dataset.time = time;
    div.dataset.sender = String(data.Sender);
    if (data.Target != null) div.dataset.target = String(data.Target);

    if (metadata.ReplyId && typeof win.ChatRoomMessageGetById === 'function') {
      const replyMessage = win.ChatRoomMessageGetById(metadata.ReplyId);
      const reply = mk('button', 'chat-room-message-reply');
      if (replyMessage) {
        const isWhisper =
          typeof win.ChatRoomMessageGetType === 'function' &&
          win.ChatRoomMessageGetType(metadata.ReplyId) === 'Whisper';
        const name = typeof win.ChatRoomMessageGetReplyName === 'function'
          ? win.ChatRoomMessageGetReplyName(metadata.ReplyId, isWhisper)
          : '';
        const content = typeof win.ChatRoomMessageGetReplyContent === 'function'
          ? win.ChatRoomMessageGetReplyContent(metadata.ReplyId)
          : '';
        reply.textContent = `${name ?? ''}: ${content ?? ''}`;
      } else {
        reply.textContent = 'No message found';
      }
      div.appendChild(reply);
    }

    const nameBtn = mk(
      'button',
      'ChatMessageName',
      SenderCharacter ? SenderCharacter.Nickname || SenderCharacter.Name : 'Unknown',
    );
    nameBtn.setAttribute('tabindex', '-1');
    div.append(nameBtn, doc.createTextNode(': '));

    const content = mk('span', 'chat-room-message-content', typeof msg === 'string' ? msg : String(msg ?? ''));
    if (metadata.MsgId) content.setAttribute('msgid', String(metadata.MsgId));
    div.appendChild(content);

    // The base game appends the message and returns the element.
    win.ChatRoomAppendChat(div);
    return div;
  };

  fn.ChatRoomMessage = function ChatRoomMessage(data) {
    state.messagesIn++;
    if (!data || typeof data !== 'object') return undefined;
    if (typeof win.ChatRoomMessageDisplay !== 'function') return undefined;
    const sender =
      (win.ChatRoomCharacter || []).find((c) => c.MemberNumber === data.Sender) || {
        MemberNumber: data.Sender,
        Name: `Member${data.Sender}`,
        LabelColor: '#cccccc',
      };
    const meta = state.pendingMeta || { MsgId: data.MsgId };
    state.pendingMeta = null;
    const msg = typeof data.Content === 'string' ? data.Content : '';
    return win.ChatRoomMessageDisplay(data, msg, sender, meta);
  };

  fn.ChatRoomSendChat = function ChatRoomSendChat() {
    const inputChat = doc.getElementById('InputChat');
    if (!inputChat) return;
    const msg = String(inputChat.value || '').trim();
    if (!msg.length) return;

    state.sentChat.push(msg);
    win.ChatRoomLastMessage.push(msg);
    win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;

    inputChat.value = '';
    inputChat.dispatchEvent(new win.Event('input', { bubbles: true }));

    if (typeof win.ServerSend === 'function') {
      win.ServerSend('ChatRoomChat', { Content: msg, Type: 'Chat' });
    }
  };

  fn.ChatRoomClearAllElements = function ChatRoomClearAllElements() {
    const preserve = win.Player && win.Player.ChatSettings ? win.Player.ChatSettings.PreserveChat ?? true : true;
    const wrapper = doc.getElementById('chat-room-wrapper');
    if (!wrapper) return;
    if (preserve) wrapper.toggleAttribute('hidden', true);
    else wrapper.remove();
  };

  fn.ChatRoomLeave = function ChatRoomLeave(clearCharacters = false) {
    state.leaves++;
    win.ChatRoomData = null;
    win.ChatRoomCharacter = [];
    win.ChatRoomDrawFocusList = [];
    win.ChatRoomTargetMemberNumber = -1;
    win.ChatRoomMapViewTileFog = null;
    fn.ChatRoomClearAllElements();
    if (typeof win.ServerSend === 'function') win.ServerSend('ChatRoomLeave', '');
    if (clearCharacters && typeof win.CharacterDeleteAllOnline === 'function') {
      win.CharacterDeleteAllOnline();
    }
  };

  fn.CharacterDeleteAllOnline = function CharacterDeleteAllOnline() {
    const all = Array.isArray(win.Character) ? win.Character : [];
    const remaining = all.filter(
      (c) => !(c && typeof c.AccountName === 'string' && c.AccountName.startsWith('Online-')),
    );
    const removed = all.length - remaining.length;
    win.Character = remaining;
    state.deletedOnline += removed;
    return removed;
  };

  // ── Networking stubs (modelled on R135 Server.js) ─────────────────────────
  win.ServerSendRateLimit = 14;
  win.ServerSendRateLimitInterval = 1200;
  win.ServerSendRateLimitQueue = [];
  win.ServerIsConnected = false;

  fn.ServerSendQueueProcess = function ServerSendQueueProcess() {
    const nowMs = Date.now() + state.clockOffset;
    state.rateTimes = state.rateTimes.filter((time) => nowMs - time < win.ServerSendRateLimitInterval);
    while (state.rateTimes.length < win.ServerSendRateLimit && win.ServerSendRateLimitQueue.length > 0) {
      const item = win.ServerSendRateLimitQueue.shift();
      state.emitted.push(item);
      state.rateTimes.push(nowMs);
    }
  };

  fn.ServerSend = function ServerSend(Message, ...args) {
    const exempt = ['AccountCreate', 'AccountLogin', 'PasswordReset', 'PasswordResetProcess'];
    if (win.Player.CharacterID === '' && !exempt.includes(Message)) return;
    state.outboundSequence++;
    win.ServerSendRateLimitQueue.push({ Message, args });
    win.ServerSendQueueProcess();
  };

  fn.ServerConnect = function ServerConnect() {
    win.ServerIsConnected = true;
    state.connects++;
  };

  fn.ServerDisconnect = function ServerDisconnect(data, close = false) {
    if (!win.ServerIsConnected) return;
    win.ServerIsConnected = false;
    state.disconnects++;
    state.lastDisconnectReason = data ?? null;
    void close;
  };

  fn.ServerReconnecting = function ServerReconnecting() {
    state.reconnectAttempts++;
  };

  // Required entry points for BCO's readiness check.
  win.ChatRoomAppendChat = fn.ChatRoomAppendChat;
  win.ChatRoomMessageDisplay = fn.ChatRoomMessageDisplay;

  if (withOptionalFunctions) {
    for (const name of OPTIONAL_FUNCTIONS) {
      if (name === 'ChatRoomAppendChat' || name === 'ChatRoomMessageDisplay') continue;
      win[name] = fn[name];
    }
  }

  // Input listener wrapper looks up the (possibly hooked) handler at call time.
  const inputEl = doc.getElementById('InputChat');
  inputEl.addEventListener('input', function onInput(event) {
    if (typeof win.ChatRoomChatInputChangeHandler === 'function') {
      win.ChatRoomChatInputChangeHandler.call(this, event);
    }
  });

  // ── Harness API ──────────────────────────────────────────────────────────
  const nextMessageId = () => `sim-msg-${++state.msgCounter}`;

  const sim = {
    dom,
    window: win,
    document: doc,
    state,
    capture,
    fn,
    nextMessageId,

    /** Evaluate the official Mod SDK v1.2.0 release file in the page. */
    loadSdk() {
      const sdkSource = fs.readFileSync(SDK_PATH, 'utf8');
      win.eval(sdkSource);
      if (!win.bcModSdk || win.bcModSdk.version !== '1.2.0') {
        throw new Error('Official Mod SDK v1.2.0 did not initialise in the simulation.');
      }
      return win.bcModSdk;
    },

    /** Evaluate the built BCO userscript in the page. */
    loadBco() {
      const code = readDistCode();
      win.eval(code);
      return win.BCO;
    },

    /** Evaluate arbitrary source in the page (used for small compatibility stubs). */
    evalInWindow(source) {
      return win.eval(source);
    },

    /** Wait for window.BCO to appear after asynchronous bootstrap work. */
    async waitForBco(timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (win.BCO) {
          await sleep(10);
          return win.BCO;
        }
        await sleep(10);
      }
      return win.BCO || null;
    },

    /**
     * Deliver a chat message through ChatRoomMessage (and ChatRoomMessageDisplay),
     * mirroring the R135 socket -> handler -> display pipeline closely enough for hooks.
     */
    sendMessage(opts = {}) {
      const senderNumber = opts.sender ?? ALICE_MEMBER_NUMBER;
      const senderChar =
        (win.ChatRoomCharacter || []).find((c) => c.MemberNumber === senderNumber) || {
          MemberNumber: senderNumber,
          Name: opts.name || `Member${senderNumber}`,
          LabelColor: '#cccccc',
        };
      const data = {
        Sender: senderNumber,
        Type: opts.type || 'Chat',
        Content: String(opts.text ?? ''),
      };
      if (opts.target != null) data.Target = opts.target;

      const meta = { MsgId: opts.msgId ?? nextMessageId() };
      if (opts.replyId) meta.ReplyId = opts.replyId;

      state.pendingMeta = meta;
      let div;
      try {
        if (typeof win.ChatRoomMessage === 'function') {
          div = win.ChatRoomMessage(data);
        } else {
          div = win.ChatRoomMessageDisplay(data, data.Content, senderChar, meta);
        }
      } finally {
        state.pendingMeta = null;
      }
      return div;
    },

    sendMessages(count, opts = {}) {
      const out = [];
      for (let i = 0; i < count; i++) {
        const index = (opts.startIndex ?? 0) + i;
        out.push(
          this.sendMessage({
            sender: opts.sender ?? (index % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER),
            text: opts.text ? opts.text(index) : `message ${index} ${'x'.repeat(32)}`,
            msgId: opts.msgId ? opts.msgId(index) : `m-${index}`,
            replyId: opts.replyId,
            type: opts.type,
          }),
        );
      }
      return out;
    },

    /** Adds a BC-style room separator to the chat log and makes it the active separator. */
    addRoomSeparator(roomName = 'SimRoom') {
      const chatLog = doc.getElementById('TextAreaChatLog');
      const sep = mk('div', 'ChatMessage ChatMessageAction chat-room-sep');
      sep.dataset.time = '12:00:00';
      const header = mk('button', 'chat-room-sep-header');
      header.dataset.room = roomName;
      const inner = mk('div', 'chat-room-sep-div');
      sep.append(header, inner);
      chatLog.appendChild(sep);
      win.ChatRoomSep.ActiveElem = sep;
      return sep;
    },

    countRenderedMessages() {
      const chatLog = doc.getElementById('TextAreaChatLog');
      if (!chatLog) return 0;
      let count = 0;
      for (const child of chatLog.children) {
        if (child.classList.contains('ChatMessage') && !child.classList.contains('chat-room-sep')) count++;
      }
      return count;
    },

    renderedMessages() {
      const chatLog = doc.getElementById('TextAreaChatLog');
      if (!chatLog) return [];
      return Array.from(chatLog.children).filter(
        (child) => child.classList.contains('ChatMessage') && !child.classList.contains('chat-room-sep'),
      );
    },

    renderedMessageIds() {
      return this.renderedMessages().map((el) => {
        const msgEl = el.querySelector('[msgid]');
        return msgEl ? msgEl.getAttribute('msgid') : null;
      });
    },

    chatLogNodeCount() {
      const chatLog = doc.getElementById('TextAreaChatLog');
      if (!chatLog) return 0;
      return chatLog.querySelectorAll('*').length + 1;
    },

    /** Run queued requestAnimationFrame callbacks once (snapshot semantics). */
    flushRaf(timestamp = 16) {
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, callback] of entries) callback(timestamp);
      return entries.length;
    },

    rafPending() {
      return rafQueue.size;
    },

    sleep,

    /** Simulate the game's rate limit window passing, then pump the queue. */
    advanceRateLimitWindow() {
      state.clockOffset += win.ServerSendRateLimitInterval + 100;
      if (typeof win.ServerSendQueueProcess === 'function') win.ServerSendQueueProcess();
    },

    diagnostics() {
      if (!win.BCO || typeof win.BCO.getDiagnostics !== 'function') return null;
      return win.BCO.getDiagnostics();
    },

    moduleStats(moduleId) {
      const diag = this.diagnostics();
      if (!diag || !Array.isArray(diag.modules)) return null;
      const mod = diag.modules.find((m) => m.id === moduleId);
      return mod ? mod.stats ?? null : null;
    },

    chatModule() {
      const diag = this.diagnostics();
      if (!diag || !Array.isArray(diag.modules)) return null;
      return (
        diag.modules.find((m) => m.id === 'chat-retention') ||
        diag.modules.find((m) => m.stats && typeof m.stats === 'object' && 'archiveSize' in m.stats) ||
        null
      );
    },

    consoleText(level) {
      return capture[level].join('\n');
    },

    close() {
      try {
        dom.window.close();
      } catch {
        // Ignore teardown errors.
      }
    },
  };

  if (withSdk) sim.loadSdk();

  return sim;
}

/**
 * Boots a simulation and evaluates BCO in it. Throws when BCO does not initialise.
 */
export async function bootSim(options = {}) {
  const sim = createSim(options);
  sim.loadBco();
  const bco = await sim.waitForBco();
  if (!bco) {
    const details = JSON.stringify(sim.capture);
    sim.close();
    throw new Error(`BCO did not expose window.BCO. Captured console: ${details}`);
  }
  return sim;
}
