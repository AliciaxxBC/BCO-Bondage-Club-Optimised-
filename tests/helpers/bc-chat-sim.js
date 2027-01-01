/**
 * BCO simulated Bondage Club (R135-like) environment for integration tests and benchmarks.
 *
 * IMPORTANT: This is a simulation. It reproduces the relevant R135 chat, memory and
 * networking behaviours inside JSDOM. It is not the real game and it has no layout engine.
 * The official Mod SDK v1.2.0 release file is evaluated unmodified as the SDK under test.
 *
 * R135 fidelity notes:
 * - Room separators use `.chat-room-sep-collapse[aria-expanded="true|false"]`; collapsing
 *   hides following siblings until the next separator; the header `.chat-room-sep-header`
 *   carries `data-messages` for messages received while collapsed.
 * - The reply indicator button queries `#TextAreaChatLog [msgid="..."]` directly and
 *   returns when the message is not rendered; reply preview buttons capture the element
 *   returned by `ChatRoomMessageGetById` when the reply is displayed.
 * - `ChatRoomMessage` extracts `MsgId`/`ReplyId` from `data.Dictionary`. The game's
 *   `ServerSendQueueProcess` adds `{ Tag: "MsgId", MsgId }` to ChatRoomChat payloads
 *   (Chat/Emote/Whisper) when they are actually emitted.
 * - `MainCanvas`, `DrawingGetTextSize`, `RectFitIntoRect` and
 *   `ExtendedItemRequirementCheckMessageMemo` are top-level lexical bindings in R135,
 *   not window properties. The simulation injects them as real global lexical bindings
 *   (via a classic script element) so lexical lookups behave like the game.
 * - `ServerSendRateLimitQueue` is exposed as a window property for test compatibility;
 *   BCO's helpers also support the game's lexical binding path.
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
        <button id="chat-room-reply-indicator-close"></button>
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
  'ChatRoomScrollHistory',
  'ChatRoomMessageGetById',
  'ChatRoomMessageGetReplyId',
  'ChatRoomMessageGetReplyName',
  'ChatRoomMessageGetReplyContent',
  'ChatRoomMessageGetType',
  'ChatRoomMessageSetReply',
  'ChatRoomMessageReplyStop',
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
  'fragmentText',
  'GetWrapTextSize',
];

/**
 * Creates a fresh simulated Bondage Club page.
 *
 * @param {object} [options]
 * @param {boolean} [options.withSdk=true] Evaluate the official Mod SDK release in the page.
 * @param {boolean} [options.withOptionalFunctions=true] Define optional game functions.
 * @param {boolean} [options.withMenuFunctions=true] Define R135 menu/text-prefetch functions and hook targets.
 * @param {boolean} [options.withGameReady=true] Expose a controllable GameReadyState.load promise.
 * @returns {object} simulation handle
 */
