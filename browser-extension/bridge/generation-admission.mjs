// 生图受理 Generation Admission：手动生图与逆向后的自动生图在占用和写入之前的检查与冻结。
// 与 job-admission.mjs 同形：受理只读不写，返回一份记录；server.mjs 的 launchGeneration 只读这份记录完成保存、占用与执行。
import { editPrompt, normalizeEditRequest } from "../lib/recreate-edit.mjs";
import { admitGeneration, admitInput, readSnapshot, subjectShape } from "../lib/creation-modes.mjs";
import { admitGenerationCount } from "../lib/generation-request.mjs";
import { referenceRatio } from "./reference-ratio.mjs";
import { validateGenerationOptions } from "./generation-preparation.mjs";
import { bad, decodeImage, decodeSubjects } from "./http.mjs";

/** Image generation calls the service runs at once. Automatic and batch generations count but are never refused by it. */
export const MAX_GENERATION_CALLS = 8;

const ratioText = (language, { width, height }) => language === "zh"
  ? `\n\n用户指定的输出画面宽高比例：${width}:${height}（宽:高）。此比例要求优先于原提示词及参考图中的画幅要求。请调整构图和背景以适应该比例，保持主体自然比例，不拉伸或压缩主体。`
  : `\n\nUser-requested output aspect ratio: ${width}:${height} (width:height). This ratio takes priority over framing requirements in the original prompt and reference images. Adapt the composition and background to this ratio while preserving natural subject proportions; do not stretch or compress the subject.`;
const referenceRatioText = (language, edit, { width, height }) => language === "zh"
  ? `\n\n输出画面宽高比例与${edit ? "图 1 " : "参考图"}一致：${width}:${height}（宽:高）。`
  : `\n\nMatch the aspect ratio of ${edit ? "image 1" : "the reference"}: ${width}:${height} (width:height).`;

/**
 * Check one generation of a completed prompt and freeze what it will send, before anything is stored or reserved.
 * Callers hold the bridge mutation lock from admission through launch, so what admission read stays true.
 * - `admit(job, body, { modelSettings?, sizeSnapshot?, promptResult = job.result, automatic = false, signal })`:
 *   a manual POST /jobs/:id/generations, or the automatic generation a reverse admitted with its frozen settings and prompt.
 *
 * A manual generation asks for `count` images (1–8), each its own call sharing this one record; one that would run more than
 * `MAX_GENERATION_CALLS` across the service is refused whole. An automatic generation is always one image.
 *
 * Images the job stored are attached by reference: they are read once to confirm they still exist, never re-encoded or rechecked.
 * The record:
 * - `count`: how many images to launch from this record
 * - `language`, `prompt`, `negativePrompt`, `edit?`, `aspectRatio?`, `referenceAspectRatio?`
 * - `modelSettings`, `sizeSnapshot?`, `imageSize?`: the channel and size frozen now (or at the reverse, when automatic)
 * - `referenceIndex`, `imagePath?`: the reference's place among the subjects, and its file unless a plain 完整复刻 sends text only
 * - `subject?`: `{ asset, extension }` for the job's stored subject, else `{ bytes, extension }` sent now (a legacy file has no asset)
 * - `subjects?`: `{ id, role, detail, subjectAsset }` for the job's stored list, else `{ id, role, detail, bytes, extension }` sent now
 */
