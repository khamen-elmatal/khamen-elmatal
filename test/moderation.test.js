'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createModeration, cleanName, squash } = require('../src/moderation');
const proverbs = require('../proverbs.json');

const mod = createModeration();

test('الكلام العادي بيعدي (أمثال وإجابات وأكل)', () => {
  const ok = [
    'عدس',
    'القرد في عين أمه غزال',
    'فول مدمس',
    'اللي ما يعرفش يقول عدس',
    'الغطاس',
    'الجار قبل الدار',
    'هههههه',
    'الحل غزال؟',
    'الدنيا كده',
    'دنياك',
    'قول يا معلم',
    'استنى استنى',
    'مش عارف والله',
  ];
  for (const text of ok) {
    assert.strictEqual(mod.checkText(text).ok, true, `اترفض بالغلط: ${text}`);
  }
});

test('كل الأمثال نفسها بتعدي الفلتر', () => {
  for (const proverb of proverbs) {
    for (const text of [proverb.prompt, proverb.full, proverb.answer, proverb.hint]) {
      assert.strictEqual(mod.checkText(text).ok, true, `مثل اترفض: ${text}`);
    }
  }
});

test('الشتايم المصرية بتترفض', () => {
  const bad = ['يا حمار', 'انت غبي', 'كلب', 'الغبي', 'يا بهيم', 'انت حقير', 'زبالة'];
  for (const text of bad) {
    const verdict = mod.checkText(text);
    assert.strictEqual(verdict.ok, false, `عدّى ومكانش المفروض: ${text}`);
    assert.strictEqual(verdict.category, 'insult');
  }
});

test('الكلام الجنسي بيترفض', () => {
  const bad = ['كسمك', 'شرموطة', 'سكس', 'متناك', 'طيز', 'عرص', 'قحبة'];
  for (const text of bad) {
    const verdict = mod.checkText(text);
    assert.strictEqual(verdict.ok, false, `عدّى ومكانش المفروض: ${text}`);
    assert.strictEqual(verdict.category, 'sexual');
  }
});

test('التحايل بالتشكيل والكشيدة والحروف المكررة والأرقام بيتكشف', () => {
  const tricks = ['غـــبـي', 'حَـمَار', 'غبببي', 'كـسـمـك', '7مار', 'شرمطططة', 'يا حماااار'];
  for (const text of tricks) {
    assert.strictEqual(mod.checkText(text).ok, false, `التحايل عدّى: ${text}`);
  }
  assert.strictEqual(squash('غــبـي'), squash('غبي'));
});

test('الإنجليزي بيترفض', () => {
  assert.strictEqual(mod.checkText('fuck you').ok, false);
  assert.strictEqual(mod.checkText('what a bitch').ok, false);
  assert.strictEqual(mod.checkText('hello friends').ok, true);
});

test('الرسالة الفاضية أو الرموز بس مش بلاغ', () => {
  assert.strictEqual(mod.checkText('').ok, true);
  assert.strictEqual(mod.checkText('   ').ok, true);
  assert.strictEqual(mod.checkText('!!!').ok, true);
});

test('الأسماء: مطلوب، مش قصير أوي، فيه حروف، وحد أقصى ١٦', () => {
  assert.strictEqual(mod.checkName('').ok, false);
  assert.strictEqual(mod.checkName('   ').ok, false);
  assert.strictEqual(mod.checkName('س').ok, false);
  assert.strictEqual(mod.checkName('12345').ok, false);

  const okName = mod.checkName('سلمى');
  assert.strictEqual(okName.ok, true);
  assert.strictEqual(okName.name, 'سلمى');

  const long = mod.checkName('اسم طويل جدًا جدًا جدًا');
  assert.strictEqual(long.ok, true);
  assert.strictEqual([...long.name].length <= 16, true);
  assert.strictEqual(cleanName('   كريم   '), 'كريم');
});

test('الاسم المسيء بيترفض', () => {
  assert.strictEqual(mod.checkName('حمار').ok, false);
  assert.strictEqual(mod.checkName('كسمك').ok, false);
  assert.strictEqual(mod.checkName('سلمى').ok, true);
});

test('قايمة الممنوع منفصلة وقابلة للتعديل', () => {
  // banned.json هو المصدر: تعديل الملف بغيره بيغيّر الفلتر من غير كود
  const custom = createModeration({ data: { words: { insult: ['بلبل'] } } });
  assert.strictEqual(custom.checkText('يا بلبل').ok, false);
  assert.strictEqual(custom.checkText('يا حمار').ok, true);
  assert.strictEqual(mod.checkText('يا بلبل').ok, true);
});
