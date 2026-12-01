import { useEffect, useRef } from "react";

/**
 * 生成中的提示词：逆向最后输出阶段 Agent 已经写出的提示词，只作进度显示。
 * 它不是结果：不能复制、编辑或生图，逆向完成后由保存的结果取代。新文字到达时，用户停在末尾才跟随到末尾。
 */
export default function PartialPrompt({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return <section className="partial-prompt" aria-label="生成中的提示词" aria-busy="true">
    <span className="partial-prompt-label">提示词生成中 · 完成后才能编辑、复制和生图</span>
    <div ref={box} className="partial-prompt-text" tabIndex={0}
      onScroll={event => { const { scrollHeight, scrollTop, clientHeight } = event.currentTarget; following.current = scrollHeight - scrollTop - clientHeight < 24; }}>{text}</div>
  </section>;
}
