// 任务受理 Job Admission：手动逆向与批次条目启动前的检查与冻结。
// 两个入口返回同一种受理记录，受理本身不写任何东西；server.ts 的 launchJob 只读这份记录完成保存、当前版本与执行。
import { readFile } from "node:fs/promises";
import { admitGeneration, admitInput, admitSpriteSettings } from "../lib/creation-modes.ts";
import { requestedImageSize } from "../lib/image-size.ts";
import { admitAutoGeneration, type GenerationRequest } from "../lib/generation-request.ts";
import { isProjectId } from "../lib/ids.ts";
import { validateGenerationOptions } from "./generation-preparation.ts";
import { admitSpriteRequest } from "./sprite-generation.ts";
import { referenceRatio } from "./reference-ratio.ts";
import { projectIdFor } from "./projects.ts";
import { sessionIds } from "./sessions.ts";
import { bad, decodeImage, decodeSubjects, sourceUrlFor } from "./http.ts";
import { errorStatus } from "./errors.ts";
import type { Fields, SpriteSettings } from "../lib/creation-modes.ts";
import type { AgentRegistry } from "./agents.ts";
import type { GenerationPreparation, PreparedGeneration } from "./generation-preparation.ts";
import type { ImageStore } from "./images.ts";
import type { PluginInstructionsStore } from "./plugin-instructions.ts";
import type { ProjectStore, ProjectSummary } from "./projects.ts";
import type { ServiceGate } from "./service-gate.ts";
import type { SessionStore } from "./sessions.ts";
import type {
  AspectRatio, Batch, BatchItem, Capture, DecodedSubject, GenerationSettings, ImageBytes, ImageFormat, ImageSize, Job, LoadedImage, Mode, ModelSelection,
  PromptLanguage, ReenactVariant, SessionSource,
} from "./types.ts";

/** The generation a reverse admits with it; see createJobAdmission. */
export type AutoGenerationRecord = PreparedGeneration & { options: { language: PromptLanguage; aspectRatio?: AspectRatio; imageSize?: ImageSize }; count?: number; followReference?: boolean };
/** One admitted reverse, as launchJob (server.ts) reads it; see the list below. */
export type JobRecord = {
  mode: Mode; projectId?: string; reference: { asset: string } | ImageBytes; referenceIndex: number; instruction?: string;
  reenact?: { basePrompt?: string; promptSourceJobId?: string; variant?: ReenactVariant };
  subject?: ImageBytes | { asset: string; extension: ImageFormat }; subjects?: DecodedSubject[]; sessions?: SessionSource[];
  /** 互动精灵冻结的精灵设置（已修剪）；只有互动精灵任务带。 */
  sprite?: SpriteSettings;
  sourceUrl: string; capture: Capture; agent: ModelSelection & { agent?: string }; pluginInstructions?: string; autoGeneration?: AutoGenerationRecord;
  jobId?: string; batchId?: string; becomesCurrent: boolean; pinCurrent?: string;
};
/** Runs `read` with the mutation lock released while sessions are read (server.ts). */
export type ReadSessions = <T>(read: (signal: AbortSignal) => Promise<T>, check?: boolean) => Promise<T>;
export type JobAdmission = ReturnType<typeof createJobAdmission>;

/**
 * Check a reverse start and freeze everything its execution needs into one record, before anything is written.
 * Callers hold the bridge mutation lock from admission through launch, so what admission read stays true.
 * - `fromRequest(body, { readSessions, signal })`: a manual POST /jobs; `readSessions` releases the lock while sessions are read.
 * - `fromBatchItem(batch, item, { signal })`: a queued batch item, from what its batch froze at acceptance.
 *   Only live conditions are checked again: CLI and model state, the project, the generation channel and the skill file.
 *   A mood board run's item reverses under the run's path, subject and instruction, and only adds to its project's history.
 *
 * The record:
 * - `mode`, `referenceIndex`, `instruction?`, `reenact?` ({ basePrompt, promptSourceJobId?, variant? }), `sourceUrl`, `capture`
 * - `projectId?`: the existing project; without it launch registers the reference as a project
 * - `reference`: `{ asset }` when the image is already stored, else `{ bytes, extension }` for launch to store
 * - `subject?` and `subjects?`: decoded subject images (a mood board run's subject is `{ asset, extension }`, already stored); `sessions?`: metadata of the selected sessions
 * - `agent`: the reverse Agent and model settings; `pluginInstructions`: the instruction snapshot (absent in old batches)
 * - `autoGeneration?`: { options, modelSettings, sizeSnapshot, count?, followReference? } for the generation that follows the reverse
 * - `jobId?`: the id a batch gave the item at acceptance
 * - `becomesCurrent`: whether the job becomes its project's current version for the mode
 * - `pinCurrent?`: otherwise, the job to record as current, or "new" when the mode has none, so the new job does not take over as the newest of the mode
 */
