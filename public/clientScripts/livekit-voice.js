const LIVEKIT_CONFIG = {
  url: '',
  tokenEndpoint: '/api/livekit-token',
  libUrl: '/vendor/livekit-client.umd.js',
  screenShare: { width: 1920, height: 1080, frameRate: 30, maxBitrate: 5_000_000 },
  camera: { width: 1280, height: 720, frameRate: 30 },
  speaking: { threshold: 0.015, holdMs: 250 }  
};

let livekitConfigPromise = null;

const audioSources = new Map();

function disconnectUserGraph(id) {
  try { audioSources.get(id)?.disconnect(); } catch (e) {}
  try { audioGainNodes.get(id)?.disconnect(); } catch (e) {}
  audioSources.delete(id);
  audioGainNodes.delete(id);
}

function mergeConfig(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      mergeConfig(target[k], v);
    } else {
      target[k] = v;
    }
  }
}

function loadLivekitConfig() {
  if (!livekitConfigPromise) {
    livekitConfigPromise = (async () => {
      const res = await authedFetch('/api/livekit-config');
      if (!res.ok) throw new Error('Config request failed: ' + res.status);
      mergeConfig(LIVEKIT_CONFIG, await res.json());
      if (!LIVEKIT_CONFIG.url) throw new Error('Server config has no LiveKit url');
    })().catch(e => {
      livekitConfigPromise = null;   
      throw e;
    });
  }
  return livekitConfigPromise;
}


let lkConnectedAt = 0;
let lkPingTimer = null;
let shareExtra = null;               
const screenAudioEls = new Map();      
const ICON_FS = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const ICON_PIP = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="5" rx="1" fill="currentColor" stroke="none"/></svg>`;
const ICON_STOP = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
function loadLivekitLibrary() {
  return new Promise((resolve, reject) => {
    if (window.LivekitClient) return resolve();
    const s = document.createElement('script');
    s.src = LIVEKIT_CONFIG.libUrl;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load LiveKit client library'));
    document.head.appendChild(s);
  });
}

async function fetchLivekitToken(roomSlug, extra = {}) {
  const res = await authedFetch(LIVEKIT_CONFIG.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: roomSlug, ...extra })
  });
  if (!res.ok) throw new Error('Token request failed: ' + res.status);
  return (await res.json()).token;
}

function createLivekitRoom() {
  const S = LIVEKIT_CONFIG.screenShare;   
  const savedMic = localStorage.getItem('preferredAudioInput');

  return new LivekitClient.Room({
    adaptiveStream: true,
    dynacast: true,
    audioCaptureDefaults: {
      deviceId: savedMic || undefined,
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true
    },
    publishDefaults: {
      dtx: true,
      screenShareEncoding: { maxBitrate: S.maxBitrate, maxFramerate: S.frameRate }
    }
  });
}


function makeConferenceAdapter(r) {
  let pending = {}, timer = null;
  return {
    myUserId: () => r.localParticipant.identity,
    setLocalParticipantProperty(k, v) {
      pending[k] = String(v ?? '');
      clearTimeout(timer);
      timer = setTimeout(() => {
        const a = pending; pending = {};
        r.localParticipant.setAttributes(a).catch(e => console.warn('setAttributes failed:', e));
      }, 0);
    },
    setLocalDisplayName: n => r.localParticipant.setName(n).catch(() => {}),
    getParticipantById(id) {
      const p = r.remoteParticipants.get(id);
      if (!p) return null;
      return {
        getDisplayName: () => p.name || p.identity,
        getProperty: k => (k === 'userId' ? (p.attributes?.userId || p.identity) : (p.attributes?.[k] ?? null))
      };
    },
    leave: () => r.disconnect()
  };
}


function applyMicState() {
  if (!localAudioTrack) return;
  const pttBlocked = typeof pttEnabled === 'function' && pttEnabled() && !pttHeld;
  const shouldMute = isCurrentlyMuted || pttBlocked;
  try {
    if (shouldMute) localAudioTrack.mute(); else localAudioTrack.unmute();
  } catch (e) { console.warn('applyMicState failed:', e); }
}


function onActiveSpeakers(speakers) {
  const now = new Set(speakers.map(s => (s.isLocal ? 'local' : s.identity)));
  new Set([...speakingState.keys(), ...now]).forEach(id => speakingState.set(id, now.has(id)));
  document.querySelectorAll('.voice-participant').forEach(el => {
    const speaking = !!speakingState.get(el.getAttribute('data-id'));
    el.classList.toggle('speaking', speaking);
    applySpeakingStyle(el, speaking);
  });
  pushOverlayVoiceUpdate();
}

function startLkPing() {
  stopLkPing();
  lkPingTimer = setInterval(() => {
    const rtt = room?.engine?.client?.rtt;  
    if (typeof rtt === 'number' && rtt > 0) updatePingDisplay(Math.round(rtt));
  }, 2000);
}
function stopLkPing() {
  if (lkPingTimer) { clearInterval(lkPingTimer); lkPingTimer = null; }
}


function bindRoomEvents(r, roomSlug) {
  const { RoomEvent } = LivekitClient;
  const quiet = () => Date.now() - lkConnectedAt < 1500; 
  r.on(RoomEvent.TrackSubscribed, (t, p, pt) => { if (room === r) onRemoteTrackAdded(t, p, pt); });
  r.on(RoomEvent.TrackUnsubscribed, (t, p, pt) => { if (room === r) onRemoteTrackRemoved(t, p, pt); });
  r.on(RoomEvent.ParticipantConnected, () => { if (!quiet()) userjoinSound(); updateVoiceUI(); });
  r.on(RoomEvent.ParticipantDisconnected, p => {
    const current = r.remoteParticipants.get(p.identity);
    if (!current || current.sid === p.sid) dropParticipantMedia(p.identity);
    if (!quiet()) userleaveSound();
    updateVoiceUI();
  });
  r.on(RoomEvent.ParticipantAttributesChanged, () => { updateVoiceUI(); pushOverlayVoiceUpdate(); });
  r.on(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers);
  r.on(RoomEvent.Reconnecting, () => showToast('Voice connection lost, reconnecting…'));
  r.on(RoomEvent.Reconnected, () => {
    updateVoiceUI();
    socket.emit('requestVoiceStates', { roomName: roomSlug });
  });
  r.on(RoomEvent.Disconnected, () => {
    if (room !== r) return;                
    showToast('Disconnected from voice.');
    leaveVoice();
  });
}

async function joinVoiceChannel(roomSlug) {
  if (room && currentVoiceRoom === roomSlug && room.state === 'connected') {
    try { if (isDmCallRoom(roomSlug)) setCallView(true); } catch (e) {}
    return;
  }
  if (room) leaveVoice();
  currentVoiceRoom = roomSlug;
  voiceStates.clear();

  let lkRoom;
  try {
    await loadLivekitConfig(); 
    await loadLivekitLibrary();
    const token = await fetchLivekitToken(roomSlug);
    lkRoom = createLivekitRoom();
    room = lkRoom;
    conference = makeConferenceAdapter(lkRoom);
    bindRoomEvents(lkRoom, roomSlug);
    await Promise.race([
      lkRoom.connect(LIVEKIT_CONFIG.url, token),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Voice connect timeout')), 15000))
    ]);
  } catch (error) {
    console.error('Failed to connect to LiveKit:', error);
    showToast('Voice connection failed. Try again.');
    leaveVoice();
    return;
  }
  if (room !== lkRoom) return;   
  lkConnectedAt = Date.now();

  document.getElementById('vcButtons').style.display = 'flex';
  initVoicePanelIdentity();
  document.getElementById('pingDisplay').style.display = 'flex';
  const roomLabelEl = document.getElementById('voiceRoomLabel');
  if (roomLabelEl) roomLabelEl.textContent = roomSlug;

  socket.emit('voiceJoin', {
    roomName: roomSlug, userId: user.id, username: user.username, avatar: user.avatar,
    usernameColor: user.usernameColor, level: user.level || 1, badge: user.badge || null
  });
  setTimeout(() => socket.emit('requestVoiceStates', { roomName: roomSlug }), 800);
  document.getElementById('voicePanel').classList.add('show');
  try {
    await lkRoom.localParticipant.setAttributes({
      userId: String(user.id),
      avatar: user.avatar || '',
      usernameColor: user.usernameColor || 'username-cyan',
      badge: user.badge || '',
      banner: user.banner || '',
      level: String(user.level || 1),
      isAdmin: String(user.isAdmin || false),
      isDeveloper: String(user.isDeveloper || false),
      isPromptEngineer: String(user.isPromptEngineer || false),
      prestigeBadge: user.prestigeBadge || '',
      customRoleIds: JSON.stringify(user.customRoleIds || [])
    });
  } catch (e) { console.warn('setAttributes failed:', e); }

  try { lkRoom.startAudio(); } catch (e) {}
  try {
    const pub = await lkRoom.localParticipant.setMicrophoneEnabled(true);
    localAudioTrack = pub?.audioTrack || pub?.track || null;
    currentActiveAudioTrack = localAudioTrack;
    applyMicState();
  } catch (e) {
    console.error('Microphone error:', e.name, e.message, e);
    if (room !== lkRoom) return; 
    showToast('🎙️ No microphone detected - you have been removed from the voice channel.\n\nPlease check your mic in system settings and try again.');
    leaveVoice();
    return;
  }
  if (room !== lkRoom) return;

  startLkPing();
  voiceStates.set(user.id, { isMuted: false, isDeafened: false });
  updateVoiceUI();
  updateVcPresence();
  setActiveVoiceChannel(roomSlug);
  userjoinSound(); 
  if (isDmCallRoom(roomSlug)) {
    try { setCallView(true); } catch (e) { console.error('callview open failed:', e); }
  }
  updateDmCallPill();
}

(function injectJoinSpinnerStyles() {
  const st = document.createElement('style');
  st.textContent = `
    @keyframes vcJoinSpin { to { transform: rotate(360deg); } }
    .vc-join-spinner {
      width: 12px; height: 12px; flex-shrink: 0;
      border: 2px solid #FF0000; border-top-color: transparent;
      border-radius: 50%;
      animation: vcJoinSpin 0.7s linear infinite;
    }
    .voice-channel.joining { opacity: .7; pointer-events: none; }
  `;
  document.head.appendChild(st);
})();

let joiningRoomTimer = null;

function setVoiceJoining(roomSlug, on) {
  clearTimeout(joiningRoomTimer);
  document.querySelectorAll('.voice-channel.joining').forEach(el => {
    el.classList.remove('joining');
    el.querySelector('.vc-join-spinner')?.remove();
  });
  if (!on || !roomSlug) return;

  const item = document.querySelector(`.voice-channel[data-room="${roomSlug}"]`);
  if (!item) return;
  item.classList.add('joining');
  const spin = document.createElement('span');
  spin.className = 'vc-join-spinner';
  item.insertBefore(spin, item.querySelector(`#vcCount-${roomSlug}`) || null);
  joiningRoomTimer = setTimeout(() => setVoiceJoining(roomSlug, false), 16000);
}

async function joinVoiceChannelWithTimeout(roomSlug) {
  setVoiceJoining(roomSlug, true);
  try {
    await joinVoiceChannel(roomSlug);
  } catch (error) {
    console.error("Voice join failed:", error);
    showToast("Failed to join voice. Please try again.");
    leaveVoice();
  } finally {
    setVoiceJoining(roomSlug, false);
  }
}

function stopAudioEl(el) {
  if (!el) return;
  try { el.pause(); } catch (e) {}
  try { el.srcObject = null; } catch (e) {}
  try { el.remove(); } catch (e) {}
}

function teardownUserAudio(id) {
  stopAudioEl(remoteTracks.get(id));
  remoteTracks.delete(id);
  if (audioContexts.has(id)) { audioContexts.get(id).context.close().catch(() => {}); audioContexts.delete(id); }
  disconnectUserGraph(id);
}

function dropParticipantMedia(id) {
  const audio = remoteTracks.get(id);
  if (audio) {
    try { audio.srcObject = null; audio.remove(); } catch (e) {}
    remoteTracks.delete(id);
  }
  if (audioContexts.has(id)) { audioContexts.get(id).context.close().catch(() => {}); audioContexts.delete(id); }
  audioGainNodes.delete(id);
  const sa = screenAudioEls.get(id);
  if (sa) { try { sa.srcObject = null; sa.remove(); } catch (e) {} screenAudioEls.delete(id); }
  lastLoudAt.delete(id);
  speakingState.delete(id);
  smoothedLevels.delete(id);
  ['screen', 'camera'].forEach(t => { miniKeys.delete(`${id}:${t}`); removeRemoteCard(id, t); });
}

function cleanupShareExtras() {
  const x = shareExtra;
  shareExtra = null;
  if (!x) return;
  try { x.stream?.getTracks().forEach(t => t.stop()); } catch (e) {}
  if (x.shareState) { try { window.electronAPI.linuxAudioShareStop(x.shareState).catch(() => {}); } catch (e) {} }
}

