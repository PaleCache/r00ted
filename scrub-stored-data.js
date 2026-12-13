                                      
const fs = require("fs");
const path = require("path");
const DATA = path.join(__dirname, "data");
const FIX = process.argv.includes("--fix");

const COLOR_OK  = /^(username-[\w-]{1,30}|#[0-9a-f]{6})$/i;
const BADGE_OK  = /^(\/avatars\/)?[\w.-]{1,80}\.(png|jpe?g|gif|webp|svg)$/i;
const IMG_OK    = (v) => typeof v === "string" && v.length < 3_000_000 &&
  (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(v) ||
   /^\/(?!\/)[\w\-./%~+@,()]{0,500}$/.test(v) ||
   (() => { try { return /^https?:$/.test(new URL(v).protocol) && !/["'<>\s\\]/.test(v); } catch { return false; } })());

const findings = [];
const note = (where, id, field, val) =>
  findings.push(`${where} ${id}: ${field} = ${JSON.stringify(String(val).slice(0, 120))}`);

function load(f) { const p = path.join(DATA, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null; }
function save(f, obj) {
  const p = path.join(DATA, f);
  fs.copyFileSync(p, p + ".bak." + Date.now());
  fs.writeFileSync(p, JSON.stringify(obj));
}


const users = load("users.json");
if (users) {
  for (const u of users) {
    if (u.usernameColor != null && !COLOR_OK.test(u.usernameColor)) { note("user", u.id, "usernameColor", u.usernameColor); u.usernameColor = "username-cyan"; }
    for (const f of ["avatar", "banner", "profileHeader"]) {
      if (u[f] && !IMG_OK(u[f])) { note("user", u.id, f, u[f]); u[f] = f === "avatar" ? "/avatars/default1.png" : ""; }
    }
    for (const f of ["badge", "prestigeBadge"]) {
      if (u[f] != null && !BADGE_OK.test(u[f])) { note("user", u.id, f, u[f]); u[f] = null; }
    }
  }
  if (FIX) save("users.json", users);
}


const forum = load("forumData.json");
if (forum) {
  const fixObj = (o, where) => {
    if (o.usernameColor != null && !COLOR_OK.test(o.usernameColor)) { note(where, o.id, "usernameColor", o.usernameColor); o.usernameColor = "username-cyan"; }
    if (o.avatar && !IMG_OK(o.avatar)) { note(where, o.id, "avatar", o.avatar); o.avatar = "/avatars/default1.png"; }
    if (o.badge != null && !BADGE_OK.test(o.badge)) { note(where, o.id, "badge", o.badge); o.badge = null; }
  };
  for (const [, posts] of forum.forumPostsByChannel || []) for (const p of posts) fixObj(p, "forum-post");
  for (const [, msgs] of forum.forumPostMessages || []) for (const m of msgs) fixObj(m, "forum-msg");
  if (FIX) save("forumData.json", forum);
}

console.log(findings.length ? findings.join("\n") : "Nothing suspicious found.");
console.log(`\n${findings.length} bad value(s) ${FIX ? "fixed (backups written next to the originals)" : "found (run with --fix to repair)"}.`);
console.log("Whoever's record shows up above is who tried to exploit the XSS - worth a look in your logs.");