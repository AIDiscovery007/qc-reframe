// 生图受理 Generation Admission：手动生图与逆向后的自动生图在占用和写入之前的检查与冻结。
// 与 job-admission.ts 同形：受理只读不写，返回一份记录；server.ts 的 launchGeneration 只读这份记录完成保存、占用与执行。
import { editPrompt, normalizeEditRequest } from "../lib/recreate-edit.ts";
import { admitGeneration, admitInput, readSnapshot, subjectShape } from "../lib/creation-modes.ts";
import { admitGenerationCount } from "../lib/generation-request.ts";
import { referenceRatio } from "./reference-ratio.ts";
import { validateGenerationOptions } from "./generation-preparation.ts";
import { bad, decodeImage, decodeSubjects } from "./http.ts";
import { errorCode, errorStatus } from "./errors.ts";
import { admitSpriteRequest, planSpriteImages, renderSpriteTemplate, type SpriteImage, type SpriteSheetCut, type SpriteTemplatePlan } from "./sprite-generation.ts";
import type { Fields } from "../lib/creation-modes.ts";
import type { EditSnapshot } from "../lib/recreate-edit.ts";
import type { GenerationPreparation, PreparedGeneration } from "./generation-preparation.ts";
import type { ImageStore } from "./images.ts";
import type { ServiceGate } from "./service-gate.ts";
import type { AspectRatio, DecodedSubject, GenerationSettings, ImageBytes, ImageFormat, ImageSize, Job, LoadedImage, PromptLanguage, ReverseResult, SavedSubject, SizeSnapshot } from "./types.ts";

/** One admitted generation, as launchGeneration (server.ts) reads it; see createGenerationAdmission. */
export type GenerationRecord = {
  count: number; language: PromptLanguage; prompt: string; negativePrompt: string; edit?: EditSnapshot; aspectRatio?: AspectRatio; referenceAspectRatio?: AspectRatio;
  modelSettings: GenerationSettings; sizeSnapshot?: SizeSnapshot; imageSize?: ImageSize; referenceIndex: number; imagePath?: string;
  subject?: { asset: string; extension?: ImageFormat } | ImageBytes; subjects?: (SavedSubject | DecodedSubject)[];
  /**
   * 互动精灵: one image per entry (`count` of them), all of one facing, each with its own frame and prompt. `anchorPath` is the
   * confirmed anchor they are drawn from: a facing's own for its frames, the front's for the back anchor, none for the front anchor.
   * `template` only on a posed plan: the PNG the image is drawn over, its canvas in pixels, and for a sheet how it is cut.
   */
  sprite?: { images: SpriteImage[]; anchorPath?: string; template?: ImageBytes & { width: number; height: number; sheet?: SpriteSheetCut } };
};
export type GenerationOptions = {
  modelSettings?: GenerationSettings; sizeSnapshot?: SizeSnapshot; promptResult?: ReverseResult; automatic?: boolean; count?: number; followReference?: boolean; signal?: AbortSignal;
};
export type GenerationAdmission = ReturnType<typeof createGenerationAdmission>;

const ratioText = (language: PromptLanguage, { width, height }: AspectRatio) => language === "zh"
  ? `\n\n用户指定的输出画面宽高比例：${width}:${height}（宽:高）。此比例要求优先于原提示词及参考图中的画幅要求。请调整构图和背景以适应该比例，保持主体自然比例，不拉伸或压缩主体。`
  : `\n\nUser-requested output aspect ratio: ${width}:${height} (width:height). This ratio takes priority over framing requirements in the original prompt and reference images. Adapt the composition and background to this ratio while preserving natural subject proportions; do not stretch or compress the subject.`;
const referenceRatioText = (language: PromptLanguage, edit: EditSnapshot | undefined, { width, height }: AspectRatio) => language === "zh"
  ? `\n\n输出画面宽高比例与${edit ? "图 1 " : "参考图"}一致：${width}:${height}（宽:高）。`
  : `\n\nMatch the aspect ratio of ${edit ? "image 1" : "the reference"}: ${width}:${height} (width:height).`;

/**
 * How a channel is asked for a sprite template's canvas (docs/plans/sprite-pose-sheet.md §6.2): the ratio is the
 * template's. Magpie takes it as the pixel size its model submits for the template's own pixels; a model that would
 * submit another ratio, or leave the size to the gateway, is refused (409) rather than drawn off the template.
 */
function templateCanvas(generation: Pick<GenerationPreparation, "sizeFor">, modelSettings: GenerationSettings, { width, height, aspectRatio }: SpriteTemplatePlan): { aspectRatio?: AspectRatio; sizeSnapshot?: SizeSnapshot } {
  if (modelSettings.imageProvider !== "magpie") return { aspectRatio };
  const sizeSnapshot = generation.sizeFor(modelSettings, { width, height });
  const submitted = sizeSnapshot?.submittedImageSize;
  if (!submitted || submitted.width * height !== submitted.height * width)
    throw bad(`当前生图模型给不出姿态模板的画面比例 ${aspectRatio.width}:${aspectRatio.height}，请换一个生图模型后重试`, 409);
  return { sizeSnapshot };
}