function leaveVoice() {
  try { closeInvitePanel(); } catch (e) {}
  pendingInvites.clear();
  setVoiceJoining(null, false);
   try { window.__mpDisableBroadcast?.(); } catch (e) {}  
  const wasInVoice = !!room;
  try { setCallView(false); } catch (e) {}
  const roomSlug = currentVoiceRoom || document.querySelector('.voice-channel.active')?.dataset.room;
  currentVoiceRoom = null;
  const r = room;
  room = null;  
  try { updateDmCallPill(); } catch (e) {}

    if (wasInVoice && r?.state === 'connected') {  
    try { userleaveSound(); } catch (e) {}
  }

  try {
    stopLkPing();
    const roomLabelEl = document.getElementById('voiceRoomLabel');
    if (roomLabelEl) roomLabelEl.textContent = '';

    if (roomSlug) {
      if (roomSlug.startsWith('dm-')) socket.emit('callEnd', { room: roomSlug });
      try { socket.emit('voiceLeave', { roomName: roomSlug, userId: user.id }); }
      catch (e) { console.error('voiceLeave emit error:', e); }
    }

    conference = null;
    if (r) { try { r.disconnect(); } catch (e) { console.error('room.disconnect error:', e); } }
    localAudioTrack = null;
    currentActiveAudioTrack = null;

    try {
      [...remoteTracks.keys(), ...screenAudioEls.keys()].forEach(dropParticipantMedia);
      remoteTracks.clear();
      screenAudioEls.clear();
    } catch (e) { console.error('remote cleanup error:', e); }

    voiceStates.clear();
    lastLoudAt.clear();
    speakingState.clear();
    isCurrentlyMuted = false;
    myMuteReason = "";
    isDeafened = false;

    try { document.getElementById('muteBtn')?.classList.remove('muted'); } catch (e) {}
    try { document.getElementById('deafenBtn')?.classList.remove('muted'); } catch (e) {}
    try { document.querySelectorAll('.voice-channel').forEach(ch => ch.classList.remove('active')); } catch (e) {}

    try {
      const panel = document.getElementById('voicePanel');
      if (panel) {
        panel.classList.remove('show');
        panel.style.display = 'none';
        document.querySelector('.sidebar2-content')?.appendChild(panel);
      }
    } catch (e) { console.error('voicePanel cleanup error:', e); }

    if (window.electronAPI?.overlayVoiceUpdate) {
      try { window.electronAPI.overlayVoiceUpdate([]); } catch (e) {}
    }
    try { updateVcPresence(); } catch (e) {}
  } catch (e) {
    console.error('leaveVoice unexpected error:', e);
  } finally {
    cameraTrack = null;
    const cameraBtn = document.getElementById('cameraBtn');
    if (cameraBtn) { cameraBtn.classList.remove('active'); cameraBtn.style.background = ''; }
    screenTrack = null;
    screenAudioTrack = null;
    cleanupShareExtras();
    const screenBtn = document.getElementById('screenBtn');
    if (screenBtn) { screenBtn.classList.remove('sharing'); screenBtn.style.background = ''; }
    document.querySelectorAll('#screenContainer .ss-card, #r00tedMiniDock .ss-card').forEach(el => el.remove());
    miniKeys.clear();
    try { syncScreenContainer(); } catch (e) {}

    const vcButtons = document.getElementById('vcButtons');
    if (vcButtons) vcButtons.style.display = 'none';
    const pingEl = document.getElementById('pingDisplay');
    if (pingEl) pingEl.style.display = 'none';
    ['voiceControls', 'voiceStatusBar', 'voiceStatusLabel'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.classList.remove('ping-good', 'ping-warning', 'ping-bad'); el.style.color = ''; }
    });
  }
}


function removeRemoteCard(id, type) {
  document.querySelectorAll(
    `.ss-card[data-video-id="${CSS.escape(String(id))}"][data-video-type="${type}"]`
  ).forEach(el => el.remove());
  try { syncScreenContainer(); } catch (e) {}
}

function onRemoteTrackAdded(track, pub, participant) {
  const { Track } = LivekitClient;
  const id = participant.identity;

if (track.kind === 'audio') {
  track.detach().forEach(stopAudioEl);               
  const isScreenAudio = pub.source === Track.Source.ScreenShareAudio;
  if (isScreenAudio) { stopAudioEl(screenAudioEls.get(id)); screenAudioEls.delete(id); }
  else teardownUserAudio(id);                          

  const audio = track.attach();
  audio.autoplay = true;
  document.body.appendChild(audio);
  if (isDeafened) audio.muted = true;

  if (isScreenAudio) screenAudioEls.set(id, audio);
  else { remoteTracks.set(id, audio); applySavedVolumesToUser(id); }
} else if (track.kind === 'video') {
    buildRemoteVideoCard(track, participant, pub.source === Track.Source.ScreenShare);
  }
  updateVoiceUI();
}

function onRemoteTrackRemoved(track, pub, participant) {
  const { Track } = LivekitClient;
  const id = participant.identity;

if (track.kind === 'audio') {
  const els = track.detach();
  els.forEach(stopAudioEl);
  if (pub.source === Track.Source.ScreenShareAudio) {
    if (els.includes(screenAudioEls.get(id))) screenAudioEls.delete(id);
    return;
  }
  if (els.includes(remoteTracks.get(id))) {        
    teardownUserAudio(id);
    lastLoudAt.delete(id); speakingState.delete(id); smoothedLevels.delete(id);
  }
} else if (track.kind === 'video') {
    const type = pub.source === Track.Source.ScreenShare ? 'screen' : 'camera';
    miniKeys.delete(`${id}:${type}`);
    try { track.detach(); } catch (e) {}
    removeRemoteCard(id, type);
  }
  updateVoiceUI();
}

function buildRemoteVideoCard(track, participant, isScreen) {
  const id = participant.identity;
  const name = participant.name || 'Someone';
  const type = isScreen ? 'screen' : 'camera';
  removeRemoteCard(id, type);

  const wrapper = document.createElement('div');
  wrapper.className = 'ss-card';
  wrapper.setAttribute('data-video-id', id);
  wrapper.setAttribute('data-video-type', type);

  const loading = document.createElement('div');
  loading.className = 'ss-loading';
  const spinner = document.createElement('div');
  spinner.className = 'ss-spinner';
  const loadingText = document.createElement('div');
  loadingText.textContent = isScreen ? `Loading ${name}'s stream…` : `Loading ${name}'s camera…`;
  loading.append(spinner, loadingText);
  wrapper.appendChild(loading);

  const video = document.createElement('video');
  video.className = 'ss-video';
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;  
  video.style.objectFit = isScreen ? 'contain' : 'cover';
  video.style.opacity = '0';
  video.style.transition = 'opacity 0.2s ease';
  wrapper.appendChild(video);

  const chip = document.createElement('div');
  chip.className = 'ss-chip';
  const chipText = document.createElement('span');
  chipText.textContent = isScreen ? `${name} is sharing their screen` : `${name}'s camera`;
  chip.appendChild(chipText);
  wrapper.appendChild(chip);

  const controls = document.createElement('div');
  controls.className = 'ss-controls';

  const pipBtn = document.createElement('button');
  pipBtn.className = 'ss-btn';
  pipBtn.title = 'Picture-in-Picture';
  pipBtn.innerHTML = ICON_PIP;
  pipBtn.addEventListener('click', async e => {
    e.stopPropagation();
    if (typeof video.requestPictureInPicture !== 'function') {
      showToast('Picture-in-Picture not supported in this browser');
      return;
    }
    try {
      video.disablePictureInPicture = false;
      if (video.paused) await video.play();
      await video.requestPictureInPicture();
    } catch (err) {
      showToast("Couldn't enter Picture-in-Picture: " + (err?.message || 'unknown error'));
    }
  });

  const fsBtn = document.createElement('button');
  fsBtn.className = 'ss-btn';
  fsBtn.title = 'Fullscreen';
  fsBtn.innerHTML = ICON_FS;
  fsBtn.addEventListener('click', e => {
    e.stopPropagation();
    video.requestFullscreen?.().catch(err => console.error('Fullscreen error:', err));
  });

  controls.append(pipBtn, fsBtn);
  addMiniPlayerToggle(wrapper, controls, video, isScreen ? `${name}'s screen` : `${name}'s camera`, `${id}:${type}`);
  wrapper.appendChild(controls);

  const volumeWrap = document.createElement('div');
  volumeWrap.className = 'ss-volume';
  const slider = document.createElement('input');
  slider.type = 'range'; slider.min = '0'; slider.max = '200'; slider.value = '100';
  const pct = document.createElement('span');
  pct.className = 'ss-volume-pct';
  pct.textContent = '100%';
  slider.addEventListener('input', e => {
    const percent = parseInt(e.target.value);
    pct.textContent = percent + '%';
    const v = Math.max(0, Math.min(2, percent / 100));
    if (isScreen) {
      const el = screenAudioEls.get(id);
      if (el) el.volume = Math.min(1, v);  
    } else {
      applyVolumeToUser(id, v);
    }
  });
  volumeWrap.append(slider, pct);
  wrapper.appendChild(volumeWrap);
  const sc = document.getElementById('screenContainer');
  if (sc) { sc.classList.add('show'); sc.style.display = 'flex'; sc.appendChild(wrapper); }

  track.attach(video);
  video.addEventListener('loadedmetadata', () => {
    loading.style.display = 'none';
    video.style.opacity = '1';
    video.play().catch(e => console.error('Play error:', e));
  }, { once: true });
  video.addEventListener('leavepictureinpicture', () => { pipBtn.innerHTML = ICON_PIP; });
  return wrapper;
}


function buildLocalCard(track, o) {
  removeScreenCard(o.attr, o.id);

  const wrapper = document.createElement('div');
  wrapper.className = 'ss-card ss-local';
  wrapper.setAttribute(o.attr, o.id);

  const loading = document.createElement('div');
  loading.className = 'ss-loading';
  const spinner = document.createElement('div');
  spinner.className = 'ss-spinner';
  const loadingText = document.createElement('div');
  loadingText.textContent = o.loadingMsg;
  loading.append(spinner, loadingText);
  wrapper.appendChild(loading);

  const video = document.createElement('video');
  video.className = 'ss-video';
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.style.objectFit = o.fit;
  if (o.mirror) video.style.transform = 'scaleX(-1)';
  video.style.opacity = '0';
  video.style.transition = 'opacity 0.2s ease';
  wrapper.appendChild(video);

  const chip = document.createElement('div');
  chip.className = 'ss-chip';
  const chipText = document.createElement('span');
  chipText.textContent = o.chip;
  chip.appendChild(chipText);
  wrapper.appendChild(chip);

  const controls = document.createElement('div');
  controls.className = 'ss-controls';

  if (o.fullscreen) {
    const fsBtn = document.createElement('button');
    fsBtn.className = 'ss-btn';
    fsBtn.title = 'Fullscreen';
    fsBtn.innerHTML = ICON_FS;
    fsBtn.addEventListener('click', e => {
      e.stopPropagation();
      video.requestFullscreen?.().catch(err => console.error('Fullscreen error:', err));
    });
    controls.appendChild(fsBtn);
  }

  addMiniPlayerToggle(wrapper, controls, video, o.label, o.id);

  const stopBtn = document.createElement('button');
  stopBtn.className = 'ss-btn ss-btn-danger';
  stopBtn.title = o.stopTitle;
  stopBtn.innerHTML = ICON_STOP;
  stopBtn.addEventListener('click', e => { e.stopPropagation(); o.onStop(); });
  controls.appendChild(stopBtn);
  wrapper.appendChild(controls);

  const sc = document.getElementById('screenContainer');
  sc.appendChild(wrapper);
  sc.classList.add('show');
  sc.style.display = 'flex';

  track.attach(video);
  video.addEventListener('loadedmetadata', () => {
    loading.style.display = 'none';
    video.style.opacity = '1';
    video.play().catch(() => {});
  }, { once: true });
  return wrapper;
}


async function stopScreenShare() {
  miniKeys.delete('local-screen');
  const v = screenTrack, a = screenAudioTrack;
  screenTrack = null;
  screenAudioTrack = null;

  if (room) {
    for (const t of [v, a]) {
      if (t) { try { await room.localParticipant.unpublishTrack(t, true); } catch (e) {} }
    }
  }
  cleanupShareExtras();

  const btn = document.getElementById('screenBtn');
  if (btn) { btn.style.background = ''; btn.classList.remove('sharing'); }
  removeScreenCard('data-screen-id', 'local-screen');
  socket.emit('screenShareStop', { userId: user.id, username: user.username, roomName: currentVoiceRoom });
}

