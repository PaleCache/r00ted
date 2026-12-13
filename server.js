var debugmode = false;
const { writeJsonSync, readJsonSafe, createSaver, startBackups } = require("./storage");
const express = require("express");
const http = require("http");
const socketIO = require("socket.io");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const sharp = require("sharp");
const app = express();
const server = http.createServer(app);
let messages = [];
let messagesByChannel = new Map();
let onlineUsers = new Map();
let mutedUsers = new Set();
const userRateLimit = new Map();
const DISCONNECT_GRACE_PERIOD = 8000;
const disconnectTimeouts = new Map();
let allUsers = new Map();
const USERS_FILE = "./data/users.json";
const voiceUserStates = new Map();
const userSockets = new Map();
const embedButtonRateLimit = new Map();
const reactionRateLimit = new Map();
const REACTION_RATE_LIMIT = 500;
const DICE_BONUS_MAX_WIN_CHANCE = 91;
const chickenSessions = new Map();
 const soundLastPlay = new Map();
require('dotenv').config({ path: './config/.env' });
const webpush = require('web-push');
const LIBRARY_ROOT = path.resolve(path.join(__dirname, "public", "library"));
const LIBRARY_EXTS = [".zip", ".7z", ".bin", ".gba", ".gb", ".gbc", ".nes", ".sfc", ".smc", ".n64", ".z64", ".iso", ".chd"];
const { safeRequest } = require("./safe-fetch");
const DRAW_MAX_STROKES = 1500;
const DRAW_MAX_PTS = 4000;
const DRAW_TOOLS = new Set(["brush","pencil","marker","airbrush","eraser","line","arrow","rect","ellipse","triangle","diamond","star","fill","text"]);
const DRAW_SHAPES = new Set(["line","arrow","rect","ellipse","triangle","diamond","star"]);
const DRAW_INSTANT = new Set(["fill","text"]);
let drawStrokes = [];
const drawRedo = new Map(); 

function drawCleanPts(arr, max) {
  const out = [];
  if (!Array.isArray(arr)) return out;
  for (const p of arr.slice(0, max)) {
    if (!Array.isArray(p)) continue;
    const x = Number(p[0]), y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push([Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]);
  }
  return out;
}
const ALLOWED_UPLOAD_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/ogg": ".ogv",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",     
  "audio/wav": ".wav",
  "audio/ogg": ".oga",
  "audio/webm": ".weba",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".csv",
  "application/json": ".json"
};

if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    'mailto:you@yourdomain.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  console.log("✅ VAPID keys loaded — push notifications enabled");
} else {
  console.warn("⚠️ VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY missing from .env — push notifications are DISABLED. Generate a pair with `npx web-push generate-vapid-keys` and add them to ./config/.env");
}


process.on("uncaughtException", (err) => console.error("❌ Uncaught exception:", err));
process.on("unhandledRejection", (err) => console.error("❌ Unhandled rejection:", err));

async function sendPushToUser(userId, { title, body, icon, tag, url }) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  const user = allUsers.get(userId);
  const sub = user?.pushSubscription;
  if (!sub) return;
  try {
    await webpush.sendNotification(sub, JSON.stringify({ title, body, icon, tag, url }));
    console.log(`✅ Push sent to ${userId}`);
  } catch (err) {
    console.error(`❌ Push failed for ${userId}:`, err.statusCode, err.body);
    if (err.statusCode === 410 || err.statusCode === 404) {
      user.pushSubscription = null;
      allUsers.set(userId, user);
      saveUsers();
    }
  }
}

function notifyStreamLive(stream, recipientUserIds) {
  recipientUserIds.forEach(userId => {
    const sockets = userSockets.get(userId);
    const isOnline = sockets && sockets.size > 0;

    if (isOnline) {
      emitToUser(userId, 'streamLive', stream);
    } else {
      sendPushToUser(userId, {
        title: `🔴 ${stream.name} is now LIVE!`,
        body: stream.title || `Streaming on ${stream.platform}`,
        icon: stream.logo,
        tag: `stream-${stream.platform}-${stream.name}`,
        url: '/'
      });
    }
  });
}
const SESSION_SECRET_FILE = path.join(__dirname, "./data/session-secret.txt");
let SESSION_SECRET;
try {
  if (fs.existsSync(SESSION_SECRET_FILE)) {
    SESSION_SECRET = fs.readFileSync(SESSION_SECRET_FILE, "utf8").trim();
  }
  if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
    SESSION_SECRET = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SESSION_SECRET_FILE, SESSION_SECRET);
    console.log("🔑 Generated new session secret");
  }
} catch (e) {
  console.error("❌ FATAL: could not init session secret", e);
  process.exit(1);
}


const sessions = require("./sessions")({
  file: path.join(__dirname, "data/sessions.json"),
  legacySession: (id, tok) => verifyLegacySession(id, tok),
  legacyGate: (tok) => safeEqual(tok, CHAT_PASSWORD),
});
const signSession = (userId) => sessions.issueSession(userId);
const verifySession = (userId, token) => sessions.verifySession(userId, token);

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const hb = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function b32(buf, len) {
  let out = "", bits = 0, val = 0;
  for (const byte of buf) {
    val = ((val << 8) | byte) & 0xFFFF; bits += 8;
    while (bits >= 5) { out += B32[(val >> (bits - 5)) & 31]; bits -= 5; }
  }
  return out.slice(0, len);
}
const shortId = id => b32(crypto.createHash("sha256").update(id).digest(), 10);
const keyMac  = id => b32(crypto.createHmac("sha256", SESSION_SECRET).update("key:" + id).digest(), 50);
function makeLoginKey(id) {
  return (shortId(id) + keyMac(id)).match(/.{1,4}/g).join("-");
}
function idFromLoginKey(raw) {
  const k = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (k.length !== 60) return null;
  const sid = k.slice(0, 10), mac = k.slice(10);
  for (const id of allUsers.keys()) {
    if (shortId(id) !== sid) continue;
    return crypto.timingSafeEqual(Buffer.from(keyMac(id)), Buffer.from(mac)) ? id : null;
  }
  return null;
}

function verifyLegacySession(userId, sessionToken) {
  if (!userId || !sessionToken) return false;
  try {
    const full = crypto.createHmac("sha256", SESSION_SECRET).update(userId).digest("hex");
    const t = String(sessionToken);
    const expected = t.length === 64 ? full : full.slice(0, 32);
    if (t.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(t));
  } catch {
    return false;
  }
}


let CHANNELS = [];
const CHANNELS_FILE = path.join(__dirname, "./data/channels.json");
const DEFAULT_CHANNELS = [
  { id: "general", name: "general", type: "text", createdAt: Date.now(), createdBy: "system" },
  { id: "bot",     name: "bot",     type: "text", createdAt: Date.now(), createdBy: "system" },
  { id: "vc-embed",   name: "Embed",   type: "voice", createdAt: Date.now(), createdBy: "system" },
  { id: "vc-general", name: "General", type: "voice", createdAt: Date.now(), createdBy: "system" }
];

const io = socketIO(server, {
  cors: { origin: "*" },
  transports: ["websocket", "polling"],
  pingInterval: 10000,   
  pingTimeout: 15000, 
  maxHttpBufferSize: 50e6,
  connectTimeout: 45000
});
io.emit = (...args) => io.to("joined").emit(...args);

const XP_PER_LEVEL = 100;
function calculateLevel(xp) {
  return Math.floor(xp / XP_PER_LEVEL) + 1;
}



const gifCache = new Map()
const GIF_SEARCH_TTL = 24 * 60 * 60 * 1000; 
const GIF_TRENDING_TTL = 24 * 60 * 60 * 1000;

function getCached(key) {
  const entry = gifCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    gifCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(key, data, ttl) {
  gifCache.set(key, { data, expiresAt: Date.now() + ttl });
}


setInterval(() => {
  const now = Date.now();
  let cleaned = 0;
  gifCache.forEach((entry, key) => {
    if (now > entry.expiresAt) {
      gifCache.delete(key);
      cleaned++;
    }
  });
  if (cleaned > 0) console.log(`🧹 Cleaned ${cleaned} expired GIF cache entries`);
}, 10 * 60 * 1000);


const loginAttempts = new Map();

function checkLoginAttempts(ip) {
  const now = Date.now();
  const attempts = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  
  if (attempts.lockedUntil > now) {
    const minutesLeft = Math.ceil((attempts.lockedUntil - now) / 60000);
    return { allowed: false, minutesLeft };
  }
  
  if (now > attempts.lockedUntil && attempts.lockedUntil !== 0) {
    loginAttempts.delete(ip);
    return { allowed: true };
  }
  
  return { allowed: true };
}
function addServerXP(userId, amount) {
  if (!userId) return null;
  
  let user = allUsers.get(userId);
  if (!user) {
    user = { id: userId, xp: 0, level: 1, lastActive: Date.now() };
    allUsers.set(userId, user);
  }

  const oldLevel = user.level || 1;
  user.xp = (user.xp || 0) + amount;

  let level = 1;
  let xpRequired = 0;
  while (user.xp >= xpRequired + getXpForLevel(level)) {
    xpRequired += getXpForLevel(level);
    level++;
  }
  user.level = level;


  const prestigeBadges = emoteConfig.prestigeBadges || [];
  const newlyUnlocked = prestigeBadges.filter(p => p.level > oldLevel && p.level <= user.level);
  if (newlyUnlocked.length > 0) {
    if (!user.unlockedPrestigeBadges) user.unlockedPrestigeBadges = [];
    newlyUnlocked.forEach(p => {
      if (!user.unlockedPrestigeBadges.includes(p.badge)) {
        user.unlockedPrestigeBadges.push(p.badge);
        console.log(`🏆 ${user.username} unlocked prestige badge: ${p.label}`);
      }
    });
  }

  saveUsers();

  io.emit("userData", { 
    id: userId, 
    xp: user.xp, 
    level: user.level,
    unlockedPrestigeBadges: user.unlockedPrestigeBadges || []
  });

  if (newlyUnlocked.length > 0) {
    io.sockets.sockets.forEach(sock => {
      if (sock.userId === userId) {
        sock.emit("prestigeUnlocked", { badges: newlyUnlocked });
      }
    });
  }

  return { xp: user.xp, level: user.level };
}



function sanitizeString(str, maxLength = 100) {
  if (typeof str !== 'string') return '';
  return str.slice(0, maxLength);
}


function syncChannelsArray() {
  CHANNELS.length = 0;
  dynamicChannels.filter(c => c.type !== "voice").forEach(c => CHANNELS.push(c.id));
}
function getXpForLevel(level) {
  if (level < 10) {
    return 100;
  }
  return Math.floor(100 * Math.pow(1.05, level - 10));
}

function loadChannels() {
  if (fs.existsSync(CHANNELS_FILE)) {
    try { return readJsonSafe(CHANNELS_FILE, DEFAULT_CHANNELS); }
    catch (e) { console.error("❌ channels.json load failed", e); }
  }
  writeJsonSync(CHANNELS_FILE, DEFAULT_CHANNELS);
  return DEFAULT_CHANNELS;
}

function saveChannels(channels) {
  writeJsonSync(CHANNELS_FILE, channels);
}

function syncChannelsArray() {
  CHANNELS.length = 0;
  dynamicChannels.forEach(c => CHANNELS.push(c.id));
}

let dynamicChannels = loadChannels();
syncChannelsArray();

const SERVER_CONFIG_PATH = path.join(__dirname, './config/server-config.json');
let serverConfig;

const EMOTE_CONFIG_PATH = path.join(__dirname, './config/emote-config.json');
let emoteConfig;

try {
  if (!fs.existsSync(EMOTE_CONFIG_PATH)) {
    throw new Error(`${EMOTE_CONFIG_PATH} is missing.`);
  }
  const data = fs.readFileSync(EMOTE_CONFIG_PATH, 'utf8');
  emoteConfig = JSON.parse(data);
  console.log(`✅ Loaded emote configuration from ${EMOTE_CONFIG_PATH}`);
} catch (err) {
  console.error(`❌ FATAL ERROR: Cannot load emote-config.json.`);
  console.error(`   Reason: ${err.message}`);
  process.exit(1);
}

try {
  if (!fs.existsSync(SERVER_CONFIG_PATH)) {
    throw new Error(`CRITICAL: ${SERVER_CONFIG_PATH} is missing.`);
  }
  const data = fs.readFileSync(SERVER_CONFIG_PATH, 'utf8');
  serverConfig = JSON.parse(data);
  console.log(`✅ Loaded server configuration from ${SERVER_CONFIG_PATH}`);
} catch (err) {
  console.error(`❌ FATAL ERROR: Cannot load server-config.json.`);
  console.error(`   Reason: ${err.message}`);
  process.exit(1);
}
const VOICE_PROVIDER = (serverConfig.voice?.provider || "livekit").toLowerCase();
if (!["livekit", "jitsi"].includes(VOICE_PROVIDER)) {
  console.error(`❌ voice.provider must be "livekit" or "jitsi" (got "${VOICE_PROVIDER}")`);
  process.exit(1);
}
if (VOICE_PROVIDER === "jitsi" && (!serverConfig.jitsi?.domain || !serverConfig.jitsi?.roomName)) {
  console.error("❌ voice.provider is jitsi but the jitsi config is missing");
  process.exit(1);
}
if (VOICE_PROVIDER === "livekit" && (!serverConfig.livekit?.url || !process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET)) {
  console.error("❌ voice.provider is livekit but livekit url / API keys are missing");
  process.exit(1);
}
let currentServerBanner = serverConfig.serverBanner || null;
const STREAMERS_CONFIG_PATH = path.join(__dirname, serverConfig.streamerConfigPath || './config/streamers-config.json');
let streamersConfig;

try {
  if (!fs.existsSync(STREAMERS_CONFIG_PATH)) {
    throw new Error(`CRITICAL: ${STREAMERS_CONFIG_PATH} is missing.`);
  }
  const data = fs.readFileSync(STREAMERS_CONFIG_PATH, 'utf8');
  streamersConfig = JSON.parse(data);
  console.log(`✅ Loaded streamers configuration from ${STREAMERS_CONFIG_PATH}`);
  console.log(`   Found ${streamersConfig.kick ? streamersConfig.kick.length : 0} Kick channels.`);
  console.log(`   Found ${streamersConfig.youtube ? streamersConfig.youtube.length : 0} YouTube channels.`);
} catch (err) {
  console.error(`❌ FATAL ERROR: Cannot load streamers-config.json.`);
  console.error(`   Reason: ${err.message}`);
  process.exit(1);
}

const KLIPY_API_KEY = serverConfig.klipyApiKey;
const CHAT_PASSWORD = serverConfig.chatPassword;
const tokenPath = serverConfig.kickTokenPath;

if (!KLIPY_API_KEY) {
  console.error("❌ FATAL: 'klipyApiKey' is missing in server-config.json.");
  process.exit(1);
}
if (!CHAT_PASSWORD) {
  console.error("❌ FATAL: 'chatPassword' is missing in server-config.json.");
  process.exit(1);
}
if (!tokenPath) {
  console.error("❌ FATAL: 'kickTokenPath' is missing in server-config.json.");
  process.exit(1);
}

console.log("✅ Configuration loaded successfully. Starting server...");


function stripAtPrefix(str) {
  if (typeof str !== "string") return "";
  let s = str.trim();
  const bracketMatch = s.match(/^@?\[([^\]]+)\]$/);
  if (bracketMatch) return bracketMatch[1];
  return s.replace(/^@+/, "");
}

function loadUsers() {
  const data = readJsonSafe(USERS_FILE, []);
  allUsers = new Map(data.map(u => [u.id, u]));
  console.log(`✅ Loaded ${allUsers.size} users with XP`);
}

const usersSaver = createSaver(USERS_FILE, () => Array.from(allUsers.values()), 1000);

function saveUsers() {
  usersSaver.save();
}

loadUsers();
migratePrestigeBadges();


function updatePersistentUser(userData) {
  if (!userData?.id) return;

  const existing = allUsers.get(userData.id) || {};
  const updated = { ...existing };

  const ALLOWED_FIELDS = [
    'username', 'avatar', 'banner', 'customStatus',
    'usernameColor', 'badge', 'profileHeader', 'status',
    'profileGradient', 'profileEffect'
  ];

  ALLOWED_FIELDS.forEach(field => {
    if (userData[field] !== undefined) updated[field] = userData[field];
  });

  updated.xp        = existing.xp      ?? 0;
  updated.level     = existing.level   ?? 1;
  updated.isAdmin   = existing.isAdmin  ?? false;
  updated.lastActive = Date.now();

  allUsers.set(userData.id, updated);
  saveUsers();
}

const saveMessages = () => {
  persistAllMessages();
};

const { ogRoute } = require("./og-route");
app.get("/og", requireAuth, ogRoute);

app.get("/api/rumble", requireAuth, async (req, res) => {
  let video;
  try { video = new URL(String(req.query.url || "")); }
  catch { return res.status(400).json({ error: "Invalid URL" }); }

  if (!["rumble.com", "www.rumble.com"].includes(video.hostname) ||
      !/^\/(v[a-z0-9]+-[^/]*\.html|embed\/[a-z0-9.]+\/?)$/i.test(video.pathname)) {
    return res.status(400).json({ error: "Not a Rumble video link" });
  }

  const videoLink = `https://rumble.com${video.pathname}`;
  const cacheKey = `rumble:${videoLink}`;
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  if (rateLimited(reqIp(req), "rumble", 30, 60_000)) {
    return res.status(429).json({ error: "Too many requests" });
  }

  try {
    const response = await fetch(
      `https://rumble.com/api/Media/oembed.json?url=${encodeURIComponent(videoLink)}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!response.ok) {
      console.warn(`⚠️ Rumble oEmbed returned ${response.status}`);
      return res.status(502).json({ error: "Rumble lookup failed" });
    }

    const info = await response.json();
    const match = String(info.html || "")
      .match(/rumble\.com\/embed\/([a-z0-9.]+)\/?(?:\?pub=([a-z0-9]+))?/i);
    if (!match) return res.status(404).json({ error: "No player found" });

    const result = {
      embedId: match[1],               
      pub: match[2] || null,            
      title: info.title || "",          
      author: info.author_name || "", 
      thumbnail: /^https:\/\//i.test(info.thumbnail_url || "") ? info.thumbnail_url : null
    };
    setCached(cacheKey, result, 24 * 60 * 60 * 1000); 
    res.json(result);                                 
  } catch (err) {
    console.error("❌ Rumble lookup failed:", err.message);
    res.status(502).json({ error: "Rumble lookup failed" });
  }
});


app.get('/ping', (req, res) => {
  res.status(200).send('OK');
});

app.use("/uploads", express.static(path.join(__dirname, "uploads"), {
  setHeaders: (res, filePath) => {
    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("X-Content-Type-Options", "nosniff");
  }
}));

app.use("/avatars", (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; sandbox");
  next();
});

app.use("/avatars", express.static(path.join(__dirname, "public/avatars")));
app.use("/library", mvAuthed);

const MEDIA_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const mediaSig = (exp) =>
  crypto.createHmac("sha256", SESSION_SECRET).update("media:" + exp).digest("hex").slice(0, 32);
const mintMediaToken = () => {
  const exp = Math.ceil(Date.now() / 3600000) * 3600000 + MEDIA_TOKEN_TTL_MS;
  return `m.${exp}.${mediaSig(exp)}`;
};
const musicArtUrl = (relPath) =>
  `/api/music/art?path=${encodeURIComponent(relPath)}&token=${encodeURIComponent(mintMediaToken())}`;

function freshArtUrl(u) {
  if (typeof u !== "string" || !u.startsWith("/api/music/art?")) return u;
  try {
    const p = new URL(u, "http://x").searchParams.get("path");
    return p ? musicArtUrl(p) : u;
  } catch { return u; }
}

const freshPlaylists = (pls) => {
  const out = {};
  for (const [name, pl] of Object.entries(pls || {})) {
    out[name] = { ...pl, tracks: (pl.tracks || []).map(t => (t && t.artUrl ? { ...t, artUrl: freshArtUrl(t.artUrl) } : t)) };
  }
  return out;
};

function isValidMediaToken(t) {
  if (typeof t !== "string") return false;
  const [tag, expStr, sig] = t.split(".");
  const exp = Number(expStr);
  if (tag !== "m" || !Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const expected = mediaSig(exp);
  return sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}


const ALLOW_PASSWORD_IN_URL = false;   

const hasMediaAccess = (req) =>
  isValidMediaToken(req.query.token) ||
  (ALLOW_PASSWORD_IN_URL && req.query.token === CHAT_PASSWORD);

function mediaAuth(req, res, next) {
  if (hasMediaAccess(req)) return next();
  return requireAuth(req, res, next); 
}

app.get("/api/media-token", requireAuth, (req, res) => {
  const token = mintMediaToken();
  res.set("Cache-Control", "no-store").json({ token, expiresAt: Number(token.split(".")[1]) });
});

const GATED_MUSIC_EXTS = new Set([".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus", ".mp4"]);
app.use("/music", (req, res, next) => {
  if (GATED_MUSIC_EXTS.has(path.extname(req.path).toLowerCase())) return mediaAuth(req, res, next);
  next();
});
app.use("/videos", mediaAuth);

const VOICE_SCRIPTS = {
  livekit: { music: "/clientScripts/music-player-livekit.js", main: "/clientScripts/livekit-voice.js" },
  jitsi:   { music: "/clientScripts/music-player.js",         main: "/clientScripts/jitsiStuff.js" }
}[VOICE_PROVIDER];

app.get(["/", "/index.html"], (req, res) => {
  fs.readFile(path.join(__dirname, "public", "index.html"), "utf8", (err, html) => {
    if (err) return res.status(500).send("index.html missing");
    html = html
      .replace("<!--VOICE_MUSIC-->", `<script src="${VOICE_SCRIPTS.music}" defer></script>`)
      .replace("<!--VOICE_MAIN-->",  `<script src="${VOICE_SCRIPTS.main}" defer></script>`);
    res.set("Cache-Control", "no-store").type("html").send(html);
  });
});
app.use(express.static("public"));


function sanitizeAvatar(src) {
  const DEFAULT = "/avatars/default1.png";
  if (typeof src !== "string" || src.length > 3000000) return DEFAULT;
  if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src)) return src;
  if (/^\/(?!\/)[\w\-./%~+@,()]{0,500}$/.test(src)) return src;
  try {
    const u = new URL(src);
    if (u.protocol === "http:" || u.protocol === "https:") return u.href;
  } catch {}
  return DEFAULT;
}

function formatLastSeen(timestamp) {
  if (!timestamp) return "Never";
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

const pub = (u) => ({
  id: u.id, username: u.username, avatar: u.avatar, banner: u.banner,
  usernameColor: u.usernameColor, badge: u.badge, customRoleIds: u.customRoleIds,
  profileHeader: u.profileHeader, profileGradient: u.profileGradient,
  profileEffect: u.profileEffect, level: u.level, xp: u.xp,
  isAdmin: u.isAdmin, isDeveloper: u.isDeveloper, isPromptEngineer: u.isPromptEngineer,
  status: u.status, customStatus: u.customStatus, lastActive: u.lastActive,
  gameStatus: u.gameStatus, gameStartedAt: u.gameStartedAt,
  musicStatus: u.musicStatus, musicArtUrl: freshArtUrl(u.musicArtUrl),
  streamStatus: u.streamStatus, streamArtUrl: u.streamArtUrl, isBot: u.isBot,
  userAgent: coarseDevice(u.userAgent)
});

function broadcastOnlineUsers() {
  const now = Date.now();
  const usersToSend = [];
  onlineUsers.forEach(user => {
   const hasGame = !!user.gameStatus;
    usersToSend.push({
      ...pub(user),
      status: user.status || 'online',
      gameStatus: user.gameStatus || null,
      customStatus: user.customStatus || '',
      musicStatus: user.musicStatus || null,
      musicArtUrl: freshArtUrl(user.musicArtUrl) || null,
      streamStatus: user.streamStatus || null,
      profileEffect: user.profileEffect || null
    });
  });


  allUsers.forEach((user, id) => {
    if (onlineUsers.has(id)) return;

    const lastActive = user.lastActive || 0;
    let status = "offline";
    let displayText;
    const minutesAgo = Math.floor((now - lastActive) / 60000);

    if (minutesAgo < 1440) {
      displayText = `Last seen ${formatLastSeen(lastActive)}`;
    } else if (minutesAgo < 10080) {
      const daysAgo = Math.floor(minutesAgo / 1440);
      displayText = `Last seen ${daysAgo}d ago`;
    } else if (minutesAgo < 43200) {
      const weeksAgo = Math.floor(minutesAgo / 10080);
      displayText = `Last seen ${weeksAgo}w ago`;
    } else if (minutesAgo < 129600) {
      const monthsAgo = Math.floor(minutesAgo / 43200);
      displayText = `Last seen ${monthsAgo}mo ago`;
    } else {
      const date = new Date(lastActive);
      displayText = `Last seen ${date.toLocaleDateString()}`;
    }

    usersToSend.push({
      ...pub(user),
      status: status,
      customStatus: displayText
    });
  });

  io.emit("onlineUsers", usersToSend);
}


let trackedStreams = new Map();
const axios = require("axios");
function loadTokenFromFile() {
  if (fs.existsSync(tokenPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
      return data.token;
    } catch (e) {
      console.error("❌ Failed to parse Kick token:", e);
      return null;
    }
  }
  return null;
}





function parseViewerNumber(raw) {
  if (raw === undefined || raw === null) return null;
  const m = String(raw).trim().match(/^([\d.,]+)\s*([KkMm])?$/);
  if (!m) return null;
  let num = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  if (m[2]) num *= m[2].toLowerCase() === 'm' ? 1000000 : 1000;
  return Math.round(num);
}

function extractYouTubeViewers(html) {
  if (typeof html !== 'string') return null;
  const patterns = [
    /"originalViewCount":"(\d+)"/,
    /"concurrentViewers":"(\d+)"/,
    /"viewCount":\{"videoViewCountRenderer":\{"viewCount":\{"runs":\[\{"text":"([\d.,]+[KkMm]?)"\},\{"text":"\s*watching/,
    /"viewCount":\{"videoViewCountRenderer":\{"viewCount":\{"simpleText":"([\d.,]+[KkMm]?)\s*watching/,
    /"simpleText":"([\d.,]+[KkMm]?)\s*watching now"/,
    /"text":"([\d.,]+[KkMm]?)"\},\{"text":"\s*watching now"/,
    /aria-label="([\d.,]+[KkMm]?) watching now"/,
    /([\d.,]+[KkMm]?)\s*watching now/i
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      const n = parseViewerNumber(m[1]);
      if (n !== null) return n;
    }
  }
  return null;
}

function formatYouTubeViewers(n) {
  return n === null ? 'Unknown' : `${n} watching now`;
}

async function getYouTubeLiveV2(channels) {
  const liveStreams = [];

  for (const channel of channels) {
    try {
      const url = `https://www.youtube.com/@${channel}/live`;

      const resp = await axios.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5'
        },
        maxRedirects: 5,
        validateStatus: status => status < 500,
      });

      const finalUrl = resp.request?.res?.responseUrl || resp.config.url;
      const html = resp.data;
      const lowerHtml = html.toLowerCase();
      if (resp.status >= 300 && resp.status < 400 && resp.headers.location?.includes('/watch?v=')) {
        const videoId = resp.headers.location.split('v=')[1]?.split('&')[0] || '';
        const avatar = await getYouTubeChannelAvatar(channel, html);
        const redirectTitleMatch = typeof html === 'string' ? html.match(/<title>(.*?) - YouTube<\/title>/) : null;
        const title = redirectTitleMatch && redirectTitleMatch[1] ? redirectTitleMatch[1].trim() : 'Live Stream';
        const viewerCount = formatYouTubeViewers(extractYouTubeViewers(html));
        liveStreams.push({
          name: channel,
          live: true,
          url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : url,
          title: title,
          viewerCount: viewerCount,
          thumbnail: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '',
          logo: avatar || 'fallback_youtube_logo_url'
        });
        continue;
      }

      
      const isCaptcha = lowerHtml.includes("sign in to confirm you're not a bot")
        && lowerHtml.includes('this helps protect our community')
        && lowerHtml.includes('learn more');

      if (isCaptcha) {
        const videoIdMatch = html.match(/"video-id=":"([a-zA-Z0-9_-]{11})"/);
        const videoId = videoIdMatch ? videoIdMatch[1] : null; 

        let title = 'Live Stream';
        const titleMatch = html.match(/<yt-formatted-string[^>]*title="([^"]+)"[^>]*class="style-scope ytd-watch-metadata"/);
        if (titleMatch && titleMatch[1]) {
          title = titleMatch[1].trim(); 
        } else {
          const fallbackTitle = html.match(/<title>(.*?) - YouTube<\/title>/);
          if (fallbackTitle && fallbackTitle[1]) {
            title = fallbackTitle[1].replace(/ - YouTube$/, '').trim(); 
          }
        }

        const viewerCount = formatYouTubeViewers(extractYouTubeViewers(html));
        const avatar = await getYouTubeChannelAvatar(channel, html);
        liveStreams.push({
          name: channel,
          live: true,
          url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : url,
          title: title,
          viewerCount: viewerCount,
          logo: avatar || 'fallback_youtube_logo_url'
        });
        continue;
      }

     
      if (/islivenow":true/i.test(html) || /"videotype":"live"/i.test(html) || /playbackstartseconds/i.test(html)) {
        const canonicalMatch = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([^"]+)"/);
        const videoId = canonicalMatch ? canonicalMatch[1] : null;

        let title = 'Untitled Stream';
        const titleMatch = html.match(/<yt-formatted-string[^>]*title="([^"]+)"[^>]*class="style-scope ytd-watch-metadata"/);
        if (titleMatch && titleMatch[1]) {
          title = titleMatch[1].trim();
        } else {
          const fallbackTitle = html.match(/<title>(.*?) - YouTube<\/title>/);
          if (fallbackTitle && fallbackTitle[1]) {
            title = fallbackTitle[1].replace(/ - YouTube$/, '').trim();
          }
        }
         const avatar = await getYouTubeChannelAvatar(channel, html);
        liveStreams.push({
          name: channel,
          live: true,
          url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : url,
          title: title,
          viewerCount: formatYouTubeViewers(extractYouTubeViewers(html)),
          logo: avatar || 'fallback_youtube_logo_url'
        });
      } else {
      }

    } catch (err) {
      console.error(`Error for ${channel}:`, err.message);
      continue;
    }
  }

  return liveStreams;
}


const DICE_MAX_BET_CHIPS = 20000;
const DICE_HOUSE_EDGE = 0.01;     
const DICE_MIN_TARGET = 2;        
const DICE_MAX_TARGET = 98;
const DICE_ANIMATION_MS = 1800; 
 
function diceRoll() {
  const hundredths = crypto.randomInt(0, 10000);
  return hundredths / 100;                       
}
 
function diceWinChance(target, mode) {
  return mode === "under" ? target : (100 - target);
}
 
function diceMultiplier(winChance) {
  if (winChance <= 0) return 0;
  return (100 / winChance) * (1 - DICE_HOUSE_EDGE);
}


const WHEEL_SPINS_PER_DAY = 3;
const WHEEL_ANIMATION_MS = 4700;
const WHEEL_SEGMENTS = [
  { label: "10 XP",   xp: 10,   weight: 30 },
  { label: "25 XP",   xp: 25,   weight: 25 },
  { label: "50 XP",   xp: 50,   weight: 18 },
  { label: "0 XP",    xp: 0,    weight: 15 },
  { label: "100 XP",  xp: 100,  weight: 8  },
  { label: "250 XP",  xp: 250,  weight: 3  },
  { label: "500 XP",  xp: 500,  weight: 0.8 },
  { label: "JACKPOT", xp: 1000, weight: 0.2 }
];
 
function getUtcDateString(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10); 
}
 

function pickWheelSegment() {
  const totalWeight = WHEEL_SEGMENTS.reduce((s, seg) => s + seg.weight, 0);
  const SCALE = 1000;
  const roll = crypto.randomInt(Math.round(totalWeight * SCALE)) / SCALE;
  let acc = 0;
  for (let i = 0; i < WHEEL_SEGMENTS.length; i++) {
    acc += WHEEL_SEGMENTS[i].weight;
    if (roll < acc) return i;
  }
  return WHEEL_SEGMENTS.length - 1;
}
 
function getWheelSpinsLeft(userId) {
  const user = allUsers.get(userId);
  if (!user) return WHEEL_SPINS_PER_DAY;
 
  const today = getUtcDateString();
  if (user.wheelDate !== today) {
    return WHEEL_SPINS_PER_DAY;
  }
  return Math.max(0, WHEEL_SPINS_PER_DAY - (user.wheelSpinsUsed || 0));
}


const POKER_SEATS = 6;
const POKER_SMALL_BLIND = 1;
const POKER_BIG_BLIND = 2;
const POKER_MIN_BUYIN = 1;
const POKER_MAX_BUYIN = 500;
const POKER_RANK_NAMES = { 11: "J", 12: "Q", 13: "K", 14: "A" };
 
function pokerCardLabel(card) {
  const r = POKER_RANK_NAMES[card.rank] || String(card.rank);
  return `${r}${card.suit}`;
}
 
function pokerFreshDeck() {
  const suits = ["♠", "♥", "♦", "♣"];
  const deck = [];
  for (const s of suits) for (let r = 2; r <= 14; r++) deck.push({ rank: r, suit: s });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
 

function pokerCombinations(arr, k) {
  const results = [];
  const combo = [];
  function go(start) {
    if (combo.length === k) { results.push(combo.slice()); return; }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      go(i + 1);
      combo.pop();
    }
  }
  go(0);
  return results;
}
 
function pokerEval5(cards) {
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const isFlush = suits.every(s => s === suits[0]);
 
  const countMap = {};
  ranks.forEach(r => { countMap[r] = (countMap[r] || 0) + 1; });
  const grouped = Object.entries(countMap)
    .map(([r, c]) => ({ rank: Number(r), count: c }))
    .sort((a, b) => (b.count - a.count) || (b.rank - a.rank));
 
  let uniqueRanksDesc = [...new Set(ranks)];
  let straightHigh = null;

  if (uniqueRanksDesc.includes(14)) uniqueRanksDesc = [...uniqueRanksDesc, 1];
  for (let i = 0; i <= uniqueRanksDesc.length - 5; i++) {
    if (uniqueRanksDesc[i] - uniqueRanksDesc[i + 4] === 4) {
      straightHigh = uniqueRanksDesc[i];
      break;
    }
  }
  const isStraight = straightHigh !== null;
 
  if (isStraight && isFlush) return [8, straightHigh];
  if (grouped[0].count === 4) {
    const kicker = grouped.find(g => g.count === 1)?.rank || 0;
    return [7, grouped[0].rank, kicker];
  }
  if (grouped[0].count === 3 && grouped[1]?.count >= 2) {
    return [6, grouped[0].rank, grouped[1].rank];
  }
  if (isFlush) return [5, ...ranks];
  if (isStraight) return [4, straightHigh];
  if (grouped[0].count === 3) {
    const kickers = grouped.filter(g => g.count === 1).map(g => g.rank).sort((a, b) => b - a);
    return [3, grouped[0].rank, ...kickers];
  }
  if (grouped[0].count === 2 && grouped[1]?.count === 2) {
    const pairs = grouped.filter(g => g.count === 2).map(g => g.rank).sort((a, b) => b - a);
    const kicker = grouped.find(g => g.count === 1)?.rank || 0;
    return [2, pairs[0], pairs[1], kicker];
  }
  if (grouped[0].count === 2) {
    const kickers = grouped.filter(g => g.count === 1).map(g => g.rank).sort((a, b) => b - a);
    return [1, grouped[0].rank, ...kickers];
  }
  return [0, ...ranks];
}
 
function pokerCompareScores(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0, bv = b[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}
 
function pokerBestScore(sevenCards) {
  const combos = pokerCombinations(sevenCards, 5);
  let best = null;
  for (const combo of combos) {
    const score = pokerEval5(combo);
    if (!best || pokerCompareScores(score, best) > 0) best = score;
  }
  return best;
}
 
const HAND_NAMES = ["High Card", "Pair", "Two Pair", "Three of a Kind", "Straight", "Flush", "Full House", "Four of a Kind", "Straight Flush"];
 

const pokerTable = {
  seats: Array.from({ length: POKER_SEATS }, () => null), 
  deck: [],
  community: [],
  stage: "waiting", 
  dealerIndex: -1,
  currentTurnIndex: -1,
  currentBet: 0,
  minRaise: POKER_BIG_BLIND,
  lastAggressorIndex: -1,
  pots: [], 
  handNumber: 0
};
 
function pokerOccupiedSeats() {
  return pokerTable.seats
    .map((s, i) => ({ s, i }))
    .filter(x => x.s && !x.s.sittingOut);
}
 
function pokerActiveHandSeats() {
  return pokerTable.seats
    .map((s, i) => ({ s, i }))
    .filter(x => x.s && x.s.inHand);
}
 
function pokerFindUserSeatIndex(userId) {
  return pokerTable.seats.findIndex(s => s && s.userId === userId);
}
 
function pokerNextOccupiedIndex(fromIndex) {
  const occ = pokerOccupiedSeats().map(x => x.i);
  if (occ.length === 0) return -1;
  let idx = fromIndex;
  for (let n = 0; n < POKER_SEATS; n++) {
    idx = (idx + 1) % POKER_SEATS;
    if (occ.includes(idx)) return idx;
  }
  return -1;
}
 
function pokerNextToActIndex(fromIndex) {
  let idx = fromIndex;
  for (let n = 0; n < POKER_SEATS; n++) {
    idx = (idx + 1) % POKER_SEATS;
    const seat = pokerTable.seats[idx];
    if (seat && seat.inHand && !seat.folded && !seat.allIn) return idx;
  }
  return -1;
}
 
function pokerBroadcastState() {
  pokerOccupiedSeats().forEach(({ s }) => {
    const sockets = userSockets.get(s.userId);
    if (!sockets) return;
    sockets.forEach(sockId => {
      io.to(sockId).emit("pokerState", pokerBuildStateFor(s.userId));
    });
  });


  const seatedIds = new Set(pokerOccupiedSeats().map(({ s }) => s.userId));
  userSockets.forEach((sockets, userId) => {
    if (seatedIds.has(userId)) return;
    sockets.forEach(sockId => {
      io.to(sockId).emit("pokerSpectatorState", pokerBuildStateFor(userId));
    });
  });
}
function pokerBuildStateFor(viewerUserId) {
  return {
    stage: pokerTable.stage,
    community: pokerTable.community,
    currentBet: pokerTable.currentBet,
    minRaise: pokerTable.minRaise,
    currentTurnIndex: pokerTable.currentTurnIndex,
    dealerIndex: pokerTable.dealerIndex,
    pots: pokerTable.pots,
    handNumber: pokerTable.handNumber,
    yourBalance: viewerUserId ? getChipBalance(viewerUserId) : null,
    seats: pokerTable.seats.map((s, i) => {
      if (!s) return null;
      const isMe = s.userId === viewerUserId;
      const showCards = isMe || pokerTable.stage === "showdown";
      return {
        userId: s.userId,
        username: s.username,
        avatar: s.avatar,
        chips: s.chips,
        betThisRound: s.betThisRound,
        totalBet: s.totalBet,
        folded: s.folded,
        allIn: s.allIn,
        inHand: s.inHand,
        sittingOut: s.sittingOut,
        cards: showCards ? s.cards : (s.cards && s.cards.length ? [null, null] : []),
        isTurn: i === pokerTable.currentTurnIndex,
        seatIndex: i
      };
    }),
    yourSeatIndex: viewerUserId ? pokerFindUserSeatIndex(viewerUserId) : -1
  };
}
 
function pokerResetSeatForHand(seat) {
  seat.cards = [];
  seat.folded = false;
  seat.allIn = false;
  seat.betThisRound = 0;
  seat.totalBet = 0;
  seat.actedThisRound = false;
  seat.inHand = !seat.sittingOut && seat.chips > 0;
}
 
function pokerStartHand() {
  const occ = pokerOccupiedSeats();
  if (occ.length < 2) {
    pokerTable.stage = "waiting";
    pokerBroadcastState();
    return;
  }
 
  pokerTable.handNumber++;
  pokerTable.deck = pokerFreshDeck();
  pokerTable.community = [];
  pokerTable.pots = [];
  pokerTable.currentBet = 0;
  pokerTable.minRaise = POKER_BIG_BLIND;
 
  pokerTable.seats.forEach(s => { if (s) pokerResetSeatForHand(s); });
 
  pokerTable.dealerIndex = pokerNextOccupiedIndex(pokerTable.dealerIndex === -1 ? -1 : pokerTable.dealerIndex);
  if (pokerTable.dealerIndex === -1) { pokerTable.stage = "waiting"; pokerBroadcastState(); return; }
 
  const sbIndex = pokerNextOccupiedIndex(pokerTable.dealerIndex);
  const bbIndex = pokerNextOccupiedIndex(sbIndex);
  pokerOccupiedSeats().forEach(({ s }) => {
    s.cards = [pokerTable.deck.pop(), pokerTable.deck.pop()];
  });
 
  
  pokerPostBet(sbIndex, Math.min(POKER_SMALL_BLIND, pokerTable.seats[sbIndex].chips));
  pokerPostBet(bbIndex, Math.min(POKER_BIG_BLIND, pokerTable.seats[bbIndex].chips));
  pokerTable.currentBet = POKER_BIG_BLIND;
  pokerTable.lastAggressorIndex = bbIndex;
 
  pokerTable.stage = "preflop";
  pokerTable.currentTurnIndex = pokerNextToActIndex(bbIndex);
  pokerBroadcastState();
}
 
function pokerPostBet(seatIndex, amount) {
  const seat = pokerTable.seats[seatIndex];
  if (!seat) return;
  amount = Math.min(amount, seat.chips);
  seat.chips -= amount;
  seat.betThisRound += amount;
  seat.totalBet += amount;
  if (seat.chips === 0) seat.allIn = true;
}
 
function pokerBettingRoundComplete() {
  const active = pokerActiveHandSeats().filter(({ s }) => !s.folded && !s.allIn);
  if (active.length === 0) return true;
  return active.every(({ s }) => s.actedThisRound && s.betThisRound === pokerTable.currentBet);
}
 
function pokerCountNonFolded() {
  return pokerActiveHandSeats().filter(({ s }) => !s.folded).length;
}
 
function pokerAdvanceStage() {
  pokerTable.seats.forEach(s => { if (s && s.inHand) { s.betThisRound = 0; s.actedThisRound = false; } });
  pokerTable.currentBet = 0;
  pokerTable.minRaise = POKER_BIG_BLIND;
 
  if (pokerTable.stage === "preflop") {
    pokerTable.deck.pop(); 
    pokerTable.community.push(pokerTable.deck.pop(), pokerTable.deck.pop(), pokerTable.deck.pop());
    pokerTable.stage = "flop";
  } else if (pokerTable.stage === "flop") {
    pokerTable.deck.pop();
    pokerTable.community.push(pokerTable.deck.pop());
    pokerTable.stage = "turn";
  } else if (pokerTable.stage === "turn") {
    pokerTable.deck.pop();
    pokerTable.community.push(pokerTable.deck.pop());
    pokerTable.stage = "river";
  } else if (pokerTable.stage === "river") {
    pokerShowdown();
    return;
  }
 
  if (pokerCountNonFolded() <= 1) { pokerShowdown(); return; }
  const active = pokerActiveHandSeats().filter(({ s }) => !s.folded && !s.allIn);
  if (active.length <= 1) {
    setTimeout(() => pokerAdvanceStage(), 900);
    pokerBroadcastState();
    return;
  }
 
  pokerTable.currentTurnIndex = pokerNextToActIndex(pokerTable.dealerIndex);
  pokerBroadcastState();
}
 
function pokerBuildPots() {
  const contributors = pokerActiveHandSeats().map(({ s, i }) => ({ i, totalBet: s.totalBet, folded: s.folded, userId: s.userId }));
  const levels = [...new Set(contributors.filter(c => c.totalBet > 0).map(c => c.totalBet))].sort((a, b) => a - b);
  const pots = [];
  let prevLevel = 0;
  for (const level of levels) {
    const layerContributors = contributors.filter(c => c.totalBet >= level);
    const amount = (level - prevLevel) * layerContributors.length;
    const eligible = layerContributors.filter(c => !c.folded).map(c => c.userId);
    if (amount > 0) pots.push({ amount, eligibleUserIds: eligible });
    prevLevel = level;
  }
  return pots;
}
 
function pokerShowdown() {
  pokerTable.stage = "showdown";
  const pots = pokerBuildPots();
  pokerTable.pots = pots;

  const nonFolded = pokerActiveHandSeats().filter(({ s }) => !s.folded);
  const winnings = {};

  pots.forEach(pot => {
    const contenders = nonFolded.filter(({ s }) => pot.eligibleUserIds.includes(s.userId));
    if (contenders.length === 0) return;
    let winners = [];
    let bestScore = null;
    contenders.forEach(({ s }) => {
      const seven = [...s.cards, ...pokerTable.community];
      const score = seven.length >= 5 ? pokerBestScore(seven) : [0];
      s._lastScore = score;
      if (!bestScore || pokerCompareScores(score, bestScore) > 0) {
        bestScore = score;
        winners = [s];
      } else if (pokerCompareScores(score, bestScore) === 0) {
        winners.push(s);
      }
    });
    const share = Math.floor(pot.amount / winners.length);
    winners.forEach(w => {
      w.chips += share;
      winnings[w.userId] = (winnings[w.userId] || 0) + share;
    });
  });


  pokerActiveHandSeats().forEach(({ s }) => {
    const won = winnings[s.userId] || 0;
    const net = won - s.totalBet;
    emitToUser(s.userId, "pokerHandResult", {
      folded: s.folded,
      won: won > 0,
      amountWon: won,
      net,
      handName: (!s.folded && s._lastScore) ? HAND_NAMES[s._lastScore[0]] : null
    });
  });

  pokerBroadcastState();

  setTimeout(() => {
    pokerTable.seats.forEach(s => { if (s && s.chips <= 0) { s.sittingOut = true; } });
    pokerStartHand();
  }, 5000);
}
 
function pokerHandleFold(userId) {
  const idx = pokerFindUserSeatIndex(userId);
  const seat = pokerTable.seats[idx];
  if (!seat || idx !== pokerTable.currentTurnIndex) return;
  seat.folded = true;
  seat.actedThisRound = true;
  pokerAfterAction(idx);
}
 
function pokerHandleCheck(userId) {
  const idx = pokerFindUserSeatIndex(userId);
  const seat = pokerTable.seats[idx];
  if (!seat || idx !== pokerTable.currentTurnIndex) return;
  if (seat.betThisRound !== pokerTable.currentBet) return; 
  seat.actedThisRound = true;
  pokerAfterAction(idx);
}
 
function pokerHandleCall(userId) {
  const idx = pokerFindUserSeatIndex(userId);
  const seat = pokerTable.seats[idx];
  if (!seat || idx !== pokerTable.currentTurnIndex) return;
  const toCall = Math.min(pokerTable.currentBet - seat.betThisRound, seat.chips);
  pokerPostBet(idx, toCall);
  seat.actedThisRound = true;
  pokerAfterAction(idx);
}
 
function pokerHandleBetRaise(userId, amount) {
  const idx = pokerFindUserSeatIndex(userId);
  const seat = pokerTable.seats[idx];
  if (!seat || idx !== pokerTable.currentTurnIndex) return;
  amount = Math.floor(Number(amount));
  if (!Number.isFinite(amount) || amount <= 0) return;
 
  const totalTarget = pokerTable.currentBet + amount; 
  const chipsNeeded = Math.min(totalTarget - seat.betThisRound, seat.chips);
  if (chipsNeeded <= 0) return;
 
  pokerPostBet(idx, chipsNeeded);
 
  if (seat.betThisRound > pokerTable.currentBet) {
    pokerTable.minRaise = Math.max(POKER_BIG_BLIND, seat.betThisRound - pokerTable.currentBet);
    pokerTable.currentBet = seat.betThisRound;
    pokerTable.lastAggressorIndex = idx;
    pokerActiveHandSeats().forEach(({ s, i }) => { if (i !== idx && !s.folded && !s.allIn) s.actedThisRound = false; });
  }
  seat.actedThisRound = true;
  pokerAfterAction(idx);
}
 
function pokerAfterAction(actedIndex) {
  if (pokerCountNonFolded() <= 1) { pokerShowdown(); return; }
 
  if (pokerBettingRoundComplete()) {
    pokerAdvanceStage();
    return;
  }
 
  pokerTable.currentTurnIndex = pokerNextToActIndex(actedIndex);
  pokerBroadcastState();
}

const PEPE_HIGHSCORE_FILE = path.join(__dirname, "./data/pepeHighscore.json");
const PEPE_SCORE_RATE_CAP = 8;     
const PEPE_RATE_BUFFER = 1.25;    
const pepeRunStarts = new Map();   

let pepeHighscore = { username: null, userId: null, score: 0, ts: 0 };
function loadPepeHighscore() {
  if (fs.existsSync(PEPE_HIGHSCORE_FILE)) {
    try { return readJsonSafe(PEPE_HIGHSCORE_FILE, { username: null, userId: null, score: 0, ts: 0 }); }
    catch (e) { console.error("❌ pepeHighscore.json load failed", e); }
  }
  return { username: null, userId: null, score: 0, ts: 0 };
}
function savePepeHighscore() {
  writeJsonSync(PEPE_HIGHSCORE_FILE, pepeHighscore);
}
pepeHighscore = loadPepeHighscore();
const PONG_WIDTH = 700;
const PONG_HEIGHT = 420;
const PONG_PADDLE_HEIGHT = 80;
const PONG_PADDLE_WIDTH = 12;
const PONG_PADDLE_MARGIN = 20;
const PONG_BALL_SIZE = 10;
const PONG_WIN_SCORE = 7;
const PONG_TICK_MS = 1000 / 60;
const PONG_XP_REWARD = 10;
const PONG_BASE_BALL_SPEED = 4;
const PONG_MAX_BALL_SPEED = 9;
const PONG_PADDLE_SPEED = 9;

const SLOTS_MAX_BET_CHIPS = 20000;
const SLOTS_REEL_COUNT = 3;
const SLOTS_ANIMATION_MS = 900 + 1150 + 1400; 
const SLOTS_FREE_SPINS_COST = 12;
const SLOTS_FREE_SPINS_COUNT = 10;
const SLOTS_FREE_SPIN_BET = 1
 
const SLOTS_SYMBOLS = [
  { id: "cherry", weight: 32 },
  { id: "lemon",  weight: 26 },
  { id: "bell",   weight: 18 },
  { id: "clover", weight: 12 },
  { id: "star",   weight: 7  },
  { id: "pepe",   weight: 4  },
  { id: "seven",  weight: 1  },
];
 

const SLOTS_PAYOUTS = {
  cherry: 13,
  lemon:  18,
  bell:   27,
  clover: 44,
  star:   90,
  pepe:   225,
  seven:  450,
};


const slotsFreeSpinSessions = new Map(); 

function slotsFreeSpinsState(userId) {
  const session = slotsFreeSpinSessions.get(userId);
  return {
    active: !!session,
    remaining: session ? session.remaining : 0,
    account: session ? session.account : null,
    cost: SLOTS_FREE_SPINS_COST,
    count: SLOTS_FREE_SPINS_COUNT,
    fixedBet: SLOTS_FREE_SPIN_BET
  };
}
 

const SLOTS_HOUSE_EDGE = 0.96;
 
function slotsPickSymbol() {
  const totalWeight = SLOTS_SYMBOLS.reduce((s, sym) => s + sym.weight, 0);
  const SCALE = 1000;
  const roll = crypto.randomInt(Math.round(totalWeight * SCALE)) / SCALE;
  let acc = 0;
  for (const sym of SLOTS_SYMBOLS) {
    acc += sym.weight;
    if (roll < acc) return sym.id;
  }
  return SLOTS_SYMBOLS[SLOTS_SYMBOLS.length - 1].id;
}
 
function slotsSpinReels() {
  const reels = [];
  for (let i = 0; i < SLOTS_REEL_COUNT; i++) reels.push(slotsPickSymbol());
  return reels;
}
 
function slotsEvaluate(reels, betChips) {
  const allSame = reels.every((r) => r === reels[0]);
  if (!allSame) {
    return { multiplier: 0, payoutChips: 0 };
  }
  const baseMult = SLOTS_PAYOUTS[reels[0]] || 0;
  const multiplier = Math.round(baseMult * SLOTS_HOUSE_EDGE * 100) / 100;
  const payoutChips = Math.floor(betChips * multiplier);
  return { multiplier, payoutChips };
}
 

let pongQueue = [];             
const pongRooms = new Map();     
const pongUserRoom = new Map(); 
 
function pongMakeRoomId() {
  return "pong_" + crypto.randomUUID();
}
 
function pongGetUserInfo(userId) {
  const online = onlineUsers.get(userId);
  const db = allUsers.get(userId);
  return {
    userId,
    username: online?.username || db?.username || "Anonymous",
    avatar: online?.avatar || db?.avatar || "/avatars/default1.png"
  };
}
 
function pongResetBall(room) {
  room.ball = { x: PONG_WIDTH / 2, y: PONG_HEIGHT / 2, vx: 0, vy: 0 };
}
 

function pongPrepareServe(room, serverUserId) {
  room.status = "serving";
  room.serverUserId = serverUserId;
  pongResetBall(room);
}
 

function pongServeBall(room, serverUserId) {
  if (room.status !== "serving") return false;
  if (room.serverUserId !== serverUserId) return false;

  const server = room.players.find(p => p.userId === serverUserId);
  const towardsRight = server.side === "left";

  room.status = "launching"; 
  setTimeout(() => {
    if (room.status !== "launching") return; 
    room.ball.vx = (towardsRight ? 1 : -1) * PONG_BASE_BALL_SPEED;
    room.ball.vy = (crypto.randomInt(2) === 0 ? -1 : 1) * (PONG_BASE_BALL_SPEED * 0.5);
    room.status = "playing";
    pongBroadcastState(room);
  }, 500); 

  return true;
}
 
function pongCreateRoom(userIdA, userIdB) {
  const roomId = pongMakeRoomId();
  const room = {
    id: roomId,
    players: [
      { ...pongGetUserInfo(userIdA), side: "left", y: PONG_HEIGHT / 2 - PONG_PADDLE_HEIGHT / 2, score: 0, keys: { up: false, down: false } },
      { ...pongGetUserInfo(userIdB), side: "right", y: PONG_HEIGHT / 2 - PONG_PADDLE_HEIGHT / 2, score: 0, keys: { up: false, down: false } }
    ],
    ball: null,
    status: "serving", 
    serverUserId: null,
    interval: null,
    lastScorer: null
  };
 
  const openingServer = crypto.randomInt(2) === 0 ? userIdA : userIdB;
  pongPrepareServe(room, openingServer);
 
  pongRooms.set(roomId, room);
  pongUserRoom.set(userIdA, roomId);
  pongUserRoom.set(userIdB, roomId);
 
  room.interval = setInterval(() => pongTick(room), PONG_TICK_MS);
 
  room.players.forEach((p, idx) => {
    emitToUser(p.userId, "pongMatchFound", {
      roomId,
      yourUserId: p.userId,
      yourSide: p.side,
      opponent: room.players[1 - idx]
    });
  });
 
  console.log(`🏓 Pong match started: ${room.players[0].username} vs ${room.players[1].username}`);
  return room;
}
 
function pongBuildState(room) {
  return {
    roomId: room.id,
    status: room.status,
    serverUserId: room.serverUserId,
    ball: room.ball,
    players: room.players.map(p => ({
      userId: p.userId,
      username: p.username,
      avatar: p.avatar,
      side: p.side,
      y: p.y,
      score: p.score
    })),
    width: PONG_WIDTH,
    height: PONG_HEIGHT,
    paddleHeight: PONG_PADDLE_HEIGHT,
    paddleWidth: PONG_PADDLE_WIDTH,
    paddleMargin: PONG_PADDLE_MARGIN,
    ballSize: PONG_BALL_SIZE,
    winScore: PONG_WIN_SCORE
  };
}
 
function pongBroadcastState(room) {
  const state = pongBuildState(room);
  room.players.forEach(p => emitToUser(p.userId, "pongState", state));
}
 
function pongTick(room) {
  if (room.status === "over") return;
  room.players.forEach(p => {
    if (p.keys.up) p.y -= PONG_PADDLE_SPEED;
    if (p.keys.down) p.y += PONG_PADDLE_SPEED;
    p.y = Math.max(0, Math.min(PONG_HEIGHT - PONG_PADDLE_HEIGHT, p.y));
  });
 
  if (room.status !== "playing") {
    pongBroadcastState(room);
    return;
  }
 
  const ball = room.ball;
  ball.x += ball.vx;
  ball.y += ball.vy;
 
 
  if (ball.y - PONG_BALL_SIZE / 2 <= 0) {
    ball.y = PONG_BALL_SIZE / 2;
    ball.vy *= -1;
  } else if (ball.y + PONG_BALL_SIZE / 2 >= PONG_HEIGHT) {
    ball.y = PONG_HEIGHT - PONG_BALL_SIZE / 2;
    ball.vy *= -1;
  }
 
  const left = room.players.find(p => p.side === "left");
  const right = room.players.find(p => p.side === "right");
 
 
  const leftPaddleX = PONG_PADDLE_MARGIN;
  if (
    ball.vx < 0 &&
    ball.x - PONG_BALL_SIZE / 2 <= leftPaddleX + PONG_PADDLE_WIDTH &&
    ball.x - PONG_BALL_SIZE / 2 >= leftPaddleX &&
    ball.y >= left.y &&
    ball.y <= left.y + PONG_PADDLE_HEIGHT
  ) {
    const hitPos = (ball.y - (left.y + PONG_PADDLE_HEIGHT / 2)) / (PONG_PADDLE_HEIGHT / 2); 
    const speed = Math.min(PONG_MAX_BALL_SPEED, Math.hypot(ball.vx, ball.vy) * 1.06);
    const angle = hitPos * (Math.PI / 3); 
    ball.vx = Math.abs(speed * Math.cos(angle));
    ball.vy = speed * Math.sin(angle);
    ball.x = leftPaddleX + PONG_PADDLE_WIDTH + PONG_BALL_SIZE / 2;
  }
 
 
  const rightPaddleX = PONG_WIDTH - PONG_PADDLE_MARGIN - PONG_PADDLE_WIDTH;
  if (
    ball.vx > 0 &&
    ball.x + PONG_BALL_SIZE / 2 >= rightPaddleX &&
    ball.x + PONG_BALL_SIZE / 2 <= rightPaddleX + PONG_PADDLE_WIDTH &&
    ball.y >= right.y &&
    ball.y <= right.y + PONG_PADDLE_HEIGHT
  ) {
    const hitPos = (ball.y - (right.y + PONG_PADDLE_HEIGHT / 2)) / (PONG_PADDLE_HEIGHT / 2);
    const speed = Math.min(PONG_MAX_BALL_SPEED, Math.hypot(ball.vx, ball.vy) * 1.06);
    const angle = hitPos * (Math.PI / 3);
    ball.vx = -Math.abs(speed * Math.cos(angle));
    ball.vy = speed * Math.sin(angle);
    ball.x = rightPaddleX - PONG_BALL_SIZE / 2;
  }
 
 
  if (ball.x < -PONG_BALL_SIZE) {
    right.score++;
    room.lastScorer = right.userId;
    pongAfterScore(room, "right");
  } else if (ball.x > PONG_WIDTH + PONG_BALL_SIZE) {
    left.score++;
    room.lastScorer = left.userId;
    pongAfterScore(room, "left");
  }
 
  pongBroadcastState(room);
}
 
function pongAfterScore(room, scoredSide) {
  const winner = room.players.find(p => p.score >= PONG_WIN_SCORE);
  if (winner) {
    pongEndRoom(room, winner);
    return;
  }
  
  const concedingSide = scoredSide === "left" ? "right" : "left";
  const nextServer = room.players.find(p => p.side === concedingSide);
  pongPrepareServe(room, nextServer.userId);
  pongBroadcastState(room);
}
 
function pongEndRoom(room, winner) {
  room.status = "over";
  clearInterval(room.interval);
  room.interval = null;
  const loser = room.players.find(p => p.userId !== winner.userId);
  room.players.forEach(p => {
    emitToUser(p.userId, "pongGameOver", {
      winnerId: winner.userId,
      winnerUsername: winner.username,
      youWon: p.userId === winner.userId,
      finalScore: { left: room.players.find(x => x.side === "left").score, right: room.players.find(x => x.side === "right").score },
      xpAwarded: PONG_XP_REWARD
    });
    pongUserRoom.delete(p.userId);
  });
 
  console.log(`🏓 Pong match over: ${winner.username} beat ${loser?.username || "?"} (+${PONG_XP_REWARD} XP)`);
 
  
  setTimeout(() => pongRooms.delete(room.id), 10000);
}
 
function pongHandleLeave(userId, reason = "left") {
  pongQueue = pongQueue.filter(id => id !== userId);
  const roomId = pongUserRoom.get(userId);
  if (!roomId) return;
  const room = pongRooms.get(roomId);
  if (!room || room.status !== "playing") return;
 
  const winner = room.players.find(p => p.userId !== userId);
  if (winner) {
    pongEndRoom(room, winner);
  }
}


const DICE_LEADERBOARD_FILE = path.join(__dirname, "./data/diceLeaderboard.json");
const DICE_LEADERBOARD_TOP_N = 10;
let diceLeaderboard = new Map(); 

function diceLoadLeaderboard() {
  if (fs.existsSync(DICE_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(DICE_LEADERBOARD_FILE, {});
      diceLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded dice leaderboard (${diceLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ diceLeaderboard.json load failed", e);
    }
  }
}
function diceSaveLeaderboard() {
  try {
    writeJsonSync(DICE_LEADERBOARD_FILE, Object.fromEntries(diceLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save diceLeaderboard.json:", e);
  }
}
diceLoadLeaderboard();

function diceRecordWin(userId, payoutChips) {
  const current = diceLeaderboard.get(userId) || 0;
  if (payoutChips > current) {
    diceLeaderboard.set(userId, payoutChips);
    diceSaveLeaderboard();
    return true;
  }
  return false;
}

function diceBuildLeaderboardPayload() {
  const leaders = Array.from(diceLeaderboard.entries())
    .map(([userId, payout]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        payout
      };
    })
    .sort((a, b) => b.payout - a.payout)
    .slice(0, DICE_LEADERBOARD_TOP_N);
  return { leaders };
}
function diceBroadcastLeaderboard() {
  io.emit("diceLeaderboardState", diceBuildLeaderboardPayload());
}
function diceBroadcastRecentBet(entry) {
  io.emit("diceRecentBet", entry);
}


const PLINKO_LEADERBOARD_FILE = path.join(__dirname, "./data/plinkoLeaderboard.json");
const PLINKO_LEADERBOARD_TOP_N = 10;
let plinkoLeaderboard = new Map(); 

function plinkoLoadLeaderboard() {
  if (fs.existsSync(PLINKO_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(PLINKO_LEADERBOARD_FILE, {});
      plinkoLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded plinko leaderboard (${plinkoLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ plinkoLeaderboard.json load failed", e);
    }
  }
}
function plinkoSaveLeaderboard() {
  try {
    writeJsonSync(PLINKO_LEADERBOARD_FILE, Object.fromEntries(plinkoLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save plinkoLeaderboard.json:", e);
  }
}
plinkoLoadLeaderboard();

function plinkoRecordWin(userId, payoutChips, multiplier) {
  const current = plinkoLeaderboard.get(userId);
  if (!current || payoutChips > current.payout) {
    plinkoLeaderboard.set(userId, { payout: payoutChips, multiplier, ts: Date.now() });
    plinkoSaveLeaderboard();
    return true;
  }
  return false;
}

function plinkoBuildLeaderboardPayload() {
  const leaders = Array.from(plinkoLeaderboard.entries())
    .map(([userId, entry]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        payout: entry.payout,
        multiplier: entry.multiplier
      };
    })
    .sort((a, b) => b.payout - a.payout)
    .slice(0, PLINKO_LEADERBOARD_TOP_N);
  return { leaders };
}
function plinkoBroadcastLeaderboard() {
  io.emit("plinkoLeaderboardState", plinkoBuildLeaderboardPayload());
}


function plinkoBroadcastRecentBet(entry) {
  io.emit("plinkoRecentBet", entry);
}

const AVIA_LEADERBOARD_FILE = path.join(__dirname, "./data/aviaLeaderboard.json");
const AVIA_LEADERBOARD_TOP_N = 10;
let aviaLeaderboard = new Map();
 
function aviaLoadLeaderboard() {
  if (fs.existsSync(AVIA_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(AVIA_LEADERBOARD_FILE, {});
      aviaLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded avia leaderboard (${aviaLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ aviaLeaderboard.json load failed", e);
    }
  }
}
function aviaSaveLeaderboard() {
  try {
    writeJsonSync(AVIA_LEADERBOARD_FILE, Object.fromEntries(aviaLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save aviaLeaderboard.json:", e);
  }
}
aviaLoadLeaderboard();
function aviaRecordResult(userId, multiplier, payoutChips) {
  const current = aviaLeaderboard.get(userId);
  if (!current || multiplier > current.multiplier) {
    aviaLeaderboard.set(userId, { multiplier, payout: payoutChips, ts: Date.now() });
    aviaSaveLeaderboard();
    return true;
  }
  return false;
}
 
function aviaBuildLeaderboardPayload() {
  return Array.from(aviaLeaderboard.entries())
    .map(([userId, entry]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        name: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        multiplier: entry.multiplier,
        payout: entry.payout
      };
    })
    .sort((a, b) => b.multiplier - a.multiplier)
    .slice(0, AVIA_LEADERBOARD_TOP_N);
}
 
function aviaBroadcastLeaderboard() {
  io.emit("aviaLeaderboard", aviaBuildLeaderboardPayload());
}


const AVIA_TRACK_LENGTH = 1000;       
const AVIA_MAX_BET_CHIPS = 20000;
const AVIA_HOUSE_EDGE = 0.97;
const AVIA_FAIR_LAMBDA = 0.008;
const AVIA_SPEEDS = {
  cruise: { label: "Cruise", unitsPerSec: 45,  lambda: AVIA_FAIR_LAMBDA, emoji: "🐢" },
  steady: { label: "Steady", unitsPerSec: 75,  lambda: AVIA_FAIR_LAMBDA, emoji: "🚶" },
  fast:   { label: "Fast",   unitsPerSec: 115, lambda: AVIA_FAIR_LAMBDA, emoji: "💨" },
  turbo:  { label: "Turbo",  unitsPerSec: 170, lambda: AVIA_FAIR_LAMBDA, emoji: "⚡" },
};
const AVIA_STAR_VALUES = [
  { v: 0.2, w: 20 }, { v: 0.3, w: 18 }, { v: 0.5, w: 16 }, { v: 0.8, w: 12 }, { v: 1, w: 10 },
  { v: 1.5, w: 9 }, { v: 2, w: 8 }, { v: 3, w: 6 }, { v: 4, w: 5 }, { v: 5, w: 4 },
  { v: 7, w: 3 }, { v: 10, w: 2 }, { v: 15, w: 1 }, { v: 25, w: 0.5 }, { v: 50, w: 0.2 },
];
 
const aviaSessions = new Map(); 
 
function aviaPickStarValue() {
  const total = AVIA_STAR_VALUES.reduce((s, x) => s + x.w, 0);
  const SCALE = 1000;
  const roll = crypto.randomInt(Math.round(total * SCALE)) / SCALE;
  let acc = 0;
  for (const s of AVIA_STAR_VALUES) {
    acc += s.w;
    if (roll < acc) return s.v;
  }
  return AVIA_STAR_VALUES[AVIA_STAR_VALUES.length - 1].v;
}
 
function aviaGenerateStars(trackLength) {
  const count = 8 + crypto.randomInt(3); 
  const segment = (trackLength - 160) / count;
  const stars = [];
  for (let i = 0; i < count; i++) {
    const base = 100 + i * segment;
    const jitter = crypto.randomInt(Math.max(1, Math.floor(segment * 0.6)));
    const distance = Math.round(base + jitter);
    stars.push({ distance, value: aviaPickStarValue() });
  }
  return stars.sort((a, b) => a.distance - b.distance);
}
 
function aviaGenerateCrashDistance(lambda) {
  const r = Math.min(crypto.randomInt(0, 1000000) / 1000000, 0.999999);
  return -Math.log(1 - r) / lambda;
}
 
function aviaMultiplierAt(stars, distance) {
  let mult = 1;
  for (const s of stars) {
    if (s.distance <= distance) mult += s.value;
  }
  return Math.round(mult * AVIA_HOUSE_EDGE * 100) / 100;
}
 
function aviaClearTimer(session) {
  if (session && session.timer) {
    clearTimeout(session.timer);
    session.timer = null;
  }
}
 
function aviaResolveEnd(userId) {
  const session = aviaSessions.get(userId);
  if (!session || !session.active) return;
 
  const endDistance = Math.min(session.crashDistance, AVIA_TRACK_LENGTH);
 
  if (session.crashDistance >= AVIA_TRACK_LENGTH) {
    const multiplier = aviaMultiplierAt(session.stars, AVIA_TRACK_LENGTH);
    const payoutChips = Math.floor(session.betChips * multiplier);
 
    if (session.useBonus) creditBonusWin(userId, payoutChips);
    else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
 
    emitToUser(userId, "aviaFullClear", {
      multiplier,
      payoutChips,
      account: session.useBonus ? "bonus" : "normal",
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });

    if (aviaRecordResult(userId, multiplier, payoutChips)) aviaBroadcastLeaderboard();

  
 
    console.log(`🏆 Avia full clear: ${onlineUsers.get(userId)?.username || userId} landed at ${multiplier.toFixed(2)}x -> ${payoutChips}`);
  } else {
    const multiplierAtCrash = aviaMultiplierAt(session.stars, endDistance);
    emitToUser(userId, "aviaCrashed", {
      crashDistance: endDistance,
      multiplierAtCrash,
      betChips: session.betChips
    });
    console.log(`💥 Avia crash: ${onlineUsers.get(userId)?.username || userId} went down at distance ${endDistance.toFixed(0)} (would've been ${multiplierAtCrash.toFixed(2)}x)`);
  }
 
  session.active = false;
  aviaSessions.delete(userId);
}

const wgClickHistory = new Map();
const WG_CLICK_HISTORY_MAX = 50;
const WG_AUTOCLICK_INTERVAL_THRESHOLD_MS = 120; 
const WG_AUTOCLICK_VARIANCE_THRESHOLD = 15;  
const AS_ROUND_GAP_MS = 8000;    
const AS_GROWTH_RATE = 0.17;      
const AS_HOUSE_EDGE = 0.97;         
const AS_MAX_BET_CHIPS = 20000;
const AS_POST_CRASH_DELAY_MS = 3000; 
const AS_LEADERBOARD_FILE = path.join(__dirname, "./data/airstrikeLeaderboard.json");
const AS_LEADERBOARD_TOP_N = 10;
 
let airstrikeLeaderboard = new Map(); 
 
function asLoadLeaderboard() {
  if (fs.existsSync(AS_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(AS_LEADERBOARD_FILE, {});
      airstrikeLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded airstrike leaderboard (${airstrikeLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ airstrikeLeaderboard.json load failed", e);
    }
  }
}
function asSaveLeaderboard() {
  try {
    writeJsonSync(AS_LEADERBOARD_FILE, Object.fromEntries(airstrikeLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save airstrikeLeaderboard.json:", e);
  }
}
asLoadLeaderboard();
 
function asRecordMultiplier(userId, multiplier) {
  const current = airstrikeLeaderboard.get(userId) || 0;
  if (multiplier > current) {
    airstrikeLeaderboard.set(userId, multiplier);
    asSaveLeaderboard();
    return true;
  }
  return false;
}
 
function asBuildLeaderboardPayload() {
  const entries = Array.from(airstrikeLeaderboard.entries())
    .map(([userId, mult]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        multiplier: mult
      };
    })
    .sort((a, b) => b.multiplier - a.multiplier)
    .slice(0, AS_LEADERBOARD_TOP_N);
  return { leaders: entries };
}
function asBroadcastLeaderboard() {
  io.emit("airstrikeLeaderboardState", asBuildLeaderboardPayload());
}
 
const airstrikeRound = {
  state: "waiting",      
  roundId: 0,
  crashPoint: 1,
  startedAt: 0,
  countdownEndsAt: Date.now() + AS_ROUND_GAP_MS,
  bets: new Map(),       
  timer: null,
  liveInterval: null
};
 
function asGenerateCrashPoint() {
  const r = crypto.randomInt(0, 1000000) / 1000000;
  if (r < 0.03) return 1.00; 
  const raw = AS_HOUSE_EDGE / (1 - r);
  return Math.max(1.00, Math.floor(raw * 100) / 100);
}
 
function asCurrentMultiplier() {
  if (airstrikeRound.state === "crashed") return airstrikeRound.crashPoint;
  if (airstrikeRound.state !== "flying") return 1;
  const elapsed = (Date.now() - airstrikeRound.startedAt) / 1000;
  const growth = Math.pow(Math.E, elapsed * AS_GROWTH_RATE);
  return Math.min(Math.round(growth * 100) / 100, airstrikeRound.crashPoint);
}
 
function asBuildStateFor(userId) {
  const myBet = userId ? airstrikeRound.bets.get(userId) : null;
  return {
    state: airstrikeRound.state,
    roundId: airstrikeRound.roundId,
    multiplier: asCurrentMultiplier(),
    countdownMsLeft: airstrikeRound.state === "waiting" ? Math.max(0, airstrikeRound.countdownEndsAt - Date.now()) : 0,
    crashPoint: airstrikeRound.state === "crashed" ? airstrikeRound.crashPoint : null,
    balance: userId ? getChipBalance(userId) : null,
    bonusBalance: userId ? getBonusBalance(userId) : null,
    yourBet: myBet ? { amount: myBet.amount, cashedOutAt: myBet.cashedOutAt, useBonus: myBet.useBonus } : null,
    players: Array.from(airstrikeRound.bets.values()).map(b => ({
      username: b.username,
      avatar: b.avatar,
      amount: b.amount,
      cashedOutAt: b.cashedOutAt
    }))
  };
}
 
function asBroadcastState() {
  io.sockets.sockets.forEach(sock => {
    if (!sock.userId || sock.isBot) return;
    sock.emit("airstrikeState", asBuildStateFor(sock.userId));
  });
}
 
function asStartCountdown() {
  airstrikeRound.state = "waiting";
  airstrikeRound.bets.clear();
  airstrikeRound.countdownEndsAt = Date.now() + AS_ROUND_GAP_MS;
  asBroadcastState();
 
  clearTimeout(airstrikeRound.timer);
  airstrikeRound.timer = setTimeout(asStartFlight, AS_ROUND_GAP_MS);
}
 
function asStartFlight() {
  airstrikeRound.roundId++;
  airstrikeRound.crashPoint = asGenerateCrashPoint();
  airstrikeRound.startedAt = Date.now();
  airstrikeRound.state = "flying";
  asBroadcastState();
  const neededSeconds = Math.log(Math.max(airstrikeRound.crashPoint, 1.0001)) / AS_GROWTH_RATE;
  const flightMs = Math.max(300, neededSeconds * 1000);
 
  clearTimeout(airstrikeRound.timer);
  airstrikeRound.timer = setTimeout(asTriggerCrash, flightMs);
 
  clearInterval(airstrikeRound.liveInterval);
  airstrikeRound.liveInterval = setInterval(() => {
    if (airstrikeRound.state !== "flying") {
      clearInterval(airstrikeRound.liveInterval);
      return;
    }
    asBroadcastState();
  }, 150);
 
  
}
 
function asTriggerCrash() {
  airstrikeRound.state = "crashed";
  clearInterval(airstrikeRound.liveInterval);
 
  let leaderboardChanged = false;
  airstrikeRound.bets.forEach((bet, userId) => {
    if (bet.cashedOutAt) {
      if (asRecordMultiplier(userId, bet.cashedOutAt)) leaderboardChanged = true;
    }
  });
  if (leaderboardChanged) asBroadcastLeaderboard();
 
  asBroadcastState();
  
 
  clearTimeout(airstrikeRound.timer);
  airstrikeRound.timer = setTimeout(asStartCountdown, AS_POST_CRASH_DELAY_MS);
}
 

asStartCountdown();

const CHICKEN_MAX_BET_CHIPS = 20000;
const CHICKEN_HOUSE_EDGE = 0.97;

const CHICKEN_DIFFICULTIES = {
  easy:   { lanes: 24, start: 1.02, growth: 1.055 },
  medium: { lanes: 20, start: 1.08, growth: 1.13 },
  hard:   { lanes: 16, start: 1.20, growth: 1.24 },
};

function chickenBuildMults(cfg) {
  const arr = [];
  let m = cfg.start;
  for (let i = 0; i < cfg.lanes; i++) {
    arr.push(Math.round(m * 100) / 100);
    m *= cfg.growth;
  }
  return arr;
}


const CHICKEN_TABLES = {};
Object.entries(CHICKEN_DIFFICULTIES).forEach(([key, cfg]) => {
  const mults = chickenBuildMults(cfg);
  const survival = mults.map((m, i) => {
    const prev = i === 0 ? 1 : mults[i - 1];
    const ratio = m / prev;
    return Math.min(0.999, CHICKEN_HOUSE_EDGE / ratio);
  });
  CHICKEN_TABLES[key] = { cfg, mults, survival };
});

function chickenRollSurvives(chance) {
  const roll = crypto.randomInt(0, 1000000) / 1000000;
  return roll < chance;
}

const CHICKEN_LEADERBOARD_FILE = path.join(__dirname, "./data/chickenLeaderboard.json");
const CHICKEN_LEADERBOARD_TOP_N = 10;
let chickenLeaderboard = new Map();

function chickenLoadLeaderboard() {
  if (fs.existsSync(CHICKEN_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(CHICKEN_LEADERBOARD_FILE, {});
      chickenLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded chicken leaderboard (${chickenLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ chickenLeaderboard.json load failed", e);
    }
  }
}
function chickenSaveLeaderboard() {
  try {
    writeJsonSync(CHICKEN_LEADERBOARD_FILE, Object.fromEntries(chickenLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save chickenLeaderboard.json:", e);
  }
}
chickenLoadLeaderboard();

function chickenRecordResult(userId, multiplier, payoutChips) {
  const current = chickenLeaderboard.get(userId);
  if (!current || payoutChips > current.payout) {
    chickenLeaderboard.set(userId, { multiplier, payout: payoutChips, ts: Date.now() });
    chickenSaveLeaderboard();
    return true;
  }
  return false;
}

function chickenBuildLeaderboardPayload() {
  const leaders = Array.from(chickenLeaderboard.entries())
    .map(([userId, entry]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        multiplier: entry.multiplier,
        payout: entry.payout
      };
    })
    .sort((a, b) => b.payout - a.payout)
    .slice(0, CHICKEN_LEADERBOARD_TOP_N);
  return { leaders };
}
function chickenBroadcastLeaderboard() {
  io.emit("chickenLeaderboardState", chickenBuildLeaderboardPayload());
}
function chickenBroadcastRecentBet(entry) {
  io.emit("chickenRecentBet", entry);
}

const WG_POT_COUNT = 3;
const WG_GROW_MS = 60 * 60 * 1000;           
const WG_WATER_INTERVAL_MS = 15 * 60 * 1000;
const WG_DEATH_GRACE_MS = 10 * 60 * 1000;  
const WG_HARVEST_XP = 100;
const WG_LEADERBOARD_FILE = path.join(__dirname, "./data/weedLeaderboard.json");
const WG_LEADERBOARD_TOP_N = 10;
const WG_FERTILIZER_COST_CHIPS = 1;            
const WG_FERTILIZER_REDUCTION_MS = 6 * 60 * 1000;
const WG_FERTILIZER_MAX_PER_POT = 5; 
const WG_SEED_COST_CHIPS = 2;
const WG_STRAINS = {
  ditch: {
    id: "ditch",
    name: "Ditch Weed",
    growMs: 30 * 60 * 1000,
    harvestXp: 50,
    seedCostChips: 0
  },
  kush: {
    id: "kush",
    name: "OG Kush",
    growMs: 60 * 60 * 1000,
    harvestXp: 160,
    seedCostChips: 2
  },
  lights: {
    id: "lights",
    name: "Northern Lights",
    growMs: 120 * 60 * 1000,
    harvestXp: 260,
    seedCostChips: 4
  }
};
const WG_DEFAULT_STRAIN = "kush";

function wgEnsureSeedField(user) {
  if (!user.seedsOwned || typeof user.seedsOwned !== "object") {
    user.seedsOwned = { ditch: 0, kush: 0, lights: 0 };
  }
  Object.keys(WG_STRAINS).forEach(id => {
    if (user.seedsOwned[id] === undefined) user.seedsOwned[id] = 0;
  });
  return user;
}

function wgCanGrowDitch(userId) {
  const dbUser = allUsers.get(userId);
  if (!dbUser) return false;
  const level = dbUser.level || 1;
  const bonusChips = getBonusBalance(userId);
  return level === 1 && bonusChips === 0;
}

function wgGetSeedsOwned(userId, strainId) {
  const user = allUsers.get(userId);
  if (!user) return 0;
  wgEnsureSeedField(user);
  return user.seedsOwned[strainId] || 0;
}

function wgBuildStoreStatePayload(userId) {
  const user = allUsers.get(userId);
  wgEnsureSeedField(user);
  return {
    bags: wgGetFertilizerBags(userId),
    seeds: { ...user.seedsOwned },
    strains: Object.values(WG_STRAINS).map(s => ({
      id: s.id,
      name: s.name,
      growMinutes: s.growMs / 60000,
      harvestXp: s.harvestXp,
      harvestChips: s.harvestXp / BJ_XP_PER_CHIP,
      seedCostChips: s.seedCostChips
    })),
    balance: getChipBalance(userId),
    costs: {
      fertilizer: WG_FERTILIZER_COST_CHIPS
    },
    reductionMinutes: WG_FERTILIZER_REDUCTION_MS / 60000,
    maxPerPot: WG_FERTILIZER_MAX_PER_POT
  };
}

function wgEnsureFertilizerField(user) {
  if (user.fertilizerBags === undefined) user.fertilizerBags = 0;
  return user;
}

function wgGetFertilizerBags(userId) {
  const user = allUsers.get(userId);
  if (!user) return 0;
  wgEnsureFertilizerField(user);
  return user.fertilizerBags;
}
function wgRandomWaterInterval() {
  return WG_WATER_INTERVAL_MS;
}
let weedLeaderboard = new Map();

function wgLoadLeaderboard() {
  if (fs.existsSync(WG_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(WG_LEADERBOARD_FILE, {});
      weedLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded weed grow leaderboard (${weedLeaderboard.size} growers)`);
    } catch (e) {
      console.error("❌ weedLeaderboard.json load failed", e);
    }
  }
}
function wgSaveLeaderboard() {
  try {
    writeJsonSync(WG_LEADERBOARD_FILE, Object.fromEntries(weedLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save weedLeaderboard.json:", e);
  }
}
wgLoadLeaderboard();

function wgRecordHarvest(userId) {
  weedLeaderboard.set(userId, (weedLeaderboard.get(userId) || 0) + 1);
  wgSaveLeaderboard();
}

function wgBuildLeaderboardPayload() {
  const entries = Array.from(weedLeaderboard.entries())
    .map(([userId, count]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        count
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, WG_LEADERBOARD_TOP_N);
  return { leaders: entries };
}
function wgBroadcastLeaderboard() {
  io.emit("weedLeaderboardState", wgBuildLeaderboardPayload());
}

const weedGardens = new Map();

function wgEmptyPot() {
  return {
    stage: "empty",
    strainId: null,
    growMs: null,
    harvestXp: null,
    plantedAt: null,
    wateredAt: null,
    nextWaterDueAt: null,
    wilted: false,
    wiltedAt: null,
    growAccumMs: 0,
    growSince: null,
    fertilizerCount: 0,
    timer: null
  };
}

function wgGetGarden(userId) {
  let garden = weedGardens.get(userId);
  if (!garden) {
    garden = Array.from({ length: WG_POT_COUNT }, () => wgEmptyPot());
    weedGardens.set(userId, garden);
  }
  return garden;
}


function wgProgress(pot, now = Date.now()) {
  if (!pot || pot.stage === "empty") return 0;
  const growMs = pot.growMs || WG_GROW_MS; 
  const activeMs = pot.growAccumMs + (pot.wilted ? 0 : Math.max(0, now - pot.growSince));
  return Math.min(1, activeMs / growMs);
}

function wgSerializePot(pot) {
  if (!pot || pot.stage === "empty") return { stage: "empty" };
  const now = Date.now();
  const growMs = pot.growMs || WG_GROW_MS;
  const progress = wgProgress(pot, now);
  const stage = progress >= 1 ? "ready" : "growing";
  const needsWater = stage !== "ready" && !pot.wilted && pot.nextWaterDueAt !== null && now >= pot.nextWaterDueAt;

  return {
    stage,
    strainId: pot.strainId || WG_DEFAULT_STRAIN,
    strainName: (WG_STRAINS[pot.strainId] || WG_STRAINS[WG_DEFAULT_STRAIN]).name,
    plantedAt: pot.plantedAt,
    progress,
    needsWater,
    wilted: !!pot.wilted,
    deathInMs: pot.wilted ? Math.max(0, (pot.wiltedAt + WG_DEATH_GRACE_MS) - now) : null,
    growMsLeft: stage === "ready" ? 0 : Math.max(0, growMs - (pot.growAccumMs + (pot.wilted ? 0 : Math.max(0, now - pot.growSince)))),
    fertilizerCount: pot.fertilizerCount || 0,
    fertilizerMax: WG_FERTILIZER_MAX_PER_POT
  };
}


const WG_GARDENS_FILE = path.join(__dirname, "./data/weedGardens.json");

const gardensSaver = createSaver(WG_GARDENS_FILE, () => {
  const obj = {};
  weedGardens.forEach((garden, userId) => {
    obj[userId] = garden.map(pot => {
      if (!pot || pot.stage === "empty") return { stage: "empty" };
      const { timer, ...rest } = pot;
      return rest;
    });
  });
  return obj;
}, 1000);

function wgSaveGardens() {
  gardensSaver.save();
}

function wgLoadGardens() {
  if (!fs.existsSync(WG_GARDENS_FILE)) return;
  try {
    const data = readJsonSafe(WG_GARDENS_FILE, {});
    Object.entries(data).forEach(([userId, pots]) => {
      const garden = pots.map(p => {
        if (!p || p.stage === "empty") return wgEmptyPot();
        return { ...p, timer: null };
      });
      weedGardens.set(userId, garden);
    });
    console.log(`✅ Loaded weed gardens for ${weedGardens.size} users`);
  } catch (e) {
    console.error("❌ weedGardens.json load failed", e);
  }
}

function wgRearmAllTimers() {
  weedGardens.forEach((garden, userId) => {
    garden.forEach((pot, idx) => {
      if (pot && pot.stage !== "empty") {
        wgScheduleNext(userId, idx, pot);
      }
    });
  });
}

wgLoadGardens();
wgRearmAllTimers();

function wgBroadcastState(userId) {
  const garden = wgGetGarden(userId);
  emitToUser(userId, "weedState", { pots: garden.map(wgSerializePot) });
}

function wgClearTimer(pot) {
  if (pot && pot.timer) {
    clearTimeout(pot.timer);
    pot.timer = null;
  }
}


function wgScheduleNext(userId, potIndex, pot) {
  wgClearTimer(pot);
  if (!pot || pot.stage === "empty") return;

  const now = Date.now();

  if (pot.wilted) {
    const delay = Math.max(0, (pot.wiltedAt + WG_DEATH_GRACE_MS) - now);
    pot.timer = setTimeout(() => wgHandleTimer(userId, potIndex, pot), delay);
    return;
  }

  const activeMs = pot.growAccumMs + Math.max(0, now - pot.growSince);
  const msToReady = Math.max(0, (pot.growMs || WG_GROW_MS) - activeMs);
  const msToWaterDue = Math.max(0, pot.nextWaterDueAt - now);
  pot.timer = setTimeout(() => wgHandleTimer(userId, potIndex, pot), Math.min(msToReady, msToWaterDue));
}

function wgHandleTimer(userId, potIndex, pot) {
  const garden = wgGetGarden(userId);
  if (garden[potIndex] !== pot) return; 
  if (pot.stage === "empty") return;

  const now = Date.now();
  const progress = wgProgress(pot, now);

  if (!pot.wilted && progress >= 1) {
    emitToUser(userId, "weedReady", { potIndex, pot: wgSerializePot(pot) });
    return;
  }

  if (!pot.wilted && pot.nextWaterDueAt !== null && now >= pot.nextWaterDueAt) {
    pot.wilted = true;
    pot.wiltedAt = now;
    pot.growAccumMs += Math.max(0, now - pot.growSince);
    pot.growSince = null;
    emitToUser(userId, "weedWilted", { potIndex, pot: wgSerializePot(pot) });
    wgScheduleNext(userId, potIndex, pot);
    wgSaveGardens();
    return;
  }

if (pot.wilted && now >= pot.wiltedAt + WG_DEATH_GRACE_MS) {
    garden[potIndex] = wgEmptyPot();
    emitToUser(userId, "weedDied", { potIndex, pot: wgSerializePot(garden[potIndex]) });
    wgSaveGardens();

    const displayName = onlineUsers.get(userId)?.username || allUsers.get(userId)?.username || userId;
    console.log(`💀 Plant died from neglect in pot ${potIndex} for ${displayName}`);
    return;
}



  wgScheduleNext(userId, potIndex, pot);
}


const DARTS_MAX_BET_CHIPS = 20000;
const dartsLastThrow = new Map();
const DARTS_HOUSE_EDGE = 0.97;
const DARTS_ANIMATION_MS = 1600;

const DARTS_RINGS = [
  { id: "bullseye",  label: "Bullseye",   weight: 3,  multiplier: 10 },
  { id: "inner",     label: "Inner Ring", weight: 8,  multiplier: 4  },
  { id: "middle",    label: "Middle Ring",weight: 14, multiplier: 2  },
  { id: "outer",     label: "Outer Ring", weight: 0,  multiplier: 0  },
  { id: "miss",      label: "Miss",       weight: 75, multiplier: 0  },
];

function dartsPickRing() {
  const totalWeight = DARTS_RINGS.reduce((s, r) => s + r.weight, 0);
  const SCALE = 1000;
  const roll = crypto.randomInt(Math.round(totalWeight * SCALE)) / SCALE;
  let acc = 0;
  for (let i = 0; i < DARTS_RINGS.length; i++) {
    acc += DARTS_RINGS[i].weight;
    if (roll < acc) return i;
  }
  return DARTS_RINGS.length - 1;
}

function dartsEvaluate(ringIndex, betChips) {
  const ring = DARTS_RINGS[ringIndex];
  const multiplier = Math.round(ring.multiplier * DARTS_HOUSE_EDGE * 100) / 100;
  const payoutChips = Math.floor(betChips * multiplier);
  return { multiplier, payoutChips, ring };
}

const DARTS_LEADERBOARD_FILE = path.join(__dirname, "./data/dartsLeaderboard.json");
const DARTS_LEADERBOARD_TOP_N = 10;
let dartsLeaderboard = new Map();

function dartsLoadLeaderboard() {
  if (fs.existsSync(DARTS_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(DARTS_LEADERBOARD_FILE, {});
      dartsLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded darts leaderboard (${dartsLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ dartsLeaderboard.json load failed", e);
    }
  }
}
function dartsSaveLeaderboard() {
  try {
    writeJsonSync(DARTS_LEADERBOARD_FILE, Object.fromEntries(dartsLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save dartsLeaderboard.json:", e);
  }
}
dartsLoadLeaderboard();

function dartsRecordWin(userId, payoutChips) {
  const current = dartsLeaderboard.get(userId) || 0;
  if (payoutChips > current) {
    dartsLeaderboard.set(userId, payoutChips);
    dartsSaveLeaderboard();
    return true;
  }
  return false;
}

function dartsBuildLeaderboardPayload() {
  const leaders = Array.from(dartsLeaderboard.entries())
    .map(([userId, payout]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        payout
      };
    })
    .sort((a, b) => b.payout - a.payout)
    .slice(0, DARTS_LEADERBOARD_TOP_N);
  return { leaders }; 
}
function dartsBroadcastLeaderboard() {
  io.emit("dartsLeaderboardState", dartsBuildLeaderboardPayload());
}

const DT_ROWS = 9;
const DT_HOUSE_EDGE = 0.97;
const DT_MAX_BET_CHIPS = 20000;

const DT_DIFFICULTIES = {
  easy:   { tiles: 4, mines: 1 },
  medium: { tiles: 3, mines: 1 },
  hard:   { tiles: 2, mines: 1 },
  expert: { tiles: 3, mines: 2 },
  master: { tiles: 4, mines: 3 },
};

const DT_LEADERBOARD_FILE = path.join(__dirname, "./data/dragonTowerLeaderboard.json");
const DT_LEADERBOARD_TOP_N = 10;
let dragonTowerLeaderboard = new Map();

function dtLoadLeaderboard() {
  if (fs.existsSync(DT_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(DT_LEADERBOARD_FILE, {});
      dragonTowerLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded dragon tower leaderboard (${dragonTowerLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ dragonTowerLeaderboard.json load failed", e);
    }
  }
}
function dtSaveLeaderboard() {
  try {
    writeJsonSync(DT_LEADERBOARD_FILE, Object.fromEntries(dragonTowerLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save dragonTowerLeaderboard.json:", e);
  }
}
dtLoadLeaderboard();

function dtRecordResult(userId, multiplier, payoutChips) {
  const current = dragonTowerLeaderboard.get(userId);
  if (!current || multiplier > current.multiplier) {
    dragonTowerLeaderboard.set(userId, { multiplier, payout: payoutChips, ts: Date.now() });
    dtSaveLeaderboard();
    return true;
  }
  return false;
}

function dtBuildLeaderboardPayload() {
  return Array.from(dragonTowerLeaderboard.entries())
    .map(([userId, entry]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        multiplier: entry.multiplier,
        payout: entry.payout
      };
    })
    .sort((a, b) => b.multiplier - a.multiplier)
    .slice(0, DT_LEADERBOARD_TOP_N);
}
function dtBroadcastLeaderboard() {
  io.emit("dragonTowerLeaderboard", dtBuildLeaderboardPayload());
}


const dragonTowerSessions = new Map();

function dtGenerateRowMines(cfg) {
  const indices = Array.from({ length: cfg.tiles }, (_, i) => i);
  const mines = new Set();
  while (mines.size < cfg.mines) {
    mines.add(indices[crypto.randomInt(indices.length)]);
  }
  return mines;
}

function dtMultiplierForLevel(cfg, level) {
  const safeTiles = cfg.tiles - cfg.mines;
  let mult = 1;
  for (let i = 0; i < level; i++) {
    mult *= cfg.tiles / safeTiles;
  }
  return Math.round(mult * DT_HOUSE_EDGE * 10000) / 10000;
}

function dtEmitState(userId, socket) {
  const session = dragonTowerSessions.get(userId);
  const target = socket || null;
  const payload = (!session || !session.active)
    ? { active: false, balance: getChipBalance(userId), bonusBalance: getBonusBalance(userId) }
    : {
        active: true,
        difficulty: session.difficulty,
        tiles: DT_DIFFICULTIES[session.difficulty].tiles,
        rows: DT_ROWS,
        betChips: session.betChips,
        account: session.useBonus ? "bonus" : "normal",
        currentLevel: session.currentLevel,
        multiplier: dtMultiplierForLevel(DT_DIFFICULTIES[session.difficulty], session.currentLevel),
        revealedRows: session.revealedRows 
      };
  if (target) target.emit("dragonTowerState", payload);
  else emitToUser(userId, "dragonTowerState", payload);
}

const ROULETTE_ROUND_GAP_MS = 15000;      
const ROULETTE_SPIN_MS = 5500;            
const ROULETTE_RESULT_DISPLAY_MS = 5000;   
const ROULETTE_MAX_BET_CHIPS = 20000;
const ROULETTE_HOUSE_EDGE_NUMBERS = 37;   

const ROULETTE_WHEEL_ORDER = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5,
  24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26
];
const ROULETTE_RED_NUMBERS = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);

function rouletteNumberColor(n) {
  if (n === 0) return "green";
  return ROULETTE_RED_NUMBERS.has(n) ? "red" : "black";
}


const ROULETTE_PAYOUTS = {
  straight: 35, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1,
  dozen1: 2, dozen2: 2, dozen3: 2, col1: 2, col2: 2, col3: 2
};

function rouletteBetWins(bet, winningNumber) {
  const color = rouletteNumberColor(winningNumber);
  switch (bet.type) {
    case "straight": return bet.number === winningNumber;
    case "red": return color === "red";
    case "black": return color === "black";
    case "odd": return winningNumber !== 0 && winningNumber % 2 === 1;
    case "even": return winningNumber !== 0 && winningNumber % 2 === 0;
    case "low": return winningNumber >= 1 && winningNumber <= 18;
    case "high": return winningNumber >= 19 && winningNumber <= 36;
    case "dozen1": return winningNumber >= 1 && winningNumber <= 12;
    case "dozen2": return winningNumber >= 13 && winningNumber <= 24;
    case "dozen3": return winningNumber >= 25 && winningNumber <= 36;
    case "col1": return winningNumber !== 0 && (winningNumber - 1) % 3 === 0;
    case "col2": return winningNumber !== 0 && (winningNumber - 2) % 3 === 0;
    case "col3": return winningNumber !== 0 && (winningNumber - 3) % 3 === 0;
    default: return false;
  }
}

const ROULETTE_LEADERBOARD_FILE = path.join(__dirname, "./data/rouletteLeaderboard.json");
const ROULETTE_LEADERBOARD_TOP_N = 10;
let rouletteLeaderboard = new Map();

function rouletteLoadLeaderboard() {
  if (fs.existsSync(ROULETTE_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(ROULETTE_LEADERBOARD_FILE, {});
      rouletteLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded roulette leaderboard (${rouletteLeaderboard.size} players)`);
    } catch (e) { console.error("❌ rouletteLeaderboard.json load failed", e); }
  }
}
function rouletteSaveLeaderboard() {
  try {
    writeJsonSync(ROULETTE_LEADERBOARD_FILE, Object.fromEntries(rouletteLeaderboard));
  } catch (e) { console.error("❌ Failed to save rouletteLeaderboard.json:", e); }
}
rouletteLoadLeaderboard();

function rouletteRecordWin(userId, netWin) {
  const current = rouletteLeaderboard.get(userId) || 0;
  if (netWin > current) {
    rouletteLeaderboard.set(userId, netWin);
    rouletteSaveLeaderboard();
    return true;
  }
  return false;
}

function rouletteBuildLeaderboardPayload() {
  const entries = Array.from(rouletteLeaderboard.entries())
    .map(([userId, netWin]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        netWin
      };
    })
    .sort((a, b) => b.netWin - a.netWin)
    .slice(0, ROULETTE_LEADERBOARD_TOP_N);
  return { leaders: entries };
}
function rouletteBroadcastLeaderboard() {
  io.emit("rouletteLeaderboardState", rouletteBuildLeaderboardPayload());
}

const rouletteRound = {
  state: "betting",       
  roundId: 0,
  bettingEndsAt: Date.now() + ROULETTE_ROUND_GAP_MS,
  winningNumber: null,
  bets: new Map(),        
  timer: null
};

function rouletteGenerateWinningNumber() {
  return crypto.randomInt(0, 37);
}

function rouletteBuildStateFor(userId) {
  const myBets = userId ? (rouletteRound.bets.get(userId) || []) : [];
  const allBetsFlat = [];
  rouletteRound.bets.forEach((betsArr, uid) => {
    const u = onlineUsers.get(uid) || allUsers.get(uid) || {};
    betsArr.forEach(b => {
      allBetsFlat.push({
        userId: uid,
        username: u.username || "Anonymous",
        avatar: u.avatar || "/avatars/default1.png",
        type: b.type,
        number: b.number,
        amount: b.amount
      });
    });
  });

  return {
    state: rouletteRound.state,
    roundId: rouletteRound.roundId,
    bettingMsLeft: rouletteRound.state === "betting" ? Math.max(0, rouletteRound.bettingEndsAt - Date.now()) : 0,
    winningNumber: (rouletteRound.state === "results" || rouletteRound.state === "spinning") ? rouletteRound.winningNumber : null,
    winningColor: (rouletteRound.state === "results" || rouletteRound.state === "spinning") ? rouletteNumberColor(rouletteRound.winningNumber) : null,
    yourBets: myBets,
    yourBalance: userId ? getChipBalance(userId) : null,
    yourBonusBalance: userId ? getBonusBalance(userId) : null,
    allBets: allBetsFlat,
    maxBet: ROULETTE_MAX_BET_CHIPS
  };
}

function rouletteBroadcastState() {
  io.sockets.sockets.forEach(sock => {
    if (!sock.userId || sock.isBot) return;
    sock.emit("rouletteState", rouletteBuildStateFor(sock.userId));
  });
}

function rouletteStartBetting() {
  rouletteRound.state = "betting";
  rouletteRound.roundId++;
  rouletteRound.bets.clear();
  rouletteRound.winningNumber = null;
  rouletteRound.bettingEndsAt = Date.now() + ROULETTE_ROUND_GAP_MS;
  rouletteBroadcastState();

  clearTimeout(rouletteRound.timer);
  rouletteRound.timer = setTimeout(rouletteStartSpin, ROULETTE_ROUND_GAP_MS);
}

function rouletteStartSpin() {
  rouletteRound.state = "spinning";
  rouletteRound.winningNumber = rouletteGenerateWinningNumber();
  rouletteBroadcastState();

  clearTimeout(rouletteRound.timer);
  rouletteRound.timer = setTimeout(rouletteResolveRound, ROULETTE_SPIN_MS);
}

function rouletteResolveRound() {
  rouletteRound.state = "results";
  const winningNumber = rouletteRound.winningNumber;
  let leaderboardChanged = false;

  rouletteRound.bets.forEach((betsArr, userId) => {
    let totalStaked = 0;
    let totalPayout = 0;

    betsArr.forEach(bet => {
      totalStaked += bet.amount;
      if (rouletteBetWins(bet, winningNumber)) {
        const mult = ROULETTE_PAYOUTS[bet.type] || 0;
        totalPayout += bet.amount + (bet.amount * mult);
      }
    });

    const netWin = totalPayout - totalStaked;

    
    if (totalPayout > 0) {
      const useBonus = betsArr[0]?.useBonus; 
      if (useBonus) creditBonusWin(userId, totalPayout);
      else adjustUserXp(userId, totalPayout * BJ_XP_PER_CHIP);
    }

    if (netWin > 0 && rouletteRecordWin(userId, netWin)) leaderboardChanged = true;

    emitToUser(userId, "rouletteRoundResult", {
      winningNumber,
      winningColor: rouletteNumberColor(winningNumber),
      totalStaked,
      totalPayout,
      netWin,
      balance: getChipBalance(userId),
      bonusBalance: getBonusBalance(userId)
    });
  });

  if (leaderboardChanged) rouletteBroadcastLeaderboard();
  rouletteBroadcastState();

  clearTimeout(rouletteRound.timer);
  rouletteRound.timer = setTimeout(rouletteStartBetting, ROULETTE_RESULT_DISPLAY_MS);
}

rouletteStartBetting();
const PLINKO_ROWS = 16;              
const PLINKO_MAX_BET_CHIPS = 20000; 
const PLINKO_MULTIPLIERS = [1000, 130, 26, 9, 4, 2, 0.4, 0.2, 0.2, 0.2, 0.4, 2, 4, 9, 26, 130, 1000];
const PLINKO_ANIMATION_MS = 150 + PLINKO_ROWS * 230 + 300;
const MS_GRID_SIZE = 5;
const MS_TILE_COUNT = MS_GRID_SIZE * MS_GRID_SIZE;
const MS_MAX_BET_CHIPS = 20000;
const MS_ALLOWED_MINE_COUNTS = [3, 5, 8, 12];
const msSessions = new Map();
const BJ_SEATS = 5;
const BJ_MIN_BET = 1;
const BJ_MAX_BET_CHIPS = 100000;
const BJ_XP_PER_CHIP = 10;
const BJ_SUITS = ["♠", "♥", "♦", "♣"];
const BJ_RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const BJ_BETTING_WINDOW_MS = 15000;
const BJ_TURN_TIMEOUT_MS = 20000;
const BJ_RESULT_DISPLAY_MS = 6000;

function bjFreshDeck() {
  const d = [];
  for (const s of BJ_SUITS) for (const r of BJ_RANKS) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}
function bjCardValue(card) {
  if (card.r === "A") return 11;
  if (["K", "Q", "J"].includes(card.r)) return 10;
  return parseInt(card.r, 10);
}
function bjHandTotal(hand) {
  let total = hand.reduce((sum, c) => sum + bjCardValue(c), 0);
  let aces = hand.filter((c) => c.r === "A").length;
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}
function bjIsBlackjack(hand) {
  return hand.length === 2 && bjHandTotal(hand) === 21;
}


const bjTable = {
  seats: Array.from({ length: BJ_SEATS }, () => null),
 
  deck: [],
  dealerHand: [],
  dealerHoleHidden: true,
  stage: "waiting",
  currentTurnIndex: -1,
  bettingDeadline: 0,
  turnDeadline: 0,
  handNumber: 0,
  timers: { betting: null, turn: null, results: null }
};

function bjOccupiedSeats() {
  return bjTable.seats
    .map((s, i) => ({ s, i }))
    .filter(x => x.s && !x.s.sittingOut);
}

function bjFindUserSeatIndex(userId) {
  return bjTable.seats.findIndex(s => s && s.userId === userId);
}

function bjClearTimers() {
  Object.keys(bjTable.timers).forEach(k => {
    if (bjTable.timers[k]) { clearTimeout(bjTable.timers[k]); bjTable.timers[k] = null; }
  });
}

function bjBroadcastState() {
  bjTable.seats.forEach(s => {
    if (!s) return;
    const sockets = userSockets.get(s.userId);
    if (!sockets) return;
    sockets.forEach(sockId => io.to(sockId).emit("bjState", bjBuildStateFor(s.userId)));
  });
  const seatedIds = new Set(bjTable.seats.filter(Boolean).map(s => s.userId));
  userSockets.forEach((sockets, userId) => {
    if (seatedIds.has(userId)) return;
    sockets.forEach(sockId => io.to(sockId).emit("bjSpectatorState", bjBuildStateFor(userId)));
  });
}

function bjBuildStateFor(viewerUserId) {
  return {
    stage: bjTable.stage,
    handNumber: bjTable.handNumber,
    minBet: BJ_MIN_BET,
    maxBet: BJ_MAX_BET_CHIPS,
    dealerHand: bjTable.dealerHoleHidden && bjTable.dealerHand.length
      ? [bjTable.dealerHand[0], null]
      : bjTable.dealerHand,
    dealerHoleHidden: bjTable.dealerHoleHidden,
    currentTurnIndex: bjTable.currentTurnIndex,
    bettingMsLeft: bjTable.stage === "betting" ? Math.max(0, bjTable.bettingDeadline - Date.now()) : 0,
    turnMsLeft: bjTable.stage === "playing" ? Math.max(0, bjTable.turnDeadline - Date.now()) : 0,
    yourBalance: viewerUserId ? getChipBalance(viewerUserId) : null,
    yourSeatIndex: viewerUserId ? bjFindUserSeatIndex(viewerUserId) : -1,
    seats: bjTable.seats.map((s, i) => {
      if (!s) return null;
      return {
        userId: s.userId,
        username: s.username,
        avatar: s.avatar,
        chips: s.chips,
        bet: s.bet,
        hand: s.hand,
        done: s.done,
        busted: s.busted,
        doubled: s.doubled,
        sittingOut: s.sittingOut,
        seatIndex: i,
        isTurn: i === bjTable.currentTurnIndex,
        result: s.result || null
      };
    })
  };
}

function bjMaybeStartBettingRound() {
  if (bjTable.stage !== "waiting") return;
  const occ = bjOccupiedSeats();
  if (occ.length === 0) return;

  bjTable.handNumber++;
  bjTable.stage = "betting";
  bjTable.bettingDeadline = Date.now() + BJ_BETTING_WINDOW_MS;
  bjTable.seats.forEach(s => {
    if (!s) return;
    s.bet = 0;
    s.hand = [];
    s.done = false;
    s.busted = false;
    s.doubled = false;
    s.result = null;
  });

  bjClearTimers();
  bjTable.timers.betting = setTimeout(bjLockBetsAndDeal, BJ_BETTING_WINDOW_MS);
  bjBroadcastState();
}

function bjLockBetsAndDeal() {
  bjClearTimers();
  bjOccupiedSeats().forEach(({ s }) => {
  if (s.bet > 0) {
    if (getChipBalance(s.userId) < s.bet) s.bet = 0;
    else adjustUserXp(s.userId, -s.bet * BJ_XP_PER_CHIP);
  }
});
const bettors = bjOccupiedSeats().filter(({ s }) => s.bet > 0);
  if (bettors.length === 0) {
    bjTable.stage = "waiting";
    bjBroadcastState();
    return;
  }

  bjTable.deck = bjFreshDeck();
  bjTable.dealerHand = [];
  bjTable.dealerHoleHidden = true;
  bjTable.stage = "playing";

  bettors.forEach(({ s }) => { s.hand = [bjTable.deck.pop(), bjTable.deck.pop()]; });
  bjTable.dealerHand.push(bjTable.deck.pop(), bjTable.deck.pop());

 
  bjOccupiedSeats().forEach(({ s }) => { if (s.bet <= 0) s.done = true; });

  bjTable.currentTurnIndex = bjNextToAct(-1);
  if (bjTable.currentTurnIndex === -1) {
    bjResolveTable();
    return;
  }
  bjStartTurnTimer();
  bjBroadcastState();
}

function bjNextToAct(fromIndex) {
  let idx = fromIndex;
  for (let n = 0; n < BJ_SEATS; n++) {
    idx = (idx + 1) % BJ_SEATS;
    const s = bjTable.seats[idx];
    if (s && !s.sittingOut && s.bet > 0 && !s.done) return idx;
  }
  return -1;
}

function bjStartTurnTimer() {
  if (bjTable.timers.turn) clearTimeout(bjTable.timers.turn);
  bjTable.turnDeadline = Date.now() + BJ_TURN_TIMEOUT_MS;
  bjTable.timers.turn = setTimeout(() => {
  
    const idx = bjTable.currentTurnIndex;
    const s = bjTable.seats[idx];
    if (s) s.done = true;
    bjAdvanceTurn(idx);
  }, BJ_TURN_TIMEOUT_MS);
}

function bjAdvanceTurn(actedIndex) {
  const next = bjNextToAct(actedIndex);
  if (next === -1) {
    bjResolveTable();
    return;
  }
  bjTable.currentTurnIndex = next;
  bjStartTurnTimer();
  bjBroadcastState();
}

function bjResolveTable() {
  bjClearTimers();
  bjTable.stage = "dealer";
  bjTable.currentTurnIndex = -1;
  bjTable.dealerHoleHidden = false;

  const active = bjOccupiedSeats().filter(({ s }) => s.bet > 0 && !s.busted);
  if (active.length > 0) {
    while (bjHandTotal(bjTable.dealerHand) < 17) {
      bjTable.dealerHand.push(bjTable.deck.pop());
    }
  }

  const dealerTotal = bjHandTotal(bjTable.dealerHand);
  const dealerBJ = bjIsBlackjack(bjTable.dealerHand);

  bjOccupiedSeats().forEach(({ s }) => {
  if (s.bet <= 0) return;
  const total = bjHandTotal(s.hand);
  const playerBJ = bjIsBlackjack(s.hand);
  let type, text, payoutChips; 

  if (total > 21) {
    type = "lose"; text = "Bust"; payoutChips = 0;
  } else if (playerBJ && !dealerBJ) {
    type = "win"; text = `Blackjack! +${Math.floor(s.bet * 1.5)}`; payoutChips = s.bet + Math.floor(s.bet * 1.5);
  } else if (dealerBJ && !playerBJ) {
    type = "lose"; text = "Dealer Blackjack"; payoutChips = 0;
  } else if (dealerTotal > 21 || total > dealerTotal) {
    type = "win"; text = `Win +${s.bet}`; payoutChips = s.bet * 2;
  } else if (total === dealerTotal) {
    type = "push"; text = "Push"; payoutChips = s.bet;
  } else {
    type = "lose"; text = "Lose"; payoutChips = 0;
  }

  s.result = { type, text };
  if (payoutChips > 0) {
  adjustUserXp(s.userId, payoutChips * BJ_XP_PER_CHIP);
}
});

  bjTable.stage = "results";
  bjBroadcastState();

  bjTable.timers.results = setTimeout(() => {
    bjTable.seats.forEach(s => { if (s) { s.bet = 0; s.hand = []; s.result = null; } });
    bjTable.stage = "waiting";
    bjBroadcastState();
    bjMaybeStartBettingRound();
  }, BJ_RESULT_DISPLAY_MS);
}

function getChipBalance(userId) {
  const user = allUsers.get(userId);
  const xp = user?.xp || 0;
  return Math.floor(xp / BJ_XP_PER_CHIP);
}
 
function msMultiplierForReveal(safeRevealedCount, mines) {
  const total = MS_TILE_COUNT;
  let mult = 1;
  for (let i = 0; i < safeRevealedCount; i++) {
    const tilesLeft = total - i;
    const safeLeft = (total - mines) - i;
    mult *= tilesLeft / safeLeft;
  }
  return mult * 0.97;
}
 
function msGenerateMines(mineCount) {
  const indexes = Array.from({ length: MS_TILE_COUNT }, (_, i) => i);
  const mines = new Set();
  while (mines.size < mineCount) {
    const pick = indexes[crypto.randomInt(indexes.length)];
    mines.add(pick);
  }
  return mines;
}
 
function msEmitState(userId, socket) {
  const session = msSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("minesweeperState", { balance: getChipBalance(userId), active: false });
    return;
  }
  const balance = session.useBonus ? getBonusBalance(userId) : getChipBalance(userId);
  socket.emit("minesweeperState", {
    balance,
    active: true,
    account: session.useBonus ? "bonus" : "normal",
    betChips: session.betChips,
    mines: session.mineCount,
    multiplier: msMultiplierForReveal(session.revealed.size, session.mineCount),
    revealedIndexes: Array.from(session.revealed)
  });
}
 

 function ensureBonusFields(user) {
  if (user.bonusXp === undefined) user.bonusXp = 0;
  if (user.bonusWagerRequired === undefined) user.bonusWagerRequired = 0;
  if (user.bonusWagered === undefined) user.bonusWagered = 0;
  return user;
}

function getBonusBalance(userId) {
  const user = allUsers.get(userId);
  if (!user) return 0;
  ensureBonusFields(user);
  return Math.floor(user.bonusXp / BJ_XP_PER_CHIP);
}

function getBonusState(userId) {
  const user = allUsers.get(userId);
  if (!user) return { bonusXp: 0, bonusChips: 0, wagered: 0, required: 0, claimable: false };
  ensureBonusFields(user);


  if (user.bonusXp <= 0) {
    if (user.bonusWagerRequired !== 0 || user.bonusWagered !== 0) {
      user.bonusXp = 0;
      user.bonusWagerRequired = 0;
      user.bonusWagered = 0;
      allUsers.set(userId, user);
      saveUsers();
    }
    return { bonusXp: 0, bonusChips: 0, wagered: 0, required: 0, claimable: false };
  }

  const bonusChips = Math.floor(user.bonusXp / BJ_XP_PER_CHIP);
  const remainingUnwagered = user.bonusWagerRequired - user.bonusWagered;
  const dustLocked = bonusChips === 0 && remainingUnwagered > 0 && remainingUnwagered < BJ_XP_PER_CHIP;

  return {
    bonusXp: user.bonusXp,
    bonusChips,
    wagered: user.bonusWagered,
    required: user.bonusWagerRequired,
   claimable: (user.bonusWagerRequired <= 0 || user.bonusWagered >= user.bonusWagerRequired) || dustLocked
  };
}

function addBonusXp(userId, amount) {
  if (!userId || amount <= 0) return;
  let user = allUsers.get(userId);
  if (!user) return;
  ensureBonusFields(user);
  user.bonusXp += amount;
  user.bonusWagerRequired += amount;
  allUsers.set(userId, user);
  saveUsers();
  emitToUser(userId, "bonusUpdate", getBonusState(userId));
}

function placeBonusBet(userId, chipAmount) {
  const user = allUsers.get(userId);
  if (!user) return false;
  ensureBonusFields(user);
  const xpAmount = chipAmount * BJ_XP_PER_CHIP;
  if (user.bonusXp < xpAmount) return false;
  user.bonusXp -= xpAmount;
  user.bonusWagered += xpAmount;
  allUsers.set(userId, user);
  saveUsers();
  emitToUser(userId, "bonusUpdate", getBonusState(userId));
  return true;
}

function creditBonusWin(userId, chipAmount) {
  if (chipAmount <= 0) return;
  const user = allUsers.get(userId);
  if (!user) return;
  ensureBonusFields(user);
  user.bonusXp += chipAmount * BJ_XP_PER_CHIP;
  allUsers.set(userId, user);
  saveUsers();
  emitToUser(userId, "bonusUpdate", getBonusState(userId));
}

function claimBonus(userId) {
  const user = allUsers.get(userId);
  if (!user) return { success: false, msg: "User not found." };
  ensureBonusFields(user);
  const state = getBonusState(userId);
  if (!state.claimable) return { success: false, msg: "You haven't wagered enough of your bonus yet." };

  const amountToClaim = user.bonusXp;
  user.bonusXp = 0;
  user.bonusWagerRequired = 0;
  user.bonusWagered = 0;
  allUsers.set(userId, user);
  saveUsers();

  addServerXP(userId, amountToClaim);
  emitToUser(userId, "bonusUpdate", getBonusState(userId));
  return { success: true, claimedXp: amountToClaim };
}

function adjustUserXp(userId, deltaXp) {
  const user = allUsers.get(userId);
  if (!user) return;

  const oldLevel = user.level || 1;
  user.xp = Math.max(0, (user.xp || 0) + deltaXp);

  let level = 1;
  let xpRequired = 0;
  while (user.xp >= xpRequired + getXpForLevel(level)) {
    xpRequired += getXpForLevel(level);
    level++;
  }
  user.level = level;

  const prestigeBadges = emoteConfig.prestigeBadges || [];
  const newlyUnlocked = prestigeBadges.filter(p => p.level > oldLevel && p.level <= user.level);
  if (newlyUnlocked.length > 0) {
    if (!user.unlockedPrestigeBadges) user.unlockedPrestigeBadges = [];
    newlyUnlocked.forEach(p => {
      if (!user.unlockedPrestigeBadges.includes(p.badge)) {
        user.unlockedPrestigeBadges.push(p.badge);
        console.log(`🏆 ${user.username} unlocked prestige badge: ${p.label}`);
      }
    });
  }

  allUsers.set(userId, user);
  saveUsers();

  const online = onlineUsers.get(userId);
  if (online) {
    online.xp = user.xp;
    online.level = user.level;
  }

  io.emit("userData", {
    id: userId,
    xp: user.xp,
    level: user.level,
    unlockedPrestigeBadges: user.unlockedPrestigeBadges || []
  });

  if (newlyUnlocked.length > 0) {
    io.sockets.sockets.forEach(sock => {
      if (sock.userId === userId) {
        sock.emit("prestigeUnlocked", { badges: newlyUnlocked });
      }
    });
  }
}


const PEPE_LEADERBOARD_FILE = path.join(__dirname, "./data/pepeLeaderboard.json");
const PEPE_LEADERBOARD_TOP_N = 10;
let pepeLeaderboard = new Map(); 
 
function pepeLoadLeaderboard() {
  if (fs.existsSync(PEPE_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(PEPE_LEADERBOARD_FILE, {});
      pepeLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded pepe runner leaderboard (${pepeLeaderboard.size} players)`);
    } catch (e) {
      console.error("❌ pepeLeaderboard.json load failed", e);
    }
  }
}
function pepeSaveLeaderboard() {
  try {
    writeJsonSync(PEPE_LEADERBOARD_FILE, Object.fromEntries(pepeLeaderboard));
  } catch (e) {
    console.error("❌ Failed to save pepeLeaderboard.json:", e);
  }
}
pepeLoadLeaderboard();
 

function pepeRecordScore(userId, score) {
  const current = pepeLeaderboard.get(userId) || 0;
  if (score > current) {
    pepeLeaderboard.set(userId, score);
    pepeSaveLeaderboard();
    return true;
  }
  return false;
}
 
function pepeBuildLeaderboardPayload() {
  const entries = Array.from(pepeLeaderboard.entries())
    .map(([userId, score]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        score
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, PEPE_LEADERBOARD_TOP_N);
  return { leaders: entries };
}
function pepeBroadcastLeaderboard() {
  io.emit("pepeLeaderboardState", pepeBuildLeaderboardPayload());
}
 



let apiHitsToday = 0;
let hourlyCounts = [];
let lastHourLogged = -1;
let lastDayLogged = -1;

async function checkLiveStreams() {
  const now = Date.now();
  const currentHour = new Date(now).getHours();
  const currentDay = new Date(now).getDate();
  if (currentDay !== lastDayLogged) {
    if (lastDayLogged !== -1) {
      console.log(`\n📅 --- END OF DAY (${lastDayLogged}) ---`);
      console.log(`📊 TOTAL API CALLS YESTERDAY: ${apiHitsToday}`);
    }
    apiHitsToday = 0;
    hourlyCounts = [];
    lastDayLogged = currentDay;
  }

  if (currentHour !== lastHourLogged) {
    if (lastHourLogged !== -1) {
      const hourLabel = `Hour ${lastHourLogged}:00 - ${lastHourLogged}:59`;
      const countInHour = hourlyCounts.find(h => h.hour === lastHourLogged)?.count || 0;
      if (countInHour > 0 || apiHitsToday > 0) {
        console.log(`⏰ --- END OF HOUR ${hourLabel} ---`);
        console.log(`📊 API Calls this hour: ${countInHour}`);
        console.log(`📊 Running Total (Today): ${apiHitsToday}`);
      }
    }
    lastHourLogged = currentHour;
    hourlyCounts.push({ hour: currentHour, count: 0 });
  }

  apiHitsToday++;
  const currentHourEntry = hourlyCounts.find(h => h.hour === currentHour);
  if (currentHourEntry) {
    currentHourEntry.count++;
  }

  try {
    let currentConfig = streamersConfig;
    try {
      const fresh = fs.readFileSync(STREAMERS_CONFIG_PATH, 'utf8');
      currentConfig = JSON.parse(fresh);
    } catch (e) { console.warn("⚠️ Config reload failed, using old data"); }

    const prevKickList = streamersConfig?.kick
  ? streamersConfig.kick.map(k => typeof k === 'string' ? k : k.slug).sort().join(',')
  : '';
    const prevYtList = streamersConfig?.youtube ? [...streamersConfig.youtube].sort().join(',') : '';
    const currKickList = currentConfig?.kick
  ? currentConfig.kick.map(k => typeof k === 'string' ? k : k.slug).sort().join(',')
  : '';
    const currYtList = currentConfig?.youtube ? [...currentConfig.youtube].sort().join(',') : '';
    const configChanged = (prevKickList !== currKickList) || (prevYtList !== currYtList);

    if (configChanged) {
      console.log("🔄 Streamer CONFIG changed! Will force broadcast at end of check.");
    }

    streamersConfig = currentConfig;

    const liveStreamers = [];
    let kickCheckSucceeded = false;
    let ytCheckSucceeded = false;

    function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

const KICK_ACCESS_TOKEN = loadTokenFromFile();
if (KICK_ACCESS_TOKEN) {
  try {
    const allSlugs = streamersConfig.kick.map(k => (typeof k === 'string' ? k : k.slug));
    const slugChunks = chunkArray(allSlugs, 45);

    const list = [];
    let anyChunkFailed = false;

for (const chunk of slugChunks) {
  const slugsParam = chunk.map(s => `slug=${encodeURIComponent(s)}`).join('&');
  const url = `https://api.kick.com/public/v1/channels?${slugsParam}`;

  try {
    const resp = await axios.get(url, {
      headers: {
        Authorization: `Bearer ${KICK_ACCESS_TOKEN}`,
        Accept: 'application/json',
      },
      timeout: 10000,
    });

    const chunkList = Array.isArray(resp.data?.data)
      ? resp.data.data
      : (Array.isArray(resp.data) ? resp.data : []);
    list.push(...chunkList);
  } catch (err) {
    anyChunkFailed = true;
    console.error(`❌ Kick API error on chunk [${chunk.slice(0, 3).join(',')}...]:`, {
      message: err.message,
      status: err.response?.status,
      statusText: err.response?.statusText,
      data: err.response?.data,
      code: err.code,
    });
  }
}

    const liveChannels = list.filter(c => Boolean(c?.livestream) || c?.stream?.is_live === true);

    let userProfiles = {};
    if (liveChannels.length > 0) {
      const userIdChunks = chunkArray(liveChannels.map(c => c.broadcaster_user_id), 45);

      for (const idChunk of userIdChunks) {
        try {
          const idsParam = idChunk.map(id => `id=${id}`).join('&');
          const usersResp = await axios.get(`https://api.kick.com/public/v1/users?${idsParam}`, {
            headers: {
              Authorization: `Bearer ${KICK_ACCESS_TOKEN}`,
              Accept: 'application/json',
            },
            timeout: 10000,
          });

          const users = Array.isArray(usersResp.data?.data) ? usersResp.data.data : [];
          users.forEach(u => {
            userProfiles[u.user_id] = u.profile_picture || null;
          });
        } catch (err) {
          console.error('❌ Kick API error:', {
            message: err.message,
            status: err.response?.status,
            statusText: err.response?.statusText,
            data: err.response?.data,
            code: err.code,
          }, '- skipping offline-pruning for Kick this cycle');
          kickCheckSucceeded = false;
        }
      }
    }

    liveChannels.forEach(c => {
      const avatar = userProfiles[c.broadcaster_user_id] || null;
      liveStreamers.push({
        name: c?.slug || 'unknown',
        live: true,
        viewers: parseInt(c?.stream?.viewer_count || 0),
        url: `https://kick.com/${c?.slug || 'unknown'}`,
        title: c?.stream_title || '',
        thumbnail: c?.stream?.thumbnail || '',
        platform: 'kick',
        logo: avatar || null
      });
    });


    kickCheckSucceeded = !anyChunkFailed;

    if (anyChunkFailed) {
      console.warn('⚠️ Kick check had partial failures - skipping offline-pruning for Kick this cycle');
    }

  } catch (err) {
    console.error('❌ Kick API error:', err.message, '- skipping offline-pruning for Kick this cycle');
    kickCheckSucceeded = false; 
  }

} else {
  console.log('⚠️ Kick token not found. Skipping Kick check.');
}

    try {
      const ytStreams = await getYouTubeLiveV2(streamersConfig.youtube);

      ytStreams.forEach(s => {
        liveStreamers.push({
          ...s,
          platform: 'youtube',
          viewers: (() => { const n = parseInt(String(s.viewerCount || '').replace(/,/g, ''), 10); return Number.isFinite(n) ? n : 0; })(),
          logo: s.logo || null
        });
      });

      ytCheckSucceeded = true;

    } catch (ytErr) {
      console.error('❌ YouTube check failed:', ytErr.message, '- skipping offline-pruning for YouTube this cycle');
    }

    const currentlyLive = new Set();
    let changesDetected = false;

    liveStreamers.forEach(stream => {
      const streamId = `${stream.platform}-${stream.name}`;
      currentlyLive.add(streamId);

      const wasTracked = trackedStreams.has(streamId);

      if (!wasTracked) {
        console.log(`🔴 NEW LIVE: ${stream.name} on ${stream.platform}`);
        broadcastStreamNotification(stream);
        trackedStreams.set(streamId, {
          name: stream.name,
          title: stream.title || '',
          platform: stream.platform,
          url: stream.url,
          viewers: stream.viewers,
          logo: stream.logo,
          startTime: now
        });
        changesDetected = true;
      } else {
        const existing = trackedStreams.get(streamId);
        if (existing.viewers !== stream.viewers) {
          existing.viewers = stream.viewers;
          changesDetected = true;
        }
      }
    });

    for (const [streamId, streamData] of trackedStreams) {
      const platformSucceeded =
        (streamData.platform === 'kick' && kickCheckSucceeded) ||
        (streamData.platform === 'youtube' && ytCheckSucceeded);

      if (platformSucceeded && !currentlyLive.has(streamId)) {
        console.log(`⚫ OFFLINE: ${streamData.name}`);
        trackedStreams.delete(streamId);
        changesDetected = true;
      }
    }

    if (changesDetected || liveStreamers.length > 0) {
      const sortedStreams = Array.from(trackedStreams.values()).sort((a, b) => b.viewers - a.viewers);
      io.emit("streamsUpdate", { allStreams: sortedStreams });
    }

  } catch (error) {
    console.error('❌ Stream check failed:', error.message);
  }
}

function broadcastStreamNotification(stream) {
  io.emit("streamLive", {
    stream: {
      name: stream.name,
      title: stream.title || '',
      platform: stream.platform,
      url: stream.url,
      viewers: stream.viewers || stream.viewerCount || 0,
      logo: stream.logo || ''
    }
  });
}

if (debugmode === false) {
  checkLiveStreams().then(() => {
  console.log("✅ Initial stream check complete.");
  setInterval(checkLiveStreams, 120000); 
});
}


const ytAvatarCache = new Map();
setInterval(() => {
  ytAvatarCache.clear();
  console.log('🧹 YouTube avatar cache cleared');
}, 6 * 60 * 60 * 1000);

async function getYouTubeChannelAvatar(channelHandle, existingHtml = null) {
  if (ytAvatarCache.has(channelHandle)) return ytAvatarCache.get(channelHandle);

  try {
    const html = existingHtml || (await axios.get(`https://www.youtube.com/@${channelHandle}/live`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.5'
      },
      timeout: 8000
    })).data;

   
    const googleUrls = [...html.matchAll(/"url":"(https?:\/\/yt3\.googleusercontent\.com[^"]+)"/g)].map(m => m[1]);
    const avatar = googleUrls.find(url => !url.includes('fcrop64') && !url.includes('=w')) || null;

    if (avatar) {
      const sized = avatar.replace(/=s\d+-c-k/, '=s256-c-k');
      console.log(`🖼️ Got avatar for ${channelHandle}: ${sized}`);
      ytAvatarCache.set(channelHandle, sized);
      return sized;
    }

  
    const ggphtUrls = [...html.matchAll(/"url":"(https?:\/\/yt3\.ggpht\.com[^"]+)"/g)].map(m => m[1]);
    const ggphtAvatar = ggphtUrls.find(url => !url.includes('fcrop64') && !url.includes('-nd-')) || null;

    if (ggphtAvatar) {
      const sized = ggphtAvatar.replace(/=s\d+-c-k/, '=s256-c-k');
      ytAvatarCache.set(channelHandle, sized);
      return sized;
    }

    console.log(`❌ No avatar found for ${channelHandle}`);
    return null;

  } catch (err) {
    console.error(`❌ Avatar fetch failed for ${channelHandle}:`, err.message);
    return null;
  }
}


app.get("/login", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Anon Chat - Login</title>
      <meta charset="UTF-8">
      <link rel="icon" type="image/svg+xml" href="/r00ted.svg">
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap');

        body {
          margin: 0;
          font-family: 'Inter', system-ui, sans-serif;
          background: #202225 url('${serverConfig.public.loginImageUrl}') center/cover no-repeat fixed;
          color: #dcddde;
          display: flex;
          justify-content: center;
          align-items: center;
          height: 100vh;
        }

        .login-container {
          background: #2b2d31;
          width: 380px;
          padding: 50px 197px;
          border-radius: 16px;
          box-shadow: 0 20px 40px rgba(0, 0, 0, 0.6);
          text-align: center;
          border: 1px solid #40444b;
        }

        .logo {
          font-size: 28px;
          font-weight: 600;
          margin-bottom: 8px;
          color: #fff;
          letter-spacing: -0.5px;
        }

        .subtitle {
          color: #b9bbbe;
          font-size: 15px;
          margin-bottom: 35px;
        }

        .input-group {
          position: relative;
          margin-bottom: 25px;
        }

        input {
          width: 100%;
          padding: 14px 16px;
          background: #40444b;
          border: 1px solid #40444b;
          border-radius: 8px;
          color: white;
          font-size: 16px;
          transition: all 0.2s;
          box-sizing: border-box;
        }

        input:focus {
          outline: none;
          border-color: #FF0000;
          box-shadow: 0 0 0 3px rgba(255,0,0,0.3);
        }

        button {
          width: 100%;
          padding: 14px;
          background: #FF0000;
          color: white;
          border: none;
          border-radius: 8px;
          font-size: 16px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.2s;
          margin-top: 10px;
          box-sizing: border-box;
        }

        button:hover {
          background: #cc0000;
        }

        .error {
          color: #ed4245;
          font-size: 14px;
          margin-top: 15px;
          min-height: 20px;
        }

        .footer {
          margin-top: 30px;
          color: #72767d;
          font-size: 13px;
        }
      </style>
    </head>
    <body>
      <div class="login-container">
  <div class="logo">R00TED</div>

  <!-- Step 1: password -->
  <div id="stepPassword">
    <p class="subtitle">Private Anonymous Chat</p>
    <div class="input-group">
      <input type="password" id="passwordInput" placeholder="Enter password" required autofocus>
    </div>
    <button type="button" id="loginBtn">Join Chat</button>
    <p class="error" id="loginError"></p>
  </div>

  <!-- Step 2: generate or login -->
  <div id="stepChoice" style="display:none;">
    <p class="subtitle">Choose how to continue</p>
    <button type="button" id="generateBtn">Generate New Account</button>
    <button type="button" id="showLoginBtn" class="secondary">I Have a Login Key</button>
    <p class="error" id="choiceError"></p>
  </div>

  <!-- Step 2a: show generated key -->
  <div id="stepKey" style="display:none;">
    <p class="subtitle">Save this key. It's the only way to log back into this account.</p>
    <textarea id="keyOutput" readonly rows="4"></textarea>
    <button type="button" id="copyKeyBtn" class="secondary">Copy Key</button>
    <button type="button" id="continueBtn">I've Saved It, Continue</button>
  </div>

  <!-- Step 2b: enter key -->
  <div id="stepEnterKey" style="display:none;">
    <p class="subtitle">Paste your login key</p>
    <div class="input-group">
      <input type="password" id="keyInput" placeholder="Login key">
    </div>
    <button type="button" id="keyLoginBtn">Log In</button>
    <button type="button" id="backBtn" class="secondary">Back</button>
    <p class="error" id="keyError"></p>
  </div>

  <div class="footer">Protected access • Only authorized users</div>
</div>

<style>
  button.secondary { background:#40444b; }
  button.secondary:hover { background:#4a4e56; }
  textarea#keyOutput {
    width:100%; box-sizing:border-box; padding:12px; background:#40444b;
    border:1px solid #40444b; border-radius:8px; color:#fff;
    font-family:monospace; font-size:12px; resize:none; margin-bottom:6px;
  }
</style>

<script>
  const $ = (id) => document.getElementById(id);
  const steps = ["stepPassword", "stepChoice", "stepKey", "stepEnterKey"];
  function show(step) { steps.forEach(s => $(s).style.display = s === step ? "block" : "none"); }
  const authHeaders = () => ({
    "Content-Type": "application/json",
    "Authorization": "Bearer " + localStorage.getItem("chatToken")
  });

  function saveIdentity(d) {
    const prev = JSON.parse(localStorage.getItem("chatUser") || "{}");
    localStorage.setItem("chatUser", JSON.stringify({
      ...prev,
      id: d.id,
      sessionToken: d.sessionToken,
      username: d.username,
      avatar: d.avatar,
      usernameColor: d.usernameColor || "username-cyan"
    }));
  }

 
  $("loginBtn").addEventListener("click", async () => {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: $("passwordInput").value })
    });
    const data = await res.json();
    if (data.success) {
      localStorage.setItem("chatToken", data.token);
      show("stepChoice");
    } else {
      $("loginError").textContent = data.error;
    }
  });
  $("passwordInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("loginBtn").click(); });

 
  $("generateBtn").addEventListener("click", async () => {
    $("choiceError").textContent = "";
    const res = await fetch("/api/account/generate", { method: "POST", headers: authHeaders() });
    const data = await res.json();
    if (!data.success) { $("choiceError").textContent = data.error || "Failed to generate."; return; }
    saveIdentity(data);
    $("keyOutput").value = data.key;
    show("stepKey");
  });

  $("copyKeyBtn").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("keyOutput").value); $("copyKeyBtn").textContent = "Copied!"; }
    catch { $("keyOutput").select(); document.execCommand("copy"); $("copyKeyBtn").textContent = "Copied!"; }
    setTimeout(() => $("copyKeyBtn").textContent = "Copy Key", 1500);
  });
  $("continueBtn").addEventListener("click", () => { window.location.href = "/"; });

 
  $("showLoginBtn").addEventListener("click", () => show("stepEnterKey"));
  $("backBtn").addEventListener("click", () => show("stepChoice"));
  $("keyLoginBtn").addEventListener("click", async () => {
    $("keyError").textContent = "";
    const res = await fetch("/api/account/login", {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ key: $("keyInput").value })
    });
    const data = await res.json();
    if (!data.success) { $("keyError").textContent = data.error || "Login failed."; return; }
    saveIdentity(data);
    window.location.href = "/";
  });
  $("keyInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("keyLoginBtn").click(); });
</script>
    </body>
    </html>
  `);
});


app.get('/api/kick-chatroom/:slug', (req, res) => {
  const entry = (streamersConfig.kick || []).find(k => (typeof k === 'string' ? k : k.slug) === req.params.slug);
  const chatroomId = entry && typeof entry === 'object' ? entry.chatroomId : null;
  if (!chatroomId) return res.status(404).json({ error: 'No chatroomId configured' });
  res.json({ chatroomId });
});


const { Readable } = require("node:stream");
const MV_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36";
const mvAllowedHost = (h) => { h = String(h).toLowerCase(); return h === "live-video.net" || h.endsWith(".live-video.net"); };
function mvAuthed(req, res, next) {
  return mediaAuth(req, res, next);
}
const mvProxyPath = (t, tok) =>
"/api/multiview/proxy?url=" + encodeURIComponent(t) + (tok ? "&token=" + encodeURIComponent(tok) : "");
function mvRewrite(text, src, tok) {
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${mvProxyPath(new URL(u, src).href, tok)}"`);
    return mvProxyPath(new URL(t, src).href, tok);
  }).join("\n");
}

app.get("/api/multiview/resolve", mvAuthed, async (req, res) => {
  const slug = String(req.query.username || "").trim().replace(/^@/, "")
  .replace(/^https?:\/\/(www\.)?kick\.com\//i, "").replace(/[/?#].*$/, "");
  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(slug)) return res.status(400).json({ error: "Invalid Kick username." });
  try {
    const up = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
      headers: { Accept: "application/json", "User-Agent": MV_UA, Referer: `https://kick.com/${slug}` },
      signal: AbortSignal.timeout(10000)
    });
    if (!up.ok) return res.status(502).json({ error: `Kick API returned HTTP ${up.status}` });
    const d = await up.json();
    const url = [d?.playback_url, d?.livestream?.playback_url, d?.stream?.playback_url,
    d?.channel?.playback_url, d?.channel?.livestream?.playback_url]
    .find((x) => typeof x === "string" && x.includes(".m3u8"));
    if (!url) return res.status(404).json({ error: `${slug} isn't live.` });
    res.set("Cache-Control", "no-store").json({ playback_url: url });
  } catch (e) {
    res.status(502).json({ error: "Could not reach Kick: " + e.message });
  }
});

app.get("/api/multiview/proxy", mvAuthed, async (req, res) => {
  const tok = hasMediaAccess(req) ? String(req.query.token) : null;
  let target;
  try { target = new URL(String(req.query.url || "")); } catch { return res.status(400).send("Invalid URL"); }
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  try {
    let up;
    for (let hop = 0; hop <= 4; hop++) {
      if (!["http:", "https:"].includes(target.protocol) || !mvAllowedHost(target.hostname)) return res.status(403).send("Host not allowed");
           up = await fetch(target, { redirect: "manual", signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15000)]), headers: { "User-Agent": MV_UA } });
      if (up.status >= 300 && up.status < 400 && up.headers.get("location")) { target = new URL(up.headers.get("location"), target); continue; }
      break;
    }
    if (!up.ok) return res.status(up.status).send(`Upstream HTTP ${up.status}`);
    const type = up.headers.get("content-type") || "";
    res.set("Cache-Control", "no-store");
    if (target.pathname.endsWith(".m3u8") || /mpegurl|vnd\.apple/i.test(type)) {
      res.type("application/vnd.apple.mpegurl").send(mvRewrite(await up.text(), target.href, tok));
    } else {
      res.type(type || "application/octet-stream");
      if (!up.body) return res.end();
      Readable.fromWeb(up.body).on("error", () => res.end()).pipe(res);
    }
  } catch (e) {
    if (e.name === "AbortError") return;
    if (!res.headersSent) res.status(502).send("Proxy failed"); else res.end();
  }
});


const MUSIC_ROOT = path.resolve(path.join(__dirname, "public", "music"));
 
const AUDIO_EXTS = [".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus"];
const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"];
const VIDEO_ART_EXTS = [".mp4"];
function safeMusicPath(subPath = "") {
  const cleaned = String(subPath || "").replace(/\\/g, "/").replace(/\.\.+/g, "");
  const resolved = path.resolve(path.join(MUSIC_ROOT, cleaned));
  const rootResolved = path.resolve(MUSIC_ROOT);

  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return rootResolved;
  }
  return resolved;
}


const RADIO_MAX_REDIRECTS = 5;
const RADIO_FETCH_TIMEOUT = 15000;
const radioProxyActive = new Map();
const RADIO_PROXY_MAX_PER_IP = 4;

app.get("/api/radio/proxy", async (req, res) => {
  if (!hasMediaAccess(req)) return res.status(401).json({ error: "Unauthorized" });
  const target = req.query.url;
  if (!target || typeof target !== "string") return res.status(400).json({ error: "Missing url" });

  const ip = reqIp(req);
  const activeCount = radioProxyActive.get(ip) || 0;
  if (activeCount >= RADIO_PROXY_MAX_PER_IP) {
    return res.status(429).json({ error: "Too many active radio streams from your connection" });
  }
  radioProxyActive.set(ip, activeCount + 1);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;      
    cleaned = true;
    const c = (radioProxyActive.get(ip) || 1) - 1;
    if (c <= 0) radioProxyActive.delete(ip); else radioProxyActive.set(ip, c);
  };

  let upstream;
  try {
    ({ res: upstream } = await safeRequest(target, {
      maxRedirects: RADIO_MAX_REDIRECTS,
      timeout: RADIO_FETCH_TIMEOUT,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; RadioProxy/1.0)",
        "Icy-MetaData": "0",
        ...(req.headers.range ? { Range: req.headers.range } : {})
      }
    }));
  } catch (err) {
    cleanup();
    return res.status(502).json({ error: "Could not reach the radio stream" });
  }

  if (upstream.statusCode >= 400) {
    upstream.destroy(); cleanup();
    return res.status(502).json({ error: `Upstream returned ${upstream.statusCode}` });
  }
  const rct = String(upstream.headers["content-type"] || "").toLowerCase().split(";")[0].trim();
  if (rct && !/^(audio\/|video\/|application\/(ogg|octet-stream|vnd\.apple\.mpegurl|x-mpegurl)|binary\/octet-stream)/.test(rct)) {
    upstream.destroy(); cleanup();
    return res.status(415).json({ error: "Not an audio stream" });
  }
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Security-Policy", "sandbox; default-src 'none'");

  res.status(upstream.statusCode === 206 ? 206 : 200);
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Cache-Control", "no-cache, no-store");
  ["content-type", "content-length", "accept-ranges", "content-range", "icy-name", "icy-genre"]
    .forEach(h => { if (upstream.headers[h]) res.set(h, upstream.headers[h]); });
  if (!upstream.headers["content-type"]) res.set("Content-Type", "audio/mpeg");

  upstream.pipe(res);
  const onClose = () => { cleanup(); upstream.destroy(); };
  req.on("close", onClose);
  res.on("close", onClose);
  upstream.on("error", () => { cleanup(); res.end(); });
});
 
app.get("/api/music/browse", requireAuth, (req, res) => {
  const reqPath = req.query.path || "";
  const dirPath = safeMusicPath(reqPath);

  fs.readdir(dirPath, { withFileTypes: true }, (err, entries) => {
    if (err) return res.status(404).json({ error: "Folder not found" });

    const folders = [];
    const filesInDir = [];

    entries.forEach(entry => {
      if (entry.name.startsWith(".")) return;
      if (entry.isDirectory()) {
        folders.push(entry.name);
      } else {
        filesInDir.push(entry.name);
      }
    });

   const tracks = filesInDir
  .filter(name => AUDIO_EXTS.includes(path.extname(name).toLowerCase()))
  .map(name => {
    const base = name.replace(/\.[^/.]+$/, "");
    const artFile = filesInDir.find(f => {
      const fExt = path.extname(f).toLowerCase();
      return IMAGE_EXTS.includes(fExt) && f.replace(/\.[^/.]+$/, "") === base;
    });
   
    const videoFile = filesInDir.find(f => {
      const fExt = path.extname(f).toLowerCase();
      return VIDEO_ART_EXTS.includes(fExt) && f.replace(/\.[^/.]+$/, "") === base;
    });

    const relDir = reqPath ? reqPath.replace(/\\/g, "/").replace(/\/+$/, "") + "/" : "";
    const relPath = `${relDir}${name}`;
    const ext = path.extname(name).toLowerCase();
    let artUrl;
    if (artFile) {
      artUrl = `/music/${encodeURI(relDir + artFile)}`;
    } else if (ext === ".mp3" || ext === ".flac") {
      artUrl = musicArtUrl(relPath);
    } else {
      artUrl = null;
    }

    const videoUrl = videoFile ? `/music/${encodeURI(relDir + videoFile)}` : null;

    let mtime = 0;
    try {
      mtime = fs.statSync(path.join(dirPath, name)).mtimeMs;
    } catch (e) {}

    return {
      name,
      relPath,
      url: `/music/${encodeURI(relDir + name)}`,
      artUrl,
      videoUrl,
      mtime
    };
  });

    folders.sort((a, b) => a.localeCompare(b));
    tracks.sort((a, b) => a.name.localeCompare(b.name));

    res.json({ path: reqPath, folders, tracks });
  });
});

const gamesFilePath = path.join(__dirname, 'games.json');
app.use('/updates', express.static(path.join(__dirname, 'updates'), {
  dotfiles: 'deny',
  index: false,
  redirect: false,
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment');
    if (filePath.endsWith('.yml')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

app.get('/games.json', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(gamesFilePath, 'utf8'));
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'failed to load games.json' });
  }
});


const MUSIC_SEARCH_MAX_RESULTS = 200;
const MUSIC_SEARCH_MAX_FILES_SCANNED = 20000;

function walkMusicDir(absDir, relDir, query, results, scannedCounter) {
  if (results.length >= MUSIC_SEARCH_MAX_RESULTS) return;
  if (scannedCounter.count >= MUSIC_SEARCH_MAX_FILES_SCANNED) return;

  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch (e) {
    return;
  }

  const filesInDir = entries.filter(e => !e.isDirectory() && !e.name.startsWith(".")).map(e => e.name);
  const subDirs = entries.filter(e => e.isDirectory() && !e.name.startsWith("."));

  if (!relDir) {
  }

  for (const name of filesInDir) {
    scannedCounter.count++;
    if (scannedCounter.count > MUSIC_SEARCH_MAX_FILES_SCANNED) return;
    if (!AUDIO_EXTS.includes(path.extname(name).toLowerCase())) continue;
    if (!name.toLowerCase().includes(query)) continue;

    const base = name.replace(/\.[^/.]+$/, "");
    const artFile = filesInDir.find(f => {
      const fExt = path.extname(f).toLowerCase();
      return IMAGE_EXTS.includes(fExt) && f.replace(/\.[^/.]+$/, "") === base;
    });
  
    const videoFile = filesInDir.find(f => {
      const fExt = path.extname(f).toLowerCase();
      return VIDEO_ART_EXTS.includes(fExt) && f.replace(/\.[^/.]+$/, "") === base;
    });

    const relPath = relDir ? `${relDir}/${name}` : name;
    const ext = path.extname(name).toLowerCase();
    let artUrl;
    if (artFile) {
      artUrl = `/music/${encodeURI((relDir ? relDir + "/" : "") + artFile)}`;
    } else if (ext === ".mp3" || ext === ".flac") {
      artUrl = musicArtUrl(relPath);
    } else {
      artUrl = null;
    }


    const videoUrl = videoFile ? `/music/${encodeURI((relDir ? relDir + "/" : "") + videoFile)}` : null;

    let mtime = 0;
    try {
      mtime = fs.statSync(path.join(absDir, name)).mtimeMs;
    } catch (e) {}

    results.push({
      name,
      relPath,
      dir: relDir,
      url: `/music/${encodeURI(relPath)}`,
      artUrl,
      videoUrl,
      mtime
    });

    if (results.length >= MUSIC_SEARCH_MAX_RESULTS) return;
  }

for (const d of subDirs) {
    const nextRel = relDir ? `${relDir}/${d.name}` : d.name;
    walkMusicDir(path.join(absDir, d.name), nextRel, query, results, scannedCounter);
    if (results.length >= MUSIC_SEARCH_MAX_RESULTS) return;
  }
}

app.get("/api/music/search", requireAuth, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  if (!q) return res.json({ query: "", results: [] });

  const results = [];
  const scannedCounter = { count: 0 };
  walkMusicDir(MUSIC_ROOT, "", q, results, scannedCounter);

  res.json({ query: q, results, truncated: results.length >= MUSIC_SEARCH_MAX_RESULTS });
});


const PLAYLISTS_FILE = path.join(__dirname, "./data/playlists.json");
 
function loadPlaylistsFromDisk() {
  if (fs.existsSync(PLAYLISTS_FILE)) {
    try { return readJsonSafe(PLAYLISTS_FILE, {}); }
    catch (e) { console.error("❌ playlists.json load failed", e); }
  }
  return {};
}

const BOT_TOKENS_FILE = path.join(__dirname, "./data/botTokens.json");

function loadBotTokens() {
  if (fs.existsSync(BOT_TOKENS_FILE)) {
    try { return readJsonSafe(BOT_TOKENS_FILE, []); }
    catch (e) { console.error("❌ botTokens.json load failed", e); }
  }
  return [];
}
function saveBotTokens(tokens) {
  writeJsonSync(BOT_TOKENS_FILE, tokens);
}
let botTokens = loadBotTokens();

function getBotByToken(token) {
  if (typeof token !== "string" || !token) return null;
  return botTokens.find(t => safeEqual(t.token, token)) || null;
}
function isValidBotToken(token) {
  return !!getBotByToken(token);
}


const ROLES_FILE = path.join(__dirname, "./data/roles.json");

function loadRoles() {
  if (fs.existsSync(ROLES_FILE)) {
    try { return readJsonSafe(ROLES_FILE, []); }
    catch (e) { console.error("❌ roles.json load failed", e); }
  }
  return [];
}
function saveRoles(roles) {
  writeJsonSync(ROLES_FILE, roles);
}
let customRoles = loadRoles();
 
function savePlaylistsToDisk(playlists) {
  try {
    writeJsonSync(PLAYLISTS_FILE, playlists);
  } catch (err) {
    console.error("❌ Failed to save playlists.json:", err);
  }
}
 
let savedPlaylists = loadPlaylistsFromDisk();
 

app.get("/api/music/playlists", requireAuth, (req, res) => {
  res.json({ playlists: freshPlaylists(savedPlaylists) });
});
 
app.post("/api/music/playlists", express.json(), requireUser, (req, res) => {
  const { name, tracks, createdBy } = req.body || {};
  const userId = req.userId;
  const cleanName = (typeof name === "string" ? name.trim() : "").slice(0, 60);
  if (["__proto__", "constructor", "prototype"].includes(cleanName)) {
    return res.status(400).json({ error: "Invalid playlist name" });
  }
  if (!cleanName) return res.status(400).json({ error: "Playlist name is required" });
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return res.status(400).json({ error: "Playlist must contain at least one track" });
  }

  const requester = allUsers.get(userId);
  const isPrivileged = !!(requester && (requester.isAdmin || requester.isDeveloper));

  const existing = savedPlaylists[cleanName];
  if (existing && existing.ownerId && existing.ownerId !== userId && !isPrivileged) {
    return res.status(409).json({ error: `A playlist named "${cleanName}" already exists and belongs to someone else. Choose a different name.` });
  }

  const cleanTracks = tracks.map(t => {
    if (!t) return null;
    if (t.type === "radio") {
      if (typeof t.rawUrl !== "string") return null;
      let parsed;
      try {
        parsed = new URL(t.rawUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) return null;
      } catch (e) { return null; }
      return {
        type: "radio",
        name: String(t.name || "Live Radio Stream").slice(0, 200),
        rawUrl: String(t.rawUrl).slice(0, 1000)
      };
    }

    if (t.type === "youtube") {
      if (typeof t.videoId !== "string" || !/^[\w-]{11}$/.test(t.videoId)) return null;
      const listId = typeof t.listId === "string" && /^[\w-]{1,64}$/.test(t.listId) ? t.listId : null;
      return {
        type: "youtube",
        name: String(t.name || "YouTube video").slice(0, 200),
        artist: String(t.artist || "YouTube").slice(0, 200),
        videoId: t.videoId,
        listId
      };
    }
    if (typeof t.relPath === "string" && typeof t.url === "string") {
      return {
        type: "server",
        name: String(t.name || "").slice(0, 200),
        relPath: String(t.relPath).slice(0, 500),
        url: String(t.url).slice(0, 500),
        artUrl: t.artUrl ? String(t.artUrl).slice(0, 500) : null,
        videoUrl: t.videoUrl ? String(t.videoUrl).slice(0, 500) : null
      };
    }
    return null;
  }).filter(Boolean);

  if (cleanTracks.length === 0) {
    return res.status(400).json({ error: "No valid tracks provided" });
  }

  savedPlaylists[cleanName] = {
    createdAt: existing?.createdAt || Date.now(),
    createdBy: sanitizeString(String(requester?.username || createdBy || "Unknown"), 32),
    ownerId: userId,
    tracks: cleanTracks
  };
  savePlaylistsToDisk(savedPlaylists);

  io.emit("playlistsUpdated", { playlists: freshPlaylists(savedPlaylists) });
  res.json({ success: true, name: cleanName, playlist: savedPlaylists[cleanName] });
});
 

app.delete("/api/music/playlists/:name", requireUser, (req, res) => {
  const requester = allUsers.get(req.userId);
  const isPrivileged = !!(requester && (requester.isAdmin || requester.isDeveloper));

  if (!isPrivileged) {
    return res.status(403).json({ error: "Only admins or developers can delete playlists." });
  }

  const name = decodeURIComponent(req.params.name || "");
  if (!savedPlaylists[name]) return res.status(404).json({ error: "Playlist not found" });
  delete savedPlaylists[name];
  savePlaylistsToDisk(savedPlaylists);
  io.emit("playlistsUpdated", { playlists: freshPlaylists(savedPlaylists) });
  res.json({ success: true });
});



const embeddedArtCache = new Map(); 
const EMBEDDED_ART_CACHE_TTL = 60 * 60 * 1000; 

function cacheGetArt(key) {
  const entry = embeddedArtCache.get(key);
  if (!entry) return undefined; 
  if (Date.now() > entry.expiresAt) {
    embeddedArtCache.delete(key);
    return undefined;
  }
  return entry.value;
}
function cacheSetArt(key, value) {
  embeddedArtCache.set(key, { value, expiresAt: Date.now() + EMBEDDED_ART_CACHE_TTL });
}

async function readFileSlice(fh, start, length) {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, start);
  return buf.subarray(0, bytesRead);
}
function isGameBanned(userId) {
  const user = allUsers.get(userId);
  return !!(user && user.weedGameBanned);
}

async function extractID3ArtNode(absPath) {
  let fh;
  try {
    fh = await fs.promises.open(absPath, "r");
    const head = await readFileSlice(fh, 0, 10);
    if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return null;
    const ver = head[3];
    const size =
      ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) |
      ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    const data = await readFileSlice(fh, 10, size);
    let offset = 0;
    const frameHeaderSize = ver >= 3 ? 10 : 6;

    while (offset < data.length - frameHeaderSize) {
      let frameId, frameSize;
      if (ver >= 3) {
        frameId = data.toString("latin1", offset, offset + 4);
        frameSize = ver === 4
          ? ((data[offset+4]&0x7f)<<21)|((data[offset+5]&0x7f)<<14)|((data[offset+6]&0x7f)<<7)|(data[offset+7]&0x7f)
          : (data[offset+4]<<24)|(data[offset+5]<<16)|(data[offset+6]<<8)|data[offset+7];
        offset += 10;
      } else {
        frameId = data.toString("latin1", offset, offset + 3);
        frameSize = (data[offset+3]<<16)|(data[offset+4]<<8)|data[offset+5];
        offset += 6;
      }
      if (frameSize <= 0 || offset + frameSize > data.length) break;

      if (frameId === "APIC" || frameId === "PIC") {
        const frameData = data.subarray(offset, offset + frameSize);
        let p = 1;
        let mime = "image/jpeg";
        if (frameId === "APIC") {
          let mimeEnd = p;
          while (frameData[mimeEnd] !== 0 && mimeEnd < frameData.length) mimeEnd++;
          mime = frameData.toString("latin1", p, mimeEnd) || "image/jpeg";
          p = mimeEnd + 1;
        } else {
          const fmt = frameData.toString("latin1", p, p + 3);
          mime = fmt.toUpperCase() === "PNG" ? "image/png" : "image/jpeg";
          p += 3;
        }
        p += 1;
        while (frameData[p] !== 0 && p < frameData.length) p++;
        p += 1;
        const imgBytes = frameData.subarray(p);
        if (imgBytes.length === 0) return null;
        return { buffer: Buffer.from(imgBytes), mime };
      }
      offset += frameSize;
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}


async function extractFlacArtNode(absPath) {
  let fh;
  try {
    fh = await fs.promises.open(absPath, "r");
    const CHUNK = 2 * 1024 * 1024;
    const data = await readFileSlice(fh, 0, CHUNK);
    if (data.length < 4 || data.toString("latin1", 0, 4) !== "fLaC") return null;
    let offset = 4;
    while (offset < data.length) {
      const blockHeader = data[offset];
      const isLast = (blockHeader & 0x80) !== 0;
      const blockType = blockHeader & 0x7f;
      const blockSize = (data[offset+1]<<16)|(data[offset+2]<<8)|data[offset+3];
      offset += 4;
      if (blockType === 6) { 
        const block = data.subarray(offset, offset + blockSize);
        let p = 4; 
        const mimeLen = (block[p]<<24)|(block[p+1]<<16)|(block[p+2]<<8)|block[p+3]; p += 4;
        const mime = block.toString("latin1", p, p + mimeLen); p += mimeLen;
        const descLen = (block[p]<<24)|(block[p+1]<<16)|(block[p+2]<<8)|block[p+3]; p += 4 + descLen;
        p += 16; 
        const dataLen = (block[p]<<24)|(block[p+1]<<16)|(block[p+2]<<8)|block[p+3]; p += 4;
        const imgBytes = block.subarray(p, p + dataLen);
        if (imgBytes.length === 0) return null;
        return { buffer: Buffer.from(imgBytes), mime: mime || "image/jpeg" };
      }
      offset += blockSize;
      if (isLast) break;
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function getEmbeddedArt(relPath, absPath) {
  const cached = cacheGetArt(relPath);
  if (cached !== undefined) return cached;

  const ext = path.extname(absPath).toLowerCase();
  let art = null;
  if (ext === ".mp3") art = await extractID3ArtNode(absPath);
  else if (ext === ".flac") art = await extractFlacArtNode(absPath);

  cacheSetArt(relPath, art);
  return art;
}


app.get("/api/music/art", mediaAuth, async (req, res) => {
  const reqPath = req.query.path || "";
  if (!reqPath) return res.status(400).end();
  const absPath = safeMusicPath(reqPath);

  const art = await getEmbeddedArt(reqPath, absPath);
  if (!art) return res.status(404).end();

  res.set("Content-Type", art.mime || "image/jpeg");
  res.set("Cache-Control", "public, max-age=3600");
  res.send(art.buffer);
});


let voiceRooms = new Map();

app.use(express.json());

app.post("/api/login", express.json(), (req, res) => {
  const ip = reqIp(req);
  const now = Date.now();
  
  const attempts = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  
  if (attempts.lockedUntil > now) {
    const minutesLeft = Math.ceil((attempts.lockedUntil - now) / 60000);
    return res.status(429).json({ success: false, error: `Too many attempts. Try again at some point or don't` });
  }

  if (attempts.lockedUntil !== 0 && attempts.lockedUntil <= now) {
    loginAttempts.delete(ip);
    attempts.count = 0;
    attempts.lockedUntil = 0;
  }

  const password = req.body.password;
  if (safeEqual(password, CHAT_PASSWORD)) {
    loginAttempts.delete(ip);
    return res.json({ success: true, token: sessions.issueGateToken({ ip }) });
  }

  attempts.count++;
  loginAttempts.set(ip, attempts);

  if (attempts.count >= 3) {
    attempts.lockedUntil = now + (60 * 60 * 1000);
    loginAttempts.set(ip, attempts);
    return res.status(429).json({ success: false, error: "Too many attempts. Locked until i says so :)." });
  }

  const remaining = 3 - attempts.count;
  return res.status(401).json({ 
    success: false, 
    error: `Incorrect password. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
  });
});
function requireAuth(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!sessions.verifyGateToken(token)) return res.status(401).json({ error: "Unauthorized" });
  next();
}

function requireUser(req, res, next) {
  requireAuth(req, res, () => {
    const id = req.headers["x-user-id"];
    const tok = req.headers["x-session"];
    if (!verifySession(id, tok) || !allUsers.has(id)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    req.userId = id;
    next();
  });
}

const keyLoginAttempts = new Map();

function reqIp(req) {
  const ra = req.socket.remoteAddress || "unknown";
  const fromLocalProxy = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
  return (fromLocalProxy && req.headers["x-real-ip"]) || ra;
}


app.post("/api/account/generate", requireAuth, (req, res) => {
  const ip = reqIp(req);
  const now = Date.now();
  let attempts = accountCreationAttempts.get(ip) || { count: 0, resetTime: now + ACCOUNT_CREATION_WINDOW };
  if (now > attempts.resetTime) attempts = { count: 0, resetTime: now + ACCOUNT_CREATION_WINDOW };

  if (attempts.count >= ACCOUNT_CREATION_LIMIT) {
    return res.status(429).json({ success: false, error: `Too many new accounts from your IP. Limit is ${ACCOUNT_CREATION_LIMIT} per hour.` });
  }
  attempts.count++;
  accountCreationAttempts.set(ip, attempts);

  const id = crypto.randomUUID();
  let username;
  do { username = "Anonymous #" + Math.floor(Math.random() * 10000); } while (usernameTaken(username, null));
  const avatar = `/avatars/default${Math.floor(Math.random() * 9) + 1}.png`;

  allUsers.set(id, {
    id, username, avatar,
    xp: 0, level: 1,
    usernameColor: "username-cyan",
    badge: null, banner: "",
    isAdmin: false,
    lastActive: Date.now()
  });
  saveUsers();

  const sessionToken = signSession(id);
  console.log(`🆕 Account generated: ${username} IP: ${ip}`);
  res.json({ success: true, id, sessionToken, username, avatar, key: makeLoginKey(id) });
});

app.post("/api/logout", requireAuth, (req, res) => {
  const bearer = (req.headers.authorization || "").slice(7);
  sessions.revokeGateToken(bearer);
  const sessionToken = req.body && req.body.sessionToken;
  if (typeof sessionToken === "string") sessions.revokeSession(sessionToken);
  res.json({ success: true });
});

app.post("/api/account/key", requireAuth, (req, res) => {
  const { id, sessionToken } = req.body || {};
  if (!verifySession(id, sessionToken) || !allUsers.has(id)) return res.status(401).json({ error: "Invalid" });
  res.json({ key: makeLoginKey(id) });
});

app.post("/api/account/login", requireAuth, (req, res) => {
  const ip = reqIp(req);
  const now = Date.now();
  const rec = keyLoginAttempts.get(ip) || { count: 0, resetTime: now + 10 * 60 * 1000 };
  if (now > rec.resetTime) { rec.count = 0; rec.resetTime = now + 10 * 60 * 1000; }
  if (rec.count >= 5) {
    return res.status(429).json({ success: false, error: "Too many attempts. Try again later." });
  }

  const raw = String(req.body?.key || "").trim();
  let id = idFromLoginKey(raw);
  if (!id) {
    const dot = raw.lastIndexOf(".");
    const oldId = dot > 0 ? raw.slice(0, dot) : "";
    if (oldId && verifyLegacySession(oldId, raw.slice(dot + 1))) id = oldId;
  }
  if (!id || !allUsers.has(id)) {
    rec.count++;
    keyLoginAttempts.set(ip, rec);
    return res.status(401).json({ success: false, error: "Invalid key." });
  }
  const sessionToken = signSession(id);

  keyLoginAttempts.delete(ip);
  const u = allUsers.get(id);
  res.json({
    success: true, id, sessionToken,
    username: u.username,
    avatar: u.avatar,
    usernameColor: u.usernameColor || "username-cyan"
  });
});



const dmCalls = new Map(); 
const callInviteCooldown = new Map();

function userBusy(uid) {
  for (const c of dmCalls.values()) {
    if (c.members.has(uid) || c.invites.has(uid)) return true;
  }
  return false;
}

function endCall(room, reason, by) {
  const c = dmCalls.get(room);
  if (!c) return;
  clearTimeout(c.timer);
  dmCalls.delete(room);
  c.invites.forEach((inv, uid) => {
    clearTimeout(inv.timer);
    emitToUser(uid, "callEnded", { room, reason: "canceled" });
  });
  c.members.forEach(uid => emitToUser(uid, "callEnded", { room, reason }));
}

const { AccessToken } = require("livekit-server-sdk");

app.post("/api/livekit-token", express.json(), requireUser, async (req, res) => {
if (VOICE_PROVIDER !== "livekit") return res.status(404).json({ error: "LiveKit is not the active voice provider" });
const room = req.body?.room;
const dm = typeof room === "string" ? dmCalls.get(room) : null;
const isDm = !!dm && dm.accepted && dm.members.has(req.userId);
if (typeof room !== "string" || !(isDm || dynamicChannels.some(c => c.type === "voice" && c.id === room))) {
  return res.status(400).json({ error: "Invalid room" });
}

  const isBot = req.body?.bot === true;                 
  const u = allUsers.get(req.userId);

  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: isBot ? `bot-${req.userId}` : req.userId,    
    name: isBot ? "🎵 Music Bot" : (u?.username || "Anonymous"),
    ...(isBot ? { attributes: { isBot: "true" } } : {}),   
    ttl: "2h"
  });
  at.addGrant({
    roomJoin: true,
    room,
    canPublish: true,
    canSubscribe: !isBot,                               
    canUpdateOwnMetadata: true
  });
  res.set("Cache-Control", "no-store").json({ token: await at.toJwt() });
});

app.get("/api/livekit-config", requireUser, (req, res) => {
  if (VOICE_PROVIDER !== "livekit") return res.status(404).json({ error: "LiveKit is not the active voice provider" });
  const lk = serverConfig.livekit || {};
  if (!lk.url) return res.status(500).json({ error: "LiveKit not configured" });
  res.set("Cache-Control", "no-store").json({
    url: lk.url,
    screenShare: lk.screenShare,
    camera: lk.camera,
    speaking: lk.speaking
  });
});


let whisperGroups = []; 
let groupWhispers = []; 



function getGroupMembersPayload(group) {
  return group.memberIds.map(id => {
    const dbUser = allUsers.get(id);
    const onlineUser = onlineUsers.get(id);
    return {
      userId: id,
      username: onlineUser?.username || dbUser?.username || "Unknown",
      avatar: onlineUser?.avatar || dbUser?.avatar || "/avatars/default1.png"
    };
  });
}


function emitToUser(userId, event, payload) {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  sockets.forEach(sockId => io.to(sockId).emit(event, payload));
}



app.get('/api/gifs/search', requireAuth, async (req, res) => {
const query = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : "";
const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 100);

  if (!query) {
    return res.status(400).json({ error: 'Query required' });
  }

  const cacheKey = `search:${query.toLowerCase().trim()}:${limit}`;
  const cached = getCached(cacheKey);
  if (cached) {
    console.log(`⚡ Cache hit: "${query}"`);
    return res.json(cached);
  }

  try {
    const response = await fetch(
      `https://api.klipy.co/api/v1/${KLIPY_API_KEY}/gifs/search?q=${encodeURIComponent(query)}&per_page=${limit}&content_filter=high`
    );

    const raw = await response.json();

    const items = raw?.data?.data || raw?.data?.items || [];
    const normalized = items.map(item => ({
      id: item.id,
      images: {
        fixed_height_small: { url: item.file?.sm?.gif?.url || item.file?.md?.gif?.url },
        original: { url: item.file?.hd?.gif?.url || item.file?.md?.gif?.url }
      }
    }));

    const result = { data: normalized };
    setCached(cacheKey, result, GIF_SEARCH_TTL);
    res.json(result);
  } catch (error) {
    console.error('Klipy error:', error);
    res.status(500).json({ error: 'Failed to fetch GIFs' });
  }
});

app.get('/api/gifs/trending', requireAuth, async (req, res) => {
  const limit = req.query.limit || 48;
  const cacheKey = `trending:${limit}`;
  const cached = getCached(cacheKey);
  if (cached) {
    console.log(`⚡ Cache hit: trending`);
    return res.json(cached);
  }

  try {
    const response = await fetch(
      `https://api.klipy.co/api/v1/${KLIPY_API_KEY}/gifs/trending?per_page=${limit}&content_filter=high`
    );

    const raw = await response.json();
    const items = raw?.data?.data || raw?.data?.items || [];
    const normalized = items.map(item => ({
      id: item.id,
      images: {
        fixed_height_small: { url: item.file?.sm?.gif?.url || item.file?.md?.gif?.url },
        original: { url: item.file?.hd?.gif?.url || item.file?.md?.gif?.url }
      }
    }));

    const result = { data: normalized };
    setCached(cacheKey, result, GIF_TRENDING_TTL);
    res.json(result);
  } catch (error) {
    console.error('Klipy error:', error);
    res.status(500).json({ error: 'Failed to fetch GIFs' });
  }
});


const SAFE_IMG_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp"
};

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, "public/avatars/"),
    filename: (req, file, cb) => {
      const ext = SAFE_IMG_EXT[file.mimetype];
      if (!ext) return cb(new Error("Invalid file type"));
      cb(null, `${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Invalid file type"), false);
    cb(null, true);
  }
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, "uploads/"),
    filename: (req, file, cb) => {
      const ext = ALLOWED_UPLOAD_EXT[file.mimetype];
      if (!ext) return cb(new Error("Unsupported file type"), false);
      cb(null, `${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_UPLOAD_EXT[file.mimetype]) return cb(new Error("Invalid file type"), false);
    cb(null, true);
  }
});

app.post("/upload-avatar", requireAuth, avatarUpload.single("avatar"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  res.json({ url: `/avatars/${req.file.filename}` });
});

app.post("/upload-image", requireAuth, upload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  const isVideo = req.file.mimetype.startsWith("video/");
  const isAudio = req.file.mimetype.startsWith("audio/");
  const isText = req.file.mimetype.startsWith("text/") || req.file.mimetype === "application/json";

  if (isVideo) {
    return res.json({ url: `/uploads/${req.file.filename}`, type: "video" });
  }

  if (isAudio) {
    const safeDisplayName = path.basename(req.file.originalname || "audio")
      .replace(/[\/\\]/g, "")
      .slice(0, 100);
    return res.json({
      url: `/uploads/${req.file.filename}`,
      type: "audio",
      filename: safeDisplayName,
      size: req.file.size
    });
  }

  if (isText) {
    const safeDisplayName = path.basename(req.file.originalname || "file")
      .replace(/[\/\\]/g, "")
      .slice(0, 100);

    return res.json({
      url: `/uploads/${req.file.filename}`,
      type: "file",
      filename: safeDisplayName,
      size: req.file.size
    });
  }

  const ext = path.extname(req.file.filename).toLowerCase(); 
  const gifAllowed = ext === ".gif";

  try {
    if (!gifAllowed) {
      const tempPath = req.file.path + "_tmp";
      await sharp(req.file.path, { limitInputPixels: 25000000 })
        .resize({ width: 2000, fit: 'inside', withoutEnlargement: true })
        .toFile(tempPath);
      await fs.promises.unlink(req.file.path);
      await fs.promises.rename(tempPath, req.file.path);
    }
    res.json({ url: `/uploads/${req.file.filename}` });
  } catch (err) {
    fs.unlink(req.file.path, () => {});
    console.error(err);
    res.status(500).json({ error: "Failed to process image" });
  }
});



const handshakeFails = new Map();
function handshakeBlocked(ip) {
  const r = handshakeFails.get(ip);
  return !!r && Date.now() < r.resetTime && r.count >= 20;
}
function noteHandshakeFail(ip) {
  const now = Date.now();
  let r = handshakeFails.get(ip);
  if (!r || now > r.resetTime) r = { count: 0, resetTime: now + 10 * 60 * 1000 };
  r.count++;
  handshakeFails.set(ip, r);
}

io.use((socket, next) => {
  const ip = getClientIp(socket);
  if (handshakeBlocked(ip)) return next(new Error("Too many attempts"));

  const a = socket.handshake.auth || {};

  const botRec = getBotByToken(a.token);
  if (botRec) { socket.isBotToken = true; socket.botRecord = botRec; return next(); }

  if (sessions.verifyGateToken(a.token) && verifySession(a.id, a.sessionToken) && allUsers.has(a.id)) {
    return next();
  }

  noteHandshakeFail(ip);

  const kind = sessions.verifyGateToken(a.token) ? "RIGHT-token-no-session" : "wrong-token";
  const t = String(a.token || "");
  const fp = crypto.createHash("sha256").update(t).digest("hex").slice(0, 10);
  const shape = /^[0-9a-f]{48}$/i.test(t) ? "looks-like-bot-token"
              : t.length === String(CHAT_PASSWORD).length ? "same-length-as-password"
              : "other";
  console.log(`🚫 handshake rejected ip=${ip} kind=${kind} len=${t.length} shape=${shape} fp=${fp} hasId=${!!a.id} hasSess=${!!a.sessionToken} ua=${socket.handshake.headers['user-agent']}`);
  return next(new Error("Invalid or missing token"));
});


const accountCreationAttempts = new Map(); 
const ACCOUNT_CREATION_LIMIT = 2;
const ACCOUNT_CREATION_WINDOW = 60 * 60 * 1000;
const packageJson = require('./package.json');

function computeUnseenCount(channel, userId) {
  const channelMessages = messagesByChannel.get(channel) || [];
  let unseenCount = 0;

  channelMessages.forEach(msg => {
    const hasSeen = msg.seenBy && msg.seenBy.some(s => s.userId === userId);
    if (!hasSeen && msg.userId !== userId) unseenCount++;
  });

  const postsInChannel = forumPostsByChannel.get(channel) || [];
  postsInChannel.forEach(post => {
    const replies = forumPostMessages.get(post.id) || [];
    replies.forEach(msg => {
      const hasSeen = msg.seenBy && msg.seenBy.some(s => s.userId === userId);
      if (!hasSeen && msg.userId !== userId) unseenCount++;
    });
  });

  return unseenCount;
}


const MOON_MAX_BET_CHIPS = 20000;
const MOON_HOUSE_EDGE = 0.01;
const MOON_MAX_LEVERAGE = 1000;
const MOON_MIN_LEVERAGE = 1;
const MOON_COINS = ["ZEC", "ETH", "SOL", "DOGE"];
const MOON_COINBASE_PRODUCT = { ZEC: "ZEC-USD", ETH: "ETH-USD", SOL: "SOL-USD", DOGE: "DOGE-USD" };
const MOON_COINGECKO_ID = { ZEC: "zcash", ETH: "ethereum", SOL: "solana", DOGE: "dogecoin" };
const MOON_LEADERBOARD_FILE = path.join(__dirname, "./data/moonLeaderboard.json");
const MOON_LEADERBOARD_TOP_N = 10;
const MOON_PRICE_POLL_MS = 500;  
const MOON_POSITION_MIN_HOLD_MS = 3000;     
                                      
const MOON_HISTORY_MAX_POINTS = 3000;
 
let moonLeaderboard = new Map();
const moonSessions = new Map();
const moonPrices = new Map();
const moonPriceHistory = new Map();
let moonPriceInterval = null;
let moonConsecutiveFailures = 0;
 
MOON_COINS.forEach(c => {
  moonPrices.set(c, { price: 0, lastUpdate: 0 });
  moonPriceHistory.set(c, []);
});
 
function moonLoadLeaderboard() {
  if (fs.existsSync(MOON_LEADERBOARD_FILE)) {
    try {
      const data = readJsonSafe(MOON_LEADERBOARD_FILE, {});
      moonLeaderboard = new Map(Object.entries(data));
      console.log(`✅ Loaded moon leaderboard (${moonLeaderboard.size} players)`);
    } catch (e) { console.error("❌ moonLeaderboard.json load failed", e); }
  }
}
function moonSaveLeaderboard() {
  try {
    writeJsonSync(MOON_LEADERBOARD_FILE, Object.fromEntries(moonLeaderboard));
  } catch (e) { console.error("❌ Failed to save moonLeaderboard.json:", e); }
}
moonLoadLeaderboard();
 
function moonRecordResult(userId, multiplier, payoutChips, coinId, leverage) {
  const current = moonLeaderboard.get(userId);
  if (!current || payoutChips > current.payout) {
    moonLeaderboard.set(userId, { multiplier, payout: payoutChips, ts: Date.now() });
    moonSaveLeaderboard();
  }
  
 
  const user = onlineUsers.get(userId) || allUsers.get(userId);
  moonRecentWins.unshift({
    userId,
    username: user?.username || "Unknown",
    avatar: user?.avatar || "/avatars/default1.png",
    multiplier,
    payout: payoutChips,
    coinId,
    leverage,
    ts: Date.now()
  });
  if (moonRecentWins.length > MOON_RECENT_WINS_MAX) moonRecentWins.pop();
}

function moonBuildPublicFeedPayload() {
  return moonRecentWins.slice(0, 12).map(w => ({
    userId: w.userId,
    username: w.username,
    avatar: w.avatar,
    multiplier: w.multiplier,
    payout: w.payout,
    coinId: w.coinId,
    leverage: w.leverage
  }));
}
 
function moonBuildLeaderboardPayload() {
  return Array.from(moonLeaderboard.entries())
    .map(([userId, entry]) => {
      const online = onlineUsers.get(userId);
      const db = allUsers.get(userId);
      return {
        userId,
        username: online?.username || db?.username || "Unknown",
        avatar: online?.avatar || db?.avatar || "/avatars/default1.png",
        multiplier: entry.multiplier,
        payout: entry.payout
      };
    })
    .sort((a, b) => b.payout - a.payout)
    .slice(0, MOON_LEADERBOARD_TOP_N);
}
 
function moonBroadcastLeaderboard() {
  io.emit("moonLeaderboardState", {
    leaders: moonBuildLeaderboardPayload(),
    publicFeed: moonBuildPublicFeedPayload()
  });
}
 
function moonCurrentPrice(coinId) {
  return moonPrices.get(coinId)?.price || 0;
}
 
function moonCalcBustPrice(entryPrice, leverage, direction) {
  const move = 1 / leverage;
  if (direction === "long") return entryPrice * (1 - move);
  return entryPrice * (1 + move);
}
 
function moonCalcEquity(session, currentPrice) {
  if (!session || !session.active) return 0;
  const { entryPrice, leverage, direction, wager } = session;
  let priceMove;
  if (direction === "long") priceMove = (currentPrice - entryPrice) / entryPrice;
  else priceMove = (entryPrice - currentPrice) / entryPrice;
  const equity = wager * (1 + leverage * priceMove);
  return Math.max(0, equity);
}
 
function moonCalcMultiplier(session, currentPrice) {
  const equity = moonCalcEquity(session, currentPrice);
  return session.wager > 0 ? equity / session.wager : 0;
}
 

async function moonFetchLivePrices() {
  try {
    const now = Date.now();
    const payload = {};
    const results = await Promise.allSettled(
      MOON_COINS.map(coin =>
        fetch(`https://api.exchange.coinbase.com/products/${MOON_COINBASE_PRODUCT[coin]}/ticker`, {
          signal: AbortSignal.timeout(3000),
          headers: { "User-Agent": "moon-price-feed" } 
        }).then(r => {
          if (!r.ok) throw new Error(`Coinbase ${r.status}`);
          return r.json();
        }).then(d => ({
          coin,
          price: parseFloat(d.price),
          bid: parseFloat(d.bid),
          ask: parseFloat(d.ask)
        }))
      )
    );
 
 
    results.forEach(r => {
      if (r.status !== "fulfilled") return;
      const { coin, price, bid, ask } = r.value;
      if (!Number.isFinite(price) || price <= 0) return;
 
      const low = Number.isFinite(bid) && bid > 0 ? Math.min(bid, price) : price;
      const high = Number.isFinite(ask) && ask > 0 ? Math.max(ask, price) : price;
 
      moonPrices.set(coin, { price, lastUpdate: now });
      const hist = moonPriceHistory.get(coin);
      hist.push({ t: now, price, low, high });
      if (hist.length > MOON_HISTORY_MAX_POINTS) hist.shift();
      payload[coin] = { price, low, high }; 
                                             
    });
 
    const failCount = results.filter(r => r.status === "rejected").length;
    if (failCount === MOON_COINS.length) {
      moonConsecutiveFailures++;
      if (moonConsecutiveFailures === 1 || moonConsecutiveFailures % 20 === 0) {
        console.error("❌ Moon: all Coinbase price fetches failed", results.find(r => r.status === "rejected")?.reason?.message);
      }
      return; 
    }
    moonConsecutiveFailures = 0;
 
    if (Object.keys(payload).length) io.emit("moonPriceUpdate", payload);
 
    moonSessions.forEach((session, userId) => {
      if (!session.active) return;
      const price = moonCurrentPrice(session.coinId);
      if (!price) return;
      const busted = session.direction === "long"
        ? price <= session.bustPrice
        : price >= session.bustPrice;
 
      if (busted) {
        session.active = false;
        session.closedAt = Date.now();
        emitToUser(userId, "moonPositionClosed", {
          reason: "bust",
          equity: 0,
          multiplier: 0,
          payoutChips: 0,
          account: session.useBonus ? "bonus" : "normal",
          balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId),
          finalPrice: price
        });
        moonSessions.delete(userId);
      } else {
        emitToUser(userId, "moonPositionUpdate", {
          currentPrice: price,
          equity: Math.floor(moonCalcEquity(session, price) * 100) / 100,
          multiplier: Math.floor(moonCalcMultiplier(session, price) * 100) / 100,
          bustPrice: session.bustPrice
        });
      }
    });
  } catch (e) {
    console.error("❌ Moon live price fetch failed:", e.message);
  }
}

function normName(v) {
  return String(v).replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").normalize("NFKC").trim().toLowerCase();
}
function usernameTaken(name, exceptId) {
  const n = normName(name);
  for (const [id, u] of allUsers) {
    if (id !== exceptId && normName(u.username) === n) return true;
  }
  return false;
}
function cleanUsername(v) {
  if (typeof v !== "string") return null;
  const n = v.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").trim();
  if (n.length < 1 || n.length > 32) return null;
  if (/[<>"&\u0000-\u001f]/.test(n)) return null;
  return n;
}
 

const moonDailyKlines = new Map();
 const moonRecentWins = [];
const MOON_RECENT_WINS_MAX = 50;
async function moonSeedHistory() {
  for (const coin of MOON_COINS) {
    try {
      const id = MOON_COINGECKO_ID[coin];
      const res = await fetch(
        `https://api.coingecko.com/api/v3/coins/${id}/ohlc?vs_currency=usd&days=1`,
        { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "moon-price-feed" } }
      );
      if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
      const rows = await res.json();
      const klines = rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
      moonDailyKlines.set(coin, klines);
      const last = klines[klines.length - 1];
      if (last) moonPrices.set(coin, { price: last.c, lastUpdate: Date.now() });
      console.log(`✅ Seeded ${klines.length} real OHLC candles for ${coin} (1D view)`);
      await new Promise(r => setTimeout(r, 1500));
    } catch (e) {
      console.error(`❌ Failed to seed OHLC for ${coin}:`, e.message);
    }
  }
}
 
if (!moonPriceInterval) {
  moonSeedHistory()
    .catch(e => console.error("❌ moonSeedHistory failed:", e.message))
    .finally(() => {
      moonPriceInterval = setInterval(moonFetchLivePrices, MOON_PRICE_POLL_MS);
      moonFetchLivePrices();
    });
}

const HUMAN_MESSAGE_TYPES = new Set(["text", "image", "video", "audio", "file"]);

function buildHumanMessage(data, now) {
  const type = String(data.type || "text");
  if (!HUMAN_MESSAGE_TYPES.has(type)) return null;       

  const encrypted = data.encrypted === true;
  let encPayload = null;
  if (encrypted) {
    try { if (JSON.stringify(data.encPayload).length <= 16000) encPayload = data.encPayload; } catch {}
    if (!encPayload) return null;
  }

  const text = typeof data.text === "string" ? data.text.slice(0, type === "text" ? 4000 : 2000) : "";
  if (!text && !encrypted) return null;
  if (type === "image" && !/^(https?:\/\/|\/(uploads|avatars)\/)/i.test(text)) return null;

  const idOk = typeof data.id === "string" && /^[0-9a-f-]{36}$/i.test(data.id)
    && !messages.some(m => m.id === data.id);

  return {
    id: idOk ? data.id : crypto.randomUUID(),
    userId: data.userId, username: data.username, avatar: data.avatar,
    usernameColor: data.usernameColor, badge: data.badge, level: data.level,
    isAdmin: data.isAdmin, isDeveloper: data.isDeveloper, isPromptEngineer: data.isPromptEngineer,
    prestigeBadge: data.prestigeBadge, customRoleIds: data.customRoleIds,
    type, text, channel: data.channel, time: now,
    fileName: typeof data.fileName === "string" ? data.fileName.slice(0, 100) : undefined,
    encrypted, encPayload,
    isRoomMention: type === "text" && text.includes("@room"),
    seenBy: []
  };
}

function cleanProfileField(field, v) {
  switch (field) {
    case "username": {
      const n = cleanUsername(v);
      return n ? { ok: true, value: n } : { ok: false };
    }
    case "customStatus":
      return { ok: true, value: String(v).slice(0, 100) };
    case "badge":
    case "prestigeBadge":
      return (v === null || (typeof v === "string" &&
        /^(\/avatars\/)?[\w.-]{1,80}\.(png|jpe?g|gif|webp|svg)$/i.test(v)))
        ? { ok: true, value: v } : { ok: false };
    case "usernameColor":
      return (typeof v === "string" && /^(username-[\w-]{1,30}|#[0-9a-f]{6})$/i.test(v))
        ? { ok: true, value: v } : { ok: false };
    case "avatar":
    case "banner":
    case "profileHeader":
      if (v === null || v === "") return { ok: true, value: v };  
      return { ok: true, value: sanitizeAvatar(v) };
    default:
      return { ok: true, value: v };  
  }
}


function cleanOr(field, v, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  const r = cleanProfileField(field, v);
  return r.ok ? r.value : fallback;
}

const eventBuckets = new Map();
function rateLimited(userId, key, max, windowMs) {
  const now = Date.now();
  const k = userId + ":" + key;
  const b = eventBuckets.get(k);
  if (!b || now - b.start > windowMs) { eventBuckets.set(k, { start: now, count: 1 }); return false; }
  b.count++;
  return b.count > max;
}
setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, b] of eventBuckets) if (b.start < cutoff) eventBuckets.delete(k);
}, 5 * 60 * 1000).unref();


function coarseDevice(ua) {
  ua = String(ua || "");
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone";
  if (/Windows|Win(32|64)/i.test(ua)) return "Win";
  if (/Macintosh|Mac OS/i.test(ua)) return "Mac";
  if (/Linux|X11/i.test(ua)) return "Linux";
  if (/bot|node/i.test(ua)) return "Bot";
  return "";
}
function cleanVoiceReason(v) {
  return String(v ?? "")
    .replace(/[\u0000-\u001f\u007f\u200B-\u200F\u2060\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

io.on("connection", (socket) => {
  socket.pendingPackets = [];

  console.log(`🔌 conn ${socket.id} ip=${getClientIp(socket)} ua=${socket.handshake.headers['user-agent']} bot=${!!socket.isBotToken}`);
  setTimeout(() => {
    if (!socket.userId) console.log(`⚠️ ${socket.id} connected but never joined`);
  }, 15000);

  socket.use((packet, next) => {
    if (packet[0] === "join" || socket.userId) return next();
    if (socket.pendingPackets.length < 50) socket.pendingPackets.push(packet);
  });

  function flushPendingPackets() {
    const queued = socket.pendingPackets || [];
    socket.pendingPackets = [];
    for (const [event, ...args] of queued) {
      socket.listeners(event).forEach(fn => {
        try { fn(...args); } catch (e) { console.error(`❌ replay of ${event} failed:`, e); }
      });
    }
  }

socket.emit('serverConfig', {
    voiceProvider: VOICE_PROVIDER,
    jitsi: serverConfig.jitsi || null,
    server: { ...serverConfig.public, vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null },
    serverBanner: currentServerBanner,
    pepeList: emoteConfig.pepeList,
    profileEffects: emoteConfig.profileEffects || [],
    prestigeBadges: emoteConfig.prestigeBadges || [],
    version: packageJson.version
  });


  socket.on("drawGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("drawState", { strokes: drawStrokes, canClear: !!socket.isAdmin });
});

socket.on("drawStart", (d) => {
  if (!socket.userId || socket.isBot || !d) return;
  if (rateLimited(socket.userId, "drawStart", 30, 5000)) return;
  if (typeof d.id !== "string" || !/^[\w-]{6,40}$/.test(d.id)) return;
  if (drawStrokes.some(s => s.id === d.id)) return;
  if (!DRAW_TOOLS.has(d.tool)) return;
  if (typeof d.color !== "string" || !/^#[0-9a-f]{6}$/i.test(d.color)) return;

  const tool = d.tool;
  const stroke = {
    id: d.id,
    userId: socket.userId,
    tool,
    color: d.color,
    size: Math.max(1, Math.min(40, Math.floor(Number(d.size)) || 4)),
    opacity: Math.max(0.05, Math.min(1, Number(d.opacity) || 1)),
    filled: d.filled === true,
    text: "",
    pts: drawCleanPts(d.pts, DRAW_SHAPES.has(tool) ? 2 : 1),
    done: DRAW_INSTANT.has(tool)
  };
  if (!stroke.pts.length) return;
  if (tool === "text") {
    stroke.text = typeof d.text === "string" ? d.text.replace(/[\u0000-\u001f]/g, "").slice(0, 200) : "";
    if (!stroke.text) return;
  }

  drawStrokes.push(stroke);
  if (drawStrokes.length > DRAW_MAX_STROKES) drawStrokes.shift();
  drawRedo.delete(socket.userId);
  socket.to("joined").emit("drawStart", stroke);
});

socket.on("drawPoints", (d) => {
  if (!socket.userId || socket.isBot || !d) return;
  if (rateLimited(socket.userId, "drawPts", 50, 1000)) return;
  const stroke = drawStrokes.find(s => s.id === d.id && s.userId === socket.userId);
  if (!stroke || stroke.done) return;

  if (DRAW_SHAPES.has(stroke.tool)) {
    const pts = drawCleanPts(d.pts, 2);
    if (!pts.length) return;
    stroke.pts = pts;
    socket.to("joined").emit("drawPoints", { id: stroke.id, pts, replace: true });
    return;
  }
  const clean = drawCleanPts(d.pts, 50);
  if (!clean.length || stroke.pts.length + clean.length > DRAW_MAX_PTS) return;
  stroke.pts.push(...clean);
  socket.to("joined").emit("drawPoints", { id: stroke.id, pts: clean });
});

socket.on("drawEnd", (d) => {
  if (!socket.userId || socket.isBot || !d) return;
  const stroke = drawStrokes.find(s => s.id === d.id && s.userId === socket.userId);
  if (!stroke || stroke.done) return;
  stroke.done = true;
  socket.to("joined").emit("drawEnd", { id: stroke.id });
});

socket.on("drawUndo", () => {
  if (!socket.userId || socket.isBot) return;
  if (rateLimited(socket.userId, "drawUndo", 15, 3000)) return;
  for (let i = drawStrokes.length - 1; i >= 0; i--) {
    if (drawStrokes[i].userId === socket.userId) {
      const [removed] = drawStrokes.splice(i, 1);
      removed.done = true;
      const stack = drawRedo.get(socket.userId) || [];
      stack.push(removed);
      if (stack.length > 50) stack.shift();
      drawRedo.set(socket.userId, stack);
      io.emit("drawUndo", { id: removed.id });
      return;
    }
  }
});

socket.on("drawRedo", () => {
  if (!socket.userId || socket.isBot) return;
  if (rateLimited(socket.userId, "drawRedo", 15, 3000)) return;
  const stack = drawRedo.get(socket.userId);
  if (!stack || !stack.length) return;
  const stroke = stack.pop();
  drawStrokes.push(stroke);
  io.emit("drawRedo", stroke);
});

socket.on("drawCursor", (d) => {
  if (!socket.userId || socket.isBot || !d) return;
  if (d.leave) { socket.to("joined").emit("drawCursorLeave", { userId: socket.userId }); return; }
  if (rateLimited(socket.userId, "drawCur", 40, 1000)) return;
  const x = Number(d.x), y = Number(d.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (!DRAW_TOOLS.has(d.tool) && d.tool !== "eyedropper") return;
  if (typeof d.color !== "string" || !/^#[0-9a-f]{6}$/i.test(d.color)) return;
  const u = onlineUsers.get(socket.userId) || allUsers.get(socket.userId) || {};
  socket.to("joined").emit("drawCursor", {
    userId: socket.userId,
    username: sanitizeString(u.username || "Anonymous", 32),
    avatar: sanitizeAvatar(u.avatar),
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    tool: d.tool,
    color: d.color,
    drawing: d.drawing === true
  });
});

socket.on("drawClear", () => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  drawStrokes = [];
  drawRedo.clear();
  io.emit("drawClear");
});


socket.on("disconnect", () => {
  if (!socket.userId) return;
  drawStrokes.forEach(s => {
    if (s.userId === socket.userId && !s.done) { s.done = true; io.emit("drawEnd", { id: s.id }); }
  });
  io.emit("drawCursorLeave", { userId: socket.userId });
});


socket.on("getChannels", () => {
  socket.emit("channelList", dynamicChannels);
});

socket.on("callInviteCancel", (data) => {
  const c = dmCalls.get(data?.room);
  const to = data?.to;
  const inv = c?.invites.get(to);
  if (!inv || inv.from !== socket.userId) return;
  clearTimeout(inv.timer);
  c.invites.delete(to);
  emitToUser(to, "callEnded", { room: data.room, reason: "canceled" });
});

socket.on("callInvite", (data) => {
  if (!socket.userId || socket.isBot) return;
  const from = socket.userId, to = data?.to;
  if (!to || to === from || !allUsers.has(to)) return;

  const now = Date.now();
  if (now - (callInviteCooldown.get(from) || 0) < 2000) return;
  callInviteCooldown.set(from, now);

  if (!userSockets.get(to)?.size) { socket.emit("callFailed", { msg: "User is offline." }); return; }

  const me = onlineUsers.get(from) || allUsers.get(from) || {};
  const fromInfo = {
    userId: from,
    username: me.username || "Anonymous",
    avatar: sanitizeAvatar(me.avatar),
    usernameColor: me.usernameColor || "username-cyan"
  };

 
  if (data?.room) {
    const c = dmCalls.get(data.room);
    if (!c || !c.accepted || !c.members.has(from)) {
      socket.emit("callFailed", { msg: "You're not in that call." }); return;
    }
    if (userBusy(to)) { socket.emit("callFailed", { msg: "User is already in a call." }); return; }

    c.invites.set(to, { from, timer: null });
    emitToUser(to, "callIncoming", { room: data.room, from: fromInfo });
    return;
  }


  if (userBusy(from)) { socket.emit("callFailed", { msg: "You're already in a call." }); return; }
  if (userBusy(to))   { socket.emit("callFailed", { msg: "User is already in a call." }); return; }

  const room = "dm-" + crypto.randomBytes(8).toString("hex");
  dmCalls.set(room, {
    from, to, accepted: false, timer: null,
      members: new Set([from, to]),
      invites: new Map()
    });

  emitToUser(to, "callIncoming", { room, from: fromInfo });
  socket.emit("callRinging", { room, to });
});

socket.on("callAccept", (data) => {
  const c = dmCalls.get(data?.room);
  const inv = c?.invites.get(socket.userId);
  if (inv) {
    clearTimeout(inv.timer);
    c.invites.delete(socket.userId);
    c.members.add(socket.userId);
    emitToUser(socket.userId, "callAccepted", { room: data.room });
    return;
  }

  
  if (!c || c.to !== socket.userId || c.accepted) return;
  c.accepted = true;
  clearTimeout(c.timer);
  emitToUser(c.from, "callAccepted", { room: data.room });
  emitToUser(c.to, "callAccepted", { room: data.room });
});

socket.on("callDecline", (data) => {
  const c = dmCalls.get(data?.room);
  const inv = c?.invites.get(socket.userId);
  if (inv) {
    clearTimeout(inv.timer);
    c.invites.delete(socket.userId);
    emitToUser(inv.from, "callFailed", { msg: "Invite declined." });
    return;
  }


  if (!c || c.to !== socket.userId || c.accepted) return;
  endCall(data.room, "declined", socket.userId);
});

socket.on("callEnd", (data) => {
  const c = dmCalls.get(data?.room);
  if (c?.accepted && c.members.size > 2 && c.members.has(socket.userId)) {
    c.members.delete(socket.userId);
    return;
  }

  if (!c || (c.from !== socket.userId && c.to !== socket.userId && !c.members.has(socket.userId))) return;
  endCall(data.room, c.accepted ? "ended" : "canceled", socket.userId);
});

const IMG_RE = /^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?.*)?$/i;
const REL_IMG_RE = /^\/\S+\.(png|jpe?g|gif|webp)(\?.*)?$/i;
const EMOTE_RE = /\/avatars\/[^/]+\.(png|jpe?g|gif|webp)(\?.*)?$/i;

socket.on("searchImages", (payload, cb) => {
  if (typeof cb !== "function") return;
  const empty = (extra = {}) => cb({ images: [], hasMore: false, nextBefore: null, ...extra });

  try {
    if (!socket.userId) return empty({ error: "not_joined" });
    if (rateLimited(socket.userId, "searchImages", 10, 10_000)) return empty({ error: "rate_limited" });

    const { before } = payload || {};
    const limit    = Math.min(Math.max(parseInt(payload?.limit) || 40, 1), 100);
    const q        = String(payload?.query || "").toLowerCase().trim().slice(0, 64);
    const userId   = payload?.userId ? String(payload.userId) : null;
    const username = payload?.username ? String(payload.username).toLowerCase() : null;
    const cursor   = Number(before) || null;
    const textIds = dynamicChannels.filter(c => c.type === "text").map(c => c.id);
    const wanted  = payload?.channel;
    let channelIds;
    if (wanted == null || wanted === "") channelIds = textIds;
    else if (typeof wanted === "string" && textIds.includes(wanted)) channelIds = [wanted];
    else return empty({ error: "bad_channel" });

    const matches = [];
    for (const chId of channelIds) {
      const pool = messagesByChannel.get(chId);
      if (!pool) continue;
      for (const m of pool) {
        if (!m || typeof m.text !== "string") continue;
        if (cursor && m.time >= cursor) continue;

        const url = m.text.trim();
        const isImage =
          m.type === "image" ||
          (m.type === "text" && (IMG_RE.test(url) || REL_IMG_RE.test(url)));
        if (!isImage || !url || EMOTE_RE.test(url)) continue;

        if (userId) {
          if (String(m.userId) !== userId) continue;
        } else if (username) {
          if (String(m.username || "").toLowerCase() !== username) continue;
        }

        if (q) {
          const name  = String(m.username || "").toLowerCase();
          const urlLc = url.toLowerCase();
          let ok;
          if (userId || username) ok = urlLc.includes(q);
          else if (q.length < 2)  ok = name === q;
          else                    ok = name.includes(q) || urlLc.includes(q);
          if (!ok) continue;
        }

        matches.push({ id: m.id, url, username: m.username, userId: m.userId, channel: m.channel || chId, time: m.time });
      }
    }

    matches.sort((a, b) => b.time - a.time);
    const hasMore = matches.length > limit;
    const images  = matches.slice(0, limit);
    cb({ images, hasMore, nextBefore: images.length ? images[images.length - 1].time : cursor });
  } catch (err) {
    console.error("❌ searchImages failed:", err);
    empty({ error: "server_error" });
  }
});

socket.on('registerPushSubscription', (sub) => {
  const userId = socket.userId;
  if (!userId || !sub) return;
  const user = allUsers.get(userId);
  if (!user) return;
  user.pushSubscription = sub;
  allUsers.set(userId, user);
  saveUsers();
  console.log(`📬 Push subscription saved for userId: ${userId}`);
});

socket.on('unregisterPushSubscription', (sub) => {
  const userId = socket.userId;
  if (!userId) return;
  const user = allUsers.get(userId);
  if (!user) return;
  if (!sub || !user.pushSubscription || user.pushSubscription.endpoint === sub.endpoint) {
    user.pushSubscription = null;
    allUsers.set(userId, user);
    saveUsers();
    console.log(`📭 Push subscription removed for userId: ${userId}`);
  }
});



socket.on("getRoles", () => {
  socket.emit("roleList", customRoles);
});


socket.on("moonGetState", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = moonSessions.get(userId);
 
  const prices = {};
  const history = {};
  const klines = {};
  MOON_COINS.forEach(c => {
    prices[c] = moonCurrentPrice(c);
    history[c] = moonPriceHistory.get(c) || [];   
    klines[c] = moonDailyKlines.get(c) || [];      
  });
 
  if (!session || !session.active) {
    socket.emit("moonState", {
      active: false,
      balance: getChipBalance(userId),
      bonusBalance: getBonusBalance(userId),
      prices,
      history,
      klines,
      coins: MOON_COINS,
      maxLeverage: MOON_MAX_LEVERAGE,
      maxBet: MOON_MAX_BET_CHIPS
    });
    return;
  }
 
  const price = moonCurrentPrice(session.coinId);
  socket.emit("moonState", {
    active: true,
    coinId: session.coinId,
    direction: session.direction,
    leverage: session.leverage,
    wager: session.wager,
    entryPrice: session.entryPrice,
    bustPrice: session.bustPrice,
    currentPrice: price,
    equity: Math.floor(moonCalcEquity(session, price) * 100) / 100,
    multiplier: Math.floor(moonCalcMultiplier(session, price) * 100) / 100,
    account: session.useBonus ? "bonus" : "normal",
    balance: getChipBalance(userId),
    bonusBalance: getBonusBalance(userId),
    prices,
    history,
    klines,
    coins: MOON_COINS,
    maxLeverage: MOON_MAX_LEVERAGE,
    maxBet: MOON_MAX_BET_CHIPS
  });
});



socket.on("soundboardGet", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("soundboardList", listSoundboard());
});

socket.on("soundboardDelete", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const file = path.basename(String(data?.file || ""));
  if (!listSoundboard().includes(file)) return;
  fs.unlink(path.join(SOUNDBOARD_DIR, file), () => io.emit("soundboardList", listSoundboard()));
});

socket.on("soundboardPlay", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const room = String(data?.room || "");
  const file = path.basename(String(data?.file || ""));
  if (!listSoundboard().includes(file)) return;
  if (mutedUsers.has(userId)) return;

  const participants = voiceRooms.get(room);
  if (!participants || !participants.some(p => p.userId === userId)) return;

  const now = Date.now();
  if (now - (soundLastPlay.get(userId) || 0) < 3000) return; 
  soundLastPlay.set(userId, now);

  const u = onlineUsers.get(userId) || {};
  participants.forEach(p => emitToUser(p.userId, "soundboardPlay", {
    file, userId, username: u.username || "Anonymous"
  }));
});
 
socket.on("moonOpen", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const session = moonSessions.get(userId);
  
  if (session && session.active) {
    socket.emit("moonError", { msg: "You already have an open position." });
    return;
  }

  if (session && !session.active && session.closedAt) {
    const timeSinceClosed = Date.now() - session.closedAt;
    if (timeSinceClosed < MOON_POSITION_MIN_HOLD_MS) {
      const remainingMs = MOON_POSITION_MIN_HOLD_MS - timeSinceClosed;
      socket.emit("moonError", { 
        msg: `Wait ${Math.ceil(remainingMs / 1000)}s before opening another position.` 
      });
      return;
    }
  }
  
  if (session && !session.active) {
    moonSessions.delete(userId);
  }


 

  const coinId = String(data?.coinId || "").toUpperCase();
  const direction = data?.direction === "short" ? "short" : "long";
  const leverage = Math.floor(Number(data?.leverage));
  const amount = Math.floor(Number(data?.amount));
  const useBonus = data?.account === "bonus";
 
  if (!MOON_COINS.includes(coinId)) {
    socket.emit("moonError", { msg: "Invalid market." });
    return;
  }
  if (!Number.isFinite(leverage) || leverage < MOON_MIN_LEVERAGE || leverage > MOON_MAX_LEVERAGE) {
    socket.emit("moonError", { msg: `Leverage must be between ${MOON_MIN_LEVERAGE}x and ${MOON_MAX_LEVERAGE}x.` });
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("moonError", { msg: "Invalid wager." });
    return;
  }
  if (amount > MOON_MAX_BET_CHIPS) {
    socket.emit("moonError", { msg: `Max wager is ${MOON_MAX_BET_CHIPS} chips.` });
    return;
  }
 
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
  if (amount > balance) {
    socket.emit("moonError", { msg: "Insufficient balance." });
    return;
  }
 
  const entryPrice = moonCurrentPrice(coinId);
  if (!entryPrice) {
    socket.emit("moonError", { msg: "Market data not ready yet, try again in a second." });
    return;
  }
 
  const fee = Math.floor(amount * MOON_HOUSE_EDGE);
  const netWager = amount - fee;
  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
  const bustPrice = moonCalcBustPrice(entryPrice, leverage, direction);
  const newSession = {
    active: true,
    coinId,
    direction,
    leverage,
    wager: netWager,
    originalWager: amount,
    entryPrice,
    bustPrice,
    openedAt: Date.now(),
    useBonus
  };
  moonSessions.set(userId, newSession);
 
  socket.emit("moonPositionOpened", {
    coinId,
    direction,
    leverage,
    wager: netWager,
    originalWager: amount,
    fee,
    entryPrice,
    bustPrice,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
 
  console.log(`🚀 Moon open: ${onlineUsers.get(userId)?.username || userId} ${direction.toUpperCase()} ${coinId} ${leverage}x for ${amount}`);
});
 
const MOON_MIN_CLOSE_HOLD_MS = 3000;

socket.on("moonClose", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = moonSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("moonError", { msg: "No open position." });
    return;
  }

  const heldMs = Date.now() - session.openedAt;
  if (heldMs < MOON_MIN_CLOSE_HOLD_MS) {
    socket.emit("moonError", { msg: `Hold your position for at least ${Math.ceil((MOON_MIN_CLOSE_HOLD_MS - heldMs) / 1000)}s before closing.` });
    return;
  }

  const price = moonCurrentPrice(session.coinId);

  if (price === session.entryPrice) {
    socket.emit("moonError", { msg: "Waiting for a live price update before you can close." });
    return;
  }

  const equity = moonCalcEquity(session, price);
  const multiplier = moonCalcMultiplier(session, price);
  const payoutChips = Math.floor(equity);

  session.active = false;
  session.closedAt = Date.now();
  moonSessions.delete(userId);

  if (payoutChips > 0) {
    if (session.useBonus) creditBonusWin(userId, payoutChips);
    else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
  }

  moonRecordResult(userId, multiplier, payoutChips, session.coinId, session.leverage);
  moonBroadcastLeaderboard();

  socket.emit("moonPositionClosed", {
    reason: "manual",
    equity: payoutChips,
    multiplier: Math.floor(multiplier * 100) / 100,
    payoutChips,
    account: session.useBonus ? "bonus" : "normal",
    balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId),
    finalPrice: price
  });

  console.log(`💰 Moon close: ${onlineUsers.get(userId)?.username || userId} → ${multiplier.toFixed(2)}x (${payoutChips})`);
});
 
socket.on("moonLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("moonLeaderboardState", {
    leaders: moonBuildLeaderboardPayload(),
    publicFeed: moonBuildPublicFeedPayload()
  });
});

socket.on("getBotTokens", () => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  socket.emit("botTokenList", botTokens.map(t => ({
    id: t.id,
    name: t.name,
    token: t.token,
    createdAt: t.createdAt,
    createdBy: t.createdBy
  })));
});

socket.on("createBotToken", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }

  const name = sanitizeString((data?.name || "").trim(), 40) || "Unnamed Bot";
  const newToken = {
    id: crypto.randomUUID(),
    token: crypto.randomBytes(24).toString("hex"),
    name,
    createdAt: Date.now(),
    createdBy: onlineUsers.get(socket.userId)?.username || "Admin"
  };

  botTokens.push(newToken);
  saveBotTokens(botTokens);

  socket.emit("botTokenCreated", newToken);
  console.log(`🤖 Bot token created: "${name}" by ${newToken.createdBy}`);
});

socket.on("deleteBotToken", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const { id } = data || {};
  const idx = botTokens.findIndex(t => t.id === id);
  if (idx === -1) { socket.emit("error", { msg: "❌ Token not found." }); return; }

  const removed = botTokens[idx];
  botTokens.splice(idx, 1);
  saveBotTokens(botTokens);

  io.sockets.sockets.forEach(sock => {
    if (sock.isBotToken && sock.handshake.auth?.token === removed.token) {
      sock.disconnect(true);
    }
  });

  socket.emit("botTokenDeleted", { id });
  console.log(`🗑️ Bot token "${removed.name}" deleted by ${onlineUsers.get(socket.userId)?.username}`);
});

socket.on("createRole", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const name = sanitizeString((data?.name || "").trim(), 24);
  let color = (data?.color || "#00f2ff").trim();
  let badge = null;
  if (typeof data?.badge === "string" && (emoteConfig.pepeList || []).includes(data.badge)) {
    badge = data.badge;
  }

  const isHex = /^#[0-9a-fA-F]{6}$/.test(color);
  const isRgba = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/.test(color);

  if (!isHex && !isRgba) {
    color = "#00f2ff";
  } else if (isRgba) {
    const m = color.match(/^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/);
    const r = Math.min(255, parseInt(m[1], 10));
    const g = Math.min(255, parseInt(m[2], 10));
    const b = Math.min(255, parseInt(m[3], 10));
    const a = Math.min(1, parseFloat(m[4]));
    color = `rgba(${r},${g},${b},${a})`;
  }

  const role = { id: crypto.randomUUID(), name, color, badge, createdAt: Date.now() };
  customRoles.push(role);
  saveRoles(customRoles);
  io.emit("roleList", customRoles);
  socket.emit("systemMessage", { msg: `✅ Role created.`, type: "success" });
});


socket.on("setUserRole", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }

  const { userId, role, value } = data || {};
  const validRoles = ["isAdmin", "isDeveloper", "isPromptEngineer"];
  if (!userId || !validRoles.includes(role) || typeof value !== "boolean") return;

  const dbUser = allUsers.get(userId);
  if (!dbUser) {
    socket.emit("error", { msg: "❌ User not found." });
    return;
  }


  dbUser[role] = value;
  allUsers.set(userId, dbUser);
  saveUsers();
  const onlineUser = onlineUsers.get(userId);
  if (onlineUser) {
    onlineUser[role] = value;
  }


  io.sockets.sockets.forEach((sock) => {
    if (sock.userId === userId) {
      if (role === "isAdmin") sock.isAdmin = value;
      if (role === "isDeveloper") { sock.isDeveloper = value; sock.isAdmin = value || sock.isAdmin; }
      if (role === "isPromptEngineer") sock.isPromptEngineer = value;

      sock.emit("userData", {
        id: userId,
        isAdmin: dbUser.isAdmin || false,
        isDeveloper: dbUser.isDeveloper || false,
        isPromptEngineer: dbUser.isPromptEngineer || false,
        level: dbUser.level || 1,
        xp: dbUser.xp || 0
      });
    }
  });

  io.emit("userPropertiesUpdated", { userId, properties: { [role]: value } });
  broadcastOnlineUsers();

  socket.emit("systemMessage", {
    msg: `✅ Set ${role} = ${value} for ${dbUser.username}`,
    type: "success"
  });

  console.log(`🔧 Role updated via setUserRole: ${dbUser.username} | ${role} = ${value} by ${onlineUsers.get(socket.userId)?.username}`);
});

socket.on("deleteRole", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const { id } = data || {};
  const role = customRoles.find(r => r.id === id);
  if (!role) { socket.emit("error", { msg: "❌ Role not found." }); return; }

  customRoles = customRoles.filter(r => r.id !== id);
  saveRoles(customRoles);

allUsers.forEach((u) => {
    if (Array.isArray(u.customRoleIds)) u.customRoleIds = u.customRoleIds.filter(rid => rid !== id);
  });
  saveUsers();

  onlineUsers.forEach((u, uid) => {
    if (Array.isArray(u.customRoleIds) && u.customRoleIds.includes(id)) {
      u.customRoleIds = u.customRoleIds.filter(rid => rid !== id);
      io.emit("userPropertiesUpdated", { userId: uid, properties: { customRoleIds: u.customRoleIds } });
    }
  });

  io.emit("roleList", customRoles);
  broadcastOnlineUsers();
  socket.emit("systemMessage", { msg: `🗑️ Role "${role.name}" deleted.`, type: "success" });
});

socket.on("assignRole", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const targetUsername = stripAtPrefix(data?.username || "").toLowerCase();
  const roleId = data?.roleId;
  const action = data?.action;

  if (!["add", "remove"].includes(action)) {
    socket.emit("error", { msg: "❌ Invalid role action." });
    return;
  }

  let targetId = null;
  allUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) targetId = id; });
  if (!targetId) { socket.emit("error", { msg: `❌ User "${data?.username}" not found.` }); return; }

  const role = customRoles.find(r => r.id === roleId);
  if (!role) { socket.emit("error", { msg: "❌ Role not found." }); return; }

  const dbUser = allUsers.get(targetId);
  if (!Array.isArray(dbUser.customRoleIds)) dbUser.customRoleIds = [];

  if (action === "add") {
    if (!dbUser.customRoleIds.includes(roleId)) dbUser.customRoleIds.push(roleId);
  } else {
    dbUser.customRoleIds = dbUser.customRoleIds.filter(id => id !== roleId);
  }

  allUsers.set(targetId, dbUser);
  saveUsers();

  const onlineUser = onlineUsers.get(targetId);
  if (onlineUser) onlineUser.customRoleIds = dbUser.customRoleIds;

  io.emit("userPropertiesUpdated", {
    userId: targetId,
    properties: { customRoleIds: dbUser.customRoleIds }
  });
  broadcastOnlineUsers();

  io.sockets.sockets.forEach(sock => {
    if (sock.userId === targetId) {
      sock.emit("userData", { id: targetId, customRoleIds: dbUser.customRoleIds });
    }
  });

  socket.emit("systemMessage", {
    msg: action === "add" ? `✅ Added "${role.name}" to ${dbUser.username}` : `✅ Removed "${role.name}" from ${dbUser.username}`,
    type: "success"
  });
});


socket.on("adminRevokeSessions", (data) => {
  if (!socket.isAdmin && !socket.isDeveloper) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const id = typeof data?.userId === "string" ? data.userId : null;
  const target = id && allUsers.get(id);
  if (!target) { socket.emit("error", { msg: "❌ Unknown user." }); return; }
  if (id === socket.userId) { socket.emit("error", { msg: "❌ You can't revoke your own sessions here." }); return; }
  if ((target.isAdmin || target.isDeveloper) && !socket.isAdmin) {
    socket.emit("error", { msg: "❌ Only an admin can revoke another admin or developer." });
    return;
  }
  sessions.revokeUser(id);
  for (const sid of userSockets.get(id) || []) io.sockets.sockets.get(sid)?.disconnect(true);
  socket.emit("sessionsRevoked", { userId: id, username: target.username });
  console.log(`🔒 ${onlineUsers.get(socket.userId)?.username} revoked all sessions for ${id}`);
});

socket.on('updateServerBanner', (data) => {
  if (!socket.isAdmin && !socket.isDeveloper) return;

  const rawUrl = data && data.url;
  if (rawUrl && !(typeof rawUrl === "string" && rawUrl.length <= 2048 &&
      /^(https?:\/\/|\/(?!\/))[^\s'"()<>\\]+$/.test(rawUrl))) {
    socket.emit("error", { msg: "❌ Banner must be an http(s) URL or a /path." });
    return;
  }
  currentServerBanner = rawUrl || null;
  serverConfig.serverBanner = currentServerBanner;

  try {
    writeJsonSync(SERVER_CONFIG_PATH, serverConfig);
    console.log('🖼️ Server banner saved to server-config.json:', currentServerBanner);
  } catch (err) {
    console.error('❌ Failed to save server banner:', err);
  }

  io.emit('serverBannerUpdated', { url: currentServerBanner });
});

socket.on("markAllSeen", (data) => {
  if (!socket.userId || !data || !Array.isArray(data.messageIds)) return;
  if (rateLimited(socket.userId, "markAllSeen", 20, 10_000)) return;
  const messageIds = data.messageIds.slice(0, 500);
  const userId = socket.userId;
  const me = onlineUsers.get(userId) || allUsers.get(userId) || {};
  const username = me.username || "Anonymous";
  const avatar = me.avatar || "/avatars/default1.png";
  const seenAt = Date.now();

  const affectedChannels = new Set();

  messageIds.forEach(messageId => {
    let found = false;

    for (const [ch, channelMessages] of messagesByChannel) {
      const msg = channelMessages.find(m => m.id === messageId);
      if (msg) {
        if (!msg.seenBy) msg.seenBy = [];
        if (!msg.seenBy.some(u => u.userId === userId)) {
          msg.seenBy.push({ userId, username, avatar, seenAt });
        }
        affectedChannels.add(ch);
        found = true;
        break;
      }
    }

    if (!found) {
      const globalMsg = messages.find(m => m.id === messageId);
      if (globalMsg) {
        if (!globalMsg.seenBy) globalMsg.seenBy = [];
        if (!globalMsg.seenBy.some(u => u.userId === userId)) {
          globalMsg.seenBy.push({ userId, username, avatar, seenAt });
        }
        found = true;
      }
    }

    if (!found) {
      for (const [postId, replies] of forumPostMessages) {
        const msg = replies.find(m => m.id === messageId);
        if (msg) {
          if (!msg.seenBy) msg.seenBy = [];
          if (!msg.seenBy.some(u => u.userId === userId)) {
            msg.seenBy.push({ userId, username, avatar, seenAt });
          }
          for (const [ch, posts] of forumPostsByChannel) {
            if (posts.some(p => p.id === postId)) { affectedChannels.add(ch); break; }
          }
          found = true;
          break;
        }
      }
    }

    if (!found) {
      console.warn(`⚠️ markAllSeen: message not found: ${messageId}`);
    }
  });

  saveMessages(); 
  messageIds.forEach(messageId => {
    io.emit("messageSeen", { messageId, userId, username, avatar, seenAt });
  });

 
  affectedChannels.forEach(channel => {
    const channelMessages = messagesByChannel.get(channel) || [];
    let unseenCount = 0;
    channelMessages.forEach(msg => {
      const hasSeen = msg.seenBy && msg.seenBy.some(u => u.userId === userId);
      if (!hasSeen && msg.userId !== userId) unseenCount++;
    });

    const postsInChannel = forumPostsByChannel.get(channel) || [];
    postsInChannel.forEach(post => {
      const replies = forumPostMessages.get(post.id) || [];
      replies.forEach(msg => {
        const hasSeen = msg.seenBy && msg.seenBy.some(u => u.userId === userId);
        if (!hasSeen && msg.userId !== userId) unseenCount++;
      });
    });

    emitToUser(userId, "unreadMessages", {
      unreadByChannel: { [channel]: unseenCount }
    });
  });
});



socket.on("createChannel", (data) => {
  if (!socket.isAdmin) { socket.emit("channelError", { msg: "❌ Admin only." }); return; }
  const { name, type = "text", embed = false } = data || {};
  if (!name || typeof name !== "string") return;
  if (!["text", "voice", "forum"].includes(type)) return; 

  const displayName = sanitizeString(name.trim(), 32);
  if (!displayName) return;

  let clean = name.toLowerCase().replace(/[^a-z0-9-_]/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  if (!clean) clean = "channel";

  let id = clean;
  if (dynamicChannels.find(c => c.id === id)) {
    let suffix;
    do {
      suffix = crypto.randomBytes(3).toString("hex");
      id = `${clean}-${suffix}`;
    } while (dynamicChannels.find(c => c.id === id));
  }

  const channel = {
    id,
    name: displayName,
    type,
    embed: type === "voice" ? !!embed : undefined,
    createdAt: Date.now(),
    createdBy: onlineUsers.get(socket.userId)?.username || "Unknown"
  };
  dynamicChannels.push(channel);

  if (type === "text") messagesByChannel.set(id, []);
  if (type === "forum") forumPostsByChannel.set(id, []); 

  syncChannelsArray();
  saveChannels(dynamicChannels);
  io.emit("channelList", dynamicChannels);
  io.emit("channelCreated", channel);
});


socket.on("getForumPosts", (data) => {
  const channelId = data?.channel;
  const ch = dynamicChannels.find(c => c.id === channelId && c.type === "forum");
  if (!ch) return;
  const posts = forumPostsByChannel.get(channelId) || [];
  const enriched = posts.map(p => {
    const msgs = forumPostMessages.get(p.id);
    const bodyPreview = msgs && msgs[0] ? msgs[0].text : "";
    return { ...p, bodyPreview };
  });
  socket.emit("forumPostsList", {
    channel: channelId,
    posts: enriched.sort((a, b) => b.lastActivity - a.lastActivity)
  });
});


socket.on("createForumPost", (data) => {
  if (!socket.userId || socket.isBot) return;
  const channelId = data?.channel;
  const ch = dynamicChannels.find(c => c.id === channelId && c.type === "forum");
  if (!ch) return;

  const title = sanitizeString((data?.title || "").trim(), 100);
  const body = sanitizeString((data?.body || "").trim(), 4000);
  if (!title || !body) {
    socket.emit("forumError", { msg: "Title and body are required." });
    return;
  }

  const user = onlineUsers.get(socket.userId) || allUsers.get(socket.userId);
  if (!user) return;

  const postId = crypto.randomUUID();
  const now = Date.now();

  const post = {
    id: postId,
    channel: channelId,
    title,
    authorId: socket.userId,
    username: user.username,
    avatar: user.avatar,
    usernameColor: user.usernameColor || "username-cyan",
    createdAt: now,
    lastActivity: now,
    replyCount: 0
  };

  if (!forumPostsByChannel.has(channelId)) forumPostsByChannel.set(channelId, []);
  forumPostsByChannel.get(channelId).push(post);
  const firstMsg = {
    id: crypto.randomUUID(),
    userId: socket.userId,
    username: user.username,
    avatar: user.avatar,
    usernameColor: user.usernameColor || "username-cyan",
    badge: user.badge || null,
    level: user.level || 1,
    isAdmin: !!user.isAdmin,
    isDeveloper: !!user.isDeveloper,
    text: body,
    type: "text",
    time: now,
    postId
  };
  forumPostMessages.set(postId, [firstMsg]);

  saveForumData();
  io.emit("forumPostCreated", { channel: channelId, post });
});


socket.on("joinForumPost", (data) => {
  const postId = data?.postId;
  const msgs = forumPostMessages.get(postId) || [];
  socket.emit("forumPostHistory", { postId, messages: msgs });
});


socket.on("forumReply", (data) => {
  if (!socket.userId || socket.isBot) return;
  const postId = data?.postId;

  let foundChannel = null, post = null;
  for (const [ch, posts] of forumPostsByChannel) {
    const p = posts.find(p => p.id === postId);
    if (p) { post = p; foundChannel = ch; break; }
  }
  if (!post) return;

  if (mutedUsers.has(socket.userId)) {
    socket.emit("error", { msg: "❌ You are muted and cannot send messages." });
    return;
  }

  const text = sanitizeString((data?.text || "").trim(), 4000);
  if (!text) return;

  const user = onlineUsers.get(socket.userId) || allUsers.get(socket.userId);
  if (!user) return;

  const now = Date.now();
  const msg = {
    id: crypto.randomUUID(),
    userId: socket.userId,
    username: user.username,
    avatar: user.avatar,
    usernameColor: user.usernameColor || "username-cyan",
    badge: user.badge || null,
    level: user.level || 1,
    isAdmin: !!user.isAdmin,
    isDeveloper: !!user.isDeveloper,
    text,
    type: "text",
    time: now,
    postId
  };

  if (!forumPostMessages.has(postId)) forumPostMessages.set(postId, []);
  forumPostMessages.get(postId).push(msg);

  post.replyCount = (post.replyCount || 0) + 1;
  post.lastActivity = now;

  saveForumData();
  io.emit("forumReplyAdded", { postId, channel: foundChannel, message: msg, replyCount: post.replyCount });
});


socket.on("deleteForumPost", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const postId = data?.postId;

  for (const [ch, posts] of forumPostsByChannel) {
    const idx = posts.findIndex(p => p.id === postId);
    if (idx !== -1) {
      posts.splice(idx, 1);
      forumPostMessages.delete(postId);
      saveForumData();
      io.emit("forumPostDeleted", { channel: ch, postId });
      return;
    }
  }
});


socket.on("deleteForumReply", (data) => {
  const { postId, messageId } = data || {};
  if (!postId || !messageId) return;

  const msgs = forumPostMessages.get(postId);
  if (!msgs) return;

  const idx = msgs.findIndex(m => m.id === messageId);
  if (idx === -1) return;

  const msg = msgs[idx];
  if (msg.userId !== socket.userId && !socket.isAdmin && !socket.isDeveloper) {
    socket.emit("error", { msg: "❌ You can only delete your own replies." });
    return;
  }

  
  if (idx === 0) {
    socket.emit("error", { msg: "❌ Use deleteForumPost to remove the whole post." });
    return;
  }

  msgs.splice(idx, 1);
  for (const [ch, posts] of forumPostsByChannel) {
    const post = posts.find(p => p.id === postId);
    if (post) {
      post.replyCount = Math.max(0, (post.replyCount || 1) - 1);
      break;
    }
  }

  saveForumData();
  io.emit("forumReplyDeleted", { postId, messageId });
});




socket.on("resetAccountCreation", () => {
  if (!socket.isAdmin) {
    socket.emit("error", { msg: "❌ Admin only." });
    return;
  }

  const count = accountCreationAttempts.size;
  accountCreationAttempts.clear();

  socket.emit("systemMessage", {
    msg: `✅ Cleared account creation limits for ${count} IP${count === 1 ? "" : "s"}.`,
    type: "success"
  });

  console.log(`🧹 Account creation limits reset by ${onlineUsers.get(socket.userId)?.username || "Admin"} (cleared ${count} tracked IPs)`);
});

socket.on("deleteChannel", (data) => {
  if (!socket.isAdmin) {
    socket.emit("channelError", { msg: "❌ Admin only." });
    return;
  }
  const { id } = data || {};
  if (!id) {
    socket.emit("channelError", { msg: "No channel specified." });
    return;
  }
  if (dynamicChannels.length <= 1) {
    socket.emit("channelError", { msg: "Cannot delete the last channel." });
    return;
  }

  const idx = dynamicChannels.findIndex(c => c.id === id);
  if (idx === -1) {
    socket.emit("channelError", { msg: "Channel not found." });
    return;
  }


  const ch = dynamicChannels[idx];

  dynamicChannels.splice(idx, 1);
  messagesByChannel.delete(id);
  messages = messages.filter(m => m.channel !== id);
  if (ch.type === "forum") {
    const posts = forumPostsByChannel.get(id) || [];
    posts.forEach(p => forumPostMessages.delete(p.id));
    forumPostsByChannel.delete(id);
    saveForumData();
  }

  syncChannelsArray();
  saveChannels(dynamicChannels);
  saveMessages();
  io.emit("channelList", dynamicChannels);
  io.emit("channelDeleted", { id });
  console.log(`🗑️ Channel deleted: #${id}`);
});
   
socket.on("join", (clientData) => {
  if (socket.userId) return;
  if (!clientData || typeof clientData !== "object") return;
   const isBot = clientData.isBot === true;
  if (socket.isBotToken && !isBot) {
    socket.disconnect(true);
    return;
  }

  if (!socket.isBotToken && isBot) {
    socket.disconnect(true);
    return;
  }

    if (isBot) {
    const wanted = cleanUsername(clientData.username);
    const botName = wanted && !usernameTaken(wanted, null) ? wanted : (socket.botRecord?.name || "Bot");
    clientData = { ...clientData, id: socket.botRecord.id, username: botName };
  }

  if (!isBot) {
    const claimedId = clientData?.id;
    const sessionToken = clientData?.sessionToken;
    let verifiedId;

    if (claimedId && sessionToken && verifySession(claimedId, sessionToken) && allUsers.has(claimedId)) {
      verifiedId = claimedId;
      if (!sessions.isModernSession(claimedId, sessionToken)) {
        socket.emit("sessionIssued", { id: claimedId, sessionToken: signSession(claimedId) });
      }
    } else {
      verifiedId = crypto.randomUUID();
    }

    if (verifiedId !== claimedId) {
      const newSessionToken = signSession(verifiedId);
      socket.emit("sessionIssued", { id: verifiedId, sessionToken: newSessionToken });
      console.log(`🔐 Rejected unverified id "${claimedId || "(none)"}" - issued fresh identity ${verifiedId}`);
    }

    clientData = { ...clientData, id: verifiedId };
    const gateTok = socket.handshake.auth && socket.handshake.auth.token;
    if (gateTok && !sessions.isModernGate(gateTok)) {
      socket.emit("gateTokenIssued", { token: sessions.issueGateToken() });
    }
  }

  let ip = 'unknown';
  try {
    ip = getClientIp(socket);
  } catch (e) {
    console.error("Failed to get client IP:", e);
  }

const isNewUser = !allUsers.has(clientData.id);
    if (isNewUser && !isBot) {
      const now = Date.now();
      let attempts = accountCreationAttempts.get(ip) || { count: 0, resetTime: now + ACCOUNT_CREATION_WINDOW };
      if (now > attempts.resetTime) {
        attempts = { count: 0, resetTime: now + ACCOUNT_CREATION_WINDOW };
      }

      attempts.count++;

      if (attempts.count > ACCOUNT_CREATION_LIMIT) {
        console.log(`🚫 Account creation blocked: IP ${ip} exceeded limit (${attempts.count}/${ACCOUNT_CREATION_LIMIT})`);
        socket.emit("error", { 
          msg: `Too many new accounts from your IP. Limit is ${ACCOUNT_CREATION_LIMIT} per hour.` 
        });
        socket.disconnect(true);
        return;
      }

      accountCreationAttempts.set(ip, attempts);
      console.log(`📝 New account created: ${clientData.username} | Attempts: ${attempts.count}/${ACCOUNT_CREATION_LIMIT}`);
    }
  if (!clientData?.id) return;
   if (!isBot) {
  socket.xpTimer = setInterval(() => {
    if (!socket.userId) return;

    const user = onlineUsers.get(socket.userId);
    if (!user) return;

    if (isGameBanned(socket.userId)) {
      console.log(`🚫 ${user.username || socket.userId} is game-banned - skipping XP award`);
      return;
    }

    const AFK_THRESHOLD = 4 * 60 * 60 * 1000;
    const timeSinceActive = Date.now() - (user.lastActive || 0);

    if (timeSinceActive >= AFK_THRESHOLD) {
      console.log(`💤 ${socket.userId} is AFK - skipping XP award`);
      return;
    }

    const xpAmount = 10.0;
    addBonusXp(socket.userId, xpAmount);
  }, 10 * 60 * 1000);
}

  console.log(`📝 ${clientData.username} connected ${isBot ? '(BOT)' : ''} IP: ${ip}`);

const isReconnect = disconnectTimeouts.has(clientData.id);
const wasAlreadyOnline = !isBot && userSockets.has(clientData.id) && userSockets.get(clientData.id).size > 0;

socket.userId = clientData.id;
socket.isBot = isBot;
socket.join("joined");
socket.emit("initialStreams", {
  allStreams: Array.from(trackedStreams.values()).sort((a, b) => b.viewers - a.viewers)
});
socket.emit("channelList", dynamicChannels);
socket.emit("roleList", customRoles);

if (!userSockets.has(clientData.id)) userSockets.set(clientData.id, new Set());
userSockets.get(clientData.id).add(socket.id);

    if (isBot) {
    const botUser = {
      id: clientData.id,
      username: clientData.username || "Aira",
      avatar: clientData.avatar ? sanitizeAvatar(clientData.avatar) : "/avatars/bot.gif",
      status: "online",
      customStatus: sanitizeString(String(clientData.customStatus ?? ""), 100),
      usernameColor: cleanOr("usernameColor", clientData.usernameColor, "username-cyan"),
      lastActive: Date.now(),
      isBot: true,
      level: Math.max(1, Math.min(1000, parseInt(clientData.level, 10) || 1)),
      userAgent: sanitizeString(String(clientData.userAgent || socket.handshake.headers['user-agent'] || 'Bot'), 200)
    };
    onlineUsers.set(clientData.id, botUser);
    broadcastOnlineUsers();
    console.log(`🤖 Bot "${botUser.username}" connected successfully`);
    return;
  }

  let dbUser = allUsers.get(clientData.id);
  const userAgent = socket.handshake.headers['user-agent'] || 'Unknown';
  if (!dbUser) {
    dbUser = {
      id: clientData.id,
      username: (() => { const n = cleanUsername(clientData.username); return n && !usernameTaken(n, clientData.id) ? n : "Anonymous #" + Math.floor(Math.random() * 10000); })(),
      avatar: cleanOr("avatar", clientData.avatar, "/avatars/default1.png"),
      xp: 0,
      level: 1,
      usernameColor: cleanOr("usernameColor", clientData.usernameColor, "username-cyan"),
      badge: null,
      banner: "",
      isAdmin: false,
      lastActive: Date.now(),
      userAgent: socket.handshake.headers['user-agent'] || 'Unknown'
    };
    allUsers.set(clientData.id, dbUser);
    saveUsers();
  }

 
  const isAdmin = dbUser.isAdmin === true;
  const isDeveloper = dbUser.isDeveloper === true;
  const isPromptEngineer = dbUser.isPromptEngineer === true;
  socket.isAdmin = isAdmin || isDeveloper;
  socket.isDeveloper = isDeveloper;
  socket.isPromptEngineer = isPromptEngineer;
  const serverUser = {
  id: clientData.id,
  username: (() => { const n = cleanUsername(clientData.username); return n && !usernameTaken(n, clientData.id) ? n : (dbUser.username || "Anonymous"); })(),
  avatar:        cleanOr("avatar", clientData.avatar, cleanOr("avatar", dbUser.avatar, "/avatars/default1.png")),
  banner:        cleanOr("banner", clientData.banner, cleanOr("banner", dbUser.banner, "")),
  usernameColor: cleanOr("usernameColor", clientData.usernameColor, cleanOr("usernameColor", dbUser.usernameColor, "username-cyan")),
  badge:         cleanOr("badge", clientData.badge, cleanOr("badge", dbUser.badge, null)),
  customRoleIds: dbUser.customRoleIds ?? [],
  profileHeader: cleanOr("profileHeader", clientData.profileHeader, cleanOr("profileHeader", dbUser.profileHeader, "")),
  profileGradient: dbUser.profileGradient ?? null,
  profileEffect: dbUser.profileEffect ?? null, 
  customStatus:  dbUser.statusLocked ? dbUser.customStatus : cleanOr("customStatus", clientData.customStatus, String(dbUser.customStatus ?? "").slice(0, 100)),
  xp:      dbUser.xp      || 0,
  level:   dbUser.level   || 1,
  isAdmin:          dbUser.isAdmin      || false,
  isDeveloper:      dbUser.isDeveloper  || false,
  isPromptEngineer: dbUser.isPromptEngineer || false,
  status:     "online",
  lastActive: Date.now(),
  userAgent:  socket.handshake.headers['user-agent'] || 'Unknown'
};

  onlineUsers.set(clientData.id, serverUser);
socket.emit("bonusUpdate", getBonusState(clientData.id));
socket.emit("userData", {
  id:               serverUser.id,
  xp:               serverUser.xp,
  level:            serverUser.level,
  usernameColor:    serverUser.usernameColor,
  badge:            serverUser.badge,
  banner:           serverUser.banner,
  profileGradient: serverUser.profileGradient,
  profileEffect:    serverUser.profileEffect,
  isAdmin:          isAdmin,
  isDeveloper:      isDeveloper,
  isPromptEngineer: isPromptEngineer,
  unlockedPrestigeBadges: dbUser.unlockedPrestigeBadges || []
});

 socket.emit("whisperHistory", { conversations: buildWhisperHistoryFor(clientData.id) });
  if (isAdmin) {
    console.log(`👑 ADMIN CONNECTED: ${serverUser.username}`);
    io.emit("adminOnline", { userId: serverUser.id, username: serverUser.username });
  }

  if (isReconnect) {
    clearTimeout(disconnectTimeouts.get(clientData.id));
    disconnectTimeouts.delete(clientData.id);
  }

  updatePersistentUser(serverUser);
  broadcastOnlineUsers();

if (!socket.isBot && !isReconnect && !wasAlreadyOnline) {
    socket.to("joined").emit("userOnline", pub(serverUser));
    allUsers.forEach((u, uid) => {
    if (uid === clientData.id) return;
    if (onlineUsers.has(uid)) return;
    if (!u.pushSubscription) return;
    sendPushToUser(uid, {
      title: `${serverUser.username} is online`,
      body: serverUser.customStatus || '',
      icon: serverUser.avatar || '/avatars/default1.png',
      tag: `online-${clientData.id}`,
      url: '/'
    });
  });
  }


  voiceRooms.forEach((participants, roomName) => {
    const cleaned = participants.filter(p => {
      if (p.userId === clientData.id) return true;
      if (onlineUsers.has(p.userId)) return true;
      return false;
    });
    if (cleaned.length !== participants.length) {
      voiceRooms.set(roomName, cleaned);
      console.log(`🧹 Cleaned stale entries from ${roomName}: ${participants.length} -> ${cleaned.length}`);
    }
    socket.emit("voiceRoomUpdate", {
      roomName,
      participants: cleaned,
      count: cleaned.length
    });
  });


if (!socket.isBot) {
    const unseenByChannel = {};
    CHANNELS.forEach(ch => {
      const count = computeUnseenCount(ch, clientData.id);
      if (count > 0) unseenByChannel[ch] = count;
    });

    socket.emit("unreadMessages", {
      unreadByChannel: unseenByChannel
    });


 const generalMessages = messagesByChannel.get("general") || [];
socket.emit("history", { 
  channel: "general",
  messages: generalMessages.map(msg => ({
    ...msg,
    reactions: msg.reactions || {},
    reactionCounts: msg.reactionCounts || {}
  }))
});
  }
   flushPendingPackets();
});


socket.on("editMessage", (data) => {
  if (!data || !data.id) return;
  const userId = socket.userId;
  if (!userId) return;

  let message = null;
  let channel = null;
  for (const [ch, channelMessages] of messagesByChannel) {
    const found = channelMessages.find(m => m.id === data.id);
    if (found) { message = found; channel = ch; break; }
  }
  if (!message) message = messages.find(m => m.id === data.id);
  if (!message) return;

  if (message.userId !== userId) {
    socket.emit("error", { msg: "❌ You can only edit your own messages." });
    return;
  }
  if (message.encrypted) {
    socket.emit("error", { msg: "❌ Encrypted messages can't be edited." });
    return;
  }

  if (message.type === "text") {
    const newText = sanitizeString((data.text || "").toString().trim(), 4000);
    if (!newText) { socket.emit("error", { msg: "❌ Message can't be empty." }); return; }
    message.text = newText;
    message.isRoomMention = newText.includes("@room");

  } else if (message.type === "embed" && data.embed && typeof data.embed === "object") {
    if (!socket.isBot && !socket.isAdmin && !socket.isDeveloper) {
      socket.emit("error", { msg: "❌ Only bots or admins can edit embeds." });
      return;
    }
  
    const allowedEmbedFields = ["title", "description", "color", "image", "images", "video", "footer", "fields", "buttons"];
    const newEmbed = { ...message.embed };
    allowedEmbedFields.forEach(f => {
      if (data.embed[f] !== undefined) newEmbed[f] = data.embed[f];
    });
    message.embed = newEmbed;

  } else {
    socket.emit("error", { msg: "❌ This message type can't be edited." });
    return;
  }

  message.edited = true;
  message.editedAt = Date.now();
  saveMessages();

io.emit("messageEdited", {
  id: message.id,
  channel: message.channel || channel || "general",
  type: message.type,
  text: message.text,
  embed: message.embed,
  edited: true,
  editedAt: message.editedAt,
  reactions: message.reactions || {},
  reactionCounts: message.reactionCounts || {}
});

  console.log(`✏️ Message edited: ${data.id} by ${onlineUsers.get(userId)?.username || userId}`);
});



socket.on("whisperTyping", (data) => {
  if (socket.isBot) return;
  const fromId = socket.userId;
  if (!fromId) return;

  const senderInfo = onlineUsers.get(fromId) || allUsers.get(fromId) || {};
  const username = senderInfo.username || "Anonymous";

  if (data?.groupId) {
    const group = whisperGroups.find(g => g.id === data.groupId);
    if (!group || !group.memberIds.includes(fromId)) return;

    const payload = {
  from: fromId,
  username: senderInfo.username || "Anonymous",
  avatar: senderInfo.avatar || "/avatars/default1.png",
  usernameColor: senderInfo.usernameColor || "username-cyan"
};
    group.memberIds.forEach(uid => {
      if (uid !== fromId) emitToUser(uid, "whisperTyping", payload);
    });
    return;
  }

  const toId = data?.to;
  if (!toId || toId === fromId) return;

  emitToUser(toId, "whisperTyping", { from: fromId, username });
});


socket.on("whisperDeleteConvo", (data) => {
  if (socket.isBot || !socket.userId) return;
  const otherId = data?.userId;
  if (!otherId || otherId === socket.userId) return;

  getHiddenMap(socket.userId).set(otherId, Date.now());
  saveWhispers();
  console.log(`🗑️ ${onlineUsers.get(socket.userId)?.username || socket.userId} hid DM convo with ${otherId}`);
});

socket.on("getWhisperHistory", () => {
  if (socket.isBot || !socket.userId) return;
  socket.emit("whisperHistory", { conversations: buildWhisperHistoryFor(socket.userId) });
});

socket.on("whisperStopTyping", (data) => {
  if (socket.isBot) return;
  const fromId = socket.userId;
  if (!fromId) return;

  if (data?.groupId) {
    const group = whisperGroups.find(g => g.id === data.groupId);
    if (!group || !group.memberIds.includes(fromId)) return;

    const payload = { from: fromId, groupId: group.id };
    group.memberIds.forEach(uid => {
      if (uid !== fromId) emitToUser(uid, "whisperStopTyping", payload);
    });
    return;
  }

  const toId = data?.to;
  if (!toId || toId === fromId) return;

  emitToUser(toId, "whisperStopTyping", { from: fromId });
});

socket.on("embedButtonClick", (data) => {
  if (!data || !data.messageId || !data.buttonId) return;
  const userId = socket.userId;
  if (!userId) return;

  const now = Date.now();
  const last = embedButtonRateLimit.get(userId) || 0;
  if (now - last < 500) return;
  embedButtonRateLimit.set(userId, now);

  const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
  const message = messages.find(m => m.id === data.messageId);
  if (!message) return;

  const payload = {
    messageId: data.messageId,
    buttonId: data.buttonId,
    channel: message.channel || "general",
    userId,
    username: sanitizeString(user.username || "Anonymous", 32),
    avatar: user.avatar || "/avatars/default1.png",
    time: now
  };


  emitToUser(message.userId, "embedButtonClick", payload);
});


socket.on("voiceJoin", (data) => {
  if (!socket.userId || !data) return;
  const { roomName } = data;
  if (typeof roomName !== "string" || !roomName || roomName.length > 64) return;
  if (roomName.startsWith("dm-")) return;

  const userId = socket.userId;
  const u = onlineUsers.get(userId) || allUsers.get(userId) || {};

  if (!voiceRooms.has(roomName)) voiceRooms.set(roomName, []);
  const filtered = voiceRooms.get(roomName).filter(p => p.userId !== userId);
  filtered.push({
    userId,
    username: u.username || "Anonymous",
    avatar: sanitizeAvatar(u.avatar),
    usernameColor: u.usernameColor || "username-cyan",
    level: u.level || 1,
    badge: u.badge || null
  });

  voiceRooms.set(roomName, filtered);
  voiceUserStates.delete(userId);
  io.emit("voiceRoomUpdate", { roomName, participants: filtered, count: filtered.length });

  const states = {};
  voiceUserStates.forEach((state, id) => { states[id] = state; });
  io.emit("voiceStatesSync", states);
});

socket.on("voiceLeave", (data) => {
  if (!socket.userId || !data) return;
  const { roomName } = data;
  if (typeof roomName !== "string" || !voiceRooms.has(roomName)) return;

  const filtered = voiceRooms.get(roomName).filter(u => u.userId !== socket.userId);
  voiceRooms.set(roomName, filtered);
  voiceUserStates.delete(socket.userId);
  io.emit("voiceRoomUpdate", { roomName, participants: filtered, count: filtered.length });
});

socket.on("voiceStateChange", (data) => {
  if (!socket.userId || !data) return;
  const { reason, ...rest } = data;
  const state = {
    isMuted: !!data.isMuted,
    isDeafened: !!data.isDeafened,
    muteReason: data.isMuted ? cleanVoiceReason(reason) : ""
  };
  voiceUserStates.set(socket.userId, state);
  io.emit("voiceStateUpdate", { ...rest, ...state, userId: socket.userId });
});


socket.on("whisperGroupCreate", (data) => {
  if (socket.isBot) return;
  const creatorId = socket.userId;
  if (!creatorId) return;

  if (rateLimited(creatorId, "groupCreate", 3, 60_000)) {
    socket.emit("error", { msg: "❌ You're creating groups too fast." });
    return;
  }
  const rawMemberIds = Array.isArray(data?.memberIds) ? data.memberIds.slice(0, 49) : [];
  const memberIds = [...new Set([creatorId, ...rawMemberIds])].filter(id => allUsers.has(id));

  if (memberIds.length < 2) {
    socket.emit("error", { msg: "❌ Pick at least 1 other member for the group." });
    return;
  }

  const name = sanitizeString((data?.name || "").trim(), 40) || "Unnamed Group";

  const group = {
    id: crypto.randomUUID(),
    name,
    memberIds,
    createdAt: Date.now(),
    createdBy: creatorId
  };

  whisperGroups.push(group);
   saveWhispers();

  const payload = {
    groupId: group.id,
    name: group.name,
    members: getGroupMembersPayload(group)
  };


  memberIds.forEach(uid => emitToUser(uid, "whisperGroupCreated", payload));
  console.log(`👥 Group "${group.name}" created by ${onlineUsers.get(creatorId)?.username} with ${memberIds.length} members`);
});



socket.on("whisperGroupAddMembers", (data) => {
  if (socket.isBot) return;
  const requesterId = socket.userId;
  if (!requesterId) return;

  const group = whisperGroups.find(g => g.id === data?.groupId);
  if (!group) { socket.emit("error", { msg: "❌ Group not found." }); return; }
  if (!group.memberIds.includes(requesterId)) { socket.emit("error", { msg: "❌ You're not in this group." }); return; }

  const newIds = Array.isArray(data?.memberIds) ? data.memberIds : [];
  const toAdd = newIds.filter(id => allUsers.has(id) && !group.memberIds.includes(id));

  if (toAdd.length === 0) {
    socket.emit("error", { msg: "❌ No new members to add." });
    return;
  }

  group.memberIds.push(...toAdd);
   saveWhispers();

  const payload = {
    groupId: group.id,
    name: group.name,
    members: getGroupMembersPayload(group),
    addedBy: onlineUsers.get(requesterId)?.username || "Someone",
    addedUserIds: toAdd
  };

 
  group.memberIds.forEach(uid => emitToUser(uid, "whisperGroupUpdated", payload));
  const msgs = groupWhispers.filter(m => m.groupId === group.id).sort((a, b) => a.time - b.time);
  toAdd.forEach(uid => {
    emitToUser(uid, "whisperGroupCreated", {
      groupId: group.id,
      name: group.name,
      members: getGroupMembersPayload(group),
      messages: msgs
    });
  });

  console.log(`👥 ${toAdd.length} member(s) added to group "${group.name}" by ${onlineUsers.get(requesterId)?.username}`);
});



socket.on("whisperGroupLeave", (data) => {
  if (socket.isBot) return;
  const leavingId = socket.userId;
  if (!leavingId) return;

  const group = whisperGroups.find(g => g.id === data?.groupId);
  if (!group) return;
  if (!group.memberIds.includes(leavingId)) return;

  const leavingUsername = onlineUsers.get(leavingId)?.username || allUsers.get(leavingId)?.username || "Someone";

  group.memberIds = group.memberIds.filter(id => id !== leavingId);
  if (group.memberIds.length <= 1) {
    whisperGroups = whisperGroups.filter(g => g.id !== group.id);
    groupWhispers = groupWhispers.filter(m => m.groupId !== group.id);
    saveGroupWhispers();
  }

   saveWhispers();
  emitToUser(leavingId, "whisperGroupLeft", { groupId: group.id });
  if (whisperGroups.some(g => g.id === group.id)) {
    const payload = {
      groupId: group.id,
      name: group.name,
      members: getGroupMembersPayload(group),
      leftUsername: leavingUsername,
      leftUserId: leavingId
    };
    group.memberIds.forEach(uid => emitToUser(uid, "whisperGroupUpdated", payload));
  }

  console.log(`👋 ${leavingUsername} left group "${group.name}"`);
});


socket.on("whisperSend", (data) => {
  if (socket.isBot) return;
  const fromId = socket.userId;
  if (!fromId) return;

  const text = sanitizeString((data?.text || "").toString().trim(), 2000);
  if (!text) return;

  const isEncrypted = !!data?.encrypted;
  const encPayload = isEncrypted ? (data?.encPayload || null) : null;
  const now = Date.now();
  if (!userRateLimit.has(fromId)) {
    userRateLimit.set(fromId, { count: 0, lastReset: now, cooldownUntil: 0 });
  }
  const limit = userRateLimit.get(fromId);
  if (limit.cooldownUntil > now) {
    socket.emit("cooldown", {
      remaining: Math.ceil((limit.cooldownUntil - now) / 1000),
      message: "Slow down! You're sending too fast."
    });
    return;
  }
  if (now - limit.lastReset > 10000) {
    limit.count = 0;
    limit.lastReset = now;
  }
  limit.count++;
  if (limit.count >= 3) {
    limit.cooldownUntil = now + 15000;
    limit.count = 0;
  }

  const senderInfo = onlineUsers.get(fromId) || allUsers.get(fromId) || {};
  if (data?.groupId) {
    const group = whisperGroups.find(g => g.id === data.groupId);
    if (!group) return;
    if (!group.memberIds.includes(fromId)) return;

    const msg = {
      id: crypto.randomUUID(),
      from: fromId,
      groupId: group.id,
      fromUsername: senderInfo.username || "Anonymous",
      fromAvatar: senderInfo.avatar || "/avatars/default1.png",
      fromUsernameColor: senderInfo.usernameColor || "username-cyan",
      text,
      encrypted: isEncrypted,
      encPayload,
      time: now
    };

   groupWhispers.push(msg);
    saveWhispers();

     group.memberIds.forEach(uid => {
      if (uid === fromId) return;
      const sockets = userSockets.get(uid);
      const isOnline = sockets && sockets.size > 0;

      if (isOnline) {
        emitToUser(uid, "whisperMessage", msg);
      } else if (!isEncrypted) {
        sendPushToUser(uid, {
          title: `💬 ${msg.fromUsername} (${group.name})`,
          body: "New message",
          icon: msg.fromAvatar,
          tag: `group-${group.id}`,
          url: '/'
        });
      }
    });
    emitToUser(fromId, "whisperMessage", msg); 
    return;
  }


  const toId = data?.to;
  if (typeof toId !== "string" || toId === fromId || !allUsers.has(toId)) return;

  if (mutedUsers.has(fromId)) {
    socket.emit("error", { msg: "❌ You are muted and cannot send messages." });
    return;
  }

  const msg = {
    id: crypto.randomUUID(),
    from: fromId,
    to: toId,
    fromUsername: senderInfo.username || "Anonymous",
    fromAvatar: senderInfo.avatar || "/avatars/default1.png",
    fromUsernameColor: senderInfo.usernameColor || "username-cyan",
    text,
    encrypted: isEncrypted,
    encPayload,
    time: now
  };

  whispers.push(msg);
  saveWhispers();
   const recipientSockets = userSockets.get(toId);
  const recipientOnline = recipientSockets && recipientSockets.size > 0;

  if (recipientOnline) {
    emitToUser(toId, "whisperMessage", msg);
  } else {
    sendPushToUser(toId, {
      title: `💬 ${msg.fromUsername}`,
      body: "New message",
      icon: msg.fromAvatar,
      tag: `whisper-${fromId}`,
      url: '/'
    });
  }


  emitToUser(fromId, "whisperMessage", msg);
});




  socket.on("message", (data) => {
    if (!data) return;
    const userId = socket.userId;
    const now = Date.now();
    const channel = data.channel || "general"; 

    if (socket.isBot) {
      const botU = onlineUsers.get(userId);
      if (!botU) return;
      if (!dynamicChannels.some(c => c.id === channel && c.type === "text")) return;
      data.userId = userId;
      data.username = botU.username;
      data.avatar = botU.avatar;
      data.channel = channel;
      data.isAdmin = false;
      data.isDeveloper = false;
      data.isPromptEngineer = false;
      data.customRoleIds = [];
      if (typeof data.text === "string" && data.text.length > 4000) data.text = data.text.slice(0, 4000);
      data.usernameColor = botU.usernameColor || "username-cyan";
      data.badge = cleanOr("badge", data.badge, null);
    }

     if (!socket.isBot) {
      const authoritativeUser = onlineUsers.get(userId) || allUsers.get(userId);
      if (!authoritativeUser) return;

      data.userId          = userId;
      data.username         = authoritativeUser.username;
      data.avatar            = authoritativeUser.avatar;
      data.usernameColor     = authoritativeUser.usernameColor || "username-cyan";
      data.badge              = authoritativeUser.badge || null;
      data.level               = authoritativeUser.level || 1;
      data.isAdmin              = !!authoritativeUser.isAdmin;
      data.isDeveloper           = !!authoritativeUser.isDeveloper;
      data.isPromptEngineer        = !!authoritativeUser.isPromptEngineer;
      data.prestigeBadge             = authoritativeUser.prestigeBadge || null;
      data.customRoleIds               = authoritativeUser.customRoleIds || [];
    }

    if (!socket.isBot) {
    const known = dynamicChannels.some(c => c.id === channel && c.type === "text");
    const clean = known ? buildHumanMessage(data, now) : null;
    if (!clean) {
      console.log("MSG DROP: invalid", { channel, known, type: data.type, hasText: !!data.text, encrypted: data.encrypted });
      socket.emit("error", { msg: "❌ Invalid message." });
      return;
    }
  }


if (data.type === "text" && typeof data.text === "string" && data.text.startsWith("/ree ")) {
  
  if (!socket.isAdmin && !socket.isDeveloper) {
    socket.emit("error", { msg: "❌ Admin or Developer only command." });
    return;
  }

  const fullText = data.text.substring(5).trim();
  const lastSpaceIndex = fullText.lastIndexOf(' ');
  if (lastSpaceIndex === -1) {
    socket.emit("error", { msg: "❌ Usage: /ree <username> <url>" });
    return;
  }

  const usernamePart = stripAtPrefix(fullText.substring(0, lastSpaceIndex));
  const url = fullText.substring(lastSpaceIndex + 1).trim();

  console.log(`REE Debug --> Username: "${usernamePart}" | URL: ${url}`);

  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    socket.emit("error", { msg: "❌ URL must start with http:// or https://" });
    return;
  }

  let targetId = null;
  let targetUser = null;
  onlineUsers.forEach((user, id) => {
    if (user.username.toLowerCase() === usernamePart.toLowerCase()) {
      targetId = id;
      targetUser = user;
    }
  });

  if (!targetId) {
    socket.emit("error", { msg: `❌ User "${usernamePart}" not found.` });
    return;
  }

  let targetSocket = null;
  for (const sock of io.sockets.sockets.values()) {
    if (sock.userId === targetId) {
      targetSocket = sock;
      break;
    }
  }

  if (!targetSocket) {
    socket.emit("error", { msg: `❌ ${usernamePart} is not online.` });
    return;
  }

  targetSocket.emit("forceRedirect", { url });

  socket.emit("systemMessage", {
    msg: `✅ Redirected ${targetUser.username} to ${url}`,
    type: "success"
  });

  console.log(`🔀 ${onlineUsers.get(socket.userId)?.username || 'Admin'} redirected ${targetUser.username} -> ${url}`);
  return;
}


if (data.type === "text" && typeof data.text === "string" && data.text.startsWith("/setrole ")) {
  if (!socket.isAdmin) {
    socket.emit("error", { msg: "❌ Admin only command." });
    return;
  }

  const parts = data.text.substring(9).trim().split(" ");
  if (parts.length < 3) {
    socket.emit("error", { msg: "❌ Usage: /setrole <username> <admin|developer|promptengineer> <true|false>" });
    return;
  }

const value = parts.pop();
const role = parts.pop().toLowerCase();
const targetUsername = stripAtPrefix(parts.join(" ")).toLowerCase();

  if (!["admin", "developer", "promptengineer"].includes(role)) {
    socket.emit("error", { msg: "❌ Valid roles: admin, developer, promptengineer" });
    return;
  }

  if (!["true", "false"].includes(value)) {
    socket.emit("error", { msg: "❌ Value must be true or false" });
    return;
  }

  const boolValue = value === "true";
  let targetId = null;
  allUsers.forEach((u, id) => {
    if (u.username.toLowerCase() === targetUsername) targetId = id;
  });

  if (!targetId) {
    socket.emit("error", { msg: `❌ User "${targetUsername}" not found.` });
    return;
  }

  const dbUser = allUsers.get(targetId);
  const fieldMap = {
    "admin": "isAdmin",
    "developer": "isDeveloper",
    "promptengineer": "isPromptEngineer"
  };

  const field = fieldMap[role];
  dbUser[field] = boolValue;
  allUsers.set(targetId, dbUser);
  saveUsers();
  const onlineUser = onlineUsers.get(targetId);
  if (onlineUser) {
    onlineUser[field] = boolValue;
    io.sockets.sockets.forEach((sock) => {
      if (sock.userId === targetId) {
        if (field === "isAdmin") sock.isAdmin = boolValue;
        if (field === "isDeveloper") { sock.isDeveloper = boolValue; sock.isAdmin = boolValue || sock.isAdmin; }
        if (field === "isPromptEngineer") sock.isPromptEngineer = boolValue;
        sock.emit("userData", {
          id: targetId,
          isAdmin: dbUser.isAdmin || false,
          isDeveloper: dbUser.isDeveloper || false,
          isPromptEngineer: dbUser.isPromptEngineer || false,
          level: dbUser.level || 1,
          xp: dbUser.xp || 0
        });
      }
    });

    broadcastOnlineUsers();

    io.emit("userPropertiesUpdated", {
      userId: targetId,
      properties: {
        isAdmin: dbUser.isAdmin || false,
        isDeveloper: dbUser.isDeveloper || false,
        isPromptEngineer: dbUser.isPromptEngineer || false,
        username: onlineUser.username,
        avatar: onlineUser.avatar,
        usernameColor: onlineUser.usernameColor,
        badge: onlineUser.badge,
        level: onlineUser.level,
        banner: onlineUser.banner
      }
    });
  }

  socket.emit("systemMessage", {
    msg: `✅ Set ${field} = ${boolValue} for ${dbUser.username}`,
    type: "success"
  });

  console.log(`🔧 Role updated: ${dbUser.username} | ${field} = ${boolValue} by ${onlineUsers.get(socket.userId)?.username}`);
  return;
}


      if (mutedUsers.has(userId)) {
        socket.emit("error", { msg: "❌ You are muted and cannot send messages." });
        return;
      }

    if ((data.type === "video" || data.type === "file" || data.type === "audio") && typeof data.text === "string") {
      const safeUploadPattern = /^\/uploads\/[a-f0-9-]{36}\.(mp4|webm|ogv|mov|mp3|wav|oga|weba|txt|md|csv|json)$/i;
      if (!safeUploadPattern.test(data.text)) {
        socket.emit("error", { msg: "❌ Invalid file reference." });
        return;
      }
    }

    if (data.fileName !== undefined) {
      data.fileName = sanitizeString(String(data.fileName), 100);
    }

  
    if (!userRateLimit.has(userId)) {
      userRateLimit.set(userId, { count: 0, lastReset: now, cooldownUntil: 0 });
    }

    const limit = userRateLimit.get(userId);

    if (limit.cooldownUntil > now) {
      socket.emit("cooldown", {
        remaining: Math.ceil((limit.cooldownUntil - now) / 1000),
        message: "Slow down! You're sending too fast."
      });
      return;
    }

    if (now - limit.lastReset > 10000) {
      limit.count = 0;
      limit.lastReset = now;
    }

    limit.count++;

    if (limit.count >= 3) {
      limit.cooldownUntil = now + 15000;
      limit.count = 0;
    }

   
   
    if (data.type === "text" && typeof data.text === "string") {
      if (data.text.includes("@room")) {
        data.isRoomMention = true;
      }
    }
    if (!socket.isBot) {
      const known = dynamicChannels.some(c => c.id === channel && c.type === "text");
      const clean = known ? buildHumanMessage(data, now) : null;
      if (!clean) { socket.emit("error", { msg: "❌ Invalid message." }); return; }
      data = clean;
    }

    if (!data.seenBy) {
      data.seenBy = [];
    }

    messages.push({
      ...data,
      reactions: {},
      reactionCounts: {}
    });
  if (!messagesByChannel.has(channel)) {
    messagesByChannel.set(channel, []);
  }
  messagesByChannel.get(channel).push({
    ...data,
    reactions: {},
    reactionCounts: {}
  });
  saveMessages();
  io.emit("message", {
  ...data,
  reactions: data.reactions || {},
  reactionCounts: data.reactionCounts || {}
});

if (!socket.isBot && (data.type === "text" || data.type === "image" || data.type === "gif")) {
    allUsers.forEach((u, uid) => {
      if (uid === userId) return;
      const sockets = userSockets.get(uid);
      const isOnline = sockets && sockets.size > 0;
      if (!isOnline) {
        const body = data.type === "text" ? data.text.slice(0, 120) : `${data.username} sent a ${data.type}`;
        sendPushToUser(uid, {
          title: `#${channel} · ${data.username}`,
          body,
          icon: data.avatar,
          tag: `channel-${channel}`,
          url: '/'
        });
      }
    });
  }
  });



socket.on("botUpdateStatus", (data) => {
  if (!socket.isBot || !socket.userId) return;

  const botUser = onlineUsers.get(socket.userId);
  if (!botUser) return;

  const ALLOWED_BOT_FIELDS = ["customStatus", "status", "avatar", "username", "usernameColor"];
  let changed = false;

  ALLOWED_BOT_FIELDS.forEach(field => {
    if (data[field] !== undefined) {
      if (field === "customStatus" || field === "username") {
        botUser[field] = sanitizeString(String(data[field]), field === "username" ? 32 : 100);
      } else if (field === "avatar") {
        botUser.avatar = sanitizeAvatar(data.avatar);
      } else if (field === "usernameColor") {
        botUser.usernameColor = cleanOr("usernameColor", data.usernameColor, "username-cyan");
      } else {
        botUser[field] = sanitizeString(String(data[field]), 20);  
      }
      changed = true;
    }
  });

  if (!changed) return;

  botUser.lastActive = Date.now();
  onlineUsers.set(socket.userId, botUser);
  broadcastOnlineUsers();
});


socket.on("joinChannel", (data) => {
  const channel = data.channel || "general";
  socket.currentChannel = channel;
  
  const channelMessages = messagesByChannel.get(channel) || [];
  socket.emit("history", { 
    channel: channel,
    messages: channelMessages.map(msg => ({
      ...msg,
      reactions: msg.reactions || {},
      reactionCounts: msg.reactionCounts || {}
    }))
  });
  
  const unseenByChannel = {};
  CHANNELS.forEach(ch => {
    const count = computeUnseenCount(ch, socket.userId);
    if (count > 0) unseenByChannel[ch] = count;
  });
  
  socket.emit("unreadMessages", {
    unreadByChannel: unseenByChannel
  });
  
  console.log(`📢 User looked at channel: ${channel}, unseen:`, unseenByChannel);
});

socket.on("requestVoiceStates", (data) => {
  const states = {};
  voiceUserStates.forEach((state, id) => {
    states[id] = state;
  });
  socket.emit("voiceStatesSync", states);
});
  
socket.on("messageSeen", (data) => {
  if (!socket.userId || !data || typeof data.messageId !== "string") return;
  const me = onlineUsers.get(socket.userId) || allUsers.get(socket.userId) || {};
  data = {
    messageId: data.messageId,
    userId: socket.userId,
    username: me.username || "Anonymous",
    avatar: me.avatar || "/avatars/default1.png"
  };
  let message = null;
  let foundInChannel = null;
  for (const [channel, channelMessages] of messagesByChannel) {
    const found = channelMessages.find(m => m.id === data.messageId);
    if (found) { message = found; foundInChannel = channel; break; }
  }


  if (!message) {
    message = messages.find(m => m.id === data.messageId);
  }

  if (!message) {
    for (const [postId, replies] of forumPostMessages) {
      const found = replies.find(m => m.id === data.messageId);
      if (found) {
        message = found;
        for (const [channel, posts] of forumPostsByChannel) {
          if (posts.some(p => p.id === postId)) {
            foundInChannel = channel;
            break;
          }
        }
        break;
      }
    }
  }


  if (!message) {
    for (const [channel, posts] of forumPostsByChannel) {
      const found = posts.find(p => p.id === data.messageId);
      if (found) { message = found; foundInChannel = channel; break; }
    }
  }

  if (message) {
    if (!message.seenBy) message.seenBy = [];
    const alreadySeen = message.seenBy.some(s => s.userId === data.userId);
    if (!alreadySeen) {
      message.seenBy.push({
        userId: data.userId,
        username: data.username,
        avatar: data.avatar,
        seenAt: Date.now()
      });
      saveMessages();
    }
  } else {
    console.warn(`⚠️ Message not found: ${data.messageId}`);
  }

  io.emit("messageSeen", {
    messageId: data.messageId,
    userId: data.userId,
    username: data.username,
    avatar: data.avatar,
    seenAt: Date.now()
  });

const channel = foundInChannel || "general";
  const channelMessages = messagesByChannel.get(channel) || [];
  let unseenCount = 0;

  channelMessages.forEach(msg => {
    const hasSeen = msg.seenBy && msg.seenBy.some(s => s.userId === data.userId);
    if (!hasSeen && msg.userId !== data.userId) unseenCount++;
  });

  
  const postsInChannel = forumPostsByChannel.get(channel) || [];
  postsInChannel.forEach(post => {
    const replies = forumPostMessages.get(post.id) || [];
    replies.forEach(msg => {
      const hasSeen = msg.seenBy && msg.seenBy.some(s => s.userId === data.userId);
      if (!hasSeen && msg.userId !== data.userId) unseenCount++;
    });
  });

  socket.emit("unreadMessages", {
    unreadByChannel: { [channel]: unseenCount }
  });
});


socket.on("typing", (data) => {
  if (socket.userId && onlineUsers.has(socket.userId)) {
    const currentUser = onlineUsers.get(socket.userId);
    socket.to("joined").emit("typing", {
      userId: socket.userId,
      username: currentUser.username,
      avatar: currentUser.avatar || '/avatars/default1.png',
      usernameColor: currentUser.usernameColor || 'username-cyan'
    });
  }
});

  socket.on("stopTyping", () => {
    if (socket.userId) {
      socket.to("joined").emit("stopTyping", {
        userId: socket.userId
      });
    }
  });


 socket.on("updateUser", (data) => {
  if (!data || typeof data.user !== "object" || data.user === null) return;
  if (socket.isBot) return;
  if (!socket.userId || !onlineUsers.has(socket.userId)) return;

  const currentUser = onlineUsers.get(socket.userId);
  const dbUser = allUsers.get(socket.userId);
  const SERVER_ONLY_FIELDS = ['level', 'xp', 'isAdmin', 'isDeveloper', 'isPromptEngineer'];
    if (data.user.username !== undefined) {
    const n = cleanUsername(data.user.username);
    if (data.user.username !== undefined) {
      const n = cleanUsername(data.user.username);
      if (!n) {
        socket.emit("error", { msg: "❌ Username must be 1-32 characters and can't contain < > \" & or control characters." });
        delete data.user.username;
      } else if (usernameTaken(n, socket.userId)) {
        socket.emit("error", { msg: "❌ That username is already taken." });
        delete data.user.username;
      }
}
  }
  const ALLOWED_CLIENT_FIELDS = [
    'username', 'avatar', 'banner', 'customStatus',
    'usernameColor', 'badge', 'profileHeader', 'prestigeBadge',
    'profileGradient', 'profileEffect'  
  ];

ALLOWED_CLIENT_FIELDS.forEach(field => {
  if (data.user[field] === undefined) return;
  if (field === "customStatus" && dbUser?.statusLocked) return;
  const r = cleanProfileField(field, data.user[field]);
  if (r.ok) currentUser[field] = r.value;
});


  if (data.user.status === "online") {
    currentUser.status = "online";
    currentUser.lastActive = Date.now();
  }
  if (data.user.lastActive) {
    const la = Number(data.user.lastActive);
    if (Number.isFinite(la)) currentUser.lastActive = Math.min(la, Date.now());
  }

  currentUser.level   = dbUser?.level   || 1;
  currentUser.xp      = dbUser?.xp      || 0;
  currentUser.isAdmin = dbUser?.isAdmin  || false;
  currentUser.isDeveloper = dbUser?.isDeveloper  || false;
  currentUser.isPromptEngineer = dbUser?.isPromptEngineer || false;
  const existingDb = allUsers.get(socket.userId) || {};
  const dbUpdate = { ...existingDb, lastActive: currentUser.lastActive };

ALLOWED_CLIENT_FIELDS.forEach(field => {
  if (data.user[field] === undefined) return;
  if (field === "customStatus" && dbUser?.statusLocked) return;
  const r = cleanProfileField(field, data.user[field]);
  if (r.ok) dbUpdate[field] = r.value;
});

dbUpdate.level = existingDb.level || 1;
dbUpdate.xp = existingDb.xp || 0;
dbUpdate.isAdmin = existingDb.isAdmin || false;
dbUpdate.isDeveloper = existingDb.isDeveloper || false;
dbUpdate.isPromptEngineer = existingDb.isPromptEngineer || false;


  allUsers.set(socket.userId, dbUpdate);
  saveUsers();

  broadcastOnlineUsers();
io.emit("userPropertiesUpdated", {
  userId: socket.userId,
  properties: {
    username:         currentUser.username,
    avatar:           currentUser.avatar,
    usernameColor:    currentUser.usernameColor,
    badge:            currentUser.badge,
    profileHeader:    currentUser.profileHeader,
    profileGradient:  currentUser.profileGradient || null,
    profileEffect:    currentUser.profileEffect || null,
    level:            currentUser.level,
    banner:           currentUser.banner,
    isDeveloper:      currentUser.isDeveloper || false,      
    isPromptEngineer: currentUser.isPromptEngineer || false  
  }
});
});

 
socket.on("muteUser", (data) => {
  if (!socket.isAdmin) return;
  const targetUsername = stripAtPrefix(data.target || "").toLowerCase();
  if (!targetUsername) return;

    let targetId = null;
    onlineUsers.forEach((u, id) => {
      if (u.username.toLowerCase() === targetUsername) targetId = id;
    });

    if (targetId) {
      mutedUsers.add(targetId);
      broadcastOnlineUsers();

      io.to(targetId).emit("youAreMuted", {
        muted: true,
        message: "You have been muted by a higher power"
      });
    }
  });

socket.on("unmuteUser", (data) => {
  if (!socket.isAdmin) return;
  const targetUsername = stripAtPrefix(data.target || "").toLowerCase();
  if (!targetUsername) return;

    let targetId = null;
    onlineUsers.forEach((u, id) => {
      if (u.username.toLowerCase() === targetUsername) targetId = id;
    });

    if (targetId) {
      mutedUsers.delete(targetId);
      broadcastOnlineUsers();

      io.to(targetId).emit("youAreMuted", {
        muted: false,
        message: "You have been unmuted."
      });
    }
  });



socket.on("addReaction", (data) => {
  if (!socket.userId || socket.isBot) return;
  if (!data?.messageId || !data?.emoji) return;
  

  const emoji = String(data.emoji).trim();
       const isEmote = emoji.startsWith("emote:") &&
         (emoteConfig.pepeList || []).includes(emoji.slice(6));
       if (emoji.length > 2 && !isEmote) return;
  
  const now = Date.now();
  const lastReaction = reactionRateLimit.get(socket.userId) || 0;
  if (now - lastReaction < REACTION_RATE_LIMIT) return;
  reactionRateLimit.set(socket.userId, now);
  
  let message = null;
  let foundChannel = null;
  for (const [ch, msgs] of messagesByChannel) {
    const found = msgs.find(m => m.id === data.messageId);
    if (found) {
      message = found;
      foundChannel = ch;
      break;
    }
  }
  
  if (!message) {
    message = messages.find(m => m.id === data.messageId);
  }
  if (!message) return;
  
  if (!message.reactions) message.reactions = {};
  if (!message.reactions[emoji]) message.reactions[emoji] = [];
  
  if (message.reactions[emoji].includes(socket.userId)) return;
  
  message.reactions[emoji].push(socket.userId);
  if (!message.reactionCounts) message.reactionCounts = {};
  message.reactionCounts[emoji] = message.reactions[emoji].length;
  
  saveMessages();
  
  io.emit("reactionAdded", {
    messageId: data.messageId,
    emoji,
    userId: socket.userId,
    username: onlineUsers.get(socket.userId)?.username || "Unknown",
    count: message.reactionCounts[emoji],
    channel: foundChannel || "general"
  });
  
  console.log(`😊 ${onlineUsers.get(socket.userId)?.username} reacted ${emoji} to message`);
});

socket.on("removeReaction", (data) => {
  if (!socket.userId || socket.isBot) return;
  if (!data?.messageId || !data?.emoji) return;
  
  const emoji = String(data.emoji).trim();
  
  const now = Date.now();
  const lastReaction = reactionRateLimit.get(socket.userId) || 0;
  if (now - lastReaction < REACTION_RATE_LIMIT) return;
  reactionRateLimit.set(socket.userId, now);
  
  let message = null;
  let foundChannel = null;
  for (const [ch, msgs] of messagesByChannel) {
    const found = msgs.find(m => m.id === data.messageId);
    if (found) {
      message = found;
      foundChannel = ch;
      break;
    }
  }
  if (!message) message = messages.find(m => m.id === data.messageId);
  if (!message || !message.reactions?.[emoji]) return;
  
  const idx = message.reactions[emoji].indexOf(socket.userId);
  if (idx === -1) return;
  
  message.reactions[emoji].splice(idx, 1);
  
  if (message.reactions[emoji].length === 0) {
    delete message.reactions[emoji];
    if (message.reactionCounts) delete message.reactionCounts[emoji];
  } else {
    message.reactionCounts[emoji] = message.reactions[emoji].length;
  }
  
  saveMessages();
  
  io.emit("reactionRemoved", {
    messageId: data.messageId,
    emoji,
    userId: socket.userId,
    count: message.reactions[emoji]?.length || 0,
    channel: foundChannel || "general"
  });
  
  console.log(`😢 ${onlineUsers.get(socket.userId)?.username} removed ${emoji}`);
});

socket.on("getReactions", (data) => {
  if (!socket.userId || !data?.messageId) return;
  
  let message = null;
  for (const [ch, msgs] of messagesByChannel) {
    const found = msgs.find(m => m.id === data.messageId);
    if (found) { message = found; break; }
  }
  if (!message) message = messages.find(m => m.id === data.messageId);
  if (!message) return;
  
  const reactionData = {};
  if (message.reactions) {
    Object.entries(message.reactions).forEach(([emoji, userIds]) => {
      reactionData[emoji] = {
        count: userIds.length,
        users: userIds.map(uid => ({
          userId: uid,
          username: onlineUsers.get(uid)?.username || allUsers.get(uid)?.username || "Unknown",
          avatar: onlineUsers.get(uid)?.avatar || allUsers.get(uid)?.avatar || "/avatars/default1.png"
        })),
        userReacted: userIds.includes(socket.userId)
      };
    });
  }
  
  socket.emit("reactionsData", {
    messageId: data.messageId,
    reactions: reactionData
  });
});
 
socket.on("delete", (data) => {
  if (!socket.userId || !data || typeof data.id !== "string") return;

  const message = messages.find(m => m && m.id === data.id);
  if (!message) return;

  if (message.userId !== socket.userId && !socket.isAdmin) {
    socket.emit("error", { msg: "❌ You can only delete your own messages." });
    return;
  }
  if (message.protected && !socket.isAdmin) {
    socket.emit("error", { msg: "This message cannot be deleted." });
    return;
  }

  const channel = message.channel || "general";

  messages = messages.filter(m => m.id !== data.id);
  messagesByChannel.forEach((channelMessages, ch) => {
    messagesByChannel.set(ch, channelMessages.filter(m => m.id !== data.id));
  });

  saveMessages();
  io.emit("delete", { id: data.id });
  const channelMessages = messagesByChannel.get(channel) || [];
  io.sockets.sockets.forEach((clientSocket) => {
    const userId = clientSocket.userId;
    if (!userId) return;
    let unseenCount = 0;
    channelMessages.forEach(msg => {
      const hasSeen = msg.seenBy && msg.seenBy.some(s => s.userId === userId);
      if (!hasSeen && msg.userId !== userId) {
        unseenCount++;
      }
    });

    clientSocket.emit("unreadMessages", {
      unreadByChannel: { [channel]: unseenCount }
    });
  });

  console.log(`🗑️ Message deleted: ${data.id} from ${channel}`);
});

 
const BACKUP_DIR = path.join(__dirname, "backups");
const DATA_DIR = path.join(__dirname, "data");
function purgeMessageBackups(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  let removed = 0;
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      removed += purgeMessageBackups(full);
    } else if (/^(messages|forumData)[-_.]/i.test(e.name)) {
      try { fs.unlinkSync(full); removed++; } catch (err) {
        console.error("Failed to delete backup:", full, err.message);
      }
    }
  }
  return removed;
}

socket.on("clear", () => {
  if (!socket.isAdmin) return;

  const uploadDir = path.join(__dirname, "uploads");
  fs.readdir(uploadDir, (err, files) => {
    if (err) { console.error("Failed to read uploads folder:", err); return; }
    files.forEach(file => {
      fs.unlink(path.join(uploadDir, file), err => {
        if (err) console.error("Failed to delete file:", file, err);
      });
    });
  });

 
  messages = [];
  messagesByChannel.forEach((_, channel) => messagesByChannel.set(channel, []));
  forumPostsByChannel.forEach((_, channel) => forumPostsByChannel.set(channel, []));
  forumPostMessages.clear();

  saveMessages();
  saveForumData();

  io.emit("clear");
  dynamicChannels
    .filter(c => c.type === "forum")
    .forEach(c => io.emit("forumPostsList", { channel: c.id, posts: [] }));
  setTimeout(() => {
    const removed = purgeMessageBackups(BACKUP_DIR) + purgeMessageBackups(DATA_DIR);
    console.log(`🧹 Clear: removed ${removed} message/forum backup file(s)`);
  }, 3500);
});

 
socket.on("disconnect", () => {
  if (!socket.userId) return;
  if (socket.xpTimer) {
    clearInterval(socket.xpTimer);
    console.log(`⏹️ XP timer stopped for ${socket.userId}`);
  }
  pepeRunStarts.delete(socket.userId); 
  dragonTowerSessions.delete(socket.userId);
  chickenSessions.delete(socket.userId);
  msSessions.delete(socket.userId);        
  pongHandleLeave(socket.userId, "disconnect");

if (socket.isBot) {
  console.log(`🤖 Bot disconnected: ${socket.userId}`);
  const sockets = userSockets.get(socket.userId);
  if (sockets) {
    sockets.delete(socket.id);
    if (sockets.size === 0) userSockets.delete(socket.userId);
  }
  onlineUsers.delete(socket.userId);
  broadcastOnlineUsers();
  return;
}


  const sockets = userSockets.get(socket.userId);
  if (sockets) {
    sockets.delete(socket.id);
    if (sockets.size === 0) {
      userSockets.delete(socket.userId);
    } else {
      console.log(`🔁 ${socket.userId} still has ${sockets.size} other connection(s), skipping offline logic`);
      return;
    }
  }

  voiceRooms.forEach((participants, roomName) => {
    const filtered = participants.filter(u => u.userId !== socket.userId);
    if (filtered.length !== participants.length) {
      voiceRooms.set(roomName, filtered);
      io.emit("voiceRoomUpdate", {
        roomName,
        participants: filtered,
        count: filtered.length
      });
    }
  });
dmCalls.forEach((c, room) => {
  const uid = socket.userId;
  c.invites.forEach((inv, invitee) => {
    if (inv.from === uid) {
      clearTimeout(inv.timer);
      c.invites.delete(invitee);
      emitToUser(invitee, "callEnded", { room, reason: "canceled" });
    }
  });

 
  const pending = c.invites.get(uid);
  if (pending) {
    clearTimeout(pending.timer);
    c.invites.delete(uid);
    emitToUser(pending.from, "callFailed", { msg: "Invite declined." });
    return;
  }

  if (!c.members.has(uid)) return;
  if (c.accepted && c.members.size > 2) {
    c.members.delete(uid);
    return;
  }

  endCall(room, c.accepted ? "ended" : (c.from === uid ? "canceled" : "declined"), uid);
});
  const user = onlineUsers.get(socket.userId);
  if (!user) return;

  console.log(`👋 User disconnected (grace period started): ${user.username}`);
  if (disconnectTimeouts.has(socket.userId)) {
    clearTimeout(disconnectTimeouts.get(socket.userId));
  }

  const timeoutId = setTimeout(() => {
    if (userSockets.has(socket.userId)) {
      console.log(`🔁 ${socket.userId} reconnected during grace period, aborting offline`);
      disconnectTimeouts.delete(socket.userId);
      return;
    }

    console.log(`⏰ Grace period ended - removing ${user.username} from online`);
    

    let clearedStatus = user.customStatus;
    if (clearedStatus && clearedStatus.startsWith("🎮 Playing")) {
      console.log(`CLEARED BTW`);
      clearedStatus = "";
    }

    updatePersistentUser({
      id: socket.userId,
      status: "offline",
      lastActive: Date.now(),
      username: user.username,
      avatar: user.avatar,
      profileHeader: user.profileHeader,
      usernameColor: user.usernameColor || "username-cyan",
      badge: user.badge,
      level: user.level || 1,
      customStatus: clearedStatus
    });

    onlineUsers.delete(socket.userId);
    mutedUsers.delete(socket.userId);
    disconnectTimeouts.delete(socket.userId);

    broadcastOnlineUsers();
  }, DISCONNECT_GRACE_PERIOD);

  disconnectTimeouts.set(socket.userId, timeoutId);
  user.status = "idle";
  broadcastOnlineUsers();
});

  socket.on("error", (error) => {
    console.error(`❌ Socket error for ${socket.id}:`, error);
  });


function renderChannelList(channels) {
  const container = document.getElementById("channelList");
  if (!container) return;
  container.innerHTML = "";
  channels.forEach(ch => {
    const item = document.createElement("div");
    item.className = "channel-item" + (ch.id === currentChannel ? " active" : "");
    item.dataset.channel = ch.id;
    item.style.cssText = `
      position: relative;
      display: flex;
      align-items: center;
      padding: 6px 10px;
      border-radius: 4px;
      cursor: pointer;
      color: ${ch.id === currentChannel ? "#fff" : "#b9bbbe"};
      background: ${ch.id === currentChannel ? "rgb(24,24,24)" : "transparent"};
      border-left: 4px solid ${ch.id === currentChannel ? "#FF0000" : "transparent"};
      user-select: none;
      gap: 6px;
      font-size: 15px;
      transition: background 0.15s;
    `;

    const hash = document.createElement("span");
    hash.textContent = "#";
    hash.style.cssText = "color:#72767d; font-weight:700; font-size:16px; flex-shrink:0;";
    const name = document.createElement("span");
    name.style.cssText = "flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;";
    name.textContent = ch.name;
    item.appendChild(hash);
    item.appendChild(name);
    item.addEventListener("click", () => switchChannel(ch.id));
    const bell = document.createElement("img");
    bell.className = "channel-bell";
    const bellEnabled = localStorage.getItem(`notif_${ch.id}`) !== "false";
    bell.src = bellEnabled ? "/avatars/bell-on.svg" : "/avatars/bell-off.svg";
    bell.style.cssText = `
      width:14px; height:14px; cursor:pointer; opacity:${bellEnabled ? "1" : "0.3"};
      filter:brightness(0) invert(1); flex-shrink:0; transition:opacity 0.2s;
    `;
    bell.title = bellEnabled ? "Mute channel" : "Unmute channel";
    bell.onclick = (e) => {
      e.stopPropagation();
      const enabled = localStorage.getItem(`notif_${ch.id}`) !== "false";
      localStorage.setItem(`notif_${ch.id}`, enabled ? "false" : "true");
      bell.src = enabled ? "/avatars/bell-off.svg" : "/avatars/bell-on.svg";
      bell.style.opacity = enabled ? "0.3" : "1";
      bell.title = enabled ? "Unmute channel" : "Mute channel";
    };
    item.appendChild(bell);
    
      const del = document.createElement("button");
      del.textContent = "✕";
      del.title = `Delete #${ch.name}`;
      del.style.cssText = `
        background: none; border: none; color: #72767d; font-size: 13px;
        cursor: pointer; padding: 0 2px; line-height:1; flex-shrink:0;
        transition: color 0.15s;
      `;
      del.onmouseover = () => del.style.color = "#ff3333";
      del.onmouseout  = () => del.style.color = "#72767d";
      del.onclick = (e) => {
        e.stopPropagation();
        if (confirm(`Delete #${ch.name}? All messages will be lost.`)) {
          socket.emit("deleteChannel", { id: ch.id });
        }
      };
      item.appendChild(del);
    const count = unreadCounts.get(ch.id) || 0;
    if (count > 0) updateChannelBadge(ch.id, count);

    container.appendChild(item);
  });

  const addBtn = document.createElement("button");
  addBtn.id = "addChannelBtn";
  addBtn.title = "Create channel";
  addBtn.style.cssText = `
    display: flex; align-items: center; gap: 6px;
    background: none; border: none; color: #72767d;
    font-size: 13px; cursor: pointer; padding: 6px 10px;
    border-radius: 4px; width: 100%; text-align: left;
    transition: color 0.15s, background 0.15s;
    margin-top: 4px;
  `;
  addBtn.innerHTML = `<span style="font-size:18px;line-height:1;">＋</span> Add Channel`;
  addBtn.onmouseover = () => { addBtn.style.color = "#fff"; addBtn.style.background = "rgba(255,255,255,0.05)"; };
  addBtn.onmouseout  = () => { addBtn.style.color = "#72767d"; addBtn.style.background = "none"; };
  addBtn.onclick = openCreateChannelModal;
  container.appendChild(addBtn);
}

function openCreateChannelModal() {
  document.getElementById("createChannelModal")?.remove();
  const modal = document.createElement("div");
  modal.id = "createChannelModal";
  modal.style.cssText = `
    position: fixed; inset: 0; background: rgba(0,0,0,0.75);
    display: flex; align-items: center; justify-content: center; z-index: 20000;
  `;

  modal.innerHTML = `
    <div style="
      background: #2b2d31; border-radius: 12px; padding: 28px 32px;
      width: 380px; box-shadow: 0 20px 60px rgba(0,0,0,0.6);
      border: 1px solid #3a3c42;
    ">
      <h3 style="margin:0 0 6px; color:#fff; font-size:18px;">Create Channel</h3>
      <p style="margin:0 0 20px; color:#b9bbbe; font-size:13px;">
        Lowercase letters, numbers, hyphens and underscores only.
      </p>
      <input id="newChannelNameInput" type="text" placeholder="new-channel" maxlength="32"
        style="
          width:100%; padding:10px 14px; background:#40444b; border:1px solid #40444b;
          border-radius:8px; color:#fff; font-size:15px; box-sizing:border-box;
          outline:none; transition:border-color 0.2s;
        "
      >
      <p id="createChannelError" style="color:#ff3333; font-size:13px; min-height:18px; margin:8px 0 0;"></p>
      <div style="display:flex; gap:10px; margin-top:16px; justify-content:flex-end;">
        <button id="cancelCreateChannel" style="
          background:#40444b; border:none; color:#fff; padding:9px 18px;
          border-radius:8px; cursor:pointer; font-size:14px; transition:background 0.2s;
        ">Cancel</button>
        <button id="confirmCreateChannel" style="
          background:#FF0000; border:none; color:#fff; padding:9px 18px;
          border-radius:8px; cursor:pointer; font-size:14px; font-weight:600;
          transition:background 0.2s;
        ">Create</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const input = modal.querySelector("#newChannelNameInput");
  const errEl = modal.querySelector("#createChannelError");

  input.focus();
  input.addEventListener("focus", () => input.style.borderColor = "#FF0000");
  input.addEventListener("blur",  () => input.style.borderColor = "#40444b");
  const submit = () => {
    const name = input.value.trim();
    if (!name) { errEl.textContent = "Channel name cannot be empty."; return; }
    socket.emit("createChannel", { name });
  };

  modal.querySelector("#confirmCreateChannel").onclick = submit;
  modal.querySelector("#cancelCreateChannel").onclick  = () => modal.remove();
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
    if (e.key === "Escape") modal.remove();
  });
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.remove(); });
  const onError = (data) => {
    errEl.textContent = data.msg;
    socket.off("channelError", onError);
  };
  socket.on("channelError", onError);
}

socket.on("setGameStatus", (data) => {
  if (!socket.userId || !onlineUsers.has(socket.userId)) return;
  const currentUser = onlineUsers.get(socket.userId);

  const status = typeof data?.gameStatus === "string" ? data.gameStatus.slice(0, 100) : null;
  currentUser.gameStatus = status || null;
  const started = Number(data?.gameStartedAt);
  const now = Date.now();
  currentUser.gameStartedAt =
    status && Number.isFinite(started) && started <= now && now - started < 7 * 24 * 3600 * 1000
      ? started
      : (status ? now : null);

  broadcastOnlineUsers();
});

const ART_URL_OK = /^(\/api\/music\/art\?|\/music\/|\/uploads\/|https:\/\/i\.ytimg\.com\/vi\/)/;
function cleanArtUrl(u) {
  if (typeof u !== "string" || !u) return null;
  if (/^https?:\/\//i.test(u)) return u.length <= 2048 ? u : null;
  if (/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(u)) {
    return u.length <= 300000 ? u : null;
  }
  return null;
}


socket.on("setMusicStatus", (data) => {
  if (!socket.userId || !onlineUsers.has(socket.userId)) return;
  const currentUser = onlineUsers.get(socket.userId);
  currentUser.musicStatus = data.musicStatus || null;
  currentUser.musicArtUrl = cleanArtUrl(data.musicArtUrl);
  broadcastOnlineUsers();
});

socket.on("setStreamStatus", (data) => {
  if (!socket.userId || !onlineUsers.has(socket.userId)) return;
  const currentUser = onlineUsers.get(socket.userId);
  currentUser.streamStatus = data.streamStatus || null;
  currentUser.streamArtUrl = data.streamStatus ? (data.streamArtUrl || null) : null;
  broadcastOnlineUsers();
});

socket.on("channelList", (channels) => {
  channels.forEach(ch => {
    if (!unreadCounts.has(ch.id)) unreadCounts.set(ch.id, 0);
  });
  renderChannelList(channels);
});

socket.on("channelCreated", (channel) => {
  document.getElementById("createChannelModal")?.remove();
  unreadCounts.set(channel.id, 0);
  socket.emit("getChannels");
  const existing = [...document.querySelectorAll(".channel-item")].map(el => el.dataset.channel);
  if (!existing.includes(channel.id)) {
  }
  console.log(`📢 Channel created: #${channel.name}`);
});

socket.on("channelDeleted", (data) => {
  unreadCounts.delete(data.id);
  if (currentChannel === data.id) {
    switchChannel("general");
  }
  console.log(`🗑️ Channel deleted: #${data.id}`);
});


socket.on("bonusGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("bonusUpdate", getBonusState(socket.userId));
});

socket.on("bonusClaim", () => {
  if (!socket.userId || socket.isBot) return;
  const result = claimBonus(socket.userId);
  if (!result.success) {
    socket.emit("bonusClaimError", { msg: result.msg });
  } else {
    socket.emit("bonusClaimed", { claimedXp: result.claimedXp, balance: getChipBalance(socket.userId) });
  }
});

socket.on("plinkoGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("plinkoState", {
    balance: getChipBalance(socket.userId),
    rows: PLINKO_ROWS,
    multipliers: PLINKO_MULTIPLIERS
  });
});
 
socket.on("plinkoDrop", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const useBonus = data?.account === "bonus";

  const amount = Math.floor(Number(data?.amount));
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("plinkoError", { msg: "Invalid bet." });
    return;
  }
  if (amount > balance) {
    socket.emit("plinkoError", { msg: "Insufficient XP for that bet." });
    return;
  }
  if (amount > PLINKO_MAX_BET_CHIPS) {
    socket.emit("plinkoError", { msg: `Max bet is ${PLINKO_MAX_BET_CHIPS} chips.` });
    return;
  }

 
  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
  
  const path = [];
  let slotIndex = 0;
  for (let i = 0; i < PLINKO_ROWS; i++) {
    const bit = crypto.randomInt(2);
    path.push(bit);
    slotIndex += bit;
  }

  const multiplier = PLINKO_MULTIPLIERS[slotIndex];
  const payoutChips = Math.floor(amount * multiplier);

 
socket.emit("plinkoResult", {
    path,
    slotIndex,
    multiplier,
    betChips: amount,
    payoutChips,
    netChips: payoutChips - amount,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  setTimeout(() => {
    const bettorUser = onlineUsers.get(userId) || allUsers.get(userId) || {};
    plinkoBroadcastRecentBet({
      userId,
      username: bettorUser.username || "Anonymous",
      avatar: bettorUser.avatar || "/avatars/default1.png",
      betChips: amount,
      multiplier,
      payoutChips,
      account: useBonus ? "bonus" : "normal",
      ts: Date.now()
    });
  }, PLINKO_ANIMATION_MS);

  
if (payoutChips > 0) {
    setTimeout(() => {
      if (useBonus) {
        creditBonusWin(userId, payoutChips);
      } else {
        adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
        io.emit("userData", {
          id: userId,
          xp: allUsers.get(userId)?.xp || 0,
          level: allUsers.get(userId)?.level || 1
        });
      }
      if (plinkoRecordWin(userId, payoutChips, multiplier)) plinkoBroadcastLeaderboard();
      socket.emit("plinkoPayoutCredited", {
        payoutChips,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
      });
    }, PLINKO_ANIMATION_MS);
  }

  console.log(`🎯 Plinko: ${onlineUsers.get(userId)?.username || userId} bet ${amount} -> slot ${slotIndex} (x${multiplier}) -> ${payoutChips}`);
});


socket.on("plinkoLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("plinkoLeaderboardState", plinkoBuildLeaderboardPayload());
});


socket.on("minesweeperGetState", () => {
  if (!socket.userId || socket.isBot) return;
  msEmitState(socket.userId, socket);
});
 
socket.on("minesweeperStart", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const useBonus = data?.account === "bonus";
 
  const existing = msSessions.get(userId);
  if (existing && existing.active) {
    socket.emit("minesweeperError", { msg: "Round already in progress." });
    return;
  }
 
  const amount = Math.floor(Number(data?.amount));
  const mines = Math.floor(Number(data?.mines));
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
 
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("minesweeperError", { msg: "Invalid bet." });
    return;
  }
  if (amount > balance) {
    socket.emit("minesweeperError", { msg: "Insufficient XP for that bet." });
    return;
  }
  if (amount > MS_MAX_BET_CHIPS) {
    socket.emit("minesweeperError", { msg: `Max bet is ${MS_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (!MS_ALLOWED_MINE_COUNTS.includes(mines)) {
    socket.emit("minesweeperError", { msg: "Invalid mine count." });
    return;
  }
 
  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
 
  const session = {
    active: true,
    betChips: amount,
    mineCount: mines,
    mines: msGenerateMines(mines),
    revealed: new Set(),
    useBonus
  };
  msSessions.set(userId, session);
 
  socket.emit("minesweeperStarted", {
    betChips: amount,
    mines,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
 
  console.log(`💣 Minesweeper start: ${onlineUsers.get(userId)?.username || userId} bet ${amount}, ${mines} mines`);
});
 
socket.on("minesweeperReveal", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = msSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("minesweeperError", { msg: "No active round." });
    return;
  }
 
  const index = Math.floor(Number(data?.index));
  if (!Number.isInteger(index) || index < 0 || index >= MS_TILE_COUNT) {
    socket.emit("minesweeperError", { msg: "Invalid tile." });
    return;
  }
  if (session.revealed.has(index)) return;
 
  if (session.mines.has(index)) {
    session.active = false;
    const allMines = Array.from(session.mines);
    socket.emit("minesweeperTileResult", {
      index,
      hitMine: true,
      allMines,
      betChips: session.betChips,
      balance: getChipBalance(userId)
    });
    msSessions.delete(userId);
    console.log(`💥 Minesweeper loss: ${onlineUsers.get(userId)?.username || userId} lost ${session.betChips}`);
    return;
  }
 
 session.revealed.add(index);
  const multiplier = msMultiplierForReveal(session.revealed.size, session.mineCount);
  const safeTiles = MS_TILE_COUNT - session.mineCount;
  if (session.revealed.size >= safeTiles) {
    const payoutChips = Math.floor(session.betChips * multiplier);
    session.active = false;
    if (session.useBonus) creditBonusWin(userId, payoutChips);
    else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
    socket.emit("minesweeperTileResult", {
      index,
      hitMine: false,
      multiplier,
      betChips: session.betChips
    });
    socket.emit("minesweeperCashoutResult", {
      payoutChips,
      multiplier,
      account: session.useBonus ? "bonus" : "normal",
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });
    msSessions.delete(userId);
    return;
  }
 
  socket.emit("minesweeperTileResult", {
    index,
    hitMine: false,
    multiplier,
    betChips: session.betChips
  });
});
 
socket.on("minesweeperCashout", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = msSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("minesweeperError", { msg: "No active round." });
    return;
  }
  if (session.revealed.size === 0) {
    socket.emit("minesweeperError", { msg: "Reveal at least one tile before cashing out." });
    return;
  }
 
const multiplier = msMultiplierForReveal(session.revealed.size, session.mineCount);
  const payoutChips = Math.floor(session.betChips * multiplier);
  session.active = false;
 
  if (session.useBonus) creditBonusWin(userId, payoutChips);
  else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
 
  socket.emit("minesweeperCashoutResult", {
    payoutChips,
    multiplier,
    account: session.useBonus ? "bonus" : "normal",
    balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
 
  msSessions.delete(userId);
  console.log(`💰 Minesweeper cashout: ${onlineUsers.get(userId)?.username || userId} won ${payoutChips} at ${multiplier.toFixed(2)}x`);
});


socket.on("wheelGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("wheelState", {
    spinsLeft: getWheelSpinsLeft(socket.userId),
    spinsPerDay: WHEEL_SPINS_PER_DAY,
    segments: WHEEL_SEGMENTS.map(s => ({ label: s.label }))
  });
});
 
socket.on("wheelSpin", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  if (isGameBanned(userId)) {
    socket.emit("wheelError", { msg: "You've been restricted from bonus games by an admin." });
    return;
  }

  let user = allUsers.get(userId);
  if (!user) {
    socket.emit("wheelError", { msg: "User not found." });
    return;
  }

  const today = getUtcDateString();
  if (user.wheelDate !== today) {
    user.wheelDate = today;
    user.wheelSpinsUsed = 0;
  }

  if ((user.wheelSpinsUsed || 0) >= WHEEL_SPINS_PER_DAY) {
    socket.emit("wheelError", { msg: "No spins left today. Come back tomorrow!" });
    return;
  }

  user.wheelSpinsUsed = (user.wheelSpinsUsed || 0) + 1;
  allUsers.set(userId, user);
  saveUsers();

  const segmentIndex = pickWheelSegment();
  const segment = WHEEL_SEGMENTS[segmentIndex];
  socket.emit("wheelResult", {
    segmentIndex,
    label: segment.label,
    xpWon: segment.xp,
    spinsLeft: WHEEL_SPINS_PER_DAY - user.wheelSpinsUsed
  });

  console.log(`🎡 Wheel spin: ${onlineUsers.get(userId)?.username || userId} landed on ${segment.label} - crediting in ${WHEEL_ANIMATION_MS}ms`);

  setTimeout(() => {
    if (segment.xp > 0) {
      addBonusXp(userId, segment.xp);
    }

    socket.emit("wheelXpAwarded", { xpWon: segment.xp });
    console.log(`🎡 Wheel XP credited: ${onlineUsers.get(userId)?.username || userId} +${segment.xp} XP`);
  }, WHEEL_ANIMATION_MS);
});


socket.on("lockUserStatus", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const targetUsername = stripAtPrefix(data?.target || "").toLowerCase();
  const statusText = sanitizeString((data?.status || "").trim(), 100);
  if (!targetUsername || !statusText) return;

  let targetId = null;
  onlineUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) targetId = id; });
  if (!targetId) {
    allUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) targetId = id; });
  }
  if (!targetId) {
    socket.emit("error", { msg: `❌ User "${data?.target}" not found.` });
    return;
  }

  const dbUser = allUsers.get(targetId);
  dbUser.customStatus = statusText;
  dbUser.statusLocked = true;
  allUsers.set(targetId, dbUser);
  saveUsers();

  const onlineUser = onlineUsers.get(targetId);
  if (onlineUser) {
    onlineUser.customStatus = statusText;
    broadcastOnlineUsers();
    io.emit("userPropertiesUpdated", { userId: targetId, properties: { customStatus: statusText } });
  }

  const adminName = onlineUsers.get(socket.userId)?.username || "Admin";
  socket.emit("systemMessage", { msg: `✅ Locked ${dbUser.username}'s status to "${statusText}".`, type: "success" });
  console.log(`🔒 Status locked: ${dbUser.username} -> "${statusText}" by ${adminName}`);
});

socket.on("unlockUserStatus", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const targetUsername = stripAtPrefix(data?.target || "").toLowerCase();
  if (!targetUsername) return;

  let targetId = null;
  allUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) targetId = id; });
  if (!targetId) {
    socket.emit("error", { msg: `❌ User "${data?.target}" not found.` });
    return;
  }

  const dbUser = allUsers.get(targetId);
  dbUser.statusLocked = false;
  allUsers.set(targetId, dbUser);
  saveUsers();

  const adminName = onlineUsers.get(socket.userId)?.username || "Admin";
  socket.emit("systemMessage", { msg: `✅ Unlocked ${dbUser.username}'s status.`, type: "success" });
  console.log(`🔓 Status unlocked: ${dbUser.username} by ${adminName}`);
});


socket.on("diceGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("diceState", {
    balance: getChipBalance(socket.userId),
    maxBet: DICE_MAX_BET_CHIPS,
    minTarget: DICE_MIN_TARGET,
    maxTarget: DICE_MAX_TARGET
  });
});
 
socket.on("diceRoll", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const useBonus = data?.account === "bonus";
 
  const amount = Math.floor(Number(data?.amount));
  const target = Number(data?.target);
  const mode = data?.mode === "over" ? "over" : "under";
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
 
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("diceError", { msg: "Invalid bet." });
    return;
  }
  if (amount > balance) {
    socket.emit("diceError", { msg: "Insufficient XP for that bet." });
    return;
  }
  if (amount > DICE_MAX_BET_CHIPS) {
    socket.emit("diceError", { msg: `Max bet is ${DICE_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (!Number.isFinite(target) || target < DICE_MIN_TARGET || target > DICE_MAX_TARGET) {
    socket.emit("diceError", { msg: `Target must be between ${DICE_MIN_TARGET} and ${DICE_MAX_TARGET}.` });
    return;
  }

  const winChance = mode === "under" ? target : (100 - target);
  if (useBonus && winChance > DICE_BONUS_MAX_WIN_CHANCE) {
    socket.emit("diceError", {
      msg: `Bonus chip bets are capped at ${DICE_BONUS_MAX_WIN_CHANCE}% win chance.`
    });
    return;
  }
 

  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
 
  const roll = diceRoll();
  const multiplier = diceMultiplier(winChance);
  const won = mode === "under" ? roll < target : roll > target;
  const payoutChips = won ? Math.floor(amount * multiplier) : 0;
  socket.emit("diceResult", {
    roll,
    target,
    mode,
    won,
    multiplier,
    betChips: amount,
    payoutChips,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  setTimeout(() => {
    const rollerUser = onlineUsers.get(userId) || allUsers.get(userId) || {};
    diceBroadcastRecentBet({
      userId,
      username: rollerUser.username || "Anonymous",
      avatar: rollerUser.avatar || "/avatars/default1.png",
      betChips: amount,
      multiplier,
      payoutChips,
      won,
      ts: Date.now()
    });
  }, DICE_ANIMATION_MS);
 
  console.log(`🎲 Dice: ${onlineUsers.get(userId)?.username || userId} bet ${amount} on ${mode} ${target} -> rolled ${roll} (${won ? "WIN" : "lose"})`);
 
  if (payoutChips > 0) {
    setTimeout(() => {
      if (useBonus) creditBonusWin(userId, payoutChips);
      else {
        adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
        io.emit("userData", {
          id: userId,
          xp: allUsers.get(userId)?.xp || 0,
          level: allUsers.get(userId)?.level || 1
        });
      }
      if (diceRecordWin(userId, payoutChips)) diceBroadcastLeaderboard(); 
      socket.emit("dicePayoutCredited", {
        payoutChips,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
      });
    }, DICE_ANIMATION_MS);
  } else {
    setTimeout(() => {
      socket.emit("dicePayoutCredited", {
        payoutChips: 0,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
      });
    }, DICE_ANIMATION_MS);
  }
});

socket.on("pokerGetState", () => {
  if (socket.isBot) return;
  socket.emit("pokerState", pokerBuildStateFor(socket.userId || null));
});
 
socket.on("pokerSit", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  if (pokerFindUserSeatIndex(userId) !== -1) return;
 
  const seatIndex = Math.floor(Number(data?.seatIndex));
  if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= POKER_SEATS) return;
  if (pokerTable.seats[seatIndex]) { socket.emit("pokerError", { msg: "Seat is taken." }); return; }
 
  const buyIn = Math.floor(Number(data?.buyIn));
  const balance = getChipBalance(userId);
  if (!Number.isFinite(buyIn) || buyIn < POKER_MIN_BUYIN) {
    socket.emit("pokerError", { msg: `Minimum buy-in is ${POKER_MIN_BUYIN} chips.` });
    return;
  }
  if (buyIn > POKER_MAX_BUYIN) {
    socket.emit("pokerError", { msg: `Maximum buy-in is ${POKER_MAX_BUYIN} chips.` });
    return;
  }
  if (buyIn > balance) {
    socket.emit("pokerError", { msg: "Insufficient XP for that buy-in." });
    return;
  }
 
  adjustUserXp(userId, -buyIn * BJ_XP_PER_CHIP);
 
  const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
  pokerTable.seats[seatIndex] = {
    userId,
    username: user.username || "Anonymous",
    avatar: user.avatar || "/avatars/default1.png",
    chips: buyIn,
    cards: [],
    folded: false,
    allIn: false,
    inHand: false,
    betThisRound: 0,
    totalBet: 0,
    actedThisRound: false,
    sittingOut: false
  };
 
  console.log(`♠️ ${user.username} sat at poker seat ${seatIndex} with ${buyIn} chips`);
 
  const occ = pokerOccupiedSeats();
  if (pokerTable.stage === "waiting" && occ.length >= 2) {
    pokerStartHand();
  } else {
    pokerBroadcastState();
  }
});
 
socket.on("pokerLeave", () => {
  if (!socket.userId || socket.isBot) return;
  const idx = pokerFindUserSeatIndex(socket.userId);
  if (idx === -1) return;
  const seat = pokerTable.seats[idx];

  if (seat.inHand && pokerTable.stage !== "waiting" && pokerTable.stage !== "showdown") {
    seat.folded = true;
    seat.sittingOut = true;
    if (idx === pokerTable.currentTurnIndex) pokerAfterAction(idx);
  }

  if (seat.chips > 0) adjustUserXp(socket.userId, seat.chips * BJ_XP_PER_CHIP);
  pokerTable.seats[idx] = null;
  console.log(`♠️ ${seat.username} left the poker table with ${seat.chips} chips`);
  pokerBroadcastState();
  socket.emit("pokerState", pokerBuildStateFor(socket.userId));
});
 
socket.on("pokerAction", (data) => {
  if (!socket.userId || socket.isBot) return;
  const action = data?.action;
  if (action === "fold") pokerHandleFold(socket.userId);
  else if (action === "check") pokerHandleCheck(socket.userId);
  else if (action === "call") pokerHandleCall(socket.userId);
  else if (action === "raise") pokerHandleBetRaise(socket.userId, data?.amount);
});

socket.on("bjGetState", () => {
  if (socket.isBot) return;
  socket.emit("bjState", bjBuildStateFor(socket.userId || null));
});

socket.on("bjSit", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  if (bjFindUserSeatIndex(userId) !== -1) return;

  const seatIndex = Math.floor(Number(data?.seatIndex));
  if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= BJ_SEATS) return;
  if (bjTable.seats[seatIndex]) { socket.emit("bjError", { msg: "Seat is taken." }); return; }

  const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
  bjTable.seats[seatIndex] = {
    userId,
    username: user.username || "Anonymous",
    avatar: user.avatar || "/avatars/default1.png",
    chips: 0, 
    bet: 0,
    hand: [],
    done: false,
    busted: false,
    doubled: false,
    sittingOut: false,
    result: null
  };

  console.log(`🃏 ${user.username} sat at blackjack seat ${seatIndex}`);
  bjBroadcastState();
  bjMaybeStartBettingRound();
});

socket.on("bjLeave", () => {
  if (!socket.userId || socket.isBot) return;
  const idx = bjFindUserSeatIndex(socket.userId);
  if (idx === -1) return;
  const s = bjTable.seats[idx];

  if (bjTable.stage === "playing" && s.bet > 0 && !s.done) {
    s.done = true;
    s.result = { type: "lose", text: "Left table" };
    if (idx === bjTable.currentTurnIndex) bjAdvanceTurn(idx);
  }

  bjTable.seats[idx] = null;
  console.log(`🃏 ${s.username} left the blackjack table`);
  bjBroadcastState();
  socket.emit("bjState", bjBuildStateFor(socket.userId));
});

socket.on("bjPlaceBet", (data) => {
  if (!socket.userId || socket.isBot) return;
  const idx = bjFindUserSeatIndex(socket.userId);
  if (idx === -1) { socket.emit("bjError", { msg: "Sit down first." }); return; }
  if (bjTable.stage !== "betting" && bjTable.stage !== "waiting") {
    socket.emit("bjError", { msg: "Betting is closed for this hand." });
    return;
  }

  const s = bjTable.seats[idx];
  const amount = Math.floor(Number(data?.amount));
  const balance = getChipBalance(socket.userId); 

  if (!Number.isFinite(amount) || amount < BJ_MIN_BET) {
    socket.emit("bjError", { msg: `Minimum bet is ${BJ_MIN_BET} chip.` });
    return;
  }
  if (amount > BJ_MAX_BET_CHIPS) {
    socket.emit("bjError", { msg: `Max bet is ${BJ_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("bjError", { msg: "Insufficient XP for that bet." });
    return;
  }

  
  s.bet = amount;

  if (bjTable.stage === "waiting") {
    bjBroadcastState();
    bjMaybeStartBettingRound();
  } else {
    bjBroadcastState();
  }
});

function bjRequireTurn(socket) {
  if (!socket.userId || socket.isBot) return null;
  const idx = bjFindUserSeatIndex(socket.userId);
  if (idx === -1 || idx !== bjTable.currentTurnIndex || bjTable.stage !== "playing") return null;
  return idx;
}

socket.on("bjHit", () => {
  const idx = bjRequireTurn(socket);
  if (idx === null) return;
  const s = bjTable.seats[idx];
  s.hand.push(bjTable.deck.pop());
  if (bjHandTotal(s.hand) >= 21) {
    s.done = true;
    if (bjHandTotal(s.hand) > 21) s.busted = true;
    bjAdvanceTurn(idx);
  } else {
    bjBroadcastState();
  }
});

socket.on("bjStand", () => {
  const idx = bjRequireTurn(socket);
  if (idx === null) return;
  bjTable.seats[idx].done = true;
  bjAdvanceTurn(idx);
});

socket.on("bjDouble", () => {
  const idx = bjRequireTurn(socket);
  if (idx === null) return;
  const s = bjTable.seats[idx];
  if (s.hand.length !== 2) return;
  const balance = getChipBalance(socket.userId);
  if (balance < s.bet) { socket.emit("bjError", { msg: "Insufficient XP to double." }); return; }

  adjustUserXp(socket.userId, -s.bet * BJ_XP_PER_CHIP);
  s.bet *= 2;
  s.doubled = true;
  s.hand.push(bjTable.deck.pop());
  if (bjHandTotal(s.hand) > 21) s.busted = true;
  s.done = true;
  bjAdvanceTurn(idx);
});

socket.on("pepeGetHighscore", () => {
  socket.emit("pepeHighscoreState", pepeHighscore);
});

socket.on("pepeRunStart", () => {
  if (!socket.userId || socket.isBot) return;
  pepeRunStarts.set(socket.userId, Date.now());
});

socket.on("pepeSubmitScore", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const startedAt = pepeRunStarts.get(userId);
  pepeRunStarts.delete(userId); 

  if (!startedAt) return; 

  const score = Math.floor(Number(data?.score));
  if (!Number.isFinite(score) || score < 0) return;

  const elapsedSeconds = (Date.now() - startedAt) / 1000;
  const maxPlausible = elapsedSeconds * PEPE_SCORE_RATE_CAP * PEPE_RATE_BUFFER;

  if (score > maxPlausible) {
    console.log(`🚩 Rejected implausible Pepe Runner score: ${score} from ${onlineUsers.get(userId)?.username} (elapsed ${elapsedSeconds.toFixed(1)}s, cap ${maxPlausible.toFixed(0)})`);
    return; 
  }

  if (score > pepeHighscore.score) {
    const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
    pepeHighscore = {
      username: user.username || "Anonymous",
      userId,
      score,
      ts: Date.now()
    };

     const improvedLeaderboard = pepeRecordScore(userId, score);
     if (improvedLeaderboard) pepeBroadcastLeaderboard();
   
    savePepeHighscore();
    io.emit("pepeHighscoreState", pepeHighscore);
    console.log(`🐸 New Pepe Runner high score: ${pepeHighscore.username} - ${score}`);
  }
});

socket.on("pepeLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("pepeLeaderboardState", pepeBuildLeaderboardPayload());
});

socket.on("pongJoinQueue", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
 
  if (pongUserRoom.has(userId)) {
    const room = pongRooms.get(pongUserRoom.get(userId));
    if (room) { socket.emit("pongState", pongBuildState(room)); return; }
  }
  if (pongQueue.includes(userId)) return;
 
  pongQueue.push(userId);
  socket.emit("pongQueued");
 
  if (pongQueue.length >= 2) {
    const a = pongQueue.shift();
    const b = pongQueue.shift();
    if (a === b) { pongQueue.push(a); return; }
    pongCreateRoom(a, b);
  }
});
 
socket.on("pongLeaveQueue", () => {
  if (!socket.userId) return;
  pongQueue = pongQueue.filter(id => id !== socket.userId);
});
 
socket.on("pongInput", (data) => {
  if (!socket.userId) return;
  const roomId = pongUserRoom.get(socket.userId);
  if (!roomId) return;
  const room = pongRooms.get(roomId);
  if (!room || room.status !== "playing") return;
  const player = room.players.find(p => p.userId === socket.userId);
  if (!player) return;
  if (typeof data?.y === "number") {
    player.y = Math.max(0, Math.min(PONG_HEIGHT - PONG_PADDLE_HEIGHT, data.y - PONG_PADDLE_HEIGHT / 2));
  }
  if (typeof data?.up === "boolean") player.keys.up = data.up;
  if (typeof data?.down === "boolean") player.keys.down = data.down;
});
 
socket.on("pongServe", () => {
  if (!socket.userId) return;
  const roomId = pongUserRoom.get(socket.userId);
  if (!roomId) return;
  const room = pongRooms.get(roomId);
  if (!room || room.status !== "serving") return;
 
  const served = pongServeBall(room, socket.userId);
  if (!served) {
    socket.emit("pongError", { msg: "It's not your serve." });
    return;
  }
  pongBroadcastState(room);
});
 
socket.on("pongLeaveGame", () => {
  if (!socket.userId) return;
  pongHandleLeave(socket.userId, "left");
});

socket.on("fertilizerGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("wgStoreState", wgBuildStoreStatePayload(socket.userId));
});

socket.on("fertilizerBuy", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const amount = Math.floor(Number(data?.amount));
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100) {
    socket.emit("fertilizerError", { msg: "Invalid amount." });
    return;
  }

  const cost = amount * WG_FERTILIZER_COST_CHIPS;
  const balance = getChipBalance(userId);
  if (cost > balance) {
    socket.emit("fertilizerError", { msg: "Insufficient chips for that many bags." });
    return;
  }

  adjustUserXp(userId, -cost * BJ_XP_PER_CHIP);

  const user = allUsers.get(userId);
  wgEnsureFertilizerField(user);
  user.fertilizerBags += amount;
  allUsers.set(userId, user);
  saveUsers();

socket.emit("fertilizerState", {
    bags: user.fertilizerBags,
    costChips: WG_FERTILIZER_COST_CHIPS,
    reductionMinutes: WG_FERTILIZER_REDUCTION_MS / 60000,
    maxPerPot: WG_FERTILIZER_MAX_PER_POT,
    balance: getChipBalance(userId)
  });

  console.log(`🧪 Fertilizer bought: ${user.username || userId} bought ${amount} bag(s) for ${cost} chips`);
});

socket.on("fertilizerApply", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  if (isGameBanned(userId)) {
    emitToUser(userId, "weedError", { msg: "You've been restricted from Weed Grow by an admin." });
    return;
  }

  const potIndex = Math.floor(Number(data?.potIndex));
  if (!Number.isInteger(potIndex) || potIndex < 0 || potIndex >= WG_POT_COUNT) return;

  const garden = wgGetGarden(userId);
  const pot = garden[potIndex];
  if (!pot || pot.stage === "empty") {
    emitToUser(userId, "fertilizerError", { msg: "Nothing planted in that pot." });
    return;
  }
  if (wgProgress(pot) >= 1) {
    emitToUser(userId, "fertilizerError", { msg: "That plant is already fully grown." });
    return;
  }
  if ((pot.fertilizerCount || 0) >= WG_FERTILIZER_MAX_PER_POT) {
    emitToUser(userId, "fertilizerError", { msg: "This plant can't take any more fertilizer." });
    return;
  }

  const user = allUsers.get(userId);
  wgEnsureFertilizerField(user);
  if (user.fertilizerBags <= 0) {
    emitToUser(userId, "fertilizerError", { msg: "You don't have any fertilizer bags." });
    return;
  }

  user.fertilizerBags -= 1;
  allUsers.set(userId, user);
  saveUsers();

  const now = Date.now();
  if (!pot.wilted) {
    pot.growAccumMs += Math.max(0, now - pot.growSince);
    pot.growSince = now;
  }
  pot.growAccumMs += WG_FERTILIZER_REDUCTION_MS;
  pot.fertilizerCount = (pot.fertilizerCount || 0) + 1;

  wgScheduleNext(userId, potIndex, pot);
  wgSaveGardens();
  emitToUser(userId, "wgStoreState", wgBuildStoreStatePayload(userId));

  emitToUser(userId, "weedFertilized", {
    potIndex,
    pot: wgSerializePot(pot),
    bagsRemaining: user.fertilizerBags
  });

  if (wgProgress(pot) >= 1) {
    emitToUser(userId, "weedReady", { potIndex, pot: wgSerializePot(pot) });
  }

  console.log(`🧪 Fertilizer applied: ${user.username || userId} used a bag on pot ${potIndex} (${pot.fertilizerCount}/${WG_FERTILIZER_MAX_PER_POT})`);
});

socket.on("seedBuy", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const strainId = String(data?.strainId || "");
  const strain = WG_STRAINS[strainId];
  if (!strain) {
    socket.emit("seedError", { msg: "Invalid strain." });
    return;
  }


  if (strainId === "ditch" && !wgCanGrowDitch(userId)) {
    socket.emit("seedError", { msg: "Ditch Weed seeds are only available to level 1 players with 0 bonus credits." });
    return;
  }

  const amount = Math.floor(Number(data?.amount));

  if (!Number.isInteger(amount) || amount <= 0 || amount > 100) {
    socket.emit("seedError", { msg: "Invalid amount." });
    return;
  }

  const cost = amount * strain.seedCostChips;
  const balance = getChipBalance(userId);
  if (cost > balance) {
    socket.emit("seedError", { msg: "Insufficient chips for that many seeds." });
    return;
  }

  adjustUserXp(userId, -cost * BJ_XP_PER_CHIP);

  const user = allUsers.get(userId);
  wgEnsureSeedField(user);
  user.seedsOwned[strainId] += amount;
  allUsers.set(userId, user);
  saveUsers();

  emitToUser(userId, "wgStoreState", wgBuildStoreStatePayload(userId));
  console.log(`🌱 Seeds bought: ${user.username || userId} bought ${amount}x ${strain.name} for ${cost} chips`);
});

socket.on("wgStoreGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("wgStoreState", wgBuildStoreStatePayload(socket.userId));
});

socket.on("chickenGetState", () => {
  if (!socket.userId || socket.isBot) return;
  const session = chickenSessions.get(socket.userId);
  socket.emit("chickenState", {
    balance: getChipBalance(socket.userId),
    bonusBalance: getBonusBalance(socket.userId),
    maxBet: CHICKEN_MAX_BET_CHIPS,
    difficulty: session?.difficulty || null,
    active: !!(session && session.active),
    laneIndex: session ? session.laneIndex : -1
  });
});

socket.on("chickenLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("chickenLeaderboardState", chickenBuildLeaderboardPayload());
});

socket.on("chickenStart", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const existing = chickenSessions.get(userId);
  if (existing && existing.active) {
    socket.emit("chickenError", { msg: "A round is already in progress." });
    return;
  }

  const amount = Math.floor(Number(data?.amount));
  const difficulty = typeof data?.difficulty === "string" ? data.difficulty : "";
  const useBonus = data?.account === "bonus";
  const table = CHICKEN_TABLES[difficulty];
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (!table) {
    socket.emit("chickenError", { msg: "Invalid difficulty." });
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("chickenError", { msg: "Invalid bet." });
    return;
  }
  if (amount > CHICKEN_MAX_BET_CHIPS) {
    socket.emit("chickenError", { msg: `Max bet is ${CHICKEN_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("chickenError", { msg: "Insufficient XP for that bet." });
    return;
  }

  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);

  chickenSessions.set(userId, {
    active: true,
    betChips: amount,
    useBonus,
    difficulty,
    laneIndex: -1
  });

  socket.emit("chickenStarted", {
    betChips: amount,
    difficulty,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  console.log(`🐔 Chicken start: ${onlineUsers.get(userId)?.username || userId} bet ${amount} on ${difficulty}`);
});

socket.on("chickenHop", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = chickenSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("chickenError", { msg: "No active round." });
    return;
  }

  const table = CHICKEN_TABLES[session.difficulty];
  const nextLane = session.laneIndex + 1;
  if (nextLane >= table.cfg.lanes) {
    socket.emit("chickenError", { msg: "Already at the final lane." });
    return;
  }

  const survived = chickenRollSurvives(table.survival[nextLane]);

  if (!survived) {
    session.active = false;
    socket.emit("chickenHopResult", {
      laneIndex: nextLane,
      crashed: true,
      betChips: session.betChips,
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });
    chickenSessions.delete(userId);
    console.log(`💥 Chicken crash: ${onlineUsers.get(userId)?.username || userId} died on lane ${nextLane + 1}`);
    return;
  }

  session.laneIndex = nextLane;
  const multiplier = table.mults[nextLane];
  const isFinalLane = nextLane >= table.cfg.lanes - 1;

  socket.emit("chickenHopResult", {
    laneIndex: nextLane,
    crashed: false,
    multiplier
  });

  if (isFinalLane) {
    const payoutChips = Math.floor(session.betChips * multiplier);
    session.active = false;

    if (session.useBonus) creditBonusWin(userId, payoutChips);
    else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);

    if (chickenRecordResult(userId, multiplier, payoutChips)) chickenBroadcastLeaderboard();

    socket.emit("chickenCashoutResult", {
      multiplier,
      payoutChips,
      account: session.useBonus ? "bonus" : "normal",
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });

    const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
    chickenBroadcastRecentBet({
      userId,
      username: user.username || "Anonymous",
      avatar: user.avatar || "/avatars/default1.png",
      betChips: session.betChips,
      multiplier,
      payoutChips,
      ts: Date.now()
    });

    chickenSessions.delete(userId);
    console.log(`🏆 Chicken full clear: ${onlineUsers.get(userId)?.username || userId} -> ${multiplier}x -> ${payoutChips}`);
  }
});

socket.on("chickenCashout", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = chickenSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("chickenError", { msg: "No active round." });
    return;
  }
  if (session.laneIndex < 0) {
    socket.emit("chickenError", { msg: "Hop at least one lane before cashing out." });
    return;
  }

  const table = CHICKEN_TABLES[session.difficulty];
  const multiplier = table.mults[session.laneIndex];
  const payoutChips = Math.floor(session.betChips * multiplier);
  session.active = false;

  if (session.useBonus) creditBonusWin(userId, payoutChips);
  else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);

  if (chickenRecordResult(userId, multiplier, payoutChips)) chickenBroadcastLeaderboard();

  socket.emit("chickenCashoutResult", {
    multiplier,
    payoutChips,
    account: session.useBonus ? "bonus" : "normal",
    balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
  chickenBroadcastRecentBet({
    userId,
    username: user.username || "Anonymous",
    avatar: user.avatar || "/avatars/default1.png",
    betChips: session.betChips,
    multiplier,
    payoutChips,
    ts: Date.now()
  });

  chickenSessions.delete(userId);
  console.log(`💰 Chicken cashout: ${onlineUsers.get(userId)?.username || userId} at lane ${session.laneIndex + 1} (${multiplier}x) -> ${payoutChips}`);
});

socket.on("weedGetState", () => {
  if (!socket.userId || socket.isBot) return;
  wgBroadcastState(socket.userId);
});
 
socket.on("weedPlant", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  if (isGameBanned(userId)) {
    emitToUser(userId, "weedError", { msg: "You've been restricted from Weed Grow by an admin." });
    return;
  }

  const potIndex = Math.floor(Number(data?.potIndex));
  if (!Number.isInteger(potIndex) || potIndex < 0 || potIndex >= WG_POT_COUNT) return;

  const strainId = String(data?.strainId || "");
  const strain = WG_STRAINS[strainId];
  if (!strain) {
    emitToUser(userId, "weedError", { msg: "Invalid strain selected." });
    return;
  }

 
  if (strainId === "ditch" && !wgCanGrowDitch(userId)) {
    emitToUser(userId, "weedError", { msg: "Ditch Weed can only be grown by level 1 players with 0 bonus credits." });
    return;
  }

  const garden = wgGetGarden(userId);
  if (garden[potIndex].stage !== "empty") {
    emitToUser(userId, "weedError", { msg: "That pot is already in use." });
    return;
  }

  const user = allUsers.get(userId);
  wgEnsureSeedField(user);
  if ((user.seedsOwned[strainId] || 0) <= 0) {
    emitToUser(userId, "weedError", { msg: `You don't have any ${strain.name} seeds.` });
    return;
  }
  user.seedsOwned[strainId] -= 1;
  allUsers.set(userId, user);
  saveUsers();

  const now = Date.now();
  const pot = {
    stage: "alive",
    strainId,
    growMs: strain.growMs,
    harvestXp: strain.harvestXp,
    plantedAt: now,
    wateredAt: now,
    nextWaterDueAt: now + wgRandomWaterInterval(),
    wilted: false,
    wiltedAt: null,
    growAccumMs: 0,
    growSince: now,
    fertilizerCount: 0,
    timer: null
  };
  garden[potIndex] = pot;
  wgScheduleNext(userId, potIndex, pot);
  wgSaveGardens();

  emitToUser(userId, "weedPlanted", { potIndex, pot: wgSerializePot(pot) });
  emitToUser(userId, "wgStoreState", wgBuildStoreStatePayload(userId));
  console.log(`🌱 ${user.username || userId} planted ${strain.name} in pot ${potIndex}`);
});

socket.on("weedWater", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  if (isGameBanned(userId)) {
    emitToUser(userId, "weedError", { msg: "You've been restricted from Weed Grow by an admin." });
    return;
  }

  const potIndex = Math.floor(Number(data?.potIndex));
  if (!Number.isInteger(potIndex) || potIndex < 0 || potIndex >= WG_POT_COUNT) return;

  const garden = wgGetGarden(userId);
  const pot = garden[potIndex];
  if (!pot || pot.stage === "empty") {
    emitToUser(userId, "weedError", { msg: "Nothing planted in that pot." });
    return;
  }

  const now = Date.now();
  if (!pot.wilted && wgProgress(pot, now) >= 1) {
    emitToUser(userId, "weedError", { msg: "That plant is already fully grown." });
    return;
  }

const needsWater = pot.wilted || (pot.nextWaterDueAt !== null && now >= pot.nextWaterDueAt);
if (!needsWater) {
  const name = onlineUsers.get(userId)?.username || userId;
  console.warn(`🚫 [weedgrow] ${name} tried to water pot ${potIndex} but it doesn't need water`);
  return;
}

  if (pot.wilted) {
    pot.wilted = false;
    pot.wiltedAt = null;
    pot.growSince = now;
  }
  pot.wateredAt = now;
  pot.nextWaterDueAt = now + wgRandomWaterInterval();

  wgScheduleNext(userId, potIndex, pot);
  wgSaveGardens();
  emitToUser(userId, "weedWatered", { potIndex, pot: wgSerializePot(pot) });
});

socket.on("weedHarvest", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  if (isGameBanned(userId)) {
    emitToUser(userId, "weedError", { msg: "You've been restricted from Weed Grow by an admin." });
    return;
  }

  const potIndex = Math.floor(Number(data?.potIndex));
  if (!Number.isInteger(potIndex) || potIndex < 0 || potIndex >= WG_POT_COUNT) return;

  const garden = wgGetGarden(userId);
  const pot = garden[potIndex];
  if (!pot || pot.stage === "empty") {
    emitToUser(userId, "weedError", { msg: "Nothing to harvest." });
    return;
  }
  if (wgProgress(pot, Date.now()) < 1) {
    emitToUser(userId, "weedError", { msg: "That plant isn't ready yet." });
    return;
  }

  const xpAward = pot.harvestXp || WG_HARVEST_XP;
  const strainName = (WG_STRAINS[pot.strainId] || {}).name || "Weed";

  wgClearTimer(pot);
  garden[potIndex] = wgEmptyPot();

  addBonusXp(userId, xpAward);
  wgRecordHarvest(userId);
  wgBroadcastLeaderboard();
  wgSaveGardens();

  emitToUser(userId, "weedHarvested", { potIndex, pot: wgSerializePot(garden[potIndex]), chipsAwarded: xpAward / BJ_XP_PER_CHIP, strainName });
  console.log(`🌳 ${onlineUsers.get(userId)?.username || userId} harvested ${strainName} from pot ${potIndex} (+${xpAward} XP)`);
});
 
socket.on("weedLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("weedLeaderboardState", wgBuildLeaderboardPayload());
});

socket.on("slotsGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("slotsState", {
    balance: getChipBalance(socket.userId),
    maxBet: SLOTS_MAX_BET_CHIPS,
    symbols: SLOTS_SYMBOLS.map((s) => s.id),
    payouts: SLOTS_PAYOUTS,
    freeSpins: slotsFreeSpinsState(socket.userId)
  });
});
 
socket.on("slotsSpin", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const freeSession = slotsFreeSpinSessions.get(userId);
  const isFreeSpin = !!freeSession && freeSession.remaining > 0;

  const useBonus = isFreeSpin ? freeSession.account === "bonus" : data?.account === "bonus";
  const amount = isFreeSpin ? SLOTS_FREE_SPIN_BET : Math.floor(Number(data?.amount));
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (!isFreeSpin) {
    if (!Number.isFinite(amount) || amount <= 0) {
      socket.emit("slotsError", { msg: "Invalid bet." });
      return;
    }
    if (amount > balance) {
      socket.emit("slotsError", { msg: "Insufficient XP for that bet." });
      return;
    }
    if (amount > SLOTS_MAX_BET_CHIPS) {
      socket.emit("slotsError", { msg: `Max bet is ${SLOTS_MAX_BET_CHIPS} chips.` });
      return;
    }
    if (useBonus) placeBonusBet(userId, amount);
    else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
  } else {
    freeSession.remaining--;
    if (freeSession.remaining <= 0) slotsFreeSpinSessions.delete(userId);
  }

  const reels = slotsSpinReels();
  const { multiplier, payoutChips } = slotsEvaluate(reels, amount);

  socket.emit("slotsResult", {
    reels,
    multiplier,
    betChips: amount,
    payoutChips,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId),
    freeSpin: isFreeSpin,
    freeSpinsRemaining: isFreeSpin ? (freeSession ? freeSession.remaining : 0) : 0
  });

  if (payoutChips > 0) {
    setTimeout(() => {
      if (useBonus) {
        creditBonusWin(userId, payoutChips);
      } else {
        adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
        io.emit("userData", {
          id: userId,
          xp: allUsers.get(userId)?.xp || 0,
          level: allUsers.get(userId)?.level || 1,
        });
      }
      socket.emit("slotsPayoutCredited", {
        payoutChips,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId),
      });
    }, SLOTS_ANIMATION_MS);
  } else {
    setTimeout(() => {
      socket.emit("slotsPayoutCredited", {
        payoutChips: 0,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId),
      });
    }, SLOTS_ANIMATION_MS);
  }

  console.log(
    `🎰 Slots: ${onlineUsers.get(userId)?.username || userId} ${isFreeSpin ? "(FREE SPIN)" : `bet ${amount}`} → [${reels.join(", ")}] (x${multiplier}) → ${payoutChips}`
  );
});


socket.on("airstrikeGetState", () => {
  if (socket.isBot) return;
  socket.emit("airstrikeState", asBuildStateFor(socket.userId));
});
 
socket.on("airstrikeLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("airstrikeLeaderboardState", asBuildLeaderboardPayload());
});
 
socket.on("airstrikeBet", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
 
  if (airstrikeRound.state !== "waiting") {
    socket.emit("airstrikeError", { msg: "Betting is closed for this round." });
    return;
  }
  if (airstrikeRound.bets.has(userId)) {
    socket.emit("airstrikeError", { msg: "You already placed a bet this round." });
    return;
  }
 
  const amount = Math.floor(Number(data?.amount));
  const useBonus = data?.account === "bonus";
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
 
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("airstrikeError", { msg: "Invalid bet." });
    return;
  }
  if (amount > AS_MAX_BET_CHIPS) {
    socket.emit("airstrikeError", { msg: `Max bet is ${AS_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("airstrikeError", { msg: "Insufficient XP for that bet." });
    return;
  }
 
  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
 
  const user = onlineUsers.get(userId) || allUsers.get(userId) || {};
  airstrikeRound.bets.set(userId, {
    amount,
    useBonus,
    cashedOutAt: null,
    username: user.username || "Anonymous",
    avatar: user.avatar || "/avatars/default1.png"
  });
 
  asBroadcastState();
  console.log(`✈️ Airstrike bet: ${user.username} bet ${amount} chips (round #${airstrikeRound.roundId + 1})`);
});
 
socket.on("airstrikeCashout", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
 
  if (airstrikeRound.state !== "flying") return;
  const bet = airstrikeRound.bets.get(userId);
  if (!bet || bet.cashedOutAt) return;
 
  const multiplier = asCurrentMultiplier();
  bet.cashedOutAt = multiplier;
  const payoutChips = Math.floor(bet.amount * multiplier);
 
  if (bet.useBonus) creditBonusWin(userId, payoutChips);
  else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
 
  socket.emit("airstrikeCashoutResult", {
    multiplier,
    payoutChips,
    account: bet.useBonus ? "bonus" : "normal",
    balance: bet.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
 
  asBroadcastState();
  console.log(`💰 Airstrike cashout: ${bet.username} at ${multiplier.toFixed(2)}x -> ${payoutChips} chips`);
});

socket.on("aviaGetLeaderboard", () => {
  if (socket.isBot) return;
  socket.emit("aviaLeaderboard", aviaBuildLeaderboardPayload());
});


socket.on("aviaGetState", () => {
  if (!socket.userId || socket.isBot) return;
  const session = aviaSessions.get(socket.userId);
  if (!session || !session.active) {
    socket.emit("aviaState", { active: false, balance: getChipBalance(socket.userId) });
    return;
  }
  socket.emit("aviaState", {
    active: true,
    betChips: session.betChips,
    speedKey: session.speedKey,
    unitsPerSec: AVIA_SPEEDS[session.speedKey].unitsPerSec,
    trackLength: AVIA_TRACK_LENGTH,
    stars: session.stars,
    startedAt: session.startedAt,
    account: session.useBonus ? "bonus" : "normal"
  });
});
 
socket.on("aviaStart", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
 
  const existing = aviaSessions.get(userId);
  if (existing && existing.active) {
    socket.emit("aviaError", { msg: "A flight is already in progress." });
    return;
  }
 
  const amount = Math.floor(Number(data?.amount));
  const speedKey = typeof data?.speed === "string" ? data.speed : "";
  const useBonus = data?.account === "bonus";
  const speed = AVIA_SPEEDS[speedKey];
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
 
  if (!speed) {
    socket.emit("aviaError", { msg: "Invalid speed." });
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("aviaError", { msg: "Invalid bet." });
    return;
  }
  if (amount > AVIA_MAX_BET_CHIPS) {
    socket.emit("aviaError", { msg: `Max bet is ${AVIA_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("aviaError", { msg: "Insufficient XP for that bet." });
    return;
  }
 
  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
 
  const stars = aviaGenerateStars(AVIA_TRACK_LENGTH);
  const crashDistance = aviaGenerateCrashDistance(speed.lambda);
  const endDistance = Math.min(crashDistance, AVIA_TRACK_LENGTH);
  const endMs = (endDistance / speed.unitsPerSec) * 1000;
  
 
  const session = {
    active: true,
    betChips: amount,
    useBonus,
    speedKey,
    startedAt: Date.now(),
    crashDistance,
    stars,
    timer: null
  };
  session.timer = setTimeout(() => aviaResolveEnd(userId), endMs);
  aviaSessions.set(userId, session);
 
  socket.emit("aviaStarted", {
    betChips: amount,
    speedKey,
    unitsPerSec: speed.unitsPerSec,
    trackLength: AVIA_TRACK_LENGTH,
    stars,
    startedAt: session.startedAt,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
 
  console.log(`🛫 Avia start: ${onlineUsers.get(userId)?.username || userId} bet ${amount} on ${speed.label}`);
});
 
socket.on("aviaCashout", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = aviaSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("aviaError", { msg: "No active flight." });
    return;
  }
 
  const speed = AVIA_SPEEDS[session.speedKey];
  const elapsedSec = (Date.now() - session.startedAt) / 1000;
  const distanceNow = elapsedSec * speed.unitsPerSec;
  if (distanceNow >= session.crashDistance) {
    socket.emit("aviaError", { msg: "Too late - the plane already went down." });
    return;
  }
 
  const cappedDistance = Math.min(distanceNow, AVIA_TRACK_LENGTH);
  const multiplier = aviaMultiplierAt(session.stars, cappedDistance);
  const payoutChips = Math.floor(session.betChips * multiplier);
 
  aviaClearTimer(session);
  session.active = false;
  aviaSessions.delete(userId);
 
  if (session.useBonus) creditBonusWin(userId, payoutChips);
  else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
 
 socket.emit("aviaCashoutResult", {
    distance: cappedDistance,
    multiplier,
    payoutChips,
    account: session.useBonus ? "bonus" : "normal",
    balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  if (aviaRecordResult(userId, multiplier, payoutChips)) aviaBroadcastLeaderboard();


 
  console.log(`💰 Avia cashout: ${onlineUsers.get(userId)?.username || userId} bailed at ${multiplier.toFixed(2)}x -> ${payoutChips}`);
});



socket.on("dragonTowerGetState", () => {
  if (!socket.userId || socket.isBot) return;
  dtEmitState(socket.userId, socket);
});

socket.on("dragonTowerLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("dragonTowerLeaderboard", dtBuildLeaderboardPayload());
});



socket.on("dragonTowerStart", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const existing = dragonTowerSessions.get(userId);
  if (existing && existing.active) {
    socket.emit("dragonTowerError", { msg: "A climb is already in progress." });
    return;
  }

  const amount = Math.floor(Number(data?.amount));
  const difficulty = typeof data?.difficulty === "string" ? data.difficulty : "";
  const useBonus = data?.account === "bonus";
  const cfg = DT_DIFFICULTIES[difficulty];
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (!cfg) {
    socket.emit("dragonTowerError", { msg: "Invalid difficulty." });
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("dragonTowerError", { msg: "Invalid bet." });
    return;
  }
  if (amount > DT_MAX_BET_CHIPS) {
    socket.emit("dragonTowerError", { msg: `Max bet is ${DT_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("dragonTowerError", { msg: "Insufficient XP for that bet." });
    return;
  }

  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
  const rowMines = [];
  for (let i = 0; i < DT_ROWS; i++) rowMines.push(dtGenerateRowMines(cfg));

  const session = {
    active: true,
    betChips: amount,
    useBonus,
    difficulty,
    currentLevel: 0,       
    rowMines,
    revealedRows: []
  };
  dragonTowerSessions.set(userId, session);

  socket.emit("dragonTowerStarted", {
    difficulty,
    tiles: cfg.tiles,
    rows: DT_ROWS,
    betChips: amount,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  console.log(`🐉 Dragon Tower start: ${onlineUsers.get(userId)?.username || userId} bet ${amount} on ${difficulty}`);
});

socket.on("dragonTowerPick", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = dragonTowerSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("dragonTowerError", { msg: "No active climb." });
    return;
  }

  const cfg = DT_DIFFICULTIES[session.difficulty];
  const tileIndex = Math.floor(Number(data?.tileIndex));
  if (!Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= cfg.tiles) {
    socket.emit("dragonTowerError", { msg: "Invalid tile." });
    return;
  }
  if (session.currentLevel >= DT_ROWS) {
    socket.emit("dragonTowerError", { msg: "Tower already complete." });
    return;
  }

  const rowIdx = session.currentLevel;
  const mines = session.rowMines[rowIdx];
  const hitMine = mines.has(tileIndex);

  if (hitMine) {
    session.active = false;
    const fullRow = mines;
    socket.emit("dragonTowerDied", {
      level: rowIdx,
      pickedIndex: tileIndex,
      mineIndices: Array.from(fullRow),
      betChips: session.betChips,
      account: session.useBonus ? "bonus" : "normal",
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });
    dragonTowerSessions.delete(userId);
    console.log(`💀 Dragon Tower loss: ${onlineUsers.get(userId)?.username || userId} died on level ${rowIdx + 1}`);
    return;
  }

  session.currentLevel++;
  session.revealedRows.push({ level: rowIdx, pickedIndex: tileIndex });
  const multiplier = dtMultiplierForLevel(cfg, session.currentLevel);

  const towerComplete = session.currentLevel >= DT_ROWS;

  if (towerComplete) {
    const payoutChips = Math.floor(session.betChips * multiplier);
    session.active = false;

    if (session.useBonus) creditBonusWin(userId, payoutChips);
    else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);

    if (dtRecordResult(userId, multiplier, payoutChips)) dtBroadcastLeaderboard();

    socket.emit("dragonTowerTileResult", {
      level: rowIdx,
      pickedIndex: tileIndex,
      hitMine: false,
      multiplier,
      towerComplete: true
    });
    socket.emit("dragonTowerFullClear", {
      multiplier,
      payoutChips,
      account: session.useBonus ? "bonus" : "normal",
      balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
    });

    dragonTowerSessions.delete(userId);
    console.log(`🏆 Dragon Tower full clear: ${onlineUsers.get(userId)?.username || userId} -> ${multiplier.toFixed(2)}x -> ${payoutChips}`);
    return;
  }

  socket.emit("dragonTowerTileResult", {
    level: rowIdx,
    pickedIndex: tileIndex,
    hitMine: false,
    multiplier,
    towerComplete: false
  });
});

socket.on("weedGameBan", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const targetUsername = stripAtPrefix(data?.target || "").toLowerCase();
  if (!targetUsername) return;

  let targetId = null;
  let targetUser = null;
  onlineUsers.forEach((u, id) => {
    if (u.username.toLowerCase() === targetUsername) { targetId = id; targetUser = u; }
  });

  if (!targetId) {
    let dbTargetId = null;
    allUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) dbTargetId = id; });
    if (!dbTargetId) {
      socket.emit("error", { msg: `❌ User "${data?.target}" not found.` });
      return;
    }
    const dbUser = allUsers.get(dbTargetId);
    dbUser.weedGameBanned = true;
    allUsers.set(dbTargetId, dbUser);
    saveUsers();
    socket.emit("systemMessage", { msg: `✅ ${dbUser.username} restricted from Weed Grow (offline).`, type: "success" });
    console.log(`🚫 Weed Grow ban (offline user): ${dbUser.username} by ${onlineUsers.get(socket.userId)?.username}`);
    return;
  }

  const dbUser = allUsers.get(targetId);
  if (dbUser) {
    dbUser.weedGameBanned = true;
    allUsers.set(targetId, dbUser);
    saveUsers();
  }

  emitToUser(targetId, "weedError", { msg: "You've been restricted from Weed Grow by an admin." });
  socket.emit("systemMessage", { msg: `✅ ${targetUser.username} restricted from Weed Grow.`, type: "success" });
  console.log(`🚫 Weed Grow ban: ${targetUser.username} by ${onlineUsers.get(socket.userId)?.username}`);
});

socket.on("weedGameUnban", (data) => {
  if (!socket.isAdmin) { socket.emit("error", { msg: "❌ Admin only." }); return; }
  const targetUsername = stripAtPrefix(data?.target || "").toLowerCase();
  if (!targetUsername) return;

  let targetId = null;
  allUsers.forEach((u, id) => { if (u.username.toLowerCase() === targetUsername) targetId = id; });

  if (!targetId) {
    socket.emit("error", { msg: `❌ User "${data?.target}" not found.` });
    return;
  }

  const dbUser = allUsers.get(targetId);
  dbUser.weedGameBanned = false;
  allUsers.set(targetId, dbUser);
  saveUsers();

  emitToUser(targetId, "systemMessage", { msg: "Your Weed Grow access has been restored.", type: "success" });
  socket.emit("systemMessage", { msg: `✅ ${dbUser.username} restored to Weed Grow.`, type: "success" });
  console.log(`✅ Weed Grow unban: ${dbUser.username} by ${onlineUsers.get(socket.userId)?.username}`);
});

socket.on("dragonTowerCashout", () => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const session = dragonTowerSessions.get(userId);
  if (!session || !session.active) {
    socket.emit("dragonTowerError", { msg: "No active climb." });
    return;
  }
  if (session.currentLevel === 0) {
    socket.emit("dragonTowerError", { msg: "Clear at least one level before cashing out." });
    return;
  }

  const cfg = DT_DIFFICULTIES[session.difficulty];
  const multiplier = dtMultiplierForLevel(cfg, session.currentLevel);
  const payoutChips = Math.floor(session.betChips * multiplier);
  session.active = false;

  if (session.useBonus) creditBonusWin(userId, payoutChips);
  else adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);

  if (dtRecordResult(userId, multiplier, payoutChips)) dtBroadcastLeaderboard();

  socket.emit("dragonTowerCashoutResult", {
    multiplier,
    payoutChips,
    level: session.currentLevel,
    account: session.useBonus ? "bonus" : "normal",
    balance: session.useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  dragonTowerSessions.delete(userId);
  console.log(`💰 Dragon Tower cashout: ${onlineUsers.get(userId)?.username || userId} at level ${session.currentLevel} (${multiplier.toFixed(2)}x) -> ${payoutChips}`);
});

socket.on("dartsGetState", () => {
  if (!socket.userId || socket.isBot) return;
  socket.emit("dartsState", {
    balance: getChipBalance(socket.userId),
    bonusBalance: getBonusBalance(socket.userId),
    maxBet: DARTS_MAX_BET_CHIPS,
    rings: DARTS_RINGS.map(r => ({ id: r.id, label: r.label, multiplier: r.multiplier }))
  });
});

socket.on("dartsLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("dartsLeaderboardState", dartsBuildLeaderboardPayload());
});

socket.on("dartsThrow", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const nowTs = Date.now();
  if (nowTs - (dartsLastThrow.get(userId) || 0) < 1000) return;
  dartsLastThrow.set(userId, nowTs);
  const useBonus = data?.account === "bonus";
  const amount = Math.floor(Number(data?.amount));

  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("dartsError", { msg: "Invalid bet." });
    return;
  }
  if (amount > DARTS_MAX_BET_CHIPS) {
    socket.emit("dartsError", { msg: `Max bet is ${DARTS_MAX_BET_CHIPS} chips.` });
    return;
  }

  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);
  if (amount > balance) {
    socket.emit("dartsError", { msg: "Insufficient balance." });
    return;
  }

  
  if (useBonus) {
    if (!placeBonusBet(userId, amount)) {
      socket.emit("dartsError", { msg: "Insufficient bonus balance." });
      return;
    }
  } else {
    adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);
  }

  const ringIndex = dartsPickRing();
  const { multiplier, payoutChips, ring } = dartsEvaluate(ringIndex, amount);
  const angleDeg = crypto.randomInt(0, 3600) / 10;

  socket.emit("dartsResult", {
    ringIndex,
    ringId: ring.id,
    ringLabel: ring.label,
    angleDeg,
    multiplier,
    betChips: amount,
    payoutChips,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  if (payoutChips > 0) {
    setTimeout(() => {
      if (useBonus) {
        creditBonusWin(userId, payoutChips);
      } else {
        adjustUserXp(userId, payoutChips * BJ_XP_PER_CHIP);
        io.emit("userData", {
          id: userId,
          xp: allUsers.get(userId)?.xp || 0,
          level: allUsers.get(userId)?.level || 1
        });
      }
      if (dartsRecordWin(userId, payoutChips)) dartsBroadcastLeaderboard();
      socket.emit("dartsPayoutCredited", {
        payoutChips,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
      });
    }, DARTS_ANIMATION_MS);
  } else {
    setTimeout(() => {
      socket.emit("dartsPayoutCredited", {
        payoutChips: 0,
        account: useBonus ? "bonus" : "normal",
        balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
      });
    }, DARTS_ANIMATION_MS);
  }

  console.log(`🎯 Darts: ${onlineUsers.get(userId)?.username || userId} bet ${amount} -> ${ring.label} (x${multiplier}) -> ${payoutChips}`);
});

socket.on("slotsBuyFreeSpins", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;

  const existing = slotsFreeSpinSessions.get(userId);
  if (existing && existing.remaining > 0) {
    socket.emit("slotsError", { msg: "You already have free spins remaining." });
    return;
  }

  const useBonus = data?.account === "bonus";
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (SLOTS_FREE_SPINS_COST > balance) {
    socket.emit("slotsError", { msg: "Insufficient XP to buy free spins." });
    return;
  }

  if (useBonus) placeBonusBet(userId, SLOTS_FREE_SPINS_COST);
  else adjustUserXp(userId, -SLOTS_FREE_SPINS_COST * BJ_XP_PER_CHIP);

  slotsFreeSpinSessions.set(userId, { remaining: SLOTS_FREE_SPINS_COUNT, account: useBonus ? "bonus" : "normal" });

  socket.emit("slotsFreeSpinsBought", {
    remaining: SLOTS_FREE_SPINS_COUNT,
    account: useBonus ? "bonus" : "normal",
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });

  console.log(`🎰 Free spins bought: ${onlineUsers.get(userId)?.username || userId} paid ${SLOTS_FREE_SPINS_COST} for ${SLOTS_FREE_SPINS_COUNT} spins`);
});

socket.on("weedButtonClick", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;
  const potIndex = Number(data?.potIndex);
  const action = ["plant", "water", "harvest"].includes(data?.action) ? data.action : "unknown";
  const serverTs = Date.now();

  console.log(`🖱️ [weedgrow] ${onlineUsers.get(userId)?.username || userId} ${socket.handshake.headers['user-agent'] || 'Unknown'} clicked ${action} (pot ${potIndex}) @ ${serverTs}`);

  if (!wgClickHistory.has(userId)) wgClickHistory.set(userId, []);
  const history = wgClickHistory.get(userId);
  history.push({ action, potIndex, ts: serverTs });
  if (history.length > WG_CLICK_HISTORY_MAX) history.shift();

  if (history.length >= 8) {
    const intervals = [];
    for (let i = 1; i < history.length; i++) {
      intervals.push(history[i].ts - history[i - 1].ts);
    }
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length;
    const stddev = Math.sqrt(variance);

    if (mean < WG_AUTOCLICK_INTERVAL_THRESHOLD_MS && stddev < WG_AUTOCLICK_VARIANCE_THRESHOLD) {
      console.warn(`🚨 [weedgrow] Possible autoclicker: ${onlineUsers.get(userId)?.username || userId} - mean interval ${mean.toFixed(1)}ms, stddev ${stddev.toFixed(1)}ms`);
  
    }
  }
});


socket.on("rouletteGetState", () => {
  if (socket.isBot) return;
  socket.emit("rouletteState", rouletteBuildStateFor(socket.userId || null));
});

socket.on("rouletteLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("rouletteLeaderboardState", rouletteBuildLeaderboardPayload());
});

socket.on("roulettePlaceBet", (data) => {
  if (!socket.userId || socket.isBot) return;
  const userId = socket.userId;


  if (rouletteRound.state !== "betting") {
    socket.emit("rouletteError", { msg: "Betting is closed for this round." });
    return;
  }

  const type = String(data?.type || "");
  const validTypes = Object.keys(ROULETTE_PAYOUTS);
  if (!validTypes.includes(type)) {
    socket.emit("rouletteError", { msg: "Invalid bet type." });
    return;
  }

  let number = null;
  if (type === "straight") {
    number = Math.floor(Number(data?.number));
    if (!Number.isInteger(number) || number < 0 || number > 36) {
      socket.emit("rouletteError", { msg: "Invalid number." });
      return;
    }
  }

  const amount = Math.floor(Number(data?.amount));
  const useBonus = data?.account === "bonus";
  const balance = useBonus ? getBonusBalance(userId) : getChipBalance(userId);

  if (!Number.isFinite(amount) || amount <= 0) {
    socket.emit("rouletteError", { msg: "Invalid bet amount." });
    return;
  }
  if (amount > ROULETTE_MAX_BET_CHIPS) {
    socket.emit("rouletteError", { msg: `Max bet is ${ROULETTE_MAX_BET_CHIPS} chips.` });
    return;
  }
  if (amount > balance) {
    socket.emit("rouletteError", { msg: "Insufficient balance for that bet." });
    return;
  }

  const existing = rouletteRound.bets.get(userId) || [];
  if (existing.length > 0 && existing[0].useBonus !== useBonus) {
    socket.emit("rouletteError", { msg: "You can't mix normal and bonus chips in the same round." });
    return;
  }

  if (useBonus) placeBonusBet(userId, amount);
  else adjustUserXp(userId, -amount * BJ_XP_PER_CHIP);

  existing.push({ type, number, amount, useBonus });
  rouletteRound.bets.set(userId, existing);

  socket.emit("rouletteBetPlaced", {
    type, number, amount,
    balance: useBonus ? getBonusBalance(userId) : getChipBalance(userId)
  });
  rouletteBroadcastState();

  const user = onlineUsers.get(userId) || {};
  console.log(`🎡 Roulette bet: ${user.username || userId} bet ${amount} on ${type}${number !== null ? " #" + number : ""}`);
});

socket.on("diceLeaderboardGet", () => {
  if (socket.isBot) return;
  socket.emit("diceLeaderboardState", diceBuildLeaderboardPayload());
});
});


function getClientIp(socket) {
  const ra = socket.handshake.address || 'unknown';
  const fromLocalProxy = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
  return (fromLocalProxy && socket.handshake.headers['x-real-ip']) || ra;
}
setInterval(() => {
  const now = Date.now();
  let changed = false;

  onlineUsers.forEach((user, userId) => {
    const inactiveTime = now - (user.lastActive || 0);
    if (inactiveTime > 180000) {         
      if (user.status !== "idle") {
        user.status = "idle";
        changed = true;
      }
    } else {
      if (user.status !== "online") {
        user.status = "online";
        changed = true;
      }
    }
  });

  if (changed) broadcastOnlineUsers();
}, 5000);

setInterval(() => {
  const now = Date.now();
  let cleaned = 0;

  accountCreationAttempts.forEach((attempts, ip) => {
    if (now > attempts.resetTime) {
      accountCreationAttempts.delete(ip);
      cleaned++;
    }
  });

  if (cleaned > 0) {
    console.log(`🧹 Cleaned ${cleaned} stale account creation attempts`);
  }
}, 30 * 60 * 1000);


function migratePrestigeBadges() {
  const prestigeBadges = emoteConfig.prestigeBadges || [];
  let changed = false;

  allUsers.forEach((user, id) => {
    if (!user.level || user.level < 10) return;
    if (!user.unlockedPrestigeBadges) user.unlockedPrestigeBadges = [];

    prestigeBadges.forEach(p => {
      if (user.level >= p.level && !user.unlockedPrestigeBadges.includes(p.badge)) {
        user.unlockedPrestigeBadges.push(p.badge);
        console.log(`✅ Migrated prestige badge "${p.label}" for ${user.username} (Level ${user.level})`);
        changed = true;
      }
    });

    allUsers.set(id, user);
  });

  if (changed) saveUsers();
  console.log("✅ Prestige badge migration complete");
}


const emoteUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, "public/avatars/"),
    filename: (req, file, cb) => {
      const ext = SAFE_IMG_EXT[file.mimetype];
      if (!ext) return cb(new Error("Invalid file type"));
      const rawName = (req.body?.name || "").toString();
      const cleanName = rawName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 40);

      const baseName = cleanName || `emote_${crypto.randomUUID()}`;
      let finalName = `${baseName}${ext}`;
      let counter = 1;
      while (fs.existsSync(path.join(__dirname, "public/avatars", finalName))) {
        finalName = `${baseName}_${counter}${ext}`;
        counter++;
      }

      cb(null, finalName);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Invalid file type"), false);
    cb(null, true);
  }
});

const SOUNDBOARD_DIR = path.join(__dirname, "public", "soundboard");
fs.mkdirSync(SOUNDBOARD_DIR, { recursive: true });

const SOUND_EXT = { "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/wav": ".wav", "audio/ogg": ".ogg", "audio/webm": ".webm" };

function listSoundboard() {
  try { return fs.readdirSync(SOUNDBOARD_DIR).filter(f => /\.(mp3|wav|ogg|webm)$/i.test(f)).sort(); }
  catch { return []; }
}

const soundUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, SOUNDBOARD_DIR),
    filename: (req, file, cb) => {
      const ext = SOUND_EXT[file.mimetype];
      if (!ext) return cb(new Error("Invalid file type"));
      const base = String(req.body?.name || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32)
                   || `sound_${crypto.randomUUID().slice(0, 8)}`;
      let name = base + ext, n = 1;
      while (fs.existsSync(path.join(SOUNDBOARD_DIR, name))) name = `${base}_${n++}${ext}`;
      cb(null, name);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, !!SOUND_EXT[file.mimetype])
});

app.post("/upload-sound", requireUser, (req, res) => {
  const u = allUsers.get(req.userId);
  if (!u || !(u.isAdmin || u.isDeveloper)) return res.status(403).json({ error: "Admins only." });
  soundUpload.single("sound")(req, res, (err) => {
    if (err || !req.file) return res.status(400).json({ error: err?.message || "Invalid file" });
    io.emit("soundboardList", listSoundboard());
    res.json({ success: true, filename: req.file.filename });
  });
});

app.post("/upload-emote", requireUser, emoteUpload.single("emote"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  const filename = req.file.filename;
  if (!emoteConfig.pepeList) emoteConfig.pepeList = [];
  emoteConfig.pepeList.push(filename);
  try {
    writeJsonSync(EMOTE_CONFIG_PATH, emoteConfig);
    console.log(`✅ Emote added: ${filename} by ${allUsers.get(req.userId)?.username || req.userId}`);
  } catch (err) {
    console.error("❌ Failed to save emote config:", err);
    return res.status(500).json({ error: "Failed to save config" });
  }

  io.emit("emoteListUpdated", { pepeList: emoteConfig.pepeList });

  res.json({ url: `/avatars/${filename}`, filename });
});

app.delete("/delete-emote/:filename", requireUser, (req, res) => {
  const requester = allUsers.get(req.userId);
  if (!requester || !(requester.isAdmin || requester.isDeveloper)) {
    return res.status(403).json({ error: "Admins only." });
  }

  const filename = req.params.filename;
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return res.status(400).json({ error: "Invalid filename" });
  }

  emoteConfig.pepeList = (emoteConfig.pepeList || []).filter(f => f !== filename);

  try {
    writeJsonSync(EMOTE_CONFIG_PATH, emoteConfig);
  } catch (err) {
    return res.status(500).json({ error: "Failed to save config" });
  }

  const filePath = path.join(__dirname, "public/avatars", filename);
  fs.unlink(filePath, (err) => {
    if (err) console.warn("⚠️ Could not delete file:", err.message);
  });

  io.emit("emoteListUpdated", { pepeList: emoteConfig.pepeList });
  res.json({ success: true });
});




let whispers = [];
let groupWhispersAll = groupWhispers;
const hiddenWhisperConvos = new Map();
let forumPostsByChannel = new Map();
let forumPostMessages = new Map();

const FORUM_DATA_FILE = path.join(__dirname, "./data/forumData.json");

function loadForumData() {
  try {
    if (fs.existsSync(FORUM_DATA_FILE)) {
      const data = readJsonSafe(FORUM_DATA_FILE, {});
      forumPostsByChannel = Array.isArray(data.forumPostsByChannel)
        ? new Map(data.forumPostsByChannel)
        : new Map();
      forumPostMessages = Array.isArray(data.forumPostMessages)
        ? new Map(data.forumPostMessages)
        : new Map();
      console.log(`✅ Loaded forum data (${forumPostsByChannel.size} channels)`);
    } else {
      forumPostsByChannel = new Map();
      forumPostMessages = new Map();
    }
  } catch (err) {
    console.error("❌ Failed to load forumData.json:", err);
    forumPostsByChannel = new Map();
    forumPostMessages = new Map();
  }
}

const forumSaver = createSaver(FORUM_DATA_FILE, () => {
  if (!(forumPostsByChannel instanceof Map)) forumPostsByChannel = new Map();
  if (!(forumPostMessages instanceof Map)) forumPostMessages = new Map();
  return {
    forumPostsByChannel: Array.from(forumPostsByChannel.entries()),
    forumPostMessages: Array.from(forumPostMessages.entries())
  };
}, 1000);

function saveForumData() {
  forumSaver.save();
}


loadForumData();

function getHiddenMap(userId) {
  if (!hiddenWhisperConvos.has(userId)) hiddenWhisperConvos.set(userId, new Map());
  return hiddenWhisperConvos.get(userId);
}

let whispersSaveTimer = null;
function saveWhispers() {
  clearTimeout(whispersSaveTimer);
  whispersSaveTimer = setTimeout(() => {
    persistAllMessages();
  }, 2000);
}

const messagesSaver = createSaver("./data/messages.json", () => {
  const hiddenObj = {};
  hiddenWhisperConvos.forEach((map, userId) => {
    hiddenObj[userId] = Object.fromEntries(map);
  });
  return {
    channelMessages: Array.from(messagesByChannel.values()).flat(),
    whispers: whispers,
    groupWhispers: groupWhispers,
    whisperGroups: whisperGroups,
    hiddenWhispers: hiddenObj
  };
}, 2000);

function persistAllMessages() {
  messagesSaver.save();
}

if (fs.existsSync("./data/messages.json") || fs.existsSync("./data/messages.json.bak")) {
  try {
    const raw = readJsonSafe("./data/messages.json", {});
    if (Array.isArray(raw)) {
      messages = raw.filter(m => m && m.id);
      messages.forEach(msg => {
        const ch = msg.channel || "general";
        if (!messagesByChannel.has(ch)) messagesByChannel.set(ch, []);
        messagesByChannel.get(ch).push(msg);
      });
    } else {
      messages = Array.isArray(raw.channelMessages) ? raw.channelMessages.filter(m => m && m.id) : [];
      messages.forEach(msg => {
        const ch = msg.channel || "general";
        if (!messagesByChannel.has(ch)) messagesByChannel.set(ch, []);
        messagesByChannel.get(ch).push(msg);
      });
      whispers = Array.isArray(raw.whispers) ? raw.whispers.filter(m => m && m.id && m.from && m.to) : [];
      groupWhispers = Array.isArray(raw.groupWhispers) ? raw.groupWhispers.filter(m => m && m.id && m.groupId && m.from) : [];
      whisperGroups = Array.isArray(raw.whisperGroups) ? raw.whisperGroups.filter(g => g && g.id && Array.isArray(g.memberIds)) : whisperGroups;
      if (raw.hiddenWhispers && typeof raw.hiddenWhispers === "object") {
        Object.entries(raw.hiddenWhispers).forEach(([userId, map]) => {
          hiddenWhisperConvos.set(userId, new Map(Object.entries(map)));
        });
      }
    }
    console.log(`✅ Loaded ${messages.length} channel messages, ${whispers.length} whispers, ${groupWhispers.length} group whispers from messages.json`);
  } catch (e) {
    console.error("Failed to load ./data/messages.json for whispers", e);
  }
}


function buildWhisperHistoryFor(userId) {
  const byOther = new Map();
  const hidden = getHiddenMap(userId);

  whispers.forEach(w => {
    if (w.from !== userId && w.to !== userId) return;
    const otherId = w.from === userId ? w.to : w.from;
    if (!byOther.has(otherId)) byOther.set(otherId, []);
    byOther.get(otherId).push(w);
  });

  const conversations = [];
  byOther.forEach((msgs, otherId) => {
    const hiddenAt = hidden.get(otherId);
    if (hiddenAt !== undefined) {
      const lastMsgTime = msgs.reduce((max, m) => Math.max(max, m.time), 0);
      if (lastMsgTime <= hiddenAt) return;
      hidden.delete(otherId); 
    }

    const otherDb = allUsers.get(otherId);
    const otherOnline = onlineUsers.get(otherId);
    conversations.push({
      type: "dm",
      userId: otherId,
      username: otherOnline?.username || otherDb?.username || "Unknown",
      avatar: otherOnline?.avatar || otherDb?.avatar || "/avatars/default1.png",
      usernameColor: otherOnline?.usernameColor || otherDb?.usernameColor || "username-cyan",
      messages: msgs.sort((a, b) => a.time - b.time)
    });
  });

  whisperGroups.forEach(group => {
    if (!group.memberIds.includes(userId)) return;
    const msgs = groupWhispers.filter(m => m.groupId === group.id).sort((a, b) => a.time - b.time);
    conversations.push({
      type: "group",
      groupId: group.id,
      name: group.name,
      members: getGroupMembersPayload(group),
      messages: msgs
    });
  });

  return conversations;
}


function isEmoteUrlServer(url) {
  return typeof url === "string" && /\/avatars\/[^/]+\.(png|jpe?g|gif|webp)$/i.test(url);
}


function safeLibraryPath(subPath = "") {
  const cleaned = String(subPath || "").replace(/\\/g, "/").replace(/\.\.+/g, "");
  const resolved = path.resolve(path.join(LIBRARY_ROOT, cleaned));
  const rootResolved = path.resolve(LIBRARY_ROOT);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return rootResolved;
  }
  return resolved;
}

app.get("/api/library/browse", requireAuth, (req, res) => {
  const reqPath = req.query.path || "";
  const dirPath = safeLibraryPath(reqPath);

  fs.readdir(dirPath, { withFileTypes: true }, (err, entries) => {
    if (err) return res.status(404).json({ error: "Folder not found" });

    const folders = [];
    const files = [];

    entries.forEach(entry => {
      if (entry.name.startsWith(".")) return;
      if (entry.isDirectory()) {
        folders.push(entry.name);
      } else if (LIBRARY_EXTS.includes(path.extname(entry.name).toLowerCase())) {
        const relDir = reqPath ? reqPath.replace(/\\/g, "/").replace(/\/+$/, "") + "/" : "";
        files.push({
          name: entry.name,
          relPath: `${relDir}${entry.name}`,
          url: `/api/library/file?path=${encodeURIComponent(relDir + entry.name)}`,
          ext: path.extname(entry.name).toLowerCase().slice(1)
        });
      }
    });

    folders.sort((a, b) => a.localeCompare(b));
    files.sort((a, b) => a.name.localeCompare(b.name));
    res.json({ path: reqPath, folders, files });
  });
});


app.get("/api/library/file", (req, res) => {
  if (!hasMediaAccess(req)) return res.status(401).json({ error: "Unauthorized" });

  const reqPath = req.query.path || "";
  const absPath = safeLibraryPath(reqPath);
  const ext = path.extname(absPath).toLowerCase();
  if (!LIBRARY_EXTS.includes(ext)) return res.status(400).json({ error: "Unsupported file type" });

  fs.stat(absPath, (err, stat) => {
    if (err) return res.status(404).end();

    const range = req.headers.range;
    if (range) {
      const [startStr, endStr] = range.replace(/bytes=/, "").split("-");
      let start = parseInt(startStr, 10);
      let end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      if (Number.isNaN(start) && !Number.isNaN(end)) { start = Math.max(0, stat.size - end); end = stat.size - 1; }
      end = Math.min(end, stat.size - 1);
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end) {
        return res.status(416).set("Content-Range", `bytes */${stat.size}`).end();
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": "application/octet-stream"
      });
      fs.createReadStream(absPath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        "Content-Length": stat.size,
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes"
      });
      fs.createReadStream(absPath).pipe(res);
    }
  });
});

const VIDEO_ROOT = path.resolve(path.join(__dirname, "public", "videos"));
const VIDEO_EXTS = [".mp4", ".webm", ".m4v", ".mov", ".ogv", ".mkv"];
const VIDEO_THUMB_EXTS = [".jpg", ".jpeg", ".png", ".webp"];
const VIDEO_SEARCH_MAX = 200;

if (!fs.existsSync(VIDEO_ROOT)) fs.mkdirSync(VIDEO_ROOT, { recursive: true });

function safeVideoPath(subPath = "") {
  const cleaned = String(subPath || "").replace(/\\/g, "/");
  const resolved = path.resolve(path.join(VIDEO_ROOT, cleaned));
  if (resolved !== VIDEO_ROOT && !resolved.startsWith(VIDEO_ROOT + path.sep)) return VIDEO_ROOT;
  return resolved;
}

const videoUrl = (rel) => "/videos/" + rel.split("/").map(encodeURIComponent).join("/");

function buildVideoEntry(absDir, relDir, name, siblings) {
  const base = name.replace(/\.[^/.]+$/, "");
  const thumb = siblings.find(f =>
    VIDEO_THUMB_EXTS.includes(path.extname(f).toLowerCase()) && f.replace(/\.[^/.]+$/, "") === base
  );
  const relPath = relDir ? `${relDir}/${name}` : name;
  let size = 0, mtime = 0;
  try {
    const st = fs.statSync(path.join(absDir, name));
    size = st.size; mtime = st.mtimeMs;
  } catch (e) {}
  return {
    name,
    title: base,
    relPath,
    url: videoUrl(relPath),
    thumbUrl: thumb ? videoUrl(relDir ? `${relDir}/${thumb}` : thumb) : null,
    size,
    mtime
  };
}

app.get("/api/videos/browse", requireAuth, (req, res) => {
  const reqPath = String(req.query.path || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const dirPath = safeVideoPath(reqPath);

  fs.readdir(dirPath, { withFileTypes: true }, (err, entries) => {
    if (err) return res.status(404).json({ error: "Folder not found" });

    const folders = [];
    const fileNames = [];
    entries.forEach(e => {
      if (e.name.startsWith(".")) return;
      if (e.isDirectory()) folders.push(e.name);
      else fileNames.push(e.name);
    });

    const videos = fileNames
      .filter(n => VIDEO_EXTS.includes(path.extname(n).toLowerCase()))
      .map(n => buildVideoEntry(dirPath, reqPath, n, fileNames))
      .sort((a, b) => b.mtime - a.mtime);

    folders.sort((a, b) => a.localeCompare(b));
    res.json({ path: reqPath, folders, videos });
  });
});

app.get("/api/videos/search", requireAuth, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  if (!q) return res.json({ query: "", videos: [] });

  const results = [];
  (function walk(absDir, relDir) {
    if (results.length >= VIDEO_SEARCH_MAX) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (e) { return; }
    const fileNames = entries.filter(e => !e.isDirectory() && !e.name.startsWith(".")).map(e => e.name);
    for (const n of fileNames) {
      if (results.length >= VIDEO_SEARCH_MAX) return;
      if (VIDEO_EXTS.includes(path.extname(n).toLowerCase()) && n.toLowerCase().includes(q)) {
        results.push(buildVideoEntry(absDir, relDir, n, fileNames));
      }
    }
    for (const d of entries.filter(e => e.isDirectory() && !e.name.startsWith("."))) {
      walk(path.join(absDir, d.name), relDir ? `${relDir}/${d.name}` : d.name);
    }
  })(VIDEO_ROOT, "");

  res.json({ query: q, videos: results });
});


startBackups({
  dataDir: path.join(__dirname, "data"),
  backupDir: path.join(__dirname, "backups"),
  everyMs: 60 * 60 * 1000,
  keep: 48
});



server.listen(5350, '127.0.0.1', () => {
  console.log("🚀 Node.js server running on http://127.0.0.1:5350");
  console.log("📡 Socket.IO enabled with auto-reconnection");
});