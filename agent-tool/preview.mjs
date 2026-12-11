// Visual QA of the built workspace and web-page overlay; this harness never invokes Codex.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, stripTypeScriptTypes } from "node:module";
const sharp = createRequire(new URL("../browser-extension/package.json", import.meta.url))("sharp");
import { uiOperations, operationFor, allowsOperation } from "../browser-extension/lib/operation-policy.ts";
import { galleryAsset, gallerySetup, galleryMessages } from "./gallery-preview.mjs";
import { boardSetup, boardMessages } from "./board-preview.mjs";
import { spriteSetup, spriteMessages } from "./sprite-preview.mjs";

// The preview rules on creation paths with the same module as the extension and the local service, embedded as plain script.
// Product TypeScript reaches the page as JavaScript: Node erases its types the way it does when running the service.
const productScript = async file => stripTypeScriptTypes(await readFile(new URL(`../browser-extension/lib/${file}`, import.meta.url), "utf8"));
const creationModesSource = await productScript("creation-modes.ts");
if (/^\s*import\b/m.test(creationModesSource)) throw new Error("lib/creation-modes.ts must not import other files: the preview embeds it as a script");
const creationModesScript = `(()=>{${creationModesSource.replace(/^export /gm, "")}\nreturn {CREATION_MODES,admitInput,readSnapshot};})()`;
const port = Number(process.env.PREVIEW_PORT ?? 43188);
if (process.argv.length > 2 || !Number.isInteger(port) || port < 0 || port > 65535 || process.env.PREVIEW_PORT === "")
  throw new Error("Usage: PREVIEW_PORT=0..65535 node agent-tool/preview.mjs (default: 43188)");
const root = resolve(fileURLToPath(new URL("../browser-extension/.output/chrome-mv3/", import.meta.url)));
const result = {
  title: "暖纸底几何叠色",
  observations: [
    "暖米色纸底承托几何色块。",
    "橄榄绿与陶土红形成克制的对比。",
    "轮廓清晰，表面带细微印刷颗粒。",
  ],
  promptZh:
    "以 [SUBJECT] 为主体，提炼为简洁而可辨识的几何形状。采用暖米色纸张底色，大面积橄榄绿色块构成视觉中心，以少量陶土红横向形体形成遮挡与节奏。保留宽松留白，使用平涂色面与轻微纸张颗粒，避免写实立体塑形。",
  promptEn:
    "Depict [SUBJECT] through simple, recognizable geometric forms on warm cream paper. Build a central mass in muted olive green, balanced by a small terracotta shape. Use generous negative space, flat color planes, crisp silhouettes, and subtle paper grain.",
  negativePrompt: "避免镜面高光、强烈渐变和繁复背景。",
  uncertainties: ["无法确定原始制作软件或生成模型。"],
};
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400"><rect width="320" height="400" fill="#e8e1c9"/><circle cx="160" cy="175" r="95" fill="#5b6f4c"/><rect x="55" y="232" width="210" height="63" fill="#bb6c51"/></svg>';
// Rasterized like a real upload: the extension and the local service accept only PNG, JPEG and WebP images.
const image = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
const gallery = Object.fromEntries(await Promise.all(["reference", "subject", "result"].map(async role => [role, `data:image/png;base64,${(await readFile(new URL(`../browser-extension/docs/gallery/watercolor-mug/${role}.png`, import.meta.url))).toString("base64")}`])));
const person = `data:image/png;base64,${(await readFile(new URL("../browser-extension/docs/gallery/watercolor-portrait/subject.png", import.meta.url))).toString("base64")}`;
// Optional local image pair for visual comparison only; never load project records or write assets.
const alignment = await Promise.all([process.env.PREVIEW_INPUT_IMAGE || new URL("../browser-extension/docs/gallery/urban-poster/reference.png", import.meta.url), process.env.PREVIEW_RESULT_IMAGE || new URL("../browser-extension/docs/gallery/urban-poster/result.png", import.meta.url)].map(async path => {
  const bytes = await readFile(path), metadata = await sharp(bytes).metadata();
  return { image: `data:image/${metadata.format};base64,${bytes.toString('base64')}`, width: metadata.width, height: metadata.height };
}));
const job = {
  id: "preview",
  mode: "style",
  status: "completed",
  stage: "逆向完成",
  createdAt: new Date().toISOString(),
  sourceUrl: "https://example.com/reference",
  capture: "original",
  result,
};

const regressions = Object.fromEntries(['input-operation', 'sprite', 'sprite-back', 'sprite-sheet', 'image-keys', 'workspace-image-model', 'image-settings-sync', 'magpie-workflows', 'generation-readiness', 'automatic-connection', 'image-settings', 'agent-settings', 'batch-recreate', 'settings-recovery', 'service-upgrade', 'end-to-end', 'generation-actions', 'auto-style', 'image-order', 'creation-context', 'result-reveal', 'result-delete', 'plugin-instructions', 'recreate-edit', 'generation-groups', 'boards', 'runtime-switch', 'result-restore', 'page-reload', 'generation-motion', 'board-stacking']
  .map(name => [`/${name}-regression.js`, `browser-extension/tests/${name}.browser.js`]));
async function sendScript(req, res, body) {
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.end(body);
}