async function toggleScreenShare() {
  if (screenTrack) { await stopScreenShare(); return; }
  if (!room) { showToast('❌ You must join voice first to share screen'); return; }

  const { Track } = LivekitClient;
  const S = LIVEKIT_CONFIG.screenShare;
  let linuxShareState = null;
  let extraStream = null;
  const cleanupExtras = () => {
    if (extraStream) { extraStream.getTracks().forEach(t => t.stop()); extraStream = null; }
    if (linuxShareState) { window.electronAPI.linuxAudioShareStop(linuxShareState).catch(() => {}); linuxShareState = null; }
  };

  window.__r00tedShareCancelled = false;
  window.__r00tedShareAudioChoice = null;
  let tracks;
  try {
    tracks = await room.localParticipant.createScreenTracks({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, restrictOwnAudio: true },
      resolution: { width: S.width, height: S.height, frameRate: S.frameRate },
      contentHint: 'detail' 
    });
  } catch (e) {
    console.error('❌ Desktop capture failed:', e);
    if (!window.__r00tedShareCancelled) showToast('❌ Screen capture failed. Make sure you selected a window/screen.');
    return;
  }

  const shareChoice = window.__r00tedShareAudioChoice || { mode: 'none' };
  window.__r00tedShareAudioChoice = null;

  const videoTrack = tracks.find(t => t.kind === 'video');
  let capturedAudio = tracks.find(t => t.kind === 'audio') || null;
  if (!videoTrack) {
    tracks.forEach(t => { try { t.stop(); } catch (e) {} });
    showToast('❌ Could not capture screen video');
    return;
  }
  try { videoTrack.mediaStreamTrack.contentHint = 'detail'; } catch (e) {}
  if (capturedAudio && (IS_LINUX || shareChoice.mode !== 'default')) {
    try { capturedAudio.stop(); } catch (e) {}
    capturedAudio = null;
  }

 
  if (IS_LINUX && shareChoice.mode !== 'none' && window.electronAPI?.linuxAudioShareStart) {
    try {
      linuxShareState = await window.electronAPI.linuxAudioShareStart();
      await new Promise(r => setTimeout(r, 400));
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mon = devices.find(d => d.kind === 'audioinput' && /R00TED-Share|r00ted_share/i.test(d.label));
      if (mon) {
        extraStream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: mon.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
      } else {
        showToast("Couldn't find the share audio device. Sharing without app audio.");
      }
    } catch (e) {
      console.error('Linux audio setup failed:', e);
      showToast('System audio setup failed. Sharing without audio.');
    }
  }

 
  if (!IS_LINUX && shareChoice.mode === 'device') {
    try {
      extraStream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: shareChoice.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 }
      });
    } catch (e) {
      console.error('Share audio device failed:', e);
      showToast("Couldn't open that audio device. Sharing without audio.");
    }
  }

  try {
    await room.localParticipant.publishTrack(videoTrack, { source: Track.Source.ScreenShare, name: 'screen' });
    if (capturedAudio) {
      await room.localParticipant.publishTrack(capturedAudio, { source: Track.Source.ScreenShareAudio, name: 'screen_audio' });
      screenAudioTrack = capturedAudio;
    } else if (extraStream) {
      const extra = extraStream.getAudioTracks()[0];
      await room.localParticipant.publishTrack(extra, {
        source: Track.Source.ScreenShareAudio, name: 'screen_audio',
        dtx: false, red: false, audioPreset: { maxBitrate: 128_000 }
      });
      screenAudioTrack = extra;
      shareExtra = { stream: extraStream, shareState: linuxShareState };
      extraStream = null;
      linuxShareState = null;
    }
    screenTrack = videoTrack;
  } catch (e) {
    console.error('❌ Failed to publish screen share:', e);
    try { videoTrack.stop(); } catch (_) {}
    try { capturedAudio?.stop(); } catch (_) {}
    cleanupExtras();
    showToast('❌ Screen share failed: ' + e.message);
    return;
  }

 
  videoTrack.mediaStreamTrack.addEventListener('ended', () => {
    if (screenTrack === videoTrack) stopScreenShare();
  });

  buildLocalCard(videoTrack, {
    attr: 'data-screen-id', id: 'local-screen',
    loadingMsg: 'Starting your stream…', chip: "You're sharing your screen",
    label: 'Your screen', stopTitle: 'Stop sharing',
    fit: 'contain', mirror: false, fullscreen: true,
    onStop: toggleScreenShare
  });
  document.getElementById('screenBtn')?.classList.add('sharing');

  socket.emit('screenShareStart', {
    userId: user.id, username: user.username, roomName: currentVoiceRoom,
    avatar: user.avatar, usernameColor: user.usernameColor, level: user.level || 1
  });
}


function removeCameraPreview() {
  removeScreenCard('data-camera-id', 'local-camera');
}

async function toggleCamera() {
  const btn = document.getElementById('cameraBtn');

  if (cameraTrack) {
    try { await room?.localParticipant.setCameraEnabled(false); } catch (e) {}
    cameraTrack = null;
    miniKeys.delete('local-camera');
    btn.classList.remove('active');
    btn.style.background = '#181818';
    removeCameraPreview();
    return;
  }

  try {
    if (!room) { showToast('❌ You must join voice first to use your camera'); return; }
    const C = LIVEKIT_CONFIG.camera;
    const pub = await room.localParticipant.setCameraEnabled(true, {
      resolution: { width: C.width, height: C.height, frameRate: C.frameRate }
    });
    cameraTrack = pub?.videoTrack || pub?.track || null;
    if (!cameraTrack) { showToast('❌ Could not access camera'); return; }

    btn.classList.add('active');
    btn.style.background = '#ed4245';

    buildLocalCard(cameraTrack, {
      attr: 'data-camera-id', id: 'local-camera',
      loadingMsg: 'Starting your camera…', chip: 'Your camera',
      label: 'Your camera', stopTitle: 'Turn off camera',
      fit: 'cover', mirror: true, fullscreen: false,
      onStop: toggleCamera
    });

    cameraTrack.mediaStreamTrack.addEventListener('ended', () => {
      cameraTrack = null;
      btn.classList.remove('active');
      btn.style.background = '#181818';
      removeCameraPreview();
    });
  } catch (e) {
    console.error('Camera error:', e);
    showToast(e.name === 'NotAllowedError' ? '❌ Camera permission denied' : '❌ Could not start camera: ' + e.message);
  }
}


const userJoinAudio = new Audio('/sounds/power-plug.oga');
const userLeaveAudio = new Audio('/sounds/power-unplug.oga');
const localStreamStatus = window.currentStreamStatus || null;

const miniKeys = new Set();

(function injectMiniPlayerStyles() {
  const st = document.createElement('style');
  st.textContent = `
    #r00tedMiniDock{position:fixed;right:16px;bottom:16px;z-index:35000;display:flex;flex-direction:column;gap:10px;align-items:flex-end;touch-action:none;}
    #r00tedMiniDock:empty{display:none;}
    #r00tedMiniDock .ss-card.ss-mini{position:relative!important;width:300px!important;max-width:80vw!important;height:auto!important;min-height:0!important;max-height:none!important;aspect-ratio:16/9;flex:none!important;margin:0!important;overflow:hidden;cursor:grab;border:2px solid var(--mini-border,rgba(255,255,255,.12));border-radius:var(--mini-radius,12px);box-shadow:0 10px 30px rgba(0,0,0,.55);}
    #r00tedMiniDock .ss-card.ss-mini:active{cursor:grabbing;}
    .ss-mini .ss-video{width:100%;height:100%;object-fit:contain;}
    .ss-mini .ss-chip,.ss-mini .ss-volume{display:none!important;}
    .ss-mini .ss-controls>*:not([data-mini-toggle]):not(.ss-btn-danger){display:none!important;}
    .ss-mini .ss-controls{opacity:0;transition:opacity .15s;}
    .ss-mini:hover .ss-controls{opacity:1!important;visibility:visible!important;pointer-events:auto!important;}
    .ss-mini-label{display:none;}
    .ss-mini .ss-mini-label{display:block;position:absolute;left:8px;right:8px;bottom:6px;font-size:11px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;}
    #r00tedCallView .cv-streams .ss-card{position:relative;overflow:hidden;background:#000;}
    #r00tedCallView .cv-streams .ss-card .ss-video{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;object-fit:contain!important;}
  
    `;
  (document.head || document.documentElement).appendChild(st);
})();


const STAGE_CHAT_SELECTOR = '#chatArea';
const STAGE_HEADER_SELECTOR = '.mobile-topbar, #chatHeader, .chat-header, .channel-header, #channelHeader, .chat-topbar, .topbar';
const STAGE_NAV_SELECTOR  = '.text-channel, .dm-item, .channel-item:not(.voice-channel)';

let callViewActive = false;
let bulkToggling = false;
let callViewTimer = null;
let cvOrigParent = null, cvOrigNext = null, cvSig = '';
const cvVH = () => (window.visualViewport && window.visualViewport.height) || innerHeight;
const cvIsNarrow = () => innerWidth <= 768;  
let cvDmWantH = 0;              
const CV_DM_OVERHEAD = 84;       

(function injectCallViewStyles() {
  const st = document.createElement('style');
  st.textContent = `
    #r00tedCallView{display:none;position:fixed;z-index:999;flex-direction:column;gap:12px;padding:12px;background:#000;overflow:auto;box-sizing:border-box;}
    body.ss-stage #r00tedCallView{display:flex;}
    #r00tedCallView .cv-grid{display:none!important;}
    #r00tedCallView .cv-streams{display:flex;flex:1 1 0;min-height:160px;container-type:size;align-items:center;justify-content:center;}
    #r00tedCallView .cv-streams:not(:has(.ss-card, .cv-tile)){display:none;}
    #r00tedCallView .cv-streams #screenContainer{
      width:100%!important;height:100%!important;max-height:none!important;
      display:flex;flex-direction:row!important;flex-wrap:wrap;align-content:center;align-items:center;
      justify-content:center;gap:12px;
    }
    #r00tedCallView .cv-streams #screenContainer > .ss-card,
    #r00tedCallView .cv-streams #screenContainer > .cv-tile{
      flex:0 0 auto!important;
      width:var(--cv-tile-w,calc(50% - 6px))!important;
      height:auto!important;
      aspect-ratio:16/9;
      min-width:0!important;max-width:none!important;
      margin:0!important;
      box-sizing:border-box!important;
      cursor:pointer;
    }


    #r00tedCallView .cv-streams #screenContainer.cv-focus{
      display:grid!important;
      grid-template-rows:minmax(0,1fr);
      grid-auto-rows:auto;
      align-items:center;justify-content:center;gap:10px;
    }
    #r00tedCallView .cv-streams #screenContainer.cv-focus > .ss-card,
    #r00tedCallView .cv-streams #screenContainer.cv-focus > .cv-tile{
      width:var(--cv-thumb-w)!important;
      border-radius:8px;opacity:.8;transition:opacity .12s;
    }
    #r00tedCallView .cv-streams #screenContainer.cv-focus > .ss-card:hover,
    #r00tedCallView .cv-streams #screenContainer.cv-focus > .cv-tile:hover{opacity:1;}
    #r00tedCallView .cv-streams #screenContainer.cv-focus > .cv-focused{
      width:var(--cv-focus-w)!important;
      grid-row:1;grid-column:1/-1;justify-self:center;
      opacity:1;cursor:zoom-out;
    }
   
    #r00tedCallView .cv-focus .ss-card:not(.cv-focused) .ss-chip,
    #r00tedCallView .cv-focus .ss-card:not(.cv-focused) .ss-volume,
    #r00tedCallView .cv-focus .ss-card:not(.cv-focused) .ss-controls{display:none!important;}
    #r00tedCallView .cv-focus .ss-card:not(.cv-focused) .ss-mini-label{
      display:block;position:absolute;left:6px;right:6px;bottom:4px;
      font-size:11px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.9);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;
    }
 
    #r00tedCallView .cv-focus .cv-tile:not(.cv-focused) .cv-name{transform-origin:left bottom;transform:scale(.7);left:4px;bottom:4px;}
    #r00tedCallView .cv-focus .cv-tile.cv-focused .cv-av{max-width:200px;}
    #r00tedCallView .cv-focused::after{
      content:"✕ Back to grid";
      position:absolute;top:10px;left:10px;z-index:5;
      padding:5px 10px;border-radius:6px;
      background:rgba(0,0,0,.7);color:#fff;font-size:12px;
      opacity:0;transition:opacity .15s;pointer-events:none;
    }
    #r00tedCallView .cv-focused:hover::after{opacity:1;}

    @media (max-height:640px), (max-width:700px){
      #r00tedCallView{padding:8px;gap:8px;}
      .cv-tile .cv-name{transform-origin:left bottom;transform:scale(.85);}
    }
    @media (max-width:768px){
      body.dm-call.ss-stage #chatArea{padding-top:0!important;}
      body.dm-call.ss-stage .chat .messages{margin-top:var(--dm-call-h,0px);}
    }
    @media (max-width:700px){
      #r00tedCallView{padding-bottom:calc(8px + env(safe-area-inset-bottom, 0px));-webkit-overflow-scrolling:touch;overscroll-behavior:contain;}
      #r00tedCallView .cv-streams #screenContainer{gap:8px;}
      #r00tedCallView .cv-controls{gap:10px!important;flex-wrap:wrap;}
      #r00tedCallView .cv-ctl{width:48px!important;height:48px!important;}
      .cv-tile .cv-name{max-width:calc(100% - 12px);left:6px;bottom:6px;}
      .cv-tile .cv-name .username-wrapper{font-size:11px;}
      #r00tedCallView .ss-controls{opacity:1!important;visibility:visible!important;pointer-events:auto!important;}
      #r00tedMiniDock .ss-card.ss-mini{width:150px!important;}
      #r00tedDmCallPill{top:calc(8px + env(safe-area-inset-top, 0px));}
    }


    .cv-tile{position:relative;background:rgba(255,255,255,.06);aspect-ratio:16/9;border-radius:12px;display:flex;align-items:center;justify-content:center;overflow:hidden;outline:3px solid transparent;outline-offset:3px;transition:outline-color .1s, box-shadow .1s;}
    .cv-tile.speaking{outline-color:var(--cv-color,#fff);}
    .cv-tile .cv-av{width:25%;max-width:96px;aspect-ratio:1;border-radius:50%;object-fit:cover;}
    .cv-tile .cv-name{position:absolute;left:8px;bottom:8px;display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;background:rgba(0,0,0,.6);max-width:calc(100% - 16px);overflow:hidden;white-space:nowrap;box-sizing:border-box;}
    .cv-tile .cv-name .username-wrapper {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        font-weight: 600;
        font-size: 12px;
    }

    #r00tedMiniDock .ss-card.ss-mini{cursor:pointer;}
  `;
  (document.head || document.documentElement).appendChild(st);
})();

function streamingIds() {
  const ids = new Set();
  document.querySelectorAll('#screenContainer > .ss-card[data-video-id]')
    .forEach(el => ids.add(el.getAttribute('data-video-id')));
  if (document.querySelector('#screenContainer > .ss-card[data-screen-id="local-screen"], #screenContainer > .ss-card[data-camera-id="local-camera"]')) ids.add('local');
  return ids;
}


function updateStageMode() {}

const CV_CONTROLS_HTML = `<div class="cv-controls">
  <button class="cv-ctl" data-act="muteBtn" title="Mute"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></svg></button>
  <button class="cv-ctl" data-act="deafenBtn" title="Deafen"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z"/></svg></button>
  <button class="cv-ctl" data-act="cameraBtn" title="Camera"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M22 8l-6 4 6 4z"/></svg></button>
  <button class="cv-ctl" data-act="screenBtn" title="Share screen"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg></button>
  <button class="cv-ctl" data-act="addPeople" title="Add people to call"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg></button>
  <button class="cv-ctl cv-hangup" data-act="leave" title="Leave call"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" transform="rotate(135 12 12)"/></svg></button>
</div>`;