export function createGenerationAdmission({ images, runtime, generation, gate }) {
  return {
    async admit(job, body, { modelSettings, sizeSnapshot, promptResult = job.result, automatic = false, signal } = {}) {
      if (job.generations?.some(item => item.resultSavePending)) throw bad("已有生成图片尚未保存，请先重试保存，避免重复请求模型。", 409);
      if (job.status !== "completed" || !job.result) throw bad("请先完成提示词逆向", 409);
      admitGeneration(job.mode, !!job.reenact);
      if (!automatic && job.autoGeneration?.status === "pending") throw bad("这条提示词正在准备自动生图，请等待完成或取消", 409);
      gate.assert("task");
      if (job.generations?.some(item => item.status === "running" || runtime.has(item.id)))
        throw bad("这条提示词仍在生图，请等待完成或取消", 409);
      validateGenerationOptions(body);
      const count = automatic ? 1 : admitGenerationCount(body.count);
      const running = runtime.generationCalls;
      if (!automatic && running + count > MAX_GENERATION_CALLS) {
        const left = Math.max(0, MAX_GENERATION_CALLS - running);
        throw bad(`本机最多同时生成 ${MAX_GENERATION_CALLS} 张图片，正在生成 ${running} 张，${left ? `本次最多还能生成 ${left} 张` : "请等待部分完成后再试"}`, 409);
      }
      const { aspectRatio, language } = body;
      let reference;
      const loadReference = async () => reference ??= await images.load(job);
      // The subjects the prompt was made with stand in when none are sent.
      const shape = subjectShape(job.mode, !!job.reenact);
      const kept = shape === "many" && body.subjects === undefined ? await images.loadSubjects(job.reenact?.subjects)
        : shape === "one" && body.subjectImage === undefined ? [await images.load(job, true)] : [];
      // Subjects sent now count toward the total limit with the stored reference they join.
      const referenceBytes = shape === "many" && body.subjects !== undefined ? (await loadReference()).bytes.length : 0;
      const admitted = admitInput(job.mode, { subjectImage: body.subjectImage, subjects: body.subjects, edit: body.edit, referenceIndex: readSnapshot(job).referenceIndex },
        { stage: "generate", reference: { bytes: referenceBytes, entering: false }, stored: kept.length });
      // 原图编辑 freezes the user's changes and assembles its own prompt; the reverse prompt would only ask for a copy.
      const edit = body.edit !== undefined ? normalizeEditRequest(promptResult.editProfile, body.edit) : undefined;
      const negativePrompt = edit ? "" : promptResult.negativePrompt;
      let prompt = edit ? editPrompt(promptResult.editProfile, edit, language) : language === "zh" ? promptResult.promptZh : promptResult.promptEn;
      if (!prompt?.trim() || /\[SUBJECT\]/i.test(prompt)) throw bad("提示词仍缺少主体，请补充后重新逆向");
      if (aspectRatio) prompt += ratioText(language, aspectRatio);
      ({ modelSettings, sizeSnapshot } = await generation.prepare(body, {
        frozen: modelSettings ? { modelSettings, sizeSnapshot } : undefined, signal,
      }));
      const imageSize = sizeSnapshot?.submittedImageSize || undefined;
      const imagePath = job.mode === "recreate" && !edit ? undefined : (await loadReference()).path;
      // 完整复刻的「自动」比例跟随参考图；Magpie 的自动仍交给网关默认尺寸。A reference that is gone only leaves the size automatic.
      const referenceAspectRatio = job.mode === "recreate" && !aspectRatio && modelSettings.imageProvider !== "magpie"
        ? await referenceRatio(imagePath || await loadReference().then(image => image.path, error => { if (error.status === 404) return undefined; throw error; })) : undefined;
      if (referenceAspectRatio) prompt += referenceRatioText(language, edit, referenceAspectRatio);
      let subject, subjects;
      if (admitted.subjects) {
        subjects = decodeSubjects(admitted.subjects);
        if (JSON.stringify(subjects.map(item => item.id)) !== JSON.stringify(job.reenact?.subjects?.map(item => item.id)))
          throw bad("主体图片顺序已变化，请重新生成提示词");
      } else if (admitted.subjectImage !== undefined) subject = decodeImage(admitted.subjectImage);
      else if (shape === "many") subjects = kept.map(({ id, role, detail, asset }) => ({ id, role, detail, subjectAsset: asset }));
      else if (shape === "one") {
        const [{ asset, bytes, extension }] = kept;
        subject = asset ? { asset, extension } : { bytes, extension };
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