/**
 * Check one generation of a completed prompt and freeze what it will send, before anything is stored or reserved.
 * Callers hold the bridge mutation lock from admission through launch, so what admission read stays true.
 * - `admit(job, body, { modelSettings?, sizeSnapshot?, promptResult = job.result, automatic = false, count?, followReference?, signal })`:
 *   a manual POST /jobs/:id/generations, or the automatic generation a reverse admitted with its frozen settings and prompt.
 *   `followReference` matches the reference's ratio in any path when no ratio is asked for (a mood board run).
 *   A batch item that only generates again passes its frozen settings and its `count` in the body.
 *
 * A manual generation asks for `count` images (1–8), each its own call sharing this one record. How many run at once is not
 * admission's concern: every call waits for a slot in the service's generation queue (bridge/generation-queue.ts).
 * An automatic generation is one image, or the `count` a mood board run froze.
 *
 * Images the job stored are attached by reference: they are read once to confirm they still exist, never re-encoded or rechecked.
 * The record:
 * - `count`: how many images to launch from this record
 * - `language`, `prompt`, `negativePrompt`, `edit?`, `aspectRatio?`, `referenceAspectRatio?`
 * - `modelSettings`, `sizeSnapshot?`, `imageSize?`: the channel and size frozen now (or at the reverse, when automatic)
 * - `referenceIndex`, `imagePath?`: the reference's place among the subjects, and its file unless a plain 完整复刻 sends text only
 * - `subject?`: `{ asset, extension }` for the job's stored subject, else `{ bytes, extension }` sent now (a legacy file has no asset)
 * - `subjects?`: `{ id, role, detail, subjectAsset }` for the job's stored list, else `{ id, role, detail, bytes, extension }` sent now
 * - `sprite?`: a 互动精灵 generation (bridge/sprite-generation.ts) of one facing: an anchor, frames or a sheet, with the confirmed
 *   anchor they are drawn from (`anchorPath`; the front anchor has none); `count` is how many images, `prompt`/`negativePrompt` are the first image's, `imagePath` is the photo.
 *   A posed plan's image also carries its `template`, rendered here and stored at launch, and is asked for on the
 *   template's canvas: `aspectRatio`, or on Magpie `imageSize`. Neither comes from the user or from frozen settings.
 */
