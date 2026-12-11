// Synthetic 互动精灵 (sprite) jobs for the built workspace preview. Fixed fixtures and timers only: the real plan comes from
// the Agent's sprite skill and the sheet from the bridge (lib/sprite-sheet.ts); this preview never calls a model.
//   spriteFailures=anchor,2     the first 定稿帧 and the first try of frame index 2 fail (any frame indices, comma-separated)
//   spriteSheetFailures=N       the first N sheet reads fail
//   spriteImageFailures=N       the first N sprite image reads fail
//   spritePlayback=move         the plan says how it plays (once, move or loop); absent, it is a plan made before playback modes
//   generationDelay=ms          how long each image takes (shared with the other paths)
// Frames are drawn in the page on a transparent canvas, so the strip, playground and export show real pixels.

export const spriteSetup = `
  const spriteFailing=new Set((previewOptions.get('spriteFailures')||'').split(',').map(item=>item.trim()).filter(Boolean).map(item=>item==='anchor'?'anchor':Number(item)));
  let spriteSheetFailures=Math.max(0,Number(previewOptions.get('spriteSheetFailures'))||0);
  let spriteImageFailures=Math.max(0,Number(previewOptions.get('spriteImageFailures'))||0);
  const spritePlayback=previewOptions.get('spritePlayback');
  const spriteImages=new Map();
  const spriteCell={w:64,h:96};
  const spritePoses=['预备','起势','发力','高点','回落','收势','余韵','站定'];
  const spritePlan=settings=>({
    title:(settings.action||'动作')+' · 精灵',
    character:{anchorsZh:['圆头短身','黄色雨衣'],anchorsEn:['round head, short body','yellow raincoat'],palette:['#f2c14e','#2d3047','#ffffff'],proportion:'2.5 头身'},
    style:{zh:settings.style||'干净的卡通描边',en:settings.style?'as described: '+settings.style:'clean cartoon line art'},
    anchorPrompt:{zh:'全身正面站姿，透明背景',en:'full body, neutral standing pose, transparent background'},
    ...(spritePlayback?{playback:spritePlayback}:{}),
    frames:Array.from({length:settings.frameCount},(_,index)=>({name:spritePoses[index]||'第'+(index+1)+'帧',poseZh:(settings.action||'动作')+'：'+(spritePoses[index]||'过渡'),poseEn:'pose '+(index+1),durationMs:index===0||index===settings.frameCount-1?160:100,contact:index>0&&index<settings.frameCount-1&&index%3===0?'air':'ground'})),
    negativePrompt:'背景，阴影，文字',
    uncertainties:[]
  });
  // One synthetic figure per frame: the body leans and the arm turns with the frame, so playback visibly moves.
  const spriteDraw=(frame,total)=>{
    const canvas=document.createElement('canvas');canvas.width=spriteCell.w;canvas.height=spriteCell.h;
    const ctx=canvas.getContext('2d'),t=frame==='anchor'?0:frame/Math.max(1,total-1),lift=frame==='anchor'?0:Math.round(Math.sin(t*Math.PI)*10);
    ctx.translate(32,94-lift);
    ctx.fillStyle='#2d3047';ctx.fillRect(-10,-22,7,22);ctx.fillRect(3,-22,7,22);
    ctx.fillStyle='#f2c14e';ctx.beginPath();ctx.roundRect(-14,-58,28,38,8);ctx.fill();
    ctx.save();ctx.translate(12,-50);ctx.rotate(-1.2+t*2.4);ctx.fillRect(-3,0,6,24);ctx.restore();
    ctx.fillStyle='#ffe3c4';ctx.beginPath();ctx.arc(0,-72,14,0,Math.PI*2);ctx.fill();
    ctx.fillStyle='#2d3047';ctx.fillRect(4,-75,3,3);
    return canvas.toDataURL('image/png');
  };
  const spriteJob=id=>{const saved=findJob(id);return saved?.mode==='sprite'?saved:undefined;};
  const spriteRuns=(saved,frame)=>(saved.generations||[]).filter(item=>item.spriteFrame===frame);
  const spriteDone=(saved,frame)=>spriteRuns(saved,frame).findLast(item=>item.status==='completed');
  // Mirrors the bridge: each image names its frame, finishes on its own, and a planned failure fails only its first try.
  const spriteGenerate=(saved,frames,language)=>{
    const project=projects.find(p=>p.id===saved.projectId),total=saved.result.sprite.frames.length;
    saved.generations||=[];
    for(const [index,frame] of frames.entries()){
      const generation={id:crypto.randomUUID(),spriteFrame:frame,status:'running',stage:frame==='anchor'?'正在生成定稿帧…':'正在生成第 '+(frame+1)+' 帧…',language:language||'zh',extension:'png',createdAt:new Date().toISOString(),prompt:frame==='anchor'?saved.result.sprite.anchorPrompt.zh:saved.result.sprite.frames[frame].poseZh,negativePrompt:saved.result.sprite.negativePrompt,model:saved.model||models.selected};
      saved.generations.push(generation);
      setTimeout(()=>{
        if(generation.status!=='running')return;
        if(spriteFailing.delete(frame)){Object.assign(generation,{status:'failed',stage:'预览：生图失败',error:frame==='anchor'?'预览：定稿帧生成失败':'预览：第 '+(frame+1)+' 帧生成失败'});}
        else{spriteImages.set(generation.id,spriteDraw(frame,total));Object.assign(generation,{status:'completed',stage:'图片已生成'});}
        touch(project);
      },Math.min(60000,Math.max(300,Number(previewOptions.get('generationDelay'))||2500))+index*200);
    }
    touch(project);
  };
  // Mirrors GET /jobs/:id/sprite/sheet: one row of cells, pivot at the feet, after the confirmed 定稿帧 and every frame.
  const spriteSheet=async saved=>{
    const plan=saved.result.sprite,done=plan.frames.map((_,index)=>spriteDone(saved,index));
    if(!saved.spriteAnchor||done.some(item=>!item))return {error:'请先确认定稿帧并生成全部帧'};
    const canvas=document.createElement('canvas');canvas.width=spriteCell.w*plan.frames.length;canvas.height=spriteCell.h;
    const ctx=canvas.getContext('2d');
    for(const [index,item] of done.entries()){const image=new Image();image.src=spriteImages.get(item.id);await image.decode();ctx.drawImage(image,index*spriteCell.w,0);}
    const names=plan.frames.map((frame,index)=>String(index).padStart(2,'0')+'-'+frame.name);
    const frames=Object.fromEntries(plan.frames.map((frame,index)=>[names[index],{frame:{x:index*spriteCell.w,y:0,...spriteCell},rotated:false,trimmed:false,spriteSourceSize:{x:0,y:0,...spriteCell},sourceSize:{...spriteCell},pivot:{x:.5,y:94/96},duration:frame.durationMs,contact:frame.contact}]));
    return {ok:true,value:{sheet:canvas.toDataURL('image/png'),atlas:{frames,animations:{action:names},meta:{app:'QC-Reframe',version:'1',image:'sheet.png',format:'RGBA8888',size:{w:canvas.width,h:canvas.height},scale:'1'}},sources:{anchor:saved.spriteAnchor,frames:done.map(item=>item.id)}}};
  };
`;

