import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentInput, runAgent, spriteOutputSchema } from "../bridge/agent.ts";
import { taskResources } from "../bridge/skill-resources.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillPath = join(root, ".agents/skills/sprite/SKILL.md");
const settings = { view: "platformer", action: "收伞甩水", frameCount: 4, style: "厚涂 Q 版" };
const frame = (name, contact = "ground") => ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact });
const plan = (overrides = {}) => ({
  title: "撑伞的邮差",
  observations: ["红色雨伞，伞骨八根", "邮差帽压低到眉上"],
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#1f3a5f", "#c0392b"], proportion: "约 3 头身" },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "邮差中立站姿全身，正侧面朝右", en: "the mail carrier in a neutral full-body stance, facing right in profile" },
  playback: "once",
  frames: [frame("ready"), frame("shake"), frame("spin", "air"), frame("settle")],
  negativePrompt: "地面, 投影",
  uncertainties: [],
  ...overrides,
});
const texts = input => input.filter(item => item.type === "text").map(item => item.text).join("\n");

test("user's sprite skill ships with its four references and names itself sprite", async () => {
  // Given the release copy of the sprite skill, When an Agent loads it, Then it declares its name and links every reference it relies on.
  const skill = await readFile(skillPath, "utf8");
  assert.match(skill, /^---\nname: sprite\ndescription: \S.+\n---\n/);
  for (const name of ["views", "actions", "consistency", "transparency"]) {
    assert.ok(skill.includes(`](references/${name}.md)`), `SKILL.md links references/${name}.md`);
    await access(join(dirname(skillPath), "references", `${name}.md`));
  }
});

test("user: Given a photo and sprite settings, When the planning input is built, Then the Agent sees the photo once, the settings as data and the sprite skill", () => {
  const input = agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: settings });
  // The photo is the only image, and the skill is the sprite skill.
  assert.deepEqual(input.filter(item => item.type === "localImage"), [{ type: "localImage", path: "/photos/postman.png" }]);
  assert.deepEqual(input.filter(item => item.type === "skill"), [{ type: "skill", name: "sprite", path: skillPath }]);
  const text = texts(input);
  // The view is named in the user's words; the free-text action and style reach the Agent quoted as data, not spliced into the rules.
  assert.match(text, /横版/);
  assert.ok(text.includes(JSON.stringify(settings.action)) && text.includes(JSON.stringify(settings.style)), "action and style are quoted");
  assert.match(text, /4 帧/);
  // The Agent must look closely at the photo, and is asked for the sprite plan, not alchemy's prompt fields.
  assert.match(text, /alchemy_inspect_image/);
  assert.doesNotMatch(text, /promptZh|promptEn|editProfile|\[SUBJECT\]/);
  // Without a style preference, nothing stands in for it.
  const plain = texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: { view: "top-down", action: "打喷嚏", frameCount: 6 } }));
  assert.match(plain, /俯视/);
  assert.match(plain, /6 帧/);
  assert.doesNotMatch(plain, /undefined|null/);
});

test("user's sprite planning refuses inputs that break the sprite path", () => {
  // Given a sprite task without its frozen settings, or with a subject image, When its input is built, Then it fails instead of planning from a guess.
  assert.throws(() => agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png" }), /互动精灵任务缺少精灵设置/);
  assert.throws(() => agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", subjectImagePath: "/photos/other.png", sprite: settings }), /互动精灵不接受主体图/);
  // Given another path's task carrying sprite settings, Then it is refused too.
  assert.throws(() => agentInput({ name: "alchemy", skillPath, mode: "recreate", imagePath: "/photos/postman.png", sprite: settings }), /完整复刻不接受精灵设置/);
});

test("user: Given a sprite task for a CLI Agent, When its resources are snapshotted, Then the Agent can read the sprite references and none of alchemy's", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reframe-sprite-resources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: join(root, "public/icon/128.png"), sprite: settings });
  const { references, skillText } = await taskResources(input, dir, { label: "Pi" });
  assert.deepEqual(Object.keys(references).sort(), ["references/actions.md", "references/consistency.md", "references/transparency.md", "references/views.md"]);
  assert.match(skillText.join("\n"), /^name: sprite$/m);
});

