// Reads tracks, chapters and text subtitles from Matroska files. ES5 for Node 0.12.
'use strict';
var zlib = require('zlib');
function vint(b, p, keep) {
  if (p >= b.length) return null;
  var f = b[p], n = 1, m = 0x80; while (n <= 8 && !(f & m)) { n++; m >>= 1; }
  if (n > 8 || p + n > b.length) return null;
  var v = keep ? f : f & (m - 1), ones = (f & (m - 1)) === m - 1;
  for (var i = 1; i < n; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 255) ones = false; }
  return { v: !keep && ones ? -1 : v, n: n };
}
function el(b, p) { var i = vint(b, p, true); if (!i) return null; var s = vint(b, p + i.n, false); return s ? { id: i.v, size: s.v, head: i.n + s.n, data: p + i.n + s.n } : null; }
function uint(b, e) { var v = 0; for (var i = 0; i < e.size; i++) v = v * 256 + b[e.data + i]; return v; }
function str(b, e) { return b.toString('utf8', e.data, e.data + e.size).replace(/\0+$/, ''); }
function each(b, from, to, fn) { var p = from, e; while (p < to && (e = el(b, p))) { if (e.size < 0 || e.data + e.size > b.length) return; fn(e); p = e.data + e.size; } }

function chapters(b, e) {
  var out = [];
  each(b, e.data, e.data + e.size, function (ed) { if (ed.id === 0x45B9) each(b, ed.data, ed.data + ed.size, function (at) {
    if (at.id !== 0xB6) return; var c = { t: 0, name: '' };
    each(b, at.data, at.data + at.size, function (x) { if (x.id === 0x91) c.t = uint(b, x) / 1e9; if (x.id === 0x80) each(b, x.data, x.data + x.size, function (y) { if (y.id === 0x85 && !c.name) c.name = str(b, y); }); });
    out.push(c);
  }); });
  return out.sort(function (a, b) { return a.t - b.t; });
}
function head(b) {
  var r = { scale: 1e6, duration: 0, tracks: [], chapters: [], seek: {}, base: 0, first: 0 }, e = el(b, 0);
  if (!e || e.id !== 0x1A45DFA3) return null;
  e = el(b, e.data + e.size); if (!e || e.id !== 0x18538067) return null;
  var p = r.base = e.data;
  while ((e = el(b, p))) {
    if (e.id === 0x1F43B675) { r.first = p; break; }
    if (e.size < 0 || e.data + e.size > b.length) break;
    if (e.id === 0x1549A966) each(b, e.data, e.data + e.size, function (x) {
      if (x.id === 0x2AD7B1) r.scale = uint(b, x);
      if (x.id === 0x4489) r.duration = x.size === 4 ? b.readFloatBE(x.data) : b.readDoubleBE(x.data);
    });
    if (e.id === 0x1654AE6B) each(b, e.data, e.data + e.size, function (t) { if (t.id === 0xAE) r.tracks.push(track(b, t)); });
    if (e.id === 0x1043A770) r.chapters = chapters(b, e);
    if (e.id === 0x114D9B74) each(b, e.data, e.data + e.size, function (s) {
      var id = 0, pos = 0; each(b, s.data, s.data + s.size, function (x) { if (x.id === 0x53AB) id = uint(b, x); if (x.id === 0x53AC) pos = uint(b, x); }); r.seek[id] = pos;
    });
    p = e.data + e.size;
  }
  r.duration = r.duration * r.scale / 1e9;
  return r;
}
function track(b, t) {
  var o = { n: 0, type: 0, codec: '', lang: 'eng', name: '', def: true, forced: false };
  each(b, t.data, t.data + t.size, function (x) {
    if (x.id === 0xD7) o.n = uint(b, x); if (x.id === 0x83) o.type = uint(b, x); if (x.id === 0x86) o.codec = str(b, x);
    if (x.id === 0x22B59C) o.lang = str(b, x); if (x.id === 0x536E) o.name = str(b, x); if (x.id === 0x88) o.def = !!uint(b, x); if (x.id === 0x55AA) o.forced = !!uint(b, x);
    if (x.id === 0xE1) each(b, x.data, x.data + x.size, function (y) { if (y.id === 0x9F) o.ch = uint(b, y); });
    if (x.id === 0xE0) each(b, x.data, x.data + x.size, function (y) { if (y.id === 0xB0) o.w = uint(b, y); if (y.id === 0xBA) o.h = uint(b, y); });
    if (x.id === 0x6D80) each(b, x.data, x.data + x.size, function (y) { if (y.id === 0x6240) each(b, y.data, y.data + y.size, function (z) { if (z.id === 0x5034) { o.comp = 0; each(b, z.data, z.data + z.size, function (q) {
      if (q.id === 0x4254) o.comp = uint(b, q); if (q.id === 0x4255) o.strip = new Buffer(b.slice(q.data, q.data + q.size)); }); } }); });
  });
  return o;
}
// Feeds on consecutive file pieces and collects text subtitle lines as they pass by.
function Scanner(h) {
  this.h = h; this.subs = {}; this.cues = {}; this.pos = -1; this.carry = null; this.ts = 0; this.last = null; var s = this;
  h.tracks.forEach(function (t) { if (t.type === 17 && /^S_TEXT/.test(t.codec)) { s.subs[t.n] = t; s.cues[t.n] = {}; } });
  this.any = Object.keys(this.subs).length > 0;
}
Scanner.prototype.feed = function (off, buf) {
  var b = buf, start = off, p, e, i;
  if (this.carry && this.carry.off + this.carry.b.length === off) { b = Buffer.concat([this.carry.b, buf]); start = this.carry.off; }
  this.carry = null;
  if (this.pos >= start && this.pos < start + b.length) p = this.pos - start;
  else if (this.pos >= start + b.length && this.end === off) { this.end = off + buf.length; return; }
  else { // not continuous: find the next cluster
    for (p = -1, i = 0; i < b.length - 16; i++) if (b[i] === 0x1F && b[i + 1] === 0x43 && b[i + 2] === 0xB6 && b[i + 3] === 0x75) { e = el(b, i); if (e && (b[e.data] === 0xE7 || b[e.data] === 0xBF)) { p = i; break; } }
    if (p < 0) { this.pos = -1; this.end = off + buf.length; return; }
  }
  this.end = off + buf.length;
  while (p < b.length) {
    e = el(b, p); if (!e) break;
    if (e.id === 0x1F43B675 || e.id === 0xA0) { p = e.data; if (e.id === 0xA0) this.last = null; continue; }
    if (e.size < 0) { p = b.length; this.pos = -1; return; }
    if (e.id === 0xE7 || e.id === 0x9B) {
      if (e.data + e.size > b.length) break;
      if (e.id === 0xE7) this.ts = uint(b, e); else if (this.last) { this.last.e = this.last.s + uint(b, e) * this.h.scale / 1e9; this.last = null; }
    } else if (e.id === 0xA3 || e.id === 0xA1) {
      var tn = vint(b, e.data, false); if (!tn) break;
      if (this.subs[tn.v]) { if (e.data + e.size > b.length) break; this.cue(b, e, tn); }
    }
    p = e.data + e.size;
  }
  this.pos = start + p;
  if (p < b.length) this.carry = { off: start + p, b: new Buffer(b.slice(p)) };
};
Scanner.prototype.cue = function (b, e, tn) {
  var t = this.subs[tn.v], q = e.data + tn.n, s = (this.ts + b.readInt16BE(q)) * this.h.scale / 1e9, d = b.slice(q + 3, e.data + e.size), x;
  if (t.comp === 0) { try { d = zlib.inflateSync(d); } catch (z) { return; } } else if (t.comp === 3 && t.strip) d = Buffer.concat([t.strip, d]);
  x = d.toString('utf8'); if (/ASS|SSA/.test(t.codec)) x = x.split(',').slice(8).join(',');
  x = clean(x); if (!x) return;
  this.last = this.cues[tn.v][Math.round(s * 1000)] = { s: s, e: s + 4, x: x };
};
function clean(x) { return x.replace(/\{[^}]*\}/g, '').replace(/\\N|\\n/g, '\n').replace(/<[^>]+>/g, '').replace(/\r/g, '').trim(); }
function srt(buf) {
  var x = buf[0] === 0xFF && buf[1] === 0xFE ? buf.toString('ucs2') : buf.toString('utf8'); if (x.indexOf('\ufffd') >= 0) x = buf.toString('binary');
  function t(a) { var m = /(?:(\d+):)?(\d+):(\d+)[,.](\d+)/.exec(a); return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +('0.' + m[4]) : 0; }
  return x.replace(/\r/g, '').split(/\n\n+/).map(function (k) { var m = /([\d:.,]+)\s*-->\s*([\d:.,]+)[^\n]*\n([\s\S]+)/.exec(k); return m && { s: t(m[1]), e: t(m[2]), x: clean(m[3]) }; }).filter(Boolean);
}
module.exports = { head: head, chapters: chapters, el: el, Scanner: Scanner, srt: srt };
