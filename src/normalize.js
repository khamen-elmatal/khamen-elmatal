'use strict';

// تطبيع عربي بسيط قبل مقارنة التخمين بالإجابة.
// الهدف: اللاعب ميتحاسبش على الهمزات ولا التاء المربوطة ولا التشكيل ولا المسافات.

// التشكيل والعلامات اللي بتتكتب فوق الحروف
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;

// كلمات ليها أكتر من شكل في الكلام اليومي (مش / ما، مو / ما)
const TOKEN_VARIANTS = {
  مش: 'ما',
  مو: 'ما',
};

function normalizeArabic(input) {
  const base = String(input == null ? '' : input)
    .replace(DIACRITICS, '')      // شيل التشكيل
    .replace(/\u0640/g, '')       // شيل الكشيدة ــــ
    .replace(/[أإآٱ]/g, 'ا')      // كل أشكال الألف تبقى ألف
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ى/g, 'ي')           // اللي / اللى
    .replace(/ة/g, 'ه')           // التاء المربوطة
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // شيل النقط والرموز والإيموجي
    .trim()
    .replace(/\s+/g, ' ');

  if (!base) return '';

  return base
    .split(' ')
    .map((token) => TOKEN_VARIANTS[token] || token)
    .join(' ');
}

// نسخة من غير مسافات: "ما يعرفش" = "مايعرفش"
function compact(text) {
  return normalizeArabic(text).replace(/\s+/g, '');
}

// نسخة من غير "ال" التعريف في أول كل كلمة: "الغطاس" = "غطاس"
function withoutAl(text) {
  return normalizeArabic(text)
    .split(' ')
    .map((token) => (token.length > 3 && token.startsWith('ال') ? token.slice(2) : token))
    .join('')
    .replace(/\s+/g, '');
}

function candidates(text) {
  return [compact(text), withoutAl(text)];
}

// المقارنة الفعلية: هل التخمين يطابق الإجابة (أو المثل كامل)؟
function matchesAnswer(guess, proverb) {
  if (!proverb) return false;
  const guessForms = candidates(guess);
  if (!guessForms[0]) return false;
  const targets = [proverb.answer, proverb.full]
    .concat(proverb.accepted || [])
    .filter(Boolean);

  return targets.some((target) => {
    const targetForms = candidates(target);
    return guessForms.some((g) => g && targetForms.some((t) => t && g === t));
  });
}

module.exports = { normalizeArabic, compact, withoutAl, matchesAnswer };
