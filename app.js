(() => {
  "use strict";
  const KEY = "ai-projects-hub-v1";
  const labels = {idea:"فكرة",active:"قيد التنفيذ",paused:"متوقف",completed:"مكتمل"};
  const symbols = {"مواقع ويب":"⌘","تطبيقات":"▣","ذكاء اصطناعي":"✧","بوتات وأتمتة":"⌁","محتوى رقمي":"▤","أخرى":"◇"};
  const $ = id => document.getElementById(id);
  let projects = loadProjects();
  let currentView = "all";

  function loadProjects(){
    try { const data = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(data) ? data : []; }
    catch { return []; }
  }
  function persist(){ localStorage.setItem(KEY, JSON.stringify(projects)); }
  function escapeHTML(value=""){ return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
  function safeUrl(value=""){
    try { const url = new URL(value); return ["http:","https:"].includes(url.protocol) ? url.href : ""; }
    catch { return ""; }
  }
  function render(){
    $("totalCount").textContent = projects.length;
    $("activeCount").textContent = projects.filter(p=>p.status==="active").length;
    $("completedCount").textContent = projects.filter(p=>p.status==="completed").length;
    $("pausedCount").textContent = projects.filter(p=>p.status==="paused").length;
    const query = $("searchInput").value.trim().toLocaleLowerCase();
    const category = $("categoryFilter").value;
    const status = $("statusFilter").value;
    const viewStatus = currentView==="all" ? "all" : currentView;
    const filtered = projects.filter(p => {
      const haystack = [p.name,p.description,p.category].join(" ").toLocaleLowerCase();
      return (!query || haystack.includes(query)) && (category==="all" || p.category===category) && (status==="all" || p.status===status) && (viewStatus==="all" || p.status===viewStatus);
    }).sort((a,b)=>(b.updatedAt||"").localeCompare(a.updatedAt||""));
    $("visibleCount").textContent = filtered.length + " مشروع";
    $("projectsGrid").innerHTML = filtered.map(p => {
      const github = safeUrl(p.github), website = safeUrl(p.website);
      return `<article class="project-card">
        <div class="card-top"><span class="project-symbol">${symbols[p.category]||"◇"}</span><span class="status status-${p.status}">${labels[p.status]||"فكرة"}</span></div>
        <h3>${escapeHTML(p.name)}</h3><span class="project-category">${escapeHTML(p.category)}</span>
        <p class="project-description">${escapeHTML(p.description||"لا يوجد وصف لهذا المشروع بعد.")}</p>
        <div class="card-bottom"><div class="card-links">${github?'<a href="'+github+'" target="_blank" rel="noopener noreferrer">GitHub ↗</a>':""}${website?'<a href="'+website+'" target="_blank" rel="noopener noreferrer">الموقع ↗</a>':""}</div>
        <div class="card-actions"><button class="icon-btn" data-edit="${p.id}" title="تعديل" aria-label="تعديل المشروع">✎</button><button class="icon-btn" data-delete="${p.id}" title="حذف" aria-label="حذف المشروع">⌫</button></div></div>
      </article>`;
    }).join("");
    $("emptyState").hidden = filtered.length !== 0;
    $("projectsGrid").hidden = filtered.length === 0;
  }
  function openDialog(project){
    $("projectForm").reset();
    $("projectId").value = project?.id || "";
    $("dialogTitle").textContent = project ? "تعديل المشروع" : "إضافة مشروع جديد";
    $("projectName").value = project?.name || "";
    $("projectCategory").value = project?.category || "مواقع ويب";
    $("projectStatus").value = project?.status || "idea";
    $("projectDescription").value = project?.description || "";
    $("projectGithub").value = project?.github || "";
    $("projectWebsite").value = project?.website || "";
    $("projectDialog").showModal();
    $("projectName").focus();
  }
  function closeDialog(){ $("projectDialog").close(); }
  $("addProjectBtn").addEventListener("click",()=>openDialog());
  $("emptyAddBtn").addEventListener("click",()=>openDialog());
  $("closeDialog").addEventListener("click",closeDialog);
  $("cancelDialog").addEventListener("click",closeDialog);
  $("projectForm").addEventListener("submit",event=>{
    event.preventDefault();
    const id = $("projectId").value || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    const name = $("projectName").value.trim();
    const githubRaw = $("projectGithub").value.trim();
    const websiteRaw = $("projectWebsite").value.trim();
    if(!name){ $("projectName").focus(); return; }
    if(githubRaw && !safeUrl(githubRaw)){ alert("يرجى إدخال رابط GitHub صحيح يبدأ بـ https://"); return; }
    if(websiteRaw && !safeUrl(websiteRaw)){ alert("يرجى إدخال رابط موقع صحيح يبدأ بـ https://"); return; }
    const old = projects.find(p=>p.id===id);
    const project = {id,name,category:$("projectCategory").value,status:$("projectStatus").value,description:$("projectDescription").value.trim(),github:githubRaw,website:websiteRaw,createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
    projects = old ? projects.map(p=>p.id===id?project:p) : [project,...projects];
    persist(); closeDialog(); render();
  });
  $("projectsGrid").addEventListener("click",event=>{
    const edit = event.target.closest("[data-edit]");
    const del = event.target.closest("[data-delete]");
    if(edit){ const p=projects.find(x=>x.id===edit.dataset.edit); if(p) openDialog(p); }
    if(del){ const p=projects.find(x=>x.id===del.dataset.delete); if(p && confirm('هل تريد حذف المشروع "'+p.name+'"? لا يمكن التراجع عن هذا الإجراء.')){ projects=projects.filter(x=>x.id!==p.id); persist(); render(); } }
  });
  ["searchInput","categoryFilter","statusFilter"].forEach(id=>$(id).addEventListener(id==="searchInput"?"input":"change",render));
  document.querySelectorAll(".nav-item").forEach(button=>button.addEventListener("click",()=>{
    currentView=button.dataset.view;
    document.querySelectorAll(".nav-item").forEach(b=>b.classList.toggle("active",b===button));
    $("pageTitle").textContent=({all:"كل المشاريع",active:"قيد التنفيذ",completed:"المشاريع المكتملة",paused:"المشاريع المتوقفة"})[currentView];
    $("statusFilter").value="all"; render();
  }));
  $("exportBtn").addEventListener("click",()=>{
    const payload={app:"AI Projects Hub",version:1,exportedAt:new Date().toISOString(),projects};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a");
    a.href=url; a.download="ai-projects-backup-"+new Date().toISOString().slice(0,10)+".json"; a.click();
    URL.revokeObjectURL(url);
  });
  // Import is intentionally available through the file picker shortcut in the browser console-free UI.
  const importInput=$("importInput");
  $("exportBtn").addEventListener("contextmenu",event=>{event.preventDefault();importInput.click();});
  importInput.addEventListener("change",async()=>{
    const file=importInput.files?.[0]; if(!file)return;
    try{
      const data=JSON.parse(await file.text()); const incoming=Array.isArray(data)?data:data.projects;
      if(!Array.isArray(incoming)||!incoming.every(p=>p&&typeof p.name==="string"&&typeof p.id==="string"))throw new Error("invalid");
      if(confirm("سيتم استبدال قائمة المشاريع الحالية بالنسخة المستوردة. هل تريد المتابعة؟")){
        projects=incoming.map(p=>({...p,status:labels[p.status]?p.status:"idea",category:typeof p.category==="string"?p.category:"أخرى"}));persist();render();
      }
    }catch{alert("تعذر استيراد الملف. تأكد أنه نسخة احتياطية صحيحة من AI Projects Hub.");}
    importInput.value="";
  });
  render();
})();