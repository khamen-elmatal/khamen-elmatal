'use strict';

// اختبار تكامل حقيقي: سيرفر شغال + عملاء Socket.IO (من غير متصفح).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');
const proverbs = require('../proverbs.json');

const PORT = 3400 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const REPORT_LOG = path.join(os.tmpdir(), `khamen-server-reports-${process.pid}.jsonl`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, label, timeout = 10000) {
  const started = Date.now();
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`مستنيت كتير: ${label}`);
    await sleep(40);
  }
}

function connect() {
  const socket = io(BASE, { transports: ['websocket'], forceNew: true, reconnectionDelay: 200 });
  const client = { socket, state: null, notices: [] };
  socket.on('state', (s) => { client.state = s; });
  socket.on('notice', (n) => { client.notices.push(n); });
  client.call = (event, payload) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`مفيش رد على ${event}`)), 5000);
      socket.emit(event, payload, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
    });
  return client;
}

test('اللعب العام عبر Socket.IO: مطابقة تلقائية، بداية لوحدها، إجابة صح، بلاغ', async (t) => {
  fs.rmSync(REPORT_LOG, { force: true });
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      SHUFFLE: '0',
      TOTAL_ROUNDS: '2',
      ROUND_PAUSE_MS: '80',
      AUTO_START_MS: '40',
      REPORT_LOG,
    },
    stdio: 'ignore',
  });
  t.after(() => {
    server.kill('SIGTERM');
  });

  // نستنى السيرفر يقوم الأول، وبعدين نفتح العملاء
  await waitFor(async () => {
    try { return (await fetch(`${BASE}/health`)).ok; } catch (e) { return false; }
  }, 'السيرفر');

  const a = connect();
  const b = connect();
  t.after(() => {
    a.socket.close();
    b.socket.close();
  });
  await waitFor(() => a.socket.connected && b.socket.connected, 'اتصال العملاء');

  // مفيش كود أوضة: الاتنين بيدخلوا بـ match:find وبيلاقوا نفس الأوضة
  const first = await a.call('match:find', { name: 'سلمى', clientId: 'client-aaaaaa' });
  assert.strictEqual(first.ok, true, `match فشل: ${JSON.stringify(first)}`);

  // لوحدها في الأوضة: مستنية، مش بدأت
  await waitFor(() => a.state && a.state.players.length === 1, 'أول لاعب في الأوضة');
  assert.strictEqual(a.state.phase, 'lobby', 'اللعبة بدأت بلاعب واحد');
  assert.strictEqual(a.state.playerCount, 1);
  assert.strictEqual(a.state.maxPlayers, 6);
  assert.strictEqual(a.state.code, undefined, 'كود الأوضة لسه بيتبعت');

  const second = await b.call('match:find', { name: 'كريم', clientId: 'client-bbbbbb' });
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.roomCode, first.roomCode);
  await waitFor(() => a.state.players.length === 2, 'اللاعبين في الأوضة');

  // الأوضة بتبدأ لوحدها من غير زرار
  await waitFor(() => a.state.phase === 'playing', 'بداية تلقائية');
  const firstProverb = proverbs[0];
  assert.strictEqual(a.state.prompt, firstProverb.prompt);
  assert.strictEqual(a.state.answer, null, 'الإجابة مسرّبة أثناء الجولة');

  // تخمين غلط
  b.socket.emit('chat:guess', 'فول مدمس');
  await waitFor(() => a.state.chat.some((m) => m.text === 'فول مدمس'), 'التخمين وصل');
  assert.strictEqual(a.state.players.find((p) => p.name === 'كريم').score, 0);

  // الفلتر: رسالة فيها شتيمة بتتشال وبترجع رسالة قصيرة للاعب بس
  b.socket.emit('chat:guess', 'يا حمار');
  await waitFor(() => b.notices.length === 1, 'رسالة الفلتر');
  assert.strictEqual(b.notices[0].kind, 'filter');
  assert.strictEqual(a.state.chat.some((m) => m.text === 'يا حمار'), false);
  assert.strictEqual(a.notices.length, 0);

  // بلاغ على التخمين اللي قبله
  const target = a.state.chat.find((m) => m.text === 'فول مدمس');
  const reported = await a.call('chat:report', { messageId: target.id });
  assert.strictEqual(reported.ok, true);
  await waitFor(() => fs.existsSync(REPORT_LOG), 'ملف البلاغات');
  const entry = JSON.parse(fs.readFileSync(REPORT_LOG, 'utf8').trim().split('\n')[0]);
  assert.strictEqual(entry.reporter, 'سلمى');
  assert.strictEqual(entry.target, 'كريم');
  assert.strictEqual(entry.text, 'فول مدمس');

  // أول إجابة صحيحة (بشكل حروف مختلف)
  const variant = firstProverb.full.replace('اللي', 'اللى').replace('ما', 'مش');
  b.socket.emit('chat:guess', variant);
  await waitFor(() => a.state.phase === 'roundEnd', 'نهاية الجولة');
  assert.strictEqual(a.state.winner, 'كريم');
  assert.strictEqual(a.state.players.find((p) => p.name === 'كريم').score, 100);
  assert.strictEqual(a.state.answer, firstProverb.answer, 'الإجابة ما ظهرتش بعد الجولة');

  // الجولة اللي بعدها بتبدأ لوحدها
  await waitFor(() => a.state.phase === 'playing' && a.state.roundIndex === 2, 'الجولة التانية');
  assert.strictEqual(a.state.answer, null);

  fs.rmSync(REPORT_LOG, { force: true });
});

test('الدخول باسم مسيء بيترفض عبر السوكيت', async (t) => {
  const port = PORT + 1;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), AUTO_START_MS: '5000', REPORT_LOG },
    stdio: 'ignore',
  });
  t.after(() => server.kill('SIGTERM'));
  await waitFor(async () => {
    try { return (await fetch(`${base}/health`)).ok; } catch (e) { return false; }
  }, 'السيرفر التاني');

  const socket = io(base, { transports: ['websocket'], forceNew: true });
  t.after(() => socket.close());
  await waitFor(() => socket.connected, 'الاتصال');

  const call = (payload) => new Promise((resolve) => socket.emit('match:find', payload, resolve));
  const bad = await call({ name: 'كسمك', clientId: 'client-cccccc' });
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.error && bad.error.length > 0);

  const good = await call({ name: 'نور', clientId: 'client-cccccc' });
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.name, 'نور');
});
