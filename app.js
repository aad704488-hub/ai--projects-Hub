(() => {
  "use strict";
  const KEY = "ai-projects-hub-v1";
  let storageKey = KEY + ":guest";
  window.AIHUB_STORAGE_KEY = storageKey;
  const labels = {idea:"فكرة",active:"قيد التنفيذ",paused:"متوقف",completed:"مكتمل"};
  const symbols = {"مواقع ويب":"⌘","تطبيقات":"▣","ذكاء اصطناعي":"✧","بوتات وأتمتة":"⌁","محتوى رقمي":"▤","أخرى":"◇"};
  const $ = id => document.getElementById(id);
  let projects = loadProjects();
  let currentView = "all";
  let draftTasks = [];
  let authUser = null;
  let supabaseClient = null;
  let syncInProgress = false;
  let syncPending = false;
  let cloudReady = false;

  function loadProjects(){
    try { const data = JSON.parse(localStorage.getItem(storageKey) || "[]"); return Array.isArray(data) ? data : []; }
    catch { return []; }
  }
  function switchStorageScope(user){
    storageKey = user ? KEY + ":user:" + user.id : KEY + ":guest";
    window.AIHUB_STORAGE_KEY = storageKey;
    projects = loadProjects();
    render();
  }
  function persist(){
    localStorage.setItem(storageKey, JSON.stringify(projects));
    if(authUser && cloudReady) syncAllProjects().catch(error=>setAuthStatus("تم الحفظ محلياً؛ تعذرت المزامنة الآن. ستتم المحاولة عند الاتصال مجدداً.", true));
  }
  function setAuthStatus(message, isError=false){
    const el=$("authStatus"); if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  function updateAuthUI(){
    $("authTitle").textContent=authUser ? "الحساب متصل" : "المزامنة السحابية";
    $("authControls").hidden=Boolean(authUser);
    $("signOutBtn").hidden=!authUser;
    $("accountPanel").hidden=!authUser;
    if(!authUser) $("adminPanel").hidden=true;
    if(authUser){
      $("profileEmail").value=authUser.email||"";
      setAuthStatus("تم تسجيل الدخول: "+authUser.email+" — مزامنة المشاريع مفعّلة.");
    }
  }
  function setAccountFeedback(message,isError=false){
    const el=$("accountFeedback");el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  async function loadAccountProfile(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.from("profiles").select("full_name,role").eq("id",authUser.id).maybeSingle();
    if(error){setAccountFeedback("تعذر تحميل الملف الشخصي. تأكد من تنفيذ تحديث قاعدة البيانات: "+error.message,true);return;}
    $("profileName").value=data?.full_name||authUser.user_metadata?.full_name||"";
    const isAdmin=data?.role==="admin";
    $("accountRole").textContent=isAdmin?"مدير":"مستخدم";
    $("adminPanel").hidden=!isAdmin;
    if(isAdmin) loadAdminUsers().catch(e=>setAdminFeedback("تعذر تحميل المستخدمين: "+e.message,true));
  }
  function setAdminFeedback(message,isError=false){
    const el=$("adminFeedback");el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  async function loadAdminUsers(){
    if(!authUser||!supabaseClient)return;
    setAdminFeedback("جارٍ تحميل الحسابات...");
    const {data,error}=await supabaseClient.rpc("admin_list_users");
    if(error)throw error;
    const rows=Array.isArray(data)?data:[];
    $("adminUsersBody").innerHTML=rows.length?rows.map(user=>{
      const own=user.id===authUser.id;
      const date=user.created_at?new Date(user.created_at).toLocaleDateString("ar-DZ"):"—";
      return '<tr><td>'+escapeHTML(user.email||"—")+'</td><td>'+escapeHTML(user.full_name||"—")+'</td><td><span class="role-chip">'+(user.role==="admin"?"مدير":"مستخدم")+'</span></td><td>'+escapeHTML(date)+'</td><td><select data-admin-role="'+escapeHTML(user.id)+'" aria-label="دور الحساب" '+(own?'disabled':'')+'><option value="user" '+(user.role==="user"?"selected":"")+'>مستخدم</option><option value="admin" '+(user.role==="admin"?"selected":"")+'>مدير</option></select><button class="btn btn-ghost admin-save-role" data-admin-save="'+escapeHTML(user.id)+'" type="button" '+(own?'disabled':'')+'>حفظ</button></td></tr>';
    }).join(""):'<tr><td colspan="5">لا توجد حسابات لعرضها.</td></tr>';
    setAdminFeedback("عدد الحسابات: "+rows.length+". لا يمكن تغيير دور حساب المدير الحالي من هذه الشاشة.");
  }
  async function updateUserRole(userId){
    const select=document.querySelector('[data-admin-role="'+CSS.escape(userId)+'"]');
    if(!select)return;
    const {error}=await supabaseClient.rpc("admin_set_user_role",{p_target_user_id:userId,p_new_role:select.value});
    if(error)throw error;
    setAdminFeedback("تم تحديث دور الحساب.");
    await loadAdminUsers();
  }
  async function saveAccountProfile(){
    const fullName=$("profileName").value.trim();
    if(fullName.length>80){setAccountFeedback("الاسم طويل جداً.",true);return;}
    const {error}=await supabaseClient.from("profiles").update({full_name:fullName}).eq("id",authUser.id);
    if(error){setAccountFeedback("تعذر حفظ الاسم: "+error.message,true);return;}
    setAccountFeedback("تم حفظ الاسم.");
  }
  async function changeAccountEmail(){
    const email=$("newEmail").value.trim();
    if(!email||!email.includes("@")){setAccountFeedback("أدخل بريداً إلكترونياً صحيحاً.",true);return;}
    const {error}=await supabaseClient.auth.updateUser({email});
    if(error){setAccountFeedback("تعذر تحديث البريد: "+error.message,true);return;}
    $("newEmail").value="";
    setAccountFeedback("أُرسل طلب تأكيد البريد الجديد إذا كان التأكيد مطلوباً. تحقق من صندوق الوارد.");
  }
  async function changeAccountPassword(){
    const password=$("newPassword").value;
    if(password.length<8){setAccountFeedback("كلمة المرور يجب أن تتكون من 8 أحرف على الأقل.",true);return;}
    const {error}=await supabaseClient.auth.updateUser({password});
    if(error){setAccountFeedback("تعذر تحديث كلمة المرور: "+error.message,true);return;}
    $("newPassword").value="";
    setAccountFeedback("تم تحديث كلمة المرور بنجاح.");
  }
  async function sendPasswordReset(){
    if(!authUser?.email)return;
    const {error}=await supabaseClient.auth.resetPasswordForEmail(authUser.email);
    if(error){setAccountFeedback("تعذر إرسال رابط الاستعادة: "+error.message,true);return;}
    setAccountFeedback("تم طلب إرسال رابط إعادة التعيين إلى "+authUser.email+".");
  }
  async function syncOneProject(project, owner=authUser){
    if(!owner || !supabaseClient || !authUser || authUser.id!==owner.id) return;
    const {data:rows,error:findError}=await supabaseClient.from("projects").select("id").eq("user_id",owner.id).filter("data->>id","eq",String(project.id)).limit(1);
    if(findError) throw findError;
    if(!authUser || authUser.id!==owner.id) return;
    if(rows && rows.length){
      const {error}=await supabaseClient.from("projects").update({data:project,updated_at:new Date().toISOString()}).eq("id",rows[0].id).eq("user_id",owner.id);
      if(error) throw error;
    } else {
      const {error}=await supabaseClient.from("projects").insert({user_id:owner.id,data:project});
      if(error) throw error;
    }
  }
  async function syncAllProjects(){
    if(!authUser || !supabaseClient || !cloudReady) return;
    if(syncInProgress){syncPending=true;return;}
    const owner=authUser;
    const snapshot=projects.slice();
    syncInProgress=true;
    try{
      const {data:cloudRows,error}=await supabaseClient.from("projects").select("id,data").eq("user_id",owner.id);
      if(error) throw error;
      if(!authUser || authUser.id!==owner.id) return;
      const localIds=new Set(snapshot.map(p=>String(p.id)));
      const removed=(cloudRows||[]).filter(row=>row.data && !localIds.has(String(row.data.id))).map(row=>row.id);
      if(removed.length){
        const {error:deleteError}=await supabaseClient.from("projects").delete().eq("user_id",owner.id).in("id",removed);
        if(deleteError) throw deleteError;
      }
      for(const project of snapshot){
        if(!authUser || authUser.id!==owner.id) return;
        await syncOneProject(project,owner);
      }
      if(authUser && authUser.id===owner.id) setAuthStatus("تمت مزامنة "+snapshot.length+" مشروعاً مع حسابك.");
    } finally {
      syncInProgress=false;
      if(syncPending){
        syncPending=false;
        if(authUser && cloudReady) Promise.resolve().then(()=>syncAllProjects()).catch(error=>setAuthStatus("تعذرت إعادة المزامنة: "+(error.message||"خطأ اتصال"),true));
      }
    }
  }
  async function loadAccountProjects(user){
    const {data:rows,error}=await supabaseClient.from("projects").select("data").eq("user_id",user.id);
    if(error) throw error;
    if(!authUser || authUser.id!==user.id) return;
    const local=loadProjects();
    const combined=new Map();
    for(const row of (rows||[])) if(row.data && typeof row.data.id==="string") combined.set(row.data.id,row.data);
    for(const item of local){
      const cloud=combined.get(item.id);
      if(!cloud || String(item.updatedAt||"")>=String(cloud.updatedAt||"")) combined.set(item.id,item);
    }
    if(!authUser || authUser.id!==user.id) return;
    projects=[...combined.values()];
    localStorage.setItem(storageKey,JSON.stringify(projects));
    for(const project of projects){
      if(!authUser || authUser.id!==user.id) return;
      await syncOneProject(project,user);
    }
    if(!authUser || authUser.id!==user.id) return;
    cloudReady=true;
    await syncAllProjects();
    if(!authUser || authUser.id!==user.id) return;
    render();
    setAuthStatus("تم تحميل ودمج مشاريعك ومزامنة "+projects.length+" مشروعاً.");
  }
  async function initializeCloud(){
    const cfg=window.SUPABASE_CONFIG;
    if(!window.supabase || !cfg || !cfg.url || !cfg.publishableKey){setAuthStatus("إعداد Supabase غير مكتمل. تحقق من ملف supabase-config.js.",true);return;}
    supabaseClient=window.supabase.createClient(cfg.url,cfg.publishableKey);
    const {data,error}=await supabaseClient.auth.getSession();
    if(error){setAuthStatus("تعذر التحقق من جلسة الحساب.",true);return;}
    authUser=data.session?.user||null;
    switchStorageScope(authUser);
    cloudReady=false;
    updateAuthUI();
    if(authUser){try{await loadAccountProfile();await loadAccountProjects(authUser);}catch(e){cloudReady=false;setAuthStatus("تعذر تحميل بيانات الحساب: "+(e.message||"خطأ اتصال"),true);}}
    supabaseClient.auth.onAuthStateChange((_event,session)=>{
      Promise.resolve().then(async()=>{
        authUser=session?.user||null;
        switchStorageScope(authUser);
        cloudReady=false; updateAuthUI();
        if(authUser){try{await loadAccountProfile();await loadAccountProjects(authUser);}catch(e){cloudReady=false;setAuthStatus("تعذر تحميل بيانات الحساب: "+(e.message||"خطأ اتصال"),true);}}
        else setAuthStatus("تم تسجيل الخروج. مشاريع هذا المتصفح ما زالت محفوظة محلياً.");
      });
    });
  }
  async function signIn(){
    const email=$("authEmail").value.trim(),password=$("authPassword").value;
    if(!email||!password){setAuthStatus("أدخل البريد الإلكتروني وكلمة المرور.",true);return;}
    const {error}=await supabaseClient.auth.signInWithPassword({email,password});
    if(error) setAuthStatus(error.message,true);
  }
  async function signUp(){
    const email=$("authEmail").value.trim(),password=$("authPassword").value;
    if(!email||password.length<6){setAuthStatus("أدخل بريداً صحيحاً وكلمة مرور من 6 أحرف على الأقل.",true);return;}
    const {data,error}=await supabaseClient.auth.signUp({email,password});
    if(error) setAuthStatus(error.message,true);
    else if(!data.session) setAuthStatus("تم إنشاء الحساب. تحقق من بريدك الإلكتروني لتأكيد التسجيل ثم سجّل الدخول.");
  }
  function escapeHTML(value=""){ return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
  function safeUrl(value=""){
    try { const url = new URL(value); return ["http:","https:"].includes(url.protocol) ? url.href : ""; }
    catch { return ""; }
  }

  function renderReports(){
    const total=projects.length;
    const average=total?Math.round(projects.reduce((sum,p)=>sum+Math.max(0,Math.min(100,Number(p.progress)||0)),0)/total):0;
    const tasks=projects.flatMap(p=>Array.isArray(p.tasks)?p.tasks:[]);
    const done=tasks.filter(t=>t.done).length;
    const dated=projects.filter(p=>p.dueDate && p.status!=="completed");
    const today=new Date(); today.setHours(0,0,0,0);
    const overdue=dated.filter(p=>new Date(p.dueDate+"T00:00:00")<today).length;
    $("averageProgress").textContent=average+"%";
    $("averageProgressBar").style.width=average+"%";
    $("completedTasks").textContent=done+" / "+tasks.length;
    $("taskCompletionRate").textContent=(tasks.length?Math.round(done/tasks.length*100):0)+"% من المهام";
    $("projectsWithDates").textContent=projects.filter(p=>Boolean(p.dueDate)).length;
    $("overdueProjects").textContent=overdue+" مشروع متأخر";
    const statusItems=[["قيد التنفيذ","active","#438bd0"],["مكتملة","completed","#35a477"],["متوقفة","paused","#dc9847"],["أفكار","idea","#929cad"]];
    $("statusReport").innerHTML=statusItems.map(([label,key,color])=>{
      const count=projects.filter(p=>p.status===key).length;
      const width=total?Math.round(count/total*100):0;
      return '<div class="report-bar-row"><div><span>'+label+'</span><b>'+count+'</b></div><div class="report-bar-track"><span style="width:'+width+'%;background:'+color+'"></span></div></div>';
    }).join("");
    const categories=[...new Set(projects.map(p=>p.category||"أخرى"))].sort((a,b)=>a.localeCompare(b,"ar"));
    $("categoryReport").innerHTML=categories.length?categories.map((label,index)=>{
      const count=projects.filter(p=>(p.category||"أخرى")===label).length;
      const width=total?Math.round(count/total*100):0;
      return '<div class="report-bar-row"><div><span>'+escapeHTML(label)+'</span><b>'+count+'</b></div><div class="report-bar-track"><span style="width:'+width+'%;background:hsl('+(250+index*37)%360+' 55% 65%)"></span></div></div>';
    }).join(""):'<p class="report-empty">أضف مشروعاً لعرض التوزيع حسب المجال.</p>';
  }

  function renderDeadlines(){
    const today = new Date();
    today.setHours(0,0,0,0);
    const limit = new Date(today);
    limit.setDate(limit.getDate()+7);
    const items = projects.filter(p=>p.dueDate && p.status!=="completed").map(p=>{
      const due = new Date(p.dueDate+"T00:00:00");
      return {project:p,due,days:Math.round((due-today)/86400000)};
    }).filter(x=>x.days<=7).sort((a,b)=>a.days-b.days);
    $("deadlineCount").textContent = items.length+" تنبيه";
    $("deadlineList").innerHTML = items.length ? items.map(x=>{
      const label = x.days<0 ? "متأخر "+Math.abs(x.days)+" يوم" : x.days===0 ? "موعده اليوم" : "بعد "+x.days+" أيام";
      const cls = x.days<0 ? "deadline-late" : x.days===0 ? "deadline-today" : "deadline-soon";
      return '<button class="deadline-item '+cls+'" type="button" data-deadline-edit="'+escapeHTML(x.project.id)+'"><span class="deadline-dot"></span><span class="deadline-name">'+escapeHTML(x.project.name)+'</span><span class="deadline-date">'+escapeHTML(x.project.dueDate)+'</span><b>'+label+'</b></button>';
    }).join("") : '<div class="deadline-empty">لا توجد مواعيد عاجلة خلال الأيام السبعة القادمة.</div>';
  }
  function render(){
    $("totalCount").textContent = projects.length;
    $("activeCount").textContent = projects.filter(p=>p.status==="active").length;
    $("completedCount").textContent = projects.filter(p=>p.status==="completed").length;
    $("pausedCount").textContent = projects.filter(p=>p.status==="paused").length;
    renderDeadlines();
    renderReports();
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
        <div class="card-top"><span class="project-symbol">${symbols[p.category]||"◇"}</span><span class="status status-${escapeHTML(p.status)}">${labels[p.status]||"فكرة"}</span></div>
        <h3>${escapeHTML(p.name)}</h3><span class="project-category">${escapeHTML(p.category)}</span>
        <p class="project-description">${escapeHTML(p.description||"لا يوجد وصف لهذا المشروع بعد.")}</p>
        <div class="task-summary">${Array.isArray(p.tasks)?p.tasks.filter(t=>t.done).length:0} / ${Array.isArray(p.tasks)?p.tasks.length:0} مهام مكتملة</div>
        ${Array.isArray(p.tasks)&&p.tasks.length?'<details class="card-task-details"><summary>عرض قائمة المهام</summary><div class="card-task-list">'+p.tasks.map(t=>'<label class="card-task-item"><input type="checkbox" data-card-task="'+escapeHTML(t.id)+'" data-project-id="'+escapeHTML(p.id)+'" '+(t.done?'checked':'')+'><span class="'+(t.done?'task-done':'')+'">'+escapeHTML(t.title)+'</span></label>').join('')+'</div></details>':''}
        <div class="progress-meta"><span>نسبة الإنجاز</span><b>${Math.max(0,Math.min(100,Number(p.progress)||0))}%</b></div>
        <div class="progress-track"><span style="width:${Math.max(0,Math.min(100,Number(p.progress)||0))}%"></span></div>
        <div class="project-meta"><span class="priority priority-${escapeHTML(p.priority||"medium")}">الأولوية: ${({low:"منخفضة",medium:"متوسطة",high:"عالية",urgent:"عاجلة"}[p.priority||"medium"]||"متوسطة")}</span>${p.dueDate?("<span>الموعد: "+escapeHTML(p.dueDate)+"</span>"):""}</div>
        <div class="card-bottom"><div class="card-links">${github?'<a href="'+github+'" target="_blank" rel="noopener noreferrer">GitHub ↗</a>':""}${website?'<a href="'+website+'" target="_blank" rel="noopener noreferrer">الموقع ↗</a>':""}</div>
        <div class="card-actions"><button class="icon-btn" data-attachments="${escapeHTML(p.id)}" title="المرفقات" aria-label="مرفقات المشروع">📎</button><button class="icon-btn" data-edit="${escapeHTML(p.id)}" title="تعديل" aria-label="تعديل المشروع">✎</button><button class="icon-btn" data-delete="${escapeHTML(p.id)}" title="حذف" aria-label="حذف المشروع">⌫</button></div></div>
      </article>`;
    }).join("");
    $("emptyState").hidden = filtered.length !== 0;
    $("projectsGrid").hidden = filtered.length === 0;
  }
  function renderTaskEditor(){
    $("taskCount").textContent = draftTasks.length+" مهمة";
    $("taskEditorList").innerHTML = draftTasks.length ? draftTasks.map(task=>
      '<label class="task-edit-item"><input type="checkbox" data-task-toggle="'+escapeHTML(task.id)+'" '+(task.done?"checked":"")+'><span class="'+(task.done?"task-done":"")+'">'+escapeHTML(task.title)+'</span><button type="button" data-task-remove="'+escapeHTML(task.id)+'" aria-label="حذف المهمة">×</button></label>'
    ).join("") : '<p class="task-empty">لا توجد مهام فرعية.</p>';
  }
  function openDialog(project){
    $("projectForm").reset();
    $("projectId").value = project?.id || "";
    $("dialogTitle").textContent = project ? "تعديل المشروع" : "إضافة مشروع جديد";
    $("projectName").value = project?.name || "";
    $("projectCategory").value = project?.category || "مواقع ويب";
    $("projectStatus").value = project?.status || "idea";
    $("projectDescription").value = project?.description || "";
    $("projectPriority").value = project?.priority || "medium";
    $("projectProgress").value = Number.isFinite(project?.progress) ? project.progress : 0;
    $("projectDueDate").value = project?.dueDate || "";
    $("projectGithub").value = project?.github || "";
    $("projectWebsite").value = project?.website || "";
    draftTasks = Array.isArray(project?.tasks) ? project.tasks.map(t=>({id:String(t.id||Date.now()+Math.random()),title:String(t.title||""),done:Boolean(t.done)})) : [];
    renderTaskEditor();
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
    const progressValue = Number($("projectProgress").value);
    if (!Number.isFinite(progressValue) || progressValue < 0 || progressValue > 100) { alert("نسبة الإنجاز يجب أن تكون بين 0 و100."); $("projectProgress").focus(); return; }
    const project = {id,name,category:$("projectCategory").value,status:$("projectStatus").value,description:$("projectDescription").value.trim(),priority:$("projectPriority").value,progress:progressValue,dueDate:$("projectDueDate").value,tasks:draftTasks,github:githubRaw,website:websiteRaw,attachments:Array.isArray(old?.attachments)?old.attachments:[],createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
    projects = old ? projects.map(p=>p.id===id?project:p) : [project,...projects];
    persist(); closeDialog(); render();
  });
  $("deadlineList").addEventListener("click",event=>{
    const button=event.target.closest("[data-deadline-edit]");
    if(button){const p=projects.find(x=>x.id===button.dataset.deadlineEdit);if(p)openDialog(p);}
  });
  $("addTaskBtn").addEventListener("click",()=>{
    const title=$("newTaskInput").value.trim();
    if(!title)return;
    draftTasks.push({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()),title,done:false});
    $("newTaskInput").value="";
    renderTaskEditor();
    $("newTaskInput").focus();
  });
  $("newTaskInput").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();$("addTaskBtn").click();}});
  $("taskEditorList").addEventListener("change",event=>{
    const input=event.target.closest("[data-task-toggle]");
    if(input){const task=draftTasks.find(t=>t.id===input.dataset.taskToggle);if(task)task.done=input.checked;renderTaskEditor();}
  });
  $("taskEditorList").addEventListener("click",event=>{
    const button=event.target.closest("[data-task-remove]");
    if(button){draftTasks=draftTasks.filter(t=>t.id!==button.dataset.taskRemove);renderTaskEditor();}
  });
  $("projectsGrid").addEventListener("change",event=>{
    const input=event.target.closest("[data-card-task]");
    if(!input)return;
    const project=projects.find(p=>p.id===input.dataset.projectId);
    const task=project&&Array.isArray(project.tasks)?project.tasks.find(t=>String(t.id)===input.dataset.cardTask):null;
    if(!task)return;
    task.done=input.checked;
    project.updatedAt=new Date().toISOString();
    persist();
    render();
  });
  $("projectsGrid").addEventListener("click",async event=>{
    const edit = event.target.closest("[data-edit]");
    const del = event.target.closest("[data-delete]");
    if(edit){ const p=projects.find(x=>x.id===edit.dataset.edit); if(p) openDialog(p); }
    if(del){
      const p=projects.find(x=>x.id===del.dataset.delete);
      if(!p || !confirm('هل تريد حذف المشروع "'+p.name+'"? لا يمكن التراجع عن هذا الإجراء.')) return;
      const ownerFolder=authUser ? authUser.id+"/"+p.id+"/" : null;
      const paths=ownerFolder&&Array.isArray(p.attachments)?p.attachments.map(a=>a&&a.path).filter(path=>typeof path==="string"&&path.startsWith(ownerFolder)):[];
      if(authUser && supabaseClient && paths.length){
        const {error}=await supabaseClient.storage.from("project-attachments").remove(paths);
        if(error){setAuthStatus("تعذر حذف مرفقات المشروع؛ لم يُحذف المشروع. "+error.message,true);return;}
      }
      projects=projects.filter(x=>x.id!==p.id);
      persist();
      render();
    }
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
  const importInput=$("importInput");
  $("importBtn").addEventListener("click",()=>importInput.click());
  importInput.addEventListener("change",async()=>{
    const file=importInput.files?.[0]; if(!file)return;
    try{
      const data=JSON.parse(await file.text()); const incoming=Array.isArray(data)?data:data.projects;
      if(!Array.isArray(incoming)||!incoming.every(p=>p&&typeof p.name==="string"&&typeof p.id==="string"))throw new Error("invalid");
      if(confirm("سيتم استبدال قائمة المشاريع الحالية بالنسخة المستوردة. هل تريد المتابعة؟")){
        projects=incoming.map(p=>({...p,status:labels[p.status]?p.status:"idea",category:typeof p.category==="string"?p.category:"أخرى",priority:["low","medium","high","urgent"].includes(p.priority)?p.priority:"medium",progress:Math.max(0,Math.min(100,Number(p.progress)||0)),dueDate:typeof p.dueDate==="string"?p.dueDate:"",tasks:Array.isArray(p.tasks)?p.tasks.filter(t=>t&&typeof t.title==="string").map(t=>({id:String(t.id||Date.now()),title:t.title,done:Boolean(t.done)})):[]}));persist();render();
      }
    }catch{alert("تعذر استيراد الملف. تأكد أنه نسخة احتياطية صحيحة من AI Projects Hub.");}
    importInput.value="";
  });
  $("signInBtn").addEventListener("click",()=>signIn().catch(e=>setAuthStatus(e.message,true)));
  $("signUpBtn").addEventListener("click",()=>signUp().catch(e=>setAuthStatus(e.message,true)));
  $("saveProfileBtn").addEventListener("click",()=>saveAccountProfile().catch(e=>setAccountFeedback(e.message,true)));
  $("refreshUsersBtn").addEventListener("click",()=>loadAdminUsers().catch(e=>setAdminFeedback(e.message,true)));
  $("adminUsersBody").addEventListener("click",event=>{
    const button=event.target.closest("[data-admin-save]");
    if(button)updateUserRole(button.dataset.adminSave).catch(e=>setAdminFeedback("تعذر تغيير الدور: "+e.message,true));
  });
  $("changeEmailBtn").addEventListener("click",()=>changeAccountEmail().catch(e=>setAccountFeedback(e.message,true)));
  $("changePasswordBtn").addEventListener("click",()=>changeAccountPassword().catch(e=>setAccountFeedback(e.message,true)));
  $("resetPasswordBtn").addEventListener("click",()=>sendPasswordReset().catch(e=>setAccountFeedback(e.message,true)));
  $("signOutBtn").addEventListener("click",async()=>{const {error}=await supabaseClient.auth.signOut();if(error)setAuthStatus(error.message,true);});
  window.addEventListener("aihub:projects-updated",()=>{projects=loadProjects();render();});
  render();
  initializeCloud().catch(e=>setAuthStatus("تعذر الاتصال بـ Supabase: "+(e.message||"خطأ غير متوقع"),true));
})();