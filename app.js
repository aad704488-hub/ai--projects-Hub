(() => {
  "use strict";
  const KEY = "ai-projects-hub-v1";
  let storageKey = KEY + ":guest";
  window.AIHUB_STORAGE_KEY = storageKey;
  const labels = {idea:"فكرة",active:"قيد التنفيذ",paused:"متوقف",completed:"مكتمل"};
  const symbols = {"مواقع ويب":"⌘","تطبيقات":"▣","ذكاء اصطناعي":"✧","بوتات وأتمتة":"⌁","محتوى رقمي":"▤","أخرى":"◇"};
  const $ = id => document.getElementById(id);
  let projects = loadProjects();
  let deletedProjects = loadDeletedProjects();
  let syncConflicts = loadSyncConflicts();
  let currentView = "all";
  let draftTasks = [];
  let authUser = null;
  let supabaseClient = null;
  const syncArchiveRestorePreviews = new Map();
  let syncArchiveRestoreInProgress = false;
  let syncInProgress = false;
  let syncOwnerEpoch = 0;
  let syncPending = false;
  let syncRetryTimer = null;
  let syncRetryAttempt = 0;
  let syncRetryOwnerId = null;
  let syncRetryDelayMs = 0;
  const SYNC_RETRY_MAX_ATTEMPTS = 5;
  let syncHealthState = "idle";
  let syncQueueTimer=null;
  let syncQueueRevision=0;
  const SYNC_QUEUE_DEBOUNCE_MS=800;
  function syncQueueStorageKey(ownerId=authUser?.id){return KEY+":pending-sync-queue:"+ownerId;}
  function inspectSyncQueue(ownerId=authUser?.id){
    if(!ownerId)return {queue:[],corrupt:false,invalidCount:0,duplicateCount:0,orphanCount:0};
    try{
      const stored=localStorage.getItem(syncQueueStorageKey(ownerId));
      if(stored===null||stored==="")return {queue:[],corrupt:false,invalidCount:0,duplicateCount:0,orphanCount:0};
      const parsed=JSON.parse(stored);
      if(!Array.isArray(parsed))return {queue:[],corrupt:true,invalidCount:1,duplicateCount:0,orphanCount:0};
      const seen=new Set(),queue=[];let invalidCount=0,duplicateCount=0;
      for(const value of parsed){
        if(typeof value!=="string"||!value.trim()){invalidCount++;continue;}
        const id=value.trim();
        if(seen.has(id)){duplicateCount++;continue;}
        seen.add(id);queue.push(id);
      }
      const localIds=new Set([...(projects||[]),...(deletedProjects||[]).map(item=>({id:item.id}))].map(item=>String(item?.id||"")));
      const orphanCount=queue.filter(id=>!localIds.has(id)).length;
      return {queue:queue.slice(-200),corrupt:false,invalidCount,duplicateCount,orphanCount};
    }catch{return {queue:[],corrupt:true,invalidCount:1,duplicateCount:0,orphanCount:0};}
  }
  function readSyncQueue(ownerId=authUser?.id){return inspectSyncQueue(ownerId).queue;}
  function renderSyncQueue(){
    const count=$("syncQueueCount"),state=$("syncQueueState");if(!count||!state)return;
    const diagnostics=inspectSyncQueue(),queue=diagnostics.queue;
    const retryOwnerMatches=Boolean(authUser&&syncRetryOwnerId===authUser.id),retryStopped=retryOwnerMatches&&syncRetryAttempt>=SYNC_RETRY_MAX_ATTEMPTS,retryScheduled=retryOwnerMatches&&Boolean(syncRetryTimer);
    count.textContent=String(queue.length);
    const integrityWarning=diagnostics.corrupt?"تحذير: تعذرت قراءة قائمة المزامنة؛ لم تُحذف بياناتها المحفوظة.":diagnostics.invalidCount?"تحذير: توجد "+diagnostics.invalidCount+" عناصر غير صالحة في قائمة المزامنة؛ لم تُحذف تلقائياً.":diagnostics.orphanCount?"تنبيه: توجد "+diagnostics.orphanCount+" مراجع مشاريع غير موجودة محلياً؛ راجعها قبل أي تنظيف.":"";
    state.textContent=integrityWarning||(!authUser?"سجّل الدخول لتفعيل المزامنة":!navigator.onLine?"محفوظة محلياً — بانتظار الإنترنت":syncInProgress?"جارٍ فحص التغييرات ومزامنتها…":retryStopped?"توقفت المحاولات التلقائية بعد "+SYNC_RETRY_MAX_ATTEMPTS+" محاولات؛ أعد المحاولة يدوياً":retryScheduled?"إعادة المحاولة مجدولة ("+syncRetryAttempt+"/"+SYNC_RETRY_MAX_ATTEMPTS+")":queue.length?"بانتظار الإرسال السحابي":"لا توجد تغييرات معلّقة");
  }
  let syncQueueReviewToken=0;
  function syncQueueReviewHistoryStorageKey(){return storageKey+":sync-queue-review-history";}
  function readSyncQueueReviewHistory(ownerId=authUser?.id){
    if(!ownerId)return [];
    try{
      const parsed=JSON.parse(localStorage.getItem(syncQueueReviewHistoryStorageKey())||"[]");
      return Array.isArray(parsed)?parsed.filter(item=>item&&item.ownerId===ownerId&&Array.isArray(item.states)).slice(0,20):[];
    }catch{return [];}
  }
  function buildSyncReviewPriorityAssessment(history){
    const samples=Array.isArray(history)?history.slice(0,5):[];
    if(!samples.length)return {score:0,tier:"low",label:"غير كافٍ للتقييم",factors:[],sampleCount:0,confidence:"منخفضة"};
    const latest=samples[0],previous=samples[1]||null;
    const missing=Math.max(0,Number(latest.missingCount)||0),missingBefore=Math.max(0,Number(previous?.missingCount)||0),missingDelta=missing-missingBefore;
    const total=Math.max(0,Number(latest.total)||0),totalBefore=Math.max(0,Number(previous?.total)||0),totalDelta=total-totalBefore;
    const changes=samples.reduce((sum,item)=>sum+Math.max(0,Number(item.changes?.statusChanged)||0)+Math.max(0,Number(item.changes?.appeared)||0)+Math.max(0,Number(item.changes?.disappeared)||0),0);
    const missingPersistence=samples.filter(item=>(Number(item.missingCount)||0)>0).length,factors=[];let score=0;
    if(missing>0){const points=Math.min(35,20+Math.min(15,missing*3));score+=points;factors.push({label:"مراجع مفقودة في أحدث لقطة",points,detail:"عددها "+missing+"."});}
    if(missingDelta>0){const points=Math.min(20,missingDelta*10);score+=points;factors.push({label:"زيادة المراجع المفقودة",points,detail:"زيادة بمقدار "+missingDelta+"."});}
    if(previous&&totalDelta>=Math.max(3,Math.ceil(Math.max(1,totalBefore)*0.5))){score+=25;factors.push({label:"قفزة في إجمالي المراجع اليتيمة",points:25,detail:"زيادة بمقدار "+totalDelta+"."});}
    if(changes>=5){const points=Math.min(15,Math.ceil(changes/5)*5);score+=points;factors.push({label:"انتقالات متكررة",points,detail:"إجمالي "+changes+" انتقالاً في آخر "+samples.length+" مراجعات."});}
    if(missingPersistence>=2){const points=Math.min(10,(missingPersistence-1)*5);score+=points;factors.push({label:"استمرار ظهور المراجع المفقودة",points,detail:"ظهرت في "+missingPersistence+" من آخر "+samples.length+" مراجعات."});}
    score=Math.min(100,score);const tier=score>=70?"critical":score>=50?"high":score>=25?"medium":"low";
    return {score,tier,label:tier==="critical"?"حرج":tier==="high"?"مرتفع":tier==="medium"?"متوسط":"منخفض",factors,sampleCount:samples.length,confidence:samples.length>=4?"متوسطة":samples.length>=2?"محدودة":"منخفضة"};
  }
  function buildSyncReviewPriorityTrend(history){
    const samples=Array.isArray(history)?history.slice(0,5):[];
    if(samples.length<2)return {direction:"insufficient",label:"بيانات غير كافية",delta:0,points:samples.slice().reverse().map((item,index)=>({reviewedAt:item.reviewedAt||null,score:buildSyncReviewPriorityAssessment(samples.slice(samples.length-1-index)).score})),sampleCount:samples.length};
    const points=[];
    for(let index=samples.length-1;index>=0;index--){
      const assessment=buildSyncReviewPriorityAssessment(samples.slice(index));
      points.push({reviewedAt:samples[index].reviewedAt||null,score:assessment.score});
    }
    const delta=points[points.length-1].score-points[0].score;
    const direction=delta>=10?"worsening":delta<=-10?"improving":"stable";
    return {direction,label:direction==="worsening"?"تفاقم المخاطر":direction==="improving"?"تحسن المخاطر":"استقرار نسبي",delta,points,sampleCount:points.length};
  }
  function buildSyncReviewPatternAssessment(history){
    const samples=Array.isArray(history)?history.slice(0,5):[];
    if(!samples.length)return {sampleCount:0,findings:[],summary:"لا توجد مراجعات كافية للتحليل."};
    const findings=[];
    const missingReviews=samples.filter(item=>(Number(item.missingCount)||0)>0).length;
    if(missingReviews>0)findings.push({key:"missing",label:"المراجع المصنفة مفقودة",occurrences:missingReviews,kind:missingReviews>=2?"persistent":"isolated",detail:missingReviews>=2?"ظهرت في "+missingReviews+" مراجعات؛ النمط متكرر ويحتاج تحققاً يدوياً.":"ظهرت في مراجعة واحدة فقط ضمن العينة؛ قد تكون حالة عابرة، ولا يثبت ذلك أنها حُلّت."});
    let surgeReviews=0;
    for(let index=0;index<samples.length-1;index++){
      const current=Math.max(0,Number(samples[index].total)||0),older=Math.max(0,Number(samples[index+1].total)||0);
      if(current-older>=Math.max(3,Math.ceil(Math.max(1,older)*0.5)))surgeReviews++;
    }
    if(surgeReviews>0)findings.push({key:"surge",label:"قفزات إجمالي المراجع اليتيمة",occurrences:surgeReviews,kind:surgeReviews>=2?"persistent":"isolated",detail:surgeReviews>=2?"سُجلت قفزات ملحوظة في "+surgeReviews+" مقارنات متتالية؛ راجع اكتمال القراءات وحالة الاتصال.":"ظهرت قفزة واحدة فقط؛ أعد المراجعة قبل اعتبارها مشكلة مستمرة."});
    const transitionReviews=samples.filter(item=>{const changes=item.changes||{};return (Number(changes.statusChanged)||0)+(Number(changes.appeared)||0)+(Number(changes.disappeared)||0)>0;}).length;
    const transitionTotal=samples.reduce((sum,item)=>{const changes=item.changes||{};return sum+(Number(changes.statusChanged)||0)+(Number(changes.appeared)||0)+(Number(changes.disappeared)||0);},0);
    if(transitionTotal>0)findings.push({key:"transitions",label:"انتقالات حالات المراجع",occurrences:transitionReviews,kind:transitionReviews>=3||transitionTotal>=5?"persistent":"isolated",detail:transitionReviews>=3||transitionTotal>=5?"التغييرات متكررة عبر "+transitionReviews+" مراجعات وبإجمالي "+transitionTotal+" انتقالات.":"التغييرات محدودة في العينة الحالية ("+transitionTotal+" انتقالات)."});
    const persistentCount=findings.filter(item=>item.kind==="persistent").length;
    return {sampleCount:samples.length,findings,summary:persistentCount?"ظهرت "+persistentCount+" إشارات متكررة تحتاج مراجعة.":findings.length?"الإشارات الحالية محدودة؛ لا تكفي وحدها لإثبات استمرار المشكلة.":"لم تظهر إشارات ضمن العتبات المحددة في هذه العينة.",persistentCount};
  }
  function exportSyncReviewRiskReport(){
    if(!authUser)return;
    const history=readSyncQueueReviewHistory(authUser.id).slice(0,5);
    if(!history.length)return;
    const snapshots=history.slice().reverse().map(item=>({reviewedAt:item.reviewedAt||null,total:Number(item.total)||0,activeCount:Number(item.activeCount)||0,archivedCount:Number(item.archivedCount)||0,missingCount:Number(item.missingCount)||0,changes:{statusChanged:Number(item.changes?.statusChanged)||0,appeared:Number(item.changes?.appeared)||0,disappeared:Number(item.changes?.disappeared)||0}}));
    const payload={reportType:"sync-review-risk-summary",generatedAt:new Date().toISOString(),readOnly:true,scope:"aggregate-only; current account local review history",sampleCount:history.length,priority:buildSyncReviewPriorityAssessment(history),trend:buildSyncReviewPriorityTrend(history),patterns:buildSyncReviewPatternAssessment(history),snapshots};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-risk-summary.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function renderSyncQueueReviewAnalytics(){
    const target=$("syncQueueReviewAnalytics");if(!target)return;
    target.replaceChildren();
    const history=authUser?readSyncQueueReviewHistory(authUser.id):[];
    if(!authUser){target.textContent="سجّل الدخول لعرض تحليل مراجعات هذا الحساب.";return;}
    if(!history.length){target.textContent="ستظهر المؤشرات بعد حفظ أول مراجعة سحابية ناجحة.";return;}
    const latest=history[0],recent=history.slice(0,5);
    const changeCount=item=>{const changes=item?.changes||{};return (Number(changes.statusChanged)||0)+(Number(changes.appeared)||0)+(Number(changes.disappeared)||0);};
    const recentChanges=recent.reduce((sum,item)=>sum+changeCount(item),0);
    const metrics=[
      ["المراجعات المحفوظة",history.length+" / 20"],
      ["إجمالي أحدث مراجعة",Number(latest.total)||0],
      ["نشطة / مؤرشفة / مفقودة",(Number(latest.activeCount)||0)+" / "+(Number(latest.archivedCount)||0)+" / "+(Number(latest.missingCount)||0)],
      ["التغييرات في آخر 5 مراجعات",recentChanges]
    ];
    const grid=document.createElement("div");grid.className="sync-review-analytics-metrics";
    for(const [label,value] of metrics){
      const card=document.createElement("div");card.className="sync-review-analytics-metric";
      const caption=document.createElement("small");caption.textContent=label;
      const strong=document.createElement("strong");strong.textContent=String(value);
      card.append(caption,strong);grid.append(card);
    }
    target.append(grid);
    const previous=history[1]||null;
    const alerts=[];
    const missingNow=Number(latest.missingCount)||0,missingBefore=Number(previous?.missingCount)||0;
    const totalNow=Number(latest.total)||0,totalBefore=Number(previous?.total)||0;
    const missingDelta=missingNow-missingBefore,totalDelta=totalNow-totalBefore;
    if(missingNow>0){
      const rising=previous&&missingDelta>0;
      alerts.push({level:rising&&missingDelta>=2?"high":"warning",title:rising?"ارتفاع المراجع غير الموجودة":"توجد مراجع غير موجودة",detail:"عدد المراجع المصنفة مفقودة في أحدث لقطة: "+missingNow+(previous?" (التغير عن المراجعة السابقة: "+(missingDelta>0?"+":"")+missingDelta+").":"؛ لا تتوفر لقطة سابقة للمقارنة.")});
    }
    if(previous&&totalDelta>=Math.max(3,Math.ceil(Math.max(1,totalBefore)*0.5))){
      alerts.push({level:"high",title:"ارتفاع ملحوظ في إجمالي المراجع اليتيمة",detail:"زاد الإجمالي بمقدار "+totalDelta+" مقارنة بالمراجعة السابقة ("+totalBefore+" ← "+totalNow+")."});
    }
    const recentChangeTotal=recent.reduce((sum,item)=>sum+changeCount(item),0);
    if(recentChangeTotal>=5){
      alerts.push({level:"warning",title:"نشاط انتقالات مرتفع",detail:"سُجل "+recentChangeTotal+" انتقالاً في آخر "+recent.length+" مراجعات؛ راجع تفاصيل الظهور والاختفاء وتغير التصنيف."});
    }
    const alertPanel=document.createElement("section");alertPanel.className="sync-review-alerts";alertPanel.setAttribute("aria-label","تنبيهات مراجعة المزامنة");
    const alertHeading=document.createElement("h4");alertHeading.textContent="الإنذار المبكر";alertPanel.append(alertHeading);
    if(!alerts.length){
      const calm=document.createElement("p");calm.className="sync-review-alert-item is-ok";calm.textContent="لا توجد مؤشرات تستدعي التنبيه وفق اللقطات المحفوظة حالياً.";alertPanel.append(calm);
    }else{
      for(const alert of alerts){
        const item=document.createElement("article");item.className="sync-review-alert-item is-"+alert.level;
        const title=document.createElement("strong");title.textContent=(alert.level==="high"?"خطورة مرتفعة: ":"تنبيه: ")+alert.title;
        const detail=document.createElement("p");detail.textContent=alert.detail;
        item.append(title,detail);alertPanel.append(item);
      }
    }
    const disclaimer=document.createElement("p");disclaimer.className="sync-review-analytics-note";disclaimer.textContent="التنبيهات استدلالية من آخر لقطتين وسجل الانتقالات المحلي، وليست تشخيصاً نهائياً لخلل. المراجع المفقودة تحتاج إلى تحقق يدوي قبل أي إجراء.";alertPanel.append(disclaimer);
    target.append(alertPanel);
    const decisionPanel=document.createElement("section");decisionPanel.className="sync-review-decision-center";decisionPanel.setAttribute("aria-label","مركز قرارات المزامنة");
    const decisionHeading=document.createElement("h4");decisionHeading.textContent="مركز قرارات المزامنة";decisionPanel.append(decisionHeading);
    const priority=buildSyncReviewPriorityAssessment(history);
    const priorityCard=document.createElement("div");priorityCard.className="sync-review-priority-card is-"+priority.tier;
    const priorityTop=document.createElement("div");priorityTop.className="sync-review-priority-top";
    const priorityTitle=document.createElement("strong");priorityTitle.textContent="تقييم أولوية المخاطر: "+priority.label;
    const priorityScore=document.createElement("span");priorityScore.textContent=priority.score+" / 100";priorityTop.append(priorityTitle,priorityScore);
    const priorityTrack=document.createElement("div");priorityTrack.className="sync-review-priority-track";priorityTrack.setAttribute("role","img");priorityTrack.setAttribute("aria-label","درجة الأولوية "+priority.score+" من 100");
    const priorityFill=document.createElement("span");priorityFill.style.width=priority.score+"%";priorityTrack.append(priorityFill);
    const priorityMeta=document.createElement("small");priorityMeta.textContent="اللقطات المستخدمة: "+priority.sampleCount+" · موثوقية تقديرية: "+priority.confidence+" · التقييم قواعدي وليس تشخيصاً مؤكداً.";
    priorityCard.append(priorityTop,priorityTrack,priorityMeta);
    if(priority.factors.length){const list=document.createElement("ul");list.className="sync-review-priority-factors";for(const factor of priority.factors){const li=document.createElement("li"),strong=document.createElement("strong"),detail=document.createElement("span");strong.textContent=factor.label+" (+"+factor.points+")";detail.textContent=factor.detail;li.append(strong,detail);list.append(li);}priorityCard.append(list);}
    else{const calm=document.createElement("p");calm.textContent="لم تتجاوز البيانات الحالية عتبات عوامل المخاطر المحددة.";priorityCard.append(calm);}
    decisionPanel.append(priorityCard);
    const priorityTrend=buildSyncReviewPriorityTrend(history);
    const trendPanel=document.createElement("section");trendPanel.className="sync-review-priority-trend";trendPanel.setAttribute("aria-label","الاتجاه الزمني لدرجة المخاطر");
    const trendHeading=document.createElement("h5");trendHeading.textContent="اتجاه درجة المخاطر عبر المراجعات";
    const trendSummary=document.createElement("p");trendSummary.className="sync-review-priority-trend-summary";
    trendSummary.textContent=priorityTrend.sampleCount<2?"لا تتوفر مراجعتان للمقارنة بعد.":priorityTrend.label+" · التغير من أقدم إلى أحدث درجة: "+(priorityTrend.delta>0?"+":"")+priorityTrend.delta+" نقطة.";
    trendPanel.append(trendHeading,trendSummary);
    if(priorityTrend.points.length){
      const trendRows=document.createElement("div");trendRows.className="sync-review-priority-trend-rows";trendRows.setAttribute("role","list");
      for(const point of priorityTrend.points){
        const row=document.createElement("div");row.className="sync-review-priority-trend-row";row.setAttribute("role","listitem");
        const date=document.createElement("span");date.textContent=point.reviewedAt?new Date(point.reviewedAt).toLocaleDateString("ar-DZ"):"—";
        const track=document.createElement("div");track.className="sync-review-priority-trend-track";track.setAttribute("role","img");track.setAttribute("aria-label","درجة المخاطر "+point.score+" من 100");
        const fill=document.createElement("span");fill.style.width=point.score+"%";track.append(fill);
        const score=document.createElement("strong");score.textContent=point.score+"/100";
        row.append(date,track,score);trendRows.append(row);
      }
      trendPanel.append(trendRows);
    }
    const pattern=buildSyncReviewPatternAssessment(history);
    const patternPanel=document.createElement("section");patternPanel.className="sync-review-pattern-assessment";patternPanel.setAttribute("aria-label","تحليل تكرار مؤشرات المزامنة");
    const patternHeading=document.createElement("h5");patternHeading.textContent="تمييز الإشارات العابرة عن المتكررة";
    const patternSummary=document.createElement("p");patternSummary.className="sync-review-pattern-summary";patternSummary.textContent=pattern.summary;
    patternPanel.append(patternHeading,patternSummary);
    if(pattern.findings.length){
      const patternList=document.createElement("div");patternList.className="sync-review-pattern-list";
      for(const finding of pattern.findings){
        const item=document.createElement("article");item.className="sync-review-pattern-item is-"+finding.kind;
        const title=document.createElement("strong");title.textContent=finding.label+" — "+(finding.kind==="persistent"?"متكرر":"محدود/قد يكون عابراً");
        const detail=document.createElement("p");detail.textContent=finding.detail;
        item.append(title,detail);patternList.append(item);
      }
      patternPanel.append(patternList);
    }else{
      const calm=document.createElement("p");calm.textContent="لا توجد إشارات تتجاوز عتبات الكشف الحالية.";patternPanel.append(calm);
    }
    const patternNote=document.createElement("small");patternNote.textContent="يعتمد التصنيف على آخر "+pattern.sampleCount+" مراجعات فقط. الإشارة المحدودة لا تعني أن المشكلة انتهت، والمتكررة لا تثبت سببها؛ يلزم فحص يدوي قبل أي إصلاح.";
    patternPanel.append(patternNote);decisionPanel.append(patternPanel);
    const trendNote=document.createElement("small");trendNote.textContent="تُحسب كل نقطة باستخدام اللقطة المعنية وما سبقها فقط؛ عتبة التغير ±10 نقاط لتمييز الاتجاه. النتيجة وصفية وليست توقعاً إحصائياً.";
    trendPanel.append(trendNote);decisionPanel.append(trendPanel);
    const recommendations=[];
    if(missingNow>0)recommendations.push({level:missingDelta>0?"high":"warning",title:"التحقق من المراجع المفقودة",detail:"راجع النسخ الاحتياطية وسلة المحذوفات وسجل المشاريع يدوياً قبل التفكير في استعادة أي مرجع أو اعتباره مفقوداً نهائياً.",action:"لا تنفذ حذفاً أو استعادة الآن؛ طابق معرّفات المراجع مع نسخة احتياطية موثوقة.",approval:"يتطلب أي إصلاح لاحق موافقة بشرية صريحة."});
    if(previous&&totalDelta>=Math.max(3,Math.ceil(Math.max(1,totalBefore)*0.5)))recommendations.push({level:"high",title:"إيقاف أي معالجة آلية مؤقتاً",detail:"ارتفع عدد المراجع اليتيمة بصورة ملحوظة مقارنة باللقطة السابقة؛ قد يكون السبب تغيراً في حالة الحساب أو الاتصال أو اكتمال القراءة.",action:"تحقق من الحساب والاتصال، ثم أعد المراجعة السحابية قبل اتخاذ قرار.",approval:"لا إصلاح دون تحقق وموافقة بشرية."});
    if(recentChangeTotal>=5)recommendations.push({level:"warning",title:"مراجعة سجل الانتقالات",detail:"توجد انتقالات متعددة بين اللقطات الأخيرة.",action:"افحص تفاصيل appeared وdisappeared وstatus_changed ومعرّفاتها قبل تفسير التغير.",approval:"التوصية تشخيصية فقط؛ لا تنفذ أي تعديل."});
    if(!recommendations.length)recommendations.push({level:"ok",title:"لا يلزم إجراء حالياً",detail:"لا تظهر في اللقطات المحفوظة مؤشرات تتجاوز عتبات الإنذار الحالية.",action:"واصل المراقبة وأجرِ مراجعة جديدة عند حدوث تغير ملحوظ.",approval:"لا توجد عملية إصلاح مقترحة."});
    for(const recommendation of recommendations){
      const item=document.createElement("article");item.className="sync-review-decision-item is-"+recommendation.level;
      const title=document.createElement("strong");title.textContent=(recommendation.level==="high"?"أولوية مرتفعة: ":recommendation.level==="warning"?"مراجعة مطلوبة: ":"حالة مستقرة: ")+recommendation.title;
      const detail=document.createElement("p");detail.textContent=recommendation.detail;
      const action=document.createElement("p");action.className="sync-review-decision-action";action.textContent="الإجراء المقترح: "+recommendation.action;
      const approval=document.createElement("small");approval.textContent=recommendation.approval;
      item.append(title,detail,action,approval);decisionPanel.append(item);
    }
    const decisionNote=document.createElement("p");decisionNote.className="sync-review-analytics-note";decisionNote.textContent="هذا المركز يقدم توصيات للقراءة فقط. لا توجد أزرار تنفيذ، ولا يكتب إلى التخزين المحلي أو Supabase، ولا يغيّر طابور المزامنة أو المشاريع.";decisionPanel.append(decisionNote);
    target.append(decisionPanel);
    const heading=document.createElement("h4");heading.textContent="اتجاه إجمالي المراجع اليتيمة — آخر خمس مراجعات";target.append(heading);
    const chart=document.createElement("div");chart.className="sync-review-analytics-trend";chart.setAttribute("role","list");
    const maxTotal=Math.max(1,...recent.map(item=>Number(item.total)||0));
    for(const item of [...recent].reverse()){
      const row=document.createElement("div");row.className="sync-review-trend-row";row.setAttribute("role","listitem");
      const date=document.createElement("span");date.textContent=item.reviewedAt?new Date(item.reviewedAt).toLocaleDateString("ar-DZ"):"—";
      const track=document.createElement("div");track.className="sync-review-trend-track";track.setAttribute("role","img");track.setAttribute("aria-label","إجمالي المراجع: "+(Number(item.total)||0));
      const fill=document.createElement("span");fill.className="sync-review-trend-fill";fill.style.width=Math.max(0,Math.min(100,((Number(item.total)||0)/maxTotal)*100))+"%";track.append(fill);
      const value=document.createElement("strong");value.textContent=String(Number(item.total)||0);
      row.append(date,track,value);chart.append(row);
    }
    target.append(chart);
    const note=document.createElement("p");note.className="sync-review-analytics-note";note.textContent="هذه الاتجاهات تقارن لقطات المراجع اليتيمة التي شملتها المراجعات فقط؛ ولا تمثل إجمالي مشاريع الحساب أو جميع تغييرات المزامنة.";
    target.append(note);
    const table=document.createElement("div");table.className="sync-review-analytics-table";table.setAttribute("role","table");table.setAttribute("aria-label","ملخص آخر خمس مراجعات");
    const header=document.createElement("div");header.className="sync-review-analytics-row is-header";header.setAttribute("role","row");
    for(const label of ["التاريخ","نشطة","مؤرشفة","مفقودة","تغير الحالة","ظهرت","اختفت"]){const cell=document.createElement("span");cell.textContent=label;cell.setAttribute("role","columnheader");header.append(cell);}
    table.append(header);
    for(const item of recent){
      const row=document.createElement("div");row.className="sync-review-analytics-row";row.setAttribute("role","row");
      const date=document.createElement("span");date.textContent=item.reviewedAt?new Date(item.reviewedAt).toLocaleDateString("ar-DZ"):"—";date.setAttribute("role","cell");row.append(date);
      for(const value of [item.activeCount,item.archivedCount,item.missingCount,item.changes?.statusChanged,item.changes?.appeared,item.changes?.disappeared]){const cell=document.createElement("span");cell.textContent=String(Number(value)||0);cell.setAttribute("role","cell");row.append(cell);}
      table.append(row);
    }
    target.append(table);
    const exportRiskButton=document.createElement("button");exportRiskButton.type="button";exportRiskButton.className="sync-review-export-risk-btn";exportRiskButton.textContent="تصدير تقرير المخاطر والتحليل";exportRiskButton.addEventListener("click",exportSyncReviewRiskReport);target.append(exportRiskButton);
  }
  function renderSyncQueueReviewHistory(){
    renderSyncQueueReviewAnalytics();
    const target=$("syncQueueReviewHistory");if(!target)return;
    if(!authUser){target.textContent="سجّل الدخول لعرض سجل مراجعات هذا الحساب.";return;}
    const history=readSyncQueueReviewHistory(authUser.id);
    if(!history.length){target.textContent="لا توجد مراجعات محفوظة لهذا الحساب على هذا الجهاز.";return;}
    const latest=history.slice(0,5);
    target.textContent="المراجعات المحفوظة: "+history.length+" من 20. "+latest.map(item=>{
      const changes=item.changes||{statusChanged:0,appeared:0,disappeared:0};
      const date=item.reviewedAt?new Date(item.reviewedAt).toLocaleString("ar-DZ",{dateStyle:"short",timeStyle:"short"}):"وقت غير معروف";
      const details=(item.transitions||[]).slice(0,8).map(change=>change.id+": "+(change.from||"غير موجود")+" ← "+(change.to||"غير موجود")).join("؛ ");
      return date+" — نشط "+item.activeCount+"، مؤرشف "+item.archivedCount+"، مفقود "+item.missingCount+"؛ تغير الحالة "+(changes.statusChanged||0)+"، ظهر "+(changes.appeared||0)+"، اختفى "+(changes.disappeared||0)+(details?" — التفاصيل: "+details:"");
    }).join(" | ");
  }
  function exportSyncQueueReviewHistory(){
    if(!authUser)return;
    const history=readSyncQueueReviewHistory(authUser.id);
    if(!history.length)return;
    const payload={ownerId:authUser.id,exportedAt:new Date().toISOString(),readOnly:true,reviewCount:history.length,history};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-review-history.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function saveSyncQueueReviewHistory(report){
    if(!authUser||report.ownerId!==authUser.id||report.readOnly!==true)return;
    const previous=readSyncQueueReviewHistory(report.ownerId)[0];
    const states={};
    for(const id of report.activeCloud)states[id]="active";
    for(const id of report.archivedCloud)states[id]="archived";
    for(const id of report.missingEverywhere)states[id]="missing";
    const priorStates=previous?.states||{};
    const ids=new Set([...Object.keys(priorStates),...Object.keys(states)]);
    const changes={statusChanged:0,appeared:0,disappeared:0};
    const transitions=[];
    for(const id of ids){
      const had=id in priorStates,has=id in states,from=had?priorStates[id]:null,to=has?states[id]:null;
      if(!had&&has){changes.appeared++;transitions.push({id,kind:"appeared",from,to});}
      else if(had&&!has){changes.disappeared++;transitions.push({id,kind:"disappeared",from,to});}
      else if(from!==to){changes.statusChanged++;transitions.push({id,kind:"status_changed",from,to});}
    }
    const entry={ownerId:report.ownerId,reviewedAt:report.reviewedAt,total:report.total,activeCount:report.activeCloud.length,archivedCount:report.archivedCloud.length,missingCount:report.missingEverywhere.length,states,changes,transitions};
    try{
      const history=[entry,...readSyncQueueReviewHistory(report.ownerId)].slice(0,20);
      if(!isCurrentSyncOwner(authUser,syncOwnerEpoch))return;
      localStorage.setItem(syncQueueReviewHistoryStorageKey(),JSON.stringify(history));
      renderSyncQueueReviewHistory();
    }catch(error){
      const target=$("syncQueueReviewHistory");
      if(target)target.textContent="اكتملت المراجعة، لكن تعذر حفظ سجلها المحلي: "+String(error.message||"مساحة التخزين غير متاحة")+".";
    }
  }
  async function reviewOrphanedSyncQueue(){
    const target=$("syncQueueReviewResult");
    if(!target)return;
    target.dataset.reviewed="false";delete target.dataset.report;
    const exportButton=$("exportSyncQueueReviewBtn");if(exportButton)exportButton.disabled=true;
    if(!authUser||!supabaseClient||!cloudReady||!navigator.onLine){target.textContent="تتطلب المراجعة اتصالاً سحابياً نشطاً وحساباً مسجلاً.";return;}
    const diagnostics=inspectSyncQueue(),owner=authUser,ownerEpoch=syncOwnerEpoch,token=++syncQueueReviewToken;
    const localIds=new Set([...(projects||[]),...(deletedProjects||[])].map(item=>String(item?.id||"")));
    const orphanIds=diagnostics.queue.filter(id=>!localIds.has(id));
    if(!orphanIds.length){target.textContent="لا توجد مراجع يتيمة تحتاج إلى مقارنة سحابية.";return;}
    target.textContent="جارٍ مقارنة "+orphanIds.length+" مرجعاً مع سجلات الحساب السحابية…";
    try{
      const {data:rows,error}=await supabaseClient.from("projects").select("data,deleted_at").eq("user_id",owner.id);
      if(!isCurrentSyncOwner(owner,ownerEpoch)||token!==syncQueueReviewToken)return;
      if(error)throw error;
      const cloudById=new Map((rows||[]).filter(row=>row.data&&typeof row.data.id==="string").map(row=>[String(row.data.id),row]));
      const active=[],archived=[],missing=[];
      for(const id of orphanIds){const row=cloudById.get(id);if(!row)missing.push(id);else if(row.deleted_at)archived.push(id);else active.push(id);}
      const report={ownerId:owner.id,reviewedAt:new Date().toISOString(),total:orphanIds.length,activeCloud:active,archivedCloud:archived,missingEverywhere:missing,automaticChanges:0,readOnly:true};
      target.textContent="نتيجة المراجعة: "+active.length+" موجودة سحابياً ونشطة؛ "+archived.length+" موجودة في الأرشيف السحابي؛ "+missing.length+" غير موجودة في السجلات المحلية أو السحابية. يمكنك تصدير التقرير للمراجعة؛ لم تُجرَ أي تغييرات.";
      target.dataset.reviewed="true";
      target.dataset.report=JSON.stringify(report);
      saveSyncQueueReviewHistory(report);
      const exportButton=$("exportSyncQueueReviewBtn");if(exportButton)exportButton.disabled=false;
    }catch(error){
      if(!isCurrentSyncOwner(owner,ownerEpoch)||token!==syncQueueReviewToken)return;
      target.textContent="تعذرت المقارنة السحابية: "+String(error.message||"خطأ غير معروف")+". بقي الطابور دون تغيير.";
      target.dataset.reviewed="false";
      delete target.dataset.report;
      const exportButton=$("exportSyncQueueReviewBtn");if(exportButton)exportButton.disabled=true;
    }
  }
  function exportSyncQueueReviewReport(){
    const target=$("syncQueueReviewResult");
    if(!authUser||!target?.dataset.report)return;
    let report;
    try{report=JSON.parse(target.dataset.report);}catch{return;}
    if(report.ownerId!==authUser.id||report.readOnly!==true)return;
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-queue-review.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function enqueueSyncQueue(ids){if(!authUser)return;const current=readSyncQueue();const next=[...new Set([...current,...ids.map(String)])].slice(-200);try{localStorage.setItem(syncQueueStorageKey(),JSON.stringify(next));syncQueueRevision++;}catch(error){setAuthStatus("تعذر حفظ قائمة المزامنة على هذا الجهاز؛ بيانات المشاريع نفسها ما زالت محفوظة محلياً.",true);}renderSyncQueue();}
  function clearSyncQueue(ownerId,revision){if(!ownerId||revision!==syncQueueRevision)return;try{localStorage.removeItem(syncQueueStorageKey(ownerId));}catch{}renderSyncQueue();}
  function scheduleQueuedSync(){if(!authUser||!cloudReady||!navigator.onLine)return;if(syncQueueTimer)clearTimeout(syncQueueTimer);const ownerId=authUser.id,ownerEpoch=syncOwnerEpoch;syncQueueTimer=setTimeout(()=>{syncQueueTimer=null;if(authUser?.id===ownerId&&syncOwnerEpoch===ownerEpoch&&cloudReady&&navigator.onLine)syncAllProjects().catch(()=>{});},SYNC_QUEUE_DEBOUNCE_MS);}
  function stopQueuedSync(){if(syncQueueTimer)clearTimeout(syncQueueTimer);syncQueueTimer=null;}
  let syncLastSuccessAt = null;
  let syncLastFailureAt = null;
  let syncLastFailureMessage = "";
  let cloudReady = false;
  let adminUsersCache = [];
  let adminSyncHealthRefreshTimer = null;
  let adminSyncHealthSummary = null;
  let adminSyncAlertSummary = null;
  let adminSyncOperationAuditSummary = null;
  let adminActivityRows = [];
  let accountActivityRows = [];
  let accountActivityLoadToken = 0;
  let notificationLoadToken = 0;
  let syncMonitorLoadToken = 0;
  let syncDeviceSessionsLoadToken = 0;
  let syncMonitorRealtimeTimer = null;
  let accountActivityChannel = null;
  let accountActivityChannelUserId = null;
  let accountActivityRealtimeTimer = null;
  let notificationRows = [];
  let notificationFilter = "all";
  let securityTimelineFilter = "all";
  let mySecuritySessionRows = [];
  let myAuthAuditRows = [];
  let notificationChannel = null;
  let notificationChannelUserId = null;
  let projectRealtimeChannel = null;
  let projectRealtimeUserId = null;
  let projectRealtimeTimer = null;
  let projectRealtimeReconnectTimer = null;
  let projectRealtimeReconnectAttempt = 0;
  let projectRealtimeStatus = "idle";
  let projectRealtimeStateChangedAt=Date.now();
  let projectRealtimeReconnectCount=0;
  let projectRealtimeLastDisconnectAt=null;
  let projectRealtimeLastOutageDurationMs=null;
  let projectReconcileLastDurationMs=null;

  let projectRealtimeLastEventAt = null;
  let projectReconcileTimer = null;
  let projectReconcileOwnerId = null;
  let projectReconcileInProgress = false;
  let projectReconcileRunToken = 0;
  let projectReconcileLastAt = null;
  let projectReconcileLastError = "";
  let projectReconcileLastAttemptAt = null;
  let projectReconcileFailureCount = 0;
  let projectReconcileLastLoggedState = null;
  let projectRecoveryWatchdogTimer = null;
  let projectRecoveryLastLoggedState = "";
  function renderProjectRealtimeStatus(){
    const el=$("projectRealtimeStatus");if(!el)return;
    const labels={idle:"بانتظار تهيئة القناة",connecting:"جارٍ الاتصال بقناة المشاريع",connected:"متصل — استقبال التحديثات الفورية",reconnecting:"انقطع الاتصال — إعادة المحاولة تلقائياً",offline:"غير متصل — ستُستأنف المزامنة عند عودة الشبكة"};
    const last=projectRealtimeLastEventAt?new Date(projectRealtimeLastEventAt).toLocaleTimeString("ar-DZ",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"لم يصل تحديث بعد";
    const checked=projectReconcileLastAt?new Date(projectReconcileLastAt).toLocaleTimeString("ar-DZ",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"لم يُنفذ بعد";
    const stalled=projectReconcileTimer&&navigator.onLine&&document.visibilityState==="visible"&&!projectReconcileInProgress&&projectReconcileLastAttemptAt&&(Date.now()-Date.parse(projectReconcileLastAttemptAt)>130000);
    const outageDuration=projectRealtimeLastDisconnectAt?Math.max(0,Date.now()-projectRealtimeLastDisconnectAt):projectRealtimeLastOutageDurationMs;
    const setMetric=(id,value)=>{const node=$(id);if(node)node.textContent=value;};
    setMetric("projectRealtimeReconnectCount",String(projectRealtimeReconnectCount));
    setMetric("projectRealtimeOutageDuration",outageDuration===null?"—":(outageDuration/1000).toFixed(1)+" ث");
    setMetric("projectReconcileDuration",projectReconcileLastDurationMs===null?"—":projectReconcileLastDurationMs.toLocaleString("ar-DZ")+" ms");
    setMetric("projectRealtimeStateAge",((Date.now()-projectRealtimeStateChangedAt)/1000).toFixed(0)+" ث");
    const failures=projectReconcileFailureCount?" · إخفاقات الفحص المتتالية: "+projectReconcileFailureCount:"";
    const health=stalled?" · تنبيه: فحص الاتساق متأخر عن موعده":"";
    const reconcileAlert=$("syncReconcileAlert");
    if(reconcileAlert){
      const persistentFailure=projectReconcileFailureCount>=3;
      reconcileAlert.hidden=!persistentFailure;
      if(persistentFailure)reconcileAlert.textContent="تنبيه: فشل فحص الاتساق السحابي "+projectReconcileFailureCount+" مرات متتالية. تحقّق من اتصال Supabase وجلسة الدخول. ستبقى التعديلات المحلية محفوظة، ولن تُستبدل بيانات السحابة تلقائياً.";
    }
    el.textContent=(labels[projectRealtimeStatus]||labels.idle)+" · آخر حدث: "+last+" · آخر فحص اتساق ناجح: "+checked+(projectReconcileLastError?" · "+projectReconcileLastError:"")+failures+health;
    el.dataset.state=projectRealtimeStatus;
  }
  function setProjectRealtimeStatus(state){
    if(state!==projectRealtimeStatus){
      const now=Date.now();
      if(projectRealtimeStatus==="connected"&&state!=="connected")projectRealtimeLastDisconnectAt=now;
      if(state==="connected"&&projectRealtimeLastDisconnectAt){
        projectRealtimeLastOutageDurationMs=Math.max(0,now-projectRealtimeLastDisconnectAt);
        projectRealtimeLastDisconnectAt=null;
      }
      projectRealtimeStatus=state;
      projectRealtimeStateChangedAt=now;
    }
    renderProjectRealtimeStatus();
  }
  const projectRealtimeSeenVersions = new Map();
  let accountProjectLimit = 10;
  let mfaFactors = [];
  let pendingMfaFactorId = null;
  let pendingMfaChallengeId = null;
  let pendingMfaAction = null;
  let mfaAuthPending = false;
  let mfaGateFactors = [];
  let lastProcessedAccessToken = null;
  let mfaFlowInProgress = false;
  let selectedAccountBackupId = null;
  let selectedBackupProjectId = null;
  let selectedBackupProjectStateToken = null;
  let selectedBackupProjectLocalFingerprint = null;

  function loadProjects(){
    try { const data = JSON.parse(localStorage.getItem(storageKey) || "[]"); return Array.isArray(data) ? data : []; }
    catch { return []; }
  }
  function deletedStorageKey(){ return storageKey + ":tombstones"; }
  function loadDeletedProjects(){
    try { const data=JSON.parse(localStorage.getItem(deletedStorageKey())||"[]"); return Array.isArray(data)?data:[]; }
    catch { return []; }
  }
  function saveDeletedProjects(){ localStorage.setItem(deletedStorageKey(),JSON.stringify(deletedProjects)); }
  function conflictStorageKey(){return storageKey+":sync-conflicts";}
  function loadSyncConflicts(){try{const v=JSON.parse(localStorage.getItem(conflictStorageKey())||"[]");return Array.isArray(v)?v:[];}catch{return [];}}
  function saveSyncConflicts(){localStorage.setItem(conflictStorageKey(),JSON.stringify(syncConflicts));}
  function recordSyncConflict(localProject,row,reason){if(!localProject||!row?.data)return;const id=String(localProject.id),entry={id,local:{...localProject},cloud:{...row.data},cloudRowId:row.id,cloudVersion:Number(row.version),reason:String(reason||"تعارض إصدار")};const old=syncConflicts.find(x=>x.id===id);if(old)Object.assign(old,entry);else syncConflicts.push(entry);saveSyncConflicts();renderSyncConflicts();}
  function switchStorageScope(user){
    clearSyncRetryState();
    const nextStorageKey = user ? KEY + ":user:" + user.id : KEY + ":guest";
    if(storageKey!==nextStorageKey){
      syncOwnerEpoch++;
      stopSyncDeviceHeartbeat();
      syncDeviceSessionsLoadToken++;
      stopQueuedSync();
      if(projectRealtimeTimer){clearTimeout(projectRealtimeTimer);projectRealtimeTimer=null;}
      stopProjectRealtime();
      projectReconcileRunToken++;
      projectReconcileInProgress=false;
      myAuthAuditRows=[];mySecuritySessionRows=[];notificationRows=[];
      renderMyAuthAuditEvents();renderMySecurityRiskAssessment();
    }
    storageKey = nextStorageKey;
    window.AIHUB_STORAGE_KEY = storageKey;
    projects = loadProjects();
    deletedProjects = loadDeletedProjects();
    syncConflicts = loadSyncConflicts();
    syncArchiveRestorePreviews.clear();
    const reviewResult=$("syncQueueReviewResult");if(reviewResult){reviewResult.textContent="المراجعة للقراءة فقط ولا تحذف أو تستعيد أي مشروع.";reviewResult.dataset.reviewed="false";delete reviewResult.dataset.report;}
    const reviewExport=$("exportSyncQueueReviewBtn");if(reviewExport)reviewExport.disabled=true;
    renderSyncQueueReviewHistory();
    syncLastSuccessAt=localStorage.getItem(storageKey+":last-sync-success");
    try{const failure=JSON.parse(localStorage.getItem(storageKey+":last-sync-failure")||"null");syncLastFailureAt=typeof failure?.at==="string"?failure.at:null;syncLastFailureMessage=typeof failure?.message==="string"?failure.message:"";}catch{syncLastFailureAt=null;syncLastFailureMessage="";}
    render();
    renderSyncHealth();
  }
  function persist(){
    localStorage.setItem(storageKey, JSON.stringify(projects));
    window.dispatchEvent(new Event("aihub:projects-updated"));
    saveDeletedProjects();
    saveSyncConflicts();
    if(authUser){enqueueSyncQueue(projects.map(project=>project.id));if(cloudReady&&navigator.onLine)scheduleQueuedSync();}
    if(authUser && cloudReady && navigator.onLine && !readSyncQueue().length) syncAllProjects().catch(error=>{
      const quotaError=String(error.message||"").includes("PROJECT_QUOTA_EXCEEDED");
      const conflictError=error.code==="SYNC_CONFLICT"||String(error.message||"").includes("SYNC_CONFLICT");
      setAuthStatus(quotaError?"تم الحفظ محلياً، لكن تجاوزت حصة المشاريع السحابية. احذف مشروعاً أو اطلب من المدير زيادة الحصة.":conflictError?"تم الاحتفاظ بالتعديل المحلي. يوجد تعارض مع نسخة سحابية أحدث؛ أوقفنا المزامنة التلقائية لهذا التعديل لتجنب فقدان البيانات.":"تم الحفظ محلياً؛ تعذرت المزامنة الآن. ستتم المحاولة عند عودة الاتصال.",true);
    });
  }
  function renderSyncHealth(){
    const panel=$("syncHealthPanel");
    if(!panel)return;
    panel.hidden=!authUser||mfaAuthPending;
    if(panel.hidden)return;
    const labels={idle:"جاهز للمزامنة",syncing:"جارٍ رفع ومقارنة التغييرات…",success:"متزامنة",error:"تحتاج إلى مراجعة",offline:"غير متصل — الحفظ المحلي مستمر",connecting:"جارٍ تهيئة الاتصال"};
    const visibleState=!navigator.onLine?"offline":!cloudReady?"connecting":syncInProgress?"syncing":syncHealthState;
    $("syncHealthState").textContent=labels[visibleState]||labels.idle;
    $("syncHealthState").dataset.state=visibleState;
    $("syncLocalCount").textContent=String(projects.length);
    $("syncTrashCount").textContent=String(deletedProjects.length);
    $("syncConflictCount").textContent=String(syncConflicts.length);
    const stored=localStorage.getItem(storageKey+":last-sync-success");
    const last=syncLastSuccessAt||stored;
    $("syncLastSuccess").textContent=last?new Date(last).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"لم تتم بعد";
    $("syncLastFailure").textContent=syncLastFailureAt?new Date(syncLastFailureAt).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"})+" — "+syncLastFailureMessage:"لا يوجد فشل مسجل";
  }
  let syncMonitorRows=[];
  let syncMonitorChannel=null;
  let syncMonitorChannelUserId=null;
  let syncDeviceSessions=[];
  let syncDeviceHeartbeatTimer=null;
  let syncDeviceHeartbeatOwnerId=null;
  let syncDeviceHeartbeatInProgress=false;
  let syncDeviceSessionId=null;
  const syncMonitorLastLogged={};
  let syncMonitorKnownEventIds=new Set();
  let syncMonitorKnownOwnerId=null;
  const syncMonitorLabels={sync_succeeded:"اكتملت المزامنة",sync_failed:"فشلت المزامنة",conflict_detected:"تم رصد تعارض",network_offline:"انقطع الاتصال",network_online:"عاد الاتصال"};
  let syncMonitorFilter="all";
  const syncMonitorFilterTypes={
    all:null,
    failures:["sync_failed"],
    conflicts:["conflict_detected"],
    network:["network_offline","network_online"],
    success:["sync_succeeded"]
  };
  function renderSyncMonitorEvents(){
    const list=$("syncMonitorEventsList");if(!list)return;
    const allowed=syncMonitorFilterTypes[syncMonitorFilter];
    const visibleRows=allowed?syncMonitorRows.filter(item=>allowed.includes(item.event_type)):syncMonitorRows;
    list.innerHTML=visibleRows.length?visibleRows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="sync-monitor-event" data-kind="'+escapeHTML(item.event_type)+'"><span class="sync-monitor-dot"></span><div><b>'+escapeHTML(syncMonitorLabels[item.event_type]||"حدث مزامنة")+'</b><p>'+escapeHTML(item.message||"")+'</p><time>'+escapeHTML(date)+'</time><button type="button" class="sync-monitor-detail-btn" data-open-sync-event="'+escapeHTML(String(item.id||""))+'" '+(!item.id?'disabled':'')+'>عرض التفاصيل</button></div></article>';
    }).join(""):'<p class="activity-empty">'+(syncMonitorRows.length?"لا توجد أحداث تطابق عامل التصفية المحدد.":"لا توجد أحداث مزامنة مسجلة بعد.")+'</p>';
    document.querySelectorAll("[data-sync-monitor-filter]").forEach(button=>{
      button.setAttribute("aria-pressed",String(button.dataset.syncMonitorFilter===syncMonitorFilter));
    });
    const failures=syncMonitorRows.filter(x=>x.event_type==="sync_failed").length;
    const conflicts=syncMonitorRows.filter(x=>x.event_type==="conflict_detected").length;
    const networkEvents=syncMonitorRows.filter(x=>x.event_type==="network_offline"||x.event_type==="network_online").length;
    const latest=syncMonitorRows[0];
    const latestLabel=latest?(syncMonitorLabels[latest.event_type]||"حدث مزامنة"):"لا توجد أحداث";
    $("syncMonitorSummary").textContent="آخر "+syncMonitorRows.length+" حدثاً · إخفاقات: "+failures+" · تعارضات: "+conflicts+" · تغيّرات الشبكة: "+networkEvents+" · أحدث حدث: "+latestLabel;
    renderSyncSmartAlerts();
  }
  function syncSmartAlertStorageKey(ownerId=authUser?.id){return KEY+":smart-sync-alerts:"+ownerId;}
  function readSyncSmartAlertStates(){
    if(!authUser?.id)return {};
    try{const value=JSON.parse(localStorage.getItem(syncSmartAlertStorageKey())||"{}");return value&&typeof value==="object"&&!Array.isArray(value)?value:{};}catch{return {};}
  }
  function saveSyncSmartAlertStates(states){
    if(!authUser?.id)return;
    try{localStorage.setItem(syncSmartAlertStorageKey(),JSON.stringify(states));}catch(error){console.warn("Smart alert state could not be saved locally:",error.message);}
  }
  function setSyncSmartAlertReviewed(key,latestId,reviewed){
    const states=readSyncSmartAlertStates();
    states[key]={latestId:String(latestId||"current"),reviewed:Boolean(reviewed),updatedAt:new Date().toISOString()};
    saveSyncSmartAlertStates(states);renderSyncSmartAlerts();
  }
  function renderSyncSmartAlerts(){
    const host=$("syncSmartAlerts");if(!host)return;
    const failures=syncMonitorRows.filter(item=>item.event_type==="sync_failed");
    const conflicts=syncMonitorRows.filter(item=>item.event_type==="conflict_detected");
    const offline=syncMonitorRows.filter(item=>item.event_type==="network_offline");
    const online=syncMonitorRows.filter(item=>item.event_type==="network_online");
    const alerts=[];
    if(conflicts.length)alerts.push({key:"conflicts",kind:"critical",title:"تعارضات تحتاج مراجعتك",description:"توجد تعارضات مسجلة. قارن النسخة المحلية بالسحابية قبل اعتماد أي تغيير.",count:conflicts.length,latest:conflicts[0],filter:"conflicts",action:"مراجعة التعارضات"});
    if(failures.length>=2)alerts.push({key:"failures",kind:"critical",title:"إخفاقات مزامنة متكررة",description:"تكرر فشل المزامنة ضمن الأحداث المحمّلة. افحص الاتصال ثم أعد المحاولة.",count:failures.length,latest:failures[0],filter:"failures",action:"عرض الإخفاقات"});
    else if(failures.length===1)alerts.push({key:"failures",kind:"warning",title:"إخفاق مزامنة مسجل",description:"لم يُسجل تكرار ضمن الأحداث الحالية؛ قد تنجح إعادة المحاولة بعد استقرار الاتصال.",count:1,latest:failures[0],filter:"failures",action:"عرض الحدث"});
    if(!navigator.onLine||offline.length>online.length)alerts.push({key:"network",kind:"info",title:"المزامنة تنتظر الاتصال",description:"الحفظ المحلي مستمر، وستُرسل التغييرات عند عودة الإنترنت.",count:Math.max(1,offline.length-online.length),latest:offline[0],filter:"network",action:"حالة الشبكة"});
    else if(online.length)alerts.push({key:"network",kind:"info",title:"عاد الاتصال بالشبكة",description:"تحقق من طابور التغييرات المعلّقة للتأكد من اكتمال الإرسال.",count:online.length,latest:online[0],filter:"network",action:"عرض أحداث الشبكة"});
    if(!alerts.length){host.innerHTML='<p class="sync-smart-alert-empty">لا توجد تنبيهات تتطلب الانتباه حالياً. تتم مراقبة أحداث المزامنة تلقائياً.</p>';return;}
    const states=readSyncSmartAlertStates();
    host.innerHTML=alerts.map(alert=>{
      const latestId=String(alert.latest?.id||"current"),state=states[alert.key],reviewed=Boolean(state&&state.latestId===latestId&&state.reviewed);
      const date=alert.latest?.created_at?new Date(alert.latest.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"الحالة الحالية";
      return '<article class="sync-smart-alert is-'+alert.kind+(reviewed?' is-reviewed':'')+'"><div class="sync-smart-alert-main"><b>'+escapeHTML(alert.title)+'</b><p>'+escapeHTML(alert.description)+'</p><small>'+escapeHTML(date)+' · '+(reviewed?"تمت المراجعة":"تحتاج إلى متابعة")+'</small></div><div class="sync-smart-alert-side"><strong>'+alert.count+'</strong><button type="button" class="sync-smart-alert-action" data-smart-alert-filter="'+alert.filter+'">'+alert.action+'</button><button type="button" class="sync-smart-alert-review" data-smart-alert-review="'+alert.key+'" data-alert-latest="'+escapeHTML(latestId)+'">'+(reviewed?"إعادة فتح التنبيه":"تمت المراجعة")+'</button></div></article>';
    }).join("");
  }
  function createSyncDeviceSessionId(){
    return window.crypto?.randomUUID?.()||"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{
      const r=Math.random()*16|0;return(c==="x"?r:(r&3|8)).toString(16);
    });
  }
  function getSyncDeviceLabel(){
    const platform=navigator.platform||"جهاز غير محدد";
    const normalized=/Android/i.test(platform)?"Android":/iOS/i.test(platform)?"iOS":/Windows/i.test(platform)?"Windows":/Mac/i.test(platform)?"macOS":/Linux/i.test(platform)?"Linux":String(platform).slice(0,24);
    return normalized+" · متصفح ويب";
  }
  function getSyncDeviceSessionId(ownerId){
    if(syncDeviceSessionId)return syncDeviceSessionId;
    const key=KEY+":device-session:"+ownerId;
    try{
      syncDeviceSessionId=sessionStorage.getItem(key);
      if(!syncDeviceSessionId){syncDeviceSessionId=createSyncDeviceSessionId();sessionStorage.setItem(key,syncDeviceSessionId);}
    }catch{syncDeviceSessionId=createSyncDeviceSessionId();}
    return syncDeviceSessionId;
  }
  function renderSyncDeviceSessions(){
    const list=$("syncDeviceSessionsList");if(!list)return;
    const now=Date.now();
    const active=syncDeviceSessions.filter(item=>!item.ended_at&&now-Date.parse(item.last_seen_at)<=90000);
    $("syncDeviceSessionsSummary").textContent=active.length+" جلسة نشطة خلال آخر 90 ثانية من أصل "+syncDeviceSessions.length+" جلسة معروضة. يمكنك إنهاء جلسة أخرى؛ لا يمكن إنهاء هذه الجلسة من هنا.";
    list.innerHTML=syncDeviceSessions.length?syncDeviceSessions.map(item=>{
      const isCurrent=item.session_id===syncDeviceSessionId;
      const online=!item.ended_at&&now-Date.parse(item.last_seen_at)<=90000;
      const date=item.last_seen_at?new Date(item.last_seen_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const action=!isCurrent&&!item.ended_at?'<button type="button" class="btn btn-ghost sync-device-end" data-end-sync-session="'+escapeHTML(item.session_id)+'">إنهاء الجلسة</button>':(isCurrent?'<small class="sync-device-current">الجلسة الحالية — محمية</small>':'<small class="sync-device-current">منتهية</small>');
      return '<article class="sync-device-session"><span class="sync-device-indicator '+(online?"is-online":"is-offline")+'"></span><div><b>'+escapeHTML((item.device_label||"متصفح ويب")+(isCurrent?" · هذه الجلسة":""))+'</b><p>'+escapeHTML(online?"نشطة":"غير نشطة — آخر نبض منذ أكثر من 90 ثانية أو تم تسجيل الخروج")+'</p><time>آخر اتصال: '+escapeHTML(date)+'</time>'+action+'</div></article>';
    }).join(""):'<p class="activity-empty">لم تُسجّل جلسات متصفح بعد.</p>';
    list.querySelectorAll("[data-end-sync-session]").forEach(button=>button.addEventListener("click",()=>terminateOtherSyncDeviceSession(button.dataset.endSyncSession,button)));
  }
  async function createDeviceSessionNotification(ownerId,sessionId,eventType,deviceLabel){
    if(!authUser||authUser.id!==ownerId||!supabaseClient||!sessionId)return;
    const ended=eventType==="session_ended";
    const {error}=await supabaseClient.from("user_notifications").insert({
      user_id:ownerId,category:"system",
      title:ended?"تم إنهاء جلسة جهاز":"تم تسجيل دخول جلسة جهاز جديدة",
      body:ended?"تم إنهاء إحدى جلسات المتصفح من مركز إدارة الأجهزة. إذا لم تكن أنت من نفّذ ذلك، راجع جلسات حسابك.":"تم تسجيل جلسة متصفح جديدة على حسابك ("+(deviceLabel||"متصفح ويب")+"). إذا لم تكن تتعرف عليها، راجع جلسات الأجهزة وأنهِ الجلسة غير المعروفة.",
      metadata:{dedupe_key:"device-session:"+eventType+":"+String(sessionId),event_type:eventType,session_id:String(sessionId)}
    });
    if(error&&error.code!=="23505")console.warn("Device session notification could not be saved:",error.message);
  }
  async function terminateOtherSyncDeviceSession(targetSessionId,button){
    if(!authUser||!supabaseClient||!targetSessionId||targetSessionId===syncDeviceSessionId)return;
    const target=syncDeviceSessions.find(item=>item.session_id===targetSessionId);
    if(!target||target.ended_at)return;
    if(!window.confirm("هل تريد إنهاء جلسة المتصفح الأخرى؟ عند عودتها للاتصال ستسجل خروجها تلقائياً. لن تتأثر هذه الجلسة."))return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    button.disabled=true;button.textContent="جارٍ الإنهاء...";
    try{
      const {data,error}=await supabaseClient.from("sync_device_sessions").update({ended_at:new Date().toISOString()}).eq("user_id",ownerId).eq("session_id",targetSessionId).is("ended_at",null).select("session_id").maybeSingle();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(error)throw error;
      if(!data){await loadSyncDeviceSessions();if(isCurrentSyncOwner(owner,ownerEpoch))$("syncDeviceSessionsSummary").textContent="لم تعد الجلسة متاحة أو أنها منتهية بالفعل.";return;}
      await createDeviceSessionNotification(ownerId,targetSessionId,"session_ended",target.device_label);
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      await loadSyncDeviceSessions();
      if(isCurrentSyncOwner(owner,ownerEpoch))$("syncDeviceSessionsSummary").textContent="تم طلب إنهاء الجلسة المحددة. ستسجل خروجها محلياً عند اتصالها مجدداً.";
    }catch(error){
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      button.disabled=false;button.textContent="إنهاء الجلسة";
      $("syncDeviceSessionsSummary").textContent="تعذر إنهاء الجلسة: "+(error.message||"خطأ غير معروف");
    }
  }
  async function loadSyncDeviceSessions(){
    if(!authUser||!supabaseClient)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++syncDeviceSessionsLoadToken;
    const {data,error}=await supabaseClient.from("sync_device_sessions").select("session_id,device_label,first_seen_at,last_seen_at,ended_at").eq("user_id",ownerId).order("last_seen_at",{ascending:false}).limit(20);
    if(!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==syncDeviceSessionsLoadToken)return;
    if(error)throw error;
    syncDeviceSessions=Array.isArray(data)?data:[];
    renderSyncDeviceSessions();
  }
  async function sendSyncDeviceHeartbeat(){
    if(!authUser||!supabaseClient||!navigator.onLine||document.visibilityState==="hidden"||syncDeviceHeartbeatInProgress)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,sessionId=getSyncDeviceSessionId(ownerId);
    syncDeviceHeartbeatInProgress=true;
    try{
      const {data:existingSession,error:sessionReadError}=await supabaseClient.from("sync_device_sessions").select("ended_at").eq("user_id",ownerId).eq("session_id",sessionId).maybeSingle();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(sessionReadError)throw sessionReadError;
      if(existingSession){
        if(existingSession.ended_at){
          $("syncDeviceSessionsSummary").textContent="تم إنهاء هذه الجلسة من متصفح آخر؛ جارٍ تسجيل الخروج.";
          await supabaseClient.auth.signOut({scope:"local"});
          return;
        }
        const {data:renewed,error:renewError}=await supabaseClient.from("sync_device_sessions").update({
          device_label:getSyncDeviceLabel(),last_seen_at:new Date().toISOString()
        }).eq("user_id",ownerId).eq("session_id",sessionId).is("ended_at",null).select("session_id").maybeSingle();
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        if(renewError)throw renewError;
        if(!renewed){
          $("syncDeviceSessionsSummary").textContent="تم إنهاء هذه الجلسة من متصفح آخر؛ جارٍ تسجيل الخروج.";
          await supabaseClient.auth.signOut({scope:"local"});
          return;
        }
      }else{
        const {error:insertError}=await supabaseClient.from("sync_device_sessions").insert({
          user_id:ownerId,session_id:sessionId,device_label:getSyncDeviceLabel()
        });
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        if(insertError)throw insertError;
        await createDeviceSessionNotification(ownerId,sessionId,"session_started",getSyncDeviceLabel());
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      }
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      const cutoff=new Date(Date.now()-30*24*60*60*1000).toISOString();
      await supabaseClient.from("sync_device_sessions").delete().eq("user_id",ownerId).lt("last_seen_at",cutoff);
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      await loadSyncDeviceSessions();
    }catch(error){if(isCurrentSyncOwner(owner,ownerEpoch))$("syncDeviceSessionsSummary").textContent="تعذر تحديث نبض الجلسة: "+(error.message||"خطأ اتصال");}
    finally{if(isCurrentSyncOwner(owner,ownerEpoch))syncDeviceHeartbeatInProgress=false;}
  }
  function stopSyncDeviceHeartbeat(){
    if(syncDeviceHeartbeatTimer)clearInterval(syncDeviceHeartbeatTimer);
    syncDeviceHeartbeatTimer=null;syncDeviceHeartbeatOwnerId=null;syncDeviceHeartbeatInProgress=false;stopQueuedSync();
    syncDeviceSessionId=null;syncDeviceSessions=[];renderSyncDeviceSessions();
  }
  function startSyncDeviceHeartbeat(){
    if(!authUser||!supabaseClient||mfaAuthPending)return;
    if(syncDeviceHeartbeatTimer&&syncDeviceHeartbeatOwnerId===authUser.id)return;
    stopSyncDeviceHeartbeat();
    syncDeviceHeartbeatOwnerId=authUser.id;
    sendSyncDeviceHeartbeat().catch(()=>{});
    syncDeviceHeartbeatTimer=setInterval(sendSyncDeviceHeartbeat,30000);
  }
  async function endSyncDeviceSession(){
    if(!authUser||!supabaseClient||!syncDeviceSessionId)return;
    const ownerId=authUser.id,sessionId=syncDeviceSessionId;
    const {error}=await supabaseClient.from("sync_device_sessions").update({ended_at:new Date().toISOString()}).eq("user_id",ownerId).eq("session_id",sessionId);
    if(error)console.warn("Could not mark device session as ended:",error.message);
    stopSyncDeviceHeartbeat();
  }
  async function notifyNewSyncMonitorEvents(rows,ownerId,previousIds){
    if(!authUser||authUser.id!==ownerId||!supabaseClient)return;
    const relevant=(Array.isArray(rows)?rows:[]).filter(item=>item?.id&&["conflict_detected","sync_failed"].includes(item.event_type)&&!previousIds.has(String(item.id)));
    for(const item of relevant){
      if(!authUser||authUser.id!==ownerId)return;
      const conflict=item.event_type==="conflict_detected";
      const {error}=await supabaseClient.from("user_notifications").insert({
        user_id:ownerId,
        category:"system",
        title:conflict?"تعارض مزامنة يحتاج مراجعتك":"تعذر إكمال المزامنة",
        body:conflict?"رُصد تعارض بين بيانات محلية وسحابية. افتح مراقبة المزامنة لمراجعة الحدث قبل اعتماد التغييرات.":"سُجل إخفاق في المزامنة. افتح مراقبة المزامنة للاطلاع على الحدث وإعادة المحاولة بعد معالجة السبب.",
        metadata:{dedupe_key:"sync-monitor:"+String(item.id),event_id:String(item.id),event_type:item.event_type}
      });
      if(error&&error.code!=="23505")console.warn("Sync event notification could not be saved:",error.message);
    }
  }
  async function loadSyncMonitorEvents(){
    if(!authUser||!supabaseClient)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++syncMonitorLoadToken;
    const {data,error}=await supabaseClient.from("sync_monitor_events").select("id,event_type,message,created_at").eq("user_id",ownerId).order("created_at",{ascending:false}).limit(50);
    if(!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==syncMonitorLoadToken)return;
    if(error)throw error;
    const rows=Array.isArray(data)?data:[];
    const firstLoad=syncMonitorKnownOwnerId!==ownerId;
    const previousIds=firstLoad?new Set(rows.map(item=>String(item.id))):new Set(syncMonitorKnownEventIds);
    syncMonitorKnownOwnerId=ownerId;
    syncMonitorKnownEventIds=new Set(rows.map(item=>String(item.id)));
    syncMonitorRows=rows;
    renderSyncMonitorEvents();startSyncMonitorRealtime();
    if(!firstLoad&&isCurrentSyncOwner(owner,ownerEpoch))await notifyNewSyncMonitorEvents(rows,ownerId,previousIds);
  }
  function syncMonitorQueueKey(ownerId){return KEY+":sync-monitor-queue:"+ownerId;}
  async function appendSyncMonitorEvent(eventType,message){
    if(!authUser||!supabaseClient||!["sync_succeeded","sync_failed","conflict_detected","network_offline","network_online"].includes(eventType))return;
    const ownerId=authUser.id,now=Date.now(),throttleKey=ownerId+":"+eventType,last=syncMonitorLastLogged[throttleKey]||0;
    if(now-last<30000)return;
    syncMonitorLastLogged[throttleKey]=now;
    const entry={event_type:eventType,message:String(message||syncMonitorLabels[eventType]).slice(0,300)};
    const queueKey=syncMonitorQueueKey(ownerId);
    if(!navigator.onLine){
      try{const queued=JSON.parse(localStorage.getItem(queueKey)||"[]");queued.push(entry);localStorage.setItem(queueKey,JSON.stringify(queued.slice(-20)));}catch{}
      return;
    }
    let queued=[];
    try{queued=JSON.parse(localStorage.getItem(queueKey)||"[]");if(!Array.isArray(queued))queued=[];}catch{queued=[];}
    const pending=[...queued,entry];
    for(let i=0;i<pending.length;i++){
      const item=pending[i];
      const {error}=await supabaseClient.from("sync_monitor_events").insert({user_id:ownerId,event_type:item.event_type,message:item.message});
      if(error){localStorage.setItem(queueKey,JSON.stringify(pending.slice(i)));console.warn("Sync monitor event could not be saved:",error.message);return;}
      if(!authUser||authUser.id!==ownerId){localStorage.setItem(queueKey,JSON.stringify(pending.slice(i+1)));return;}
    }
    localStorage.removeItem(queueKey);
    await loadSyncMonitorEvents();
    const {data:oldRows}=await supabaseClient.from("sync_monitor_events").select("id").eq("user_id",ownerId).order("created_at",{ascending:false}).range(100,500);
    if(oldRows?.length)await supabaseClient.from("sync_monitor_events").delete().eq("user_id",ownerId).in("id",oldRows.map(x=>x.id));
  }
  function startSyncMonitorRealtime(){
    if(!authUser||!supabaseClient)return;
    if(syncMonitorChannel&&syncMonitorChannelUserId===authUser.id)return;
    stopSyncMonitorRealtime();
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    syncMonitorChannelUserId=ownerId;
    syncMonitorChannel=supabaseClient.channel("sync-monitor-"+ownerId)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"sync_monitor_events",filter:"user_id=eq."+ownerId},()=>{
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        if(syncMonitorRealtimeTimer)clearTimeout(syncMonitorRealtimeTimer);
        syncMonitorRealtimeTimer=setTimeout(()=>{
          syncMonitorRealtimeTimer=null;
          if(isCurrentSyncOwner(owner,ownerEpoch))loadSyncMonitorEvents().catch(()=>{});
        },250);
      })
      .on("postgres_changes",{event:"*",schema:"public",table:"sync_device_sessions",filter:"user_id=eq."+ownerId},()=>{
        if(isCurrentSyncOwner(owner,ownerEpoch))loadSyncDeviceSessions().catch(()=>{});
      })
      .subscribe(status=>{
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED"){
          $("syncMonitorRealtimeStatus").textContent="التحديث الفوري غير متاح؛ استخدم زر التحديث.";
        }else if(status==="SUBSCRIBED"){
          $("syncMonitorRealtimeStatus").textContent="السجل يتحدث فورياً.";
        }
      });
  }
  function stopSyncMonitorRealtime(){
    syncMonitorLoadToken++;
    syncDeviceSessionsLoadToken++;
    if(syncMonitorRealtimeTimer){clearTimeout(syncMonitorRealtimeTimer);syncMonitorRealtimeTimer=null;}
    if(syncMonitorChannel&&supabaseClient)supabaseClient.removeChannel(syncMonitorChannel).catch(()=>{});
    syncMonitorChannel=null;syncMonitorChannelUserId=null;syncMonitorRows=[];syncMonitorKnownEventIds=new Set();syncMonitorKnownOwnerId=null;syncDeviceSessions=[];renderSyncDeviceSessions();
  }
  function setAuthStatus(message, isError=false){
    const el=$("authStatus"); if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  function updateAuthUI(){
    const authenticatedReady=Boolean(authUser)&&!mfaAuthPending;
    $("adminPanel").hidden=!authenticatedReady || $("accountRole").textContent!=="مدير";
    $("notificationCenter").hidden=!authenticatedReady;
    $("syncMonitorPanel").hidden=!authenticatedReady;
    if(!authenticatedReady&&notificationChannel)stopNotificationRealtime();
    if(!authenticatedReady)stopAdminSyncHealthAutoRefresh();
    if(!authenticatedReady&&syncMonitorChannel)stopSyncMonitorRealtime();
    if(syncDeviceHeartbeatTimer&&syncDeviceHeartbeatOwnerId!==authUser?.id)stopSyncDeviceHeartbeat();
    if(!authenticatedReady&&syncDeviceHeartbeatTimer)stopSyncDeviceHeartbeat();
    $("authTitle").textContent=authUser ? (mfaAuthPending?"يلزم تحقق إضافي":"الحساب متصل") : "المزامنة السحابية";
    $("authControls").hidden=Boolean(authUser);
    $("signOutBtn").hidden=!authUser;
    $("syncNowBtn").hidden=!authUser;
    $("syncNowBtn").disabled=!authenticatedReady || !cloudReady || !navigator.onLine;
    $("accountPanel").hidden=!authenticatedReady;
    $("activityPanel").hidden=!authenticatedReady;
    $("mySecurityPanel").hidden=!authenticatedReady;
    $("mfaLoginGate").hidden=!mfaAuthPending;
    renderSyncHealth();
    if(authenticatedReady){
      $("profileEmail").value=authUser.email||"";
      setAuthStatus("تم تسجيل الدخول: "+authUser.email+" — مزامنة المشاريع مفعّلة.");
    }else if(mfaAuthPending){setAuthStatus("أدخل رمز المصادقة الثنائية لإكمال الدخول.");}
  }
  function setAccountFeedback(message,isError=false){
    const el=$("accountFeedback");el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  async function loadAccountProfile(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.from("profiles").select("full_name,role,account_status,account_suspension_reason").eq("id",authUser.id).maybeSingle();
    if(error){setAccountFeedback("تعذر تحميل الملف الشخصي. تأكد من تنفيذ تحديث قاعدة البيانات: "+error.message,true);return;}
    if(data?.account_status==="suspended"){const reason=data.account_suspension_reason||"لم يحدد المدير سبباً إضافياً.";await supabaseClient.auth.signOut();authUser=null;cloudReady=false;switchStorageScope(null);updateAuthUI();setAuthStatus("هذا الحساب موقوف حالياً. السبب: "+reason,true);return;}
    $("profileName").value=data?.full_name||authUser.user_metadata?.full_name||"";
    startNotificationRealtime();
    loadSyncMonitorEvents().catch(e=>{$("syncMonitorRealtimeStatus").textContent="تعذر تحميل سجل المزامنة: "+e.message;});
    loadSyncDeviceSessions().catch(e=>{$("syncDeviceSessionsSummary").textContent="تعذر تحميل الجلسات: "+e.message;});
    startSyncDeviceHeartbeat();
    loadNotifications().catch(e=>setNotificationFeedback("تعذر تحميل الإشعارات: "+e.message,true));
    loadAccountQuota().catch(e=>setAccountFeedback("تعذر تحميل حصة المشاريع: "+e.message,true));
    loadAccountPlan().catch(e=>setAccountFeedback("تعذر تحميل الخطة: "+e.message,true));
    loadMfaStatus().catch(e=>setMfaFeedback("تعذر تحميل حالة المصادقة الثنائية: "+e.message,true));
    const isAdmin=data?.role==="admin";
    supportIsAdmin=isAdmin;
    $("userSupportPanel").hidden=!authUser||isAdmin;
    $("accountRole").textContent=isAdmin?"مدير":"مستخدم";
    $("adminPanel").hidden=!isAdmin;
    if(!isAdmin){stopAdminSyncHealthAutoRefresh();loadMySecuritySessions().catch(e=>{$("mySecuritySessionsFeedback").textContent="تعذر تحميل الجلسات: "+e.message;});}
    if(isAdmin){
      loadAdminUsers().catch(e=>setAdminFeedback("تعذر تحميل المستخدمين: "+e.message,true));
      loadAdminDashboard().catch(e=>setAdminDashboardFeedback("تعذر تحميل الملخص: "+e.message,true));
      loadAdminSyncHealth().catch(e=>{$("adminSyncHealthFeedback").textContent="تعذر تحميل مؤشرات المزامنة: "+e.message;$("adminSyncHealthFeedback").classList.add("auth-error");});
      loadAdminSyncAlerts().catch(e=>setAdminSyncAlertsFeedback("تعذر تحميل التنبيهات: "+e.message,true));
      loadAdminSyncOperationAuditSummary().catch(e=>{const el=$("adminSyncAuditFeedback");if(el){el.textContent="تعذر تحميل ملخص قرارات الإصلاح: "+e.message;el.classList.add("auth-error");}});
      startAdminSyncHealthAutoRefresh();
      loadAdminActivityHistory().catch(e=>setAdminActivityFeedback("تعذر تحميل سجل الأنشطة: "+e.message,true));
      loadAdminPlanRequests().catch(e=>setPlanRequestsFeedback("تعذر تحميل الطلبات: "+e.message,true));
      loadAdminPlanPricing().catch(e=>setPlanPricingFeedback("تعذر تحميل الأسعار: "+e.message,true));
      loadAdminPayments().catch(e=>setAdminPaymentsFeedback("تعذر تحميل المدفوعات: "+e.message,true));
      loadSupportTickets().catch(e=>supportFeedback("adminSupportFeedback","تعذر تحميل التذاكر: "+e.message,true));
      loadAdminSecurityOverview().catch(e=>{$("adminSecurityFeedback").textContent="تعذر تحميل مركز الأمان: "+e.message;});
      loadAdminMfaOverview().catch(e=>setAdminMfaFeedback("تعذر تحميل إحصاءات MFA: "+e.message,true));
    }
    loadAccountActivity().catch(e=>setActivityFeedback("تعذر تحميل سجل النشاط: "+e.message,true));
  }
  function setActivityFeedback(message,isError=false){
    const el=$("activityFeedback");el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  const accountActivityLabels={project_created:"إنشاء مشروع",project_updated:"تعديل مشروع",project_deleted:"حذف مشروع"};
  const accountActivityIcons={project_created:"＋",project_updated:"✎",project_deleted:"−"};
  function renderAccountActivity(){
    const action=$("activityFilter")?.value||"all";
    const query=($("activitySearch")?.value||"").trim().toLocaleLowerCase("ar");
    const rows=accountActivityRows.filter(item=>(action==="all"||item.action===action)&&(!query||String(item.entity_name||"").toLocaleLowerCase("ar").includes(query)));
    $("activityList").innerHTML=rows.length?rows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="activity-item"><span class="activity-icon">'+(accountActivityIcons[item.action]||"•")+'</span><div class="activity-copy"><b>'+escapeHTML(accountActivityLabels[item.action]||"نشاط")+'</b><span>'+escapeHTML(item.entity_name||"مشروع")+'</span></div><time datetime="'+escapeHTML(item.created_at||"")+'">'+escapeHTML(date)+'</time></article>';
    }).join(""):'<p class="activity-empty">'+(accountActivityRows.length?"لا توجد نتائج تطابق عوامل التصفية.":"لا توجد عمليات مسجلة بعد.")+'</p>';
    setActivityFeedback("عرض "+rows.length+" من أصل "+accountActivityRows.length+" عملية محمّلة.");
    $("exportActivityBtn").disabled=rows.length===0;
  }
  function stopAccountActivityRealtime(){
    accountActivityLoadToken++;
    if(accountActivityRealtimeTimer){clearTimeout(accountActivityRealtimeTimer);accountActivityRealtimeTimer=null;}
    if(accountActivityChannel&&supabaseClient)supabaseClient.removeChannel(accountActivityChannel).catch(()=>{});
    accountActivityChannel=null;accountActivityChannelUserId=null;
  }
  function startAccountActivityRealtime(){
    if(!authUser||!supabaseClient)return;
    if(accountActivityChannel&&accountActivityChannelUserId===authUser.id)return;
    stopAccountActivityRealtime();
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    accountActivityChannelUserId=ownerId;
    accountActivityChannel=supabaseClient.channel("account-activity-"+ownerId)
      .on("postgres_changes",{event:"*",schema:"public",table:"activity_logs",filter:"user_id=eq."+ownerId},()=>{
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        if(accountActivityRealtimeTimer)clearTimeout(accountActivityRealtimeTimer);
        accountActivityRealtimeTimer=setTimeout(()=>{
          accountActivityRealtimeTimer=null;
          if(isCurrentSyncOwner(owner,ownerEpoch))loadAccountActivity().catch(error=>{if(isCurrentSyncOwner(owner,ownerEpoch))setActivityFeedback("تعذر تحديث سجل النشاط الفوري: "+error.message,true);});
        },300);
      })
      .subscribe(status=>{
        if((status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED")&&isCurrentSyncOwner(owner,ownerEpoch)){
          setActivityFeedback("التحديث الفوري لسجل النشاط غير متاح حالياً. استخدم زر تحديث السجل.",true);
        }
      });
  }
  async function loadAccountActivity(){
    if(!authUser||!supabaseClient)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++accountActivityLoadToken;
    setActivityFeedback("جارٍ تحميل سجل النشاط...");
    const {data,error}=await supabaseClient.from("activity_logs").select("id,action,entity_name,created_at").eq("user_id",ownerId).order("created_at",{ascending:false}).limit(500);
    if(!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==accountActivityLoadToken)return;
    if(error)throw error;
    accountActivityRows=Array.isArray(data)?data:[];
    renderAccountActivity();
    startAccountActivityRealtime();
  }
  function exportAccountActivity(){
    const action=$("activityFilter")?.value||"all";
    const query=($("activitySearch")?.value||"").trim().toLocaleLowerCase("ar");
    const rows=accountActivityRows.filter(item=>(action==="all"||item.action===action)&&(!query||String(item.entity_name||"").toLocaleLowerCase("ar").includes(query)));
    if(!rows.length)return;
    const csv=[["التاريخ","العملية","المشروع"],...rows.map(item=>[item.created_at||"",accountActivityLabels[item.action]||item.action||"",item.entity_name||""])].map(row=>row.map(value=>'"'+String(value).replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const blob=new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-activity.csv";document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function setNotificationFeedback(message,isError=false){
    const el=$("notificationFeedback");if(!el)return;
    el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  function renderNotifications(){
    const unread=notificationRows.filter(item=>!item.read_at).length;
    const badge=$("notificationUnreadCount");badge.textContent=String(unread);badge.hidden=unread===0;
    $("markAllNotificationsReadBtn").disabled=unread===0;
    document.querySelectorAll("[data-notification-filter]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.notificationFilter===notificationFilter)));
    const visible=notificationRows.filter(item=>notificationFilter==="unread"?!item.read_at:notificationFilter==="read"?Boolean(item.read_at):true);
    renderMySecurityTimeline();
    renderMySecurityRiskAssessment();
    $("notificationsList").innerHTML=visible.length?visible.map(item=>{
      const categoryLabels={account:"الحساب",subscription:"الاشتراك",quota:"حصة المشاريع",announcement:"إعلان",system:"النظام"};
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="notification-item '+(item.read_at?'is-read':'is-unread')+'"><div class="notification-item-main"><div class="notification-item-meta"><span>'+escapeHTML(categoryLabels[item.category]||"إشعار")+'</span><time>'+escapeHTML(date)+'</time></div><b>'+escapeHTML(item.title)+'</b><p>'+escapeHTML(item.body)+'</p></div><button class="btn btn-ghost" data-notification-toggle="'+escapeHTML(item.id)+'" data-notification-next="'+(item.read_at?"unread":"read")+'" type="button">'+(item.read_at?"تعليم كغير مقروء":"تعليم كمقروء")+'</button></article>';
    }).join(""):'<p class="activity-empty">'+(notificationRows.length?"لا توجد إشعارات ضمن هذا التصنيف.":"لا توجد إشعارات حتى الآن.")+'</p>';
  }
  function renderMySecurityTimeline(){
    const host=$("mySecurityTimeline");if(!host)return;
    const events=notificationRows.filter(item=>["session_started","session_ended"].includes(item.metadata?.event_type));
    const filtered=events.filter(item=>securityTimelineFilter==="all"||item.metadata?.event_type===securityTimelineFilter);
    const labels={session_started:"جلسة جهاز جديدة",session_ended:"إنهاء جلسة جهاز"};
    document.querySelectorAll("[data-security-timeline-filter]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.securityTimelineFilter===securityTimelineFilter)));
    host.innerHTML=filtered.length?filtered.map(item=>{
      const type=item.metadata?.event_type,ended=type==="session_ended";
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const sessionId=String(item.metadata?.session_id||"");
      return '<article class="security-timeline-item '+(ended?"is-ended":"is-new")+'"><div><b>'+escapeHTML(labels[type]||"حدث أمني")+'</b><p>'+escapeHTML(item.body||item.title||"")+'</p><time>'+escapeHTML(date)+'</time></div><small>'+ (sessionId?"جلسة …"+escapeHTML(sessionId.slice(-8)):"") +'</small></article>';
    }).join(""):'<p class="activity-empty">'+(events.length?"لا توجد أحداث تطابق عامل التصفية.":"لا توجد أحداث جلسات مسجلة بعد.")+'</p>';
    const summary=$("mySecurityTimelineSummary");if(summary)summary.textContent="أحداث الجلسات المسجلة: "+events.length+" · يعرض السجل آخر الإشعارات الأمنية المحفوظة في حسابك.";
  }
  function renderMySecurityRiskAssessment(){
    const host=$("mySecurityRiskAssessment");if(!host)return;
    const now=Date.now(),day=24*60*60*1000;
    const recentSessions=mySecuritySessionRows.filter(s=>{
      const stamp=Date.parse(s.refreshed_at||s.updated_at||"");
      return Number.isFinite(stamp)&&now-stamp<=day;
    });
    const recentNewEvents=notificationRows.filter(item=>item.metadata?.event_type==="session_started"&&Number.isFinite(Date.parse(item.created_at||""))&&now-Date.parse(item.created_at)<=day);
    const recentLoginEvents=myAuthAuditRows.filter(item=>item.event_action==="login"&&Number.isFinite(Date.parse(item.event_at||""))&&now-Date.parse(item.event_at)<=day);
    const signals=[];
    if(recentSessions.length>=8)signals.push({level:"high",title:"عدد كبير من الجلسات الحديثة",detail:"رُصدت "+recentSessions.length+" جلسة بتحديث خلال آخر 24 ساعة. راجع الأجهزة وأنهِ ما لا تتعرف عليه."});
    else if(recentSessions.length>=5)signals.push({level:"medium",title:"جلسات حديثة متعددة",detail:"رُصدت "+recentSessions.length+" جلسات بتحديث خلال آخر 24 ساعة. تحقق من أنها تخص أجهزتك."});
    if(recentNewEvents.length>=4)signals.push({level:"high",title:"تسجيل عدة جلسات جديدة",detail:"وصلت "+recentNewEvents.length+" إشعارات جلسات جديدة خلال آخر 24 ساعة. راجع سجل الأجهزة."});
    else if(recentNewEvents.length>=2)signals.push({level:"medium",title:"تسجيل أكثر من جلسة جديدة",detail:"وصلت "+recentNewEvents.length+" إشعارات جلسات جديدة خلال آخر 24 ساعة."});
    if(recentLoginEvents.length>=20)signals.push({level:"high",title:"نشاط تسجيل دخول كثيف",detail:"سُجلت "+recentLoginEvents.length+" أحداث login خلال 24 ساعة. هذه أحداث محاولات دخول ولا تثبت أن المحاولات فاشلة."});
    else if(recentLoginEvents.length>=10)signals.push({level:"medium",title:"نشاط تسجيل دخول متكرر",detail:"سُجلت "+recentLoginEvents.length+" أحداث login خلال 24 ساعة. راجع الأجهزة والأوقات؛ لا يحدد السجل نجاح المحاولة أو فشلها."});
    const level=signals.some(s=>s.level==="high")?"high":signals.length?"medium":"normal";
    const labels={high:"مؤشر يستحق المراجعة",medium:"مراجعة موصى بها",normal:"لا توجد مؤشرات مرتفعة وفق البيانات المتاحة"};
    host.dataset.level=level;
    host.innerHTML='<div class="security-risk-summary"><b>'+escapeHTML(labels[level])+'</b><span>تقييم استدلالي محدود — ليس دليلاً على اختراق الحساب</span></div>'+(signals.length?signals.map(s=>'<article class="security-risk-signal '+s.level+'"><b>'+escapeHTML(s.title)+'</b><p>'+escapeHTML(s.detail)+'</p></article>').join(""):'<p class="activity-empty">لم تتجاوز أعداد الجلسات الحديثة حدود التنبيه الحالية.</p>');
    const note=$("mySecurityRiskNote");if(note)note.textContent="يعتمد التقييم على الجلسات وإشعارات الأجهزة وأحداث login المسجلة خلال 24 ساعة. أحداث login لا تثبت فشل كلمة المرور. ميزة Password Verification Hook غير متاحة في باقة Supabase Free؛ لذلك لا يمكن حالياً قياس المحاولات الفاشلة بدقة أو تصنيف IP غير معتاد تلقائياً."
  }
  async function loadNotifications(){
    if(!authUser||!supabaseClient)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++notificationLoadToken;
    const {data,error}=await supabaseClient.from("user_notifications").select("id,title,body,category,metadata,created_at,read_at").eq("user_id",ownerId).order("created_at",{ascending:false}).limit(50);
    if(!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==notificationLoadToken)return;
    if(error)throw error;
    notificationRows=Array.isArray(data)?data:[];
    renderNotifications();
    setNotificationFeedback("آخر "+notificationRows.length+" إشعاراً.");
  }
  async function setNotificationReadState(id,read){
    if(!authUser||!supabaseClient||!id)return;
    const owner=authUser,ownerEpoch=syncOwnerEpoch;
    const {error}=await supabaseClient.from("user_notifications").update({read_at:read?new Date().toISOString():null}).eq("id",id).eq("user_id",owner.id);
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(error)throw error;
    await loadNotifications();
  }
  async function markAllNotificationsRead(){
    if(!authUser||!supabaseClient)return;
    const owner=authUser,ownerEpoch=syncOwnerEpoch;
    const {error}=await supabaseClient.from("user_notifications").update({read_at:new Date().toISOString()}).eq("user_id",owner.id).is("read_at",null);
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(error)throw error;
    await loadNotifications();
  }
  function startNotificationRealtime(){
    if(!authUser||!supabaseClient)return;
    if(notificationChannelUserId===authUser.id&&notificationChannel)return;
    if(notificationChannel)supabaseClient.removeChannel(notificationChannel).catch(()=>{});
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    notificationChannelUserId=ownerId;
    notificationChannel=supabaseClient.channel("user-notifications-"+ownerId)
      .on("postgres_changes",{event:"*",schema:"public",table:"user_notifications",filter:"user_id=eq."+ownerId},()=>{
        if(!isCurrentSyncOwner(owner,ownerEpoch))return;
        loadNotifications().catch(e=>{if(isCurrentSyncOwner(owner,ownerEpoch))setNotificationFeedback("تعذر تحديث الإشعارات: "+e.message,true);});
      })
      .subscribe(status=>{
        if((status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED")&&isCurrentSyncOwner(owner,ownerEpoch))setNotificationFeedback("التحديث الفوري غير متاح حالياً. استخدم زر تحديث الإشعارات.",true);
      });
  }
  function stopNotificationRealtime(){
    notificationLoadToken++;
    if(notificationChannel&&supabaseClient)supabaseClient.removeChannel(notificationChannel).catch(()=>{});
    notificationChannel=null;notificationChannelUserId=null;notificationRows=[];
  }

  function stopProjectRealtime(){
    stopProjectRecoveryWatchdog();
    stopProjectReconciliation();
    if(projectRealtimeTimer){clearTimeout(projectRealtimeTimer);projectRealtimeTimer=null;}
    if(projectRealtimeReconnectTimer){clearTimeout(projectRealtimeReconnectTimer);projectRealtimeReconnectTimer=null;}
    if(projectRealtimeChannel&&supabaseClient)supabaseClient.removeChannel(projectRealtimeChannel).catch(()=>{});
    projectRealtimeChannel=null;projectRealtimeUserId=null;projectRealtimeReconnectAttempt=0;
    setProjectRealtimeStatus(navigator.onLine?"idle":"offline");
    projectRealtimeSeenVersions.clear();
  }
  async function runProjectReconciliation(ownerId=authUser?.id){
    if(syncArchiveRestoreInProgress||!ownerId||!authUser||authUser.id!==ownerId||!supabaseClient||!cloudReady||!navigator.onLine||document.visibilityState!=="visible"||projectReconcileInProgress)return;
    const owner=authUser,ownerEpoch=syncOwnerEpoch,runToken=++projectReconcileRunToken;
    projectReconcileInProgress=true;
    const reconcileStartedAt=performance.now();
    projectReconcileLastAttemptAt=new Date().toISOString();
    renderProjectRealtimeStatus();
    try{
      await refreshProjectsFromRealtime(ownerId);
      if(isCurrentSyncOwner(owner,ownerEpoch)&&runToken===projectReconcileRunToken){
        projectReconcileLastAt=new Date().toISOString();
        projectReconcileLastError="";
        projectReconcileFailureCount=0;
        if(projectReconcileLastLoggedState!=="success"){
          projectReconcileLastLoggedState="success";
          appendSyncMonitorEvent("sync_succeeded","نجح فحص الاتساق السحابي؛ تم التحقق من أحدث بيانات المشاريع دون استبدال التعديلات المحلية المعلقة.").catch(()=>{});
        }
      }
    }catch(error){
      if(isCurrentSyncOwner(owner,ownerEpoch)&&runToken===projectReconcileRunToken){
        projectReconcileFailureCount++;
        projectReconcileLastError="تعذر فحص الاتساق السحابي؛ ستتم إعادة المحاولة تلقائياً."+(projectReconcileFailureCount>=3?" تحقق من اتصال Supabase.":"");
        if(projectReconcileLastLoggedState!=="failure"){
          projectReconcileLastLoggedState="failure";
          appendSyncMonitorEvent("sync_failed","فشل فحص الاتساق السحابي. ستتم إعادة المحاولة تلقائياً؛ بيانات المشاريع المحلية لم تُحذف.").catch(()=>{});
        }
      }
    }finally{
      if(runToken===projectReconcileRunToken){
        projectReconcileLastDurationMs=Math.max(0,Math.round(performance.now()-reconcileStartedAt));
        projectReconcileInProgress=false;
        if(isCurrentSyncOwner(owner,ownerEpoch))renderProjectRealtimeStatus();
      }
    }
  }
  function startProjectReconciliation(ownerId=authUser?.id,options={}){
    if(!ownerId||!authUser||authUser.id!==ownerId||!cloudReady)return;
    if(projectReconcileTimer&&projectReconcileOwnerId===ownerId)return;
    stopProjectReconciliation();
    projectReconcileOwnerId=ownerId;
    if(!options.preserveState){
      projectReconcileFailureCount=0;
      projectReconcileLastError="";
      projectReconcileLastAttemptAt=null;
      projectReconcileLastAt=null;
      projectReconcileLastLoggedState=null;
    }
    renderProjectRealtimeStatus();
    runProjectReconciliation(ownerId).catch(()=>{});
    projectReconcileTimer=setInterval(()=>{
      if(authUser?.id===ownerId)runProjectReconciliation(ownerId).catch(()=>{});
      else stopProjectReconciliation();
    },60000);
  }
  function stopProjectReconciliation(){
    if(projectReconcileTimer)clearInterval(projectReconcileTimer);
    projectReconcileTimer=null;
    projectReconcileOwnerId=null;
  }
  function startProjectRecoveryWatchdog(ownerId=authUser?.id){
    if(!ownerId||!authUser||authUser.id!==ownerId||!cloudReady||projectRecoveryWatchdogTimer)return;
    const ownerEpoch=syncOwnerEpoch;
    projectRecoveryWatchdogTimer=setInterval(()=>{
      if(!authUser||authUser.id!==ownerId||syncOwnerEpoch!==ownerEpoch){stopProjectRecoveryWatchdog();return;}
      renderProjectRealtimeStatus();
      if(!cloudReady||!navigator.onLine||document.visibilityState!=="visible"||syncArchiveRestoreInProgress)return;
      let action="";
      if(!projectReconcileTimer||projectReconcileOwnerId!==ownerId){
        startProjectReconciliation(ownerId,{preserveState:true});
        action="reconcile_timer_restarted";
      }else if(!projectReconcileInProgress&&projectReconcileLastAttemptAt&&Date.now()-Date.parse(projectReconcileLastAttemptAt)>130000){
        runProjectReconciliation(ownerId).catch(()=>{});
        action="stale_reconciliation_retried";
      }
      if(!projectRealtimeChannel&&!projectRealtimeReconnectTimer){
        scheduleProjectRealtimeReconnect(ownerId,ownerEpoch);
        if(!action)action="realtime_reconnect_scheduled";
      }
      if(action&&action!==projectRecoveryLastLoggedState){
        projectRecoveryLastLoggedState=action;
        appendSyncMonitorEvent("sync_failed","مراقب التعافي الذاتي اكتشف خللاً في دورة المزامنة ونفّذ إجراء استعادة آمن: "+action+".").catch(()=>{});
      }else if(!action&&projectRecoveryLastLoggedState)projectRecoveryLastLoggedState="";
    },15000);
  }
  function stopProjectRecoveryWatchdog(){
    if(projectRecoveryWatchdogTimer)clearInterval(projectRecoveryWatchdogTimer);
    projectRecoveryWatchdogTimer=null;
    projectRecoveryLastLoggedState="";
  }
  function scheduleProjectRealtimeReconnect(ownerId,ownerEpoch=syncOwnerEpoch){
    if(projectRealtimeReconnectTimer||!ownerId||!authUser||authUser.id!==ownerId||syncOwnerEpoch!==ownerEpoch)return;
    projectRealtimeReconnectCount++;
    setProjectRealtimeStatus(navigator.onLine?"reconnecting":"offline");
    const delay=Math.min(30000,1000*Math.pow(2,projectRealtimeReconnectAttempt));
    projectRealtimeReconnectAttempt=Math.min(projectRealtimeReconnectAttempt+1,5);
    projectRealtimeReconnectTimer=setTimeout(()=>{
      projectRealtimeReconnectTimer=null;
      if(!authUser||authUser.id!==ownerId||syncOwnerEpoch!==ownerEpoch||!supabaseClient||!cloudReady)return;
      if(!navigator.onLine){setProjectRealtimeStatus("offline");return;}
      const stale=projectRealtimeChannel;
      projectRealtimeChannel=null;projectRealtimeUserId=null;
      if(stale)supabaseClient.removeChannel(stale).catch(()=>{});
      startProjectRealtime();
    },delay);
  }
  async function refreshProjectsFromRealtime(ownerId){
    if(syncArchiveRestoreInProgress||!authUser||authUser.id!==ownerId||!supabaseClient||!cloudReady)return;
    const owner=authUser,ownerEpoch=syncOwnerEpoch;
    const {data:rows,error}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("user_id",ownerId);
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(error)throw error;
    if(syncArchiveRestoreInProgress||!isCurrentSyncOwner(owner,ownerEpoch))return;
    const queuedIds=new Set(readSyncQueue(ownerId));
    let changed=false,conflictsAdded=0;
    for(const row of rows||[]){
      if(!row.data||typeof row.data.id!=="string")continue;
      const id=row.data.id,cloudVersion=Number(row.version);
      const seenVersion=projectRealtimeSeenVersions.get(id)||0;
      const local=projects.find(p=>p.id===id);
      const tomb=deletedProjects.find(item=>item.id===id);
      const knownLocalVersion=Number(local?._cloudVersion),tombVersion=Number(tomb?._cloudVersion);
      const knownVersion=Math.max(seenVersion,Number.isFinite(knownLocalVersion)?knownLocalVersion:0,Number.isFinite(tombVersion)?tombVersion:0);
      // A delayed snapshot must never roll a project back, including deleted/restored state.
      if(Number.isFinite(cloudVersion)&&cloudVersion<knownVersion)continue;
      if(Number.isFinite(cloudVersion)&&cloudVersion>seenVersion)projectRealtimeSeenVersions.set(id,cloudVersion);
      const hasPendingLocal=queuedIds.has(id);
      if(row.deleted_at){
        if(hasPendingLocal&&local){
          const before=syncConflicts.length;
          recordSyncConflict(local,row,"حُذف المشروع سحابياً بينما توجد تعديلات محلية لم تُرسل؛ احتُفظ بالنسخة المحلية.");
          if(syncConflicts.length!==before)conflictsAdded++;
          continue;
        }
        if(tomb){tomb.deletedAt=row.deleted_at;tomb._cloudVersion=cloudVersion;tomb.project={...(tomb.project||{}),...row.data};}
        else deletedProjects.push({id,project:{...row.data},deletedAt:row.deleted_at,_cloudVersion:cloudVersion,restoreRequested:false});
        if(local){projects=projects.filter(p=>p.id!==id);changed=true;}
        continue;
      }
      if(tomb){
        if(tomb.restoreRequested){await syncAllProjects();if(!isCurrentSyncOwner(owner,ownerEpoch))return;return;}
        continue;
      }
      const cloud={...row.data,_cloudVersion:cloudVersion};
      if(!local){projects.unshift(cloud);changed=true;continue;}
      const localVersion=Number(local._cloudVersion);
      if(Number.isFinite(localVersion)&&localVersion===cloudVersion)continue;
      if(Number.isFinite(localVersion)&&Number.isFinite(cloudVersion)&&cloudVersion<localVersion)continue;
      if(hasPendingLocal){
        const before=syncConflicts.length;
        recordSyncConflict(local,row,"وصل إصدار سحابي أحدث بينما توجد تعديلات محلية في قائمة الإرسال؛ لم تُستبدل البيانات المحلية.");
        if(syncConflicts.length!==before)conflictsAdded++;
        continue;
      }
      if(Number.isFinite(cloudVersion)&&(!Number.isFinite(localVersion)||cloudVersion>localVersion)){
        projects=projects.map(p=>p.id===id?cloud:p);changed=true;continue;
      }
      if(String(local.updatedAt||"")===String(cloud.updatedAt||"")){
        local._cloudVersion=cloudVersion;changed=true;continue;
      }
      const before=syncConflicts.length;
      recordSyncConflict(local,row,"تعذر إثبات أن النسخة المحلية نظيفة؛ يتطلب اختلاف الإصدار مراجعة التعارض.");
      if(syncConflicts.length!==before)conflictsAdded++;
    }
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(changed){
      localStorage.setItem(KEY+":user:"+owner.id,JSON.stringify(projects));
      saveDeletedProjects();
      window.dispatchEvent(new CustomEvent("aihub:remote-projects-updated",{detail:{ownerId}}));
      render();renderTrash();renderSyncConflicts();
      setAuthStatus("تم استلام تحديثات المشاريع ومراجع المرفقات من جهاز آخر.");
    }else if(conflictsAdded){
      renderSyncConflicts();renderSyncHealth();
      appendSyncMonitorEvent("conflict_detected","تم رصد تعارض مزامنة وارد من جهاز آخر.").catch(()=>{});
      setAuthStatus("وصل تحديث من جهاز آخر لمشروع عليه تعديلات محلية؛ احتُفظ بالنسختين للمراجعة.",true);
    }
  }
  let networkRecoveryTimer=null;
  let networkRecoveryToken=0;
  function scheduleRealtimeRecoveryAfterNetworkOnline(){
    if(!authUser||mfaAuthPending||!cloudReady||!navigator.onLine)return;
    const owner=authUser,ownerEpoch=syncOwnerEpoch,token=++networkRecoveryToken;
    if(networkRecoveryTimer)clearTimeout(networkRecoveryTimer);
    networkRecoveryTimer=setTimeout(()=>{
      networkRecoveryTimer=null;
      if(token!==networkRecoveryToken||!isCurrentSyncOwner(owner,ownerEpoch)||!cloudReady||!navigator.onLine||mfaAuthPending)return;
      const restoreActivity=Boolean(accountActivityChannel);
      const restoreNotifications=Boolean(notificationChannel);
      const restoreMonitor=Boolean(syncMonitorChannel);
      stopProjectRealtime();
      startProjectRealtime();
      if(restoreActivity){stopAccountActivityRealtime();startAccountActivityRealtime();loadAccountActivity().catch(error=>{if(isCurrentSyncOwner(owner,ownerEpoch))setActivityFeedback("تعذر استعادة سجل النشاط بعد عودة الاتصال: "+error.message,true);});}
      if(restoreNotifications){stopNotificationRealtime();startNotificationRealtime();loadNotifications().catch(error=>{if(isCurrentSyncOwner(owner,ownerEpoch))setNotificationFeedback("تعذر استعادة الإشعارات بعد عودة الاتصال: "+error.message,true);});}
      if(restoreMonitor){stopSyncMonitorRealtime();startSyncMonitorRealtime();loadSyncMonitorEvents().catch(()=>{});loadSyncDeviceSessions().catch(()=>{});}
      runProjectReconciliation(owner.id).catch(()=>{});
    },300);
  }
  function startProjectRealtime(){
    if(!authUser||!supabaseClient||!cloudReady)return;
    if(projectRealtimeChannel&&projectRealtimeUserId===authUser.id){startProjectRecoveryWatchdog(authUser.id);return;}
    if(projectRealtimeReconnectTimer){clearTimeout(projectRealtimeReconnectTimer);projectRealtimeReconnectTimer=null;}
    if(projectRealtimeChannel&&projectRealtimeUserId!==authUser.id)stopProjectRealtime();
    const ownerId=authUser.id,ownerEpoch=syncOwnerEpoch;
    startProjectRecoveryWatchdog(ownerId);
    projectRealtimeUserId=ownerId;
    startProjectReconciliation(ownerId);
    setProjectRealtimeStatus(navigator.onLine?"connecting":"offline");
    projectRealtimeChannel=supabaseClient.channel("user-projects-"+ownerId)
      .on("postgres_changes",{event:"*",schema:"public",table:"projects",filter:"user_id=eq."+ownerId},payload=>{
        if(authUser?.id!==ownerId||syncOwnerEpoch!==ownerEpoch)return;
        projectRealtimeLastEventAt=new Date().toISOString();setProjectRealtimeStatus("connected");
        const record=payload?.new||payload?.old||{};
        const projectId=record.data?.id||record.id;
        const version=Number(record.version);
        if(projectId&&Number.isFinite(version)){
          const previous=projectRealtimeSeenVersions.get(String(projectId))||0;
          if(version<=previous)return;
          projectRealtimeSeenVersions.set(String(projectId),version);
        }
        if(projectRealtimeTimer)clearTimeout(projectRealtimeTimer);
        projectRealtimeTimer=setTimeout(()=>{
          projectRealtimeTimer=null;
          if(authUser?.id!==ownerId||syncOwnerEpoch!==ownerEpoch)return;
          refreshProjectsFromRealtime(ownerId).catch(error=>{
            if(authUser?.id===ownerId&&syncOwnerEpoch===ownerEpoch)setAuthStatus("تعذر استلام تحديثات المشاريع الفورية؛ استخدم «مزامنة الآن». "+(error.message||""),true);
          });
        },450);
      })
      .subscribe(status=>{
        if(authUser?.id!==ownerId||syncOwnerEpoch!==ownerEpoch)return;
        if(status==="SUBSCRIBED"){
          projectRealtimeReconnectAttempt=0;
          setProjectRealtimeStatus("connected");
          setAuthStatus("اتصال المزامنة الفورية نشط؛ ستظهر تحديثات أجهزتك الأخرى تلقائياً.");
          startProjectReconciliation(ownerId);
        }else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED"){
          setProjectRealtimeStatus(navigator.onLine?"reconnecting":"offline");
          setAuthStatus("انقطع اتصال التحديث الفوري؛ ستتم إعادة المحاولة تلقائياً مع استمرار الحفظ المحلي.",true);
          scheduleProjectRealtimeReconnect(ownerId,ownerEpoch);
        }
      });
  }
  function renderAdminNotificationTargets(){
    const select=$("adminNotificationTarget");if(!select)return;
    const current=select.value;
    select.innerHTML='<option value="">جميع المستخدمين النشطين</option>'+adminUsersCache.filter(user=>user.role!=="admin"&&(adminAccountStatusCache.get(user.id)?.account_status||"active")==="active").map(user=>'<option value="'+escapeHTML(user.id)+'">'+escapeHTML(user.email||user.full_name||"مستخدم")+'</option>').join("");
    if(Array.from(select.options).some(option=>option.value===current))select.value=current;
  }
  async function sendAdminNotification(){
    const target=$("adminNotificationTarget").value||null;
    const title=$("adminNotificationTitle").value.trim(),body=$("adminNotificationBody").value.trim();
    if(!title||!body){$("adminNotificationFeedback").textContent="أدخل عنوان الإشعار ونصه أولاً.";return;}
    if(!confirm(target?"إرسال الإشعار إلى المستخدم المحدد؟":"إرسال الإعلان إلى جميع المستخدمين النشطين؟"))return;
    const button=$("sendAdminNotificationBtn");button.disabled=true;
    try{
      const {data,error}=await supabaseClient.rpc("admin_send_notification",{p_target_user_id:target,p_title:title,p_body:body,p_category:"announcement"});
      if(error)throw error;
      $("adminNotificationTitle").value="";$("adminNotificationBody").value="";
      $("adminNotificationFeedback").textContent="تم إرسال الإشعار إلى "+data+" حساباً.";
    }finally{button.disabled=false;}
  }
  function setAdminFeedback(message,isError=false){
    const el=$("adminFeedback");el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  const adminAccountStatusCache = new Map();
  function renderAdminUsers(){
    const query=($("adminSearch")?.value||"").trim().toLocaleLowerCase(), roleFilter=$("adminRoleFilter")?.value||"all";
    const rows=adminUsersCache.filter(user=>(!query||[user.email||"",user.full_name||""].join(" ").toLocaleLowerCase().includes(query))&&(roleFilter==="all"||user.role===roleFilter));
    $("adminUsersBody").innerHTML=rows.length?rows.map(user=>{
      const own=user.id===authUser.id,date=user.created_at?new Date(user.created_at).toLocaleDateString("ar-DZ"):"—";
      const planOptions=[['free','مجانية'],['pro','احترافية'],['business','أعمال']].map(([slug,label])=>'<option value="'+slug+'" '+((user.plan_slug||"free")===slug?"selected":"")+'>'+label+'</option>').join("");
      const statusOptions=[['active','نشط'],['pending','معلّق'],['canceled','ملغى'],['expired','منتهٍ']].map(([value,label])=>'<option value="'+value+'" '+((user.subscription_status||"active")===value?"selected":"")+'>'+label+'</option>').join("");
      const expiryValue=user.subscription_expires_at?new Date(user.subscription_expires_at).toISOString().slice(0,10):"";
      const account=adminAccountStatusCache.get(user.id)||{account_status:"active"},suspended=account.account_status==="suspended";
      const accountCell=user.role==="admin"?'<span class="role-chip">مدير محمي</span>':'<div class="account-status-control"><b class="'+(suspended?'account-suspended':'account-active')+'">'+(suspended?'موقوف':'نشط')+'</b>'+(suspended?'<button class="btn btn-ghost" data-admin-account-action="active" data-admin-account-user="'+escapeHTML(user.id)+'">إعادة التفعيل</button>':'<button class="btn btn-ghost" data-admin-account-action="suspended" data-admin-account-user="'+escapeHTML(user.id)+'" '+(own?'disabled':'')+'>إيقاف الحساب</button>')+(suspended&&account.account_suspension_reason?'<small>'+escapeHTML(account.account_suspension_reason)+'</small>':'')+'</div>';
      return '<tr><td>'+escapeHTML(user.email||"—")+'</td><td>'+escapeHTML(user.full_name||"—")+'</td><td><span class="role-chip">'+(user.role==="admin"?"مدير":"مستخدم")+'</span></td><td>'+escapeHTML(date)+'</td><td><div class="subscription-admin-control"><b>'+escapeHTML(user.plan_name||"الخطة المجانية")+'</b><select data-admin-plan="'+escapeHTML(user.id)+'">'+planOptions+'</select><select data-admin-sub-status="'+escapeHTML(user.id)+'">'+statusOptions+'</select><input type="date" value="'+expiryValue+'" data-admin-sub-expiry="'+escapeHTML(user.id)+'"><button class="btn btn-ghost" data-admin-plan-save="'+escapeHTML(user.id)+'" type="button" '+(own?'disabled':'')+'>حفظ الخطة</button></div></td><td><div class="quota-admin-control"><span>'+Number(user.project_count||0)+' / '+Number(user.max_projects||10)+'</span><input type="number" min="1" max="500" value="'+Number(user.max_projects||10)+'" data-admin-quota="'+escapeHTML(user.id)+'"><button class="btn btn-ghost" data-admin-quota-save="'+escapeHTML(user.id)+'" type="button" '+(own?'disabled':'')+'>تحديث الحصة</button></div></td><td>'+accountCell+'</td><td><select data-admin-role="'+escapeHTML(user.id)+'" '+(own?'disabled':'')+'><option value="user" '+(user.role==="user"?"selected":"")+'>مستخدم</option><option value="admin" '+(user.role==="admin"?"selected":"")+'>مدير</option></select><button class="btn btn-ghost admin-save-role" data-admin-save="'+escapeHTML(user.id)+'" type="button" '+(own?'disabled':'')+'>حفظ الدور</button></td></tr>';
    }).join(""):(adminUsersCache.length?'<tr><td colspan="8">لا توجد نتائج مطابقة.</td></tr>':'<tr><td colspan="8">لا توجد حسابات لعرضها.</td></tr>');
    setAdminFeedback("المعروض: "+rows.length+" من أصل "+adminUsersCache.length+" حساب. حسابات المديرين محمية.");
  }
  async function loadAdminUsers(){
    if(!authUser||!supabaseClient)return;
    setAdminFeedback("جارٍ تحميل الحسابات وحالاتها...");
    const [u,s]=await Promise.all([supabaseClient.rpc("admin_list_users"),supabaseClient.rpc("admin_list_account_status")]);
    if(u.error)throw u.error;if(s.error)throw s.error;
    adminUsersCache=Array.isArray(u.data)?u.data:[];
    adminAccountStatusCache.clear();(s.data||[]).forEach(row=>adminAccountStatusCache.set(row.user_id,row));
    renderAdminUsers();renderAdminNotificationTargets();await loadAdminAccountEvents();
  }
  async function setAdminAccountStatus(userId,status){
    const user=adminUsersCache.find(row=>row.id===userId);
    if(!user||user.role==="admin")throw new Error("لا يمكن إيقاف حساب مدير.");
    let reason="";
    if(status==="suspended"){reason=prompt("اكتب سبب إيقاف الحساب (5 أحرف على الأقل):")||"";if(reason.trim().length<5)throw new Error("سبب الإيقاف مطلوب (5 أحرف على الأقل).");}
    if(!confirm((status==="suspended"?"إيقاف":"إعادة تفعيل")+" حساب "+(user.email||"المستخدم")+"؟"))return;
    const {error}=await supabaseClient.rpc("admin_set_account_status",{p_target_user_id:userId,p_status:status,p_reason:reason.trim()});
    if(error)throw error;
    setAdminFeedback(status==="suspended"?"تم إيقاف الحساب ومنع وصوله إلى بيانات مشاريعه.":"تمت إعادة تفعيل الحساب.");
    await loadAdminUsers();
  }
  async function loadAdminAccountEvents(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.rpc("admin_list_account_events",{p_limit:100});if(error)throw error;
    const labels={suspend:"إيقاف حساب",reactivate:"إعادة تفعيل"};
    $("adminAccountEventsList").innerHTML=(data||[]).length?(data||[]).map(item=>'<article class="account-event-row"><div><b>'+escapeHTML(labels[item.action]||item.action)+'</b><span>'+escapeHTML(item.target_email||"حساب")+' · بواسطة '+escapeHTML(item.admin_email||"مدير")+'</span><small>'+escapeHTML(item.reason||"—")+'</small></div><time>'+escapeHTML(item.created_at?new Date(item.created_at).toLocaleString("ar-DZ"):"—")+'</time></article>').join(""):'<p class="activity-empty">لا توجد قرارات إدارية مسجلة بعد.</p>';
  }
  function setAdminDashboardFeedback(message,isError=false){
    const el=$("adminDashboardFeedback");
    if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  function stopAdminSyncHealthAutoRefresh(){
    if(adminSyncHealthRefreshTimer)clearInterval(adminSyncHealthRefreshTimer);
    adminSyncHealthRefreshTimer=null;
  }
  function startAdminSyncHealthAutoRefresh(){
    if(!authUser||mfaAuthPending||$("accountRole").textContent!=="مدير")return;
    if(adminSyncHealthRefreshTimer)return;
    adminSyncHealthRefreshTimer=setInterval(()=>{
      if(!authUser||mfaAuthPending||$("accountRole").textContent!=="مدير"){
        stopAdminSyncHealthAutoRefresh();
        return;
      }
      if(document.visibilityState!=="visible"||!navigator.onLine)return;
      loadAdminSyncHealth().catch(error=>{
        const feedback=$("adminSyncHealthFeedback");
        if(feedback){
          feedback.textContent="تعذر التحديث التلقائي للمؤشرات: "+(error.message||"خطأ اتصال");
          feedback.classList.add("auth-error");
        }
      });
      loadAdminSyncAlerts().catch(error=>setAdminSyncAlertsFeedback("تعذر تحديث التنبيهات: "+(error.message||"خطأ اتصال"),true));
      loadAdminSyncOperationAuditSummary().catch(error=>{const el=$("adminSyncAuditFeedback");if(el){el.textContent="تعذر تحديث ملخص قرارات الإصلاح: "+(error.message||"خطأ اتصال");el.classList.add("auth-error");}});
    },60000);
  }
  const ADMIN_SYNC_LATENCY_HISTORY_KEY="aiProjectsHub.adminSyncLatencyHistory.v1";
  const ADMIN_SYNC_LATENCY_ALERT_HISTORY_KEY="aiProjectsHub.adminSyncLatencyAlertHistory.v1";
  const ADMIN_SYNC_LATENCY_ALERT_STATE_KEY="aiProjectsHub.adminSyncLatencyAlertState.v1";
  function readAdminSyncLatencyAlertHistory(){
    try{
      const rows=JSON.parse(localStorage.getItem(ADMIN_SYNC_LATENCY_ALERT_HISTORY_KEY)||"[]");
      return Array.isArray(rows)?rows.filter(row=>row&&Number.isFinite(row.at)&&["started","recovered"].includes(row.type)).slice(-30):[];
    }catch{return [];}
  }
  function recordAdminSyncLatencyAlertTransition(alert,at=Date.now()){
    if(!alert||!["slow","normal"].includes(alert.state))return;
    try{
      const previous=localStorage.getItem(ADMIN_SYNC_LATENCY_ALERT_STATE_KEY);
      const next=alert.state;
      if(next==="slow"&&previous!=="slow"){
        const rows=readAdminSyncLatencyAlertHistory();
        rows.push({at,type:"started",baseline:alert.baseline||0,recent:alert.recent||0});
        localStorage.setItem(ADMIN_SYNC_LATENCY_ALERT_HISTORY_KEY,JSON.stringify(rows.slice(-30)));
      }else if(next==="normal"&&previous==="slow"){
        const rows=readAdminSyncLatencyAlertHistory();
        rows.push({at,type:"recovered",baseline:alert.baseline||0,recent:alert.recent||0});
        localStorage.setItem(ADMIN_SYNC_LATENCY_ALERT_HISTORY_KEY,JSON.stringify(rows.slice(-30)));
      }
      localStorage.setItem(ADMIN_SYNC_LATENCY_ALERT_STATE_KEY,next);
    }catch{}
    renderAdminSyncLatencyAlertHistory();
  }
  function renderAdminSyncLatencyAlertHistory(){
    const list=$("adminSyncLatencyAlertHistory");
    const summary=$("adminSyncLatencyAlertHistorySummary");
    if(!list||!summary)return;
    const rows=readAdminSyncLatencyAlertHistory().slice().reverse();
    if(!rows.length){
      list.innerHTML='<li class="admin-sync-alert-history-empty">لا توجد تنبيهات مسجلة على هذا المتصفح.</li>';
      summary.textContent="سجل التنبيهات محلي؛ لا تتم مشاركته مع الخادم.";
      return;
    }
    list.innerHTML=rows.map(row=>{
      const started=row.type==="started";
      const label=started?"بدأ رصد بطء مستمر":"تم رصد عودة الأداء إلى المستوى الطبيعي";
      const time=new Date(row.at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"});
      return '<li data-state="'+(started?"slow":"recovered")+'"><strong>'+label+'</strong><span>'+escapeHTML(time)+'</span><small>خط الأساس: '+Math.round(row.baseline).toLocaleString("ar-DZ")+' ms · المتوسط المرصود: '+Math.round(row.recent).toLocaleString("ar-DZ")+' ms</small></li>';
    }).join("");
    summary.textContent=rows.length.toLocaleString("ar-DZ")+" أحداث محفوظة محلياً (آخر 30 حدثاً).";
  }
  function exportAdminSyncLatencyAlertHistory(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    const rows=readAdminSyncLatencyAlertHistory();
    if(!rows.length){
      const summary=$("adminSyncLatencyAlertHistorySummary");
      if(summary)summary.textContent="لا توجد تنبيهات لتصديرها حالياً.";
      return;
    }
    const csv=[["التاريخ والوقت","الحدث","خط الأساس (ms)","متوسط القياسات (ms)"],...rows.map(row=>[new Date(row.at).toISOString(),row.type==="started"?"بدء البطء المستمر":"استعادة الأداء",String(row.baseline),String(row.recent)])]
      .map(row=>row.map(value=>'"'+String(value).replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const blob=new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-alerts.csv";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }

  function buildAdminSyncDiagnosticsReport(){
    if(!authUser||$("accountRole").textContent!=="مدير")return null;
    const now=Date.now();
    const latencyRows=readAdminSyncLatencyHistory();
    const latencyAverage=latencyRows.length?Math.round(latencyRows.reduce((sum,row)=>sum+row.ms,0)/latencyRows.length):null;
    const alertHistory=readAdminSyncLatencyAlertHistory().map(row=>({
      at:new Date(row.at).toISOString(),
      type:row.type,
      baseline:Number.isFinite(row.baseline)?row.baseline:null,
      recent:Number.isFinite(row.recent)?row.recent:null
    }));
    const outageDurationMs=projectRealtimeLastDisconnectAt!==null
      ?Math.max(0,now-projectRealtimeLastDisconnectAt)
      :projectRealtimeLastOutageDurationMs;
    const diagnosis=[];
    if(!navigator.onLine)diagnosis.push({category:"network",severity:"warning",message:"المتصفح غير متصل بالإنترنت؛ الحفظ المحلي يظل متاحاً."});
    if(projectRealtimeStatus!=="connected")diagnosis.push({category:"realtime",severity:projectRealtimeStatus==="offline"?"warning":"info",message:"قناة Realtime ليست في حالة اتصال مؤكدة حالياً: "+projectRealtimeStatus+"."});
    if(projectReconcileFailureCount>0||projectReconcileLastError||projectReconcileInProgress){
      diagnosis.push({category:"reconciliation",severity:projectReconcileFailureCount>=3?"critical":"warning",message:projectReconcileInProgress?"فحص الاتساق جارٍ حالياً.":projectReconcileLastError||("إخفاقات متتالية في فحص الاتساق: "+projectReconcileFailureCount)});
    }
    if(syncConflicts.length)diagnosis.push({category:"conflict",severity:"warning",message:"توجد تعارضات محلية محفوظة تحتاج إلى مراجعة ("+syncConflicts.length+")."});
    if(!diagnosis.length)diagnosis.push({category:"status",severity:"normal",message:"لم تُرصد مشكلة وفق المؤشرات المحلية المتاحة وقت إنشاء التقرير."});
    return {
      schemaVersion:1,
      generatedAt:new Date(now).toISOString(),
      scope:"local-browser-diagnostics",
      privacy:{containsProjectPayloads:false,containsProjectNames:false,uploadedToServer:false},
      network:{online:Boolean(navigator.onLine)},
      realtime:{
        status:projectRealtimeStatus,
        reconnectCount:projectRealtimeReconnectCount,
        stateChangedAt:projectRealtimeStateChangedAt?new Date(projectRealtimeStateChangedAt).toISOString():null,
        stateAgeMs:Math.max(0,now-projectRealtimeStateChangedAt),
        lastEventAt:projectRealtimeLastEventAt?new Date(projectRealtimeLastEventAt).toISOString():null,
        outageDurationMs:outageDurationMs
      },
      reconciliation:{
        inProgress:Boolean(projectReconcileInProgress),
        lastSuccessfulAt:projectReconcileLastAt||null,
        lastAttemptAt:projectReconcileLastAttemptAt||null,
        lastDurationMs:projectReconcileLastDurationMs,
        consecutiveFailureCount:projectReconcileFailureCount,
        lastError:projectReconcileLastError||null
      },
      conflicts:{count:syncConflicts.length,detailsIncluded:false},
      performance:{
        sampleCount:latencyRows.length,
        averageMs:latencyAverage,
        latestMs:latencyRows.length?latencyRows[latencyRows.length-1].ms:null,
        samples:latencyRows.slice(-10).map(row=>({at:new Date(row.at).toISOString(),ms:row.ms})),
        slowAlert:getAdminSyncLatencyAlert(latencyRows)
      },
      alertHistory,
      trend:buildAdminSyncTrendSummary(),
      degradation:getAdminSyncDegradationAlert(),
      degradationAlertHistory:readAdminSyncDegradationAlertHistory().map(row=>({at:new Date(row.at).toISOString(),state:row.state,reasons:row.reasons})),
      rootCauseAssessment:buildAdminSyncRootCauseAssessment(),
      repairPlan:buildAdminSyncRepairPlan(),
      diagnosis
    };
  }
  function buildAdminSyncTimelineReport(){
    if(!authUser||$("accountRole").textContent!=="مدير")return null;
    const generatedAt=new Date().toISOString(),events=[],metricSnapshots=[],limitations=[];
    const toIso=value=>{
      if(typeof value!=="number"&&typeof value!=="string")return null;
      const parsed=typeof value==="number"?new Date(value):new Date(value);
      return Number.isFinite(parsed.getTime())?parsed.toISOString():null;
    };
    const pushEvent=(row)=>{
      if(!row||typeof row!=="object")return;
      const at=toIso(row.at);
      events.push({at,source:String(row.source||"local"),type:String(row.type||"observation"),level:String(row.level||"info"),title:String(row.title||"مؤشر مزامنة"),priorityScore:Number.isFinite(row.priorityScore)?Math.max(0,Math.min(100,row.priorityScore)):0,confidence:String(row.confidence||"غير محددة"),evidence:String(row.evidence||"لا يتوفر دليل إضافي.")});
    };
    const latencyRows=readAdminSyncLatencyHistory();
    latencyRows.forEach(row=>{
      const at=toIso(row?.at);
      if(!at||!Number.isFinite(row?.ms)||row.ms<0){limitations.push("تم تجاهل قياس latency غير صالح أو بلا وقت موثوق.");return;}
      const snapshot={at,source:"local-performance",latencyMs:Math.round(row.ms)};
      metricSnapshots.push(snapshot);
      pushEvent({at,source:"local-performance",type:"latency_sample",level:"info",title:"قياس زمن الاستجابة",evidence:"زمن الاستجابة المسجل: "+Math.round(row.ms)+" ms."});
    });
    readAdminSyncLatencyAlertHistory().forEach(row=>{
      if(!toIso(row?.at)){limitations.push("يوجد انتقال لتنبيه latency بلا طابع زمني صالح وتم استبعاده.");return;}
      pushEvent({at:row.at,source:"local-performance",type:"latency_alert_"+row.type,level:row.type==="started"?"warning":"info",title:row.type==="started"?"بدء تنبيه البطء":"انتهاء تنبيه البطء",evidence:"خط الأساس "+(Number.isFinite(row.baseline)?Math.round(row.baseline):"غير متاح")+" ms؛ القياس الحديث "+(Number.isFinite(row.recent)?Math.round(row.recent):"غير متاح")+" ms."});
    });
    readAdminSyncTrendHistory().forEach(row=>{
      const at=toIso(row?.at);
      if(!at||!["events","failures","conflicts","staleAccounts"].every(key=>Number.isFinite(row?.[key])&&row[key]>=0)){limitations.push("تم استبعاد لقطة اتجاه مجمّع غير صالحة.");return;}
      const snapshot={at,source:"local-aggregate-trend",events:row.events,failures:row.failures,conflicts:row.conflicts,staleAccounts:row.staleAccounts};
      metricSnapshots.push(snapshot);
      pushEvent({at,source:"local-aggregate-trend",type:"aggregate_snapshot",level:"info",title:"لقطة مؤشرات مجمعة",evidence:"أحداث: "+row.events+"؛ إخفاقات: "+row.failures+"؛ تعارضات: "+row.conflicts+"؛ حسابات ذات نشاط قديم: "+row.staleAccounts+"."});
    });
    readAdminSyncDegradationAlertHistory().forEach(row=>{
      if(!toIso(row?.at)){limitations.push("يوجد انتقال تدهور بلا طابع زمني صالح وتم استبعاده.");return;}
      pushEvent({at:row.at,source:"local-aggregate-trend",type:"degradation_"+row.state,level:row.state==="degrading"?"warning":"info",title:row.state==="degrading"?"رصد انتقال إلى التدهور":"رصد انتقال إلى الحالة الطبيعية",evidence:Array.isArray(row.reasons)?row.reasons.filter(x=>typeof x==="string").slice(0,4).join(" "):"لا تتوفر أسباب محفوظة."});
    });
    const reconciliation=[
      {value:projectReconcileLastAttemptAt,type:"reconciliation_attempt",title:"آخر محاولة لفحص الاتساق"},
      {value:projectReconcileLastAt,type:"reconciliation_success",title:"آخر فحص اتساق ناجح"}
    ];
    reconciliation.forEach(item=>{
      const at=toIso(item.value);
      if(item.value&&!at)limitations.push("وقت "+item.title+" غير صالح وتم استبعاده.");
      if(at)pushEvent({at,source:"local-reconciliation",type:item.type,level:item.type==="reconciliation_success"?"info":"warning",title:item.title,evidence:"وقت محفوظ ضمن حالة فحص الاتساق لهذا المتصفح."});
    });
    const rootCauseAssessment=buildAdminSyncRootCauseAssessment().map(item=>({
      level:String(item.level||"info"),title:String(item.title||"مؤشر"),source:String(item.source||"local"),
      confidence:String(item.confidence||"غير محددة"),priorityScore:Number.isFinite(item.priorityScore)?Math.max(0,Math.min(100,item.priorityScore)):0,
      evidence:String(item.evidence||"لا يتوفر دليل إضافي."),timestampAvailable:false
    }));
    rootCauseAssessment.forEach(item=>pushEvent({at:null,source:item.source,type:"current_finding",level:item.level,title:item.title,priorityScore:item.priorityScore,confidence:item.confidence,evidence:item.evidence}));
    if(rootCauseAssessment.length)limitations.push("النتائج الحالية لتقييم السبب لا تحمل وقت حدوث مستقلاً؛ عُرضت كحالة حالية دون اختلاق تاريخ.");
    if(!events.some(item=>item.at))limitations.push("لا تتوفر أحداث مؤرخة صالحة في المصادر الحالية؛ الترتيب الزمني محدود.");
    events.sort((a,b)=>a.at&&b.at?Date.parse(b.at)-Date.parse(a.at):a.at?-1:b.at?1:0);
    metricSnapshots.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
    return {schemaVersion:1,reportType:"admin-sync-timeline",generatedAt,scope:"admin-only; local browser observations and aggregate metrics only",readOnly:true,privacy:{containsUserIds:false,containsEmails:false,containsProjectIds:false,containsProjectPayloads:false},events,metricSnapshots,rootCauseAssessment,limitations:[...new Set(limitations)]};
  }
  function renderAdminSyncTimelineReport(){
    const list=$("adminSyncTimelineList"),summary=$("adminSyncTimelineSummary");
    if(!list||!summary)return;
    if(!authUser||$("accountRole").textContent!=="مدير"){list.textContent="هذا التسلسل متاح للمدير النشط فقط.";summary.textContent="";return;}
    const report=buildAdminSyncTimelineReport();
    if(!report){list.textContent="تعذر بناء التقرير.";return;}
    list.replaceChildren();
    if(!report.events.length){const empty=document.createElement("p");empty.className="admin-sync-diagnostic-empty";empty.textContent="لا توجد أحداث أو مؤشرات تاريخية صالحة بعد.";list.append(empty);}
    report.events.slice(0,30).forEach(event=>{
      const item=document.createElement("article");item.className="admin-sync-timeline-item";
      const heading=document.createElement("strong");heading.textContent=event.title;
      const meta=document.createElement("small");meta.textContent=(event.at?new Date(event.at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"وقت الحدث غير متاح")+" · "+event.source+" · "+event.level;
      const evidence=document.createElement("p");evidence.textContent=event.evidence+" · قوة الرصد: "+event.confidence+" · أولوية الفحص: "+event.priorityScore+"/100";
      item.append(heading,meta,evidence);list.append(item);
    });
    summary.textContent=report.events.length+" أحداث/مؤشرات، "+report.metricSnapshots.length+" لقطات مؤشرات، "+report.limitations.length+" ملاحظات حدود البيانات. أحدث العناصر أولاً؛ الأحداث بلا وقت تأتي أخيراً.";
  }
  function exportAdminSyncTimelineReport(){
    const report=buildAdminSyncTimelineReport();
    if(!report)return;
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-timeline.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    const summary=$("adminSyncTimelineSummary");
    if(summary)summary.textContent="تم إنشاء تقرير التسلسل الزمني محلياً؛ لم يتضمن هويات المستخدمين أو معرّفات/محتويات المشاريع ولم يُرفع إلى الخادم.";
  }

  function exportAdminSyncDiagnosticsReport(){
    const report=buildAdminSyncDiagnosticsReport();
    if(!report)return;
    const host=$("adminSyncDiagnosticsReportSummary");
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-diagnostics.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    if(host)host.textContent="تم إنشاء التقرير محلياً: "+report.diagnosis.length+" مؤشرات تشخيصية، "+report.performance.sampleCount+" قياسات أداء، و"+report.conflicts.count+" تعارضات مسجلة. لم تُضمّن بيانات المشاريع ولم يُرفع الملف إلى الخادم.";
  }

  function readAdminSyncLatencyHistory(){
    try{
      const raw=localStorage.getItem(ADMIN_SYNC_LATENCY_HISTORY_KEY);
      const rows=raw?JSON.parse(raw):[];
      return Array.isArray(rows)?rows.filter(row=>row&&Number.isFinite(row.ms)&&row.ms>=0&&Number.isFinite(row.at)).slice(-60):[];
    }catch{return [];}
  }
  function getAdminSyncLatencyAlert(rows){
    if(rows.length<9)return {state:"insufficient",message:"يلزم توفر 9 قياسات ناجحة على الأقل لبدء كشف البطء المستمر."};
    const baselineRows=rows.slice(-9,-3);
    const recentRows=rows.slice(-3);
    const baseline=baselineRows.reduce((sum,row)=>sum+row.ms,0)/baselineRows.length;
    const recentAverage=recentRows.reduce((sum,row)=>sum+row.ms,0)/recentRows.length;
    const threshold=Math.max(800,baseline*1.75);
    const consecutiveSlow=recentRows.every(row=>row.ms>=Math.max(600,baseline*1.4));
    if(consecutiveSlow&&recentAverage>=threshold){
      return {state:"slow",baseline:Math.round(baseline),recent:Math.round(recentAverage),threshold:Math.round(threshold),message:"بطء مستمر محتمل: آخر 3 قياسات أعلى من خط الأساس بوضوح ("+Math.round(recentAverage).toLocaleString("ar-DZ")+" ms مقابل "+Math.round(baseline).toLocaleString("ar-DZ")+" ms)."};
    }
    return {state:"normal",baseline:Math.round(baseline),recent:Math.round(recentAverage),message:"لا يوجد بطء مستمر وفق آخر 3 قياسات. خط الأساس: "+Math.round(baseline).toLocaleString("ar-DZ")+" ms."};
  }
  function renderAdminSyncLatencyHistory(){
    const chart=$("adminSyncLatencyHistoryChart");
    const summary=$("adminSyncLatencyHistorySummary");
    if(!chart||!summary)return;
    const rows=readAdminSyncLatencyHistory();
    if(!rows.length){
      chart.innerHTML='<span class="admin-sync-latency-empty">ستظهر القياسات بعد أول تحديث ناجح.</span>';
      summary.textContent="لا يوجد سجل محلي بعد.";
      return;
    }
    const recent=rows.slice(-10);
    const average=Math.round(recent.reduce((total,row)=>total+row.ms,0)/recent.length);
    let trend="مستقر";
    if(recent.length>=6){
      const older=recent.slice(0,Math.floor(recent.length/2));
      const newer=recent.slice(Math.floor(recent.length/2));
      const olderAvg=older.reduce((total,row)=>total+row.ms,0)/older.length;
      const newerAvg=newer.reduce((total,row)=>total+row.ms,0)/newer.length;
      if(newerAvg-olderAvg>Math.max(30,olderAvg*0.2))trend="تدهور ملحوظ";
      else if(olderAvg-newerAvg>Math.max(30,olderAvg*0.2))trend="تحسن ملحوظ";
    }
    const alert=getAdminSyncLatencyAlert(rows);
    recordAdminSyncLatencyAlertTransition(alert,rows.length?rows[rows.length-1].at:Date.now());
    const alertEl=$("adminSyncLatencyAlert");
    if(alertEl){
      alertEl.textContent=alert.message;
      alertEl.dataset.state=alert.state;
      alertEl.hidden=false;
    }
    const max=Math.max(1,...recent.map(row=>row.ms));
    chart.innerHTML=recent.map(row=>{
      const height=Math.max(8,Math.round(row.ms/max*100));
      const label=new Date(row.at).toLocaleString("ar-DZ",{dateStyle:"short",timeStyle:"short"});
      return '<span class="admin-sync-latency-bar" style="height:'+height+'%" title="'+escapeHTML(label)+' · '+Math.round(row.ms).toLocaleString("ar-DZ")+' ms"></span>';
    }).join("");
    summary.textContent="متوسط آخر "+recent.length.toLocaleString("ar-DZ")+" قياسات: "+average.toLocaleString("ar-DZ")+" ms · الاتجاه: "+trend+" · إجمالي القياسات المحفوظة: "+rows.length.toLocaleString("ar-DZ")+".";
  }
  function exportAdminSyncLatencyHistory(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    const rows=readAdminSyncLatencyHistory();
    if(!rows.length){
      const summary=$("adminSyncLatencyHistorySummary");
      if(summary)summary.textContent="لا توجد قياسات لتصديرها حالياً.";
      return;
    }
    const csv=[["التاريخ والوقت","زمن الاستجابة (ms)"],...rows.map(row=>[new Date(row.at).toISOString(),String(Math.round(row.ms))])]
      .map(row=>row.map(value=>'"'+String(value).replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const blob=new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-latency.csv";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function recordAdminSyncLatencySample(ms){
    if(!authUser||$("accountRole").textContent!=="مدير"||!Number.isFinite(ms)||ms<0)return;
    try{
      const rows=readAdminSyncLatencyHistory();
      rows.push({at:Date.now(),ms:Math.round(ms)});
      localStorage.setItem(ADMIN_SYNC_LATENCY_HISTORY_KEY,JSON.stringify(rows.slice(-60)));
    }catch{}
    renderAdminSyncLatencyHistory();
  }
  const ADMIN_SYNC_TREND_HISTORY_KEY="aiProjectsHub.adminSyncTrendHistory.v1";
  function readAdminSyncTrendHistory(){
    try{
      const rows=JSON.parse(localStorage.getItem(ADMIN_SYNC_TREND_HISTORY_KEY)||"[]");
      return Array.isArray(rows)?rows.filter(row=>row&&Number.isFinite(row.at)&&["events","failures","conflicts","staleAccounts"].every(key=>Number.isFinite(row[key])&&row[key]>=0)).slice(-30):[];
    }catch{return [];}
  }
  function recordAdminSyncTrendSnapshot(summary){
    if(!authUser||$("accountRole").textContent!=="مدير"||!summary)return;
    const row={at:Date.now(),events:Math.max(0,Number(summary.sync_events_24h)||0),failures:Math.max(0,Number(summary.sync_failures_24h)||0),conflicts:Math.max(0,Number(summary.sync_conflicts_24h)||0),staleAccounts:Math.max(0,Number(summary.accounts_with_stale_projects_24h)||0)};
    try{
      const rows=readAdminSyncTrendHistory(),previous=rows[rows.length-1];
      if(previous&&row.at-previous.at<60000&&previous.events===row.events&&previous.failures===row.failures&&previous.conflicts===row.conflicts&&previous.staleAccounts===row.staleAccounts)return;
      rows.push(row);localStorage.setItem(ADMIN_SYNC_TREND_HISTORY_KEY,JSON.stringify(rows.slice(-30)));
    }catch{}
    renderAdminSyncTrendHistory();
  }
  function buildAdminSyncTrendSummary(){
    const rows=readAdminSyncTrendHistory();
    if(!rows.length)return {sampleCount:0,comparisonAvailable:false,latest:null,previous:null,delta:null};
    const latest=rows[rows.length-1],previous=rows.length>1?rows[rows.length-2]:null;
    const delta=previous?{events:latest.events-previous.events,failures:latest.failures-previous.failures,conflicts:latest.conflicts-previous.conflicts,staleAccounts:latest.staleAccounts-previous.staleAccounts,failureRate:latest.events>0?latest.failures/latest.events:0,previousFailureRate:previous.events>0?previous.failures/previous.events:0}:null;
    return {sampleCount:rows.length,comparisonAvailable:Boolean(previous),latest:{at:new Date(latest.at).toISOString(),events:latest.events,failures:latest.failures,conflicts:latest.conflicts,staleAccounts:latest.staleAccounts},previous:previous?{at:new Date(previous.at).toISOString(),events:previous.events,failures:previous.failures,conflicts:previous.conflicts,staleAccounts:previous.staleAccounts}:null,delta};
  }
  const ADMIN_SYNC_DEGRADATION_HISTORY_KEY="aiProjectsHub.adminSyncDegradationAlertHistory.v1";
  const ADMIN_SYNC_DEGRADATION_STATE_KEY="aiProjectsHub.adminSyncDegradationAlertState.v1";
  function getAdminSyncDegradationAlert(rows=readAdminSyncTrendHistory(),now=Date.now()){
    const samples=Array.isArray(rows)?rows.slice(-5):[];
    const base={state:"insufficient",severity:"info",sampleCount:Array.isArray(rows)?rows.length:0,reasons:[],baseline:null,current:null,quality:{spanMs:0,latestAgeMs:null,minSpanMs:600000,maxAgeMs:86400000}};
    if(samples.length<5){base.reasons.push("تحتاج المقارنة إلى خمس عينات على الأقل.");return base;}
    if(samples.some(row=>!row||!Number.isFinite(row.at)||!["events","failures","conflicts","staleAccounts"].every(key=>Number.isFinite(row[key])&&row[key]>=0))){
      base.reasons.push("تحتوي العينة على طوابع زمنية أو قيم غير صالحة.");return base;
    }
    const firstAt=samples[0].at,lastAt=samples[4].at,spanMs=lastAt-firstAt,latestAgeMs=now-lastAt;
    base.quality={spanMs,latestAgeMs,minSpanMs:600000,maxAgeMs:86400000};
    if(samples.some((row,index)=>index>0&&row.at<=samples[index-1].at)){
      base.reasons.push("ترتيب العينات الزمنية غير متسق؛ أُوقف الاستنتاج لتجنب إنذار مضلل.");return base;
    }
    if(spanMs<base.quality.minSpanMs){
      base.reasons.push("العينات متقاربة زمنياً؛ يلزم امتداد المراقبة لعشر دقائق على الأقل.");return base;
    }
    if(latestAgeMs<0||latestAgeMs>base.quality.maxAgeMs){
      base.reasons.push("أحدث عينة قديمة أو أن ساعة الجهاز غير متسقة؛ يلزم تحديث المؤشرات.");return base;
    }
    const baselineRows=samples.slice(0,2),recentRows=samples.slice(2);
    const average=(items,key)=>items.reduce((sum,row)=>sum+row[key],0)/items.length;
    const baseline={failures:average(baselineRows,"failures"),conflicts:average(baselineRows,"conflicts"),staleAccounts:average(baselineRows,"staleAccounts"),failureRate:average(baselineRows.map(row=>({rate:row.events>0?row.failures/row.events:0})),"rate")};
    const current={failures:average(recentRows,"failures"),conflicts:average(recentRows,"conflicts"),staleAccounts:average(recentRows,"staleAccounts"),failureRate:average(recentRows.map(row=>({rate:row.events>0?row.failures/row.events:0})),"rate")};
    const reasons=[];
    const sustained=(key,minimumIncrease)=>recentRows.every(row=>row[key]>=baseline[key]+minimumIncrease);
    if(sustained("failures",Math.max(2,baseline.failures*.5)))reasons.push("ارتفاع مستمر في عدد إخفاقات المزامنة مقارنة بخط الأساس.");
    if(sustained("conflicts",Math.max(2,baseline.conflicts*.5)))reasons.push("ارتفاع مستمر في عدد تعارضات المزامنة مقارنة بخط الأساس.");
    if(sustained("staleAccounts",Math.max(2,baseline.staleAccounts*.25)))reasons.push("زيادة مستمرة في الحسابات ذات المشاريع القديمة.");
    if(recentRows.every(row=>row.events>0&&row.failures/row.events>=baseline.failureRate+.05&&row.failures/row.events>=Math.max(.05,baseline.failureRate*1.5)))reasons.push("ارتفاع مستمر في نسبة الإخفاق بما لا يقل عن 5 نقاط مئوية و1.5 مرة من خط الأساس.");
    return {state:reasons.length?"degrading":"normal",severity:reasons.length?"warning":"normal",sampleCount:Array.isArray(rows)?rows.length:0,baseline,current,quality:base.quality,reasons};
  }
  function buildAdminSyncRiskForecast(rows=readAdminSyncTrendHistory(),now=Date.now()){
    const samples=Array.isArray(rows)?rows.slice(-5):[];
    const result={state:"insufficient",score:null,scoreMeaning:"مؤشر إرشادي وليس احتمالاً إحصائياً",confidence:"غير كافية",sampleCount:samples.length,window:"حتى العينة التالية بعد تحديث مؤشرات الصحة",factors:[],limitations:[]};
    if(samples.length<5){result.limitations.push("يلزم توفر خمس عينات صالحة على الأقل.");return result;}
    const keys=["events","failures","conflicts","staleAccounts"];
    if(samples.some(row=>!row||!Number.isFinite(row.at)||!keys.every(key=>Number.isFinite(row[key])&&row[key]>=0))){
      result.limitations.push("توجد عينة ناقصة أو غير صالحة؛ لم يُحسب مستوى المخاطر.");return result;
    }
    if(samples.some((row,index)=>index>0&&row.at<=samples[index-1].at)){
      result.limitations.push("الطوابع الزمنية ليست متزايدة بصرامة؛ لا يمكن الاعتماد على اتجاه زمني.");return result;
    }
    const spanMs=samples[4].at-samples[0].at,ageMs=now-samples[4].at;
    if(spanMs<600000){result.limitations.push("الفترة المرصودة أقل من عشر دقائق.");return result;}
    if(ageMs<0||ageMs>86400000){result.limitations.push("أحدث عينة أقدم من 24 ساعة أو ساعة الجهاز غير متسقة.");return result;}
    const base=samples.slice(0,2),recent=samples.slice(2);
    const avg=(items,key)=>items.reduce((sum,row)=>sum+row[key],0)/items.length;
    const baseline={failures:avg(base,"failures"),conflicts:avg(base,"conflicts"),staleAccounts:avg(base,"staleAccounts"),failureRate:avg(base.map(row=>({rate:row.events?row.failures/row.events:0})),"rate")};
    const current={failures:avg(recent,"failures"),conflicts:avg(recent,"conflicts"),staleAccounts:avg(recent,"staleAccounts"),failureRate:avg(recent.map(row=>({rate:row.events?row.failures/row.events:0})),"rate")};
    const increase=(value,prior)=>Math.max(0,value-prior);
    const bounded=(value,max)=>Math.max(0,Math.min(max,value));
    const components=[
      {key:"failures",label:"اتجاه الإخفاقات",points:bounded(increase(current.failures,baseline.failures)/Math.max(2,baseline.failures*.5,1)*30,30),detail:"متوسط الإخفاقات الحديث "+current.failures.toFixed(1)+" مقابل "+baseline.failures.toFixed(1)+" لخط الأساس."},
      {key:"conflicts",label:"اتجاه التعارضات",points:bounded(increase(current.conflicts,baseline.conflicts)/Math.max(2,baseline.conflicts*.5,1)*25,25),detail:"متوسط التعارضات الحديث "+current.conflicts.toFixed(1)+" مقابل "+baseline.conflicts.toFixed(1)+" لخط الأساس."},
      {key:"staleAccounts",label:"الحسابات ذات النشاط القديم",points:bounded(increase(current.staleAccounts,baseline.staleAccounts)/Math.max(2,baseline.staleAccounts*.25,1)*15,15),detail:"المتوسط الحديث "+current.staleAccounts.toFixed(1)+" مقابل "+baseline.staleAccounts.toFixed(1)+" لخط الأساس."},
      {key:"failureRate",label:"معدل الإخفاق",points:bounded(increase(current.failureRate,baseline.failureRate)/Math.max(.05,baseline.failureRate*.5,.01)*30,30),detail:"المعدل الحديث "+(current.failureRate*100).toFixed(1)+"٪ مقابل "+(baseline.failureRate*100).toFixed(1)+"٪ لخط الأساس."}
    ];
    const score=Math.round(components.reduce((sum,item)=>sum+item.points,0));
    const worseningCount=recent.filter((row,index)=>index===0||(["failures","conflicts","staleAccounts"].some(key=>row[key]>recent[index-1][key])||(row.events>0&&row.failures/row.events>(recent[index-1].events>0?recent[index-1].failures/recent[index-1].events:0)))).length;
    const sustained=recent.filter(row=>row.failures>baseline.failures||row.conflicts>baseline.conflicts||row.staleAccounts>baseline.staleAccounts).length;
    const confidence=spanMs>=1800000&&ageMs<=7200000?"متوسطة": "محدودة";
    result.state=score>=65&&sustained>=2?"high":score>=30&&sustained>=1?"elevated":"low";
    result.score=score;result.confidence=confidence;result.factors=components.filter(item=>item.points>0).sort((a,b)=>b.points-a.points);
    result.trendDirection=worseningCount>=2?"يميل إلى التدهور":score>=15?"متباين":"مستقر نسبياً";
    result.sampleSpanMinutes=Math.round(spanMs/60000);result.latestSampleAgeMinutes=Math.round(ageMs/60000);
    result.limitations.push("الدرجة ترتيبية مبنية على فروق آخر خمس عينات وليست احتمالاً أو تنبؤاً معايراً إحصائياً.");
    result.limitations.push("تؤثر طبيعة نافذة المؤشرات المجمعة وعدم نشاط الحسابات في النتائج؛ لا يثبت الارتباط سبباً جذرياً.");
    if(confidence==="محدودة")result.limitations.push("الثقة محدودة بسبب قصر الفترة المرصودة أو حداثة العينة غير الكافية.");
    if(!result.factors.length)result.limitations.push("لم يظهر ارتفاع عن خط الأساس في المؤشرات الداخلة بالحساب.");
    return result;
  }
  function renderAdminSyncRiskForecast(){
    const target=$("adminSyncRiskForecast"),summary=$("adminSyncRiskForecastSummary");
    if(!target||!summary)return;
    if(!authUser||$("accountRole").textContent!=="مدير"){target.textContent="هذا التقدير متاح للمدير النشط فقط.";summary.textContent="";return;}
    const forecast=buildAdminSyncRiskForecast();
    target.replaceChildren();
    target.dataset.state=forecast.state;
    if(forecast.state==="insufficient"){
      const message=document.createElement("p");message.className="admin-sync-diagnostic-empty";message.textContent=forecast.limitations.join(" ");
      target.append(message);summary.textContent="لا توجد درجة مخاطر موثوقة بعد.";return;
    }
    const score=document.createElement("strong");score.className="admin-sync-risk-score";score.textContent=forecast.score+"/100";
    const state=document.createElement("span");state.className="admin-sync-risk-state";state.textContent=forecast.state==="high"?"مخاطر مرتفعة":forecast.state==="elevated"?"مخاطر متزايدة":"مخاطر منخفضة";
    const direction=document.createElement("p");direction.textContent="الاتجاه: "+forecast.trendDirection+" · الثقة: "+forecast.confidence+" · "+forecast.sampleCount+" عينات خلال "+forecast.sampleSpanMinutes+" دقيقة.";
    target.append(score,state,direction);
    forecast.factors.forEach(factor=>{const item=document.createElement("p");item.className="admin-sync-risk-factor";item.textContent=factor.label+" · مساهمة "+Math.round(factor.points)+" نقطة. "+factor.detail;target.append(item);});
    const note=document.createElement("small");note.textContent=forecast.limitations.join(" ");target.append(note);
    summary.textContent="تقدير اتجاهي للفترة حتى العينة التالية؛ الدرجة ليست احتمالاً إحصائياً ولا تُشغّل إصلاحات تلقائية.";
  }

  function readAdminSyncDegradationAlertHistory(){
    try{const rows=JSON.parse(localStorage.getItem(ADMIN_SYNC_DEGRADATION_HISTORY_KEY)||"[]");return Array.isArray(rows)?rows.filter(row=>row&&Number.isFinite(row.at)&&["degrading","normal"].includes(row.state)).slice(-30):[];}catch{return [];}
  }
  function recordAdminSyncDegradationTransition(alert){
    if(!authUser||$("accountRole").textContent!=="مدير"||!alert||!["degrading","normal"].includes(alert.state))return;
    try{
      const previous=localStorage.getItem(ADMIN_SYNC_DEGRADATION_STATE_KEY);
      if(previous===alert.state)return;
      localStorage.setItem(ADMIN_SYNC_DEGRADATION_STATE_KEY,alert.state);
      const history=readAdminSyncDegradationAlertHistory();
      history.push({at:Date.now(),state:alert.state,reasons:alert.reasons.slice(0,4)});
      localStorage.setItem(ADMIN_SYNC_DEGRADATION_HISTORY_KEY,JSON.stringify(history.slice(-30)));
    }catch{}
  }
  function renderAdminSyncTrendHistory(){
    const summaryEl=$("adminSyncTrendSummary"),list=$("adminSyncTrendList"),alertEl=$("adminSyncDegradationAlert");
    if(!summaryEl||!list)return;
    const rows=readAdminSyncTrendHistory(),alert=getAdminSyncDegradationAlert(rows);
    recordAdminSyncDegradationTransition(alert);
    renderAdminSyncRiskForecast();
    if(alertEl){
      alertEl.dataset.state=alert.state;
      if(alert.state==="insufficient")alertEl.textContent="لا يمكن إصدار حكم موثوق حالياً: "+(alert.reasons||[]).join(" ")+" لا يُفسر نقص جودة العينة على أنه سلامة أو عطل.";
      else if(alert.state==="degrading")alertEl.textContent="تحذير: ظهرت مؤشرات تدهور متكررة عبر آخر 3 عينات. "+alert.reasons.join(" ");
      else alertEl.textContent="لا يظهر تدهور مستمر وفق العتبات الحالية؛ تتم مقارنة آخر 3 عينات بخط أساس من العينتين السابقتين.";
      const history=readAdminSyncDegradationAlertHistory(),latestTransition=history[history.length-1];
      if(latestTransition)alertEl.textContent+=" آخر انتقال للحالة: "+new Date(latestTransition.at).toLocaleString("ar-DZ",{dateStyle:"short",timeStyle:"short"})+".";
    }
    if(!rows.length){summaryEl.textContent="ستظهر المقارنة بعد أول تحديث ناجح لمؤشرات الصحة.";list.innerHTML='<p class="admin-sync-diagnostic-empty">لا توجد عينات محفوظة بعد.</p>';return;}
    const latest=rows[rows.length-1],previous=rows.length>1?rows[rows.length-2]:null;
    summaryEl.textContent=rows.length.toLocaleString("ar-DZ")+" عينات محلية محفوظة (حد أقصى 30)، آخر تحديث: "+new Date(latest.at).toLocaleString("ar-DZ",{dateStyle:"short",timeStyle:"short"})+".";
    if(!previous){list.innerHTML='<p class="admin-sync-diagnostic-empty">تم حفظ خط الأساس. ستظهر الفروقات بعد التحديث التالي.</p>';return;}
    const metrics=[["الإخفاقات",latest.failures-previous.failures],["التعارضات",latest.conflicts-previous.conflicts],["الأحداث",latest.events-previous.events],["الحسابات ذات النشاط القديم",latest.staleAccounts-previous.staleAccounts]];
    const rate=latest.events>0?Math.round(latest.failures/latest.events*100):0,oldRate=previous.events>0?Math.round(previous.failures/previous.events*100):0;
    const signed=value=>(value>0?"+":"")+value.toLocaleString("ar-DZ");
    list.innerHTML=metrics.map(([label,value])=>'<div class="admin-sync-trend-metric"><span>'+label+'</span><strong data-direction="'+(value>0?"up":value<0?"down":"flat")+'">'+signed(value)+'</strong><small>مقارنة بالعينة السابقة</small></div>').join("")+'<div class="admin-sync-trend-rate"><span>نسبة الإخفاق من الأحداث</span><strong>'+rate.toLocaleString("ar-DZ")+'٪</strong><small>العينة السابقة: '+oldRate.toLocaleString("ar-DZ")+'٪ · الفرق '+signed(rate-oldRate)+' نقطة مئوية</small></div>';
  }

  function renderAdminOperationsOverview(){
    const target=$("adminOperationsOverview");
    if(!target)return;
    target.replaceChildren();
    if(!authUser||$("accountRole")?.textContent!=="مدير"){
      target.textContent="هذا الملخص متاح للمدير النشط فقط.";
      return;
    }
    const health=adminSyncHealthSummary,alertSummary=adminSyncAlertSummary;
    if(!health&&!alertSummary){
      target.textContent="لم تُحمّل مؤشرات التشغيل بعد. استخدم زر تحديث المركز لجمع البيانات.";
      return;
    }
    const alerts=Array.isArray(alertSummary?.alerts)?alertSummary.alerts:[];
    const critical=alerts.filter(item=>item.severity==="critical").length;
    const warning=alerts.filter(item=>item.severity!=="critical").length;
    const failures=Math.max(0,Number(health?.sync_failures_24h)||0);
    const conflicts=Math.max(0,Number(health?.sync_conflicts_24h)||0);
    const affected=Math.max(0,Number(alertSummary?.total_affected_accounts)||0);
    const stale=Math.max(0,Number(health?.accounts_with_stale_projects_24h)||0);
    const state=!health||!alertSummary?"partial":critical?"critical":warning||failures||conflicts?"warning":"normal";
    const stateLabels={partial:"بيانات جزئية — يلزم استكمال التحديث",critical:"توجد تنبيهات حرجة",warning:"توجد مؤشرات تحتاج مراجعة",normal:"لا توجد مؤشرات حرجة في البيانات الحالية"};
    const status=document.createElement("p");status.className="admin-operations-status";status.dataset.state=state;status.textContent=stateLabels[state];target.append(status);
    const metrics=[
      ["إخفاقات المزامنة · 24 ساعة",failures],
      ["تعارضات المزامنة · 24 ساعة",conflicts],
      ["حسابات ذات نشاط قديم",stale],
      ["حسابات متأثرة بالتنبيهات",affected],
      ["أنواع التنبيه النشطة",alerts.length],
      ["أحداث المزامنة · 24 ساعة",Math.max(0,Number(health?.sync_events_24h)||0)]
    ];
    const grid=document.createElement("div");grid.className="admin-operations-grid";
    for(const [label,value] of metrics){
      const card=document.createElement("article");card.className="admin-operations-metric";
      const caption=document.createElement("span");caption.textContent=label;
      const strong=document.createElement("strong");strong.textContent=value.toLocaleString("ar-DZ");
      card.append(caption,strong);grid.append(card);
    }
    target.append(grid);
    const meta=document.createElement("p");meta.className="admin-operations-meta";
    const generated=health?.generated_at||alertSummary?.generated_at;
    meta.textContent="مصادر البيانات: مؤشرات الصحة والتنبيهات المجمّعة. "+(generated?"آخر إنشاء للتقرير: "+new Date(generated).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"})+".":"وقت إنشاء التقرير غير متاح.")+" · لا يعرض هذا الملخص هويات الحسابات أو محتوى المشاريع.";
    target.append(meta);
    const actions=document.createElement("div");actions.className="admin-operations-actions";
    const refresh=document.createElement("button");refresh.type="button";refresh.className="btn btn-primary";refresh.textContent="تحديث المركز";
    refresh.addEventListener("click",()=>runAdminSyncDiagnostics());
    const details=document.createElement("button");details.type="button";details.className="btn btn-ghost";details.textContent="عرض التنبيهات والتشخيص";
    details.addEventListener("click",()=> $("adminSyncDiagnosticsList")?.scrollIntoView({behavior:"smooth",block:"start"}));
    actions.append(refresh,details);target.append(actions);
  }
  async function loadAdminSyncHealth(){
    if(!authUser||!supabaseClient||$("accountRole").textContent!=="مدير")return;
    const feedback=$("adminSyncHealthFeedback");
    if(feedback){feedback.textContent="جارٍ تحديث مؤشرات النشاط السحابي...";feedback.classList.remove("auth-error");}
    const latencyStartedAt=performance.now();
    const latencyEl=$("adminSyncHealthLatency");
    if(latencyEl)latencyEl.textContent="جارٍ القياس…";
    const {data,error}=await supabaseClient.rpc("admin_sync_health_overview");
    const roundTripMs=Math.max(0,Math.round(performance.now()-latencyStartedAt));
    if(error){if(latencyEl)latencyEl.textContent="تعذر القياس";throw error;}
    if(latencyEl)latencyEl.textContent=roundTripMs.toLocaleString("ar-DZ")+" ms";
    recordAdminSyncLatencySample(roundTripMs);
    const summary=data||{};
    adminSyncHealthSummary=summary;
    recordAdminSyncTrendSnapshot(summary);
    renderAdminOperationsOverview();
    const values={
      adminSyncActiveUsers:summary.active_users,
      adminSyncActiveProjects:summary.active_projects,
      adminSyncDeletedProjects:summary.deleted_projects,
      adminSyncProjects24h:summary.projects_updated_24h,
      adminSyncAccounts15m:summary.accounts_updated_15m,
      adminSyncStaleAccounts:summary.accounts_with_stale_projects_24h,
      adminSyncActiveDevices:summary.active_device_sessions,
      adminSyncUsersWithDevices:summary.users_with_active_devices,
      adminSyncDeviceSessionsLive90s:summary.device_sessions_live_90s,
      adminSyncDeviceSessionsStale90s15m:summary.device_sessions_stale_90s_15m,
      adminSyncDeviceSessionsDormant15m:summary.device_sessions_dormant_15m,
      adminSyncAccountsWithStaleDevices:summary.accounts_with_stale_device_sessions,
      adminSyncDeviceSessionsEnded24h:summary.device_sessions_ended_24h,
      adminSyncDeviceSessionsTotal:summary.device_sessions_total,
      adminSyncUnreadNotifications:summary.unread_notifications,
      adminSyncNotifications24h:summary.notifications_created_24h,
      adminSyncEvents24h:summary.sync_events_24h,
      adminSyncFailures24h:summary.sync_failures_24h,
      adminSyncConflicts24h:summary.sync_conflicts_24h
    };
    Object.entries(values).forEach(([id,value])=>{const el=$(id);if(el)el.textContent=Number(value||0).toLocaleString("ar-DZ");});
    const last=$("adminSyncLastUpdate");
    if(last)last.textContent=summary.last_cloud_update_at?new Date(summary.last_cloud_update_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"لا توجد تحديثات مسجلة";
    if(feedback)feedback.textContent="تم تحديث المؤشرات المجمّعة. وقت إنشاء التقرير: "+(summary.generated_at?new Date(summary.generated_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"الآن")+".";
    renderAdminSyncDiagnostics();
  }
  function renderAdminSyncOperationAuditSummary(){
    const summary=adminSyncOperationAuditSummary;
    const values={
      adminSyncAuditOperations24h:summary?.operations_24h,
      adminSyncAuditAccounts24h:summary?.accounts_24h,
      adminSyncAuditOperations7d:summary?.operations_7d,
      adminSyncAuditTotalOperations:summary?.total_operations,
      adminSyncAuditCloud24h:summary?.cloud_resolutions_24h,
      adminSyncAuditLocal24h:summary?.local_resolutions_24h,
      adminSyncAuditMerges24h:summary?.merges_24h,
      adminSyncAuditRestores24h:summary?.archive_restores_24h
    };
    Object.entries(values).forEach(([id,value])=>{const el=$(id);if(el)el.textContent=Number(value||0).toLocaleString("ar-DZ");});
    const latest=$("adminSyncAuditLatest");
    if(latest)latest.textContent=summary?.latest_operation_at?new Date(summary.latest_operation_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"لا توجد عمليات مسجلة";
    const chart=$("adminSyncAuditTrend");
    if(!chart)return;
    chart.replaceChildren();
    const rows=Array.isArray(summary?.daily_trend)?summary.daily_trend:[];
    if(!rows.length){const empty=document.createElement("p");empty.className="admin-sync-audit-empty";empty.textContent="لا توجد بيانات كافية لعرض الاتجاه اليومي.";chart.append(empty);return;}
    const max=Math.max(1,...rows.map(row=>Number(row.operations)||0));
    rows.forEach(row=>{
      const item=document.createElement("div");item.className="admin-sync-audit-day";
      const day=document.createElement("time");day.dateTime=String(row.day||"");day.textContent=row.day?new Date(row.day+"T12:00:00").toLocaleDateString("ar-DZ",{day:"2-digit",month:"short"}):"—";
      const track=document.createElement("div");track.className="admin-sync-audit-track";
      const bar=document.createElement("span");bar.className="admin-sync-audit-bar";bar.style.width=(Math.max(0,Number(row.operations)||0)/max*100)+"%";track.append(bar);
      const count=document.createElement("b");count.textContent=Number(row.operations||0).toLocaleString("ar-DZ");
      item.append(day,track,count);chart.append(item);
    });
  }
  async function loadAdminSyncOperationAuditSummary(){
    if(!authUser||!supabaseClient||$("accountRole")?.textContent!=="مدير")return;
    const feedback=$("adminSyncAuditFeedback");
    if(feedback){feedback.textContent="جارٍ تحميل ملخص قرارات الإصلاح…";feedback.classList.remove("auth-error");}
    const owner=authUser,ownerEpoch=syncOwnerEpoch;
    const {data,error}=await supabaseClient.rpc("admin_sync_operation_audit_overview");
    if(!isCurrentSyncOwner(owner,ownerEpoch)||$("accountRole")?.textContent!=="مدير")return;
    if(error)throw error;
    adminSyncOperationAuditSummary=data||{};
    renderAdminSyncOperationAuditSummary();
    if(feedback)feedback.textContent="تم تحديث المؤشرات المجمّعة دون إظهار معرفات الحسابات أو المشاريع. آخر تحديث: "+(adminSyncOperationAuditSummary.generated_at?new Date(adminSyncOperationAuditSummary.generated_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"الآن")+".";
  }
  function setAdminSyncAlertsFeedback(message,isError=false){
    const el=$("adminSyncAlertsFeedback");
    if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  async function loadAdminSyncAlerts(){
    if(!authUser||!supabaseClient||$("accountRole").textContent!=="مدير")return;
    setAdminSyncAlertsFeedback("جارٍ تحليل أحداث المزامنة الأخيرة...");
    const {data,error}=await supabaseClient.rpc("admin_sync_alerts_overview");
    if(error)throw error;
    const summary=data||{};
    adminSyncAlertSummary=summary;
    renderAdminOperationsOverview();
    const alerts=Array.isArray(summary.alerts)?summary.alerts:[];
    const labels={
      repeated_failures:{title:"تكرار فشل المزامنة",description:"ثلاث محاولات فاشلة أو أكثر للحساب خلال 30 دقيقة."},
      repeated_conflicts:{title:"تعارضات مزامنة متكررة",description:"تعارضان أو أكثر للحساب خلال 60 دقيقة."},
      unresolved_offline:{title:"انقطاع اتصال مستمر",description:"لم يُسجّل رجوع الاتصال بعد آخر انقطاع خلال 15 دقيقة."}
    };
    const list=$("adminSyncAlertsList");
    if(list)list.innerHTML=alerts.length?alerts.map(alert=>{
      const item=labels[alert.alert_type]||{title:"تنبيه مزامنة",description:"نشاط يحتاج إلى المراجعة."};
      const severity=alert.severity==="critical"?"is-critical":"is-warning";
      const latest=alert.latest_at?new Date(alert.latest_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="admin-sync-alert '+severity+'"><div class="admin-sync-alert-main"><b>'+escapeHTML(item.title)+'</b><p>'+escapeHTML(item.description)+'</p><small>آخر حدث: '+escapeHTML(latest)+'</small></div><div class="admin-sync-alert-counts"><strong>'+Number(alert.affected_accounts||0).toLocaleString("ar-DZ")+'</strong><span>حساب متأثر</span><strong>'+Number(alert.event_count||0).toLocaleString("ar-DZ")+'</strong><span>حدث مسجل</span></div></article>';
    }).join(""):'<p class="admin-sync-alert-empty">لا توجد أنماط أعطال تستدعي التنبيه حالياً.</p>';
    const generated=summary.generated_at?new Date(summary.generated_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"الآن";
    setAdminSyncAlertsFeedback("اكتمل التحليل: "+Number(summary.total_alert_types||0).toLocaleString("ar-DZ")+" أنواع تنبيه، و"+Number(summary.total_affected_accounts||0).toLocaleString("ar-DZ")+" حالات حساب مجمّعة. آخر تحليل: "+generated+".");
    renderAdminSyncDiagnostics();
  }
  function buildAdminSyncRootCauseAssessment(){
    const findings=[];
    const add=(level,title,detail,action,metadata={})=>findings.push({level,title,detail,action,source:metadata.source||"local",confidence:metadata.confidence||"محدودة",priorityScore:metadata.priorityScore??({critical:100,warning:70,info:35,ok:0}[level]||0),evidence:metadata.evidence||"مؤشر رصدي لا يثبت السبب الجذري."});
    if(!navigator.onLine){
      add("critical","انقطاع اتصال هذا الجهاز","المتصفح يعلن أن الجهاز غير متصل بالإنترنت؛ لا يمكن استنتاج حالة خدمة Supabase من هذه الإشارة وحدها.","استعد اتصال الشبكة أولاً، ثم انتظر إعادة الاتصال التلقائية. لا تمسح التخزين المحلي.",{source:"network",confidence:"مرتفعة لرصد انقطاع هذا الجهاز فقط",priorityScore:100,evidence:"navigator.onLine=false؛ لا يحدد ذلك حالة الخادم."});
    }else if(projectRealtimeStatus==="offline"||projectRealtimeStatus==="reconnecting"){
      const outage=projectRealtimeLastDisconnectAt?Math.max(0,Date.now()-projectRealtimeLastDisconnectAt):null;
      add(outage!==null&&outage>120000?"warning":"info","قناة Realtime غير مستقرة","حالة القناة: "+projectRealtimeStatus+(outage!==null?"؛ مدة الانقطاع الحالية نحو "+Math.round(outage/1000)+" ثانية.":".")+" هذا يرجّح مشكلة قناة أو شبكة، لكنه لا يحدد السبب النهائي.","تحقق من اتصال الجهاز وجلسة الدخول، ثم راقب عودة القناة. تجنب إنشاء قنوات إضافية أو إعادة تحميل متكرر.",{source:"realtime",confidence:"مرتفعة لرصد حالة القناة؛ محدودة للسبب",priorityScore:projectRealtimeStatus==="offline"?85:65,evidence:"حالة قناة Realtime المحلية ومدة الانقطاع."});
    }
    if(projectReconcileFailureCount>=3){
      const error=String(projectReconcileLastError||"").toLowerCase();
      let likely="تعذر تحديد الفئة من رسالة الخطأ المتاحة.";
      if(/jwt|token|auth|session|401|403/.test(error))likely="قد تكون جلسة الدخول أو صلاحية الوصول منتهية.";
      else if(/network|fetch|timeout|offline|connection/.test(error))likely="يرجح انقطاع الشبكة أو انتهاء مهلة الاتصال.";
      else if(/429|rate|too many/.test(error))likely="قد يكون هناك حد معدل طلبات مؤقت.";
      else if(/500|502|503|504|postgres|database|rpc/.test(error))likely="قد يكون الخلل في استجابة الخدمة أو قاعدة البيانات أو RPC.";
      add("warning","فشل متكرر في فحص الاتساق","عدد الإخفاقات المتتالية: "+projectReconcileFailureCount+". "+likely,"تحقق من الجلسة والشبكة أولاً. إذا استمر الخطأ، راجع سجلات Supabase باستخدام وقت المحاولة؛ لا تعِد إرسال تغييرات قديمة يدوياً.",{source:"reconciliation",confidence:"مرتفعة لوجود إخفاقات متكررة؛ محدودة لتحديد الفئة",priorityScore:80,evidence:"ثلاثة إخفاقات متتالية على الأقل؛ تصنيف رسالة الخطأ قرينة لا إثبات."});
    }
    const lastAttempt=projectReconcileLastAttemptAt?Date.parse(projectReconcileLastAttemptAt):null;
    if(projectReconcileTimer&&navigator.onLine&&document.visibilityState==="visible"&&!projectReconcileInProgress&&lastAttempt&&Date.now()-lastAttempt>130000){
      add("warning","مؤقت فحص الاتساق قد يكون متوقفاً","لم يُسجل تنفيذ محاولة فحص حديثة رغم أن الصفحة ظاهرة والاتصال متاح.","اترك مراقب الاستعادة يعمل؛ إذا لم يعد الفحص، أعد تحميل الصفحة بعد التأكد من حفظ التعديلات المحلية.",{source:"watchdog",confidence:"متوسطة",priorityScore:75,evidence:"تأخر المحاولة مع ظهور الصفحة وتوفر الاتصال."});
    }
    const latencyAlert=getAdminSyncLatencyAlert(readAdminSyncLatencyHistory());
    if(latencyAlert.state==="slow"){
      add("warning","بطء في استجابة مؤشرات الصحة","متوسط آخر القياسات "+latencyAlert.recent+" ms مقابل خط أساس "+latencyAlert.baseline+" ms. القياس يشمل الشبكة والمعالجة وحجم الاستجابة.","قارن النتيجة عبر عدة فترات، وافحص الشبكة وزمن استجابة RPC. لا تعتبر البطء وحده دليلاً على خلل قاعدة البيانات.",{source:"performance",confidence:"مرتفعة لرصد البطء؛ منخفضة لتحديد مصدره",priorityScore:55,evidence:"قياسات latency تشمل الشبكة والمعالجة وحجم الاستجابة."});
    }
    const degradation=getAdminSyncDegradationAlert();
    if(degradation.state==="degrading"){
      add("warning","تدهور تدريجي في المؤشرات المجمعة",degradation.reasons.join(" "),"راجع اتجاه الإخفاقات والتعارضات والحسابات ذات النشاط القديم، ثم طابق أوقات الارتفاع مع سجل أحداث المزامنة قبل اتخاذ إجراء.",{source:"aggregate-trend",confidence:"متوسطة بعد اجتياز جودة العينات",priorityScore:68,evidence:"تدهور مستمر عبر عينات مجمعة؛ لا يحدد الحساب أو السبب الفردي."});
    }
    if(!findings.length)add("ok","لم يظهر سبب محلي واضح","الاتصال المحلي وقناة Realtime وفحص الاتساق لا تعرض حالياً مؤشراً واضحاً ضمن البيانات المتاحة.","استمر في المراقبة. النتيجة لا تثبت سلامة جميع الأجهزة أو الخدمات.",{source:"local-overview",confidence:"محدودة",priorityScore:0,evidence:"لم يظهر مؤشر محلي ضمن نطاق الفحوص الحالية فقط."});
    const rank={critical:0,warning:1,info:2,ok:3};
    findings.sort((a,b)=>rank[a.level]-rank[b.level]||b.priorityScore-a.priorityScore);
    return findings;
  }

  function buildAdminSyncRepairPlan(assessment=buildAdminSyncRootCauseAssessment()){
    const rows=Array.isArray(assessment)?assessment.slice():[];
    const aggregate=adminSyncHealthSummary||{};
    const aggregateFailures=Number(aggregate.sync_failures_24h||0);
    const aggregateConflicts=Number(aggregate.sync_conflicts_24h||0);
    if(aggregateFailures>0)rows.push({level:aggregateFailures>=5?"critical":"warning",title:"إخفاقات سحابية مجمعة",detail:"سجلت المؤشرات المجمعة "+aggregateFailures.toLocaleString("ar-DZ")+" إخفاقاً خلال 24 ساعة؛ هذه أعداد مجمعة وليست تفاصيل حسابات.",action:"صدّر التقرير، وطابق أوقات الأحداث مع سجلات الخدمة قبل أي تدخل."});
    if(aggregateConflicts>0)rows.push({level:"warning",title:"تعارضات سحابية مجمعة",detail:"سجلت المؤشرات المجمعة "+aggregateConflicts.toLocaleString("ar-DZ")+" تعارضاً خلال 24 ساعة؛ لا تتوفر تفاصيل المشاريع ضمن هذه الخطة.",action:"راجع التعارضات من واجهة الحساب المالكة فقط، ولا تفرض الكتابة فوق البيانات."});
    if(syncConflicts.length)rows.push({level:"warning",title:"تعارضات محلية تحتاج مراجعة",detail:"يوجد "+syncConflicts.length.toLocaleString("ar-DZ")+" تعارض محلي محفوظ على هذا المتصفح.",action:"قارن النسختين من شاشة التعارضات وتحقق من النسخة الاحتياطية قبل اعتماد أي نسخة."});
    const plans=rows.map((finding,index)=>{
      const title=String(finding.title||"مؤشر مزامنة");
      const detail=String(finding.detail||"");
      const lower=title.toLowerCase();
      let priority="متوسطة",risk="منخفض",steps=[],blocked=false;
      if(title.includes("انقطاع اتصال")){
        priority="عاجلة";risk="منخفض";blocked=true;
        steps=["استعد اتصال الإنترنت على الجهاز.","تحقق من عودة حالة المتصفح إلى متصل.","اترك آلية إعادة الاتصال وفحص الاتساق تعمل؛ لا تكرر الطلبات يدوياً."];
      }else if(title.includes("Realtime")){
        priority="عالية";risk="منخفض";
        steps=["تحقق من الشبكة وجلسة الدخول الحالية.","راقب حالة قناة Realtime ومؤشر محاولات إعادة الاتصال.","تجنب إنشاء قناة إضافية أو فرض إعادة اتصال متكرر؛ دع مراقب الاستعادة يعمل."];
      }else if(title.includes("فشل متكرر")||title.includes("إخفاقات سحابية")){
        priority="عالية";risk="متوسط";
        steps=["صدّر تقرير التشخيص قبل أي تدخل.","طابق وقت آخر محاولة مع سجلات Supabase لتحديد فئة الخطأ.","تحقق من الجلسة والصلاحيات وحدود الطلبات قبل أي إعادة محاولة.","تحقق من وجود نسخة احتياطية حديثة وسلامتها قبل أي إجراء قد يؤثر في البيانات."];
      }else if(title.includes("مؤقت فحص")){
        priority="عالية";risk="متوسط";
        steps=["تأكد من ظهور الصفحة واتصال الجهاز.","انتظر دورة مراقب الاستعادة التالية.","إذا بقي المؤقت متوقفاً، احفظ التعديلات المحلية ثم أعد تحميل الصفحة.","تحقق من توفر نسخة احتياطية حديثة قبل أي تدخل لاحق."];
      }else if(title.includes("بطء")){
        priority="متوسطة";risk="منخفض";
        steps=["اجمع قياسات إضافية عبر فترات زمنية مختلفة.","قارن زمن الشبكة مع استجابة RPC وسجلات الخدمة.","لا تغيّر قاعدة البيانات اعتماداً على latency وحده."];
      }else if(title.includes("تدهور")){
        priority="عالية";risk="منخفض";
        steps=["راجع العينات المجمعة ومصدر كل مؤشر.","طابق أوقات الارتفاع مع سجل أحداث المزامنة.","صدّر تقرير التشخيص قبل أي تدخل، ولا تعدّل بيانات المشاريع بناءً على الاتجاه وحده."];
      }else if(title.includes("تعارض")){
        priority="عالية";risk="مرتفع";
        steps=["افتح شاشة التعارضات وعاين النسختين دون تعديلهما.","تحقق من هوية مالك المشروع وإصدار السحابة الحالي عبر الواجهة المعتمدة.","تحقق من وجود نسخة احتياطية حديثة وسلامتها.","اطلب موافقة المدير الصريحة قبل اعتماد أي نسخة؛ لا تفرض الكتابة فوق البيانات."];
      }else if(title.includes("جلسة")||detail.includes("جلسة الدخول")||detail.includes("صلاحية")){
        priority="عالية";risk="متوسط";
        steps=["تحقق من حالة جلسة الدخول داخل التطبيق.","استخدم مسار تسجيل الدخول أو التجديد المعتمد في التطبيق فقط.","لا تكشف رموز الوصول أو تنسخها ولا تعدّلها يدوياً."];
      }else if(title.includes("حد معدل")){
        priority="متوسطة";risk="منخفض";
        steps=["أوقف المحاولات اليدوية المتكررة مؤقتاً.","انتظر انتهاء فترة تحديد المعدل.","اترك سياسة إعادة المحاولة المتدرجة الحالية تتولى المحاولة التالية."];
      }else if(title.includes("خدمة")||detail.includes("قاعدة البيانات")||detail.includes("RPC")){
        priority="متوسطة";risk="متوسط";
        steps=["راجع سجلات Supabase حول وقت الفشل.","تحقق من حالة الخدمة ووجود migrations المطلوبة دون تطبيق أي تغيير.","لا تنفذ SQL أو تغيّر RLS أو تعدّل المخطط ضمن هذه الخطة."];
      }else{
        priority="مراقبة";risk="منخفض";
        steps=["استمر في مراقبة المؤشرات المتاحة.","أعد تشغيل التشخيص إذا ظهر إخفاق جديد."];
      }
      return {id:"sync-repair-"+(index+1),priority,title,reason:detail,steps,risk,requiresApproval:risk==="مرتفع"||risk==="متوسط",automated:false,manualOnly:true,blocked};
    });
    return {mode:"dry-run",generatedAt:new Date().toISOString(),executionEnabled:false,backupVerified:false,plans};
  }
  let adminSyncRepairDecisionRows=[];
  let adminSyncRepairDecisionOffset=0;
  let adminSyncRepairDecisionHasMore=false;
  let adminSyncRepairDecisionLoading=false;
  async function loadAdminSyncRepairDecisionHistory(){
    const append=arguments[0]?.append===true;
    const list=$("adminSyncRepairDecisionHistory"),summary=$("adminSyncRepairDecisionSummary");
    const moreButton=$("loadMoreAdminSyncRepairDecisionsBtn");
    if(!list||!summary||adminSyncRepairDecisionLoading)return;
    if(!authUser||!supabaseClient||$("accountRole").textContent!=="مدير"){
      adminSyncRepairDecisionRows=[];
      adminSyncRepairDecisionOffset=0;
      adminSyncRepairDecisionHasMore=false;
      if(moreButton)moreButton.hidden=true;
      list.innerHTML='<p class="admin-sync-diagnostic-empty">سجل القرارات متاح للمدير النشط فقط.</p>';
      summary.textContent="غير متاح.";
      return;
    }
    const actorId=authUser.id;
    if(!append){adminSyncRepairDecisionRows=[];adminSyncRepairDecisionOffset=0;adminSyncRepairDecisionHasMore=false;}
    adminSyncRepairDecisionLoading=true;
    if(moreButton){moreButton.disabled=true;moreButton.textContent="جارٍ تحميل المزيد...";}
    summary.textContent=append?"جارٍ تحميل الدفعة التالية...":"جارٍ تحميل سجل القرارات المركزي...";
    try{
      const start=adminSyncRepairDecisionOffset;
      const {data,error}=await supabaseClient.from("admin_sync_repair_decisions")
        .select("id,actor_user_id,decision,plan_item_id,plan_title,risk,reason,created_at")
        .order("created_at",{ascending:false}).order("id",{ascending:false})
        .range(start,start+49);
      if(error)throw error;
      if(!authUser||authUser.id!==actorId||$("accountRole").textContent!=="مدير")return;
      const rows=Array.isArray(data)?data:[];
      adminSyncRepairDecisionRows=append?adminSyncRepairDecisionRows.concat(rows):rows;
      adminSyncRepairDecisionOffset+=rows.length;
      adminSyncRepairDecisionHasMore=rows.length===50;
      renderAdminSyncRepairDecisionHistory();
      renderAdminSyncDecisionPeriodReport();
    }catch(error){
      if(!append){adminSyncRepairDecisionRows=[];adminSyncRepairDecisionOffset=0;}
      summary.textContent="تعذر تحميل سجل القرارات: "+(error.message||"خطأ غير متوقع");
      throw error;
    }finally{
      adminSyncRepairDecisionLoading=false;
      if(moreButton){
        moreButton.hidden=!adminSyncRepairDecisionHasMore;
        moreButton.disabled=false;
        moreButton.textContent="تحميل 50 قراراً إضافياً";
      }
    }
  }
  function getFilteredAdminSyncRepairDecisions(){
    const decision=$("adminSyncDecisionFilter")?.value||"all";
    const risk=$("adminSyncRiskFilter")?.value||"all";
    const search=String($("adminSyncDecisionSearch")?.value||"").trim().toLocaleLowerCase("ar");
    const actor=String($("adminSyncDecisionActorFilter")?.value||"").trim().toLowerCase();
    const from=$("adminSyncDecisionDateFrom")?.value||"";
    const to=$("adminSyncDecisionDateTo")?.value||"";
    return adminSyncRepairDecisionRows.filter(item=>{
      if(decision!=="all"&&item.decision!==decision)return false;
      if(risk!=="all"&&item.risk!==risk)return false;
      if(actor&&!String(item.actor_user_id||"").toLowerCase().includes(actor))return false;
      const stamp=Date.parse(item.created_at||"");
      if(from&&(!Number.isFinite(stamp)||stamp<Date.parse(from+"T00:00:00")))return false;
      if(to&&(!Number.isFinite(stamp)||stamp>Date.parse(to+"T23:59:59.999")))return false;
      if(search&&!((String(item.plan_title||"")+" "+String(item.reason||"")).toLocaleLowerCase("ar").includes(search)))return false;
      return true;
    });
  }
  function renderAdminSyncRepairDecisionHistory(){
    const list=$("adminSyncRepairDecisionHistory"),summary=$("adminSyncRepairDecisionSummary");
    if(!list||!summary)return;
    if(!authUser||$("accountRole").textContent!=="مدير"){
      list.innerHTML='<p class="admin-sync-diagnostic-empty">سجل القرارات متاح للمدير النشط فقط.</p>';
      summary.textContent="غير متاح.";
      return;
    }
    const history=getFilteredAdminSyncRepairDecisions();
    const approvals=history.filter(item=>item.decision==="approved").length;
    const rejections=history.filter(item=>item.decision==="rejected").length;
    const highRisk=history.filter(item=>item.risk==="مرتفع").length;
    summary.textContent="ضمن "+adminSyncRepairDecisionRows.length+" قراراً محمّلاً: "+history.length+" مطابق · موافقات "+approvals+" · رفض "+rejections+" · مخاطر مرتفعة "+highRisk+".";
    const moreButton=$("loadMoreAdminSyncRepairDecisionsBtn");
    if(moreButton)moreButton.hidden=!adminSyncRepairDecisionHasMore;
    list.innerHTML=history.length?history.map(item=>{
      const actor=String(item.actor_user_id||"");
      const actorLabel=actor?"مدير • "+actor.slice(-6):"مدير غير محدد";
      const date= item.created_at?new Date(item.created_at).toLocaleString("ar-DZ"):"تاريخ غير محدد";
      return '<article class="admin-sync-decision-item"><header><b>'+escapeHTML(item.plan_title)+'</b><span data-decision="'+escapeHTML(item.decision)+'">'+(item.decision==="approved"?"موافقة إرشادية":"رفض")+'</span></header><p>'+escapeHTML(item.reason)+'</p><small>'+escapeHTML(date)+' · '+escapeHTML(actorLabel)+' · المخاطر: '+escapeHTML(item.risk)+' · لم يبدأ أي تنفيذ</small></article>';
    }).join(""):'<p class="admin-sync-diagnostic-empty">لا توجد قرارات تطابق عوامل التصفية.</p>';
  }
  function buildAdminSyncDecisionPeriodReport(days=30,now=Date.now()){
    const periodDays=[7,30,90].includes(Number(days))?Number(days):30;
    const end=now,start=end-periodDays*86400000,previousStart=start-periodDays*86400000;
    const valid=adminSyncRepairDecisionRows.map(row=>({...row,_at:Date.parse(row.created_at||"")})).filter(row=>Number.isFinite(row._at));
    const summarize=rows=>({total:rows.length,approved:rows.filter(row=>row.decision==="approved").length,rejected:rows.filter(row=>row.decision==="rejected").length,highRisk:rows.filter(row=>row.risk==="مرتفع").length,approvalRate:rows.length?Math.round(rows.filter(row=>row.decision==="approved").length/rows.length*100):0});
    const current=summarize(valid.filter(row=>row._at>=start&&row._at<=end));
    const previous=summarize(valid.filter(row=>row._at>=previousStart&&row._at<start));
    const delta=key=>current[key]-previous[key];
    return {generatedAt:new Date(now).toISOString(),periodDays,coverage:"القرارات المحمّلة في هذه الجلسة فقط",current:{from:new Date(start).toISOString(),to:new Date(end).toISOString(),...current},previous:{from:new Date(previousStart).toISOString(),to:new Date(start).toISOString(),...previous},delta:{total:delta("total"),approved:delta("approved"),rejected:delta("rejected"),highRisk:delta("highRisk"),approvalRate:delta("approvalRate")},completeHistory:false};
  }
  function getAdminSyncDecisionRiskAlert(report){
    const current=report?.current||{};
    const total=Number(current.total)||0,rejected=Number(current.rejected)||0,highRisk=Number(current.highRisk)||0;
    const rejectionRate=total?Math.round(rejected/total*100):0;
    const highRiskRate=total?Math.round(highRisk/total*100):0;
    if(total<10)return {state:"insufficient",sampleSize:total,minimumSample:10,rejectionRate,highRiskRate,thresholds:{warning:{rejectionRate:40,highRiskRate:20},critical:{rejectionRate:60,highRiskRate:35}},reasons:[]};
    const reasons=[];
    if(rejectionRate>=40)reasons.push("نسبة الرفض بلغت "+rejectionRate+"%");
    if(highRiskRate>=20)reasons.push("نسبة القرارات عالية المخاطر بلغت "+highRiskRate+"%");
    const critical=rejectionRate>=60||highRiskRate>=35;
    return {state:critical?"critical":reasons.length?"warning":"normal",sampleSize:total,minimumSample:10,rejectionRate,highRiskRate,thresholds:{warning:{rejectionRate:40,highRiskRate:20},critical:{rejectionRate:60,highRiskRate:35}},reasons};
  }
  const ADMIN_SYNC_UNIFIED_ALERT_HISTORY_KEY="aiProjectsHub.adminSyncUnifiedAlertHistory.v1";
  const ADMIN_SYNC_UNIFIED_ALERT_STATE_KEY="aiProjectsHub.adminSyncUnifiedAlertState.v1";
  function readAdminSyncUnifiedAlertHistory(){
    try{
      const rows=JSON.parse(localStorage.getItem(ADMIN_SYNC_UNIFIED_ALERT_HISTORY_KEY)||"[]");
      return Array.isArray(rows)?rows.filter(row=>row&&Number.isFinite(Number(row.at))&&typeof row.state==="string").slice(-40):[];
    }catch{return [];}
  }
  function buildAdminSyncUnifiedAlertSnapshot(){
    const active=[];
    if(authUser&&$("accountRole")?.textContent==="مدير"){
      const assessment=buildAdminSyncRootCauseAssessment();
      assessment.forEach(item=>{
        if(["critical","warning"].includes(item.level))active.push({source:"sync",severity:item.level,title:String(item.title||"تنبيه المزامنة"),detail:String(item.detail||"")});
      });
      const report=buildAdminSyncDecisionPeriodReport(Number($("adminSyncDecisionPeriod")?.value||30));
      const decisionAlert=getAdminSyncDecisionRiskAlert(report);
      if(["warning","critical"].includes(decisionAlert.state))active.push({source:"decisions",severity:decisionAlert.state,title:"مخاطر قرارات التدقيق",detail:decisionAlert.reasons.join("؛ ")});
    }
    const rank={critical:0,warning:1};
    active.sort((a,b)=>rank[a.severity]-rank[b.severity]);
    const state=active.some(item=>item.severity==="critical")?"critical":active.length?"warning":"normal";
    return {state,active:active.slice(0,20),count:active.length};
  }
  function recordAdminSyncUnifiedAlertTransition(snapshot,at=Date.now()){
    if(!snapshot||!["critical","warning","normal"].includes(snapshot.state))return;
    try{
      const previous=localStorage.getItem(ADMIN_SYNC_UNIFIED_ALERT_STATE_KEY)||"unknown";
      const signature=JSON.stringify(snapshot.active.map(item=>({source:item.source,severity:item.severity,title:item.title})));
      const previousSignature=localStorage.getItem(ADMIN_SYNC_UNIFIED_ALERT_STATE_KEY+".signature")||"";
      const rows=readAdminSyncUnifiedAlertHistory();
      const latest=rows[rows.length-1];
      const latestSignature=latest?.signature||JSON.stringify((latest?.alerts||[]).map(item=>({source:item.source,severity:item.severity,title:item.title})));
      const changed=previous!==snapshot.state||previousSignature!==signature;
      const alreadyRecorded=latest&&latest.state===snapshot.state&&latestSignature===signature;
      if(changed&&!alreadyRecorded){
        rows.push({at,state:snapshot.state,previous,activeCount:snapshot.count,signature,alerts:snapshot.active.map(item=>({source:item.source,severity:item.severity,title:item.title}))});
        localStorage.setItem(ADMIN_SYNC_UNIFIED_ALERT_HISTORY_KEY,JSON.stringify(rows.slice(-40)));
      }
      if(changed){
        localStorage.setItem(ADMIN_SYNC_UNIFIED_ALERT_STATE_KEY,snapshot.state);
        localStorage.setItem(ADMIN_SYNC_UNIFIED_ALERT_STATE_KEY+".signature",signature);
      }
    }catch{}
  }
  function getFilteredAdminSyncUnifiedAlertHistory(){
    const state=$("adminSyncUnifiedAlertStateFilter")?.value||"all";
    const source=$("adminSyncUnifiedAlertSourceFilter")?.value||"all";
    const query=String($("adminSyncUnifiedAlertSearch")?.value||"").trim().toLocaleLowerCase("ar");
    const from=$("adminSyncUnifiedAlertDateFrom")?.value||"";
    const to=$("adminSyncUnifiedAlertDateTo")?.value||"";
    const fromTime=from?new Date(from+"T00:00:00").getTime():null;
    const toTime=to?new Date(to+"T23:59:59.999").getTime():null;
    return readAdminSyncUnifiedAlertHistory().filter(row=>{
      if(state!=="all"&&row.state!==state)return false;
      const alerts=Array.isArray(row.alerts)?row.alerts:[];
      if(source!=="all"&&!alerts.some(item=>item.source===source))return false;
      const at=Number(row.at);
      if(fromTime!==null&&at<fromTime)return false;
      if(toTime!==null&&at>toTime)return false;
      if(query&&!alerts.some(item=>String(item.title||"").toLocaleLowerCase("ar").includes(query)))return false;
      return true;
    }).sort((a,b)=>Number(b.at)-Number(a.at));
  }
  function renderAdminSyncUnifiedAlerts(){
    const target=$("adminSyncUnifiedAlerts"),historyTarget=$("adminSyncUnifiedAlertHistory"),summary=$("adminSyncUnifiedAlertSummary");
    if(!target||!historyTarget||!summary)return;
    if(!authUser||$("accountRole")?.textContent!=="مدير"){
      target.textContent="مركز التنبيهات متاح للمدير النشط فقط.";
      historyTarget.innerHTML="";
      summary.textContent="غير متاح.";
      return;
    }
    const snapshot=buildAdminSyncUnifiedAlertSnapshot();
    recordAdminSyncUnifiedAlertTransition(snapshot);
    target.dataset.state=snapshot.state;
    const stateLabel={normal:"لا توجد تنبيهات نشطة",warning:"توجد تنبيهات تحتاج مراجعة",critical:"توجد تنبيهات حرجة"}[snapshot.state];
    target.innerHTML="<strong>"+stateLabel+"</strong>"+(snapshot.active.length?'<ul>'+snapshot.active.map(item=>'<li data-severity="'+item.severity+'"><b>'+escapeHTML(item.title)+'</b><p>'+escapeHTML(item.detail)+'</p><small>'+ (item.source==="decisions"?"قرارات التدقيق":"المزامنة") +'</small></li>').join("")+"</ul>":'<p class="admin-sync-diagnostic-empty">لا توجد حالياً إشارات تحذير من المصادر المتاحة.</p>');
    const allRows=readAdminSyncUnifiedAlertHistory();
    const rows=getFilteredAdminSyncUnifiedAlertHistory();
    summary.textContent="المعروض "+rows.length+" من "+allRows.length+" انتقالاً محلياً · الحد الأقصى 40 حدثاً على هذا المتصفح.";
    historyTarget.innerHTML=rows.length?rows.map(row=>{
      const time=new Date(Number(row.at)).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"});
      const label=row.state==="critical"?"حالة حرجة":row.state==="warning"?"تحذير":row.state==="normal"?"عودة إلى الحالة الطبيعية":"حالة أخرى";
      const names=(row.alerts||[]).map(item=>String(item.title||"تنبيه")).join("، ");
      const previousLabel=row.previous==="critical"?"حرجة":row.previous==="warning"?"تحذير":row.previous==="normal"?"طبيعية":"غير معروفة";
      const details=(row.alerts||[]).map(item=>'<li><b>'+escapeHTML(item.title||"تنبيه")+'</b><span>'+ (item.source==="decisions"?"قرارات التدقيق":"المزامنة") +' · '+(item.severity==="critical"?"حرج":item.severity==="warning"?"تحذير":"معلومة") +'</span></li>').join("");
      return '<li data-state="'+escapeHTML(row.state)+'"><details><summary><b>'+label+'</b><span>'+escapeHTML(time)+'</span><small>'+escapeHTML(names||"لا توجد تنبيهات نشطة")+'</small></summary><div class="admin-sync-alert-event-detail"><p>الحالة السابقة: '+escapeHTML(previousLabel)+' · الحالة الحالية: '+escapeHTML(label)+'</p><p>عدد التنبيهات عند التسجيل: '+Number(row.activeCount||0)+'</p>'+(details?'<ul>'+details+'</ul>':'<p>لم تكن هناك تنبيهات نشطة عند هذا الانتقال.</p>')+'</div></details></li>';
    }).join(""):'<li class="admin-sync-alert-history-empty">لا توجد انتقالات تطابق عوامل التصفية الحالية.</li>';
  }
  function exportAdminSyncUnifiedAlertHistory(){
    if(!authUser||$("accountRole")?.textContent!=="مدير")return;
    const rows=getFilteredAdminSyncUnifiedAlertHistory();
    const csv=[["التاريخ","الحالة","الحالة السابقة","عدد التنبيهات","المصادر والعناوين"],...rows.map(row=>[new Date(Number(row.at)).toISOString(),row.state,row.previous,row.activeCount,(row.alerts||[]).map(item=>item.source+":"+item.title).join(" | ")])]
      .map(row=>row.map(value=>'"'+String(value??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const blob=new Blob(["\\uFEFF",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-unified-alert-history-filtered.csv";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }

  function renderAdminSyncDecisionPeriodReport(){
    const target=$("adminSyncDecisionPeriodReport");if(!target)return;
    if(!authUser||$("accountRole").textContent!=="مدير"){target.textContent="التقرير متاح للمدير النشط فقط.";return;}
    const report=buildAdminSyncDecisionPeriodReport(Number($("adminSyncDecisionPeriod")?.value||30));
    const riskAlert=getAdminSyncDecisionRiskAlert(report);
    const alertTarget=$("adminSyncDecisionRiskAlert");
    if(alertTarget){
      const states={insufficient:["insufficient","بيانات غير كافية"],normal:["normal","لا توجد إشارة خطر وفق العتبات الحالية"],warning:["warning","تنبيه مراجعة"],critical:["critical","تنبيه مرتفع"]};
      const [state,label]=states[riskAlert.state];
      alertTarget.dataset.state=state;
      alertTarget.innerHTML="<strong>"+label+"</strong><p>"+(riskAlert.state==="insufficient"?"يلزم 10 قرارات على الأقل؛ العينة الحالية: "+riskAlert.sampleSize+".":"الرفض: "+riskAlert.rejectionRate+"% (تنبيه عند 40%، مرتفع عند 60%) · عالية المخاطر: "+riskAlert.highRiskRate+"% (تنبيه عند 20%، مرتفع عند 35%).")+"</p>"+(riskAlert.reasons.length?"<small>"+riskAlert.reasons.map(escapeHTML).join(" · ")+"</small>":"");
    }
    renderAdminSyncUnifiedAlerts();
    const metric=(label,current,previous,change)=>'<article class="admin-sync-period-metric"><span>'+label+'</span><strong>'+current+'</strong><small>الفترة السابقة: '+previous+' · التغير: '+(change>0?"+":"")+change+'</small></article>';
    target.innerHTML='<div class="admin-sync-period-grid">'+metric("إجمالي القرارات",report.current.total,report.previous.total,report.delta.total)+metric("الموافقات",report.current.approved,report.previous.approved,report.delta.approved)+metric("الرفض",report.current.rejected,report.previous.rejected,report.delta.rejected)+metric("قرارات عالية المخاطر",report.current.highRisk,report.previous.highRisk,report.delta.highRisk)+'</div><p class="admin-sync-diagnostic-note">نسبة الموافقة: '+report.current.approvalRate+'% مقابل '+report.previous.approvalRate+'% في الفترة السابقة (التغير '+(report.delta.approvalRate>0?"+":"")+report.delta.approvalRate+' نقطة مئوية).</p><p class="admin-sync-diagnostic-note">التقرير مبني على '+report.coverage+'؛ قد لا يشمل كل قرارات الفترة إذا تجاوز السجل هذا الحد.</p>';
  }
  function exportAdminSyncDecisionPeriodReport(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    const report=buildAdminSyncDecisionPeriodReport(Number($("adminSyncDecisionPeriod")?.value||30));
    report.riskAlert=getAdminSyncDecisionRiskAlert(report);
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-decision-period-report.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  function exportFilteredAdminSyncRepairDecisionsCsv(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    const rows=getFilteredAdminSyncRepairDecisions();
    const columns=["created_at","decision","plan_title","risk","reason","actor_user_id"];
    const csv=[columns.join(","),...rows.map(row=>columns.map(key=>'"'+String(row[key]??"").replace(/"/g,'""')+'"').join(","))].join("\r\n");
    const blob=new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-repair-decisions-filtered.csv";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  async function recordAdminSyncRepairDecision(planItem,decision,reason){
    if(!authUser||!supabaseClient||$("accountRole").textContent!=="مدير")throw new Error("يجب تسجيل الدخول بحساب مدير نشط.");
    if(!planItem||!["approved","rejected"].includes(decision)||String(reason||"").trim().length<5)throw new Error("القرار أو سبب القرار غير صالح.");
    const actorId=authUser.id;
    const {error}=await supabaseClient.from("admin_sync_repair_decisions").insert({
      actor_user_id:actorId,
      decision,
      plan_item_id:String(planItem.id||"").slice(0,100),
      plan_title:String(planItem.title||"خطة مزامنة").slice(0,180),
      risk:["منخفض","متوسط","مرتفع"].includes(planItem.risk)?planItem.risk:"غير محدد",
      reason:String(reason).trim().slice(0,1000)
    });
    if(error)throw error;
    if(!authUser||authUser.id!==actorId)throw new Error("تغيرت جلسة المدير قبل اكتمال العملية.");
  }
  async function exportAdminSyncRepairDecisionHistory(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    await loadAdminSyncRepairDecisionHistory();
    const report={generatedAt:new Date().toISOString(),source:"supabase.admin_sync_repair_decisions",central:true,executionEnabled:false,decisions:adminSyncRepairDecisionRows};
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-repair-decisions.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
  }
  async function handleAdminSyncRepairDecision(event){
    const button=event.target.closest("[data-sync-repair-decision]");
    if(!button||!authUser||$("accountRole").textContent!=="مدير")return;
    const plan=buildAdminSyncRepairPlan();
    const item=plan.plans.find(row=>row.id===button.dataset.repairId);
    if(!item)return;
    const decision=button.dataset.syncRepairDecision;
    const reason=prompt(decision==="approved"?"اكتب سبب الموافقة الإرشادية (5 أحرف على الأقل؛ لن يتم تنفيذ الإصلاح):":"اكتب سبب رفض الخطة (5 أحرف على الأقل):");
    if(reason===null)return;
    if(reason.trim().length<5){alert("سبب القرار يجب ألا يقل عن 5 أحرف.");return;}
    button.disabled=true;
    try{
      await recordAdminSyncRepairDecision(item,decision,reason);
      await loadAdminSyncRepairDecisionHistory();
      const summary=$("adminSyncRepairPlanSummary");
      if(summary)summary.textContent="سُجل القرار مركزياً في Supabase؛ الموافقة لا تنفذ أي إصلاح ولا تغيّر بيانات المشاريع.";
    }catch(error){alert("تعذر حفظ القرار في السجل المركزي: "+(error.message||"خطأ غير معروف"));}
    finally{button.disabled=false;}
  }
  function renderAdminSyncRepairPlan(){
    const list=$("adminSyncRepairPlanList"),summary=$("adminSyncRepairPlanSummary");
    if(!list||!summary)return;
    if(!authUser||$("accountRole").textContent!=="مدير"){
      list.innerHTML='<p class="admin-sync-diagnostic-empty">خطة الإصلاح متاحة للمدير فقط.</p>';
      summary.textContent="لا توجد خطة معروضة.";
      return;
    }
    const plan=buildAdminSyncRepairPlan();
    if(!plan.plans.length){
      list.innerHTML='<p class="admin-sync-diagnostic-empty">لا توجد مؤشرات تستدعي خطة إصلاح.</p>';
    }else{
      list.innerHTML=plan.plans.map(item=>'<article class="admin-sync-repair-item" data-risk="'+escapeHTML(item.risk)+'"><header><span>'+escapeHTML(item.priority)+'</span><b>'+escapeHTML(item.title)+'</b></header><p>'+escapeHTML(item.reason)+'</p><ol>'+item.steps.map(step=>'<li>'+escapeHTML(step)+'</li>').join("")+'</ol><small>المخاطر: '+escapeHTML(item.risk)+' · '+(item.requiresApproval?"يتطلب موافقة مدير قبل أي إجراء مؤثر":"مراجعة يدوية فقط")+(item.blocked?" · متوقف حتى استعادة الاتصال":"")+'</small><div class="admin-sync-decision-actions"><button type="button" class="btn btn-ghost" data-sync-repair-decision="approved" data-repair-id="'+escapeHTML(item.id)+'">تسجيل موافقة</button><button type="button" class="btn btn-ghost" data-sync-repair-decision="rejected" data-repair-id="'+escapeHTML(item.id)+'">تسجيل رفض</button></div></article>').join("");
    }
    list.querySelectorAll("[data-sync-repair-decision]").forEach(button=>button.addEventListener("click",handleAdminSyncRepairDecision));
    summary.textContent="خطة إرشادية فقط: "+plan.plans.length+" بنداً. لا ينفذ النظام أي إصلاح، والتحقق من النسخة الاحتياطية شرط يدوي قبل الإجراء المؤثر.";
    renderAdminSyncRepairDecisionHistory();
    loadAdminSyncRepairDecisionHistory().catch(error=>{const historySummary=$("adminSyncRepairDecisionSummary");if(historySummary)historySummary.textContent="تعذر تحميل السجل المركزي: "+(error.message||"خطأ اتصال");});
  }
  function exportAdminSyncRepairPlan(){
    if(!authUser||$("accountRole").textContent!=="مدير")return;
    const plan=buildAdminSyncRepairPlan();
    const report={...plan,privacy:{containsProjectPayloads:false,containsProjectNames:false,uploadedToServer:false}};
    const blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="ai-projects-hub-sync-repair-plan.json";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    const summary=$("adminSyncRepairPlanSummary");
    if(summary)summary.textContent="تم تصدير خطة Dry-run محلياً؛ لم يُنفذ أي إجراء ولم يُرفع الملف إلى الخادم.";
  }
  function renderAdminSyncDiagnostics(){
    const list=$("adminSyncDiagnosticsList");
    const feedback=$("adminSyncDiagnosticsFeedback");
    if(!list)return;
    const health=adminSyncHealthSummary;
    const alertSummary=adminSyncAlertSummary;
    if(!health&&!alertSummary){
      list.innerHTML='<p class="admin-sync-diagnostic-empty">شغّل التشخيص لتحميل مؤشرات الصحة والتنبيهات.</p>';
      if(feedback)feedback.textContent="لم يبدأ التشخيص بعد.";
      renderAdminSyncTimelineReport();
      return;
    }
    const items=[];
    const add=(level,title,detail,action)=>items.push({level,title,detail,action,source:"aggregate",confidence:"محدودة",priorityScore:({critical:100,warning:70,info:35,ok:0}[level]||0),evidence:"مؤشرات مجمعة خلال آخر 24 ساعة."});
    buildAdminSyncRootCauseAssessment().forEach(item=>items.push(item));
    if(health){
      const events=Number(health.sync_events_24h||0);
      const failures=Number(health.sync_failures_24h||0);
      const conflicts=Number(health.sync_conflicts_24h||0);
      const failureRate=events>0?failures/events:0;
      if(failures>0){
        const critical=failures>=5||(events>=5&&failureRate>=0.25);
        add(critical?"critical":"warning","إخفاقات مزامنة مسجلة",failures.toLocaleString("ar-DZ")+" إخفاق خلال 24 ساعة"+(events>0?" (نسبة تقريبية "+Math.round(failureRate*100)+"٪ من الأحداث المسجلة).":"."),"تحقق من اتصال الإنترنت وحالة جلسة الدخول، ثم افتح قائمة المشاريع وانتظر اكتمال طابور المزامنة. لا تحذف النسخة المحلية أثناء التشخيص.");
      }
      if(conflicts>0){
        const critical=conflicts>=5;
        add(critical?"critical":"warning","تعارضات بيانات تحتاج مراجعة",conflicts.toLocaleString("ar-DZ")+" تعارض خلال 24 ساعة.","راجع شاشة التعارضات وقارن النسخة المحلية بالسحابية قبل اختيار النسخة المعتمدة. لا تفرض الكتابة فوق النسخة الأخرى تلقائياً.");
      }
      const stale=Number(health.accounts_with_stale_projects_24h||0);
      if(stale>0)add("info","نشاط سحابي قديم لبعض الحسابات",stale.toLocaleString("ar-DZ")+" حساباً لديه مشاريع لم تسجل تحديثاً خلال 24 ساعة.","قد يكون ذلك بسبب عدم النشاط وليس عطلاً. قارن المؤشر بآخر وقت تحديث وبأحداث المزامنة قبل اعتباره مشكلة.");
      const activeUsers=Number(health.active_users||0);
      const devices=Number(health.active_device_sessions||0);
      if(activeUsers>0&&devices===0)add("info","لا توجد نبضات أجهزة حديثة","لم تُسجّل جلسات أجهزة نشطة خلال آخر دقيقتين وقت إنشاء التقرير.","هذا لا يثبت انقطاع الخدمة؛ قد لا يكون أي مستخدم نشطاً. أعد الفحص أثناء استخدام التطبيق.");
      if(failures===0&&conflicts===0)add("ok","لا توجد إخفاقات أو تعارضات مسجلة","لم تسجل قاعدة البيانات إخفاقات أو تعارضات خلال آخر 24 ساعة.","استمر في مراقبة المؤشرات؛ غياب الأحداث لا يضمن أن كل جهاز متصل حالياً.");
    }
    if(alertSummary){
      const alerts=Array.isArray(alertSummary.alerts)?alertSummary.alerts:[];
      const unresolved=alerts.find(item=>item.alert_type==="unresolved_offline");
      if(unresolved)add(unresolved.severity==="critical"?"critical":"warning","انقطاع اتصال لم يُسجّل رجوعه",Number(unresolved.affected_accounts||0).toLocaleString("ar-DZ")+" حساب متأثر وفق التنبيه المجمّع.","تحقق من توفر الشبكة ثم أعد فتح التطبيق. لا تعتبر التنبيه محلولاً إلا بعد تسجيل حدث عودة الاتصال.");
      if(alerts.length===0&&(!health||Number(health.sync_failures_24h||0)===0))add("ok","لا توجد أنماط تنبيه نشطة","لم ترصد قواعد التنبيه الحالية نمط فشل متكرر أو تعارضات متكررة أو انقطاعاً مستمراً.","أعد تشغيل التشخيص بعد فترة أو عند ظهور مشكلة جديدة.");
    }
    if(items.length===0)add("info","بيانات التشخيص غير مكتملة","تعذر الحصول على مؤشرات كافية لإصدار تقييم.","أعد المحاولة وتأكد من الاتصال وقاعدة البيانات.");
    const rank={critical:0,warning:1,info:2,ok:3};
    items.sort((x,y)=>rank[x.level]-rank[y.level]||(Number(y.priorityScore)||0)-(Number(x.priorityScore)||0));
    const labels={critical:"حرج",warning:"تحذير",info:"معلومة",ok:"سليم"};
    list.innerHTML=items.map((item,index)=>'<article class="admin-sync-diagnostic is-'+item.level+'"><div><span class="admin-sync-diagnostic-status">'+labels[item.level]+'</span>'+(index===0&&item.level!=="ok"?'<span class="admin-sync-diagnostic-priority">أولوية الفحص الأولى</span>':'')+'<b>'+escapeHTML(item.title)+'</b><p>'+escapeHTML(item.detail)+'</p><small class="admin-sync-diagnostic-evidence"><strong>قوة الرصد:</strong> '+escapeHTML(item.confidence||"محدودة")+' · <strong>المصدر:</strong> '+escapeHTML(item.source||"غير محدد")+' · '+escapeHTML(item.evidence||"مؤشر إرشادي.")+'</small><small><strong>الإجراء المقترح:</strong> '+escapeHTML(item.action)+'</small></div></article>').join("");
    const critical=items.filter(item=>item.level==="critical").length;
    const warnings=items.filter(item=>item.level==="warning").length;
    if(feedback)feedback.textContent=critical?"التشخيص اكتشف "+critical.toLocaleString("ar-DZ")+" مؤشرات حرجة و"+warnings.toLocaleString("ar-DZ")+" تحذيرات. هذه توصيات إرشادية وليست إصلاحاً تلقائياً.":warnings?"التشخيص اكتشف "+warnings.toLocaleString("ar-DZ")+" تحذيرات تحتاج مراجعة.":"لم تظهر مؤشرات حرجة في البيانات المتاحة؛ راجع الملاحظات المعلوماتية أيضاً.";
    renderAdminSyncRepairPlan();
    renderAdminSyncUnifiedAlerts();
    renderAdminSyncTimelineReport();
  }
  async function runAdminSyncDiagnostics(){
    const feedback=$("adminSyncDiagnosticsFeedback");
    if(feedback)feedback.textContent="جارٍ جمع مؤشرات الصحة والتنبيهات...";
    const results=await Promise.allSettled([loadAdminSyncHealth(),loadAdminSyncAlerts()]);
    const errors=results.filter(result=>result.status==="rejected");
    renderAdminSyncDiagnostics();
    renderAdminOperationsOverview();
    if(errors.length&&feedback){feedback.textContent="اكتمل التشخيص جزئياً؛ تعذر تحميل "+errors.length.toLocaleString("ar-DZ")+" مصدر. "+errors.map(result=>result.reason?.message||"خطأ اتصال").join("؛ ");feedback.classList.add("auth-error");}
    else if(feedback)feedback.classList.remove("auth-error");
  }
  async function loadAdminDashboard(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.rpc("admin_dashboard_summary");
    if(error)throw error;
    const summary=data||{};
    $("adminUserCount").textContent=Number(summary.user_count||0).toLocaleString("ar-DZ");
    $("adminProjectCount").textContent=Number(summary.project_count||0).toLocaleString("ar-DZ");
    $("adminCompletedProjectCount").textContent=Number(summary.completed_project_count||0).toLocaleString("ar-DZ");
    const labels={project_created:"إنشاء مشروع",project_updated:"تعديل مشروع",project_deleted:"حذف مشروع"};
    const icons={project_created:"＋",project_updated:"✎",project_deleted:"−"};
    const rows=Array.isArray(summary.recent_activity)?summary.recent_activity:[];
    $("adminActivityList").innerHTML=rows.length?rows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const owner=item.full_name||item.email||"مستخدم";
      return '<article class="activity-item"><span class="activity-icon">'+(icons[item.action]||"•")+'</span><div class="activity-copy"><b>'+escapeHTML(labels[item.action]||"نشاط")+' · '+escapeHTML(owner)+'</b><span>'+escapeHTML(item.entity_name||"مشروع")+(item.email&&item.full_name?" — "+escapeHTML(item.email):"")+'</span></div><time datetime="'+escapeHTML(item.created_at||"")+'">'+escapeHTML(date)+'</time></article>';
    }).join(""):'<p class="activity-empty">لا توجد أنشطة مسجلة حتى الآن.</p>';
    const feedback=$("adminDashboardFeedback");
    if(feedback)feedback.textContent="تم تحديث الإحصاءات وعرض "+rows.length+" من أحدث الأنشطة.";
  }
  function setAdminActivityFeedback(message,isError=false){
    const el=$("adminActivityHistoryFeedback");
    if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  function renderAdminActivityHistory(){
    const labels={project_created:"إنشاء مشروع",project_updated:"تعديل مشروع",project_deleted:"حذف مشروع"};
    const rows=adminActivityRows;
    $("adminActivityHistoryList").innerHTML=rows.length?'<div class="admin-activity-table-wrap"><table class="admin-activity-table"><thead><tr><th>التاريخ</th><th>المستخدم</th><th>البريد الإلكتروني</th><th>العملية</th><th>المشروع</th></tr></thead><tbody>'+rows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<tr><td>'+escapeHTML(date)+'</td><td>'+escapeHTML(item.full_name||"—")+'</td><td>'+escapeHTML(item.email||"—")+'</td><td>'+escapeHTML(labels[item.action]||item.action||"—")+'</td><td>'+escapeHTML(item.entity_name||"—")+'</td></tr>';
    }).join("")+'</tbody></table></div>':'<p class="activity-empty">لا توجد أنشطة مطابقة لهذا الفلتر.</p>';
    $("exportAdminActivityBtn").disabled=!rows.length;
  }
  async function loadAdminActivityHistory(){
    if(!authUser||!supabaseClient)return;
    setAdminActivityFeedback("جارٍ تحميل سجل الأنشطة...");
    const selected=$("adminActivityFilter").value;
    const {data,error}=await supabaseClient.rpc("admin_list_activity_logs",{
      p_limit:200,p_action:selected==="all"?null:selected
    });
    if(error)throw error;
    adminActivityRows=Array.isArray(data)?data:[];
    renderAdminActivityHistory();
    setAdminActivityFeedback("تم تحميل "+adminActivityRows.length+" عملية. الحد الأقصى للعرض 200 عملية.");
  }
  function exportAdminActivityHistory(){
    if(!adminActivityRows.length)return;
    const headers=["التاريخ","المستخدم","البريد الإلكتروني","العملية","المشروع"];
    const labels={project_created:"إنشاء مشروع",project_updated:"تعديل مشروع",project_deleted:"حذف مشروع"};
    const values=adminActivityRows.map(item=>[
      item.created_at?new Date(item.created_at).toLocaleString("ar-DZ"): "",
      item.full_name||"",item.email||"",labels[item.action]||item.action||"",item.entity_name||""
    ]);
    const csv=[headers,...values].map(row=>row.map(value=>{
      let cell=String(value??"");
      if(/^[=+@-]/.test(cell))cell="'"+cell;
      return '"'+cell.replace(/"/g,'""')+'"';
    }).join(",")).join("\r\n");
    const blob=new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement("a");
    anchor.href=url;
    anchor.download="ai-projects-hub-activity-"+new Date().toISOString().slice(0,10)+".csv";
    document.body.appendChild(anchor);anchor.click();anchor.remove();
    URL.revokeObjectURL(url);
  }
  function renderAccountQuota(){
    const text=$("accountQuotaText"),bar=$("accountQuotaBar");
    if(!text||!bar)return;
    const used=projects.length,limit=accountProjectLimit;
    text.textContent=used+" من "+limit+" مشروع مستخدم";
    bar.style.width=Math.min(100,limit?used/limit*100:0)+"%";
    $("accountQuotaPanel").classList.toggle("quota-full",used>=limit);
  }
  async function loadAccountQuota(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.from("user_project_quotas").select("max_projects").eq("user_id",authUser.id).maybeSingle();
    if(error)throw error;
    accountProjectLimit=Number(data?.max_projects)||10;
    renderAccountQuota();
  }
  function setAdminPaymentsFeedback(message,isError=false){const el=$("adminPaymentsFeedback");if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}}
  function setPlanPricingFeedback(message,isError=false){
    const el=$("planPricingFeedback");if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  async function loadAdminPlanPricing(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.from("subscription_plans").select("slug,name,price_amount,billing_period_days,is_active").order("display_order");
    if(error)throw error;
    $("adminPlanPricingList").innerHTML=(data||[]).map(plan=>{
      const free=plan.slug==="free";
      return '<div class="admin-plan-price-row"><div><b>'+escapeHTML(plan.name)+'</b><small>'+(free?'الخطة الأساسية':'خطة مدفوعة')+'</small></div><label>السعر (دج)<input type="number" min="'+(free?'0':'1')+'" max="100000000" step="1" value="'+(plan.price_amount??(free?0:""))+'" data-plan-price="'+escapeHTML(plan.slug)+'" '+(free?'readonly':'')+'></label><label>المدة (يوم)<input type="number" min="1" max="3650" step="1" value="'+Number(plan.billing_period_days||30)+'" data-plan-days="'+escapeHTML(plan.slug)+'"></label><button class="btn btn-ghost" data-plan-price-save="'+escapeHTML(plan.slug)+'" type="button">حفظ السعر</button></div>';
    }).join("");
    setPlanPricingFeedback("الأسعار قابلة للتعديل. زر الدفع يظهر للمستخدم بعد تحديد سعر الخطة.");
  }
  async function savePlanPricing(slug){
    const amountInput=document.querySelector('[data-plan-price="'+CSS.escape(slug)+'"]');
    const daysInput=document.querySelector('[data-plan-days="'+CSS.escape(slug)+'"]');
    const amount=slug==="free"?0:Number(amountInput?.value);
    const days=Number(daysInput?.value||30);
    if(slug!=="free"&&(!Number.isInteger(amount)||amount<1||amount>100000000))throw new Error("أدخل سعراً صحيحاً بالدينار الجزائري.");
    if(!Number.isInteger(days)||days<1||days>3650)throw new Error("مدة الاشتراك يجب أن تكون بين يوم و3650 يوماً.");
    const {error}=await supabaseClient.rpc("admin_update_plan_pricing",{p_plan_slug:slug,p_price_amount:amount,p_billing_period_days:days});
    if(error)throw error;
    setPlanPricingFeedback("تم حفظ سعر ومدة "+slug+".");
    await loadAdminPlanPricing();
    await loadAccountPlan();
  }
  function setPlanRequestsFeedback(message,isError=false){
    const el=$("planRequestsFeedback");if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  async function submitPlanRequest(planSlug){
    if(!authUser||!supabaseClient)return;
    const feedback=$("accountPlanRequestFeedback");
    if(feedback)feedback.textContent="جارٍ إرسال طلب الترقية...";
    const {error}=await supabaseClient.from("plan_upgrade_requests").insert({user_id:authUser.id,requested_plan_slug:planSlug,status:"pending"});
    if(error){
      if(error.code==="23505")throw new Error("لديك طلب ترقية قيد المراجعة بالفعل.");
      throw error;
    }
    if(feedback)feedback.textContent="تم إرسال طلبك. ستظهر حالة المراجعة هنا بعد تحديث الحساب.";
  }
  async function loadAdminPlanRequests(){
    if(!authUser||!supabaseClient)return;
    setPlanRequestsFeedback("جارٍ تحميل الطلبات...");
    const {data,error}=await supabaseClient.rpc("admin_list_plan_requests");
    if(error)throw error;
    const rows=Array.isArray(data)?data:[];
    const statuses={pending:"قيد المراجعة",approved:"مقبول",rejected:"مرفوض"};
    $("adminPlanRequestsList").innerHTML=rows.length?rows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const pending=item.status==="pending";
      return '<article class="admin-plan-request"><div class="admin-plan-request-info"><b>'+escapeHTML(item.requested_plan_name||item.requested_plan_slug)+'</b><span>'+escapeHTML(item.full_name||item.email||"مستخدم")+' · '+escapeHTML(item.email||"")+'</span><small>'+escapeHTML(date)+' · '+(statuses[item.status]||item.status)+'</small></div>'+(pending?'<div class="admin-plan-request-actions"><input type="text" maxlength="500" data-request-note="'+escapeHTML(item.id)+'" placeholder="ملاحظة للقرار (اختياري)"><input type="date" data-request-expiry="'+escapeHTML(item.id)+'" aria-label="انتهاء الخطة (اختياري)"><div><button class="btn btn-primary" data-request-approve="'+escapeHTML(item.id)+'" type="button">موافقة وتفعيل</button><button class="btn btn-ghost" data-request-reject="'+escapeHTML(item.id)+'" type="button">رفض</button></div></div>':'')+'</article>';
    }).join(""):'<p class="activity-empty">لا توجد طلبات ترقية حتى الآن.</p>';
    setPlanRequestsFeedback("عدد الطلبات المعروضة: "+rows.length);
  }
  async function reviewPlanRequest(requestId,decision){
    const note=document.querySelector('[data-request-note="'+CSS.escape(requestId)+'"]')?.value||"";
    const expiry=document.querySelector('[data-request-expiry="'+CSS.escape(requestId)+'"]')?.value||"";
    let expiresAt=null;
    if(expiry){const parsed=new Date(expiry+"T23:59:59");if(Number.isNaN(parsed.getTime()))throw new Error("تاريخ الانتهاء غير صالح.");expiresAt=parsed.toISOString();}
    const {error}=await supabaseClient.rpc("admin_review_plan_request",{
      p_request_id:requestId,p_decision:decision,p_admin_note:note,p_expires_at:expiresAt
    });
    if(error)throw error;
    setPlanRequestsFeedback(decision==="approved"?"تمت الموافقة وتفعيل الخطة وتحديث الحصة.":"تم رفض طلب الترقية.");
    await loadAdminPlanRequests();await loadAdminUsers();
  }
  async function startPlanPayment(planSlug){
    const feedback=$("accountPlanRequestFeedback");
    if(feedback)feedback.textContent="جارٍ إنشاء رابط الدفع الآمن...";
    const {data,error}=await supabaseClient.functions.invoke("chargily-create-checkout",{body:{plan_slug:planSlug}});
    if(error)throw new Error(data?.error||error.message||"تعذر الاتصال بخدمة الدفع.");
    if(data?.error)throw new Error(data.error);
    if(!data?.checkout_url)throw new Error("لم يتم استلام رابط الدفع من المزود.");
    if(feedback)feedback.textContent="تم إنشاء رابط الدفع. سيتم تحويلك إلى صفحة Chargily الآمنة.";
    window.location.assign(data.checkout_url);
  }
  async function loadPaymentHistory(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.from("subscription_payments")
      .select("id,amount_dzd,status,created_at,paid_at")
      .eq("user_id",authUser.id).order("created_at",{ascending:false}).limit(5);
    if(error)throw error;
    const labels={pending:"بانتظار الدفع",paid:"مدفوعة",failed:"فشلت",canceled:"أُلغيت",expired:"منتهية"};
    $("accountPaymentHistory").innerHTML=(data||[]).length?(data||[]).map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<div class="payment-history-item"><span>'+escapeHTML(date)+'</span><b>'+Number(item.amount_dzd).toLocaleString("ar-DZ")+' دج</b><small class="payment-status payment-status-'+escapeHTML(item.status)+'">'+(labels[item.status]||escapeHTML(item.status))+'</small></div>';
    }).join(""):'<p class="activity-empty">لا توجد عمليات دفع بعد.</p>';
  }

  async function loadAdminPayments(){
    if(!authUser||!supabaseClient)return;
    const status=$("adminPaymentStatusFilter")?.value||"all";
    $("adminPaymentsFeedback").textContent="جارٍ تحميل معاملات الدفع...";
    const {data,error}=await supabaseClient.rpc("admin_list_subscription_payments",{p_status:status,p_limit:100});
    if(error)throw error;
    const result=data||{},summary=result.summary||{},rows=Array.isArray(result.payments)?result.payments:[];
    const money=value=>Number(value||0).toLocaleString("ar-DZ")+" دج";
    $("adminPaymentSummary").innerHTML=[
      ["كل المعاملات",summary.total_count||0],
      ["مدفوعة",summary.paid_count||0],
      ["بانتظار الدفع",summary.pending_count||0],
      ["إجمالي المقبوضات",money(summary.paid_total_dzd)]
    ].map(([label,value])=>'<article class="admin-stat"><span>'+label+'</span><strong>'+escapeHTML(value)+'</strong></article>').join("");
    const labels={pending:"بانتظار الدفع",paid:"مدفوعة",failed:"فشلت",canceled:"أُلغيت",expired:"منتهية"};
    $("adminPaymentsList").innerHTML=rows.length?rows.map(item=>{
      const date=item.created_at?new Date(item.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const paid=item.paid_at?new Date(item.paid_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const customer=item.full_name||item.email||"مستخدم";
      return '<article class="admin-payment-row"><div class="admin-payment-main"><b>'+escapeHTML(customer)+'</b><span>'+escapeHTML(item.email||"")+' · '+escapeHTML(item.plan_name||"خطة")+'</span><small>إنشاء: '+escapeHTML(date)+' · الدفع: '+escapeHTML(paid)+'</small></div><div class="admin-payment-meta"><b>'+money(item.amount_dzd)+'</b><span>'+Number(item.billing_period_days||0)+' يوم · '+escapeHTML(item.provider||"")+'</span><small class="payment-status payment-status-'+escapeHTML(item.status)+'">'+(labels[item.status]||escapeHTML(item.status))+'</small></div></article>';
    }).join(""):'<p class="activity-empty">لا توجد معاملات ضمن هذا التصنيف.</p>';
    $("adminPaymentsFeedback").textContent="عُرضت "+rows.length+" معاملة كحد أقصى 100 سجل في القائمة. إجمالي المقبوضات يشمل جميع المعاملات المدفوعة.";
  }

  async function loadAccountPlan(){
    if(!authUser||!supabaseClient)return;
    const [{data:subscription,error:subError},{data:plans,error:plansError}]=await Promise.all([
      supabaseClient.from("user_subscriptions").select("status,started_at,expires_at,subscription_plans(slug,name,description,max_projects,price_label,features)").eq("user_id",authUser.id).maybeSingle(),
      supabaseClient.from("subscription_plans").select("slug,name,description,max_projects,price_label,price_amount,billing_period_days,features").eq("is_active",true).order("display_order")
    ]);
    if(subError)throw subError;if(plansError)throw plansError;
    const plan=subscription?.subscription_plans||null;
    const names={active:"نشطة",pending:"بانتظار التفعيل",canceled:"ملغاة",expired:"منتهية"};
    $("accountPlanName").textContent=plan?.name||"الخطة المجانية";
    const expiry=subscription?.expires_at?new Date(subscription.expires_at).toLocaleDateString("ar-DZ"):"دون تاريخ انتهاء";
    const isCurrent=subscription?.status==="active"&&(!subscription.expires_at||new Date(subscription.expires_at)>new Date());
    $("accountPlanStatus").textContent=(names[subscription?.status]||"نشطة")+" · "+(isCurrent?"سارية":"تُطبق الحصة المجانية")+" · "+expiry;
    const {data:myRequests,error:requestError}=await supabaseClient.from("plan_upgrade_requests").select("status,requested_plan_slug,created_at").eq("user_id",authUser.id).order("created_at",{ascending:false}).limit(3);
    if(requestError)throw requestError;
    const latestRequest=(myRequests||[])[0];
    const requestFeedback=$("accountPlanRequestFeedback");
    const requestLabels={pending:"قيد المراجعة",approved:"تمت الموافقة",rejected:"تم رفضه"};
    if(requestFeedback)requestFeedback.textContent=latestRequest?"آخر طلب ترقية ("+latestRequest.requested_plan_slug+"): "+(requestLabels[latestRequest.status]||latestRequest.status)+".":"يمكنك إرسال طلب ترقية من إحدى الخطط أعلاه.";

    // Read the effective quota from the same per-user table enforced by PostgreSQL.
    // The plan card remains descriptive; an administrator may set a custom account quota.
    await loadAccountQuota();
    const currentSlug=plan?.slug||"free";
    $("availablePlans").innerHTML=(plans||[]).map(item=>{
      const features=Array.isArray(item.features)?item.features:[];
      return '<article class="available-plan '+(item.slug===currentSlug&&isCurrent?'is-current':'')+'"><div class="available-plan-top"><b>'+escapeHTML(item.name)+'</b><span>'+escapeHTML(item.price_label||"")+'</span></div><p>'+escapeHTML(item.description||"")+'</p><strong>'+Number(item.max_projects||0)+' مشروع</strong><ul>'+features.map(feature=>'<li>'+escapeHTML(feature)+'</li>').join("")+'</ul>'+(item.slug===currentSlug&&isCurrent?'<span class="plan-current-label">خطتك الحالية</span>':(item.slug!=="free"?'<div class="plan-action-buttons"><button class="btn btn-primary plan-pay-btn" data-pay-plan="'+escapeHTML(item.slug)+'" type="button" '+(!(Number(item.price_amount)>0)?'disabled':'')+'>'+(Number(item.price_amount)>0?'الدفع الآن':'حدد السعر أولاً')+'</button><button class="btn btn-ghost plan-request-btn" data-request-plan="'+escapeHTML(item.slug)+'" type="button">طلب مراجعة إدارية</button></div>':''))+'</article>';
    }).join("");
    await loadPaymentHistory();
    const paymentReturn=new URLSearchParams(window.location.search).get("payment");
    if(paymentReturn==="success"&&$("accountPlanRequestFeedback"))$("accountPlanRequestFeedback").textContent="عُدت من بوابة الدفع. ننتظر تأكيد Chargily قبل تفعيل اشتراكك.";
    if(paymentReturn==="failure"&&$("accountPlanRequestFeedback"))$("accountPlanRequestFeedback").textContent="لم تكتمل عملية الدفع. يمكنك المحاولة مجدداً.";
  }
  async function updateUserSubscription(userId){
    const plan=document.querySelector('[data-admin-plan="'+CSS.escape(userId)+'"]');
    const status=document.querySelector('[data-admin-sub-status="'+CSS.escape(userId)+'"]');
    const expiry=document.querySelector('[data-admin-sub-expiry="'+CSS.escape(userId)+'"]');
    if(!plan||!status||!expiry)return;
    let expiresAt=null;
    if(expiry.value){
      const parsed=new Date(expiry.value+"T23:59:59");
      if(Number.isNaN(parsed.getTime()))throw new Error("تاريخ انتهاء الاشتراك غير صالح.");
      expiresAt=parsed.toISOString();
    }
    const {error}=await supabaseClient.rpc("admin_assign_subscription",{
      p_target_user_id:userId,p_plan_slug:plan.value,p_status:status.value,p_expires_at:expiresAt
    });
    if(error)throw error;
    setAdminFeedback("تم تحديث خطة واشتراك الحساب.");
    await loadAdminUsers();
    if(userId===authUser.id){await loadAccountQuota();await loadAccountPlan();}
  }
  async function updateUserQuota(userId){
    const input=document.querySelector('[data-admin-quota="'+CSS.escape(userId)+'"]');
    if(!input)return;
    const value=Number(input.value);
    if(!Number.isInteger(value)||value<1||value>500)throw new Error("يجب أن تكون الحصة رقماً صحيحاً بين 1 و500.");
    const {error}=await supabaseClient.rpc("admin_set_project_quota",{p_target_user_id:userId,p_max_projects:value});
    if(error)throw error;
    setAdminFeedback("تم تحديث حصة المشاريع إلى "+value+".");
    await loadAdminUsers();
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
  function setAccountBackupFeedback(message,isError=false){
    const el=$("accountBackupsFeedback");
    if(el){el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));}
  }
  async function loadAccountBackupSettings(){
    if(!authUser||!supabaseClient)return;
    const ownerId=authUser.id;
    const {data,error}=await supabaseClient.from("account_backup_settings").select("daily_enabled,weekly_enabled").eq("user_id",ownerId).maybeSingle();
    if(error)throw error;
    if(!authUser||authUser.id!==ownerId)return;
    $("dailyBackupEnabled").checked=Boolean(data?.daily_enabled);
    $("weeklyBackupEnabled").checked=Boolean(data?.weekly_enabled);
  }
  async function saveAccountBackupSettings(){
    if(!authUser||!supabaseClient)return;
    const ownerId=authUser.id,button=$("saveBackupScheduleBtn");
    button.disabled=true;
    try{
      const payload={user_id:ownerId,daily_enabled:$("dailyBackupEnabled").checked,weekly_enabled:$("weeklyBackupEnabled").checked,updated_at:new Date().toISOString()};
      const {error}=await supabaseClient.from("account_backup_settings").upsert(payload,{onConflict:"user_id"});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)return;
      $("backupScheduleFeedback").textContent="تم حفظ إعدادات النسخ التلقائي. يبدأ التنفيذ في موعد الجدولة التالي.";
      $("backupScheduleFeedback").classList.remove("auth-error");
    }catch(error){
      $("backupScheduleFeedback").textContent="تعذر حفظ الإعدادات: "+(error.message||"خطأ غير معروف");
      $("backupScheduleFeedback").classList.add("auth-error");
    }finally{button.disabled=false;}
  }

  async function loadAccountBackupEvents(){
    if(!authUser||!supabaseClient)return;
    const ownerId=authUser.id;
    const {data,error}=await supabaseClient.from("account_backup_events").select("event_type,outcome,details,created_at").eq("user_id",ownerId).order("created_at",{ascending:false}).limit(20);
    if(error)throw error;
    if(!authUser||authUser.id!==ownerId)return;
    const labels={created:"إنشاء نسخة",verified:"فحص سلامة",restore_succeeded:"استعادة ناجحة",restore_rejected:"محاولة استعادة مرفوضة"};
    $("accountBackupEventsList").innerHTML=data?.length?data.map(event=>{
      const date=new Date(event.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"});
      const status=event.outcome==="success"?"نجاح":event.outcome==="warning"?"تحذير":"فشل";
      return '<div class="backup-event-row"><span><b>'+escapeHTML(labels[event.event_type]||event.event_type)+'</b><small>'+escapeHTML(date)+'</small></span><small>'+escapeHTML(status)+'</small></div>';
    }).join(""):'<p class="activity-empty">لا توجد عمليات مسجلة بعد.</p>';
  }
  async function verifyAccountBackup(backupId,button){
    if(!authUser||!supabaseClient||!backupId)return;
    const ownerId=authUser.id;button.disabled=true;
    try{
      const {data,error}=await supabaseClient.rpc("verify_account_backup",{p_backup_id:backupId});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)return;
      if(data?.valid)setAccountBackupFeedback("اجتازت النسخة فحص السلامة. الحجم: "+Number(data.size_bytes||0).toLocaleString("ar-DZ")+" بايت.");
      else setAccountBackupFeedback("تحذير: فشل فحص سلامة النسخة. تم منع استخدامها للاستعادة.",true);
      await loadAccountBackupEvents();
    }catch(error){setAccountBackupFeedback("تعذر فحص النسخة: "+(error.message||"خطأ غير معروف"),true);}
    finally{button.disabled=false;}
  }

  function stableBackupValue(value){
    if(Array.isArray(value))return value.map(stableBackupValue);
    if(value&&typeof value==="object")return Object.keys(value).sort().reduce((out,key)=>{if(key!=="_cloudVersion")out[key]=stableBackupValue(value[key]);return out;},{});
    return value;
  }
  function backupProjectFingerprint(value){return JSON.stringify(stableBackupValue(value||{}));}
  function currentLocalBackupProject(projectId){
    const active=projects.find(item=>String(item.id)===String(projectId));
    if(active)return {state:"active",data:active};
    const deleted=deletedProjects.find(item=>String(item.id)===String(projectId));
    if(deleted)return {state:"deleted",data:deleted.project||{}};
    return {state:"missing",data:null};
  }
  async function openAccountBackupProjectRestore(backupId,button){
    if(!authUser||!supabaseClient||!backupId)return;
    if(!navigator.onLine||!cloudReady){setAccountBackupFeedback("يلزم اتصال سحابي نشط لمقارنة النسخة الحالية قبل الاستعادة.",true);return;}
    if(syncInProgress||syncConflicts.length){setAccountBackupFeedback("أوقف الاستعادة الجزئية حتى تنتهي المزامنة وتُحل التعارضات المفتوحة.",true);return;}
    const ownerId=authUser.id;button.disabled=true;
    try{
      await syncAllProjects();
      if(!authUser||authUser.id!==ownerId)return;
      if(syncConflicts.length)throw new Error("توجد تعارضات مزامنة مفتوحة. حلّها ثم أعد المحاولة.");
      const {data,error}=await supabaseClient.rpc("list_account_backup_projects",{p_backup_id:backupId});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)return;
      selectedAccountBackupId=backupId;selectedBackupProjectId=null;selectedBackupProjectStateToken=null;selectedBackupProjectLocalFingerprint=null;
      $("accountBackupProjectList").innerHTML=(data?.projects||[]).map(item=>'<button type="button" class="backup-project-choice" data-backup-project-id="'+escapeHTML(item.id)+'"><span><b>'+escapeHTML(item.name||"مشروع بدون اسم")+'</b><small>'+ (item.deleted?"كان في سلة المحذوفات":"كان نشطاً")+'</small></span><span>معاينة ←</span></button>').join("")||'<p class="activity-empty">لا تحتوي هذه النسخة على مشاريع.</p>';
      $("accountBackupProjectPreview").hidden=true;
      $("accountBackupProjectFeedback").textContent="";
      $("accountBackupProjectList").querySelectorAll("[data-backup-project-id]").forEach(el=>el.addEventListener("click",()=>previewAccountBackupProject(el.dataset.backupProjectId,el)));
      $("accountBackupProjectRestoreDialog").showModal();
    }catch(error){setAccountBackupFeedback("تعذر تحميل مشاريع النسخة: "+(error.message||"خطأ غير معروف"),true);}
    finally{button.disabled=false;}
  }
  async function previewAccountBackupProject(projectId,button){
    if(!authUser||!supabaseClient||!selectedAccountBackupId||!projectId)return;
    const ownerId=authUser.id;
    $("accountBackupProjectList").querySelectorAll("button").forEach(el=>el.disabled=true);
    try{
      const {data,error}=await supabaseClient.rpc("preview_account_backup_project",{p_backup_id:selectedAccountBackupId,p_project_id:projectId});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)return;
      selectedBackupProjectId=projectId;selectedBackupProjectStateToken=data.state_token;
      const project=data.project||{};
      const current=currentLocalBackupProject(projectId);
      selectedBackupProjectLocalFingerprint=backupProjectFingerprint(current);
      const currentData=current.data||{};
      const keys=[...new Set([...Object.keys(currentData).filter(key=>key!=="_cloudVersion"),...Object.keys(project)])].sort();
      const changed=keys.filter(key=>backupProjectFingerprint(currentData[key])!==backupProjectFingerprint(project[key]));
      const fieldLabels={title:"العنوان",name:"الاسم",description:"الوصف",status:"الحالة",category:"التصنيف",tasks:"المهام",updatedAt:"تاريخ التحديث"};
      $("accountBackupProjectPreviewTitle").textContent=project.title||project.name||project.projectName||"معاينة المشروع";
      $("accountBackupProjectPreviewMeta").textContent="نسخة بتاريخ "+new Date(data.created_at).toLocaleString("ar-DZ")+" · "+(current.state==="active"?"المشروع موجود حالياً":current.state==="deleted"?"المشروع موجود في سلة المحذوفات":"المشروع غير موجود حالياً")+". ستتم استعادة هذا المشروع فقط.";
      $("accountBackupProjectDiff").textContent=current.state==="missing"?"مقارنة النسخ: سيُعاد إنشاء المشروع من النسخة الاحتياطية.":changed.length?"الحقول المختلفة بين الحالة الحالية والنسخة: "+changed.map(key=>fieldLabels[key]||key).join("، "):"لا توجد اختلافات في الحقول بين الحالة الحالية والنسخة.";
      $("accountBackupProjectPreviewBody").textContent=JSON.stringify(project,null,2);
      $("accountBackupProjectPreview").hidden=false;
      $("accountBackupProjectFeedback").textContent="تم تحميل المعاينة ومقارنة الحقول. لم تُنفّذ أي استعادة بعد.";
    }catch(error){$("accountBackupProjectFeedback").textContent="تعذرت المعاينة: "+(error.message||"خطأ غير معروف");}
    finally{$("accountBackupProjectList").querySelectorAll("button").forEach(el=>el.disabled=false);}
  }
  async function restoreAccountBackupProject(){
    if(!authUser||!supabaseClient||!selectedAccountBackupId||!selectedBackupProjectId||!selectedBackupProjectStateToken)return;
    if(!navigator.onLine||!cloudReady){$("accountBackupProjectFeedback").textContent="يلزم اتصال سحابي نشط قبل الاستعادة.";return;}
    if(syncInProgress||syncPending||syncQueueTimer||readSyncQueue(authUser.id).length||syncConflicts.length){$("accountBackupProjectFeedback").textContent="توجد تغييرات محلية أو عناصر في قائمة المزامنة. نفّذ المزامنة وانتظر تفريغ القائمة ثم أعد معاينة المشروع قبل الاستعادة.";return;}
    if(selectedBackupProjectLocalFingerprint!==backupProjectFingerprint(currentLocalBackupProject(selectedBackupProjectId))){$("accountBackupProjectFeedback").textContent="تغيرت البيانات المحلية بعد المعاينة. أعد المزامنة ثم افتح المعاينة من جديد؛ لم تُستبدل أي بيانات.";selectedBackupProjectId=null;selectedBackupProjectStateToken=null;selectedBackupProjectLocalFingerprint=null;return;}
    if(!confirm("سيتم استبدال بيانات هذا المشروع وحده بالنسخة المحددة. لن تتغير بقية المشاريع. هل تريد المتابعة؟"))return;
    const ownerId=authUser.id,queueRevisionAtStart=syncQueueRevision,localFingerprintAtStart=selectedBackupProjectLocalFingerprint,button=$("restoreAccountBackupProjectBtn");button.disabled=true;
    try{
      const {data,error}=await supabaseClient.rpc("restore_account_backup_project",{p_backup_id:selectedAccountBackupId,p_project_id:selectedBackupProjectId,p_expected_state_token:selectedBackupProjectStateToken});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)throw new Error("تغير الحساب بعد تنفيذ الاستعادة.");
      const {data:row,error:rowError}=await supabaseClient.from("projects").select("data,version,deleted_at").eq("user_id",ownerId).eq("id",selectedBackupProjectId).single();
      if(rowError)throw rowError;
      if(!authUser||authUser.id!==ownerId)return;
      const localNow=currentLocalBackupProject(selectedBackupProjectId);
      if(syncQueueRevision!==queueRevisionAtStart||readSyncQueue(ownerId).length||backupProjectFingerprint(localNow)!==localFingerprintAtStart){
        if(localNow?.data)recordSyncConflict({...localNow.data,id:selectedBackupProjectId},{id:selectedBackupProjectId,data:row.data,version:row.version},"تغيّرت البيانات المحلية أو قائمة المزامنة أثناء استعادة النسخة السحابية؛ احتُفظ بالتعديل المحلي للمراجعة ولم يُستبدل محلياً.");
        $("accountBackupProjectFeedback").textContent="اكتملت الاستعادة السحابية، لكن حدث تعديل محلي أثناءها. احتفظنا بالتعديل المحلي وسجلنا تعارضاً؛ راجعه قبل أي مزامنة.";
        selectedBackupProjectId=null;selectedBackupProjectStateToken=null;selectedBackupProjectLocalFingerprint=null;
        renderSyncConflicts();renderSyncHealth();
        return;
      }
      const restored={...row.data,_cloudVersion:Number(row.version)};
      projects=projects.filter(p=>p.id!==restored.id);
      deletedProjects=deletedProjects.filter(p=>p.id!==restored.id);
      projects.push(restored);
      selectedBackupProjectId=null;selectedBackupProjectStateToken=null;selectedBackupProjectLocalFingerprint=null;
      localStorage.setItem(storageKey,JSON.stringify(projects));saveDeletedProjects();
      syncHealthState="success";syncLastSuccessAt=new Date().toISOString();localStorage.setItem(KEY+":user:"+owner.id+":last-sync-success",syncLastSuccessAt);
      render();renderTrash();renderSyncHealth();
      $("accountBackupProjectFeedback").textContent="تمت استعادة المشروع المحدد فقط بنجاح.";
      await loadAccountBackupEvents();
      $("accountBackupProjectPreview").hidden=true;
      setAccountBackupFeedback("تمت استعادة مشروع واحد دون استبدال بقية مشاريع الحساب.");
    }catch(error){
      const message=String(error.message||"");
      $("accountBackupProjectFeedback").textContent=message.includes("ACCOUNT_BACKUP_CONFLICT")?"تغيرت بيانات السحابة بعد المعاينة. أعد فتح النسخة وعاين المشروع مجدداً.":message.includes("PROJECT_QUOTA_EXCEEDED")?"لا توجد مساحة متاحة ضمن حصة المشاريع الحالية.": "تعذرت استعادة المشروع: "+message;
    }finally{button.disabled=false;}
  }
  async function loadAccountBackups(){
    if(!authUser||!supabaseClient)return;
    const ownerId=authUser.id;
    $("accountBackupsList").innerHTML='<p class="activity-empty">جارٍ تحميل النسخ السحابية...</p>';
    const {data,error}=await supabaseClient.from("account_backups").select("id,project_count,active_project_count,created_at,backup_type").eq("user_id",ownerId).order("created_at",{ascending:false}).limit(32);
    if(error)throw error;
    if(!authUser||authUser.id!==ownerId)return;
    if(!data?.length){$("accountBackupsList").innerHTML='<p class="activity-empty">لا توجد نسخ كاملة بعد. أنشئ أول نسخة لحماية مشاريع حسابك.</p>';return;}
    $("accountBackupsList").innerHTML=data.map(row=>{
      const date=row.created_at?new Date(row.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="backup-row"><div class="backup-row-main"><b>'+({manual:"نسخة يدوية",daily:"نسخة يومية تلقائية",weekly:"نسخة أسبوعية تلقائية"}[row.backup_type]||"نسخة حساب كاملة")+'</b><small>'+escapeHTML(date)+'</small><small>'+escapeHTML(String(row.active_project_count))+' مشروعاً نشطاً · '+escapeHTML(String(row.project_count-row.active_project_count))+' في سلة المحذوفات</small></div><div class="backup-row-actions"><button class="btn btn-ghost" type="button" data-account-backup-projects="'+escapeHTML(row.id)+'">استعادة مشروع</button><button class="btn btn-ghost" type="button" data-account-backup-verify="'+escapeHTML(row.id)+'">فحص السلامة</button><button class="btn btn-ghost" type="button" data-account-backup-restore="'+escapeHTML(row.id)+'">استعادة الحساب</button></div></article>';
    }).join("");
    $("accountBackupsList").querySelectorAll("[data-account-backup-restore]").forEach(button=>button.addEventListener("click",()=>restoreAccountBackup(button.dataset.accountBackupRestore,button)));
    $("accountBackupsList").querySelectorAll("[data-account-backup-verify]").forEach(button=>button.addEventListener("click",()=>verifyAccountBackup(button.dataset.accountBackupVerify,button)));
    $("accountBackupsList").querySelectorAll("[data-account-backup-projects]").forEach(button=>button.addEventListener("click",()=>openAccountBackupProjectRestore(button.dataset.accountBackupProjects,button)));
  }
  async function createAccountBackup(){
    if(!authUser||!supabaseClient){setAccountBackupFeedback("سجّل الدخول أولاً.",true);return;}
    if(!navigator.onLine||!cloudReady){setAccountBackupFeedback("يلزم اتصال سحابي نشط لإنشاء النسخة.",true);return;}
    if(syncInProgress){setAccountBackupFeedback("انتظر انتهاء المزامنة الحالية ثم أعد المحاولة.",true);return;}
    if(syncConflicts.length){setAccountBackupFeedback("حل تعارضات المزامنة المفتوحة قبل إنشاء نسخة حساب موثوقة.",true);return;}
    const ownerId=authUser.id,button=$("createAccountBackupBtn");button.disabled=true;
    try{
      await syncAllProjects();
      if(!authUser||authUser.id!==ownerId)throw new Error("تغير الحساب أثناء إنشاء النسخة.");
      const {data,error}=await supabaseClient.rpc("create_account_backup");
      if(error)throw error;
      setAccountBackupFeedback("تم إنشاء النسخة السحابية الكاملة بنجاح.");
      await loadAccountBackups();
    }catch(error){setAccountBackupFeedback("تعذر إنشاء النسخة: "+(error.message||"خطأ غير معروف"),true);}
    finally{button.disabled=false;}
  }
  async function restoreAccountBackup(backupId,button){
    if(!authUser||!supabaseClient||!backupId)return;
    if(!confirm("تحذير: ستُستبدل حالة مشاريع الحساب السحابية بهذه النسخة. ستُنقل المشاريع الحالية غير الموجودة في النسخة إلى سلة المحذوفات. لا يمكن التراجع إلا عبر نسخة أخرى. هل تريد المتابعة؟"))return;
    const ownerId=authUser.id;button.disabled=true;
    try{
      const {data:token,error:tokenError}=await supabaseClient.rpc("account_backup_state_token");
      if(tokenError)throw tokenError;
      if(!token)throw new Error("تعذر التحقق من حالة السحابة الحالية.");
      const {data:result,error}=await supabaseClient.rpc("restore_account_backup",{p_backup_id:backupId,p_expected_state_token:token});
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId)throw new Error("تغير الحساب بعد تنفيذ الاستعادة.");
      const {data:rows,error:rowsError}=await supabaseClient.from("projects").select("data,version,deleted_at").eq("user_id",ownerId);
      if(rowsError)throw rowsError;
      if(!authUser||authUser.id!==ownerId)return;
      projects=[];deletedProjects=[];syncConflicts=[];
      for(const row of rows||[]){
        if(!row.data||typeof row.data.id!=="string")continue;
        if(row.deleted_at)deletedProjects.push({id:row.data.id,project:row.data,deletedAt:row.deleted_at,_cloudVersion:Number(row.version),restoreRequested:false});
        else projects.push({...row.data,_cloudVersion:Number(row.version)});
      }
      localStorage.setItem(storageKey,JSON.stringify(projects));saveDeletedProjects();saveSyncConflicts();
      syncHealthState="success";syncLastSuccessAt=new Date().toISOString();localStorage.setItem(storageKey+":last-sync-success",syncLastSuccessAt);
      render();renderTrash();renderSyncConflicts();renderSyncHealth();
      setAccountBackupFeedback("اكتملت الاستعادة الذرّية: "+Number(result?.active_projects||0)+" مشروعاً نشطاً. تم تحديث بيانات هذا الجهاز.");
      await loadAccountBackups();
      $("accountBackupsDialog").close();
      setAuthStatus("تمت استعادة نسخة الحساب الكاملة بأمان.");
    }catch(error){
      const message=String(error.message||"");
      setAccountBackupFeedback(message.includes("ACCOUNT_BACKUP_CONFLICT")?"توقفت الاستعادة لأن بيانات السحابة تغيرت بعد بدء العملية. حدّث القائمة وابدأ من جديد.":"تعذرت استعادة النسخة: "+message,true);
    }finally{button.disabled=false;}
  }
  $("restoreAccountBackupProjectBtn").addEventListener("click",restoreAccountBackupProject);
  $("closeAccountBackupProjectRestoreBtn").addEventListener("click",()=>$("accountBackupProjectRestoreDialog").close());
  $("accountBackupBtn").addEventListener("click",()=>{
    if(!authUser||!supabaseClient){setAuthStatus("سجّل الدخول لإدارة النسخ السحابية.",true);return;}
    $("accountBackupsDialog").showModal();setAccountBackupFeedback("");$("backupScheduleFeedback").textContent="";Promise.all([loadAccountBackups(),loadAccountBackupSettings(),loadAccountBackupEvents()]).catch(error=>setAccountBackupFeedback(error.message,true));
  });
  $("closeAccountBackupsBtn").addEventListener("click",()=>$("accountBackupsDialog").close());
  $("createAccountBackupBtn").addEventListener("click",()=>createAccountBackup());
  $("refreshAccountBackupsBtn").addEventListener("click",()=>Promise.all([loadAccountBackups(),loadAccountBackupSettings(),loadAccountBackupEvents()]).catch(error=>setAccountBackupFeedback(error.message,true)));
  $("saveBackupScheduleBtn").addEventListener("click",()=>saveAccountBackupSettings());
  let backupProjectId = null;
  async function openProjectBackups(projectId){
    if(!authUser || !supabaseClient){setAuthStatus("سجّل الدخول لعرض النسخ الاحتياطية.",true);return;}
    const project=projects.find(p=>p.id===projectId)||deletedProjects.find(t=>t.id===projectId)?.project;
    if(!project)return;
    backupProjectId=projectId;
    $("backupsTitle").textContent="النسخ السابقة: "+(project.name||"المشروع");
    $("projectBackupsFeedback").textContent="";
    $("projectBackupsList").innerHTML='<p class="activity-empty">جارٍ تحميل النسخ...</p>';
    $("projectBackupsDialog").showModal();
    const {data,error}=await supabaseClient.from("project_backups").select("id,project_key,project_data,source_version,backup_reason,created_at").eq("user_id",authUser.id).eq("project_key",projectId).order("created_at",{ascending:false}).limit(20);
    if(error){$("projectBackupsList").innerHTML='<p class="activity-empty">تعذر تحميل النسخ الاحتياطية.</p>';$("projectBackupsFeedback").textContent=error.message;return;}
    if(backupProjectId!==projectId)return;
    if(!data || !data.length){$("projectBackupsList").innerHTML='<p class="activity-empty">لا توجد نسخ سابقة لهذا المشروع حتى الآن. ستُنشأ أول نسخة تلقائياً عند أول تعديل سحابي.</p>';return;}
    const reasonLabels={project_updated:"قبل تعديل المشروع",project_deleted:"قبل نقله إلى سلة المحذوفات",project_restored:"قبل استعادة المشروع",project_removed:"قبل الحذف النهائي"};
    $("projectBackupsList").innerHTML=data.map(row=>{
      const snapshot=row.project_data||{};
      const date=row.created_at?new Date(row.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      return '<article class="backup-row"><div class="backup-row-main"><b>'+escapeHTML(snapshot.name||"مشروع بدون اسم")+'</b><small>'+escapeHTML(reasonLabels[row.backup_reason]||"نسخة محفوظة")+' · الإصدار '+escapeHTML(String(row.source_version))+'</small><small>'+escapeHTML(date)+'</small><p>'+escapeHTML(snapshot.description||"لا يوجد وصف")+'</p></div><button class="btn btn-ghost" type="button" data-backup-restore="'+escapeHTML(row.id)+'">معاينة واستعادة</button></article>';
    }).join("");
    $("projectBackupsList").querySelectorAll("[data-backup-restore]").forEach(button=>button.addEventListener("click",()=>{
      const row=data.find(item=>item.id===button.dataset.backupRestore);
      if(!row)return;
      const snapshot=row.project_data||{};
      $("backupPreviewName").textContent=snapshot.name||"مشروع بدون اسم";
      $("backupPreviewMeta").textContent=(reasonLabels[row.backup_reason]||"نسخة محفوظة")+" · "+new Date(row.created_at).toLocaleString("ar-DZ");
      $("backupPreviewBody").textContent=JSON.stringify(snapshot,null,2);
      $("backupPreviewDialog").dataset.backupId=row.id;
      $("backupPreviewDialog").showModal();
    }));
  }
  async function restoreProjectBackup(){
    const backupId=$("backupPreviewDialog").dataset.backupId;
    if(!backupId||!backupProjectId||!authUser||!supabaseClient||syncArchiveRestoreInProgress)return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    if(syncInProgress||syncPending||syncQueueTimer||readSyncQueue(ownerId).length||syncConflicts.some(item=>item.id===backupProjectId)){
      $("projectBackupsFeedback").textContent="توجد مزامنة أو تغييرات معلّقة لهذا المشروع. أكمل المزامنة وحل التعارضات قبل الاستعادة.";
      return;
    }
    const localFingerprintAtStart=backupProjectFingerprint(currentLocalBackupProject(backupProjectId));
    if(!confirm("هل تريد استعادة هذه النسخة؟ ستُستبدل بيانات المشروع الحالية، مع حفظ الحالة الحالية تلقائياً كنسخة احتياطية."))return;
    const button=$("restoreProjectBackupBtn");button.disabled=true;syncArchiveRestoreInProgress=true;
    try{
      const {data:backup,error:backupError}=await supabaseClient.from("project_backups").select("project_data").eq("id",backupId).eq("user_id",ownerId).eq("project_key",backupProjectId).maybeSingle();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(backupError)throw backupError;
      if(!backup?.project_data)throw new Error("النسخة الاحتياطية غير موجودة أو لم تعد متاحة.");
      const {data:rows,error:findError}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("user_id",ownerId).filter("data->>id","eq",backupProjectId).limit(1);
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(findError)throw findError;
      if(!rows?.length)throw new Error("لم يتم العثور على سجل المشروع في السحابة. لا يمكن الاستعادة الآمنة.");
      const row=rows[0];
      const localBeforeWrite=currentLocalBackupProject(backupProjectId);
      if(syncInProgress||syncPending||syncQueueTimer||readSyncQueue(ownerId).length||syncConflicts.some(item=>item.id===backupProjectId)||backupProjectFingerprint(localBeforeWrite)!==localFingerprintAtStart){
        $("projectBackupsFeedback").textContent="تغيرت البيانات المحلية أو ظهرت مزامنة معلّقة أثناء تجهيز الاستعادة. لم تتغير السحابة؛ أعد المعاينة والمحاولة.";
        return;
      }
      const restoredData={...backup.project_data,id:backupProjectId,updatedAt:new Date().toISOString()};
      delete restoredData._cloudVersion;
      const {data:updated,error:updateError}=await supabaseClient.from("projects").update({data:restoredData,deleted_at:null}).eq("id",row.id).eq("user_id",ownerId).eq("version",Number(row.version)).select("version");
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(updateError)throw updateError;
      if(!updated||updated.length!==1)throw new Error("تغير المشروع أثناء الاستعادة من جلسة أخرى. لم يتم استبدال البيانات؛ حدّث الصفحة ثم حاول مجدداً.");
      const localNow=currentLocalBackupProject(backupProjectId);
      if(syncInProgress||syncPending||syncQueueTimer||readSyncQueue(ownerId).length||backupProjectFingerprint(localNow)!==localFingerprintAtStart){
        if(localNow?.data)recordSyncConflict({...localNow.data,id:backupProjectId},{id:row.id,data:restoredData,version:updated[0].version},"تغيّرت البيانات المحلية أثناء استعادة نسخة المشروع؛ احتُفظ بالتعديل المحلي ولم يُستبدل محلياً.");
        $("projectBackupsFeedback").textContent="اكتملت الاستعادة السحابية، لكن ظهرت تغييرات محلية متزامنة. احتُفظ بالتعديل المحلي وسُجل تعارض للمراجعة.";
        renderSyncConflicts();renderSyncHealth();
        return;
      }
      const restored={...restoredData,_cloudVersion:Number(updated[0].version)};
      projects=projects.filter(item=>item.id!==backupProjectId);projects.unshift(restored);
      deletedProjects=deletedProjects.filter(item=>item.id!==backupProjectId);saveDeletedProjects();
      localStorage.setItem(KEY+":user:"+ownerId,JSON.stringify(projects));
      $("backupPreviewDialog").close();$("projectBackupsDialog").close();
      render();renderTrash();
      setAuthStatus("تمت استعادة النسخة السابقة. وحُفظت الحالة التي سبقت الاستعادة تلقائياً كنسخة جديدة.");
    }catch(error){
      if(isCurrentSyncOwner(owner,ownerEpoch))$("projectBackupsFeedback").textContent="تعذرت الاستعادة: "+(error.message||"خطأ غير معروف");
    }finally{syncArchiveRestoreInProgress=false;button.disabled=false;}
  }
  function isRetryableSyncError(error){
    if(!error)return false;
    if(error.code==="SYNC_CONFLICT"||String(error.message||"").includes("SYNC_CONFLICT")||String(error.message||"").includes("PROJECT_QUOTA_EXCEEDED"))return false;
    const status=Number(error.status||error.statusCode||error.response?.status||0);
    if(status===401||status===403||(status>=400&&status<500&&status!==408&&status!==429))return false;
    if(status===408||status===429||status>=500)return true;
    return error instanceof TypeError||/network|fetch|timeout|timed? ?out|connection|temporarily unavailable|gateway|offline|failed to fetch/i.test(String(error.message||""));
  }
  function clearSyncRetryState(){
    if(syncRetryTimer)clearTimeout(syncRetryTimer);
    syncRetryTimer=null;syncRetryAttempt=0;syncRetryOwnerId=null;syncRetryDelayMs=0;
  }
  function scheduleSyncRetry(owner,error){
    if(!owner||!authUser||authUser.id!==owner.id||!isRetryableSyncError(error))return;
    if(syncRetryOwnerId!==owner.id){clearSyncRetryState();syncRetryOwnerId=owner.id;}
    if(syncRetryAttempt>=SYNC_RETRY_MAX_ATTEMPTS){setAuthStatus("تعذرت المزامنة بعد 5 محاولات آمنة. بقيت التعديلات محلياً؛ استخدم «مزامنة الآن» عند استقرار الاتصال.",true);return;}
    syncRetryAttempt+=1;
    const base=Math.min(30000,1000*Math.pow(2,syncRetryAttempt));
    syncRetryDelayMs=Math.round(base*(0.8+Math.random()*0.4));
    if(!navigator.onLine||document.visibilityState!=="visible"){
      setAuthStatus("تعذرت المزامنة مؤقتاً. حُفظت التعديلات محلياً وستُستأنف المحاولة عند عودة الاتصال وفتح الصفحة.",true);
      return;
    }
    if(syncRetryTimer)clearTimeout(syncRetryTimer);
    syncRetryTimer=setTimeout(()=>{
      syncRetryTimer=null;
      if(!authUser||authUser.id!==owner.id||!cloudReady)return;
      if(!navigator.onLine||document.visibilityState!=="visible")return;
      syncAllProjects().catch(retryError=>setAuthStatus("تعذرت إعادة المزامنة: "+(retryError.message||"خطأ اتصال"),true));
    },syncRetryDelayMs);
    setAuthStatus("فشلت المزامنة مؤقتاً؛ ستُعاد المحاولة تلقائياً ("+syncRetryAttempt+" من "+SYNC_RETRY_MAX_ATTEMPTS+").",true);
  }
  function resumeSyncRetry(){
    if(!syncRetryOwnerId||syncRetryAttempt>=SYNC_RETRY_MAX_ATTEMPTS||syncRetryTimer||!authUser||authUser.id!==syncRetryOwnerId||!cloudReady||!navigator.onLine||document.visibilityState!=="visible")return;
    const ownerId=syncRetryOwnerId;
    syncRetryTimer=setTimeout(()=>{
      syncRetryTimer=null;
      if(authUser?.id!==ownerId||!cloudReady||!navigator.onLine||document.visibilityState!=="visible")return;
      syncAllProjects().catch(error=>setAuthStatus("تعذرت إعادة المزامنة: "+(error.message||"خطأ اتصال"),true));
    },Math.max(250,syncRetryDelayMs||1000));
  }
  function isCurrentSyncOwner(owner,epoch){return Boolean(owner&&authUser?.id===owner.id&&syncOwnerEpoch===epoch);}
  async function syncOneProject(project, owner=authUser, ownerEpoch=syncOwnerEpoch){
    if(!owner||!supabaseClient||!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(deletedProjects.some(item=>item.id===project.id))return;
    if(syncConflicts.some(item=>item.id===project.id))return;
    const {data:rows,error:findError}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("user_id",owner.id).filter("data->>id","eq",String(project.id)).limit(1);
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(findError)throw findError;
    const cloudData={...project};delete cloudData._cloudVersion;
    if(rows&&rows.length){
      const row=rows[0];
      if(row.deleted_at){const e=new Error("SYNC_CONFLICT: المشروع موجود في سلة المحذوفات السحابية.");e.code="SYNC_CONFLICT";throw e;}
      const current=Number(row.version),hasKnownVersion=project._cloudVersion!==undefined&&project._cloudVersion!==null&&project._cloudVersion!=="",expected=Number(project._cloudVersion);
      if(!hasKnownVersion){
        if(backupProjectFingerprint(cloudData)===backupProjectFingerprint(row.data||{})){
          project._cloudVersion=current;
          localStorage.setItem(KEY+":user:"+owner.id,JSON.stringify(projects));
          return;
        }
        recordSyncConflict(project,row,"لا يحمل المشروع المحلي إصداراً سحابياً موثوقاً، كما أن محتواه يختلف عن النسخة السحابية؛ أُوقف الاستبدال للمراجعة.");
        const e=new Error("SYNC_CONFLICT: لا يمكن إثبات أساس الإصدار المحلي بأمان.");e.code="SYNC_CONFLICT";throw e;
      }
      if(!Number.isFinite(expected)||expected!==current){recordSyncConflict(project,row,"اكتُشف إصدار سحابي أحدث من الإصدار الذي عُدّل محلياً.");const e=new Error("SYNC_CONFLICT: تغيّر المشروع على جهاز آخر.");e.code="SYNC_CONFLICT";throw e;}
      const {data:updated,error}=await supabaseClient.from("projects").update({data:cloudData}).eq("id",row.id).eq("user_id",owner.id).eq("version",expected).is("deleted_at",null).select("version");
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(error)throw error;
      if(!updated||updated.length!==1){const {data:latest}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("id",row.id).eq("user_id",owner.id).maybeSingle();if(!isCurrentSyncOwner(owner,ownerEpoch))return;if(latest&&!latest.deleted_at)recordSyncConflict(project,latest,"تغيّر المشروع أثناء محاولة المزامنة.");const e=new Error("SYNC_CONFLICT: وصل تعديل أحدث من جهاز آخر.");e.code="SYNC_CONFLICT";throw e;}
      project._cloudVersion=Number(updated[0].version);
    }else{
      const {data:inserted,error}=await supabaseClient.from("projects").insert({user_id:owner.id,data:cloudData}).select("version").single();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(error)throw error;project._cloudVersion=Number(inserted.version);
    }
    localStorage.setItem(KEY+":user:"+owner.id,JSON.stringify(projects));
  }
  async function syncAllProjects(){
    if(syncArchiveRestoreInProgress)return;
    if(!authUser||!supabaseClient||!cloudReady)return;
    if(syncInProgress){syncPending=true;return;}
    if(syncRetryTimer){clearTimeout(syncRetryTimer);syncRetryTimer=null;}
    const owner=authUser,ownerEpoch=syncOwnerEpoch,queueRevision=syncQueueRevision;syncInProgress=true;syncHealthState="syncing";renderSyncHealth();renderSyncQueue();
    try{
      const {data:cloudRows,error}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("user_id",owner.id);
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;if(error)throw error;
      const cloudById=new Map((cloudRows||[]).filter(r=>r.data&&typeof r.data.id==="string").map(r=>[String(r.data.id),r]));
      for(const row of cloudRows||[]){
        if(row.deleted_at&&row.data&&typeof row.data.id==="string"&&!deletedProjects.some(t=>t.id===row.data.id)){
          deletedProjects.push({id:row.data.id,project:row.data,deletedAt:row.deleted_at,_cloudVersion:Number(row.version),restoreRequested:false});
          projects=projects.filter(p=>p.id!==row.data.id);
        }
      }
      for(const tomb of [...deletedProjects]){
        if(!authUser||authUser.id!==owner.id)return;
        const row=cloudById.get(String(tomb.id));
        if(tomb.restoreRequested){
          if(row&&row.deleted_at){
            const expected=Number(tomb._cloudVersion);
            if(!Number.isFinite(expected)||expected!==Number(row.version)){const e=new Error("SYNC_CONFLICT: تغيّرت النسخة السحابية قبل الاستعادة.");e.code="SYNC_CONFLICT";throw e;}
            const {data:restored,error:restoreError}=await supabaseClient.from("projects").update({deleted_at:null}).eq("id",row.id).eq("user_id",owner.id).eq("version",expected).not("deleted_at","is",null).select("version");
            if(!isCurrentSyncOwner(owner,ownerEpoch))return;
            if(restoreError)throw restoreError;
            if(!restored||restored.length!==1){const e=new Error("SYNC_CONFLICT: تعذر تأكيد الاستعادة.");e.code="SYNC_CONFLICT";throw e;}
            tomb._cloudVersion=Number(restored[0].version);
          }
          const restoredProject={...(tomb.project||{}),id:tomb.id};
          if(row)restoredProject._cloudVersion=Number(row.version)+(row.deleted_at?1:0);else delete restoredProject._cloudVersion;
          if(!projects.some(p=>p.id===restoredProject.id))projects.unshift(restoredProject);
          deletedProjects=deletedProjects.filter(t=>t.id!==tomb.id);continue;
        }
        if(row){
          if(row.deleted_at){
            tomb.deletedAt=row.deleted_at;tomb._cloudVersion=Number(row.version);tomb.project={...(tomb.project||{}),...(row.data||{})};
          }else{
            const expected=Number(tomb._cloudVersion);
            if(!Number.isFinite(expected)||expected!==Number(row.version)){const e=new Error("SYNC_CONFLICT: تغيّر المشروع على جهاز آخر قبل تأكيد الحذف؛ لم نحذف النسخة السحابية.");e.code="SYNC_CONFLICT";throw e;}
            const deletedAt=tomb.deletedAt||new Date().toISOString();
            const {data:deleted,error:deleteError}=await supabaseClient.from("projects").update({deleted_at:deletedAt}).eq("id",row.id).eq("user_id",owner.id).eq("version",expected).is("deleted_at",null).select("version,deleted_at");
            if(!isCurrentSyncOwner(owner,ownerEpoch))return;
            if(deleteError)throw deleteError;
            if(!deleted||deleted.length!==1){const e=new Error("SYNC_CONFLICT: وصل تحديث أحدث قبل الحذف.");e.code="SYNC_CONFLICT";throw e;}
            tomb.deletedAt=deleted[0].deleted_at;tomb._cloudVersion=Number(deleted[0].version);
          }
        }
      }
      projects=projects.filter(p=>!deletedProjects.some(t=>t.id===p.id));saveDeletedProjects();
      const {data:quota,error:quotaError}=await supabaseClient.from("user_project_quotas").select("max_projects").eq("user_id",owner.id).maybeSingle();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(quotaError)throw quotaError;accountProjectLimit=Number(quota?.max_projects)||10;renderAccountQuota();
      const snapshot=projects.slice();if(snapshot.length>accountProjectLimit)throw new Error("PROJECT_QUOTA_EXCEEDED: "+accountProjectLimit);
      for(const project of snapshot){if(!isCurrentSyncOwner(owner,ownerEpoch))return;await syncOneProject(project,owner,ownerEpoch);if(!isCurrentSyncOwner(owner,ownerEpoch))return;}
      localStorage.setItem(KEY+":user:"+owner.id,JSON.stringify(projects));
      if(isCurrentSyncOwner(owner,ownerEpoch)){
        syncLastSuccessAt=new Date().toISOString();
        localStorage.setItem(storageKey+":last-sync-success",syncLastSuccessAt);
        syncHealthState="success";
        clearSyncQueue(owner.id,queueRevision);
        clearSyncRetryState();
        appendSyncMonitorEvent("sync_succeeded","اكتملت مزامنة "+snapshot.length+" مشروعاً بنجاح.").catch(()=>{});
        setAuthStatus("تمت مزامنة "+snapshot.length+" مشروعاً؛ في السلة "+deletedProjects.length+".");
      }
    }catch(error){
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(isCurrentSyncOwner(owner,ownerEpoch)){
        syncHealthState="error";
        const conflict=error.code==="SYNC_CONFLICT"||String(error.message||"").includes("SYNC_CONFLICT");
        const quota=String(error.message||"").includes("PROJECT_QUOTA_EXCEEDED");
        syncLastFailureAt=new Date().toISOString();
        syncLastFailureMessage=conflict?"تعارض إصدار — لم تُستبدل البيانات المحلية.":quota?"تجاوزت المشاريع الحصة السحابية.":!navigator.onLine?"انقطع الاتصال أثناء المزامنة.":"تعذر إكمال المزامنة السحابية؛ البيانات المحلية محفوظة.";
        try{localStorage.setItem(storageKey+":last-sync-failure",JSON.stringify({at:syncLastFailureAt,message:syncLastFailureMessage}));}catch{}
        renderSyncHealth();
        appendSyncMonitorEvent(conflict?"conflict_detected":"sync_failed",syncLastFailureMessage).catch(()=>{});
        scheduleSyncRetry(owner,error);
      }
      throw error;
    }finally{
      syncInProgress=false;
      renderSyncHealth();renderSyncQueue();
      if(syncPending){syncPending=false;if(authUser&&cloudReady)Promise.resolve().then(()=>syncAllProjects()).catch(error=>setAuthStatus("تعذرت إعادة المزامنة: "+(error.message||"خطأ اتصال"),true));}
    }
  }
  async function loadAccountProjects(user){
    if(syncArchiveRestoreInProgress)return;
    const {data:rows,error}=await supabaseClient.from("projects").select("data,version,deleted_at").eq("user_id",user.id);
    if(error)throw error;if(syncArchiveRestoreInProgress||!authUser||authUser.id!==user.id)return;
    const local=loadProjects(),tombById=new Map(deletedProjects.map(t=>[t.id,t])),combined=new Map();
    for(const row of rows||[]){
      if(!row.data||typeof row.data.id!=="string")continue;const id=row.data.id;
      if(row.deleted_at){
        const existing=tombById.get(id);
        if(existing){existing.deletedAt=row.deleted_at;existing._cloudVersion=Number(row.version);existing.project={...(existing.project||{}),...row.data};}
        else{const t={id,project:row.data,deletedAt:row.deleted_at,_cloudVersion:Number(row.version),restoreRequested:false};deletedProjects.push(t);tombById.set(id,t);}
        continue;
      }
      if(!tombById.has(id))combined.set(id,{...row.data,_cloudVersion:Number(row.version)});
    }
    for(const item of local){
      if(tombById.has(item.id))continue;const cloud=combined.get(item.id);
      if(cloud&&Number.isFinite(Number(item._cloudVersion))&&Number(item._cloudVersion)!==Number(cloud._cloudVersion)){const cloudRow=(rows||[]).find(r=>r.data&&r.data.id===item.id&&!r.deleted_at);if(cloudRow)recordSyncConflict(item,cloudRow,"تختلف النسخة المحلية عن آخر إصدار سحابي معروف.");combined.set(item.id,{...item});continue;}
      if(!cloud||String(item.updatedAt||"")>=String(cloud.updatedAt||""))combined.set(item.id,{...item,...(cloud?{_cloudVersion:Number(cloud._cloudVersion)}:{})});
    }
    if(!authUser||authUser.id!==user.id)return;
    projects=[...combined.values()];localStorage.setItem(storageKey,JSON.stringify(projects));saveDeletedProjects();saveSyncConflicts();
    if(projects.length>accountProjectLimit){cloudReady=true;updateAuthUI();render();setAuthStatus("مشاريعك المحلية تتجاوز الحصة الحالية؛ لم نغيّر بيانات السحابة.",true);return;}
    cloudReady=true;updateAuthUI();await syncAllProjects();
    if(!authUser||authUser.id!==user.id)return;render();renderTrash();renderSyncConflicts();
    setAuthStatus("تم تحميل المشاريع ومزامنتها؛ سلة المحذوفات: "+deletedProjects.length+".");
    startProjectRealtime();
  }

  const supportStatusLabels={open:"مفتوحة",in_progress:"قيد المعالجة",waiting_user:"بانتظار المستخدم",resolved:"تم الحل",closed:"مغلقة"};
  const supportCategoryLabels={general:"استفسار عام",technical:"مشكلة تقنية",billing:"الفواتير والاشتراك",account:"الحساب",feature:"اقتراح ميزة"};
  let supportIsAdmin=false,supportTicketCache=[],selectedUserTicketId=null,selectedAdminTicketId=null;
  function supportDate(v){return v?new Date(v).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";}
  function supportFeedback(id,msg,bad=false){const el=$(id);if(el){el.textContent=msg;el.classList.toggle("auth-error",!!bad);}}
  async function loadSupportTickets(){
    if(!authUser||!supabaseClient)return;
    const admin=supportIsAdmin,target=admin?"adminSupportTicketsList":"userSupportTicketsList";
    $(target).innerHTML='<p class="activity-empty">جارٍ تحميل التذاكر...</p>';
    let q=supabaseClient.from("support_tickets").select("id,user_id,subject,category,priority,status,created_at,updated_at").order("updated_at",{ascending:false}).limit(100);
    if(!admin)q=q.eq("user_id",authUser.id);
    const {data,error}=await q;if(error)throw error;
    supportTicketCache=Array.isArray(data)?data:[];
    renderSupportTicketList(admin);
    supportFeedback(admin?"adminSupportFeedback":"userSupportFeedback","تم تحميل "+supportTicketCache.length+" تذكرة.");
  }
  function renderSupportTicketList(admin){
    const target=admin?"adminSupportTicketsList":"userSupportTicketsList",filter=admin?($("adminSupportStatusFilter")?.value||"all"):"all";
    const selected=admin?selectedAdminTicketId:selectedUserTicketId;
    const rows=supportTicketCache.filter(t=>filter==="all"||t.status===filter);
    $(target).innerHTML=rows.length?rows.map(t=>'<button type="button" class="support-ticket-row '+(t.id===selected?"is-selected":"")+'" data-support-open="'+escapeHTML(t.id)+'"><span class="support-ticket-main"><b>'+escapeHTML(t.subject)+'</b><small>'+escapeHTML(supportCategoryLabels[t.category]||t.category)+' · '+escapeHTML(supportDate(t.updated_at))+'</small></span><span class="support-ticket-meta"><em class="support-status status-'+escapeHTML(t.status)+'">'+escapeHTML(supportStatusLabels[t.status]||t.status)+'</em><small>أولوية '+(t.priority==="high"?"عالية":t.priority==="low"?"منخفضة":"عادية")+'</small></span></button>').join(""):'<p class="activity-empty">لا توجد تذاكر في هذه القائمة.</p>';
  }
  async function openSupportTicket(id,admin){
    const t=supportTicketCache.find(x=>x.id===id);if(!t)return;
    if(admin)selectedAdminTicketId=id;else selectedUserTicketId=id;
    renderSupportTicketList(admin);
    const p=admin?"admin":"user";
    const {data,error}=await supabaseClient.from("support_ticket_messages").select("id,sender_id,sender_role,message,created_at").eq("ticket_id",id).order("created_at",{ascending:true}).limit(200);
    if(error)throw error;
    $(p+"SupportThreadTitle").textContent=t.subject;
    $(p+"SupportThreadMeta").textContent=(supportStatusLabels[t.status]||t.status)+" · "+supportDate(t.created_at);
    $(p+"SupportThreadMessages").innerHTML='<article class="support-message support-description"><b>وصف المشكلة</b><p>'+escapeHTML(t.description)+'</p><time>'+escapeHTML(supportDate(t.created_at))+'</time></article>'+
      (data||[]).map(m=>'<article class="support-message '+(m.sender_role==="admin"?"from-admin":"from-user")+'"><div class="support-message-head"><b>'+(m.sender_role==="admin"?"فريق الدعم":"صاحب التذكرة")+'</b><time>'+escapeHTML(supportDate(m.created_at))+'</time></div><p>'+escapeHTML(m.message)+'</p></article>').join("");
    const closed=["resolved","closed"].includes(t.status);
    $(p+"SupportReply").disabled=closed;$(p+"SupportReplyBtn").disabled=closed;
    $(p+"SupportReply").placeholder=closed?"هذه التذكرة مغلقة.":"اكتب ردك هنا...";
    if(admin){$("adminSupportStatus").value=t.status;$("adminSupportPriority").value=t.priority;}
    $(p+"SupportThread").hidden=false;
    supportFeedback(p+"SupportThreadFeedback",closed?"هذه التذكرة مغلقة ولا تقبل رسائل جديدة.":"");
  }
  async function createSupportTicket(){
    const subject=$("newSupportSubject").value.trim(),description=$("newSupportDescription").value.trim();
    if(subject.length<4||description.length<10){supportFeedback("userSupportFeedback","اكتب عنواناً من 4 أحرف ووصفاً من 10 أحرف على الأقل.",true);return;}
    const b=$("createSupportTicketBtn");b.disabled=true;
    try{
      const {data,error}=await supabaseClient.from("support_tickets").insert({user_id:authUser.id,subject,description,category:$("newSupportCategory").value,priority:$("newSupportPriority").value}).select("id").single();
      if(error)throw error;
      $("newSupportSubject").value="";$("newSupportDescription").value="";
      await loadSupportTickets();await openSupportTicket(data.id,false);
      supportFeedback("userSupportFeedback","تم إنشاء تذكرة الدعم بنجاح.");
    }finally{b.disabled=false;}
  }
  async function sendSupportReply(admin){
    const p=admin?"admin":"user",id=admin?selectedAdminTicketId:selectedUserTicketId,msg=$(p+"SupportReply").value.trim();
    if(!id||!msg)return;
    const b=$(p+"SupportReplyBtn");b.disabled=true;
    try{
      const {error}=await supabaseClient.from("support_ticket_messages").insert({ticket_id:id,sender_id:authUser.id,message:msg});
      if(error)throw error;
      $(p+"SupportReply").value="";await loadSupportTickets();await openSupportTicket(id,admin);
      supportFeedback(p+"SupportThreadFeedback","تم إرسال الرد.");
    }finally{b.disabled=false;}
  }
  async function updateSupportTicketAdmin(){
    const id=selectedAdminTicketId;if(!id)return;
    const status=$("adminSupportStatus").value,priority=$("adminSupportPriority").value,now=new Date().toISOString();
    const {error}=await supabaseClient.from("support_tickets").update({status,priority,updated_at:now,closed_at:["resolved","closed"].includes(status)?now:null}).eq("id",id);
    if(error)throw error;
    await loadSupportTickets();await openSupportTicket(id,true);
    supportFeedback("adminSupportFeedback","تم تحديث التذكرة؛ سيصل إشعار لصاحبها عند تغير الحالة.");
  }


  function securityDeviceLabel(ua=""){
    const s=String(ua);
    const os=/Android/i.test(s)?"Android":/iPhone|iPad|iPod/i.test(s)?"iOS":/Windows/i.test(s)?"Windows":/Mac OS/i.test(s)?"macOS":/Linux/i.test(s)?"Linux":"جهاز غير محدد";
    const browser=/Edg\//i.test(s)?"Edge":/Firefox\//i.test(s)?"Firefox":/Chrome\//i.test(s)?"Chrome":/Safari\//i.test(s)?"Safari":"متصفح غير محدد";
    return os+" · "+browser;
  }
  function securityDate(v){return v?new Date(v).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"غير متاح";}
  function setMfaFeedback(message,isError=false){
    const el=$("mfaFeedback");if(!el)return;
    el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  function clearMfaPending(){
    pendingMfaFactorId=null;pendingMfaChallengeId=null;pendingMfaAction=null;
    $("mfaVerifyPanel").hidden=true;
    $("mfaEnrollmentQrPanel").hidden=true;
    $("mfaCodeInput").value="";
    $("mfaQrCode").removeAttribute("src");
    $("mfaSecretValue").textContent="";
  }
  async function loadMfaStatus(){
    if(!authUser||!supabaseClient)return;
    const [{data,error},aalResult]=await Promise.all([
      supabaseClient.auth.mfa.listFactors(),
      supabaseClient.auth.mfa.getAuthenticatorAssuranceLevel()
    ]);
    if(error)throw error;
    if(aalResult.error)throw aalResult.error;
    mfaFactors=[...(data?.totp||[]),...(data?.phone||[])];
    const verified=mfaFactors.filter(f=>f.status==="verified");
    $("mfaAssuranceLevel").textContent=aalResult.data?.currentLevel||"aal1";
    $("mfaFactorCount").textContent=String(verified.length);
    $("mfaEnrollBtn").hidden=verified.length>0;
    $("mfaFactorsList").innerHTML=mfaFactors.length?mfaFactors.map(f=>{
      const label=f.factor_type==="totp"?"تطبيق مصادقة (TOTP)":"هاتف";
      const status=f.status==="verified"?"مفعّل":f.status==="unverified"?"بانتظار التحقق":f.status;
      return '<article class="mfa-factor-row"><div><b>'+escapeHTML(f.friendly_name||label)+'</b><small>'+label+' · '+escapeHTML(status)+' · '+escapeHTML(securityDate(f.created_at))+'</small></div>'+(f.status==="verified"?'<button class="btn btn-ghost" type="button" data-mfa-remove="'+escapeHTML(f.id)+'">إزالة العامل</button>':'<button class="btn btn-ghost" type="button" data-mfa-remove-pending="'+escapeHTML(f.id)+'">إلغاء الإعداد</button>')+'</article>';
    }).join(""):'<p class="activity-empty">لم تُسجّل أي وسيلة مصادقة ثنائية بعد.</p>';
    setMfaFeedback(verified.length?"المصادقة الثنائية مفعّلة على هذا الحساب.":"يمكنك تفعيل تطبيق مصادقة اختيارياً لحماية الحساب.");
  }
  async function startMfaEnrollment(){
    if(!authUser||!supabaseClient)return;
    const button=$("mfaEnrollBtn");button.disabled=true;
    try{
      const {data,error}=await supabaseClient.auth.mfa.enroll({factorType:"totp",friendlyName:"AI Projects Hub"});
      if(error)throw error;
      pendingMfaFactorId=data.id;pendingMfaAction="enroll";
      const challenge=await supabaseClient.auth.mfa.challenge({factorId:data.id});
      if(challenge.error)throw challenge.error;
      pendingMfaChallengeId=challenge.data.id;
      const qr=data.totp?.qr_code||"";
      if(qr.startsWith("data:image/"))$("mfaQrCode").src=qr;
      else if(qr.startsWith("<svg"))$("mfaQrCode").src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(qr);
      else throw new Error("لم تُرجع خدمة المصادقة رمز QR صالحاً.");
      $("mfaSecretValue").textContent=data.totp?.secret||"";
      $("mfaEnrollmentQrPanel").hidden=false;
      $("mfaVerifyPanel").hidden=false;
      $("mfaVerifyTitle").textContent="تأكيد إعداد تطبيق المصادقة";
      $("mfaVerifyHelp").textContent="امسح رمز QR ثم أدخل الرمز المكوّن من 6 أرقام من التطبيق.";
      $("mfaCodeInput").focus();
      setMfaFeedback("تم إنشاء إعداد مؤقت. لا تغلق هذه الصفحة قبل تأكيد الرمز.");
    }catch(e){
      if(pendingMfaFactorId){try{await supabaseClient.auth.mfa.unenroll({factorId:pendingMfaFactorId});}catch{}}
      clearMfaPending();setMfaFeedback("تعذر بدء الإعداد: "+e.message,true);
    }finally{button.disabled=false;}
  }
  async function removeUnverifiedMfaFactor(factorId){
    if(!confirm("هل تريد إلغاء إعداد المصادقة غير المكتمل؟"))return;
    const {error}=await supabaseClient.auth.mfa.unenroll({factorId});
    if(error)throw error;
    await loadMfaStatus();
    setMfaFeedback("تم إلغاء عامل المصادقة غير المكتمل.");
  }
  async function startMfaRemoval(factorId){
    if(!confirm("هل تريد إزالة وسيلة المصادقة هذه؟ ستقل حماية الحساب بعد الإزالة."))return;
    const {data,error}=await supabaseClient.auth.mfa.challenge({factorId});
    if(error)throw error;
    pendingMfaFactorId=factorId;pendingMfaChallengeId=data.id;pendingMfaAction="remove";
    $("mfaEnrollmentQrPanel").hidden=true;
    $("mfaVerifyPanel").hidden=false;
    $("mfaVerifyTitle").textContent="تحقق قبل إزالة وسيلة المصادقة";
    $("mfaVerifyHelp").textContent="أدخل الرمز الحالي من تطبيق المصادقة لتأكيد الإزالة.";
    $("mfaCodeInput").value="";$("mfaCodeInput").focus();
    setMfaFeedback("يلزم إثبات امتلاك تطبيق المصادقة قبل إزالة العامل.");
  }
  async function verifyMfaCode(){
    const code=$("mfaCodeInput").value.trim();
    if(!pendingMfaFactorId||!pendingMfaChallengeId){setMfaFeedback("ابدأ إعداداً أو تحققاً جديداً أولاً.",true);return;}
    if(!/^\d{6,8}$/.test(code)){setMfaFeedback("أدخل رمزاً رقمياً صحيحاً من 6 إلى 8 أرقام.",true);return;}
    const button=$("mfaVerifyBtn");button.disabled=true;
    try{
      const {error}=await supabaseClient.auth.mfa.verify({factorId:pendingMfaFactorId,challengeId:pendingMfaChallengeId,code});
      if(error)throw error;
      if(pendingMfaAction==="remove"){
        const removed=await supabaseClient.auth.mfa.unenroll({factorId:pendingMfaFactorId});
        if(removed.error)throw removed.error;
        await supabaseClient.auth.refreshSession();
        clearMfaPending();
        setMfaFeedback("تمت إزالة وسيلة المصادقة بنجاح.");
      }else{
        clearMfaPending();
        setMfaFeedback("تم تأكيد المصادقة الثنائية بنجاح. احتفظ بإمكانية الوصول إلى تطبيق المصادقة.");
      }
      await loadMfaStatus();
      if($("adminPanel")&&!$("adminPanel").hidden)await loadAdminMfaOverview();
    }catch(e){setMfaFeedback("تعذر التحقق: "+e.message,true);}
    finally{button.disabled=false;}
  }
  async function loadAdminMfaOverview(){
    const {data,error}=await supabaseClient.rpc("admin_mfa_overview");
    if(error)throw error;
    const result=data||{},users=Array.isArray(result.users)?result.users:[];
    $("adminMfaFactorCount").textContent=String(result.total_factors??0);
    $("adminMfaVerifiedCount").textContent=String(result.verified_factors??0);
    $("adminMfaAccountCount").textContent=String(users.length);
    $("adminMfaUsersList").innerHTML=users.length?users.map(user=>{
      const factors=Array.isArray(user.factors)?user.factors:[];
      return '<article class="mfa-factor-row"><div><b>'+escapeHTML(user.email||"حساب غير معروف")+'</b><small>'+escapeHTML(user.role||"user")+' · '+escapeHTML(user.full_name||"بدون اسم")+'</small><small>'+factors.map(f=>escapeHTML((f.factor_type||"MFA")+" · "+(f.status||"")+(f.friendly_name?" · "+f.friendly_name:""))).join(" | ")+'</small></div><span class="security-session-badge">'+factors.filter(f=>f.status==="verified").length+' مفعّل</span></article>';
    }).join(""):'<p class="activity-empty">لا توجد عوامل مصادقة مسجلة على الحسابات.</p>';
    setAdminMfaFeedback("يعرض هذا الملخص بيانات العوامل دون أسرار TOTP أو رموز QR.");
  }
  function setAdminMfaFeedback(message,isError=false){
    const el=$("adminMfaFeedback");if(!el)return;
    el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  function renderMyAuthAuditEvents(){
    const host=$("myAuthAuditEvents");if(!host)return;
    const labels={login:"محاولة تسجيل دخول",logout:"تسجيل خروج",token_refreshed:"تجديد جلسة",mfa_code_login:"دخول برمز المصادقة الثنائية",verification_attempted:"محاولة تحقق ثنائي",user_recovery_requested:"طلب استعادة الحساب",user_signedup:"إنشاء حساب",user_updated_password:"تغيير كلمة المرور",user_repeated_signup:"محاولة تسجيل مكرر",user_confirmation_requested:"طلب تأكيد الحساب",user_reauthenticate_requested:"طلب إعادة التحقق",token_revoked:"إلغاء رمز جلسة",factor_in_progress:"بدء إعداد عامل MFA",factor_unenrolled:"إزالة عامل MFA",challenge_created:"إنشاء تحدي MFA",factor_deleted:"حذف عامل MFA",factor_updated:"تحديث عامل MFA",generate_recovery_codes:"إنشاء رموز استرداد",recovery_codes_deleted:"حذف رموز الاسترداد",identity_unlinked:"فصل هوية مرتبطة",user_modified:"تعديل بيانات الحساب",user_deleted:"حذف الحساب",user_invited:"إرسال دعوة",invite_accepted:"قبول دعوة"};
    host.innerHTML=myAuthAuditRows.length?myAuthAuditRows.map(event=>{
      const date=event.event_at?new Date(event.event_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"—";
      const details=[event.source_ip?"عنوان الشبكة: "+escapeHTML(event.source_ip):"عنوان الشبكة غير متاح",event.event_user_agent?"الجهاز: "+escapeHTML(securityDeviceLabel(event.event_user_agent)):""].filter(Boolean).join(" · ");
      return '<article class="security-auth-event"><div><b>'+escapeHTML(labels[event.event_action]||"حدث مصادقة")+'</b><time>'+escapeHTML(date)+'</time></div><small>'+details+'</small></article>';
    }).join(""):'<p class="activity-empty">لا توجد أحداث مصادقة محفوظة لهذا الحساب حالياً. فعّل تخزين سجلات Auth في قاعدة البيانات من إعدادات Supabase.</p>';
    const summary=$("myAuthAuditSummary");if(summary)summary.textContent="آخر "+myAuthAuditRows.length+" حدثاً متاحاً (الحد الأقصى 50). أحداث تسجيل الدخول لا تحدد وحدها إن كانت كلمة المرور خاطئة.";
  }
  async function loadMyAuthAuditEvents(){
    const host=$("myAuthAuditEvents");if(!authUser||!supabaseClient||!host)return;
    host.innerHTML='<p class="activity-empty">جارٍ تحميل سجل المصادقة...</p>';
    const {data,error}=await supabaseClient.rpc("list_my_auth_audit_events");
    if(error){myAuthAuditRows=[];host.innerHTML='<p class="activity-empty">تعذر تحميل سجل المصادقة: '+escapeHTML(error.message)+'</p>';renderMySecurityRiskAssessment();return;}
    myAuthAuditRows=Array.isArray(data)?data:[];
    renderMyAuthAuditEvents();
    renderMySecurityRiskAssessment();
  }
  async function loadMySecuritySessions(){
    if(!authUser||!supabaseClient)return;
    const {data,error}=await supabaseClient.rpc("list_my_security_sessions");
    if(error)throw error;
    const rows=Array.isArray(data)?data:[];
    mySecuritySessionRows=rows;
    renderMySecurityRiskAssessment();
    await loadMyAuthAuditEvents();
    $("mySecuritySessionsList").innerHTML=rows.length?rows.map(s=>'<article class="security-session-card"><div class="security-session-top"><b>'+escapeHTML(securityDeviceLabel(s.user_agent))+'</b><span class="security-session-badge '+(s.is_current?"current":"")+'">'+(s.is_current?"الجلسة الحالية":"جلسة أخرى")+'</span></div><p>آخر تحديث: '+escapeHTML(securityDate(s.refreshed_at||s.updated_at))+'</p><p>عنوان الشبكة: '+escapeHTML(s.ip_address||"غير متاح")+'</p><small>معرّف الجلسة: …'+escapeHTML(String(s.session_id).slice(-8))+'</small></article>').join(""):'<p class="activity-empty">لا توجد جلسات مسجلة حالياً.</p>';
    $("mySecuritySessionsFeedback").textContent="عدد الجلسات المسجلة: "+rows.length;
  }
  async function revokeOtherSecuritySessions(){
    if(!authUser)return;
    const b=$("revokeOtherSessionsBtn");b.disabled=true;
    try{
      const {error}=await supabaseClient.auth.signOut({scope:"others"});
      if(error)throw error;
      await loadMySecuritySessions();
      $("mySecuritySessionsFeedback").textContent="تم طلب إنهاء الجلسات الأخرى. قد تظل رموز الوصول الحالية صالحة حتى انتهاء صلاحيتها.";
    }finally{b.disabled=false;}
  }
  async function loadAdminSecurityOverview(){
    const {data,error}=await supabaseClient.rpc("admin_security_overview");
    if(error)throw error;
    const result=data||{},sessions=Array.isArray(result.sessions)?result.sessions:[];
    const events=Array.isArray(result.auth_events)?result.auth_events:[];
    $("adminSecuritySessionCount").textContent=String(result.session_count??sessions.length);
    $("adminSecurityFailedCount").textContent=String(events.filter(e=>e.outcome==="failed").length);
    $("adminSecurityAuditCount").textContent=String(result.audit_log_rows??0);
    $("adminSecuritySessionsList").innerHTML=sessions.length?sessions.map(s=>'<article class="security-session-card"><div class="security-session-top"><b>'+escapeHTML(s.email||"حساب غير معروف")+'</b><span class="security-session-badge">'+escapeHTML(s.role||"user")+'</span></div><p>'+escapeHTML(s.full_name||"بدون اسم")+' · '+escapeHTML(securityDeviceLabel(s.user_agent))+'</p><p>آخر تحديث: '+escapeHTML(securityDate(s.refreshed_at||s.updated_at))+' · IP: '+escapeHTML(s.ip_address||"غير متاح")+'</p><small>معرّف الحساب: '+escapeHTML(String(s.user_id).slice(0,8))+'… · الجلسة: …'+escapeHTML(String(s.session_id).slice(-8))+'</small></article>').join(""):'<p class="activity-empty">لا توجد سجلات جلسات في الوقت الحالي.</p>';
    $("adminSecurityEventsList").innerHTML=events.length?events.map(e=>'<article class="security-event-row"><div><b>'+escapeHTML(e.actor_email||e.actor_id||"حدث مصادقة")+'</b><small>'+escapeHTML(e.action||"auth_event")+' · '+escapeHTML(securityDate(e.created_at))+'</small></div><span class="security-session-badge '+(e.outcome==="failed"?"security-failed":"")+'">'+(e.outcome==="failed"?"فشل مسجل":e.outcome==="attempt"?"محاولة":"حدث")+'</span></article>').join(""):'<p class="activity-empty">لا توجد أحداث مصادقة محفوظة في قاعدة البيانات.</p>';
    $("adminSecurityFeedback").textContent=result.audit_log_rows?"تم تحميل بيانات الجلسات وسجل Auth.":"سجل Auth في قاعدة البيانات فارغ؛ فعّل تخزين سجلات المصادقة في Supabase لعرض الأحداث هنا.";
  }

  function setMfaLoginFeedback(message,isError=false){
    const el=$("mfaLoginFeedback");if(!el)return;
    el.textContent=message;el.classList.toggle("auth-error",Boolean(isError));
  }
  function showMfaLoginGate(factors,message){
    mfaAuthPending=true;
    mfaGateFactors=(factors||[]).filter(f=>f.status==="verified");
    const totp=mfaGateFactors.filter(f=>f.factor_type==="totp");
    $("mfaLoginFactor").innerHTML=totp.map(f=>'<option value="'+escapeHTML(f.id)+'">'+escapeHTML(f.friendly_name||"تطبيق المصادقة")+'</option>').join("");
    $("mfaLoginFactor").disabled=totp.length===0;
    $("mfaLoginVerifyBtn").disabled=totp.length===0;
    $("mfaLoginCode").value="";
    $("mfaLoginUnsupported").hidden=totp.length>0;
    $("mfaLoginRetryBtn").hidden=true;
    setMfaLoginFeedback(message||(totp.length?"أدخل الرمز الحالي من تطبيق المصادقة.":"لا يتوفر عامل TOTP مدعوم في هذه الواجهة. لا يمكن تجاوز التحقق؛ استخدم وسيلة الاستعادة الرسمية."));
    updateAuthUI();
  }
  async function completeAuthenticatedSession(eventName="SIGNED_IN"){
    if(!authUser||!supabaseClient)return;
    const activeUser=authUser;
    const {data:sessionData,error:sessionError}=await supabaseClient.auth.getSession();
    if(sessionError)throw sessionError;
    const token=sessionData.session?.access_token||"";
    if(!token||sessionData.session?.user?.id!==activeUser.id)return;
    if(lastProcessedAccessToken===token&&$("mfaLoginGate").hidden){mfaAuthPending=false;updateAuthUI();return;}
    mfaAuthPending=true;updateAuthUI();
    const aal=await supabaseClient.auth.mfa.getAuthenticatorAssuranceLevel();
    if(aal.error)throw aal.error;
    if(aal.data?.nextLevel==="aal2"&&aal.data?.currentLevel!=="aal2"){
      const factors=await supabaseClient.auth.mfa.listFactors();
      if(factors.error)throw factors.error;
      showMfaLoginGate([...(factors.data?.totp||[]),...(factors.data?.phone||[])],"تم قبول كلمة المرور. يلزم التحقق بعامل المصادقة الثاني قبل فتح الحساب.");
      return;
    }
    mfaAuthPending=false;$("mfaLoginGate").hidden=true;lastProcessedAccessToken=token;updateAuthUI();
    await loadAccountProfile();
    if(authUser?.id===activeUser.id&&eventName!=="PASSWORD_RECOVERY")await loadAccountProjects(activeUser);
  }
  async function retryMfaLogin(){
    $("mfaLoginRetryBtn").disabled=true;
    try{await completeAuthenticatedSession("SIGNED_IN");}
    catch(e){mfaAuthPending=true;$("mfaLoginGate").hidden=false;updateAuthUI();setMfaLoginFeedback("تعذر التحقق من الجلسة: "+e.message,true);}
    finally{$("mfaLoginRetryBtn").disabled=false;}
  }
  async function verifyLoginMfa(){
    const factorId=$("mfaLoginFactor").value,code=$("mfaLoginCode").value.trim();
    if(!factorId){setMfaLoginFeedback("لا يوجد عامل TOTP موثّق متاح.",true);return;}
    if(!/^\\d{6,8}$/.test(code)){setMfaLoginFeedback("أدخل رمزاً رقمياً صحيحاً من 6 إلى 8 أرقام.",true);return;}
    const button=$("mfaLoginVerifyBtn");button.disabled=true;mfaFlowInProgress=true;
    try{
      const challenge=await supabaseClient.auth.mfa.challenge({factorId});
      if(challenge.error)throw challenge.error;
      const verified=await supabaseClient.auth.mfa.verify({factorId,challengeId:challenge.data.id,code});
      if(verified.error)throw verified.error;
      lastProcessedAccessToken=null;
      await completeAuthenticatedSession("SIGNED_IN");
      setMfaLoginFeedback("تم التحقق بنجاح.");
    }catch(e){setMfaLoginFeedback("تعذر التحقق من الرمز: "+e.message,true);}
    finally{mfaFlowInProgress=false;button.disabled=false;}
  }
  async function initializeCloud(){
    const cfg=window.SUPABASE_CONFIG;
    if(!window.supabase || !cfg || !cfg.url || !cfg.publishableKey){setAuthStatus("إعداد Supabase غير مكتمل. تحقق من ملف supabase-config.js.",true);return;}
    supabaseClient=window.supabase.createClient(cfg.url,cfg.publishableKey);
    const {data,error}=await supabaseClient.auth.getSession();
    if(error){setAuthStatus("تعذر التحقق من جلسة الحساب.",true);return;}
    authUser=data.session?.user||null;
    mfaAuthPending=Boolean(authUser);
    switchStorageScope(authUser);
    cloudReady=false;
    updateAuthUI();
    supabaseClient.auth.onAuthStateChange((event,session)=>{
      if(mfaFlowInProgress)return;
      Promise.resolve().then(async()=>{
        authUser=session?.user||null;
        mfaAuthPending=Boolean(authUser);
        switchStorageScope(authUser);
        cloudReady=false;
        if(event==="PASSWORD_RECOVERY"){
          $("recoveryPanel").hidden=false;
          $("recoveryPassword").value="";
          $("recoveryPasswordConfirm").value="";
          $("recoveryPassword").focus();
        }
        if(authUser){
          updateAuthUI();
          try{await completeAuthenticatedSession(event);}
          catch(e){mfaAuthPending=true;$("mfaLoginGate").hidden=false;$("mfaLoginRetryBtn").hidden=false;$("mfaLoginUnsupported").hidden=true;updateAuthUI();setMfaLoginFeedback("تعذر استكمال التحقق الأمني. أعد المحاولة قبل متابعة الدخول: "+(e.message||"خطأ اتصال"),true);}
        } else if(event==="SIGNED_OUT"){
          stopProjectRealtime();
          stopAccountActivityRealtime();
          accountActivityRows=[];
          stopSyncDeviceHeartbeat();
          mfaAuthPending=false;lastProcessedAccessToken=null;mfaGateFactors=[];
          $("mfaLoginGate").hidden=true;
          $("recoveryPanel").hidden=true;
          updateAuthUI();
          setAuthStatus("تم تسجيل الخروج. مشاريع هذا المتصفح ما زالت محفوظة محلياً.");
        }
      });
    });
    if(authUser){
      try{await completeAuthenticatedSession("INITIAL_SESSION");}
      catch(e){mfaAuthPending=true;$("mfaLoginGate").hidden=false;$("mfaLoginRetryBtn").hidden=false;$("mfaLoginUnsupported").hidden=true;updateAuthUI();setMfaLoginFeedback("تعذر استكمال التحقق الأمني. أعد المحاولة قبل متابعة الدخول: "+(e.message||"خطأ اتصال"),true);}
    }
  }
  async function completePasswordRecovery(){
    const password=$("recoveryPassword").value;
    const confirm=$("recoveryPasswordConfirm").value;
    if(password.length<8){setAuthStatus("كلمة المرور يجب أن تتكون من 8 أحرف على الأقل.",true);return;}
    if(password!==confirm){setAuthStatus("كلمتا المرور غير متطابقتين.",true);$("recoveryPasswordConfirm").focus();return;}
    const {error}=await supabaseClient.auth.updateUser({password});
    if(error){setAuthStatus("تعذر تحديث كلمة المرور: "+error.message,true);return;}
    $("recoveryPassword").value="";
    $("recoveryPasswordConfirm").value="";
    $("recoveryPanel").hidden=true;
    setAuthStatus("تم تحديث كلمة المرور بنجاح. يمكنك الآن استخدام كلمة المرور الجديدة لتسجيل الدخول.");
    if(authUser){try{await loadAccountProjects(authUser);}catch(e){setAuthStatus("تم تحديث كلمة المرور، لكن تعذرت مزامنة المشاريع حالياً.",true);}}
  }
  async function sendLoginPasswordReset(){
    const email=$("authEmail").value.trim();
    if(!email||!email.includes("@")){setAuthStatus("أدخل بريدك الإلكتروني أولاً لاستعادة كلمة المرور.",true);$("authEmail").focus();return;}
    const {error}=await supabaseClient.auth.resetPasswordForEmail(email);
    if(error){setAuthStatus("تعذر إرسال رابط الاستعادة: "+error.message,true);return;}
    setAuthStatus("إذا كان البريد مسجلاً، فستصلك رسالة تتضمن رابط إعادة تعيين كلمة المرور. تحقق من البريد الوارد والرسائل غير المرغوب فيها.");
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
  const CONFLICT_SENSITIVE_KEY=/(?:secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credential|authorization|cookie|session)/i;
  const CONFLICT_INTERNAL_KEYS=new Set(["id","_cloudVersion","user_id","created_at","updated_at"]);
  function containsSensitiveConflictData(value){
    if(!value||typeof value!=="object")return false;
    return Object.entries(value).some(([key,child])=>CONFLICT_SENSITIVE_KEY.test(key)||containsSensitiveConflictData(child));
  }
  function sanitizeConflictData(value){
    if(Array.isArray(value))return value.map(sanitizeConflictData);
    if(!value||typeof value!=="object")return value;
    return Object.fromEntries(Object.entries(value).filter(([key])=>!CONFLICT_SENSITIVE_KEY.test(key)).map(([key,child])=>[key,sanitizeConflictData(child)]));
  }
  function conflictMergeableKeys(local,cloud){
    return [...new Set([...Object.keys(local||{}),...Object.keys(cloud||{})])]
      .filter(key=>!CONFLICT_INTERNAL_KEYS.has(key)&&!CONFLICT_SENSITIVE_KEY.test(key)&&!containsSensitiveConflictData(local?.[key])&&!containsSensitiveConflictData(cloud?.[key]))
      .sort((a,b)=>a.localeCompare(b,"ar"));
  }
  function conflictValueLabel(value){
    if(value===undefined)return "غير موجود";
    if(value===null)return "null";
    const safe=sanitizeConflictData(value),raw=typeof safe==="string"?safe:JSON.stringify(safe);
    return String(raw).length>240?String(raw).slice(0,237)+"…":String(raw);
  }
  function syncConflictArchiveKey(){return storageKey+":sync-conflict-archives";}
  function archiveSyncConflict(conflict,choice){
    const key=syncConflictArchiveKey(),raw=localStorage.getItem(key)||"[]";
    let entries;try{entries=JSON.parse(raw);}catch{throw new Error("تعذر قراءة سجل النسخ الاحتياطية المحلية؛ أوقفنا الحل حفاظاً على النسخ.");}
    if(!Array.isArray(entries))throw new Error("سجل النسخ الاحتياطية المحلية غير صالح؛ لم نغيّر البيانات.");
    const local=conflict.local||{},cloud=conflict.cloud||{};
    const archiveId="sca-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,10);
    const snapshot={archiveSchemaVersion:2,archiveId,id:String(conflict.id),resolvedAt:new Date().toISOString(),resolution:choice,reason:String(conflict.reason||"تعارض إصدار"),cloudVersion:Number(conflict.cloudVersion),local,cloud,integrity:{localFingerprint:backupProjectFingerprint(local),cloudFingerprint:backupProjectFingerprint(cloud)}};
    try{localStorage.setItem(key,JSON.stringify([...entries,snapshot]));}
    catch{throw new Error("تعذر أرشفة نسختَي التعارض على هذا الجهاز بسبب مساحة التخزين. صدّر بياناتك وحرّر مساحة قبل الحل؛ لم نغيّر السحابة.");}
  }
  function readSyncConflictArchives(){
    try{
      const value=JSON.parse(localStorage.getItem(syncConflictArchiveKey())||"[]");
      if(!Array.isArray(value)||!value.every(item=>item&&typeof item==="object"&&!Array.isArray(item)))return null;
      for(const item of value){
        if(item.archiveSchemaVersion===2){
          if(typeof item.archiveId!=="string"||!item.integrity||typeof item.integrity.localFingerprint!=="string"||typeof item.integrity.cloudFingerprint!=="string")return null;
          if(item.integrity.localFingerprint!==backupProjectFingerprint(item.local||{})||item.integrity.cloudFingerprint!==backupProjectFingerprint(item.cloud||{}))return null;
        }
      }
      return value;
    }catch{return null;}
  }
  function downloadSyncConflictArchive(payload,filename){
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportSyncConflictArchives(index=null){
    const archives=readSyncConflictArchives();
    if(!archives){setAuthStatus("تعذرت قراءة سجل النسخ الاحتياطية؛ لم يتم تصدير ملف ناقص.",true);return;}
    if(index!==null){
      const snapshot=archives[index];
      if(!snapshot){setAuthStatus("لم تعد النسخة المحددة موجودة في السجل.",true);return;}
      downloadSyncConflictArchive({app:"AI Projects Hub",type:"sync-conflict-archive",exportedAt:new Date().toISOString(),snapshot},"sync-conflict-"+String(snapshot.id||"backup")+"-"+String(index+1)+".json");
      return;
    }
    downloadSyncConflictArchive({app:"AI Projects Hub",type:"sync-conflict-archives",exportedAt:new Date().toISOString(),accountScope:authUser?.id?"authenticated-account":"guest-local",archives},"sync-conflict-archives-"+new Date().toISOString().slice(0,10)+".json");
  }
  function renderSyncConflictArchives(){
    const archives=readSyncConflictArchives();
    if(archives===null)return '<section class="sync-conflict-archives"><h3>النسخ الاحتياطية المحلية</h3><p role="status">تعذرت قراءة سجل النسخ؛ لم يتم تعديل أي بيانات.</p></section>';
    const cards=archives.map((item,index)=>{
      const local=item.local||{},cloud=item.cloud||{},keys=conflictMergeableKeys(local,cloud);
      const differences=keys.filter(key=>backupProjectFingerprint(local[key])!==backupProjectFingerprint(cloud[key]));
      const rows=differences.length?differences.map(key=>'<div class="conflict-archive-diff"><b>'+escapeHTML(key)+'</b><span>محلي: '+escapeHTML(conflictValueLabel(local[key]))+'</span><span>سحابي: '+escapeHTML(conflictValueLabel(cloud[key]))+'</span></div>').join(""):'<p>لا توجد حقول قابلة للمقارنة أو اختلافات ظاهرة.</p>';
      const resolutionLabels={cloud:"اعتماد السحابة",local:"اعتماد المحلي",merge:"دمج مخصص","pre-archive-restore":"نسخة قبل الاستعادة"};
      const date=item.resolvedAt&&Number.isFinite(Date.parse(item.resolvedAt))?new Date(item.resolvedAt).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"تاريخ غير محدد";
      const previewKeys=[String(index)+":local",String(index)+":cloud"];
      const preview=previewKeys.map(key=>syncArchiveRestorePreviews.get(key)).find(Boolean);
      const previewHtml=preview?'<section class="conflict-archive-restore-preview" data-archive-restore-preview><h4>معاينة الاستعادة — '+(preview.source==="local"?"النسخة المحلية المؤرشفة":"النسخة السحابية المؤرشفة")+'</h4><p>سيُستبدل المشروع الحالي بالنسخة المحددة بعد التحقق مجدداً من إصدار السحابة '+escapeHTML(String(preview.cloudVersion))+'.</p><pre>'+escapeHTML(JSON.stringify(sanitizeConflictData(preview.target),null,2))+'</pre><button class="btn btn-primary" type="button" data-confirm-archive-restore="'+index+'" data-restore-source="'+preview.source+'">تأكيد الاستعادة الآمنة</button></section>':'';
      return '<article class="conflict-archive-card" data-archive-card="'+index+'"><header><div><b>'+escapeHTML(local.name||cloud.name||("مشروع "+String(item.id||"غير معروف")))+'</b><small>'+escapeHTML(date)+' · '+escapeHTML(resolutionLabels[item.resolution]||"نسخة مؤرشفة")+' · إصدار السحابة '+escapeHTML(String(item.cloudVersion??"—"))+'</small></div><button class="btn btn-ghost" type="button" data-export-conflict-archive="'+index+'">تصدير النسخة</button></header><p>'+escapeHTML(item.reason||"لا يوجد سبب مسجل")+'</p><details><summary>مقارنة النسخة المحلية بالسحابية · '+differences.length+' حقول مختلفة</summary><div class="conflict-archive-diffs">'+rows+'</div><div class="conflict-archive-json"><details><summary>بيانات المحلية المنقحة</summary><pre>'+escapeHTML(JSON.stringify(sanitizeConflictData(local),null,2))+'</pre></details><details><summary>بيانات السحابة المنقحة</summary><pre>'+escapeHTML(JSON.stringify(sanitizeConflictData(cloud),null,2))+'</pre></details></div></details><div class="conflict-archive-restore-actions"><button class="btn btn-ghost" type="button" data-prepare-archive-restore="'+index+'" data-restore-source="local">معاينة استعادة المحلية</button><button class="btn btn-ghost" type="button" data-prepare-archive-restore="'+index+'" data-restore-source="cloud">معاينة استعادة السحابية</button></div>'+previewHtml+'</article>';
    }).reverse().join("");
    return '<section class="sync-conflict-archives" aria-label="مركز النسخ الاحتياطية المحلية"><header><div><h3>مركز النسخ الاحتياطية المحلية</h3><p>نسخ التعارضات محفوظة محلياً ضمن مساحة هذا الحساب على هذا الجهاز، ولا تُرفع إلى السحابة.</p></div><button class="btn btn-ghost" type="button" data-export-conflict-archives '+(!archives.length?"disabled":"")+'>تصدير السجل كاملاً</button></header><p class="sync-conflict-archive-count">عدد النسخ المحفوظة: '+archives.length+' · لا تُحذف النسخ تلقائياً.</p>'+(cards||'<p class="trash-empty">لا توجد نسخ مؤرشفة بعد. ستظهر هنا بعد حل تعارض وحفظ طرفَي المقارنة.</p>')+'<p class="sync-conflict-archive-note">الاستعادة تتطلب اتصالاً سحابياً، ولا تعمل مع وجود تعارضات أو مزامنة معلّقة. تُحفظ الحالة الحالية أولاً، ويُرفض التنفيذ إذا تغيّر إصدار السحابة أو النسخة المحلية.</p></section>';
  }
  async function prepareSyncArchiveRestore(index,source,button){
    if(!authUser||!supabaseClient){setAuthStatus("سجّل الدخول قبل استعادة نسخة مؤرشفة.",true);return;}
    if(!navigator.onLine||!cloudReady){setAuthStatus("يلزم اتصال سحابي نشط لمعاينة الاستعادة والتحقق من الإصدار الحالي.",true);return;}
    if(syncArchiveRestoreInProgress||syncInProgress||syncPending||projectReconcileInProgress||syncConflicts.length||readSyncQueue(authUser.id).length){setAuthStatus("أوقف الاستعادة حتى تنتهي المزامنة ويُفرّغ طابور التغييرات وتُحل التعارضات المفتوحة.",true);return;}
    const archives=readSyncConflictArchives(),snapshot=archives?.[index],target=snapshot?.[source];
    if(!snapshot||!target||typeof target!=="object"||Array.isArray(target)||!snapshot.id){setAuthStatus("النسخة المؤرشفة أو بيانات المشروع غير صالحة للاستعادة.",true);return;}
    const projectId=String(snapshot.id);
    if(target.id!==undefined&&String(target.id)!==projectId){setAuthStatus("معرّف المشروع داخل النسخة لا يطابق سجل الأرشيف؛ أوقفنا الاستعادة.",true);return;}
    const ownerId=authUser.id,ownerStorageKey=storageKey;button.disabled=true;
    try{
      const {data:row,error}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("id",projectId).eq("user_id",ownerId).maybeSingle();
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId||storageKey!==ownerStorageKey)return;
      if(!row||row.deleted_at){throw new Error(row?.deleted_at?"المشروع محذوف سحابياً؛ لا يمكن استعادته من مركز التعارضات.":"لم يعد المشروع موجوداً في السحابة.");}
      const currentLocal=projects.find(project=>String(project.id)===projectId)||null;
      const key=String(index)+":"+source;
      syncArchiveRestorePreviews.clear();
      syncArchiveRestorePreviews.set(key,{index,source,projectId,ownerId,ownerStorageKey,cloudVersion:Number(row.version),localFingerprint:backupProjectFingerprint(currentLocal||{}),target:{...target},preparedAt:new Date().toISOString()});
      renderSyncConflicts();
      setAuthStatus("اكتملت المعاينة. لن يتم التغيير قبل تأكيدك وإعادة فحص الإصدار السحابي.");
    }catch(error){setAuthStatus("تعذرت معاينة الاستعادة: "+(error.message||"خطأ غير معروف"),true);}
    finally{button.disabled=false;}
  }
  async function confirmSyncArchiveRestore(index,source,button){
    const key=String(index)+":"+source,preview=syncArchiveRestorePreviews.get(key);
    if(!preview||!authUser||!supabaseClient){setAuthStatus("انتهت صلاحية معاينة الاستعادة؛ أعد المعاينة.",true);return;}
    if(syncArchiveRestoreInProgress||!navigator.onLine||!cloudReady||syncInProgress||syncPending||projectReconcileInProgress||syncConflicts.length||readSyncQueue(preview.ownerId).length){setAuthStatus("لا يمكن الاستعادة أثناء انقطاع الاتصال أو وجود مزامنة معلّقة أو تعارض مفتوح.",true);return;}
    if(authUser.id!==preview.ownerId||storageKey!==preview.ownerStorageKey){setAuthStatus("تغيّر الحساب؛ أعد اختيار النسخة من حسابك الحالي.",true);return;}
    const archives=readSyncConflictArchives(),snapshot=archives?.[index],target=snapshot?.[source];
    if(!snapshot||String(snapshot.id)!==preview.projectId||!target||backupProjectFingerprint(target)!==backupProjectFingerprint(preview.target)){syncArchiveRestorePreviews.delete(key);renderSyncConflicts();setAuthStatus("تغيّر سجل الأرشيف بعد المعاينة؛ أعد المعاينة.",true);return;}
    if(!window.confirm("سيتم استبدال النسخة الحالية بالنسخة المؤرشفة المختارة على السحابة وهذا الجهاز. ستُحفظ الحالة الحالية أولاً، ولن يُنفذ التغيير إذا تغيّر إصدار السحابة. هل تريد المتابعة؟"))return;
    button.disabled=true;syncArchiveRestoreInProgress=true;
    const restoreOwner=authUser,restoreOwnerEpoch=syncOwnerEpoch,ownerId=preview.ownerId,ownerStorageKey=preview.ownerStorageKey;
    let previousLocalRaw=null,localPrewritten=false,cloudUpdated=false,finalProjects=null;
    try{
      const {data:row,error}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("id",preview.projectId).eq("user_id",ownerId).maybeSingle();
      if(error)throw error;
      if(!authUser||authUser.id!==ownerId||storageKey!==ownerStorageKey)throw new Error("تغيّر الحساب أثناء التحقق؛ لم ننفذ الاستعادة.");
      if(!row||row.deleted_at)throw new Error("المشروع غير موجود أو محذوف سحابياً؛ لم ننفذ الاستعادة.");
      if(Number(row.version)!==preview.cloudVersion)throw new Error("تغيّر إصدار السحابة منذ المعاينة. لم نستبدل أي بيانات؛ أعد المعاينة.");
      const currentLocal=projects.find(project=>String(project.id)===preview.projectId)||null;
      if(backupProjectFingerprint(currentLocal||{})!==preview.localFingerprint)throw new Error("تغيّرت النسخة المحلية منذ المعاينة. لم نستبدل أي بيانات؛ أعد المعاينة.");
      const {count,error:backupCountError}=await supabaseClient.from("project_backups").select("id",{count:"exact",head:true}).eq("user_id",ownerId).eq("project_key",preview.projectId);
      if(backupCountError)throw backupCountError;
      if(Number(count||0)>=20)throw new Error("بلغ سجل النسخ السحابي الحد الحالي (20 نسخة). صدّر أو راجع النسخ قبل الاستعادة؛ لم نغيّر البيانات.");
      const resolved={...preview.target,id:preview.projectId};delete resolved._cloudVersion;
      archiveSyncConflict({id:preview.projectId,reason:"حفظ الحالة الحالية قبل استعادة نسخة مؤرشفة",cloudVersion:Number(row.version),local:currentLocal||{},cloud:row.data||{}},"pre-archive-restore");
      previousLocalRaw=localStorage.getItem(ownerStorageKey);
      const nextProjects=projects.filter(project=>String(project.id)!==preview.projectId);
      nextProjects.push({...resolved,_cloudVersion:Number(row.version)});
      localStorage.setItem(ownerStorageKey,JSON.stringify(nextProjects));
      localPrewritten=true;
      const {data:updated,error:updateError}=await supabaseClient.from("projects").update({data:resolved}).eq("id",row.id).eq("user_id",ownerId).eq("version",Number(row.version)).is("deleted_at",null).select("version");
      if(updateError)throw updateError;
      if(!updated||updated.length!==1)throw new Error("تغيّر الإصدار أثناء الكتابة؛ لم نعتمد الاستعادة. أعد المزامنة ثم المعاينة.");
      cloudUpdated=true;
      finalProjects=nextProjects.map(project=>String(project.id)===preview.projectId?{...resolved,_cloudVersion:Number(updated[0].version)}:project);
      localStorage.setItem(ownerStorageKey,JSON.stringify(finalProjects));
      if(authUser?.id===ownerId&&storageKey===ownerStorageKey){
        projects=finalProjects;
        syncArchiveRestorePreviews.delete(key);
        render();renderSyncConflicts();renderSyncHealth();
      }
      const auditSaved=await appendSyncOperationAudit({owner:restoreOwner,ownerEpoch:restoreOwnerEpoch,projectId:preview.projectId,eventType:"archive_restore",source:"conflict_archive",previousVersion:row.version,newVersion:updated[0].version,reasonCode:"user_confirmed_archive_restore"});
      setAuthStatus(auditSaved?"تمت استعادة النسخة المؤرشفة وتسجيل العملية. حُفظت الحالة السابقة في الأرشيف المحلي، كما أنشأ سجل النسخ السحابي نسخة من الإصدار السابق.":"تمت استعادة النسخة المؤرشفة، لكن تعذر حفظ سجل التدقيق؛ راجع السجل لاحقاً.");
    }catch(error){
      if(cloudUpdated){
        if(finalProjects&&authUser?.id===ownerId&&storageKey===ownerStorageKey){projects=finalProjects;syncArchiveRestorePreviews.delete(key);render();renderSyncConflicts();renderSyncHealth();}
        setAuthStatus("تمت الاستعادة على السحابة، لكن تعذر تحديث التخزين المحلي تلقائياً. أعد تحميل الصفحة لمزامنة النسخة المحلية: "+(error.message||"خطأ تخزين"),true);
        return;
      }
      if(localPrewritten){
        try{if(previousLocalRaw===null)localStorage.removeItem(ownerStorageKey);else localStorage.setItem(ownerStorageKey,previousLocalRaw);}catch{}
      }
      setAuthStatus("توقفت الاستعادة دون اعتماد التغيير: "+(error.message||"خطأ غير معروف"),true);
    }finally{syncArchiveRestoreInProgress=false;button.disabled=false;}
  }
    function collectConflictMergeChoices(id){
    const choices={};
    $("syncConflictPanel").querySelectorAll("[data-merge-choice][data-conflict-id=\""+CSS.escape(String(id))+"\"]").forEach(select=>{choices[select.dataset.mergeKey]=select.value;});
    return choices;
  }
  function buildConflictMerge(conflict,mergeChoices={}){
    const local=conflict.local||{},cloud=conflict.cloud||{},resolved={...cloud},allowed=new Set(conflictMergeableKeys(local,cloud));
    for(const [key,source] of Object.entries(mergeChoices)){
      if(!allowed.has(key))continue;
      if(source==="local"&&Object.prototype.hasOwnProperty.call(local,key))resolved[key]=local[key];
      else if(source==="local")delete resolved[key];
    }
    resolved.id=String(conflict.id);delete resolved._cloudVersion;return resolved;
  }
  function previewSyncConflictMerge(id,mergeChoices){
    const conflict=syncConflicts.find(item=>String(item.id)===String(id));
    const card=$("syncConflictPanel").querySelector('[data-conflict-card="'+CSS.escape(String(id))+'"]');
    if(!conflict||!card)return;
    const preview=card.querySelector("[data-merge-preview]"),output=card.querySelector("[data-merge-preview-content]");
    if(!preview||!output)return;
    const resolved=buildConflictMerge(conflict,mergeChoices);
    const keys=conflictMergeableKeys(conflict.local||{},conflict.cloud||{});
    const changed=keys.filter(key=>backupProjectFingerprint(conflict.local?.[key])!==backupProjectFingerprint(conflict.cloud?.[key]));
    const localSelected=changed.filter(key=>mergeChoices[key]==="local");
    output.textContent=JSON.stringify(sanitizeConflictData(resolved),null,2);
    const summary=preview.querySelector("[data-merge-preview-summary]");
    if(summary)summary.textContent="الحقول المختلفة: "+changed.length+" · ستُعتمد من المحلية: "+localSelected.length+" · من السحابية: "+(changed.length-localSelected.length)+". هذه معاينة فقط؛ لم تُحفظ أي بيانات.";
    preview.hidden=false;preview.scrollIntoView({behavior:"smooth",block:"nearest"});
  }
  function renderSyncConflicts(){
    const panel=$("syncConflictPanel");if(!panel)return;
    $("conflictCount").textContent=String(syncConflicts.length);
    const conflictsHtml=syncConflicts.length?syncConflicts.map(item=>{
      const local=item.local||{},cloud=item.cloud||{};
      const fields=p=>'<dl class="conflict-fields"><dt>الاسم</dt><dd>'+escapeHTML(p.name||"—")+'</dd><dt>الحالة</dt><dd>'+escapeHTML(p.status||"—")+'</dd><dt>الإنجاز</dt><dd>'+escapeHTML(String(p.progress??"—"))+'%</dd><dt>آخر تعديل</dt><dd>'+escapeHTML(p.updatedAt||"—")+'</dd><dt>الوصف</dt><dd>'+escapeHTML(p.description||"—")+'</dd></dl>';
      const tombstone=Boolean(item.cloudDeleted);
      const mergeRows=conflictMergeableKeys(local,cloud).map(key=>{
        const localValue=conflictValueLabel(local[key]),cloudValue=conflictValueLabel(cloud[key]);
        return '<div class="conflict-merge-row"><div><b>'+escapeHTML(key)+'</b><small>محلي: '+escapeHTML(localValue)+'</small><small>سحابي: '+escapeHTML(cloudValue)+'</small></div><label>اعتماد <select data-merge-choice data-conflict-id="'+escapeHTML(item.id)+'" data-merge-key="'+escapeHTML(key)+'"><option value="cloud">السحابي</option><option value="local">المحلي</option></select></label></div>';
      }).join("");
      return '<article class="conflict-card" data-conflict-card="'+escapeHTML(item.id)+'"><header><div><b>'+escapeHTML(local.name||cloud.name||"مشروع")+'</b><small>'+escapeHTML(item.reason||"تعارض إصدار")+' · إصدار السحابة '+escapeHTML(String(item.cloudVersion))+(tombstone?' · المشروع محذوف سحابياً':'')+'</small></div></header><div class="conflict-columns"><section><h4>النسخة المحلية</h4>'+fields(local)+'</section><section><h4>النسخة السحابية</h4>'+fields(cloud)+'</section></div><details><summary>عرض البيانات الكاملة (مع إخفاء الحقول الحساسة)</summary><div class="conflict-columns"><pre>'+escapeHTML(JSON.stringify(sanitizeConflictData(local),null,2))+'</pre><pre>'+escapeHTML(JSON.stringify(sanitizeConflictData(cloud),null,2))+'</pre></div></details>'+(tombstone?'<p class="conflict-merge-note">لا يمكن دمج مشروع محذوف سحابياً. استعده من سلة المحذوفات أو راجع حالة الحذف أولاً.</p>':'<section class="conflict-merge"><h4>دمج مخصص حسب الحقول</h4><p>اختر مصدر كل حقل. الافتراضي هو السحابي؛ اعرض المعاينة أولاً ثم أكّد الحفظ.</p>'+mergeRows+'<footer><button class="btn btn-primary" type="button" data-merge-conflict="'+escapeHTML(item.id)+'">إنشاء معاينة الدمج</button></footer><section class="conflict-merge-preview" data-merge-preview hidden><h4>معاينة النسخة الناتجة</h4><p data-merge-preview-summary></p><pre data-merge-preview-content></pre><footer><button class="btn btn-primary" type="button" data-confirm-merge="'+escapeHTML(item.id)+'">تأكيد الدمج وحفظ النسخة</button></footer></section></section>')+'<footer><button class="btn btn-ghost" type="button" data-keep-cloud="'+escapeHTML(item.id)+'">الاحتفاظ بالسحابية</button><button class="btn btn-primary" type="button" data-keep-local="'+escapeHTML(item.id)+'">الاحتفاظ بالمحلية</button></footer></article>';
    }).join(""):'<div class="trash-empty">لا توجد تعارضات معلّقة.</div>';
    panel.innerHTML=conflictsHtml+renderSyncConflictArchives()+
      '<section class="sync-operation-audit"><header><div><h3>سجل عمليات المزامنة</h3><p>سجل هذا الحساب فقط · للقراءة فقط · دون محتوى المشاريع</p></div><button type="button" class="btn btn-ghost" id="refreshSyncOperationAudit">تحديث</button></header><div class="sync-operation-audit-toolbar"><label for="syncOperationAuditFilter">نوع العملية</label><select id="syncOperationAuditFilter"><option value="all">كل العمليات</option><option value="conflict_cloud">اعتماد السحابة</option><option value="conflict_local">اعتماد المحلية</option><option value="conflict_merge">الدمج</option><option value="archive_restore">استعادة الأرشيف</option></select></div><p id="syncOperationAuditSummary" class="sync-operation-audit-summary"></p><div id="syncOperationAuditList" class="sync-operation-audit-list" aria-live="polite"></div></section>';
    const auditFilter=$("syncOperationAuditFilter");
    if(auditFilter)auditFilter.addEventListener("change",renderSyncOperationAudit);
    const auditRefresh=$("refreshSyncOperationAudit");
    if(auditRefresh)auditRefresh.addEventListener("click",loadSyncOperationAudit);
    loadSyncOperationAudit();
  }
    // Version-pair event keys make retries idempotent without storing project payloads.
  let syncOperationAuditRows=[];
  let syncOperationAuditOwnerId=null;
  let syncOperationAuditLoadToken=0;
  const syncOperationAuditLabels={
    conflict_cloud:"اعتماد النسخة السحابية",conflict_local:"اعتماد النسخة المحلية",
    conflict_merge:"حفظ الدمج",archive_restore:"استعادة نسخة مؤرشفة"
  };
  const syncOperationAuditReasons={
    user_selected_cloud:"اختيار المستخدم للنسخة السحابية",
    user_selected_local:"اختيار المستخدم للنسخة المحلية",
    user_confirmed_merge:"تأكيد الدمج بعد المعاينة",
    user_confirmed_archive_restore:"تأكيد استعادة الأرشيف"
  };
  function renderSyncOperationAudit(){
    const target=$("syncOperationAuditList"),summary=$("syncOperationAuditSummary"),filter=$("syncOperationAuditFilter");
    if(!target||!summary)return;
    if(!authUser){target.textContent="سجّل الدخول لعرض سجل عمليات هذا الحساب.";summary.textContent="";return;}
    if(syncOperationAuditOwnerId!==authUser.id){target.textContent="جارٍ تحميل سجل العمليات لهذا الحساب…";summary.textContent="";return;}
    const selected=filter?.value||"all";
    const rows=selected==="all"?syncOperationAuditRows:syncOperationAuditRows.filter(row=>row.event_type===selected);
    target.replaceChildren();
    if(!rows.length){const empty=document.createElement("p");empty.className="sync-operation-audit-empty";empty.textContent="لا توجد عمليات مسجلة ضمن عامل التصفية الحالي.";target.append(empty);}
    rows.forEach(row=>{
      const item=document.createElement("article");item.className="sync-operation-audit-row";
      const title=document.createElement("strong");title.textContent=syncOperationAuditLabels[row.event_type]||"عملية مزامنة";
      const date=document.createElement("time");date.dateTime=row.created_at||"";date.textContent=row.created_at?new Date(row.created_at).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"وقت غير متاح";
      const versions=document.createElement("span");versions.textContent="الإصدار السابق: "+(row.previous_version??"غير محدد")+" ← الجديد: "+(row.new_version??"غير محدد");
      const reason=document.createElement("small");reason.textContent=syncOperationAuditReasons[row.reason_code]||"سبب غير محدد";
      item.append(title,date,versions,reason);target.append(item);
    });
    summary.textContent="آخر "+syncOperationAuditRows.length+" عملية محفوظة لهذا الحساب (حد العرض 50) · المعروض الآن: "+rows.length+". السجل للقراءة فقط ولا يتضمن محتوى المشاريع.";
  }
  async function loadSyncOperationAudit(){
    const target=$("syncOperationAuditList");if(!target)return;
    if(!authUser||!supabaseClient){syncOperationAuditOwnerId=null;renderSyncOperationAudit();return;}
    const owner=authUser,ownerEpoch=syncOwnerEpoch,token=++syncOperationAuditLoadToken;
    target.textContent="جارٍ تحميل سجل العمليات…";
    const {data,error}=await supabaseClient.from("sync_operation_audit")
      .select("id,event_type,source,previous_version,new_version,result,reason_code,created_at")
      .eq("user_id",owner.id).order("created_at",{ascending:false}).limit(50);
    if(token!==syncOperationAuditLoadToken||!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(error){syncOperationAuditRows=[];syncOperationAuditOwnerId=owner.id;target.textContent="تعذر تحميل سجل العمليات. تحقق من الاتصال وصلاحيات الحساب ثم أعد المحاولة.";const summary=$("syncOperationAuditSummary");if(summary)summary.textContent=error.message||"خطأ في تحميل السجل.";return;}
    syncOperationAuditRows=Array.isArray(data)?data:[];
    syncOperationAuditOwnerId=owner.id;
    renderSyncOperationAudit();
  }
  async function appendSyncOperationAudit({owner,ownerEpoch=syncOwnerEpoch,projectId,eventType,source,previousVersion,newVersion,reasonCode}){
    if(!owner||!supabaseClient||!isCurrentSyncOwner(owner,ownerEpoch))return false;
    const projectKey=String(projectId||"").slice(0,100);
    if(!projectKey)return false;
    const previous=Number.isFinite(Number(previousVersion))?Number(previousVersion):null;
    const next=Number.isFinite(Number(newVersion))?Number(newVersion):null;
    const eventKey=[eventType,projectKey,previous===null?"none":previous,next===null?"none":next].join(":").slice(0,180);
    try{
      const {error}=await supabaseClient.from("sync_operation_audit").upsert({
        user_id:owner.id,event_key:eventKey,project_key:projectKey,event_type:eventType,source,
        previous_version:previous,new_version:next,result:"success",reason_code:reasonCode
      },{onConflict:"user_id,event_key",ignoreDuplicates:true});
      if(error)throw error;
      return true;
    }catch(error){
      console.warn("Sync operation audit could not be saved:",error?.message||error);
      return false;
    }
  }
  async function resolveSyncConflict(id,choice,mergeChoices={},previewConfirmed=false){
    const conflict=syncConflicts.find(x=>x.id===id);if(!conflict||!authUser||!supabaseClient)return;
    if(choice==="merge"&&!previewConfirmed){setAuthStatus("اعرض معاينة الدمج قبل الحفظ.",true);return;}
    const confirmationText=choice==="cloud"?"سيتم اعتماد النسخة السحابية على هذا الجهاز. ستُؤرشف النسخة المحلية والسحابية الحاليتان أولاً. هل تريد المتابعة؟":choice==="local"?"سيتم استبدال النسخة السحابية بالنسخة المحلية. ستُؤرشف النسختان أولاً. هل تريد المتابعة؟":"سيتم حفظ الدمج بعد المعاينة. ستُؤرشف النسختان أولاً، كما سيحفظ النظام النسخة السحابية السابقة تلقائياً. هل تريد المتابعة؟";
    if(!window.confirm(confirmationText))return;
    const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;
    const {data:row,error}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("id",conflict.cloudRowId).eq("user_id",ownerId).maybeSingle();
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(error)throw error;
    if(choice!=="cloud"){
      const currentLocal=projects.find(project=>String(project.id)===String(id));
      if(!currentLocal||backupProjectFingerprint(currentLocal)!==backupProjectFingerprint(conflict.local||{})){
        if(currentLocal)recordSyncConflict(currentLocal,row,"تغيّرت النسخة المحلية بعد فتح مقارنة التعارض؛ تم تحديثها ويلزم اختيار الحقول مجدداً.");
        else{
          conflict.reason="لم تعد النسخة المحلية موجودة؛ لم يُحفظ الدمج حفاظاً على البيانات.";
          saveSyncConflicts();renderSyncConflicts();
        }
        setAuthStatus("تغيّرت البيانات المحلية بعد فتح المقارنة. لم نحفظ الدمج؛ راجع النسخة المحلية المحدّثة وأعد اختيار الحقول.",true);
        return;
      }
    }
    if(!row||row.deleted_at){
      conflict.cloudDeleted=Boolean(row?.deleted_at);
      conflict.reason=row?.deleted_at?"المشروع محذوف سحابياً؛ الدمج متوقف لحماية علامة الحذف.":"النسخة السحابية غير موجودة؛ لم نغيّر أي نسخة.";
      saveSyncConflicts();renderSyncConflicts();setAuthStatus(conflict.reason,true);return;
    }
    if(Number(row.version)!==Number(conflict.cloudVersion)){
      recordSyncConflict(conflict.local,row,"تغيّر الإصدار السحابي بعد فتح المقارنة؛ تم تحديث المقارنة ويلزم اختيار جديد.");
      setAuthStatus("تغيّر الإصدار السحابي. لم نحفظ الدمج؛ راجع القيم المحدثة ثم أعد التأكيد.",true);return;
    }
    if(choice==="cloud"){
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    try{archiveSyncConflict(conflict,choice);}catch(error){setAuthStatus(error.message||"تعذرت أرشفة النسخ؛ لم نعتمد التغيير.",true);return;}
      const p={...(row.data||{}),_cloudVersion:Number(row.version)};
      projects=projects.map(x=>x.id===id?p:x);if(!projects.some(x=>x.id===id))projects.unshift(p);
      syncConflicts=syncConflicts.filter(x=>x.id!==id);localStorage.setItem(storageKey,JSON.stringify(projects));saveSyncConflicts();render();renderSyncConflicts();
      const auditSaved=await appendSyncOperationAudit({owner,projectId:id,eventType:"conflict_cloud",source:"conflict_panel",previousVersion:row.version,newVersion:row.version,reasonCode:"user_selected_cloud"});
      setAuthStatus(auditSaved?"تم اعتماد النسخة السحابية وتسجيل قرار المزامنة.":"تم اعتماد النسخة السحابية، لكن تعذر حفظ سجل التدقيق؛ أعد المحاولة لاحقاً.");return;
    }
    if(choice==="merge"||choice==="local"){
      const {count,error:backupCountError}=await supabaseClient.from("project_backups").select("id",{count:"exact",head:true}).eq("user_id",ownerId).eq("project_key",String(id));
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(backupCountError)throw backupCountError;
      if(Number(count||0)>=20){setAuthStatus("توقف الحفظ الآمن: بلغ سجل المشروع الحد الحالي (20 نسخة). لم نغيّر السحابة حتى لا تُحذف أقدم نسخة تلقائياً؛ صدّر أو راجع النسخ أولاً.",true);return;}
    }
    if(choice!=="merge"&&choice!=="local")return;
    let resolved=choice==="merge"?buildConflictMerge(conflict,mergeChoices):{...(conflict.local||{})};
    resolved.id=String(id);delete resolved._cloudVersion;
    try{archiveSyncConflict(conflict,choice);}catch(error){setAuthStatus(error.message||"تعذرت أرشفة النسخ؛ لم نعتمد التغيير.",true);return;}
    const {data:updated,error:updateError}=await supabaseClient.from("projects").update({data:resolved}).eq("id",row.id).eq("user_id",ownerId).eq("version",Number(row.version)).is("deleted_at",null).select("version");
    if(!isCurrentSyncOwner(owner,ownerEpoch))return;
    if(updateError)throw updateError;
    if(!updated||updated.length!==1){
      const {data:latest}=await supabaseClient.from("projects").select("id,data,version,deleted_at").eq("id",row.id).eq("user_id",ownerId).maybeSingle();
      if(!isCurrentSyncOwner(owner,ownerEpoch))return;
      if(latest&&!latest.deleted_at)recordSyncConflict(conflict.local,latest,"تغيّر الإصدار أثناء الحفظ؛ راجع النسختين مجدداً.");
      setAuthStatus("تغيّرت السحابة أثناء الحفظ. لم نعتمد الدمج؛ راجع التعارض المحدّث.",true);return;
    }
    const p={...resolved,_cloudVersion:Number(updated[0].version)};
    projects=projects.map(x=>x.id===id?p:x);if(!projects.some(x=>x.id===id))projects.unshift(p);
    syncConflicts=syncConflicts.filter(x=>x.id!==id);localStorage.setItem(storageKey,JSON.stringify(projects));saveSyncConflicts();render();renderSyncConflicts();
    const auditSaved=await appendSyncOperationAudit({owner,projectId:id,eventType:choice==="merge"?"conflict_merge":"conflict_local",source:"conflict_panel",previousVersion:row.version,newVersion:updated[0].version,reasonCode:choice==="merge"?"user_confirmed_merge":"user_selected_local"});
    const actionLabel=choice==="merge"?"تم حفظ الدمج كإصدار سحابي جديد؛ النسخة السابقة حُفظت ضمن سجل النسخ (حده الحالي 20 نسخة).":"تم اعتماد النسخة المحلية وتحديث السحابة بإصدارها الحالي.";
    setAuthStatus(auditSaved?actionLabel:actionLabel+" تعذر حفظ سجل التدقيق؛ أعد المحاولة لاحقاً.");
  }
  function renderTrash(){
    const panel=$("trashPanel");if(!panel)return;
    panel.innerHTML=deletedProjects.length?deletedProjects.slice().sort((a,b)=>String(b.deletedAt||"").localeCompare(String(a.deletedAt||""))).map(item=>{
      const p=item.project||{},date=item.deletedAt?new Date(item.deletedAt).toLocaleString("ar-DZ",{dateStyle:"medium",timeStyle:"short"}):"بانتظار المزامنة";
      return '<article class="trash-item"><div><b>'+escapeHTML(p.name||"مشروع محذوف")+'</b><small>'+escapeHTML(p.category||"")+' · '+escapeHTML(date)+'</small><p>'+escapeHTML(p.description||"")+'</p></div><button class="btn btn-ghost" type="button" data-restore="'+escapeHTML(item.id)+'" '+(item.restoreRequested?'disabled':'')+'>'+(item.restoreRequested?'بانتظار المزامنة…':'استعادة المشروع')+'</button></article>';
    }).join(""):'<div class="trash-empty">سلة المحذوفات فارغة.</div>';
  }
  async function restoreDeletedProject(id){
    const item=deletedProjects.find(t=>t.id===id);if(!item)return;
    item.restoreRequested=true;saveDeletedProjects();renderTrash();
    try{
      if(authUser&&supabaseClient&&cloudReady)await syncAllProjects();
      else if(!authUser){const p={...(item.project||{}),id:item.id};delete p._cloudVersion;projects.unshift(p);deletedProjects=deletedProjects.filter(t=>t.id!==id);persist();}
      else setAuthStatus("تم حفظ طلب الاستعادة محلياً؛ سيكتمل عند عودة الاتصال.");
      render();renderTrash();
    }catch(error){item.restoreRequested=false;saveDeletedProjects();renderTrash();setAuthStatus("تعذرت الاستعادة: "+(error.message||"خطأ غير معروف"),true);}
  }
  function render(){
    renderAccountQuota();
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
    $("syncConflictPanel").hidden=currentView!=="conflicts";
    $("trashPanel").hidden=currentView!=="trash";
    renderSyncConflicts();
    $("trashPanel").hidden=currentView!=="trash";
    renderTrash();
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
        <div class="card-actions"><button class="icon-btn" data-attachments="${escapeHTML(p.id)}" title="المرفقات" aria-label="مرفقات المشروع">📎</button><button class="icon-btn" data-backups="${escapeHTML(p.id)}" title="النسخ السابقة" aria-label="النسخ الاحتياطية">↶</button><button class="icon-btn" data-edit="${escapeHTML(p.id)}" title="تعديل" aria-label="تعديل المشروع">✎</button><button class="icon-btn" data-delete="${escapeHTML(p.id)}" title="حذف" aria-label="حذف المشروع">⌫</button></div></div>
      </article>`;
    }).join("");
    $("emptyState").hidden = filtered.length !== 0 || currentView==="trash" || currentView==="conflicts";
    $("projectsGrid").hidden = filtered.length === 0 || currentView==="trash" || currentView==="conflicts";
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
    if(!old&&authUser&&projects.length>=accountProjectLimit){
      alert("وصلت إلى الحد الأقصى لحسابك ("+accountProjectLimit+" مشروع). يمكنك طلب زيادة الحصة من مدير المنصة.");
      return;
    }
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
    const backups = event.target.closest("[data-backups]");
    const del = event.target.closest("[data-delete]");
    if(backups){openProjectBackups(backups.dataset.backups).catch(error=>setAuthStatus("تعذر تحميل النسخ الاحتياطية: "+(error.message||"خطأ"),true));return;}
    if(edit){ const p=projects.find(x=>x.id===edit.dataset.edit); if(p) openDialog(p); }
    if(del){
      const p=projects.find(x=>x.id===del.dataset.delete);
      if(!p||!confirm('نقل المشروع "'+p.name+'" إلى سلة المحذوفات؟ يمكنك استعادته لاحقاً.'))return;
      deletedProjects=deletedProjects.filter(t=>t.id!==p.id);
      deletedProjects.push({id:p.id,project:{...p},deletedAt:new Date().toISOString(),_cloudVersion:p._cloudVersion,restoreRequested:false});
      projects=projects.filter(x=>x.id!==p.id);persist();render();renderTrash();
      if(authUser&&cloudReady)syncAllProjects().catch(error=>{
        const conflict=error.code==="SYNC_CONFLICT"||String(error.message||"").includes("SYNC_CONFLICT");
        setAuthStatus(conflict?"حُفظ المشروع في السلة محلياً، لكن الحذف السحابي تعارض مع تعديل أحدث. لم تُحذف النسخة السحابية.":"حُفظ الحذف محلياً؛ ستتم مزامنته عند عودة الاتصال.",true);
      });
    }
  });
  $("closeProjectBackupsBtn").addEventListener("click",()=>$("projectBackupsDialog").close());
  $("closeBackupPreviewBtn").addEventListener("click",()=>$("backupPreviewDialog").close());
  $("cancelBackupPreviewBtn").addEventListener("click",()=>$("backupPreviewDialog").close());
  $("restoreProjectBackupBtn").addEventListener("click",()=>restoreProjectBackup());
  $("trashToggleBtn").addEventListener("click",()=>{
    currentView=currentView==="trash"?"all":"trash";
    $("pageTitle").textContent=currentView==="trash"?"سلة المحذوفات":"كل المشاريع";
    $("trashToggleBtn").textContent=currentView==="trash"?"العودة إلى المشاريع":"سلة المحذوفات";render();
  });
  $("trashPanel").addEventListener("click",event=>{const b=event.target.closest("[data-restore]");if(b)restoreDeletedProject(b.dataset.restore);});
  $("conflictToggleBtn").addEventListener("click",()=>{currentView=currentView==="conflicts"?"all":"conflicts";$("pageTitle").textContent=currentView==="conflicts"?"تعارضات المزامنة":"كل المشاريع";render();});
  $("syncConflictPanel").addEventListener("click",async event=>{
    const l=event.target.closest("[data-keep-local]"),c=event.target.closest("[data-keep-cloud]"),m=event.target.closest("[data-merge-conflict]"),confirmMerge=event.target.closest("[data-confirm-merge]");
    const exportOne=event.target.closest("[data-export-conflict-archive]"),exportAll=event.target.closest("[data-export-conflict-archives]");
    const prepareRestore=event.target.closest("[data-prepare-archive-restore]"),confirmRestore=event.target.closest("[data-confirm-archive-restore]");
    if(exportOne){exportSyncConflictArchives(Number(exportOne.dataset.exportConflictArchive));return;}
    if(exportAll){exportSyncConflictArchives();return;}
    try{
      if(prepareRestore)await prepareSyncArchiveRestore(Number(prepareRestore.dataset.prepareArchiveRestore),prepareRestore.dataset.restoreSource,prepareRestore);
      if(confirmRestore)await confirmSyncArchiveRestore(Number(confirmRestore.dataset.confirmArchiveRestore),confirmRestore.dataset.restoreSource,confirmRestore);
      if(l)await resolveSyncConflict(l.dataset.keepLocal,"local");
      if(c)await resolveSyncConflict(c.dataset.keepCloud,"cloud");
      if(m)previewSyncConflictMerge(m.dataset.mergeConflict,collectConflictMergeChoices(m.dataset.mergeConflict));
      if(confirmMerge)await resolveSyncConflict(confirmMerge.dataset.confirmMerge,"merge",collectConflictMergeChoices(confirmMerge.dataset.confirmMerge),true);
    }catch(error){setAuthStatus("تعذر تنفيذ العملية: "+(error.message||"خطأ غير معروف"),true);}
  });
  ["searchInput","categoryFilter","statusFilter"].forEach(id=>$(id).addEventListener(id==="searchInput"?"input":"change",render));
  document.querySelectorAll(".nav-item").forEach(button=>button.addEventListener("click",()=>{
    currentView=button.dataset.view;
    document.querySelectorAll(".nav-item").forEach(b=>b.classList.toggle("active",b===button));
    $("pageTitle").textContent=({all:"كل المشاريع",active:"قيد التنفيذ",completed:"المشاريع المكتملة",paused:"المشاريع المتوقفة"})[currentView]||"كل المشاريع";
    $("trashToggleBtn").textContent="سلة المحذوفات";
    $("conflictToggleBtn").textContent="تعارضات المزامنة";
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
      if(file.size>5*1024*1024) throw new Error("size");
      const data=JSON.parse(await file.text());
      const incoming=Array.isArray(data)?data:data.projects;
      if(!Array.isArray(incoming)||incoming.length>500||!incoming.every(p=>p&&typeof p==="object"&&!Array.isArray(p)&&typeof p.name==="string"&&p.name.trim().length>0&&p.name.length<=90&&typeof p.id==="string"&&p.id.length>0&&p.id.length<=100)) throw new Error("invalid");
      const ids=new Set();
      for(const p of incoming){if(ids.has(p.id))throw new Error("duplicate");ids.add(p.id);}
      if(!confirm("سيتم استبدال قائمة المشاريع الحالية بالنسخة المستوردة ("+incoming.length+" مشروعاً). هل تريد المتابعة؟")) return;
      const allowedCategories=["مواقع ويب","تطبيقات","ذكاء اصطناعي","بوتات وأتمتة","محتوى رقمي","أخرى"];
      const allowedStatuses=["idea","active","paused","completed"];
      const allowedPriorities=["low","medium","high","urgent"];
      const now=new Date().toISOString();
      projects=incoming.map(p=>{
        const taskRows=Array.isArray(p.tasks)?p.tasks.slice(0,100):[];
        const tasks=taskRows.filter(t=>t&&typeof t==="object"&&typeof t.title==="string"&&t.title.trim()).map((t,index)=>({
          id:typeof t.id==="string"&&t.id.length<=100?t.id:"imported-task-"+index,
          title:t.title.trim().slice(0,120),
          done:t.done===true
        }));
        const ownFolder=authUser?authUser.id+"/"+p.id+"/":null;
        const attachments=ownFolder&&Array.isArray(p.attachments)?p.attachments.filter(a=>
          a&&typeof a.path==="string"&&a.path.startsWith(ownFolder)&&
          typeof a.name==="string"&&a.name.length<=255&&
          Number.isFinite(Number(a.size))&&Number(a.size)>=0&&Number(a.size)<=10*1024*1024
        ).map(a=>({name:a.name,path:a.path,size:Number(a.size),type:typeof a.type==="string"?a.type.slice(0,120):"",createdAt:typeof a.createdAt==="string"?a.createdAt:now})): [];
        const progress=Number(p.progress);
        const dateValid=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+"T00:00:00"));
        const timestamp=value=>typeof value==="string"&&!Number.isNaN(Date.parse(value))?value:now;
        return {
          id:p.id,name:p.name.trim(),category:allowedCategories.includes(p.category)?p.category:"أخرى",
          status:allowedStatuses.includes(p.status)?p.status:"idea",
          description:typeof p.description==="string"?p.description.trim().slice(0,500):"",
          priority:allowedPriorities.includes(p.priority)?p.priority:"medium",
          progress:Number.isFinite(progress)?Math.max(0,Math.min(100,progress)):0,
          dueDate:dateValid(p.dueDate)?p.dueDate:"",
          tasks,github:typeof p.github==="string"?safeUrl(p.github):"",
          website:typeof p.website==="string"?safeUrl(p.website):"",
          attachments,createdAt:timestamp(p.createdAt),updatedAt:timestamp(p.updatedAt)
        };
      });
      persist();render();
    }catch{alert("تعذر استيراد الملف. يجب أن يكون JSON صالحاً، وألا يتجاوز 5 MB أو 500 مشروع، وأن يحتوي على بيانات مطابقة.");}
    finally{importInput.value="";}
  });
  $("signInBtn").addEventListener("click",()=>signIn().catch(e=>setAuthStatus(e.message,true)));
  $("signUpBtn").addEventListener("click",()=>signUp().catch(e=>setAuthStatus(e.message,true)));
  $("forgotPasswordBtn").addEventListener("click",()=>sendLoginPasswordReset().catch(e=>setAuthStatus("تعذر إرسال رابط الاستعادة.",true)));
  $("completeRecoveryBtn").addEventListener("click",()=>completePasswordRecovery().catch(e=>setAuthStatus("تعذر تحديث كلمة المرور.",true)));
  $("saveProfileBtn").addEventListener("click",()=>saveAccountProfile().catch(e=>setAccountFeedback(e.message,true)));
  $("refreshActivityBtn").addEventListener("click",()=>loadAccountActivity().catch(e=>setActivityFeedback(e.message,true)));
  $("activityFilter").addEventListener("change",renderAccountActivity);
  $("activitySearch").addEventListener("input",renderAccountActivity);
  $("exportActivityBtn").addEventListener("click",exportAccountActivity);
  $("refreshUsersBtn").addEventListener("click",()=>loadAdminUsers().catch(e=>setAdminFeedback(e.message,true)));
  $("refreshAdminDashboardBtn").addEventListener("click",()=>loadAdminDashboard().catch(e=>setAdminDashboardFeedback(e.message,true)));
  $("refreshAdminSyncHealthBtn").addEventListener("click",()=>loadAdminSyncHealth().catch(e=>{$("adminSyncHealthFeedback").textContent="تعذر تحديث المؤشرات: "+e.message;$("adminSyncHealthFeedback").classList.add("auth-error");}));
  $("refreshAdminSyncAuditBtn")?.addEventListener("click",()=>loadAdminSyncOperationAuditSummary().catch(e=>{const el=$("adminSyncAuditFeedback");if(el){el.textContent="تعذر تحديث ملخص القرارات: "+e.message;el.classList.add("auth-error");}}));
  $("exportAdminSyncLatencyHistoryBtn").addEventListener("click",exportAdminSyncLatencyHistory);
  $("exportAdminSyncLatencyAlertHistoryBtn").addEventListener("click",exportAdminSyncLatencyAlertHistory);
  $("exportAdminSyncDiagnosticsReportBtn").addEventListener("click",exportAdminSyncDiagnosticsReport);
  $("exportAdminSyncTimelineReportBtn")?.addEventListener("click",exportAdminSyncTimelineReport);
  $("refreshAdminSyncAlertsBtn").addEventListener("click",()=>loadAdminSyncAlerts().catch(e=>setAdminSyncAlertsFeedback("تعذر تحديث التنبيهات: "+e.message,true)));
  $("runAdminSyncDiagnosticsBtn").addEventListener("click",()=>runAdminSyncDiagnostics());
  $("exportAdminSyncRepairPlanBtn").addEventListener("click",exportAdminSyncRepairPlan);
  $("exportAdminSyncRepairDecisionHistoryBtn").addEventListener("click",()=>exportAdminSyncRepairDecisionHistory().catch(error=>alert("تعذر تصدير السجل المركزي: "+(error.message||"خطأ اتصال"))));
  ["adminSyncDecisionFilter","adminSyncRiskFilter","adminSyncDecisionSearch","adminSyncDecisionActorFilter","adminSyncDecisionDateFrom","adminSyncDecisionDateTo"].forEach(id=>$(id)?.addEventListener("input",renderAdminSyncRepairDecisionHistory));
  $("exportFilteredAdminSyncRepairDecisionsCsvBtn")?.addEventListener("click",exportFilteredAdminSyncRepairDecisionsCsv);
  $("adminSyncDecisionPeriod")?.addEventListener("change",renderAdminSyncDecisionPeriodReport);
  $("exportAdminSyncDecisionPeriodReportBtn")?.addEventListener("click",exportAdminSyncDecisionPeriodReport);
  $("exportAdminSyncUnifiedAlertHistoryBtn")?.addEventListener("click",exportAdminSyncUnifiedAlertHistory);
  ["adminSyncUnifiedAlertStateFilter","adminSyncUnifiedAlertSourceFilter","adminSyncUnifiedAlertSearch","adminSyncUnifiedAlertDateFrom","adminSyncUnifiedAlertDateTo"].forEach(id=>$(id)?.addEventListener("input",renderAdminSyncUnifiedAlerts));
  $("resetAdminSyncUnifiedAlertFiltersBtn")?.addEventListener("click",()=>{
    ["adminSyncUnifiedAlertStateFilter","adminSyncUnifiedAlertSourceFilter"].forEach(id=>{if($(id))$(id).value="all";});
    ["adminSyncUnifiedAlertSearch","adminSyncUnifiedAlertDateFrom","adminSyncUnifiedAlertDateTo"].forEach(id=>{if($(id))$(id).value="";});
    renderAdminSyncUnifiedAlerts();
  });
  $("loadMoreAdminSyncRepairDecisionsBtn")?.addEventListener("click",()=>loadAdminSyncRepairDecisionHistory({append:true}).catch(()=>{}));
  $("resetAdminSyncDecisionFiltersBtn")?.addEventListener("click",()=>{
    ["adminSyncDecisionFilter","adminSyncRiskFilter"].forEach(id=>$(id).value="all");
    ["adminSyncDecisionSearch","adminSyncDecisionActorFilter","adminSyncDecisionDateFrom","adminSyncDecisionDateTo"].forEach(id=>$(id).value="");
    renderAdminSyncRepairDecisionHistory();
  });
  $("refreshAdminActivityBtn").addEventListener("click",()=>loadAdminActivityHistory().catch(e=>setAdminActivityFeedback(e.message,true)));
  $("refreshAdminAccountEventsBtn").addEventListener("click",()=>loadAdminAccountEvents().catch(e=>setAdminFeedback("تعذر تحديث سجل القرارات: "+e.message,true)));
  $("refreshNotificationsBtn").addEventListener("click",()=>loadNotifications().catch(e=>setNotificationFeedback("تعذر تحديث الإشعارات: "+e.message,true)));
  $("revokeOtherSessionsBtn").addEventListener("click",()=>revokeOtherSecuritySessions().catch(e=>{$("mySecuritySessionsFeedback").textContent="تعذر إنهاء الجلسات الأخرى: "+e.message;}));
  $("refreshMySecuritySessionsBtn").addEventListener("click",()=>loadMySecuritySessions().catch(e=>{$("mySecuritySessionsFeedback").textContent=e.message;}));
  $("refreshMyAuthAuditBtn").addEventListener("click",()=>loadMyAuthAuditEvents());
  $("mySecurityTimelineFilters").addEventListener("click",event=>{const button=event.target.closest("[data-security-timeline-filter]");if(!button||!["all","session_started","session_ended"].includes(button.dataset.securityTimelineFilter))return;securityTimelineFilter=button.dataset.securityTimelineFilter;renderMySecurityTimeline();});
  $("mfaEnrollBtn").addEventListener("click",()=>startMfaEnrollment().catch(e=>setMfaFeedback(e.message,true)));
  $("mfaLoginVerifyBtn").addEventListener("click",()=>verifyLoginMfa());
  $("mfaLoginRetryBtn").addEventListener("click",()=>retryMfaLogin());
  $("mfaLoginSignOutBtn").addEventListener("click",()=>supabaseClient.auth.signOut().catch(e=>setMfaLoginFeedback("تعذر تسجيل الخروج: "+e.message,true)));
  $("mfaVerifyBtn").addEventListener("click",()=>verifyMfaCode());
  $("mfaCancelBtn").addEventListener("click",()=>{clearMfaPending();setMfaFeedback("تم إلغاء خطوة المصادقة.");});
  $("mfaFactorsList").addEventListener("click",event=>{const b=event.target.closest("[data-mfa-remove]");if(b)startMfaRemoval(b.dataset.mfaRemove).catch(e=>setMfaFeedback("تعذر بدء الإزالة: "+e.message,true));});
  $("mfaFactorsList").addEventListener("click",event=>{const b=event.target.closest("[data-mfa-remove-pending]");if(b)removeUnverifiedMfaFactor(b.dataset.mfaRemovePending).catch(e=>setMfaFeedback("تعذر إلغاء الإعداد: "+e.message,true));});
  $("refreshAdminMfaBtn").addEventListener("click",()=>loadAdminMfaOverview().catch(e=>setAdminMfaFeedback(e.message,true)));
  $("refreshAdminSecurityBtn").addEventListener("click",()=>loadAdminSecurityOverview().catch(e=>{$("adminSecurityFeedback").textContent=e.message;}));
  $("createSupportTicketBtn").addEventListener("click",()=>createSupportTicket().catch(e=>supportFeedback("userSupportFeedback","تعذر إنشاء التذكرة: "+e.message,true)));
  $("refreshUserSupportBtn").addEventListener("click",()=>loadSupportTickets().catch(e=>supportFeedback("userSupportFeedback",e.message,true)));
  $("refreshAdminSupportBtn").addEventListener("click",()=>loadSupportTickets().catch(e=>supportFeedback("adminSupportFeedback",e.message,true)));
  $("adminSupportStatusFilter").addEventListener("change",()=>renderSupportTicketList(true));
  $("userSupportTicketsList").addEventListener("click",event=>{const b=event.target.closest("[data-support-open]");if(b)openSupportTicket(b.dataset.supportOpen,false).catch(e=>supportFeedback("userSupportFeedback",e.message,true));});
  $("adminSupportTicketsList").addEventListener("click",event=>{const b=event.target.closest("[data-support-open]");if(b)openSupportTicket(b.dataset.supportOpen,true).catch(e=>supportFeedback("adminSupportFeedback",e.message,true));});
  $("userSupportReplyBtn").addEventListener("click",()=>sendSupportReply(false).catch(e=>supportFeedback("userSupportThreadFeedback","تعذر إرسال الرد: "+e.message,true)));
  $("adminSupportReplyBtn").addEventListener("click",()=>sendSupportReply(true).catch(e=>supportFeedback("adminSupportThreadFeedback","تعذر إرسال الرد: "+e.message,true)));
  $("adminSupportSaveBtn").addEventListener("click",()=>updateSupportTicketAdmin().catch(e=>supportFeedback("adminSupportFeedback","تعذر تحديث التذكرة: "+e.message,true)));
  $("markAllNotificationsReadBtn").addEventListener("click",()=>markAllNotificationsRead().catch(e=>setNotificationFeedback("تعذر تحديث حالة الإشعارات: "+e.message,true)));
  $("notificationsList").addEventListener("click",event=>{const button=event.target.closest("[data-notification-toggle]");if(button)setNotificationReadState(button.dataset.notificationToggle,button.dataset.notificationNext==="read").catch(e=>setNotificationFeedback("تعذر تحديث حالة الإشعار: "+e.message,true));});
  $("notificationFilters").addEventListener("click",event=>{const button=event.target.closest("[data-notification-filter]");if(!button||!["all","unread","read"].includes(button.dataset.notificationFilter))return;notificationFilter=button.dataset.notificationFilter;renderNotifications();});
  $("sendAdminNotificationBtn").addEventListener("click",()=>sendAdminNotification().catch(e=>{$("adminNotificationFeedback").textContent="تعذر إرسال الإشعار: "+e.message;}));
  $("adminActivityFilter").addEventListener("change",()=>loadAdminActivityHistory().catch(e=>setAdminActivityFeedback(e.message,true)));
  $("exportAdminActivityBtn").addEventListener("click",exportAdminActivityHistory);
  $("adminSearch").addEventListener("input",renderAdminUsers);
  $("adminRoleFilter").addEventListener("change",renderAdminUsers);
  $("availablePlans").addEventListener("click",event=>{
    const payButton=event.target.closest("[data-pay-plan]");
    const requestButton=event.target.closest("[data-request-plan]");
    if(payButton&&!payButton.disabled)startPlanPayment(payButton.dataset.payPlan).catch(e=>{const el=$("accountPlanRequestFeedback");if(el)el.textContent="تعذر بدء الدفع: "+e.message;});
    if(requestButton)submitPlanRequest(requestButton.dataset.requestPlan).catch(e=>{const el=$("accountPlanRequestFeedback");if(el)el.textContent="تعذر إرسال الطلب: "+e.message;});
  });
  $("adminPlanRequestsList").addEventListener("click",event=>{
    const approve=event.target.closest("[data-request-approve]");
    const reject=event.target.closest("[data-request-reject]");
    if(approve)reviewPlanRequest(approve.dataset.requestApprove,"approved").catch(e=>setPlanRequestsFeedback("تعذر معالجة الطلب: "+e.message,true));
    if(reject)reviewPlanRequest(reject.dataset.requestReject,"rejected").catch(e=>setPlanRequestsFeedback("تعذر معالجة الطلب: "+e.message,true));
  });
  $("refreshPlanRequestsBtn").addEventListener("click",()=>loadAdminPlanRequests().catch(e=>setPlanRequestsFeedback("تعذر تحديث الطلبات: "+e.message,true)));
  $("refreshPlanPricingBtn").addEventListener("click",()=>loadAdminPlanPricing().catch(e=>setPlanPricingFeedback("تعذر تحديث الأسعار: "+e.message,true)));
  $("refreshAdminPaymentsBtn").addEventListener("click",()=>loadAdminPayments().catch(e=>setAdminPaymentsFeedback("تعذر تحديث المدفوعات: "+e.message,true)));
  $("adminPaymentStatusFilter").addEventListener("change",()=>loadAdminPayments().catch(e=>setAdminPaymentsFeedback("تعذر تصفية المدفوعات: "+e.message,true)));
  $("adminPlanPricingList").addEventListener("click",event=>{
    const button=event.target.closest("[data-plan-price-save]");
    if(button)savePlanPricing(button.dataset.planPriceSave).catch(e=>setPlanPricingFeedback("تعذر حفظ السعر: "+e.message,true));
  });
  $("adminUsersBody").addEventListener("click",event=>{
    const roleButton=event.target.closest("[data-admin-save]");
    const quotaButton=event.target.closest("[data-admin-quota-save]");
    const planButton=event.target.closest("[data-admin-plan-save]");
    const accountButton=event.target.closest("[data-admin-account-action]");
    if(accountButton)setAdminAccountStatus(accountButton.dataset.adminAccountUser,accountButton.dataset.adminAccountAction).catch(e=>setAdminFeedback("تعذر تغيير حالة الحساب: "+e.message,true));
    if(planButton)updateUserSubscription(planButton.dataset.adminPlanSave).catch(e=>setAdminFeedback("تعذر تحديث الاشتراك: "+e.message,true));
    if(roleButton)updateUserRole(roleButton.dataset.adminSave).catch(e=>setAdminFeedback("تعذر تغيير الدور: "+e.message,true));
    if(quotaButton)updateUserQuota(quotaButton.dataset.adminQuotaSave).catch(e=>setAdminFeedback("تعذر تحديث الحصة: "+e.message,true));
  });
  $("changeEmailBtn").addEventListener("click",()=>changeAccountEmail().catch(e=>setAccountFeedback(e.message,true)));
  $("changePasswordBtn").addEventListener("click",()=>changeAccountPassword().catch(e=>setAccountFeedback(e.message,true)));
  $("resetPasswordBtn").addEventListener("click",()=>sendPasswordReset().catch(e=>setAccountFeedback(e.message,true)));
  $("refreshSyncMonitorBtn").addEventListener("click",()=>loadSyncMonitorEvents().catch(e=>{$("syncMonitorRealtimeStatus").textContent="تعذر تحديث السجل: "+e.message;}));
  $("reviewSyncQueueBtn").addEventListener("click",()=>reviewOrphanedSyncQueue());
  $("exportSyncQueueReviewBtn").addEventListener("click",exportSyncQueueReviewReport);
  $("exportSyncQueueReviewHistoryBtn").addEventListener("click",exportSyncQueueReviewHistory);
  $("syncMonitorFilters").addEventListener("click",event=>{
    const button=event.target.closest("[data-sync-monitor-filter]");
    if(!button||!Object.hasOwn(syncMonitorFilterTypes,button.dataset.syncMonitorFilter))return;
    syncMonitorFilter=button.dataset.syncMonitorFilter;
    renderSyncMonitorEvents();
  });
  $("syncSmartAlerts").addEventListener("click",event=>{
    const reviewButton=event.target.closest("[data-smart-alert-review]");
    if(reviewButton){const states=readSyncSmartAlertStates(),key=reviewButton.dataset.smartAlertReview,latestId=reviewButton.dataset.alertLatest,current=states[key];setSyncSmartAlertReviewed(key,latestId,!(current&&current.latestId===latestId&&current.reviewed));return;}
    const button=event.target.closest("[data-smart-alert-filter]");
    if(!button||!Object.hasOwn(syncMonitorFilterTypes,button.dataset.smartAlertFilter))return;
    syncMonitorFilter=button.dataset.smartAlertFilter;
    renderSyncMonitorEvents();
    $("syncMonitorEventsList").scrollIntoView({behavior:"smooth",block:"nearest"});
  });
  $("syncMonitorEventsList").addEventListener("click",event=>{
    const button=event.target.closest("[data-open-sync-event]");
    if(!button)return;
    const row=syncMonitorRows.find(item=>String(item.id)===button.dataset.openSyncEvent);
    if(!row)return;
    $("syncEventDetailType").textContent=syncMonitorLabels[row.event_type]||"حدث مزامنة";
    $("syncEventDetailId").textContent=String(row.id);
    $("syncEventDetailTime").textContent=row.created_at?new Date(row.created_at).toLocaleString("ar-DZ",{dateStyle:"full",timeStyle:"medium"}):"غير محدد";
    $("syncEventDetailMessage").textContent=row.message||"لا توجد رسالة إضافية.";
    const guidance={sync_failed:"تحقق من اتصال الإنترنت ثم أعد المحاولة. إذا استمر الإخفاق، راجع رسالة الحدث.",conflict_detected:"افتح قسم التعارضات وقارن النسخة المحلية بالسحابية قبل اعتماد أي تغيير.",network_offline:"استمر في العمل؛ تحفظ التعديلات محلياً وتُرسل عند عودة الاتصال.",network_online:"عاد الاتصال. تحقق من حالة طابور التغييرات المعلّقة.",sync_succeeded:"اكتملت عملية المزامنة المسجلة."};
    $("syncEventDetailGuidance").textContent=guidance[row.event_type]||"راجع حالة المزامنة الحالية.";
    $("syncEventDetailDialog").showModal();
  });
  const closeSyncEventDetails=()=> $("syncEventDetailDialog").close();
  $("syncEventDetailClose").addEventListener("click",closeSyncEventDetails);
  $("syncEventDetailCloseBottom").addEventListener("click",closeSyncEventDetails);
  $("syncNowBtn").addEventListener("click",async()=>{
    const button=$("syncNowBtn");
    if(!authUser||!supabaseClient){setAuthStatus("سجّل الدخول أولاً لتفعيل المزامنة.",true);return;}
    if(!navigator.onLine){setAuthStatus("لا يوجد اتصال بالإنترنت. ستبقى التغييرات محفوظة محلياً.",true);return;}
    if(!cloudReady){setAuthStatus("الحساب ما زال يحمّل بياناته. حاول بعد لحظات.",true);return;}
    if(syncInProgress){syncPending=true;setAuthStatus("المزامنة جارية بالفعل؛ أُضيف طلبك إلى قائمة المزامنة.");return;}
    clearSyncRetryState();
    renderSyncQueue();
    button.disabled=true;
    button.textContent="جارٍ المزامنة...";
    try{
      await syncAllProjects();
    }catch(error){
      const conflictError=error.code==="SYNC_CONFLICT"||String(error.message||"").includes("SYNC_CONFLICT");
      setAuthStatus(conflictError?"تم إيقاف المزامنة بسبب تعارض إصدار. بقيت بياناتك المحلية محفوظة ولم نستبدل النسخة السحابية.": "تعذرت المزامنة: "+(error.message||"خطأ اتصال")+". بياناتك المحلية لم تُحذف.",true);
    }finally{
      button.textContent="↻ مزامنة الآن";
      button.disabled=!authUser||!cloudReady||!navigator.onLine;
    }
  });
  window.addEventListener("offline",()=>{
    setProjectRealtimeStatus("offline");
    renderSyncQueue();
    if(authUser)setAuthStatus("لا يوجد اتصال بالإنترنت. تُحفظ التغييرات محلياً وستتمكن من المزامنة عند عودة الاتصال.",true);
    $("syncNowBtn").disabled=true;
    syncHealthState="offline";renderSyncHealth();
    appendSyncMonitorEvent("network_offline","انقطع اتصال هذا المتصفح بالإنترنت؛ يستمر الحفظ المحلي.").catch(()=>{});
  });
  document.addEventListener("visibilitychange",()=>{
    if(document.visibilityState==="visible"&&authUser&&!mfaAuthPending)sendSyncDeviceHeartbeat().catch(()=>{});
    if(document.visibilityState!=="visible")return;
    resumeSyncRetry();
    if(authUser&&cloudReady&&!mfaAuthPending&&navigator.onLine){
      if(syncInProgress)syncPending=true;
      else if(syncRetryOwnerId!==authUser.id&&readSyncQueue().length)scheduleQueuedSync();
      runProjectReconciliation(authUser.id).catch(()=>{});
    }
  });
  window.addEventListener("online",()=>{
    if(authUser&&!mfaAuthPending)sendSyncDeviceHeartbeat().catch(()=>{});
    if(!authUser)return;
    if(cloudReady)scheduleRealtimeRecoveryAfterNetworkOnline();
    renderSyncQueue();
    setAuthStatus("عاد الاتصال بالإنترنت. جارٍ التحقق من المزامنة...");
    appendSyncMonitorEvent("network_online","عاد اتصال هذا المتصفح بالإنترنت.").catch(()=>{});
    $("syncNowBtn").disabled=!cloudReady;
    renderSyncHealth();
    if(cloudReady){
      if(syncInProgress)syncPending=true;
      else if(syncRetryOwnerId===authUser.id)resumeSyncRetry();
      else if(readSyncQueue().length)scheduleQueuedSync();
      else syncAllProjects().catch(error=>setAuthStatus("تعذرت المزامنة التلقائية: "+(error.message||"خطأ اتصال"),true));
    }
  });
  $("signOutBtn").addEventListener("click",async()=>{await endSyncDeviceSession();const {error}=await supabaseClient.auth.signOut();if(error)setAuthStatus(error.message,true);});
  window.addEventListener("aihub:projects-updated",()=>{projects=loadProjects();render();renderSyncHealth();});
  render();
  initializeCloud().catch(e=>setAuthStatus("تعذر الاتصال بـ Supabase: "+(e.message||"خطأ غير متوقع"),true));
})();