'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { fakeSocket, makeRooms, ackOf, sleep, waitFor } = require('./helpers');

const join = (rooms, socket, name, clientId) =>
  ackOf((cb) => rooms.match(socket, { name, clientId }, cb));

async function twoPlayers(overrides) {
  const made = makeRooms(overrides);
  const a = fakeSocket('sock-a');
  const b = fakeSocket('sock-b');
  const res = join(made.rooms, a, 'سلمى', 'player-aaaaaa');
  join(made.rooms, b, 'كريم', 'player-bbbbbb');
  const room = made.rooms.rooms.get(res.roomCode);
  await waitFor(() => room.phase === 'playing', 'بداية اللعبة');
  return { ...made, a, b, room };
}

const chatOf = (room) => room.chat.filter((m) => m.kind === 'guess').map((m) => m.text);

test('٥ رسايل كل ١٠ ثواني: السادسة بتترفض برسالة قصيرة', async () => {
  const { rooms, room, a } = await twoPlayers();

  for (let i = 1; i <= 5; i += 1) {
    rooms.guess(a, `كلام ${i}`);
  }
  assert.deepStrictEqual(chatOf(room), ['كلام 1', 'كلام 2', 'كلام 3', 'كلام 4', 'كلام 5']);
  assert.strictEqual(a.notices.length, 0, 'طلع تحذير بدري');

  rooms.guess(a, 'كلام 6');
  assert.strictEqual(chatOf(room).includes('كلام 6'), false, 'الرسالة الزيادة عدّت');
  assert.strictEqual(a.notices.length, 1);
  assert.strictEqual(a.notices[0].kind, 'rate');
  assert.ok(a.notices[0].text.length > 0);

  rooms.destroy(room);
});

test('العداد بيرجع بعد ما النافذة تخلص', async () => {
  const { rooms, room, a } = await twoPlayers({ CHAT_WINDOW_MS: 150 });
  for (let i = 1; i <= 6; i += 1) rooms.guess(a, `كلام ${i}`);
  assert.strictEqual(chatOf(room).length, 5);
  assert.strictEqual(a.notices[0].kind, 'rate');

  await sleep(220);
  rooms.guess(a, 'بعد شوية');
  assert.strictEqual(chatOf(room).includes('بعد شوية'), true, 'العداد مرجعش');
  rooms.destroy(room);
});

test('الـ rate لكل لاعب لوحده', async () => {
  const { rooms, room, a, b } = await twoPlayers();
  for (let i = 1; i <= 6; i += 1) rooms.guess(a, `كلام ${i}`);
  assert.strictEqual(a.notices[0].kind, 'rate');

  rooms.guess(b, 'أنا لسه بدأت');
  assert.strictEqual(chatOf(room).includes('أنا لسه بدأت'), true, 'اللاعب التاني اتأثر');
  assert.strictEqual(b.notices.length, 0);
  rooms.destroy(room);
});

test('الرسالة اللي فيها شتيمة بتتشال وبتظهر رسالة قصيرة للاعب بس', async () => {
  const { rooms, io, room, a, b } = await twoPlayers();

  rooms.guess(a, 'يا حمار');
  assert.strictEqual(chatOf(room).includes('يا حمار'), false, 'الرسالة السيئة ظهرت');
  assert.strictEqual(a.notices.length, 1);
  assert.strictEqual(a.notices[0].kind, 'filter');
  assert.strictEqual(b.notices.length, 0, 'اللاعب التاني شاف الرسالة القصيرة');

  const snap = io.last('state');
  assert.strictEqual(JSON.stringify(snap.chat).includes('حمار'), false, 'الرسالة وصلت للاعبين');
  rooms.destroy(room);
});

test('الفلتر بيشتغل على الكلام الجنسي والتحايل', async () => {
  const { rooms, room, a } = await twoPlayers();
  const bad = ['كسمك', 'شرمطططة', 'سكس', '7مار'];
  for (const text of bad) rooms.guess(a, text);
  assert.strictEqual(chatOf(room).length, 0, 'حاجة منهم عدّت');
  assert.strictEqual(a.notices.filter((n) => n.kind === 'filter').length, bad.length);
  rooms.destroy(room);
});

test('الرسايل المرفوضة بتحسب من الـ rate عشان الشتايم يتهدى', async () => {
  const { rooms, room, a } = await twoPlayers();
  for (let i = 1; i <= 5; i += 1) rooms.guess(a, 'يا غبي');
  rooms.guess(a, 'كلام عادي');
  assert.strictEqual(chatOf(room).length, 0);
  assert.strictEqual(a.notices[a.notices.length - 1].kind, 'rate', 'مفيش rate على الشتايم المتكرر');
  rooms.destroy(room);
});

test('رسالة طويلة أوي بتتقص، والفراغ مش بيتحسب رسالة', async () => {
  const { rooms, room, a } = await twoPlayers();
  rooms.guess(a, 'ا'.repeat(400));
  rooms.guess(a, '   ');
  const texts = chatOf(room);
  assert.strictEqual(texts.length, 1, 'الفراغ اتحسب رسالة');
  assert.strictEqual([...texts[0]].length, 140);
  rooms.destroy(room);
});
