'use strict';

// اختبارات الأدمن: مصادقة، rate limit، طرد، حذف رسالة، kill switch.
// النص هنا حقيقي: سيرفر شغال + fetch + عملاء Socket.IO.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');
const { createAdmin } = require('../src/admin');

const ADMIN_USER = 'rania-admin';
const ADMIN_PASSWORD = 'test-password-not-real';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, label, timeout = 8000) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try { value = await check(); } catch (error) { value = false; }
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`مستنيت كتير: ${label}`);
    await sleep(25);
  }
}

// ---------- وحدة المصادقة (من غير سيرفر) ----------

function makeAdmin(overrides) {
  return createAdmin({
    config: Object.assign({
      ADMIN_USER,
      ADMIN_PASSWORD,
    }, overrides || {}),
  });
}

test('المصادقة: كلمة سر صح بتفتح جلسة، والغلط بيترفض', () => {
  const admin = makeAdmin();
  assert.strictEqual(admin.enabled, true);

  const wrong = admin.login({ username: ADMIN_USER, password: 'غلط', ip: '10.0.0.1' });
  assert.strictEqual(wrong.ok, false);
  assert.strictEqual(wrong.status, 401);

  const wrongUser = admin.login({ username: 'حد-تاني', password: ADMIN_PASSWORD, ip: '10.0.0.1' });
  assert.strictEqual(wrongUser.ok, false, 'اسم مستخدم غلط دخل!');

  const good = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.1' });
  assert.strictEqual(good.ok, true);
  assert.ok(good.token && good.token.length >= 40, 'التوكن قصير');

  const session = admin.session(good.token);
  assert.ok(session, 'الجلسة مش موجودة بعد الدخول');
  assert.strictEqual(session.user, ADMIN_USER);
  assert.ok(session.expiresAt > Date.now(), 'الجلسة منتهية من أول لحظة');
});

test('المصادقة: الخروج بيقفل الجلسة، والجلسة بتنتهي بعد المدة', async () => {
  const admin = makeAdmin({ ADMIN_SESSION_MS: 120 });
  const good = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.2' });
  assert.strictEqual(admin.logout(good.token), true);
  assert.strictEqual(admin.session(good.token), null, 'الجلسة فضلت شغالة بعد الخروج');

  const again = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.2' });
  assert.ok(admin.session(again.token));
  await sleep(160);
  assert.strictEqual(admin.session(again.token), null, 'الجلسة مخلصتش بعد المدة');
});

test('المصادقة: ٥ محاولات غلط بتقفل الـ IP، وIP تاني بيفضل شغال', () => {
  const admin = makeAdmin({ ADMIN_MAX_ATTEMPTS: 5, ADMIN_LOCKOUT_MS: 60000 });

  for (let i = 0; i < 5; i += 1) {
    const res = admin.login({ username: ADMIN_USER, password: 'غلط', ip: '10.0.0.3' });
    assert.strictEqual(res.ok, false);
  }

  const locked = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.3' });
  assert.strictEqual(locked.ok, false, 'الـ IP المقفول دخل بكلمة السر الصح');
  assert.strictEqual(locked.status, 429);
  assert.ok(locked.retryAfterMs > 0);

  const other = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.4' });
  assert.strictEqual(other.ok, true, 'قفل IP وقّف IP تاني');
});

