export type BoardMode = "reenact" | "style" | "recreate";
export type BoardSize = { mode: "reference" } | { mode: "ratio"; aspectRatio: { width: number; height: number } } | { mode: "pixels"; imageSize: { width: number; height: number } };
export type BoardPathSettings = { instruction?: string; variant?: "figure" };
export type BoardSettings = {
  mode: BoardMode;
  paths: Record<BoardMode, BoardPathSettings>;
  count: number;
  size: BoardSize;
  language: "zh" | "en";
};

export const BOARD_MODES: readonly BoardMode[];
export const MAX_BOARD_REFERENCES: number;
export const MAX_BOARD_NAME: number;
export const MAX_BOARDS: number;
export const BOARD_SIZE_MODES: readonly BoardSize["mode"][];
export function defaultBoardSettings(): BoardSettings;
export function admitBoardName(value: unknown): string;
export function admitBoardProjects(value: unknown, isProjectId: (value: unknown) => boolean): string[];
export function admitBoardSettings(value: unknown): BoardSettings;
export function boardRunProblem(mode: string, input: { hasSubject: boolean; instruction?: string }): string;
export function boardRunGenerates(mode: string, hasSubject: boolean): boolean;
export function boardRunCounts(eligible: number, settings: { mode: string; hasSubject: boolean; count: number }): { reverses: number; images: number };
export function runProgress(items: { status: string }[]): { status: "running" | "completed" | "failed" | "cancelled"; size: number; active: number; completed: number; failed: number };
