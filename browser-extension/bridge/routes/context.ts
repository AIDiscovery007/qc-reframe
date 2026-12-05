// What a route module receives: the request being answered and the service it may use. Types only: Node erases this file.
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Fields } from "../../lib/creation-modes.ts";
import type { AgentAdapter, AgentRegistry } from "../agents.ts";
import type { BatchAdmission } from "../batch-admission.ts";
import type { BatchScheduler } from "../batch-scheduler.ts";
import type { BatchStore } from "../batches.ts";
import type { BoardStore } from "../boards.ts";
import type { CompatibilityChecker, Feature } from "../compatibility.ts";
import type { GalleryStore } from "../gallery.ts";
import type { GenerationOptions } from "../generation-admission.ts";
import type { GenerationOutputs } from "../generation-output.ts";
import type { GenerationPriority } from "../generation-queue.ts";
import type { ImageCollection } from "../image-collection.ts";
import type { ImageSettingsStore } from "../image-settings.ts";
import type { openGeneratedImage } from "../image-actions.ts";
import type { ImageStore } from "../images.ts";
import type { ReadSessions } from "../job-admission.ts";
import type { inspectMagpie } from "../magpie.ts";
import type { PluginInstructionsStore } from "../plugin-instructions.ts";
import type { ProjectStore } from "../projects.ts";
import type { prepareRestart } from "../restart.ts";
import type { ServiceGate } from "../service-gate.ts";
import type { SessionStore } from "../sessions.ts";
import type { TaskFeed } from "../task-feed.ts";
import type { SaveJob } from "../task-records.ts";
import type { TaskRuntime } from "../task-runtime.ts";
import type { ThumbnailStore } from "../thumbnails.ts";
import type { UpgradeService } from "../upgrade.ts";
import type { GenerationSettings, Job } from "../types.ts";

/** The request a route answers, parsed and authenticated by server.ts. */
export type RouteRequest = {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  query: URLSearchParams;
  json(status: number, value: unknown): void;
  /** Refuses a query key outside `allowed`, or one given twice. */
  validateQuery(allowed: string[]): void;
  includeHidden(): boolean;
  /** Aborts when the client goes away. */
  submission: AbortController;
  readSessions: ReadSessions;
  assertSessionRequestActive(): void;
  /** Runs a slow outside call without the service-wide mutation lock, then takes it back; refuses if the service began stopping meanwhile. */
  unlocked<T>(action: () => Promise<T>): Promise<T>;
};

/** Service-level flags that routes and the batch scheduler read and set. */
export type ServiceState = { shuttingDown: boolean; deletionFailed: boolean; cliStarting: boolean };

/** Everything the route modules may use (server.ts assembles it). */
export type App = {
  agents: AgentRegistry;
  allowShutdown: boolean;
  channel: string;
  batchAdmission: BatchAdmission;
  batchGenerationSettings: Map<string, GenerationSettings>;
  batches: BatchStore;
  boards: BoardStore;
  scheduler: BatchScheduler;
  cliBusy(): boolean;
  codexHost: AgentAdapter;
  gate: ServiceGate;
  compatibility: CompatibilityChecker;
  dataDir: string;
  gallery: GalleryStore;
  generationOutputs: GenerationOutputs;
  imageAction: typeof openGeneratedImage;
  imageCollection: ImageCollection;
  imageSettings: ImageSettingsStore;
  images: ImageStore;
  instanceId: string;
  pluginInstructions: PluginInstructionsStore;
  jobs: Map<string, Job>;
  magpieInspector: typeof inspectMagpie;
  projects: ProjectStore;
  publicBatch: BatchScheduler["view"];
  requireFeature(feature: Feature): Promise<void>;
  restart?: typeof prepareRestart;
  restartId?: string;
  root: string;
  runtime: TaskRuntime;
  startDataDir?: string;
  save: SaveJob;
  sessions: SessionStore;
  skillPath: string;
  startGeneration(job: Job, body: Fields, options?: GenerationOptions & { priority?: GenerationPriority }): Promise<Job>;
  state: ServiceState;
  taskFeed: TaskFeed;
  thumbnails: ThumbnailStore;
  upgrade: UpgradeService;
  version: string;
  server: Server;
  /** The port this service listens on. */
  port(): number;
};
