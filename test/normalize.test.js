'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { normalizeArabic, matchesAnswer } = require('../src/normalize');
const proverbs = require('../proverbs.json');

const byId = (id) => proverbs.find((p) => p.id === id);

test('التطبيع بيوحد أشكال الحروف', () => {
  assert.strictEqual(normalizeArabic('اللّى'), normalizeArabic('اللي'));
  assert.strictEqual(normalizeArabic('إيد'), normalizeArabic('ايد'));
  assert.strictEqual(normalizeArabic('إن'), normalizeArabic('ان'));
  assert.strictEqual(normalizeArabic('أرض'), normalizeArabic('ارض'));
  assert.strictEqual(normalizeArabic('عوجة'), normalizeArabic('عوجه'));
  assert.strictEqual(normalizeArabic('  عدس  '), 'عدس');
  assert.strictEqual(normalizeArabic('عدس!!'), 'عدس');
  assert.strictEqual(normalizeArabic('مَش'), normalizeArabic('مش'));
});

test('اللي / اللى', () => {
  const p = byId('p01');
  assert.ok(matchesAnswer('اللى ما يعرفش يقول عدس', p));
  assert.ok(matchesAnswer('اللي ما يعرفش يقول عدس', p));
});

test('ما / مش', () => {
  const p = byId('p01');
  assert.ok(matchesAnswer('اللي مش يعرفش يقول عدس', p));
  assert.ok(matchesAnswer('اللي ما يعرفش يقول عدس', p));
  assert.ok(matchesAnswer('اللي مو يعرفش يقول عدس', p));
});

test('إ / ا في نفس الإجابة', () => {
  const p = byId('p07'); // إيد واحدة ما تصقفش
  assert.ok(matchesAnswer('إيد واحدة ما تصقفش', p));
  assert.ok(matchesAnswer('ايد واحده ما تصقفش', p));
  assert.ok(matchesAnswer('ايد واحدة مش تصقفش', p));
});

test('التشكيل والمسافات والنقط مش بتفرق', () => {
  const p = byId('p02'); // القرد في عين أمه غزال
  assert.ok(matchesAnswer('الْقِرْد فِي عَيْن أُمُّه غَزَال', p));
  assert.ok(matchesAnswer('القردفي عين أمه غزال', p));
  assert.ok(matchesAnswer('غزال!', p));
  assert.ok(matchesAnswer('  غزال  ', p));
});

test('ال التعريف مش شرط', () => {
  const p = byId('p23'); // المية تكدب الغطاس
  assert.ok(matchesAnswer('غطاس', p));
  assert.ok(matchesAnswer('الغطاس', p));
});

test('الإجابة الغلط مش بتتقبل', () => {
  const p = byId('p01');
  assert.strictEqual(matchesAnswer('فول', p), false);
  assert.strictEqual(matchesAnswer('عدس مدمس بالزيت', p), false);
  assert.strictEqual(matchesAnswer('', p), false);
  assert.strictEqual(matchesAnswer('   ', p), false);
});

test('كل الأمثال في الملف بتتقبل بإجابتها وبالمثل كامل', () => {
  assert.ok(proverbs.length >= 30, 'لازم ٣٠ مثل على الأقل');
  for (const p of proverbs) {
    assert.ok(p.prompt.includes('___'), `${p.id}: النص لازم يكون فيه فراغ`);
    assert.ok(p.full.includes(p.answer), `${p.id}: الإجابة لازم تكون جزء من المثل`);
    assert.ok(matchesAnswer(p.answer, p), `${p.id}: الإجابة نفسها`);
    assert.ok(matchesAnswer(p.full, p), `${p.id}: المثل كامل`);
  }
});
