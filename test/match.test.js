'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { fakeSocket, makeRooms, ackOf, sleep, waitFor } = require('./helpers');

const join = (rooms, socket, name, clientId) =>
  ackOf((cb) => rooms.match(socket, { name, clientId }, cb));

test('«العب مع ناس»: أول لاعب بيعمل أوضة، والتاني بيلاقي نفس الأوضة', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  const b = fakeSocket('sock-b');

  const first = join(rooms, a, 'سلمى', 'player-aaaaaa');
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.players, 1);

  const second = join(rooms, b, 'كريم', 'player-bbbbbb');
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.roomCode, first.roomCode, 'اللاعب التاني دخل أوضة تانية');
  assert.strictEqual(rooms.size(), 1, 'اتعملت أوضة زيادة');
  assert.strictEqual(rooms.rooms.get(first.roomCode).players.size, 2);
});

test('الأوضة بتقبل لحد ٦، وبعد كده بتفتح أوضة جديدة', () => {
  const { rooms } = makeRooms({ MAX_PLAYERS: 6 });
  const codes = new Set();
  const sockets = [];
  for (let i = 1; i <= 6; i += 1) {
    const socket = fakeSocket(`sock-${i}`);
    sockets.push(socket);
    const res = join(rooms, socket, `لاعب${i}`, `player-00000${i}`);
    assert.strictEqual(res.ok, true);
    codes.add(res.roomCode);
  }
  assert.strictEqual(codes.size, 1, 'الستة اتفرقوا على أكتر من أوضة');
  assert.strictEqual(rooms.size(), 1);

  const seventh = join(rooms, fakeSocket('sock-7'), 'لاعب7', 'player-000007');
  assert.strictEqual(seventh.ok, true);
  assert.strictEqual(codes.has(seventh.roomCode), false, 'السابع دخل أوضة مليانة');
  assert.strictEqual(rooms.size(), 2);
});

test('الأوضة بتقفل الدخول وهي شغالة', async () => {
  const { rooms } = makeRooms({ AUTO_START_MS: 10 });
  const a = fakeSocket('sock-a');
  const b = fakeSocket('sock-b');
  const first = join(rooms, a, 'سلمى', 'player-aaaaaa');
  join(rooms, b, 'كريم', 'player-bbbbbb');

  await waitFor(() => rooms.rooms.get(first.roomCode).phase === 'playing', 'بداية اللعبة');

  const late = join(rooms, fakeSocket('sock-c'), 'نور', 'player-cccccc');
  assert.strictEqual(late.ok, true);
  assert.strictEqual(late.roomCode === first.roomCode, false, 'لاعب دخل أوضة شغالة');
  assert.strictEqual(rooms.size(), 2);
});

test('اللعبة بتبدأ لوحدها لما يبقى فيه لاعبين', async () => {
  const { rooms } = makeRooms({ AUTO_START_MS: 20 });
  const a = fakeSocket('sock-a');
  const code = join(rooms, a, 'سلمى', 'player-aaaaaa').roomCode;
  const room = rooms.rooms.get(code);

  assert.strictEqual(room.phase, 'lobby', 'بدأت بلاعب واحد');
  await sleep(60);
  assert.strictEqual(room.phase, 'lobby', 'بدأت بلاعب واحد بعد المهلة');

  join(rooms, fakeSocket('sock-b'), 'كريم', 'player-bbbbbb');
  await waitFor(() => room.phase === 'playing', 'بداية تلقائية');
  assert.strictEqual(room.round.index, 1);
});

test('لو اللاعب التاني خرج قبل البداية، مفيش بداية', async () => {
  const { rooms } = makeRooms({ AUTO_START_MS: 40 });
  const a = fakeSocket('sock-a');
  const b = fakeSocket('sock-b');
  const code = join(rooms, a, 'سلمى', 'player-aaaaaa').roomCode;
  join(rooms, b, 'كريم', 'player-bbbbbb');
  rooms.disconnect(b);

  await sleep(120);
  assert.strictEqual(rooms.rooms.get(code).phase, 'lobby');
});

