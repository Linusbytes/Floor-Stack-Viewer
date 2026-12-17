import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileNameOf, launcherHtml, localQuery, readEntries, remember, stackList, type StackEntry } from '../src/local/stackFile.ts';

const local = (name: string, at: number): StackEntry => ({ name, query: localQuery(name), at });
const project: StackEntry = { name: 'Block 5', query: '?project=.%2Fmine%2F', at: 5 };

test('the list is latest first, drops discarded stacks and adds ones made before it was kept', () => {
  const list = stackList([local('A', 1), project, local('Gone', 9), local('B', 7)], ['A', 'B', 'Old one', 'Block 5']);
  assert.deepEqual(list.map((e) => e.name), ['B', 'Block 5', 'A', 'Old one']);
  assert.equal(list[1], project, 'drawings added to a project do not make a second stack of its name');
  assert.equal(list[3].query, '?local=Old+one');
  assert.equal(stackList([local('A', 1)], null).length, 1, 'storage that cannot be read hides nothing');
});

test('opening a stack again moves it to the head once', () => {
  const list = remember([local('A', 1), local('B', 2)], local('A', 3));
  assert.deepEqual(list.map((e) => [e.name, e.at]), [['A', 3], ['B', 2]]);
});

test('damaged storage and foreign addresses are ignored', () => {
  assert.deepEqual(readEntries(null), []);
  assert.deepEqual(readEntries([null, 5, { name: 'x' }, { name: 'x', query: 'https://evil.example', at: 1 }, local('A', 1)]), [local('A', 1)]);
});

test('the file for File Explorer opens the right address, whatever the stack is called', () => {
  const name = 'L3 & L4 "rev B" </script><script>alert(1)</script> 层';
  const url = 'https://example.com/v/' + localQuery(name);
  const html = launcherHtml(name, url, false);
  const code = /<script>(.*)<\/script><\/body>/s.exec(html)![1];
  let went = '';
  new Function('location', code)({ replace: (u: string) => (went = u) });
  assert.equal(went, url);
  assert.equal(new URL(went).searchParams.get('local'), name);
  assert.equal(html.split('<script').length, 2, 'the name cannot add a script');
  assert.match(launcherHtml('A', 'http://127.0.0.1:4173/?local=A', true), /start\.bat/);
  assert.doesNotMatch(html, /start\.bat/);
});

test('file names are valid in Windows', () => {
  assert.equal(fileNameOf('Plumbing: L1/L2?'), 'Plumbing_ L1_L2_ - Floor Stack.html');
  assert.equal(fileNameOf(' . '), 'Stack - Floor Stack.html');
});
