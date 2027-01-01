(() => {
  "use strict";
  const KEY="ai-projects-hub-v1", BUCKET="project-attachments", LIMIT=10*1024*1024;
  const allowed=new Set(["pdf","png","jpg","jpeg","webp","txt","csv","doc","docx","xls","xlsx","ppt","pptx"]);
  const $=id=>document.getElementById(id);
  let client=null,user=null,projectId=null,existing=[],pending=[],removed=[];
  const cfg=window.SUPABASE_CONFIG;
  if(window.supabase&&cfg&&cfg.url&&cfg.publishableKey){
    client=window.supabase.createClient(cfg.url,cfg.publishableKey);
    client.auth.getSession().then(({data})=>{user=data.session&&data.session.user||null;});
    client.auth.onAuthStateChange((_e,s)=>{user=s&&s.user||null;});
  }
  function getProjects(){try{return JSON.parse(localStorage.getItem(KEY)||"[]");}catch{return [];}}
  function saveLocal(list){localStorage.setItem(KEY,JSON.stringify(list));window.dispatchEvent(new Event("aihub:projects-updated"));}
  function safeName(name){return String(name).normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g,"_").replace(/^\.+/,"").slice(-100)||"file";}
  function escape(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  function feedback(msg,error){$("attachmentsFeedback").textContent=msg;$("attachmentsFeedback").classList.toggle("auth-error",!!error);}
  function draw(){
    const rows=existing.map((a,i)=>'<div class="attachment-item"><span class="attachment-name">📎 '+escape(a.name)+'<small>'+(Number(a.size||0)/1048576).toFixed(2)+' MB</small></span><button type="button" class="attachment-remove" data-remove-existing="'+i+'">إزالة</button></div>');
    const fresh=pending.map((a,i)=>'<div class="attachment-item attachment-pending"><span class="attachment-name">＋ '+escape(a.name)+'<small>'+(a.size/1048576).toFixed(2)+' MB · لم يُرفع بعد</small></span><button type="button" class="attachment-remove" data-remove-pending="'+i+'">إزالة</button></div>');
    $("attachmentItems").innerHTML=rows.concat(fresh).join("")||'<p class="task-empty">لا توجد مرفقات.</p>';
  }
  async function openDialog(id){
    if(!client||!user){alert("تسجيل الدخول إلى Supabase مطلوب لاستخدام المرفقات السحابية.");return;}
    projectId=id;const p=getProjects().find(x=>x.id===id);if(!p)return;
    existing=Array.isArray(p.attachments)?p.attachments.map(x=>({...x})):[];pending=[];removed=[];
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
      if(!allowed.has(ext)){feedback("نوع الملف غير مسموح: "+file.name,true);continue;}
      if(file.size>LIMIT){feedback("الملف يتجاوز الحد الأقصى 10 MB: "+file.name,true);continue;}
      if(existing.length+pending.length>=10){feedback("الحد الأقصى 10 ملفات لكل مشروع.",true);break;}
      pending.push(file);
    }
    $("attachmentPicker").value="";draw();
  });
  async function signedOpen(item){
    const {data,error}=await client.storage.from(BUCKET).createSignedUrl(item.path,60);
    if(error){feedback("تعذر فتح الملف: "+error.message,true);return;}
    window.open(data.signedUrl,"_blank","noopener,noreferrer");
  }
  $("attachmentItems").addEventListener("click",async e=>{
    const row=e.target.closest(".attachment-item");
    if(row&&!e.target.closest("button")){
      const index=[...$("attachmentItems").children].indexOf(row);
      if(index>=0&&index<existing.length)await signedOpen(existing[index]);
    }
  });
  $("attachmentsForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!client||!user){feedback("انتهت الجلسة. سجّل الدخول مجدداً.",true);return;}
    const list=getProjects(),p=list.find(x=>x.id===projectId);if(!p)return;
    $("attachmentsSave").disabled=true;feedback("جارٍ حفظ المرفقات...");
    const uploaded=[];
    try{
      for(const file of pending){
        const path=user.id+"/"+projectId+"/"+crypto.randomUUID()+"-"+safeName(file.name);
        const {error}=await client.storage.from(BUCKET).upload(path,file,{cacheControl:"3600",upsert:false,contentType:file.type||"application/octet-stream"});
        if(error)throw error;
        uploaded.push({name:file.name,path,size:file.size,type:file.type||"application/octet-stream",createdAt:new Date().toISOString()});
      }
      if(removed.length){
        const {error}=await client.storage.from(BUCKET).remove(removed.map(a=>a.path));
        if(error)throw error;
      }
      p.attachments=existing.concat(uploaded);p.updatedAt=new Date().toISOString();saveLocal(list);
      const {data:rows,error:findError}=await client.from("projects").select("id").eq("user_id",user.id).filter("data->>id","eq",String(projectId)).limit(1);
      if(findError)throw findError;
      if(rows&&rows.length){
        const {error}=await client.from("projects").update({data:p,updated_at:p.updatedAt}).eq("id",rows[0].id).eq("user_id",user.id);
        if(error)throw error;
      }else{
        const {error}=await client.from("projects").insert({user_id:user.id,data:p});
        if(error)throw error;
      }
      existing=p.attachments.slice();pending=[];removed=[];draw();feedback("تم حفظ المرفقات ومزامنتها مع حسابك.");$("attachmentPicker").value="";
    }catch(err){
      feedback("تعذر إكمال العملية: "+(err.message||"خطأ غير معروف")+". تحقق من إعداد Storage وسياساته.",true);
    }finally{$("attachmentsSave").disabled=false;}
  });
  function close(){if($("attachmentsDialog").open)$("attachmentsDialog").close();}
  $("attachmentsClose").addEventListener("click",close);$("attachmentsCancel").addEventListener("click",close);
})();