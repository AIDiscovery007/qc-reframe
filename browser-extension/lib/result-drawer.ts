type Request = { pending: boolean; error: string };
export type ResultDrawers = Record<string, Request>;
export type ResultDrawerAction = { key: string } & ({ type: "request" } | { type: "settled"; error?: string });

// A generation request's state is scoped to the selected project/path/version, never to a polling response.
export function resultDrawers(state: ResultDrawers, action: ResultDrawerAction): ResultDrawers {
  const next = action.type === "request" ? { pending: true, error: "" } : { pending: false, error: action.error || "" };
  return { ...state, [action.key]: next };
}
