'use strict';

// فلتر الكلام والأسماء.
// القايمة نفسها في banned.json (ملف منفصل عشان تتظبط من غير كود).
//
// الفكرة: بنطبّع النص الأول (شيل التشكيل، وحد الحروف، شيل الرموز، فك الأرقام
// اللي بتستبدل حروف، واضغط الحروف المكررة) وبعد كده بنقارن بالكلمات والجذور.
// كده «كـــسسسم» و«كسم» و«ك3سم» كلهم بيتقروا نفس الحاجة.

const fs = require('fs');
const path = require('path');
const { normalizeArabic } = require('./normalize');

const DEFAULT_FILE = path.join(__dirname, '..', 'banned.json');

const MAX_NAME = 16;
const MIN_NAME = 2;

// أرقام شائعة بدل الحروف في الشات المصري
const LEET = { 3: 'ع', 5: 'خ', 6: 'ط', 7: 'ح', 9: 'ص' };

// لواحق عربية شائعة بتتزق على الكلمة (كسم + ك = كسمك)
const SUFFIXES = [
  '', 'ك', 'كوا', 'كو', 'كم', 'ها', 'هم', 'ه', 'ي', 'و', 'ا',
  'ات', 'ين', 'ية', 'نا', 'ني', 'وش', 'تك', 'تكم', 'ه', 'هو',
];

function cleanName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
}

// تطبيع زيادة للفحص: أرقام بدل حروف + ضغط الحروف المكررة
function squash(input) {
  const normalized = normalizeArabic(String(input == null ? '' : input));
  return normalized
    .replace(/[35679]/g, (digit) => LEET[digit] || digit)
    .replace(/(\p{L})\1+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactTerm(raw) {
  return squash(raw).replace(/\s+/g, '');
}

// الكلمة أو أي شكل منها بلاحقة شائعة (كسم / كسمك / الكسم)
function wordMatches(token, term) {
  const forms = [token];
  if (token.startsWith('ال') && token.length > 2) forms.push(token.slice(2));
  for (const form of forms) {
    if (form === term) return true;
    if (form.length > term.length && form.startsWith(term)) {
      if (SUFFIXES.includes(form.slice(term.length))) return true;
    }
  }
  return false;
}

function loadData(file) {
  const target = file || DEFAULT_FILE;
  const raw = fs.readFileSync(target, 'utf8');
  return JSON.parse(raw);
}

function buildRules(data) {
  const words = [];
  const stems = [];
  const collect = (group, bucket) => {
    if (!group) return;
    for (const [category, list] of Object.entries(group)) {
      for (const raw of list || []) {
        const term = compactTerm(raw);
        if (term) bucket.push({ term, category });
      }
    }
  };
  collect(data.words, words);
  collect(data.stems, stems);
  const english = (data.english || []).map((w) => String(w).toLowerCase().trim()).filter(Boolean);
  const allow = (data.allow || []).map(compactTerm).filter(Boolean);
  return { words, stems, english, allow };
}

/**
 * بيعمل فلتر من banned.json.
 * ممكن تتمرر قواعد جاهزة في الاختبار: createModeration({ data: {...} })
 */
function createModeration(options) {
  const opts = options || {};
  let data = opts.data;
  if (!data) {
    try {
      data = loadData(opts.file);
    } catch (error) {
      console.error(`[moderation] مقدرتش أقرا ${opts.file || DEFAULT_FILE}: ${error.message}`);
      data = {};
    }
  }
  const rules = buildRules(data);

  function checkText(raw) {
    const text = String(raw == null ? '' : raw);
    const squashed = squash(text);
    if (!squashed) return { ok: true };

    const tokens = squashed.split(' ').filter((t) => t && !rules.allow.includes(t));

    for (const entry of rules.words) {
      if (tokens.some((token) => wordMatches(token, entry.term))) {
        return { ok: false, category: entry.category };
      }
    }
    for (const entry of rules.stems) {
      // جوه الكلمة الواحدة بس: لو قارنّا النص كله ملزوق، «الدنيا كده» بتبقى
      // «الدنياكده» وفيها «نياك» بالغلط.
      if (entry.term.length >= 3 && tokens.some((token) => token.includes(entry.term))) {
        return { ok: false, category: entry.category };
      }
    }
    const latin = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    for (const word of rules.english) {
      if (latin.includes(word)) return { ok: false, category: 'english' };
    }
    return { ok: true };
  }

  function checkName(raw) {
    const name = cleanName(raw);
    if (!name) return { ok: false, error: 'اكتب اسمك الأول' };
    if (name.length < MIN_NAME) return { ok: false, error: 'الاسم قصير أوي — حرفين على الأقل' };
    if (!/\p{L}/u.test(name)) return { ok: false, error: 'الاسم لازم يكون فيه حروف' };
    const verdict = checkText(name);
    if (!verdict.ok) return { ok: false, error: 'الاسم ده مش مناسب — اختار اسم تاني' };
    return { ok: true, name };
  }

  return { checkText, checkName, rules, maxName: MAX_NAME, minName: MIN_NAME };
}

module.exports = { createModeration, cleanName, squash, wordMatches, MAX_NAME, MIN_NAME, DEFAULT_FILE };