test('المصادقة: القفل المؤقت بيفتح لوحده بعد المدة', async () => {
  const admin = makeAdmin({ ADMIN_MAX_ATTEMPTS: 2, ADMIN_LOCKOUT_MS: 120 });
  admin.login({ username: ADMIN_USER, password: 'غلط', ip: '10.0.0.5' });
  admin.login({ username: ADMIN_USER, password: 'غلط', ip: '10.0.0.5' });
  assert.strictEqual(admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.5' }).status, 429);
  await sleep(160);
  const after = admin.login({ username: ADMIN_USER, password: ADMIN_PASSWORD, ip: '10.0.0.5' });
  assert.strictEqual(after.ok, true, 'القفل مفتحش بعد المدة');
});

test('المصادقة: من غير ADMIN_USER و ADMIN_PASSWORD مفيش دخول خالص', () => {
  const admin = createAdmin({ config: { ADMIN_USER: '', ADMIN_PASSWORD: '' } });
  assert.strictEqual(admin.enabled, false);
  const res = admin.login({ username: '', password: '', ip: '10.0.0.6' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 503);
});

// ---------- سيرفر حقيقي ----------

function startServer(env) {
  const port = 3700 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const reportLog = path.join(os.tmpdir(), `khamen-admin-reports-${process.pid}-${port}.jsonl`);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({
      PORT: String(port),
      SHUFFLE: '0',
      TOTAL_ROUNDS: '2',
      ROUND_SECONDS: '1',
      ROUND_PAUSE_MS: '80',
      AUTO_START_MS: '40',
      CHAT_MAX_IN_WINDOW: '200',
      REPORT_LOG: reportLog,
    }, env || {}),
    stdio: 'ignore',
  });
  return {
    base,
    reportLog,
    child,
    stop() { child.kill('SIGTERM'); },
    async ready() {
      await waitFor(async () => {
        try { return (await fetch(`${base}/health`)).ok; } catch (error) { return false; }
      }, 'السيرفر');
      return this;
    },
  };
}

// عميل HTTP بجرة كوكيز بسيطة
function adminClient(base) {
  let cookie = '';
  const client = {
    get cookie() { return cookie; },
    async req(pathname, options) {
      const opts = options || {};
      const headers = Object.assign({}, opts.headers || {});
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + pathname, {
        method: opts.method || 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      if (setCookie.length) {
        const pair = setCookie[0].split(';')[0];
        const value = pair.slice(pair.indexOf('=') + 1);
        cookie = value ? pair : '';
      }
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch (error) { data = { raw: text }; }
      return { status: res.status, data, setCookie };
    },
    async login(password) {
      return client.req('/admin/api/login', {
        method: 'POST',
        body: { username: ADMIN_USER, password: password === undefined ? ADMIN_PASSWORD : password },
      });
    },
  };
  return client;
}

function connectPlayer(base, name, clientId) {
  const socket = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
  const player = { socket, state: null, notices: [], disconnected: false };
  socket.on('state', (s) => { player.state = s; });
  socket.on('notice', (n) => { player.notices.push(n); });
  socket.on('disconnect', () => { player.disconnected = true; });
  player.call = (event, payload) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`مفيش رد على ${event}`)), 4000);
    socket.emit(event, payload, (res) => { clearTimeout(timer); resolve(res); });
  });
  player.join = (payload) => player.call('match:find', payload || { name, clientId });
  player.ready = new Promise((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
  });
  return player;
}

test('شاشة الأدمن عبر HTTP: دخول، كوكي HttpOnly، جلسة، خروج', async (t) => {
  const server = startServer({ ADMIN_USER, ADMIN_PASSWORD });
  t.after(() => server.stop());
  await server.ready();

  // الصفحة نفسها متاحة (من غير بيانات)
  const page = await fetch(`${server.base}/admin`);
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('لوحة الأدمن'));

  // من غير جلسة: كل الأوامر مرفوضة
  const anon = adminClient(server.base);
  assert.strictEqual((await anon.req('/admin/api/overview')).status, 401);
  assert.strictEqual((await anon.req('/admin/api/reports')).status, 401);

  const client = adminClient(server.base);
  const wrong = await client.login('مش-الكلمة');
  assert.strictEqual(wrong.status, 401);
  assert.ok(wrong.data.error);

  const good = await client.login();
  assert.strictEqual(good.status, 200);
  assert.strictEqual(good.data.user, ADMIN_USER);

  const cookie = good.setCookie.join(';');
  assert.match(cookie, /HttpOnly/i, 'الكوكي مش HttpOnly');
  assert.match(cookie, /SameSite=Strict/i, 'الكوكي مش SameSite=Strict');
  assert.match(cookie, /Max-Age=43200/, 'مدة الجلسة مش ١٢ ساعة');
  assert.strictEqual(good.data.user, ADMIN_USER);

  const session = await client.req('/admin/api/session');
  assert.strictEqual(session.status, 200);
  assert.strictEqual(session.data.user, ADMIN_USER);

  const overview = await client.req('/admin/api/overview');
  assert.strictEqual(overview.status, 200);
  assert.ok(Array.isArray(overview.data.rooms));
  assert.strictEqual(overview.data.killSwitch, 'off');

  const reports = await client.req('/admin/api/reports');
  assert.strictEqual(reports.status, 200);
  assert.ok(Array.isArray(reports.data.reports));

  // طلب من مصدر تاني بيترفض
  const crossOrigin = await client.req('/admin/api/killswitch', {
    method: 'POST',
    headers: { origin: 'http://evil.example' },
    body: { mode: 'off' },
  });
  assert.strictEqual(crossOrigin.status, 403);

  const out = await client.req('/admin/api/logout', { method: 'POST' });
  assert.strictEqual(out.status, 200);
  assert.strictEqual((await client.req('/admin/api/session')).status, 401);
});

