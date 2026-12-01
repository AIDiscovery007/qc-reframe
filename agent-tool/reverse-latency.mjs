#!/usr/bin/env node
// Reverse latency bench and summary against a running local Reframe service. `bench` submits real reverses (spends model
// quota) built from the public gallery samples; `summary` only reads <data>/logs/reverse-metrics.jsonl. Neither prints the
// service token, prompt text or image data; `--save` writes each result JSON for a side-by-side quality read.
import { readFile, appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const gallery = join(root, "browser-extension", "docs", "gallery");
const CASES = {
  recreate: { mode: "recreate", reference: "red-mecha/reference.png" },
  style: { mode: "style", reference: "urban-poster/reference.png" },
  paired: { mode: "style", reference: "watercolor-mug/reference.png", subject: "watercolor-mug/subject.png",
    instruction: "保留陶瓷杯的形状、视角和场景，只迁移参考图的水彩画法与配色。" },
  reenact: { mode: "reenact", reference: "watercolor-portrait/reference.png", subject: "watercolor-portrait/subject.png",
    instruction: "保留主体身份，重演模板的回眸姿态、光影与水彩画法。" },
  figure: { mode: "reenact", variant: "figure", reference: "red-mecha/reference.png", subject: "red-mecha/subject.jpg",
    instruction: "保留主体的画风与服饰，进入模板的姿态、构图与红色圆形背景。" },
};

const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: {
  port: { type: "string", default: "43197" }, data: { type: "string", default: join(root, "browser-extension", ".local") },
  cases: { type: "string", default: Object.keys(CASES).join(",") }, rounds: { type: "string", default: "1" },
  label: { type: "string" }, language: { type: "string" }, save: { type: "string" }, jobs: { type: "string" },
} });
if (!["bench", "summary"].includes(command)) {
  console.error("usage: reverse-latency.mjs bench --label NAME [--cases a,b] [--rounds N] [--language zh|en] [--save DIR] [--port 43197] [--data DIR]\n" +
    "       reverse-latency.mjs summary [--label NAME | --jobs id,id] [--data DIR]");
  process.exit(2);
}
const benchFile = join(values.data, "logs", "reverse-bench.jsonl");
const metricsFile = join(values.data, "logs", "reverse-metrics.jsonl");
const lines = async file => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line));

if (command === "bench") {
  if (!values.label) throw new Error("bench needs --label");
  const rounds = Number(values.rounds), names = values.cases.split(",");
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw new Error("--rounds must be 1–5");
  for (const name of names) if (!CASES[name]) throw new Error(`unknown case ${name}; known: ${Object.keys(CASES).join(", ")}`);
  if (values.language && !["zh", "en"].includes(values.language)) throw new Error("--language must be zh or en");
  const token = (await readFile(join(values.data, "config", "token"), "utf8")).trim();
  const base = `http://127.0.0.1:${values.port}`;
  const call = async (path, body) => {
    const response = await fetch(base + path, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${path}: ${response.status} ${value.error || ""}`);
    return value;
  };
  const dataUrl = async file => {
    const bytes = await readFile(join(gallery, file));
    return `data:image/${file.endsWith(".jpg") ? "jpeg" : "png"};base64,${bytes.toString("base64")}`;
  };
  const health = await call("/health");
  console.log(JSON.stringify({ service: base, version: health.version, label: values.label }));
  if (values.save) await mkdir(values.save, { recursive: true });
  for (let round = 1; round <= rounds; round++) for (const name of names) {
    const spec = CASES[name];
    const body = { mode: spec.mode, image: await dataUrl(spec.reference), ...(values.language ? { language: values.language } : {}),
      ...(spec.instruction ? { instruction: spec.instruction } : {}),
      ...(spec.subject ? { reenact: { subjectImage: await dataUrl(spec.subject), ...(spec.variant ? { variant: spec.variant } : {}) } } : {}) };
    const started = Date.now();
    const { id } = await call("/jobs", body);
    let job;
    do { await new Promise(r => setTimeout(r, 2000)); job = await call(`/jobs/${id}`); } while (job.status === "running" || job.status === "queued");
    const entry = { label: values.label, case: name, round, jobId: id, status: job.status, wallMs: Date.now() - started, at: new Date().toISOString(),
      ...(job.error ? { error: String(job.error).slice(0, 200) } : {}),
      ...(job.result ? { chars: Object.fromEntries(["promptZh", "promptEn"].map(key => [key, job.result[key]?.length ?? 0])) } : {}) };
    await mkdir(dirname(benchFile), { recursive: true });
    await appendFile(benchFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    if (values.save && job.result) await writeFile(join(values.save, `${values.label}-${name}-${round}.json`), JSON.stringify(job.result, null, 2));
    console.log(JSON.stringify(entry));
  }
}

// Summary: per job, where the time went; per label and case, the medians.
const bench = await lines(benchFile);
const wanted = values.jobs ? new Set(values.jobs.split(",")) : values.label ? new Set(bench.filter(b => b.label === values.label).map(b => b.jobId)) : null;
const records = [...await lines(`${metricsFile}.1`), ...await lines(metricsFile)].filter(r => !wanted || wanted.has(r.jobId));
const byJob = new Map(bench.map(b => [b.jobId, b]));
const median = list => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const rows = records.map(r => {
  const inspect = r.tools.filter(t => t.name === "alchemy_inspect_image"), reads = r.tools.filter(t => t.name === "alchemy_read_reference");
  const toolMs = r.tools.reduce((sum, t) => sum + ((t.end ?? t.start) - t.start), 0);
  return { jobId: r.jobId, label: byJob.get(r.jobId)?.label, case: byJob.get(r.jobId)?.case ?? r.kind, status: r.status, effort: r.effort, cli: r.cli,
    totalS: +(r.totalMs / 1000).toFixed(1), setupS: r.marks.turn != null ? +(r.marks.turn / 1000).toFixed(1) : null,
    finalS: r.marks.firstOutput != null && r.marks.turnEnd != null ? +((r.marks.turnEnd - r.marks.firstOutput) / 1000).toFixed(1) : null,
    modelCalls: r.calls.length, inspects: inspect.length, regions: inspect.reduce((n, t) => n + (t.regions || 0), 0), refReads: reads.length,
    toolS: +(toolMs / 1000).toFixed(1), input: r.usage?.input, cached: r.usage?.cached, output: r.usage?.output, reasoning: r.usage?.reasoning };
});
for (const row of rows) console.log(JSON.stringify(row));
const groups = Map.groupBy(rows.filter(r => r.status === "completed"), r => `${r.label ?? "-"} ${r.case}`);
for (const [key, group] of groups) console.log(JSON.stringify({ group: key, n: group.length,
  ...Object.fromEntries(["totalS", "setupS", "finalS", "modelCalls", "inspects", "refReads", "input", "output", "reasoning"].map(k => [k, median(group.map(r => r[k]))])) }));
