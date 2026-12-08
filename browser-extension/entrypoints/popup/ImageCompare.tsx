import { useState, type CSSProperties } from "react";
import { SliderPrimitive } from "./ui/slider";

/**
 * A result compared with its reference in place: both images lie on top of each other and a vertical line divides them,
 * the reference left of it, the result right of it. Dragging the line (or the arrow, Home and End keys) moves it: at the
 * far left the result shows whole, at the far right the reference.
 */
export default function ImageCompare({ reference, result }: { reference: string; result: string }) {
  const [split, setSplit] = useState(50);
  return <SliderPrimitive.Root className="image-compare" value={split} min={0} max={100} step={1} data-no-drag
    onValueChange={value => setSplit(typeof value === "number" ? value : value[0] ?? 0)} style={{ "--split": `${split}%` } as CSSProperties}>
    <SliderPrimitive.Control className="image-compare-control">
      <img data-side="result" src={result} alt="生成结果" draggable={false} />
      <span className="image-compare-reference"><img data-side="reference" src={reference} alt="参考图" draggable={false} /></span>
      <span className="editor-tag" data-side="reference">参考图</span>
      <span className="editor-tag" data-side="result">生成结果</span>
      <SliderPrimitive.Track className="image-compare-track">
        <SliderPrimitive.Thumb className="image-compare-line" aria-label="对比分界：左侧参考图，右侧生成结果" />
      </SliderPrimitive.Track>
    </SliderPrimitive.Control>
  </SliderPrimitive.Root>;
}
