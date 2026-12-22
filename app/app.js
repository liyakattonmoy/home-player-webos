'use strict';
// Home Player interface. Written for the TV's Chromium 53.
const $ = s => document.querySelector(s), v = $('#v'), view = $('#view'), player = $('#player'), menu = $('#menu');
const BASE = window.HP_BASE || 'http://127.0.0.1:8642'; let KEY = window.HP_KEY || '', st = {}, stack = [], film = null, hideT = 0, keep = null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const qs = o => Object.keys(o).map(k => k + '=' + encodeURIComponent(o[k])).join('&');
let ready = Promise.resolve(); const api = (n, q, b) => ready.then(() => fetch(BASE + '/api/' + n + '?' + qs(Object.assign({ k: KEY }, q)), b ? { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(b) } : {})).then(r => r.json()).then(r => { if (!r.ok) throw new Error(r.error || 'Something went wrong'); return r; });
let toastT; function toast(m, ms) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms || 3500); }
const hms = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = ('0' + s % 60).slice(-2); return h ? h + ':' + ('0' + m).slice(-2) + ':' + x : m + ':' + x; };
const size = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB';
function nice(n) { // "Site.com - Film.2021.1080p.x264.mkv" -> Film (2021), 1080p
  let s = n.split('/').pop().replace(/^usb:/, '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^(www\.)?[\w-]+\.(com|in|net|org|ws|one)\s*-\s*/i, '').replace(/[._]/g, ' ');
  const q = (/\b(2160p|1080p|720p|480p|4k)\b/i.exec(s) || [])[1] || '', ep = (/\bS(\d+)\s?E(\d+)/i.exec(s) || []), y = /\b((?:19|20)\d\d)\b/.exec(s.slice(1));
  let cut = s.search(/\b(2160p|1080p|720p|480p|4k|bluray|web-?dl|webrip|hdrip|brrip|x26[45]|hevc)\b/i); if (cut > 0) s = s.slice(0, cut);
  if (y) { const i = s.indexOf(y[1], 1); if (i > 0) s = s.slice(0, i); } if (ep[0]) { const i = s.indexOf(ep[0]); if (i > 0) s = s.slice(0, i); }
  s = s.replace(/[\s\-\[\(]+$/, '').trim() || n; return { t: s + (ep[0] ? '  S' + +ep[1] + ' E' + +ep[2] : ''), y: y ? y[1] : '', q: q.toLowerCase() === '2160p' ? '4K' : q, bad: /\bav1\b/i.test(n.split('/').pop()) };
}

// ---- focus and remote control ----
let cur = null;
const layer = () => !menu.hidden ? menu : document.body.classList.contains('playing') ? player : view;
function focus(e, quiet) { if (cur) cur.classList.remove('on'); cur = e; if (!e) return; e.classList.add('on'); if (e.tagName === 'INPUT') e.focus(); else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); if (!quiet) reveal(e); }
// Positions are worked out once per page, without the scrolling, so fast presses stay cheap and never aim at something mid-glide.
let spots = new Map(); const forget = () => { spots = new Map(); };
function spot(e) { let p = spots.get(e); if (p) return p; let x = 0, y = 0, n = e; const w = e.offsetWidth, h = e.offsetHeight; while (n) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; } p = { x, y, w, h, row: e.closest('.row') }; spots.set(e, p); return p; }
const at = e => { const p = spot(e), x = p.x - (p.row && p.row._x || 0); return { left: x, right: x + p.w, top: p.y, bottom: p.y + p.h }; };
function reveal(e) {
  const p = spot(e), row = p.row;
  if (row) { if (row._w === undefined) { row._w = Math.max(0, row.scrollWidth - 1740); row._l = 90; row._x = 0; } const x = Math.min(row._w, Math.max(0, p.x - row._l - 430)); if (x !== row._x) { row._x = x; row.style.transform = 'translateX(' + -x + 'px)'; } }
  const page = e.closest('.page'); if (page) { if (page._h === undefined) { page._h = page.scrollHeight - 1000; page._y = 0; } const ph = page.parentNode.classList.contains('photo') ? page.parentNode : null, y = Math.max(0, Math.min(p.y - (ph ? 740 : 400), page._h)); if (y !== page._y) { page._y = y; page.style.transform = 'translateY(' + -y + 'px)'; if (ph) ph.classList.toggle('deep', y > 200); } }
  if (e.closest('#menu')) menu.scrollTop = e.offsetTop - 260;
}
function move(dx, dy) {
  moved = true;
  const all = [].slice.call(layer().querySelectorAll('.f')).filter(e => e.offsetParent); if (!cur || all.indexOf(cur) < 0) return focus(all[0]);
  const live = layer() !== view, box = e => live ? e.getBoundingClientRect() : at(e), a = box(cur); let best = null, bs = 1e9;
  all.forEach(e => { if (e === cur) return; const b = box(e); let d, o;
    if (dx) { d = dx > 0 ? b.left - a.left : a.left - b.left; o = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom) + 1); if (d <= 4 || o > 0) return; }
    else { d = dy > 0 ? b.top - a.top : a.top - b.top; if (d <= 4) return; o = Math.max(0, b.left - a.right, a.left - b.right) + Math.abs(b.left - a.left) * 0.05; }
    const s = d + o * 2; if (s < bs) { bs = s; best = e; } });
  if (best) focus(best);
}
document.addEventListener('keydown', e => {
  const k = e.keyCode, typing = cur && cur.tagName === 'INPUT', playing = !!film; if (typing && (k === 37 || k === 39 || k === 8)) return;
  if (playing && menu.hidden) {
    const shown = !player.hidden, wasHidden = !shown;
    if (k === 415 || k === 32) { act.play(true); e.preventDefault(); return; } if (k === 19) { v.pause(); return show(); } if (k === 413) return closeFilm();
    if (k === 417) return skip(30); if (k === 412) return skip(-10); if (k === 406 || k === 66) return act.boost();
    if (k === 403) return act.subs(); if (k === 404) return act.audio();
    if (wasHidden) { if (k === 37) { skip(-10); return; } if (k === 39) { skip(30); return; } if (k === 13) { if (skipTo) return act.skip(); act.play(); return show(); } if (k === 38 || k === 40) return show(); }
    else if (k >= 37 && k <= 40) show(); else if (k === 13) show();
    if (shown && cur && cur.id === 'line') { if (k === 37) return skip(-30); if (k === 39) return skip(60); }
  }
  const D = { 37: [-1, 0], 39: [1, 0], 38: [0, -1], 40: [0, 1] }[k];
  if (D) { move(D[0], D[1]); e.preventDefault(); } else if (k === 13) { if (cur) { cur.click(); e.preventDefault(); } }
  else if (k === 461 || k === 27) { back(); e.preventDefault(); }
  else if (!playing && k === 404 && cur && cur.dataset.path !== undefined && cur.dataset.dir) fav(cur.dataset.path);
  else if (!playing && k === 405 && cur && cur.dataset.path) hide(cur.dataset.path);
});
document.addEventListener('mouseover', e => { const f = e.target.closest && e.target.closest('.f'); if (f && layer().contains(f)) focus(f, true); });
document.addEventListener('mousemove', () => { if (film) show(); });
function back() { if (!menu.hidden) return closeMenu(); if (film) { if (!player.hidden && !v.paused) { player.hidden = true; document.body.classList.remove('up'); return; } return closeFilm(); } if (stack.length > 1) { stack.pop(); return draw(); } if (window.webOS && webOS.platformBack) webOS.platformBack(); else if (window.PalmSystem && PalmSystem.platformBack) PalmSystem.platformBack(); else window.close(); }

