let whisperConversations = new Map();
let activeWhisperKey = null;
let whispersModalOpen = false;
let whisperTypingUsers = new Map();
let whisperSavedRange = null;
function convoKeyForDM(userId) { return userId; }
function convoKeyForGroup(groupId) { return `g:${groupId}`; }

const whispersLauncherBtn = document.createElement('button');
whispersLauncherBtn.id = 'whispersLauncherBtn';
whispersLauncherBtn.innerHTML = '💬';
whispersLauncherBtn.title = 'Whispers';
whispersLauncherBtn.style.cssText = `
  position: relative;
  background: #1a1a1c;
  color: #f8f2f2;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 18px;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  transition: background 0.15s, transform 0.1s;
`;


whispersLauncherBtn.onmouseover = () => {
  whispersLauncherBtn.style.background = '#FF0000';
  whispersLauncherBtn.style.transform = 'translateY(-1px)';
};
whispersLauncherBtn.onmouseout = () => {
  whispersLauncherBtn.style.background = '#1a1a1c';
  whispersLauncherBtn.style.transform = 'translateY(0)';
};

const whispersLauncherBadge = document.createElement('span');
whispersLauncherBadge.id = 'whispersLauncherBadge';
whispersLauncherBtn.className = 'sidebar-icon-btn';
whispersLauncherBadge.style.cssText = `
  position: absolute; 
  top: -5px;         
  right: -5px;       
  background: #FF0000;
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  border-radius: 10px;
  padding: 1px 6px;
  line-height: 1.4;
  min-width: 16px;   
  text-align: center;
  display: none;     
  pointer-events: none; 
  z-index: 10;
`;
whispersLauncherBtn.appendChild(whispersLauncherBadge);
whispersLauncherBtn.onclick = () => toggleWhispersModal();
const actionsContainer = document.querySelector(".sidebar-actions");
if (actionsContainer) {
  actionsContainer.appendChild(whispersLauncherBtn);
} else {

  document.body.appendChild(whispersLauncherBtn);
}

function updateWhispersLauncherBadge() {
  let total = 0;
  whisperConversations.forEach(c => total += (c.unread || 0));
  whispersLauncherBadge.style.display = total > 0 ? 'inline-block' : 'none';
  whispersLauncherBadge.textContent = total > 99 ? '99+' : String(total);
}


function injectWhisperStyles() {
  if (document.getElementById('whisperStyles')) return;
  const s = document.createElement('style');
  s.id = 'whisperStyles';
  s.textContent = `
    @keyframes typingBounce {
      0%, 60%, 100% { transform: translateY(0); opacity: 0.5; }
      30% { transform: translateY(-4px); opacity: 1; }
    }
    @keyframes whisperMsgIn {
      from { opacity: 0; transform: translateY(6px); }
      to   { opacity: 1; transform: none; }
    }
    @keyframes whisperBoxIn {
      from { opacity: 0; transform: translate(-50%, -48%) scale(0.98); }
      to   { opacity: 1; transform: translate(-50%, -50%) scale(1); }
    }

    #whispersBox, #whispersBox * { box-sizing: border-box; }
    #whispersBox ::-webkit-scrollbar { width: 8px; height: 8px; }
    #whispersBox ::-webkit-scrollbar-track { background: transparent; }
    #whispersBox ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 8px; }
    #whispersBox ::-webkit-scrollbar-thumb:hover { background: #FF0000; }
    .w-convo {
      display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 10px;
      cursor: pointer; margin-bottom: 2px; position: relative;
      transition: background 0.12s;
    }
    .w-convo:hover { background: #1c1c1f; }
    .w-convo.active { background: #232326; }
    .w-convo.active::before {
      content: ''; position: absolute; left: 0; top: 20%; bottom: 20%;
      width: 3px; border-radius: 3px; background: #FF0000;
    }

  
    .w-msg { animation: whisperMsgIn 0.18s ease-out; min-width: 0; }
    .w-bubble {
      min-width: 0; max-width: 100%; overflow: hidden;
      padding: 8px 12px; font-size: 13.5px; line-height: 1.45;
      overflow-wrap: anywhere; word-break: break-word;
      color: #f2f2f2;
    }
    .w-bubble.w-in  { background: #222225; border: 1px solid #2e3036; }
    .w-bubble.w-media { background: transparent !important; border: none !important; padding: 2px 0; }
    .w-bubble.w-embed { width: 100%; padding: 8px; }


    .w-bubble * { max-width: 100% !important; }
    .w-bubble div, .w-bubble a, .w-bubble span, .w-bubble blockquote, .w-bubble p { min-width: 0 !important; }
    .w-bubble iframe { width: 100% !important; border: 0; border-radius: 10px; display: block; }
    .w-bubble iframe[src*="youtube"], .w-bubble iframe[src*="youtu.be"],
    .w-bubble iframe[src*="vimeo"], .w-bubble iframe[src*="twitch"],
    .w-bubble iframe[src*="streamable"], .w-bubble iframe[src*="tiktok"] {
      aspect-ratio: 16 / 9; height: auto !important;
    }
    .w-bubble video { width: 100% !important; height: auto !important; border-radius: 10px; display: block; }
    .w-bubble img:not([class*="emote"]):not([class*="emoji"]) {
      width: auto !important; height: auto !important; max-height: 320px;
      border-radius: 10px; object-fit: contain;
    }
    .w-bubble pre, .w-bubble code { max-width: 100%; overflow-x: auto; white-space: pre-wrap; }
    .w-bubble table { display: block; overflow-x: auto; }
    .w-bubble.w-in a  { color: #7ab7ff; }
    .w-bubble.w-out a { color: #fff; text-decoration: underline; }

  
    #whisperComposer {
      display: none; align-items: flex-end; gap: 2px; padding: 4px 6px 4px 4px;
      background: rgba(0, 0, 0, 0.9); border: 1px solid #2e3036;
      border-radius: 16px; transition: border-color 0.15s, box-shadow 0.15s;
    }
    #whisperComposer:focus-within {
      border-color: #FF0000;
    }
    #whisperThreadInput:empty:before {
      content: attr(data-placeholder); color: #72767d; pointer-events: none;
    }
    #whisperThreadInput .inline-emote {
      width: 28px; height: 28px; object-fit: contain; vertical-align: middle; margin: 0 2px;
    }
    .w-tool-btn {
      font-size: 18px; background: transparent; border: none; cursor: pointer;
      padding: 0; width: 34px; height: 34px; border-radius: 10px; color: #b9bbbe;
      display: flex; align-items: center; justify-content: center;
      transition: color 0.15s, background 0.15s;
    }
    .w-tool-btn:hover { color: #FF0000; background: #222225; }
    .w-send-btn {
      width: 34px; height: 34px; border-radius: 50%; border: none; cursor: pointer; flex-shrink: 0;
      background: #FF0000; color: #fff; font-size: 15px;
      display: flex; align-items: center; justify-content: center;
      transition: transform 0.1s, filter 0.15s;
    }
    .w-send-btn:hover { filter: brightness(1.15); transform: scale(1.06); }
    .w-send-btn:active { transform: scale(0.95); }

    .w-hdr-btn {
      background: #1a1a1c; border: 1px solid #2e3036;
      color: #c9cbd0; font-size: 12px; padding: 5px 10px; border-radius: 8px; cursor: pointer;
      flex-shrink: 0; transition: background 0.15s, color 0.15s, border-color 0.15s;
    }
    .w-hdr-btn:hover { background: #2a2a2e; color: #fff; }
    .w-hdr-btn.danger:hover { background: #FF0000; border-color: #FF0000; color: #fff; }
  `;
  document.head.appendChild(s);
}

function updateWhisperInputVisibility() {
  const composer = document.getElementById('whisperComposer');
  const toolbar = document.getElementById('whisperToolbar');
  const inputRow = document.getElementById('whisperInputRow');
  const hasConvo = !!activeWhisperKey;
  if (composer) composer.style.display = hasConvo ? 'flex' : 'none';
  if (toolbar) toolbar.style.display = hasConvo ? 'flex' : 'none';
  if (inputRow) inputRow.style.display = hasConvo ? 'flex' : 'none';
}

