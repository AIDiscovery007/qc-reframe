const LABELS = new Map([["minimal", "最低"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"]]);

/** How a reasoning effort reads in settings; an effort Reframe does not know keeps the CLI's own name. */
export function effortLabel(effort: string): string {
  return LABELS.get(effort) ?? effort;
}