// ---- pages ----
function go(p) { if (cur && stack.length) stack[stack.length - 1].at = cur.dataset.path; stack.push(p); draw(); }
let drawN = 0, shown = null, moved = false; function draw() { const p = stack[stack.length - 1], n = ++drawN; shown = null; moved = false; pages[p.p](p, h => { if (n !== drawN) return false; if (h === shown) return true; if (shown !== null && moved && cur && view.contains(cur) && cur.dataset.path !== undefined) p.at = cur.dataset.path; const again = shown !== null; shown = h; view.innerHTML = h; forget(); if (!again) { const pg = view.querySelector('.page'); if (pg) pg.classList.add('fresh'); } const c = p.at !== undefined && [].filter.call(view.querySelectorAll('.f'), e => e.dataset.path === p.at)[0]; if (!film) focus(c || view.querySelector('[data-first]') || view.querySelector('.f')); return true; }); }
const folderName = p => p === 'usb:' ? 'Pen drive' : p === '' ? 'Media server' : p.split('/').pop().replace(/^usb:/, '');
const card = (x, note, first) => { const n = nice(x.name); return `<button class="f card" data-path="${esc(x.path)}" data-play="1"${first ? ' data-first="1"' : ''}><b>${esc(n.t)}</b><div><span class="dim">${esc(note || '')}${n.y ? (note ? ', ' : '') + n.y : ''}</span>${n.q ? `<span class="tag">${n.q}</span>` : ''}${x.d ? `<div class="bar"><i style="width:${x.t / x.d * 100}%"></i></div>` : ''}</div></button>`; };
const folder = p => `<button class="f folder" data-path="${esc(p)}" data-dir="1">${esc(folderName(p))}</button>`;
// The last start page is remembered, so it appears before the streaming service has finished starting.
let homeData = null; function keepHome() { try { localStorage.setItem('hp-home', JSON.stringify({ d: homeData, configured: !!st.configured, usb: !!st.usb, favs: st.favs || [], prefs: st.prefs || {} })); } catch (e) {} }
const pages = {
  home(p, put) {
    const places = `<h2>All files</h2><div class="row">${st.configured ? folder('') : ''}${st.usb ? folder('usb:') : ''}<button class="f folder" data-go="settings">${st.configured ? 'Settings' : 'Add your media server'}</button></div>`;
    const html = d => `<div class="photo"><div class="page"><h1>Home Player</h1>
      ${d && d.favs.length ? `<h2>Quick access</h2><div class="row">${d.favs.map(folder).join('')}</div>` : ''}
      ${d && d.resume.length ? `<h2>Continue watching</h2><div class="row">${d.resume.map((x, i) => card(x, hms(x.d - x.t) + ' left', !i)).join('')}</div>` : ''}
      ${d && d.suggest.length ? `<h2>Suggested for you</h2><div class="row">${d.suggest.map((x, i) => card(x, x.why, !i && !d.resume.length)).join('')}</div>` : d ? '' : '<p class="dim" style="margin-top:44px">Looking for something to watch</p>'}
      ${places}</div><div class="hint">${d && !d.favs.length ? '<span>Open a folder and press <i class="g" style="margin:0 6px"></i>green to pin it here</span>' : '<span><i class="g"></i>Pin or unpin folder</span>'}<span><i class="y"></i>Hide from suggestions</span></div></div>`;
    put(html(homeData)); api('home').then(d => { homeData = d; keepHome(); if (put(html(d)) && d.busy) setTimeout(() => { if (stack.length === 1 && !film) draw(); }, 4000); }).catch(e => toast(e.message));
  },
  list(p, put) {
    const star = () => st.favs.indexOf(p.path) >= 0;
    put(`<div class="page"><h1>${esc(folderName(p.path))}</h1><p class="dim">Opening</p></div>`);
    api('list', { path: p.path }).then(d => put(`<div class="page"><div class="top"><h1>${esc(folderName(p.path))}</h1><button class="f folder" data-fav="${esc(p.path)}">${star() ? 'Remove from quick access' : 'Add to quick access'}</button></div><div style="height:28px"></div>
      ${d.items.length ? d.items.map((x, i) => { const n = x.dir ? { t: x.name, q: '', y: '' } : nice(x.name); return `<button class="f item" data-path="${esc(x.path)}"${x.dir ? ' data-dir="1"' : ' data-play="1"'}${i ? '' : ' data-first="1"'}><span class="n">${esc(n.t)}${n.y ? ` <span class="dim">${n.y}</span>` : ''}${n.q ? `<span class="tag">${n.q}</span>` : ''}${n.bad ? '<span class="tag">No picture on this TV</span>' : ''}${st.favs.indexOf(x.path) >= 0 ? '<span class="tag">Quick access</span>' : ''}</span><span class="m dim">${x.dir ? 'Folder' : (x.p ? (x.p.done ? 'Watched, ' : Math.round(x.p.t / x.p.d * 100) + '% watched, ') : '') + size(x.size)}</span></button>`; }).join('') : '<p class="empty">There are no videos in this folder.</p>'}</div>
      <div class="hint"><span><i class="g"></i>Pin or unpin folder</span><span><i class="y"></i>Hide from suggestions</span></div>`)).catch(e => put(`<div class="page"><h1>${esc(folderName(p.path))}</h1><p class="empty">${esc(e.message)}</p><button class="f btn" data-retry="1">Try again</button><button class="f btn" data-go="settings">Settings</button></div>`));
  },
  settings(p, put) {
    put(`<div class="page"><h1>Media server</h1><p class="dim">The sign-in is stored only on this TV.</p><form id="cf"><label>Address</label><input class="f" id="h" value="${esc(st.host || '')}"><label>Shared folder</label><input class="f" id="s" value="${esc(st.share || '')}"><label>User name</label><input class="f" id="u" value="${esc(st.user || 'admin')}"><label>Password</label><input class="f" id="pw" type="password" placeholder="${st.configured ? 'Unchanged' : ''}"><br><button type="button" class="f btn" data-save="1">Connect</button></form></div>`);
  }
};
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('.f'); if (!b) return; const d = b.dataset;
  if (b._do) return b._do(); if (d.act) return act[d.act](); if (d.play) return openFilm(d.path); if (d.dir) return go({ p: 'list', path: d.path }); if (d.go) return go({ p: d.go }); if (d.retry) return draw(); if (d.fav !== undefined) return fav(d.fav);
  if (d.save) { b.textContent = 'Connecting'; const o = { host: $('#h').value, share: $('#s').value, user: $('#u').value }; if ($('#pw').value) o.pass = $('#pw').value; api('config', {}, o).then(() => { toast('Connected'); return status(); }).then(() => { stack = [{ p: 'home' }]; draw(); }).catch(x => { b.textContent = 'Connect'; toast(x.message); }); }
});
function fav(p) { api('fav', {}, { path: p }).then(r => { const add = r.favs.indexOf(p) >= 0; st.favs = r.favs; toast(folderName(p) + (add ? ' added to quick access' : ' removed from quick access')); const t = stack[stack.length - 1]; t.at = cur && cur.dataset.path; draw(); }).catch(e => toast(e.message)); }
function hide(p) { api('hide', {}, { path: p }).then(r => { const h = r.hidden.indexOf(p) >= 0; toast(h ? "Won't be suggested any more" : 'Can be suggested again'); if (stack.length === 1) draw(); }).catch(e => toast(e.message)); }
function status() { return api('status').then(r => { st = r; return r; }); }

