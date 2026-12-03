import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('K redesigned UI uses concise Danish copy without legacy select dropdown walls', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const agents = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');
  assert.match(html, /<html lang="da">/);
  assert.doesNotMatch(html, /<select\b/i);
  assert.match(html, /Agenter &amp; Indstillinger/);
  assert.match(agents, /OpenClaw Skills/);
  assert.match(agents, /Read-only offentlige skills/);
});

test('H2/R11 skill source navigation preserves exact ID/version record when routing to Agents view', async () => {
  const navCode = await readFile(new URL('../public/gui-navigation.js', import.meta.url), 'utf8');
  const context = vm.createContext({ URL });
  vm.runInContext(navCode, context);
  const route = context.JarvisNavigation.fromURL('https://synthetic.invalid/?view=knowledge&source=skill%3Adaily-briefing%3A2.0.0');
  assert.equal(route.view, 'agents');
  assert.equal(route.sourceId, 'skill:daily-briefing:2.0.0');
  const roundtrip = context.JarvisNavigation.fromURL(context.JarvisNavigation.toURL('https://synthetic.invalid/', route).href);
  assert.equal(roundtrip.view, 'agents');
  assert.equal(roundtrip.sourceId, 'skill:daily-briefing:2.0.0');
});
