'use strict';

// مصادقة الأدمن: اسم وكلمة سر من متغيرات البيئة، جلسات في الذاكرة،
// و rate limit على محاولات الدخول.
//
// مفيش أي كلمة سر في الكود ولا في الريبو: ADMIN_USER و ADMIN_PASSWORD
// بس، ولو مش متظبطين الدخول بيترفض خالص (مفيش كلمة سر افتراضية).

const crypto = require('crypto');

const DEFAULT_SESSION_MS = 12 * 60 * 60 * 1000; // ١٢ ساعة
const DEFAULT_MAX_ATTEMPTS = 5;                 // ٥ محاولات…
const DEFAULT_WINDOW_MS = 5 * 60 * 1000;        // …في ٥ دقايق
const DEFAULT_LOCKOUT_MS = 15 * 60 * 1000;      // وقفل مؤقت بعدها

const COOKIE_NAME = 'khamen_admin';

function sha256(value) {
  return crypto.createHash('sha256').update(String(value == null ? '' : value), 'utf8').digest();
}

// مقارنة بوقت ثابت: بنقارن الهاش مش النص نفسه، عشان الطول ما يسرّبش حاجة.
function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function hashToken(token) {
  return sha256(token).toString('hex');
}

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * بيعمل مدير الجلسات.
 * config: ADMIN_USER, ADMIN_PASSWORD, واختياري ADMIN_SESSION_MS,
 *         ADMIN_MAX_ATTEMPTS, ADMIN_LOGIN_WINDOW_MS, ADMIN_LOCKOUT_MS.
 */
function createAdmin(options) {
  const opts = options || {};
  const cfg = opts.config || {};
  const clock = typeof opts.now === 'function' ? opts.now : Date.now;

  const user = String(cfg.ADMIN_USER == null ? '' : cfg.ADMIN_USER).trim();
  const password = String(cfg.ADMIN_PASSWORD == null ? '' : cfg.ADMIN_PASSWORD);
  const sessionMs = positive(cfg.ADMIN_SESSION_MS, DEFAULT_SESSION_MS);
  const maxAttempts = Math.floor(positive(cfg.ADMIN_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS));
  const windowMs = positive(cfg.ADMIN_LOGIN_WINDOW_MS, DEFAULT_WINDOW_MS);
  const lockoutMs = positive(cfg.ADMIN_LOCKOUT_MS, DEFAULT_LOCKOUT_MS);

  const sessions = new Map();  // hash(token) -> { user, expiresAt }
  const attempts = new Map();  // ip -> { times: [], lockedUntil }
  let lastSweep = 0;

  // مفيش كلمة سر افتراضية: من غير المتغيرين الاتنين، الأدمن مقفول.
  const enabled = !!(user && password);

  function sweep(now) {
    if (now - lastSweep < 60 * 1000) return;
    lastSweep = now;
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(key);
    }
    for (const [key, record] of attempts) {
      const stale = record.lockedUntil <= now && record.times.every((t) => now - t >= windowMs);
      if (stale) attempts.delete(key);
    }
  }

  function lockStatus(ip, now) {
    const record = attempts.get(ip);
    if (!record) return null;
    if (record.lockedUntil > now) {
      return { retryAfterMs: record.lockedUntil - now };
    }
    return null;
  }

  function login(input) {
    const now = clock();
    sweep(now);
    if (!enabled) {
      return {
        ok: false,
        status: 503,
        error: 'الأدمن مش متظبط — لازم ADMIN_USER و ADMIN_PASSWORD في متغيرات البيئة',
      };
    }

    const ip = String((input && input.ip) || 'unknown');
    const locked = lockStatus(ip, now);
    if (locked) {
      return {
        ok: false,
        status: 429,
        error: `محاولات دخول كتير — استنى ${Math.ceil(locked.retryAfterMs / 1000)} ثانية وجرب تاني`,
        retryAfterMs: locked.retryAfterMs,
      };
    }

    const record = attempts.get(ip) || { times: [], lockedUntil: 0 };
    record.times = record.times.filter((t) => now - t < windowMs);

    // الاتنين بيتقارنوا دايمًا، عشان الرد ما يقولش أنهي واحد الغلط.
    const userOk = safeEqual(String((input && input.username) || '').trim(), user);
    const passOk = safeEqual(String((input && input.password) || ''), password);

    if (!userOk || !passOk) {
      record.times.push(now);
      if (record.times.length >= maxAttempts) {
        record.lockedUntil = now + lockoutMs;
        record.times = [];
      }
      attempts.set(ip, record);
      const remaining = Math.max(0, maxAttempts - record.times.length);
      return {
        ok: false,
        status: 401,
        error: record.lockedUntil > now
          ? `محاولات كتير — الدخول مقفول ${Math.ceil(lockoutMs / 60000)} دقايق`
          : `الاسم أو كلمة السر غلط${remaining ? ` — فاضل ${remaining} محاولات` : ''}`,
        remaining,
      };
    }

    attempts.delete(ip);
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now + sessionMs;
    sessions.set(hashToken(token), { user, expiresAt });
    return { ok: true, token, user, expiresAt };
  }

  function session(token) {
    if (!token) return null;
    const key = hashToken(token);
    const found = sessions.get(key);
    if (!found) return null;
    if (found.expiresAt <= clock()) {
      sessions.delete(key);
      return null;
    }
    return { user: found.user, expiresAt: found.expiresAt };
  }

  function logout(token) {
    if (!token) return false;
    return sessions.delete(hashToken(token));
  }

  return {
    enabled,
    cookieName: COOKIE_NAME,
    sessionTtlMs: sessionMs,
    maxAttempts,
    windowMs,
    lockoutMs,
    login,
    session,
    logout,
    // للاختبارات والتشخيص بس — العدد مش المحتوى
    stats() {
      return { sessions: sessions.size, ips: attempts.size };
    },
  };
}

module.exports = {
  createAdmin,
  COOKIE_NAME,
  DEFAULT_SESSION_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_WINDOW_MS,
  DEFAULT_LOCKOUT_MS,
};
