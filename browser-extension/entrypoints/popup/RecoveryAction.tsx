import { createContext, useContext } from "react";
import { recoveryLabel, recoveryTarget, type RecoverySection, type RecoverySource, type RecoveryTarget } from "../../lib/recovery";

export const RecoveryContext = createContext<((target: RecoveryTarget) => void) | null>(null);
/** `source` is what is known about the failure besides its text, such as the Agent and recovery of a failed task. */
export default function RecoveryAction({ error, source, currentSection }: { error?: string; source?: RecoverySource; currentSection?: RecoverySection }) {
  const open = useContext(RecoveryContext);
  const target = recoveryTarget(error, source);
  return open && target && target.section !== currentSection ? <button type="button" className="text-button" onClick={() => { open(target); }}>{recoveryLabel(target)}</button> : null;
}