test('rate limit على الدخول: ٥ محاولات وبعدها قفل مؤقت', async (t) => {
  const server = startServer({ ADMIN_USER, ADMIN_PASSWORD });
  t.after(() => server.stop());
  await server.ready();

  const client = adminClient(server.base);
  for (let i = 0; i < 5; i += 1) {
    const res = await client.login(`غلط-${i}`);
    assert.strictEqual(res.status, 401, `المحاولة ${i + 1} مفلترتش`);
  }

  const sixth = await client.login();
  assert.strictEqual(sixth.status, 429, 'المحاولة السادسة عدّت');
  assert.ok(sixth.data.retryAfterMs > 0);
  assert.ok(sixth.data.error.includes('كتير'));

  // كلمة السر الصح مش بتفتح والقفل شغال
  const stillLocked = await client.login();
  assert.strictEqual(stillLocked.status, 429);
});

test('من غير متغيرات البيئة: الأدمن مقفول واللعبة شغالة عادي', async (t) => {
  const server = startServer({ ADMIN_USER: '', ADMIN_PASSWORD: '' });
  t.after(() => server.stop());
  await server.ready();

  const health = await (await fetch(`${server.base}/health`)).json();
  assert.strictEqual(health.ok, true, 'اللعبة اتأثرت بإعدادات الأدمن');
  assert.strictEqual(health.adminConfigured, false);

  const client = adminClient(server.base);
  const res = await client.login();
  assert.strictEqual(res.status, 503);
  assert.strictEqual((await client.req('/admin/api/overview')).status, 401);
});

test('الطرد: اللاعب بيتشال ومش بيرجع بنفس الاسم على طول', async (t) => {
  const server = startServer({
    ADMIN_USER,
    ADMIN_PASSWORD,
    KICK_TTL_MS: '400',
    AUTO_START_MS: '5000',
  });
  t.after(() => server.stop());
  await server.ready();

  const admin = adminClient(server.base);
  assert.strictEqual((await admin.login()).status, 200);

  const player = connectPlayer(server.base, 'كريم', 'client-kick-1');
  await player.ready;
  assert.strictEqual((await player.join()).ok, true);
  await waitFor(() => player.state && player.state.players.length === 1, 'اللاعب دخل');

  const overview = await admin.req('/admin/api/overview');
  const room = overview.data.rooms[0];
  assert.ok(room, 'الأوضة مش ظاهرة في اللوحة');
  assert.strictEqual(room.players[0].name, 'كريم');

  const kicked = await admin.req('/admin/api/kick', {
    method: 'POST',
    body: { roomCode: room.code, playerId: room.players[0].id },
  });
  assert.strictEqual(kicked.status, 200);
  assert.strictEqual(kicked.data.ok, true);

  await waitFor(() => player.disconnected, 'اللاعب اتقطع');

  // نفس المعرّف ونفس الاسم: ممنوع
  const back = connectPlayer(server.base, 'كريم', 'client-kick-1');
  await back.ready;
  const denied = await back.join();
  assert.strictEqual(denied.ok, false, 'اللاعب المطرود رجع بنفس المعرّف');
  assert.ok(denied.error.includes('متطرد'));
  back.socket.close();

  // نفس الاسم بمعرّف جديد: ممنوع كمان
  const sameName = connectPlayer(server.base, 'كريم', 'client-kick-2');
  await sameName.ready;
  const deniedName = await sameName.join();
  assert.strictEqual(deniedName.ok, false, 'نفس الاسم رجع بمعرّف جديد');
  sameName.socket.close();

  // اسم تاني ومعرّف جديد: مسموح
  const other = connectPlayer(server.base, 'نور', 'client-kick-3');
  await other.ready;
  assert.strictEqual((await other.join()).ok, true, 'لاعب عادي اتمنع بالغلط');
  other.socket.close();

  // بعد ما مدة الطرد تخلص، الاسم يرجع
  await sleep(500);
  const later = connectPlayer(server.base, 'كريم', 'client-kick-4');
  await later.ready;
  const allowed = await later.join();
  assert.strictEqual(allowed.ok, true, 'الطرد فضل شغال بعد المدة');
  later.socket.close();
});

