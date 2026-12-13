
function parseRumbleUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!["rumble.com", "www.rumble.com"].includes(url.hostname)) return null;

    const embed = url.pathname.match(/^\/embed\/([a-z0-9.]+)\/?$/i);
    if (embed) return { embedId: embed[1], pub: url.searchParams.get("pub") };

    if (/^\/v[a-z0-9]+-[^/]*\.html$/i.test(url.pathname)) return { watchUrl: url.href };
  } catch {}
  return null;
}

function buildRumbleElement(info, originalUrl) {
  const green = "#85c742";
  const make = (tag, css) => {
    const el = document.createElement(tag);
    if (css) el.style.cssText = css;
    return el;
  };

  const wrapper = make("div", `display:flex; flex-direction:column; width:550px; max-width:100%;
    min-width:0; box-sizing:border-box; border-radius:4px; overflow:hidden; background:#1e1f22;
    border-left:4px solid rgb(68 66 66); margin:4px 0;`);
    wrapper.className = "yt-embed-wrapper rumble-embed-wrapper";

  const meta = make("div", "padding:8px 12px 4px; display:flex; align-items:center; gap:8px;");
  const icon = make("img", "width:16px; height:16px; border-radius:2px;");
  icon.src = "https://rumble.com/favicon.ico";
  const label = make("span", `color:${green}; font-size:12px; font-weight:600;`);
  label.textContent = "Rumble";
  meta.append(icon, label);

  const title = make("a", `color:${green}; font-size:14px; font-weight:600; padding:0 12px 8px;
    min-width:0; text-decoration:none; white-space:nowrap; overflow:hidden;
    text-overflow:ellipsis; display:block;`);
  title.href = originalUrl;
  title.target = "_blank";
  title.rel = "noopener noreferrer";
  title.textContent = "Rumble Video";

  const stage = make("div", `position:relative; width:100%; padding-bottom:56.25%;
    cursor:pointer; overflow:hidden; background:#000;`);
  const thumb = make("img", `position:absolute; inset:0; width:100%; height:100%;
    object-fit:cover; display:none;`);
  const playBtn = make("div", `position:absolute; top:50%; left:50%; transform:translate(-50%,-50%);
    width:68px; height:68px; background:rgba(0,0,0,0.75); border-radius:50%; display:flex;
    align-items:center; justify-content:center; transition:background 0.15s; pointer-events:none;`);
  playBtn.innerHTML = `<svg width="30" height="30" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg>`;

  let player = info.embedId ? { embedId: info.embedId, pub: info.pub } : null;
  let failed = false;

  const unload = () => {
    stage.replaceChildren(thumb, playBtn);
    stage.style.cursor = "pointer";
    stage.onclick = load;
  };

  function load() {
    if (!player) {
      if (failed) window.open(originalUrl, "_blank", "noopener");
      return;
    }
    const src = new URL(`https://rumble.com/embed/${encodeURIComponent(player.embedId)}/`);
    if (player.pub) src.searchParams.set("pub", player.pub);
    src.searchParams.set("autoplay", "2");

       const iframe = make("iframe", "position:absolute; inset:0; width:100%; height:100%; max-width:100%; border:none;");
    iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    iframe.allowFullscreen = true;
    iframe.title = "Rumble video player";
    iframe.src = src.href;

    const closeBtn = make("div", `position:absolute; top:0; right:8px; z-index:10; cursor:pointer;
      background:rgba(0,0,0,0.85); color:#fff; border-radius:4px; padding:4px 8px; font-size:12px;`);
    closeBtn.textContent = "✕";
    closeBtn.title = "Unload player";
    closeBtn.onclick = (e) => { e.stopPropagation(); unload(); };

    stage.replaceChildren(iframe, closeBtn);
    stage.style.cursor = "default";
    stage.onclick = null;
  }

  stage.onmouseenter = () => playBtn.style.background = "rgba(255,0,0,0.9)";
  stage.onmouseleave = () => playBtn.style.background = "rgba(0,0,0,0.75)";
  unload();

  fetch(`/api/rumble?url=${encodeURIComponent(info.watchUrl || originalUrl)}`, {
    headers: { Authorization: "Bearer " + localStorage.getItem("chatToken") }
  })
    .then(res => (res.ok ? res.json() : Promise.reject()))
    .then(data => {
      player = player || { embedId: data.embedId, pub: data.pub };
      if (data.title) title.textContent = data.author ? `${data.author} - ${data.title}` : data.title;
      if (data.thumbnail) {
        thumb.src = data.thumbnail;
        thumb.style.display = "block";
      }
    })
    .catch(() => { failed = true; });

  wrapper.append(meta, title, stage);
  return wrapper;
}