function syncCallControls() {
  const v = document.getElementById('r00tedCallView');
  if (!v) return;
  v.querySelectorAll('.cv-ctl[data-act]').forEach(b => {
    const src = document.getElementById(b.dataset.act);
    if (!src) return;
    b.classList.toggle('off', src.classList.contains('muted') || src.classList.contains('active') || src.classList.contains('sharing'));
  });
}

function getCallView() {
  let v = document.getElementById('r00tedCallView');
  if (v) return v;
  v = document.createElement('div');
  v.id = 'r00tedCallView';
  v.innerHTML = '<div class="cv-streams"></div><div class="cv-grid"></div>' + CV_CONTROLS_HTML;
  v.querySelector('.cv-controls').addEventListener('click', (e) => {
    const b = e.target.closest('.cv-ctl');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.act === 'leave') { leaveVoice(); return; }
    if (b.dataset.act === 'addPeople') { openInvitePanel(); return; }
    document.getElementById(b.dataset.act)?.click();
    setTimeout(syncCallControls, 50);
  });
  const chat = document.querySelector(STAGE_CHAT_SELECTOR);
  if (chat && chat.parentNode) chat.parentNode.insertBefore(v, chat.nextSibling);
  else document.body.appendChild(v);
  return v;
}

function mountScreenContainer(into) {
  const c = document.getElementById('screenContainer');
  if (!c) return;
  if (into) {
    if (!cvOrigParent) { cvOrigParent = c.parentNode; cvOrigNext = c.nextSibling; }
    getCallView().querySelector('.cv-streams').appendChild(c);
  } else if (cvOrigParent) {
    try {
      cvOrigParent.insertBefore(c, cvOrigNext && cvOrigNext.parentNode === cvOrigParent ? cvOrigNext : null);
    } catch (e) { cvOrigParent.appendChild(c); }
  }
}

let cvFocusKey = null;

function cvKey(el) {
  if (el.classList.contains('cv-tile')) return 'p:' + el.dataset.cvId;
  const v = el.getAttribute('data-video-id');
  if (v) return 's:' + v + ':' + el.getAttribute('data-video-type');
  return 's:' + (el.getAttribute('data-screen-id') || el.getAttribute('data-camera-id'));
}

function callViewItems() {
  const sc = document.getElementById('screenContainer');
  return sc ? [...sc.querySelectorAll(':scope > .ss-card, :scope > .cv-tile')] : [];
}

function layoutCallStreams() {
  const box = document.querySelector('#r00tedCallView .cv-streams');
  const c = document.getElementById('screenContainer');
  if (!box || !c) return;
  const items = callViewItems();
  const n = items.length;
  if (!n) {
    cvFocusKey = null;
    c.classList.remove('cv-focus');
    c.style.gridTemplateColumns = '';
    return;
  }
  const W = box.clientWidth, H = box.clientHeight, gap = 12;
  if (W < 50 || H < 50) {
    c.style.setProperty('--cv-tile-w', n > 1 ? `calc(${100 / Math.min(n, 2)}% - 6px)` : '100%');
    return;
  }

  const focused = cvFocusKey ? items.find(el => cvKey(el) === cvFocusKey) : null;
  if (!focused) cvFocusKey = null;
  if (focused && n > 1) {
    items.forEach(el => el.classList.toggle('cv-focused', el === focused));
    const k = n - 1;
    const thumbW = Math.max(100, Math.floor(Math.min(160, (W - gap * (k - 1)) / k)) - 2);
    const thumbH = thumbW * 9 / 16;
    const cols = Math.max(1, Math.floor((W + gap) / (thumbW + gap)));
    const rows = Math.ceil(k / cols);
    const stripH = rows * thumbH + rows * gap;
    c.classList.add('cv-focus');
    c.style.setProperty('--cv-thumb-w', thumbW + 'px');
    c.style.setProperty('--cv-focus-w', Math.floor(Math.max(100, Math.min(W, (H - stripH) * 16 / 9))) + 'px');
    c.style.gridTemplateColumns = `repeat(${Math.min(k, cols)}, ${thumbW}px)`;
    return;
  }

  if (n <= 1) cvFocusKey = null; 
  items.forEach(el => el.classList.remove('cv-focused'));
  c.classList.remove('cv-focus');
  c.style.gridTemplateColumns = '';

  if (isDmCallRoom(currentVoiceRoom)) {
    const chat = document.querySelector(STAGE_CHAT_SELECTOR);
    const chatH = chat ? chat.getBoundingClientRect().height : cvVH();
    const maxStreamsH = Math.max(160, Math.floor(chatH * 0.7) - CV_DM_OVERHEAD);
    let w = 0, rows = 1;
    for (let cc = Math.min(n, 4); cc >= 1; cc--) {
      const rr = Math.ceil(n / cc);
      const ww = Math.min(
        (W - gap * (cc - 1)) / cc,
        420,
        ((maxStreamsH - gap * (rr - 1)) / rr) * 16 / 9
      );
      if (w === 0 || ww > w * 1.3) { w = ww; rows = rr; }
    }
    c.style.setProperty('--cv-tile-w', Math.max(0, Math.floor(w) - 4) + 'px');
    const want = rows > 1 ? Math.ceil(rows * (w * 9 / 16) + gap * (rows - 1)) : 0;
    if (want !== cvDmWantH) { cvDmWantH = want; positionCallView(); }
    return;
  }
  const MIN_TILE_W = 140;
  const fit = (cols) => {
    const rows = Math.ceil(n / cols);
    return Math.min(
      (W - gap * (cols - 1)) / cols,
      ((H - gap * (rows - 1)) / rows) * 16 / 9
    );
  };
  let best = 0, bestCols = n;
  if (n <= 2) {
    const side = fit(n);
    if (side >= MIN_TILE_W || n === 1) { best = side; bestCols = n; }
    else { best = fit(1); bestCols = 1; }
  } else {
    for (let cols = n; cols >= 1; cols--) {
      const w = fit(cols);
      if (best === 0 || w > best * 1.3) { best = w; bestCols = cols; }
    }
  }

  const maxW = (W - gap * (bestCols - 1)) / bestCols;
  best = Math.min(best, maxW);
  c.style.setProperty('--cv-tile-w', Math.max(0, Math.floor(best) - 4) + 'px');
}

function callViewTick() {
  const sc = document.getElementById('screenContainer');
  if (!sc) return;
  try { positionCallView(); } catch (e) {}
  sc.classList.add('show');
  sc.style.display = 'flex';

  const hidden = streamingIds();
  const people = getCallPeople().filter(p => !hidden.has(String(p.id)));
  const sig = JSON.stringify(people);
  if (sig !== cvSig) {
    cvSig = sig;
    sc.querySelectorAll(':scope > .cv-tile').forEach(t => t.remove());
    sc.append(...people.map(buildCallTile));
  }

  layoutCallStreams();
  syncCallControls();
  sc.querySelectorAll(':scope > .cv-tile').forEach(t =>
    t.classList.toggle('speaking', !!speakingState.get(t.dataset.cvId)));
    sc.querySelectorAll(':scope > .ss-card').forEach(c => {
  const pid = c.getAttribute('data-video-id')
    || (c.hasAttribute('data-screen-id') || c.hasAttribute('data-camera-id') ? 'local' : null);
  if (!pid) return;
  if (!c.style.getPropertyValue('--cv-color')) {
    let glow = '#2bc4ff';
    try {
      const color = pid === 'local'
        ? (user.usernameColor || 'username-cyan')
        : (getCallPeople().find(p => String(p.id) === String(pid))?.color || 'username-cyan');
      glow = getAvatarGlowColor(color);
    } catch (e) {}
    c.style.setProperty('--cv-color', glow);
  }
  c.classList.toggle('speaking', !!speakingState.get(pid));
});
}

function bulkToggle(selector) {
  bulkToggling = true;
  try { document.querySelectorAll(selector).forEach(b => b.click()); }
  finally { bulkToggling = false; }
}

function getCallPeople() {
  const people = [{
    id: 'local', name: user.username || 'You', avatar: user.avatar,
    color: user.usernameColor || 'username-cyan', level: user.level || 1,
    badge: user.badge || null, isAdmin: !!user.isAdmin, isDeveloper: !!user.isDeveloper,
    isPromptEngineer: !!user.isPromptEngineer, prestigeBadge: user.prestigeBadge || null,
    customRoleIds: user.customRoleIds || [], muted: !!isCurrentlyMuted, deaf: !!isDeafened
  }];
  remoteTracks.forEach((a, id) => {
    const p = conference ? conference.getParticipantById(id) : null;
    if (!p) return;
    const st = voiceStates.get(p.getProperty('userId') || id) || {};
    let roles = [];
    try { roles = JSON.parse(p.getProperty('customRoleIds') || '[]'); } catch (e) {}
    people.push({
      id, name: p.getDisplayName() || 'Anonymous',
      avatar: p.getProperty('avatar') || '/avatars/default1.png',
      color: p.getProperty('usernameColor') || 'username-cyan',
      level: parseInt(p.getProperty('level')) || 1,
      badge: p.getProperty('badge') || null,
      isAdmin: p.getProperty('isAdmin') === 'true',
      isDeveloper: p.getProperty('isDeveloper') === 'true',
      isPromptEngineer: p.getProperty('isPromptEngineer') === 'true',
      prestigeBadge: p.getProperty('prestigeBadge') || null,
      customRoleIds: roles, muted: !!st.isMuted, deaf: !!st.isDeafened
    });
  });
  return people;
}

function buildCallTile(p) {
  const t = document.createElement('div');
  t.className = 'cv-tile';
  t.dataset.cvId = p.id;

  let glow = '#2bc4ff';
  try { glow = getAvatarGlowColor(p.color || 'username-cyan'); } catch (e) {}
  t.style.setProperty('--cv-color', glow);

  const av = document.createElement('img');
  av.className = 'cv-av';
  av.src = sanitizeAvatar(p.avatar);
  const label = document.createElement('div');
  label.className = 'cv-name';
  try {
    const row = buildParticipantRow(p.id, p.avatar, p.name, p.color, p.level, p.badge,
      p.isAdmin, p.isDeveloper, p.isPromptEngineer, p.prestigeBadge, p.customRoleIds);
    const nameEl = row.querySelector('.username-wrapper');
    const meta = nameEl ? nameEl.nextElementSibling : null;
    if (nameEl) label.appendChild(nameEl);
    if (meta) label.appendChild(meta);
  } catch (e) {
    label.textContent = p.name;
    label.style.color = '#fff';
  }

  t.append(av, label);
  return t;
}


const STAGE_USERLIST_SELECTOR = '#userList, #usersList, #userlist, #memberList, #membersList, #onlineUsers, #usersSidebar, #membersSidebar, .user-list, .users-list, .userlist, .member-list, .members-list, .members-sidebar, .users-sidebar, .sidebar3, .right-sidebar';

function findUserListLeft(chatRect) {
  const tall = (b) => b.width > 80 && b.width < 400 && b.height > cvVH() * 0.5 && b.left > chatRect.left + chatRect.width * 0.4;
  let best = Infinity;
  try {
    document.querySelectorAll(STAGE_USERLIST_SELECTOR).forEach(el => {
      if (el.closest('#r00tedCallView')) return;
      const b = el.getBoundingClientRect();
      if (el.offsetParent !== null && tall(b)) best = Math.min(best, b.left);
    });
  } catch (e) {}
  if (best === Infinity) {
    document.querySelectorAll('[id],[class]').forEach(el => {
      if (el.closest('#r00tedCallView')) return;
      const tag = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
      if (!/user|member|online|roster/i.test(tag)) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const b = el.getBoundingClientRect();
      if (tall(b)) best = Math.min(best, b.left);
    });
  }
  return best;
}

function positionCallView() {
  const v = getCallView();
  const chat = document.querySelector(STAGE_CHAT_SELECTOR);
  let r = chat ? chat.getBoundingClientRect() : null;
  if (!r || r.width < 50 || r.height < 50) {
    const side = document.querySelector('.sidebar2-content') || document.querySelector('.voice-channel');
    let left = 0;
    let el = side;
    while (el && el !== document.body) {
      const b = el.getBoundingClientRect();
      if (b.height > cvVH() * 0.6 && b.width < innerWidth * 0.6) left = Math.max(left, b.right);
      el = el.parentElement;
    }
    left = left || 300;
    r = { left, top: 0, width: innerWidth - left, height: cvVH() };
  }
  let left = Math.max(0, r.left);
  if (cvIsNarrow()) {
    const sb = document.querySelector('.sidebar');
    const sr = sb ? sb.getBoundingClientRect() : null;
    left = sr && sr.width > 0 && sr.right < innerWidth * 0.5 ? Math.round(sr.right) : 0;
    r = { left, top: r.top, width: innerWidth - left, height: r.height };
  }
  let top = Math.max(0, r.top);
  if (cvIsNarrow()) {
    const hd = document.querySelector(STAGE_HEADER_SELECTOR);
    if (hd && !hd.closest('#r00tedCallView')) {
      const hb = hd.getBoundingClientRect();
      if (hb.height > 0 && hb.bottom > top && hb.top < top + 120) top = Math.min(Math.round(hb.bottom), cvVH() - 160);
    }
  }
  v.style.left = left + 'px';
  v.style.top = top + 'px';
  let rightEdge = Math.min(r.left + r.width, innerWidth);
  if (!cvIsNarrow()) {
    const ulLeft = findUserListLeft(r);
    if (ulLeft < rightEdge) rightEdge = ulLeft;
  }
  v.style.width = Math.max(0, rightEdge - left) + 'px';
  let h = Math.max(0, Math.min(r.height, cvVH() - top));
  if (isDmCallRoom(currentVoiceRoom)) {
    h = cvDmWantH
      ? Math.round(Math.min(h * 0.7, Math.max(240, cvDmWantH + CV_DM_OVERHEAD)))
      : Math.round(Math.max(240, Math.min(420, h * 0.42, h - 160)));
    document.documentElement.style.setProperty('--dm-call-h', h + 'px');
  } else {
    document.documentElement.style.removeProperty('--dm-call-h');
  }
  v.style.height = h + 'px';
  if (document.body.classList.contains('ss-stage')) {
    const ar = v.getBoundingClientRect();
    if (ar.width > 0) {
      const dx = left - ar.left, dy = top - ar.top;
      if (Math.abs(dx) > 1) v.style.left = (parseFloat(v.style.left) + dx) + 'px';
      if (Math.abs(dy) > 1) v.style.top = (parseFloat(v.style.top) + dy) + 'px';
    }
  }
}

