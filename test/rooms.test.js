'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const proverbs = require('../proverbs.json');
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

test('جولة كاملة: إجابة صح، نقاط، الجولة اللي بعدها، ترتيب نهائي', async () => {
  const { rooms, io, room, b } = await twoPlayers();
  const first = proverbs[0];
  assert.strictEqual(room.round.proverb.prompt, first.prompt);

  // الإجابة مش بتتبعت للاعبين أثناء الجولة
  let snap = io.last('state');
  assert.strictEqual(snap.answer, null);
  assert.strictEqual(snap.full, null);
  assert.ok(snap.prompt.includes('___'));
  assert.strictEqual(snap.code, undefined, 'كود الأوضة لسه بيتبعت للواجهة');

  // تخمين غلط
  rooms.guess(b, 'فول مدمس');
  assert.strictEqual(room.players.get('sock-b').score, 0);
  assert.strictEqual(room.phase, 'playing');

  // تخمين صح بشكل مختلف (اللى/اللي + مش/ما)
  rooms.guess(b, first.full.replace('اللي', 'اللى').replace('ما', 'مش'));
  assert.strictEqual(room.phase, 'roundEnd');
  assert.strictEqual(room.players.get('sock-b').score, 100);
  assert.strictEqual(room.round.winner, 'كريم');

  snap = io.last('state');
  assert.strictEqual(snap.answer, first.answer);
  assert.strictEqual(snap.guesses.length, 2);
  assert.strictEqual(snap.guesses.filter((g) => g.correct).length, 1);

  // الجولة اللي بعدها بتبدأ لوحدها
  await sleep(200);
  assert.strictEqual(room.phase, 'playing');
  assert.strictEqual(room.round.index, 2);

  // محدش جاوب: الجولة تخلص بالوقت وبعدها اللعبة تخلص بالترتيب
  await sleep(500);
  assert.strictEqual(room.phase, 'finished');
  snap = io.last('state');
  assert.strictEqual(snap.players[0].name, 'كريم');
  assert.strictEqual(snap.players[0].score, 100);

  rooms.destroy(room);
});

test('«العب تاني» بترجّع الأوضة للانتظار وتنضّف النقط', async () => {
  const { rooms, a, room, b } = await twoPlayers({ TOTAL_ROUNDS: 1, ROUND_SECONDS: 0.1 });
  await waitFor(() => room.phase === 'finished', 'نهاية اللعبة');
  assert.ok(room.players.get('sock-b').score >= 0);

  const res = ackOf((cb) => rooms.again(a, cb));
  assert.strictEqual(res.ok, true);
  assert.strictEqual(room.phase, 'lobby');
  assert.strictEqual(room.round, null);
  assert.strictEqual(room.players.get('sock-b').score, 0);
  assert.strictEqual(room.chat.length, 0);

  // وبعد المهلة بتبدأ لوحدها تاني
  await waitFor(() => room.phase === 'playing', 'بداية تانية');
  rooms.destroy(room);
});

test('«العب تاني» مش شغالة وسط اللعب', async () => {
  const { rooms, a, room } = await twoPlayers();
  assert.strictEqual(ackOf((cb) => rooms.again(a, cb)).ok, false);
  rooms.destroy(room);
});

test('لو اللاعبين قلّوا عن ٢ وسط اللعب، اللعبة بتخلص', async () => {
  const { rooms, room, b } = await twoPlayers({ ROUND_SECONDS: 30 });
  rooms.disconnect(b);
  assert.strictEqual(room.phase, 'finished');
  rooms.destroy(room);
});

test('الإجابة مش بتتسرب في الشات قبل نهاية الجولة', async () => {
  const { rooms, io, room, a } = await twoPlayers();
  const first = proverbs[0];
  rooms.guess(a, 'كلام عادي');
  const snap = io.last('state');
  assert.strictEqual(snap.answer, null);
  const leak = JSON.stringify(snap).includes(first.full);
  assert.strictEqual(leak, false, 'المثل الكامل اتسرب في الحالة');
  // الشات نفسه فيه الحقول المسموحة بس
  const guess = snap.chat.find((m) => m.kind === 'guess');
  assert.deepStrictEqual(Object.keys(guess).sort(), ['at', 'correct', 'id', 'kind', 'name', 'round', 'text']);
  rooms.destroy(room);
});

test('البلاغ بيتسجل في ملف اللوج بالوقت والاسم', async () => {
  const { rooms, a, room, b, config } = await twoPlayers();
  rooms.guess(b, 'تخمين وحش');
  const message = room.chat.find((m) => m.kind === 'guess' && m.text === 'تخمين وحش');
  assert.ok(message);

  const res = ackOf((cb) => rooms.report(a, { messageId: message.id }, cb));
  assert.strictEqual(res.ok, true);

  const lines = fs.readFileSync(config.REPORT_LOG, 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.strictEqual(entry.reporter, 'سلمى');
  assert.strictEqual(entry.target, 'كريم');
  assert.strictEqual(entry.text, 'تخمين وحش');
  assert.strictEqual(entry.messageId, message.id);
  assert.ok(!Number.isNaN(Date.parse(entry.at)), 'الوقت مش صالح');
  assert.strictEqual(entry.room, room.code);

  // اللاعب اللي بلّغ بياخد رسالة قصيرة، ومفيش رسالة عامة للكل
  assert.strictEqual(a.notices.length, 1);
  assert.strictEqual(a.notices[0].kind, 'report');
  assert.strictEqual(b.notices.length, 0);

  fs.rmSync(config.REPORT_LOG, { force: true });
  rooms.destroy(room);
});

test('بلاغ على رسالة مش موجودة بيرجع خطأ', async () => {
  const { rooms, a, room } = await twoPlayers();
  assert.strictEqual(ackOf((cb) => rooms.report(a, { messageId: 'm999' }, cb)).ok, false);
  rooms.destroy(room);
});

test('الدخول بيخلي roomOf تلاقي الأوضة (regression)', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  const created = join(rooms, a, 'سلمى', 'player-aaaaaa');
  assert.ok(rooms.roomOf(a), 'roomOf مش لاقية الأوضة بعد match');
  assert.strictEqual(rooms.roomOf(a).code, created.roomCode);

  rooms.guess(a, 'كلام في الشات');
  assert.ok(rooms.roomOf(a).chat.some((m) => m.text === 'كلام في الشات'), 'chat:guess مش واصل للأوضة');
});

test('طول الإجابة بيتبعت للاعبين من غير الإجابة نفسها', async () => {
  const { rooms, io, room } = await twoPlayers();
  const snap = io.last('state');
  assert.strictEqual(snap.answer, null);
  assert.strictEqual(snap.answerLength, [...proverbs[0].answer].length);
  assert.strictEqual(snap.maxPlayers, 6);
  assert.strictEqual(snap.playerCount, 2);
  rooms.destroy(room);
});
