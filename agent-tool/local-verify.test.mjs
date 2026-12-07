import test from 'node:test';
import assert from 'node:assert/strict';
import { ciState, classify, pendingItems } from './local-verify.mjs';

test('only unchecked items inside the 待本机验证 section are pending', () => {
  const body = ['## 改动', '- [ ] not a local step', '## 待本机验证', '- [ ] 真实逆向：Codex 跑完整复刻', '- [x] 已验证项', '  * [ ] 重新加载扩展后刷新网页', '### 细节', '- [ ] 子标题下仍属本节', '## 其他', '- [ ] outside'].join('\n');
  assert.deepEqual(pendingItems(body), ['真实逆向：Codex 跑完整复刻', '重新加载扩展后刷新网页', '子标题下仍属本节']);
  assert.deepEqual(pendingItems('no section'), []);
  assert.deepEqual(pendingItems(null), []);
});

test('a PR is verified only when its latest ci check passed', () => {
  const run = (status, conclusion, started_at, name = 'ci') => ({ name, status, conclusion, started_at });
  assert.equal(ciState([]), 'not run');
  assert.equal(ciState([run('completed', 'success', '1', 'alert')]), 'not run');
  assert.equal(ciState([run('in_progress', null, '2')]), 'running');
  assert.equal(ciState([run('completed', 'failure', '1'), run('completed', 'success', '2')]), 'passed');
  assert.equal(ciState([run('completed', 'success', '1'), run('completed', 'failure', '2')]), 'failed (failure)');
  const pr = { number: 7, title: 't', html_url: 'u', head: { ref: 'b' }, body: '## 待本机验证\n- [ ] x' };
  assert.equal(classify(pr, [run('completed', 'success', '1')]).action, 'verify');
  assert.match(classify(pr, []).action, /^skip/);
});
