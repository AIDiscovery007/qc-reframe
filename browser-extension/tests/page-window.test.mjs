import test from 'node:test';
import assert from 'node:assert/strict';
import { pageWindow } from '../lib/page-window.ts';

test('user: Given few pages, When paginating, Then every page number is shown', () => {
  assert.deepEqual(pageWindow(1, 1), [1]);
  assert.deepEqual(pageWindow(2, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(4, 7), [1, 2, 3, 4, 5, 6, 7]);
});

test('user: Given many pages, When on any page, Then the first, last and neighbours show with gaps elided', () => {
  assert.deepEqual(pageWindow(1, 14), [1, 2, 3, 4, 5, 'gap', 14]);
  assert.deepEqual(pageWindow(4, 14), [1, 2, 3, 4, 5, 'gap', 14]);
  assert.deepEqual(pageWindow(5, 14), [1, 'gap', 4, 5, 6, 'gap', 14]);
  assert.deepEqual(pageWindow(11, 14), [1, 'gap', 10, 11, 12, 13, 14]);
  assert.deepEqual(pageWindow(14, 14), [1, 'gap', 10, 11, 12, 13, 14]);
});

test('user: Given a page outside the range, Then the window clamps instead of inventing pages', () => {
  assert.deepEqual(pageWindow(0, 3), [1, 2, 3]);
  assert.deepEqual(pageWindow(20, 14), [1, 'gap', 10, 11, 12, 13, 14]);
  assert.deepEqual(pageWindow(1, 0), [1]);
});
