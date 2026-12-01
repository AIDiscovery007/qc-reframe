import test from "node:test";
import assert from "node:assert/strict";
import { agentInput, outputSchemaFor, outputSchema, recreateOutputSchema, parseResult } from "../bridge/agent.mjs";

const BASE = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/reference.png", instruction: "保留主体 / Keep subject 中英", referenceIndex: 0 };
const MODES = {
  recreate: {},
  style: {},
  reenact: { subjectImagePath: "/subject.png" },
  figure: { mode: "reenact", variant: "figure", subjectImagePath: "/subject.png" },
  "multi-reenact": { subjectImagePaths: ["/a.png", "/b.png"], subjects: [{ id: "a", role: "左", detail: "" }, { id: "b", role: "右", detail: "" }] },
  session: { sessionContext: { sources: [{ id: "t" }], messages: [{ threadId: "t", role: "user", text: "做一张海报" }] } },
};
const input = (name, language) => agentInput({ ...BASE, mode: name, ...MODES[name], ...(language ? { language } : {}) });
const texts = items => items.filter(item => item.type === "text").map(item => item.text);
const NOTE = { zh: "输出语言：本次只写中文提示词。", en: "输出语言：本次只写英文提示词。" };
// What a bilingual task text says; none of it may reach a single-language reverse.
const BILINGUAL = { zh: ["promptEn", "styleEn", "currentEn", "中英", " / Expression", " / Overall"],
  en: ["promptZh", "styleZh", "currentZh", "中英", "中文名后括注", "中文括注英文", " / Expression", " / Overall"] };

for (const language of ["zh", "en"]) {
  test(`user's ${language} reverse asks the Agent for that prompt language alone in every creation path`, () => {
    // Given a reverse admitted with one prompt language
    for (const name of Object.keys(MODES)) {
      // When Reframe builds the Agent input
      const all = texts(input(name, language));
      const note = all.filter(text => text.startsWith(NOTE[language]));
      const task = all.filter(text => !text.startsWith(NOTE[language]) && !text.includes(BASE.instruction) && !text.includes("做一张海报"));
      // Then one note names the language, and Reframe's own task text keeps no bilingual wording
      assert.equal(note.length, 1, name);
      for (const word of BILINGUAL[language]) assert.ok(!task.some(text => text.includes(word)), `${name} still says ${word}`);
      // And the user's own words pass through unchanged
      assert.ok(all.some(text => text.includes(BASE.instruction)), name);
    }
  });
}

test("user's reverse from an older batch without a prompt language still asks for both languages", () => {
  // Given a reverse with no prompt language
  for (const name of Object.keys(MODES)) {
    // When Reframe builds the Agent input
    const all = texts(input(name));
    // Then the bilingual task text is untouched and no language note is added
    assert.ok(all.some(text => text.includes("promptZh") && text.includes("promptEn")), name);
    assert.ok(!all.some(text => text.startsWith("输出语言：")), name);
  }
  assert.equal(outputSchemaFor("style"), outputSchema);
  assert.equal(outputSchemaFor("recreate"), recreateOutputSchema);
});

test("user's single-language recreate schema requires only that language's prompt, style anchor and element states", () => {
  // Given an English recreate
  const schema = outputSchemaFor("recreate", "en");
  // Then the other language is neither allowed nor required anywhere
  assert.deepEqual(Object.keys(schema.properties).includes("promptZh"), false);
  assert.ok(schema.required.includes("promptEn") && !schema.required.includes("promptZh"));
  const profile = schema.properties.editProfile;
  assert.deepEqual(profile.required, ["styleEn", "elements"]);
  assert.deepEqual(profile.properties.elements.items.required, ["label", "currentEn"]);
  assert.deepEqual(Object.keys(outputSchemaFor("reenact", "zh").properties).filter(key => key.startsWith("prompt")), ["promptZh"]);
  // And the shared bilingual schema is not changed by building it
  assert.ok(recreateOutputSchema.required.includes("promptZh") && recreateOutputSchema.required.includes("promptEn"));
});

test("user's single-language result keeps an empty prompt for the other language and fails when its own is missing", () => {
  const base = { title: "t", observations: [], negativePrompt: "", uncertainties: [] };
  // Given a Chinese result
  const result = parseResult(JSON.stringify({ ...base, promptZh: "猫" }), "style", "zh");
  // Then the other prompt is an empty string, not absent
  assert.equal(result.promptZh, "猫");
  assert.equal(result.promptEn, "");
  // And a stray other-language prompt is dropped rather than kept half-written
  assert.equal(parseResult(JSON.stringify({ ...base, promptZh: "猫", promptEn: "cat" }), "style", "zh").promptEn, "");
  // When the chosen language is missing or blank, the reverse fails instead of falling back to the other one
  assert.throws(() => parseResult(JSON.stringify({ ...base, promptEn: "cat" }), "style", "zh"), /结果缺少 promptZh/);
  assert.throws(() => parseResult(JSON.stringify({ ...base, promptZh: " ", promptEn: "cat" }), "style", "zh"), /Agent 未返回提示词/);
  // And a result without a language still needs both
  assert.throws(() => parseResult(JSON.stringify({ ...base, promptZh: "猫" }), "style"), /结果缺少 promptEn/);
});

test("user's single-language recreate keeps an edit profile in that language only", () => {
  const value = { title: "t", observations: [], promptEn: "a red mecha", negativePrompt: "", uncertainties: [],
    editProfile: { styleEn: "flat cel shading", styleZh: "平涂", elements: [{ label: "机甲", currentEn: "red armour", currentZh: "红色" }] } };
  // Given an English recreate whose Agent also wrote stray Chinese fields
  const { editProfile } = parseResult(JSON.stringify(value), "recreate", "en");
  // Then the saved profile is English only
  assert.equal(editProfile.styleEn, "flat cel shading");
  assert.equal(editProfile.styleZh, undefined);
  assert.equal(editProfile.elements[0].currentEn, "red armour");
  assert.equal(editProfile.elements[0].currentZh, undefined);
  // And a profile missing the chosen language is dropped while the prompt stays usable
  const missing = parseResult(JSON.stringify({ ...value, editProfile: { styleZh: "平涂", elements: [{ label: "机甲", currentZh: "红色" }] } }), "recreate", "en");
  assert.equal(missing.editProfile, undefined);
  assert.equal(missing.promptEn, "a red mecha");
});