test('حذف رسالة من شاشة الأدمن بتشيلها من الشات', async (t) => {
  const server = startServer({ ADMIN_USER, ADMIN_PASSWORD, AUTO_START_MS: '5000' });
  t.after(() => server.stop());
  await server.ready();

  const admin = adminClient(server.base);
  await admin.login();

  const a = connectPlayer(server.base, 'سلمى', 'client-del-1');
  const b = connectPlayer(server.base, 'ماجي', 'client-del-2');
  await Promise.all([a.ready, b.ready]);
  await a.join();
  await b.join();
  await waitFor(() => a.state && a.state.players.length === 2, 'اللاعبين دخلوا');

  b.socket.emit('chat:guess', 'فول مدمس');
  const message = await waitFor(
    () => a.state && a.state.chat.find((m) => m.text === 'فول مدمس'),
    'الرسالة وصلت',
  );

  const overview = await admin.req('/admin/api/overview');
  const room = overview.data.rooms.find((r) => r.messages.some((m) => m.id === message.id));
  assert.ok(room, 'الرسالة مش ظاهرة في اللوحة');

  const removed = await admin.req('/admin/api/messages/delete', {
    method: 'POST',
    body: { roomCode: room.code, messageId: message.id },
  });
  assert.strictEqual(removed.status, 200);
  assert.strictEqual(removed.data.message.text, 'فول مدمس');

  await waitFor(() => a.state && !a.state.chat.some((m) => m.id === message.id), 'الرسالة اتشالت للاعبين');

  // رسالة مش موجودة بترجع 404 مفهوم
  const missing = await admin.req('/admin/api/messages/delete', {
    method: 'POST',
    body: { roomCode: room.code, messageId: 'm-مش-موجود' },
  });
  assert.strictEqual(missing.status, 404);

  a.socket.close();
  b.socket.close();
});

test('kill switch: قفل الدخول وبعدين الرجوع', async (t) => {
  const server = startServer({ ADMIN_USER, ADMIN_PASSWORD, AUTO_START_MS: '5000' });
  t.after(() => server.stop());
  await server.ready();

  const admin = adminClient(server.base);
  await admin.login();

  const first = connectPlayer(server.base, 'سلمى', 'client-kill-1');
  await first.ready;
  assert.strictEqual((await first.join()).ok, true);

  const closed = await admin.req('/admin/api/killswitch', { method: 'POST', body: { mode: 'entry' } });
  assert.strictEqual(closed.status, 200);

  const blocked = connectPlayer(server.base, 'كريم', 'client-kill-2');
  await blocked.ready;
  const denied = await blocked.join();
  assert.strictEqual(denied.ok, false, 'الدخول فضل مفتوح والـ kill switch شغال');
  assert.ok(denied.error.includes('مقفول'));
  blocked.socket.close();

  await admin.req('/admin/api/killswitch', { method: 'POST', body: { mode: 'off' } });
  const opened = connectPlayer(server.base, 'كريم', 'client-kill-3');
  await opened.ready;
  assert.strictEqual((await opened.join()).ok, true, 'الدخول مفتحش بعد ما رجّعنا الوضع');
  opened.socket.close();

  // وضع مش معروف بيترفض
  const bad = await admin.req('/admin/api/killswitch', { method: 'POST', body: { mode: '؟' } });
  assert.strictEqual(bad.status, 400);

  first.socket.close();
});

