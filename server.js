'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const config = require('./src/config');
const { Rooms } = require('./src/rooms');
const { createAdmin } = require('./src/admin');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const rooms = new Rooms({ io, config });
const admin = createAdmin({ config });

// ورا بروكسي الاستضافة: عشان req.ip يبقى صح والكوكي يتحسب Secure
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- أدوات الكوكيز (من غير أي مكتبة زيادة) ----------

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 1) return;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) return;
    out[name] = decodeURIComponent(value);
  });
  return out;
}

function tokenOf(req) {
  return parseCookies(req.headers.cookie)[admin.cookieName] || null;
}

function isSecure(req) {
  return req.secure || config.ADMIN_COOKIE_SECURE === true;
}

function sessionCookie(req, token) {
  const parts = [
    `${admin.cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(admin.sessionTtlMs / 1000)}`,
  ];
  if (isSecure(req)) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie() {
  return `${admin.cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

// كل أوامر الأدمن بتتأكد على السيرفر: الجلسة من الكوكي، والـ Origin لازم يطابق.
function requireAdmin(req, res, next) {
  const session = admin.session(tokenOf(req));
  if (!session) {
    res.status(401).json({ ok: false, error: 'محتاج تسجيل دخول الأدمن' });
    return;
  }
  req.admin = session;
  next();
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // طلب من غير Origin (curl/اختبار) — الجلسة نفسها هي الحماية
  try {
    return new URL(origin).host === req.headers.host;
  } catch (error) {
    return false;
  }
}

function requireSameOrigin(req, res, next) {
  if (!sameOrigin(req)) {
    res.status(403).json({ ok: false, error: 'الطلب جاي من مصدر تاني' });
    return;
  }
  next();
}

function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// ---------- شاشة الأدمن ----------

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.post('/admin/api/login', requireSameOrigin, (req, res) => {
  const body = req.body || {};
  const result = admin.login({
    username: body.username,
    password: body.password,
    ip: clientIp(req),
  });

  if (!result.ok) {
    if (result.retryAfterMs) {
      res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
    }
    res.status(result.status || 401).json({
      ok: false,
      error: result.error,
      retryAfterMs: result.retryAfterMs || 0,
    });
    return;
  }

  res.setHeader('Set-Cookie', sessionCookie(req, result.token));
  res.json({ ok: true, user: result.user, expiresAt: new Date(result.expiresAt).toISOString() });
});

app.post('/admin/api/logout', requireSameOrigin, (req, res) => {
  admin.logout(tokenOf(req));
  res.setHeader('Set-Cookie', clearCookie());
  res.json({ ok: true });
});

app.get('/admin/api/session', (req, res) => {
  const session = admin.session(tokenOf(req));
  if (!session) {
    res.status(401).json({ ok: false, error: 'مفيش جلسة' });
    return;
  }
  res.json({
    ok: true,
    user: session.user,
    expiresAt: new Date(session.expiresAt).toISOString(),
    killSwitch: rooms.killSwitch,
  });
});

app.get('/admin/api/overview', requireAdmin, (req, res) => {
  const totals = rooms.totals();
  res.json({
    ok: true,
    now: new Date().toISOString(),
    admin: { user: req.admin.user, expiresAt: new Date(req.admin.expiresAt).toISOString() },
    killSwitch: rooms.killSwitch,
    totals,
    rooms: rooms.adminRooms(),
  });
});

app.post('/admin/api/kick', requireSameOrigin, requireAdmin, (req, res) => {
  const body = req.body || {};
  const result = rooms.kick({ roomCode: body.roomCode, playerId: body.playerId });
  res.status(result.ok ? 200 : 404).json(result);
});

app.post('/admin/api/messages/delete', requireSameOrigin, requireAdmin, (req, res) => {
  const body = req.body || {};
  const result = rooms.deleteMessage({ roomCode: body.roomCode, messageId: body.messageId });
  res.status(result.ok ? 200 : 404).json(result);
});

app.post('/admin/api/killswitch', requireSameOrigin, requireAdmin, (req, res) => {
  const body = req.body || {};
  const result = rooms.setKillSwitch(body.mode);
  res.status(result.ok ? 200 : 400).json(result);
});

// لوج البلاغات: آخر البلاغات الأول
function readReports(limit) {
  const file = config.REPORT_LOG;
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`[admin] مقدرتش أقرا ${file}: ${error.message}`);
      return { file, total: 0, invalid: 0, reports: [], error: error.message };
    }
    return { file, total: 0, invalid: 0, reports: [] };
  }

  const lines = raw.split('\n').filter((line) => line.trim());
  const parsed = [];
  let invalid = 0;
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      parsed.push({
        at: entry.at || null,
        room: entry.room || null,
        round: entry.round == null ? null : entry.round,
        reporter: entry.reporter || null,
        target: entry.target || null,
        messageId: entry.messageId || null,
        text: entry.text || '',
      });
    } catch (error) {
      invalid += 1;
    }
  }
  parsed.reverse();
  return { file, total: parsed.length, invalid, reports: parsed.slice(0, limit) };
}

app.get('/admin/api/reports', requireAdmin, (req, res) => {
  const wanted = Number(req.query.limit);
  const limit = Math.min(500, Math.max(1, Number.isFinite(wanted) ? Math.floor(wanted) : 200));
  const data = readReports(limit);
  res.json({ ok: true, ...data });
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    rooms: rooms.size(),
    adminConfigured: admin.enabled,
    killSwitch: rooms.killSwitch,
  });
});

// أخطاء JSON والطلبات الغلط بترجع JSON مفهوم بدل صفحة HTML
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error && (error.status || error.statusCode) ? error.status || error.statusCode : 500;
  if (status >= 500) console.error(`[server] ${error && error.stack ? error.stack : error}`);
  res.status(status).json({ ok: false, error: status >= 500 ? 'حصلت مشكلة في السيرفر' : 'طلب غير صالح' });
});

// ---------- Socket.IO ----------

// بيقبل الشكلين: emit('event', cb) و emit('event', payload, cb)
const ackOf = (args) => args.find((arg) => typeof arg === 'function');
const payloadOf = (args) => {
  const first = args[0];
  return first && typeof first === 'object' && typeof first !== 'function' ? first : {};
};

io.on('connection', (socket) => {
  // الدخول للعب العام — مفيش كود أوضة
  socket.on('match:find', (...args) => rooms.match(socket, payloadOf(args), ackOf(args)));

  socket.on('chat:guess', (text) => rooms.guess(socket, text));
  socket.on('chat:report', (...args) => rooms.report(socket, payloadOf(args), ackOf(args)));
  socket.on('player:block', (...args) => rooms.block(socket, payloadOf(args), ackOf(args)));
  socket.on('game:again', (...args) => rooms.again(socket, ackOf(args)));

  socket.on('disconnect', () => rooms.disconnect(socket));
});

if (require.main === module) {
  server.listen(config.PORT, () => {
    console.log(`خمّن المثل شغالة على http://localhost:${config.PORT}`);
    if (!admin.enabled) {
      console.log('ملحوظة: شاشة الأدمن مقفولة — حط ADMIN_USER و ADMIN_PASSWORD في البيئة عشان تفتحها.');
    }
  });
}

module.exports = { app, server, io, rooms, admin };
