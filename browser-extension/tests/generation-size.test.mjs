import test from 'node:test';
import assert from 'node:assert/strict';
import { sizeLabel } from '../lib/generation-size.ts';

test("user: Given the toolbar's settings chip, When a size is chosen, Then it reads as a ratio, pixels or 自动", () => {
  assert.equal(sizeLabel(undefined, false), '自动');
  assert.equal(sizeLabel(undefined, true), '自动');
  assert.equal(sizeLabel({ width: 16, height: 9 }, false), '16:9');
  assert.equal(sizeLabel({ width: 1536, height: 1024 }, true), '1536×1024');
  // Given a pixel width with an automatic height, Then the missing side reads 自动.
  assert.equal(sizeLabel({ width: 2048, height: null }, true), '2048×自动');
});
