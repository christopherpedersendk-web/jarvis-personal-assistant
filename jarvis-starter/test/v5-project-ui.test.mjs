import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('M18.4 auto-approve hard-off: no frontend module ever calls /api/self-development/:id/approve', async () => {
  for (const file of ['api.js', 'gui-navigation.js', 'chat-draft.js', 'view-command.js', 'view-food.js', 'view-home.js', 'view-agents.js', 'app.js']) {
    const src = await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\/api\/self-development\/[^'"`\s]*approve/, `${file} must never call self-development auto-approve`);
  }
});

test('Legacy manual creation forms (#project-form, #code-form, #task-form) are completely removed from index.html', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const legacyId of ['project-form', 'code-form', 'task-form', 'archived-projects']) {
    assert.doesNotMatch(html, new RegExp(`id="${legacyId}"`), `legacy #${legacyId} must not exist`);
  }
});