export function createSim(options = {}) {
  const { withSdk = true, withOptionalFunctions = true, withMenuFunctions = true, withGameReady = true } = options;

  const capture = { log: [], info: [], warn: [], error: [], alerts: [], jsdomErrors: [], windowErrors: [] };
  const rafQueue = new Map();
  let nextRafId = 1;
  const idleQueue = new Map();
  let nextIdleId = 1;
  const idleStats = { requested: 0, cancelled: 0, options: [] };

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

      // Deterministic idle callbacks (requestIdleCallback is not provided by JSDOM).
      window.requestIdleCallback = (callback, options) => {
        const id = nextIdleId++;
        idleQueue.set(id, { callback, options });
        idleStats.requested += 1;
        idleStats.options.push(options);
        return id;
      };
      window.cancelIdleCallback = (id) => {
        if (idleQueue.delete(id)) idleStats.cancelled += 1;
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
    outboundMsgCounter: 0,
    serverQueueProcessCalls: 0,
    measureTextCalls: 0,
    fragmentTextBaseCalls: 0,
    getWrapTextSizeBaseCalls: 0,
    replyIndicatorClicks: 0,
    replyPreviewClicks: 0,
    scrollToReplyCalls: [],
    scrollIntoViewCalls: 0,
    cacheClears: { drawingTextSize: 0, rectFitIntoRect: 0, extendedItemRequirement: 0 },
    idle: idleStats,
    textFetchLog: [],
    textFetchCounts: Object.create(null),
    dialogBuildCalls: 0,
    dialogStatus: null,
    gameReadyResolved: false,
    // v1.5: bounded call-order trace for equip-flow integration tests.
    callOrder: [],
    // v1.4 simulated game image cache (R135 Scripts/ImageCache.js shape).
    imageGets: [],
    imageGetsByUrl: Object.create(null),
    imageLoads: [],
    imageLoadsByUrl: Object.create(null),
    imageDeletes: [],
    imageClears: 0,
    imageLoadMode: 'sync',
    hiddenItems: new Set(),
  };
  win.__sim = state;

  /** Record one bounded call-order marker (v1.5 equip-flow tests only). */
  const recordCall = (name) => {
    if (state.callOrder.length >= 400) state.callOrder.splice(0, state.callOrder.length - 200);
    state.callOrder.push(name);
  };

  const mk = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  };

  // ── Canvas text (fragmentText support) ────────────────────────────────────
  // R135 declares `let MainCanvas` in Drawing.js. It is injected as a real global
  // lexical binding below, not as a window property.
  const mainCanvas = {
    font: '12px Arial',
    measureText(text) {
      state.measureTextCalls += 1;
      return { width: String(text).length * 7 };
    },
    fillText() {
      // Drawing output is not simulated.
    },
  };

  // R135 CommonMemoize caches are top-level const lexical bindings with clearCache().
  const lexicalCaches = {
    drawingTextSize: {
      clearCache() {
        state.cacheClears.drawingTextSize += 1;
      },
    },
    rectFitIntoRect: {
      clearCache() {
        state.cacheClears.rectFitIntoRect += 1;
      },
    },
    extendedItemRequirement: {
      clearCache() {
        state.cacheClears.extendedItemRequirement += 1;
      },
    },
  };

  // ── Game state ────────────────────────────────────────────────────────────
  const player = {
    MemberNumber: PLAYER_MEMBER_NUMBER,
    Name: 'SimPlayer',
    Nickname: null,
    CharacterID: 'sim-char',
    LabelColor: '#00aaff',
    AssetFamily: 'Female3DCG',
    Type: 'player',
    Inventory: [],
    PermissionItems: {},
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = Array.isArray(value) ? value : [];
    },
    ChatSettings: {
      PreserveChat: true,
      ColorNames: true,
      ShowActivities: true,
      DisplayTimestamps: true,
    },
    GameplaySettings: {},
    ImmersionSettings: {},
    ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
    get ActivePose() {
      return Object.values(this.ActivePoseMapping);
    },
    set ActivePose(poses) {
      const list = Array.isArray(poses) ? poses : [poses];
      const mapping = {};
      for (const name of list) {
        const pose = win.PoseRecord && win.PoseRecord[name];
        if (pose) mapping[pose.Category] = name;
      }
      this.ActivePoseMapping = mapping;
    },
    AllowedActivePoseMapping: {},
    PoseMapping: {},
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

  // R135 `GameReadyState` is a top-level lexical const; the window property below
  // is the fallback path read by BCO's menu-preload module and is controllable here.
  let resolveGameReady = null;
  let rejectGameReady = null;
  if (withGameReady) {
    const gameLoadPromise = new Promise((resolve, reject) => {
      resolveGameReady = resolve;
      rejectGameReady = reject;
    });
    win.GameReadyState = { load: gameLoadPromise };
  }
  // Deterministic R135-shaped pose metadata used by the BCO helper pose cache.
  win.PoseRecord = {
    BaseLower: { Name: 'BaseLower', Category: 'BodyLower' },
    BaseUpper: { Name: 'BaseUpper', Category: 'BodyUpper' },
    Kneel: { Name: 'Kneel', Category: 'BodyLower' },
    KneelingSpread: { Name: 'KneelingSpread', Category: 'BodyLower' },
    LegsClosed: { Name: 'LegsClosed', Category: 'BodyLower' },
    Spread: { Name: 'Spread', Category: 'BodyLower' },
    Hogtied: { Name: 'Hogtied', Category: 'BodyFull' },
    TapedHands: { Name: 'TapedHands', Category: 'BodyHands' },
  };
  win.PoseFemale3DCG = Object.values(win.PoseRecord);
  win.CurrentModule = 'Character';
  win.CurrentScreen = 'Login';
  win.ScreenIsLoading = false;
  win.ChatSearchSpace = undefined;
  win.DialogInventory = [];
  win.DialogInventoryOffset = 0;
  win.DialogMenuMode = 'dialog';

  // ── Chat DOM helpers (modelled on R135 ChatRoom.js) ───────────────────────
  const fn = {};

  const getMsgIdFromEl = (el) => {
    try {
      const node = el && typeof el.querySelector === 'function' ? el.querySelector('[msgid]') : null;
      const id = node && typeof node.getAttribute === 'function' ? node.getAttribute('msgid') : null;
      return id == null || id === '' ? null : id;
    } catch {
      return null;
    }
  };

  const refreshSepHeader = (sep) => {
    const header = sep && sep.querySelector ? sep.querySelector('.chat-room-sep-header') : null;
    if (!header) return;
    const count = Number.parseInt(header.dataset.messages ?? '', 10) || 0;
    const room = header.dataset.room ?? '';
    header.textContent = count > 0 ? `${room} ✉${count}` : room;
  };

  win.ChatRoomSep = {
    ActiveElem: null,
    IsCollapsed(roomSep) {
      const button = roomSep && roomSep.querySelector ? roomSep.querySelector('.chat-room-sep-collapse') : null;
      return !!button && button.getAttribute('aria-expanded') === 'false';
    },
    Uncollapse(roomSep) {
      const button = roomSep && roomSep.querySelector ? roomSep.querySelector('.chat-room-sep-collapse') : null;
      if (!button || button.getAttribute('aria-expanded') === 'true') return;
      button.setAttribute('aria-expanded', 'true');
      button.innerText = '˅';
      let sibling = roomSep.nextElementSibling;
      while (sibling && !sibling.classList.contains('chat-room-sep')) {
        sibling.toggleAttribute('hidden', false);
        sibling = sibling.nextElementSibling;
      }
      const header = button.nextElementSibling;
      if (header && header.classList.contains('chat-room-sep-header')) {
        header.dataset.messages = '';
        refreshSepHeader(roomSep);
      }
    },
    Collapse(roomSep) {
      const button = roomSep && roomSep.querySelector ? roomSep.querySelector('.chat-room-sep-collapse') : null;
      if (!button || button.getAttribute('aria-expanded') === 'false') return;
      button.setAttribute('aria-expanded', 'false');
      button.innerText = '˃';
      let sibling = roomSep.nextElementSibling;
      while (sibling && !sibling.classList.contains('chat-room-sep')) {
        sibling.toggleAttribute('hidden', true);
        sibling = sibling.nextElementSibling;
      }
    },
    GetDisplayName(roomSep) {
      const header = roomSep && roomSep.querySelector ? roomSep.querySelector('.chat-room-sep-header') : null;
      return header ? [header.dataset.room ?? ''] : [];
    },
  };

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
    state.appendCalls += 1;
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

    // R135 checks the active collapsed separator before appending the new message.
    const activeSep = win.ChatRoomSep && win.ChatRoomSep.ActiveElem;
    if (activeSep && win.ChatRoomSep.IsCollapsed(activeSep)) {
      if (isPlayerMessage) {
        win.ChatRoomSep.Uncollapse(activeSep);
      } else {
        div.toggleAttribute('hidden', true);
        const button = activeSep.querySelector('.chat-room-sep-header');
        if (button) {
          button.dataset.messages = String((Number.parseInt(button.dataset.messages ?? '', 10) || 0) + 1);
          refreshSepHeader(activeSep);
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

  fn.ChatRoomMessageGetReplyId = function ChatRoomMessageGetReplyId() {
    const chatInput = doc.getElementById('InputChat');
    if (!chatInput) return null;
    return chatInput.getAttribute('reply-id');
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

  fn.ChatRoomMessageReplyStop = function ChatRoomMessageReplyStop() {
    const chatInput = doc.getElementById('InputChat');
    const indicator = doc.getElementById('chat-room-reply-indicator');
    if (indicator) indicator.toggleAttribute('hidden', true);
    if (chatInput) {
      chatInput.removeAttribute('reply-id');
      fn.ChatRoomInputResize(chatInput);
    }
  };

  fn.ChatRoomMessageSetReply = function ChatRoomMessageSetReply(msgId) {
    const chatInput = doc.getElementById('InputChat');
    const replyMessage = typeof win.ChatRoomMessageGetById === 'function' ? win.ChatRoomMessageGetById(msgId) : null;
    if (!chatInput || !replyMessage) return;
    chatInput.setAttribute('reply-id', msgId);

    const type = typeof win.ChatRoomMessageGetType === 'function' ? win.ChatRoomMessageGetType(msgId) : 'Chat';
    const isWhisper = type === 'Whisper';
    const parseAttr = (value) => {
      if (value == null || value === '') return null;
      const parsed = Number.parseInt(value, 10);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const sender = parseAttr(replyMessage.getAttribute('data-sender'));
    const target = parseAttr(replyMessage.getAttribute('data-target'));
    const receiver = (sender === win.Player.MemberNumber ? target : sender) ?? -1;
    if (isWhisper && receiver !== -1 && win.ChatRoomTargetMemberNumber !== receiver) {
      chatInput.value = `/whisper ${receiver} ${String(chatInput.value || '').replace(/\/whisper\s*\d+ ?/u, '')}`;
    }

    const replyIndicator = doc.getElementById('chat-room-reply-indicator');
    const replyIndicatorText = doc.querySelector('#chat-room-reply-indicator-text .button-label');
    const replyName = typeof win.ChatRoomMessageGetReplyName === 'function'
      ? win.ChatRoomMessageGetReplyName(msgId, isWhisper)
      : null;
    if (replyIndicatorText) replyIndicatorText.textContent = `Reply: ${replyName || 'a message'}`;
    if (replyIndicator) replyIndicator.toggleAttribute('hidden', false);
    fn.ChatRoomInputResize(chatInput);
    if (typeof chatInput.focus === 'function') chatInput.focus();
  };

  fn.ChatRoomScrollToReplyID = function ChatRoomScrollToReplyID(msg) {
    if (!msg) return;
    state.scrollToReplyCalls.push({
      connected: msg.isConnected === true,
      msgId: getMsgIdFromEl(msg),
    });
    if (typeof msg.scrollIntoView === 'function') {
      try {
        state.scrollIntoViewCalls += 1;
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
    state.inputResizeCalls += 1;
    void chatInput;
  };

  fn.ChatRoomChatInputChangeHandler = function ChatRoomChatInputChangeHandler(event) {
    state.inputHandlerCalls += 1;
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

  // R135 Drawing.js fragmentText (exact algorithm; uses the current MainCanvas.font).
  fn.fragmentText = function fragmentText(text, maxWidth) {
    state.fragmentTextBaseCalls += 1;
    let words = text.split(' ');
    const lines = [];
    let line = '';

    if (mainCanvas.measureText(text).width < maxWidth) {
      return [text];
    }

    while (words.length > 0) {
      while (mainCanvas.measureText(words[0]).width >= maxWidth) {
        const temp = words[0];
        words[0] = temp.slice(0, -1);
        if (words.length > 1) {
          words[1] = temp.slice(-1) + words[1];
        } else {
          words.push(temp.slice(-1));
        }
      }
      if (mainCanvas.measureText(line + words[0]).width < maxWidth) {
        line += `${words.shift()} `;
      } else {
        lines.push(line);
        line = '';
      }
      if (words.length === 0) {
        lines.push(line);
      }
    }
    return lines;
  };

  // R135 Drawing.js GetWrapTextSize (exact algorithm; shrinks MainCanvas.font until the
  // wrapped text fits MaxLine). It calls the global (possibly hooked) fragmentText and
  // recursively calls the global (possibly hooked) GetWrapTextSize.
  fn.GetWrapTextSize = function GetWrapTextSize(Text, Width, MaxLine) {
    state.getWrapTextSizeBaseCalls += 1;
    if (mainCanvas.measureText(Text).width <= Width) return;

    const fragment = typeof win.fragmentText === 'function' ? win.fragmentText : fn.fragmentText;
    const words = fragment(Text, Width);
    let line = '';
    let LineCount = 1;
    for (let n = 0; n < words.length; n++) {
      const testLine = line + words[n] + ' ';
      if (mainCanvas.measureText(testLine).width > Width && n > 0) {
        line = words[n] + ' ';
        LineCount++;
      } else line = testLine;
    }
    if (LineCount > MaxLine) {
      mainCanvas.font = `${parseInt(mainCanvas.font.substring(0, 2), 10) - 2}px arial`;
      const reenter = typeof win.GetWrapTextSize === 'function' ? win.GetWrapTextSize : fn.GetWrapTextSize;
      reenter(Text, Width, MaxLine);
    }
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
      const reply = mk('button', 'chat-room-message-reply truncated-text');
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
        // R135 reply preview button: scroll to the captured element, then dispatch click on it.
        reply.addEventListener('click', (event) => {
          state.replyPreviewClicks += 1;
          if (typeof win.ChatRoomScrollToReplyID === 'function') win.ChatRoomScrollToReplyID(replyMessage);
          try {
            const PointerCtor = win.PointerEvent || win.MouseEvent;
            replyMessage.dispatchEvent(new PointerCtor('click', event));
          } catch {
            // Click dispatch on detached nodes has no effect in the simulation.
          }
        });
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
    state.messagesIn += 1;
    if (!data || typeof data !== 'object') return undefined;
    if (typeof win.ChatRoomMessageDisplay !== 'function') return undefined;
    const sender =
      (win.ChatRoomCharacter || []).find((c) => c.MemberNumber === data.Sender) || {
        MemberNumber: data.Sender,
        Name: `Member${data.Sender}`,
        LabelColor: '#cccccc',
      };

    let meta = state.pendingMeta;
    state.pendingMeta = null;
    if (!meta) {
      meta = {};
      const dictionary = Array.isArray(data.Dictionary) ? data.Dictionary : [];
      for (const entry of dictionary) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.Tag === 'MsgId' && typeof entry.MsgId === 'string') meta.MsgId = entry.MsgId;
        if (entry.Tag === 'ReplyId' && typeof entry.ReplyId === 'string') meta.ReplyId = entry.ReplyId;
      }
      if (meta.MsgId === undefined && data.MsgId != null) meta.MsgId = data.MsgId;
      if (meta.ReplyId === undefined && data.ReplyId != null) meta.ReplyId = data.ReplyId;
    }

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
      win.ServerSend('ChatRoomChat', { Content: msg, Type: 'Chat', Dictionary: [] });
    }
  };

  // R135 ChatRoomScrollHistory: PageUp/PageDown recall over ChatRoomLastMessage.
  fn.ChatRoomScrollHistory = function ChatRoomScrollHistory(up) {
    if (up && win.ChatRoomLastMessageIndex > 0) {
      win.ChatRoomLastMessageIndex--;
    } else if (!up && win.ChatRoomLastMessageIndex < win.ChatRoomLastMessage.length) {
      win.ChatRoomLastMessageIndex++;
    }
    const input = doc.getElementById('InputChat');
    if (input) input.value = win.ChatRoomLastMessage[win.ChatRoomLastMessageIndex] ?? '';
  };

  fn.ChatRoomClearAllElements = function ChatRoomClearAllElements() {
    const preserve = win.Player && win.Player.ChatSettings ? win.Player.ChatSettings.PreserveChat ?? true : true;
    const wrapper = doc.getElementById('chat-room-wrapper');
    if (!wrapper) return;
    if (preserve) wrapper.toggleAttribute('hidden', true);
    else wrapper.remove();
  };

  fn.ChatRoomLeave = function ChatRoomLeave(clearCharacters = false) {
    state.leaves += 1;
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
    state.serverQueueProcessCalls += 1;
    const nowMs = Date.now() + state.clockOffset;
    state.rateTimes = state.rateTimes.filter((time) => nowMs - time < win.ServerSendRateLimitInterval);
    while (state.rateTimes.length < win.ServerSendRateLimit && win.ServerSendRateLimitQueue.length > 0) {
      const item = win.ServerSendRateLimitQueue.shift();
      if (item && item.Message === 'ChatRoomChat') {
        const data = item.args && item.args[0];
        if (
          data &&
          ['Chat', 'Emote', 'Whisper'].includes(data.Type) &&
          (Array.isArray(data.Dictionary) || data.Dictionary === undefined)
        ) {
          data.Dictionary = data.Dictionary ?? [];
          state.outboundMsgCounter += 1;
          data.Dictionary.push({ Tag: 'MsgId', MsgId: `sim-out-msg-${state.outboundMsgCounter}` });
        }
      }
      if (item) state.emitted.push(item);
      state.rateTimes.push(nowMs);
    }
  };

  fn.ServerSend = function ServerSend(Message, ...args) {
    const exempt = ['AccountCreate', 'AccountLogin', 'PasswordReset', 'PasswordResetProcess'];
    if (win.Player.CharacterID === '' && !exempt.includes(Message)) return;
    state.outboundSequence += 1;
    win.ServerSendRateLimitQueue.push({ Message, args });
    if (typeof win.ServerSendQueueProcess === 'function') {
      win.ServerSendQueueProcess();
    } else {
      fn.ServerSendQueueProcess();
    }
  };

  fn.ServerConnect = function ServerConnect() {
    win.ServerIsConnected = true;
    state.connects += 1;
  };

  fn.ServerDisconnect = function ServerDisconnect(data, close = false) {
    if (!win.ServerIsConnected) return;
    win.ServerIsConnected = false;
    state.disconnects += 1;
    state.lastDisconnectReason = data ?? null;
    void close;
  };

  fn.ServerReconnecting = function ServerReconnecting() {
    state.reconnectAttempts += 1;
  };

  // ── R135-like menu subset (for v1.3 menu hooks) ───────────────────────────
  // Minimal but faithful implementations of the R135 functions read by
  // menu-cache / menu-preload. This is a simulation, not the full UI.
  const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const dialogSortOrder = Object.freeze({
    Enabled: 1,
    Equipped: 2,
    BothFavoriteUsable: 3,
    TargetFavoriteUsable: 4,
    PlayerFavoriteUsable: 5,
    Usable: 6,
    TargetFavoriteUnusable: 7,
    PlayerFavoriteUnusable: 8,
    Unusable: 9,
    Blocked: 10,
  });
  win.DialogSortOrder = dialogSortOrder;

  const assetMap = new Map();

  // ── R135-like ImageCache + DrawGetImage (Scripts/ImageCache.js, Drawing.js) ──
  // CachedImage states: uncached -> loading -> loaded | failed. The public cache
  // shape mirrors ImageCache (get/has/delete/clear/forEach/totalImages + cache Map).
  // BCO must only call the game's own DrawGetImage/DrawImageCache.get and must
  // never call delete/clear/unload on shared game entries.
  const makeCachedImage = (url) => {
    let waiting = null;
    const settle = (err) => {
      if (!waiting) return;
      const current = waiting;
      waiting = null;
      if (err) current.reject(err);
      else current.resolve(entry);
    };
    const entry = {
      url,
      state: 'uncached',
      data: null,
      lastUsed: 0,
      isLoaded() {
        return this.state === 'loaded';
      },
      isLoading() {
        return this.state === 'loading';
      },
      isFailing() {
        return this.state === 'failed';
      },
      isDoneLoading() {
        return this.state === 'loaded' || this.state === 'failed';
      },
      // R135 CachedImage.loaded(): resolves when loaded, rejects on failure or unload.
      loaded() {
        if (this.isLoaded()) return Promise.resolve(this);
        if (this.isFailing()) return Promise.reject(new Error('Failed to load image ' + this.url));
        if (!waiting) {
          let resolve = () => {};
          let reject = () => {};
          const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
          });
          waiting = { promise, resolve, reject };
        }
        return waiting.promise;
      },
      _settle(err) {
        settle(err);
      },
      unload() {
        if (this.state === 'uncached') return;
        this.data = null;
        this.state = 'uncached';
        settle(new Error('Image unloaded before it finished loading ' + this.url));
      },
    };
    return entry;
  };
  const imageCacheStore = {
    name: 'draw',
    cache: new Map(),
    has(url) {
      return this.cache.has(url);
    },
    get(url) {
      const key = String(url);
      state.imageGets.push(key);
      state.imageGetsByUrl[key] = (state.imageGetsByUrl[key] || 0) + 1;
      let image = this.cache.get(key);
      if (!image) {
        image = makeCachedImage(key);
        this.cache.set(key, image);
      }
      image.lastUsed = Date.now();
      if (image.state === 'uncached') {
        image.state = 'loading';
        state.imageLoads.push(key);
        state.imageLoadsByUrl[key] = (state.imageLoadsByUrl[key] || 0) + 1;
        if (state.imageLoadMode === 'sync') {
          image.data = { width: 225, height: 275 };
          image.state = 'loaded';
          image._settle();
        }
      }
      return image;
    },
    delete(url) {
      const key = String(url);
      state.imageDeletes.push(key);
      const known = this.cache.get(key);
      if (!known) return;
      known.unload();
      this.cache.delete(key);
    },
    clear() {
      state.imageClears += 1;
      for (const image of this.cache.values()) image.unload();
      this.cache.clear();
    },
    forEach(callback) {
      this.cache.forEach(callback);
    },
    totalImages() {
      return this.cache.size;
    },
  };
  win.DrawImageCache = imageCacheStore;
  fn.DrawGetImage = function DrawGetImage(url) {
    // R135: DrawGetImage(url) calls DrawImageCache.get(url) and returns data only when loaded.
    const image = win.DrawImageCache.get(url);
    return image.isLoaded() ? image.data : undefined;
  };
  fn.AssetGetPreviewPath = function AssetGetPreviewPath(A) {
    return `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`;
  };
  fn.CharacterAppearanceItemIsHidden = function CharacterAppearanceItemIsHidden(Name, GroupName) {
    return state.hiddenItems.has(`${GroupName || ''}/${Name || ''}`);
  };
  win.DrawGetImage = fn.DrawGetImage;
  win.AssetGetPreviewPath = fn.AssetGetPreviewPath;
  win.CharacterAppearanceItemIsHidden = fn.CharacterAppearanceItemIsHidden;

  const makeGroup = (name, allowNone) => {
    const group = {
      Name: name,
      Family: 'Female3DCG',
      AllowNone: allowNone,
      Clothing: name.startsWith('Cloth'),
      Asset: [],
      IsAppearance() {
        return true;
      },
    };
    win.AssetGroup.push(group);
    return group;
  };
  win.Asset = [];
  win.AssetGroup = [];
  win.AssetBuyGroupMap = new Map();
  const groupHair = makeGroup('Hair', false);
  makeGroup('Cloth', true);
  makeGroup('ItemArms', true);
  makeGroup('ItemHands', true);
  void groupHair;

  const makeAsset = (def) => {
    const group = typeof def.group === 'string' ? win.AssetGroup.find((g) => g.Name === def.group) : def.group;
    const asset = {
      Name: def.name,
      Description: def.description ?? def.name,
      Group: group,
      Gender: def.gender,
      AvailableLocations: def.availableLocations ?? ['Appearance'],
      Value: def.value ?? 0,
      BuyGroup: def.buyGroup ?? null,
      DefaultColor: def.defaultColor ?? ['#ffffff'],
      Difficulty: def.difficulty ?? 0,
      Effect: def.effect ?? [],
      Attribute: def.attribute ?? [],
      Prerequisite: def.prerequisite,
      AllowActivePose: def.allowActivePose,
      Enable: true,
      IsLock: false,
      DynamicGroupName: def.dynamicGroupName ?? group.Name,
      DynamicPreviewImage:
        typeof def.dynamicPreviewImage === 'function' ? def.dynamicPreviewImage : function () { return ''; },
    };
    group.Asset.push(asset);
    win.Asset.push(asset);
    assetMap.set(`${group.Name}/${asset.Name}`, asset);
    return asset;
  };

  makeAsset({ group: 'Hair', name: 'HairDefault', availableLocations: ['Appearance'], value: 0 });
  makeAsset({ group: 'Hair', name: 'HairPonytail', gender: 'F', availableLocations: ['Appearance'], value: 0 });
  makeAsset({ group: 'Hair', name: 'HairShort', gender: 'M', availableLocations: ['Appearance'], value: 0 });
  makeAsset({ group: 'Hair', name: 'HairChatOnly', availableLocations: ['ChatRoom'], value: 5 });
  makeAsset({ group: 'Hair', name: 'HairOwnedOnly', availableLocations: [], value: 10 });
  makeAsset({ group: 'Hair', name: 'HairAppearanceBought', availableLocations: ['Appearance'], value: 7 });
  for (let i = 1; i <= 12; i++) {
    makeAsset({
      group: 'Cloth',
      name: `Cloth${i}`,
      availableLocations: ['Appearance'],
      value: 0,
      prerequisite: i % 2 === 0 ? ['NoItemArms'] : undefined,
      gender: i % 3 === 0 ? 'F' : undefined,
    });
  }
  makeAsset({
    group: 'Cloth',
    name: 'ClothOwnedOnly',
    availableLocations: [],
    value: 10,
    prerequisite: ['NoItemArms'],
  });
  makeAsset({ group: 'ItemArms', name: 'ArmRope', availableLocations: ['Appearance'], value: 0 });
  makeAsset({ group: 'ItemHands', name: 'HandWraps', availableLocations: ['Appearance'], value: 0 });

  fn.AssetGet = function AssetGet(Family, Group, Name) {
    const asset = assetMap.get(`${Group}/${Name}`) ?? null;
    return asset && asset.Group.Family === Family ? asset : null;
  };
  fn.ChatSearchGetSpace = function ChatSearchGetSpace() {
    return win.ChatRoomData?.Space ?? win.ChatSearchSpace ?? 'X';
  };
  fn.ChatSelectGendersAllowed = function ChatSelectGendersAllowed(space, genders) {
    return !(space == 'M' && genders.includes('F')) && !(space == '' && genders.includes('M'));
  };
  fn.ServerPlayerIsInChatRoom = function ServerPlayerIsInChatRoom() {
    return win.CurrentModule === 'Online' && win.CurrentScreen === 'ChatRoom';
  };
  fn.CharacterAppearanceGenderAllowed = function CharacterAppearanceGenderAllowed(asset) {
    return !asset.Gender || !win.ServerPlayerIsInChatRoom() || win.ChatSelectGendersAllowed(win.ChatSearchGetSpace(), [asset.Gender]);
  };
  fn.InventoryAvailable = function InventoryAvailable(C, Name, Group) {
    if ((C.Inventory || []).find((i) => i.Group === Group && i.Name === Name)) return true;
    const asset = win.AssetGet(C.AssetFamily, Group, Name);
    if (!asset) return false;
    if ((asset.AvailableLocations || []).some((loc) => String(win.CurrentScreen).startsWith(loc) || win.ChatSearchGetSpace() === loc)) return true;
    if (asset.Value === 0) return true;
    if (asset.BuyGroup != null) return false;
    return false;
  };
  fn.InventoryIsPermissionBlocked = function InventoryIsPermissionBlocked(C, AssetName, AssetGroup, AssetType) {
    if (!AssetType) return C.PermissionItems?.[`${AssetGroup}/${AssetName}`]?.Permission === 'Block';
    return C.PermissionItems?.[`${AssetGroup}/${AssetName}`]?.TypePermissions?.[AssetType] === 'Block';
  };
  fn.InventoryGet = function InventoryGet(C, AssetGroup) {
    return (C.Appearance || []).find((A) => A.Asset.Group.Family === C.AssetFamily && A.Asset.Group.Name === AssetGroup) ?? null;
  };
  fn.AppearanceItem = {
    fromAsset(asset, options = {}) {
      return {
        Asset: asset,
        Property: isPlainObject(options.Property) ? options.Property : {},
        Color: Array.isArray(options.Color) ? [...options.Color] : [...(asset.DefaultColor || [])],
        Difficulty:
          typeof options.Difficulty === 'number' && Number.isFinite(options.Difficulty)
            ? options.Difficulty
            : asset.Difficulty ?? 0,
      };
    },
  };
  fn.CharacterLoadSimple = function CharacterLoadSimple(CharacterID) {
    const existing = (win.Character || []).find((c) => c && c.CharacterID === CharacterID);
    if (existing) return existing;
    const helper = {
      ID: 90000 + win.Character.length,
      CharacterID,
      AssetFamily: 'Female3DCG',
      Type: 'simple',
      Name: '',
      Inventory: [],
      PermissionItems: {},
      _Appearance: [],
      get Appearance() {
        return this._Appearance;
      },
      set Appearance(value) {
        this._Appearance = Array.isArray(value) ? value : [];
      },
      Effect: [],
      Tints: [],
      Attribute: [],
      _BlindLevel: undefined,
      AllowedActivePoseMapping: {},
      ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
      get ActivePose() {
        return Object.values(this.ActivePoseMapping);
      },
      set ActivePose(poses) {
        const list = Array.isArray(poses) ? poses : [poses];
        const mapping = {};
        for (const name of list) {
          const pose = win.PoseRecord && win.PoseRecord[name];
          if (pose) mapping[pose.Category] = name;
        }
        this.ActivePoseMapping = mapping;
      },
      PoseMapping: {},
      IsPlayer() {
        return false;
      },
    };
    win.Character.push(helper);
    return helper;
  };
  fn.InventoryRemove = function InventoryRemove(C, AssetGroup) {
    recordCall('InventoryRemove');
    const groups = Array.isArray(AssetGroup) ? AssetGroup : [AssetGroup];
    C._Appearance = (C.Appearance || []).filter((item) => !groups.includes(item.Asset.Group.Name));
    return [];
  };
  fn.CharacterAppearanceSetItem = function CharacterAppearanceSetItem(C, group, asset, color = null, difficultyFactor = null) {
    recordCall('CharacterAppearanceSetItem');
    let initExtendedItem = true;
    let difficulty = difficultyFactor ?? 0;
    let itemColor = color;
    if (isPlainObject(itemColor)) {
      difficulty = itemColor.difficultyFactor ?? 0;
      initExtendedItem = itemColor.initExtendedItem ?? true;
      itemColor = itemColor.color;
    }
    void initExtendedItem;
    const prevItem = win.InventoryGet(C, group);
    if (prevItem) {
      fn.InventoryRemove(C, prevItem.Asset.Group.Name, { refresh: false });
    }
    if (!asset) return null;
    if (prevItem && Array.isArray(prevItem.Color) && !Array.isArray(itemColor)) {
      itemColor = prevItem.Color;
    }
    let resolvedColor = null;
    if (itemColor === 'Default') resolvedColor = [...(asset.DefaultColor || [])];
    else if (Array.isArray(itemColor)) resolvedColor = itemColor;
    const NA = fn.AppearanceItem.fromAsset(asset, resolvedColor ? { Color: resolvedColor } : {});
    NA.Difficulty = (asset.Difficulty ?? 0) + difficulty;
    if (!Array.isArray(C._Appearance)) C._Appearance = [];
    C._Appearance.push(NA);
    return NA;
  };
  fn.CharacterRefresh = function CharacterRefresh(C, Push = true, RefreshDialog = true) {
    recordCall('CharacterRefresh');
    void Push;
    void RefreshDialog;
    const loadEffect = typeof win.CharacterLoadEffect === 'function' ? win.CharacterLoadEffect : fn.CharacterLoadEffect;
    loadEffect(C);
    const poseRefresh = typeof win.PoseRefresh === 'function' ? win.PoseRefresh : fn.PoseRefresh;
    poseRefresh(C);
    if (C) C.MustDraw = false;
    return undefined;
  };
  fn.InventoryWear = function InventoryWear(
    C,
    AssetName,
    AssetGroup,
    ItemColor = null,
    Difficulty = null,
    MemberNumber = null,
    Craft = null,
    Refresh = true,
  ) {
    recordCall('InventoryWear');
    void MemberNumber;
    void Craft;
    const A = win.AssetGet(C.AssetFamily, AssetGroup, AssetName);
    if (!A) return null;
    const item = fn.CharacterAppearanceSetItem(
      C,
      AssetGroup,
      A,
      ItemColor === 'Default' ? null : ItemColor,
      Difficulty ?? undefined,
    );
    if (!item) return null;
    if (Refresh) fn.CharacterRefresh(C, true);
    return item;
  };
  fn.InventoryWearItems = function InventoryWearItems(C, items, options = undefined) {
    recordCall('InventoryWearItems');
    items = Array.isArray(items) ? items : [items];
    if (!items.length) return [];
    const deduplicated = new Map(
      items.filter((item) => isPlainObject(item)).map((item) => [item.Asset?.Group, item]),
    );
    const invalidated = items.filter((i) => i != null && deduplicated.get(i.Asset?.Group) !== i);
    const validated = [];
    for (const item of deduplicated.values()) {
      if (!win.Asset.includes(item.Asset)) {
        invalidated.push(item);
        continue;
      }
      if (!isPlainObject(item.Property)) item.Property = {};
      if (!Array.isArray(item.Color)) item.Color = [...(item.Asset.DefaultColor || [])];
      if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) {
        item.Difficulty = item.Asset.Difficulty ?? 0;
      }
      if (!(item.Craft === undefined || isPlainObject(item.Craft))) delete item.Craft;
      validated.push(item);
    }
    if (invalidated.length) {
      win.console.error(
        `Skipping ${invalidated.length} invalid items:`,
        invalidated.map((item) => `${item.Asset?.Group?.Name}/${item.Asset?.Name}`).sort().join(', '),
      );
    }
    if (!validated.length) return [];
    fn.InventoryRemove(
      C,
      validated.map((item) => item.Asset.Group.Name),
      options,
    );
    C._Appearance.push(...validated);
    return validated;
  };
  fn.InventoryReplaceAppearance = function InventoryReplaceAppearance(C, items, options = undefined) {
    recordCall('InventoryReplaceAppearance');
    const { neverFallback = false } = options ?? {};
    const mandatoryItems = [];
    const newGroups = items.map((item) => item.Asset.Group.Name);
    for (const group of win.AssetGroup) {
      if (group.AllowNone || newGroups.includes(group.Name)) continue;
      let fallbackCandidate = !neverFallback ? C.Appearance.find((i) => i.Asset.Group.Name === group.Name) : undefined;
      if (!fallbackCandidate) {
        const asset = group.Asset.find(
          (a) =>
            win.CharacterAppearanceGenderAllowed(a) &&
            win.InventoryAvailable(C, a.Name, a.Group.Name) &&
            !win.InventoryIsPermissionBlocked(C, a.Name, a.Group.Name),
        );
        fallbackCandidate = fn.AppearanceItem.fromAsset(asset ?? group.Asset[0]);
      }
      mandatoryItems.push(fallbackCandidate);
    }
    C._Appearance = [];
    fn.InventoryWearItems(C, [...mandatoryItems, ...items], options);
  };
  fn.CharacterLoadEffect = function CharacterLoadEffect(C) {
    recordCall('CharacterLoadEffect');
    if (C) {
      C._BlindLevel ??= 0;
      if (typeof C.IsPlayer === 'function') C.IsPlayer();
      C._BlindLevel = undefined;
    }
    const effects = [];
    const attributes = new Set();
    for (const item of C.Appearance || []) {
      if (item.Property && Array.isArray(item.Property.Effect)) {
        for (const effect of item.Property.Effect) {
          if (!effects.includes(effect)) effects.push(effect);
        }
      }
      if (item.Asset && Array.isArray(item.Asset.Effect)) {
        for (const effect of item.Asset.Effect) {
          if (!effects.includes(effect)) effects.push(effect);
        }
      }
      let itemAttrs = [];
      if (item.Property && item.Property.Attribute !== undefined && item.Property.Attribute !== null) {
        itemAttrs = item.Property.Attribute;
      } else if (item.Asset && item.Asset.Attribute !== undefined && item.Asset.Attribute !== null) {
        itemAttrs = item.Asset.Attribute;
      }
      if (Array.isArray(itemAttrs)) {
        for (const attr of itemAttrs) attributes.add(attr);
      }
    }
    C.Effect = effects;
    C.Attribute = Array.from(attributes);
  };
  fn.PoseRefresh = function PoseRefresh(C) {
    recordCall('PoseRefresh');
    const poseRecord = win.PoseRecord || {};
    const catalog = Array.isArray(win.PoseFemale3DCG) ? win.PoseFemale3DCG : Object.values(poseRecord);
    const toMapping = (poses, prefix) => {
      const mapping = {};
      if (!Array.isArray(poses)) {
        console.error(`${prefix}: Invalid pose array type: ${typeof poses}`);
        return mapping;
      }
      for (const poseName of poses) {
        const pose = poseRecord[poseName];
        if (!pose) {
          console.error(`${prefix}: Ignoring invalid "${poseName}" pose`);
          continue;
        }
        if (mapping[pose.Category]) mapping[pose.Category].push(poseName);
        else mapping[pose.Category] = [poseName];
      }
      return mapping;
    };
    const readProperty = (item, name) => {
      if (!item.Asset) return [];
      if (item.Property && item.Property[name] !== undefined && item.Property[name] !== null) {
        return item.Property[name];
      }
      if (item.Asset[name] !== undefined && item.Asset[name] !== null) {
        return item.Asset[name];
      }
      return [];
    };
    const oldMapping = C.PoseMapping || {};
    C.AllowedActivePoseMapping = {};
    const setPose = {};
    for (const item of C.Appearance || []) {
      const allowList = readProperty(item, 'AllowActivePose');
      if (!allowList || allowList.length === 0) continue;
      const itemAllow = toMapping(allowList, 'Item.AllowActivePose');
      const itemSet = toMapping(readProperty(item, 'SetPose') ?? [], 'Item.SetPose');
      for (const [category, poses] of Object.entries(itemAllow)) {
        if (!poses) continue;
        const poseList = C.AllowedActivePoseMapping[category];
        if (poseList) C.AllowedActivePoseMapping[category] = poseList.filter((p) => poses.includes(p));
        else C.AllowedActivePoseMapping[category] = poses;
      }
      if ((itemAllow.BodyUpper || itemAllow.BodyLower) && !itemAllow.BodyFull) {
        C.AllowedActivePoseMapping.BodyFull = [];
      }
      for (const [category, poses] of Object.entries(itemSet)) {
        if (!poses) continue;
        if (!setPose[category]) setPose[category] = new Set();
        poses.forEach((p) => setPose[category].add(p));
      }
    }
    const activePose = toMapping(C.ActivePose, 'Character.ActivePose');
    for (const [category, poses] of Object.entries(setPose)) {
      if (activePose[category]) activePose[category].push(...poses);
      else activePose[category] = [...poses];
    }
    const poseMapping = {};
    const categories = new Set(catalog.map((p) => p.Category));
    for (const category of categories) {
      const poses = C.AllowedActivePoseMapping[category];
      const poseCandidate =
        activePose[category] && activePose[category].find((p) => !poses || poses.includes(p));
      if (poseCandidate) poseMapping[category] = poseCandidate;
    }
    if (poseMapping.BodyFull) {
      delete poseMapping.BodyUpper;
      delete poseMapping.BodyLower;
    } else {
      poseMapping.BodyUpper ??= oldMapping.BodyUpper ?? 'BaseUpper';
      poseMapping.BodyLower ??= oldMapping.BodyLower ?? 'BaseLower';
    }
    if (oldMapping.BodyHands) {
      delete oldMapping[!oldMapping.BodyUpper || oldMapping.BodyUpper === 'BaseUpper' ? 'BodyUpper' : 'BodyHands'];
    }
    C.PoseMapping = poseMapping;
  };
  fn.InventoryPrerequisiteMessage = function InventoryPrerequisiteMessage(C, Prerequisite, asset = null) {
    void asset;
    switch (Prerequisite) {
      case 'NoItemArms':
        return win.InventoryGet(C, 'ItemArms') != null ? 'MustFreeArmsFirst' : '';
      case 'NoItemLegs':
        return win.InventoryGet(C, 'ItemLegs') != null ? 'MustFreeLegsFirst' : '';
      case 'NoItemFeet':
        return win.InventoryGet(C, 'ItemFeet') != null ? 'MustFreeFeetFirst' : '';
      case 'NoItemHands':
        return win.InventoryGet(C, 'ItemHands') != null ? 'MustFreeHandsFirst' : '';
      default:
        return '';
    }
  };
  fn.DialogSetStatus = function DialogSetStatus(message) {
    state.dialogStatus = message;
  };
  fn.InventoryDisallow = function InventoryDisallow(C, asset, prerequisites = asset.Prerequisite, allowActivePose = asset.AllowActivePose) {
    recordCall('InventoryDisallow');
    if (typeof prerequisites === 'string') prerequisites = [prerequisites];
    if (!Array.isArray(prerequisites)) return null;
    const checkCharacter = win.CharacterLoadSimple('InventoryAllow');
    const replace = typeof win.InventoryReplaceAppearance === 'function' ? win.InventoryReplaceAppearance : fn.InventoryReplaceAppearance;
    replace(checkCharacter, C.Appearance.filter((item) => item.Asset.Group.Name !== asset.Group.Name));
    const loadEffect = typeof win.CharacterLoadEffect === 'function' ? win.CharacterLoadEffect : fn.CharacterLoadEffect;
    loadEffect(checkCharacter);
    const poseRefresh = typeof win.PoseRefresh === 'function' ? win.PoseRefresh : fn.PoseRefresh;
    poseRefresh(checkCharacter);
    let Msg = '';
    const list = Array.isArray(prerequisites) ? prerequisites : [];
    void allowActivePose;
    list.some((prereq) => (Msg = win.InventoryPrerequisiteMessage(checkCharacter, prereq, asset)));
    return Msg ? `Prerequisite${Msg}` : null;
  };
  fn.InventoryAllow = function InventoryAllow(C, asset, prerequisites = asset.Prerequisite, setDialog = true, allowActivePose = asset.AllowActivePose) {
    const errMessage = win.InventoryDisallow(C, asset, prerequisites, allowActivePose);
    if (errMessage && setDialog) win.DialogSetStatus(errMessage);
    return errMessage === null;
  };
  fn.DialogInventorySort = function DialogInventorySort() {
    recordCall('DialogInventorySort');
    win.DialogInventory.sort((a, b) =>
      a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }),
    );
  };
  fn.DialogInventoryBuild = function DialogInventoryBuild(C, focusGroup) {
    recordCall('DialogInventoryBuild');
    state.dialogBuildCalls += 1;
    const focus = typeof focusGroup === 'string' ? win.AssetGroup.find((g) => g.Name === focusGroup) : focusGroup;
    win.DialogInventory = [];
    if (!focus) return;
    const worn = C.Appearance.find((A) => A.Asset.Group.Name === focus.Name);
    if (worn) {
      win.DialogInventory.push({
        Asset: worn.Asset,
        SortOrder: `${dialogSortOrder.Enabled}${worn.Asset.Description}`,
        Worn: true,
      });
    }
    for (const asset of focus.Asset) {
      if (worn && asset.Name === worn.Asset.Name) continue;
      if (!win.CharacterAppearanceGenderAllowed(asset)) continue;
      if (!win.InventoryAvailable(C, asset.Name, asset.Group.Name)) continue;
      if (!win.InventoryAllow(C, asset, undefined, false)) continue;
      win.DialogInventory.push({
        Asset: asset,
        SortOrder: `${dialogSortOrder.Usable}${asset.Description}`,
        Worn: false,
      });
    }
    win.DialogInventorySort();
  };
  fn.AssetGetAllAppearanceForCharacter = function AssetGetAllAppearanceForCharacter(char) {
    // Use the page realm's Map so the built BCO bundle (evaluated in JSDOM) sees a
    // same-realm Map via `instanceof Map`, exactly as in the live game.
    const map = new win.Map();
    for (const a of win.Asset) {
      if (
        a.Group.Family === char.AssetFamily &&
        a.Group.IsAppearance() &&
        win.CharacterAppearanceGenderAllowed(a) &&
        win.InventoryAvailable(char, a.Name, a.Group.Name)
      ) {
        let list = map.get(a.Group.Name);
        if (!list) {
          list = [];
          map.set(a.Group.Name, list);
        }
        list.push(a);
      }
    }
    return map;
  };

  const textCaches = new Map();
  const textCacheFor = (path) => {
    let cache = textCaches.get(path);
    if (cache) return cache;
    state.textFetchLog.push(path);
    state.textFetchCounts[path] = (state.textFetchCounts[path] || 0) + 1;
    cache = {
      path,
      loaded: true,
      loadedPromise: Promise.resolve(),
      cache: Object.create(null),
      get(key) {
        return typeof this.cache[key] === 'string' ? this.cache[key] : `MISSING TEXT IN "${path}": ${key}`;
      },
      getOptional(key) {
        return this.cache[key];
      },
      fileName() {
        return path.slice(path.lastIndexOf('/') + 1);
      },
    };
    textCaches.set(path, cache);
    return cache;
  };
  fn.TextPrefetchFile = function TextPrefetchFile(file) {
    return textCacheFor(String(file));
  };
  fn.TextPrefetch = function TextPrefetch(Module, TextGroup) {
    return textCacheFor(`Screens/${Module}/${TextGroup}/Text_${TextGroup}.csv`);
  };
  fn.TextLoad = function TextLoad(TextGroup) {
    const group = !TextGroup ? win.CurrentScreen : TextGroup;
    return textCacheFor(`Screens/${win.CurrentModule}/${group}/Text_${group}.csv`);
  };

  const MENU_HELPERS = [
    'AssetGet',
    'ChatSearchGetSpace',
    'ChatSelectGendersAllowed',
    'ServerPlayerIsInChatRoom',
    'CharacterAppearanceGenderAllowed',
    'InventoryAvailable',
    'InventoryIsPermissionBlocked',
    'InventoryGet',
    'CharacterLoadSimple',
    'InventoryRemove',
    'InventoryWearItems',
    'InventoryPrerequisiteMessage',
    'DialogSetStatus',
    'InventoryDisallow',
    'InventoryAllow',
    'DialogInventoryBuild',
    'CharacterAppearanceSetItem',
    'CharacterRefresh',
    'InventoryWear',
  ];
  for (const name of MENU_HELPERS) win[name] = fn[name];
  win.AppearanceItem = fn.AppearanceItem;
  if (withMenuFunctions) {
    win.InventoryReplaceAppearance = fn.InventoryReplaceAppearance;
    win.DialogInventorySort = fn.DialogInventorySort;
    win.AssetGetAllAppearanceForCharacter = fn.AssetGetAllAppearanceForCharacter;
    win.CharacterLoadEffect = fn.CharacterLoadEffect;
    win.PoseRefresh = fn.PoseRefresh;
    win.TextPrefetch = fn.TextPrefetch;
    win.TextPrefetchFile = fn.TextPrefetchFile;
    win.TextLoad = fn.TextLoad;
  }

  // Required entry points for BCO's readiness check.
  win.ChatRoomAppendChat = fn.ChatRoomAppendChat;
  win.ChatRoomMessageDisplay = fn.ChatRoomMessageDisplay;

  if (withOptionalFunctions) {
    for (const name of OPTIONAL_FUNCTIONS) {
      if (name === 'ChatRoomAppendChat' || name === 'ChatRoomMessageDisplay') continue;
      win[name] = fn[name];
    }
  }

  // R135 reply indicator button click handler (queries the active chat log directly).
  const replyIndicatorButton = doc.getElementById('chat-room-reply-indicator-text');
  if (replyIndicatorButton) {
    replyIndicatorButton.addEventListener('click', (event) => {
      state.replyIndicatorClicks += 1;
      const id = typeof win.ChatRoomMessageGetReplyId === 'function' ? win.ChatRoomMessageGetReplyId() : null;
      if (id == null || id === '') return;
      const safeId = String(id).replace(/["\\]/g, '\\$&');
      const msg = doc.querySelector(`#TextAreaChatLog [msgid="${safeId}"]`)?.parentElement;
      if (!msg) return;
      if (typeof win.ChatRoomScrollToReplyID === 'function') win.ChatRoomScrollToReplyID(msg);
      try {
        const PointerCtor = win.PointerEvent || win.MouseEvent;
        msg.dispatchEvent(new PointerCtor('click', event));
      } catch {
        // Ignore synthetic event issues in JSDOM.
      }
    });
  }

  // Input listener wrapper looks up the (possibly hooked) handler at call time.
  const inputEl = doc.getElementById('InputChat');
  inputEl.addEventListener('input', function onInput(event) {
    if (typeof win.ChatRoomChatInputChangeHandler === 'function') {
      win.ChatRoomChatInputChangeHandler.call(this, event);
    }
  });

  // Inject R135-style top-level lexical bindings (not window properties).
  win.__bcoSimLexical = {
    mainCanvas,
    drawingTextSize: lexicalCaches.drawingTextSize,
    rectFitIntoRect: lexicalCaches.rectFitIntoRect,
    extendedItemRequirement: lexicalCaches.extendedItemRequirement,
  };
  const lexicalScript = doc.createElement('script');
  lexicalScript.textContent = `
    let MainCanvas = window.__bcoSimLexical.mainCanvas;
    const DrawingGetTextSize = window.__bcoSimLexical.drawingTextSize;
    const RectFitIntoRect = window.__bcoSimLexical.rectFitIntoRect;
    const ExtendedItemRequirementCheckMessageMemo = window.__bcoSimLexical.extendedItemRequirement;
    delete window.__bcoSimLexical;
  `;
  doc.body.appendChild(lexicalScript);

  // ── Harness API ──────────────────────────────────────────────────────────
  const nextMessageId = () => `sim-msg-${++state.msgCounter}`;

  const isNormalMessageElement = (el) =>
    !!el &&
    !!el.classList &&
    el.classList.contains('ChatMessage') &&
    !el.classList.contains('chat-room-sep') &&
    el.getAttribute('data-bco-restored') !== 'true';

  const chatLogElement = () => doc.getElementById('TextAreaChatLog');

  const sim = {
    dom,
    window: win,
    document: doc,
    state,
    capture,
    fn,
    nextMessageId,
    mainCanvas,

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

    /**
     * Simulate the server echoing back an outbound ChatRoomChat payload to the sender.
     * The echo carries the same Dictionary (including the MsgId added on emission).
     */
    receiveServerEcho(payload) {
      if (!payload || typeof payload !== 'object') return undefined;
      const echo = {
        Sender: PLAYER_MEMBER_NUMBER,
        Type: payload.Type || 'Chat',
        Content: payload.Content,
      };
      if (payload.Target != null) echo.Target = payload.Target;
      if (Array.isArray(payload.Dictionary)) echo.Dictionary = payload.Dictionary;
      state.pendingMeta = null;
      if (typeof win.ChatRoomMessage === 'function') return win.ChatRoomMessage(echo);
      return undefined;
    },

    /** Adds a BC-style room separator to the chat log and makes it the active separator. */
    addRoomSeparator(roomName = 'SimRoom', opts = {}) {
      const chatLog = chatLogElement();
      const sep = mk('div', 'ChatMessage ChatMessageAction chat-room-sep');
      sep.dataset.time = '12:00:00';
      sep.dataset.sender = String(PLAYER_MEMBER_NUMBER);

      const inner = mk('div', 'chat-room-sep-div');
      const collapseButton = mk('button', 'chat-room-sep-collapse', '˅');
      collapseButton.setAttribute('aria-expanded', 'true');
      const header = mk('button', 'chat-room-sep-header');
      header.dataset.room = roomName;
      collapseButton.addEventListener('click', () => {
        const mode = collapseButton.getAttribute('aria-expanded') === 'true' ? 'Collapse' : 'Uncollapse';
        win.ChatRoomSep[mode](sep);
      });
      inner.append(collapseButton, header);
      sep.append(inner);
      refreshSepHeader(sep);

      const previousActive = win.ChatRoomSep.ActiveElem;
      if (typeof win.ChatRoomAppendChat === 'function') win.ChatRoomAppendChat(sep);
      else chatLog.appendChild(sep);
      if (previousActive) previousActive.classList.remove('chat-room-sep-last');
      win.ChatRoomSep.ActiveElem = sep;
      sep.classList.add('chat-room-sep-last');
      if (opts.hidden) sep.toggleAttribute('hidden', true);
      if (opts.collapsed) win.ChatRoomSep.Collapse(sep);
      return sep;
    },

    collapseSeparator(sep) {
      if (!sep) return;
      win.ChatRoomSep.Collapse(sep);
    },

    uncollapseSeparator(sep) {
      if (!sep) return;
      win.ChatRoomSep.Uncollapse(sep);
    },

    isSeparatorCollapsed(sep) {
      return win.ChatRoomSep.IsCollapsed(sep);
    },

    separatorHeader(sep) {
      return sep ? sep.querySelector('.chat-room-sep-header') : null;
    },

    separatorMessageCount(sep) {
      const header = this.separatorHeader(sep);
      return header ? Number.parseInt(header.dataset.messages ?? '', 10) || 0 : 0;
    },

    setMainCanvasFont(font) {
      mainCanvas.font = String(font);
    },

    countRenderedMessages() {
      const chatLog = chatLogElement();
      if (!chatLog) return 0;
      let count = 0;
      for (const child of chatLog.children) {
        if (isNormalMessageElement(child)) count += 1;
      }
      return count;
    },

    renderedMessages() {
      const chatLog = chatLogElement();
      if (!chatLog) return [];
      return Array.from(chatLog.children).filter((child) => isNormalMessageElement(child));
    },

    visibleRenderedMessages() {
      return this.renderedMessages().filter((el) => !el.hasAttribute('hidden'));
    },

    hiddenRenderedMessages() {
      return this.renderedMessages().filter((el) => el.hasAttribute('hidden'));
    },

    restoredMessages() {
      const chatLog = chatLogElement();
      if (!chatLog) return [];
      return Array.from(chatLog.children).filter(
        (child) => child.getAttribute && child.getAttribute('data-bco-restored') === 'true',
      );
    },

    findRenderedMessageElement(msgId) {
      const chatLog = chatLogElement();
      if (!chatLog) return null;
      const safeId = String(msgId).replace(/["\\]/g, '\\$&');
      const content = chatLog.querySelector(`[msgid="${safeId}"]`);
      return content ? content.parentElement : null;
    },

    msgIdOf(el) {
      return getMsgIdFromEl(el);
    },

    renderedMessageIds() {
      return this.renderedMessages().map((el) => getMsgIdFromEl(el));
    },

    chatLogNodeCount() {
      const chatLog = chatLogElement();
      if (!chatLog) return 0;
      return chatLog.querySelectorAll('*').length + 1;
    },

    /** Resolve the simulated GameReadyState.load promise (startup complete). */
    resolveGameReady() {
      state.gameReadyResolved = true;
      if (typeof resolveGameReady === 'function') resolveGameReady();
    },

    /** Reject the simulated GameReadyState.load promise (failed startup). */
    rejectGameReady(reason = new Error('simulated game load failure')) {
      if (typeof rejectGameReady === 'function') rejectGameReady(reason);
    },

    /** Run queued requestIdleCallback callbacks once (snapshot semantics). */
    flushIdle() {
      const entries = Array.from(idleQueue.entries());
      idleQueue.clear();
      for (const [, entry] of entries) {
        entry.callback({ didTimeout: false, timeRemaining: () => 50 });
      }
      return entries.length;
    },

    idlePending() {
      return idleQueue.size;
    },

    /** List of CSV paths fetched through simulated TextPrefetch/TextPrefetchFile. */
    textFetches() {
      return state.textFetchLog.slice();
    },

    setScreen(module, screen) {
      win.CurrentModule = module;
      win.CurrentScreen = screen;
    },

    /** v1.4: toggles the R135 ScreenIsLoading flag (deferral tests). */
    setScreenLoading(loading) {
      win.ScreenIsLoading = loading === true;
    },

    /** v1.4: controls whether simulated image loads complete within get(). */
    setImageAutoLoad(enabled) {
      state.imageLoadMode = enabled === false ? 'manual' : 'sync';
    },

    /** v1.4: completes a manually paused simulated image load (R135 ImageBitmap 225x275 default). */
    completeImage(url, data = { width: 225, height: 275 }) {
      const entry = win.DrawImageCache.cache.get(String(url));
      if (!entry) return false;
      entry.data = data;
      entry.state = 'loaded';
      if (typeof entry._settle === 'function') entry._settle();
      return true;
    },

    /** v1.4: fails a simulated image load. */
    failImage(url) {
      const entry = win.DrawImageCache.cache.get(String(url));
      if (!entry) return false;
      entry.data = null;
      entry.state = 'failed';
      if (typeof entry._settle === 'function') entry._settle(new Error('Failed to load image ' + String(url)));
      return true;
    },

    /** v1.5: dispatch one real user input event (pointerdown/keydown/wheel/touchstart). */
    interact(type = 'pointerdown') {
      try {
        const event = new win.Event(String(type), { bubbles: true, cancelable: true });
        doc.body.dispatchEvent(event);
        return true;
      } catch {
        return false;
      }
    },

    /** v1.5: bounded call-order trace for equip-flow assertions. */
    callOrder() {
      return state.callOrder.slice();
    },

    clearCallOrder() {
      state.callOrder.length = 0;
    },

    /** v1.4: mark an item as hidden for CharacterAppearanceItemIsHidden(name, group). */
    setHiddenItem(name, group = null, hidden = true) {
      const groupName = group || (this.getAsset(name)?.DynamicGroupName ?? this.getAsset(name)?.Group?.Name ?? '');
      const key = `${groupName}/${name}`;
      if (hidden) state.hiddenItems.add(key);
      else state.hiddenItems.delete(key);
    },

    setChatSpace(space) {
      win.ChatRoomData = win.ChatRoomData || {};
      win.ChatRoomData.Space = space;
    },

    getAsset(groupOrName, maybeName) {
      if (groupOrName && typeof groupOrName === 'object') return groupOrName;
      if (typeof maybeName === 'string') return assetMap.get(`${groupOrName}/${maybeName}`) ?? null;
      const name = String(groupOrName);
      return win.Asset.find((asset) => asset.Name === name) ?? null;
    },

    addAsset(def) {
      return makeAsset(def);
    },

    createItem(assetOrName, overrides = {}) {
      const asset = typeof assetOrName === 'string' ? this.getAsset(assetOrName) : assetOrName;
      if (!asset) throw new Error(`Sim asset not found: ${String(assetOrName)}`);
      const item = {
        Asset: asset,
        Property: {},
        Color: [...(asset.DefaultColor || [])],
        Difficulty: asset.Difficulty ?? 0,
      };
      for (const key of Object.keys(overrides)) item[key] = overrides[key];
      return item;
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
