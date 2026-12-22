// Home Player streaming service. Runs on the TV, listens only to the TV itself.
// Video is read ahead from the media server and kept on the pen drive, so RAM use stays small.
'use strict';
var http = require('http'), fs = require('fs'), path = require('path'), url = require('url'), crypto = require('crypto'), cp = require('child_process');
var Smb = require('./smb2.js'), mkv = require('./mkv.js');
var PORT = 8642, DATA = process.env.HP_DATA || '/var/lib/homeplayer', SEG = 2 << 20, RAMSEGS = 3, CAP = 40e9, KEEPFREE = 6e9, IDLE = 90000;
var VIDEO = /\.(mkv|mp4|m4v|mov|avi|ts|m2ts|webm|mpg|mpeg|wmv)$/i, TOKEN = process.argv[2] || '';
var TYPES = { mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', avi: 'video/x-msvideo', ts: 'video/mp2t', m2ts: 'video/mp2t', webm: 'video/webm' };
var cfg = load('config.json', null), db = load('state.json', {}), smb = null, cur = null, lastBeat = Date.now(), usb = null, lib = null, scanning = false;
db.progress = db.progress || {}; db.favs = db.favs || []; db.hidden = db.hidden || []; db.prefs = db.prefs || {};

function load(f, d) { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return d; } }
function sync(p, m) { var fd = fs.openSync(p, m); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function save(f, o, hard) { // hard: on disk before returning, so a power cut can't lose it
  var p = path.join(DATA, f); fs.writeFileSync(p + '.tmp', JSON.stringify(o), { mode: 384 }); if (hard) sync(p + '.tmp', 'r+');
  fs.renameSync(p + '.tmp', p); if (hard) try { sync(DATA, 'r'); } catch (e) {}
}
var dirty = null; function touch() { if (!dirty) dirty = setTimeout(function () { dirty = null; save('state.json', db); }, 1500); }
var TRACE = fs.existsSync('/tmp/hp-trace'); function trace(m) { if (TRACE) log((Date.now() % 100000) + ' ' + m); }
function log(m) { console.log(new Date().toISOString().slice(11, 19) + ' ' + m); }
function client() { if (!smb) { if (!cfg || !cfg.host) return null; smb = new Smb(cfg); } return smb; }

// ---- allowed router folders ----
// The only router folders this player may ever open. Everything else on the router stays invisible.
var ALLOWED = ['downloads', 'torrent'];
function allowed(p) {
  p = String(p === undefined || p === null ? '' : p); if (p.indexOf('usb:') === 0) return true;
  var a = p.split(/[\\\/]+/).filter(Boolean); return a.indexOf('..') < 0 && a.indexOf('.') < 0 && a.length > 0 && ALLOWED.indexOf(a[0].toLowerCase()) >= 0;
}
var BLOCKED = "This player can only open the router's Downloads and torrent folders";
db.favs = db.favs.filter(function (f) { return f === '' || allowed(f); }); db.hidden = db.hidden.filter(allowed);
Object.keys(db.progress).forEach(function (k) { if (!allowed(k)) delete db.progress[k]; });

// ---- pen drive ----
function findUsb() {
  try {
    var parts = fs.readFileSync('/proc/partitions', 'utf8'), hit = null;
    fs.readFileSync('/proc/mounts', 'utf8').split('\n').forEach(function (l) { var a = l.split(' '); if (/^\/dev\/sd/.test(a[0]) && /^\/tmp\/usb\//.test(a[1]) && /^rw/.test(a[3]) && parts.indexOf(' ' + a[0].slice(5) + '\n') > 0) hit = hit || a[1].replace(/\\040/g, ' '); });
    usb = process.env.HP_USB || hit;
  } catch (e) { usb = null; }
  return usb;
}
function mkdirp(d) { if (fs.existsSync(d)) return; mkdirp(path.dirname(d)); try { fs.mkdirSync(d); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
function cacheRoot() { return usb && path.join(usb, '.homeplayer'); }
function rmrf(d) { try { fs.readdirSync(d).forEach(function (f) { var p = path.join(d, f); fs.lstatSync(p).isDirectory() ? rmrf(p) : fs.unlinkSync(p); }); fs.rmdirSync(d); } catch (e) {} }
function sweep(keep, need, cb) { // drop the oldest buffered films when space runs low
  var root = cacheRoot(); if (!root) return cb(false);
  cp.exec('df -k "' + usb + '" | tail -1', function (e, out) {
    var free = e ? 0 : +out.trim().split(/\s+/)[3] * 1024, all = [], total = 0;
    try { fs.readdirSync(root).forEach(function (n) { var m = null; try { m = JSON.parse(fs.readFileSync(path.join(root, n, 'info.json'), 'utf8')); } catch (x) {} if (/^[0-9a-f]{16}$/.test(n)) { var sz = m ? m.size : 0; total += sz; all.push({ n: n, t: m ? m.used : 0, size: sz }); } }); } catch (x) {}
    all.sort(function (a, b) { return a.t - b.t; }).forEach(function (a) { if (a.n !== keep && (free < need + KEEPFREE || total > CAP)) { log('dropping old buffer ' + a.n); rmrf(path.join(root, a.n)); free += a.size; total -= a.size; } });
    cb(free > need + 5e8);
  });
}

// Node 0.12 is slow to release big buffers, so ask it to after every few pieces.
var fresh = 0; function freshen() { if (++fresh % 5 === 0 && global.gc) setImmediate(global.gc); }

// ---- one open film ----
function Film(p) { this.path = p; this.local = p.indexOf('usb:') === 0; this.ram = {}; this.order = []; this.wait = {}; this.busy = {}; this.want = 0; this.dir = null; this.handle = null; this.done = null; this.count = 0; this.scan = null; this.closed = false; this.info = null; this.scanned = {}; }
Film.prototype.open = function (cb) {
  var self = this;
  if (this.local) return fs.stat(localPath(this.path), function (e, s) { if (e) return cb(new Error('That file is no longer on the pen drive')); self.size = s.size; self.segs = Math.ceil(s.size / SEG); self.lp = localPath(self.path); cb(); });
  var root = cacheRoot(), id0 = crypto.createHash('sha1').update((cfg ? cfg.host + cfg.share : '') + p0(this.path)).digest('hex').slice(0, 16), c = client();
  function p0(x) { return x.toLowerCase(); }
  function attach(size, mtime) {
    self.size = size; self.segs = Math.ceil(size / SEG); self.done = {};
    if (!root) return cb();
    var dir = path.join(root, id0), inf = null; try { inf = JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8')); } catch (e) {}
    if (inf && (inf.size !== size || (mtime && inf.mtime !== mtime))) { rmrf(dir); inf = null; }
    sweep(id0, inf ? 0 : size, function (ok) {
      if (!ok && !inf) { log('pen drive too full to buffer'); return cb(); }
      try {
        mkdirp(dir); fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify({ path: self.path, size: size, mtime: mtime || (inf && inf.mtime), used: Date.now() }));
        fs.readdirSync(dir).forEach(function (d) { if (/^d\d+$/.test(d)) fs.readdirSync(path.join(dir, d)).forEach(function (f) { if (/^\d+$/.test(f)) { if (!self.done[f]) { self.done[f] = true; self.count++; } } else try { fs.unlinkSync(path.join(dir, d, f)); } catch (e) {} }); });
        self.dir = dir;
      } catch (e) { log('no disk buffer: ' + e.message); }
      cb();
    });
  }
  if (!c) return cb(new Error('Add your media server first'));
  c.open(this.path, false, function (e, h) {
    if (!e) { self.handle = h; return attach(h.size, h.mtime); }
    var inf = null; try { inf = JSON.parse(fs.readFileSync(path.join(root, id0, 'info.json'), 'utf8')); } catch (x) {}
    if (inf) { log('media server away, using the pen drive copy'); self.offline = true; return attach(inf.size, null); }
    cb(e);
  });
};
Film.prototype.file = function (i) { return path.join(this.dir, 'd' + (i >> 8), '' + i); };
Film.prototype.len = function (i) { return Math.min(SEG, this.size - i * SEG); };
Film.prototype.keep = function (i, b) { if (!this.ram[i]) freshen(); this.ram[i] = b; var o = this.order, k = o.indexOf(i); if (k >= 0) o.splice(k, 1); o.push(i); var max = this.dir ? RAMSEGS : 7; while (o.length > max) delete this.ram[o.shift()]; };
Film.prototype.get = function (i, cb) {
  var self = this;
  if (this.closed) return cb(new Error('closed'));
  if (this.ram[i]) { this.keep(i, this.ram[i]); return cb(null, this.ram[i]); }
  if (this.wait[i]) return this.wait[i].push(cb);
  this.wait[i] = [cb];
  function fin(e, b) { var w = self.wait[i]; delete self.wait[i]; if (!e) self.keep(i, b); if (w) w.forEach(function (f) { f(e, b); }); }
  if (this.local) return fs.open(this.lp, 'r', function (e, fd) { if (e) return fin(e); var b = new Buffer(self.len(i)); fs.read(fd, b, 0, b.length, i * SEG, function (e, n) { fs.close(fd); fin(e || (n < b.length ? new Error('short read') : null), b); }); });
  if (this.dir && this.done[i]) return fs.readFile(this.file(i), function (e, b) { if (!e && b.length === self.len(i)) return fin(null, b); delete self.done[i]; self.count--; self.fetch(i, 0, fin); });
  this.fetch(i, 0, fin);
};
Film.prototype.fetch = function (i, tries, cb) {
  var self = this, c = client();
  function again(e) { if (self.closed) return cb(e); if (tries >= 8) return cb(e); self.handle = null; setTimeout(function () { self.fetch(i, tries + 1, cb); }, Math.min(500 * (tries + 1), 4000)); }
  if (!c) return cb(new Error('Add your media server first'));
  function go() { var t = Date.now(); c.read(self.handle, i * SEG, self.len(i), function (e, b) { if (e) return again(e); var dt = Math.max(1, Date.now() - t); self.speed = self.speed ? self.speed * 0.8 + b.length / dt * 200 : b.length / dt * 1000; self.offline = false; self.store(i, b); cb(null, b); }); }
  if (this.handle && this.handle.sock === c.sock && c.sock) return go();
  c.open(this.path, false, function (e, h) { if (e) return again(e); self.handle = h; go(); });
};
// Writes a piece and waits until it is physically on the pen drive. Without this the TV collects
// unwritten data in its small memory and can freeze. The time taken tells us how busy the drive is.
var slow = 0, writing = false;
function settle(f, b, cb) {
  var t = Date.now();
  fs.open(f, 'w', function (e, fd) { if (e) return cb(e);
    fs.write(fd, b, 0, b.length, 0, function (e, n) { if (e || n < b.length) return fs.close(fd, function () { cb(e || new Error('The pen drive is full')); });
      fs.fsync(fd, function (e) { fs.close(fd, function () { slow = Date.now() - t; cb(e); }); }); }); });
}
function freeMB() { try { return +/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1] / 1024; } catch (e) { return 999; } }
// How long to rest before buffering the next piece.
function rest(film) {
  if (freeMB() < 60) return 4000;
  var far = film.ahead() * SEG > 48e6; // comfortably ahead: go gently and leave the TV room
  return Math.min(5000, far ? Math.max(500, slow * 1.5) : Math.max(40, slow * 0.3));
}
Film.prototype.store = function (i, b) {
  var self = this; if (!this.dir || this.done[i] || this.busy[i] || this.closed) return;
  // One write at a time across all films, and none while a picture is starting: a cheap pen drive jams
  // otherwise. Pieces skipped here are simply fetched again later by the read-ahead.
  if (writing || Date.now() < (this.quiet || 0)) return void setTimeout(function () { self.kick(); }, 1000);
  writing = true;
  this.busy[i] = true;
  try { mkdirp(path.dirname(this.file(i))); } catch (e) { writing = false; return this.lost(e); }
  var f = this.file(i);
  settle(f + '.t', b, function (e) { writing = false; if (self.closed) return fs.unlink(f + '.t', function () {}); if (e) return self.lost(e); fs.rename(f + '.t', f, function (e) { delete self.busy[i]; if (e) return self.lost(e); if (!self.done[i]) { self.done[i] = true; self.count++; } self.kick(); }); });
};
Film.prototype.lost = function (e) { log('pen drive buffer stopped: ' + e.message); this.dir = null; this.done = {}; this.count = 0; this.busy = {}; findUsb(); };
Film.prototype.ahead = function () { var i = this.want, n = 0; if (this.local) return this.segs - i; while (i < this.segs && ((this.done && this.done[i]) || this.ram[i])) { i++; n++; } return n; };
Film.prototype.kick = function () { // read ahead: from the current position to the end, then the beginning
  var self = this, i, k, next = -1; if (this.closed || this.local || this.filling) return;
  if (Object.keys(this.busy).length > 0) return;
  if (this.resting) return;
  var q = (this.quiet || 0) - Date.now(); // the picture comes first: while it starts, only keep the next pieces ready
  if (q > 0 && this.ahead() >= 3) { this.resting = true; setTimeout(function () { self.resting = false; self.kick(); }, q + 50); return; }
  var lim = this.dir ? this.segs : Math.min(4, this.segs);
  for (k = 0; k < lim; k++) { i = (this.want + k) % this.segs; if (!this.dir && this.want + k >= this.segs) break; if (!this.done[i] && !this.busy[i] && !this.ram[i]) { next = i; break; } }
  if (next < 0) return;
  this.filling = true;
  this.get(next, function (e) { self.filling = false; if (e) return setTimeout(function () { self.kick(); }, 5000); self.resting = true; setTimeout(function () { self.resting = false; self.kick(); }, rest(self)); });
};
Film.prototype.stream = function (req, res) {
  var self = this, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ''), a = 0, z = this.size - 1, ext = this.path.split('.').pop().toLowerCase();
  if (m) { if (m[1]) { a = +m[1]; if (m[2]) z = Math.min(z, +m[2]); } else if (m[2]) a = Math.max(0, this.size - +m[2]); }
  if (a > z) { res.writeHead(416, { 'Content-Range': 'bytes */' + this.size }); return res.end(); }
  var h = { 'Content-Type': TYPES[ext] || 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': z - a + 1, 'transferMode.dlna.org': 'Streaming' };
  if (m) h['Content-Range'] = 'bytes ' + a + '-' + z + '/' + this.size;
  res.writeHead(m ? 206 : 200, h); if (req.method === 'HEAD') return res.end();
  self.quiet = Date.now() + 3500; trace('ask ' + (a / 1e6).toFixed(1) + '-' + (z / 1e6).toFixed(1)); var gone = false, pos = a, t0 = Date.now(), hit1 = false; res.on('close', function () { trace('end of ask ' + (a / 1e6).toFixed(1) + ' after ' + ((pos - a) / 1e6).toFixed(1) + ' MB, ' + (Date.now() - t0) + ' ms'); }); res.on('close', function () { gone = true; }); res.on('error', function () { gone = true; });
  (function next() {
    if (gone || self.closed) return res.end(); if (pos > z) return res.end();
    var i = Math.floor(pos / SEG); if (i !== self.segs - 1 || self.want >= self.segs - 3) self.want = i; self.demand = true; self.kick();
    self.get(i, function (e, b) {
      if (!hit1) { hit1 = true; trace('first data for ' + (a / 1e6).toFixed(1) + ' in ' + (Date.now() - t0) + ' ms'); } self.demand = false; if (gone) return; if (e) { log('stream error ' + e.message); return res.destroy ? res.destroy() : res.socket.destroy(); }
      (function part() { // small writes keep Node's memory flat
        if (gone) return; if (pos > z || Math.floor(pos / SEG) !== i) return setImmediate(next);
        var o = pos - i * SEG, end = Math.min(o + 262144, b.length, z - i * SEG + 1); pos += end - o;
        if (res.write(b.slice(o, end))) setImmediate(part); else res.once('drain', part);
      })();
    });
  })();
};
Film.prototype.meta = function (cb) {
  var self = this; if (this.info) return cb(this.info);
  if (!/\.(mkv|webm)$/i.test(this.path)) return cb(this.info = { tracks: [], chapters: [], duration: 0 });
  this.get(0, function (e, b) {
    var h = e ? null : mkv.head(b); if (!h) return cb({ tracks: [], chapters: [], duration: 0 });
    self.info = h; self.scan = new mkv.Scanner(h); if (self.scan.any) self.subLoop();
    var at = h.seek[0x1043A770]; if (h.chapters.length || !at) return cb(h);
    at += h.base; self.get(Math.floor(at / SEG), function (e, b) { if (!e) { b = b.slice(at % SEG); var x = mkv.el(b, 0); if (x && x.id === 0x1043A770 && x.data + x.size <= b.length) h.chapters = mkv.chapters(b, x); } cb(h); });
  });
};
Film.prototype.subLoop = function () { // looks for subtitles only in parts that are already buffered
  var self = this, i, k, hit = -1, q = (this.quiet || 0) - Date.now(); if (this.closed) return;
  if (q > 0) return setTimeout(function () { self.subLoop(); }, q);
  for (k = 0; k < this.segs; k++) { i = (this.want + k) % this.segs; if (this.scanned[i]) continue; if (this.local || (this.done && this.done[i]) || this.ram[i]) hit = i; break; }
  if (hit < 0) return setTimeout(function () { self.subLoop(); }, 1500);
  this.get(hit, function (e, b) { self.scanned[hit] = true; if (!e) try { self.scan.feed(hit * SEG, b); } catch (x) { log('subtitle scan ' + x.message); } setTimeout(function () { self.subLoop(); }, self.demand ? 250 : 60); });
};
Film.prototype.close = function () { this.closed = true; this.ram = {}; this.order = []; if (this.handle && smb) smb.close(this.handle); };
var opening = null;
function film(p, cb) {
  if (!allowed(p)) return cb(new Error(BLOCKED));
  if (cur && cur.path === p && !cur.closed) return cb(null, cur);
  if (opening && opening.path === p) return opening.cbs.push(cb);
  if (cur) cur.close(); findUsb(); cur = null; var f = new Film(p), o = opening = { path: p, cbs: [cb] };
  f.open(function (e) { if (opening === o) { opening = null; if (!e) cur = f; } else f.close(); o.cbs.forEach(function (c) { c(e, f); }); });
}
function localPath(p) { var r = path.normalize(path.join(usb || '/nonexistent', p.slice(4))); if (usb && r.indexOf(usb) !== 0) throw new Error('bad path'); return r; }

// ---- library ----
function list(p, cb) {
  if (p.indexOf('usb:') === 0) {
    if (!findUsb()) return cb(new Error('No pen drive in the TV'));
    var d = localPath(p); return fs.readdir(d, function (e, l) { if (e) return cb(new Error("Can't open that folder")); cb(null, l.filter(function (n) { return n[0] !== '.' && n[0] !== '$' && n !== 'LG Smart TV'; }).map(function (n) { try { var s = fs.statSync(path.join(d, n)); return { name: n, dir: s.isDirectory(), size: s.size, mtime: +s.mtime }; } catch (x) { return null; } }).filter(Boolean)); });
  }
  var top = !p.replace(/[\\\/]+/g, ''); if (!top && !allowed(p)) return cb(new Error(BLOCKED));
  var c = client(); if (!c) return cb(new Error('Add your media server first'));
  c.list(top ? '' : p, function (e, l) { cb(e, l && top ? l.filter(function (x) { return x.dir && allowed(x.name); }) : l); });
}
function tidy(p, l) {
  return l.filter(function (x) { return x.dir ? !/\.(photoslibrary|app|bundle)$/i.test(x.name) : VIDEO.test(x.name); })
    .map(function (x) { var f = p + (p && !/[:\/]$/.test(p) ? '/' : '') + x.name; x.path = f; if (db.progress[f]) x.p = db.progress[f]; return x; })
    .sort(function (a, b) { return a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.toLowerCase().replace(/\d+/g, function (n) { return ('00000' + n).slice(-6); }) < b.name.toLowerCase().replace(/\d+/g, function (n) { return ('00000' + n).slice(-6); }) ? -1 : 1; });
}
function index(cb) { // films for the suggestions: favourites if there are any, otherwise the whole share
  // The last list is kept on the TV and shown at once; a new search runs behind it when it is old.
  if (!lib) lib = load('library.json', null); var had = !!lib;
  if ((had && Math.abs(Date.now() - lib.t) < 600000) || scanning) return cb(had ? lib.l : []);
  scanning = true; if (had) cb(lib.l); var out = [], favs = db.favs.filter(function (f) { return f.indexOf('usb:') !== 0; }), q = (favs.length ? favs : ['']).map(function (f) { return [f, 0]; }), n = 0; if (findUsb()) q.push(['usb:', 2]);
  (function step() {
    var it = q.shift(); if (!it || n++ > 150 || out.length > 600) { scanning = false; lib = { t: Date.now(), l: out }; try { save('library.json', lib); } catch (e) {} if (!had) cb(out); return; }
    if (db.hidden.indexOf(it[0]) >= 0) return step();
    list(it[0], function (e, l) { if (!e) tidy(it[0], l).forEach(function (x) { if (x.dir) { if (it[1] < 4 && !/^(photos|\.|test)$/i.test(x.name)) q.push([x.path, it[1] + 1]); } else if (x.size > 150e6 && !/\b(sample|av1)\b/i.test(x.name) && db.hidden.indexOf(x.path) < 0) out.push(x); }); setTimeout(step, 120); });
  })();
}
function title(n) { return n.split('/').pop().replace(/\.[a-z0-9]{2,4}$/i, '').toLowerCase().replace(/^(www\.)?[a-z0-9]+\.(com|in|net|org|ws)\s*-\s*/, '').replace(/[\._]/g, ' ').replace(/\b((19|20)\d\d|2160p|1080p|720p|480p|s\d+e\d+|part \w+)\b.*$/, '').trim(); }
function suggest(cb) {
  index(function (l) {
    var day = Math.floor(Date.now() / 864e5), started = {}, seen = {};
    Object.keys(db.progress).forEach(function (k) { started[title(k)] = 1; });
    var r = l.filter(function (x) { if (!allowed(x.path) || db.hidden.indexOf(x.path) >= 0 || (!usb && /^usb:/.test(x.path))) return false; var p = db.progress[x.path]; return !(p && (p.done || p.t > 60)); }).map(function (x) {
      var why = 'Not watched yet', s = parseInt(crypto.createHash('md5').update(day + x.path).digest('hex').slice(0, 4), 16) / 65535, age = (Date.now() - x.mtime) / 864e5;
      if (started[title(x.path)]) { s += 2; why = 'Like what you watch'; } else if (age < 14) { s += 0.6; why = 'Recently added'; }
      if (/2160p|\b4k\b/i.test(x.name)) s += 0.15; return { name: x.name, path: x.path, size: x.size, why: why, s: s };
    }).sort(function (a, b) { return b.s - a.s; }).filter(function (x) { var t = title(x.path) + (/(s\d+e\d+)/i.test(x.name) ? '' : x.name); if (seen[t]) return false; seen[t] = 1; return true; }).slice(0, 12);
    cb(r);
  });
}

// ---- picture enhancement: LG's own processing, put back exactly as it was afterwards ----
// Setting changes run one at a time: overlapping ones could save a preset as the user's own settings.
var closing = false;
function line() {
  var q = [], busy = false;
  function next() {
    if (busy || !q.length) return; busy = true; var j = q.shift(), done = false;
    function fin(y, x) { if (done) return; done = true; busy = false; try { if (j.cb) j.cb(y, x); } catch (e) { log(e.stack); } next(); }
    try { j.run(fin); } catch (e) { log(e.stack); fin(false); }
  }
  return function (run, cb) { q.push({ run: run, cb: cb }); next(); };
}
var picLine = line(), sndLine = line();
function restore(cb) { picLine(restoreNow, cb); }
function enhance(h, level, cb) { picLine(function (f) { if (closing || !cur) return f(true); enhanceNow(h, level, f); }, cb); }
function soundBack(cb) { sndLine(soundBackNow, cb); }
function sound(mode, cb) { sndLine(function (f) { if (SOUNDS.hasOwnProperty(mode) && (closing || !cur)) return f(true); soundNow(mode, f); }, cb); }
function luna(uri, body, cb) { try { luna1(uri, body, cb); } catch (e) { setImmediate(function () { cb(null, e); }); } }
function luna1(uri, body, cb) { cp.execFile('/usr/bin/luna-send', ['-n', '1', '-w', '4000', uri, JSON.stringify(body)], { timeout: 6000 }, function (e, out) { var r = null; try { r = JSON.parse(out); } catch (x) {} cb(r, e, out); }); }
var KEYS = ['superResolution', 'noiseReduction', 'mpegNoiseReduction', 'sharpness', 'realCinema', 'dynamicContrast', 'dynamicColor'];
function restoreNow(cb) { var o = load('picture-original.json', null); if (!o) return cb && cb(true); luna('luna://com.webos.settingsservice/setSystemSettings', { category: 'picture', settings: o }, function (r) { if (r && r.returnValue) try { fs.unlinkSync(path.join(DATA, 'picture-original.json')); } catch (e) {} log('picture restored ' + !!(r && r.returnValue)); cb && cb(!!(r && r.returnValue)); }); }
// Sound presets, built from the TV's own sound processing. The user's settings are saved first and put back later.
var SKEYS = ['soundMode', 'smartSoundMode', 'virtualSurround', 'clearVoice', 'autoVolume'], SFILE = 'sound-original.json';
var SOUNDS = {
  movie: { soundMode: 'movie', smartSoundMode: 'off', virtualSurround: 'on', clearVoice: 'level1', autoVolume: 'off' },
  voice: { soundMode: 'standard', smartSoundMode: 'off', virtualSurround: 'off', clearVoice: 'level3', autoVolume: 'off' },
  night: { soundMode: 'standard', smartSoundMode: 'off', virtualSurround: 'off', clearVoice: 'level2', autoVolume: 'on' },
  music: { soundMode: 'music', smartSoundMode: 'off', virtualSurround: 'on', clearVoice: 'off', autoVolume: 'off' }
};
function setSound(o, cb) { // the mode first, because changing it can reset the others
  var rest = {}; SKEYS.forEach(function (k) { if (k !== 'soundMode' && o[k] !== undefined) rest[k] = o[k]; });
  luna('luna://com.webos.settingsservice/setSystemSettings', { category: 'sound', settings: { soundMode: o.soundMode } }, function (a) {
    luna('luna://com.webos.settingsservice/setSystemSettings', { category: 'sound', settings: rest }, function (b) { cb(!!(a && a.returnValue && b && b.returnValue)); }); });
}
function soundBackNow(cb) { var o = load(SFILE, null); if (!o) return cb && cb(true); setSound(o, function (y) { if (y) try { fs.unlinkSync(path.join(DATA, SFILE)); } catch (e) {} log('sound restored ' + y); cb && cb(y); }); }
function soundNow(mode, cb) {
  var p = SOUNDS.hasOwnProperty(mode) && SOUNDS[mode]; if (!p) return soundBackNow(cb);
  function go() { setSound(p, function (y) { log('sound ' + mode + ' ' + y); if (y) return cb(true); soundBackNow(function () { cb(false); }); }); }
  if (load(SFILE, null)) return go();
  luna('luna://com.webos.settingsservice/getSystemSettings', { category: 'sound', keys: SKEYS }, function (r) { if (!r || !r.settings || !r.settings.soundMode) return cb(false); var o = {}; SKEYS.forEach(function (k) { if (r.settings[k] !== undefined) o[k] = r.settings[k]; }); try { save(SFILE, o, true); } catch (e) { log(e.message); return cb(false); } go(); });
}
function enhanceNow(h, level, cb) {
  function set() {
    var sd = h && h < 700, fhd = h >= 1000, strong = level !== 'natural', s = { superResolution: 'high', noiseReduction: sd ? 'medium' : 'low', mpegNoiseReduction: sd ? 'medium' : 'low', sharpness: strong ? (fhd ? '35' : '32') : '20', realCinema: 'on', dynamicContrast: strong ? 'medium' : 'low', dynamicColor: strong ? 'low' : 'off' };
    luna('luna://com.webos.settingsservice/setSystemSettings', { category: 'picture', settings: s }, function (r, e, out) { log('enhance ' + h + ' ' + (r ? r.returnValue : 'no answer')); cb(!!(r && r.returnValue), s); });
  }
  if (load('picture-original.json', null)) return set();
  luna('luna://com.webos.settingsservice/getSystemSettings', { category: 'picture', keys: KEYS }, function (r) { if (!r || !r.settings) return cb(false); var o = {}; KEYS.forEach(function (k) { if (r.settings[k] !== undefined) o[k] = r.settings[k]; }); try { save('picture-original.json', o, true); } catch (e) { log(e.message); return cb(false); } set(); });
}

// ---- API ----
var api = {
  status: function (q, b, ok) { findUsb(); var f = cur; ok({ version: 1, configured: !!(cfg && cfg.host), host: cfg && cfg.host, share: cfg && cfg.share, user: cfg && cfg.user, usb: !!usb, favs: db.favs, hidden: db.hidden, prefs: db.prefs, rss: process.memoryUsage().rss,
    buffer: f && { path: f.path, local: f.local, offline: !!f.offline, disk: !!f.dir, ahead: f.ahead() * SEG, have: f.local ? f.size : f.count * SEG, size: f.size, speed: Math.round(f.speed || 0) } }); },
  config: function (q, b, ok, no) {
    var n = { host: (b.host || '').trim(), share: (b.share || '').trim().replace(/^[\\\/]+/, ''), user: (b.user || '').trim(), pass: b.pass === undefined && cfg ? cfg.pass : b.pass || '' }, t = new Smb(n);
    t.list('', function (e) { t.drop(new Error('test done')); if (e) return no(e.message); cfg = n; save('config.json', cfg); if (smb) smb.drop(new Error('changed')); smb = null; lib = null; try { fs.unlinkSync(path.join(DATA, 'library.json')); } catch (x) {} ok({}); });
  },
  list: function (q, b, ok, no) { var p = q.path || ''; list(p, function (e, l) { e ? no(e.message) : ok({ path: p, items: tidy(p, l) }); }); },
  home: function (q, b, ok) {
    var c = Object.keys(db.progress).map(function (k) { var x = db.progress[k]; return { path: k, name: k.split('/').pop().replace(/^usb:/, ''), t: x.t, d: x.d, at: x.at, done: x.done }; }).filter(function (x) { return !x.done && x.t > 60; }).sort(function (a, b) { return b.at - a.at; }).slice(0, 10);
    suggest(function (s) { ok({ resume: c, favs: db.favs, suggest: s, busy: scanning }); });
  },
  open: function (q, b, ok, no) { var t0 = Date.now(); film(q.path, function (e, f) { if (e) return no(e.message); trace('opened in ' + (Date.now() - t0)); f.meta(function (h) { trace('details in ' + (Date.now() - t0)); f.kick(); ok({ size: f.size, duration: h.duration, chapters: h.chapters, tracks: h.tracks.map(function (t) { return { n: t.n, type: t.type, codec: t.codec, lang: t.lang, name: t.name, def: t.def, forced: t.forced, ch: t.ch, w: t.w, h: t.h }; }), progress: db.progress[q.path] || null }); }); }); },
  subs: function (q, b, ok, no) {
    if (q.file) return whole(q.file, function (e, d) { e ? no(e.message) : ok({ cues: mkv.srt(d) }); });
    var from = +q.from || 0, c = cur && cur.scan && cur.scan.cues[q.track]; if (!c) return ok({ cues: [] });
    ok({ cues: Object.keys(c).map(function (k) { return c[k]; }).filter(function (x) { return x.e > from - 30 && x.s < from + 600; }).sort(function (a, b) { return a.s - b.s; }) });
  },
  subfiles: function (q, b, ok) { var d = q.path.indexOf('/') >= 0 ? q.path.replace(/\/[^\/]*$/, '') : (/^usb:/.test(q.path) ? 'usb:' : ''), base = q.path.split('/').pop().replace(/^usb:/, '').replace(/\.[^.]+$/, '').toLowerCase(); list(d, function (e, l) { ok({ files: (l || []).filter(function (x) { return /\.srt$/i.test(x.name) && x.size < 2e6; }).map(function (x) { return { name: x.name, path: d + (d && !/:$/.test(d) ? '/' : '') + x.name, match: x.name.toLowerCase().indexOf(base) === 0 }; }) }); }); },
  progress: function (q, b, ok) { if (b.path && b.d && allowed(b.path)) { if (b.clear) delete db.progress[b.path]; else db.progress[b.path] = { t: Math.round(b.t), d: Math.round(b.d), at: Date.now(), done: b.t / b.d > 0.94 }; var k = Object.keys(db.progress); if (k.length > 300) k.sort(function (x, y) { return db.progress[x].at - db.progress[y].at; }).slice(0, 50).forEach(function (x) { delete db.progress[x]; }); touch(); } ok({}); },
  fav: function (q, b, ok, no) { if (b.path !== '' && !allowed(b.path)) return no(BLOCKED); flip(db.favs, b.path); if (lib) lib.t = 0; touch(); ok({ favs: db.favs }); },
  hide: function (q, b, ok) { flip(db.hidden, b.path); if (lib) lib.t = 0; touch(); ok({ hidden: db.hidden }); },
  prefs: function (q, b, ok) { Object.keys(b).forEach(function (k) { db.prefs[k] = b[k]; }); touch(); ok({}); },
  enhance: function (q, b, ok, no) { if (b.on) enhance(+b.h || 0, b.level, function (y, s) { y ? ok({ settings: s }) : no("The TV didn't accept the picture change"); }); else restore(function (y) { y ? ok({}) : no("The TV didn't accept the picture change"); }); },
  sound: function (q, b, ok, no) { sound(b.mode, function (y) { y ? ok({}) : no("The TV didn't accept the sound change"); }); },
  stop: function (q, b, ok) { if (cur) { cur.close(); cur = null; } restore(); soundBack(); ok({}); },
  beat: function (q, b, ok) { api.status(q, b, ok); }
};
function flip(a, p) { var i = a.indexOf(p); if (i < 0) a.push(p); else a.splice(i, 1); }
function whole(p, cb) { if (!allowed(p)) return cb(new Error(BLOCKED)); if (/^usb:/.test(p)) return fs.readFile(localPath(p), cb); var c = client(); c.open(p, false, function (e, h) { if (e) return cb(e); if (h.size > 2e6) return cb(new Error('Too large')); c.read(h, 0, h.size, function (e, b) { c.close(h); cb(e, b); }); }); }

http.createServer(function (req, res) {
  var u = url.parse(req.url, true), m = /^\/api\/(\w+)$/.exec(u.pathname); lastBeat = Date.now();
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': 'content-type' }); return res.end(); }
  if (u.query.k !== TOKEN) { res.writeHead(403); return res.end(); }
  if (/^\/stream/.test(u.pathname)) return film(u.query.path || '', function (e, f) { if (e) { res.writeHead(404); return res.end(); } f.stream(req, res); });
  if (!m || !api.hasOwnProperty(m[1])) { res.writeHead(404); return res.end(); }
  var body = ''; req.on('data', function (d) { body += d; if (body.length > 65536) req.connection.destroy(); });
  req.on('end', function () {
    var sent = false; function out(o) { if (sent) return; sent = true; res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); }
    var b = {}; try { b = body ? JSON.parse(body) : {}; } catch (e) {}
    try { api[m[1]](u.query, b, function (o) { o.ok = true; out(o); }, function (msg) { out({ ok: false, error: msg }); }); } catch (e) { log(m[1] + ': ' + e.stack); out({ ok: false, error: 'Something went wrong. Try again.' }); }
  });
}).on('error', function (e) { log(e.message); process.exit(e.code === 'EADDRINUSE' ? 3 : 1); }).listen(PORT, '127.0.0.1', function () { log('ready'); mkdirp(DATA); restore(); soundBack(); });
function quit() {
  if (closing) return; closing = true; var left = 2; function done() { if (--left === 0) process.exit(0); }
  setTimeout(function () { process.exit(0); }, 45000);
  try { if (dirty) save('state.json', db); if (cur) cur.close(); } catch (e) { log(e.message); }
  restore(done); soundBack(done);
}
setInterval(function () { if (Date.now() - lastBeat > IDLE) { log('player closed'); lastBeat = Date.now() + 1e9; quit(); } }, 10000);
process.on('SIGTERM', quit); process.on('uncaughtException', function (e) { log('error ' + e.stack); });
