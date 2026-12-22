// Minimal read-only SMB 2.0.2 client. ES5, because the TV runs Node 0.12.
'use strict';
var net = require('net'), crypto = require('crypto');
var MAXREAD = 65536;

function u16(s) { return new Buffer(s, 'ucs2'); }
function hmac(k, d) { return crypto.createHmac('md5', k).update(d).digest(); }
function w64(b, n, o) { b.writeUInt32LE(n % 4294967296, o); b.writeUInt32LE(Math.floor(n / 4294967296), o + 4); }
function r64(b, o) { return b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296; }
function zeros(n) { var b = new Buffer(n); b.fill(0); return b; }
function err(st, what) {
  var names = { 0xC000006D: 'Wrong user name or password', 0xC0000022: 'Access denied', 0xC00000CC: 'No shared folder with that name', 0xC0000034: 'File not found', 0xC000003A: 'Folder not found' };
  var e = new Error(names[st] || (what + ' failed (0x' + st.toString(16) + ')')); e.status = st; return e;
}

function Client(cfg) {
  this.cfg = cfg; this.sock = null; this.ready = false; this.waiting = {}; this.queue = [];
  this.mid = 0; this.credits = 1; this.sid = zeros(8); this.tid = 0; this.rx = []; this.rxLen = 0; this.cbs = null; this.sign = null;
}
Client.prototype.connect = function (cb) {
  var self = this;
  if (this.ready) return cb();
  if (this.cbs) return this.cbs.push(cb);
  this.cbs = [cb];
  function done(e) {
    var c = self.cbs || []; self.cbs = null;
    if (e) self.drop(e); else self.ready = true;
    c.forEach(function (f) { f(e); });
  }
  var s = this.sock = net.connect(this.cfg.port || 445, this.cfg.host);
  s.setNoDelay(true); s.setTimeout(15000);
  s.on('timeout', function () { if (Object.keys(self.waiting).length || self.cbs) s.destroy(new Error('The media server stopped answering')); });
  s.on('data', function (d) { self.onData(d); });
  s.on('error', function (e) { self.lastErr = e; });
  s.on('close', function () {
    if (self.sock !== s) return;
    var e = self.lastErr || new Error('The media server closed the connection'); self.lastErr = null;
    if (e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT') e = new Error("Can't reach the media server at " + self.cfg.host);
    if (self.cbs) done(e); else self.drop(e);
  });
  s.on('connect', function () { self.handshake(done); });
};
Client.prototype.drop = function (e) {
  var w = this.waiting, q = this.queue, s = this.sock;
  this.sock = null; this.ready = false; this.waiting = {}; this.queue = []; this.mid = 0; this.credits = 1;
  this.sid = zeros(8); this.tid = 0; this.rx = []; this.rxLen = 0; this.sign = null;
  if (s) s.destroy();
  Object.keys(w).forEach(function (k) { w[k](e); });
  q.forEach(function (r) { r.cb(e); });
};
Client.prototype.onData = function (d) {
  this.rx.push(d); this.rxLen += d.length;
  while (this.rxLen >= 4) {
    if (this.rx[0].length < 4) this.rx = [Buffer.concat(this.rx, this.rxLen)];
    var n = this.rx[0].readUInt32BE(0) & 0xffffff;
    if (this.rxLen < n + 4) return;
    var all = this.rx.length > 1 ? Buffer.concat(this.rx, this.rxLen) : this.rx[0];
    var m = all.slice(4, 4 + n), rest = all.slice(4 + n);
    this.rx = rest.length ? [rest] : []; this.rxLen = rest.length;
    if (n < 64) continue;
    this.credits += m.readUInt16LE(14);
    var st = m.readUInt32LE(8), id = r64(m, 24), cb = this.waiting[id];
    if (st === 0x103 && (m.readUInt32LE(16) & 2)) { this.pump(); continue; }
    delete this.waiting[id];
    if (cb) cb(null, st, m);
    this.pump();
  }
};
Client.prototype.send = function (cmd, body, cb) { this.queue.push({ cmd: cmd, body: body, cb: cb }); this.pump(); };
Client.prototype.pump = function () {
  while (this.queue.length && this.credits > 0 && this.sock) {
    var r = this.queue.shift(), h = zeros(68), id = this.mid++;
    this.credits--;
    h.writeUInt32BE(64 + r.body.length, 0);
    h.writeUInt32BE(0xFE534D42, 4); h.writeUInt16LE(64, 8); h.writeUInt16LE(r.cmd, 16); h.writeUInt16LE(32, 18);
    w64(h, id, 28); h.writeUInt32LE(0xFEFF, 36); h.writeUInt32LE(this.tid, 40); this.sid.copy(h, 44);
    var pkt = Buffer.concat([h, r.body]);
    if (this.sign) {
      pkt.writeUInt32LE(8, 20);
      crypto.createHmac('sha256', this.sign).update(pkt.slice(4)).digest().copy(pkt, 52, 0, 16);
    }
    this.waiting[id] = r.cb; this.sock.write(pkt);
  }
};
Client.prototype.handshake = function (done) {
  var self = this, c = this.cfg, b = zeros(38), mustSign = false;
  b.writeUInt16LE(36, 0); b.writeUInt16LE(1, 2); b.writeUInt16LE(1, 4); crypto.randomBytes(16).copy(b, 12); b.writeUInt16LE(0x0202, 36);
  this.send(0, b, function (e, st, m) {
    if (e) return done(e); if (st) return done(err(st, 'Connecting'));
    mustSign = !!(m.readUInt16LE(66) & 2);
    var t1 = zeros(32); t1.write('NTLMSSP\0', 0, 'binary'); t1.writeUInt32LE(1, 8); t1.writeUInt32LE(0x20088215, 12);
    setup(t1, function (e, st, m) {
      if (e) return done(e); if (st !== 0xC0000016) return done(err(st, 'Signing in'));
      m.copy(self.sid, 0, 40, 48);
      var o = m.readUInt16LE(68), t2 = m.slice(o, o + m.readUInt16LE(70));
      var chal = t2.slice(24, 32), tl = t2.readUInt16LE(40), to = t2.readUInt32LE(44), info = t2.slice(to, to + tl);
      var user = c.user || 'guest', dom = u16(c.domain || 'WORKGROUP');
      var nt = crypto.createHash('md4').update(u16(c.pass || '')).digest();
      var key = hmac(nt, Buffer.concat([u16(user.toUpperCase()), dom]));
      var time = zeros(8); w64(time, (Date.now() + 11644473600000) * 10000, 0);
      var blob = Buffer.concat([new Buffer([1, 1, 0, 0, 0, 0, 0, 0]), time, crypto.randomBytes(8), zeros(4), info, zeros(4)]);
      var proof = hmac(key, Buffer.concat([chal, blob]));
      var parts = [zeros(24), Buffer.concat([proof, blob]), dom, u16(user), u16('TV'), zeros(0)];
      var h = zeros(64), off = 64; h.write('NTLMSSP\0', 0, 'binary'); h.writeUInt32LE(3, 8);
      [12, 20, 28, 36, 44, 52].forEach(function (p, i) { h.writeUInt16LE(parts[i].length, p); h.writeUInt16LE(parts[i].length, p + 2); h.writeUInt32LE(off, p + 4); off += parts[i].length; });
      h.writeUInt32LE(0x20088215, 60);
      setup(Buffer.concat([h].concat(parts)), function (e, st, m) {
        if (e) return done(e); if (st) return done(err(st, 'Signing in'));
        self.guest = !!(m.readUInt16LE(66) & 3);
        if (mustSign && !self.guest) self.sign = hmac(key, proof);
        var path = u16('\\\\' + c.host + '\\' + c.share), t = zeros(8);
        t.writeUInt16LE(9, 0); t.writeUInt16LE(72, 4); t.writeUInt16LE(path.length, 6);
        self.send(3, Buffer.concat([t, path]), function (e, st, m) {
          if (e) return done(e); if (st) return done(err(st, 'Opening the share'));
          self.tid = m.readUInt32LE(36); done();
        });
      });
    });
  });
  function setup(tok, cb) {
    var b = zeros(24); b.writeUInt16LE(25, 0); b[3] = 1; b.writeUInt16LE(88, 12); b.writeUInt16LE(tok.length, 14);
    self.send(1, Buffer.concat([b, tok]), cb);
  }
};
Client.prototype.open = function (path, dir, cb) {
  var self = this;
  this.connect(function (e) {
    if (e) return cb(e);
    var name = u16(path.replace(/\//g, '\\').replace(/^\\+|\\+$/g, '')), b = zeros(56);
    b.writeUInt16LE(57, 0); b.writeUInt32LE(2, 4); b.writeUInt32LE(0x00120089, 24); b.writeUInt32LE(7, 32); b.writeUInt32LE(1, 36);
    b.writeUInt32LE(dir ? 1 : 0x40, 40); b.writeUInt16LE(120, 44); b.writeUInt16LE(name.length, 46);
    self.send(5, Buffer.concat([b, name.length ? name : zeros(1)]), function (e, st, m) {
      if (e) return cb(e); if (st) return cb(err(st, 'Opening'));
      cb(null, { id: new Buffer(m.slice(128, 144)), size: r64(m, 112), mtime: Math.floor(r64(m, 88) / 10000 - 11644473600000), sock: self.sock });
    });
  });
};
Client.prototype.close = function (f) {
  if (!f || f.sock !== this.sock || !this.sock) return;
  var b = zeros(24); b.writeUInt16LE(24, 0); f.id.copy(b, 8); this.send(6, b, function () {});
};
Client.prototype.list = function (path, cb) {
  var self = this, out = [];
  this.open(path, true, function (e, f) {
    if (e) return cb(e);
    (function more(first) {
      var b = zeros(32), p = u16('*'); b.writeUInt16LE(33, 0); b[2] = 1; b[3] = first ? 1 : 0; f.id.copy(b, 8);
      b.writeUInt16LE(96, 24); b.writeUInt16LE(p.length, 26); b.writeUInt32LE(MAXREAD, 28);
      self.send(14, Buffer.concat([b, p]), function (e, st, m) {
        if (e) return cb(e);
        if (st === 0x80000006) { self.close(f); return cb(null, out); }
        if (st) { self.close(f); return cb(err(st, 'Listing')); }
        var o = m.readUInt16LE(66), n;
        do {
          n = m.readUInt32LE(o);
          var name = m.toString('ucs2', o + 64, o + 64 + m.readUInt32LE(o + 60)), at = m.readUInt32LE(o + 56);
          if (name[0] !== '.' && name[0] !== '$' && !(at & 6)) out.push({ name: name, dir: !!(at & 16), size: r64(m, o + 40), mtime: Math.floor(r64(m, o + 24) / 10000 - 11644473600000) });
          o += n;
        } while (n);
        more(false);
      });
    })(true);
  });
};
// Reads a byte range with several requests in flight, which is what makes a 64 KB protocol limit fast.
Client.prototype.read = function (f, off, len, cb) {
  var out = new Buffer(len), left = 0, failed = false, self = this, p;
  if (f.sock !== this.sock || !this.sock) return cb(new Error('stale'));
  function one(pos, n) {
    left++;
    var b = zeros(49); b.writeUInt16LE(49, 0); b[2] = 0x50; b.writeUInt32LE(n, 4); w64(b, off + pos, 8); f.id.copy(b, 16);
    self.send(8, b, function (e, st, m) {
      if (failed) return;
      if (e || st) { failed = true; return cb(e || err(st, 'Reading')); }
      var d = m[66], got = m.readUInt32LE(68); m.copy(out, pos, d, d + got);
      if (!got) { failed = true; return cb(new Error('The file is shorter than expected')); }
      if (got < n) one(pos + got, n - got);
      if (--left === 0) cb(null, out);
    });
  }
  for (p = 0; p < len; p += MAXREAD) one(p, Math.min(MAXREAD, len - p));
  if (!len) cb(null, out);
};
module.exports = Client;
