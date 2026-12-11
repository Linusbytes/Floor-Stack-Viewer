import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { APP_TITLE, APP_VER } from '../src/appName.ts';

test('the version shown is the one in package.json, and the page title carries the name', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(APP_VER, pkg.version.split('.').slice(0, 2).join('.'));
  assert.equal(APP_TITLE, `Linus - Floor Stack Viewer Ver ${APP_VER}`);
  assert.ok(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').includes(`<title>${APP_TITLE}</title>`));
});
