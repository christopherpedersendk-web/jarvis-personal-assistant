import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const cmdSrc = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');
const navSrc = await readFile(new URL('../public/gui-navigation.js', import.meta.url), 'utf8');
const ctx = vm.createContext({ Date, Intl, URL });
vm.runInContext(cmdSrc, ctx);
vm.runInContext(navSrc, ctx);

test('Copenhagen dayRange handles normal days and spring/autumn DST transitions accurately', () => {
  const spring = ctx.JarvisToday.dayRange('2026-03-29T10:00:00Z');
  assert.equal((Date.parse(spring.end) - Date.parse(spring.start)) / 3600000, 23);
  const autumn = ctx.JarvisToday.dayRange('2026-10-25T10:00:00Z');
  assert.equal((Date.parse(autumn.end) - Date.parse(autumn.start)) / 3600000, 25);
  const winter = ctx.JarvisToday.dayRange('2026-12-03T10:00:00Z');
  assert.equal((Date.parse(winter.end) - Date.parse(winter.start)) / 3600000, 24);
});

test('Legacy planning routes (?view=plan, ?view=tasks, ?view=projects, ?view=calendar) map cleanly into the 4-view IA', () => {
  for (const legacy of ['plan', 'tasks', 'projects', 'calendar', 'organizer']) {
    const route = ctx.JarvisNavigation.fromURL(`https://synthetic.invalid/?view=${legacy}`);
    assert.equal(route.view, 'home', `${legacy} maps to Command Center`);
  }
  const legacyMeals = ctx.JarvisNavigation.fromURL('https://synthetic.invalid/?view=plan&section=meals');
  assert.equal(legacyMeals.view, 'food');
  assert.equal(legacyMeals.tab, 'meals');
});