const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(403);
      res.end();
      return;
    }
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    res.setHeader("Cache-Control", "no-store");
    if (galleryAsset(path, res)) return;
    if (path === '/preview-image-size.mjs') {
      await sendScript(req, res, await productScript('image-size.ts'));
      return;
    }
    if (path === '/preview-recreate-edit.mjs') {
      await sendScript(req, res, await productScript('recreate-edit.ts'));
      return;
    }
    if (regressions[path]) {
      await sendScript(req, res, await readFile(new URL('../' + regressions[path], import.meta.url)));
      return;
    }
    if (path === "/hover-preview") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end('<html><head><meta charset="UTF-8"><title>QC-Reframe · 动态避让预览</title></head><body style="margin:0"><iframe title="悬浮避让示例" src="/hover-fixture" style="display:block;width:100%;height:100vh;border:0"></iframe></body></html>');
      return;
    }
    if (path === "/hover-fixture") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<html><head><meta charset="UTF-8"><script src="/preview.js"></script><style>
        body{margin:0;padding:24px;background:#fffaef;color:#141111;font:14px system-ui;min-height:140vh}
        h1{font-size:20px}select{padding:8px;margin-bottom:16px;max-width:100%}
        .card{position:relative;width:min(520px,100%);border-radius:24px;overflow:hidden}
        .card img{display:block;width:100%;height:auto}.card button{position:absolute;border:0;border-radius:24px;padding:14px 18px;font:700 14px system-ui;cursor:pointer}
        .save{right:12px;top:12px;background:#e60023;color:white}.board{left:12px;top:12px;background:#fff}
        .share{bottom:12px;right:12px;background:#fff}.board{display:none}.card[data-layout="crowded"] .board{display:block}
        .card[data-layout="delayed"] .save{display:none}.card[data-layout="delayed"].entered .save{display:block}
        .card[data-layout="small"]{width:95px}.card[data-layout="small"] .save,.card[data-layout="small"] .share{display:none}
        .card[data-layout="blocked"] .save{inset:0;border-radius:0}.status{margin:12px 0}
      </style></head><body><h1>动态避让 · 示例页面</h1><p>仅测试悬浮选图，不调用 Codex</p>
        <label>布局 <select id="layout"><option value="save">右上保存按钮</option><option value="crowded">两侧操作按钮</option><option value="delayed">保存按钮延迟出现</option><option value="small">窄图片</option><option value="blocked">图片被控件占满</option></select></label>
        <div class="card" data-layout="save">${'<div>'.repeat(12)}<img alt="避让测试图" src="${image}">${'</div>'.repeat(12)}<button class="board">我的图板 ▾</button><button class="save">保存</button><button class="share">分享 ↑</button></div>
        <p class="status" role="status">网站按钮尚未点击</p>
        <script>
          const card=document.querySelector('.card');
          document.querySelector('#layout').onchange=e=>{card.dataset.layout=e.target.value;card.classList.remove('entered')};
          let reveal;card.onpointerenter=()=>{reveal=setTimeout(()=>card.classList.add('entered'),600)};
          card.onpointerleave=()=>{clearTimeout(reveal);card.classList.remove('entered')};
          card.querySelectorAll('button').forEach(button=>button.onclick=()=>document.querySelector('.status').textContent='网站按钮可用：'+button.textContent);
        </script><script src="/content-scripts/content.js"></script></body></html>`);
      return;
    }
    if (path === "/collection-preview") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      const query = new URL(req.url, "http://127.0.0.1").search.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      res.end(`<html><head><meta charset="UTF-8"><title>Reframe · 收集交互预览</title></head><body style="margin:0"><iframe title="收集交互示例" src="/content-preview${query}" style="display:block;width:100%;height:100vh;border:0"></iframe></body></html>`);
      return;
    }
    if (path === "/preview.js") {
      await sendScript(req, res, `
        const state = new URLSearchParams(location.search).get('state') || 'result';
        const previewOptions = new URLSearchParams(location.search);
        const creationModes = ${creationModesScript};
        const motion = previewOptions.get('motion');
        if (motion === 'full' || motion === 'reduce') {
          const nativeMatchMedia = window.matchMedia.bind(window);
          window.matchMedia = query => {
            const media = nativeMatchMedia(query);
            if(query === '(prefers-reduced-motion: reduce)')Object.defineProperty(media,'matches',{value:motion==='reduce'});
            return media;
          };
        }
        if(previewOptions.get('fx')==='unavailable') {
          const nativeGetContext=HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext=function(type,...args){return type.startsWith('webgl')?null:nativeGetContext.call(this,type,...args)};
        }
        const job = ${JSON.stringify(job)};
        if (state === 'running') { job.status='running';job.stage='Codex 正在观察图片…';delete job.result; }
        if (state === 'failed') { job.status='failed';job.error='Codex 连接失败，请检查登录状态后重试';delete job.result; }
        if (state.startsWith('generation') || state==='alignment') {
          job.reenact={basePrompt:'保留图 1 主体，迁移图 2 风格'};
          job.result.promptZh=job.result.promptZh.replace('[SUBJECT]','图 1 的主体');
          job.result.promptEn=job.result.promptEn.replace('[SUBJECT]','the subject in image 1');
          if(state==='generation-completed'||state==='alignment')job.generations=[{id:'preview-generation',createdAt:job.createdAt,prompt:job.result.promptZh,negativePrompt:job.result.negativePrompt,model:'preview-vision',status:'completed',stage:'图片已生成',language:'zh',extension:'png'}];
        }
        const alignment = ${JSON.stringify(alignment)};
        if(state==='alignment'||state.startsWith('session')) {
          job.mode='recreate';job.instruction='分析参考图的主体、内容、构图、配色、光影与材质，生成可用于文生图的完整提示词。';
          job.result.title='双画布对齐示例';
          if(state==='alignment')job.generations=Array.from({length:Math.min(12,Math.max(1,Number(previewOptions.get('results'))||1))},(_,i)=>({...job.generations[0],id:'alignment-result-'+i}));
          // group=n shows the latest record as a group of n images; groupState=mixed leaves one running, one waiting for a generation slot and one failed.
          if(state==='alignment'&&previewOptions.has('group')){const size=Math.min(8,Math.max(2,Number(previewOptions.get('group'))||4)),mixed=previewOptions.get('groupState')==='mixed';
            job.generations.push(...Array.from({length:size},(_,i)=>({...job.generations[0],id:'00000000-0000-4000-8000-00000000000'+i,group:{id:'00000000-0000-4000-8000-0000000000ff',size,index:i},
              ...(mixed&&i===1?{status:'running',stage:'正在生成图片…'}:mixed&&i===2&&size>3?{status:'running',stage:'排队中'}:mixed&&i===size-1?{status:'failed',stage:'生图失败',error:'示例：生图服务暂时不可用'}:{})})));}
          // 完整复刻逆向时扫描出的可编辑元素；editProfile=none 模拟升级前的旧版本。
          if(previewOptions.get('editProfile')!=='none')job.result.editProfile={styleZh:'暖米色纸底上的平涂几何色块，边缘清晰，带细微印刷颗粒（risograph）。',styleEn:'Flat geometric color blocks on warm cream paper with crisp edges and fine risograph grain.',elements:[
            {id:'e1',label:'主体形状',currentZh:'画面中央的橄榄绿圆形',currentEn:'the olive green circle in the center'},
            {id:'e2',label:'横向色块',currentZh:'圆形下方压住它的陶土红横条',currentEn:'the terracotta bar overlapping the bottom of the circle'},
            {id:'e3',label:'背景',currentZh:'大面积留白的暖米色纸底',currentEn:'the warm cream paper background with generous negative space'}]};
        }
        const gallery = ${JSON.stringify(gallery)};
        const template = state==='alignment'||state.startsWith('session')?alignment[0].image:state === 'gallery' || state.startsWith('multi') ? gallery.reference : ${JSON.stringify(image)};
        const subject = state === 'gallery' ? gallery.subject : template;
        const projectId='a'.repeat(64), secondId='b'.repeat(64);
        job.projectId=projectId;
        const reenact={...structuredClone(job),id:'reenact-preview',mode:'reenact',reenact:{basePrompt:'只用于主体重演的指令'},generations:[],result:{...job.result,title:'主体重演独立提示词',promptZh:'以主体重演路径的图 1 为主体，按照图 2 重演动作与构图。',promptEn:'Reenact the template with the subject in image 1.'}};
        if(state==='projects'||state==='gallery') {
          job.reenact={basePrompt:'只用于提取风格的指令'};
          job.result.promptZh='以提取风格路径的图 1 为主体，仅迁移图 2 的视觉风格。';
          job.generations=[{id:'preview-generation',createdAt:job.createdAt,prompt:job.result.promptZh,negativePrompt:job.result.negativePrompt,model:'preview-vision',status:'completed',stage:'图片已生成',language:'zh',extension:'png'}];
        }
        if(state==='gallery') {job.result.title='午后，一杯水彩';job.reenact.basePrompt='保留图 1 的主体、结构和构图，仅迁移图 2 的画法。';job.result.promptZh='将图 1 的陶瓷杯完整重绘为水彩插画。保留杯子的形状、右侧把手、原始构图，以及墙面从右上到左下的斜向光影。\\n\\n仅从图 2 提取透明水彩叠染、暖金与蓝灰的冷暖关系、纸张细颗粒及自然晕染边缘。杯身以棕橙和赭色为主，受光面薄洗暖金，暗部叠加克制的蓝灰。\\n\\n保持木桌纹理与落地投影。杯口、把手内缘和接触面保留必要的清晰度，不引入参考图中的人物与装饰。';job.generations[0].prompt=job.result.promptZh;}
        if(state.startsWith('multi')) {
          job.mode='multi-reenact';job.reenact={basePrompt:'让人物手持杯子，重演参考图的姿态与水彩画风。',subjects:[{id:'person',subjectImage:${JSON.stringify(person)},role:'人物',detail:'保留五官、短发与身份特征'},{id:'cup',subjectImage:gallery.subject,role:'物品',detail:'保留杯型、颜色与把手'}]};
          job.result={...job.result,title:'水彩里的日常',promptZh:'图 1 提供人物身份，图 2 提供杯子，图 3 为参考模板。让人物手持杯子，统一水彩画风、透视与光照。',promptEn:'Image 1 provides the person, image 2 the mug, and image 3 the template. Depict the person holding the mug, with unified watercolor style, perspective and lighting.'};
          if(state==='multi-running'){job.status='running';job.stage='正在逆向…';delete job.result;}
          if(state==='multi-failed'){job.status='failed';job.error='示例：连接中断，请重试';delete job.result;}
        }
        if(['style','recreate','reenact'].includes(previewOptions.get('mode')))job.mode=previewOptions.get('mode');
        if(previewOptions.get('keepResult')==='1')job.result=${JSON.stringify(result)};
        if (previewOptions.has('reminder')) {job.id='11111111-1111-4111-8111-111111111111';if(job.generations?.length)job.generations[0].id='22222222-2222-4222-8222-222222222222';}
        if (/^[a-f0-9-]{36}$/.test(previewOptions.get('task') || '')) job.id=previewOptions.get('task');
        if (/^[a-f0-9-]{36}$/.test(previewOptions.get('generation') || '') && job.generations?.length) job.generations[0].id=previewOptions.get('generation');
        if((previewOptions.has('endToEndRegression')||previewOptions.has('endToEndKeyboard'))&&job.mode==='recreate'){delete job.reenact;job.referenceIndex=0;}
        const older={...structuredClone(job),id:'older-style',createdAt:'2026-09-01T00:00:00Z',result:{...job.result,title:'早期风格版本',promptZh:'早期版本：保留原始构图，迁移平涂质感。'},generations:[]};
        if(previewOptions.has('resultRevealRegression'))older.id='22222222-2222-4222-8222-222222222222';
        const projects=[{id:projectId,title:state.startsWith('multi')?'水彩里的日常':state==='gallery'?'午后，一杯水彩':'暖纸底几何模板',createdAt:job.createdAt,updatedAt:job.createdAt,sourceUrl:job.sourceUrl,capture:'original',jobs:state.endsWith('-new')?[]:state==='projects'?[job,reenact,older]:state==='alignment'?[job,older]:[job]},
          {id:secondId,title:'另一个空白项目',createdAt:job.createdAt,updatedAt:job.createdAt,sourceUrl:'https://example.com/second',capture:'original',jobs:[]}];
        if(previewOptions.has('endToEndKeyboard')||previewOptions.has('secondTask'))projects[1].jobs=[{...structuredClone(older),id:'44444444-4444-4444-8444-444444444444',projectId:secondId}];
        if(previewOptions.has('creationContextRegression') || previewOptions.has('inputOperationRegression')) {
          job.id='11111111-1111-4111-8111-111111111111';
          older.id='22222222-2222-4222-8222-222222222222';
          reenact.id='33333333-3333-4333-8333-333333333333';
          projects[0].jobs=[job,reenact,older];
          projects[1].jobs=[{...structuredClone(older),id:'44444444-4444-4444-8444-444444444444',projectId:secondId,instruction:'另一个项目的原始指令'}];
        }
        if(state==='library') {
          const count=Math.min(1000,Math.max(0,Number(previewOptions.get('count')??61)||0));
          projects.splice(0,projects.length,...Array.from({length:count},(_,index)=>{
            const id=(index+1).toString(16).padStart(64,'0'), createdAt=new Date(Date.now()-index*60000).toISOString();
            const sample={...structuredClone(job),id:'sample-job-'+index,projectId:id,createdAt,result:{...job.result,title:'示例 · '+['水彩静物','几何海报','人物插画'][index%3]+' '+String(index+1).padStart(3,'0')}};
            if(index%3===0)sample.generations=[{id:'sample-generation-'+index,createdAt,status:'completed',stage:'图片已生成',language:'zh',extension:'png'}];
            return {id,title:sample.result.title,createdAt,updatedAt:createdAt,sourceUrl:'https://example.com/sample/'+index,capture:'original',jobs:index%5===4?[]:[sample]};
          }));
        }
        ${gallerySetup}
        let showHiddenProjects=false;
        let visibilityFailed=false, scopeFailed=false;
        if(previewOptions.has('hidden')) projects.slice(0,Number(previewOptions.get('hidden'))||1).forEach(p=>p.hidden=true);
        const visibleProjects=()=>projects.filter(p=>showHiddenProjects||!p.hidden);
        let deleteFailures=Number(previewOptions.get('deleteFailures'))||0;
        let projectsRevision=1, inputSaveFailures=Number(previewOptions.get('inputSaveFailures'))||0;
        projects.forEach(project=>{project.revision='preview-1';project.inputRevision=0;project.inputVersions={};project.inputs={};project.jobs.forEach(job=>job.image=project.image||template);});
        const touch=(project)=>{projectsRevision++;if(project){project.revision='preview-'+projectsRevision;project.updatedAt=new Date().toISOString();}};
        const summary=(project)=>{
          const {jobs,image,...metadata}=project;
          const completed=jobs.flatMap(job=>(job.generations||[]).filter(g=>g.status==='completed').map(g=>({jobId:job.id,generationId:g.id,createdAt:g.createdAt}))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
          return {...metadata,cover:completed?{jobId:completed.jobId,generationId:completed.generationId}:undefined,busy:jobs.some(j=>j.status==='running'||j.generations?.some(g=>g.status==='running')),jobCount:jobs.length,modes:Object.fromEntries(creationModes.CREATION_MODES.flatMap(mode=>{const item=jobs.find(j=>j.mode===mode);return item?[[mode,{status:item.status,hasImage:!!item.generations?.some(g=>g.status==='completed')}]]:[]}))};
        };
        const sessionRows=[
          {id:'11111111-1111-4111-8111-111111111111',title:'雨夜来信 · 小说创作',updatedAt:1791181920},
          {id:'22222222-2222-4222-8222-222222222222',title:'海边小城的 48 小时 · 视频剪辑',updatedAt:1791108360},
          {id:'33333333-3333-4333-8333-333333333333',title:'星际邮差 · 漫画设定',updatedAt:1790997600},
        ];
        if(previewOptions.get('sessions')==='many')sessionRows.push(...Array.from({length:9},(_,i)=>({id:'preview-session-'+i,title:i===0?'示例 · 城市漫游纪录片与旅行故事的封面及完整视觉设计讨论':'示例创作会话 '+(i+4),updatedAt:1790997600-i*86400})));
        const sessionContents=['雨夜的便利店里，林夏拆开多年未寄出的信。小说插图需要暖色窗灯和蓝色雨幕。','旅行成片包含清晨码头、沿海骑行和夕阳灯塔，封面突出安静的海边周末。','星际邮差驾驶旧飞船送信，伙伴是一只机械猫。漫画第一幕发生在荒漠空间站。'];
        let indexFailure=previewOptions.get('sessionIndex')==='error';
        const indexState=indexFailure?'empty':previewOptions.get('sessionIndex')||'empty';
        let sessionIndex={state:indexState,indexed:indexState==='empty'?0:indexState==='ready'?sessionRows.length:Math.min(2,sessionRows.length),processed:indexState==='empty'?0:indexState==='building'?2:sessionRows.length,total:sessionRows.length,failed:indexState==='partial'?sessionRows.length-2:0,issues:indexState==='partial'?[{code:'response_limit',count:Math.max(0,sessionRows.length-3)},{code:'changed',count:1}]:[],updatedAt:indexState==='empty'?null:Date.now()};
        let indexStarted=0;
        const refreshSessionIndex=()=>{sessionIndex={...sessionIndex,state:'building',processed:0,failed:0,issues:[]};indexStarted=Date.now();};
        const readSessionIndex=()=>{if(indexStarted){sessionIndex.processed=Math.min(sessionRows.length,Math.floor((Date.now()-indexStarted)/700));sessionIndex.indexed=Math.max(sessionIndex.indexed,sessionIndex.processed);if(sessionIndex.processed===sessionRows.length){sessionIndex={...sessionIndex,state:'ready',updatedAt:Date.now()};indexStarted=0;}}return {...sessionIndex};};
        const selectedSessionRows=ids=>(ids||[]).map(id=>sessionRows.find(row=>row.id===id)).filter(Boolean);
        const collected=new Map();
        let failedPage=false;
        const projectPage=async(message)=>{
          if(message.limit>12){
            await new Promise(resolve=>setTimeout(resolve,Math.min(10000,Math.max(0,Number(previewOptions.get('listDelay'))||0))));
            if(!failedPage&&Number(previewOptions.get('failPage'))===message.page){failedPage=true;throw new Error('示例：项目加载失败，请重试');}
          }
          const query=(message.q||'').trim().toLocaleLowerCase();
          const filtered=visibleProjects().filter(p=>(message.status!=='unstarted'||!p.jobs.length)&&[p.title,p.sourceUrl].some(value=>value.toLocaleLowerCase().includes(query))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
          const pageSize=message.limit||24,page=Math.min(Math.max(1,message.page||1),Math.max(1,Math.ceil(filtered.length/pageSize)));
          return {items:filtered.slice((page-1)*pageSize,page*pageSize).map(summary),total:filtered.length,page,pageSize,revision:'preview-'+projectsRevision};
        };
        const selection=(project)=>({id:project.inputRevision?project.id+':'+project.inputRevision:project.id,projectId:project.id,image:project.image||template,capture:'original',sourceUrl:project.sourceUrl,inputRevision:project.inputRevision||0,inputVersions:structuredClone(project.inputVersions||{}),inputs:structuredClone(project.inputs||{})});
        const data={preferences:{token:state==='empty'?'':'preview',mode:previewOptions.get('mode')|| (state==='alignment'?'recreate':state.startsWith('multi')?'multi-reenact':state.startsWith('reenact')?'reenact':'style')},selection:state==='empty'||state==='library'||state==='works'?undefined:selection(projects[0])};
        if(previewOptions.has('reference') && data.selection) {
          data.selection.image='';
          setTimeout(()=>{
            if(previewOptions.get('reference')==='failed')data.selection.error='示例：参考图读取失败';
            else data.selection.image=template;
          },Number(previewOptions.get('referenceDelay'))||5000);
        }
        const handoff = new URLSearchParams(location.search).has('handoff') ? JSON.parse(sessionStorage.getItem('workspace-handoff') || 'null') : null;
        if(handoff){projects.splice(0,projects.length,...handoff.projects);Object.assign(data,handoff.data);}
        if(previewOptions.has('imageOrderRegression')&&previewOptions.get('imageOrderRegression')!=='legacy'||previewOptions.get('imageOrderFixture')==='new') {
          const mode=data.preferences.mode, seed=projects[0].jobs[0];
          projects[0].inputs[mode]={referenceIndex:0,instruction:'验证图片顺序',...(mode==='multi-reenact'?{subjects:structuredClone(seed.reenact.subjects)}:{subjectImage:subject})};
          const instructionFixture=previewOptions.get('instructionFixture');
          if(instructionFixture==='default')delete projects[0].inputs[mode].instruction;
          if(instructionFixture==='legacy')projects[0].inputs[mode].instruction='以图 1 为主体，以图 2 为风格参考模板，生成基于图 1 的风格转换与主体重演提示词。';
          projects[0].inputVersions[mode]='new';projects[0].inputRevision=1;data.selection=selection(projects[0]);
        }
        const findJob=(id)=>projects.flatMap(p=>p.jobs).find(j=>j.id===id);
        const models={readAt:new Date(Date.now()-180000).toISOString(),verifiedAt:state==='models-new'?undefined:'2026-10-01T00:00:00.000Z',accountLabel:'ChatGPT · 预览',selected:state==='models-new'?null:'preview-vision',reasoningEffort:state==='models-new'?undefined:'medium',models:[{model:'preview-vision',label:'Vision Model',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:['low','medium','high','xhigh'].map(reasoningEffort=>({reasoningEffort})),status:state==='models-new'?'unverified':'verified'},{model:'preview-unavailable',label:'Unavailable Model',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],status:'unverified'}]};
        // Both standalone and chained fixtures use this same synthetic generation lifecycle.
        const startGeneration=async(saved,message,chained=false)=>{
          await new Promise(resolve=>setTimeout(resolve,Math.min(60000,Math.max(0,Number(previewOptions.get('generationStartDelay'))||0))));
          if(chained&&saved.autoGeneration.status!=='pending')return;
          if(previewOptions.get('generationStart')==='failed')throw new Error('示例：生成请求提交失败，请重试');
          // Mirrors the bridge: count images share one record each, finish one by one, and a group carries {id,size,index}.
          const count=message.count||1,group=count>1?{id:crypto.randomUUID(),size:count}:undefined;
          const created=[];
          for(let index=0;index<count;index++){
          const generation={id:crypto.randomUUID(),...(group?{group:{...group,index}}:{}),status:'running',stage:'正在生成图片…',language:message.language,extension:'png',createdAt:new Date().toISOString(),prompt:message.language==='zh'?saved.result.promptZh:saved.result.promptEn,negativePrompt:saved.result.negativePrompt,model:saved.model||models.selected,referenceIndex:savedReferenceIndex(saved),subjectImage:message.subjectImage,subjects:message.subjects?structuredClone(message.subjects):undefined,aspectRatio:message.aspectRatio,...(previewOptions.has('magpieWorkflowsRegression')||imageSettingsSync||workspaceImageModel?{provider:message.provider||imageSettings.provider,imageSize:message.imageSize,sizeMode:message.imageSize?'explicit':(message.provider||imageSettings.provider)==='magpie'?'gateway-default':undefined,outputSize:{width:320,height:400}}:{})};
          if(workspaceImageModel)generation.model=message.generationModel||imageSettings.configs.magpie.model;
          if(message.edit) {
            // Mirrors the bridge: the frozen edit snapshot and assembled prompt replace the reverse prompt.
            const {normalizeEditRequest,editPrompt}=await import('/preview-recreate-edit.mjs');
            generation.edit=normalizeEditRequest(saved.result.editProfile,message.edit);
            Object.assign(generation,{prompt:editPrompt(saved.result.editProfile,generation.edit,message.language),negativePrompt:''});
          }
          if(generation.provider==='magpie') { const {normalizeMagpieSize}=await import('/preview-image-size.mjs');Object.assign(generation,normalizeMagpieSize(message.generationModel||imageSettings.configs.magpie.model,message.imageSize)); }
          created.push(generation);
          setTimeout(()=>{if(generation.status==='running'){
            generation.status=previewOptions.get('fx')==='failed'||Number(previewOptions.get('failImage'))===index+1?'failed':'completed';
            generation.stage=generation.status==='failed'?'预览：生图失败':'图片已生成';
            if(generation.status==='failed')generation.error=generation.stage;
            touch(projects.find(p=>p.id===saved.projectId));
          }},Math.min(60000,Math.max(1000,Number(previewOptions.get('generationDelay'))||5000))+index*Math.min(10000,Math.max(0,Number(previewOptions.get('generationStagger'))||700)));
          }
          saved.generations||=[];saved.generations.push(...created);touch(projects.find(p=>p.id===saved.projectId));
          if(chained)Object.assign(saved.autoGeneration,{status:'started',generationId:created[0].id});
          return created[0];
        };
        ${boardSetup}
        ${spriteSetup}
        // Fixed response fixtures only: real queue scheduling belongs to bridge tests.
        const batches=[], batchRequests=new Map();
        let batchReplyLost=false;
        const batchAllAccepted=previewOptions.get('batchRecreateRegression')==='all-accepted';
        const batchItems=request=>request.projects.map(item=>({projectId:item.projectId,inputRevision:item.inputRevision,title:projects.find(p=>p.id===item.projectId)?.title||'已删除项目',eligible:batchAllAccepted||item.projectId!==projects[3]?.id,...(!batchAllAccepted&&item.projectId===projects[3]?.id?{error:'参考图缺失'}:{})}));
        const service={service:'qc-alchemy',version:{outdated:'0.9.17',manual:'0.7.2'}[previewOptions.get('upgradeRegression')]||'0.9.18',managed:previewOptions.get('restart')!=='manual',canRestart:previewOptions.get('restart')!=='manual',instanceId:'preview-first'};
        let restartingUntil=0;
        // Synthetic upgrade states: the preview never contacts GitHub, runs an installer or reloads the extension.
        const upgradeFlow=previewOptions.get('upgradeRegression')||'current';
        const upgradeRelease={version:'0.9.19',title:'QC-Reframe v0.9.19',url:'https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.19',publishedAt:'2026-11-27T00:00:00.000Z',notes:['主动检查更新','新版本提醒']};
        const upgrade={current:upgradeFlow==='reload'?'0.9.19':upgradeFlow==='outdated'?'0.9.17':'0.9.18',install:'package',autoCheck:true,latest:['current','reload'].includes(upgradeFlow)?null:upgradeRelease,checkedAt:'2026-11-27T00:00:00.000Z',
          checkError:upgradeFlow==='check-failed'?'无法检查更新：网络不可用或 GitHub 暂时无响应，请稍后重试。':null,available:['available','failed','blocked','narrow','skip','outdated'].includes(upgradeFlow),
          canUpgrade:['available','failed','narrow','skip','outdated'].includes(upgradeFlow),reason:upgradeFlow==='blocked'?'请等待当前任务、模型验证或 Agent CLI 操作完成后再升级。':null,upgrading:false,lastResult:null,skippedVersion:null};
        const remindUpgrade=()=>{upgrade.remind=upgrade.available&&upgrade.autoCheck&&upgrade.latest?.version!==upgrade.skippedVersion;};
        remindUpgrade();
        let connectionFailures=previewOptions.has('connectionRegression')?1:0;
      let imageSaveFailed=false, magpieSaveFailed=false, magpieChangingDirectoryReads=0;
      const imageSettings={provider:'codex',configs:{magpie:{baseUrl:'http://127.0.0.1:3425',model:''},openai:{defaultBaseUrl:'https://api.openai.com/v1',keys:[],selected:null},gemini:{defaultBaseUrl:'https://generativelanguage.googleapis.com/v1beta',keys:[],selected:null}}};
      // Synthetic key catalogs: adding or refreshing a key "reads" these; 'refused-key' is refused like a 401. No key reaches any service.
      const keyCatalogs={openai:['gpt-image-2','gpt-image-2.5'],gemini:['gemini-3-pro-image','nano-banana-pro']};
      let keySeq=0;
      const previewKey=(provider,label,apiKey,models=keyCatalogs[provider])=>({id:'key-'+(++keySeq),label,baseUrl:imageSettings.configs[provider].defaultBaseUrl,keyHint:'••••'+apiKey.slice(-4),models:models.map(id=>({id,source:'catalog'})),checkedAt:'2026-12-05T08:00:00.000Z'});
      /** The generation health a saved channel implies; API channels are ready only when the selected key still lists the model. */
      const channelHealth=()=>{const provider=imageSettings.provider;if(provider==='magpie')return {generationProvider:provider,generationReady:true,generationModel:imageSettings.configs.magpie.model,generationKeyLabel:null};
        if(provider==='codex')return {generationProvider:provider,generationReady:true,generationModel:'preview-image',generationKeyLabel:null};
        const {keys,selected}=imageSettings.configs[provider],key=keys.find(item=>item.id===selected?.keyId);
        return {generationProvider:provider,generationReady:!!key?.models.some(model=>model.id===selected.model),generationModel:selected?.model||null,generationKeyLabel:key?.label||null};};
      // Synthetic plugin instruction: the real store, normalization and revision checks are covered by bridge tests.
      const pluginBuiltin='# Reframe 插件指令（预览）\\n\\n你同时以逆向生图专家与资深视觉设计师的身份工作，把图中可见证据转成专业、具体、可执行的描述。';
      const pluginInstructions={text:pluginBuiltin,builtin:pluginBuiltin,custom:false,revision:'0'.repeat(64),maxLength:16000};
      let pluginRevision=0, pluginSaveFailed=previewOptions.get('pluginInstructionsRegression')==='failure';
        const workspaceImageModel=previewOptions.get('workspaceImageModelRegression');
        const imageSettingsSync=previewOptions.get('imageSettingsSyncRegression');
        if(workspaceImageModel){imageSaveFailed=true;magpieSaveFailed=true;imageSettings.provider='magpie';imageSettings.configs.magpie.model='fixture/gpt-image-2';}
        if(workspaceImageModel==='empty')for(const project of projects)for(const saved of project.jobs){delete saved.result;saved.generations=[];}
        const runtimeSwitch=previewOptions.get('runtimeSwitchRegression');
        if(runtimeSwitch){imageSaveFailed=runtimeSwitch!=='channel-failure';magpieSaveFailed=true;imageSettings.configs.magpie.model='fixture/gpt-image-2';}
        if(runtimeSwitch==='channel-keys'){imageSettings.configs.openai.keys=[previewKey('openai','主力 Key','fixture-main-0001'),previewKey('openai','备用 Key','fixture-spare-0002',['gpt-image-2.5','gpt-image-2.6'])];imageSettings.configs.openai.selected={keyId:imageSettings.configs.openai.keys[0].id,model:'gpt-image-2'};}
        // The Magpie save's own failure covers 保存失败保持原渠道 here; API saves are covered by imageKeysRegression.
        if(previewOptions.has('imageSettingsRegression'))imageSaveFailed=true;
        const imageKeys=previewOptions.get('imageKeysRegression');
        if(imageKeys){imageSaveFailed=true;imageSettings.provider='gemini';imageSettings.configs.gemini.keys=[previewKey('gemini','默认 Key','fixture-legacy-0003',[])];imageSettings.configs.gemini.keys[0].id='legacy';imageSettings.configs.gemini.keys[0].models=[{id:'nano-banana-pro',source:'manual'}];imageSettings.configs.gemini.keys[0].checkedAt=null;imageSettings.configs.gemini.selected={keyId:'legacy',model:'nano-banana-pro'};}
        if(imageSettingsSync){imageSaveFailed=true;magpieSaveFailed=true;imageSettings.provider=imageSettingsSync.startsWith('magpie-to-')?'magpie':'codex';imageSettings.configs.magpie.model='fixture/gpt-image-2';}
        const magpieWorkflow=previewOptions.get('magpieWorkflowsRegression');
        if(magpieWorkflow) {
          imageSettings.provider='magpie';imageSettings.configs.magpie.model=previewOptions.get('imageModel')||'fixture/gpt-image-2';
          for(const project of projects)for(const saved of project.jobs) {
            if(['history','save-retry','save-asset'].includes(magpieWorkflow)&&saved.result) {
              saved.generations=[{id:'magpie-history-image',createdAt:saved.createdAt,status:magpieWorkflow.startsWith('save-')?'failed':'completed',stage:magpieWorkflow.startsWith('save-')?'图片等待保存':'图片已生成',language:'zh',prompt:saved.result.promptZh,model:'fixture/image',provider:magpieWorkflow==='history'?'codex':'magpie',...(magpieWorkflow==='history'?{aspectRatio:{width:3,height:2}}:{imageSize:{width:1536,height:1024},sizeMode:'explicit',outputSize:{width:320,height:400}}),...(magpieWorkflow.startsWith('save-')?{resultSavePending:true,error:'示例：生成结果尚未保存，请重试保存'}:{}),...(magpieWorkflow==='save-asset'?{imageAsset:'preview-stored-asset'}:{})}];
            }
          }
        }
        let magpieSaveAttempts=0;
        const generationReadiness=previewOptions.get('generationReadinessRegression');
        if(generationReadiness==='ready'){models.selected=null;models.verifiedAt=undefined;}
        const generationHealth=generationReadiness==='magpie'||magpieWorkflow?{generationReady:true,generationModel:magpieWorkflow?imageSettings.configs.magpie.model:'fixture/gpt-image-2',generationProvider:'magpie'}:generationReadiness==='blocked'?{generationReady:false,generationModel:'preview-image',generationProvider:'codex'}:{generationReady:true,generationModel:null,generationProvider:'codex'};
        const agents={selected:'codex',agents:[{id:'codex',label:'Codex',model:'preview-vision'},{id:'pi',label:'Pi',model:'preview/pi-model'}]};
        let piVerificationCount=0, piContextChanged=false;
        const piModels={readAt:new Date(Date.now()-180000).toISOString(),verifiedAt:'2026-10-01T00:00:00.000Z',selected:'preview/pi-model',accountLabel:'Pi · 预览',models:[{model:'preview/pi-model',label:'Pi Model',isDefault:true,status:'verified',supportedReasoningEfforts:[]},{model:'preview/pi-draft',label:'Pi Draft Model',status:'unverified',supportedReasoningEfforts:[]}]};
        let agentSelectFailed=false;
        const cli={detectedAt:new Date().toISOString(),checkedAt:new Date().toISOString(),installed:true,version:'0.100.0',latestVersion:'0.101.0',executable:'/example/bin/codex',source:'npm',canUpdate:true,updateAvailable:true,command:'npm install -g @openai/codex@latest',instructions:{message:'升级后确认 Reframe 使用的 CLI 路径。',loginCommand:"'/example/bin/codex' login"},compatibility:{features:Object.fromEntries(['models','reverse','generation','sessions'].map(key=>[key,{status:'supported'}]))}};
        const piCli={agent:'pi',installed:false,version:null,latestVersion:'0.60.0',executable:null,source:'missing',canInstall:true,canUpdate:false,updateAvailable:false,instructions:{message:'安装 Pi 后重新检测。'}};
        let piInstallFailed=false;
        // Synthetic sign-in for each Agent's /cli/account; nothing here opens a real login.
        const loginScenario=previewOptions.get('login');
        const accounts={
          codex:{methods:[{id:'chatgpt',kind:'browser',label:'用 ChatGPT 登录'},{id:'device',kind:'device',label:'设备码登录'},{id:'apiKey',kind:'apiKey',label:'使用 API Key'}],account:loginScenario==='out'?{signedIn:false}:{signedIn:true,email:'preview@example.com',label:'ChatGPT · Plus'}},
          pi:{methods:[{id:'browser',kind:'browser',label:'用浏览器登录'},{id:'device',kind:'device',label:'设备码登录'}],providers:[{id:'openai-codex',label:'OpenAI Codex'},{id:'anthropic',label:'Anthropic'}],account:{signedIn:true,providers:['openai-codex']}},
        };
        const loginTimers={};
        const accountView=agent=>structuredClone({...accounts[agent],agent});
        if(previewOptions.get('agentDetection')==='pi')Object.assign(piCli,{installed:true,version:'0.84.2',executable:'/example/bin/pi',source:'npm',canInstall:false,instructions:{message:'安装或更新后，请重新验证 Pi 模型。'}});
        const cliScenario=previewOptions.get('cli');
        if(cliScenario==='standalone')Object.assign(cli,{source:'standalone',version:'0.159.2',latestVersion:'0.159.2',canUpdate:false,updateAvailable:false,command:'/example/bin/codex update'});
        if(['custom','app'].includes(cliScenario))Object.assign(cli,{source:cliScenario,comparisonReference:'npm-stable',canUpdate:false,command:null,reason:cliScenario==='app'?'请在 Codex App 中检查更新；稳定版仅作参考。':'请通过原安装方式更新；稳定版仅作参考。'});
        if(cliScenario==='missing') {Object.assign(cli,{installed:false,version:null,latestVersion:null,source:'missing',executable:null,canUpdate:false,updateAvailable:false,command:null,instructions:{message:'安装并登录 Codex CLI 后重新检测。',command:'npm install -g @openai/codex@latest',url:'https://developers.openai.com/codex/cli/'},compatibility:{features:{models:{status:'unknown'}}}});models.selected=null;}
        if(cliScenario==='offline')Object.assign(cli,{latestVersion:null,canUpdate:false,updateAvailable:false,checkError:'检查更新失败，请检查网络后重试。'});
        if(cliScenario==='unsupported')cli.compatibility.features.sessions={status:'unsupported',message:'当前 Codex CLI 不支持 Reframe 所需的会话读取接口，请在设置中心检查 CLI 更新后重新检测。'};
        if(cliScenario==='failed')Object.assign(cli,{version:cli.latestVersion,canUpdate:false,updateAvailable:false,operation:{status:'failed',stage:'Codex 已升级，复检未完成',error:'模型读取失败，请检查登录状态后重新检测。'}});
        const settingsUi=previewOptions.get('settingsUi');
        if(settingsUi==='narrow') {
          cli.executable='/example/very-long-installation-directory/'.repeat(5)+'bin/codex';
          models.models[0].label='用于复杂图片逆向的长模型名称 · '+ 'Provider / Model / '.repeat(8);
        }
        if(settingsUi==='updating')cli.operation={status:'running',stage:'正在升级 Codex，请稍候'};
        if(settingsUi==='installing'){agents.selected='pi';piCli.operation={status:'running',stage:'正在安装 Pi，请稍候'};}
        const listeners = new Set();
        const notifyMotion = () => listeners.forEach(fn=>fn({type:'alchemy:motion-changed'},{id:'preview'},()=>{}));
        addEventListener('storage',event=>{if(event.key==='preview-motion-preference')notifyMotion();});
        // Match real content-script restrictions: all motion access goes through runtime messages.
        // Embed the same policy in this classic script before built UI modules load.
        const uiOperations=${JSON.stringify(uiOperations)};
        const operationFor=${operationFor.toString()},allowsOperation=${allowsOperation.toString()};
        const {readSnapshot}=creationModes,savedReferenceIndex=record=>readSnapshot(record).referenceIndex;
        const requestSource=['/','/workspace.html'].includes(location.pathname)?'extension':'content';
        globalThis.chrome = {storage:{local:{
          get:async()=>{throw new Error('Access to storage is not allowed from this context.');},
          set:async()=>{throw new Error('Access to storage is not allowed from this context.');}
        }},runtime:{connect:()=>{
          const messages=new Set(),disconnects=new Set();let closed=false;
          return {onMessage:{addListener:fn=>messages.add(fn),removeListener:fn=>messages.delete(fn)},onDisconnect:{addListener:fn=>disconnects.add(fn),removeListener:fn=>disconnects.delete(fn)},
            disconnect:()=>{closed=true;},postMessage:message=>{if(!allowsOperation(operationFor(message?.type),requestSource,'port')){messages.forEach(fn=>fn({error:'无效请求'}));return;}void chrome.runtime.sendMessage(message).then(value=>{if(!closed)messages.forEach(fn=>fn(value));},error=>{if(!closed)messages.forEach(fn=>fn({error:error.message}));});}};
        },id:'preview',getManifest:()=>({name:'QC-Reframe preview',version:'0.9.18'}),onMessage:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},sendMessage:async(message)=>{
          const operation=operationFor(message?.type);
          if(operation&&!allowsOperation(operation,requestSource))return {error:'无效请求'};
          ${spriteMessages}
          ${boardMessages}
          if(message.type==='alchemy:batch-preview') {
            const items=batchItems(message);
            await new Promise(resolve=>setTimeout(resolve,Number(previewOptions.get('batchPreviewDelay'))||0));
            return {ok:true,value:{items,model:models.selected}};
          }
          if(message.type==='alchemy:batch-start') {
            let batch=batchRequests.get(message.requestId);
            if(!batch) {
              batch={id:crypto.randomUUID(),createdAt:new Date().toISOString(),language:message.language,aspectRatio:message.aspectRatio,imageSize:message.imageSize,...(magpieWorkflow||imageSettingsSync||workspaceImageModel?{provider:imageSettings.provider}:{}),model:models.selected,
                items:message.projects.map((item,index)=>({projectId:item.projectId,title:projects.find(p=>p.id===item.projectId)?.title||'已删除项目',status:index===0?'running':index===1||batchAllAccepted?'queued':'rejected',stage:index===0?'正在逆向':index===1||batchAllAccepted?'排队中':'未受理',...(index>1&&!batchAllAccepted?{error:'项目输入已变化，请重新检查'}:{})}))};
              const running=batch.items[0];
              if(running){running.jobId='batch-preview-'+batch.id;projects.find(p=>p.id===running.projectId)?.jobs.unshift({...structuredClone(job),id:running.jobId,projectId:running.projectId,mode:'recreate',status:'running',stage:'正在逆向',result:undefined,generations:[]});}
              if(running&&previewOptions.get('batchRecreateRegression')==='history') {
                const saved=findJob(running.jobId), createdAt=new Date().toISOString();
                Object.assign(running,{status:'completed',stage:'图片已生成',generationId:'batch-auto-image'});
                Object.assign(saved,{status:'completed',stage:'逆向完成',result:structuredClone(job.result),generations:[
                  {id:'batch-auto-image',createdAt,status:'completed',stage:'图片已生成',language:'en',extension:'png'},
                  {id:'batch-manual-image',createdAt,status:'running',stage:'手动生图进行中',language:'en'}]});
              }
              batches.push(batch);batchRequests.set(message.requestId,batch);
            }
            await new Promise(resolve=>setTimeout(resolve,Number(previewOptions.get('batchStartDelay'))||100));
            if((['retry','retry-hidden'].includes(previewOptions.get('batchRecreateRegression'))||magpieWorkflow==='batch-snapshot')&&!batchReplyLost){batchReplyLost=true;throw new Error('示例：响应丢失，请重试');}
            return {ok:true,value:structuredClone(batch)};
          }
          if(message.type==='alchemy:batches')return {ok:true,value:structuredClone(batches.map(batch=>({...batch,items:batch.items.filter(item=>showHiddenProjects||!projects.find(p=>p.id===item.projectId)?.hidden)})).filter(batch=>batch.items.length))};
          if(message.type==='alchemy:batch-cancel') {
            const batch=batches.find(item=>item.id===message.id);
            for(const item of batch.items)if(message.projectId?item.projectId===message.projectId&&['queued','running'].includes(item.status):item.status==='queued')Object.assign(item,{status:'cancelled',stage:'已取消'});
            for(const item of batch.items)if(item.jobId&&item.status==='cancelled'){const saved=findJob(item.jobId);if(saved)Object.assign(saved,{status:'cancelled',stage:'已取消'});}
            return {ok:true,value:structuredClone(batch)};
          }
          if(message.type.startsWith('alchemy:reminder-')) {
            const preferences=JSON.parse(localStorage.getItem('preview-reminders')||'{"sound":false,"volume":30,"desktop":true,"badge":true}');
            delete preferences.tone;
            if(message.type==='alchemy:reminder-settings')localStorage.setItem('preview-reminders',JSON.stringify(message.preferences));
            if(message.type==='alchemy:reminder-test')return {error:'界面预览不播放声音；请在实际扩展中试听。'};
            const generation=previewOptions.get('reminderTask')==='image'?job.generations?.[0]:undefined;
            const notice={id:generation?.id||job.id,jobId:job.id,projectId,mode:job.mode,generationId:generation?.id,status:(generation||job).status,createdAt:job.createdAt,hidden:!!projects.find(p=>p.id===projectId)?.hidden};
            const readKey='preview-reminder-read:'+ (previewOptions.get('case')||'default')+':'+notice.id;
            if(message.type==='alchemy:reminder-read'&&message.ids?.includes(notice.id)||message.type==='alchemy:reminder-view'&&message.visible&&message.seen?.includes(notice.id))localStorage.setItem(readKey,'true');
            const unread=previewOptions.has('reminder')&&!localStorage.getItem(readKey)?[notice]:[];
            if(message.type==='alchemy:reminder-open') {
              if(message.id!=='all'&&!unread.some(item=>item.id===message.id))return {error:'这条提醒已查看或项目已隐藏，请在任务中心查看。'};
              const target=new URL('/workspace.html',location.origin);
              target.search=new URLSearchParams(previewOptions);
              for(const key of ['tasks','task','generation'])target.searchParams.delete(key);
              if(message.id==='all')target.searchParams.set('tasks','unread');
              else {target.searchParams.set('task',notice.jobId);if(notice.generationId)target.searchParams.set('generation',notice.generationId);}
              if(location.pathname==='/workspace.html'||location.pathname==='/'){const params=new URLSearchParams({request:crypto.randomUUID()});for(const key of ['tasks','task','generation'])if(target.searchParams.has(key))params.set(key,target.searchParams.get(key));location.hash='workspace='+params;}else window.open(target.href,'reframe-workspace');
            }
            const toastKey='preview-reminder-toast:'+readKey;
            return {ok:true,value:{unread,preferences:message.preferences||preferences,desktop:previewOptions.has('notificationDenied')?'denied':'granted',audioSupported:true,connectionError:'',audioError:'',toast:message.type==='alchemy:reminder-view'&&message.visible&&previewOptions.get('reminder')==='toast'&&!sessionStorage.getItem(toastKey)&&(sessionStorage.setItem(toastKey,'true'),true)?unread:undefined}};
          }
          if(message.type==='alchemy:get-motion-preference')return {ok:true,value:localStorage.getItem('preview-motion-preference')||'system'};
          if(message.type==='alchemy:set-motion-preference'){
            if(previewOptions.get('motionSave')==='failed')return {error:'示例：保存失败'};
            localStorage.setItem('preview-motion-preference',message.preference);notifyMotion();return {ok:true};
          }
          if(['alchemy:project-reference','alchemy:reference','alchemy:generation-image'].includes(message.type)&&document.querySelector('.image-preview-dialog[open]')) {
            if(previewOptions.get('imagePreview')==='fail')throw new Error('预览：原图读取失败');
            if(previewOptions.get('imagePreview')==='delay')await new Promise(resolve=>setTimeout(resolve,2500));
          }
          if(message.type==='alchemy:open-workspace'){sessionStorage.setItem('workspace-handoff',JSON.stringify({...message.context,projects,data}));const params=new URLSearchParams({handoff:'preview',...(message.view?{view:message.view}:{}),...(message.section?{section:message.section}:{}),...(message.agent?{agent:message.agent}:{})});if(location.pathname==='/workspace.html'||location.pathname==='/'){params.set('request',crypto.randomUUID());location.hash='workspace='+params;}else location.href='/workspace.html?state='+state+'&'+params;return {ok:true};}
          if(message.type==='alchemy:workspace-handoff'){const saved=JSON.parse(sessionStorage.getItem('workspace-handoff')||'null');sessionStorage.removeItem('workspace-handoff');return {ok:true,value:saved};}
          if(message.type==='alchemy:sessions-list'&&cliScenario==='unsupported')return {error:cli.compatibility.features.sessions.message};
          if(message.type==='alchemy:sessions-list') {
            if(state==='session-error')return {error:'示例：本机会话读取失败，请重试'};
            await new Promise(resolve=>setTimeout(resolve,100));
            if(indexFailure&&message.scope==='content')return {error:'示例：本地正文索引初始化失败，请清除后重新建立'};
            if(message.scope==='content'&&sessionIndex.state==='stale')refreshSessionIndex();
            const index=indexFailure?{...readSessionIndex(),state:'partial',error:'本地正文索引不可用，请清除索引后重新建立；标题搜索仍可使用。'}:readSessionIndex(),query=(message.searchTerm||'').toLocaleLowerCase();
            const rows=(message.archived?sessionRows.slice(2):sessionRows).flatMap(row=>{
              if(message.scope==='content'&&sessionRows.indexOf(row)>=index.indexed)return [];
              if(!query)return [row];
              if(row.title.toLocaleLowerCase().includes(query))return [{...row,match:'title'}];
              const position=sessionRows.indexOf(row),content=sessionContents[position]||'示例创作记录：整理素材，设计封面与插图。';
              return message.scope==='content'&&position<index.indexed&&content.toLocaleLowerCase().includes(query)?[{...row,match:'content',snippet:content}]:[];
            });
            const offset=Number(message.cursor)||0;
            return {ok:true,value:{data:rows.slice(offset,offset+2),nextCursor:offset+2<rows.length?String(offset+2):null,index}};
          }
          if(message.type==='alchemy:sessions-index') {
            if(indexFailure&&message.action!=='clear')return {error:'示例：本地正文索引初始化失败，请清除后重新建立'};
            if(message.action==='refresh')refreshSessionIndex();
            if(message.action==='clear'){indexFailure=false;indexStarted=0;sessionIndex={state:'empty',indexed:0,processed:0,total:sessionRows.length,failed:0,issues:[],updatedAt:null};}
            return {ok:true,value:readSessionIndex()};
          }
          if(message.type==='alchemy:update-project-input') {
            const inputSaveDelay=Math.min(10000,Math.max(0,Number(previewOptions.get('inputSaveDelay'))||0));
            if(previewOptions.get('swap')==='failed'||inputSaveFailures-- > 0) {
              if(inputSaveDelay)await new Promise(resolve=>setTimeout(resolve,inputSaveDelay));
              return {error:'保存失败（预览），原输入已保留'};
            }
            const p=projects.find(p=>p.id===message.projectId);
            if(message.expectedRevision!==(p.inputRevision||0))return {error:'项目输入已在其他窗口更新，请重新打开项目'};
            let admitted;
            try{admitted=creationModes.admitInput(message.mode,message,{stage:'input'});}catch(error){return {error:error.message};}
            const before=p.inputs?.[message.mode]||p.jobs.find(j=>j.mode===message.mode);
            const changed=message.image && message.image!==(p.image||template);
            p.inputVersions={...p.inputVersions};
            if(changed)creationModes.CREATION_MODES.forEach(mode=>p.inputVersions[mode]='new');
            else if(message.mode==='session'||message.mode==='multi-reenact'||before?.instruction!==admitted.instruction||before&&savedReferenceIndex(before)!==admitted.referenceIndex||message.mode==='reenact'&&(before?.variant||before?.reenact?.variant)!==admitted.variant)p.inputVersions[message.mode]='new';
            p.inputs={...p.inputs,[message.mode]:{referenceIndex:admitted.referenceIndex,instruction:admitted.instruction,...(admitted.subjectImage!==undefined?{subjectImage:admitted.subjectImage}:{}),...(admitted.subjects?{subjects:admitted.subjects}:{}),...(message.mode==='session'?{sessions:selectedSessionRows(message.sessionIds)}:{}),...(admitted.variant?{variant:admitted.variant}:{}),...(admitted.sprite?{sprite:admitted.sprite}:{})}};
            if(message.image)p.image=message.image;
            p.inputRevision=(p.inputRevision||0)+1;touch(p);data.selection=selection(p);
            const snapshot=structuredClone(data.selection);
            if(inputSaveDelay)await new Promise(resolve=>setTimeout(resolve,inputSaveDelay));
            return {ok:true,value:snapshot};
          }
          if(message.type==='alchemy:upload-reference'){if(new URLSearchParams(location.search).get('swap')==='failed')return {error:'互换失败（预览），请重试'};let p=projects.find(p=>(p.image||template)===message.image);if(!p){p={id:crypto.randomUUID(),title:'上传的参考图',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),sourceUrl:'',capture:'original',jobs:[],image:message.image};projects.unshift(p);touch(p);}data.selection={...selection(p),image:message.image};return {ok:true,value:data.selection};}
          if(['alchemy:upgrade-status','alchemy:upgrade-settings','alchemy:upgrade-start','alchemy:extension-reload'].includes(message.type)){
            // A service before 0.8.0 has no upgrade route.
            if(upgradeFlow==='manual'&&message.type!=='alchemy:extension-reload')return {error:'Not found'};
            if(message.type==='alchemy:extension-reload'){document.documentElement.dataset.previewExtensionReloads=String(Number(document.documentElement.dataset.previewExtensionReloads||0)+1);return {ok:true};}
            if(message.type==='alchemy:upgrade-settings'){if('autoCheck' in message)upgrade.autoCheck=message.autoCheck;if('skippedVersion' in message)upgrade.skippedVersion=message.skippedVersion;}
            if(message.type==='alchemy:upgrade-status'&&message.check==='manual'){await new Promise(resolve=>setTimeout(resolve,300));upgrade.checkedAt=new Date().toISOString();
              if(upgradeFlow==='found')Object.assign(upgrade,{latest:upgradeRelease,available:true,canUpgrade:true});}
            if(message.type==='alchemy:upgrade-start'){
              const startedAt=new Date().toISOString(),failed=upgradeFlow==='failed';
              Object.assign(upgrade,{upgrading:true,canUpgrade:false,reason:'正在升级到 0.9.19，完成后本机服务会自动重新启动。'});
              setTimeout(()=>{Object.assign(upgrade,{upgrading:false,reason:null,canUpgrade:failed,available:failed,current:failed?'0.9.18':'0.9.19',
                lastResult:{version:'0.9.19',from:'0.9.18',outcome:failed?'rolled_back':'upgraded',stage:failed?'setup':null,at:new Date().toISOString()}});remindUpgrade();},1200);
              return {ok:true,value:{version:'0.9.19',startedAt}};
            }
            remindUpgrade();
            return {ok:true,value:structuredClone(upgrade)};
          }
          if(message.type==='alchemy:service-restart'){if(previewOptions.get('restart')==='failed')return {error:'重启准备失败，原服务仍在运行。请查看本机服务日志后重试。'};const ticket={previousInstanceId:service.instanceId,restartId:crypto.randomUUID()};restartingUntil=Date.now()+1800;setTimeout(()=>Object.assign(service,{instanceId:crypto.randomUUID(),restartId:ticket.restartId}),1800);return {ok:true,value:ticket};}
          if(message.type==='alchemy:query'&&message.path==='/health'&&previewOptions.has('connectionRegression')){
            if(connectionFailures-- > 0)return {error:'本机服务未运行，启动后将自动连接。'};
            data.preferences.token='preview';
          }
          if(message.type==='alchemy:query'&&message.path==='/health'&&(Date.now()<restartingUntil||previewOptions.get('restart')==='offline'))return {error:'无法连接本机服务（预览）'};
          if(message.type==='alchemy:models-refresh'){globalThis.previewModelRefreshes=(globalThis.previewModelRefreshes||0)+1;models.readAt=piModels.readAt=new Date().toISOString();}
          if(settingsUi==='loading'&&(message.type==='alchemy:models-refresh'||message.type==='alchemy:query'&&['/models','/cli/status'].includes(message.path)))return await new Promise(()=>{});
          if(message.type==='alchemy:query'&&['/cli/account','/cli/account?agent=pi'].includes(message.path)){if(previewOptions.get('login')==='legacy')return {error:'未找到接口'};return {ok:true,value:accountView(message.path.endsWith('pi')?'pi':'codex')};}
          if(['alchemy:cli-login','alchemy:cli-login-cancel','alchemy:cli-login-code','alchemy:cli-logout'].includes(message.type)){
            const agent=message.agent==='pi'?'pi':'codex', state=accounts[agent];
            await new Promise(resolve=>setTimeout(resolve,150));
            if(message.type==='alchemy:cli-logout'){
              if(agent==='pi'){state.account.providers=state.account.providers.filter(id=>id!==message.provider);state.account.signedIn=state.account.providers.length>0;}
              else state.account={signedIn:false};
              return {ok:true,value:accountView(agent)};
            }
            if(message.type==='alchemy:cli-login-cancel'){clearTimeout(loginTimers[agent]);if(state.login?.id===message.id)state.login={...state.login,status:'cancelled',finishedAt:new Date().toISOString()};return {ok:true,value:accountView(agent)};}
            if(message.type==='alchemy:cli-login-code')return {ok:true,value:accountView(agent)};
            const method=state.methods.find(item=>item.id===message.method);
            if(!method)return {error:'无效登录方式。'};
            if(method.kind==='apiKey'&&message.apiKey==='bad')return {error:'API Key 无效（预览），请检查后重试。'};
            if(loginScenario==='fail')return {error:(agent==='pi'?'Pi':'Codex')+' 登录未完成（退出码 1）。请在终端运行 codex login 查看原因。'};
            const finish=()=>{state.login={...state.login,status:'completed',finishedAt:new Date().toISOString()};state.account=agent==='pi'?{signedIn:true,providers:[...new Set([...(state.account.providers||[]),message.provider])]}:{signedIn:true,...(method.kind==='apiKey'?{label:'API Key'}:{email:'preview@example.com',label:'ChatGPT · Plus'})};};
            state.login={id:crypto.randomUUID(),method:method.id,...(message.provider?{provider:message.provider}:{}),status:'waiting',startedAt:new Date().toISOString(),
              ...(method.kind==='device'?{userCode:'PREV-1234',verificationUrl:'https://auth.example.invalid/device'}:method.kind==='browser'?{authUrl:'https://auth.example.invalid/authorize'}:{})};
            if(method.kind==='apiKey')finish();else loginTimers[agent]=setTimeout(finish,Number(previewOptions.get('loginDelay')||1500));
            return {ok:true,value:accountView(agent)};
          }
          if(message.type==='alchemy:query'&&message.path==='/cli/status?agent=pi'){const value=structuredClone(piCli);if(previewOptions.has('agentSettingsRegression'))await new Promise(resolve=>setTimeout(resolve,500));return {ok:true,value};}
          if(['alchemy:cli-check','alchemy:cli-update','alchemy:cli-install'].includes(message.type)&&message.agent==='pi'){
            await new Promise(resolve=>setTimeout(resolve,200));
            if(message.type==='alchemy:cli-install'){
              if(!piInstallFailed){piInstallFailed=true;return {error:'Pi 安装失败（预览），保留原配置。'};}
              Object.assign(piCli,{installed:true,version:'0.60.0',source:'managed',executable:'/example/bin/pi',canInstall:false,canUpdate:true,operation:{status:'completed',stage:'安装完成',finishedAt:new Date().toISOString()}});
            } else if(message.type==='alchemy:cli-check') Object.assign(piCli,{checkedAt:new Date().toISOString(),latestVersion:'0.61.0',updateAvailable:piCli.installed});
            else Object.assign(piCli,{version:'0.61.0',updateAvailable:false,operation:{status:'completed',stage:'升级完成',finishedAt:new Date().toISOString()}});
            return {ok:true,value:structuredClone(piCli)};
          }
          if(message.type==='alchemy:query'&&message.path==='/cli/status')return {ok:true,value:structuredClone(cli)};
          if(message.type==='alchemy:cli-check'){cli.detectedAt=new Date().toISOString();if(cli.installed)cli.checkedAt=cli.detectedAt;cli.operation=null;return {ok:true,value:structuredClone(cli)};}
          if(message.type==='alchemy:cli-update'){cli.operation={status:'running',stage:'正在升级（预览）'};setTimeout(()=>{cli.version=cli.latestVersion;cli.updateAvailable=false;cli.operation={status:'completed',stage:'升级完成（预览）',finishedAt:new Date().toISOString()};models.selected=null;},2500);return {ok:true,value:structuredClone(cli)};}
          if(message.type==='alchemy:start-command')return {ok:true,value:{command:"cd '/Users/example/QC-Reframe' && npm start"}};
          if(message.type==='alchemy:project-views')return {ok:true,value:JSON.parse(localStorage.getItem('preview-project-views')||'{}')};
          if(message.type==='alchemy:save-project-view'){const views=JSON.parse(localStorage.getItem('preview-project-views')||'{}');views[message.projectId]=message.view;localStorage.setItem('preview-project-views',JSON.stringify(views));return {ok:true};}
          if(message.type==='alchemy:state')return {ok:true,value:structuredClone({preferences:{paired:!!data.preferences.token,mode:data.preferences.mode,showHiddenProjects},selection:!showHiddenProjects&&projects.find(p=>p.id===data.selection?.projectId)?.hidden?undefined:data.selection})};
          if(message.type==='alchemy:image-settings')return {ok:true,value:structuredClone(imageSettings)};
          if(message.type==='alchemy:image-models') {
            if(workspaceImageModel)return {ok:true,value:{version:'fixture',models:[{id:'fixture/gpt-image-2',name:'GPT Image 2',inputImages:true},{id:'fixture/gemini-3-pro-image',name:'Gemini 3 Pro Image',inputImages:true}]}};
            const stale=message.baseUrl.endsWith(':3426');
            await new Promise(resolve=>setTimeout(resolve,stale?600:30));
            if(message.baseUrl.endsWith(':3427'))return {error:'Magpie 连接失败（预览）'};
            if(message.baseUrl.endsWith(':3428'))return {ok:true,value:{version:'fixture',models:[]}};
            const removed=message.baseUrl.endsWith(':3429')&&++magpieChangingDirectoryReads>2;
            return {ok:true,value:{version:'fixture',models:[{id:stale?'old/image':removed?'fixture/replacement':imageSettingsSync?'fixture/gpt-image-2':'fixture/image',name:stale?'旧目录':'Fixture Image',inputImages:false}]}};
          }
          if(message.type==='alchemy:plugin-instructions')return {ok:true,value:structuredClone(pluginInstructions)};
          if(message.type==='alchemy:plugin-instructions-save') {
            if(pluginSaveFailed){pluginSaveFailed=false;return {error:'插件指令保存失败（预览）'};}
            if(message.revision!==pluginInstructions.revision)return {error:'插件指令已在其他窗口更新，请重新载入后再保存。'};
            const text=message.text.replace(/\\r\\n?/g,'\\n').trim();
            Object.assign(pluginInstructions,{text,custom:text!==pluginInstructions.builtin,revision:String(++pluginRevision).padStart(64,'0')});
            return {ok:true,value:structuredClone(pluginInstructions)};
          }
          if(message.type==='alchemy:image-settings-save') {
            if(imageKeys)await new Promise(resolve=>setTimeout(resolve,300));
            if(!imageSaveFailed){imageSaveFailed=true;return {error:'生图设置保存失败（预览）'};}
            const value=message.settings;if(value.provider==='magpie'&&!magpieSaveFailed){magpieSaveFailed=true;return {error:'Magpie 保存失败（预览）'};}imageSettings.provider=value.provider;
            if(value.provider==='magpie')imageSettings.configs.magpie={...imageSettings.configs.magpie,...Object.fromEntries(['baseUrl','model'].filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]))};
            else if(value.provider!=='codex'&&value.keyId){const channel=imageSettings.configs[value.provider],key=channel.keys.find(item=>item.id===value.keyId);
              if(!key)return {error:'找不到这个 Key，可能已被删除。'};if(!key.models.some(model=>model.id===value.model))return {error:'模型 '+value.model+' 不在「'+key.label+'」的模型列表中。'};channel.selected={keyId:key.id,model:value.model};}
            return {ok:true,value:structuredClone(imageSettings)};
          }
          if(message.type==='alchemy:image-key') {
            const op=message.operation,channel=imageSettings.configs[op.provider],key=channel?.keys.find(item=>item.id===op.keyId);
            if(!channel||op.provider==='magpie')return {error:'无效渠道'};
            await new Promise(resolve=>setTimeout(resolve,300));
            if(op.action==='add'){if(op.apiKey==='refused-key')return {error:'API Key 无效或无权读取模型列表（HTTP 401），未保存。'};channel.keys.push({...previewKey(op.provider,op.label,op.apiKey),baseUrl:op.baseUrl});}
            else if(!key)return {error:'找不到这个 Key，可能已被删除。'};
            else if(op.action==='refresh'){const manual=key.models.filter(model=>model.source==='manual'),manualIds=new Set(manual.map(model=>model.id));key.models=[...keyCatalogs[op.provider].map(id=>({id,source:manualIds.has(id)?'manual':'catalog'})),...manual.filter(model=>!keyCatalogs[op.provider].includes(model.id))];key.checkedAt=new Date().toISOString();}
            else if(op.action==='rename')key.label=op.label;
            else if(op.action==='add-model'){if(key.models.some(model=>model.id===op.model))return {error:'该 Key 已有这个模型。'};key.models.push({id:op.model,source:'manual'});}
            else if(op.action==='remove-model')key.models=key.models.filter(model=>model.id!==op.model);
            else if(op.action==='remove'){channel.keys=channel.keys.filter(item=>item!==key);if(channel.selected?.keyId===key.id)channel.selected=null;}
            return {ok:true,value:structuredClone(imageSettings)};
          }
          if(message.type==='alchemy:query'&&message.path==='/agents')return {ok:true,value:structuredClone(agents)};
          if(message.type==='alchemy:query'&&message.path==='/agents?detect=1')return {ok:true,value:{...structuredClone(agents),agents:agents.agents.map(agent=>{const state=agent.id==='codex'?cli:piCli;return {...structuredClone(agent),cli:{installed:state.installed,version:state.version,source:state.source}};})}};
          if(message.type==='alchemy:agent-select'){
            await new Promise(resolve=>setTimeout(resolve,200));
            if(previewOptions.has('agentSettingsRegression')&&!agentSelectFailed){agentSelectFailed=true;return {error:'Agent 设置保存失败（预览）'};}
            agents.selected=message.agent;return {ok:true,value:structuredClone(agents)};
          }
          if((message.type==='alchemy:query'&&message.path==='/models?agent=pi')||(message.type==='alchemy:models-refresh'&&message.agent==='pi')){
            if(message.type==='alchemy:models-refresh'&&piVerificationCount===5&&!piContextChanged){piContextChanged=true;piModels.selected=null;piModels.verifiedAt=undefined;piModels.verification=undefined;piModels.models.forEach(model=>model.status='unverified');}
            return {ok:true,value:structuredClone(piModels)};
          }
          if((message.type==='alchemy:models-refresh'||(message.type==='alchemy:query'&&message.path==='/models'))&&cliScenario==='missing')return {error:'未找到 Codex CLI，请先安装后重新检测。'};
          if(message.type==='alchemy:models-refresh'||(message.type==='alchemy:query'&&message.path==='/models'))return {ok:true,value:structuredClone(models)};
          if(message.type==='alchemy:model-verify'&&message.agent==='pi'){
            if(previewOptions.has('agentSettingsRegression'))piVerificationCount++;
            if(piVerificationCount===4)return {error:'Pi 验证请求失败（预览），请重试。'};
            const failed=piVerificationCount===2;
            piModels.verification={model:message.model,reasoningEffort:message.reasoningEffort,status:'running'};
            setTimeout(()=>{
              piModels.verification={model:message.model,reasoningEffort:message.reasoningEffort,status:failed?'failed':'completed',...(failed?{error:'Pi 模型验证失败（预览），原配置保留。'}:{})};
              if(!failed){piModels.selected=message.model;piModels.reasoningEffort=message.reasoningEffort;piModels.verifiedAt=new Date().toISOString();piModels.models.forEach(model=>model.status=model.model===message.model?'verified':'unverified');}
            },500);
            return {ok:true,value:structuredClone(piModels)};
          }
          if(message.type==='alchemy:model-verify'){
            models.verification={model:message.model,reasoningEffort:message.reasoningEffort,status:'running'};
            setTimeout(()=>{
              if(message.model==='preview-unavailable'){models.verification={model:message.model,reasoningEffort:message.reasoningEffort,status:'failed',error:'该模型当前无法调用，请选择其他模型并验证。'};models.models[1].status='unavailable';}
              else {models.verifiedAt=new Date().toISOString();models.selected=message.model;models.reasoningEffort=message.reasoningEffort;models.models[0].status='verified';models.verification={model:message.model,reasoningEffort:message.reasoningEffort,status:'completed'};}
            },1800);
            return {ok:true,value:structuredClone(models)};
          }
          if(message.type==='alchemy:show-hidden-projects'){
            if(previewOptions.has('scopeDelay'))await new Promise(resolve=>setTimeout(resolve,Math.min(3000,Number(previewOptions.get('scopeDelay'))||0)));
            if(previewOptions.get('scope')==='failed-once'&&!scopeFailed){scopeFailed=true;return {error:'示例：查看范围更新失败，请重试'};}
            showHiddenProjects=message.show;return {ok:true,value:showHiddenProjects};
          }
          if(message.type==='alchemy:set-project-hidden'){
            if(previewOptions.get('visibility')==='failed'||previewOptions.get('visibility')==='failed-once'&&!visibilityFailed){visibilityFailed=true;return {error:'示例：隐藏状态保存失败，请重试'};}
            if(previewOptions.has('visibilityDelay'))await new Promise(resolve=>setTimeout(resolve,Math.min(3000,Number(previewOptions.get('visibilityDelay'))||0)));
            const updated=projects.filter(p=>message.ids.includes(p.id)&&!!p.hidden!==message.hidden);
            if(previewOptions.get('visibility')==='partial')updated.splice(1);
            updated.forEach(p=>{p.hidden=message.hidden;touch(p);});
            return {ok:true,value:{updatedIds:updated.map(p=>p.id),hidden:message.hidden,revision:'preview-'+projectsRevision}};
          }
          if(message.type==='alchemy:projects')return {ok:true,value:await projectPage(message)};
          if(message.type==='alchemy:project'){
            const project=projects.find(p=>p.id===message.id);
            if(!project)return {error:'项目不存在'};
            return {ok:true,value:message.revision===project.revision?{unchanged:true,revision:project.revision}:structuredClone({...summary(project),jobs:project.jobs})};
          }
          if(message.type==='alchemy:project-thumbnail') {
            const project=projects.find(p=>p.id===message.id),cover=!message.reference&&summary(project).cover;
            return {ok:true,value:{image:cover?(state==='alignment'?alignment[1].image:state==='gallery'?gallery.result:template):project.image||template,source:cover?{kind:'generation',jobId:cover.jobId,generationId:cover.generationId}:{kind:'reference'}}};
          }
          ${galleryMessages}
          if(message.type==='alchemy:generation-thumbnail')return {ok:true,value:{image:state==='alignment'?alignment[1].image:state==='gallery'?gallery.result:template,source:{kind:'generation',jobId:message.id,generationId:message.generationId}}};
          if(message.type==='alchemy:query')return {ok:true,value:structuredClone(message.path==='/health'?{...service,...generationHealth,...((imageSettingsSync||workspaceImageModel||runtimeSwitch||imageKeys)?channelHealth():{}),agent:agents.selected,ready:true,serviceReady:true,skillReady:true,cli,hiddenProjectIds:projects.filter(p=>p.hidden).map(p=>p.id),visibleActive:visibleProjects().flatMap(p=>p.jobs).reduce((n,j)=>n+Number(j.status==='running')+(j.generations||[]).filter(g=>g.status==='running').length,0),projectsRevision:'preview-'+projectsRevision,skill:'alchemy · 预览',agentLabel:agents.agents.find(agent=>agent.id===agents.selected)?.label,model:(agents.selected==='pi'?piModels:models).selected,reasoningEffort:(agents.selected==='pi'?piModels:models).selected&&(agents.selected==='pi'?piModels:models).reasoningEffort||null,modelBusy:models.verification?.status==='running',active:models.verification?.status==='running'?1:projects.some(p=>p.jobs.some(j=>j.status==='running'||j.generations?.some(g=>g.status==='running')))?1:0}:message.path==='/jobs'?visibleProjects().flatMap(p=>p.jobs):message.path==='/projects'?visibleProjects().map(summary):message.path.startsWith('/projects/')?structuredClone({...summary(projects.find(p=>p.id===message.path.split('/')[2])),jobs:projects.find(p=>p.id===message.path.split('/')[2]).jobs}):findJob(message.path.split('/')[2]))};
          if(message.type==='alchemy:delete-projects') {
            if(state==='delete-failed')return {error:'本机服务暂时不可用，请重试'};
            if(projects.some(p=>message.ids.includes(p.id)&&summary(p).busy))return {error:'所选项目仍在逆向或生图'};
            await new Promise(resolve=>setTimeout(resolve,500));
            for(let i=projects.length-1;i>=0;i--)if(message.ids.includes(projects[i].id))projects.splice(i,1);
            touch();
            if(message.ids.includes(data.selection?.projectId))data.selection=undefined;
            return {ok:true,value:{deletedIds:message.ids}};
          }
          if(message.type==='alchemy:project-reference'||message.type==='alchemy:open-project') {
            // openDelay stands in for the background round trip a real open takes.
            await new Promise(resolve=>setTimeout(resolve,Math.min(5000,Math.max(0,Number(previewOptions.get('openDelay'))||0))));
            const next=selection(projects.find(p=>p.id===message.id));
            if(message.type==='alchemy:open-project')data.selection=next;
            return {ok:true,value:next};
          }
          if(message.type==='alchemy:reference') {
            if(previewOptions.get('jobReference')==='failed')throw new Error('示例：本次参考图读取失败');
            const saved=findJob(message.id);
            return {ok:true,value:{...selection(projects.find(p=>p.id===saved.projectId)),image:saved.image||template,jobId:saved.id,referenceIndex:savedReferenceIndex(saved),reenact:saved.reenact?(saved.mode==='multi-reenact'?{...saved.reenact,subjects:saved.generations?.at(-1)?.subjects||saved.reenact.subjects}:{...saved.reenact,subjectImage:saved.reenact.subjectImage||subject}):undefined,generationSubjectImage:saved.generations?.at(-1)?.subjectImage}};
          }
          if(message.type==='alchemy:start') {
            const selectedAtStart=data.selection?.id;
            await new Promise(resolve=>setTimeout(resolve,Math.min(10000,Math.max(0,Number(previewOptions.get('startDelay'))||0))));
            if(previewOptions.get('start')==='failed')throw new Error('示例：逆向提交失败，请重试');
            const project=projects.find(p=>p.id===message.projectId);
            const next={id:crypto.randomUUID(),model:models.selected,...(message.generation?{autoGeneration:{...structuredClone(message.generation),...(magpieWorkflow||imageSettingsSync||workspaceImageModel?{provider:imageSettings.provider,generationModel:imageSettings.configs.magpie.model}:{}),status:'pending'}}:{}),projectId:project.id,mode:message.mode,status:'running',stage:'正在逆向…',createdAt:new Date().toISOString(),sourceUrl:project.sourceUrl,capture:'original',image:message.referenceJobId?findJob(message.referenceJobId).image:project.image||template,referenceIndex:message.referenceIndex,instruction:message.instruction,...(message.mode==='session'?{sessionContext:{sources:selectedSessionRows(message.sessionIds),capturedAt:new Date().toISOString(),hash:'preview-snapshot',messageCount:6,attachmentCount:0}}:{}),reenact:message.reenact?structuredClone(message.reenact):undefined};
            project.jobs.unshift(next);project.inputs={...project.inputs,[message.mode]:{referenceIndex:message.referenceIndex,instruction:message.instruction,...structuredClone(message.reenact),...(message.mode==='session'?{sessions:selectedSessionRows(message.sessionIds)}:{})}};project.inputVersions={...project.inputVersions,[message.mode]:next.id};project.inputRevision=(project.inputRevision||0)+1;touch(project);const submittedSelection={...selection(project),jobId:next.id,reenact:structuredClone(message.reenact)};
            if(data.selection?.id===selectedAtStart)data.selection=submittedSelection;
            setTimeout(async()=>{
              if(next.status!=='running')return;
              if(previewOptions.get('reverse')==='failed'){
                next.status='failed';next.error='示例：逆向失败';
                if(next.autoGeneration)Object.assign(next.autoGeneration,{status:'failed',error:next.error});
              } else {
                next.status='completed';next.stage='逆向完成';next.result={...${JSON.stringify(result)},title:message.mode+' 新提示词',promptZh:message.mode==='session'?'以海边小城的旅行成片为内容，清晨码头、沿海骑行与夕阳灯塔呼应，天空留白；迁移参考图的配色、光影与笔触。':'当前路径 '+message.mode+' 的独立提示词',promptEn:message.mode==='session'?'Illustrate a quiet coastal journey in the visual style of the reference image.':'Use the supplied subjects and reference template.'};
                if(next.autoGeneration)try {
                  await startGeneration(next,{...next.autoGeneration,subjectImage:next.reenact?.subjectImage,subjects:next.reenact?.subjects},true);
                } catch(error){Object.assign(next.autoGeneration,{status:'failed',error:error.message});}
              }
              touch(project);
            },Math.min(60000,Math.max(100,Number(previewOptions.get('reverseDelay'))||1500)));
            return {ok:true,value:{selection:{...submittedSelection,image:next.image},currentSelection:selection(project),job:structuredClone(next)}};
          }
          if(message.type==='alchemy:cancel'){
            await new Promise(resolve=>setTimeout(resolve,Math.min(10000,Math.max(0,Number(previewOptions.get('cancelDelay'))||0))));
            if(previewOptions.get('cancel')==='failed')throw new Error('示例：取消失败，请重试');
            const saved=findJob(message.id);if(saved.status==='running')saved.status='cancelled';if(saved.autoGeneration?.status==='pending')saved.autoGeneration.status='cancelled';touch(projects.find(p=>p.id===saved.projectId));return {ok:true,value:structuredClone(saved)};}
          if(message.type==='alchemy:generation-file-action')throw new Error('界面预览不会打开本机文件，请在扩展中使用。');
          if(message.type==='alchemy:generation-image') {
            if(previewOptions.get('fx')==='image-error')throw new Error('预览：图片读取失败');
            await new Promise(resolve=>setTimeout(resolve,Math.min(10000,Math.max(0,Number(previewOptions.get('generationImageDelay'))||0))));
            return {ok:true,value:{image:state==='alignment'?alignment[1].image:state==='gallery'?gallery.result:template,path:'/example/QC-Reframe/'+message.generationId+'-generated.png',...(state==='alignment'?{width:alignment[1].width,height:alignment[1].height}:state==='gallery'?{}:{width:320,height:400})}};
          }
          if(message.type==='alchemy:save-prompt') {
            const job=findJob(message.id);
            job.result={...job.result,promptZh:message.promptZh,promptEn:message.promptEn,negativePrompt:message.negativePrompt};touch(projects.find(p=>p.id===job.projectId));
            return {ok:true,value:job};
          }
          if(message.type==='alchemy:save-generation') {
            const saved=findJob(message.jobId),generation=saved.generations.find(item=>item.id===message.generationId);
            if(++magpieSaveAttempts===1)throw new Error('示例：保存失败，仍可重试保存');
            Object.assign(generation,{status:'completed',stage:'图片已保存',imageAsset:'preview-stored-asset'});delete generation.resultSavePending;delete generation.error;
            touch(projects.find(p=>p.id===saved.projectId));return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:generate') {
            const saved=findJob(message.id);
            await startGeneration(saved,message);
            return {ok:true,value:structuredClone(saved)};
          }
          // Mirrors the bridge's delete and restore (lib/generation-groups.ts): the whole group, never while it is generating.
          if(message.type==='alchemy:generation-delete'||message.type==='alchemy:generation-restore') {
            const saved=findJob(message.id), generation=saved?.generations?.find(item=>item.id===message.generationId);
            if(!generation)return {error:'生图记录不存在'};
            const members=saved.generations.filter(item=>item===generation||generation.group&&item.group?.id===generation.group.id);
            if(message.type==='alchemy:generation-delete'){
              if(members.some(item=>item.status==='running'))return {error:'生成中的图片不能删除，请等待完成或先取消'};
              if(deleteFailures-- > 0)return {error:'示例：删除失败，请重试'};
              const at=new Date().toISOString();for(const item of members)item.deletedAt||=at;
            } else for(const item of members)delete item.deletedAt;
            touch(projects.find(p=>p.id===saved.projectId));return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:generation-cancel') {
            const saved=findJob(message.id), generation=saved.generations.find(item=>item.id===message.generationId);
            // Mirrors the bridge: cancelling an image of a group cancels the rest of that group.
            for(const item of saved.generations)if(item.status==='running'&&(item===generation||generation.group&&item.group?.id===generation.group.id))Object.assign(item,{status:'cancelled',stage:'已取消'});
            touch(projects.find(p=>p.id===saved.projectId));return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:collect'){
            if(state==='invalidated')throw new Error('Extension context invalidated.');
            const outcome=document.querySelector('#collect-outcome')?.value||previewOptions.get('collect')||'success';
            await new Promise(resolve=>setTimeout(resolve,outcome==='slow'?4500:800));
            if(outcome==='failed')return {error:'示例：图片读取失败，请重试'};
            const existing=collected.get(message.target.src);
            if(existing)return {ok:true,value:{projectId:existing,created:false}};
            const id=String(projects.length+1).padStart(64,'0'),createdAt=new Date().toISOString();
            const project={id,title:'已收集的示例图片',createdAt,updatedAt:createdAt,sourceUrl:'https://example.com/collected',capture:'original',jobs:[],image:message.target.src};
            projects.unshift(project);touch(project);collected.set(message.target.src,id);
            return {ok:true,value:{projectId:id,created:true}};
          }
          if(message.type==='alchemy:select'){
            if(state==='invalidated')throw new Error('Extension context invalidated.');
            // Mirrors the background: the picked image opens in the workspace tab.
            open('/workspace.html?state='+state,'reframe-workspace');return {ok:true};
          }
          return {error:'界面预览不会执行逆向，请在扩展中使用。'};
        }}};
      `);
      return;
    }
    if (path === "/content-preview") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<html><head><meta charset="UTF-8"><script src="/preview.js"></script><style>body{margin:0;padding:28px;background:#fffaef;color:#141111;font:14px/1.6 system-ui}h1{font-size:22px}select{padding:8px;border:1px solid;border-radius:6px;background:#fffdf8;font:inherit}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:24px;max-width:1000px;margin-top:24px}.card img{display:block;width:100%;height:auto;border-radius:16px}.card p{margin:8px 0}button{font:inherit}</style></head><body><h1>收集参考图 · 交互预览</h1><button type="button" onclick="chrome.runtime.sendMessage({type:'alchemy:select'})">打开示例面板</button><p>示例数据，不保存真实图片、不调用 Codex。将鼠标移到图片，点击 Reframe logo，展开图片图标（立即逆向）、加号（加入 Reframe）与分栏窗口（打开工作台）；按钮始终位于图片内。</p><label>模拟结果 <select id="collect-outcome"><option value="success">正常保存</option><option value="slow">慢速保存</option><option value="failed">保存失败</option></select></label><div class="grid">${[image, ...["#27ccf3", "#fe7da8"].map(color => `data:image/svg+xml;base64,${Buffer.from(svg.replaceAll("#5b6f4c", color)).toString("base64")}`)].map((src, index) => `<div class="card"><img width="320" height="400" alt="示例参考图 ${index + 1}" src="${src}"><p>参考图 ${index + 1} · 再次点击可验证去重反馈</p></div>`).join("")}</div><script src="/content-scripts/content.js"></script></body></html>`);
      return;
    }
    const file = resolve(root, "." + (path === "/" ? "/workspace.html" : path));
    if (!file.startsWith(root + sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    let content = await readFile(file);
    const type =
      {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      }[extname(file)] || "application/octet-stream";
    if (extname(file) === ".html")
      content = Buffer.from(
        content
          .toString()
          .replace(
            "<head>",
            '<head><script src="/preview.js"></script><style>.workspace-page .workspace-app{height:calc(100dvh - 28px)}#preview-notice{box-sizing:border-box;height:28px;padding:8px 16px;background:#e6ebdc;color:#687959;text-align:center;font:10px/12px system-ui}</style>',
          )
          .replace(
            "<body>",
            '<body><div id="preview-notice">界面预览 · 示例数据 · 不执行逆向</div>',
          ),
      );
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('workspaceImageModelRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/workspace-image-model-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('imageSettingsSyncRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/image-settings-sync-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('magpieWorkflowsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/magpie-workflows-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('generationReadinessRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/generation-readiness-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('imageSettingsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/image-settings-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('pluginInstructionsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/plugin-instructions-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('agentSettingsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/agent-settings-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('connectionRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/automatic-connection-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('upgradeRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/service-upgrade-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('settingsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/settings-recovery-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('batchRecreateRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/batch-recreate-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('endToEndRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/end-to-end-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('spriteRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/sprite-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('spriteBackRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/sprite-back-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('spriteSheetRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/sprite-sheet-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('generationActionsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/generation-actions-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('generationGroupsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/generation-groups-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('pageReloadRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/page-reload-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('resultDeleteRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/result-delete-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('resultRevealRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/result-reveal-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('generationMotionRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/generation-motion-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('boardStackingRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/board-stacking-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('resultRestoreRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/result-restore-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('recreateEditRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/recreate-edit-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('autoStyleRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/auto-style-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('imageOrderRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/image-order-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('inputOperationRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/input-operation-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('boardsRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/boards-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('imageKeysRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/image-keys-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('runtimeSwitchRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/runtime-switch-regression.js"></script></body>'));
    if (path === '/workspace.html' && new URL(req.url, 'http://127.0.0.1').searchParams.has('creationContextRegression'))
      content = Buffer.from(content.toString().replace('</body>', '<script type="module" src="/creation-context-regression.js"></script></body>'));
    res.writeHead(200, { "Content-Type": type });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end("请先运行 npm run build");
  }
}).listen(port, "127.0.0.1", () =>
  console.log(
    `UI preview: http://127.0.0.1:${server.address().port}/?state=result (empty / running / failed / models-new)`,
  ),
);
