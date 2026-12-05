// Synthetic mood boards for the built workspace preview. Fixed fixtures and timers only: the real run scheduling,
// generation queue and persistence belong to bridge tests (browser-extension/tests/boards.test.mjs).
//   boards=1    two boards over the preview's projects (state=works gives them artwork)
//   boards=run  also a run in progress on the first board: done, reversing, queued for generation, generating, failed, queued
//   boards=many the first board runs one reference over five subjects (「一张参考 · 多个主体」), with such a run in progress
//   boardRunDelay=ms  how long each phase of a new run takes (default 1200)
//   boardConflict=1   the first edit is refused as changed in another window
//   boardSubjectRace=1  opening a second project in the subject picker has another window add the first opened project's
//                       first image to the subject list
// An uploaded subject over the service's subject limit is refused with the service's message.
import { LIMITS } from "../browser-extension/lib/creation-modes.ts";

export const boardSetup = `
  const boards=[], boardRuns=[], boardRequests=new Map(), boardSubjectImages=new Map();
  const boardOption=previewOptions.get('boards');
  let boardSeq=0, boardConflict=previewOptions.get('boardConflict')==='1', boardSubjectRace=previewOptions.get('boardSubjectRace')==='1', boardSubjectsOpened=[];
  const boardUuid=(kind,n)=>kind+'0a2d000-0000-4000-8000-'+String(n).padStart(12,'0');
  const boardDefaults=()=>({direction:'references',mode:'reenact',paths:{reenact:{},style:{},recreate:{}},count:1,size:{mode:'reference'},language:'zh'});
  const boardRunActive=run=>run.items.some(item=>item.status==='queued'||item.status==='running');
  const boardView=board=>({...structuredClone(board),running:boardRuns.some(run=>run.boardId===board.id&&boardRunActive(run)),cover:board.projectIds.slice(0,4).map(projectId=>({projectId,imageAsset:projects.find(p=>p.id===projectId)?.imageAsset}))});
  const boardDetail=board=>({...boardView(board),members:board.projectIds.map(id=>{const p=projects.find(item=>item.id===id);return p?{projectId:id,title:p.title,imageAsset:p.imageAsset}:{projectId:id,title:'项目不存在',missing:true};}),
    runs:structuredClone(boardRuns.filter(run=>run.boardId===board.id).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map((run,index)=>({...run,boardName:board.name,ordinal:index+1})).reverse())});
  const boardSample=projectId=>Math.max(0,projects.findIndex(p=>p.id===projectId))%10;
  // Subjects are image assets: a fake content address per image, and the image the preview shows for it.
  const boardThumb=projectId=>state==='works'?'/gallery-fixture/thumb/'+boardSample(projectId):projects.find(p=>p.id===projectId)?.image||template;
  const boardAsset=text=>{let h=0;for(const c of String(text))h=(h*31+c.charCodeAt(0))>>>0;return (h.toString(16).padStart(8,'0')).repeat(8)+'.png';};
  const boardSubjectAsset=(image,key=image)=>{const asset=boardAsset(key);boardSubjectImages.set(asset,image);return asset;};
  const boardLendable=project=>{const thumb=boardThumb(project.id);const list=[{asset:boardSubjectAsset(thumb,'ref:'+project.id),label:'参考图',image:thumb}];
    if(boardSample(project.id)%2===0){const image='/gallery-fixture/thumb/'+((boardSample(project.id)+5)%10);list.push({asset:boardSubjectAsset(image,'subject:'+project.id),label:'主体重演的主体',image});}
    return list;};
  const boardItemKey=item=>item.subject?item.subject.asset.slice(0,6):item.projectId.slice(-4);
  // A run item's images live as a real job in its project, so the gallery and 在工作台打开 find them.
  const boardJob=(run,item,images)=>{
    const project=projects.find(p=>p.id===item.projectId),id='board-job-'+run.id.slice(-4)+'-'+boardItemKey(item);
    let saved=project?.jobs.find(j=>j.id===id);
    if(project&&!saved){saved={...structuredClone(job),id,projectId:project.id,mode:run.mode,createdAt:run.createdAt,status:'completed',stage:'提示词已生成',result:{...job.result,title:project.title},generations:[]};project.jobs.unshift(saved);touch(project);}
    if(saved)for(const image of images)if(image.status==='completed'&&!saved.generations.some(g=>g.id===image.id)){saved.generations.push({id:image.id,status:'completed',createdAt:new Date().toISOString(),language:'zh',extension:'png',stage:'图片已生成',sample:(boardSample(item.projectId)+saved.generations.length)%10});touch(project);}
    return id;
  };
  const boardImages=(run,item,status)=>Array.from({length:run.count},(_,index)=>({id:'board-generation-'+run.id.slice(-4)+'-'+boardItemKey(item)+'-'+index,status,stage:status==='running'?'排队中':status==='completed'?'图片已生成':'已取消'}));
  const boardSet=(run,item,phase,error)=>{
    if(phase==='reversing')Object.assign(item,{status:'running',stage:'正在逆向…',reversed:false,images:[]});
    if(phase==='queued-images')Object.assign(item,{status:'running',stage:'排队中',reversed:true,images:boardImages(run,item,'running')});
    if(phase==='generating')Object.assign(item,{status:'running',stage:'正在生成…',reversed:true,images:boardImages(run,item,'running').map((image,index)=>index?image:{...image,stage:'正在生成…'})});
    if(phase==='completed'){Object.assign(item,{status:'completed',stage:run.count+'/'+run.count+' 张已完成',reversed:true,images:run.generates?boardImages(run,item,'completed'):[]});item.jobId=boardJob(run,item,item.images);if(item.images[0])item.generationId=item.images[0].id;}
    if(phase==='failed'){Object.assign(item,{status:'failed',stage:'失败',reversed:false,images:[],error:error||'示例：逆向失败，请检查模型或登录状态'});}
  };
  // Items are project ids, or { projectId, subject, title } for one reference over many subjects.
  const boardRun=(board,items,patch={})=>{
    const many=board.settings.direction==='subjects';
    const subject=many||board.settings.mode==='recreate'?undefined:board.subjects[board.settings.mode];
    const run={id:boardUuid('c',++boardSeq),createdAt:new Date().toISOString(),language:board.settings.language,provider:'codex',agent:'codex',model:'gpt-5.5',boardId:board.id,mode:board.settings.mode,count:board.settings.count,
      generates:many||!(board.settings.mode==='style'&&!subject),hasSubject:many||!!subject,...(many?{direction:'subjects'}:{}),...(board.settings.mode==='reenact'&&board.settings.paths.reenact.variant?{variant:'figure'}:{}),...(board.settings.size.mode==='reference'?{sizeMode:'reference'}:{}),...patch,
      items:items.map(entry=>typeof entry==='string'?{projectId:entry,title:projects.find(p=>p.id===entry)?.title||'已删除项目',status:'queued',stage:'等待逆向',images:[]}:{...entry,status:'queued',stage:'等待逆向',images:[]})};
    boardRuns.push(run);return run;
  };
  const boardSubjectItems=board=>board.subjectList.map((asset,index)=>({projectId:board.settings.reference,subject:{asset},title:'主体 '+(index+1)}));
  // A new run walks its references four at a time through reversing, waiting for generation and generating.
  const boardAdvance=run=>{
    const delay=Math.min(60000,Math.max(200,Number(previewOptions.get('boardRunDelay'))||1200));
    const step=()=>{
      if(!boardRunActive(run))return;
      for(const item of run.items){
        if(item.status!=='running')continue;
        if(!item.reversed)boardSet(run,item,run.generates?'queued-images':'completed');
        else if(item.images.every(image=>image.stage==='排队中'))boardSet(run,item,'generating');
        else boardSet(run,item,'completed');
      }
      const running=run.items.filter(item=>item.status==='running'&&!item.reversed).length;
      for(const item of run.items.filter(item=>item.status==='queued').slice(0,Math.max(0,4-running)))boardSet(run,item,'reversing');
      setTimeout(step,delay);
    };
    setTimeout(step,delay);
  };
  if(boardOption){
    const ids=projects.map(p=>p.id), now=Date.now();
    boards.push({id:boardUuid('b',1),name:'夏日海报',createdAt:new Date(now-86400000).toISOString(),updatedAt:new Date(now-3600000).toISOString(),revision:3,projectIds:ids.slice(0,6),settings:{...boardDefaults(),count:2},subjects:{reenact:'preview-subject'},subjectList:[]});
    boards.push({id:boardUuid('b',2),name:'人物习作 · 一个特别长的灵感板名称用于检查卡片省略',createdAt:new Date(now-172800000).toISOString(),updatedAt:new Date(now-7200000).toISOString(),revision:1,projectIds:ids.slice(6,9),settings:{...boardDefaults(),mode:'style'},subjects:{},subjectList:[]});
    if(boardOption==='run'){
      const run=boardRun(boards[0],ids.slice(0,6),{createdAt:new Date(now-600000).toISOString()});
      ['completed','reversing','queued-images','generating','failed'].forEach((phase,index)=>boardSet(run,run.items[index],phase));
    }
    if(boardOption==='many'){
      const board=boards[0];
      board.settings={...board.settings,direction:'subjects',reference:ids[0]};
      board.subjectList=[3,5,7,8,9].map(n=>boardSubjectAsset('/gallery-fixture/thumb/'+n,'seed:'+n));
      const run=boardRun(board,boardSubjectItems(board),{createdAt:new Date(now-600000).toISOString()});
      ['completed','reversing','queued-images','generating','failed'].forEach((phase,index)=>boardSet(run,run.items[index],phase));
    }
  }
`;