let whispersModal = null;
let whispersBox = null;
let whisperTypingTimeout;
function buildWhispersModal() {
  if (whispersModal) return;
  injectWhisperStyles();

  whispersModal = document.createElement('div');
  whispersModal.id = 'whispersModal';
  whispersModal.style.cssText = `position: fixed; inset: 0; z-index: 9999; pointer-events: none; display: none;`;

  whispersBox = document.createElement('div');
  whispersBox.id = 'whispersBox';
  whispersBox.style.cssText = `
    position: fixed;
    top: 50%; left: 50%;
    transform: translate(-50%, -50%);
    width: min(880px, 94vw); height: min(620px, 86vh);
    min-width: min(480px, 94vw); min-height: 360px;
    background: rgba(0, 0, 0, 0.9);
    -webkit-backdrop-filter: blur(18px); backdrop-filter: blur(18px);
    border-radius: 16px; overflow: hidden;
    display: flex; flex-direction: column;
    border: 1px solid rgba(255,255,255,0.09);
    pointer-events: auto;
    animation: whisperBoxIn 0.18s ease-out;
  `;
  whispersBox.addEventListener('mousedown', () => {
    whispersBox.style.zIndex = String(20600 + Date.now() % 1000);
  });


  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; justify-content:space-between;
    padding: 12px 16px; flex-shrink:0; cursor: move; user-select: none;
    background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0));
    border-bottom: 1px solid rgba(255,255,255,0.07);
  `;
  const headerTitle = document.createElement('span');
  headerTitle.textContent = '💬 Whispers';
  headerTitle.style.cssText = 'color:#fff; font-weight:800; font-size:14px; letter-spacing:0.3px;';
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.title = 'Close';
  closeBtn.style.cssText = `
    background: transparent; border: none; color: #8a8e96; font-size: 14px; cursor: pointer;
    width: 28px; height: 28px; border-radius: 50%; transition: background 0.15s, color 0.15s;
  `;
  closeBtn.onmouseover = () => { closeBtn.style.background = '#FF0000'; closeBtn.style.color = '#fff'; };
  closeBtn.onmouseout = () => { closeBtn.style.background = 'transparent'; closeBtn.style.color = '#8a8e96'; };
  closeBtn.onclick = () => closeWhispersModal();
  header.appendChild(headerTitle);
  header.appendChild(closeBtn);
  const body = document.createElement('div');
  body.style.cssText = 'flex:1; display:flex; min-height:0; min-width:0;';

  const listPane = document.createElement('div');
  listPane.id = 'whisperListPane';
  listPane.style.cssText = `
    width: clamp(170px, 30%, 250px); flex-shrink:0; min-height:0;
    display:flex; flex-direction:column;
    background: rgba(0, 0, 0, 0.9);
    border-right: 1px solid rgba(255,255,255,0.07);
  `;

  const listTop = document.createElement('div');
  listTop.style.cssText = 'padding:10px; display:flex; flex-direction:column; gap:8px; flex-shrink:0;';

  const searchInput = document.createElement('input');
  searchInput.id = 'whisperConvoSearch';
  searchInput.type = 'text';
  searchInput.placeholder = 'Search whispers...';
  searchInput.autocomplete = 'off';
  searchInput.style.cssText = `
    width:100%; padding:8px 11px; background: #1a1a1c;
    border:1px solid #2e3036; border-radius:10px; color:#fff;
    font-size:12px; outline:none; transition: border-color 0.15s;
  `;
  searchInput.onfocus = () => searchInput.style.borderColor = '#FF0000';
  searchInput.onblur = () => searchInput.style.borderColor = '#2e3036';
  searchInput.oninput = () => renderWhisperConvoList();

  const newGroupBtn = document.createElement('button');
  newGroupBtn.textContent = '＋ New Group';
  newGroupBtn.style.cssText = `
    width:100%; padding: 8px 10px; background: #1a1a1c; border:1px solid #3a3c42;
    border-radius:10px; color:#e6e6e6; font-size:12px; font-weight:600; cursor:pointer;
    transition: background 0.15s, color 0.15s;
  `;
  newGroupBtn.onmouseover = () => { newGroupBtn.style.background = '#FF0000'; newGroupBtn.style.color = '#fff'; };
  newGroupBtn.onmouseout = () => { newGroupBtn.style.background = '#1a1a1c'; newGroupBtn.style.color = '#e6e6e6'; };
  newGroupBtn.onclick = () => openNewGroupModal();
  listTop.appendChild(searchInput);
  listTop.appendChild(newGroupBtn);
  listPane.appendChild(listTop);

  const listScroll = document.createElement('div');
  listScroll.id = 'whisperConvoList';
  listScroll.style.cssText = 'flex:1; overflow-y:auto; overflow-x:hidden; padding:0 8px 8px; min-height:0;';
  listPane.appendChild(listScroll);
  const threadPane = document.createElement('div');
  threadPane.id = 'whisperThreadPane';
  threadPane.style.cssText = 'flex:1; display:flex; flex-direction:column; min-width:0; min-height:0;';

  const threadHeader = document.createElement('div');
  threadHeader.id = 'whisperThreadHeader';
  threadHeader.style.cssText = `
    padding:10px 16px; flex-shrink:0; min-height:56px;
    display:flex; align-items:center; gap:10px; color:#b9bbbe; font-size:13px;
    border-bottom: 1px solid rgba(255,255,255,0.07);
    background: rgba(255,255,255,0.02);
  `;
  threadHeader.textContent = 'Select a conversation';

  const threadMessages = document.createElement('div');
  threadMessages.id = 'whisperThreadMessages';
  threadMessages.dataset.pinned = '1';
  threadMessages.style.cssText = 'flex:1; overflow-y:auto; overflow-x:hidden; padding:14px 18px; display:flex; flex-direction:column; min-height:0; min-width:0;';
  threadMessages.addEventListener('scroll', () => {
    const nearBottom = threadMessages.scrollHeight - threadMessages.scrollTop - threadMessages.clientHeight < 80;
    threadMessages.dataset.pinned = nearBottom ? '1' : '0';
  });
  
  threadMessages.addEventListener('load', () => {
    if (threadMessages.dataset.pinned === '1') threadMessages.scrollTop = threadMessages.scrollHeight;
  }, true);

 
  const threadInputWrap = document.createElement('div');
  threadInputWrap.style.cssText = 'padding:6px 14px 14px; flex-shrink:0;';

  const composer = document.createElement('div');
  composer.id = 'whisperComposer';

  const toolbar = document.createElement('div');
  toolbar.id = 'whisperToolbar';
  toolbar.style.cssText = 'display:none; gap:0; align-items:center; align-self:flex-end;';

  function toolbarBtn(icon, title) {
    const btn = document.createElement('button');
    btn.textContent = icon;
    btn.title = title;
    btn.type = 'button';
    btn.className = 'input-icon-btn w-tool-btn';
    return btn;
  }

  const whisperEmojiBtn = toolbarBtn('☠', 'Emoji');
  const whisperEmoteBtn = toolbarBtn('☹', 'Emotes');
  const whisperGifBtn = toolbarBtn('〠', 'GIF');
  toolbar.appendChild(whisperEmojiBtn);
  toolbar.appendChild(whisperEmoteBtn);
  toolbar.appendChild(whisperGifBtn);

  const inputRow = document.createElement('div');
  inputRow.id = 'whisperInputRow';
  inputRow.style.cssText = 'display:none; gap:8px; flex:1; min-width:0; align-items:flex-end;';

  const threadInput = document.createElement('div');
  threadInput.id = 'whisperThreadInput';
  threadInput.contentEditable = 'false';
  threadInput.dataset.placeholder = 'Select a conversation.....';
  threadInput.style.cssText = `
    flex:1; min-width:0; padding:8px 6px; background:transparent; border:none;
    color:#fff; font-size:13.5px; line-height:1.4; outline:none;
    min-height:34px; max-height:120px; overflow-y:auto; cursor:text;
    overflow-wrap:anywhere; word-break:break-word;
  `;

  threadInput.addEventListener('input', () => {
    if (!socket.connected || !activeWhisperKey) return;
    const convo = whisperConversations.get(activeWhisperKey);
    if (!convo) return;

    socket.emit('whisperTyping', convo.isGroup
      ? { groupId: convo.groupId, username: user.username, avatar: user.avatar, usernameColor: user.usernameColor }
      : { to: convo.userId, username: user.username, avatar: user.avatar, usernameColor: user.usernameColor });

    clearTimeout(whisperTypingTimeout);
    whisperTypingTimeout = setTimeout(() => {
      socket.emit('whisperStopTyping', convo.isGroup
        ? { groupId: convo.groupId }
        : { to: convo.userId });
    }, 3000);
  });

  threadInput.addEventListener('keyup', () => {
    const sel = window.getSelection();
    if (sel.rangeCount && threadInput.contains(sel.anchorNode)) {
      whisperSavedRange = sel.getRangeAt(0).cloneRange();
    }
  });

  threadInput.addEventListener('mouseup', () => {
    const sel = window.getSelection();
    if (sel.rangeCount && threadInput.contains(sel.anchorNode)) {
      whisperSavedRange = sel.getRangeAt(0).cloneRange();
    }
  });

  threadInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && getWhisperInputText() && activeWhisperKey) {
      e.preventDefault();
      sendWhisper(activeWhisperKey, getWhisperInputText());
      clearWhisperInput();
    }
  });

  const sendBtn = document.createElement('button');
  sendBtn.type = 'button';
  sendBtn.title = 'Send';
  sendBtn.textContent = '➤';
  sendBtn.className = 'w-send-btn';
  sendBtn.style.marginBottom = '0';
  sendBtn.onclick = () => {
    if (getWhisperInputText() && activeWhisperKey) {
      sendWhisper(activeWhisperKey, getWhisperInputText());
      clearWhisperInput();
    }
  };

  inputRow.appendChild(threadInput);
  inputRow.appendChild(sendBtn);
  composer.appendChild(toolbar);
  composer.appendChild(inputRow);
  threadInputWrap.appendChild(composer);

  const whisperTypingIndicator = document.createElement('div');
  whisperTypingIndicator.id = 'whisperTypingIndicator';
  whisperTypingIndicator.style.cssText = `
    padding: 4px 18px; min-height: 22px; display:flex; align-items:center; gap:6px;
    flex-shrink:0; opacity:0; transform: translateY(4px);
    transition: opacity 0.2s ease, transform 0.2s ease;
  `;

  threadPane.appendChild(threadHeader);
  threadPane.appendChild(threadMessages);
  threadPane.appendChild(whisperTypingIndicator);
  threadPane.appendChild(threadInputWrap);

  body.appendChild(listPane);
  body.appendChild(threadPane);

  const resizeHandle = document.createElement('div');
  resizeHandle.style.cssText = `
    position: absolute; bottom: 0; right: 0;
    width: 18px; height: 18px; cursor: nwse-resize;
    background: linear-gradient(135deg, transparent 50%, rgba(255,255,255,0.18) 50%);
    border-bottom-right-radius: 16px;
    z-index: 5;
  `;

  whispersBox.appendChild(header);
  whispersBox.appendChild(body);
  whispersBox.appendChild(resizeHandle);
  whispersModal.appendChild(whispersBox);
  document.body.appendChild(whispersModal);

  makeDraggableAndResizable(whispersBox, header, resizeHandle);
  wireWhisperEmojiPicker(whisperEmojiBtn, threadInput);
  wireWhisperEmotePicker(whisperEmoteBtn);
  wireWhisperGifPicker(whisperGifBtn);
}

function getWhisperInputText() {
  const el = document.getElementById('whisperThreadInput');
  if (!el) return '';
  let out = '';
  el.childNodes.forEach(node => {
    if (node.nodeType === Node.TEXT_NODE) out += node.textContent;
    else if (node.tagName === 'IMG' && node.dataset.emoteFile) {
      out += `${window.location.origin}/avatars/${node.dataset.emoteFile} `;
    } else out += node.textContent || '';
  });
  return out.trim();
}

function clearWhisperInput() {
  const el = document.getElementById('whisperThreadInput');
  if (el) el.innerHTML = '';
}

function getLastReadTime(key) {
  try { return parseInt(localStorage.getItem(`whisper_read_${key}`) || '0', 10); }
  catch { return 0; }
}
function setLastReadTime(key, time) {
  try { localStorage.setItem(`whisper_read_${key}`, String(time)); }
  catch {}
}


function markWhisperConvoRead(key) {
  const convo = whisperConversations.get(key);
  if (!convo) return;
  const last = convo.messages[convo.messages.length - 1];
  if (last) setLastReadTime(key, last.time);
  convo.unread = 0;
}

function updateWhisperTypingIndicator(key) {
  const el = document.getElementById('whisperTypingIndicator');
  if (!el) return;
  el.innerHTML = '';

  if (key !== activeWhisperKey) {
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    return;
  }

  const usersMap = whisperTypingUsers.get(key);
  const users = usersMap ? [...usersMap.values()] : [];

  if (users.length === 0) {
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    return;
  }

  el.style.opacity = '1';
  el.style.transform = 'translateY(0)';
  if (users.length <= 3) {
    const avatarStack = document.createElement('div');
    avatarStack.style.cssText = 'display:flex; align-items:center; margin-right:2px;';
    users.forEach((u, i) => {
      const img = document.createElement('img');
      img.src = sanitizeAvatar(u.avatar);
      img.style.cssText = `
        width: 16px; height: 16px; border-radius: 50%;
        border: 2px solid #111214;
        margin-left: ${i === 0 ? '0' : '-6px'};
        z-index: ${users.length - i};
        position: relative;
        object-fit: cover;
      `;
      avatarStack.appendChild(img);
    });
    el.appendChild(avatarStack);
  }

 
  const dots = document.createElement('div');
  dots.style.cssText = 'display:flex; align-items:center; gap:3px; margin-right:5px;';
  [0, 1, 2].forEach(i => {
    const dot = document.createElement('span');
    dot.style.cssText = `
      width: 4px; height: 4px; border-radius: 50%;
      background: #b9bbbe;
      display: inline-block;
      animation: typingBounce 1.2s ease-in-out infinite;
      animation-delay: ${i * 0.18}s;
    `;
    dots.appendChild(dot);
  });
  el.appendChild(dots);

  const text = document.createElement('span');
  text.style.cssText = 'font-size:11px; color:#b9bbbe; font-style:italic; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';

  if (users.length === 1) {
    const nameSpan = document.createElement('span');
    nameSpan.className = `username-wrapper ${users[0].usernameColor || 'username-cyan'}`;
    nameSpan.textContent = users[0].username;
    nameSpan.style.cssText = 'font-size:11px; font-weight:700; font-style:normal;';
    text.appendChild(nameSpan);
    text.appendChild(document.createTextNode(' is typing...'));
  } else if (users.length === 2) {
    const n1 = document.createElement('span');
    n1.className = `username-wrapper ${users[0].usernameColor || 'username-cyan'}`;
    n1.textContent = users[0].username;
    n1.style.cssText = 'font-size:11px; font-weight:700; font-style:normal;';
    const n2 = document.createElement('span');
    n2.className = `username-wrapper ${users[1].usernameColor || 'username-cyan'}`;
    n2.textContent = users[1].username;
    n2.style.cssText = 'font-size:11px; font-weight:700; font-style:normal;';
    text.appendChild(n1);
    text.appendChild(document.createTextNode(' and '));
    text.appendChild(n2);
    text.appendChild(document.createTextNode(' are typing...'));
  } else {
    text.textContent = `${users.length} people are typing...`;
  }
  el.appendChild(text);
}



function toggleWhispersModal() {
  buildWhispersModal();
  updateWhisperInputVisibility();
  if (whispersModalOpen) {
    closeWhispersModal();
  } else {
    whispersModal.style.display = 'block';
    whispersModalOpen = true;
    renderWhisperConvoList();
    renderWhisperThread(activeWhisperKey); 
  }
}

function closeWhispersModal() {
  if (whispersModal) whispersModal.style.display = 'none';
  whispersModalOpen = false;
}


function getOrCreateWhisperConvo(key, meta = {}) {
  if (!whisperConversations.has(key)) {
    whisperConversations.set(key, {
      key,
      isGroup: !!meta.isGroup,
      userId: meta.isGroup ? undefined : (meta.userId ?? key),
      groupId: meta.isGroup ? meta.groupId : undefined,
      name: meta.name || meta.username || 'Unknown',
      avatar: meta.avatar || '/avatars/default1.png',
      usernameColor: meta.usernameColor || 'username-cyan',
      members: meta.members || null,
      messages: [],
      unread: 0
    });
  } else {
    const convo = whisperConversations.get(key);
    if (meta.name) convo.name = meta.name;
    if (meta.avatar) convo.avatar = meta.avatar;
    if (meta.usernameColor) convo.usernameColor = meta.usernameColor;
    if (meta.members) convo.members = meta.members;
  }
  return whisperConversations.get(key);
}

function openWhisperWith(userData) {
  if (!userData || !userData.id) return;
  getOrCreateWhisperConvo(userData.id, {
    isGroup: false,
    userId: userData.id,
    name: userData.username,
    avatar: userData.avatar,
    usernameColor: userData.usernameColor
  });
  buildWhispersModal();
  whispersModal.style.display = 'block';
  whispersModalOpen = true;
  setActiveWhisperConvo(userData.id);
}

function setActiveWhisperConvo(key) {
  activeWhisperKey = key;
  const convo = whisperConversations.get(key);
  if (convo) markWhisperConvoRead(key);  
  updateWhispersLauncherBadge();
  renderWhisperConvoList();
  renderWhisperThread(key);
  updateWhisperInputVisibility();
}

async function sendWhisper(key, text) {
  if (!socket || !socket.connected || !text) return;
  const convo = whisperConversations.get(key);
  if (!convo) return;

  clearTimeout(whisperTypingTimeout);
  socket.emit('whisperStopTyping', convo.isGroup ? { groupId: convo.groupId } : { to: convo.userId });

  let messageText = text;
  let isEncrypted = false;
  let encPayload = null;
  if (activeEncryptionPassword) {
    encPayload = await encryptText(text);
    isEncrypted = true;
    messageText = "[Encrypted message]";
  }

  socket.emit('whisperSend', convo.isGroup
    ? { groupId: convo.groupId, text: messageText, encrypted: isEncrypted, encPayload }
    : { to: convo.userId, text: messageText, encrypted: isEncrypted, encPayload });
}


function openNewGroupModal() {
  document.getElementById('whisperGroupModal')?.remove();

  const others = (typeof currentUsers !== 'undefined' ? currentUsers : [])
    .filter(u => u && u.id && u.id !== user.id);

  const modal = document.createElement('div');
  modal.id = 'whisperGroupModal';
  modal.style.cssText = `
    position:fixed; inset:0; background:rgba(0,0,0,0.75);
    display:flex; align-items:center; justify-content:center; z-index:20700;
  `;

  modal.innerHTML = `
    <div id="whisperGroupCard" style="
      background: rgba(0, 0, 0, 0.9); border-radius:14px; width:380px; max-height:78vh;
      display:flex; flex-direction:column; overflow:hidden;
      box-shadow:0 24px 70px rgba(0,0,0,0.65); border:1px solid #3a3c42;
    ">
      <div style="padding:20px 22px 14px;  flex-shrink:0;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px;">
          <h3 style="margin:0; color:#fff; font-size:17px; display:flex; align-items:center; gap:8px;">
            <span style="font-size:19px;"></span> New Group
          </h3>
          <button id="whisperGroupClose" style="
            background:none; border:none; color:#72767d; font-size:20px;
            cursor:pointer; line-height:1; padding:2px; transition:color 0.15s;
          ">✕</button>
        </div>

        <input id="whisperGroupName" type="text" placeholder="Group name" maxlength="40"
          style="
            width:100%; box-sizing:border-box; padding:10px 12px;
            background:#1e1f22; border:1px solid #3a3c42; border-radius:8px;
            color:#fff; font-size:14px; outline:none; transition:border-color 0.15s;
            margin-bottom:10px;
          ">

        <input id="whisperGroupMemberSearch" type="text" placeholder="Search members..."
          style="
            width:100%; box-sizing:border-box; padding:8px 12px;
            background:#1e1f22; border:1px solid #3a3c42; border-radius:8px;
            color:#fff; font-size:13px; outline:none; transition:border-color 0.15s;
          ">
      </div>

      <div style="
        padding:10px 22px 4px; display:flex; align-items:center; justify-content:space-between;
        flex-shrink:0;
      ">
        <span style="font-size:11px; color: white; text-transform:uppercase; font-weight:700; letter-spacing:0.4px;">
          Members
        </span>
        <span id="whisperGroupSelectedCount" style="
          font-size:11px; color: white; font-weight:700;
          background: #FF0000;
          padding:2px 9px; border-radius:10px;
        ">0 selected</span>
      </div>

      <div id="whisperGroupMemberList" class="dark-scrollbar" style="
        flex:1; overflow-y:auto; padding:8px 14px 14px; min-height:120px;
      "></div>

      <div id="whisperGroupError" style="
        color:#ff5555; font-size:12px; min-height:16px; padding:0 22px;
      "></div>

      <div style="
        display:flex; gap:10px; justify-content:flex-end;
        padding:16px 22px;  flex-shrink:0; background: rgba(0, 0, 0, 0.7);
      ">
        <button id="whisperGroupCancel" style="
          background:#1e1f22; border:1px solid #3a3c42; color:#b9bbbe; padding:9px 18px;
          border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; transition:all 0.15s;
        ">Cancel</button>
        <button id="whisperGroupCreate" style="
          background:#FF0000; border:none; color:#fff; padding:9px 20px;
          border-radius:8px; cursor:pointer; font-size:13px; font-weight:700;
          transition:background 0.15s;
        ">Create Group</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  if (!document.getElementById("darkScrollbarStyle")) {
    const style = document.createElement("style");
    style.id = "darkScrollbarStyle";
    style.textContent = `
      .dark-scrollbar { scrollbar-width: thin; scrollbar-color: #3a3c42 #1e1f22; }
      .dark-scrollbar::-webkit-scrollbar { width: 8px; }
      .dark-scrollbar::-webkit-scrollbar-track { background: #1e1f22; border-radius: 8px; }
      .dark-scrollbar::-webkit-scrollbar-thumb { background: #3a3c42; border-radius: 8px; border: 2px solid #1e1f22; }
      .dark-scrollbar::-webkit-scrollbar-thumb:hover { background: #4a4d54; }
    `;
    document.head.appendChild(style);
  }

  const nameInput = modal.querySelector('#whisperGroupName');
  const memberSearch = modal.querySelector('#whisperGroupMemberSearch');
  const memberList = modal.querySelector('#whisperGroupMemberList');
  const selectedCountEl = modal.querySelector('#whisperGroupSelectedCount');
  const errEl = modal.querySelector('#whisperGroupError');
  const closeBtn = modal.querySelector('#whisperGroupClose');
  const cancelBtn = modal.querySelector('#whisperGroupCancel');
  const createBtn = modal.querySelector('#whisperGroupCreate');

  [nameInput, memberSearch].forEach(inp => {
    inp.onfocus = () => inp.style.borderColor = '#FF0000';
    inp.onblur = () => inp.style.borderColor = '#3a3c42';
  });

  closeBtn.onmouseover = () => closeBtn.style.color = '#fff';
  closeBtn.onmouseout = () => closeBtn.style.color = '#72767d';
  cancelBtn.onmouseover = () => { cancelBtn.style.background = '#26282c'; cancelBtn.style.color = '#fff'; };
  cancelBtn.onmouseout = () => { cancelBtn.style.background = '#1e1f22'; cancelBtn.style.color = '#b9bbbe'; };
  createBtn.onmouseover = () => createBtn.style.background = '#cc0000';
  createBtn.onmouseout = () => createBtn.style.background = '#FF0000';

  const selected = new Set();

  function updateSelectedCount() {
    selectedCountEl.textContent = `${selected.size} selected`;
    selectedCountEl.style.color = selected.size > 0 ? '#fff' : 'white';
    selectedCountEl.style.background = selected.size > 0 ? 'rgba(255,0,0,0.85)' : '#FF0000';
    selectedCountEl.style.borderColor = selected.size > 0 ? '#FF0000' : 'rgba(255,0,0,0.35)';
  }

  function buildMemberRow(u) {
    const row = document.createElement('div');
    row.dataset.username = u.username.toLowerCase();
    row.style.cssText = `
      display:flex; align-items:center; gap:10px; padding:8px 10px;
      cursor:pointer; border-radius:8px; margin-bottom:3px;
      border:1px solid transparent; transition:background 0.12s, border-color 0.12s;
      user-select:none;
    `;

    const isSelected = () => selected.has(u.id);

    const applyRowState = () => {
      if (isSelected()) {
        row.style.background = 'rgb(24, 24, 24)';
      } else {
        row.style.background = 'transparent';
        row.style.borderColor = 'transparent';
      }
    };

    row.onmouseover = () => { if (!isSelected()) row.style.background = 'rgba(255,255,255,0.05)'; };
    row.onmouseout = () => { if (!isSelected()) row.style.background = 'transparent'; };

    const checkWrap = document.createElement('div');
    checkWrap.style.cssText = `
      width:18px; height:18px; border-radius:5px; flex-shrink:0;
      border:2px solid #4a4d54; display:flex; align-items:center; justify-content:center;
      transition:all 0.15s; background:#1e1f22;
    `;
    const checkMark = document.createElement('span');
    checkMark.textContent = '✓';
    checkMark.style.cssText = `
      color:#fff; font-size:12px; font-weight:900; line-height:1;
      opacity:0; transform:scale(0.5); transition:all 0.15s;
    `;
    checkWrap.appendChild(checkMark);

    function refreshCheckVisual() {
      if (isSelected()) {
        checkWrap.style.background = '#FF0000';
        checkWrap.style.borderColor = '#FF0000';
        checkMark.style.opacity = '1';
        checkMark.style.transform = 'scale(1)';
      } else {
        checkWrap.style.background = '#1e1f22';
        checkWrap.style.borderColor = '#4a4d54';
        checkMark.style.opacity = '0';
        checkMark.style.transform = 'scale(0.5)';
      }
    }

    row.onclick = () => {
      if (isSelected()) selected.delete(u.id);
      else selected.add(u.id);
      refreshCheckVisual();
      applyRowState();
      updateSelectedCount();
    };

    const img = document.createElement('img');
    img.src = sanitizeAvatar(u.avatar);
    img.style.cssText = 'width:32px; height:32px; border-radius:50%; flex-shrink:0; object-fit:cover;';

    const textCol = document.createElement('div');
    textCol.style.cssText = 'flex:1; min-width:0; display:flex; flex-direction:column; gap:1px;';

    const nameWrap = document.createElement('div');
    nameWrap.style.cssText = 'white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';

    const nameSpan = document.createElement('span');
    nameSpan.className = `username-wrapper ${u.usernameColor || 'username-cyan'}`;
    nameSpan.style.cssText = 'font-size:13px; font-weight:700;';
    nameSpan.textContent = u.username;



    const statusSpan = document.createElement('span');
    const status = u.status || 'online';
    statusSpan.style.cssText = `font-size:11px; color:${status === 'online' ? '#23a559' : '#72767d'};`;
    statusSpan.textContent = status.charAt(0).toUpperCase() + status.slice(1);

    nameWrap.appendChild(nameSpan);

    textCol.appendChild(nameWrap); 
    textCol.appendChild(statusSpan);

    row.appendChild(checkWrap);
    row.appendChild(img);
    row.appendChild(textCol);

    return row;
  }

  if (others.length === 0) {
    memberList.innerHTML = `
      <div style="color:#72767d; font-size:13px; text-align:center; padding:30px 10px;">
        No other users online right now.
      </div>`;
  } else {
    others.forEach(u => memberList.appendChild(buildMemberRow(u)));
  }

  memberSearch.oninput = () => {
    const q = memberSearch.value.trim().toLowerCase();
    memberList.querySelectorAll('[data-username]').forEach(row => {
      row.style.display = row.dataset.username.includes(q) ? 'flex' : 'none';
    });
  };

  updateSelectedCount();

  const closeModal = () => modal.remove();
  closeBtn.onclick = closeModal;
  cancelBtn.onclick = closeModal;
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function escHandler(e) {
    if (e.key === 'Escape') { closeModal(); document.removeEventListener('keydown', escHandler); }
  });

  createBtn.onclick = () => {
    const name = nameInput.value.trim();
    if (selected.size < 1) {
      errEl.textContent = 'Pick at least 1 other member.';
      return;
    }
    socket.emit('whisperGroupCreate', { name, memberIds: [...selected] });
    closeModal();
  };

  nameInput.focus();
}