// ---- playback ----
let skipTo = null, peek = 0, cues = [], cueAt = -1e9, sleepAt = 0, nextT = 0;
function openFilm(path, fromStart) {
  toast('Opening ' + nice(path).t);
  api('open', { path }).then(m => {
    const vt = m.tracks.filter(t => t.type === 1)[0], no = vt && { V_AV1: 'AV1' }[vt.codec]; // formats this TV has no hardware for
    if (no) { if (film) closeFilm(); else api('stop', {}, {}).catch(() => {}); return toast("Your TV can't show " + no + ' video, only play its sound. Look for an H.264 or HEVC (x265) version.', 9000); }
    film = { path, m, sub: null, off: st.prefs.subOffset || 0, boost: !!st.prefs.boost, name: nice(path), started: false }; cues = []; cueAt = -1e9; skipTo = null; sleepAt = 0;
    film.auds = m.tracks.filter(t => t.type === 2); film.subs = m.tracks.filter(t => t.type === 17 && /^S_TEXT/.test(t.codec)).map(t => ({ id: t.n, label: lang(t), t }));
    film.resume = !fromStart && m.progress && !m.progress.done && m.progress.t > 60 ? m.progress.t : 0;
    document.body.classList.add('playing'); buildPlayer(); show();
    v.src = BASE + '/stream/video.' + path.split('.').pop().toLowerCase() + '?' + qs({ k: KEY, path }); v.load(); v.play();
    if (film.subs.length && st.prefs.subs) pickSub((film.subs.filter(s => s.t.lang === st.prefs.subs)[0] || film.subs[0]), true);
    setTimeout(() => { if (!film || film.path !== path) return;
    api('subfiles', { path }).then(r => { if (!film || film.path !== path) return; r.files.forEach(f => film.subs.push({ file: f.path, label: f.name })); const x = r.files.filter(f => f.match)[0]; if (x && !film.sub && st.prefs.subs) pickSub(film.subs.filter(s => s.file === x.path)[0], true); }).catch(() => {});
    const dir = path.indexOf('/') >= 0 ? path.replace(/\/[^\/]*$/, '') : /^usb:/.test(path) ? 'usb:' : ''; api('list', { path: dir }).then(r => { if (!film) return; const f = r.items.filter(x => !x.dir), i = f.map(x => x.path).indexOf(path), a = nice(path), b = f[i + 1]; if (b && / S\d+ E\d+$/.test(a.t) && / S\d+ E\d+$/.test(nice(b.name).t)) film.next = b.path; }).catch(() => {});
    }, 4000);
  }).catch(e => toast(e.message));
}
const LANG = { eng: 'English', en: 'English', hin: 'Hindi', hi: 'Hindi', ben: 'Bengali', bn: 'Bengali', tam: 'Tamil', tel: 'Telugu', jpn: 'Japanese', kor: 'Korean', spa: 'Spanish', fre: 'French', ger: 'German', ita: 'Italian', chi: 'Chinese', ara: 'Arabic', und: 'Unknown language' };
const lang = t => (LANG[t.lang] || t.lang || 'Track') + (t.ch ? ', ' + (t.ch === 6 ? '5.1' : t.ch === 8 ? '7.1' : t.ch === 2 ? 'stereo' : t.ch + ' ch') : '') + (t.forced ? ', forced' : '');
const eff = () => { const x = (film && film.m.tracks.filter(t => t.type === 1)[0]) || {}; const w = v.videoWidth || x.w || 1920, h = v.videoHeight || x.h || 1080; return Math.max(h, Math.round(w * 9 / 16)); };
function buildPlayer() {
  player.innerHTML = `<div id="spin"></div><div class="t">${esc(film.name.t)}</div><div id="line" class="f" data-act="play"><i></i><u></u></div><div class="time"><span id="now"></span><span id="buf"></span><span id="end"></span></div>
  <div class="ctl"><button class="f" data-act="play" id="pp">Pause</button><button class="f" data-act="skip" id="sk" hidden>Skip intro</button><button class="f" data-act="next" id="nx" hidden>Next episode</button><button class="f" data-act="boost" id="bo"></button><button class="f" data-act="sound" id="so"></button><button class="f" data-act="subs">Subtitles</button><button class="f" data-act="audio">Audio</button><button class="f" data-act="chaps" id="ch" hidden>Chapters</button><button class="f" data-act="more">More</button></div>`;
  focus($('#pp')); boostLabel(); soundLabel();
}
function show() { player.hidden = false; document.body.classList.add('up'); if (!cur || !player.contains(cur)) if (menu.hidden) focus($('#pp')); clearTimeout(hideT); hideT = setTimeout(() => { if (film && !v.paused && menu.hidden) { player.hidden = true; document.body.classList.remove('up'); } }, 4500); tick(); }
function boostLabel() { const b = $('#bo'); if (!b || !film) return; b.textContent = '4K Boost: ' + (film.boost ? 'on' : 'off'); b.classList.toggle('lit', film.boost); }
function setBoost(on, say) { if (!film) return; const h = eff(); if (on && h >= 2000) { film.boost = false; boostLabel(); if (say) toast('This video is already 4K'); return; } film.boost = on; boostLabel(); const n = ++boostN, f = film; api('enhance', {}, { on, h, level: st.prefs.boostLevel || 'strong' }).then(() => { if (say && n === boostN) toast(on ? '4K Boost on, ' + (st.prefs.boostLevel || 'strong') : '4K Boost off: standard picture'); }).catch(e => { if (n !== boostN || film !== f) return; film.boost = !on; boostLabel(); toast(e.message); }); }
const SOUND = { movie: ['Movie', 'wider sound with clear voices'], voice: ['Clear voices', 'speech stands out'], night: ['Night', 'evens out loud and quiet parts'], music: ['Music', 'fuller sound'] };
function soundLabel() { const b = $('#so'), m = st.prefs.sound; if (!b) return; b.textContent = 'Sound: ' + (SOUND[m] ? SOUND[m][0] : 'normal'); b.classList.toggle('lit', !!SOUND[m]); }
let soundN = 0, boostN = 0;
function setSound(m, say) { const n = ++soundN; st.prefs.sound = m; soundLabel(); return api('sound', {}, { mode: m }).then(() => { if (say && n === soundN) { pref('sound', m); toast(SOUND[m] ? 'Sound: ' + SOUND[m][0] + ', ' + SOUND[m][1] : 'Your normal TV sound'); } }).catch(e => { if (n !== soundN) return; st.prefs.sound = ''; soundLabel(); toast(e.message); }); }
function skip(s) { if (!v.duration) return; clearTimeout(film.sk); film.to = Math.max(0, Math.min(v.duration - 3, (film.to === undefined ? v.currentTime : film.to) + s)); show(); film.sk = setTimeout(() => { if (!film) return; v.currentTime = film.to; film.to = undefined; if (s < 0 && !film.sub && film.subs.length) { peek = Date.now() + 14000; film.peek = film.subs.filter(x => !x.file)[0] || film.subs[0]; cues = []; cueAt = -1e9; } }, 350); }
const act = {
  play(force) { if (v.paused) v.play(); else v.pause(); show(); },
  boost() { setBoost(!film.boost, true); api('prefs', {}, { boost: film.boost }).catch(() => {}); st.prefs.boost = film.boost; show(); },
  sound() { const m = SOUND[st.prefs.sound] ? st.prefs.sound : ''; openMenu('Sound', [{ t: 'Normal TV sound', sel: !m, f: () => setSound('', true) }].concat(Object.keys(SOUND).map(k => ({ t: SOUND[k][0] + ', ' + SOUND[k][1], sel: m === k, f: () => setSound(k, true) })))); },
  skip() { if (skipTo) { v.currentTime = skipTo; skipTo = null; } }, next() { const n = film.next; if (n) { report(); openFilm(n, true); } },
  subs() { openMenu('Subtitles', [{ t: 'Off', sel: !film.sub, f: () => { film.sub = null; cues = []; pref('subs', ''); } }].concat(film.subs.map(s => ({ t: s.label, sel: film.sub === s, f: () => pickSub(s) }))).concat(film.sub ? [{ t: 'Show subtitles earlier', stay: 1, f: () => shift(-0.25) }, { t: 'Show subtitles later', stay: 1, f: () => shift(0.25) }, { t: 'Larger text', stay: 1, f: () => subSize(6) }, { t: 'Smaller text', stay: 1, f: () => subSize(-6) }] : [])); if (!film.subs.length) toast('This video has no text subtitles'); },
  audio() { const a = v.audioTracks; if (!a || a.length < 2) return toast('This video has one audio track'); openMenu('Audio', [].map.call(a, (t, i) => ({ t: film.auds[i] ? lang(film.auds[i]) : 'Track ' + (i + 1), sel: t.enabled, f: () => { setAudio(i); if (film.auds[i]) pref('audio', film.auds[i].lang); } }))); },
  chaps() { openMenu('Chapters', film.m.chapters.map((c, i) => ({ t: hms(c.t) + '  ' + (c.name || 'Chapter ' + (i + 1)), f: () => { v.currentTime = c.t; } }))); },
  more() { const lv = st.prefs.boostLevel || 'strong'; openMenu('More', [{ t: '4K Boost strength: ' + lv, f: () => { pref('boostLevel', lv === 'strong' ? 'natural' : 'strong'); setBoost(true, true); pref('boost', true); } }, { t: 'Speed: ' + v.playbackRate + 'x', f: () => openMenu('Speed', [0.5, 1, 1.25, 1.5, 2].map(r => ({ t: r + 'x', sel: v.playbackRate === r, f: () => { v.playbackRate = r; } }))) }, { t: 'Sleep timer' + (sleepAt ? ': ' + Math.ceil((sleepAt - Date.now()) / 60000) + ' min left' : ''), f: () => openMenu('Stop playing after', [0, 15, 30, 60, 90].map(m => ({ t: m ? m + ' minutes' : 'Off', f: () => { sleepAt = m ? Date.now() + m * 60000 : 0; } }))) }, { t: 'Start from the beginning', f: () => { v.currentTime = 0; } }]); }
};
function setAudio(i) { const a = v.audioTracks; for (let k = 0; k < a.length; k++) if (k !== i && a[k].enabled) a[k].enabled = false; a[i].enabled = true; }
function pref(k, x) { st.prefs[k] = x; const o = {}; o[k] = x; api('prefs', {}, o).catch(() => {}); }
function shift(d) { film.off = Math.round((film.off + d) * 100) / 100; pref('subOffset', film.off); toast('Subtitles ' + (film.off ? Math.abs(film.off) + ' s ' + (film.off < 0 ? 'earlier' : 'later') : 'in normal time')); }
function subSize(d) { const n = Math.max(34, Math.min(84, (st.prefs.subSize || 52) + d)); pref('subSize', n); $('#subs').style.fontSize = n + 'px'; }
function pickSub(s, quiet) { film.sub = s; cues = []; cueAt = -1e9; if (!quiet && s.t) pref('subs', s.t.lang); if (s.file) api('subs', { file: s.file }).then(r => { if (film && film.sub === s) cues = r.cues; }).catch(e => toast(e.message)); }
let menuFrom = null;
function openMenu(title, items) { if (menu.hidden) menuFrom = cur; menu.innerHTML = '<h2>' + esc(title) + '</h2>'; items.forEach(i => { const b = document.createElement('button'); b.className = 'f' + (i.sel ? ' sel' : ''); b.textContent = i.t; b._do = () => { if (!i.stay) closeMenu(); i.f(); }; menu.appendChild(b); }); menu.hidden = false; focus(menu.querySelector('.sel') || menu.querySelector('.f')); }
function closeMenu() { menu.hidden = true; menu.innerHTML = ''; cur = null; const b = menuFrom; menuFrom = null; if (film && b && player.contains(b) && b.offsetParent) focus(b); show(); }
function report() { if (film && v.duration && film.started) api('progress', {}, { path: film.path, t: v.currentTime, d: v.duration }).catch(() => {}); }
function closeFilm() { report(); clearTimeout(hideT); clearInterval(nextT); nextT = 0; film = null; menu.hidden = true; player.hidden = true; $('#subs').textContent = ''; document.body.classList.remove('playing', 'up'); v.pause(); v.removeAttribute('src'); v.load(); setTimeout(() => { api('stop', {}, {}).catch(() => {}); status().then(draw); }, 150); }
v.addEventListener('loadedmetadata', () => { if (!film) return; if (film.resume) { v.currentTime = film.resume; toast('Continuing from ' + hms(film.resume)); } const w = st.prefs.audio, i = film.auds.map(t => t.lang).indexOf(w); if (w && i >= 0 && v.audioTracks && v.audioTracks.length > i) setAudio(i); if (SOUND[st.prefs.sound]) { const f = film; setTimeout(() => { if (film === f && SOUND[st.prefs.sound]) setSound(st.prefs.sound, false); }, 1500); } if (film.boost) { const f = film; setTimeout(() => { if (film === f && film.boost) setBoost(true, false); }, 2500); } const c = film.m.chapters; if (c.length > 1) { $('#ch').hidden = false; c.forEach(x => { if (x.t > 1) { const s = document.createElement('s'); s.style.left = x.t / v.duration * 100 + '%'; $('#line').appendChild(s); } }); } });
v.addEventListener('playing', () => { if (film) { film.started = true; $('#spin').textContent = ''; $('#pp').textContent = 'Pause'; show(); } });
v.addEventListener('pause', () => { if (film) { $('#pp').textContent = 'Play'; report(); show(); } });
v.addEventListener('waiting', () => { if (film) { $('#spin').textContent = 'Buffering'; show(); } });
v.addEventListener('error', () => { if (!film) return; const c = v.error && v.error.code, n = (film.tries = (film.tries || 0) + 1), at = v.currentTime || film.resume; if (c === 2 && n < 4) { film.resume = at; $('#spin').textContent = 'Reconnecting'; setTimeout(() => { if (film) { v.load(); v.play(); } }, 1500); return; } closeFilm(); toast(c === 2 ? 'The connection to the media server was lost' : "The TV can't play this video's format"); });
v.addEventListener('ended', () => { if (!film) return; report(); if (!film.next) return closeFilm(); let n = 10; show(); $('#nx').hidden = false; focus($('#nx')); const f = film; nextT = setInterval(() => { if (film !== f) return clearInterval(nextT); $('#nx').textContent = 'Next episode in ' + n; if (n-- <= 0) { clearInterval(nextT); act.next(); } }, 1000); });
function tick() {
  if (!film || !v.duration) return; const t = film.to === undefined ? v.currentTime : film.to, d = v.duration;
  if (!player.hidden) { $('#line u').style.width = t / d * 100 + '%'; $('#now').textContent = hms(t); $('#end').textContent = '-' + hms(d - t) + ', ends ' + new Date(Date.now() + (d - t) * 1000).toTimeString().slice(0, 5); const b = film.buf; if (b) { const a = b.local ? 1 : Math.min(1, t / d + b.ahead / b.size); $('#line i').style.width = a * 100 + '%'; $('#buf').textContent = b.local ? 'Playing from the pen drive' : a > 0.995 ? 'Rest of the video is buffered' : hms((a - t / d) * d) + ' buffered ahead' + (b.offline ? ', media server offline' : ''); } if (film.next && d - t < 60) $('#nx').hidden = false; }
  const c = film.m.chapters; skipTo = null; c.forEach((x, i) => { if (c[i + 1] && t >= x.t && t < c[i + 1].t - 3 && /^(intro|opening|op|recap|previously)\b/i.test(x.name)) skipTo = c[i + 1].t; }); if ($('#sk')) $('#sk').hidden = !skipTo;
  if (sleepAt && Date.now() > sleepAt) { sleepAt = 0; v.pause(); closeFilm(); toast('Sleep timer: playback stopped'); }
}
setInterval(() => { // subtitles
  if (!film) return; const s = film.sub || (Date.now() < peek ? film.peek : null), box = $('#subs'); if (!s) { if (box.textContent) box.textContent = ''; return; }
  const t = v.currentTime - film.off; if (!s.file && (Math.abs(t - cueAt) > 240 || Date.now() - (film.cueT || 0) > (cues.length ? 20000 : 2000))) { cueAt = t; film.cueT = Date.now(); const f = film; api('subs', { track: s.id, from: Math.max(0, Math.floor(t)) }).then(r => { if (film === f && (film.sub === s || film.peek === s)) cues = r.cues; }).catch(() => {}); }
  const x = cues.filter(c => t >= c.s && t < c.e).map(c => c.x).join('\n'); if (box.textContent !== x) box.textContent = x;
}, 150);
setInterval(tick, 500);
setInterval(() => { if (film && !v.paused) report(); }, 15000);
setInterval(() => { if (KEY) api('beat').then(r => { if (film) film.buf = r.buffer; }).catch(() => { if (!window.HP_BASE && !keep) keep = boot().then(() => { keep = null; }, () => { keep = null; }); }); }, 4000);
document.addEventListener('visibilitychange', () => { if (document.hidden && film) { report(); closeFilm(); } });