export function createGenerationAdmission({ images, runtime, generation, gate }: {
  images: Pick<ImageStore, "load" | "loadSubjects" | "read" | "path">; runtime: { has(id: string): boolean }; generation: Pick<GenerationPreparation, "prepare" | "check" | "sizeFor">; gate: Pick<ServiceGate, "assert">;
}) {
  return {
    async admit(job: Job, body: Fields, { modelSettings: frozenSettings, sizeSnapshot: frozenSize, promptResult = job.result, automatic = false, count: automaticCount, followReference = false, signal }: GenerationOptions = {}): Promise<GenerationRecord> {
      if (job.generations?.some(item => item.resultSavePending)) throw bad("已有生成图片尚未保存，请先重试保存，避免重复请求模型。", 409);
      if (job.status !== "completed" || !job.result || !promptResult) throw bad("请先完成提示词逆向", 409);
      admitGeneration(job.mode, !!job.reenact);
      if (!automatic && job.autoGeneration?.status === "pending") throw bad("这条提示词正在准备自动生图，请等待完成或取消", 409);
      gate.assert("task");
      const running = (item: { id: string; status: string }) => item.status === "running" || runtime.has(item.id);
      const spriteRequest = admitSpriteRequest(job.mode, body, automatic);
      if (spriteRequest !== undefined) {
        // 互动精灵: images of one task draw side by side, both facings; which may start is the sprite rule's, not the one-run-at-a-time rule below.
        const { language } = validateGenerationOptions(body);
        const { images: sprites, anchor, template } = planSpriteImages(job, spriteRequest, { language, promptResult, running });
        let anchorPath: string | undefined;
        if (anchor) {
          try { await images.read(anchor.imageAsset); }
          catch (error) { if (errorCode(error) === "ENOENT") throw bad("已确认的定稿帧图片已不存在", 409); throw error; }
          anchorPath = images.path(anchor.imageAsset);
        }
        const prepared: PreparedGeneration = await generation.prepare(body, {
          frozen: frozenSettings ? { modelSettings: frozenSettings, sizeSnapshot: frozenSize } : undefined, signal,
        });
        const { modelSettings } = prepared;
        const { aspectRatio, sizeSnapshot = prepared.sizeSnapshot } = template ? templateCanvas(generation, modelSettings, template) : {};
        const imageSize = sizeSnapshot?.submittedImageSize || undefined;
        const imagePath = (await images.load(job)).path;
        await generation.check(modelSettings, signal);
        const [first] = sprites as [SpriteImage];
        const drawnOver = template && { bytes: await renderSpriteTemplate(template.svg), extension: "png" as const, width: template.width, height: template.height, ...(template.sheet ? { sheet: template.sheet } : {}) };
        return {
          count: sprites.length, language, prompt: first.prompt, negativePrompt: first.negativePrompt, ...(aspectRatio ? { aspectRatio } : {}),
          modelSettings, ...(sizeSnapshot ? { sizeSnapshot } : {}), ...(imageSize ? { imageSize } : {}),
          referenceIndex: 0, imagePath, sprite: { images: sprites, ...(anchorPath ? { anchorPath } : {}), ...(drawnOver ? { template: drawnOver } : {}) },
        };
      }
      if (job.generations?.some(running))
        throw bad("这条提示词仍在生图，请等待完成或取消", 409);
      const { aspectRatio, language } = validateGenerationOptions(body);
      const count = automatic ? admitGenerationCount(automaticCount) : admitGenerationCount(body.count);
      let reference: LoadedImage | undefined;
      const loadReference = async () => reference ??= await images.load(job);
      // The subjects the prompt was made with stand in when none are sent.
      const shape = subjectShape(job.mode, !!job.reenact);
      const keptSubjects = shape === "many" && body.subjects === undefined ? await images.loadSubjects(job.reenact?.subjects) : [];
      const keptSubject = shape === "one" && body.subjectImage === undefined ? await images.load(job, true) : undefined;
      // Subjects sent now count toward the total limit with the stored reference they join.
      const referenceBytes = shape === "many" && body.subjects !== undefined ? (await loadReference()).bytes.length : 0;
      const admitted = admitInput(job.mode, { subjectImage: body.subjectImage, subjects: body.subjects, edit: body.edit, referenceIndex: readSnapshot(job).referenceIndex },
        { stage: "generate", reference: { bytes: referenceBytes, entering: false }, stored: keptSubjects.length || (keptSubject ? 1 : 0) });
      // 原图编辑 freezes the user's changes and assembles its own prompt; the reverse prompt would only ask for a copy.
      const edit = body.edit !== undefined ? normalizeEditRequest(promptResult.editProfile, body.edit) : undefined;
      const negativePrompt = edit ? "" : promptResult.negativePrompt;
      let prompt = edit && promptResult.editProfile ? editPrompt(promptResult.editProfile, edit, language) : language === "zh" ? promptResult.promptZh : promptResult.promptEn;
      if (!prompt?.trim() || /\[SUBJECT\]/i.test(prompt)) throw bad("提示词仍缺少主体，请补充后重新逆向");
      if (aspectRatio) prompt += ratioText(language, aspectRatio);
      const { modelSettings, sizeSnapshot }: PreparedGeneration = await generation.prepare(body, {
        frozen: frozenSettings ? { modelSettings: frozenSettings, sizeSnapshot: frozenSize } : undefined, signal,
      });
      const imageSize = sizeSnapshot?.submittedImageSize || undefined;
      const imagePath = job.mode === "recreate" && !edit ? undefined : (await loadReference()).path;
      // 完整复刻（与跟随参考比例的灵感板运行）的「自动」比例跟随参考图；Magpie 的自动仍交给网关默认尺寸。A reference that is gone only leaves the size automatic.
      const referenceAspectRatio = (job.mode === "recreate" || followReference) && !aspectRatio && modelSettings.imageProvider !== "magpie"
        ? await referenceRatio(imagePath || await loadReference().then(image => image.path, error => { if (errorStatus(error) === 404) return undefined; throw error; })) : undefined;
      if (referenceAspectRatio) prompt += referenceRatioText(language, edit, referenceAspectRatio);
      let subject: GenerationRecord["subject"], subjects: GenerationRecord["subjects"];
      if (admitted.subjects) {
        subjects = decodeSubjects(admitted.subjects);
        if (JSON.stringify(subjects.map(item => item.id)) !== JSON.stringify(job.reenact?.subjects?.map(item => item.id)))
          throw bad("主体图片顺序已变化，请重新生成提示词");
      } else if (admitted.subjectImage !== undefined) subject = decodeImage(admitted.subjectImage);
      else if (shape === "many") subjects = keptSubjects.map(({ id, role, detail, asset }) => ({ id, role, detail, subjectAsset: asset }));
      else if (shape === "one") {
        const stored = keptSubject;
        if (stored) subject = stored.asset ? { asset: stored.asset, extension: stored.extension } : { bytes: stored.bytes, extension: stored.extension };
      }
      await generation.check(modelSettings, signal);
      return {
        count, language, prompt, negativePrompt, ...(edit ? { edit } : {}), ...(aspectRatio ? { aspectRatio } : {}), ...(referenceAspectRatio ? { referenceAspectRatio } : {}),
        modelSettings, ...(sizeSnapshot ? { sizeSnapshot } : {}), ...(imageSize ? { imageSize } : {}),
        referenceIndex: admitted.referenceIndex, ...(imagePath ? { imagePath } : {}), ...(subject ? { subject } : {}), ...(subjects ? { subjects } : {}),
      };
    },
  };
}
