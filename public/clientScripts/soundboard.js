let soundboardList = [];
let sbVolume = parseFloat(localStorage.getItem("soundboardVolume") ?? "0.6");
let sbMuted = localStorage.getItem("soundboardMuted") === "1";
const sbActive = new Set();
const SB_ICON_ON = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/><path d="M16 10a3.5 3.5 0 0 1 0 4"/><path d="M19 7a7.5 7.5 0 0 1 0 10"/></svg>`;
const SB_ICON_OFF = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/><path d="M16 10l4 4m0 -4l-4 4"/></svg>`;
function sbRequest() { if (socket?.connected) socket.emit("soundboardGet"); }
sbRequest();
socket.on("connect", sbRequest);

socket.on("soundboardList", (list) => {
  soundboardList = list || [];
  renderSoundboardGrid();
  renderSoundManagerList();
});

socket.on("soundboardPlay", async ({ file }) => {
  if (sbMuted || !currentVoiceRoom) return;
  if (typeof isDeafened !== "undefined" && isDeafened) return;
  const audio = new Audio(`/soundboard/${encodeURIComponent(file)}`);
  audio.volume = Math.max(0, Math.min(1, sbVolume));
  const out = localStorage.getItem("preferredAudioOutput");
  if (out && audio.setSinkId) { try { await audio.setSinkId(out); } catch {} }
  sbActive.add(audio);
  audio.onended = audio.onerror = () => sbActive.delete(audio);
  audio.play().catch(() => sbActive.delete(audio));
});

function playSoundboard(file) {
  if (!currentVoiceRoom) { showToast("Join a voice channel first"); return; }
  socket.emit("soundboardPlay", { file, room: currentVoiceRoom });
}

function toggleSoundboard() {
  const existing = document.getElementById("soundboardPanel");
  if (existing) { existing.remove(); return; }

  const panel = document.createElement("div");
  panel.id = "soundboardPanel";
  panel.style.cssText = "position:fixed; width:300px; max-height:360px; background:rgba(0, 0, 0, 0.9); border:1px solid #3a3c42; border-radius:10px; z-index:10005; display:flex; flex-direction:column; overflow:hidden;";
  panel.innerHTML = `
    <div style="padding:10px; display:flex; align-items:center; gap:8px; border-bottom:1px solid #3a3c42; flex-shrink:0;">
      <span style="color:#fff; font-weight:700; font-size:14px; flex:1;">Soundboard</span>
      <input id="sbVol" type="range" min="0" max="100" value="${Math.round(sbVolume * 100)}" style="width:80px; accent-color:#FF0000;">
      <button id="sbMute" style="background:none; border:none; color:#b9bbbe; cursor:pointer; display:flex;">${sbMuted ? SB_ICON_OFF : SB_ICON_ON}</button>
    </div>
    <div id="sbGrid" style="padding:10px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-auto-rows:min-content; align-content:start; gap:8px; overflow-y:auto; flex:1 1 auto; min-height:0;"></div>`;
  document.body.appendChild(panel);

  const r = document.getElementById("soundboardBtn").getBoundingClientRect();
  panel.style.left = Math.max(8, r.left - 120) + "px";
  panel.style.bottom = (window.innerHeight - r.top + 8) + "px";

const vol = panel.querySelector("#sbVol");
const paintVol = () => {
  const p = vol.value;
  vol.style.background = `linear-gradient(to right, #FF0000 0%, #FF0000 ${p}%, #3a3c42 ${p}%, #3a3c42 100%)`;
};
paintVol(); 

vol.oninput = (e) => {
  sbVolume = e.target.value / 100;
  localStorage.setItem("soundboardVolume", String(sbVolume));
  sbActive.forEach(a => { a.volume = sbVolume; });
  paintVol();
};

panel.querySelector("#sbMute").onclick = (e) => {
  sbMuted = !sbMuted;
  localStorage.setItem("soundboardMuted", sbMuted ? "1" : "0");
  e.currentTarget.innerHTML = sbMuted ? SB_ICON_OFF : SB_ICON_ON;
  if (sbMuted) sbActive.forEach(a => a.pause());
};

  renderSoundboardGrid();
  setTimeout(() => document.addEventListener("click", function close(e) {
    if (!panel.isConnected) return document.removeEventListener("click", close);
    if (!panel.contains(e.target) && !e.target.closest("#soundboardBtn")) {
      panel.remove(); document.removeEventListener("click", close);
    }
  }), 0);
}

function renderSoundboardGrid() {
  const grid = document.getElementById("sbGrid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!soundboardList.length) {
    grid.innerHTML = `<div style="grid-column:1/-1; color:#72767d; font-size:12px; text-align:center; padding:20px 0;">No sounds yet.</div>`;
    return;
  }
  soundboardList.forEach(file => {
    const b = document.createElement("button");
    b.textContent = file.replace(/\.[^/.]+$/, "");
    b.title = file;
    b.style.cssText = "background:#1e1f22; border:none; color:#e6e6e7; padding:10px 8px; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; transition:background .15s; min-height:38px; flex-shrink:0;";
    b.onmouseover = () => b.style.background = "#2a2c31";
    b.onmouseout = () => b.style.background = "#1e1f22";
    b.onclick = () => playSoundboard(file);
    grid.appendChild(b);
  });
}