function boot() {
  if (window.HP_BASE) return Promise.resolve();
  return new Promise((ok, no) => { const b = new PalmServiceBridge(); b.onservicecallback = m => { let r = {}; try { r = JSON.parse(m); } catch (e) {} const t = (r.stdoutString || '').trim().split('\n').pop(); if (/^[0-9a-f]{32}$/.test(t)) { KEY = t; ok(); } else no(new Error("The streaming service didn't start. " + (r.errorText || r.stderrString || ''))); }; b.call('luna://org.webosbrew.hbchannel.service/exec', JSON.stringify({ command: 'sh /var/lib/homeplayer/app/start.sh' })); window._bridge = b; });
}
view.innerHTML = '<div class="page"><h1>Home Player</h1><p class="dim">Starting</p></div>';
try { const o = JSON.parse(localStorage.getItem('hp-home')); if (o && o.d) { homeData = o.d; st = { configured: o.configured, usb: o.usb, favs: o.favs, prefs: o.prefs }; } } catch (e) {}
ready = boot(); ready.catch(() => {});
if (homeData) { stack = [{ p: 'home' }]; draw(); }
status().then(() => { $('#subs').style.fontSize = (st.prefs.subSize || 52) + 'px'; if (!stack.length) { stack = [{ p: 'home' }]; draw(); } if (!st.configured && !st.usb) go({ p: 'settings' }); }).catch(e => { view.innerHTML = '<div class="page"><h1>Home Player</h1><p class="empty">' + esc(e.message) + '</p></div>'; });
