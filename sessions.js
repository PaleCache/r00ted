
const crypto = require("crypto");
const fs = require("fs");

const DAY = 24 * 60 * 60 * 1000;
const sha = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const mint = () => crypto.randomBytes(32).toString("base64url");

module.exports = function createSessions({
  file,                                 
  sessionTtlMs = 0,                    
  gateTtlMs = 0,                         
  maxPerUser = 20,
  maxGateTokens = 5000,
  legacyWindowMs = 0,                  
  legacySession = () => false,           
  legacyGate = () => false,             
  now = () => Date.now(),
} = {}) {
  let db = { sessions: {}, gates: {}, legacyUntil: 0, revokedLegacy: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch {}
  if (legacyWindowMs > 0 && !db.legacyUntil) db.legacyUntil = now() + legacyWindowMs;   
  const legacyOpen = () => !db.legacyUntil || now() < db.legacyUntil;                   
  const alive = (rec) => !rec.exp || rec.exp > now();                                    

  let timer = null;
  function save() {                     
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const tmp = file + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch (e) { console.error("sessions save failed:", e.message); }
    }, 500);
    timer.unref?.();
  }
  function prune() {
    const t = now();
    for (const [h, s] of Object.entries(db.sessions)) if (s.exp && s.exp <= t) delete db.sessions[h];
    for (const [h, g] of Object.entries(db.gates))    if (g.exp && g.exp <= t) delete db.gates[h];
  }
  prune(); save();
  setInterval(() => { prune(); save(); }, 60 * 60 * 1000).unref?.();
  const touch = (rec, ttl) => { if (ttl && rec.exp - now() < ttl / 2) { rec.exp = now() + ttl; save(); } };

  return {
    issueSession(userId, meta = {}) {
      const mine = Object.entries(db.sessions).filter(([, s]) => s.u === userId).sort((a, b) => a[1].c - b[1].c);
      while (mine.length >= maxPerUser) delete db.sessions[mine.shift()[0]];   
      const token = mint();
      db.sessions[sha(token)] = { u: userId, c: now(), exp: sessionTtlMs ? now() + sessionTtlMs : 0, ...meta };
      save();
      return token;
    },
    verifySession(userId, token) {
      if (!userId || !token) return false;
      const rec = db.sessions[sha(token)];
      if (rec && rec.u === userId && alive(rec)) { touch(rec, sessionTtlMs); return true; }
      return legacyOpen() && !db.revokedLegacy[userId] && !!legacySession(userId, token);
    },
    isModernSession(userId, token) { 
      const rec = db.sessions[sha(token)];
      return !!rec && rec.u === userId && alive(rec);
    },
    revokeSession(token) { delete db.sessions[sha(token)]; save(); },
    revokeUser(userId) {                  
      for (const [h, s] of Object.entries(db.sessions)) if (s.u === userId) delete db.sessions[h];
      db.revokedLegacy[userId] = true;  
      save();
    },

   
    issueGateToken(meta = {}) {
      const gates = Object.entries(db.gates);
      if (gates.length >= maxGateTokens) {                   
        gates.sort((a, b) => a[1].c - b[1].c).slice(0, Math.ceil(maxGateTokens / 10)).forEach(([h]) => delete db.gates[h]);
      }
      const token = mint();
      db.gates[sha(token)] = { c: now(), exp: gateTtlMs ? now() + gateTtlMs : 0, ...meta };
      save();
      return token;
    },
    isModernGate(token) {                   
      const rec = db.gates[sha(token)];
      return !!rec && alive(rec);
    },
    verifyGateToken(token) {
      if (!token) return false;
      const rec = db.gates[sha(token)];
      if (rec && alive(rec)) { touch(rec, gateTtlMs); return true; }
      return legacyOpen() && !!legacyGate(token);
    },
    revokeGateToken(token) { delete db.gates[sha(token)]; save(); },
    revokeAllGateTokens() { db.gates = {}; save(); },   

    unrevokeLegacy(userId) { delete db.revokedLegacy[userId]; save(); },
    legacyUntil: () => db.legacyUntil,
    closeLegacyNow() { db.legacyUntil = 1; save(); },
    flush() { clearTimeout(timer); fs.writeFileSync(file, JSON.stringify(db), { mode: 0o600 }); },
  };
};