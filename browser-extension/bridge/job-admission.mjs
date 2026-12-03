// 任务受理 Job Admission：手动逆向与批次条目启动前的检查与冻结。
// 两个入口返回同一种受理记录，受理本身不写任何东西；server.mjs 的 launchJob 只读这份记录完成保存、当前版本与执行。
import { readFile } from "node:fs/promises";
import { admitGeneration, admitInput } from "../lib/creation-modes.mjs";
import { requestedImageSize } from "../lib/image-size.mjs";
import { admitAutoGeneration } from "../lib/generation-request.mjs";
import { isProjectId } from "../lib/ids.mjs";
import { validateGenerationOptions } from "./generation-preparation.mjs";
import { referenceRatio } from "./reference-ratio.mjs";
import { projectIdFor } from "./projects.mjs";
import { sessionIds } from "./sessions.mjs";
import { bad, decodeImage, decodeSubjects, sourceUrlFor } from "./http.mjs";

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
const ratioSize = ({ width, height }) => {
  const scale = Math.sqrt(1024 * 1024 / (width * height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

export function createJobAdmission({ projects, jobs, images, agents, generation, pluginInstructions, sessions, gate, skillPath, batchGenerationSettings }) {
  // An automatic generation is admitted with its reverse, so it cannot fail later on settings chosen after the start.
  const freezeGeneration = async (options, frozen, signal) => {
    const { modelSettings, sizeSnapshot } = await generation.prepare(options, { frozen, signal });
    const admitted = { options: { ...structuredClone(options), imageSize: requestedImageSize(options.imageSize) }, modelSettings, sizeSnapshot };
    await generation.check(modelSettings, signal);
    return admitted;
  };
  const assertSkill = async () => {
    try { await readFile(skillPath); }
    catch { throw bad("找不到 Alchemy 技能，请设置 ALCHEMY_SKILL_PATH", 503); }
  };
  // The job becomes the mode's current version only when it reverses the project's current reference from its current input.
  // A `history` job (a mood board run) never becomes current.
  const placement = (project, mode, asset, { referenceJobId, inputRevision, history = false } = {}) => {
    if (!project) return { becomesCurrent: true };
    const currentJobId = project.inputVersions?.[mode] ?? projects.get(project.id).jobs.find(job => job.mode === mode)?.id;
    const historical = referenceJobId !== undefined && referenceJobId !== currentJobId;
    const becomesCurrent = !history && asset === project.imageAsset && !historical && (inputRevision === undefined || inputRevision === project.inputRevision);
    // Without a recorded version the newest job of the mode counts as current, so a job that must not become current
    // records the one before it, or "new" when there is none.
    return { becomesCurrent, ...(!becomesCurrent && project.inputVersions?.[mode] === undefined ? { pinCurrent: jobs.has(currentJobId) ? currentJobId : "new" } : {}) };
  };

  return {
    async fromRequest(body, { readSessions, signal } = {}) {
      gate.assert("task");
      let autoGeneration;
      if (body.generation !== undefined) {
        admitAutoGeneration(body.generation);
        admitGeneration(body.mode, !!body.reenact);
        autoGeneration = await freezeGeneration(body.generation, undefined, signal);
      }
      const { bytes, extension } = decodeImage(body.image);
      // A reverse without a project brings its reference in; one with a project reuses the stored reference.
      const admitted = admitInput(body.mode, body, { stage: "reverse", reference: { bytes: bytes.length, entering: body.projectId === undefined } });
      let selectedSessions;
      if (body.mode === "session") {
        const ids = sessionIds(body.sessionIds, true);
        try { selectedSessions = await readSessions(signal => sessions.metadata(ids, signal)); }
        catch (error) { throw error.status ? error : bad("无法读取所选会话，请刷新后重试", 503); }
        gate.assert("task");
      }
      let project, reference = { bytes, extension };
      if (body.projectId !== undefined) {
        if (!isProjectId(body.projectId)) throw bad("项目编号无效");
        project = projects.summary(body.projectId);
        if (!project) throw bad("项目不存在", 404);
        if (body.inputRevision !== undefined && (!Number.isSafeInteger(body.inputRevision) || body.inputRevision < 0)) throw bad("项目输入版本无效");
        if (body.inputRevision !== undefined && body.inputRevision !== project.inputRevision) throw bad("项目输入已在其他窗口更新，请重新打开项目", 409);
        const source = body.referenceJobId === undefined ? project : jobs.get(body.referenceJobId);
        if (!source || (body.referenceJobId !== undefined && source.projectId !== project.id)) throw bad("历史参考图不属于当前项目");
        const sourceBytes = body.referenceJobId === undefined ? await images.read(source.imageAsset) : (await images.load(source)).bytes;
        if (!bytes.equals(sourceBytes)) throw bad("参考图与项目不一致，请重新选择项目");
        // The project's reference is stored already; a history version may predate content addressing, so launch stores its bytes.
        if (body.referenceJobId === undefined) reference = { asset: project.imageAsset };
      } else if (body.referenceJobId !== undefined || body.inputRevision !== undefined) throw bad("请提供项目编号");
      let subject, subjects, reenact;
      if (admitted.shape === "many") {
        subjects = decodeSubjects(admitted.subjects);
        reenact = { basePrompt: admitted.instruction };
      } else if (admitted.shape === "one") {
        subject = decodeImage(admitted.subjectImage);
        const { promptSourceJobId } = body.reenact;
        if (promptSourceJobId !== undefined) {
          const source = jobs.get(promptSourceJobId);
          if (!source?.result || source.status !== "completed") throw bad("参考 Prompt 的来源任务不存在或尚未完成");
          if (!bytes.equals((await images.load(source)).bytes)) throw bad("参考图与 Prompt 的来源不一致，请重新选择历史记录");
        }
        reenact = { basePrompt: admitted.instruction, ...(promptSourceJobId ? { promptSourceJobId } : {}), ...(admitted.variant ? { variant: admitted.variant } : {}) };
      }
      await assertSkill();
      const agent = agents.selection();
      const instructions = pluginInstructions.snapshot();
      signal?.throwIfAborted();
      // A start without a project joins the project of the same image when one exists.
      const target = project ?? projects.summary(projectIdFor(bytes));
      return {
        mode: body.mode, ...(project ? { projectId: project.id } : {}), reference, referenceIndex: admitted.referenceIndex,
        ...(admitted.instruction !== undefined ? { instruction: admitted.instruction } : {}), ...(reenact ? { reenact } : {}),
        ...(subject ? { subject } : {}), ...(subjects ? { subjects } : {}), ...(selectedSessions ? { sessions: selectedSessions } : {}),
        sourceUrl: sourceUrlFor(body.sourceUrl), capture: body.capture === "screenshot" ? "screenshot" : "original",
        agent, pluginInstructions: instructions, ...(autoGeneration ? { autoGeneration } : {}),
        ...placement(target, body.mode, reference.asset ?? images.assetFor(reference), { referenceJobId: body.referenceJobId }),
      };
    },

    /**
     * The generation a batch item runs after its reverse, or alone when it only generates again: the batch's frozen channel,
     * options and count. A run that follows each reference's ratio gives Magpie a pixel size of that ratio.
     */
    async batchGeneration(batch, reference, signal) {
      let { modelSettings, sizeSnapshot } = generation.restoreBatch(batch, batchGenerationSettings.get(batch.id) || batch.generationModelSettings);
      const options = { language: batch.language, ...(batch.aspectRatio ? { aspectRatio: batch.aspectRatio } : {}), ...(batch.imageSize ? { imageSize: batch.imageSize } : {}) };
      if (batch.sizeMode === "reference" && modelSettings.imageProvider === "magpie") {
        const ratio = await referenceRatio(reference.path);
        if (ratio) {
          options.imageSize = ratioSize(ratio);
          sizeSnapshot = generation.sizeFor(modelSettings, options.imageSize);
        }
      }
      validateGenerationOptions(options);
      const admitted = await freezeGeneration(options, { modelSettings, sizeSnapshot }, signal);
      return { ...admitted, ...(batch.count > 1 ? { count: batch.count } : {}), ...(batch.sizeMode === "reference" ? { followReference: true } : {}) };
    },

    async fromBatchItem(batch, item, { signal } = {}) {
      const { snapshot } = item;
      // A mood board run freezes its path, subject and instruction on the run; a 完整复刻 batch keeps each project's own instruction.
      const mode = batch.mode ?? "recreate";
      const instruction = batch.boardId ? batch.instruction : snapshot.instruction;
      const reference = await images.load(snapshot);
      gate.assert("task");
      const autoGeneration = batch.generates === false ? undefined : await this.batchGeneration(batch, reference, signal);
      const subject = batch.subject ? await images.load({ subjectAsset: batch.subject.asset }, true) : undefined;
      const admitted = admitInput(mode, { instruction, referenceIndex: snapshot.referenceIndex,
        ...(subject ? { reenact: { subjectImage: `data:image/${subject.extension};base64,${subject.bytes.toString("base64")}`, ...(batch.variant ? { variant: batch.variant } : {}) } } : {}) },
      { stage: "reverse", reference: { bytes: reference.bytes.length, entering: false } });
      const project = projects.summary(item.projectId);
      if (!project) throw bad("项目不存在", 404);
      await assertSkill();
      signal?.throwIfAborted();
      return {
        mode, projectId: project.id, reference: { asset: snapshot.imageAsset }, referenceIndex: admitted.referenceIndex,
        ...(admitted.instruction !== undefined ? { instruction: admitted.instruction } : {}),
        ...(admitted.shape === "one" ? { subject: { asset: subject.asset, extension: subject.extension }, reenact: { basePrompt: admitted.instruction, ...(admitted.variant ? { variant: admitted.variant } : {}) } } : {}),
        sourceUrl: sourceUrlFor(snapshot.sourceUrl), capture: snapshot.capture === "screenshot" ? "screenshot" : "original",
        agent: batch.modelSettings, pluginInstructions: batch.pluginInstructions, ...(autoGeneration ? { autoGeneration } : {}), jobId: item.jobId, batchId: batch.id,
        // A mood board run only adds to each project's history.
        ...placement(project, mode, snapshot.imageAsset, batch.boardId ? { history: true } : { inputRevision: snapshot.inputRevision }),
      };
    },
  };
}