function openSoundManager() {
  if (!user.isAdmin && !user.isDeveloper) return;
  document.getElementById("soundManagerModal")?.remove();

  const modal = document.createElement("div");
  modal.id = "soundManagerModal";
  modal.style.cssText = "position:fixed; inset:0; background:rgba(0,0,0,.75); display:flex; align-items:center; justify-content:center; z-index:20000;";
  modal.innerHTML = `
    <div style="background:#2b2d31; border-radius:12px; padding:24px 28px; width:460px; max-width:92vw; max-height:80vh; display:flex; flex-direction:column; border:1px solid #3a3c42;">
      <div style="display:flex; justify-content:space-between; margin-bottom:16px;">
        <h3 style="margin:0; color:#fff; font-size:18px;">Manage Sounds</h3>
        <button id="closeSoundMgr" style="background:none; border:none; color:#72767d; font-size:22px; cursor:pointer;">✕</button>
      </div>
      <label style="display:flex; justify-content:center; background:#40444b; border:2px dashed #555; border-radius:8px; padding:18px; cursor:pointer; color:#b9bbbe; font-size:14px; margin-bottom:12px;">
        + Upload sound (MP3, WAV, OGG · max 2 MB)
        <input type="file" id="soundFileInput" accept="audio/mpeg,audio/wav,audio/ogg,audio/webm" style="display:none;" multiple>
      </label>
      <div id="soundUploadStatus" style="color:#b9bbbe; font-size:12px; min-height:16px; margin-bottom:8px;"></div>
      <div id="soundMgrList" style="overflow-y:auto; display:flex; flex-direction:column; gap:6px;"></div>
    </div>`;
  document.body.appendChild(modal);

  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  modal.querySelector("#closeSoundMgr").onclick = () => modal.remove();
  modal.querySelector("#soundFileInput").onchange = (e) => {
    [...e.target.files].forEach(uploadSound);
    e.target.value = "";
  };
  renderSoundManagerList();
}

function renderSoundManagerList() {
  const list = document.getElementById("soundMgrList");
  if (!list) return;
  list.innerHTML = soundboardList.length ? "" : `<div style="color:#72767d; font-size:13px; text-align:center; padding:16px;">No sounds uploaded.</div>`;
  soundboardList.forEach(file => {
    const row = document.createElement("div");
    row.style.cssText = "display:flex; align-items:center; gap:10px; background:#1e1f22; padding:8px 12px; border-radius:8px;";
    row.innerHTML = `<span style="flex:1; color:#e6e6e7; font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(file)}</span>
      <button class="sb-prev" style="background:#40444b; border:none; color:#fff; padding:5px 10px; border-radius:6px; cursor:pointer;">▶</button>
      <button class="sb-del" style="background:#ed4245; border:none; color:#fff; padding:5px 10px; border-radius:6px; cursor:pointer;">🗑</button>`;
    row.querySelector(".sb-prev").onclick = () => {
      const a = new Audio(`/soundboard/${encodeURIComponent(file)}`);
      a.volume = Math.min(1, sbVolume);
      a.play().catch(() => {});
    };
    row.querySelector(".sb-del").onclick = () => showConfirmModal(
      "Removes it for everyone.",
      () => socket.emit("soundboardDelete", { file }),
      { title: `Delete "${file}"?`, confirmLabel: "Delete" }
    );
    list.appendChild(row);
  });
}

function uploadSound(file) {
  const allowed = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg", "audio/webm"];
  if (!allowed.includes(file.type)) { showToast(`❌ Unsupported type: ${file.type || "unknown"}`); return; }
  if (file.size > 2 * 1024 * 1024) { showToast("❌ Max 2 MB"); return; }

  const name = file.name.replace(/\.[^/.]+$/, "");
  const fd = new FormData();
  fd.append("name", name);         
  fd.append("sound", file, file.name);

  const status = document.getElementById("soundUploadStatus");
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/upload-sound", true);
  xhr.setRequestHeader("Authorization", `Bearer ${localStorage.getItem("chatToken")}`);
  xhr.setRequestHeader("X-User-Id", user.id || "");
  xhr.setRequestHeader("X-Session", user.sessionToken || "");
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable && status) status.textContent = `Uploading ${file.name}... ${Math.round(e.loaded / e.total * 100)}%`;
  };
  xhr.onload = () => {
    if (status) status.textContent = "";
    if (xhr.status === 200) showToast(`Added "${name}"`);
    else showToast("Upload failed: " + xhr.responseText);
  };
  xhr.onerror = () => { if (status) status.textContent = ""; showToast("Upload error"); };
  xhr.send(fd);
}