import test from 'node:test';
import assert from 'node:assert/strict';
import { resultDrawers } from '../lib/result-drawer.ts';

const key = 'project:reenact:version-1';
const reduce = (state, action) => resultDrawers(state, { key, ...action });

test('user: Given a submission, When it is sent, Then the version shows it pending until it settles', () => {
  let state = reduce({}, { type: 'request' });
  assert.deepEqual(state[key], { pending: true, error: '' });
  state = reduce(state, { type: 'settled' });
  assert.deepEqual(state[key], { pending: false, error: '' });
});

test('user: Given a submission that fails, Then its error stays on its own version and a new request clears it', () => {
  let state = reduce(reduce({}, { type: 'request' }), { type: 'settled', error: 'connection lost' });
  assert.equal(state[key].error, 'connection lost');
  for (const other of ['other:reenact:version-1', 'project:style:version-1', 'project:reenact:version-2']) assert.equal(state[other], undefined);
  state = reduce(state, { type: 'request' });
  assert.deepEqual(state[key], { pending: true, error: '' });
});