export const boardMessages = `
  if(message.type==='alchemy:boards')return {ok:true,value:boards.map(boardView).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))};
  if(message.type?.startsWith('alchemy:board')){
    const board=boards.find(item=>item.id===message.id);
    if(message.type==='alchemy:board-create'){
      const created={id:boardUuid('b',100+(++boardSeq)),name:String(message.name).trim(),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),revision:1,projectIds:[...(message.projectIds||[])],settings:boardDefaults(),subjects:{},subjectList:[]};
      boards.push(created);return {ok:true,value:boardDetail(created)};
    }
    if(!board)return {error:'灵感板不存在'};
    const save=()=>{board.revision++;board.updatedAt=new Date().toISOString();return {ok:true,value:boardDetail(board)};};
    if(message.type==='alchemy:board')return {ok:true,value:boardDetail(board)};
    if(message.type==='alchemy:board-subject'){
      const asset=board.subjects[message.mode];
      if(!asset)return {error:'这个路径还没有主体图'};
      const project=projects.find(p=>p.id===asset);
      return {ok:true,value:{image:asset.startsWith('data:')?asset:state==='works'?'/gallery-fixture/thumb/'+(project?boardSample(asset):2):project?.image||template}};
    }
    if(message.type==='alchemy:board-subject-image'){
      if(!board.subjectList.includes(message.asset))return {error:'灵感板没有这个主体'};
      return {ok:true,value:{image:boardSubjectImages.get(message.asset)||template}};
    }
    if(message.type==='alchemy:board-subjects-add'){
      await new Promise(resolve=>setTimeout(resolve,200));
      const assets=[];
      for(const subject of message.subjects){
        let asset;
        if(subject.image)asset=boardSubjectAsset(subject.image);
        else{const project=projects.find(p=>p.id===subject.projectId);asset=project&&boardLendable(project).find(item=>item.asset===subject.asset)?.asset;if(!asset)return {error:'这张图不属于所选项目，请刷新后重试'};}
        if(board.subjectList.includes(asset)||assets.includes(asset))return {error:'这张主体已在列表中'};
        assets.push(asset);
      }
      if(board.subjectList.length+assets.length>100)return {error:'最多 100 个主体'};
      board.subjectList.push(...assets);return save();
    }
    if(message.type==='alchemy:board-add'){board.projectIds.push(...message.projectIds.filter(id=>!board.projectIds.includes(id)));return save();}
    if(message.type==='alchemy:board-upload'){
      await new Promise(resolve=>setTimeout(resolve,300));
      let p=projects.find(item=>item.image===message.image);
      if(!p){p={id:crypto.randomUUID().replaceAll('-','').padEnd(64,'0'),title:'上传的参考图',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),sourceUrl:'',capture:'original',jobs:[],image:message.image,revision:'preview-1',inputRevision:0,inputVersions:{},inputs:{}};projects.unshift(p);touch(p);}
      if(!board.projectIds.includes(p.id))board.projectIds.push(p.id);
      return save();
    }
    if(message.type==='alchemy:board-delete'){
      // Like the bridge: its running runs are cancelled and every run stays, marked, to cover its tasks.
      for(const run of boardRuns.filter(run=>run.boardId===board.id))for(const item of run.items)if(['queued','running'].includes(item.status))Object.assign(item,{status:'cancelled',stage:'已取消',images:(item.images||[]).map(image=>image.status==='running'?{...image,status:'cancelled',stage:'已取消'}:image)});
      boards.splice(boards.indexOf(board),1);return {ok:true,value:{deletedId:board.id}};
    }
    if(message.expectedRevision!==undefined&&message.expectedRevision!==board.revision)return {error:message.type==='alchemy:board-update'?'灵感板已在其他窗口更新，请重新打开':'灵感板已更新，请重新预检'};
    if(message.type==='alchemy:board-update'){
      await new Promise(resolve=>setTimeout(resolve,150));
      if(boardConflict){boardConflict=false;board.name+=' · 别处已改';board.revision++;return {error:'灵感板已在其他窗口更新，请重新打开'};}
      const subjectData=message.subject?.image?String(message.subject.image).split(',')[1]||'':'';
      if(subjectData.length*3/4-(subjectData.match(/=*$/)[0].length)>${LIMITS.imageBytes})return {error:'主体图最多 5 MB，请压缩后重试'};
      if(message.name!==undefined)board.name=String(message.name).trim();
      if(message.projectIds!==undefined){board.projectIds=[...message.projectIds];if(!board.projectIds.includes(board.settings.reference))delete board.settings.reference;}
      if(message.subjectList!==undefined)board.subjectList=[...message.subjectList];
      if(message.settings!==undefined)board.settings=structuredClone(message.settings);
      if(message.subject){const {mode,image,projectId,clear}=message.subject;if(clear)delete board.subjects[mode];else board.subjects[mode]=image||projectId;}
      return save();
    }
    const {mode,count}=board.settings,many=board.settings.direction==='subjects',subject=mode==='recreate'?undefined:board.subjects[mode],generates=many||!(mode==='style'&&!subject);
    if(message.type==='alchemy:board-run-preview'){
      await new Promise(resolve=>setTimeout(resolve,300));
      if(many){const items=boardSubjectItems(board).map(item=>({...item,eligible:true}));
        return {ok:true,value:{revision:board.revision,mode,model:'gpt-5.5',direction:'subjects',reverses:items.length,images:items.length*count,items}};}
      const items=board.projectIds.map(projectId=>({projectId,title:projects.find(p=>p.id===projectId)?.title||'项目不存在',eligible:!!projects.find(p=>p.id===projectId),...(projects.find(p=>p.id===projectId)?{}:{error:'项目不存在'})}));
      const eligible=items.filter(item=>item.eligible).length;
      return {ok:true,value:{revision:board.revision,mode,model:'gpt-5.5',reverses:eligible,images:generates?eligible*count:0,items}};
    }
    if(message.type==='alchemy:board-run'){
      await new Promise(resolve=>setTimeout(resolve,300));
      let run=boardRequests.get(message.requestId);
      if(!run){run=boardRun(board,many?boardSubjectItems(board):board.projectIds.filter(id=>projects.some(p=>p.id===id)));boardRequests.set(message.requestId,run);run.items.slice(0,4).forEach(item=>boardSet(run,item,'reversing'));boardAdvance(run);}
      return {ok:true,value:structuredClone(run)};
    }
  }
  if(message.type==='alchemy:batch-retry'){
    const source=boardRuns.find(run=>run.id===message.id),board=boards.find(item=>item.id===source?.boardId);
    if(!source||!board)return {error:'运行不存在'};
    let run=boardRequests.get(message.requestId);
    if(!run){run=boardRun(board,source.items.filter(item=>item.status==='failed').map(item=>item.subject?{projectId:item.projectId,subject:item.subject,title:item.title}:item.projectId),{mode:source.mode,count:source.count,generates:source.generates,retryOf:source.id,...(source.direction?{direction:source.direction,hasSubject:true}:{})});boardRequests.set(message.requestId,run);run.items.slice(0,4).forEach(item=>boardSet(run,item,'reversing'));boardAdvance(run);}
    return {ok:true,value:structuredClone(run)};
  }
  if(message.type==='alchemy:batch-cancel'&&boardRuns.some(run=>run.id===message.id)){
    const run=boardRuns.find(item=>item.id===message.id);
    for(const item of run.items)if(['queued','running'].includes(item.status))Object.assign(item,{status:'cancelled',stage:'已取消',images:(item.images||[]).map(image=>image.status==='running'?{...image,status:'cancelled',stage:'已取消'}:image)});
    return {ok:true,value:structuredClone(run)};
  }
  if(message.type==='alchemy:batches'&&boardRuns.length)return {ok:true,value:[...structuredClone(boardRuns.map(run=>{const b=boards.find(b=>b.id===run.boardId);return {...run,boardName:b?.name??'已删除的灵感板',...(b?{}:{boardDeleted:true})};})),...structuredClone(batches.map(batch=>({...batch,items:batch.items.filter(item=>showHiddenProjects||!projects.find(p=>p.id===item.projectId)?.hidden)})).filter(batch=>batch.items.length))].sort((a,b)=>b.createdAt.localeCompare(a.createdAt))};
  if(message.type==='alchemy:project-subjects'){const project=projects.find(p=>p.id===message.id);
    if(!project)return {error:'项目不存在'};
    await new Promise(resolve=>setTimeout(resolve,150));
    if(!boardSubjectsOpened.includes(project.id))boardSubjectsOpened.push(project.id);
    const raced=boardSubjectRace&&boardSubjectsOpened.length===2&&boards.find(b=>b.settings.direction==='subjects');
    if(raced){boardSubjectRace=false;const first=boardLendable(projects.find(p=>p.id===boardSubjectsOpened[0])).find(item=>!raced.subjectList.includes(item.asset));
      if(first){raced.subjectList.push(first.asset);raced.revision++;raced.updatedAt=new Date().toISOString();}}
    return {ok:true,value:boardLendable(project)};}
  if(message.type==='alchemy:run-subject'){const run=boardRuns.find(item=>item.id===message.id);
    if(!run?.items.some(item=>item.subject?.asset===message.asset))return {ok:false,error:'这次运行没有这个主体'};
    return {ok:true,value:{image:boardSubjectImages.get(message.asset)||template}};}
  if(message.type==='alchemy:run-reference'){const run=boardRuns.find(item=>item.id===message.id),project=projects.find(p=>p.id===message.projectId);
    if(!run?.items.some(item=>item.projectId===message.projectId))return {ok:false,error:'这次运行没有这张参考图'};
    return {ok:true,value:{image:project?.image||'/gallery-fixture/thumb/'+boardSample(message.projectId),source:{kind:'reference'}}};}
  if(state==='works'&&message.type==='alchemy:project-thumbnail'&&message.reference&&!projects.find(p=>p.id===message.id)?.image)return {ok:true,value:{image:'/gallery-fixture/thumb/'+boardSample(message.id),source:{kind:'reference'}}};
`;