function isDmCallRoom(slug) { return typeof slug === 'string' && slug.startsWith('dm-'); }

(function injectDmCallPillStyles() {
  const st = document.createElement('style');
  st.textContent = `
    #r00tedDmCallPill{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:998;display:none;align-items:center;gap:8px;padding:8px 16px;border-radius:999px;background:#1e1f22;color:#fff;border:2px solid rgba(255,255,255,.12);font-weight:600;font-size:13px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.45);user-select:none;transition:background .12s;}
    #r00tedDmCallPill:hover{background:#2b2d31;}
    #r00tedDmCallPill svg{flex:none;}
    body.dm-call #voiceParticipants{display:none!important;}
    #r00tedCallView .cv-controls{display:none;flex:none;justify-content:center;align-items:center;gap:12px;padding-top:2px;}
    body.dm-call #r00tedCallView .cv-controls{display:flex;}
    body.dm-call.ss-stage #r00tedCallView{border-bottom:2px solid rgba(255,255,255,.08);padding:12px 12px 10px;gap:10px;}
    body.dm-call.ss-stage #chatArea{box-sizing:border-box;padding-top:var(--dm-call-h,0px);}
    body.dm-call #r00tedCallView .cv-tile .cv-av{max-width:84px;}
    .cv-ctl{width:44px;height:44px;border-radius:50%;border:none;background:#2b2d31;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .12s;}
    .cv-ctl:hover{background:#3a3c42;}
    .cv-ctl.off{background:#fff;color:#111;}
    .cv-ctl.cv-hangup{background:#ed4245;}
    .cv-ctl.cv-hangup:hover{background:#c93639;}
  `;
  (document.head || document.documentElement).appendChild(st);
})();

function updateDmCallPill() {
  document.body.classList.toggle('dm-call', isDmCallRoom(currentVoiceRoom));
  let pill = document.getElementById('r00tedDmCallPill');
  const show = isDmCallRoom(currentVoiceRoom) && !callViewActive;
  if (!show) { if (pill) pill.style.display = 'none'; return; }
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'r00tedDmCallPill';
    pill.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg><span>Return to call</span>';
    pill.addEventListener('click', (e) => { e.stopPropagation(); setCallView(true); });
    document.body.appendChild(pill);
  }
  pill.style.display = 'flex';
}

function setCallView(on) {
  if (on && !currentVoiceRoom) return;
  document.body.classList.toggle('dm-call', isDmCallRoom(currentVoiceRoom));
  if (on) positionCallView();
  callViewActive = on;
  document.body.classList.toggle('ss-stage', on);
  if (on) {
    mountScreenContainer(true);
    bulkToggle('#r00tedMiniDock [data-mini-toggle]');
    cvSig = '';
    callViewTick();
    clearInterval(callViewTimer);
    callViewTimer = setInterval(callViewTick, 250);
  }  else {
    clearInterval(callViewTimer);
    callViewTimer = null;
    document.documentElement.style.removeProperty('--dm-call-h');
    cvFocusKey = null;
    cvDmWantH = 0;
    cvSig = '';
    const sc = document.getElementById('screenContainer');
    if (sc) {
      sc.querySelectorAll(':scope > .cv-tile').forEach(t => t.remove());
      sc.classList.remove('cv-focus');
      sc.style.gridTemplateColumns = '';
      sc.querySelectorAll(':scope > .cv-focused').forEach(el => el.classList.remove('cv-focused'));
    }
    bulkToggle('#screenContainer .ss-card:not(.ss-mini) [data-mini-toggle]');
    mountScreenContainer(false);
    syncScreenContainer();
  }
  updateDmCallPill();
}
window.addEventListener('resize', () => { if (callViewActive) positionCallView(); });
window.addEventListener('orientationchange', () => { setTimeout(() => { if (callViewActive) positionCallView(); }, 250); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { if (callViewActive) positionCallView(); });

document.addEventListener('click', e => {
  if (bulkToggling) return;
  const t = e.target;
  const dock = t.closest('#r00tedMiniDock');
  if (dock) {
    if (dock.__justDragged) return;
    if (t.closest('[data-mini-toggle]') || !t.closest('button, input')) {
      e.stopImmediatePropagation();
      e.preventDefault();
      setCallView(true);
    }
    return;
  }


  const item = t.closest('#r00tedCallView #screenContainer > .ss-card, #r00tedCallView #screenContainer > .cv-tile');
  if (item && !t.closest('button, input')) {
    const key = cvKey(item);
    if (cvFocusKey === key) cvFocusKey = null;                
    else if (callViewItems().length > 1) cvFocusKey = key;   
    callViewTick();
    return;
  }


  if (t.closest(STAGE_NAV_SELECTOR)) { setCallView(false); return; }
  const vcItem = t.closest('.voice-channel');
  if (vcItem && currentVoiceRoom && vcItem.dataset.room === currentVoiceRoom && !t.closest('button, input')) {
    e.stopImmediatePropagation();
    e.preventDefault();
    setCallView(true);
  }
}, true);



document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && callViewActive && cvFocusKey && !document.fullscreenElement) {
    cvFocusKey = null;
    callViewTick();
  }
});

document.addEventListener('DOMContentLoaded', () => {
  const c = document.getElementById('screenContainer');
  if (c) new MutationObserver(() => { syncScreenContainer(); updateStageMode(); }).observe(c, { childList: true });
});

const MINI_ICON_MINIMIZE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>`;
const MINI_ICON_EXPAND = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`;

function getMiniDock() {
  let dock = document.getElementById('r00tedMiniDock');
  if (dock) return dock;

  dock = document.createElement('div');
  dock.id = 'r00tedMiniDock';
  try {
    const T = getSharePickerTheme();
    dock.style.setProperty('--mini-border', T.border);
    dock.style.setProperty('--mini-radius', T.radius);
  } catch (e) {}
  document.body.appendChild(dock);

  const clampToViewport = () => {
    if (!dock.style.left) return;
    const x = Math.min(Math.max(0, parseFloat(dock.style.left)), Math.max(0, innerWidth - dock.offsetWidth));
    const y = Math.min(Math.max(0, parseFloat(dock.style.top)), Math.max(0, innerHeight - dock.offsetHeight));
    dock.style.left = x + 'px';
    dock.style.top = y + 'px';
  };
  try {
    const saved = JSON.parse(localStorage.getItem('miniDockPos') || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      dock.style.left = saved.x + 'px';
      dock.style.top = saved.y + 'px';
      dock.style.right = 'auto';
      dock.style.bottom = 'auto';
    }
  } catch (e) {}

  let drag = null;
  dock.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, input')) return;
    const r = dock.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moved: false };
    try { dock.setPointerCapture(e.pointerId); } catch (err) {}
  });
  dock.addEventListener('pointermove', e => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) drag.moved = true;
    if (!drag.moved) return;
    const x = Math.min(Math.max(0, e.clientX - drag.dx), Math.max(0, innerWidth - dock.offsetWidth));
    const y = Math.min(Math.max(0, e.clientY - drag.dy), Math.max(0, innerHeight - dock.offsetHeight));
    dock.style.left = x + 'px';
    dock.style.top = y + 'px';
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
  });
  const endDrag = e => {
    if (!drag) return;
    dock.__justDragged = drag.moved;
    setTimeout(() => { dock.__justDragged = false; }, 0);
    drag = null;
    try { dock.releasePointerCapture(e.pointerId); } catch (err) {}
    try { localStorage.setItem('miniDockPos', JSON.stringify({ x: parseFloat(dock.style.left), y: parseFloat(dock.style.top) })); } catch (err) {}
  };
  dock.addEventListener('pointerup', endDrag);
  dock.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', clampToViewport);
  return dock;
}


function syncScreenContainer() {
  const c = document.getElementById('screenContainer');
  if (!c) return;
  if (c.querySelector('.ss-card') || callViewActive) {
    c.classList.add('show');
    c.style.display = 'flex';
  } else {
    c.classList.remove('show');
    c.style.display = 'none';
  }
  updateStageMode();
}

function setCardMinimized(wrapper, video, toggleBtn, minimized) {
  installRemoveHook();
  const container = document.getElementById('screenContainer');
  wrapper.classList.toggle('ss-mini', minimized);
  if (minimized) {
    getMiniDock().appendChild(wrapper);
  } else if (container) {
    container.appendChild(wrapper);
  }

  try { video.play().catch(() => {}); } catch (e) {}
  toggleBtn.innerHTML = minimized ? MINI_ICON_EXPAND : MINI_ICON_MINIMIZE;
  toggleBtn.title = minimized ? 'Expand' : 'Minimize';
  syncScreenContainer();
  updateStageMode();
}

function addMiniPlayerToggle(wrapper, controls, video, label, key) {
  const btn = document.createElement('button');
  btn.className = 'ss-btn';
  btn.setAttribute('data-mini-toggle', '1');
  btn.title = 'Minimize';
  btn.innerHTML = MINI_ICON_MINIMIZE;

  const labelEl = document.createElement('div');
  labelEl.className = 'ss-mini-label';
  labelEl.textContent = label;
  wrapper.appendChild(labelEl);

  const toggle = () => {
    const goMini = !wrapper.classList.contains('ss-mini');
    if (goMini) miniKeys.add(key); else miniKeys.delete(key);
    setCardMinimized(wrapper, video, btn, goMini);
  };
  btn.addEventListener('click', e => { e.stopPropagation(); toggle(); });
  wrapper.addEventListener('dblclick', e => {
    if (wrapper.classList.contains('ss-mini') && !e.target.closest('button, input')) toggle();
  });
  controls.appendChild(btn);
    const isLocal = key === 'local-screen' || key === 'local-camera';
  if (isLocal || !callViewActive) miniKeys.add(key); else miniKeys.delete(key);
  if (miniKeys.has(key)) {
    setTimeout(() => { if (wrapper.isConnected) setCardMinimized(wrapper, video, btn, true); }, 0);
  }
}


let removeHookInstalled = false;
function installRemoveHook() {
  if (removeHookInstalled || typeof removeScreenCard !== 'function') return;
  removeHookInstalled = true;
  const orig = removeScreenCard;
  window.removeScreenCard = function (attr, id) {
    const el = document.querySelector(`[${attr}="${id}"]`);
    if (el && el.classList.contains('ss-mini')) {
      el.remove();
      syncScreenContainer();
      return;
    }
    return orig.apply(this, arguments);
  };
}


let screenTrack = null;
let screenAudioTrack = null;
let currentActiveAudioTrack = null;
const IS_LINUX = /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);

const IS_WINDOWS = /Windows/i.test(navigator.userAgent);
const SHARE_PICKER_THEME_OVERRIDE = {};

function getSharePickerTheme() {
  const clear = c => !c || c === 'transparent' || /rgba\([^)]*,\s*0(\.0+)?\)\s*$/.test(c);
  const sample = (tag, cls) => {
    const el = document.createElement(tag);
    el.className = cls;
    el.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;';
    document.body.appendChild(el);
    const cs = getComputedStyle(el);
    const r = { bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor, radius: cs.borderTopLeftRadius };
    el.remove();
    return r;
  };
  const body = getComputedStyle(document.body);
  const card = sample('div', 'ss-card');
  const danger = sample('button', 'ss-btn ss-btn-danger');
  const dot = sample('span', 'ss-dot');
  const first = (...c) => c.find(x => !clear(x));
  return {
    bg: first(card.bg, body.backgroundColor) || '#0d0d0d',
    text: first(body.color) || '#fff',
    border: first(card.border) || 'rgba(255,255,255,.1)',
    radius: card.radius && card.radius !== '0px' ? card.radius : '12px',
    accent: first(danger.bg, dot.bg, danger.color) || '#ed4245',
    font: body.fontFamily,
    ...SHARE_PICKER_THEME_OVERRIDE
  };
}

