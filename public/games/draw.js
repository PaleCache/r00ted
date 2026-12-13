(function () {
  function getSocket() {
    if (window.socket) return window.socket;
    try { if (typeof socket !== "undefined" && socket) return socket; } catch (e) {}
    return null;
  }

  const W = 900, H = 600;
  const PALETTE = ["#000000","#ffffff","#7f7f7f","#c3c3c3","#ff0000","#ff8800","#ffd700","#3ba55d","#00c8ff","#3b5bff","#a020f0","#ff69b4","#8b4513","#006400","#800000","#00ffff"];
  const SHAPES = new Set(["line","arrow","rect","ellipse","triangle","diamond","star"]);

  const ic = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const dot = (x, y) => `<circle cx="${x}" cy="${y}" r=".6" fill="currentColor"/>`;

  const TOOLS = [
    { id: "brush", label: "Brush (B)", key: "b", icon: `<path d="M3 21v-4a4 4 0 1 1 4 4h-4"/><path d="M21 3a16 16 0 0 0 -12.8 10.2"/><path d="M21 3a16 16 0 0 1 -10.2 12.8"/><path d="M10.6 9a9 9 0 0 1 4.4 4.4"/>` },
    { id: "pencil", label: "Pencil (P)", key: "p", icon: `<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><line x1="13.5" y1="6.5" x2="17.5" y2="10.5"/>` },
    { id: "marker", label: "Marker (M)", key: "m", icon: `<path d="M9 11l4 4"/><path d="M5 19l4 -1l9 -9a2.1 2.1 0 0 0 -4 -4l-9 9z"/><path d="M4 21h16"/>` },
    { id: "airbrush", label: "Airbrush (A)", key: "a", icon: `<rect x="4" y="13" width="7" height="8" rx="1"/><path d="M7.5 13v-3"/>${dot(14,6)}${dot(17,9)}${dot(18,4)}${dot(20,7)}${dot(14,10)}${dot(11,5)}` },
    { id: "eraser", label: "Eraser (E)", key: "e", icon: `<path d="M19 20h-10.5l-4.21 -4.3a1 1 0 0 1 0 -1.41l10 -10a1 1 0 0 1 1.41 0l5 5a1 1 0 0 1 0 1.41l-9.2 9.3"/><path d="M18 13.3l-6.3 -6.3"/>` },
    { sep: true },
    { id: "line", label: "Line (L)", key: "l", icon: `<line x1="5" y1="19" x2="19" y2="5"/>` },
    { id: "arrow", label: "Arrow (W)", key: "w", icon: `<line x1="5" y1="19" x2="19" y2="5"/><polyline points="10 5 19 5 19 14"/>` },
    { id: "rect", label: "Rectangle (R)", key: "r", icon: `<rect x="4" y="6" width="16" height="12" rx="1"/>` },
    { id: "ellipse", label: "Ellipse (O)", key: "o", icon: `<ellipse cx="12" cy="12" rx="9" ry="6"/>` },
    { id: "triangle", label: "Triangle", key: "", icon: `<path d="M12 4l9 16h-18z"/>` },
    { id: "diamond", label: "Diamond", key: "", icon: `<path d="M12 3l9 9l-9 9l-9 -9z"/>` },
    { id: "star", label: "Star", key: "", icon: `<path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z"/>` },
    { sep: true },
    { id: "fill", label: "Fill bucket (G)", key: "g", icon: `<path d="M19 11l-8 -8l-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8 .8 2 .8 2.8 0l8.6 -8.6"/><path d="M5 2l5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1 -4 0c0 -1.6 1.7 -2.4 2 -4c.3 1.6 2 2.4 2 4z"/>` },
    { id: "text", label: "Text (T)", key: "t", icon: `<path d="M4 7v-2h16v2"/><line x1="12" y1="5" x2="12" y2="19"/><line x1="9" y1="19" x2="15" y2="19"/>` },
    { id: "eyedropper", label: "Color picker (I)", key: "i", icon: `<path d="M11 7l6 6"/><path d="M4 16l11.7 -11.7a1 1 0 0 1 1.4 0l2.6 2.6a1 1 0 0 1 0 1.4l-11.7 11.7h-4v-4z"/>` },
  ];
  const TOOL_LABEL = {};
  TOOLS.forEach(t => { if (t.id) TOOL_LABEL[t.id] = t.label.replace(/\s*\(.\)$/, ""); });

  const ICON = {
    close: ic(`<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>`),
    undo: ic(`<path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/>`),
    redo: ic(`<path d="M15 14l4 -4l-4 -4"/><path d="M19 10h-11a4 4 0 1 0 0 8h1"/>`),
    save: ic(`<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><polyline points="7 11 12 16 17 11"/><line x1="12" y1="4" x2="12" y2="16"/>`),
    trash: ic(`<line x1="4" y1="7" x2="20" y2="7"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>`),
    filled: ic(`<rect x="4" y="6" width="16" height="12" rx="1" fill="currentColor"/>`),
    brush: TOOLS[0].icon,
  };

  let els = {};
  let strokes = [];
  let strokeIndex = new Map();
  let tool = "brush", color = "#000000", size = 6, opacity = 1, filled = false;
  let drawing = false, curSt = null, buffer = [], flushTimer = null, shapeDirty = false;
  let listenersBound = false, textInput = null, lastCur = 0;
  const cursors = new Map();

  const base = document.createElement("canvas");
  base.width = W; base.height = H;
  const bctx = base.getContext("2d", { willReadFrequently: true });
  bctx.fillStyle = "#fff"; bctx.fillRect(0, 0, W, H);

  
  function injectStyles() {
    if (document.getElementById("drawStyles")) return;
    const s = document.createElement("style");
    s.id = "drawStyles";
    s.textContent = `
      #drawModal { position:fixed; inset:0; background:rgba(0,0,0,.6); display:none; z-index:30700;
        align-items:center; justify-content:center; }
      #drawModal.show { display:flex; }
      #drawBox { background:rgba(0,0,0,.92); border:1px solid #3a3c42; border-radius:14px; overflow:hidden;
        max-width:98vw; max-height:98vh; display:flex; flex-direction:column; color:#b9bbbe; }
      #drawHeader { display:flex; align-items:center; justify-content:space-between; padding:12px 16px; }
      #drawHeader h3 { margin:0; color:#fff; font-size:16px; display:flex; align-items:center; gap:8px; }
      #drawCloseBtn { background:none; border:none; color:#72767d; cursor:pointer; display:flex; padding:2px; }
      #drawCloseBtn:hover { color:#fff; }
      #drawUsers { display:flex; gap:6px; flex-wrap:wrap; padding:0 16px 8px; min-height:28px; }
      .draw-chip { display:flex; align-items:center; gap:6px; background:#1e1f22; border:1px solid #3a3c42;
        border-radius:14px; padding:2px 10px 2px 2px; font-size:12px; color:#fff; }
      .draw-chip img { width:22px; height:22px; border-radius:50%; object-fit:cover; }
      .draw-chip i { width:10px; height:10px; border-radius:50%; border:1px solid #fff; display:inline-block; }
      #drawBody { display:flex; gap:10px; padding:0 16px; min-height:0; }
      #drawToolbar { display:grid; grid-template-columns:repeat(2, 36px); grid-auto-rows:36px; gap:6px; align-content:start; }
      .draw-sep { grid-column:1 / -1; height:1px; background:#3a3c42; margin:2px 0; }
      .draw-tool, .draw-btn { background:#1e1f22; border:1px solid #3a3c42; color:#b9bbbe; border-radius:6px;
        cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; }
      .draw-tool { width:36px; height:36px; padding:0; }
      .draw-btn { height:32px; padding:0 10px; font-size:12px; font-weight:600; }
      .draw-tool:hover, .draw-btn:hover { border-color:#FF0000; color:#fff; }
      .draw-tool.active, .draw-btn.active { background:#FF0000; border-color:#FF0000; color:#fff; }
      .draw-btn:disabled { opacity:.4; cursor:default; }
      #drawStage { flex:1; min-width:0; }
      #drawWrap { position:relative; width:min(900px, calc(98vw - 110px)); border-radius:8px; overflow:hidden; line-height:0; }
      #drawCanvas { width:100%; height:auto; aspect-ratio:${W}/${H}; display:block; background:#fff; touch-action:none; cursor:crosshair; }
      #drawCursors { position:absolute; inset:0; pointer-events:none; overflow:hidden; }
      .draw-cursor { position:absolute; display:flex; align-items:center; gap:6px; white-space:nowrap;
        transform:translate(-14px,-14px); transition:left .06s linear, top .06s linear; line-height:1; }
      .draw-cursor.flip { flex-direction:row-reverse; transform:translate(calc(-100% + 14px),-14px); }
      .draw-cursor img { width:28px; height:28px; border-radius:50%; object-fit:cover; background:#1e1f22;
        border:2px solid var(--c,#fff); box-sizing:border-box; }
      .draw-cursor.drawing img { box-shadow:0 0 0 3px rgba(255,0,0,.55), 0 0 10px var(--c,#fff); }
      .draw-cursor .lbl { background:rgba(0,0,0,.85); border:1px solid #3a3c42; border-radius:10px; padding:3px 8px;
        font-size:11px; color:#fff; display:flex; flex-direction:column; gap:1px; }
      .draw-cursor .lbl small { color:#72767d; font-size:10px; }
      .draw-text-input { position:absolute; background:rgba(255,255,255,.85); border:1px dashed #FF0000; outline:none;
        font-family:sans-serif; font-weight:700; padding:0; margin:0; min-width:120px; line-height:1.2; }
      #drawBar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:12px 16px 14px; }
      #drawSwatches { display:flex; flex-wrap:wrap; gap:5px; max-width:240px; }
      .draw-swatch { width:20px; height:20px; border-radius:50%; border:2px solid #3a3c42; cursor:pointer; box-sizing:border-box; }
      .draw-swatch.active { border-color:#FF0000; transform:scale(1.15); }
      #drawCustom { width:30px; height:30px; padding:0; border:1px solid #3a3c42; border-radius:6px; background:#1e1f22; cursor:pointer; }
      .draw-field { display:flex; align-items:center; gap:8px; font-size:12px; }
      .draw-field b { color:#fff; min-width:26px; text-align:right; font-size:12px; }
      .draw-range { -webkit-appearance:none; appearance:none; width:110px; height:6px; border-radius:3px; outline:none; cursor:pointer;
        border:1px solid #3a3c42; background:linear-gradient(to right,#FF0000 var(--p,50%),#2b2d31 var(--p,50%)); }
      .draw-range::-webkit-slider-thumb { -webkit-appearance:none; width:14px; height:14px; border-radius:50%;
        background:#fff; border:2px solid #FF0000; cursor:pointer; }
      .draw-range::-moz-range-thumb { width:10px; height:10px; border-radius:50%; background:#fff; border:2px solid #FF0000; cursor:pointer; }
      .draw-range::-moz-range-track { background:transparent; }
      .draw-vsep { width:1px; align-self:stretch; background:#3a3c42; }
      @media (max-width:700px) {
        #drawBody { flex-direction:column; }
        #drawToolbar { grid-template-columns:repeat(8, 36px); }
        #drawWrap { width:94vw; }
      }
    `;
    document.head.appendChild(s);
  }

  function paintRange(el) {
    const p = ((el.value - el.min) / (el.max - el.min)) * 100;
    el.style.setProperty("--p", p + "%");
  }

  
  function buildModal() {
    if (document.getElementById("drawModal")) return;
    const m = document.createElement("div");
    m.id = "drawModal";
    m.innerHTML = `
      <div id="drawBox">
        <div id="drawHeader"><h3>${ICON.brush}<span>Draw Together</span></h3><button id="drawCloseBtn">${ICON.close}</button></div>
        <div id="drawUsers"></div>
        <div id="drawBody">
          <div id="drawToolbar"></div>
          <div id="drawStage">
            <div id="drawWrap">
              <canvas id="drawCanvas" width="${W}" height="${H}"></canvas>
              <div id="drawCursors"></div>
            </div>
          </div>
        </div>
        <div id="drawBar">
          <div id="drawSwatches"></div>
          <input type="color" id="drawCustom" value="#000000" title="Custom color">
          <div class="draw-vsep"></div>
          <label class="draw-field">Size <input type="range" class="draw-range" id="drawSize" min="1" max="40" value="6"><b id="drawSizeVal">6</b></label>
          <label class="draw-field">Opacity <input type="range" class="draw-range" id="drawOpacity" min="5" max="100" value="100"><b id="drawOpacityVal">100%</b></label>
          <button class="draw-btn" id="drawFilled" title="Fill shapes">${ICON.filled}<span>Fill shape</span></button>
          <div class="draw-vsep"></div>
          <button class="draw-btn" id="drawUndo" title="Undo (Ctrl+Z)">${ICON.undo}<span>Undo</span></button>
          <button class="draw-btn" id="drawRedo" title="Redo (Ctrl+Y)">${ICON.redo}<span>Redo</span></button>
          <button class="draw-btn" id="drawSave" title="Download PNG">${ICON.save}<span>Save</span></button>
          <button class="draw-btn" id="drawClear" title="Clear canvas for everyone" style="display:none;">${ICON.trash}<span>Clear all</span></button>
        </div>
      </div>`;
    document.body.appendChild(m);

    els = {
      modal: m,
      canvas: document.getElementById("drawCanvas"),
      wrap: document.getElementById("drawWrap"),
      cursors: document.getElementById("drawCursors"),
      users: document.getElementById("drawUsers"),
      toolbar: document.getElementById("drawToolbar"),
      swatches: document.getElementById("drawSwatches"),
      custom: document.getElementById("drawCustom"),
      size: document.getElementById("drawSize"),
      sizeVal: document.getElementById("drawSizeVal"),
      opacity: document.getElementById("drawOpacity"),
      opacityVal: document.getElementById("drawOpacityVal"),
      filled: document.getElementById("drawFilled"),
      undo: document.getElementById("drawUndo"),
      redo: document.getElementById("drawRedo"),
      save: document.getElementById("drawSave"),
      clear: document.getElementById("drawClear"),
      close: document.getElementById("drawCloseBtn"),
    };
    els.ctx = els.canvas.getContext("2d");

    TOOLS.forEach((t) => {
      if (t.sep) { const d = document.createElement("div"); d.className = "draw-sep"; els.toolbar.appendChild(d); return; }
      const b = document.createElement("button");
      b.className = "draw-tool" + (t.id === tool ? " active" : "");
      b.dataset.tool = t.id;
      b.title = t.label;
      b.innerHTML = ic(t.icon);
      b.onclick = () => selectTool(t.id);
      els.toolbar.appendChild(b);
    });

    PALETTE.forEach((c) => {
      const d = document.createElement("div");
      d.className = "draw-swatch";
      d.style.background = c;
      d.dataset.color = c;
      d.onclick = () => setColor(c);
      els.swatches.appendChild(d);
    });
    setColor(color);

    els.custom.oninput = () => setColor(els.custom.value);
    els.size.oninput = () => setSize(Number(els.size.value));
    els.opacity.oninput = () => {
      opacity = Number(els.opacity.value) / 100;
      els.opacityVal.textContent = els.opacity.value + "%";
      paintRange(els.opacity);
    };
    paintRange(els.size); paintRange(els.opacity);

    els.filled.onclick = () => { filled = !filled; els.filled.classList.toggle("active", filled); };
    els.undo.onclick = doUndo;
    els.redo.onclick = doRedo;
    els.save.onclick = saveImage;
    els.clear.onclick = () => {
      if (confirm("Clear the whole canvas for everyone?")) { const s = getSocket(); if (s) s.emit("drawClear"); }
    };
    els.close.onclick = () => { closeDraw(); if (window.openGamesMenu) window.openGamesMenu(); };
    m.addEventListener("mousedown", (e) => { if (e.target === m) closeDraw(); });

    bindCanvas();
    rebuildBase();
  }

  function selectTool(id) {
    tool = id;
    closeTextInput();
    els.toolbar.querySelectorAll(".draw-tool").forEach(b => b.classList.toggle("active", b.dataset.tool === id));
    els.canvas.style.cursor = id === "text" ? "text" : "crosshair";
  }

  function setColor(c) {
    color = c;
    els.custom.value = c;
    els.swatches.querySelectorAll(".draw-swatch").forEach(x => x.classList.toggle("active", x.dataset.color.toLowerCase() === c.toLowerCase()));
    if (tool === "eraser" || tool === "eyedropper") selectTool("brush");
  }

  function setSize(v) {
    size = Math.max(1, Math.min(40, v));
    els.size.value = size;
    els.sizeVal.textContent = size;
    paintRange(els.size);
  }

 
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function mulberry(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function polyFor(t, x0, y0, x1, y1) {
    const l = Math.min(x0, x1), r = Math.max(x0, x1), tp = Math.min(y0, y1), b = Math.max(y0, y1);
    const cx = (l + r) / 2, cy = (tp + b) / 2, w = r - l, h = b - tp;
    if (t === "triangle") return [[cx, tp], [r, b], [l, b]];
    if (t === "diamond") return [[cx, tp], [r, cy], [cx, b], [l, cy]];
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + i * Math.PI / 5, k = i % 2 ? 0.4 : 1;
      pts.push([cx + Math.cos(ang) * (w / 2) * k, cy + Math.sin(ang) * (h / 2) * k]);
    }
    return pts;
  }

  function floodFill(ctx, sx, sy, hex) {
    if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
    const img = ctx.getImageData(0, 0, W, H), d = img.data;
    const fr = parseInt(hex.slice(1, 3), 16), fg = parseInt(hex.slice(3, 5), 16), fb = parseInt(hex.slice(5, 7), 16);
    const i0 = (sy * W + sx) * 4;
    const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2];
    if (Math.abs(tr - fr) + Math.abs(tg - fg) + Math.abs(tb - fb) < 6) return;
    const TOL = 48;
    const match = (i) => Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) <= TOL;
    const seen = new Uint8Array(W * H);
    const stack = [sx, sy];
    while (stack.length) {
      const y = stack.pop(); let x = stack.pop();
      while (x >= 0 && !seen[y * W + x] && match((y * W + x) * 4)) x--;
      x++;
      let up = false, down = false;
      for (; x < W && !seen[y * W + x] && match((y * W + x) * 4); x++) {
        seen[y * W + x] = 1;
        const i = (y * W + x) * 4;
        d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255;
        if (y > 0) {
          const m = !seen[(y - 1) * W + x] && match(((y - 1) * W + x) * 4);
          if (m && !up) { stack.push(x, y - 1); up = true; } else if (!m) up = false;
        }
        if (y < H - 1) {
          const m = !seen[(y + 1) * W + x] && match(((y + 1) * W + x) * 4);
          if (m && !down) { stack.push(x, y + 1); down = true; } else if (!m) down = false;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function renderStroke(ctx, st) {
    const p = st.pts;
    if (!p || !p.length) return;
    const px = p.map(q => [q[0] * W, q[1] * H]);
    ctx.save();
    ctx.globalAlpha = st.opacity == null ? 1 : st.opacity;
    ctx.strokeStyle = st.color; ctx.fillStyle = st.color;
    ctx.lineWidth = st.size; ctx.lineCap = "round"; ctx.lineJoin = "round";

    const t = st.tool;
    if (t === "fill") {
      floodFill(ctx, Math.floor(px[0][0]), Math.floor(px[0][1]), st.color);
    } else if (t === "text") {
      ctx.font = `700 ${st.size * 3 + 10}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(st.text || "", px[0][0], px[0][1]);
    } else if (t === "airbrush") {
      ctx.globalAlpha = (st.opacity == null ? 1 : st.opacity) * 0.6;
      const seed = hash(st.id), R = st.size * 2.5 + 4, n = Math.round(R * 1.2);
      px.forEach((q, i) => {
        const rr = mulberry(seed + i * 7919);
        for (let k = 0; k < n; k++) {
          const a = rr() * Math.PI * 2, dist = Math.sqrt(rr()) * R;
          ctx.fillRect(q[0] + Math.cos(a) * dist, q[1] + Math.sin(a) * dist, 1.4, 1.4);
        }
      });
    } else if (SHAPES.has(t)) {
      const a = px[0], b = px[1] || px[0];
      ctx.beginPath();
      if (t === "line" || t === "arrow") {
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        if (t === "arrow") {
          const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), hl = Math.max(12, st.size * 3);
          ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] - hl * Math.cos(ang - Math.PI / 6), b[1] - hl * Math.sin(ang - Math.PI / 6));
          ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] - hl * Math.cos(ang + Math.PI / 6), b[1] - hl * Math.sin(ang + Math.PI / 6));
        }
        ctx.stroke();
      } else {
        if (t === "rect") ctx.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
        else if (t === "ellipse") ctx.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
        else { polyFor(t, a[0], a[1], b[0], b[1]).forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.closePath(); }
        if (st.filled) ctx.fill(); else ctx.stroke();
      }
    } else {
     
      if (t === "eraser") { ctx.strokeStyle = "#fff"; ctx.fillStyle = "#fff"; ctx.globalAlpha = 1; }
      if (t === "pencil") { ctx.lineWidth = Math.max(1, Math.round(st.size / 3)); ctx.lineCap = "square"; ctx.lineJoin = "miter"; }
      if (t === "marker") { ctx.lineWidth = st.size * 2; ctx.lineCap = "square"; ctx.globalAlpha = (st.opacity == null ? 1 : st.opacity) * 0.45; }
      if (px.length === 1) {
        if (t === "pencil") ctx.fillRect(px[0][0] - ctx.lineWidth / 2, px[0][1] - ctx.lineWidth / 2, ctx.lineWidth, ctx.lineWidth);
        else { ctx.beginPath(); ctx.arc(px[0][0], px[0][1], ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); }
      } else {
        ctx.beginPath();
        ctx.moveTo(px[0][0], px[0][1]);
        if (t === "pencil") {
          for (let i = 1; i < px.length; i++) ctx.lineTo(px[i][0], px[i][1]);
        } else {
          for (let i = 1; i < px.length - 1; i++) {
            ctx.quadraticCurveTo(px[i][0], px[i][1], (px[i][0] + px[i + 1][0]) / 2, (px[i][1] + px[i + 1][1]) / 2);
          }
          ctx.lineTo(px[px.length - 1][0], px[px.length - 1][1]);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  
  let renderQueued = false;
  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }
  function render() {
    if (!els.ctx) return;
    els.ctx.drawImage(base, 0, 0);
    strokes.forEach(s => { if (!s.done) renderStroke(els.ctx, s); });
  }
  function rebuildBase() {
    bctx.fillStyle = "#fff"; bctx.fillRect(0, 0, W, H);
    strokes.forEach(s => { if (s.done) renderStroke(bctx, s); });
    requestRender();
  }
  function commit(st) {
    st.done = true;
    renderStroke(bctx, st);
    requestRender();
  }
  function addStroke(st) {
    st.pts = st.pts || [];
    strokes.push(st);
    strokeIndex.set(st.id, st);
    return st;
  }


  function newId() {
    return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  }
  function canvasPoint(e) {
    const r = els.canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  }
  function snapShape(p0, p, e) {
    if (!e.shiftKey) return p;
    const dx = (p[0] - p0[0]) * W, dy = (p[1] - p0[1]) * H;
    if (tool === "line" || tool === "arrow") {
      const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
      return [Math.max(0, Math.min(1, p0[0] + Math.cos(ang) * len / W)), Math.max(0, Math.min(1, p0[1] + Math.sin(ang) * len / H))];
    }
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    return [Math.max(0, Math.min(1, p0[0] + Math.sign(dx || 1) * m / W)), Math.max(0, Math.min(1, p0[1] + Math.sign(dy || 1) * m / H))];
  }

  function sendCursor(p, drawingNow, force) {
    const s = getSocket();
    if (!s) return;
    const now = performance.now();
    if (!force && now - lastCur < 35) return;
    lastCur = now;
    s.emit("drawCursor", { x: p[0], y: p[1], tool, color: tool === "eraser" ? "#ffffff" : color, drawing: drawingNow });
  }

  function flush() {
    const s = getSocket();
    if (!s || !curSt) return;
    if (SHAPES.has(curSt.tool)) {
      if (shapeDirty) { s.emit("drawPoints", { id: curSt.id, pts: curSt.pts.slice(0, 2), replace: true }); shapeDirty = false; }
    } else if (buffer.length) {
      s.emit("drawPoints", { id: curSt.id, pts: buffer.splice(0, 50) });
    }
  }

  function sendInstant(extra) {
    const s = getSocket();
    if (!s) return;
    const st = Object.assign({ id: newId(), tool, color, size, opacity, filled, text: "", done: true }, extra);
    addStroke(st);
    commit(st);
    s.emit("drawStart", { id: st.id, tool: st.tool, color: st.color, size: st.size, opacity: st.opacity, filled: st.filled, text: st.text, pts: st.pts });
  }

  function closeTextInput() {
    if (!textInput) return;
    const el = textInput.el; textInput = null; el.remove();
  }
  function commitText() {
    if (!textInput) return;
    const { el, p } = textInput; textInput = null;
    const t = el.value.trim(); el.remove();
    if (t) sendInstant({ tool: "text", text: t, pts: [p] });
  }
  function startText(e) {
    closeTextInput();
    const p = canvasPoint(e);
    const inp = document.createElement("input");
    inp.className = "draw-text-input";
    inp.maxLength = 200;
    inp.style.left = p[0] * 100 + "%";
    inp.style.top = p[1] * 100 + "%";
    inp.style.color = color;
    inp.style.fontSize = ((size * 3 + 10) * els.canvas.getBoundingClientRect().width / W) + "px";
    els.wrap.appendChild(inp);
    inp.focus();
    textInput = { el: inp, p };
    inp.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") commitText();
      else if (ev.key === "Escape") closeTextInput();
    });
    inp.addEventListener("blur", commitText);
  }

  function pickPixel(p) {
    render();
    const d = els.ctx.getImageData(Math.floor(p[0] * (W - 1)), Math.floor(p[1] * (H - 1)), 1, 1).data;
    const hex = "#" + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, "0")).join("");
    tool = "brush";
    els.toolbar.querySelectorAll(".draw-tool").forEach(b => b.classList.toggle("active", b.dataset.tool === "brush"));
    setColor(hex);
  }

  function bindCanvas() {
    const c = els.canvas;

    c.addEventListener("pointerdown", (e) => {
      const s = getSocket();
      if (!s || e.button > 0) return;
      e.preventDefault();
      const p = canvasPoint(e);

      if (tool === "eyedropper") { pickPixel(p); return; }
      if (tool === "fill") { sendInstant({ tool: "fill", pts: [p] }); return; }
      if (tool === "text") { startText(e); return; }

      c.setPointerCapture(e.pointerId);
      drawing = true;
      curSt = addStroke({
        id: newId(), tool, color: tool === "eraser" ? "#ffffff" : color,
        size, opacity, filled, text: "", done: false, pts: [p]
      });
      s.emit("drawStart", { id: curSt.id, tool: curSt.tool, color: curSt.color, size: curSt.size, opacity: curSt.opacity, filled: curSt.filled, pts: [p] });
      shapeDirty = SHAPES.has(tool);
      flushTimer = setInterval(flush, 50);
      sendCursor(p, true, true);
      requestRender();
    });

    c.addEventListener("pointermove", (e) => {
      const p = canvasPoint(e);
      if (drawing && curSt) {
        if (SHAPES.has(curSt.tool)) {
          curSt.pts = [curSt.pts[0], snapShape(curSt.pts[0], p, e)];
          shapeDirty = true;
        } else {
          curSt.pts.push(p);
          buffer.push(p);
        }
        requestRender();
      }
      sendCursor(p, drawing);
    });

    const end = () => {
      if (!drawing) return;
      drawing = false;
      clearInterval(flushTimer);
      const s = getSocket();
      if (curSt) {
        if (SHAPES.has(curSt.tool)) shapeDirty = true;
        flush();
        while (buffer.length) flush();
        if (s) s.emit("drawEnd", { id: curSt.id });
        commit(curSt);
        sendCursor(curSt.pts[curSt.pts.length - 1], false, true);
      }
      curSt = null;
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("pointerleave", () => {
      if (drawing) return;
      const s = getSocket(); if (s) s.emit("drawCursor", { leave: true });
    });
  }

  document.addEventListener("keydown", (e) => {
    if (!els.modal || !els.modal.classList.contains("show")) return;
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA") { if (e.key === "Escape") closeDraw(); return; }
    if (e.key === "Escape") { closeDraw(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "[") { setSize(size - 2); return; }
    if (e.key === "]") { setSize(size + 2); return; }
    const t = TOOLS.find(x => x.key && x.key === e.key.toLowerCase());
    if (t) selectTool(t.id);
  });

  function doUndo() { const s = getSocket(); if (s) s.emit("drawUndo"); }
  function doRedo() { const s = getSocket(); if (s) s.emit("drawRedo"); }

  
  function saveImage() {
    render();
    els.canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `drawing-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  }

  
  function makeCursor(d) {
    const el = document.createElement("div");
    el.className = "draw-cursor";
    const img = document.createElement("img");
    img.src = d.avatar || "/avatars/default1.png";
    img.onerror = () => { img.onerror = null; img.src = "/avatars/default1.png"; };
    const lbl = document.createElement("div");
    lbl.className = "lbl";
    const name = document.createElement("span");
    name.textContent = d.username || "Anonymous";
    const toolEl = document.createElement("small");
    lbl.appendChild(name); lbl.appendChild(toolEl);
    el.appendChild(img); el.appendChild(lbl);
    els.cursors.appendChild(el);

    const chip = document.createElement("div");
    chip.className = "draw-chip";
    const cimg = document.createElement("img");
    cimg.src = img.src;
    cimg.onerror = () => { cimg.onerror = null; cimg.src = "/avatars/default1.png"; };
    const cname = document.createElement("span");
    cname.textContent = d.username || "Anonymous";
    const cdot = document.createElement("i");
    chip.appendChild(cimg); chip.appendChild(cname); chip.appendChild(cdot);
    els.users.appendChild(chip);

    return { el, toolEl, chip, cdot, hideTimer: null, dropTimer: null };
  }

  function removeCursor(userId) {
    const c = cursors.get(userId);
    if (!c) return;
    clearTimeout(c.hideTimer); clearTimeout(c.dropTimer);
    c.el.remove(); c.chip.remove();
    cursors.delete(userId);
  }

  function updateCursor(d) {
    if (!els.cursors || !d || !d.userId) return;
    let c = cursors.get(d.userId);
    if (!c) { c = makeCursor(d); cursors.set(d.userId, c); }
    c.el.style.display = "";
    c.el.style.left = d.x * 100 + "%";
    c.el.style.top = d.y * 100 + "%";
    c.el.style.setProperty("--c", d.color);
    c.el.classList.toggle("drawing", !!d.drawing);
    c.el.classList.toggle("flip", d.x > 0.78);
    c.toolEl.textContent = d.drawing ? "drawing · " + (TOOL_LABEL[d.tool] || "") : (TOOL_LABEL[d.tool] || "");
    c.cdot.style.background = d.color;
    clearTimeout(c.hideTimer); clearTimeout(c.dropTimer);
    c.hideTimer = setTimeout(() => { c.el.style.display = "none"; }, 4000);
    c.dropTimer = setTimeout(() => removeCursor(d.userId), 30000);
  }

 
  function bindSocketListeners() {
    const s = getSocket();
    if (!s || listenersBound) return;
    listenersBound = true;

    s.on("drawState", (data) => {
      strokes = []; strokeIndex = new Map();
      (data.strokes || []).forEach(st => { st.done = st.done !== false; addStroke(st); });
      if (els.clear) els.clear.style.display = data.canClear ? "" : "none";
      rebuildBase();
    });
    s.on("drawStart", (d) => {
      if (strokeIndex.has(d.id)) return;
      addStroke(d);
      if (d.done) commit(d); else requestRender();
    });
    s.on("drawPoints", (d) => {
      const st = strokeIndex.get(d.id);
      if (!st || st.done) return;
      if (d.replace) st.pts = d.pts; else st.pts.push(...d.pts);
      requestRender();
    });
    s.on("drawEnd", (d) => {
      const st = strokeIndex.get(d.id);
      if (st && !st.done) commit(st);
    });
    s.on("drawUndo", (d) => {
      strokes = strokes.filter(x => x.id !== d.id);
      strokeIndex.delete(d.id);
      rebuildBase();
    });
    s.on("drawRedo", (st) => {
      if (strokeIndex.has(st.id)) return;
      st.done = true;
      addStroke(st);
      commit(st);
    });
    s.on("drawClear", () => {
      strokes = []; strokeIndex = new Map();
      rebuildBase();
    });
    s.on("drawCursor", updateCursor);
    s.on("drawCursorLeave", (d) => removeCursor(d && d.userId));
  }

  function openDraw() {
    if (typeof window.setGameStatus === "function") window.setGameStatus("Drawing");
    injectStyles();
    buildModal();
    els.modal.classList.add("show");
    bindSocketListeners();
    const s = getSocket();
    if (s) s.emit("drawGetState");
  }

  function closeDraw() {
    closeTextInput();
    if (els.modal) els.modal.classList.remove("show");
    const s = getSocket(); if (s) s.emit("drawCursor", { leave: true });
    if (typeof window.clearGameStatus === "function") window.clearGameStatus("Drawing");
  }

  window.openDraw = openDraw;
  window.closeDraw = closeDraw;

  document.addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("drawBtn");
    if (btn) btn.addEventListener("click", openDraw);
  });
  if (document.readyState !== "loading") {
    const btn = document.getElementById("drawBtn");
    if (btn) btn.addEventListener("click", openDraw);
  }
})();