window.pendingWhisperHistory = null;

function applyWhisperHistory(data) {
  (data?.conversations || []).forEach(c => {
    const isGroup = c.type === 'group';
    const key = isGroup ? convoKeyForGroup(c.groupId) : c.userId;
    const convo = getOrCreateWhisperConvo(key, isGroup
      ? { isGroup: true, groupId: c.groupId, name: c.name, members: c.members }
      : { isGroup: false, userId: c.userId, name: c.username, avatar: c.avatar, usernameColor: c.usernameColor });

    convo.messages = (c.messages || []).map(m => ({ ...m, outgoing: m.from === user.id }));

    const lastRead = getLastReadTime(key);
    convo.unread = convo.messages.filter(m => !m.outgoing && m.time > lastRead).length;
  });
  updateWhispersLauncherBadge();
  if (whispersModalOpen) renderWhisperConvoList();
}

window.flushPendingWhisperHistory = function () {
  if (window.pendingWhisperHistory) {
    applyWhisperHistory(window.pendingWhisperHistory);
    window.pendingWhisperHistory = null;
  }
};




function whisperMs(t) {
  const n = Number(t) || 0;
  return n && n < 1e12 ? n * 1000 : n; 
}

function whisperShortTime(t) {
  const ms = whisperMs(t);
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return typeof formatTime === 'function' ? formatTime(t) : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function whisperDayLabel(t) {
  const d = new Date(whisperMs(t));
  const now = new Date();
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const opts = { weekday: 'long', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

function renderWhisperConvoList() {
  const list = document.getElementById('whisperConvoList');
  if (!list) return;
  list.innerHTML = '';

  const query = (document.getElementById('whisperConvoSearch')?.value || '').trim().toLowerCase();

  const convos = [...whisperConversations.values()]
    .filter(c => !query || (c.name || '').toLowerCase().includes(query))
    .sort((a, b) => {
      const aLast = a.messages[a.messages.length - 1]?.time || 0;
      const bLast = b.messages[b.messages.length - 1]?.time || 0;
      return bLast - aLast;
    });

  if (convos.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'color:#72767d; font-size:12px; padding:24px 8px; text-align:center; line-height:1.5;';
    empty.textContent = query ? 'No matches.' : 'No whispers yet.\nClick a user\u2019s profile to start one.';
    empty.style.whiteSpace = 'pre-line';
    list.appendChild(empty);
    return;
  }

  convos.forEach(convo => {
    const isActive = convo.key === activeWhisperKey;
    const row = document.createElement('div');
    row.className = 'w-convo' + (isActive ? ' active' : '');
    row.onclick = () => setActiveWhisperConvo(convo.key);

    let avatarEl;
    if (convo.isGroup) {
      avatarEl = document.createElement('div');
      avatarEl.style.cssText = `
        width:38px; height:38px; border-radius:50%; flex-shrink:0;
        background: linear-gradient(135deg, #3a3c44, #202228);
        display:flex; align-items:center; justify-content:center;
        font-size:17px; color:#b9bbbe;
      `;
      avatarEl.textContent = '👥';
    } else {
      avatarEl = document.createElement('img');
      avatarEl.src = sanitizeAvatar(convo.avatar);
      avatarEl.style.cssText = 'width:38px; height:38px; border-radius:50%; flex-shrink:0; object-fit:cover;';
    }

    const textCol = document.createElement('div');
    textCol.style.cssText = 'flex:1; min-width:0; display:flex; flex-direction:column; gap:2px;';

    const topLine = document.createElement('div');
    topLine.style.cssText = 'display:flex; align-items:baseline; gap:6px; min-width:0;';

    const nameWrap = document.createElement('div');
    nameWrap.style.cssText = 'flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';
    const nameSpan = document.createElement('span');
    if (!convo.isGroup) nameSpan.className = `username-wrapper ${convo.usernameColor || 'username-cyan'}`;
    else nameSpan.style.color = '#fff';
    nameSpan.style.cssText += 'font-size:13px; font-weight:700;';
    nameSpan.textContent = convo.name;
    nameWrap.appendChild(nameSpan);
    topLine.appendChild(nameWrap);

    const lastMsg = convo.messages[convo.messages.length - 1];
    if (lastMsg) {
      const t = document.createElement('span');
      t.style.cssText = 'font-size:10px; color:#72767d; flex-shrink:0;';
      t.textContent = whisperShortTime(lastMsg.time);
      topLine.appendChild(t);
    }

    const preview = document.createElement('span');
    preview.style.cssText = `font-size:11.5px; color:${convo.unread > 0 ? '#d7d9dd' : '#72767d'}; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;`;
    const prefix = lastMsg ? (lastMsg.outgoing ? 'You: ' : (convo.isGroup ? `${lastMsg.fromUsername}: ` : '')) : '';

    if (!lastMsg) {
      preview.textContent = 'No messages yet';
    } else if (lastMsg.encrypted && lastMsg.encPayload) {
      preview.textContent = prefix + '🔒 Encrypted message';
    } else if (/^https?:\/\/\S+$/i.test((lastMsg.text || '').trim())) {
      const u = lastMsg.text.trim().toLowerCase();
      const isImg = /\.(gif|png|jpe?g|webp)(\?|$)/.test(u) || u.includes('giphy.com') || u.includes('tenor.com');
      preview.textContent = prefix + (isImg ? '🖼 Image / GIF' : '🔗 Link');
    } else {
      preview.textContent = prefix + (lastMsg.text || '');
    }

    textCol.appendChild(topLine);
    textCol.appendChild(preview);

    row.appendChild(avatarEl);
    row.appendChild(textCol);

    if (convo.unread > 0) {
      const badge = document.createElement('span');
      badge.style.cssText = `background:#FF0000; color:#fff; font-size:10px; font-weight:800; border-radius:10px; padding:2px 6px; flex-shrink:0; min-width:18px; text-align:center;`;
      badge.textContent = convo.unread > 99 ? '99+' : String(convo.unread);
      row.appendChild(badge);
    }

    list.appendChild(row);
  });
}



function openAddMembersModal(groupId) {
  const key = convoKeyForGroup(groupId);
  const convo = whisperConversations.get(key);
  if (!convo) return;

  document.getElementById('whisperAddMembersModal')?.remove();

  const currentMemberIds = new Set((convo.members || []).map(m => m.userId));
  const others = (typeof currentUsers !== 'undefined' ? currentUsers : [])
    .filter(u => u && u.id && u.id !== user.id && !currentMemberIds.has(u.id));

  const modal = document.createElement('div');
  modal.id = 'whisperAddMembersModal';
  modal.style.cssText = `
    position:fixed; inset:0; background:rgba(0,0,0,0.75);
    display:flex; align-items:center; justify-content:center; z-index:20900;
  `;

  modal.innerHTML = `
    <div style="
      background:#2b2d31; border-radius:14px; width:380px; max-height:78vh;
      display:flex; flex-direction:column; overflow:hidden;
      box-shadow:0 24px 70px rgba(0,0,0,0.65); border:1px solid #3a3c42;
    ">
      <div style="padding:20px 22px 14px;  flex-shrink:0;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px;">
          <h3 style="margin:0; color:#fff; font-size:17px; display:flex; align-items:center; gap:8px;">
            <span style="font-size:19px;">➕</span> Add to "${convo.name}"
          </h3>
          <button id="whisperAddClose" style="
            background:none; border:none; color:#72767d; font-size:20px;
            cursor:pointer; line-height:1; padding:2px; transition:color 0.15s;
          ">✕</button>
        </div>
        <input id="whisperAddSearch" type="text" placeholder="Search members..."
          style="
            width:100%; box-sizing:border-box; padding:8px 12px;
            background:#1e1f22; border:1px solid #3a3c42; border-radius:8px;
            color:#fff; font-size:13px; outline:none; transition:border-color 0.15s;
          ">
      </div>

      <div style="
        padding:10px 22px 4px; display:flex; align-items:center; justify-content:space-between;
        flex-shrink:0;
      ">
        <span style="font-size:11px; color:#72767d; text-transform:uppercase; font-weight:700; letter-spacing:0.4px;">
          Add Members
        </span>
        <span id="whisperAddSelectedCount" style="
          font-size:11px; color: white; font-weight:700;
          background:#FF0000;
          padding:2px 9px; border-radius:10px;
        ">0 selected</span>
      </div>

      <div id="whisperAddMemberList" class="dark-scrollbar" style="
        flex:1; overflow-y:auto; padding:8px 14px 14px; min-height:120px;
      "></div>

      <div id="whisperAddError" style="color:#ff5555; font-size:12px; min-height:16px; padding:0 22px;"></div>

      <div style="
        display:flex; gap:10px; justify-content:flex-end;
        padding:16px 22px; flex-shrink:0; background:#26282c;
      ">
        <button id="whisperAddCancel" style="
          background:#1e1f22; border:1px solid #3a3c42; color:#b9bbbe; padding:9px 18px;
          border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; transition:all 0.15s;
        ">Cancel</button>
        <button id="whisperAddConfirm" style="
          background:#FF0000; border:none; color:#fff; padding:9px 20px;
          border-radius:8px; cursor:pointer; font-size:13px; font-weight:700;
          transition:background 0.15s; box-shadow:0 2px 10px rgba(255,0,0,0.3);
        ">Add</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const searchInput = modal.querySelector('#whisperAddSearch');
  const memberList = modal.querySelector('#whisperAddMemberList');
  const selectedCountEl = modal.querySelector('#whisperAddSelectedCount');
  const errEl = modal.querySelector('#whisperAddError');
  const closeBtn = modal.querySelector('#whisperAddClose');
  const cancelBtn = modal.querySelector('#whisperAddCancel');
  const confirmBtn = modal.querySelector('#whisperAddConfirm');

  searchInput.onfocus = () => searchInput.style.borderColor = '#FF0000';
  searchInput.onblur = () => searchInput.style.borderColor = '#3a3c42';
  closeBtn.onmouseover = () => closeBtn.style.color = '#fff';
  closeBtn.onmouseout = () => closeBtn.style.color = '#72767d';
  cancelBtn.onmouseover = () => { cancelBtn.style.background = '#26282c'; cancelBtn.style.color = '#fff'; };
  cancelBtn.onmouseout = () => { cancelBtn.style.background = '#1e1f22'; cancelBtn.style.color = '#b9bbbe'; };
  confirmBtn.onmouseover = () => confirmBtn.style.background = '#cc0000';
  confirmBtn.onmouseout = () => confirmBtn.style.background = '#FF0000';

  const selected = new Set();

  function updateSelectedCount() {
    selectedCountEl.textContent = `${selected.size} selected`;
    selectedCountEl.style.color = selected.size > 0 ? '#fff' : 'white';
    selectedCountEl.style.background = selected.size > 0 ? 'rgba(255,0,0,0.85)' : '#FF0000';
    selectedCountEl.style.borderColor = selected.size > 0 ? '#FF0000' : 'rgba(255,0,0,0.35)';
  }

  function buildRow(u) {
    const row = document.createElement('div');
    row.dataset.username = u.username.toLowerCase();
    row.style.cssText = `
      display:flex; align-items:center; gap:10px; padding:8px 10px;
      cursor:pointer; border-radius:8px; margin-bottom:3px;
      border:1px solid transparent; transition:background 0.12s, border-color 0.12s;
      user-select:none;
    `;

    const isSelected = () => selected.has(u.id);
    const applyRowState = () => {
      row.style.background = isSelected() ? 'rgba(255,0,0,0.12)' : 'transparent';
      row.style.borderColor = isSelected() ? 'rgba(255,0,0,0.4)' : 'transparent';
    };
    row.onmouseover = () => { if (!isSelected()) row.style.background = 'rgba(255,255,255,0.05)'; };
    row.onmouseout = () => { if (!isSelected()) row.style.background = 'transparent'; };

    const checkWrap = document.createElement('div');
    checkWrap.style.cssText = `
      width:18px; height:18px; border-radius:5px; flex-shrink:0;
      border:2px solid #4a4d54; display:flex; align-items:center; justify-content:center;
      transition:all 0.15s; background:#1e1f22;
    `;
    const checkMark = document.createElement('span');
    checkMark.textContent = '✓';
    checkMark.style.cssText = `
      color:#fff; font-size:12px; font-weight:900; line-height:1;
      opacity:0; transform:scale(0.5); transition:all 0.15s;
    `;
    checkWrap.appendChild(checkMark);

    function refreshCheckVisual() {
      checkWrap.style.background = isSelected() ? '#FF0000' : '#1e1f22';
      checkWrap.style.borderColor = isSelected() ? '#FF0000' : '#4a4d54';
      checkMark.style.opacity = isSelected() ? '1' : '0';
      checkMark.style.transform = isSelected() ? 'scale(1)' : 'scale(0.5)';
    }

    row.onclick = () => {
      if (isSelected()) selected.delete(u.id); else selected.add(u.id);
      refreshCheckVisual();
      applyRowState();
      updateSelectedCount();
    };

    const img = document.createElement('img');
    img.src = sanitizeAvatar(u.avatar);
    img.style.cssText = 'width:32px; height:32px; border-radius:50%; flex-shrink:0; object-fit:cover;';

    const textCol = document.createElement('div');
    textCol.style.cssText = 'flex:1; min-width:0; display:flex; flex-direction:column; gap:1px;';

    const nameSpan = document.createElement('span');
    nameSpan.className = `username-wrapper ${u.usernameColor || 'username-cyan'}`;
    nameSpan.style.cssText = 'font-size:13px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';
    nameSpan.textContent = u.username;

    const statusSpan = document.createElement('span');
    const status = u.status || 'online';
    statusSpan.style.cssText = `font-size:11px; color:${status === 'online' ? '#23a559' : '#72767d'};`;
    statusSpan.textContent = status.charAt(0).toUpperCase() + status.slice(1);

    textCol.appendChild(nameSpan);
    textCol.appendChild(statusSpan);

    row.appendChild(checkWrap);
    row.appendChild(img);
    row.appendChild(textCol);
    return row;
  }

  if (others.length === 0) {
    memberList.innerHTML = `<div style="color:#72767d; font-size:13px; text-align:center; padding:30px 10px;">Everyone online is already in this group.</div>`;
  } else {
    others.forEach(u => memberList.appendChild(buildRow(u)));
  }

  searchInput.oninput = () => {
    const q = searchInput.value.trim().toLowerCase();
    memberList.querySelectorAll('[data-username]').forEach(row => {
      row.style.display = row.dataset.username.includes(q) ? 'flex' : 'none';
    });
  };

  updateSelectedCount();

  const closeModal = () => modal.remove();
  closeBtn.onclick = closeModal;
  cancelBtn.onclick = closeModal;
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function escHandler(e) {
    if (e.key === 'Escape') { closeModal(); document.removeEventListener('keydown', escHandler); }
  });

  confirmBtn.onclick = () => {
    if (selected.size === 0) {
      errEl.textContent = 'Pick at least 1 member to add.';
      return;
    }
    socket.emit('whisperGroupAddMembers', { groupId, memberIds: [...selected] });
    closeModal();
  };

  searchInput.focus();
}


function leaveWhisperGroup(groupId) {
  const key = convoKeyForGroup(groupId);
  const convo = whisperConversations.get(key);
  if (!convo) return;

  showConfirmModal(
    `You'll stop receiving messages from "${convo.name}" and won't see it in your list anymore.`,
    () => {
      socket.emit('whisperGroupLeave', { groupId });
    },
    { title: `Leave "${convo.name}"?`, confirmLabel: 'Leave Group' }
  );
}


function deleteWhisperConvo(key) {
  const convo = whisperConversations.get(key);
  if (!convo || convo.isGroup) return;

  showConfirmModal(
    `You'll stop seeing your conversation with "${convo.name}" in your list. New messages will still come through.`,
    () => {
      socket.emit('whisperDeleteConvo', { userId: convo.userId });
      whisperConversations.delete(key);
      if (activeWhisperKey === key) activeWhisperKey = null;
      updateWhispersLauncherBadge();
      if (whispersModalOpen) {
        renderWhisperConvoList();
        renderWhisperThread(activeWhisperKey);
        updateWhisperInputVisibility();
      }
    },
    { title: `Remove "${convo.name}"?`, confirmLabel: 'Remove' }
  );
}


function whisperHeaderBtn(label, title, danger, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  b.className = 'w-hdr-btn' + (danger ? ' danger' : '');
  b.onclick = onclick;
  return b;
}


function whisperFitEmbeds(bubble, col) {
  const hasEmbed = !!bubble.querySelector(
    'iframe, video, [class*="embed"], [class*="preview"], [class*="player"], [class*="card"]'
  );
  bubble.classList.toggle('w-embed', hasEmbed);
  col.style.width = hasEmbed ? 'min(440px, 78%)' : '';
}

function renderWhisperThread(key) {
  const convo = whisperConversations.get(key);
  const header = document.getElementById('whisperThreadHeader');
  const messagesWrap = document.getElementById('whisperThreadMessages');
  const input = document.getElementById('whisperThreadInput');
  if (!header || !messagesWrap || !input) return;

  const BASE_WRAP_CSS = 'flex:1; overflow-y:auto; overflow-x:hidden; padding:14px 18px; display:flex; flex-direction:column; min-height:0; min-width:0;';

  if (!convo) {
    header.textContent = 'Select a conversation';
    messagesWrap.innerHTML = '';
    messagesWrap.style.cssText = `
      flex:1; overflow-y:auto; padding:10px 14px; min-height:0;
      display:flex; flex-direction:column;
      align-items:center; justify-content:center; gap:8px;
    `;

    const bigEmoji = document.createElement('div');
    bigEmoji.textContent = '💬';
    bigEmoji.style.cssText = 'font-size:64px; opacity:0.35; line-height:1;';

    const title = document.createElement('div');
    title.textContent = 'Your whispers';
    title.style.cssText = 'color:#d7d9dd; font-size:15px; font-weight:700;';

    const label = document.createElement('div');
    label.textContent = 'Pick a conversation on the left, or start a new group.';
    label.style.cssText = 'color:#72767d; font-size:12.5px; text-align:center; max-width:260px; line-height:1.5;';

    messagesWrap.appendChild(bigEmoji);
    messagesWrap.appendChild(title);
    messagesWrap.appendChild(label);

    input.contentEditable = 'false';
    return;
  }

  messagesWrap.style.cssText = BASE_WRAP_CSS;
  header.innerHTML = '';
  if (convo.isGroup) {
    const icon = document.createElement('div');
    icon.textContent = '👥';
    icon.style.cssText = `
      width:34px; height:34px; border-radius:50%; flex-shrink:0; font-size:16px;
      background: linear-gradient(135deg, #3a3c44, #202228);
      display:flex; align-items:center; justify-content:center;
    `;

    const info = document.createElement('div');
    info.style.cssText = 'flex:1; min-width:0; display:flex; flex-direction:column; gap:1px;';
    const nameSpan = document.createElement('div');
    nameSpan.style.cssText = 'font-weight:700; font-size:14px; color:#fff; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
    nameSpan.textContent = convo.name;
    const sub = document.createElement('div');
    const count = (convo.members || []).length;
    sub.textContent = `${count} member${count === 1 ? '' : 's'}`;
    sub.style.cssText = 'font-size:11px; color:#72767d;';
    info.appendChild(nameSpan);
    info.appendChild(sub);

    header.appendChild(icon);
    header.appendChild(info);
    header.appendChild(whisperHeaderBtn('＋ Add', 'Add members', false, () => openAddMembersModal(convo.groupId)));
    header.appendChild(whisperHeaderBtn('Leave', 'Leave group', true, () => leaveWhisperGroup(convo.groupId)));
  } else {
    const img = document.createElement('img');
    img.src = sanitizeAvatar(convo.avatar);
    img.style.cssText = 'width:34px; height:34px; border-radius:50%; flex-shrink:0; object-fit:cover;';

    const info = document.createElement('div');
    info.style.cssText = 'flex:1; min-width:0; display:flex; flex-direction:column; gap:1px;';
    const nameWrap = document.createElement('div');
    nameWrap.style.cssText = 'overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
    const nameSpan = document.createElement('span');
    nameSpan.className = `username-wrapper ${convo.usernameColor || 'username-cyan'}`;
    nameSpan.style.cssText = 'font-weight:700; font-size:14px;';
    nameSpan.textContent = convo.name;
    nameWrap.appendChild(nameSpan);
    const sub = document.createElement('div');
    sub.textContent = 'Direct whisper';
    sub.style.cssText = 'font-size:11px; color:#72767d;';
    info.appendChild(nameWrap);
    info.appendChild(sub);

    header.appendChild(img);
    header.appendChild(info);
    header.appendChild(whisperHeaderBtn('Remove', 'Remove conversation', true, () => deleteWhisperConvo(convo.key)));
  }

  
  messagesWrap.innerHTML = '';
  messagesWrap.dataset.pinned = '1';
  const stick = () => {
    if (messagesWrap.dataset.pinned === '1') messagesWrap.scrollTop = messagesWrap.scrollHeight;
  };

  let prevSender = null;
  let prevMs = 0;
  let prevDay = '';

  convo.messages.forEach(m => {
    const ms = whisperMs(m.time);
    const dayKey = new Date(ms).toDateString();
    if (dayKey !== prevDay) {
      prevDay = dayKey;
      prevSender = null;
      const divider = document.createElement('div');
      divider.style.cssText = 'display:flex; align-items:center; gap:10px; margin:14px 0 4px; color:#72767d; font-size:11px; font-weight:600; flex-shrink:0;';
      const l1 = document.createElement('div'); l1.style.cssText = 'flex:1; height:1px; background:rgba(255,255,255,0.07);';
      const l2 = l1.cloneNode();
      const txt = document.createElement('span'); txt.textContent = whisperDayLabel(m.time);
      divider.appendChild(l1); divider.appendChild(txt); divider.appendChild(l2);
      messagesWrap.appendChild(divider);
    }

    const senderKey = m.outgoing ? '__me' : String(m.from ?? '__them');
    const grouped = senderKey === prevSender && (ms - prevMs) < 5 * 60 * 1000;
    prevSender = senderKey;
    prevMs = ms;

    const row = document.createElement('div');
    row.className = 'w-msg';
    row.style.cssText = `
      display:flex; flex-direction:${m.outgoing ? 'row-reverse' : 'row'};
      align-items:flex-start; gap:10px; margin-top:${grouped ? '2px' : '10px'}; flex-shrink:0;
    `;

    const avatarSrc = m.outgoing
      ? user.avatar
      : (convo.isGroup ? (m.fromAvatar || '/avatars/default1.png') : convo.avatar);

    let avatarColorClass;
    if (m.outgoing) avatarColorClass = user.usernameColor || 'username-cyan';
    else if (convo.isGroup) avatarColorClass = m.fromUsernameColor || 'username-cyan';
    else avatarColorClass = convo.usernameColor || 'username-cyan';

    if (grouped) {
      const spacer = document.createElement('div');
      spacer.style.cssText = 'width:34px; flex-shrink:0;';
      row.appendChild(spacer);
    } else {
      const avatarImg = document.createElement('img');
      avatarImg.src = sanitizeAvatar(avatarSrc);
      avatarImg.style.cssText = 'width:34px; height:34px; border-radius:50%; flex-shrink:0; object-fit:cover;';
      applyAvatarBorder(avatarImg, avatarColorClass, 3);
      row.appendChild(avatarImg);
    }

    const contentCol = document.createElement('div');
    contentCol.style.cssText = `display:flex; flex-direction:column; min-width:0; max-width:min(78%, 520px); align-items:${m.outgoing ? 'flex-end' : 'flex-start'};`;

    if (!grouped) {
      const headerLine = document.createElement('div');
      headerLine.style.cssText = `display:flex; flex-direction:${m.outgoing ? 'row-reverse' : 'row'}; align-items:baseline; gap:8px; margin-bottom:3px;`;

      const nameLabel = document.createElement('span');
      nameLabel.style.cssText = 'font-size:13px; font-weight:700;';

      let labelText, labelColorClass;
      if (m.outgoing) {
        labelText = user.username;
        labelColorClass = user.usernameColor || 'username-cyan';
      } else if (convo.isGroup) {
        labelText = m.fromUsername;
        labelColorClass = m.fromUsernameColor || 'username-cyan';
      } else {
        labelText = convo.name;
        labelColorClass = convo.usernameColor || 'username-cyan';
      }
      nameLabel.className = `username-wrapper ${labelColorClass}`;
      nameLabel.textContent = labelText;

      const timeSpan = document.createElement('span');
      timeSpan.style.cssText = 'font-size:10px; color:#72767d;';
      timeSpan.textContent = formatTime(m.time);

      headerLine.appendChild(nameLabel);
      headerLine.appendChild(timeSpan);
      contentCol.appendChild(headerLine);
    }

    const bubble = document.createElement('div');
    bubble.className = 'w-bubble ' + (m.outgoing ? 'w-out' : 'w-in');
    bubble.style.borderRadius = grouped
      ? '16px'
      : (m.outgoing ? '16px 4px 16px 16px' : '4px 16px 16px 16px');
    if (ms) bubble.title = new Date(ms).toLocaleString();

    if (m.encrypted && m.encPayload) {
      bubble.textContent = activeEncryptionPassword ? "🔓 Decrypting..." : "🔒 Encrypted (enter this messages password in settings)";
      decryptText(m.encPayload).then(plain => {
        bubble.innerHTML = '';
        if (plain !== null) {
          bubble.appendChild(parseContent(plain));
          whisperFitEmbeds(bubble, contentCol);
          stick();
        } else {
          bubble.textContent = "🔒 Wrong password for this message";
        }
      });
    } else {
      const looksLikeUrl = /^https?:\/\/\S+$/i.test((m.text || '').trim());

      if (looksLikeUrl) {
        const src = m.text.trim();
        const img = document.createElement('img');
        img.className = 'w-media-img';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.style.cssText = 'display:block; cursor:pointer; border-radius:12px; background:#1a1a1c; object-fit:contain;';
        img.style.setProperty('width', '200px', 'important');
        img.style.setProperty('height', '120px', 'important');
        img.onload = () => {
          const nw = img.naturalWidth || 200, nh = img.naturalHeight || 120;
          const scale = Math.min(1, 300 / nw, 300 / nh);
          img.style.setProperty('width', Math.max(40, Math.round(nw * scale)) + 'px', 'important');
          img.style.setProperty('height', 'auto', 'important');
          img.style.background = 'transparent';
          stick();
        };
        img.onclick = () => openImageModal(src);

        
        img.onerror = () => {
          console.warn('Whisper image failed to load:', src);
          img.remove();
          bubble.classList.remove('w-media');
          bubble.appendChild(parseContent(m.text || ''));
          whisperFitEmbeds(bubble, contentCol);
          stick();
        };
        img.src = src;

        bubble.classList.add('w-media');
        bubble.appendChild(img);
      } else {
        bubble.appendChild(parseContent(m.text || ''));
        whisperFitEmbeds(bubble, contentCol);
      }
    }

    
    const mo = new MutationObserver(() => { whisperFitEmbeds(bubble, contentCol); stick(); });
    mo.observe(bubble, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 15000);

    contentCol.appendChild(bubble);
    row.appendChild(contentCol);
    messagesWrap.appendChild(row);
  });

  messagesWrap.scrollTop = messagesWrap.scrollHeight;

  input.contentEditable = 'true';
  input.dataset.placeholder = convo.isGroup ? `Message ${convo.name}...` : `Whisper to ${convo.name}...`;
}

function showWhisperNotificationBanner(data, key, convo) {
  const banner = document.createElement('div');
  banner.classList.add('banner-notification', 'stacked-notification', 'timer-5s');
  const topOffset = typeof getStackOffset === 'function' ? getStackOffset() : 20;

  banner.style.cssText = `
    position: fixed; top: ${topOffset}px; left: 50%; transform: translateX(-50%);
    background: #111214; border: 1px solid #3a3c42; border-left: 4px solid #FF0000;
    color: white; padding: 14px 16px; border-radius: 10px;
    box-shadow: 0 8px 32px rgba(0,0,0,0.7); z-index: 10001; cursor: pointer; width: 320px;
    animation: bannerDropIn 0.3s ease-out;
    display: flex; flex-direction: column; gap: 10px; overflow: hidden;
  `;

  const topRow = document.createElement('div');
  topRow.style.cssText = 'display:flex; align-items:center; gap:10px;';

  const avatar = document.createElement('img');
  avatar.src = sanitizeAvatar(data.fromAvatar);
  avatar.style.cssText = `width:42px; height:42px; border-radius:50%; object-fit:cover; border:2px solid ${colorClassToHex?.[data.fromUsernameColor] || '#00f2ff'};`;

  const nameCol = document.createElement('div');
  nameCol.style.cssText = 'display:flex; flex-direction:column; gap:3px; flex:1; min-width:0;';

  const nameRow = document.createElement('div');
  nameRow.style.cssText = 'display:flex; align-items:center; gap:6px; flex-wrap:wrap;';

  const name = document.createElement('span');
  name.className = `username-wrapper ${data.fromUsernameColor || 'username-cyan'}`;
  name.setAttribute('data-text', data.fromUsername || 'Unknown');
  name.textContent = data.fromUsername || 'Unknown';
  name.style.cssText = 'font-weight:700; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:140px;';
  nameRow.appendChild(name);

  const tagBadge = document.createElement('span');
  tagBadge.textContent = convo?.isGroup ? `👥 ${convo.name}` : '💬 Whisper';
  tagBadge.style.cssText = `background: #FF0000; color: white; font-size: 10px; font-weight: 800; padding: 2px 6px; border-radius: 4px; letter-spacing: 0.5px; flex-shrink: 0;`;
  nameRow.appendChild(tagBadge);

  const body = document.createElement('div');
  body.textContent = (data.text || 'New whisper').substring(0, 80);
  body.style.cssText = 'font-size:13px; color:#b9bbbe; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';

  nameCol.appendChild(nameRow);
  nameCol.appendChild(body);

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.style.cssText = `background: none; border: none; color: #72767d; font-size: 14px; cursor: pointer; padding: 0; flex-shrink: 0; align-self: flex-start; transition: color 0.15s;`;
  closeBtn.onmouseover = () => closeBtn.style.color = '#fff';
  closeBtn.onmouseout = () => closeBtn.style.color = '#72767d';
  closeBtn.onclick = (e) => { e.stopPropagation(); banner.remove(); };

  topRow.appendChild(avatar);
  topRow.appendChild(nameCol);
  topRow.appendChild(closeBtn);

  const openBtn = document.createElement('button');
  openBtn.textContent = 'Reply';
  openBtn.style.cssText = `background: #FF0000; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 0.15s; align-self: flex-end;`;
  openBtn.onmouseover = () => openBtn.style.background = '#cc0000';
  openBtn.onmouseout = () => openBtn.style.background = '#FF0000';
  const openThread = (e) => {
    if (e) e.stopPropagation();
    buildWhispersModal();
    whispersModal.style.display = 'block';
    whispersModalOpen = true;
    setActiveWhisperConvo(key);
    banner.remove();
  };
  openBtn.onclick = openThread;

  banner.appendChild(topRow);
  banner.appendChild(openBtn);
  banner.onclick = openThread;

  document.body.appendChild(banner);

  setTimeout(() => {
      if (banner.parentNode) {
        banner.style.transition = 'opacity 0.4s ease, transform 0.4s ease';
        banner.style.opacity = '0';
        banner.style.transform = 'translate(-50%, -100%)';
        setTimeout(() => banner.remove(), 400);
      }
    }, 5000);
}



   function showWhisperEmojiCategoriesView() {
  whisperEmojiViewMode = "categories";
  whisperEmojiActiveCategory = null;
  const backBtn = document.getElementById("whisperEmojiBackBtn");
  const grid = document.getElementById("whisperEmojiGrid");
  const categoryGrid = document.getElementById("whisperEmojiCategoryGrid");
  const footer = document.getElementById("whisperEmojiFooter");
  if (backBtn) backBtn.style.display = "none";
  if (grid) grid.style.display = "none";
  if (categoryGrid) categoryGrid.style.display = "grid";
  if (footer) footer.style.display = "none";
}

function closeWhisperPopovers(except) {
  ['whisperEmojiPopover', 'whisperEmotePopover', 'whisperGifPopover'].forEach(id => {
    if (id === except) return;
    document.getElementById(id)?.remove();
  });
}


function renderWhisperEmojiCategoryGrid(input) {
  const categoryGrid = document.getElementById("whisperEmojiCategoryGrid");
  if (!categoryGrid) return;
  const source = typeof emojiList !== 'undefined' ? emojiList : [];
  const groups = [...new Set(source.map(e => e.group))];
  const icons = typeof EMOJI_CATEGORY_ICONS !== 'undefined' ? EMOJI_CATEGORY_ICONS : {};

  categoryGrid.innerHTML = "";
  groups.forEach(group => {
    const tile = document.createElement("div");
    tile.style.cssText = `
      display: flex; align-items: center; gap: 8px;
      height: 44px; padding: 0 10px; border-radius: 8px;
      background: #1e1f22; cursor: pointer; transition: background 0.12s;
    `;
    tile.onmouseover = () => tile.style.background = "#2a2c31";
    tile.onmouseout = () => tile.style.background = "#1e1f22";

    const icon = document.createElement("span");
    icon.textContent = icons[group] || "🔹";
    icon.style.fontSize = "18px";

    const label = document.createElement("span");
    label.textContent = group;
    label.style.cssText = "color:#e6e6e7; font-size:11.5px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;";

    tile.appendChild(icon);
    tile.appendChild(label);
    tile.onclick = (e) => {
      e.stopPropagation();
      whisperEmojiActiveCategory = group;
      whisperEmojiViewMode = "results";
      document.getElementById("whisperEmojiCategoryGrid").style.display = "none";
      document.getElementById("whisperEmojiGrid").style.display = "grid";
      document.getElementById("whisperEmojiBackBtn").style.display = "block";
      whisperEmojiPickerState.page = 0;
      renderWhisperEmojiGrid("", input);
    };
    categoryGrid.appendChild(tile);
  });
}


function renderWhisperEmojiGrid(query, input) {
  const grid = document.getElementById("whisperEmojiGrid");
  const pageLabel = document.getElementById("whisperEmojiPageLabel");
  const footer = document.getElementById("whisperEmojiFooter");
  if (!grid) return;

  const source = typeof emojiList !== 'undefined' ? emojiList : [];
  let base = source;
  if (whisperEmojiActiveCategory && !query) {
    base = source.filter(e => e.group === whisperEmojiActiveCategory);
  }

  whisperEmojiPickerState.filtered = query
    ? source.filter(e => e.name.toLowerCase().includes(query))
    : base;

  const totalPages = Math.max(1, Math.ceil(whisperEmojiPickerState.filtered.length / WHISPER_EMOJIS_PER_PAGE));
  if (whisperEmojiPickerState.page >= totalPages) whisperEmojiPickerState.page = totalPages - 1;
  if (whisperEmojiPickerState.page < 0) whisperEmojiPickerState.page = 0;

  const start = whisperEmojiPickerState.page * WHISPER_EMOJIS_PER_PAGE;
  const pageItems = whisperEmojiPickerState.filtered.slice(start, start + WHISPER_EMOJIS_PER_PAGE);

  grid.innerHTML = "";

  if (pageItems.length === 0) {
    grid.style.display = "block";
    grid.innerHTML = `<div style="color:#72767d; font-size:12px; text-align:center; padding:20px 0;">No emojis found</div>`;
  } else {
    grid.style.display = "grid";
    pageItems.forEach(({ emoji, name }) => {
      const item = document.createElement("div");
      item.style.cssText = `
        position: relative; border-radius: 6px;
        background: #1e1f22; display: flex; align-items: center; justify-content: center;
        cursor: pointer; transition: background 0.15s, transform 0.1s;
        width: 80px; height: 80px;
      `;
      item.onmouseover = () => { item.style.background = "#2a2c31"; item.style.transform = "scale(1.1)"; };
      item.onmouseout = () => { item.style.background = "#1e1f22"; item.style.transform = "scale(1)"; };
      item.title = name;
      item.textContent = emoji;

      item.onclick = () => {
        input.value += emoji;
        input.focus();
        item.style.background = "#FF0000";
        setTimeout(() => item.style.background = "#1e1f22", 150);
      };

      grid.appendChild(item);
    });
  }

  pageLabel.textContent = `${whisperEmojiPickerState.page + 1}/${totalPages} (${whisperEmojiPickerState.filtered.length})`;
  footer.style.display = whisperEmojiPickerState.filtered.length > WHISPER_EMOJIS_PER_PAGE ? "flex" : "none";
}

function positionPopoverNear(popover, btn) {
  const rect = btn.getBoundingClientRect();
  popover.style.position = 'fixed';
  popover.style.left = rect.left + 'px';
  popover.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
  popover.style.zIndex = '20800';
}

function wireWhisperEmojiPicker(btn, input) {
  btn.onclick = async (e) => {
    e.stopPropagation();
    const existing = document.getElementById('whisperEmojiPopover');
    if (existing) { existing.remove(); return; }
    closeWhisperPopovers();

    if (typeof loadEmojiData === 'function') await loadEmojiData();

    const popover = document.createElement("div");
    popover.id = "whisperEmojiPopover";
    popover.style.cssText = `
      display: flex;
      flex-direction: column;
      width: 311px;
      max-height: 395px;
      background: #111214;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.6);
      overflow: hidden;
      z-index: 20800;
    `;

    const header = document.createElement("div");
    header.style.cssText = `padding: 8px; flex-shrink: 0; display:flex; gap:4px;`;

    const backBtn = document.createElement("button");
    backBtn.id = "whisperEmojiBackBtn";
    backBtn.innerHTML = "‹";
    backBtn.style.cssText = `
      background: none; border: none; color: #b9bbbe;
      font-size: 20px; cursor: pointer; padding: 0 4px;
      display: none; flex-shrink: 0; line-height: 1;
    `;

    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "Search emojis...";
    searchInput.style.cssText = `
      flex:1; box-sizing: border-box; padding: 7px 10px;
      background: #1e1f22; border-radius: 6px;
      color: #fff; font-size: 13px; outline: none; transition: border-color 0.15s;
    `;
    searchInput.onfocus = () => searchInput.style.borderColor = "#FF0000";
    searchInput.onblur = () => searchInput.style.borderColor = "#3a3c42";

    backBtn.onclick = (ev) => {
      ev.stopPropagation();
      searchInput.value = "";
      showWhisperEmojiCategoriesView();
    };

    header.appendChild(backBtn);
    header.appendChild(searchInput);

    const gridWrap = document.createElement("div");
    gridWrap.id = "whisperEmojiGridWrap";
    gridWrap.style.cssText = `flex: 1; overflow-y: auto; padding: 8px;`;

    const categoryGrid = document.createElement("div");
    categoryGrid.id = "whisperEmojiCategoryGrid";
    categoryGrid.style.cssText = `
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    `;

    const grid = document.createElement("div");
    grid.id = "whisperEmojiGrid";
    grid.style.cssText = `
      display: none;
      grid-template-columns: repeat(6, 1fr);
      gap: 4px;
    `;

    gridWrap.appendChild(categoryGrid);
    gridWrap.appendChild(grid);

    const footer = document.createElement("div");
    footer.id = "whisperEmojiFooter";
    footer.style.cssText = `
      display: none; align-items: center; justify-content: space-between;
      padding: 6px 10px; flex-shrink: 0;
    `;

    const prevBtn = document.createElement("button");
    prevBtn.textContent = "‹ Prev";
    prevBtn.style.cssText = whisperPageBtnStyle();
    prevBtn.onclick = () => {
      if (whisperEmojiPickerState.page > 0) {
        whisperEmojiPickerState.page--;
        renderWhisperEmojiGrid(searchInput.value.trim().toLowerCase(), input);
      }
    };

    const pageLabel = document.createElement("span");
    pageLabel.id = "whisperEmojiPageLabel";
    pageLabel.style.cssText = "color:#b9bbbe; font-size:11px;";

    const nextBtn = document.createElement("button");
    nextBtn.textContent = "Next ›";
    nextBtn.style.cssText = whisperPageBtnStyle();
    nextBtn.onclick = () => {
      const totalPages = Math.ceil(whisperEmojiPickerState.filtered.length / WHISPER_EMOJIS_PER_PAGE);
      if (whisperEmojiPickerState.page < totalPages - 1) {
        whisperEmojiPickerState.page++;
        renderWhisperEmojiGrid(searchInput.value.trim().toLowerCase(), input);
      }
    };

    footer.appendChild(prevBtn);
    footer.appendChild(pageLabel);
    footer.appendChild(nextBtn);

    popover.appendChild(header);
    popover.appendChild(gridWrap);
    popover.appendChild(footer);
    document.body.appendChild(popover);
    positionPopoverNear(popover, btn);

    searchInput.oninput = () => {
      whisperEmojiPickerState.page = 0;
      const q = searchInput.value.trim();
      if (q === "") {
        showWhisperEmojiCategoriesView();
      } else {
        whisperEmojiViewMode = "results";
        categoryGrid.style.display = "none";
        grid.style.display = "grid";
        backBtn.style.display = "block";
        renderWhisperEmojiGrid(q.toLowerCase(), input);
      }
    };

    renderWhisperEmojiCategoryGrid(input);
    showWhisperEmojiCategoriesView();
    searchInput.focus();

    setTimeout(() => {
      document.addEventListener('click', function outside(ev) {
        if (!popover.contains(ev.target) && ev.target !== btn) {
          popover.remove();
          document.removeEventListener('click', outside);
        }
      });
    }, 0);
  };
}

const WHISPER_EMOTES_PER_PAGE = 20;
let whisperEmotePickerState = { page: 0, filtered: [] };

const WHISPER_EMOJIS_PER_PAGE = 40;
let whisperEmojiPickerState = { page: 0, filtered: [] };
let whisperEmojiViewMode = "categories";
let whisperEmojiActiveCategory = null;

const WHISPER_GIFS_PER_PAGE = 36;
let whisperGifPickerState = { page: 0, allResults: [] };
let whisperGifViewMode = "categories";
let whisperActiveGifCategory = "trending";
const whisperCategoryThumbCache = new Map();
let whisperCategoryThumbsLoaded = false;

function whisperPageBtnStyle() {
  return `
    background: #1e1f22; border: 0px solid #3a3c42; color: #b9bbbe;
    font-size: 11px; padding: 4px 8px; border-radius: 6px;
    cursor: pointer; transition: background 0.15s, color 0.15s;
  `;
}


function renderWhisperEmoteGrid(query) {
  const grid = document.getElementById("whisperEmoteGrid");
  const pageLabel = document.getElementById("whisperEmotePageLabel");
  const footer = document.getElementById("whisperEmoteFooter");
  if (!grid) return;

  const list = typeof pepeList !== 'undefined' ? pepeList : [];
  whisperEmotePickerState.filtered = query
    ? list.filter(f => f.toLowerCase().includes(query))
    : list;

  const totalPages = Math.max(1, Math.ceil(whisperEmotePickerState.filtered.length / WHISPER_EMOTES_PER_PAGE));
  if (whisperEmotePickerState.page >= totalPages) whisperEmotePickerState.page = totalPages - 1;
  if (whisperEmotePickerState.page < 0) whisperEmotePickerState.page = 0;

  const start = whisperEmotePickerState.page * WHISPER_EMOTES_PER_PAGE;
  const pageItems = whisperEmotePickerState.filtered.slice(start, start + WHISPER_EMOTES_PER_PAGE);

  grid.innerHTML = "";

  if (pageItems.length === 0) {
    grid.style.display = "block";
    grid.innerHTML = `<div style="color:#72767d; font-size:12px; text-align:center; padding:20px 0;">No emotes found</div>`;
  } else {
    grid.style.display = "grid";
    pageItems.forEach(filename => {
      const item = document.createElement("div");
      item.style.cssText = `
        position: relative; aspect-ratio: 1; border-radius: 6px;
        background: #1e1f22; display: flex; align-items: center; justify-content: center;
        cursor: pointer; transition: background 0.15s, transform 0.1s;
      `;
      item.onmouseover = () => { item.style.background = "#2a2c31"; item.style.transform = "scale(1.06)"; };
      item.onmouseout = () => { item.style.background = "#1e1f22"; item.style.transform = "scale(1)"; };
      item.title = filename;

      const img = document.createElement("img");
      img.src = `/avatars/${filename}`;
      img.style.cssText = "width:80px; height:80px; object-fit:contain; pointer-events:none;";
      item.appendChild(img);

     item.onclick = () => {
  const now = Date.now();
  const isDoubleClick = lastEmoteClick.filename === filename && (now - lastEmoteClick.time) < 350;
  const threadEl = document.getElementById('whisperThreadInput');

  if (isDoubleClick) {
    const imgs = threadEl?.querySelectorAll(`img[data-emote-file="${CSS.escape(filename)}"]`);
    const lastImg = imgs?.[imgs.length - 1];
    if (lastImg) lastImg.remove();
    lastEmoteClick = { filename: null, time: 0 };
    if (!activeWhisperKey) { showToast('Select a conversation first'); return; }
    sendWhisper(activeWhisperKey, `${window.location.origin}/avatars/${filename}`);
    document.getElementById('whisperEmotePopover')?.remove();
    return;
  }

if (threadEl) {
  const img = document.createElement('img');
  img.src = `/avatars/${filename}`;
  img.className = 'inline-emote';
  img.contentEditable = 'false';
  img.dataset.emoteFile = filename;

  threadEl.focus();

  const rangeToUse = (whisperSavedRange && threadEl.contains(whisperSavedRange.startContainer))
    ? whisperSavedRange
    : (() => {
        const r = document.createRange();
        r.selectNodeContents(threadEl);
        r.collapse(false);
        return r;
      })();

  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(rangeToUse);

  rangeToUse.deleteContents();
  rangeToUse.insertNode(img);

  const space = document.createTextNode(' ');
  img.after(space);
  const after = document.createRange();
  after.setStartAfter(space);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
  whisperSavedRange = after.cloneRange();
}

  lastEmoteClick = { filename, time: now };
  item.style.background = '#FF0000';
  setTimeout(() => item.style.background = '#1e1f22', 150);
};
      grid.appendChild(item);
    });
  }

  pageLabel.textContent = `${whisperEmotePickerState.page + 1}/${totalPages} (${whisperEmotePickerState.filtered.length})`;
  footer.style.display = whisperEmotePickerState.filtered.length > WHISPER_EMOTES_PER_PAGE ? "flex" : "none";
}


function wireWhisperEmotePicker(btn) {
  btn.onclick = (e) => {
    e.stopPropagation();
    const existing = document.getElementById('whisperEmotePopover');
    if (existing) { existing.remove(); return; }
    closeWhisperPopovers();

    const popover = document.createElement("div");
    popover.id = "whisperEmotePopover";
    popover.style.cssText = `
      display: flex;
      flex-direction: column;
      width: 324px;
      max-height: 395px;
      background: #111214;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.6);
      overflow: hidden;
      z-index: 20800;
    `;

    const header = document.createElement("div");
    header.style.cssText = `padding: 8px; flex-shrink: 0;`;
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "Search emotes...";
    searchInput.style.cssText = `
      width: 100%; box-sizing: border-box; padding: 7px 10px;
      background: #1e1f22; border-radius: 6px;
      color: #fff; font-size: 13px; outline: none; transition: border-color 0.15s;
    `;
    searchInput.onfocus = () => searchInput.style.borderColor = "#FF0000";
    searchInput.onblur = () => searchInput.style.borderColor = "#3a3c42";
    searchInput.oninput = () => {
      whisperEmotePickerState.page = 0;
      renderWhisperEmoteGrid(searchInput.value.trim().toLowerCase());
    };
    header.appendChild(searchInput);

    const gridWrap = document.createElement("div");
    gridWrap.id = "whisperEmoteGridWrap";
    gridWrap.style.cssText = `flex: 1; overflow-y: auto; padding: 8px;`;

    const grid = document.createElement("div");
    grid.id = "whisperEmoteGrid";
    grid.style.cssText = `
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    `;
    gridWrap.appendChild(grid);

    const footer = document.createElement("div");
    footer.id = "whisperEmoteFooter";
    footer.style.cssText = `
      display: flex; align-items: center; justify-content: space-between;
      padding: 6px 10px; flex-shrink: 0;
    `;

    const prevBtn = document.createElement("button");
    prevBtn.textContent = "‹ Prev";
    prevBtn.style.cssText = whisperPageBtnStyle();
    prevBtn.onclick = () => {
      if (whisperEmotePickerState.page > 0) {
        whisperEmotePickerState.page--;
        renderWhisperEmoteGrid(searchInput.value.trim().toLowerCase());
      }
    };

    const pageLabel = document.createElement("span");
    pageLabel.id = "whisperEmotePageLabel";
    pageLabel.style.cssText = "color:#b9bbbe; font-size:11px;";

    const nextBtn = document.createElement("button");
    nextBtn.textContent = "Next ›";
    nextBtn.style.cssText = whisperPageBtnStyle();
    nextBtn.onclick = () => {
      const totalPages = Math.ceil(whisperEmotePickerState.filtered.length / WHISPER_EMOTES_PER_PAGE);
      if (whisperEmotePickerState.page < totalPages - 1) {
        whisperEmotePickerState.page++;
        renderWhisperEmoteGrid(searchInput.value.trim().toLowerCase());
      }
    };

    footer.appendChild(prevBtn);
    footer.appendChild(pageLabel);
    footer.appendChild(nextBtn);

    popover.appendChild(header);
    popover.appendChild(gridWrap);
    popover.appendChild(footer);
    document.body.appendChild(popover);
    positionPopoverNear(popover, btn);

    renderWhisperEmoteGrid("");
    searchInput.focus();

    setTimeout(() => {
      document.addEventListener('click', function outside(ev) {
        if (!popover.contains(ev.target) && ev.target !== btn) {
          popover.remove();
          document.removeEventListener('click', outside);
        }
      });
    }, 0);
  };
}



function whisperGifList(data) {
  if (Array.isArray(data)) return data;
  const list = data?.data || data?.results || data?.gifs || data?.items;
  return Array.isArray(list) ? list : [];
}

function whisperGifUrls(g) {
  if (!g) return { preview: null, full: null };
  const im = g.images || {};
  const mf = g.media_formats || {};
  const m0 = Array.isArray(g.media) ? (g.media[0] || {}) : {};
  const preview =
    im.fixed_height_small?.url || im.fixed_width_small?.url || im.fixed_height?.url ||
    im.preview_gif?.url || im.downsized_small?.url || im.downsized?.url || im.original?.url ||
    mf.tinygif?.url || mf.nanogif?.url || mf.gif?.url ||
    m0.tinygif?.url || m0.nanogif?.url || m0.gif?.url ||
    g.preview || g.preview_url || g.thumbnail || g.url || null;
  const full =
    im.original?.url || im.downsized?.url ||
    mf.gif?.url || mf.mediumgif?.url || m0.gif?.url ||
    g.full || g.original || g.url || preview;
  return { preview, full };
}


function whisperAuthHeaders() {
  let token = null;
  try { token = localStorage.getItem('chatToken'); } catch {}
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function whisperFetchGifs(url) {
  const res = await fetch(url, { headers: whisperAuthHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const list = whisperGifList(data);
  if (!list.length) console.warn('Whisper GIFs: empty or unrecognised response from', url, data);
  return list;
}

let whisperCategoryThumbsLoading = false;
async function loadWhisperCategoryThumbnails(categoryRow) {
  if (whisperCategoryThumbsLoaded || whisperCategoryThumbsLoading) return;
  whisperCategoryThumbsLoading = true;
  const cats = typeof GIF_CATEGORIES !== 'undefined' ? GIF_CATEGORIES : [];
  const allCats = [{ label: "Trending", query: "trending" }, ...cats];

  await Promise.all(allCats.map(async (cat) => {
    try {
      const cacheKey = cat.query === "trending" ? "__trending__" : cat.query;
      let results = typeof gifCache !== 'undefined' ? gifCache.get(cacheKey) : null;
      if (!Array.isArray(results) || !results.length) {
        const url = cat.query === "trending"
          ? `/api/gifs/trending?limit=1`
          : `/api/gifs/search?q=${encodeURIComponent(cat.query)}&limit=1`;
        results = await whisperFetchGifs(url);
      }

      const thumb = whisperGifUrls(results[0]).preview;
      if (!thumb) return;
      whisperCategoryThumbCache.set(cat.query, thumb);

      const tile = categoryRow.querySelector(`[data-cat-query="${cat.query}"]`);
      if (tile) tile.style.background = `url("${thumb}") center/cover`;
    } catch (err) {
      console.warn(`Whisper thumbnail fetch failed for "${cat.query}":`, err);
    }
  }));

  whisperCategoryThumbsLoading = false;
  whisperCategoryThumbsLoaded = whisperCategoryThumbCache.size > 0; 
}

function wireWhisperGifPicker(btn) {
  let gifSearchTimeout = null;

  btn.onclick = (e) => {
    e.stopPropagation();
    const existing = document.getElementById('whisperGifPopover');
    if (existing) { existing.remove(); return; }
    closeWhisperPopovers();

    const popover = document.createElement("div");
    popover.id = "whisperGifPopover";
    popover.style.cssText = `
      display: flex;
      flex-direction: column;
      width: 340px;
      max-height: 420px;
      background: #111214;
      border: 1px solid #3a3c42;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.6);
      overflow: hidden;
      z-index: 20800;
    `;

    const header = document.createElement("div");
    header.style.cssText = `
      display: flex; align-items: center; gap: 8px;
      padding: 10px;  flex-shrink: 0;
    `;

    const backBtn = document.createElement("button");
    backBtn.innerHTML = "‹";
    backBtn.style.cssText = `
      background: none; border: none; color: #b9bbbe;
      font-size: 20px; cursor: pointer; padding: 0 4px;
      display: none; flex-shrink: 0; line-height: 1;
    `;

    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "Search GIFs...";
    searchInput.style.cssText = `
      flex: 1; box-sizing: border-box; padding: 7px 10px;
      background: #1e1f22; border: 1px solid #3a3c42; border-radius: 6px;
      color: #fff; font-size: 13px; outline: none; transition: border-color 0.15s;
    `;
    searchInput.onfocus = () => searchInput.style.borderColor = "#FF0000";
    searchInput.onblur = () => searchInput.style.borderColor = "#3a3c42";

    header.appendChild(backBtn);
    header.appendChild(searchInput);

    const categoryRow = document.createElement("div");
    categoryRow.style.cssText = `
      flex: 1; overflow-y: auto; padding: 8px;
      display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px;
    `;

    const gridWrap = document.createElement("div");
    gridWrap.style.cssText = `
      flex: 1; overflow-y: auto; padding: 8px; display: none;
      grid-template-columns: repeat(4, 70px); grid-auto-rows: 70px;
      gap: 6px; justify-content: center; align-content: start;
    `;

    const footer = document.createElement("div");
    footer.style.cssText = `
      display: none; align-items: center; justify-content: space-between;
      padding: 6px 10px;  flex-shrink: 0;
    `;
    const prevBtn = document.createElement("button");
    prevBtn.textContent = "‹ Prev";
    prevBtn.style.cssText = whisperPageBtnStyle();
    const pageLabel = document.createElement("span");
    pageLabel.style.cssText = "color:#b9bbbe; font-size:11px;";
    const nextBtn = document.createElement("button");
    nextBtn.textContent = "Next ›";
    nextBtn.style.cssText = whisperPageBtnStyle();
    footer.appendChild(prevBtn);
    footer.appendChild(pageLabel);
    footer.appendChild(nextBtn);

    popover.appendChild(header);
    popover.appendChild(categoryRow);
    popover.appendChild(gridWrap);
    popover.appendChild(footer);
    document.body.appendChild(popover);
    positionPopoverNear(popover, btn);

    function showResultsView() {
      whisperGifViewMode = "results";
      categoryRow.style.display = "none";
      gridWrap.style.display = "grid";
    }
    function showCategoriesView() {
      whisperGifViewMode = "categories";
      categoryRow.style.display = "grid";
      gridWrap.style.display = "none";
      footer.style.display = "none";
      renderCategoryGrid();
    }

    function renderCategoryGrid() {
      categoryRow.innerHTML = "";
      const cats = typeof GIF_CATEGORIES !== 'undefined' ? GIF_CATEGORIES : [];
      const allTiles = [{ label: "🔥 Trending", query: "trending" }, ...cats];

      allTiles.forEach(cat => {
        const thumb = whisperCategoryThumbCache.get(cat.query);
        const tile = document.createElement("div");
        tile.dataset.catQuery = cat.query;
        tile.style.cssText = `
          position: relative; height: 70px; border-radius: 8px; overflow: hidden;
          cursor: pointer; background: ${thumb ? `url('${thumb}') center/cover` : "#1e1f22"};
          transition: transform 0.12s;
        `;
        tile.onmouseover = () => tile.style.transform = "scale(1.03)";
        tile.onmouseout = () => tile.style.transform = "scale(1)";

        const overlay = document.createElement("div");
        overlay.style.cssText = `
          position: absolute; inset: 0;
          background: linear-gradient(to top, rgba(0,0,0,0.75), rgba(0,0,0,0.1));
          display: flex; align-items: flex-end; padding: 6px 8px;
        `;
        const label = document.createElement("span");
        label.textContent = cat.label;
        label.style.cssText = "color:#fff; font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.3px; text-shadow: 0 1px 3px rgba(0,0,0,0.8);";
        overlay.appendChild(label);
        tile.appendChild(overlay);

        tile.onclick = (ev) => {
          ev.stopPropagation();
          whisperActiveGifCategory = cat.query;
          showResultsView();
          backBtn.style.display = "block";
          searchInput.value = cat.query === "trending" ? "" : cat.query;
          if (cat.query === "trending") loadTrending(); else doSearch(cat.query);
        };

        categoryRow.appendChild(tile);
      });

      loadWhisperCategoryThumbnails(categoryRow);
    }

    function renderGifs(list) {
      whisperGifPickerState.allResults = list || [];
      whisperGifPickerState.page = 0;
      renderPage();
    }

    function setGridMsg(text) {
      gridWrap.innerHTML = "";
      const d = document.createElement("div");
      d.style.cssText = "grid-column:1/-1; color:#72767d; font-size:12px; text-align:center; padding:24px 8px; line-height:1.5;";
      d.textContent = text;
      gridWrap.appendChild(d);
      footer.style.display = "none";
    }

    function renderPage() {
      const gifs = whisperGifPickerState.allResults;
      gridWrap.innerHTML = "";

      if (!Array.isArray(gifs) || gifs.length === 0) {
        setGridMsg("No GIFs found");
        return;
      }

      const totalPages = Math.max(1, Math.ceil(gifs.length / WHISPER_GIFS_PER_PAGE));
      if (whisperGifPickerState.page >= totalPages) whisperGifPickerState.page = totalPages - 1;
      if (whisperGifPickerState.page < 0) whisperGifPickerState.page = 0;

      const start = whisperGifPickerState.page * WHISPER_GIFS_PER_PAGE;
      const pageItems = gifs.slice(start, start + WHISPER_GIFS_PER_PAGE);

      let shown = 0;
      pageItems.forEach(gif => {
        const { preview: previewUrl, full: fullUrl } = whisperGifUrls(gif);
        if (!previewUrl || !fullUrl) return;
        shown++;

        const item = document.createElement("div");
        item.style.cssText = `
          position: relative; width: 70px; height: 70px; border-radius: 6px;
          background: #1e1f22; overflow: hidden; cursor: pointer;
          transition: transform 0.1s, outline 0.15s; outline: 2px solid transparent; box-sizing: border-box;
        `;
        item.onmouseover = () => { item.style.transform = "scale(1.06)"; item.style.outline = "2px solid #FF0000"; };
        item.onmouseout = () => { item.style.transform = "scale(1)"; item.style.outline = "2px solid transparent"; };

        const img = document.createElement("img");
        img.referrerPolicy = "no-referrer";
        img.style.cssText = "width:100%; height:100%; object-fit:cover; display:block; pointer-events:none;";
        img.onerror = () => {
          console.warn("Whisper GIF preview failed to load:", previewUrl);
          img.remove();
          item.textContent = "✕";
          item.style.cssText += "display:flex; align-items:center; justify-content:center; color:#555; font-size:16px;";
        };
        img.src = previewUrl;
        item.appendChild(img);

        item.onclick = () => {
          if (!activeWhisperKey) { showToast('Select a conversation first'); return; }
          sendWhisper(activeWhisperKey, fullUrl);
          popover.remove();
        };

        gridWrap.appendChild(item);
      });

      if (shown === 0) {
        console.warn("Whisper GIFs: couldn't find image URLs in result:", gifs[0]);
        setGridMsg("Got results but couldn't read them (see console).");
        return;
      }

      pageLabel.textContent = `${whisperGifPickerState.page + 1}/${totalPages} (${gifs.length})`;
      footer.style.display = gifs.length > WHISPER_GIFS_PER_PAGE ? "flex" : "none";
    }

    prevBtn.onclick = () => { if (whisperGifPickerState.page > 0) { whisperGifPickerState.page--; renderPage(); } };
    nextBtn.onclick = () => {
      const totalPages = Math.ceil(whisperGifPickerState.allResults.length / WHISPER_GIFS_PER_PAGE);
      if (whisperGifPickerState.page < totalPages - 1) { whisperGifPickerState.page++; renderPage(); }
    };

    async function loadTrending() {
      const cacheKey = "__trending__";
      const cached = typeof gifCache !== 'undefined' ? gifCache.get(cacheKey) : null;
      if (Array.isArray(cached) && cached.length) { renderGifs(cached); return; }
      setGridMsg("Loading trending GIFs...");
      try {
        const list = await whisperFetchGifs(`/api/gifs/trending?limit=40`);
        if (list.length && typeof gifCache !== 'undefined') gifCache.set(cacheKey, list);
        renderGifs(list);
      } catch (err) {
        console.error("Whisper trending GIFs failed:", err);
        setGridMsg(`Failed to load trending GIFs (${err.message}).`);
      }
    }

    async function doSearch(query) {
      const cached = typeof gifCache !== 'undefined' ? gifCache.get(query) : null;
      if (Array.isArray(cached) && cached.length) { renderGifs(cached); return; }
      setGridMsg("Searching...");
      try {
        const list = await whisperFetchGifs(`/api/gifs/search?q=${encodeURIComponent(query)}&limit=100`);
        if (list.length && typeof gifCache !== 'undefined') gifCache.set(query, list);
        renderGifs(list);
      } catch (err) {
        console.error("Whisper GIF search failed:", err);
        setGridMsg(`Search failed (${err.message}). Try again.`);
      }
    }

    backBtn.onclick = (ev) => {
      ev.stopPropagation();
      searchInput.value = "";
      backBtn.style.display = "none";
      showCategoriesView();
    };

    searchInput.oninput = () => {
      clearTimeout(gifSearchTimeout);
      const q = searchInput.value.trim();
      if (q.length === 0) {
        backBtn.style.display = "none";
        showCategoriesView();
        return;
      }
      backBtn.style.display = "block";
      showResultsView();
      gridWrap.innerHTML = '<div style="grid-column:1/-1; color:#72767d; font-size:12px; text-align:center; padding:24px 0;">Waiting for you to finish typing...</div>';
      gifSearchTimeout = setTimeout(() => {
        if (q.length >= 3) doSearch(q);
        else gridWrap.innerHTML = '<div style="grid-column:1/-1; color:#72767d; font-size:12px; text-align:center; padding:24px 0;">Type at least 3 characters...</div>';
      }, 600);
    };

    showCategoriesView();
    searchInput.focus();

    setTimeout(() => {
      document.addEventListener('click', function outside(ev) {
        if (!popover.contains(ev.target) && ev.target !== btn) {
          popover.remove();
          document.removeEventListener('click', outside);
        }
      });
    }, 0);
  };
}


function startDM() {
  if (!currentProfileUser) return;
  openWhisperWith(currentProfileUser);
  hideProfilePopup();
}