// Pi loads bridge/pi-extension.ts from its own install, so the package is not a dependency here.
// Declares only the API the extension uses; pi-cli.ts checks the installed Pi version before a task runs.
declare module "@earendil-works/pi-coding-agent" {
  export const SettingsManager: {
    create(cwd: string, agentDir?: string): { getBlockImages(): boolean };
  };
  export type ToolContent = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
  export type ExtensionAPI = {
    registerTool(tool: {
      name: string;
      label: string;
      description: string;
      parameters: unknown;
      execute(id: string, args: unknown, signal?: AbortSignal): Promise<{ content: ToolContent[]; details: object }>;
    }): void;
  };
}
