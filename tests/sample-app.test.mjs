import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { startSampleApp, tmpProject } from './helpers.mjs';

test('sample app serves its pages and nothing outside its folder', async () => {
  // A real file with a served extension, one level above the app, so only the containment check can refuse it.
  const outside = new URL(`../examples/outside-${process.pid}.js`, import.meta.url);
  let app;
  try {
    await writeFile(outside, '// outside the sample app\n');
    app = await startSampleApp();
    for (const page of ['/', '/new.html', '/danger.html', '/app.js', '/style.css']) {
      assert.equal((await fetch(app.url + page)).status, 200, page);
    }
    assert.equal((await fetch(`${app.url}/..%2F${path.basename(outside.pathname)}`)).status, 404);
    assert.equal((await fetch(`${app.url}/missing.html`)).status, 404);
  } finally {
    await app?.close();
    await rm(outside, { force: true });
  }
});

test('tmpProject copies the walkthrough and rewrites baseUrl', async () => {
  const dir = await tmpProject('http://127.0.0.1:1234');
  const copy = JSON.parse(await readFile(`${dir}/walkthroughs/create-invoice.json`, 'utf8'));
  assert.equal(copy.baseUrl, 'http://127.0.0.1:1234');
});
