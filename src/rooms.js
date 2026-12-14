'use strict';

const fs = require('fs');
const path = require('path');
const proverbs = require('../proverbs.json');
const { matchesAnswer, normalizeArabic } = require('./normalize');
const { cleanName, createModeration } = require('./moderation');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_GUESS = 140;

function cleanText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_GUESS);
}

function shuffled(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * إدارة الأوض العامة في الذاكرة.
 *
 * مفيش كود أوضة ولا صاحب أوضة: اللاعب بيدخل بـ match() والسيرفر بيدوّر له
 * على أوضة عامة فيها مكان (أو بيعمل واحدة). الأوضة بتقفل الدخول أول ما تبدأ.
 * مفيش داتابيز: كل الأوض (والبلوكات) بتعيش في الـ Map دي وبتموت مع restart.
 */
class Rooms {
  constructor({ io, config, moderation }) {
    this.io = io;
    this.cfg = config || {};
    this.mod = moderation || createModeration({ file: this.cfg.BANNED_FILE });
    this.rooms = new Map();
    this.blocks = new Map(); // clientId -> Set(clientId)  (البلوك في الاتجاهين)
    this.seq = 0;
    this.sweep = null;
    // طرد من الأدمن: اللاعب (بمعرّفه أو باسمه) مايقدرش يرجع على طول
    this.kicks = new Map();     // clientId -> وقت انتهاء الطرد
    this.kickNames = new Map(); // اسم مطبّع -> وقت انتهاء الطرد
    // مفتاح الإيقاف: off | entry (الدخول مقفول) | full (الدخول مقفول واللعب واقف)
    this.killSwitch = 'off';
    this.startSweep();
  }

  // ---------- إعدادات بأرقام مضمونة ----------

  get maxPlayers() {
    const v = Number(this.cfg.MAX_PLAYERS);
    return Number.isFinite(v) && v >= 2 ? v : 6;
  }

  get minPlayers() {
    const v = Number(this.cfg.MIN_PLAYERS);
    return Number.isFinite(v) && v >= 2 ? v : 2;
  }

  get autoStartMs() {
    const v = Number(this.cfg.AUTO_START_MS);
    return Number.isFinite(v) && v >= 0 ? v : 2500;
  }

  get rateMax() {
    const v = Number(this.cfg.CHAT_MAX_IN_WINDOW);
    return Number.isFinite(v) && v > 0 ? v : 5;
  }

  get rateWindowMs() {
    const v = Number(this.cfg.CHAT_WINDOW_MS);
    return Number.isFinite(v) && v > 0 ? v : 10000;
  }

  get idleMs() {
    const v = Number(this.cfg.IDLE_ROOM_MS);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  size() {
    return this.rooms.size;
  }

  nextMessageId() {
    this.seq += 1;
    return `m${this.seq}`;
  }

  makeCode() {
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(code));
    return code;
  }

  // ---------- الدخول والمطابقة ----------

  /**
   * الدخول للعب العام: بيدوّر على أوضة ناقصة، ولو مفيش بيعمل واحدة.
   * بيرجع الأوضة، أو null لو الدخول اترفض.
   */
  match(socket, payload, ack) {
    const p = payload || {};
    const name = cleanName(p.name);
    const reject = (error) => {
      if (ack) ack({ ok: false, error });
      return null;
    };

    const nameCheck = this.mod.checkName(name);
    if (!nameCheck.ok) return reject(nameCheck.error);
    const cleanNameValue = nameCheck.name || name;
    const clientId = this.clientIdOf(socket, p.clientId);

    // kill switch: الدخول مقفول مؤقتًا من شاشة الأدمن
    if (this.killSwitch !== 'off') {
      return reject('الدخول مقفول مؤقتًا — جرب تاني بعد شوية');
    }

    // اللاعب اللي الأدمن طرده مايدخلش على طول بنفس المعرّف ولا بنفس الاسم
    const ban = this.kickStatus(clientId, cleanNameValue);
    if (ban) return reject(ban);

    // نفس الاتصال داخل قبل كده؟ نرجّعه لنفس الأوضة بدل ما ندخله أوضة تانية.
    const current = this.roomOf(socket);
    if (current && current.players.has(socket.id)) {
      if (ack) ack({ ok: true, roomCode: current.code, name: cleanNameValue, players: current.players.size });
      this.broadcast(current);
      return current;
    }

    let room = this.pickRoom(clientId, cleanNameValue);
    if (!room) room = this.createRoom();
    this.addPlayer(room, socket, cleanNameValue, clientId);

    if (ack) {
      ack({ ok: true, roomCode: room.code, name: cleanNameValue, players: room.players.size });
    }
    this.broadcast(room);
    return room;
  }

  // أوضة عامة ناقصة ومفيهاش اسم مكرر ولا لاعب متبلوك
  pickRoom(clientId, name) {
    let best = null;
    for (const room of this.rooms.values()) {
      if (room.phase !== 'lobby') continue; // الأوضة اللي بدأت بتقفل الدخول
      if (room.players.size >= this.maxPlayers) continue;
      if (this.roomHasName(room, name)) continue;
      if (this.roomHasBlocked(room, clientId)) continue;
      if (!best || room.players.size > best.players.size) best = room;
    }
    return best;
  }

  roomHasName(room, name) {
    const key = normalizeArabic(name);
    for (const player of room.players.values()) {
      if (normalizeArabic(player.name) === key) return true;
    }
    return false;
  }

  roomHasBlocked(room, clientId) {
    for (const player of room.players.values()) {
      if (this.isBlocked(clientId, player.clientId)) return true;
    }
    return false;
  }

  createRoom() {
    const room = {
      code: this.makeCode(),
      players: new Map(),
      phase: 'lobby', // lobby | playing | roundEnd | finished
      roundIndex: 0,
      round: null,
      deck: [],
      chat: [],
      timers: { round: null, next: null, autoStart: null },
      createdAt: Date.now(),
      lastActivity: Date.now(),
    };
    this.rooms.set(room.code, room);
    return room;
  }

  clientIdOf(socket, raw) {
    const given = String(raw == null ? '' : raw).trim();
    const safe = /^[A-Za-z0-9_-]{6,64}$/.test(given) ? given : null;
    const id = safe || (socket.data && socket.data.clientId) || `sock-${socket.id}`;
    socket.data = socket.data || {};
    socket.data.clientId = id;
    return id;
  }

  addPlayer(room, socket, name, clientId) {
    const player = {
      id: socket.id,
      clientId,
      name,
      score: 0,
      wins: 0,
      msgTimes: [],
    };
    room.players.set(socket.id, player);
    // مهم: من غير السطرين دول roomOf() مش هتلاقي الأوضة، وبالتالي
    // chat:guess هيرجع «أنت مش في أوضة».
    socket.data = socket.data || {};
    socket.data.roomCode = room.code;
    socket.data.clientId = clientId;
    socket.join(room.code);
    room.lastActivity = Date.now();
    // مفيش رسايل «دخل/خرج» في الشات: لستة اللاعبين والنقط بتتكفل بالكلام ده،
    // والرسايل دي كانت بتعمل دوشة في نص اللعب.
    this.scheduleAutoStart(room);
  }

  disconnect(socket) {
    for (const room of this.rooms.values()) {
      const player = room.players.get(socket.id);
      if (!player) continue;
      room.players.delete(socket.id);
      room.lastActivity = Date.now();

      if (room.players.size === 0) {
        this.destroy(room);
        return;
      }
      // لو الأوضة بقت لواحد لوحده وسط اللعب، منسيبها شغالة من غير معنى
      if (room.phase !== 'lobby' && room.phase !== 'finished' && room.players.size < this.minPlayers) {
        this.finish(room);
      }
      this.scheduleAutoStart(room);
      this.broadcast(room);
      return;
    }
  }

  destroy(room) {
    clearTimeout(room.timers.round);
    clearTimeout(room.timers.next);
    clearTimeout(room.timers.autoStart);
    this.rooms.delete(room.code);
  }

  // ---------- بدء اللعبة لوحدها ----------

  scheduleAutoStart(room) {
    if (!this.rooms.has(room.code)) return;
    if (room.phase !== 'lobby') return;
    if (room.players.size < this.minPlayers) {
      clearTimeout(room.timers.autoStart);
      room.timers.autoStart = null;
      return;
    }
    if (room.timers.autoStart) return;
    const timer = setTimeout(() => {
      room.timers.autoStart = null;
      if (!this.rooms.has(room.code)) return;
      if (room.phase !== 'lobby') return;
      if (room.paused) return;
      if (room.players.size < this.minPlayers) return;
      this.begin(room);
    }, this.autoStartMs);
    if (timer.unref) timer.unref();
    room.timers.autoStart = timer;
  }

  begin(room) {
    if (!this.rooms.has(room.code)) return;
    if (room.phase !== 'lobby') return;
    if (room.paused) return;
    if (room.players.size < this.minPlayers) return;
    clearTimeout(room.timers.autoStart);
    room.timers.autoStart = null;

    room.deck = this.cfg.SHUFFLE === false ? proverbs.slice() : shuffled(proverbs);
    room.roundIndex = 0;
    room.chat = [];
    for (const p of room.players.values()) {
      p.score = 0;
      p.wins = 0;
    }
    this.pushSystem(room, `اللعبة بدأت — ${room.players.size} لاعبين`);
    this.startRound(room);
  }

  startRound(room) {
    if (!this.rooms.has(room.code)) return;
    if (room.paused) return;
    room.roundIndex += 1;
    if (room.roundIndex > this.cfg.TOTAL_ROUNDS) return this.finish(room);

    const proverb = room.deck[room.roundIndex - 1];
    room.round = {
      index: room.roundIndex,
      proverb,
      endsAt: Date.now() + this.cfg.ROUND_SECONDS * 1000,
      guesses: [],
      winner: null,
    };
    room.phase = 'playing';
    this.pushSystem(room, `جولة ${room.roundIndex} من ${this.cfg.TOTAL_ROUNDS}`);

    clearTimeout(room.timers.round);
    room.timers.round = setTimeout(() => this.endRound(room, null), this.cfg.ROUND_SECONDS * 1000);
    this.broadcast(room);
  }

  // ---------- الشات ----------

  guess(socket, rawText) {
    const room = this.roomOf(socket);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;
    room.lastActivity = Date.now();

    // kill switch كامل: اللعب واقف، فالتخمينات مش بتتحسب
    if (room.paused) {
      this.notify(socket, { kind: 'paused', text: 'اللعبة متوقفة مؤقتًا من الإدارة' });
      return;
    }

    const text = cleanText(rawText);
    if (!text) return;

    const now = Date.now();
    player.msgTimes = player.msgTimes.filter((t) => now - t < this.rateWindowMs);
    if (player.msgTimes.length >= this.rateMax) {
      this.notify(socket, {
        kind: 'rate',
        text: 'بعتّ رسايل كتير — استنى شوية وجرب تاني',
      });
      return;
    }
    // الرسالة المرفوضة بتحسب من الـ rate كمان، عشان الشتايم المتكرر يتهدى بسرعة
    player.msgTimes.push(now);

    const verdict = this.mod.checkText(text);
    if (!verdict.ok) {
      this.notify(socket, {
        kind: 'filter',
        text: 'رسالتك اتشالت — الكلام ده مش مسموح في اللعبة',
      });
      return;
    }

    const playing = room.phase === 'playing' && room.round && !room.round.winner;
    const correct = playing ? matchesAnswer(text, room.round.proverb) : false;

    const message = {
      id: this.nextMessageId(),
      kind: 'guess',
      name: player.name,
      playerId: socket.id,
      text,
      correct,
      round: room.round ? room.round.index : 0,
      at: now,
    };
    room.chat.push(message);
    this.trimChat(room);

    if (correct) {
      room.round.winner = player.name;
      room.round.guesses.push({ name: player.name, text, correct: true });
      player.score += this.cfg.POINTS_PER_WIN;
      player.wins += 1;
      this.endRound(room, player);
      return;
    }

    if (playing) room.round.guesses.push({ name: player.name, text, correct: false });
    this.broadcast(room);
  }

  // ---------- الإشراف ----------

  /** بلاغ على رسالة: بيتسجل في ملف عشان صاحبة المشروع تراجعه. */
  report(socket, payload, ack) {
    const room = this.roomOf(socket);
    const player = room ? room.players.get(socket.id) : null;
    if (!room || !player) {
      if (ack) ack({ ok: false, error: 'أنت مش في أوضة' });
      return false;
    }
    const messageId = String((payload && payload.messageId) || '').trim();
    const message = room.chat.find((m) => m.id === messageId && m.kind === 'guess');
    if (!message) {
      if (ack) ack({ ok: false, error: 'الرسالة دي مش موجودة' });
      return false;
    }
    const target = room.players.get(message.playerId);
    const entry = {
      at: new Date().toISOString(),
      room: room.code,
      round: room.round ? room.round.index : 0,
      reporter: player.name,
      reporterId: player.clientId,
      target: message.name,
      targetId: target ? target.clientId : null,
      messageId: message.id,
      text: message.text,
    };
    this.writeReport(entry);
    if (ack) ack({ ok: true });
    this.notify(socket, { kind: 'report', text: 'شكرًا — البلاغ اتسجل وهيتشاف' });
    return true;
  }

  writeReport(entry) {
    const file = this.cfg.REPORT_LOG || path.join(__dirname, '..', 'logs', 'reports.jsonl');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (error) {
      console.error(`[reports] مقدرتش أكتب البلاغ في ${file}: ${error.message}`);
    }
  }

  /** منع لاعب: مش هيتطابقوا في أوضة تانية. */
  block(socket, payload, ack) {
    const room = this.roomOf(socket);
    const player = room ? room.players.get(socket.id) : null;
    if (!room || !player) {
      if (ack) ack({ ok: false, error: 'أنت مش في أوضة' });
      return false;
    }
    const wanted = cleanName(payload && payload.name);
    const target = this.findPlayer(room, wanted);
    if (!target) {
      if (ack) ack({ ok: false, error: 'اللاعب ده مش موجود' });
      return false;
    }
    if (target.clientId === player.clientId) {
      if (ack) ack({ ok: false, error: 'مش ممكن تمنع نفسك' });
      return false;
    }
    this.addBlock(player.clientId, target.clientId);
    if (ack) ack({ ok: true, name: target.name });
    this.notify(socket, { kind: 'block', text: `${target.name} اتمنع — مش هتلاقوه في أوضة معاكم تاني` });
    return true;
  }

  findPlayer(room, name) {
    if (!name) return null;
    const key = normalizeArabic(name);
    for (const player of room.players.values()) {
      if (player.name === name || normalizeArabic(player.name) === key) return player;
    }
    return null;
  }

  addBlock(a, b) {
    if (!a || !b || a === b) return;
    if (!this.blocks.has(a)) this.blocks.set(a, new Set());
    if (!this.blocks.has(b)) this.blocks.set(b, new Set());
    this.blocks.get(a).add(b);
    this.blocks.get(b).add(a);
  }

  isBlocked(a, b) {
    if (!a || !b || a === b) return false;
    const set = this.blocks.get(a);
    return !!(set && set.has(b));
  }

  notify(socket, payload) {
    if (typeof socket.emit === 'function') {
      socket.emit('notice', payload);
      return;
    }
    this.io.to(socket.id).emit('notice', payload);
  }

  // ---------- اللعب ----------

  /** «العب تاني» بعد الترتيب النهائي: الأوضة بترجع للانتظار وتستنى تبدأ لوحدها. */
  again(socket, ack) {
    const room = this.roomOf(socket);
    if (!room) {
      if (ack) ack({ ok: false, error: 'أنت مش في أوضة' });
      return false;
    }
    if (room.phase !== 'finished') {
      if (ack) ack({ ok: false, error: 'اللعبة لسه شغالة' });
      return false;
    }
    clearTimeout(room.timers.round);
    clearTimeout(room.timers.next);
    room.phase = 'lobby';
    room.round = null;
    room.roundIndex = 0;
    room.chat = [];
    for (const p of room.players.values()) {
      p.score = 0;
      p.wins = 0;
    }
    this.scheduleAutoStart(room);
    if (ack) ack({ ok: true });
    this.broadcast(room);
    return true;
  }

  endRound(room, winner) {
    if (!this.rooms.has(room.code) || !room.round) return;
    clearTimeout(room.timers.round);
    room.phase = 'roundEnd';
    room.round.endedAt = Date.now();
    if (winner) {
      this.pushSystem(room, `${winner.name} عرف الإجابة: ${room.round.proverb.full}`);
    } else {
      this.pushSystem(room, `محدش عرف. الإجابة: ${room.round.proverb.full}`);
    }
    this.broadcast(room);

    clearTimeout(room.timers.next);
    room.timers.next = setTimeout(() => this.startRound(room), this.cfg.ROUND_PAUSE_MS);
  }

  finish(room) {
    clearTimeout(room.timers.round);
    clearTimeout(room.timers.next);
    room.phase = 'finished';
    // بنسيب آخر مثل ظاهر في الخلفية بدل ما الشاشة تفضل فاضية
    if (room.round) room.round.endsAt = null;
    const top = [...room.players.values()].sort((a, b) => b.score - a.score)[0];
    this.pushSystem(room, top ? `اللعبة خلصت — الأول: ${top.name} بـ ${top.score} نقطة` : 'اللعبة خلصت');
    this.broadcast(room);
  }

  // ---------- الأدمن ----------

  get kickTtlMs() {
    const v = Number(this.cfg.KICK_TTL_MS);
    return Number.isFinite(v) && v > 0 ? v : 10 * 60 * 1000;
  }

  socketById(id) {
    const sockets = this.io && this.io.sockets && this.io.sockets.sockets;
    if (!sockets || typeof sockets.get !== 'function') return null;
    return sockets.get(id) || null;
  }

  /** ليه اللاعب ده مايدخلش دلوقتي؟ null يعني مفيش مشكلة. */
  kickStatus(clientId, name) {
    const now = Date.now();
    const byId = this.kicks.get(clientId);
    if (byId && byId > now) return 'أنت متطرد من الأوض — استنى شوية وجرب تاني';
    const byName = this.kickNames.get(normalizeArabic(name || ''));
    if (byName && byName > now) return 'الاسم ده متطرد من الأوض — استنى شوية أو اختار اسم تاني';
    return null;
  }

  /**
   * طرد لاعب: بيتشال من الأوضة فورًا، وبيتمنع من الرجوع بنفس المعرّف
   * أو بنفس الاسم لمدة kickTtlMs (افتراضي ١٠ دقايق).
   */
  kick(options) {
    const p = options || {};
    const room = this.rooms.get(String(p.roomCode || '').toUpperCase());
    if (!room) return { ok: false, error: 'الأوضة دي مش موجودة' };

    const wanted = String(p.playerId || '');
    const player = room.players.get(wanted)
      || [...room.players.values()].find((x) => x.clientId === wanted || x.name === wanted);
    if (!player) return { ok: false, error: 'اللاعب ده مش موجود في الأوضة' };

    const until = Date.now() + this.kickTtlMs;
    this.kicks.set(player.clientId, until);
    this.kickNames.set(normalizeArabic(player.name), until);

    room.players.delete(player.id);
    room.lastActivity = Date.now();
    this.pushSystem(room, `${player.name} اتطرد من الأوضة`);

    const socket = this.socketById(player.id);
    if (socket) {
      try {
        socket.emit('notice', { kind: 'kicked', text: 'الإدارة طلعتك من الأوضة' });
      } catch (error) {
        console.error(`[admin] مقدرتش أبعت إشعار الطرد: ${error.message}`);
      }
    }
    this.broadcast(room);

    if (room.players.size === 0) {
      this.destroy(room);
    } else {
      if (room.phase !== 'lobby' && room.phase !== 'finished' && room.players.size < this.minPlayers) {
        this.finish(room);
      }
      this.scheduleAutoStart(room);
    }

    if (socket && typeof socket.disconnect === 'function') {
      try {
        socket.disconnect(true);
      } catch (error) {
        console.error(`[admin] مقدرتش أقطع اتصال اللاعب: ${error.message}`);
      }
    }

    return { ok: true, name: player.name, roomCode: room.code, until: new Date(until).toISOString() };
  }

  /** شيل رسالة من شات أوضة (بأمر من الأدمن). */
  deleteMessage(options) {
    const p = options || {};
    const room = this.rooms.get(String(p.roomCode || '').toUpperCase());
    if (!room) return { ok: false, error: 'الأوضة دي مش موجودة' };

    const id = String(p.messageId || '');
    const index = room.chat.findIndex((m) => m.id === id);
    if (index === -1) return { ok: false, error: 'الرسالة دي مش موجودة' };

    const [removed] = room.chat.splice(index, 1);
    room.lastActivity = Date.now();
    this.broadcast(room);
    return {
      ok: true,
      message: {
        id: removed.id,
        kind: removed.kind,
        name: removed.name || null,
        text: removed.text,
        at: removed.at,
      },
    };
  }

  /** كل الأوض واللاعبين والرسايل — لشاشة الأدمن بس. */
  adminRooms() {
    return [...this.rooms.values()].map((room) => ({
      code: room.code,
      phase: room.phase,
      paused: !!room.paused,
      roundIndex: room.round ? room.round.index : room.roundIndex,
      roundTotal: this.cfg.TOTAL_ROUNDS,
      playerCount: room.players.size,
      maxPlayers: this.maxPlayers,
      createdAt: room.createdAt,
      lastActivity: room.lastActivity,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        wins: p.wins,
      })),
      messages: room.chat.map((m) => ({
        id: m.id,
        kind: m.kind,
        name: m.name || null,
        text: m.text,
        at: m.at,
        correct: !!m.correct,
      })),
    }));
  }

  totals() {
    let players = 0;
    for (const room of this.rooms.values()) players += room.players.size;
    return { rooms: this.rooms.size, players };
  }

  /** مفتاح الإيقاف: off / entry (الدخول مقفول) / full (الدخول واللعب واقفين). */
  setKillSwitch(mode) {
    const next = String(mode || '');
    if (!['off', 'entry', 'full'].includes(next)) {
      return { ok: false, error: 'وضع مش معروف — استخدم off أو entry أو full' };
    }
    this.killSwitch = next;
    for (const room of this.rooms.values()) {
      if (next === 'full') this.freeze(room);
      else this.thaw(room);
    }
    for (const room of this.rooms.values()) this.broadcast(room);
    return { ok: true, mode: next };
  }

  /** بيسقّف الأوضة: بيوقف كل التايمرات ويسيب الوقت الباقي محفوظ. */
  freeze(room) {
    if (!room || room.paused || !this.rooms.has(room.code)) return;
    room.paused = true;
    const now = Date.now();
    if (room.timers.round) {
      clearTimeout(room.timers.round);
      room.timers.round = null;
      room.resumeRoundMs = room.round && room.round.endsAt ? Math.max(0, room.round.endsAt - now) : 0;
    }
    if (room.timers.next) {
      clearTimeout(room.timers.next);
      room.timers.next = null;
      room.resumeNextMs = this.cfg.ROUND_PAUSE_MS || 3000;
    }
    if (room.timers.autoStart) {
      clearTimeout(room.timers.autoStart);
      room.timers.autoStart = null;
    }
  }

  /** بيفك التوقف: التايمرات ترجع بالوقت اللي فاضل. */
  thaw(room) {
    if (!room || !room.paused) return;
    room.paused = false;
    const now = Date.now();

    if (room.round && room.phase === 'playing' && room.resumeRoundMs != null) {
      room.round.endsAt = now + room.resumeRoundMs;
      clearTimeout(room.timers.round);
      const timer = setTimeout(() => this.endRound(room, null), room.resumeRoundMs);
      if (timer.unref) timer.unref();
      room.timers.round = timer;
    }
    room.resumeRoundMs = null;

    if (room.phase === 'roundEnd') {
      clearTimeout(room.timers.next);
      const wait = room.resumeNextMs == null ? (this.cfg.ROUND_PAUSE_MS || 3000) : room.resumeNextMs;
      const timer = setTimeout(() => this.startRound(room), wait);
      if (timer.unref) timer.unref();
      room.timers.next = timer;
    }
    room.resumeNextMs = null;

    if (room.phase === 'lobby') this.scheduleAutoStart(room);
  }

  // ---------- أدوات ----------

  roomOf(socket) {
    const code = socket.data && socket.data.roomCode;
    return code ? this.rooms.get(code) : undefined;
  }

  pushSystem(room, text) {
    room.chat.push({ id: this.nextMessageId(), kind: 'system', text, at: Date.now() });
    this.trimChat(room);
  }

  trimChat(room) {
    if (room.chat.length > this.cfg.CHAT_LIMIT) {
      room.chat = room.chat.slice(-this.cfg.CHAT_LIMIT);
    }
  }

  /** الشات اللي بيتبعت للاعبين: حقول محددة بس (مفيش socket ids ولا بيانات داخلية). */
  publicChat(room) {
    return room.chat.map((m) => {
      if (m.kind === 'system') return { id: m.id, kind: 'system', text: m.text, at: m.at };
      return {
        id: m.id,
        kind: 'guess',
        name: m.name,
        text: m.text,
        correct: !!m.correct,
        round: m.round,
        at: m.at,
      };
    });
  }

  /**
   * حالة الأوضة اللي بتتبعت للاعبين.
   * مهم: الإجابة مش بتتبعت خالص غير بعد ما الجولة تخلص، عشان محدش يغش من الـ DevTools.
   */
  snapshot(room) {
    const revealed = room.phase === 'roundEnd' || room.phase === 'finished';
    const round = room.round;
    return {
      phase: room.phase,
      paused: !!room.paused,
      roundTotal: this.cfg.TOTAL_ROUNDS,
      roundSeconds: this.cfg.ROUND_SECONDS,
      roundIndex: Math.min(round ? round.index : room.roundIndex, this.cfg.TOTAL_ROUNDS),
      prompt: round ? round.proverb.prompt : null,
      // طول الإجابة بس (مش الإجابة) عشان الفراغ يبقى بعرض الكلمة المخفية
      answerLength: round ? [...round.proverb.answer].length : 0,
      hint: round ? round.proverb.hint : null,
      full: revealed && round ? round.proverb.full : null,
      answer: revealed && round ? round.proverb.answer : null,
      winner: round ? round.winner : null,
      endsAt: round && room.phase === 'playing' ? round.endsAt : null,
      guesses: revealed && round ? round.guesses : [],
      maxPlayers: this.maxPlayers,
      minPlayers: this.minPlayers,
      playerCount: room.players.size,
      players: [...room.players.values()]
        .map((p) => ({ name: p.name, score: p.score, wins: p.wins }))
        .sort((a, b) => b.score - a.score),
      chat: this.publicChat(room),
    };
  }

  broadcast(room) {
    if (!this.rooms.has(room.code)) return;
    this.io.to(room.code).emit('state', this.snapshot(room));
  }

  // ---------- تنضيف الأوض السايبة ----------

  startSweep() {
    if (!this.idleMs || this.sweep) return;
    const every = Math.min(this.idleMs, 60 * 1000);
    this.sweep = setInterval(() => this.sweepIdle(), every);
    if (this.sweep.unref) this.sweep.unref();
  }

  sweepIdle(now) {
    const at = now || Date.now();
    let removed = 0;
    for (const room of [...this.rooms.values()]) {
      const idle = at - (room.lastActivity || room.createdAt || 0);
      if (idle > this.idleMs) {
        this.destroy(room);
        removed += 1;
      }
    }
    return removed;
  }

  stop() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    for (const room of [...this.rooms.values()]) this.destroy(room);
  }
}

module.exports = { Rooms, cleanName, cleanText };
