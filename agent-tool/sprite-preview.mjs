// Synthetic 互动精灵 (sprite) jobs for the built workspace preview. Fixed fixtures and timers only: the real plan comes from
// the Agent's sprite skill and the sheet from the bridge (lib/sprite-sheet.ts); this preview never calls a model.
//   spriteFailures=anchor,2     the first 定稿帧 and the first try of frame index 2 fail (any frame indices, comma-separated);
//                               back:anchor and back:2 name the same of the back facing
//   spriteSheetFailures=N       the first N sheet reads fail
//   spriteImageFailures=N       the first N sprite image reads fail
//   spritePlayback=move         the plan says how it plays (once, move or loop); absent, it is a plan made before playback modes
//   generationDelay=ms          how long each image takes (shared with the other paths)
// Frames are drawn in the page on a transparent canvas, so the strip, playground and export show real pixels.
// A sprite whose settings ask for a back facing (docs/plans/sprite-facing.md §3) follows the service's rules for it: the
// 背面定稿帧 waits for the confirmed front one, back frames for the confirmed 背面定稿帧, and the sheet for both facings.
// Its back figure has no face and carries a red pack (#c0392b) the front figure never shows.

export const spriteSetup = `
  const spriteFailing=new Set((previewOptions.get('spriteFailures')||'').split(',').map(item=>item.trim()).filter(Boolean).map(item=>item.startsWith('back:')?'back:'+item.slice(5).trim():item==='anchor'?'anchor':Number(item)));
  const spriteFailKey=(frame,facing)=>facing==='back'?'back:'+frame:frame;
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
    ...(settings.back===true?{backAnchorPrompt:{zh:'同一角色转身朝画面右上的全身背面站姿，透明背景',en:'the same character turned to face up-right, full body seen from behind, transparent background'}}:{}),
    ...(spritePlayback?{playback:spritePlayback}:{}),
    frames:Array.from({length:settings.frameCount},(_,index)=>({name:spritePoses[index]||'第'+(index+1)+'帧',poseZh:(settings.action||'动作')+'：'+(spritePoses[index]||'过渡'),poseEn:'pose '+(index+1),durationMs:index===0||index===settings.frameCount-1?160:100,contact:index>0&&index<settings.frameCount-1&&index%3===0?'air':'ground',
      ...(settings.back===true?{back:{poseZh:(settings.action||'动作')+'（背面）：'+(spritePoses[index]||'过渡'),poseEn:'pose '+(index+1)+' from behind'}}:{})})),
    negativePrompt:'背景，阴影，文字',
    uncertainties:[]
  });
  // One synthetic figure per frame: the body leans and the arm turns with the frame, so playback visibly moves.
  // The back figure shows no face and wears a solid red pack, so a canvas tells which facing it drew.
  const spriteDraw=(frame,total,facing)=>{
    const canvas=document.createElement('canvas');canvas.width=spriteCell.w;canvas.height=spriteCell.h;
    const ctx=canvas.getContext('2d'),t=frame==='anchor'?0:frame/Math.max(1,total-1),lift=frame==='anchor'?0:Math.round(Math.sin(t*Math.PI)*10);
    ctx.translate(32,94-lift);
    ctx.fillStyle='#2d3047';ctx.fillRect(-10,-22,7,22);ctx.fillRect(3,-22,7,22);
    ctx.fillStyle='#f2c14e';ctx.beginPath();ctx.roundRect(-14,-58,28,38,8);ctx.fill();
    ctx.save();ctx.translate(12,-50);ctx.rotate(-1.2+t*2.4);ctx.fillRect(-3,0,6,24);ctx.restore();
    if(facing==='back'){ctx.fillStyle='#c0392b';ctx.fillRect(-8,-54,16,22);}
    ctx.fillStyle='#ffe3c4';ctx.beginPath();ctx.arc(0,-72,14,0,Math.PI*2);ctx.fill();
    if(facing!=='back'){ctx.fillStyle='#2d3047';ctx.fillRect(4,-75,3,3);}
    return canvas.toDataURL('image/png');
  };
  const spriteJob=id=>{const saved=findJob(id);return saved?.mode==='sprite'?saved:undefined;};
  // A record belongs to the back only when it says so; the front is the absent facing, as on every record before back facings.
  const spriteRuns=(saved,frame,facing)=>(saved.generations||[]).filter(item=>item.spriteFrame===frame&&(item.spriteFacing==='back')===(facing==='back'));
  const spriteDone=(saved,frame,facing)=>spriteRuns(saved,frame,facing).findLast(item=>item.status==='completed');
  // Mirrors the bridge: each image names its frame (and the back its facing), finishes on its own, and a planned failure fails only its first try.
  const spriteGenerate=(saved,frames,language,facing)=>{
    const project=projects.find(p=>p.id===saved.projectId),plan=saved.result.sprite,total=plan.frames.length,back=facing==='back',side=back?'背面':'';
    saved.generations||=[];
    for(const [index,frame] of frames.entries()){
      const prompt=frame==='anchor'?(back?plan.backAnchorPrompt:plan.anchorPrompt).zh:(back?plan.frames[frame].back:plan.frames[frame]).poseZh;
      const generation={id:crypto.randomUUID(),spriteFrame:frame,...(back?{spriteFacing:'back'}:{}),status:'running',stage:frame==='anchor'?'正在生成'+side+'定稿帧…':'正在生成'+side+'第 '+(frame+1)+' 帧…',language:language||'zh',extension:'png',createdAt:new Date().toISOString(),prompt,negativePrompt:plan.negativePrompt,model:saved.model||models.selected};
      saved.generations.push(generation);
      setTimeout(()=>{
        if(generation.status!=='running')return;
        if(spriteFailing.delete(spriteFailKey(frame,facing))){Object.assign(generation,{status:'failed',stage:'预览：生图失败',error:frame==='anchor'?'预览：'+side+'定稿帧生成失败':'预览：'+side+'第 '+(frame+1)+' 帧生成失败'});}
        else{spriteImages.set(generation.id,spriteDraw(frame,total,facing));Object.assign(generation,{status:'completed',stage:'图片已生成'});}
        touch(project);
      },Math.min(60000,Math.max(300,Number(previewOptions.get('generationDelay'))||2500))+index*200);
    }
    touch(project);
  };
  // Mirrors GET /jobs/:id/sprite/sheet: one row of cells, pivot at the feet, after the confirmed 定稿帧 and every frame.
  // With a back facing the sheet needs both: the back's frames fill the row after the front's, keyed back/<name>, as "action-back".
  const spriteSheet=async saved=>{
    const plan=saved.result.sprite,hasBack=saved.sprite?.back===true,done=plan.frames.map((_,index)=>spriteDone(saved,index,'front'));
    if(!saved.spriteAnchor||done.some(item=>!item))return {error:'请先确认定稿帧并生成全部帧'};
    const backDone=hasBack?plan.frames.map((_,index)=>spriteDone(saved,index,'back')):[];
    if(hasBack&&(!saved.spriteBackAnchor||backDone.some(item=>!item)))return {error:'请先确认背面定稿帧并生成全部背面帧'};
    const canvas=document.createElement('canvas');canvas.width=spriteCell.w*plan.frames.length;canvas.height=spriteCell.h*(hasBack?2:1);
    const ctx=canvas.getContext('2d');
    for(const [row,items] of [done,backDone].entries())for(const [index,item] of items.entries()){const image=new Image();image.src=spriteImages.get(item.id);await image.decode();ctx.drawImage(image,index*spriteCell.w,row*spriteCell.h);}
    const names=plan.frames.map((frame,index)=>String(index).padStart(2,'0')+'-'+frame.name),backNames=names.map(name=>'back/'+name);
    const cells=(keys,row)=>plan.frames.map((frame,index)=>[keys[index],{frame:{x:index*spriteCell.w,y:row*spriteCell.h,...spriteCell},rotated:false,trimmed:false,spriteSourceSize:{x:0,y:0,...spriteCell},sourceSize:{...spriteCell},pivot:{x:.5,y:94/96},duration:frame.durationMs,contact:frame.contact}]);
    const frames=Object.fromEntries([...cells(names,0),...(hasBack?cells(backNames,1):[])]);
    return {ok:true,value:{sheet:canvas.toDataURL('image/png'),atlas:{frames,animations:{action:names,...(hasBack?{'action-back':backNames}:{})},meta:{app:'QC-Reframe',version:'1',image:'sheet.png',format:'RGBA8888',size:{w:canvas.width,h:canvas.height},scale:'1'}},
      sources:{anchor:saved.spriteAnchor,frames:done.map(item=>item.id),...(hasBack?{back:{anchor:saved.spriteBackAnchor,frames:backDone.map(item=>item.id)}}:{})}}};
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
              if(next.autoGeneration){spriteGenerate(next,['anchor'],next.autoGeneration.language,'front');Object.assign(next.autoGeneration,{status:'started',generationId:next.generations.at(-1).id});}
              touch(project);
            },Math.min(60000,Math.max(100,Number(previewOptions.get('reverseDelay'))||1500)));
            return {ok:true,value:{selection:{...submittedSelection,image:next.image},currentSelection:selection(project),job:structuredClone(next)}};
          }
          if(message.type==='alchemy:generate'&&spriteJob(message.id)) {
            const saved=spriteJob(message.id),plan=saved.result?.sprite;
            if(!plan)return {error:'精灵规划尚未完成'};
            const frame=message.spriteFrame;
            if(frame===undefined)return {error:'精灵任务只能按帧生成'};
            // One request is of one facing; the front is the absent field. The refusals are the service's (docs/plans/sprite-facing.md §3.4).
            if(message.spriteFacing!==undefined&&message.spriteFacing!=='back')return {error:'精灵朝向无效'};
            const facing=message.spriteFacing==='back'?'back':'front',back=facing==='back';
            if(back&&saved.sprite?.back!==true)return {error:'这个精灵没有背面朝向'};
            if(back&&frame==='anchor'&&!saved.spriteAnchor)return {error:'请先确认定稿帧'};
            const confirmed=back?saved.spriteBackAnchor:saved.spriteAnchor;
            if(frame!=='anchor'&&!confirmed)return {error:back?'请先确认背面定稿帧':'请先确认定稿帧'};
            if(frame==='anchor'&&confirmed)return {error:(back?'背面':'')+'定稿帧已确认，不能再生成'};
            const frames=frame==='all'?plan.frames.map((_,index)=>index):[frame];
            if(frames.some(item=>item!=='anchor'&&!(Number.isInteger(item)&&item>=0&&item<plan.frames.length)))return {error:'精灵帧无效'};
            if(frames.some(item=>spriteRuns(saved,item,facing).some(run=>run.status==='running')))return {error:'该帧正在生成'};
            spriteGenerate(saved,frames,message.language,facing);
            return {ok:true,value:structuredClone(saved)};
          }
          if(message.type==='alchemy:sprite-anchor') {
            const saved=spriteJob(message.id),generation=saved?.generations?.find(item=>item.id===message.generationId);
            if(!saved)return {error:'任务不存在'};
            // The message is the same for both facings; the record says which 定稿帧 it confirms.
            const back=generation?.spriteFacing==='back',field=back?'spriteBackAnchor':'spriteAnchor';
            if(saved[field])return {error:(back?'背面':'')+'定稿帧已确认'};
            if(generation?.spriteFrame!=='anchor'||generation.status!=='completed')return {error:'只能确认已完成的定稿帧'};
            saved[field]=generation.id;touch(projects.find(p=>p.id===saved.projectId));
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