test('kill switch كامل: اللعب بيقف والجولات مش بتتحرك', async (t) => {
  const server = startServer({
    ADMIN_USER,
    ADMIN_PASSWORD,
    ROUND_SECONDS: '1',
    AUTO_START_MS: '40',
  });
  t.after(() => server.stop());
  await server.ready();

  const admin = adminClient(server.base);
  await admin.login();

  const a = connectPlayer(server.base, 'سلمى', 'client-freeze-1');
  const b = connectPlayer(server.base, 'كريم', 'client-freeze-2');
  await Promise.all([a.ready, b.ready]);
  await a.join();
  await b.join();
  await waitFor(() => a.state && a.state.phase === 'playing', 'اللعبة بدأت');

  const stopped = await admin.req('/admin/api/killswitch', { method: 'POST', body: { mode: 'full' } });
  assert.strictEqual(stopped.status, 200);

  await waitFor(() => a.state && a.state.paused === true, 'اللاعبين عرفوا إن اللعب واقف');

  // الجولة مدتها ثانية واحدة: لو التايمر شغال كانت خلصت
  const roundIndex = a.state.roundIndex;
  await sleep(1400);
  assert.strictEqual(a.state.phase, 'playing', 'الجولة خلصت واللعب واقف');
  assert.strictEqual(a.state.roundIndex, roundIndex);

  // التخمين الصح واللعب واقف مش بياخد الجولة
  b.socket.emit('chat:guess', 'أي كلام');
  await sleep(120);
  assert.strictEqual(a.state.winner, null, 'حد كسب جولة واللعب واقف');

  const resumed = await admin.req('/admin/api/killswitch', { method: 'POST', body: { mode: 'off' } });
  assert.strictEqual(resumed.status, 200);
  await waitFor(() => a.state && a.state.paused === false, 'اللعب رجع');

  // الوقت اللي فاضل بيرجع يعدّي عادي
  await waitFor(() => a.state && a.state.phase !== 'playing', 'الجولة كمّلت بعد الرجوع', 6000);

  a.socket.close();
  b.socket.close();
});

test('لوج البلاغات بيظهر في شاشة الأدمن', async (t) => {
  const server = startServer({ ADMIN_USER, ADMIN_PASSWORD, AUTO_START_MS: '5000' });
  t.after(() => server.stop());
  await server.ready();

  const admin = adminClient(server.base);
  await admin.login();

  const a = connectPlayer(server.base, 'سلمى', 'client-rep-1');
  const b = connectPlayer(server.base, 'كريم', 'client-rep-2');
  await Promise.all([a.ready, b.ready]);
  await a.join();
  await b.join();
  await waitFor(() => a.state && a.state.players.length === 2, 'اللاعبين دخلوا');

  b.socket.emit('chat:guess', 'رسالة هتبلغ عنها');
  const message = await waitFor(
    () => a.state && a.state.chat.find((m) => m.text === 'رسالة هتبلغ عنها'),
    'الرسالة وصلت',
  );

  const report = await a.call('chat:report', { messageId: message.id });
  assert.strictEqual(report.ok, true);
  await waitFor(() => fs.existsSync(server.reportLog), 'ملف البلاغات');

  const reports = await admin.req('/admin/api/reports');
  assert.strictEqual(reports.status, 200);
  assert.strictEqual(reports.data.total, 1);
  const entry = reports.data.reports[0];
  assert.strictEqual(entry.reporter, 'سلمى');
  assert.strictEqual(entry.target, 'كريم');
  assert.strictEqual(entry.text, 'رسالة هتبلغ عنها');
  assert.ok(entry.at && entry.room);

  a.socket.close();
  b.socket.close();
  fs.rmSync(server.reportLog, { force: true });
});
