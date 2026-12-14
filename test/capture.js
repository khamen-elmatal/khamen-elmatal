'use strict';

/**
 * تصوير الشاشات للعرض: متصفح واحد بيلعب مع ٣ بوتات (Socket.IO) = أوضة بـ٤ لاعبين،
 * وسكرين شوت لكل مشهد: الانتظار، جولة، الفلتر بيرفض رسالة، بلاغ، الفايز، الترتيب النهائي.
 * الشاشة ٣٦٠×٦٤٠ بثلاث أضعاف الكثافة = ١٠٨٠×١٩٢٠ بالظبط (نفس مقاس الفيديو).
 *
 * التشغيل: npm run capture
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer-core');
const { io: ioClient } = require('socket.io-client');
const proverbs = require('../proverbs.json');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT_DIR || path.join(ROOT, 'artifacts', 'screens');
const PORT = Number(process.env.CAPTURE_PORT || 3260);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const TOTAL_ROUNDS = Number(process.env.TOTAL_ROUNDS || 10);
const PAUSE_MS = Number(process.env.ROUND_PAUSE_MS || 1500);
// مهلة الانتظار في اللوبي: طويلة شوية عشان الصفحة تلحق تدخل قبل ما اللعبة تبدأ
const AUTO_START_MS = Number(process.env.AUTO_START_MS || 9000);

const log = (...a) => console.log('•', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, label, timeout = 30000) {
  const started = Date.now();
  for (;;) {
    let v = false;
    try { v = await check(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`مستنيت كتير: ${label}`);
    await sleep(60);
  }
}
function assert(c, m) { if (!c) throw new Error(`فشل: ${m}`); }

function connectBot(name) {
  const socket = ioClient(BASE, { transports: ['websocket'], forceNew: true });
  const bot = { name, socket, state: null };
  socket.on('state', (s) => { bot.state = s; });
  bot.ready = new Promise((res, rej) => {
    socket.on('connect', () => res());
    socket.on('connect_error', (e) => rej(new Error(e.message)));
  });
  bot.call = (event, payload) => new Promise((res) => socket.emit(event, payload, res));
  bot.guess = (t) => socket.emit('chat:guess', t);
  return bot;
}

function proverbFor(prompt) {
  const key = (s) => s.replace(/[؟_]+/g, '').replace(/\s+/g, '');
  const want = key(prompt || '');
  return proverbs.find((p) => key(p.prompt) === want);
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const reportLog = path.join(os.tmpdir(), `khamen-capture-reports-${process.pid}.jsonl`);
  fs.rmSync(reportLog, { force: true });

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      SHUFFLE: '0',
      TOTAL_ROUNDS: String(TOTAL_ROUNDS),
      ROUND_PAUSE_MS: String(PAUSE_MS),
      AUTO_START_MS: String(AUTO_START_MS),
      // التصوير بيلعب ١٠ جولات ورا بعض، فالـ rate limit مرفوع هنا عشان البوتات
      // ماتتحبسش. الفلتر شغال عادي.
      CHAT_MAX_IN_WINDOW: '200',
      REPORT_LOG: reportLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await waitFor(async () => {
    try { return (await fetch(`${BASE}/health`)).ok; } catch (e) { return false; }
  }, 'السيرفر');

  const bots = ['كريم', 'نور', 'ماجي'].map(connectBot);
  await Promise.all(bots.map((b) => b.ready));
  for (const bot of bots) {
    const res = await bot.call('match:find', { name: bot.name, clientId: `capture-${bot.name}` });
    assert(res && res.ok, `${bot.name} مادخلش: ${JSON.stringify(res)}`);
  }
  const host = bots[0];

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 360, height: 640, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  const shot = async (name) => {
    const file = path.join(OUT, name);
    await page.screenshot({ path: file });
    log('✓', name);
  };

  const active = (id) => page.evaluate((viewId) => document.getElementById(viewId).classList.contains('active'), id);
  const text = (sel) => page.evaluate((s) => (document.querySelector(s) || {}).textContent || '', sel);
  const toastShown = () => page.evaluate(() => document.getElementById('toast').classList.contains('show'));

  try {
    // الصفحة بتدخل كلاعبة رابعة
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#name-input');
    await sleep(500);
    // ٠) شاشة الدخول: زرار واحد «العب مع ناس»
    await shot('00-join.png');
    await page.type('#name-input', 'سلمى');
    await page.click('#join-form button[type="submit"]');

    await waitFor(() => active('view-wait'), 'شاشة الانتظار');
    await waitFor(async () => (await text('#wait-count')) === '٤', '٤ لاعبين في الانتظار');
    await sleep(350);
    // ١) شاشة الانتظار
    await shot('01-wait.png');

    // الأوضة بتبدأ لوحدها
    await waitFor(() => host.state && host.state.phase === 'playing', 'بداية الجولة');
    const first = proverbFor(host.state.prompt);
    assert(first, 'المثل الأول مش معروف');

    // كلام في الشات من ٣ لاعبين + اللاعبة
    host.guess('الدنيا كده');
    await sleep(200);
    bots[1].guess('مش عارف والله');
    await sleep(200);
    bots[2].guess('استنى استنى');
    await sleep(200);
    await page.focus('#guess-input');
    await page.type('#guess-input', 'قول يا معلم', { delay: 10 });
    await page.keyboard.press('Enter');
    await sleep(700);
    // ٢) جولة شغالة بـ٤ لاعبين
    await shot('02-round.png');

    // ٣) الفلتر بيرفض رسالة (الرسالة مش بتظهر، وبيطلع للاعبة رسالة قصيرة)
    await page.focus('#guess-input');
    await page.type('#guess-input', 'يا حمار');
    await page.keyboard.press('Enter');
    await waitFor(toastShown, 'رسالة الفلتر');
    await sleep(250);
    await shot('03-filter.png');
    const chatText = await text('#chat');
    assert(!chatText.includes('حمار'), 'الرسالة السيئة ظهرت في الشات');

    // ٤) بلاغ على رسالة لاعب تاني
    await waitFor(async () => page.evaluate(() => !!document.querySelector('#chat .msg:not(.own) [data-act="report"]')), 'زرار بلّغ');
    await page.click('#chat .msg:not(.own) [data-act="report"]');
    await waitFor(async () => (await text('#toast')).includes('البلاغ اتسجل'), 'تأكيد البلاغ');
    await waitFor(async () => (await text('#chat')).includes('تم ✓'), 'زرار البلاغ اتعلم');
    await sleep(200);
    await shot('04-report.png');

    // نستنى رسالة التأكيد تختفي قبل مشهد الفايز
    await sleep(3600);

    // ٥) إعلان الفايز
    host.guess(first.full.replace('اللي', 'اللى').replace('ما', 'مش'));
    await waitFor(() => host.state.phase === 'roundEnd', 'نهاية الجولة الأولى');
    await waitFor(async () => page.evaluate(() => !document.getElementById('overlay-round').classList.contains('hidden')), 'طبقة الفايز');
    await sleep(400);
    await shot('05-winner.png');

    // نكمل اللعبة لحد الآخر (بوتات بتحل الجولات)
    for (let r = 2; r <= TOTAL_ROUNDS; r += 1) {
      await waitFor(() => host.state.phase === 'playing' && host.state.roundIndex === r, `الجولة ${r}`);
      const p = proverbFor(host.state.prompt);
      await sleep(120);
      bots[r % bots.length].guess(p.answer);
      await waitFor(() => host.state.phase === 'roundEnd' || host.state.phase === 'finished', `نهاية الجولة ${r}`);
    }
    await waitFor(() => host.state.phase === 'finished', 'نهاية اللعبة');
    await waitFor(async () => page.evaluate(() => !document.getElementById('overlay-final').classList.contains('hidden')), 'الترتيب النهائي');
    await sleep(500);
    // ٦) الترتيب النهائي
    await shot('06-final.png');

    const files = fs.readdirSync(OUT).sort();
    fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
      players: ['سلمى (المتصفح)'].concat(bots.map((b) => b.name)),
      screens: files,
      reportLog,
    }, null, 2));
    log('تم التصوير:', files.join(', '));
  } finally {
    for (const bot of bots) bot.socket.close();
    await browser.close().catch(() => {});
    server.kill('SIGTERM');
  }
}

main().catch((e) => { console.error('❌', e.message); process.exit(1); });