function buildEmbedElement(m) {
  const embedDiv = document.createElement("div");
  embedDiv.style.borderLeft = `4px solid ${m.embed.color || "#5865F2"}`;
  embedDiv.style.background = "rgba(0, 0, 0, 0.61)";
  embedDiv.style.padding = "12px 16px";
  embedDiv.style.borderRadius = "6px";
  embedDiv.style.maxWidth = "500px";
  embedDiv.style.display = "flex";
  embedDiv.style.flexDirection = "column";
  embedDiv.style.gap = "10px";
  const imageList = Array.isArray(m.embed.images) && m.embed.images.length > 0
    ? m.embed.images
    : (m.embed.image ? [m.embed.image] : []);

  if (imageList.length === 1) {
    const imgEl = document.createElement("img");
    imgEl.src = imageList[0];
    imgEl.loading = "lazy";
    imgEl.style.maxWidth = "100%";
    imgEl.style.borderRadius = "4px";
    imgEl.style.cursor = "zoom-in";
    imgEl.onclick = (e) => { e.stopPropagation(); openImageModal(imageList[0]); };
    embedDiv.appendChild(imgEl);
  } else if (imageList.length > 1) {
    const grid = document.createElement("div");
    const cols = imageList.length === 2 ? 2 : (imageList.length === 3 ? 3 : 2);
    grid.style.cssText = `
      display:grid; grid-template-columns:repeat(${cols}, 1fr); gap:4px;
      border-radius:6px; overflow:hidden;
    `;
    imageList.forEach(src => {
      const imgEl = document.createElement("img");
      imgEl.src = src;
      imgEl.loading = "lazy";
      imgEl.style.cssText = "width:100%; height:100%; max-height:220px; object-fit:cover; cursor:zoom-in; display:block;";
      imgEl.onclick = (e) => { e.stopPropagation(); openImageModal(src); };
      grid.appendChild(imgEl);
    });
    embedDiv.appendChild(grid);
  }

  if (m.embed.title) {
    const titleEl = document.createElement("div");
    titleEl.textContent = m.embed.title;
    titleEl.style.fontWeight = "600";
    titleEl.style.fontSize = "16px";
    titleEl.style.color = "#ffffff";
    embedDiv.appendChild(titleEl);
  }
  if (m.embed.description) {
    const descContainer = typeof m.embed.description === "string"
      ? parseContent(m.embed.description, m.time)
      : document.createTextNode(m.embed.description || '');
    descContainer.style && (descContainer.style.margin = "8px 0");
    embedDiv.appendChild(descContainer);
  }
  if (m.embed.fields && Array.isArray(m.embed.fields) && m.embed.fields.length > 0) {
    const fieldsContainer = document.createElement("div");
    fieldsContainer.style.display = "flex";
    fieldsContainer.style.flexWrap = "wrap";
    fieldsContainer.style.gap = "16px 30px";
    m.embed.fields.forEach(f => {
      if (!f || !f.name) return;
      const fieldDiv = document.createElement("div");
      fieldDiv.style.minWidth = "140px";
      const nameStrong = document.createElement("strong");
      nameStrong.style.color = "#fff";
      nameStrong.textContent = f.name;
      fieldDiv.appendChild(nameStrong);
      fieldDiv.appendChild(document.createElement("br"));
      const valueContainer = typeof f.value === "string" ? parseContent(f.value, m.time) : document.createTextNode(f.value || '');
      fieldDiv.appendChild(valueContainer);
      fieldsContainer.appendChild(fieldDiv);
    });
    embedDiv.appendChild(fieldsContainer);
  }

    if (m.embed.video) {
    const rumble = parseRumbleUrl(m.embed.video);
    if (rumble) {
      embedDiv.style.width = "500px";
      embedDiv.style.maxWidth = "100%";
      embedDiv.style.boxSizing = "border-box";
      embedDiv.appendChild(buildRumbleElement(rumble, m.embed.video));
    }
  }


  if (m.embed.buttons && Array.isArray(m.embed.buttons) && m.embed.buttons.length > 0) {
    const buttonsRow = document.createElement("div");
    buttonsRow.style.cssText = "display:flex; flex-wrap:wrap; gap:8px; margin-top:4px;";

    const styleColors = {
      primary:   { bg: "#b758f2", hover: "#b758f2" },
      secondary: { bg: "#4f545c", hover: "#5d6269" },
      success:   { bg: "#23a559", hover: "#1e8e4c" },
      danger:    { bg: "#da373c", hover: "#c22e32" },
      link:      { bg: "#4f545c", hover: "#5d6269" }
    };

    m.embed.buttons.forEach(btn => {
      if (!btn || !btn.label) return;
      const isLink = btn.style === "link" && btn.url;
      const colors = styleColors[btn.style] || styleColors.secondary;

      const buttonEl = document.createElement(isLink ? "a" : "button");
      buttonEl.textContent = btn.emoji ? `${btn.emoji} ${btn.label}` : btn.label;
      buttonEl.style.cssText = `
        background:${colors.bg}; color:#fff; border:none; padding:8px 14px;
        border-radius:6px; font-size:13px; font-weight:600; cursor:pointer;
        transition:background 0.15s; text-decoration:none; display:inline-flex;
        align-items:center; gap:6px;
      `;
      buttonEl.onmouseover = () => buttonEl.style.background = colors.hover;
      buttonEl.onmouseout = () => buttonEl.style.background = colors.bg;

      if (isLink) {
        if (!isSafeUrl(btn.url)) return;
        buttonEl.href = btn.url;
        buttonEl.target = "_blank";
        buttonEl.rel = "noopener noreferrer";
      } else {
        buttonEl.onclick = () => {
          if (btn.oneTime) {
            buttonEl.disabled = true;
            buttonEl.style.opacity = "0.5";
            buttonEl.style.cursor = "not-allowed";
          }
          socket.emit("embedButtonClick", {
            messageId: m.id,
            buttonId: btn.id || btn.label,
            userId: user.id,
            username: user.username
          });
        };
      }

      buttonsRow.appendChild(buttonEl);
    });

    if (buttonsRow.children.length > 0) embedDiv.appendChild(buttonsRow);
  }

  if (m.embed.footer) {
    const footerDiv = document.createElement("div");
    footerDiv.style.marginTop = "auto";
    footerDiv.style.paddingTop = "8px";
    footerDiv.style.borderTop = "1px solid #40444b";
    footerDiv.style.fontSize = "12px";
    footerDiv.style.color = "#b9bbbe";
    footerDiv.textContent = m.embed.footer;
    embedDiv.appendChild(footerDiv);
  }

  return embedDiv;
}