// A pixel size of about one megapixel at a reference's ratio, for Magpie to normalize into one of its legal sizes.
// Fields of an object the caller already admitted; anything else reads as no fields.
const admittedFields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
const ratioSize = ({ width, height }: AspectRatio): ImageSize => {
  const scale = Math.sqrt(1024 * 1024 / (width * height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

export function createJobAdmission({ projects, jobs, images, agents, generation, pluginInstructions, sessions, gate, skillPath, spriteSkillPath, batchGenerationSettings }: {
  projects: Pick<ProjectStore, "summary" | "get">; jobs: Map<string, Job>; images: Pick<ImageStore, "load" | "read" | "assetFor">; agents: Pick<AgentRegistry, "selection">;
  generation: Pick<GenerationPreparation, "prepare" | "check" | "restoreBatch" | "sizeFor">; pluginInstructions: Pick<PluginInstructionsStore, "snapshot">;
  sessions: Pick<SessionStore, "metadata">; gate: Pick<ServiceGate, "assert">; skillPath: string; spriteSkillPath: string; batchGenerationSettings: Map<string, GenerationSettings>;
}) {
  // An automatic generation is admitted with its reverse, so it cannot fail later on settings chosen after the start.
  const freezeGeneration = async (options: GenerationRequest, frozen: PreparedGeneration | undefined, signal?: AbortSignal): Promise<AutoGenerationRecord> => {
    const { modelSettings, sizeSnapshot } = await generation.prepare(options, { frozen, signal });
    const admitted: AutoGenerationRecord = { options: { ...structuredClone(options), imageSize: requestedImageSize(options.imageSize) }, modelSettings, sizeSnapshot };
    await generation.check(modelSettings, signal);
    return admitted;
  };
  // 互动精灵由 sprite 技能规划，其他路径由 alchemy 技能逆向；缺哪个就明确失败，不换用另一个技能。
  const assertSkill = async (mode: Mode) => {
    if (mode === "sprite") {
      try { await readFile(spriteSkillPath); }
      catch { throw bad("找不到互动精灵技能，请重新安装本机服务", 503); }
      return;
    }
    try { await readFile(skillPath); }
    catch { throw bad("找不到 Alchemy 技能，请设置 ALCHEMY_SKILL_PATH", 503); }
  };
  // The job becomes the mode's current version only when it reverses the project's current reference from its current input.
  // A `history` job (a mood board run) never becomes current.
  const placement = (project: ProjectSummary | undefined, mode: Mode, asset: string | undefined, { referenceJobId, inputRevision, history = false }: { referenceJobId?: unknown; inputRevision?: number; history?: boolean } = {}): { becomesCurrent: boolean; pinCurrent?: string } => {
    if (!project) return { becomesCurrent: true };
    const currentJobId = project.inputVersions?.[mode] ?? projects.get(project.id)?.jobs.find(job => job.mode === mode)?.id;
    const historical = referenceJobId !== undefined && referenceJobId !== currentJobId;
    const becomesCurrent = !history && asset === project.imageAsset && !historical && (inputRevision === undefined || inputRevision === project.inputRevision);
    // Without a recorded version the newest job of the mode counts as current, so a job that must not become current
    // records the one before it, or "new" when there is none.
    return { becomesCurrent, ...(!becomesCurrent && project.inputVersions?.[mode] === undefined ? { pinCurrent: currentJobId !== undefined && jobs.has(currentJobId) ? currentJobId : "new" } : {}) };
  };

  return {
    async fromRequest(body: Fields, { readSessions, signal }: { readSessions?: ReadSessions; signal?: AbortSignal } = {}): Promise<JobRecord> {
      gate.assert("task");
      let autoGeneration: AutoGenerationRecord | undefined;
      if (body.generation !== undefined) {
        const requested = admitAutoGeneration(body.generation);
        admitGeneration(body.mode, !!body.reenact);
        // 互动精灵's automatic generation is the anchor at the plan's framing: a framing option is refused now, not after the reverse.
        if (body.mode === "sprite") admitSpriteRequest("sprite", requested, true);
        autoGeneration = await freezeGeneration(requested, undefined, signal);
      }
      const { bytes, extension } = decodeImage(body.image);
      // A reverse without a project brings its reference in; one with a project reuses the stored reference.
      const admitted = admitInput(body.mode, body, { stage: "reverse", reference: { bytes: bytes.length, entering: body.projectId === undefined } });
      let selectedSessions: SessionSource[] | undefined;
      if (body.mode === "session") {
        const ids = sessionIds(body.sessionIds, true);
        try {
          if (!readSessions) throw bad("无法读取所选会话，请刷新后重试", 503);
          selectedSessions = await readSessions(signal => sessions.metadata(ids, signal));
        }
        catch (error) { throw errorStatus(error) ? error : bad("无法读取所选会话，请刷新后重试", 503); }
        gate.assert("task");
      }
      let project: ProjectSummary | undefined, reference: JobRecord["reference"] = { bytes, extension };
      if (body.projectId !== undefined) {
        if (!isProjectId(body.projectId)) throw bad("项目编号无效");
        project = projects.summary(body.projectId);
        if (!project) throw bad("项目不存在", 404);
        const { inputRevision, referenceJobId } = body;
        if (inputRevision !== undefined && (typeof inputRevision !== "number" || !Number.isSafeInteger(inputRevision) || inputRevision < 0)) throw bad("项目输入版本无效");
        if (inputRevision !== undefined && inputRevision !== project.inputRevision) throw bad("项目输入已在其他窗口更新，请重新打开项目", 409);
        if (referenceJobId === undefined) {
          // The project's reference is stored already; a history version may predate content addressing, so launch stores its bytes.
          const asset = project.imageAsset;
          if (!asset || !bytes.equals(await images.read(asset))) throw bad("参考图与项目不一致，请重新选择项目");
          reference = { asset };
        } else {
          const source = typeof referenceJobId === "string" ? jobs.get(referenceJobId) : undefined;
          if (!source || source.projectId !== project.id) throw bad("历史参考图不属于当前项目");
          if (!bytes.equals((await images.load(source)).bytes)) throw bad("参考图与项目不一致，请重新选择项目");
        }
      } else if (body.referenceJobId !== undefined || body.inputRevision !== undefined) throw bad("请提供项目编号");
      let subject: ImageBytes | undefined, subjects: DecodedSubject[] | undefined, reenact: JobRecord["reenact"];
      if (admitted.shape === "many") {
        subjects = decodeSubjects(admitted.subjects ?? []);
        reenact = { basePrompt: admitted.instruction };
      } else if (admitted.shape === "one") {
        subject = decodeImage(admitted.subjectImage);
        const { promptSourceJobId } = admittedFields(body.reenact);
        if (promptSourceJobId !== undefined) {
          const source = typeof promptSourceJobId === "string" ? jobs.get(promptSourceJobId) : undefined;
          if (!source?.result || source.status !== "completed") throw bad("参考 Prompt 的来源任务不存在或尚未完成");
          if (!bytes.equals((await images.load(source)).bytes)) throw bad("参考图与 Prompt 的来源不一致，请重新选择历史记录");
        }
        reenact = { basePrompt: admitted.instruction, ...(typeof promptSourceJobId === "string" && promptSourceJobId ? { promptSourceJobId } : {}), ...(admitted.variant ? { variant: admitted.variant } : {}) };
      }
      await assertSkill(admitted.mode);
      const agent = agents.selection();
      const instructions = pluginInstructions.snapshot();
      signal?.throwIfAborted();
      // A start without a project joins the project of the same image when one exists.
      const target = project ?? projects.summary(projectIdFor(bytes));
      return {
        mode: admitted.mode, ...(project ? { projectId: project.id } : {}), reference, referenceIndex: admitted.referenceIndex,
        ...(admitted.instruction !== undefined ? { instruction: admitted.instruction } : {}), ...(reenact ? { reenact } : {}),
        ...(subject ? { subject } : {}), ...(subjects ? { subjects } : {}), ...(selectedSessions ? { sessions: selectedSessions } : {}),
        // admitInput required complete settings at the reverse stage; read them as such.
        ...(admitted.sprite ? { sprite: admitSpriteSettings(admitted.sprite) } : {}),
        sourceUrl: sourceUrlFor(body.sourceUrl), capture: body.capture === "screenshot" ? "screenshot" : "original",
        agent, pluginInstructions: instructions, ...(autoGeneration ? { autoGeneration } : {}),
        ...placement(target, admitted.mode, "asset" in reference ? reference.asset : images.assetFor(reference), { referenceJobId: body.referenceJobId }),
      };
    },

    /**
     * The generation a batch item runs after its reverse, or alone when it only generates again: the batch's frozen channel,
     * options and count. A run that follows each reference's ratio gives Magpie a pixel size of that ratio.
     */
    async batchGeneration(batch: Batch, reference: Pick<LoadedImage, "path">, signal?: AbortSignal): Promise<AutoGenerationRecord> {
      const frozen = batchGenerationSettings.get(batch.id) || batch.generationModelSettings;
      if (!frozen) throw bad("批次生图凭据快照已失效，请重新提交", 409);
      const restored = generation.restoreBatch(batch, frozen);
      const { modelSettings } = restored;
      let { sizeSnapshot } = restored;
      const options: GenerationRequest = { language: batch.language, ...(batch.aspectRatio ? { aspectRatio: batch.aspectRatio } : {}), ...(batch.imageSize ? { imageSize: batch.imageSize } : {}) };
      if (batch.sizeMode === "reference" && modelSettings.imageProvider === "magpie") {
        const ratio = await referenceRatio(reference.path);
        if (ratio) {
          options.imageSize = ratioSize(ratio);
          sizeSnapshot = generation.sizeFor(modelSettings, options.imageSize);
        }
      }
      validateGenerationOptions(options);
      const admitted = await freezeGeneration(options, { modelSettings, sizeSnapshot }, signal);
      return { ...admitted, ...(batch.count !== undefined && batch.count > 1 ? { count: batch.count } : {}), ...(batch.sizeMode === "reference" ? { followReference: true } : {}) };
    },

    async fromBatchItem(batch: Batch, item: BatchItem, { signal }: { signal?: AbortSignal } = {}): Promise<JobRecord> {
      const snapshot = item.snapshot ?? {};
      // A mood board run freezes its path, subject and instruction on the run (a run of many subjects, each item's subject on
      // the item); a 完整复刻 batch keeps each project's own instruction.
      const mode = batch.mode ?? "recreate";
      const instruction = batch.boardId ? batch.instruction : snapshot.instruction;
      const reference = await images.load(snapshot);
      // load() found the image by this asset; a snapshot without one has no image to reverse.
      const imageAsset = snapshot.imageAsset;
      if (imageAsset === undefined) throw bad("这条历史记录的原图已不存在，请回到网页重新选择图片。", 404);
      gate.assert("task");
      const autoGeneration = batch.generates === false ? undefined : await this.batchGeneration(batch, reference, signal);
      const frozenSubject = item.subject ?? batch.subject;
      const subject = frozenSubject ? await images.load({ subjectAsset: frozenSubject.asset }, true) : undefined;
      const admitted = admitInput(mode, { instruction, referenceIndex: snapshot.referenceIndex,
        ...(subject ? { reenact: { subjectImage: `data:image/${subject.extension};base64,${subject.bytes.toString("base64")}`, ...(batch.variant ? { variant: batch.variant } : {}) } } : {}) },
      { stage: "reverse", reference: { bytes: reference.bytes.length, entering: false } });
      const project = projects.summary(item.projectId);
      if (!project) throw bad("项目不存在", 404);
      await assertSkill(mode);
      signal?.throwIfAborted();
      return {
        mode, projectId: project.id, reference: { asset: imageAsset }, referenceIndex: admitted.referenceIndex,
        ...(admitted.instruction !== undefined ? { instruction: admitted.instruction } : {}),
        ...(admitted.shape === "one" && subject && frozenSubject ? { subject: { asset: frozenSubject.asset, extension: subject.extension }, reenact: { basePrompt: admitted.instruction, ...(admitted.variant ? { variant: admitted.variant } : {}) } } : {}),
        sourceUrl: sourceUrlFor(snapshot.sourceUrl), capture: snapshot.capture === "screenshot" ? "screenshot" : "original",
        agent: batch.modelSettings, pluginInstructions: batch.pluginInstructions, ...(autoGeneration ? { autoGeneration } : {}), jobId: item.jobId, batchId: batch.id,
        // A mood board run only adds to each project's history.
        ...placement(project, mode, imageAsset, batch.boardId ? { history: true } : { inputRevision: snapshot.inputRevision }),
      };
    },
  };
}
