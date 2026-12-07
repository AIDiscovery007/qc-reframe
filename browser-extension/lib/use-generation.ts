import { useEffect, useEffectEvent, useMemo, useSyncExternalStore } from "react";
import { request } from "./client";
import { createGenerationSession, generationReadiness, type GenerationCallbacks, type GenerationInput } from "./generation-session";
import type { EditRequest } from "./recreate-edit.ts";
import type { Generation } from "./types";

export function useGeneration(input: GenerationInput & GenerationCallbacks & { generation?: Generation; compare?: boolean }) {
  const session = useMemo(() => createGenerationSession(input.job.id, request), [input.job.id]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.activate(), [session]);
  // Reads restart only when the shown generation's identity, status or asset changes, not on every new job object.
  const loadImage = useEffectEvent(() => session.loadImage(input.generation));
  const loadReference = useEffectEvent(() => session.loadReference(input.compare ? input.generation : undefined));
  const { id: generationId, status: generationStatus, imageAsset } = input.generation ?? {};
  useEffect(() => loadImage(), [session, generationId, generationStatus, imageAsset]);
  useEffect(() => loadReference(), [session, input.compare, generationId]);
  return { ...state, ...generationReadiness(input), act: (cancel = false, edit?: EditRequest) => session.act(edit ? { ...input, edit } : input, cancel, input), save: (generation: Generation) => session.save(generation, input) };
}
