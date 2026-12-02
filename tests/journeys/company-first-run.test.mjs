import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { workspace, removeWorkspace, freshCheckout, rer, start } from './install-harness.mjs';

test('company setup publishes the trade welcome but keeps the setup source private', async t => {
 const directory = await workspace();
 let running;
 t.after(async () => {
  try { await running?.stop(); }
  finally { await removeWorkspace(directory); }
 });
 const root = await freshCheckout(directory, 'company');
 const answers = join(directory, 'answers.json');
 const about = 'We supply independent shops with coastal home goods.';
 const offer = 'Tidepool Linen Towels';
 await writeFile(answers, JSON.stringify({
  OWNER_EMAIL: 'owner@example.test',
  MAIL_PROVIDER: 'development',
  company: { name: 'Tidepool Wholesale', about, website: 'https://example.test/wholesale', offers: [{ name: offer }] },
 }), { mode: 0o600 });
 await rer(root, ['setup', '--answers', answers, '--non-interactive']);
 running = await start(root);

 const home = await fetch(running.origin, { redirect: 'manual' });
 assert.equal(home.status, 303);
 assert.equal(home.headers.get('location'), '/apply');
 const form = await fetch(running.origin + '/api/barrow/applications/form');
 assert.equal(form.status, 200);
 const config = await form.json();
 assert.equal(config.open, true);
 assert.deepEqual(config.welcome, { name: 'Tidepool Wholesale', about, website: 'https://example.test/wholesale' });

 for (const path of ['/src/first-run.json', '/src/first-run.json?raw', '/@fs' + root + '/src/first-run.json']) {
  const response = await fetch(running.origin + path);
  assert.ok([403, 404].includes(response.status), `${path} must be unavailable without a session (HTTP ${response.status})`);
  assert.equal((await response.text()).includes(offer), false);
 }
 assert.equal((await fetch(running.origin + '/api/barrow/state')).status, 401);
});
