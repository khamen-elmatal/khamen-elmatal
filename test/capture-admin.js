'use strict';

/**
 * سكرين شوتس لشاشة الأدمن: الدخول، الأوض واللاعبين، ولوج البلاغات.
 * بيشغّل سيرفر حقيقي بأوضة فيها ٣ لاعبين وأوضة تانية فيها ٢، وبيلعب شوية
 * رسايل وبلاغات، وبعدين بيدخل /admin بمتصفح حقيقي ويصوّر.
 *
 * التشغيل: npm run capture:admin
 * المحتاج: Chrome (زي test/capture.js)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');
const { io: ioClient } = require('socket.io-client');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT_DIR || path.join(ROOT, 'artifacts', 'admin');
const PORT = Number(process.env.CAPTURE_PORT || 3370);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const ADMIN_USER = process.env.CAPTURE_ADMIN_USER || 'rania-admin';
// كلمة سر مؤقتة للتصوير بس — مش بتتسلم ومش بتتكتب في أي ملف في المشروع
const ADMIN_PASSWORD = process.env.CAPTURE_ADMIN_PASSWORD
  || `cap-${crypto.randomBytes(9).toString('base64url')}`;

const log = (...a) => console.log('•', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, label, timeout = 20000) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try { value = await check(); } catch (error) { value = false; }
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`مستنيت كتير: ${label}`);
    await sleep(60);
  }
}

function connectBot(name, clientId) {
  const socket = ioClient(BASE, { transports: ['websocket'], forceNew: true });
  const bot = { name, socket, state: null };
  socket.on('state', (s) => { bot.state = s; });
  bot.ready = new Promise((res, rej) => {
    socket.on('connect', res);
    socket.on('connect_error', rej);
  });
  bot.call = (event, payload) => new Promise((res) => socket.emit(event, payload, res));
  bot.guess = (text) => socket.emit('chat:guess', text);
  return bot;
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const reportLog = path.join(os.tmpdir(), `khamen-admin-capture-${process.pid}.jsonl`);
  fs.rmSync(reportLog, { force: true });

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      ADMIN_USER,
      ADMIN_PASSWORD,
      SHUFFLE: '0',
      TOTAL_ROUNDS: '10',
      // الأوضة تفضل في الانتظار عشان اللوحة تعرض لاعبين مش جولة شغالة
      AUTO_START_MS: '600000',
      MAX_PLAYERS: '3',
      CHAT_MAX_IN_WINDOW: '200',
      REPORT_LOG: reportLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  await waitFor(async () => {
    try { return (await fetch(`${BASE}/health`)).ok; } catch (e) { return false; }
  }, 'السيرفر');

  // أوضة أولى: ٣ لاعبين (MAX_PLAYERS=3)، وأوضة تانية: ٢
  const room1 = [
    connectBot('سلمى', 'cap-admin-1'),
    connectBot('كريم', 'cap-admin-2'),
    connectBot('نور', 'cap-admin-3'),
  ];
  await Promise.all(room1.map((b) => b.ready));
  for (const bot of room1) {
    const res = await bot.call('match:find', { name: bot.name, clientId: bot.name });
    if (!res || !res.ok) throw new Error(`${bot.name} مادخلش: ${JSON.stringify(res)}`);
  }

  const room2 = [
    connectBot('ماجي', 'cap-admin-4'),
    connectBot('هاني', 'cap-admin-5'),
  ];
  await Promise.all(room2.map((b) => b.ready));
  for (const bot of room2) {
    const res = await bot.call('match:find', { name: bot.name, clientId: bot.name });
    if (!res || !res.ok) throw new Error(`${bot.name} مادخلش: ${JSON.stringify(res)}`);
  }

  await waitFor(() => room1[0].state && room1[0].state.players.length === 3, 'أوضة أولى كاملة');
  await waitFor(() => room2[0].state && room2[0].state.players.length === 2, 'أوضة تانية');

  // شات حقيقي في الأوضتين
  const chat1 = ['مثل شعبي قديم', 'أنا عارفها بس ناسيها', 'العدس!', 'لا مش العدس'];
  for (const text of chat1) {
    room1[1].guess(text);
    await sleep(120);
  }
  const chat2 = ['جرب كده', 'مش عارف والله'];
  for (const text of chat2) {
    room2[0].guess(text);
    await sleep(120);
  }
  await sleep(300);

  // بلاغات حقيقية عشان لوج البلاغات يبان فيه سطور
  const reports = [
    { from: room1[0], text: chat1[1] },
    { from: room1[2], text: chat1[3] },
    { from: room2[1], text: chat2[0] },
  ];
  for (const item of reports) {
    const message = (item.from.state.chat || []).find((m) => m.text === item.text);
    if (!message) throw new Error(`الرسالة مش موجودة: ${item.text}`);
    const res = await item.from.call('chat:report', { messageId: message.id });
    if (!res || !res.ok) throw new Error(`البلاغ فشل: ${JSON.stringify(res)}`);
    await sleep(150);
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
  });

  try {
    // ١) شاشة الدخول على مقاس موبايل
    const phone = await browser.newPage();
    await phone.setViewport({ width: 360, height: 640, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    await phone.goto(`${BASE}/admin`, { waitUntil: 'networkidle0' });
    await phone.waitForSelector('#admin-user');
    await phone.type('#admin-user', ADMIN_USER, { delay: 8 });
    await phone.type('#admin-pass', ADMIN_PASSWORD, { delay: 8 });
    await phone.evaluate(() => document.activeElement.blur());
    await sleep(300);
    await phone.screenshot({ path: path.join(OUT, 'admin-00-login.png') });
    log('✓', 'admin-00-login.png');
    await phone.close();

    // ٢) اللوحة على مقاس ديسكتوب
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 1.5 });
    await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#admin-user');

    await page.type('#admin-user', ADMIN_USER, { delay: 5 });
    await page.type('#admin-pass', ADMIN_PASSWORD, { delay: 5 });
    await Promise.all([
      page.waitForFunction(() => !document.getElementById('dash-view').hidden, { timeout: 15000 }),
      page.click('#login-btn'),
    ]);

    // نستنى الأوض والبلاغات تترسم
    await page.waitForFunction(
      () => document.querySelectorAll('.room').length >= 2
        && document.querySelectorAll('#reports-body tr').length >= 3,
      { timeout: 20000 },
    );
    // نستنى رسالة الترحيب تختفي عشان الصورة تبقى نضيفة
    await sleep(3800);

    await page.screenshot({ path: path.join(OUT, 'admin-01-rooms.png') });
    log('✓', 'admin-01-rooms.png');

    // ٣) لوج البلاغات
    await page.evaluate(() => {
      const section = document.getElementById('reports-table').closest('section');
      section.scrollIntoView({ block: 'start' });
    });
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, 'admin-02-reports.png') });
    log('✓', 'admin-02-reports.png');

    // ٤) صفحة كاملة (مرجع)
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    await page.screenshot({ path: path.join(OUT, 'admin-03-full.png'), fullPage: true });
    log('✓', 'admin-03-full.png');

    const summary = await page.evaluate(() => ({
      rooms: document.querySelectorAll('.room').length,
      players: document.querySelectorAll('.player').length,
      reports: document.querySelectorAll('#reports-body tr').length,
      kill: document.getElementById('kill-state').textContent,
    }));
    log('اللوحة فيها:', JSON.stringify(summary));

    await page.close();
  } finally {
    await browser.close();
    for (const bot of [...room1, ...room2]) bot.socket.close();
    server.kill('SIGTERM');
    fs.rmSync(reportLog, { force: true });
  }
}

main().catch((error) => {
  console.error('فشل التصوير:', error.message);
  process.exit(1);
});
