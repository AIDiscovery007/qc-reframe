// 生成中的提示词 Partial Prompt：逆向最后输出阶段，Agent 的 JSON 答案还没写完时，从中取出已经写出的提示词，只作进度显示。
// 它不是结果：不保存、不能复制或生图，逆向完成后由解析并保存的结果取代。

const ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/**
 * The text written so far for `field` in an unfinished JSON answer: undefined before the field opens, decoded afterwards.
 * The key counts only where a key can stand (after `{` or `,`), so an observation quoting it is not mistaken for it.
 * A chunk that ends inside an escape leaves that escape out until the rest arrives.
 */
export function partialPrompt(text, field) {
  const start = new RegExp(`[{,]\\s*"${field}"\\s*:\\s*"`).exec(text);
  if (!start) return undefined;
  let value = "";
  for (let index = start.index + start[0].length; index < text.length; index++) {
    const char = text[index];
    if (char === '"') break;
    if (char !== "\\") { value += char; continue; }
    const code = text[index + 1];
    if (code === "u") {
      const hex = text.slice(index + 2, index + 6);
      if (!/^[\da-f]{4}$/i.test(hex)) break;
      value += String.fromCharCode(parseInt(hex, 16));
      index += 5;
    } else if (code in ESCAPES) {
      value += ESCAPES[code];
      index++;
    } else break;
  }
  return value;
}