test('نفس الاسم مش بيتكرر في نفس الأوضة', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  const first = join(rooms, a, 'سلمى', 'player-aaaaaa');
  const b = fakeSocket('sock-b');
  const second = join(rooms, b, 'سلمي', 'player-bbbbbb'); // نفس الاسم بعد التطبيع (ى = ي)

  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.roomCode === first.roomCode, false, 'الاسم اتكرر في نفس الأوضة');
});

test('الاسم المسيء أو الفاضي بيترفض', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  assert.strictEqual(join(rooms, a, '', 'player-aaaaaa').ok, false);
  assert.strictEqual(join(rooms, a, '   ', 'player-aaaaaa').ok, false);
  assert.strictEqual(join(rooms, a, 'كسمك', 'player-aaaaaa').ok, false);
  assert.strictEqual(join(rooms, a, 'حمار', 'player-aaaaaa').ok, false);
  assert.strictEqual(join(rooms, a, '12', 'player-aaaaaa').ok, false);
  assert.strictEqual(rooms.size(), 0, 'أوضة اتعملت باسم مرفوض');
});

test('البلوك بيمنع المطابقة في أوضة تانية', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  const b = fakeSocket('sock-b');
  const code = join(rooms, a, 'سلمى', 'player-aaaaaa').roomCode;
  join(rooms, b, 'كريم', 'player-bbbbbb');

  const blocked = ackOf((cb) => rooms.block(a, { name: 'كريم' }, cb));
  assert.strictEqual(blocked.ok, true);
  assert.strictEqual(rooms.isBlocked('player-aaaaaa', 'player-bbbbbb'), true);

  // سلمى بتخرج وبترجع تدخل: لازم تروح أوضة مفيهاش كريم
  rooms.disconnect(a);
  const again = join(rooms, fakeSocket('sock-a2'), 'سلمى', 'player-aaaaaa');
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.roomCode === code, false, 'اتطابقت مع اللاعب اللي منعته');

  // والبلوك في الاتجاهين: كريم كمان مش هيلاقيها
  const other = join(rooms, fakeSocket('sock-b2'), 'كريم', 'player-bbbbbb');
  assert.strictEqual(other.roomCode === again.roomCode, false, 'البلوك مش في الاتجاهين');
});

test('مش ممكن تمنع نفسك أو تمنع لاعب مش موجود', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  join(rooms, a, 'سلمى', 'player-aaaaaa');
  assert.strictEqual(ackOf((cb) => rooms.block(a, { name: 'سلمى' }, cb)).ok, false);
  assert.strictEqual(ackOf((cb) => rooms.block(a, { name: 'حد تاني' }, cb)).ok, false);
});

test('نفس الاتصال لو دخل تاني بيرجع لنفس الأوضة', () => {
  const { rooms } = makeRooms();
  const a = fakeSocket('sock-a');
  const first = join(rooms, a, 'سلمى', 'player-aaaaaa');
  const second = join(rooms, a, 'سلمى', 'player-aaaaaa');
  assert.strictEqual(second.roomCode, first.roomCode);
  assert.strictEqual(rooms.size(), 1);
  assert.strictEqual(rooms.rooms.get(first.roomCode).players.size, 1);
});

test('الأوضة الفاضية بتتمسح، والسايبة بتتشال بالتنضيف', () => {
  const { rooms } = makeRooms({ IDLE_ROOM_MS: 60000 });
  const a = fakeSocket('sock-a');
  const code = join(rooms, a, 'سلمى', 'player-aaaaaa').roomCode;
  rooms.disconnect(a);
  assert.strictEqual(rooms.size(), 0, 'الأوضة الفاضية فضلت');

  const b = fakeSocket('sock-b');
  join(rooms, b, 'كريم', 'player-bbbbbb');
  assert.strictEqual(rooms.size(), 1);
  const removed = rooms.sweepIdle(Date.now() + 61000);
  assert.strictEqual(removed, 1);
  assert.strictEqual(rooms.size(), 0);
  assert.strictEqual(rooms.rooms.has(code), false);
});
