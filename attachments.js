(() => {
  "use strict";
  const KEY="ai-projects-hub-v1", BUCKET="project-attachments", LIMIT=10*1024*1024, ACCOUNT_LIMIT=100*1024*1024;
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
  function getProjects(){try{return JSON.parse(localStorage.getItem(getStorageKey())||"[]");}catch{return [];}}
  function saveLocal(list){localStorage.setItem(getStorageKey(),JSON.stringify(list));window.dispatchEvent(new Event("aihub:projects-updated"));}
  function safeName(name){return String(name).normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").replace(/^\.+/,"").slice(-100)||"file";}
  function escape(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  function feedback(msg,error){$("attachmentsFeedback").textContent=msg;$("attachmentsFeedback").classList.toggle("auth-error",!!error);}
  function storageUsage(excludedPaths=[]){const excluded=new Set(excludedPaths);return getProjects().reduce((sum,p)=>sum+(Array.isArray(p.attachments)?p.attachments.reduce((n,a)=>n+(excluded.has(a.path)?0:Math.max(0,Number(a.size)||0)),0):0),0);}
  function renderStorageSummary(){const projects=getProjects();const files=projects.reduce((n,p)=>n+(Array.isArray(p.attachments)?p.attachments.length:0),0);const used=storageUsage();const percent=Math.min(100,used/ACCOUNT_LIMIT*100);const text=$("cloudStorageText");if(text)text.textContent=used>=ACCOUNT_LIMIT?"اكتملت المساحة المخصصة للحساب. احذف ملفات غير ضرورية لتحرير مساحة.":"المساحة المخصصة للحساب: 100 MB. يمكنك إدارة الملفات من أزرار المرفقات داخل المشاريع.";if($("cloudStoragePercent"))$("cloudStoragePercent").textContent=Math.round(percent)+"%";if($("cloudStorageBar"))$("cloudStorageBar").style.width=percent+"%";if($("cloudStorageFiles"))$("cloudStorageFiles").textContent=files+" ملف";if($("cloudStorageUsed"))$("cloudStorageUsed").textContent=(used/1048576).toFixed(2)+" MB من 100 MB";}
  function draw(){
    const rows=existing.map((a,i)=>'<div class="attachment-item"><span class="attachment-name">📎 '+escape(a.name)+'<small>'+(Number(a.size||0)/1048576).toFixed(2)+' MB</small></span><button type="button" class="attachment-remove" data-remove-existing="'+i+'">إزالة</button></div>');
    const fresh=pending.map((a,i)=>'<div class="attachment-item attachment-pending"><span class="attachment-name">＋ '+escape(a.name)+'<small>'+(a.size/1048576).toFixed(2)+' MB · لم يُرفع بعد</small></span><button type="button" class="attachment-remove" data-remove-pending="'+i+'">إزالة</button></div>');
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
    existing=Array.isArray(p.attachments)?p.attachments.filter(x=>x&&typeof x.path==="string"&&x.path.startsWith(user.id+"/"+projectId+"/")&&typeof x.name==="string").map(x=>({...x})):[];pending=[];removed=[];
    $("attachmentsTitle").textContent="مرفقات: "+p.name;$("attachmentPicker").value="";feedback("");draw();$("attachmentsDialog").showModal();
  }
  document.addEventListener("click",async e=>{
    const open=e.target.closest("[data-attachments]");
    if(open){await openDialog(open.dataset.attachments);return;}
    const old=e.target.closest("[data-remove-existing]");
    if(old){const a=existing.splice(Number(old.dataset.removeExisting),1)[0];if(a)removed.push(a);draw();return;}
    const fresh=e.target.closest("[data-remove-pending]");
    if(fresh){pending.splice(Number(fresh.dataset.removePending),1);draw();}
  });
  $("attachmentPicker").addEventListener("change",()=>{
    for(const file of [...$("attachmentPicker").files]){
      const ext=file.name.split(".").pop().toLowerCase();
      if(!mimeByExt[ext]){feedback("نوع الملف غير مسموح: "+file.name,true);continue;}
      if(file.size>LIMIT){feedback("الملف يتجاوز الحد الأقصى 10 MB: "+file.name,true);continue;}
      if(storageUsage(removed.map(a=>a.path))+pending.reduce((n,f)=>n+f.size,0)+file.size>ACCOUNT_LIMIT){feedback("لن تتم إضافة الملف: ستتجاوز مساحة الحساب المخصصة البالغة 100 MB.",true);continue;}
      if(existing.length+pending.length>=10){feedback("الحد الأقصى 10 ملفات لكل مشروع.",true);break;}
      pending.push(file);
    }
    $("attachmentPicker").value="";draw();
  });
  async function signedOpen(item){
    const popup=window.open("about:blank","_blank");
    if(!popup){feedback("اسمح بالنوافذ المنبثقة لفتح المرفق، ثم أعد المحاولة.",true);return;}
    const {data,error}=await client.storage.from(BUCKET).createSignedUrl(item.path,60);
    if(error){popup.close();feedback("تعذر فتح الملف: "+error.message,true);return;}
    popup.opener=null;
    popup.location.href=data.signedUrl;
  }
  $("attachmentItems").addEventListener("click",async e=>{
    const row=e.target.closest(".attachment-item");
    if(row&&!e.target.closest("button")){
      const index=[...$("attachmentItems").children].indexOf(row);
      if(index>=0&&index<existing.length)await signedOpen(existing[index]);
    }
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
    $("attachmentsSave").disabled=true;feedback("جارٍ رفع الملفات وحفظ بيانات المشروع...");
    const uploaded=[];let databaseSaved=false;
    const removedAfterSave=removed.slice();
    try{
      for(const file of pending){
        const ext=file.name.split(".").pop().toLowerCase();
        const contentType=mimeByExt[ext];
        const path=user.id+"/"+projectId+"/"+crypto.randomUUID()+"-"+safeName(file.name);
        const {error}=await client.storage.from(BUCKET).upload(path,file,{cacheControl:"3600",upsert:false,contentType});
        if(error)throw error;
        uploaded.push({name:file.name,path,size:file.size,type:contentType,createdAt:new Date().toISOString()});
      }
      const nextAttachments=existing.concat(uploaded);
      p.attachments=nextAttachments;p.updatedAt=new Date().toISOString();
      const {data:rows,error:findError}=await client.from("projects").select("id").eq("user_id",user.id).filter("data->>id","eq",String(projectId)).limit(1);
      if(findError)throw findError;
      if(rows&&rows.length){
        const {error}=await client.from("projects").update({data:p,updated_at:p.updatedAt}).eq("id",rows[0].id).eq("user_id",user.id);
        if(error)throw error;
      }else{
        const {error}=await client.from("projects").insert({user_id:user.id,data:p});
        if(error)throw error;
      }
      databaseSaved=true;
      saveLocal(list);renderStorageSummary();
      existing=nextAttachments.slice();pending=[];removed=[];draw();$("attachmentPicker").value="";
      if(removedAfterSave.length){
        const ownedRemoved=removedAfterSave.map(a=>a.path).filter(path=>typeof path==="string"&&path.startsWith(user.id+"/"+projectId+"/"));
        const {error}=ownedRemoved.length?await client.storage.from(BUCKET).remove(ownedRemoved):{error:null};
        if(error){feedback("حُفظت التغييرات، لكن تعذر حذف بعض الملفات القديمة من التخزين: "+error.message,true);return;}
      }
      feedback("تم حفظ المرفقات ومزامنتها مع حسابك.");
    }catch(err){
      if(!databaseSaved&&uploaded.length){
        await client.storage.from(BUCKET).remove(uploaded.map(a=>a.path)).catch(()=>{});
      }
      feedback("تعذر إكمال العملية: "+(err.message||"خطأ غير معروف")+".",true);
    }finally{$("attachmentsSave").disabled=false;}
  });
  window.addEventListener("aihub:projects-updated",renderStorageSummary);
  authReady.then(renderStorageSummary).catch(()=>{});
  function close(){if($("attachmentsDialog").open)$("attachmentsDialog").close();}
  $("attachmentsClose").addEventListener("click",close);$("attachmentsCancel").addEventListener("click",close);
})();