async function pickShareSource(sources) {
  window.__r00tedShareCancelled = false;
  window.__r00tedShareAudioChoice = null;

  let devices = [];
  if (IS_WINDOWS) {
    try {
      devices = (await navigator.mediaDevices.enumerateDevices()).filter(d =>
        d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
    } catch (e) { console.warn("Could not list audio devices:", e); }
  }

  const T = getSharePickerTheme();
  const soft = 'rgba(255,255,255,.06)';
  let selectedId = null;

  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:40000;display:flex;align-items:center;justify-content:center;';

    const box = document.createElement('div');
    box.style.cssText = `background:#000000d1;color:${T.text};font-family:${T.font};border:2px solid #232529; border-radius:${T.radius};padding:18px;width:640px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;gap:12px;box-shadow:0 20px 60px rgba(0,0,0,.6);`;

    const title = document.createElement('div');
    title.textContent = 'Share your screen';
    title.style.cssText = 'font-weight:600;font-size:16px;';
    box.appendChild(title);

    const scroller = document.createElement('div');
    scroller.style.cssText = 'overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:2px;';
    box.appendChild(scroller);

    let shareBtn;
    const tiles = new Map();

    const select = id => {
      selectedId = id;
      tiles.forEach((el, k) => { el.style.borderColor = k === id ? T.accent : 'transparent'; });
      shareBtn.disabled = false;
      shareBtn.style.opacity = '1';
    };

    const section = (label, items) => {
      if (!items.length) return;
      const h = document.createElement('div');
      h.textContent = label;
      h.style.cssText = 'font-size:12px;opacity:.6;text-transform:uppercase;letter-spacing:.06em;';
      scroller.appendChild(h);
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;';
      items.forEach(src => {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.style.cssText = `background:${soft};color:inherit;font:inherit;border:2px solid transparent;border-radius:10px;padding:6px;cursor:pointer;display:flex;flex-direction:column;gap:6px;text-align:left;`;
        const img = document.createElement('div');
        img.style.cssText = `aspect-ratio:16/9;border-radius:6px;background:#000 ${src.thumb ? `url(${src.thumb})` : ''} center/contain no-repeat;`;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
        if (src.icon) {
          const ic = document.createElement('img');
          ic.src = src.icon;
          ic.style.cssText = 'width:16px;height:16px;flex:none;';
          row.appendChild(ic);
        }
        const name = document.createElement('span');
        name.textContent = src.name || 'Screen';
        name.style.cssText = 'font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        row.appendChild(name);
        tile.appendChild(img);
        tile.appendChild(row);
        tile.onclick = () => select(src.id);
        tile.ondblclick = () => { select(src.id); finish(true); };
        tiles.set(src.id, tile);
        grid.appendChild(tile);
      });
      scroller.appendChild(grid);
    };

    section('Screens', sources.filter(x => x.isScreen));
    section('Windows', sources.filter(x => !x.isScreen));
    const audioRow = document.createElement('div');
    audioRow.style.cssText = 'display:flex;align-items:center;gap:10px;';
    const audioLabel = document.createElement('span');
    audioLabel.textContent = 'Audio';
    audioLabel.style.cssText = 'font-size:13px;opacity:.8;flex:none;';
    const audioSel = document.createElement('select');
    audioSel.style.cssText = `flex:1;min-width:0;background:${soft};color:inherit;font:inherit;font-size:13px; border:2px solid #232529 ;border-radius:8px;padding:8px 10px;outline:none;`;
    const addOpt = (value, text) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      o.style.cssText = `background:${T.bg};color:${T.text};`;
      audioSel.appendChild(o);
    };
    addOpt('default', IS_WINDOWS ? 'With audio (default output device)' : 'With audio');
    devices.forEach(d => addOpt('device:' + d.deviceId, `With audio: ${d.label || 'Unnamed input'}`));
    addOpt('none', 'Without audio');
    try {
      const saved = localStorage.getItem('shareAudioChoice');
      if (saved && [...audioSel.options].some(o => o.value === saved)) audioSel.value = saved;
    } catch (e) {}
    audioRow.appendChild(audioLabel);
    audioRow.appendChild(audioSel);
    box.appendChild(audioRow);

    if (IS_WINDOWS) {
      const hint = document.createElement('div');
      hint.textContent = 'Using Voicemeeter? Pick its virtual output (e.g. "Voicemeeter Out B1") to share that bus instead of the default device.';
      hint.style.cssText = 'font-size:12px;opacity:.55;margin-top:-6px;';
      box.appendChild(hint);
    }

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
    const mkBtn = (text, css) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.style.cssText = `font:inherit;font-size:14px;border-radius:8px;padding:8px 18px;cursor:pointer;border:2px solid #232529; ${css}`;
      return b;
    };
    const cancelBtn = mkBtn('Cancel', `background:transparent;color:${T.text};`);
    shareBtn = mkBtn('Share', `background:${T.accent};border-color:${T.accent};color:#fff;font-weight:600;opacity:.45;`);
    shareBtn.disabled = sources.length > 0;
    if (!sources.length) shareBtn.style.opacity = '1';
    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(shareBtn);
    box.appendChild(btnRow);

    const close = result => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const finish = ok => {
         if (!ok || (!selectedId && sources.length)) {
        window.__r00tedShareCancelled = true;
        return close(null);
      }
      const v = audioSel.value;
      try { localStorage.setItem('shareAudioChoice', v); } catch (e) {}
      let audio = { mode: 'default' };
      if (v === 'none') audio = { mode: 'none' };
      else if (v.startsWith('device:')) {
        const deviceId = v.slice(7);
        audio = { mode: 'device', deviceId, label: devices.find(d => d.deviceId === deviceId)?.label };
      }
      window.__r00tedShareAudioChoice = audio;
      close({ sourceId: selectedId, audio });
    };
    const onKey = e => {
      if (e.key === 'Escape') finish(false);
         else if (e.key === 'Enter' && (selectedId || !sources.length)) finish(true);
    };

    cancelBtn.onclick = () => finish(false);
    shareBtn.onclick = () => finish(true);
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) finish(false); });
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const firstScreen = sources.find(x => x.isScreen) || sources[0];
    if (firstScreen) select(firstScreen.id);
  });
}
window.__r00tedPickShare = pickShareSource;

let isDeafened = false;
function toggleDeafen() {
  isDeafened = !isDeafened;
  remoteTracks.forEach((audio, id) => {
  const g = audioGainNodes.get(id);
  if (g) g.gain.value = isDeafened ? 0 : (currentVolumeSliders.get(id) ?? 1);
  else audio.muted = isDeafened;
});
  document.getElementById('deafenBtn').classList.toggle('muted', isDeafened);
  voiceStates.set(user.id, { isMuted: isCurrentlyMuted, isDeafened: isDeafened, muteReason: myMuteReason });
  socket.emit("voiceStateChange", {
    userId: user.id,
    isMuted: isCurrentlyMuted,
    isDeafened: isDeafened,
    reason: myMuteReason
  });

  updateVoiceUI();
  updateVcStatusText();
}
let liveStreams = []; 

document.addEventListener('DOMContentLoaded', function() {
    if (typeof user !== 'undefined' && user.avatar) {
    initVoicePanelIdentity();
    updateVcPresence();
  }
  const liveStreamsBtn = document.getElementById('liveStreamsBtn');
  const liveStreamsModal = document.getElementById('liveStreamsModal');
  liveStreamsModal.addEventListener('dragstart', (e) => {
  e.preventDefault();
  e.stopPropagation();
});
liveStreamsModal.addEventListener('dragover', (e) => {
  e.stopPropagation(); 
});
liveStreamsModal.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
});
liveStreamsBtn.addEventListener('click', function() {
  const modal = document.getElementById('liveStreamsModal');
  modal.style.display = 'flex';
  modal.style.zIndex = '30000';
  displayStreams(cachedLiveStreams);
});
  
liveStreamsModal.querySelector('.settings-close').addEventListener('click', function() {
  liveStreamsModal.style.display = 'none';
  clearInterval(liveModalInterval);
});
  
  liveStreamsModal.addEventListener('click', function(e) {
    if (e.target === liveStreamsModal) {
      liveStreamsModal.style.display = 'none';
    }
  });
});

function updateVoiceUI() {
  voiceStates.set(user.id, { 
    isMuted: isCurrentlyMuted, 
    isDeafened: isDeafened,
    muteReason: myMuteReason
  });

  const container = document.getElementById('voiceParticipants');
  if (!container) return;

  function rowSig(id, avatar, username, colorClass, level, badge, isAdmin, isDeveloper, isPromptEngineer, prestigeBadge, customRoleIds, isMuted, isDeafened, streamStatus, muteReason) {
    return [id, avatar, username, colorClass, level, badge, isAdmin, isDeveloper, isPromptEngineer, prestigeBadge, (customRoleIds||[]).join(","), isMuted, isDeafened, streamStatus || "", muteReason || ""].join("|");
  }

  const existingRows = new Map();
  container.querySelectorAll('[data-vp-row-id]').forEach(el => existingRows.set(el.dataset.vpRowId, el));

  const fragment = document.createDocumentFragment();
  const usedIds = new Set();
  {
    const id = "local";
    const localStreamStatus = window.currentStreamStatus || null;
    const sig = rowSig(id, user.avatar, user.username, user.usernameColor || "username-cyan", user.level || 1, user.badge || null, user.isAdmin || false, user.isDeveloper || false, user.isPromptEngineer || false, user.prestigeBadge || null, user.customRoleIds || [], isCurrentlyMuted, isDeafened, localStreamStatus, myMuteReason);
    const existing = existingRows.get(id);
    usedIds.add(id);
    if (existing && existing.dataset.vpRowSig === sig) {
      fragment.appendChild(existing);
    } else {
      const row = buildParticipantRow("local", user.avatar, user.username, user.usernameColor || "username-cyan", user.level || 1, user.badge || null, user.isAdmin || false, user.isDeveloper || false, user.isPromptEngineer || false, user.prestigeBadge || null, user.customRoleIds || [], localStreamStatus);
      row.dataset.vpRowId = id;
      row.dataset.vpRowSig = sig;
      row.addEventListener('contextmenu', (e) => {
        const usernameEl = row.querySelector('.username-wrapper');
        showVolumeContextMenu(e, "local", usernameEl ? usernameEl.textContent.trim() : 'You');
      });
      fragment.appendChild(row);
    }
  }

  remoteTracks.forEach((audio, id) => {
    const participant = conference ? conference.getParticipantById(id) : null;
    if (!participant) return;

    const remoteCustomRoleIds = (() => {
      try { return JSON.parse(participant.getProperty("customRoleIds") || "[]"); }
      catch { return []; }
    })();

    const avatar = participant.getProperty("avatar") || "/avatars/default1.png";
    const username = participant.getDisplayName() || "Anonymous";
    const colorClass = participant.getProperty("usernameColor") || "username-cyan";
    const level = parseInt(participant.getProperty("level")) || 1;
    const badge = participant.getProperty("badge") || null;
    const isAdmin = participant.getProperty("isAdmin") === "true";
    const isDeveloper = participant.getProperty("isDeveloper") === "true";
    const isPromptEngineer = participant.getProperty("isPromptEngineer") === "true";
    const prestigeBadge = participant.getProperty("prestigeBadge") || null;
    const streamStatus = participant.getProperty("streamStatus") || null;
    const stateKey = participant.getProperty("userId") || id;
    const state = voiceStates.get(stateKey) || { isMuted: false, isDeafened: false };

    const sig = rowSig(id, avatar, username, colorClass, level, badge, isAdmin, isDeveloper, isPromptEngineer, prestigeBadge, remoteCustomRoleIds, state.isMuted, state.isDeafened, streamStatus, state.muteReason);
    const existing = existingRows.get(id);
    usedIds.add(id);

    if (existing && existing.dataset.vpRowSig === sig) {
      fragment.appendChild(existing);
    } else {
      const remoteRow = buildParticipantRow(id, avatar, username, colorClass, level, badge, isAdmin, isDeveloper, isPromptEngineer, prestigeBadge, remoteCustomRoleIds, streamStatus);
      remoteRow.dataset.vpRowId = id;
      remoteRow.dataset.vpRowSig = sig;
      remoteRow.addEventListener('contextmenu', (e) => {
        const usernameEl = remoteRow.querySelector('.username-wrapper');
        showVolumeContextMenu(e, id, usernameEl ? usernameEl.textContent.trim() : 'User');
      });
      fragment.appendChild(remoteRow);
    }
  });

  container.innerHTML = "";
  container.appendChild(fragment);

  if (currentVoiceRoom) {
    const countEl = document.getElementById(`vcCount-${currentVoiceRoom}`);
    if (countEl) {
      countEl.textContent = remoteTracks.size + 1;
    }
  }

  document.querySelectorAll('.voice-participant').forEach(el => {
    const id = el.getAttribute('data-id');
    const isSpeaking = !!speakingState.get(id);
    el.classList.toggle("speaking", isSpeaking);
    applySpeakingStyle(el, isSpeaking);
  });
  pushOverlayVoiceUpdate();
  updateVoiceChannelParticipantLists();
  try { initVoicePanelIdentity(); } catch (e) { console.warn("initVoicePanelIdentity failed:", e); }
}