export const spriteMessages = `
          if(message.type==='alchemy:start'&&message.mode==='sprite') {
            let admitted;
            try{admitted=creationModes.admitInput('sprite',message,{stage:'reverse'});}catch(error){return {error:error.message};}
            const project=projects.find(p=>p.id===message.projectId);
            const next={id:crypto.randomUUID(),model:models.selected,...(message.generation?{autoGeneration:{...structuredClone(message.generation),status:'pending'}}:{}),projectId:project.id,mode:'sprite',status:'running',stage:'正在规划精灵…',createdAt:new Date().toISOString(),sourceUrl:project.sourceUrl,capture:'original',image:project.image||template,referenceIndex:message.referenceIndex,instruction:'',sprite:structuredClone(admitted.sprite)};
            project.jobs.unshift(next);project.inputs={...project.inputs,sprite:{referenceIndex:message.referenceIndex,instruction:'',sprite:structuredClone(admitted.sprite)}};project.inputVersions={...project.inputVersions,sprite:next.id};project.inputRevision=(project.inputRevision||0)+1;touch(project);
            const submittedSelection={...selection(project),jobId:next.id};data.selection=submittedSelection;
            setTimeout(()=>{
              if(next.status!=='running')return;
              const plan=spritePlan(next.sprite);
              Object.assign(next,{status:'completed',stage:'规划完成',result:{title:plan.title,promptZh:plan.anchorPrompt.zh,promptEn:plan.anchorPrompt.en,negativePrompt:plan.negativePrompt,sprite:plan}});
              // A chained start asks for the 定稿帧 only; the frames wait for the user's confirmation.
              if(next.autoGeneration){spriteGenerate(next,['anchor'],next.autoGeneration.language);Object.assign(next.autoGeneration,{status:'started',generationId:next.generations.at(-1).id});}
              touch(project);
            },Math.min(60000,Math.max(100,Number(previewOptions.get('reverseDelay'))||1500)));
            return {ok:true,value:{selection:{...submittedSelection,image:next.image},currentSelection:selection(project),job:structuredClone(next)}};
          }
          if(message.type==='alchemy:generate'&&spriteJob(message.id)) {
            const saved=spriteJob(message.id),plan=saved.result?.sprite;
            if(!plan)return {error:'精灵规划尚未完成'};
            const frame=message.spriteFrame;
            if(frame===undefined)return {error:'精灵任务只能按帧生成'};
            if(frame!=='anchor'&&!saved.spriteAnchor)return {error:'请先确认定稿帧'};
            if(frame==='anchor'&&saved.spriteAnchor)return {error:'定稿帧已确认，不能再生成'};
            const frames=frame==='all'?plan.frames.map((_,index)=>index):[frame];
            if(frames.some(item=>item!=='anchor'&&!(Number.isInteger(item)&&item>=0&&item<plan.frames.length)))return {error:'精灵帧无效'};
            if(frames.some(item=>spriteRuns(saved,item).some(run=>run.status==='running')))return {error:'该帧正在生成'};
            spriteGenerate(saved,frames,message.language);
            return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:sprite-anchor') {
            const saved=spriteJob(message.id),generation=saved?.generations?.find(item=>item.id===message.generationId);
            if(!saved)return {error:'任务不存在'};
            if(saved.spriteAnchor)return {error:'定稿帧已确认'};
            if(generation?.spriteFrame!=='anchor'||generation.status!=='completed')return {error:'只能确认已完成的定稿帧'};
            saved.spriteAnchor=generation.id;touch(projects.find(p=>p.id===saved.projectId));
            return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:sprite-sheet') {
            const saved=spriteJob(message.id);
            if(!saved)return {error:'任务不存在'};
            await new Promise(resolve=>setTimeout(resolve,200));
            if(spriteSheetFailures>0){spriteSheetFailures--;return {error:'预览：精灵表读取失败'};}
            return await spriteSheet(saved);
          }
          if(message.type==='alchemy:generation-image'&&spriteImages.has(message.generationId)) {
            if(spriteImageFailures>0){spriteImageFailures--;return {error:'预览：图片读取失败'};}
            return {ok:true,value:{image:spriteImages.get(message.generationId),path:'/example/QC-Reframe/'+message.generationId+'-sprite.png',width:spriteCell.w,height:spriteCell.h}};
          }
`;