test("user: Given the Agent returns a sprite plan, When the reverse finishes, Then the result carries the parsed plan and the anchor prompt", async () => {
  // Given a runner that answers with a padded plan.
  const calls = [];
  const run = async args => { calls.push(args); return { text: JSON.stringify(plan({ title: "  撑伞的邮差 ", unknown: true })) }; };
  // When the sprite task runs through the Agent.
  const result = await runAgent({ run, mode: "sprite", sprite: settings, imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  // Then the runner was held to the sprite schema, with the sprite skill in its input.
  assert.equal(calls[0].schema, spriteOutputSchema);
  assert.deepEqual(calls[0].input.at(-1), { type: "skill", name: "sprite", path: skillPath });
  // And the result reads like any reverse (its prompt is the anchor prompt) while the plan travels whole and trimmed.
  assert.equal(result.title, "撑伞的邮差");
  assert.equal(result.promptZh, plan().anchorPrompt.zh);
  assert.equal(result.promptEn, plan().anchorPrompt.en);
  assert.equal(result.negativePrompt, "地面, 投影");
  assert.deepEqual(result.observations, plan().observations);
  assert.deepEqual(result.uncertainties, []);
  assert.deepEqual(result.sprite.frames.map(item => [item.name, item.contact]), [["ready", "ground"], ["shake", "ground"], ["spin", "air"], ["settle", "ground"]]);
  assert.deepEqual(result.sprite.character.palette, ["#1f3a5f", "#c0392b"]);
  assert.equal(result.sprite.playback, "once");
  assert.equal(result.sprite.unknown, undefined);
});

test("user: Given the sprite skill, When an Agent plans a run, a breathing loop or a one-off action, Then the skill tells it to choose once, move or loop", async () => {
  const skill = await readFile(skillPath, "utf8");
  const actions = await readFile(join(dirname(skillPath), "references", "actions.md"), "utf8");
  for (const value of ["once", "move", "loop"]) {
    assert.ok(skill.includes(`\`${value}\``), `SKILL.md lists playback ${value}`);
    assert.ok(actions.includes(`\`${value}\``), `actions.md explains when to use ${value}`);
  }
  assert.match(skill, /`playback`/);
  // Failure path: a run is a moving loop, not a one-off; the skill must say so rather than leave it to the contact rule.
  assert.match(actions, /跑[^\n]*`move`|`move`[^\n]*跑/);
  assert.match(actions, /待机呼吸[^\n]*`loop`|`loop`[^\n]*待机呼吸/);
});

test("user gets an explicit failure when the Agent's sprite plan does not fit the settings", async () => {
  // Given plans that break a rule, When the reverse finishes, Then it fails with the broken rule named, never a partial plan.
  const runWith = value => runAgent({ run: async () => ({ text: typeof value === "string" ? value : JSON.stringify(value) }), mode: "sprite", sprite: settings,
    imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  await assert.rejects(runWith(plan({ frames: plan().frames.slice(0, 3) })), /精灵计划帧数与设置不符（应为 4 帧）/);
  await assert.rejects(runWith(plan({ frames: [frame("a"), { ...frame("b"), poseZh: "" }, frame("c"), frame("d")] })), /第 2 帧缺少姿态/);
  await assert.rejects(runWith(plan({ anchorPrompt: { zh: "[SUBJECT] 站立", en: "[SUBJECT] standing" } })), /精灵计划含未替换的 \[SUBJECT\]/);
  await assert.rejects(runWith(plan({ observations: "看过了" })), /结果格式错误：observations/);
  await assert.rejects(runWith("not json"), /精灵计划无效/);
});

test("sprite output schema is strict enough for every Agent adapter", () => {
  // Codex requires strict structured output: every object closed and every property required; Claude Code and Pi read the same schema.
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum"]);
  const visit = (node, path) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `${path} uses unsupported keyword ${key}`);
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${path} is closed`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path} requires every property`);
      for (const [key, child] of Object.entries(node.properties)) visit(child, `${path}.${key}`);
    }
    if (node.type === "array") visit(node.items, `${path}[]`);
  };
  visit(spriteOutputSchema, "plan");
  assert.deepEqual(Object.keys(spriteOutputSchema.properties).sort(), ["anchorPrompt", "character", "frames", "negativePrompt", "observations", "playback", "style", "title", "uncertainties"]);
  assert.deepEqual(spriteOutputSchema.properties.playback, { type: "string", enum: ["once", "move", "loop"] });
  const frameSchema = spriteOutputSchema.properties.frames.items;
  assert.deepEqual(Object.keys(frameSchema.properties).sort(), ["contact", "durationMs", "name", "poseEn", "poseZh"]);
  assert.deepEqual(frameSchema.properties.contact.enum, ["ground", "air"]);
  assert.equal(frameSchema.properties.durationMs.type, "integer");
});