function getAvatarGlowColor(colorClass) {
  const gradEntry = colors.find(c => c.cls === colorClass);
  if (gradEntry) {
    const match = gradEntry.grad.match(/#([0-9a-fA-F]{3,8})/);
    if (match) return '#' + match[1];
  }
  return colorClassToHex[colorClass] || '#00f2ff';
}


function buildParticipantRow(id, avatar, name, colorClass, level, badge, isAdmin, isDeveloper = false, isPromptEngineer = false,prestigeBadge = null, customRoleIds = []) {
  const div = document.createElement('div');
  div.className = 'voice-participant';
  div.setAttribute('data-username-color', colorClass || 'username-cyan');
  div.setAttribute("data-id", id);
  const realUserId = (id === "local") ? user.id : id;
  const stateKey = (id === "local") ? user.id : (conference?.getParticipantById(id)?.getProperty("userId") || id);
  const state = voiceStates.get(stateKey) || { isMuted: false, isDeafened: false };

  const img = document.createElement('img');
  img.src = sanitizeAvatar(avatar);
  img.style.cssText = "width:42px;height:42px;border-radius:50%;flex-shrink:0;";
  if (speakingState.get(id)) {
    const glowColor = getAvatarGlowColor(colorClass || 'username-cyan');
    img.style.setProperty('outline', `3px solid ${glowColor}`, 'important');
    img.style.setProperty('outline-offset', '2px', 'important');
  }
  

  const textSpan = document.createElement('span');
  textSpan.className = `username-wrapper ${colorClass || 'username-cyan'}`;
  textSpan.setAttribute('data-text', name || "Anonymous");
  textSpan.textContent = name || "Anonymous";
  const badgeColor = colorClassToHex[colorClass] || '#00f2ff';
  const rgbColor = hexToRgb(badgeColor);
  const metaSpan = document.createElement('span');
  metaSpan.style.cssText = "margin-left:4px; vertical-align:middle; white-space:nowrap; display:flex; align-items:center; gap:4px;";
  const displayLevel = level || 1;
  const lvlColor = getLevelColor(displayLevel);
  const lvlRgb = getLevelRgb(displayLevel);
  const levelBadge = document.createElement('span');
  levelBadge.style.cssText = `font-size:10px; color:${lvlColor}; -webkit-text-fill-color:${lvlColor}; background:rgba(${lvlRgb.r},${lvlRgb.g},${lvlRgb.b},0.2); -webkit-background-clip:initial; background-clip:initial; font-weight:700; padding:2px 6px; border-radius:3px; border:1px solid ${lvlColor}; margin-left:4px; display:inline-block; position:relative;`;
  levelBadge.textContent = displayLevel;
  metaSpan.appendChild(levelBadge);
  if (state.isMuted) {
    const muteIcon = document.createElement('img');
    muteIcon.src = '/svgs/mic-on.svg';
    muteIcon.title = state.muteReason ? `Muted: ${state.muteReason}` : 'Muted';
    muteIcon.style.cssText = 'width:14px;height:14px;opacity:0.9;filter:brightness(0)saturate(100%)invert(13%)sepia(99%)saturate(3465%)hue-rotate(0deg)brightness(104%);';
    metaSpan.appendChild(muteIcon);
  }

  if (state.isDeafened) {
    const deafIcon = document.createElement('img');
    deafIcon.src = '/svgs/def.svg';
    deafIcon.title = 'Deafened';
    deafIcon.style.cssText = 'width:14px;height:14px;opacity:0.9;filter:brightness(0)saturate(100%)invert(13%)sepia(99%)saturate(3465%)hue-rotate(0deg)brightness(104%);';
    metaSpan.appendChild(deafIcon);
  }

  if (badge) {
    const badgeImg = document.createElement('img');
    badgeImg.src = sanitizeAvatar(badge);
    badgeImg.className = 'user-badge';
    badgeImg.style.cssText = "width:23px;height:23px;vertical-align:middle;margin-left:3px;";
    metaSpan.appendChild(badgeImg);
  }

  if (prestigeBadge) {
  const pBadge = document.createElement('img');
  pBadge.src = sanitizeAvatar(prestigeBadge);
  pBadge.className = 'user-badge';
  pBadge.title = "Prestige Badge";
  metaSpan.appendChild(pBadge);
}
if (isAdmin) {
  metaSpan.appendChild(createCrownBadge(23));
}
if (isDeveloper) {
  metaSpan.appendChild(createDeveloperBadge(23));
}
if (isPromptEngineer) {
  metaSpan.appendChild(createPromptEngineerBadge(23));
}

if (customRoleIds && customRoleIds.length) {
  metaSpan.appendChild(createRoleTags(customRoleIds, true));
}

  div.appendChild(img);
  div.appendChild(textSpan);
  div.appendChild(metaSpan);
  return div;
}





const audioContexts = new Map();

function getOrCreateGainNode(participantId, audioElement) {
  if (audioContexts.has(participantId)) {
    return audioContexts.get(participantId);
  }
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const source = ctx.createMediaElementSource(audioElement);
  const gainNode = ctx.createGain();
  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  audioContexts.set(participantId, { context: ctx, gainNode, source });
  return { context: ctx, gainNode, source };
}

const audioGainNodes = new Map();
let sharedAudioContext = null;

function getAudioContext() {
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (sharedAudioContext.state === 'suspended') {
    sharedAudioContext.resume();
  }
  return sharedAudioContext;
}

function applyVolumeToUser(participantId, volume) {
  if (participantId === "local") return;
  const audio = remoteTracks.get(participantId);
  if (!audio) return;

  const clampedVolume = Math.max(0, Math.min(2, volume));
  currentVolumeSliders.set(participantId, clampedVolume);
  localStorage.setItem(`vol_${participantId}`, clampedVolume.toString());

  if (clampedVolume <= 1 && !audioGainNodes.has(participantId)) {
    audio.volume = clampedVolume;
    return;
  }

 
  audio.volume = 1;

if (!audioGainNodes.has(participantId)) {
  try {
    const ctx = getAudioContext();
    const stream = audio.srcObject;
    if (!stream) return;
    const source = ctx.createMediaStreamSource(stream);
    const gainNode = ctx.createGain();
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    audio.muted = true;
    audioSources.set(participantId, source);
    audioGainNodes.set(participantId, gainNode);
  } catch (e) {
    console.warn("GainNode setup failed:", e);
    return;
  }
}
audioGainNodes.get(participantId).gain.value = isDeafened ? 0 : clampedVolume;
}

let myMuteReason = "";

function cleanMuteReasonText(v) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u001f\u007f\u200B-\u200F\u2060\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function muteWithReason(reason) {
  const r = cleanMuteReasonText(reason);
  if (!isCurrentlyMuted) { toggleMute(r); return; }   
  myMuteReason = r;                                    
  voiceStates.set(user.id, { isMuted: true, isDeafened: isDeafened, muteReason: r });
  socket.emit("voiceStateChange", { userId: user.id, isMuted: true, isDeafened: isDeafened, reason: r });
  updateVoiceUI();
  updateVcStatusText();
}

function openMuteReasonPopover(anchor) {
  document.getElementById("muteReasonPopover")?.remove();

  const pop = document.createElement("div");
  pop.id = "muteReasonPopover";
  pop.style.cssText = "position:fixed; z-index:30003; width:260px; box-sizing:border-box; background:rgba(0,0,0,0.9); border:1px solid #3a3c42; border-radius:10px; padding:12px; visibility:hidden;";

  const label = document.createElement("div");
  label.textContent = isCurrentlyMuted ? "Change your mute reason" : "Mute with a reason";
  label.style.cssText = "color:#fff; font-size:13px; font-weight:600; margin-bottom:8px;";

  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 80;
  input.placeholder = "e.g. eating, brb, mic issues";
  input.value = isCurrentlyMuted ? myMuteReason : "";
  input.style.cssText = "width:100%; box-sizing:border-box; padding:8px 10px; border-radius:6px; border:1px solid #40444b; background:#1e1f22; color:#fff; font-size:13px; outline:none;";

  const row = document.createElement("div");
  row.style.cssText = "display:flex; gap:8px; justify-content:flex-end; margin-top:10px;";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.style.cssText = "background:#40444b; border:none; color:#fff; padding:6px 12px; border-radius:6px; cursor:pointer; font-size:12px;";

  const ok = document.createElement("button");
  ok.type = "button";
  ok.textContent = isCurrentlyMuted ? "Update" : "Mute";
  ok.style.cssText = "background:#FF0000; border:none; color:#fff; padding:6px 14px; border-radius:6px; cursor:pointer; font-size:12px; font-weight:600;";

  row.append(cancel, ok);
  pop.append(label, input, row);
  document.body.appendChild(pop);

  const r = anchor.getBoundingClientRect();
  const left = Math.min(Math.max(8, r.left + r.width / 2 - 130), window.innerWidth - pop.offsetWidth - 8);
  const top = Math.max(8, r.top - pop.offsetHeight - 8);
  pop.style.left = left + "px";
  pop.style.top = top + "px";
  pop.style.visibility = "visible";

  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  function close() {
    pop.remove();
    document.removeEventListener("pointerdown", outside, true);
  }
  const submit = () => { muteWithReason(input.value); close(); };

  cancel.onclick = close;
  ok.onclick = submit;
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();                       
    if (e.key === "Enter") { e.preventDefault(); submit(); }
    else if (e.key === "Escape") close();
  });
  document.addEventListener("pointerdown", outside, true);
  input.focus();
}

(function initMuteReasonTriggers() {
  const SEL = '#muteBtn, [data-act="muteBtn"]';
  let pressTimer = null, longPressed = false;

  document.getElementById("muteBtn")?.setAttribute("title", "Mute (right-click or long-press to add a reason)");

  document.addEventListener("contextmenu", (e) => {
    const btn = e.target.closest && e.target.closest(SEL);
    if (!btn || !localAudioTrack) return;          
    e.preventDefault();
    openMuteReasonPopover(btn);
  });

  document.addEventListener("touchstart", (e) => {
    const btn = e.target.closest && e.target.closest(SEL);
    if (!btn || !localAudioTrack) return;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      longPressed = true;
      openMuteReasonPopover(btn);
      setTimeout(() => { longPressed = false; }, 700);
    }, 500);
  }, { passive: true });
  ["touchend", "touchmove", "touchcancel"].forEach(ev =>
    document.addEventListener(ev, () => clearTimeout(pressTimer), { passive: true }));


  document.addEventListener("click", (e) => {
    if (longPressed && e.target.closest && e.target.closest(SEL)) {
      e.preventDefault(); e.stopPropagation(); longPressed = false;
    }
  }, true);
})();

function toggleMute(reason) {
  if (!localAudioTrack) return;

  isCurrentlyMuted = !isCurrentlyMuted;
  myMuteReason = isCurrentlyMuted ? cleanMuteReasonText(typeof reason === "string" ? reason : "") : "";

  applyMicState();

  document.getElementById('muteBtn').classList.toggle('muted', isCurrentlyMuted);
  voiceStates.set(user.id, { isMuted: isCurrentlyMuted, isDeafened: isDeafened, muteReason: myMuteReason });
  socket.emit("voiceStateChange", {
    userId: user.id,
    isMuted: isCurrentlyMuted,
    isDeafened: isDeafened,
    reason: myMuteReason
  });

  updateVoiceUI();
  updateVcStatusText();
}


function setActiveVoiceChannel(roomSlug) {
  document.querySelectorAll(".voice-channel").forEach(ch => ch.classList.remove("active"));
  const active = document.querySelector(`.voice-channel[data-room="${roomSlug}"]`);
  if (active) {
    active.classList.add("active");
    active.parentNode.insertBefore(document.getElementById('voicePanel'), active.nextSibling);
  }
  const panel = document.getElementById('voicePanel');
  panel.classList.add('show');
  panel.style.display = ''; 
}




function applySavedVolumesToUser(participantId) {
  if (participantId === "local") return;
  const audio = remoteTracks.get(participantId);
  if (!audio) return;
  let savedVolume = currentVolumeSliders.get(participantId);
  if (savedVolume === undefined) {
    const stored = localStorage.getItem(`vol_${participantId}`);
    savedVolume = stored ? parseFloat(stored) : 1;
  }
  applyVolumeToUser(participantId, savedVolume);
}




function userjoinSound() {
  console.trace('userjoinSound called');
  userJoinAudio.currentTime = 0;
  userJoinAudio.play().catch(e => console.warn("Join sound blocked:", e));
}

function userleaveSound() {
  userLeaveAudio.currentTime = 0;
  userLeaveAudio.play().catch(e => console.warn("Leave sound blocked:", e));
}

function initVoicePanelIdentity() {
  const avatarEl = document.getElementById('vcPanelAvatar');
  const nameEl = document.getElementById('vcPanelUsername');
  const colorClass = user.usernameColor || 'username-cyan';

  if (avatarEl) {
    avatarEl.src = sanitizeAvatar(user.avatar) || '/avatars/default1.png';
    avatarEl.setAttribute('data-color', colorClass);
    applyAvatarBorder(avatarEl, colorClass, 3);
  }

  if (nameEl) {
    const newClass = `username-wrapper ${colorClass}`;
    if (nameEl.className !== newClass) nameEl.className = newClass;

    const text = user.username || 'You';
    if (nameEl.getAttribute('data-text') !== text) {
      nameEl.setAttribute('data-text', text);
      nameEl.textContent = text;
    }

    nameEl.style.setProperty('-webkit-background-clip', 'text', 'important');
    nameEl.style.setProperty('background-clip', 'text', 'important');
    nameEl.style.setProperty('color', 'transparent', 'important');

    
    let rowEl = document.getElementById('vcPanelNameRow');
    if (!rowEl) {
      rowEl = document.createElement('div');
      rowEl.id = 'vcPanelNameRow';
      rowEl.style.cssText = 'display:flex; align-items:center; gap:4px; min-width:0;';
      nameEl.parentNode.insertBefore(rowEl, nameEl);
      rowEl.appendChild(nameEl);
    }

    let metaEl = document.getElementById('vcPanelMeta');
    if (!metaEl) {
      metaEl = document.createElement('span');
      metaEl.id = 'vcPanelMeta';
      metaEl.style.cssText = 'display:inline-flex; align-items:center; gap:4px; flex-shrink:0;';
      rowEl.appendChild(metaEl);
    }
    metaEl.innerHTML = '';
    try {
      const row = buildParticipantRow(
        "local", user.avatar, user.username, colorClass,
        user.level || 1, user.badge || null,
        user.isAdmin || false, user.isDeveloper || false, user.isPromptEngineer || false,
        user.prestigeBadge || null, user.customRoleIds || []
      );
      const rowName = row.querySelector('.username-wrapper');
      const rowMeta = rowName ? rowName.nextElementSibling : null;
      if (rowMeta) {
        rowMeta.style.marginLeft = '0';
        metaEl.appendChild(rowMeta);
      }
    } catch (e) {
      console.warn('vc panel meta failed:', e);
    }
  }

  updateVcPresence();
}

