import { useEffect, useRef, useState } from "react";
import LoadingEffect from "./LoadingEffect";
import { useMotion } from "../../lib/use-motion";

// wait: the result is being made; reveal: its image resolves out of a blur; hold: the revealed image stays until the cell's
// own image under it is painted; out: the layer fades away over that identical image; done: nothing is drawn.
type Phase = "wait" | "reveal" | "hold" | "out" | "done";
// The longest each step may take: an optional animation never holds back an available result.
const DECODE_MS = 2000, REVEAL_MS = 1400, UNDERNEATH_MS = 1500, OUT_MS = 500;

// Mounted per selected generation. Only one running when shown reveals; historical results never replay the effect.
export default function GenerationEffect({ running, image, failed }: { running: boolean; image: string; failed: boolean }) {
  const [phase, setPhase] = useState<Phase>(running ? "wait" : "done");
  const host = useRef<HTMLSpanElement>(null);
  const { reduced } = useMotion();
  // A failure stops the effect; with reduced motion an available result shows at once.
  if (phase !== "done" && (failed || (image && reduced))) setPhase("done");

  // The image is decoded before the reveal starts, so it resolves from its first frame instead of popping in half-drawn.
  useEffect(() => {
    if (phase !== "wait" || !image) return;
    let cancelled = false;
    const source = new Image();
    source.src = image;
    const timeout = setTimeout(() => { cancelled = true; setPhase("done"); }, DECODE_MS);
    // A result finishing in a background tab simply shows; there is no one to watch it resolve.
    source.decode().then(() => { if (!cancelled) setPhase(document.hidden ? "done" : "reveal"); }, () => { if (!cancelled) setPhase("done"); })
      .finally(() => clearTimeout(timeout));
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [phase, image]);

  useEffect(() => {
    if (phase === "reveal") {
      const timeout = setTimeout(() => setPhase(current => current === "reveal" ? "hold" : current), REVEAL_MS);
      return () => clearTimeout(timeout);
    }
    if (phase === "hold") {
      // The cell's own image is the same picture in the same box; once it is painted the layer can leave without a gap.
      const started = performance.now();
      let frame = 0;
      const check = () => {
        const underneath = host.current?.parentElement?.querySelector<HTMLImageElement>(".generation-cell img");
        if ((underneath?.complete && underneath.naturalWidth) || performance.now() - started > UNDERNEATH_MS) setPhase("out");
        else frame = requestAnimationFrame(check);
      };
      frame = requestAnimationFrame(check);
      return () => cancelAnimationFrame(frame);
    }
    if (phase === "out") {
      const timeout = setTimeout(() => setPhase("done"), OUT_MS);
      return () => clearTimeout(timeout);
    }
  }, [phase]);

  if (phase === "done") return null;
  return <LoadingEffect ref={host} className="generation-effect" data-phase={phase}
    onAnimationEnd={event => { if (event.animationName === "generation-reveal") setPhase(current => current === "reveal" ? "hold" : current); }}
    onTransitionEnd={event => { if (event.target === event.currentTarget && event.propertyName === "opacity") setPhase(current => current === "out" ? "done" : current); }}>
    {phase !== "wait" && <img className="generation-reveal" src={image} alt="" draggable={false} />}
  </LoadingEffect>;
}
