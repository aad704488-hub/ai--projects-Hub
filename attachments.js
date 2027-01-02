(() => {
  "use strict";
  const KEY="ai-projects-hub-v1", BUCKET="project-attachments", LIMIT=10*1024*1024, ACCOUNT_LIMIT=100*1024*1024, TUS_CHUNK_SIZE=6*1024*1024;
  const mimeByExt={pdf:"application/pdf",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",txt:"text/plain",csv:"text/csv",doc:"application/msword",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",xls:"application/vnd.ms-excel",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",ppt:"application/vnd.ms-powerpoint",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation"};
  const $=id=>document.getElementById(id);
  let client=null,user=null,projectId=null,existing=[],pending=[],removed=[];
  const cfg=window.SUPABASE_CONFIG;
  let authReady=Promise.resolve();
  if(window.supabase&&cfg&&cfg.url&&cfg.publishableKey){
    client=window.supabase.createClient(cfg.url,cfg.publishableKey);
    authReady=client.auth.getSession().then(({data,error})=>{if(error)throw error;user=data.session&&data.session.user||null;});
    client.auth.onAuthStateChange((_e,s)=>{user=s&&s.user||null;});
  }
  function getStorageKey(){return window.AIHUB_STORAGE_KEY||KEY+":guest";}
  function uploadQueueKey(){return KEY+":resumable-uploads:"+(user?.id||"guest")+":"+String(projectId||"");}
  function readUploadQueue(){try{const rows=JSON.parse(localStorage.getItem(uploadQueueKey())||"[]");return Array.isArray(rows)?rows.filter(x=>x&&typeof x.path==="string"):[];}catch{return [];}}
  function writeUploadQueue(rows){try{if(rows.length)localStorage.setItem(uploadQueueKey(),JSON.stringify(rows));else localStorage.removeItem(uploadQueueKey());}catch{feedback("تعذر حفظ حالة الرفع على هذا الجهاز؛ لا تغلق الصفحة حتى يكتمل الرفع.",true);}}
  function saveUploadJob(job){const {file,...stored}=job,rows=readUploadQueue(),index=rows.findIndex(x=>x.path===job.path);if(index>=0)rows[index]={...rows[index],...stored};else rows.push(stored);writeUploadQueue(rows);}
  function removeUploadJob(path){writeUploadQueue(readUploadQueue().filter(x=>x.path!==path));}
  function encodeTusMetadata(value){const bytes=new TextEncoder().encode(String(value));let binary="";bytes.forEach(byte=>binary+=String.fromCharCode(byte));return btoa(binary);}
  function tusEndpoint(){
    const parsed=new URL(cfg.url),host=parsed.hostname;
    const projectRef=host.endsWith(".supabase.co")?host.slice(0,-".supabase.co".length):"";
    if(!projectRef)throw new Error("تعذر تحديد عنوان الرفع المتقطع لمشروع Supabase.");
    return "https://"+projectRef+".storage.supabase.co/storage/v1/upload/resumable";
  }
  async function tusHeaders(){
    const {data,error}=await client.auth.getSession();
    if(error)throw error;
    const token=data.session?.access_token;
    if(!token)throw new Error("انتهت جلسة الدخول؛ سجّل الدخول مجدداً لاستئناف الرفع.");
    return {authorization:"Bearer "+token,apikey:cfg.publishableKey,"Tus-Resumable":"1.0.0"};
  }
  async function uploadResumable(job,onProgress){
    if(!navigator.onLine)throw new Error("لا يوجد اتصال بالإنترنت. احتُفظ بحالة الرفع لاستئنافه لاحقاً.");
    const endpoint=tusEndpoint(),headers=await tusHeaders();
    let uploadUrl=job.uploadUrl||"",offset=0;
    const head=async url=>fetch(url,{method:"HEAD",headers});
    if(uploadUrl){
      const response=await head(uploadUrl);
      if(response.ok){offset=Number(response.headers.get("Upload-Offset"));if(!Number.isSafeInteger(offset)||offset<0)throw new Error("لم يُرجع التخزين موضع رفع صالحاً.");}
      else if(response.status===404||response.status===410){uploadUrl="";job.uploadUrl="";job.offset=0;saveUploadJob(job);}
      else throw new Error("تعذر استعادة جلسة الرفع (HTTP "+response.status+"). أعد المحاولة.");
    }
    if(!uploadUrl){
      const metadata=[
        "bucketName "+encodeTusMetadata(BUCKET),
        "objectName "+encodeTusMetadata(job.path),
        "contentType "+encodeTusMetadata(job.type||"application/octet-stream"),
        "cacheControl "+encodeTusMetadata("3600")
      ].join(",");
      const response=await fetch(endpoint,{method:"POST",headers:{...headers,"Upload-Length":String(job.size),"Upload-Metadata":metadata,"x-upsert":"false"}});
      if(!response.ok)throw new Error("تعذر بدء الرفع المتقطع (HTTP "+response.status+").");
      const location=response.headers.get("Location");
      if(!location)throw new Error("لم يُرجع التخزين عنوان جلسة الرفع.");
      uploadUrl=new URL(location,endpoint).toString();
      job.uploadUrl=uploadUrl;job.offset=0;saveUploadJob(job);offset=0;
    }
    if(offset>job.size)throw new Error("حالة الرفع غير متطابقة مع حجم الملف؛ أعد اختيار الملف لبدء رفع جديد.");
    while(offset<job.size){
      if(!navigator.onLine)throw new Error("انقطع الإنترنت. حُفظ موضع الرفع ويمكن استئنافه عند عودة الاتصال.");
      const end=Math.min(offset+TUS_CHUNK_SIZE,job.size);
      const response=await fetch(uploadUrl,{method:"PATCH",headers:{...headers,"Upload-Offset":String(offset),"Content-Type":"application/offset+octet-stream"},body:job.file.slice(offset,end)});
      if(response.status===409){
        const latest=await head(uploadUrl);
        if(!latest.ok)throw new Error("انتهت جلسة الرفع؛ أعد المحاولة لبدء جلسة جديدة.");
        const latestOffset=Number(latest.headers.get("Upload-Offset"));if(!Number.isSafeInteger(latestOffset)||latestOffset<0)throw new Error("تعذر قراءة موضع الرفع الحالي.");
        if(latestOffset<=offset||latestOffset>job.size)throw new Error("تعارض في موضع الرفع؛ أعد المحاولة.");
        offset=latestOffset;job.offset=offset;saveUploadJob(job);onProgress?.(Math.min(100,offset/job.size*100));continue;
      }
      if(!response.ok)throw new Error("توقف رفع جزء من الملف (HTTP "+response.status+"). ستُحفظ الجلسة للاستئناف.");
      const returnedOffset=response.headers.get("Upload-Offset");offset=returnedOffset===null?end:Number(returnedOffset);if(!Number.isSafeInteger(offset)||offset<=job.offset||offset>end)throw new Error("أعاد التخزين موضع رفع غير صالح؛ احتُفظ بالجلسة للمحاولة مجدداً.");
      job.offset=offset;saveUploadJob(job);onProgress?.(Math.min(100,offset/job.size*100));
    }
    job.uploaded=true;job.offset=job.size;job.uploadUrl="";saveUploadJob(job);onProgress?.(100);
    return {name:job.versionName||job.name,path:job.path,size:job.size,type:job.type,createdAt:job.createdAt||new Date().toISOString(),...(job.versionGroupId?{versionGroupId:job.versionGroupId,versionNumber:Number(job.versionNumber)||1,activeVersion:Number(job.versionNumber)||1}:{})};
  }
  function getProjects(){try{return JSON.parse(localStorage.getItem(getStorageKey())||"[]");}catch{return [];}}
  function saveLocal(list){localStorage.setItem(getStorageKey(),JSON.stringify(list));window.dispatchEvent(new Event("aihub:projects-updated"));}
  function safeName(name){return String(name).normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").replace(/^\.+/,"").slice(-100)||"file";}
  function escape(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  function feedback(msg,error){$("attachmentsFeedback").textContent=msg;$("attachmentsFeedback").classList.toggle("auth-error",!!error);}
  function storageUsage(excludedPaths=[]){const excluded=new Set(excludedPaths);return getProjects().reduce((sum,p)=>sum+(Array.isArray(p.attachments)?p.attachments.reduce((n,a)=>n+(excluded.has(a.path)?0:Math.max(0,Number(a.size)||0)),0):0),0);}
  async function listTrash(){if(!client||!user)return [];const {data,error}=await client.from("project_attachment_trash").select("id,project_id,storage_path,file_name,file_size,content_type,deleted_at").eq("user_id",user.id).order("deleted_at",{ascending:false});if(error)throw error;return data||[];}
  async function renderStorageSummary(){const projects=getProjects();let files=projects.reduce((n,p)=>n+(Array.isArray(p.attachments)?p.attachments.length:0),0);let used=storageUsage();let trash=[];try{trash=await listTrash();files+=trash.length;used+=trash.reduce((n,a)=>n+Math.max(0,Number(a.file_size)||0),0);}catch{}const percent=Math.min(100,used/ACCOUNT_LIMIT*100);const text=$("cloudStorageText");if(text)text.textContent=used>=ACCOUNT_LIMIT?"اكتملت المساحة المخصصة للحساب، بما في ذلك الملفات الموجودة في سلة المحذوفات. أفرغ السلة لتحرير المساحة.":"المساحة المخصصة للحساب: 100 MB، وتشمل الملفات النشطة والمحذوفة مؤقتاً.";if($("cloudStoragePercent"))$("cloudStoragePercent").textContent=Math.round(percent)+"%";if($("cloudStorageBar"))$("cloudStorageBar").style.width=percent+"%";if($("cloudStorageFiles"))$("cloudStorageFiles").textContent=files+" ملف";if($("cloudStorageUsed"))$("cloudStorageUsed").textContent=(used/1048576).toFixed(2)+" MB من 100 MB";}
  async function persistProject(p,list){const {data:rows,error:findError}=await client.from("projects").select("id").eq("user_id",user.id).filter("data->>id","eq",String(p.id)).limit(1);if(findError)throw findError;if(rows&&rows.length){const {error}=await client.from("projects").update({data:p,updated_at:p.updatedAt||new Date().toISOString()}).eq("id",rows[0].id).eq("user_id",user.id);if(error)throw error;}else{const {error}=await client.from("projects").insert({user_id:user.id,data:p});if(error)throw error;}saveLocal(list);}
  async function openTrash(){try{const rows=await listTrash();$("attachmentTrashList").innerHTML=rows.map(row=>'<div class="attachment-trash-row"><div><b>'+escape(row.file_name)+'</b><small>'+escape((getProjects().find(p=>p.id===row.project_id)||{}).name||"مشروع محذوف أو غير متاح")+' · '+(Number(row.file_size||0)/1048576).toFixed(2)+' MB</small><small>حُذف في '+new Date(row.deleted_at).toLocaleString("ar")+'</small></div><div><button type="button" class="btn btn-ghost" data-trash-restore="'+escape(row.id)+'">استعادة</button><button type="button" class="btn btn-danger" data-trash-delete="'+escape(row.id)+'">حذف نهائي</button></div></div>').join("")||'<p class="trash-empty">سلة الملفات فارغة.</p>'; $("attachmentTrashFeedback").textContent="";$("attachmentTrashDialog").showModal();}catch(error){$("attachmentTrashFeedback").textContent="تعذر تحميل السلة: "+error.message;}}
  async function restoreTrash(id){const rows=await listTrash(),item=rows.find(x=>x.id===id);if(!item)return;const list=getProjects(),p=list.find(x=>String(x.id)===String(item.project_id));if(!p){$("attachmentTrashFeedback").textContent="تعذر العثور على المشروع الأصلي. لم يُحذف الملف من التخزين.";return;}if(!Array.isArray(p.attachments))p.attachments=[];if(p.attachments.length>=10){$("attachmentTrashFeedback").textContent="وصل المشروع إلى الحد الأقصى (10 ملفات). أزل مرفقاً ثم أعد المحاولة.";return;}if(p.attachments.some(a=>a.path===item.storage_path)){await client.from("project_attachment_trash").delete().eq("id",id).eq("user_id",user.id);$("attachmentTrashFeedback").textContent="الملف موجود بالفعل ضمن مرفقات المشروع.";await openTrash();return;}p.attachments.push({name:item.file_name,path:item.storage_path,size:Number(item.file_size)||0,type:item.content_type,createdAt:item.deleted_at});p.updatedAt=new Date().toISOString();try{await persistProject(p,list);const {error}=await client.from("project_attachment_trash").delete().eq("id",id).eq("user_id",user.id);if(error)throw error;await openTrash();await renderStorageSummary();}catch(error){$("attachmentTrashFeedback").textContent="تعذرت الاستعادة: "+error.message;}}
  async function permanentlyDeleteTrash(id){const rows=await listTrash(),item=rows.find(x=>x.id===id);if(!item)return;if(!confirm('حذف "'+item.file_name+'" نهائياً؟ لا يمكن التراجع عن ذلك.'))return;const {error:storageError}=await client.storage.from(BUCKET).remove([item.storage_path]);if(storageError){$("attachmentTrashFeedback").textContent="تعذر حذف الملف من التخزين: "+storageError.message;return;}const {error}=await client.from("project_attachment_trash").delete().eq("id",id).eq("user_id",user.id);if(error){$("attachmentTrashFeedback").textContent="حُذف الملف من التخزين لكن تعذر حذف سجل السلة: "+error.message;return;}await openTrash();await renderStorageSummary();}
  function versionGroups(){
    const groups=new Map();
    existing.forEach((item,index)=>{
      const key=item.versionGroupId||("legacy:"+item.path);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({...item,versionGroupId:key,versionNumber:Number(item.versionNumber)||1,_index:index});
    });
    return [...groups.entries()].map(([id,versions])=>({id,versions:versions.sort((a,b)=>a.versionNumber-b.versionNumber)}));
  }
  function draw(){
    const rows=versionGroups().map(group=>{
      const activeVersion=Number(group.versions[group.versions.length-1]?.activeVersion)||Math.max(...group.versions.map(v=>v.versionNumber));
      const active=group.versions.find(v=>v.versionNumber===activeVersion)||group.versions[group.versions.length-1];
      const history=group.versions.map(v=>'<div class="attachment-version-row"><span>الإصدار '+v.versionNumber+' · '+escape(new Date(v.createdAt||Date.now()).toLocaleDateString("ar"))+'</span><button type="button" class="attachment-file-action" data-preview-existing="'+v._index+'">معاينة</button><button type="button" class="attachment-file-action" data-download-existing="'+v._index+'">تنزيل</button>'+(v.versionNumber!==activeVersion?'<button type="button" class="attachment-file-action" data-activate-version="'+v._index+'">تعيين كالحالي</button>':'<small>الحالي</small>')+'</div>').join("");
      return '<section class="attachment-version-group"><div class="attachment-item"><span class="attachment-name">📎 '+escape(active.name)+'<small>الإصدار الحالي '+active.versionNumber+' · '+(Number(active.size||0)/1048576).toFixed(2)+' MB · '+group.versions.length+' إصدار</small></span><button type="button" class="attachment-file-action" data-toggle-versions="'+escape(group.id)+'">سجل الإصدارات</button><button type="button" class="attachment-file-action" data-new-version="'+active._index+'">رفع إصدار جديد</button><button type="button" class="attachment-remove" data-remove-existing="'+active._index+'">إزالة</button></div><div class="attachment-version-history" data-version-history="'+escape(group.id)+'" hidden>'+history+'</div></section>';
    });
    const fresh=pending.map((a,i)=>'<div class="attachment-item attachment-pending"><span class="attachment-name">＋ '+escape(a.name)+'<small>'+(a.size/1048576).toFixed(2)+' MB · '+(a.versionGroupId?"إصدار جديد رقم "+a.versionNumber+" — ":"")+(a.uploaded?"مرفوع — بانتظار حفظ المرفق":a.file?"جاهز للرفع أو الاستئناف":"أعد اختيار الملف نفسه لاستئناف الرفع")+'</small></span><progress max="100" value="'+(a.uploaded?100:Number(a.offset||0)/Math.max(1,a.size)*100)+'"></progress><button type="button" class="attachment-remove" data-remove-pending="'+i+'">إزالة</button></div>');
    $("attachmentItems").innerHTML=rows.concat(fresh).join("")||'<p class="task-empty">لا توجد مرفقات.</p>';
  }
  async function openDialog(id){
    renderStorageSummary();
    if(!client){alert("إعداد Supabase غير متاح حالياً.");return;}
    try{
      await authReady;
      const {data,error}=await client.auth.getUser();
      if(error)throw error;
      user=data.user||null;
    }catch{alert("تعذر التحقق من جلسة الحساب. أعد تحميل الصفحة.");return;}
    if(!user){alert("تسجيل الدخول إلى Supabase مطلوب لاستخدام المرفقات السحابية.");return;}
    projectId=id;const p=getProjects().find(x=>x.id===id);if(!p)return;
    existing=Array.isArray(p.attachments)?p.attachments.filter(x=>x&&typeof x.path==="string"&&x.path.startsWith(user.id+"/"+projectId+"/")&&typeof x.name==="string").map(x=>({...x,versionGroupId:x.versionGroupId||("legacy:"+x.path),versionNumber:Number(x.versionNumber)||1,activeVersion:Number(x.activeVersion)||Number(x.versionNumber)||1})):[];pending=readUploadQueue().map(job=>({...job,file:null}));removed=[];$("attachmentSyncStatus").textContent="تُحدّث قائمة الملفات تلقائياً عند وصول تغييرات من أجهزتك الأخرى.";
    $("attachmentsTitle").textContent="مرفقات: "+p.name;$("attachmentPicker").value="";feedback("");draw();$("attachmentsDialog").showModal();
  }
  document.addEventListener("click",async e=>{
    const open=e.target.closest("[data-attachments]");
    if(open){await openDialog(open.dataset.attachments);return;}
    const old=e.target.closest("[data-remove-existing]");
    if(old){const item=existing[Number(old.dataset.removeExisting)];if(item){const key=item.versionGroupId||("legacy:"+item.path);const group=existing.filter(v=>(v.versionGroupId||("legacy:"+v.path))===key);existing=existing.filter(v=>(v.versionGroupId||("legacy:"+v.path))!==key);removed.push(...group);}draw();return;}
    const toggle=e.target.closest("[data-toggle-versions]");
    if(toggle){const panel=$("attachmentItems").querySelector('[data-version-history="'+CSS.escape(toggle.dataset.toggleVersions)+'"]');if(panel)panel.hidden=!panel.hidden;return;}
    const activate=e.target.closest("[data-activate-version]");
    if(activate){const selected=existing[Number(activate.dataset.activateVersion)];if(selected){const key=selected.versionGroupId;existing=existing.map(item=>(item.versionGroupId||("legacy:"+item.path))===key?{...item,versionGroupId:key,activeVersion:selected.versionNumber}:item);draw();feedback("تم اختيار الإصدار "+selected.versionNumber+" كإصدار حالي. اضغط «حفظ المرفقات» لتثبيت التغيير.");}return;}
    const addVersion=e.target.closest("[data-new-version]");
    if(addVersion){const selected=existing[Number(addVersion.dataset.newVersion)];if(selected){const group=versionGroups().find(g=>g.id===(selected.versionGroupId||("legacy:"+selected.path)));window.attachmentVersionTarget={groupId:group.id,name:selected.name,nextVersion:Math.max(...group.versions.map(v=>v.versionNumber))+1};$("attachmentVersionPicker").value="";$("attachmentVersionPicker").click();}return;}
    const fresh=e.target.closest("[data-remove-pending]");
    if(fresh){const job=pending.splice(Number(fresh.dataset.removePending),1)[0];if(job){removeUploadJob(job.path);if(job.uploaded)client.storage.from(BUCKET).remove([job.path]).catch(()=>{});}draw();}
  });
  $("attachmentVersionPicker").addEventListener("change",async()=>{
    const file=$("attachmentVersionPicker").files?.[0],target=window.attachmentVersionTarget;
    window.attachmentVersionTarget=null;
    if(!file||!target)return;
    const ext=file.name.split(".").pop().toLowerCase();
    if(!mimeByExt[ext]){feedback("نوع الملف غير مسموح: "+file.name,true);return;}
    if(!file.size||file.size>LIMIT){feedback("يجب أن يكون حجم الإصدار بين 1 بايت و10 MB.",true);return;}
    let trashBytes=0;try{trashBytes=(await listTrash()).reduce((n,a)=>n+Math.max(0,Number(a.file_size)||0),0);}catch(error){feedback("تعذر التحقق من مساحة التخزين: "+error.message,true);return;}
    if(storageUsage()+trashBytes+pending.reduce((n,a)=>n+a.size,0)+file.size>ACCOUNT_LIMIT){feedback("لا توجد مساحة كافية لإضافة هذا الإصدار ضمن حد 100 MB.",true);return;}
    const job={name:file.name,versionName:target.name,versionGroupId:target.groupId,versionNumber:target.nextVersion,size:file.size,lastModified:Number(file.lastModified||0),type:mimeByExt[ext],path:user.id+"/"+projectId+"/"+crypto.randomUUID()+"-"+safeName(file.name),createdAt:new Date().toISOString(),offset:0,uploaded:false,file};
    pending.push(job);saveUploadJob({...job,file:undefined});draw();feedback("أُضيف الإصدار "+target.nextVersion+"؛ سيبقى الإصدار السابق محفوظاً.");
    $("attachmentVersionPicker").value="";
  });
  $("attachmentPicker").addEventListener("change",async()=>{
    let trashedBytes=0;
    try{trashedBytes=(await listTrash()).reduce((n,a)=>n+Math.max(0,Number(a.file_size)||0),0);}catch(error){feedback("تعذر التحقق من مساحة سلة المحذوفات: "+error.message,true);return;}
    for(const file of [...$("attachmentPicker").files]){
      const ext=file.name.split(".").pop().toLowerCase();
      if(!mimeByExt[ext]){feedback("نوع الملف غير مسموح: "+file.name,true);continue;}
      if(!file.size){feedback("لا يمكن رفع ملف فارغ: "+file.name,true);continue;}
      if(file.size>LIMIT){feedback("الملف يتجاوز الحد الأقصى 10 MB: "+file.name,true);continue;}
      if(storageUsage(removed.map(a=>a.path))+trashedBytes+pending.reduce((n,f)=>n+f.size,0)+file.size>ACCOUNT_LIMIT){feedback("لن تتم إضافة الملف: ستتجاوز مساحة الحساب المخصصة البالغة 100 MB.",true);continue;}
      if(versionGroups().length+pending.filter(job=>!job.versionGroupId).length>=10){feedback("الحد الأقصى 10 ملفات مستقلة لكل مشروع.",true);break;}
      const previous=pending.find(job=>!job.file&&!job.uploaded&&job.name===file.name&&Number(job.size)===file.size&&Number(job.lastModified||0)===Number(file.lastModified||0));
      if(previous){previous.file=file;feedback("تمت مطابقة الملف مع جلسة رفع محفوظة؛ سيُستأنف من آخر جزء مكتمل.");}
      else{
        const job={name:file.name,size:file.size,lastModified:Number(file.lastModified||0),type:mimeByExt[ext],path:user.id+"/"+projectId+"/"+crypto.randomUUID()+"-"+safeName(file.name),createdAt:new Date().toISOString(),offset:0,uploaded:false,file};
        pending.push(job);saveUploadJob({...job,file:undefined});
      }
    }
    $("attachmentPicker").value="";draw();
  });
  let previewObjectUrl=null;
  async function downloadAttachment(item){
    const {data,error}=await client.storage.from(BUCKET).download(item.path);
    if(error)throw error;
    const url=URL.createObjectURL(data),anchor=document.createElement("a");
    anchor.href=url;anchor.download=item.name;anchor.rel="noopener";
    document.body.appendChild(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function openAttachmentPreview(item){
    $("attachmentPreviewTitle").textContent=item.name;
    $("attachmentPreviewBody").textContent="جارٍ تحميل الملف من التخزين الخاص...";
    $("attachmentPreviewDialog").showModal();
    const type=String(item.type||"").toLowerCase();
    const isImage=["image/png","image/jpeg","image/webp"].includes(type);
    const isPdf=type==="application/pdf"||/\.pdf$/i.test(item.name);
    if(!isImage&&!isPdf){
      $("attachmentPreviewBody").textContent="لا تتوفر معاينة داخلية لهذا النوع من الملفات. استخدم زر «تنزيل الملف» لفتحه في التطبيق المناسب.";
      return;
    }
    const {data,error}=await client.storage.from(BUCKET).download(item.path);
    if(error)throw error;
    if(previewObjectUrl)URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl=URL.createObjectURL(data);
    $("attachmentPreviewBody").replaceChildren();
    if(isImage){
      const img=document.createElement("img");img.src=previewObjectUrl;img.alt=item.name;img.className="attachment-preview-image";$("attachmentPreviewBody").appendChild(img);
    }else{
      const frame=document.createElement("iframe");frame.src=previewObjectUrl;frame.title=item.name;frame.className="attachment-preview-frame";$("attachmentPreviewBody").appendChild(frame);
    }
  }
  function closeAttachmentPreview(){
    if($("attachmentPreviewDialog").open)$("attachmentPreviewDialog").close();
    $("attachmentPreviewBody").replaceChildren();
    if(previewObjectUrl){URL.revokeObjectURL(previewObjectUrl);previewObjectUrl=null;}
  }
  $("attachmentItems").addEventListener("click",async e=>{
    const preview=e.target.closest("[data-preview-existing]");
    const download=e.target.closest("[data-download-existing]");
    try{
      if(preview){const item=existing[Number(preview.dataset.previewExisting)];if(item)await openAttachmentPreview(item);}
      if(download){const item=existing[Number(download.dataset.downloadExisting)];if(item){feedback("جارٍ تنزيل "+item.name+"...");await downloadAttachment(item);feedback("اكتمل تنزيل الملف.");}}
    }catch(error){feedback("تعذر فتح الملف أو تنزيله: "+error.message,true);}
  });
  $("attachmentPreviewClose").addEventListener("click",closeAttachmentPreview);
  $("attachmentPreviewCloseBottom").addEventListener("click",closeAttachmentPreview);
  $("attachmentPreviewDialog").addEventListener("close",()=>{
    $("attachmentPreviewBody").replaceChildren();
    if(previewObjectUrl){URL.revokeObjectURL(previewObjectUrl);previewObjectUrl=null;}
  });
  window.addEventListener("aihub:remote-projects-updated",event=>{
    if(!user||event.detail?.ownerId!==user.id||!projectId||!$("attachmentsDialog").open)return;
    const project=getProjects().find(item=>String(item.id)===String(projectId));
    if(!project)return;
    if(removed.length){
      $("attachmentSyncStatus").textContent="وصلت تغييرات من جهاز آخر. احفظ أو ألغِ تعديلات الإزالة المحلية ثم افتح المرفقات مجدداً.";
      return;
    }
    existing=Array.isArray(project.attachments)?project.attachments.filter(item=>item&&typeof item.path==="string"&&item.path.startsWith(user.id+"/"+projectId+"/")&&typeof item.name==="string").map(item=>({...item})): [];
    draw();
    $("attachmentSyncStatus").textContent="تم تحديث قائمة المرفقات من جهاز آخر تلقائياً.";
    renderStorageSummary().catch(()=>{});
  });
  $("attachmentsForm").addEventListener("submit",async e=>{
    e.preventDefault();
    if(!client){feedback("خدمة التخزين غير متاحة حالياً.",true);return;}
    try{
      const {data,error}=await client.auth.getUser();
      if(error)throw error;
      const currentUser=data.user||null;
      if(!currentUser||!user||currentUser.id!==user.id){user=currentUser;feedback("تغيّر الحساب أو انتهت الجلسة. أغلق النافذة وافتح المرفقات مجدداً.",true);return;}
    }catch{feedback("تعذر التحقق من جلسة الحساب. سجّل الدخول مجدداً.",true);return;}
    const list=getProjects(),p=list.find(x=>x.id===projectId);if(!p)return;
    $("attachmentsSave").disabled=true;
    const missing=pending.filter(job=>!job.uploaded&&!job.file);
    if(missing.length){feedback("أعد اختيار الملفات المعلّقة نفسها من جهازك حتى نستأنف رفعها من موضع الانقطاع.",true);$("attachmentsSave").disabled=false;return;}
    if(!navigator.onLine){feedback("لا يوجد اتصال بالإنترنت. بقيت الملفات في قائمة الاستئناف؛ أعد المحاولة عند عودة الاتصال.",true);$("attachmentsSave").disabled=false;return;}
    feedback("جارٍ استئناف الرفع المتقطع وحفظ بيانات المشروع...");
    const uploaded=[];const removedAfterSave=removed.slice();
    try{
      for(const job of pending){
        const attachment=job.uploaded?{name:job.versionName||job.name,path:job.path,size:job.size,type:job.type,createdAt:job.createdAt||new Date().toISOString(),...(job.versionGroupId?{versionGroupId:job.versionGroupId,versionNumber:Number(job.versionNumber)||1,activeVersion:Number(job.versionNumber)||1}:{})}:await uploadResumable(job,percent=>{feedback("جارٍ رفع "+job.name+" — "+Math.round(percent)+"%.");draw();});
        uploaded.push(attachment);
      }
      const nextAttachments=existing.concat(uploaded);
      p.attachments=nextAttachments;p.updatedAt=new Date().toISOString();
      const trashRows=removedAfterSave.filter(a=>typeof a.path==="string"&&a.path.startsWith(user.id+"/"+projectId+"/")).map(a=>({user_id:user.id,project_id:String(projectId),storage_path:a.path,file_name:a.name,file_size:Number(a.size)||0,content_type:a.type||"application/octet-stream"}));
      if(trashRows.length){const {error}=await client.from("project_attachment_trash").upsert(trashRows,{onConflict:"user_id,storage_path",ignoreDuplicates:true});if(error)throw error;}
      try{await persistProject(p,list);}catch(error){if(trashRows.length)await client.from("project_attachment_trash").delete().eq("user_id",user.id).in("storage_path",trashRows.map(x=>x.storage_path));throw error;}
      pending.forEach(job=>removeUploadJob(job.path));
      await renderStorageSummary();
      existing=nextAttachments.slice();pending=[];removed=[];draw();$("attachmentPicker").value="";
      feedback(removedAfterSave.length?"تم حفظ التغييرات ونقل الملفات المُزالة إلى سلة المحذوفات.":"تم حفظ المرفقات ومزامنتها مع حسابك.");
    }catch(err){
      feedback("تعذر إكمال العملية: "+(err.message||"خطأ غير معروف")+". احتُفظ بجلسة الرفع والملفات المكتملة لإعادة المحاولة دون إعادة رفع الأجزاء المنجزة.",true);
      draw();
    }finally{$("attachmentsSave").disabled=false;}
  });
  $("openAttachmentTrashBtn").addEventListener("click",()=>openTrash());
  $("attachmentTrashClose").addEventListener("click",()=>$("attachmentTrashDialog").close());
  $("attachmentTrashList").addEventListener("click",async e=>{const restore=e.target.closest("[data-trash-restore]"),del=e.target.closest("[data-trash-delete]");try{if(restore)await restoreTrash(restore.dataset.trashRestore);if(del)await permanentlyDeleteTrash(del.dataset.trashDelete);}catch(error){$("attachmentTrashFeedback").textContent="تعذرت العملية: "+error.message;}});
  window.addEventListener("aihub:projects-updated",()=>renderStorageSummary().catch(()=>{}));
  authReady.then(()=>renderStorageSummary()).catch(()=>{});
  function close(){if($("attachmentsDialog").open)$("attachmentsDialog").close();}
  $("attachmentsClose").addEventListener("click",close);$("attachmentsCancel").addEventListener("click",close);
})();