function updateVcStatusText() {
  const statusEl = document.getElementById('voiceStatusLabel');
  if (!statusEl) return;
  if (user.gameStatus) {
    statusEl.textContent = user.gameStatus;
    return;
  }
  if (user.musicStatus) {
    statusEl.textContent = user.musicStatus;
    return;
  }
  if (window.currentStreamStatus) {
    statusEl.textContent = window.currentStreamStatus;
    return;
  }


  if (isDeafened && isCurrentlyMuted) {
    statusEl.textContent = 'Muted & Deafened' + (myMuteReason ? ': ' + myMuteReason : '');
  } else if (isDeafened) {
    statusEl.textContent = 'Deafened';
  } else if (isCurrentlyMuted) {
    statusEl.textContent = 'Muted' + (myMuteReason ? ': ' + myMuteReason : '');
  } else if (user.customStatus) {
    statusEl.textContent = user.customStatus;
  } else {
    statusEl.textContent = 'Online';
  }
}
function updateVcPresence() {
  const dot = document.getElementById('vcStatusDot');
  const label = document.getElementById('voiceStatusLabel');
  if (!dot || !label) return;

  label.style.color = '';

  const status = user.status || 'online';
  dot.className = `status-dot status-${status}`;
  if (conference) {
    updateVcStatusText();
    return;
  }
  if (user.gameStatus) {
    label.textContent = user.gameStatus;
  } else if (user.musicStatus) {
    label.textContent = user.musicStatus;
  } else if (window.currentStreamStatus) {
    label.textContent = window.currentStreamStatus;
  } else if (user.customStatus) {
    label.textContent = user.customStatus;
  } else {
    label.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  }
}

let cameraTrack = null;

const RED_SLIDERS = '.ss-volume input[type="range"], #sbVol, [id*="olume"] input[type="range"], input[type="range"][id*="vol"]';

function paintRange(el) {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 100;
  const p = ((Number(el.value) - min) / (max - min)) * 100;
  el.style.setProperty('-webkit-appearance', 'none', 'important');
  el.style.setProperty('appearance', 'none', 'important');
  el.style.setProperty('height', '4px', 'important');
  el.style.setProperty('border-radius', '2px', 'important');
  el.style.setProperty('background',
    `linear-gradient(to right, #ff0000 ${p}%, #3a3c42 ${p}%)`, 'important');
}

document.addEventListener('input', e => {
  if (e.target.matches?.(RED_SLIDERS)) paintRange(e.target);
}, true);

new MutationObserver(muts => {
  muts.forEach(m => m.addedNodes.forEach(n => {
    if (n.nodeType !== 1) return;
    if (n.matches?.(RED_SLIDERS)) paintRange(n);
    n.querySelectorAll?.(RED_SLIDERS).forEach(paintRange);
  }));
}).observe(document.body, { childList: true, subtree: true });
let outgoingCall = null, incomingCall = null;
let ringCtx = null, ringTimer = null;

function ringStart() {
  if (ringTimer) return;
  try {
    ringCtx = new (window.AudioContext || window.webkitAudioContext)();
    ringCtx.resume?.();
  } catch (e) { return; }

  const beep = (freq, start, dur) => {
    const o = ringCtx.createOscillator();
    const g = ringCtx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(0.25, start + 0.02);
    g.gain.setValueAtTime(0.25, start + dur - 0.03);
    g.gain.linearRampToValueAtTime(0, start + dur);
    o.connect(g).connect(ringCtx.destination);
    o.start(start);
    o.stop(start + dur);
  };

  const pattern = () => {
    if (!ringCtx) return;
    const t = ringCtx.currentTime;
    beep(440, t, 0.4);        beep(480, t, 0.4);
    beep(440, t + 0.6, 0.4);  beep(480, t + 0.6, 0.4);
  };

  pattern();
  ringTimer = setInterval(pattern, 3000);
}

function ringStop() {
  if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
  if (ringCtx) { try { ringCtx.close(); } catch (e) {} ringCtx = null; }
}
function clearCallBanners() {
  ringStop();
  outgoingCall = null; incomingCall = null;
  document.getElementById('callBanner')?.remove();
}

function showCallBanner({ avatar, name, text, buttons }) {
  document.getElementById('callBanner')?.remove();
  const b = document.createElement('div');
  b.id = 'callBanner';
  b.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:50000;display:flex;align-items:center;gap:12px;padding:14px 18px;background:#000000e6;border:2px solid #232529;border-radius:12px;color:#fff;box-shadow:0 10px 30px rgba(0,0,0,.6);';
  const img = document.createElement('img');
  img.src = sanitizeAvatar(avatar);
  img.style.cssText = 'width:44px;height:44px;border-radius:50%;';
  const col = document.createElement('div');
  const n = document.createElement('div'); n.textContent = name; n.style.fontWeight = '600';
  const t = document.createElement('div'); t.textContent = text; t.style.cssText = 'font-size:12px;opacity:.7;';
  col.append(n, t);
  b.append(img, col);
  buttons.forEach(({ label, bg, onClick }) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = `background:${bg};color:#fff;border:none;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600;`;
    btn.onclick = onClick;
    b.appendChild(btn);
  });
  document.body.appendChild(b);
}


(function injectInviteStyles() {
  const st = document.createElement('style');
  st.textContent = `
    #r00tedInviteOverlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:40000;display:flex;align-items:center;justify-content:center;}
    #r00tedInviteBox{background:#000000f2;color:#fff;border:2px solid #232529;border-radius:12px;width:420px;max-width:94vw;max-height:70vh;display:flex;flex-direction:column;gap:10px;padding:16px;box-shadow:0 20px 60px rgba(0,0,0,.6);}
    #r00tedInviteBox .inv-head{display:flex;align-items:center;justify-content:space-between;font-weight:600;font-size:16px;}
    #r00tedInviteBox .inv-close{background:none;border:none;color:#fff;opacity:.6;font-size:18px;cursor:pointer;}
    #r00tedInviteBox .inv-close:hover{opacity:1;}
    #r00tedInviteBox .inv-search{width:100%;box-sizing:border-box;background:#181818;color:#fff;border:2px solid #232529;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px;outline:none;}
    #r00tedInviteBox .inv-list{overflow-y:auto;display:flex;flex-direction:column;gap:2px;min-height:60px;}
    #r00tedInviteBox .inv-empty{opacity:.55;font-size:13px;text-align:center;padding:18px 0;}
    #r00tedInviteBox .inv-row{display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:8px;}
    #r00tedInviteBox .inv-row:hover{background:rgba(255,255,255,.05);}
    #r00tedInviteBox .inv-av{width:36px;height:36px;border-radius:50%;object-fit:cover;flex:none;}
    #r00tedInviteBox .inv-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;font-size:14px;}
    #r00tedInviteBox .inv-btn{flex:none;border:none;border-radius:8px;padding:6px 14px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;background:#3ba55d;color:#fff;}
    #r00tedInviteBox .inv-btn:hover:not(:disabled){background:#2d8a4b;}
    #r00tedInviteBox .inv-btn.inv-cancel{background:#ed4245;}
    #r00tedInviteBox .inv-btn.inv-cancel:hover:not(:disabled){background:#c93639;}
    #r00tedInviteBox .inv-btn:disabled{background:#2b2d31;color:#aaa;cursor:default;}
  `;
  (document.head || document.documentElement).appendChild(st);
})();

const pendingInvites = new Map(); 
let inviteUsers = [];
let inviteTimer = null;


async function loadInviteCandidates() {
  const raw = (typeof currentUsers !== 'undefined' && Array.isArray(currentUsers)) ? currentUsers : [];
  return raw
    .filter(u => u && u.id != null && String(u.id) !== String(user.id) && !u.isBot && (u.status || 'online') !== 'offline')
    .map(u => ({ id: u.id, username: u.username || 'User', avatar: u.avatar, color: u.usernameColor || 'username-cyan' }))
    .sort((a, b) => a.username.localeCompare(b.username));
}

function idsInCall() {
  const ids = new Set([String(user.id)]);
  try {
    room?.remoteParticipants.forEach(p => {
      ids.add(String(p.attributes?.userId || p.identity));
    });
  } catch (e) {}
  return ids;
}

function renderInviteList() {
  const box = document.getElementById('r00tedInviteBox');
  if (!box) return;
  const list = box.querySelector('.inv-list');
  const q = box.querySelector('.inv-search').value.trim().toLowerCase();
  const inCall = idsInCall();
  const now = Date.now();
  const top = list.scrollTop;

  const rows = inviteUsers.filter(u => !q || u.username.toLowerCase().includes(q));
  list.textContent = '';
  if (!rows.length) {
    const e = document.createElement('div');
    e.className = 'inv-empty';
    e.textContent = inviteUsers.length ? 'No users match your search.' : 'No users to invite.';
    list.appendChild(e);
    return;
  }
  inCall.forEach(id => pendingInvites.delete(id));
  rows.forEach(u => {
    const row = document.createElement('div');
    row.className = 'inv-row';
    const av = document.createElement('img');
    av.className = 'inv-av';
    av.src = sanitizeAvatar(u.avatar) || '/avatars/default1.png';
    const name = document.createElement('span');
    name.className = 'inv-name username-wrapper ' + u.color;
    name.setAttribute('data-text', u.username);
    name.textContent = u.username;
    const btn = document.createElement('button');
    btn.className = 'inv-btn';
    btn.type = 'button';
    if (inCall.has(String(u.id))) {
      btn.textContent = 'In call'; btn.disabled = true;
    } else if (pendingInvites.has(String(u.id))) {
      btn.textContent = 'Cancel';
      btn.classList.add('inv-cancel');
      btn.onclick = () => {
        pendingInvites.delete(String(u.id));
        socket.emit('callInviteCancel', { to: u.id, room: currentVoiceRoom });
        renderInviteList();
      };
    } else {
      btn.textContent = 'Call';
      btn.onclick = () => {
        callUser({ id: u.id, username: u.username, avatar: u.avatar });
        renderInviteList();
      };
    }
    row.append(av, name, btn);
    list.appendChild(row);
  });
  list.scrollTop = top;
}

async function openInvitePanel() {
  if (!room || !currentVoiceRoom) { showToast('Join a call first.'); return; }
  if (document.getElementById('r00tedInviteOverlay')) return;

  const overlay = document.createElement('div');
  overlay.id = 'r00tedInviteOverlay';
  overlay.innerHTML = `<div id="r00tedInviteBox">
    <div class="inv-head"><span>Add people to call</span><button class="inv-close" type="button" title="Close">✕</button></div>
    <input class="inv-search" type="text" placeholder="Search users…" />
    <div class="inv-list"><div class="inv-empty">Loading…</div></div>
  </div>`;
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) closeInvitePanel(); });
  overlay.querySelector('.inv-close').onclick = closeInvitePanel;
  overlay.querySelector('.inv-search').addEventListener('input', renderInviteList);
  document.addEventListener('keydown', inviteEsc);
  document.body.appendChild(overlay);
  overlay.querySelector('.inv-search').focus();

  const refresh = async () => { inviteUsers = await loadInviteCandidates(); renderInviteList(); };
  await refresh();
  if (!document.getElementById('r00tedInviteOverlay')) return;
  inviteTimer = setInterval(refresh, 1000);
}

function inviteEsc(e) { if (e.key === 'Escape') closeInvitePanel(); }

function closeInvitePanel() {
  clearInterval(inviteTimer); inviteTimer = null;
  document.removeEventListener('keydown', inviteEsc);
  document.getElementById('r00tedInviteOverlay')?.remove();
}

function callUser(target) {
  if (!target || target.id === user.id) return;
  if (isDmCallRoom(currentVoiceRoom) && room) {
    if (idsInCall().has(String(target.id))) { showToast(target.username + ' is already in the call.'); return; }
    socket.emit('callInvite', { to: target.id, room: currentVoiceRoom });
    pendingInvites.set(String(target.id), target.id);
    showToast('Calling ' + (target.username || 'user') + '…');
    return;
  }
  if (room || currentVoiceRoom) { showToast('Leave your current voice channel first.'); return; }
  if (outgoingCall || incomingCall) return;
  outgoingCall = { to: target.id, name: target.username, avatar: target.avatar, room: null };
  socket.emit('callInvite', { to: target.id });
}

function createCallButton(userData) {
  if (!userData || userData.id === user.id || userData.isBot) return null;
  const btn = document.createElement('button');
  btn.title = 'Call';
  btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>';
  btn.style.cssText = 'background:#181818;border:2px solid #232529;color:#fff;border-radius:8px;padding:8px 12px;cursor:pointer;display:inline-flex;align-items:center;';
  btn.onclick = (e) => { e.stopPropagation(); callUser(userData); hideProfilePopup(); };
  return btn;
}

function initCallSocket() {
  socket.on('callRinging', (d) => {
    if (!outgoingCall || (currentVoiceRoom && d.room === currentVoiceRoom)) return;
    outgoingCall.room = d.room;
    ringStart();
    showCallBanner({
      avatar: outgoingCall.avatar, name: outgoingCall.name, text: 'Calling…',
      buttons: [{ label: 'Cancel', bg: '#ed4245', onClick: () => { socket.emit('callEnd', { room: d.room }); clearCallBanners(); } }]
    });
  });

  socket.on('callIncoming', (d) => {
    if (room || currentVoiceRoom || incomingCall || outgoingCall) {
      socket.emit('callDecline', { room: d.room });
      return;
    }
    incomingCall = d;
    ringStart();
    showCallBanner({
      avatar: d.from.avatar, name: d.from.username, text: 'Incoming call…',
      buttons: [
        { label: 'Accept', bg: '#3ba55d', onClick: () => socket.emit('callAccept', { room: d.room }) },
        { label: 'Decline', bg: '#ed4245', onClick: () => { socket.emit('callDecline', { room: d.room }); clearCallBanners(); } }
      ]
    });
  });

  socket.on('callAccepted', (d) => {
    clearCallBanners();
    joinVoiceChannelWithTimeout(d.room);
  });

  socket.on('callEnded', (d) => {
    const wasInCall = currentVoiceRoom === d.room;
    clearCallBanners();
    if (wasInCall) leaveVoice();
    const msg = { declined: 'Call declined.', timeout: 'No answer.', canceled: 'Call canceled.', ended: 'Call ended.' }[d.reason];
    if (msg) showToast(msg);
  });

  socket.on('callFailed', (d) => {
    if (d?.to != null) pendingInvites.delete(String(d.to));
    clearCallBanners();
    showToast(d?.msg || 'Call failed.');
  });
}
document.addEventListener('DOMContentLoaded', initCallSocket);
document.querySelectorAll(RED_SLIDERS).forEach(paintRange);