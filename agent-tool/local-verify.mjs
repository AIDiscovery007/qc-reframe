#!/usr/bin/env node
// Backlog of steps only the maintainer's Mac can run: open PRs labelled needs-local-verify or carrying a
// `## 待本机验证` section, with their unchecked items and whether their CI passed. Read-only; uses `gh api` (REST).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const LABEL = 'needs-local-verify';
export const SECTION = '待本机验证';

/** Unchecked `- [ ]` items under the `## 待本机验证` heading, up to the next heading of the same or higher level. */
export function pendingItems(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex(line => /^##\s+待本机验证\s*$/.test(line));
  if (start < 0) return [];
  const items = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const match = line.match(/^\s*[-*]\s+\[ \]\s+(.+)$/);
    if (match) items.push(match[1].trim());
  }
  return items;
}

/** The PR's `ci` check on its head commit: passed only when completed with success. */
export function ciState(checkRuns) {
  const runs = (checkRuns ?? []).filter(run => run.name === 'ci');
  if (!runs.length) return 'not run';
  const latest = runs.toSorted((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
  if (latest.status !== 'completed') return 'running';
  return latest.conclusion === 'success' ? 'passed' : `failed (${latest.conclusion})`;
}

export function classify(pr, checkRuns) {
  const ci = ciState(checkRuns);
  return { number: pr.number, title: pr.title, url: pr.html_url, branch: pr.head?.ref, ci,
    action: ci === 'passed' ? 'verify' : 'skip: CI has not passed, the fixer is still pushing', pending: pendingItems(pr.body) };
}

function gh(...args) {
  return JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}
function repository() {
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  if (!match) throw Error(`origin 不是 GitHub 仓库：${url}`);
  return match[1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const json = process.argv.includes('--json');
    if (process.env.CLAUDE_CODE_REMOTE === 'true') console.error('提示：当前是云端会话，清单中的步骤要在维护者的 Mac 上执行。');
    const repo = repository();
    const numbers = new Set();
    for (const q of [`repo:${repo} is:pr is:open label:${LABEL}`, `repo:${repo} is:pr is:open "${SECTION}" in:body`]) {
      for (const item of gh('-X', 'GET', 'search/issues', '-f', `q=${q}`, '-f', 'per_page=100').items) numbers.add(item.number);
    }
    const backlog = [...numbers].sort((a, b) => a - b).map(number => {
      const pr = gh(`repos/${repo}/pulls/${number}`);
      return classify(pr, gh(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`).check_runs);
    });
    if (json) console.log(JSON.stringify(backlog, null, 2));
    else if (!backlog.length) console.log('没有待本机验证的 PR。');
    else for (const pr of backlog) {
      console.log(`#${pr.number} ${pr.title}\n  ${pr.url} (${pr.branch})\n  CI: ${pr.ci} → ${pr.action}`);
      for (const item of pr.pending) console.log(`  - [ ] ${item}`);
      if (!pr.pending.length) console.log(`  （正文没有未勾选项；全部完成后移除标签：gh pr edit ${pr.number} --remove-label ${LABEL}）`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
