'use strict';

const path = require('path');

// إعدادات اللعبة — كل حاجة في مكان واحد عشان تتظبط بسهولة.
// ممكن تتغير من غير كود عن طريق متغيرات البيئة (مفيدة في الاختبار).
const config = {
  TOTAL_ROUNDS: Number(process.env.TOTAL_ROUNDS || 10),      // عدد الجولات في اللعبة
  ROUND_SECONDS: Number(process.env.ROUND_SECONDS || 30),    // وقت الجولة
  ROUND_PAUSE_MS: Number(process.env.ROUND_PAUSE_MS || 3000), // راحة بين الجولات
  POINTS_PER_WIN: Number(process.env.POINTS_PER_WIN || 100),  // نقاط الفايز في الجولة

  // ---------- الأوضة العامة ----------
  MIN_PLAYERS: Number(process.env.MIN_PLAYERS || 2),          // أقل عدد عشان اللعبة تبدأ لوحدها
  MAX_PLAYERS: Number(process.env.MAX_PLAYERS || 6),          // أقصى عدد في الأوضة
  // لما يبقى فيه MIN_PLAYERS، الأوضة بتستنى المهلة دي وبعدها تبدأ لوحدها
  // (المهلة دي هي اللي بتسمح لغير اللاعبين إنهم يلحقوا يدخلوا قبل ما تقفل)
  AUTO_START_MS: Number(process.env.AUTO_START_MS || 2500),

  // ---------- الإشراف ----------
  BANNED_FILE: process.env.BANNED_FILE || path.join(__dirname, '..', 'banned.json'),
  CHAT_MAX_IN_WINDOW: Number(process.env.CHAT_MAX_IN_WINDOW || 5),  // ٥ رسايل…
  CHAT_WINDOW_MS: Number(process.env.CHAT_WINDOW_MS || 10000),      // …كل ١٠ ثواني
  REPORT_LOG: process.env.REPORT_LOG || path.join(__dirname, '..', 'logs', 'reports.jsonl'),

  // أوضة فاضية/سايبة من غير حركة بتتشال بعد المدة دي
  IDLE_ROOM_MS: Number(process.env.IDLE_ROOM_MS || 30 * 60 * 1000),

  CHAT_LIMIT: 120,
  PORT: Number(process.env.PORT || 3000),
  // ترتيب الأمثال عشوائي في كل لعبة. SHUFFLE=0 يخلي الترتيب زي ملف proverbs.json (مفيد للاختبار).
  SHUFFLE: process.env.SHUFFLE !== '0',
};

module.exports = config;
