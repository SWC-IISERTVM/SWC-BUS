/* SWC Bus Slip — live booking app (Google Sheets backend only) */
(function(){
  const CFG = window.SWC_CONFIG || {};
  const API = (CFG.APPS_SCRIPT_URL || "").trim();
  const DOMAIN = CFG.ALLOWED_DOMAIN || "@iisertvm.ac.in";
  const $ = (id) => document.getElementById(id);
  const cardsEl = $("serviceCards"), countdownEl = $("countdown"), modeBadge = $("modeBadge");
  let services = [];
  let timer = null;
  let user = null;
  let account = { isAdmin: false, isOversight: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
  let privMode = "self"; // "self" | "multi" | "bulk" (bulk = Admin only)
  let attendees = [{ name: "", phone: "", email: "", notes: "" }];
  let bulkRows = Array.from({ length: 5 }, () => ({ name: "", rollNo: "", email: "" }));
  let lastMyBookings = [];
  let lastAdminBookings = [];
  let lastLiveBookings = [];
  let lastAdminBuses = { general: [], specials: [] };
  let lastOversightData = { fleet: [], services: [], bookings: [], archives: [], auditLogs: [] };
  let ovActiveTab = "fleet";
  let termsReadVerified = false;
  let lastModalCopyText = "";
  let lastAutoRefreshAt = 0;
  let admActiveTab = "buses";
  let liveFeedTimer = null;
  let manifestRefreshTimer = null;
  let activeManifestSid = "";

  const isIiserUser = () => !!(user && user.email && String(user.email).toLowerCase().trim().endsWith(DOMAIN));

  function decodeJwtPayload(token){
    const parts=String(token||"").split(".");
    if(parts.length<2) throw new Error("Invalid token");
    let b64=parts[1].replace(/-/g,"+").replace(/_/g,"/");
    while(b64.length%4) b64+="=";
    const bin=atob(b64);
    const bytes=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
    const txt=(typeof TextDecoder!=="undefined") ? new TextDecoder().decode(bytes) : bin;
    return JSON.parse(txt);
  }
  function clearUserSession(){
    user=null;
    account={ isAdmin: false, isOversight: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
    lastMyBookings=[];
    lastAdminBookings=[];
    lastOversightData={ fleet: [], services: [], bookings: [], archives: [], auditLogs: [] };
    try{sessionStorage.removeItem("swc_user");}catch(e){}
    try{localStorage.removeItem("swc_user");}catch(e){}
    try{google.accounts.id.disableAutoSelect();}catch(e){}
  }
  try {
    user = JSON.parse(sessionStorage.getItem("swc_user") || "null");
    try{localStorage.removeItem("swc_user");}catch(e){}
  } catch(e){ user=null; }
  // Drop restored sessions whose Google token already expired or lacks an email/token
  try{
    if(user && (!user.email || !String(user.email).includes("@"))) user=null;
    if(user && user.idToken){
      const pay=decodeJwtPayload(user.idToken);
      if(pay.exp && pay.exp*1000 < Date.now()){ clearUserSession(); }
    } else if(user && !user.idToken){ clearUserSession(); }
  }catch(e){ clearUserSession(); }

  const pad = (n)=>String(n).padStart(2,"0");
  const fmtD = (iso)=>{ const p=String(iso).split("-").map(Number); return new Date(p[0],p[1]-1,p[2]).toLocaleDateString("en-IN",{weekday:"short",day:"numeric",month:"short"}); };
  const esc = (s)=>String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const escAttr = (s)=>esc(s).replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  function toast(msg, type=""){ const t=document.createElement("div"); t.className="toast "+type; t.textContent=msg; $("toasts").appendChild(t); setTimeout(()=>t.remove(),4500); }
  function showModal(title, body, copyText, showPrint){
    $("modalTitle").textContent=title;
    $("modalBody").innerHTML=body;
    lastModalCopyText=copyText||"";
    if($("modalCopyBtn")) $("modalCopyBtn").classList.toggle("hidden",!lastModalCopyText);
    if($("modalPrintBtn")) $("modalPrintBtn").classList.toggle("hidden",!showPrint);
    $("modal").classList.remove("hidden");
  }
  if($("modalCopyBtn")) $("modalCopyBtn").onclick=()=>{ if(lastModalCopyText) copyText(lastModalCopyText); };
  if($("modalPrintBtn")) $("modalPrintBtn").onclick=()=>{ window.print(); };
  $("modalClose").onclick=()=>$("modal").classList.add("hidden");
  $("modal").addEventListener("click",(e)=>{ if(e.target.id==="modal") $("modal").classList.add("hidden"); });

  /* backend not configured → stop with a clear message */
  if (API.length < 10) {
    modeBadge.textContent = "⚠ SETUP NEEDED";
    modeBadge.classList.remove("live");
    cardsEl.innerHTML = `<p class="hint">Booking backend is not connected yet. Please ask the SWC admin to set the booking server URL and reload.</p>`;
    countdownEl.textContent = "backend not connected";
    $("bookBtn").disabled = true;
    toast("Backend URL missing in config.js", "err");
    initAuth();
    return;
  }
  modeBadge.textContent = "● LIVE";
  modeBadge.classList.add("live");

  async function apiGet(params){
    const u=API+(API.includes("?")?"&":"?")+new URLSearchParams(params).toString();
    const r=await fetch(u); return r.json();
  }
  async function apiPost(body){
    const r=await fetch(API,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(body)});
    return r.json();
  }

  async function loadServices(){
    try{
      const j=await apiGet({action:"services"});
      if(!j.ok) throw new Error(j.error||"server error");
      services=j.services||[];
    }catch(e){
      cardsEl.innerHTML = `<p class="hint">⚠️ Couldn't reach the booking server (${esc(e.message)}). Check your connection and <a href="#" onclick="location.reload();return false;">retry</a>.</p>`;
      return;
    }
    render();
  }

  function shortDT(isoStr){
    try{
      const d=new Date(isoStr);
      return d.toLocaleDateString("en-IN",{day:"2-digit",month:"short"}).toUpperCase()
        + ", " + d.toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit"}).toUpperCase();
    }catch(e){ return ""; }
  }
  function stamp(s){
    if(s.disabled) return `<span class="stamp off">OFF</span>`;
    if(s.window==="upcoming") return `<span class="stamp soon">OPENS ${esc(shortDT(s.opensISO)||s.opensAt)}</span>`;
    if(s.window==="closed") return `<span class="stamp off">GONE</span>`;
    if(s.available<=0) return `<span class="stamp full">FULL</span>`;
    return `<span class="stamp open">OPEN</span>`;
  }

  function render(){
    cardsEl.innerHTML=services.map(s=>{
      const pct=Math.min(100,Math.round(s.confirmedCount/s.totalSeats*100));
      const title=s.kind==="special"?esc(s.serviceName):String(s.day||"").slice(0,3).toUpperCase();
      const timeOnly=esc(String(s.departure).split(" ").pop());
      const busTime=`${fmtD(s.serviceDate)} · ${timeOnly}`;
      const routeLine=`${esc(s.from)} → ${esc(s.to)}`;
      const bookingLine=s.disabled?("Off"+(s.disableReason?": "+esc(s.disableReason):""))
        : s.window==="upcoming"?("Opens "+esc(s.opensAt)+" → Closes "+esc(s.closesAt))
        : s.window==="closed"?("Closed "+esc(s.closesAt))
        : s.available>0?(`${s.waitlistCount? s.waitlistCount+" on waitlist · ":""}Closes ${esc(s.closesAt)}`)
        :(`All ${s.totalSeats} filled`+(s.waitlistCount?` · ${s.waitlistCount} waiting`:" — join waitlist"));
      const isAdm=!!(user&&user.email&&account.isAdmin);
      const isExt=!!(user&&user.email&&!isIiserUser());
      const extQuotaFull=isExt && s.kind==="special" && s.allowExternal!==false && Number(s.externalLimit||0)>0 && Number(s.externalRemaining)<=0;
      const extBlocked=(isExt && (s.kind!=="special" || s.allowExternal===false)) || extQuotaFull;
      const can=!extBlocked && (s.bookingOpen||(isAdm&&!s.disabled&&s.window==="upcoming"));
      const btn=s.disabled?"NOT OPERATING":extQuotaFull?"EXTERNAL LIMIT FULL":extBlocked?"IISER ID ONLY":s.window==="upcoming"?(isAdm?"ADMIN PRE-BOOK (OPENS "+esc(s.opensAt)+")":"OPENS "+esc(s.opensAt)):s.window==="closed"?"BOOKING CLOSED":s.available>0?"BOOK THIS BUS":"JOIN WAITLIST";
      const fareTxt=s.fare&&Number(s.fare)>0?`₹${esc(s.fare)}`:"FREE";
      const busBadge=s.busNo?`<span class="bus-tag">BUS: ${esc(s.busNo)}</span>`:"";
      const reschedBadge=s.rescheduled?`<span class="bus-tag purpose">RESCHEDULED</span>`:"";
      const extBadge=s.kind==="special"
        ? (s.allowExternal===false
            ? `<span class="bus-tag">IISER ONLY</span>`
            : (Number(s.externalLimit||0)>0
                ? `<span class="bus-tag">EXT: ${Number(s.externalRemaining)<=0?"FULL":`${esc(s.externalRemaining)}/${esc(s.externalLimit)} LEFT`}</span>`
                : `<span class="bus-tag">EXTERNAL OK</span>`))
        : "";
      const reschedLine=s.rescheduled&&s.rescheduleReason
        ? `<div><span>REASON:</span> <strong>${esc(s.rescheduleReason)}</strong></div>`
        : "";
      return `<div class="bus ${s.disabled?"off":""} ${s.available<=0&&!s.disabled?"full":""}">
        <div class="bus-top"><div><div class="bus-day">${title}</div></div>${stamp(s)}</div>
        <div class="bus-badge-row">
          ${busBadge}
          <span class="bus-tag fare">FARE: ${fareTxt}</span>
          ${reschedBadge}
          ${s.purpose?`<span class="bus-tag purpose">${esc(s.purpose)}</span>`:""}
          ${extBadge}
        </div>
        <div class="bus-lines">
          <div><span>BUS TIME:</span> <strong>${busTime}</strong></div>
          <div><span>ROUTE:</span> <strong>${routeLine}</strong></div>
          <div><span>BOOKING TIME:</span> <strong>${bookingLine}</strong></div>
          ${reschedLine}
          ${s.notes?`<div><span>NOTE:</span> <strong>${esc(s.notes)}</strong></div>`:""}
        </div>
        <div class="seat-big">${s.disabled?"–":s.available}<small> / ${s.totalSeats} left</small></div>
        <div class="meter"><i style="width:${s.disabled?0:pct}%"></i></div>
        <button class="pick" ${can?"":"disabled"} data-sid="${escAttr(s.serviceId)}">${btn}</button>
      </div>`;
    }).join("") || `<p class="hint">No upcoming buses right now — check back soon.</p>`;
    cardsEl.querySelectorAll(".pick[data-sid]").forEach(btn=>{
      btn.addEventListener("click",()=>{
        $("fService").value=btn.dataset.sid;
        $("bookForm").scrollIntoView({behavior:"smooth",block:"center"});
      });
    });
    const isAdm=!!(user&&user.email&&account.isAdmin);
    const isExt=!!(user&&user.email&&!isIiserUser());
    const prevSel=$("fService").value;
    $("fService").innerHTML=services.map(s=>{
      const extQuotaFull=isExt && s.kind==="special" && s.allowExternal!==false && Number(s.externalLimit||0)>0 && Number(s.externalRemaining)<=0;
      const extBlocked=(isExt && (s.kind!=="special" || s.allowExternal===false)) || extQuotaFull;
      const allowSel=!extBlocked && (s.bookingOpen||(isAdm&&!s.disabled&&s.window==="upcoming"));
      const busTag=s.busNo?`[${esc(s.busNo)}] `:"";
      const tag=s.kind==="special"?esc(s.serviceName)+" · ":"";
      const stTxt=s.disabled?"off":extQuotaFull?"external limit full":extBlocked?"IISER ID only":s.window==="closed"?"closed":s.window==="upcoming"?(isAdm?"pre-book":"opens "+esc(s.opensAt)):s.available<=0?"full · waitlist":s.available+" left";
      return `<option value="${escAttr(s.serviceId)}" ${allowSel?"":"disabled"}>${busTag}${tag}${esc(String(s.day||"").slice(0,3))} ${fmtD(s.serviceDate)} — ${stTxt}</option>`;
    }).join("");
    if(prevSel && Array.from($("fService").options||[]).some(o=>o.value===prevSel && !o.disabled)){
      $("fService").value=prevSel;
    }else{
      const firstOpen=Array.from($("fService").options||[]).find(o=>!o.disabled);
      if(firstOpen) $("fService").value=firstOpen.value;
    }
    tick();
  }

  function shortDay(s){ return s.kind==="special"?s.serviceName:String(s.day||"").slice(0,3); }
  function tick(){
    if(!services.length) return;
    const now=new Date();
    let ev=null;
    for(const s of services){
      if(s.disabled||!s.opensISO||!s.closesISO) continue;
      const opens=new Date(s.opensISO), closes=new Date(s.closesISO), dep=new Date(s.departISO||s.closesISO);
      if(now<opens){ ev={t:opens,label:`${shortDay(s)} booking opens in`}; break; }
      if(now<=closes){ ev={t:closes,label:`${shortDay(s)} booking closes in`}; break; }
      if(now<=dep){ ev={t:dep,label:`${shortDay(s)} bus leaves in`}; break; }
    }
    if(!ev){ countdownEl.textContent="No upcoming buses right now — check back soon."; return; }
    const ms=ev.t-now;
    if(ms<=0){
      countdownEl.textContent="updating…";
      if(Date.now()-lastAutoRefreshAt>5000){
        lastAutoRefreshAt=Date.now();
        loadServices();
      }
      return;
    }
    const h=Math.floor(ms/36e5),m=Math.floor(ms%36e5/6e4),sec=Math.floor(ms%6e4/1e3);
    countdownEl.textContent=`⏳ ${ev.label} ${pad(h)}:${pad(m)}:${pad(sec)}`;
  }
  timer=setInterval(tick,1000);

  /* auth — Google Identity Services, IISER domain enforced.
     Email is NEVER typed: it comes only from the verified Google ID token. */
  function initAuth(){
    lockEmailField();
    paintUser();
    const cid=(CFG.GOOGLE_CLIENT_ID||"").trim();
    if(!cid){
      $("loginBtn").onclick=()=>toast("Google sign-in is not configured yet. Booking needs Google login.","err");
      $("formMsg").className="form-msg err";
      $("formMsg").textContent="Google sign-in is not configured — booking disabled.";
      $("bookBtn").disabled=true;
      return;
    }
    let ready=false;
    let bootTries=0;
    const boot=()=>{
      try{
        google.accounts.id.initialize({client_id:cid,callback:onCred,auto_select:false});
        google.accounts.id.renderButton($("gBtnWrap"),{theme:"outline",size:"large",text:"signin_with",shape:"rectangular"});
        ready=true;
      }catch(e){
        bootTries++;
        if(bootTries<15) setTimeout(boot,800);
        else toast("Google Sign-In failed to load. Check ad-blocker or connection.","err");
      }
    };
    boot();
    $("loginBtn").onclick=()=>{ try{google.accounts.id.prompt();}catch(e){ if(!ready) toast("Google sign-in still loading…","err"); } };
  }
  /* Hard-lock the email input: readonly in HTML + JS guards against paste/drop/autofill tampering */
  function lockEmailField(){
    const el=$("fEmail");
    if(!el) return;
    el.setAttribute("readonly","");
    el.setAttribute("aria-readonly","true");
    el.setAttribute("autocomplete","off");
    ["paste","drop","keydown","keypress","beforeinput"].forEach(ev=>el.addEventListener(ev,(e)=>{
      // allow Tab navigation only; block any value change
      if(e.type==="keydown" && (e.key==="Tab"||e.key==="Escape")) return;
      e.preventDefault();
    }));
  }
  function onCred(resp){
    try{
      const payload=decodeJwtPayload(resp.credential);
      const email=(payload.email||"").toLowerCase().trim();
      if(!email || !email.includes("@")){ toast("Valid Google email required.","err"); return; }
      if(payload.email_verified===false){ toast("Google email is not verified. Use a verified Google ID.","err"); return; }
      user={name:payload.name||email.split("@")[0],email,idToken:resp.credential};
      try{sessionStorage.setItem("swc_user",JSON.stringify(user));}catch(e){}
      paintUser();
      if(!$("fName").value&&payload.name) $("fName").value=payload.name;
      toast("Verified "+email+(isIiserUser()?"":" (External Special Bus access)"),"ok");
      loadMy();
      loadAccountContext();
    }catch(e){ toast("Sign-in failed.","err"); }
  }
  function syncExternalGuestFields(){
    const extBox=$("externalGuestFields");
    if(!extBox) return;
    const isExt=!!(user && user.email && !isIiserUser() && privMode==="self");
    extBox.classList.toggle("hidden",!isExt);
    if($("fAssociation")) $("fAssociation").required=isExt;
    if($("fCampusPurpose")) $("fCampusPurpose").required=isExt;
  }
  function paintUser(){
    const has=!!(user&&user.email);
    $("loginBtn").classList.toggle("hidden",has);
    $("userChip").classList.toggle("hidden",!has);
    if(has){
      const extNote = isIiserUser() ? "" : " (External guest — Special Buses only)";
      $("userEmail").textContent=user.email;
      $("fEmail").value=user.email; // auto-fill only, never typed
      $("authGate").classList.add("hidden");
      $("myAuthHint").textContent="Signed in as "+user.email+extNote+" — showing your bookings.";
      if(CFG.GOOGLE_CLIENT_ID) $("bookBtn").disabled=false;
    }else{
      account = { isAdmin: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
      privMode = "self";
      lastMyBookings = [];
      lastAdminBookings = [];
      lastLiveBookings = [];
      if(liveFeedTimer){ clearInterval(liveFeedTimer); liveFeedTimer=null; }
      if(manifestRefreshTimer){ clearInterval(manifestRefreshTimer); manifestRefreshTimer=null; }
      $("fEmail").value="";
      $("authGate").classList.remove("hidden");
      $("myAuthHint").textContent="🔒 Sign in with Google above to see / cancel your bookings. Email lookup is disabled — bookings load only from your signed-in ID.";
      $("myList").innerHTML=`<p class="hint">Not signed in.</p>`;
      $("bookBtn").disabled=true;
    }
    paintPrivilegedUI();
    syncExternalGuestFields();
    paintAdminUI();
    paintOversightUI();
    if(services.length) render();
  }
  $("logoutBtn").onclick=()=>{ clearUserSession(); paintUser(); };

  /* privileged & admin bulk booking UI (bulk roster = Master Admin only) */
  async function loadAccountContext(){
    if(!user||!user.email||!user.idToken) return;
    try{
      const j=await apiPost({action:"whoami",email:user.email.toLowerCase(),idToken:user.idToken});
      if(!j.ok) return;
      account={
        isAdmin:!!j.isAdmin,
        isOversight:!!j.isOversight,
        isPrivileged:!!j.isPrivileged,
        limits:j.limits||{maxPerBooking:1,maxPerService:1}
      };
      paintPrivilegedUI();
      paintAdminUI();
      paintOversightUI();
      if(services.length) render();
      if(lastMyBookings.length) renderMyBookings(lastMyBookings);
      if(account.isAdmin) loadAdminData();
      if(account.isOversight) loadOversightData();
    }catch(e){}
  }
  function setPrivMode(mode){
    if(mode==="bulk" && !account.isAdmin) mode="self";
    if(mode==="multi" && !account.isPrivileged) mode="self";
    privMode=mode;
    paintPrivilegedUI();
    syncExternalGuestFields();
  }
  function parseBulkRosterText(txt){
    const lines=String(txt||"").split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
    const parsed=[];
    for(let line of lines){
      line=line.replace(/^(?:#?\d+[.):\-]\s*|[-*•]\s+)/,"").trim();
      if(!line) continue;
      let email="";
      const emMatch=line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if(emMatch){
        email=emMatch[0].trim().toLowerCase();
        line=line.replace(emMatch[0],"").replace(/[\s,|;\-–]+$/,"").trim();
      }
      let name=line, rollNo="";
      if(line.includes("\t")){
        const parts=line.split("\t").map(s=>s.trim()).filter(Boolean);
        name=parts[0]||""; rollNo=parts[1]||"";
      }else if(line.includes(",")){
        const parts=line.split(",").map(s=>s.trim()).filter(Boolean);
        name=parts[0]||""; rollNo=parts.slice(1).join(" ").trim();
      }else if(/\s[-–|]\s/.test(line)){
        const parts=line.split(/\s[-–|]\s/).map(s=>s.trim()).filter(Boolean);
        name=parts[0]||""; rollNo=parts.slice(1).join(" ").trim();
      }else{
        const pm=line.match(/^(.+?)\s*\(([^()]{2,24})\)\s*$/);
        if(pm){
          name=pm[1].trim(); rollNo=pm[2].trim();
        }else{
          const tm=line.match(/^(.+?)\s+([A-Za-z]{1,8}\d{2,}[A-Za-z0-9-]*|\d{4,})$/);
          if(tm){ name=tm[1].trim(); rollNo=tm[2].trim(); }
        }
      }
      if(name) parsed.push({name:name.slice(0,60), rollNo:rollNo.slice(0,32), email:email.slice(0,120)});
    }
    return parsed;
  }
  function syncBulkRosterFromDom(){
    const box=$("bulkRosterList");
    if(!box) return;
    const rows=box.querySelectorAll(".bulk-row");
    if(!rows.length) return;
    bulkRows=Array.from(rows).map(r=>({
      name:r.querySelector(".blk-name").value,
      rollNo:r.querySelector(".blk-roll").value,
      email:(r.querySelector(".blk-email")?r.querySelector(".blk-email").value:"")
    }));
  }
  function resizeBulkRows(n){
    const count=Math.max(1,Math.min(50,parseInt(n,10)||1));
    syncBulkRosterFromDom();
    while(bulkRows.length<count) bulkRows.push({name:"",rollNo:"",email:""});
    if(bulkRows.length>count) bulkRows=bulkRows.slice(0,count);
    if($("bulkCount")) $("bulkCount").value=String(count);
    paintPrivilegedUI();
  }
  function renderBulkRoster(){
    const box=$("bulkRosterList");
    if(!box) return;
    const count=Math.max(1,Math.min(50,parseInt($("bulkCount").value,10)||bulkRows.length||5));
    while(bulkRows.length<count) bulkRows.push({name:"",rollNo:"",email:""});
    if(bulkRows.length>count) bulkRows=bulkRows.slice(0,count);
    const reqName=(privMode==="bulk" && !$("bulkPlaceholders").checked) ? "required" : "";
    box.innerHTML=bulkRows.map((r,i)=>`<div class="bulk-row" data-idx="${i}">
      <span class="bulk-num">#${i+1}</span>
      <input class="blk-name" ${reqName} maxlength="60" placeholder="Passenger name" value="${escAttr(r.name)}" />
      <input class="blk-roll" maxlength="32" placeholder="Roll No" value="${escAttr(r.rollNo)}" />
      <input class="blk-email" type="email" maxlength="120" placeholder="Email (optional, any domain)" value="${escAttr(r.email||"")}" />
    </div>`).join("");
  }
  function paintPrivilegedUI(){
    const wrap=$("privModeWrap"), single=$("singlePassengerFields"), multi=$("multiPassengerFields"), bulk=$("adminBulkFields");
    if(!wrap||!single||!multi) return;
    const isPriv=!!(user && user.email && account.isPrivileged);
    const isAdm=!!(user && user.email && account.isAdmin);
    wrap.classList.toggle("hidden",!isPriv && !isAdm);
    if($("modeBulkBtn")) $("modeBulkBtn").classList.toggle("hidden",!isAdm);
    if(!isPriv && !isAdm){
      privMode="self";
      single.classList.remove("hidden");
      multi.classList.add("hidden");
      if(bulk) bulk.classList.add("hidden");
      $("fName").required=true; $("fPhone").required=true;
      if($("bulkContact1")) $("bulkContact1").required=false;
      if($("bulkContactEmail")) $("bulkContactEmail").required=false;
      $("bookBtn").textContent=(user&&user.email)?"BOOK SEAT →":"SIGN IN ABOVE TO BOOK";
      return;
    }
    if(privMode==="bulk" && !isAdm) privMode="self";
    if(privMode==="multi" && !isPriv) privMode="self";
    if($("privRoleBadge")) $("privRoleBadge").textContent=isAdm?"MASTER ADMIN":"PRIVILEGED";
    const lim=account.limits||{maxPerBooking:1,maxPerService:0};
    $("privLimitsInfo").textContent=isAdm
      ? `Admin · up to ${lim.maxPerBooking}/booking`
      : (`Max ${lim.maxPerBooking}/booking`+(lim.maxPerService?` · ${lim.maxPerService}/bus`:""));
    $("modeSelfBtn").classList.toggle("solid",privMode==="self");
    $("modeMultiBtn").classList.toggle("solid",privMode==="multi");
    if($("modeBulkBtn")) $("modeBulkBtn").classList.toggle("solid",privMode==="bulk");

    single.classList.toggle("hidden",privMode!=="self");
    multi.classList.toggle("hidden",privMode!=="multi");
    if(bulk) bulk.classList.toggle("hidden",privMode!=="bulk");

    $("fName").required=(privMode==="self");
    $("fPhone").required=(privMode==="self");
    if($("bulkContact1")) $("bulkContact1").required=(privMode==="bulk");
    if($("bulkContactEmail")) $("bulkContactEmail").required=(privMode==="bulk");

    if(privMode==="multi"){
      renderAttendees();
      $("bookBtn").textContent=`BOOK ${attendees.length} TICKET${attendees.length>1?"S":""} →`;
    }else if(privMode==="bulk"){
      renderBulkRoster();
      const cnt=bulkRows.length||1;
      $("bookBtn").textContent=`BOOK ${cnt} SEAT${cnt>1?"S":""} →`;
    }else{
      $("bookBtn").textContent="BOOK SEAT →";
    }
  }
  function syncAttendeesFromDom(){
    const cards=$("attendeeList").querySelectorAll(".attendee-card");
    if(!cards.length) return;
    attendees=Array.from(cards).map(c=>({
      name:c.querySelector(".att-name").value,
      phone:c.querySelector(".att-phone").value,
      email:c.querySelector(".att-email").value,
      notes:c.querySelector(".att-notes").value
    }));
  }
  function renderAttendees(){
    const box=$("attendeeList");
    if(!box) return;
    const maxB=(account.limits&&account.limits.maxPerBooking)||1;
    if(!attendees.length) attendees=[{name:"",phone:"",email:"",notes:""}];
    if(attendees.length>maxB) attendees=attendees.slice(0,maxB);
    box.innerHTML=attendees.map((a,i)=>`<div class="attendee-card" data-idx="${i}">
      <div class="attendee-head">
        <span>PASSENGER #${i+1}</span>
        ${attendees.length>1?`<button type="button" class="cancel att-rem" data-idx="${i}" style="padding:3px 8px;font-size:11px">Remove</button>`:""}
      </div>
      <label class="fld"><span>FULL NAME</span>
        <input class="att-name" ${privMode==="multi"?"required":""} maxlength="60" placeholder="Passenger full name" value="${escAttr(a.name)}" />
      </label>
      <div class="two">
        <label class="fld"><span>PHONE</span>
          <input class="att-phone" ${privMode==="multi"?"required":""} inputmode="tel" pattern="[0-9+\\-\\s]{8,15}" placeholder="10-digit mobile" value="${escAttr(a.phone)}" />
        </label>
        <label class="fld"><span>HOLDER EMAIL (optional · any domain, gets ticket)</span>
          <input class="att-email" type="email" maxlength="120" placeholder="passenger@email (any domain)" value="${escAttr(a.email)}" />
        </label>
      </div>
      <label class="fld"><span>NOTE / ID (optional)</span>
        <input class="att-notes" maxlength="120" placeholder="Roll no / guest info" value="${escAttr(a.notes)}" />
      </label>
    </div>`).join("");
    box.querySelectorAll(".att-rem").forEach(btn=>{
      btn.addEventListener("click",()=>{
        syncAttendeesFromDom();
        const idx=Number(btn.dataset.idx);
        if(attendees.length>1){ attendees.splice(idx,1); paintPrivilegedUI(); }
      });
    });
    const addBtn=$("addAttendeeBtn");
    if(addBtn) addBtn.disabled=attendees.length>=maxB;
  }
  if($("modeSelfBtn")) $("modeSelfBtn").onclick=()=>setPrivMode("self");
  if($("modeMultiBtn")) $("modeMultiBtn").onclick=()=>setPrivMode("multi");
  if($("modeBulkBtn")) $("modeBulkBtn").onclick=()=>setPrivMode("bulk");
  if($("addAttendeeBtn")) $("addAttendeeBtn").onclick=()=>{
    syncAttendeesFromDom();
    const maxB=(account.limits&&account.limits.maxPerBooking)||1;
    if(attendees.length>=maxB){ toast("Max "+maxB+" passengers per booking.","err"); return; }
    attendees.push({name:"",phone:"",email:"",notes:""});
    paintPrivilegedUI();
  };
  if($("bulkCount")){
    const onBulkCount=()=>resizeBulkRows($("bulkCount").value);
    $("bulkCount").addEventListener("input",onBulkCount);
    $("bulkCount").addEventListener("change",onBulkCount);
  }
  if($("bulkPlaceholders")) $("bulkPlaceholders").addEventListener("change",()=>{ syncBulkRosterFromDom(); renderBulkRoster(); });
  document.querySelectorAll(".chip-btn").forEach(btn=>{
    btn.addEventListener("click",()=>resizeBulkRows(btn.dataset.seats));
  });
  if($("bulkParseBtn")) $("bulkParseBtn").onclick=()=>{
    const parsed=parseBulkRosterText($("bulkPaste").value);
    if(!parsed.length){ toast("Nothing to parse — enter one passenger per line.","err"); return; }
    const capped=parsed.slice(0,50);
    bulkRows=capped.map(p=>({name:p.name, rollNo:p.rollNo, email:p.email||""}));
    $("bulkCount").value=String(bulkRows.length);
    if($("bulkParseInfo")) $("bulkParseInfo").textContent=`Parsed ${bulkRows.length} passenger(s).`;
    paintPrivilegedUI();
  };

  function copyText(text){
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(()=>toast("Copied slip for WhatsApp!","ok")).catch(()=>fallbackCopy(text));
    }else{ fallbackCopy(text); }
  }
  function fallbackCopy(text){
    const ta=document.createElement("textarea");
    ta.value=text; ta.style.position="fixed"; ta.style.opacity="0";
    document.body.appendChild(ta); ta.select();
    try{ document.execCommand("copy"); toast("Copied slip for WhatsApp!","ok"); }catch(e){ toast("Copy failed — please copy manually.","err"); }
    ta.remove();
  }
  function buildWhatsAppSlip(g){
    const active=(g.tickets||[]).filter(t=>t.status!=="CANCELLED");
    const list=active.length?active:(g.tickets||[]);
    const fareTxt=(g.fare && Number(g.fare)>0)?`Rs. ${g.fare}/seat`:"FREE";
    const lines=[
      `*SWC Bus Slip · ${g.groupLabel || g.serviceName || "Group Booking"}*`,
      g.bookingRef ? `Ref: ${g.bookingRef}` : (g.bookingId ? `Booking ID: ${g.bookingId}` : ""),
      `Bus: ${g.serviceName || ""} (${g.departure || g.serviceDate || ""})`,
      g.purpose ? `Purpose: ${g.purpose}` : "",
      g.route ? `Route: ${g.route}` : "",
      `Fare: ${fareTxt}`,
      g.contacts ? `Contact: ${g.contacts}` : "",
      "",
      ...list.map((t,i)=>{
        const stTxt=t.status==="CONFIRMED"?`Seat ${t.seatNo}`:t.status==="WAITLIST"?`WL #${t.waitlistPosition}`:"CANCELLED";
        const rn=t.rollNo?` (${t.rollNo})`:"";
        const em=t.holderEmail?` · ${t.holderEmail}`:"";
        return `${i+1}. ${t.name||t.holderName}${rn}${em} — ${stTxt} [${t.bookingId}]`;
      })
    ].filter(Boolean);
    return lines.join("\n");
  }

  function buildSingleWhatsAppSlip(b){
    const fareTxt=(b.fare && Number(b.fare)>0)?`Rs. ${b.fare}`:"FREE";
    const stTxt=b.status==="CONFIRMED"?`CONFIRMED (Seat ${b.seatNo}${b.totalSeats?"/"+b.totalSeats:""})`:b.status==="WAITLIST"?`WAITLIST #${b.waitlistPosition}`:b.status;
    return [
      `*SWC Bus Boarding Slip*`,
      `Booking ID: ${b.bookingId}`,
      b.bookingRef ? `Group Ref: ${b.bookingRef}${b.groupLabel?" ("+b.groupLabel+")":""}` : "",
      `Passenger: ${b.holderName||b.name||""}${b.rollNo?" ("+b.rollNo+")":""}`,
      b.association ? `Association: ${b.association}` : "",
      b.campusPurpose ? `Visit Purpose: ${b.campusPurpose}` : "",
      (b.regNo && b.regNo!==b.rollNo) ? `Reg No: ${b.regNo}` : "",
      `Bus: ${b.serviceName||""} (${b.departure||b.serviceDate||""})`,
      b.purpose ? `Purpose: ${b.purpose}` : "",
      b.route ? `Route: ${b.route}` : "",
      `Status: ${stTxt}`,
      `Fare: ${fareTxt}`,
      b.bookedBy ? `Booked By: ${b.bookedBy}` : ""
    ].filter(Boolean).join("\n");
  }

  function buildReceiptHtml(data){
    const fareVal=Number(data.fare||0);
    const fareLabel=fareVal>0?`₹${fareVal}/seat`:"FREE";
    const isGroup=Array.isArray(data.tickets)&&data.tickets.length>0;
    const depParts=String(data.departure||data.serviceDate||"").split(" ");
    const depDate=data.serviceDate || depParts[0] || "";
    const depTime=depParts.length>1 ? depParts[depParts.length-1] : "";
    const fromTxt=data.from || (String(data.route||"").split("→")[0]||"").trim();
    const toTxt=data.to || (String(data.route||"").split("→")[1]||"").trim();

    const passHeader=`<div class="bp-leg">
      <div class="bp-end">
        <span class="bp-k">FROM</span>
        <strong class="bp-place">${esc(fromTxt||data.route||"Origin")}</strong>
      </div>
      <div class="bp-arrow mono">&rarr;</div>
      <div class="bp-end" style="text-align:right">
        <span class="bp-k">TO</span>
        <strong class="bp-place">${esc(toTxt||"Destination")}</strong>
      </div>
    </div>
    <div class="bp-svc-strip">
      <strong>${esc(data.serviceName||"SWC Shuttle")}</strong>
      ${data.purpose?`<span class="bus-tag purpose">${esc(data.purpose)}</span>`:""}
    </div>
    <div class="bp-grid">
      <div><span>DATE</span><b>${esc(depDate)}</b></div>
      <div><span>DEPART</span><b>${esc(depTime||"—")}</b></div>
      <div><span>FARE</span><b>${esc(fareLabel)}</b></div>
    </div>
    ${data.notes?`<div class="bp-note-line"><span>NOTE:</span> ${esc(data.notes)}</div>`:""}`;

    if(!isGroup){
      const stTxt=data.status==="CONFIRMED"
        ? `${data.seatNo}${data.totalSeats?" / "+data.totalSeats:""}`
        : data.status==="WAITLIST" ? `WL #${data.waitlistPosition}` : String(data.status||"");
      const badgeCls=escAttr(data.status||"CONFIRMED");
      const pName=(data.holderName||data.name||"")+(data.rollNo?` (${data.rollNo})`:"");
      const pMail=data.holderEmail||data.email||"";
      return `<div class="receipt-slip boarding-pass">
        <div class="receipt-head"><span>SWC &middot; IISER TVM &middot; BOARDING PASS</span><span class="pill ${badgeCls} bp-pill">${esc(data.status||"CONFIRMED")}</span></div>
        <div class="receipt-body">
          ${passHeader}
          <div class="bp-tear"></div>
          <div class="bp-stub-hero">
            <div>
              <span class="bp-k">BOARDING PASS ID</span>
              <div class="bp-id mono">${esc(data.bookingId||"")}</div>
            </div>
            <div style="text-align:right">
              <span class="bp-k">${data.status==="WAITLIST"?"WAITLIST":"SEAT"}</span>
              <div class="bp-seat mono">${esc(stTxt)}</div>
            </div>
          </div>
          <div class="receipt-kv"><span>PASSENGER</span><b>${esc(pName)}</b></div>
          ${data.association?`<div class="receipt-kv"><span>ASSOCIATION</span><b>${esc(data.association)}</b></div>`:""}
          ${data.campusPurpose?`<div class="receipt-kv"><span>CAMPUS VISIT</span><b>${esc(data.campusPurpose)}</b></div>`:""}
          ${(data.regNo && data.regNo!==data.rollNo)?`<div class="receipt-kv"><span>REG / ID NO</span><b>${esc(data.regNo)}</b></div>`:""}
          ${data.bookingRef?`<div class="receipt-kv"><span>GROUP PNR</span><b class="mono">${esc(data.bookingRef)}${data.groupLabel?" ("+esc(data.groupLabel)+")":""}</b></div>`:""}
          ${pMail?`<div class="receipt-kv"><span>EMAIL</span><b>${esc(pMail)}</b></div>`:""}
          ${(data.holderPhone||data.phone)?`<div class="receipt-kv"><span>PHONE</span><b>${esc(data.holderPhone||data.phone)}</b></div>`:""}
          ${data.bookedBy?`<div class="receipt-kv"><span>ISSUED BY</span><b>${esc(data.bookedBy)}</b></div>`:""}
        </div>
        <div class="receipt-foot">Report 15 min before departure with ID card. Present this Boarding Pass ID at entry.</div>
      </div>`;
    }

    const tks=data.tickets||[];
    const confC=tks.filter(t=>t.status==="CONFIRMED").length;
    const wlC=tks.filter(t=>t.status==="WAITLIST").length;
    const totalFare=fareVal>0?`₹${Math.round(fareVal*tks.length*100)/100} (${tks.length} × ₹${fareVal})`:"FREE";
    const paxHtml=tks.map((tk,i)=>{
      const stTxt=tk.status==="CONFIRMED"?`Seat ${esc(tk.seatNo)}`:tk.status==="WAITLIST"?`WL #${esc(tk.waitlistPosition)}`:esc(tk.status);
      const pName=tk.name||tk.holderName||"";
      const pMail=tk.holderEmail||"";
      return `<div class="receipt-pax-row">
        <div><b>${i+1}. ${esc(pName)}</b>${tk.rollNo?" ("+esc(tk.rollNo)+")":""}<br><span class="id mono">${esc(tk.bookingId)}${pMail?" · "+esc(pMail):""}</span></div>
        <span class="pill ${escAttr(tk.status)}">${stTxt}</span>
      </div>`;
    }).join("");
    return `<div class="receipt-slip boarding-pass">
      <div class="receipt-head"><span>SWC &middot; GROUP BOARDING MANIFEST</span><span class="mono">${esc(data.bookingRef||"")}</span></div>
      <div class="receipt-body">
        ${passHeader}
        <div class="bp-tear"></div>
        <div class="receipt-kv"><span>GROUP PNR</span><b class="mono">${esc(data.bookingRef||"")}</b></div>
        ${data.groupLabel?`<div class="receipt-kv"><span>GROUP / EVENT</span><b>${esc(data.groupLabel)}</b></div>`:""}
        ${data.contacts?`<div class="receipt-kv"><span>PRIMARY CONTACTS</span><b>${esc(data.contacts)}${data.contactEmail?" · "+esc(data.contactEmail):""}</b></div>`:""}
        ${data.bookedBy?`<div class="receipt-kv"><span>ISSUED BY</span><b>${esc(data.bookedBy)}</b></div>`:""}
        <div class="receipt-kv"><span>SEATS</span><b>${tks.length} (${confC} CONFIRMED${wlC?", "+wlC+" WL":""})</b></div>
        <div class="receipt-kv"><span>TOTAL FARE</span><b>${esc(totalFare)}</b></div>
        <div class="receipt-pax">${paxHtml}</div>
      </div>
      <div class="receipt-foot">Group Boarding Pass. Passengers with email IDs also receive individual boarding passes.</div>
    </div>`;
  }

  function openStandardReceiptModal(title, data){
    const isGroup=Array.isArray(data.tickets)&&data.tickets.length>0;
    const copyTxt=isGroup ? buildWhatsAppSlip(data) : buildSingleWhatsAppSlip(data);
    showModal(title, buildReceiptHtml(data), copyTxt, true);
  }

  /* book — email comes ONLY from Google login, never from the input */
  $("bookForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    const msg=$("formMsg"); msg.className="form-msg"; msg.textContent="";
    if(!user||!user.email||!user.idToken){
      msg.className="form-msg err"; msg.textContent="Please sign in with Google first.";
      toast("Google sign-in required.","err");
      return;
    }
    if(!termsReadVerified || ($("fTermsAgree") && !$("fTermsAgree").checked)){
      msg.className="form-msg err";
      msg.textContent="Please read to the bottom and agree to the Terms & Conditions to continue.";
      toast(msg.textContent,"err");
      openTermsModal();
      return;
    }
    const serviceId=$("fService").value;
    const svc=services.find(x=>x.serviceId===serviceId) || {};
    const email=user.email.toLowerCase(); // authoritative source — ignore anything in #fEmail
    $("fEmail").value=email; // re-sync in case DevTools tampered with it
    if((privMode==="bulk"||privMode==="multi") && !isIiserUser()){
      msg.className="form-msg err"; msg.textContent="Only "+DOMAIN+" accounts can use privileged/bulk booking."; return;
    }

    if(account.isAdmin && privMode==="bulk"){
      syncBulkRosterFromDom();
      const seatCount=Math.max(1,Math.min(50,parseInt($("bulkCount").value,10)||bulkRows.length));
      const groupLabel=$("bulkGroup").value.trim() || "Admin Group";
      const contact1=$("bulkContact1").value.trim();
      const contact2=$("bulkContact2").value.trim();
      const contactEmail=$("bulkContactEmail")?$("bulkContactEmail").value.trim().toLowerCase():"";
      const allowPlaceholders=$("bulkPlaceholders").checked;
      const passengers=bulkRows.slice(0,seatCount).map(r=>({
        name:String(r.name||"").trim(),
        rollNo:String(r.rollNo||"").trim(),
        email:String(r.email||"").trim().toLowerCase()
      }));
      $("bookBtn").disabled=true; $("bookBtn").textContent="BOOKING…";
      try{
        const j=await apiPost({
          action:"admin_bulk_book", serviceId, serviceDate:svc.serviceDate,
          seatCount, groupLabel, contact1, contact2, contactEmail, allowPlaceholders, passengers,
          termsAccepted:true, email, idToken:user.idToken
        });
        if(!j.ok) throw new Error(j.error);
        msg.className="form-msg ok"; msg.textContent=j.message;
        openStandardReceiptModal("Bulk Seats Booked ✅", {
          bookingRef:j.bookingRef, groupLabel:j.groupLabel, serviceName:j.serviceName||svc.serviceName,
          serviceDate:j.serviceDate||svc.serviceDate, departure:j.departure||svc.departure,
          route:j.route||svc.route, purpose:j.purpose||svc.purpose, fare:j.fare??svc.fare, notes:j.notes||svc.notes,
          contacts:j.contacts, contactEmail:j.contactEmail, bookedBy:email, tickets:j.tickets
        });
        bulkRows=Array.from({length:5},()=>({name:"",rollNo:"",email:""}));
        if($("bulkCount")) $("bulkCount").value="5";
        if($("bulkPaste")) $("bulkPaste").value="";
        if($("bulkParseInfo")) $("bulkParseInfo").textContent="";
        if($("fTermsAgree")) $("fTermsAgree").checked=false;
        termsReadVerified=false;
        loadServices(); loadMy();
        loadAdminData();
      }catch(err){
        msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
        if(/sign-in|token|expired|login/i.test(err.message||"")){ clearUserSession(); paintUser(); }
      }finally{
        $("bookBtn").disabled=false;
        paintPrivilegedUI();
      }
      return;
    }

    if(account.isPrivileged && privMode==="multi"){
      syncAttendeesFromDom();
      const cleaned=attendees.map(a=>({
        name:String(a.name||"").trim(),
        phone:String(a.phone||"").trim(),
        email:String(a.email||"").trim().toLowerCase(),
        notes:String(a.notes||"").trim()
      }));
      $("bookBtn").disabled=true; $("bookBtn").textContent="BOOKING…";
      try{
        const j=await apiPost({action:"book_privileged",serviceId,serviceDate:svc.serviceDate,attendees:cleaned,termsAccepted:true,email,idToken:user.idToken});
        if(!j.ok) throw new Error(j.error);
        msg.className="form-msg ok"; msg.textContent=`Booked ${j.totalTickets} ticket(s) · Ref ${j.bookingRef}`;
        openStandardReceiptModal("Group Booking Receipt ✅", {
          bookingRef:j.bookingRef, serviceName:j.serviceName||svc.serviceName,
          serviceDate:j.serviceDate||svc.serviceDate, departure:j.departure||svc.departure,
          route:j.route||svc.route, purpose:j.purpose||svc.purpose, fare:j.fare??svc.fare, notes:j.notes||svc.notes,
          bookedBy:email, tickets:j.tickets
        });
        attendees=[{name:"",phone:"",email:"",notes:""}];
        if($("fTermsAgree")) $("fTermsAgree").checked=false;
        termsReadVerified=false;
        loadServices(); loadMy();
        if(account.isAdmin) loadAdminData();
      }catch(err){
        msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
        if(/sign-in|token|expired|login/i.test(err.message||"")){ clearUserSession(); paintUser(); }
      }finally{
        $("bookBtn").disabled=false;
        paintPrivilegedUI();
      }
      return;
    }

    const name=$("fName").value.trim(), phone=$("fPhone").value.trim();
    const isExt=!isIiserUser();
    if(isExt && (svc.kind!=="special" || svc.allowExternal===false)){
      msg.className="form-msg err";
      msg.textContent="External accounts can only book open Special / Event buses.";
      toast(msg.textContent,"err");
      return;
    }
    if(isExt && Number(svc.externalLimit||0)>0 && Number(svc.externalRemaining)<=0){
      msg.className="form-msg err";
      msg.textContent=`External participant limit (${svc.externalLimit}) reached for this bus. Remaining seats are reserved for IISER accounts.`;
      toast(msg.textContent,"err");
      return;
    }
    const association=isExt&&$("fAssociation")?$("fAssociation").value.trim():"";
    const campusPurpose=isExt&&$("fCampusPurpose")?$("fCampusPurpose").value.trim():"";
    const regNo=isExt&&$("fRegNo")?$("fRegNo").value.trim():"";
    $("bookBtn").disabled=true; $("bookBtn").textContent="BOOKING…";
    try{
      const j=await apiPost({
        action:"book",serviceId,serviceDate:svc.serviceDate,name,email,phone,
        association,campusPurpose,regNo,termsAccepted:true,idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      msg.className="form-msg ok";
      msg.textContent=j.status==="CONFIRMED" ? ("Booked! Mail sent to "+email) : `All ${svc.totalSeats||""} filled — waitlist #${j.waitlistPosition}`;
      openStandardReceiptModal(j.status==="CONFIRMED" ? "Seat Booked ✅" : `Waitlist #${j.waitlistPosition}`, {
        bookingId:j.bookingId, status:j.status, seatNo:j.seatNo, waitlistPosition:j.waitlistPosition,
        totalSeats:svc.totalSeats, serviceName:j.serviceName||svc.serviceName, serviceDate:j.serviceDate||svc.serviceDate,
        departure:j.departure||svc.departure, route:j.route||svc.route, purpose:j.purpose||svc.purpose,
        fare:j.fare??svc.fare, notes:j.notes||svc.notes, name, email, phone,
        association:j.association||association, campusPurpose:j.campusPurpose||campusPurpose, regNo:j.regNo||regNo,
        rollNo:j.regNo||regNo, bookedBy:"Self"
      });
      if(isExt){
        if($("fAssociation")) $("fAssociation").value="";
        if($("fCampusPurpose")) $("fCampusPurpose").value="";
        if($("fRegNo")) $("fRegNo").value="";
      }
      if($("fTermsAgree")) $("fTermsAgree").checked=false;
        termsReadVerified=false;
      loadServices(); loadMy();
      if(account.isAdmin && admActiveTab==="live") loadLiveBookings();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
      if(/sign-in|token|expired|login/i.test(err.message||"")){ clearUserSession(); paintUser(); }
    }
    finally{ $("bookBtn").disabled=false; paintPrivilegedUI(); }
  });

  function renderBookingGroups(containerEl, list, { allowAdminGroupTools }){
    if(!list.length){
      containerEl.innerHTML=`<p class="hint">No bookings found.</p>`;
      return;
    }
    const groupsMap=new Map();
    const items=[];
    for(const b of list){
      const ref=b.bookingRef||"";
      if(ref){
        if(!groupsMap.has(ref)){
          const g={
            kind:"group", bookingRef:ref,
            groupLabel:b.groupLabel||"",
            serviceName:b.serviceName||b.day||"",
            serviceDate:b.serviceDate||"",
            departure:b.departure||b.serviceDate||"",
            route:b.route||"",
            purpose:b.purpose||"",
            fare:b.fare||0,
            notes:b.notes||"",
            bookedBy:b.bookedBy||"",
            contactEmail:b.contactEmail||"",
            contacts:b.holderPhone||b.phone||"",
            tickets:[]
          };
          groupsMap.set(ref,g);
          items.push(g);
        }
        groupsMap.get(ref).tickets.push(b);
      }else{
        items.push({kind:"single",b});
      }
    }

    containerEl.innerHTML=items.map((it,idx)=>{
      if(it.kind==="single"){
        const b=it.b;
        const nm=b.serviceName||b.day||"";
        const dep=b.departure||b.serviceDate||"";
        const bName=b.holderName||b.name||"";
        return `<div class="ticket-row">
          <div><strong>${esc(nm)} · ${esc(dep)}</strong><br><span class="id">${esc(b.bookingId)} · ${esc(bName)}${b.seatNo?" · seat "+esc(b.seatNo):""}${b.waitlistPosition?" · WL #"+esc(b.waitlistPosition):""}</span></div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
            <button type="button" class="mini-btn tk-slip" data-idx="${idx}" style="padding:5px 9px;font-size:11px;border-color:var(--line)">🧾 Slip</button>
            ${(b.status==="CONFIRMED"||b.status==="WAITLIST")?`<button type="button" class="cancel tk-cancel" data-bid="${escAttr(b.bookingId)}">Cancel</button>`:""}
          </div>
        </div>`;
      }
      const g=it;
      const confC=g.tickets.filter(t=>t.status==="CONFIRMED").length;
      const wlC=g.tickets.filter(t=>t.status==="WAITLIST").length;
      const activeC=confC+wlC;
      const title=g.groupLabel?`${esc(g.groupLabel)} · ${esc(g.serviceName)}`:esc(g.serviceName||g.serviceDate);
      const summary=`${g.tickets.length} seat${g.tickets.length>1?"s":""} (${confC} CONFIRMED${wlC?", "+wlC+" WL":""})`;
      const tkRows=g.tickets.map((t,ti)=>{
        const pName=t.holderName||t.name||"";
        const pRoll=t.rollNo?` (${esc(t.rollNo)})`:"";
        const pEmail=t.holderEmail?` · ${esc(t.holderEmail)}`:"";
        const stInfo=t.seatNo?`seat ${esc(t.seatNo)}`:(t.waitlistPosition?`WL #${esc(t.waitlistPosition)}`:"");
        return `<div class="group-ticket-item">
          <span>${ti+1}. <b>${esc(pName)}</b>${pRoll}${pEmail} <span class="id">· ${esc(t.bookingId)}${stInfo?" · "+stInfo:""}</span></span>
          <span style="display:flex;gap:6px;align-items:center">
            <span class="pill ${escAttr(t.status)}">${esc(t.status)}</span>
            <button type="button" class="mini-btn grp-tk-slip" data-gidx="${idx}" data-tidx="${ti}" style="padding:3px 7px;font-size:10.5px;border-color:var(--line)">🧾</button>
            ${(t.status==="CONFIRMED"||t.status==="WAITLIST")?`<button type="button" class="cancel tk-cancel" data-bid="${escAttr(t.bookingId)}" style="padding:3px 7px;font-size:10.5px">Cancel</button>`:""}
          </span>
        </div>`;
      }).join("");
      return `<div class="group-card" data-ref="${escAttr(g.bookingRef)}">
        <div class="group-head">
          <div>
            <strong>${title} · ${esc(g.departure||g.serviceDate)}</strong><br>
            <span class="id">Ref ${esc(g.bookingRef)} · ${summary}${g.contacts?" · Contact: "+esc(g.contacts):""}${g.contactEmail?" ("+esc(g.contactEmail)+")":""}${g.bookedBy?" · By: "+esc(g.bookedBy):""}</span>
          </div>
          <span class="pill ${activeC?"CONFIRMED":"CANCELLED"}">${activeC?summary:"CANCELLED"}</span>
        </div>
        <div class="group-actions">
          <button type="button" class="mini-btn grp-slip" data-idx="${idx}">🧾 Receipt</button>
          ${(allowAdminGroupTools && activeC)?`<button type="button" class="mini-btn grp-edit" data-idx="${idx}">Edit Roster</button>`:""}
          <button type="button" class="mini-btn grp-copy" data-idx="${idx}">Copy WhatsApp</button>
          <button type="button" class="mini-btn grp-toggle" data-idx="${idx}">Passengers (${g.tickets.length})</button>
          ${activeC?`<button type="button" class="cancel grp-cancel" data-ref="${escAttr(g.bookingRef)}">Cancel Group</button>`:""}
        </div>
        <div class="group-tickets hidden" id="grpTk_${escAttr(containerEl.id)}_${idx}">${tkRows}</div>
      </div>`;
    }).join("");

    containerEl.querySelectorAll(".tk-slip").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const it=items[Number(btn.dataset.idx)];
        if(it && it.kind==="single") openStandardReceiptModal("Boarding Receipt", it.b);
      });
    });
    containerEl.querySelectorAll(".grp-slip").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const g=items[Number(btn.dataset.idx)];
        if(g && g.kind==="group") openStandardReceiptModal("Group Boarding Receipt", g);
      });
    });
    containerEl.querySelectorAll(".grp-tk-slip").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const g=items[Number(btn.dataset.gidx)];
        const tk=g && g.tickets && g.tickets[Number(btn.dataset.tidx)];
        if(tk) openStandardReceiptModal("Passenger Boarding Receipt", tk);
      });
    });
    containerEl.querySelectorAll(".tk-cancel").forEach(btn=>btn.addEventListener("click",()=>cancelSingleBooking(btn.dataset.bid)));
    containerEl.querySelectorAll(".grp-toggle").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const el=$("grpTk_"+containerEl.id+"_"+btn.dataset.idx);
        if(el) el.classList.toggle("hidden");
      });
    });
    containerEl.querySelectorAll(".grp-copy").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const g=items[Number(btn.dataset.idx)];
        if(g && g.kind==="group") copyText(buildWhatsAppSlip(g));
      });
    });
    containerEl.querySelectorAll(".grp-edit").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const g=items[Number(btn.dataset.idx)];
        if(g && g.kind==="group") openRosterEditorModal(g);
      });
    });
    containerEl.querySelectorAll(".grp-cancel").forEach(btn=>{
      btn.addEventListener("click",async()=>{
        const ref=btn.dataset.ref;
        if(!confirm("Cancel ALL active seats in "+ref+"? Seats will be released to the waitlist.")) return;
        try{
          const j=await apiPost({action:"cancel_group",bookingRef:ref,email:user.email.toLowerCase(),idToken:user.idToken});
          if(!j.ok) throw new Error(j.error);
          toast(j.message,"ok");
          showModal("Group cancelled",esc(j.message)+"<br><br>Confirmation mail sent by <b>SWC.IISER.TVM</b>.");
          loadServices(); loadMy();
          if(account.isAdmin) loadAdminData();
        }catch(err){ toast(err.message,"err"); }
      });
    });
  }

  function openRosterEditorModal(g){
    if(!$("rosterModal")) return;
    $("rosterModalTitle").textContent="Edit Roster · "+g.bookingRef;
    $("rosterRefInput").value=g.bookingRef;
    $("rosterGroupInput").value=g.groupLabel||"Admin Group";
    const cParts=String(g.contacts||"").split("/").map(s=>s.trim());
    $("rosterContact1Input").value=cParts[0]||"";
    $("rosterContact2Input").value=cParts[1]||"";
    if($("rosterContactEmailInput")) $("rosterContactEmailInput").value=g.contactEmail||"";
    $("rosterPasteInput").value="";
    $("rosterMsg").className="form-msg"; $("rosterMsg").textContent="";
    const activeTickets=g.tickets.filter(t=>t.status==="CONFIRMED"||t.status==="WAITLIST");
    $("rosterRowsBox").innerHTML=activeTickets.map((t,i)=>{
      const pName=t.holderName||t.name||"";
      const pRoll=t.rollNo||"";
      const pEmail=t.holderEmail||"";
      return `<div class="bulk-row roster-edit-row" data-bid="${escAttr(t.bookingId)}">
        <span class="bulk-num">#${i+1}</span>
        <input class="re-name" required maxlength="60" placeholder="Passenger name" value="${escAttr(pName)}" />
        <input class="re-roll" maxlength="32" placeholder="Roll No" value="${escAttr(pRoll)}" />
        <input class="re-email" type="email" maxlength="120" placeholder="Email (opt)" value="${escAttr(pEmail)}" />
      </div>`;
    }).join("");
    $("rosterModal").classList.remove("hidden");
  }
  if($("rosterCancelBtn")) $("rosterCancelBtn").onclick=()=>$("rosterModal").classList.add("hidden");
  if($("rosterModal")) $("rosterModal").addEventListener("click",(e)=>{ if(e.target.id==="rosterModal") $("rosterModal").classList.add("hidden"); });
  if($("rosterParseBtn")) $("rosterParseBtn").onclick=()=>{
    const parsed=parseBulkRosterText($("rosterPasteInput").value);
    if(!parsed.length){ toast("Nothing to parse.","err"); return; }
    const rows=$("rosterRowsBox").querySelectorAll(".roster-edit-row");
    rows.forEach((row,idx)=>{
      if(parsed[idx]){
        row.querySelector(".re-name").value=parsed[idx].name;
        row.querySelector(".re-roll").value=parsed[idx].rollNo;
        if(parsed[idx].email && row.querySelector(".re-email")) row.querySelector(".re-email").value=parsed[idx].email;
      }
    });
    toast(`Filled ${Math.min(parsed.length,rows.length)} row(s).`,"ok");
  };
  if($("rosterEditForm")) $("rosterEditForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("rosterMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("rosterSaveBtn"); btn.disabled=true;
    try{
      const updates=Array.from($("rosterRowsBox").querySelectorAll(".roster-edit-row")).map(r=>({
        bookingId:r.dataset.bid,
        name:r.querySelector(".re-name").value.trim(),
        rollNo:r.querySelector(".re-roll").value.trim(),
        email:(r.querySelector(".re-email")?r.querySelector(".re-email").value.trim().toLowerCase():"")
      }));
      const j=await apiPost({
        action:"admin_update_roster",
        bookingRef:$("rosterRefInput").value,
        groupLabel:$("rosterGroupInput").value.trim(),
        contact1:$("rosterContact1Input").value.trim(),
        contact2:$("rosterContact2Input").value.trim(),
        contactEmail:$("rosterContactEmailInput")?$("rosterContactEmailInput").value.trim().toLowerCase():"",
        updates,
        email:user.email.toLowerCase(),
        idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      $("rosterModal").classList.add("hidden");
      loadMy(); loadAdminData();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{
      btn.disabled=false;
    }
  });

  function renderMyBookings(list){
    const box=$("myList");
    if(!list.length){ box.innerHTML=`<p class="hint">No bookings for <b>${esc(user?user.email.toLowerCase():"")}</b>.</p>`; return; }
    renderBookingGroups(box,list,{allowAdminGroupTools:!!(user&&account.isAdmin)});
  }

  /* my bookings — no manual email entry; loads only the signed-in user's bookings */
  async function loadMy(){
    const box=$("myList");
    if(!user||!user.email||!user.idToken){ box.innerHTML=`<p class="hint">Not signed in.</p>`; return; }
    const email=user.email.toLowerCase();
    box.innerHTML=`<p class="hint">Loading…</p>`;
    let list=[];
    try{
      const j=await apiPost({action:"mybookings",email,idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      list=j.bookings;
      lastMyBookings=list;
    }catch(e){ box.innerHTML=`<p class="hint">⚠️ ${esc(e.message)}</p>`; return; }
    renderMyBookings(list);
  }
  async function cancelSingleBooking(id){
    if(!user||!user.email||!user.idToken){ toast("Please sign in first.","err"); return; }
    const email=user.email.toLowerCase();
    if(!confirm("Cancel "+id+"? Seat goes to the waitlist.")) return;
    try{
      const j=await apiPost({action:"cancel",bookingId:id,email,idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok"); showModal("Cancelled",esc(j.message)+"<br><br>Mail sent by <b>SWC.IISER.TVM</b>.");
    }catch(e){ toast(e.message,"err"); }
    loadServices(); loadMy();
    if(account.isAdmin) loadAdminData();
  }

  function renderFilteredAdminBookings(){
    const bkBox=$("admBookingsList");
    if(!bkBox) return;
    const q=($("admFilterInput")?$("admFilterInput").value:"").trim().toLowerCase();
    const activeOnly=!!($("admActiveOnly")&&$("admActiveOnly").checked);
    const filtered=lastAdminBookings.filter(b=>{
      if(activeOnly && b.status!=="CONFIRMED" && b.status!=="WAITLIST") return false;
      if(!q) return true;
      const hay=[b.bookingId,b.bookingRef,b.groupLabel,b.holderName,b.rollNo,b.bookedBy,b.contactEmail,b.holderEmail,b.serviceName,b.serviceDate].join(" ").toLowerCase();
      return hay.includes(q);
    });
    renderBookingGroups(bkBox,filtered,{allowAdminGroupTools:true});
  }
  if($("admFilterInput")) $("admFilterInput").addEventListener("input",renderFilteredAdminBookings);
  if($("admActiveOnly")) $("admActiveOnly").addEventListener("change",renderFilteredAdminBookings);

  /* admin tabs + live bookings feed + bus management + privileged accounts */
  function syncLiveFeedTimer(){
    if(liveFeedTimer){ clearInterval(liveFeedTimer); liveFeedTimer=null; }
    const on = !!(account.isAdmin && admActiveTab==="live" && $("admLiveAuto") && $("admLiveAuto").checked);
    if(on){
      liveFeedTimer=setInterval(()=>{ if(account.isAdmin && admActiveTab==="live") loadLiveBookings(true); }, 15000);
    }
  }
  function setAdminTab(tab){
    admActiveTab=tab;
    const map={ live:"admTabLive", buses:"admTabBuses", bookings:"admTabBookings", accounts:"admTabAccounts" };
    const btnMap={ live:"admTabLiveBtn", buses:"admTabBusesBtn", bookings:"admTabBookingsBtn", accounts:"admTabAccountsBtn" };
    Object.keys(map).forEach(k=>{
      if($(map[k])) $(map[k]).classList.toggle("hidden",k!==tab);
      if($(btnMap[k])) $(btnMap[k]).classList.toggle("solid",k===tab);
    });
    if(tab==="live") loadLiveBookings();
    syncLiveFeedTimer();
  }
  if($("admTabLiveBtn")) $("admTabLiveBtn").onclick=()=>setAdminTab("live");
  if($("admTabBusesBtn")) $("admTabBusesBtn").onclick=()=>setAdminTab("buses");
  if($("admTabBookingsBtn")) $("admTabBookingsBtn").onclick=()=>setAdminTab("bookings");
  if($("admTabAccountsBtn")) $("admTabAccountsBtn").onclick=()=>setAdminTab("accounts");

  function setBusSubTab(sub){
    const map={ weekend:"busSubWeekend", special:"busSubSpecial", defaults:"busSubDefaults" };
    const btnMap={ weekend:"busSubWeekendBtn", special:"busSubSpecialBtn", defaults:"busSubDefaultsBtn" };
    Object.keys(map).forEach(k=>{
      if($(map[k])) $(map[k]).classList.toggle("hidden",k!==sub);
      if($(btnMap[k])) $(btnMap[k]).classList.toggle("solid",k===sub);
    });
  }
  if($("busSubWeekendBtn")) $("busSubWeekendBtn").onclick=()=>setBusSubTab("weekend");
  if($("busSubSpecialBtn")) $("busSubSpecialBtn").onclick=()=>setBusSubTab("special");
  if($("busSubDefaultsBtn")) $("busSubDefaultsBtn").onclick=()=>setBusSubTab("defaults");

  function populateLiveServiceSelect(){
    const sel=$("admLiveService");
    if(!sel) return;
    const prev=sel.value;
    const allBuses=[...(lastAdminBuses.general||[]), ...(lastAdminBuses.specials||[])];
    sel.innerHTML=`<option value="">All Upcoming &amp; Recent Buses</option>` + allBuses.map(b=>{
      const label=`${b.serviceName||"Weekend"} · ${b.serviceDate} ${b.departTime||""} (${b.confirmedCount}/${b.totalSeats})`;
      return `<option value="${escAttr(b.serviceId)}">${esc(label)}</option>`;
    }).join("");
    if(prev && Array.from(sel.options).some(o=>o.value===prev)) sel.value=prev;
  }

  function renderLiveBookings(){
    const box=$("admLiveList");
    if(!box) return;
    const sidFilter=$("admLiveService")?$("admLiveService").value:"";
    const q=($("admLiveFilter")?$("admLiveFilter").value:"").trim().toLowerCase();
    const activeOnly=!!($("admLiveActiveOnly")&&$("admLiveActiveOnly").checked);
    const filtered=lastLiveBookings.filter(b=>{
      if(sidFilter && b.serviceId!==sidFilter) return false;
      if(activeOnly && b.status!=="CONFIRMED" && b.status!=="WAITLIST") return false;
      if(!q) return true;
      const hay=[b.bookingId,b.bookingRef,b.name,b.email,b.phone,b.association,b.campusPurpose,b.regNo,b.rollNo,b.groupLabel,b.serviceName,b.serviceDate].join(" ").toLowerCase();
      return hay.includes(q);
    });
    if(!filtered.length){
      box.innerHTML=`<p class="hint">No matching bookings yet.</p>`;
      return;
    }
    box.innerHTML=filtered.map((b,idx)=>{
      const seatTxt=b.status==="CONFIRMED"?`Seat ${esc(b.seatNo)}`:b.status==="WAITLIST"?`WL #${esc(b.waitlistPosition)}`:esc(b.status);
      const extParts=[b.association, b.campusPurpose, (b.regNo&&b.regNo!==b.rollNo)?("Reg: "+b.regNo):"", b.rollNo].filter(Boolean).join(" · ");
      const typeTag=b.bookingType==="EXTERNAL" ? ` <span class="bus-tag purpose">EXTERNAL</span>` : (b.bookingType!=="SELF"?` <span class="bus-tag">${esc(b.bookingType)}</span>`:"");
      return `<div class="ticket-row">
        <div>
          <strong>${esc(b.name)}</strong>${typeTag} <span class="id mono">· ${esc(b.bookingId)} (${seatTxt})</span><br>
          <span class="id">${esc(b.serviceName||"")} · ${esc(b.departure||b.serviceDate||"")} · ${esc(b.email)} · ${esc(b.phone)}</span>
          ${extParts?`<br><span class="id" style="color:var(--ink)">${esc(extParts)}</span>`:""}
          ${b.createdAt?`<br><span class="id">Booked: ${esc(b.createdAt)}${b.bookingRef?" · PNR "+esc(b.bookingRef):""}</span>`:""}
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
          <button type="button" class="mini-btn live-slip" data-idx="${idx}">Slip</button>
        </div>
      </div>`;
    }).join("");
    box.querySelectorAll(".live-slip").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const b=filtered[Number(btn.dataset.idx)];
        if(b) openStandardReceiptModal("Boarding Receipt", b);
      });
    });
  }

  async function loadLiveBookings(silent){
    if(!user||!user.idToken||!account.isAdmin) return;
    const box=$("admLiveList");
    if(!silent && box && !lastLiveBookings.length) box.innerHTML=`<p class="hint">Loading live bookings…</p>`;
    try{
      const sid=$("admLiveService")?$("admLiveService").value:"";
      const j=await apiPost({action:"admin_recent_bookings",serviceId:sid,email:user.email.toLowerCase(),idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      lastLiveBookings=j.bookings||[];
      if($("admLiveMeta")) $("admLiveMeta").textContent="Updated "+new Date().toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
      renderLiveBookings();
    }catch(e){
      if(!silent && box) box.innerHTML=`<p class="hint" style="color:var(--red)">⚠️ ${esc(e.message)}</p>`;
    }
  }
  if($("admLiveService")) $("admLiveService").addEventListener("change",()=>loadLiveBookings());
  if($("admLiveFilter")) $("admLiveFilter").addEventListener("input",renderLiveBookings);
  if($("admLiveActiveOnly")) $("admLiveActiveOnly").addEventListener("change",renderLiveBookings);
  if($("admLiveAuto")) $("admLiveAuto").addEventListener("change",syncLiveFeedTimer);
  if($("admLiveRefreshBtn")) $("admLiveRefreshBtn").onclick=()=>loadLiveBookings();

  function openGeneralBusEditor(b){
    if(!$("adminGenBusForm")) return;
    setBusSubTab("weekend");
    $("genBusTitleDate").textContent=`${b.day}, ${b.serviceDate}`;
    $("genBusDate").value=b.baseServiceDate||b.serviceDate;
    $("genBusTime").value=b.departTime||"21:00";
    $("genBusSeats").value=String(b.totalSeats||32);
    $("genBusFrom").value=b.from||"Thampanoor Bus Stand";
    $("genBusTo").value=b.to||"IISER Thiruvananthapuram";
    $("genBusOpens").value=b.opensAtInput||"";
    $("genBusCloses").value=b.closesAtInput||"";
    $("genBusFare").value=String(b.fare??100);
    if($("genBusNo")) $("genBusNo").value=b.busNo||"V4";
    $("genBusNotes").value=b.notes||"";
    $("genBusDisabled").checked=!!b.disabled;
    $("genBusReason").value=b.disableReason||"";
    $("genBusMsg").className="form-msg"; $("genBusMsg").textContent="";
    $("adminGenBusForm").classList.remove("hidden");
    $("adminGenBusForm").scrollIntoView({behavior:"smooth",block:"nearest"});
  }
  if($("genBusCancelBtn")) $("genBusCancelBtn").onclick=()=>$("adminGenBusForm").classList.add("hidden");

  function resetSpecialBusForm(){
    if(!$("adminSpecialBusForm")) return;
    $("spEditId").value="";
    $("spFormHeading").textContent="ADD SPECIAL / EVENT BUS";
    $("spSaveBtn").textContent="CREATE SPECIAL BUS";
    $("spName").value="";
    $("spPurpose").value="";
    $("spDate").value="";
    $("spTime").value="09:00";
    $("spFrom").value="IISER Thiruvananthapuram";
    $("spTo").value="";
    $("spSeats").value="32";
    $("spFare").value="0";
    $("spOpens").value="";
    $("spCloses").value="";
    if($("spBusNo")) $("spBusNo").value="";
    $("spNotes").value="";
    $("spCustomId").value="";
    $("spCustomId").disabled=false;
    if($("spAllowExternal")) $("spAllowExternal").checked=true;
    if($("spExternalLimit")){ $("spExternalLimit").value="0"; $("spExternalLimit").disabled=false; }
    if($("spExternalLimitWrap")) $("spExternalLimitWrap").classList.remove("hidden");
    $("spDisabled").checked=false;
    $("spReason").value="";
    if($("spRoundTripToggleWrap")) $("spRoundTripToggleWrap").classList.remove("hidden");
    if($("spRoundTrip")) $("spRoundTrip").checked=false;
    if($("spReturnBox")) $("spReturnBox").classList.add("hidden");
    if($("spRetName")) $("spRetName").value="";
    if($("spRetDate")) $("spRetDate").value="";
    if($("spRetTime")) $("spRetTime").value="18:00";
    if($("spRetSeats")) $("spRetSeats").value="32";
    if($("spRetFrom")) $("spRetFrom").value="";
    if($("spRetTo")) $("spRetTo").value="";
    if($("spRetFare")) $("spRetFare").value="0";
    if($("spRetNotes")) $("spRetNotes").value="";
    if($("spRetOpens")) $("spRetOpens").value="";
    if($("spRetCloses")) $("spRetCloses").value="";
    if($("spRetBusNo")) $("spRetBusNo").value="";
    if($("spRetExternalLimit")) $("spRetExternalLimit").value="0";
    $("spBusMsg").className="form-msg"; $("spBusMsg").textContent="";
  }

  function syncSpExternalLimitUI(){
    const allow = $("spAllowExternal") ? $("spAllowExternal").checked : true;
    if($("spExternalLimitWrap")) $("spExternalLimitWrap").classList.toggle("hidden", !allow);
    if($("spExternalLimit")) $("spExternalLimit").disabled = !allow;
  }
  if($("spAllowExternal")) $("spAllowExternal").addEventListener("change", syncSpExternalLimitUI);

  function openSpecialBusEditor(sp){
    setBusSubTab("special");
    resetSpecialBusForm();
    $("spEditId").value=sp.serviceId;
    $("spFormHeading").textContent=`EDIT SPECIAL BUS · ${sp.serviceId}`;
    $("spSaveBtn").textContent="UPDATE SPECIAL BUS";
    $("spName").value=sp.serviceName||"";
    $("spPurpose").value=sp.purpose||"";
    $("spDate").value=sp.serviceDate||"";
    $("spTime").value=sp.departTime||"21:00";
    $("spFrom").value=sp.from||"";
    $("spTo").value=sp.to||"";
    $("spSeats").value=String(sp.totalSeats||32);
    $("spFare").value=String(sp.fare||0);
    $("spOpens").value=sp.opensAtInput||"";
    $("spCloses").value=sp.closesAtInput||"";
    if($("spBusNo")) $("spBusNo").value=sp.busNo||"";
    $("spNotes").value=sp.notes||"";
    $("spCustomId").value=sp.serviceId||"";
    $("spCustomId").disabled=true;
    if($("spAllowExternal")) $("spAllowExternal").checked=(sp.allowExternal!==false);
    if($("spExternalLimit")) $("spExternalLimit").value=String(sp.externalLimit||0);
    syncSpExternalLimitUI();
    $("spDisabled").checked=!!sp.disabled;
    $("spReason").value=sp.disableReason||"";
    if($("spRoundTripToggleWrap")) $("spRoundTripToggleWrap").classList.add("hidden");
    $("adminSpecialBusForm").scrollIntoView({behavior:"smooth",block:"nearest"});
  }

  function syncReturnBusDefaults(){
    const on=$("spRoundTrip")&&$("spRoundTrip").checked&&!$("spEditId").value;
    if($("spReturnBox")) $("spReturnBox").classList.toggle("hidden",!on);
    if(!on) return;
    if(!$("spRetName").value && $("spName").value) $("spRetName").value=$("spName").value.trim()+" (Return)";
    if(!$("spRetDate").value && $("spDate").value) $("spRetDate").value=$("spDate").value;
    if(!$("spRetFrom").value && $("spTo").value) $("spRetFrom").value=$("spTo").value;
    if(!$("spRetTo").value && $("spFrom").value) $("spRetTo").value=$("spFrom").value;
    if($("spRetSeats").value==="32" && $("spSeats").value) $("spRetSeats").value=$("spSeats").value;
    if($("spRetFare").value==="0" && $("spFare").value) $("spRetFare").value=$("spFare").value;
    if(!$("spRetOpens").value && $("spOpens").value) $("spRetOpens").value=$("spOpens").value;
    if($("spRetBusNo") && !$("spRetBusNo").value && $("spBusNo") && $("spBusNo").value) $("spRetBusNo").value=$("spBusNo").value;
    if($("spRetExternalLimit") && $("spRetExternalLimit").value==="0" && $("spExternalLimit") && $("spExternalLimit").value!=="0"){
      $("spRetExternalLimit").value=$("spExternalLimit").value;
    }
  }
  if($("spRoundTrip")) $("spRoundTrip").addEventListener("change",syncReturnBusDefaults);
  if($("spResetBtn")) $("spResetBtn").onclick=resetSpecialBusForm;
  if($("spNewBtn")) $("spNewBtn").onclick=()=>{
    setBusSubTab("special");
    resetSpecialBusForm();
    $("adminSpecialBusForm").scrollIntoView({behavior:"smooth",block:"nearest"});
    $("spName").focus();
  };

  async function toggleBusStatus(serviceId, makeDisabled){
    let reason="";
    if(makeDisabled){
      reason=prompt("Optional disable reason shown on website (leave blank if none):","")||"";
    }
    try{
      const j=await apiPost({
        action:"admin_toggle_bus", serviceId, disabled:makeDisabled, disableReason:reason,
        email:user.email.toLowerCase(), idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      loadServices(); loadAdminData();
    }catch(err){ toast(err.message,"err"); }
  }

  let lastManifestData = null;

  function formatManifestWhatsApp(m){
    const s=m.service||{};
    const conf=m.confirmed||[];
    const wl=m.waitlist||[];
    const lines=[
      `*SWC MANIFEST · ${s.serviceName||""}*`,
      `Date: ${s.day||""}, ${s.serviceDate||""} · ${String(s.departure||"").split(" ").pop()}`,
      `Route: ${s.route||""}`,
      `Confirmed: ${conf.length}/${s.totalSeats||""}` + (wl.length?` · Waitlist: ${wl.length}`:""),
      "",
      ...conf.map(p=>{
        const sub=[p.rollNo, (p.regNo&&p.regNo!==p.rollNo)?("Reg:"+p.regNo):"", p.association, p.campusPurpose].filter(Boolean).join(" · ");
        return `${p.seatNo}. ${p.name}${sub?" ("+sub+")":""} · ${p.phone} [${p.bookingId}]`;
      }),
      ...(wl.length ? ["", "WAITLIST:", ...wl.map(p=>`WL#${p.waitlistPos}. ${p.name}${p.rollNo?" ("+p.rollNo+")":""} · ${p.phone} [${p.bookingId}]`)] : [])
    ];
    return lines.join("\n");
  }

  function downloadManifestCsv(m){
    const s=m.service||{};
    const all=[...(m.confirmed||[]),...(m.waitlist||[])];
    const csvEsc=v=>{
      let sVal=String(v??"");
      if(/^[=+\-@\t\r]/.test(sVal)) sVal="'"+sVal;
      return '"'+sVal.replace(/"/g,'""')+'"';
    };
    const rows=[
      ["Seat / WL","Status","Booking ID","Group PNR","Name","Roll / Reg No","Association","Campus Visit Purpose","Phone","Email","Booked By","Booked At"],
      ...all.map(p=>[
        p.status==="CONFIRMED"?p.seatNo:("WL#"+p.waitlistPos),
        p.status, p.bookingId, p.bookingRef||"", p.name, p.rollNo||p.regNo||"", p.association||"", p.campusPurpose||"", p.phone||"", p.email||"", p.bookedBy||"", p.bookedAt||""
      ])
    ];
    const csv=rows.map(r=>r.map(csvEsc).join(",")).join("\r\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});
    const a=document.createElement("a");
    a.href=URL.createObjectURL(blob);
    a.download=`manifest-${s.serviceId||"trip"}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),1500);
  }

  function syncManifestTimer(){
    if(manifestRefreshTimer){ clearInterval(manifestRefreshTimer); manifestRefreshTimer=null; }
    const isOpen = $("manifestModal") && !$("manifestModal").classList.contains("hidden");
    const on = !!(isOpen && activeManifestSid && $("manAutoRefresh") && $("manAutoRefresh").checked);
    if(on){
      manifestRefreshTimer=setInterval(()=>{
        if($("manifestModal") && !$("manifestModal").classList.contains("hidden") && activeManifestSid){
          openManifestModal(activeManifestSid, true);
        } else {
          clearInterval(manifestRefreshTimer); manifestRefreshTimer=null;
        }
      }, 15000);
    }
  }
  function closeManifestModal(){
    activeManifestSid="";
    if(manifestRefreshTimer){ clearInterval(manifestRefreshTimer); manifestRefreshTimer=null; }
    if($("manifestModal")) $("manifestModal").classList.add("hidden");
  }

  async function openManifestModal(serviceId, silent){
    if(!user||!user.idToken||(!account.isAdmin&&!account.isOversight)||!$("manifestModal")) return;
    activeManifestSid=serviceId;
    if($("manEmailBtn")) $("manEmailBtn").classList.toggle("hidden",!account.isAdmin);
    if(!silent){
      $("manifestTitle").textContent="Loading manifest…";
      $("manifestMeta").textContent="";
      $("manifestBody").innerHTML=`<p class="hint">Fetching passenger roster…</p>`;
      $("manifestModal").classList.remove("hidden");
      syncManifestTimer();
    }
    try{
      const action=account.isAdmin?"admin_get_manifest":"oversight_manifest";
      const j=await apiPost({action,serviceId,email:user.email.toLowerCase(),idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      lastManifestData=j;
      const s=j.service||{};
      const conf=j.confirmed||[];
      const wl=j.waitlist||[];
      const stampStr=new Date().toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
      $("manifestTitle").textContent=`${s.serviceName||"Trip Manifest"} · ${s.serviceDate||""}`;
      $("manifestMeta").textContent=`${s.route||""} · ${String(s.departure||"").split(" ").pop()} · ${conf.length}/${s.totalSeats||""} Confirmed`+(wl.length?` · ${wl.length} Waitlist`:"")+` · Live @ ${stampStr}`;
      if($("manifestStatusPill")){
        $("manifestStatusPill").textContent=j.finalized?"ARCHIVED":(s.bookingOpen?"LIVE":"CLOSED");
        $("manifestStatusPill").className="pill "+(j.finalized?"CONFIRMED":(s.bookingOpen?"WAITLIST":"CANCELLED"));
      }
      const tableHtml=conf.length
        ? `<div class="manifest-table-wrap"><table class="manifest-table"><thead><tr><th>Seat</th><th>Passenger</th><th>Contact</th><th>Boarding ID</th></tr></thead><tbody>`
          + conf.map(p=>{
            const sub=[p.rollNo, (p.regNo&&p.regNo!==p.rollNo)?("Reg: "+p.regNo):"", p.association, p.campusPurpose].filter(Boolean).join(" · ");
            return `<tr>
              <td class="mono"><b>${esc(p.seatNo)}</b></td>
              <td><b>${esc(p.name)}</b>${sub?`<br><span class="id">${esc(sub)}</span>`:""}</td>
              <td>${esc(p.phone)}${p.email?`<br><span class="id">${esc(p.email)}</span>`:""}</td>
              <td class="mono" style="font-size:11px">${esc(p.bookingId)}${p.bookingRef?`<br>${esc(p.bookingRef)}`:""}</td>
            </tr>`;
          }).join("")
          + `</tbody></table></div>`
        : `<p class="hint">No confirmed passengers yet for this trip.</p>`;
      const wlHtml=wl.length
        ? `<div style="margin-top:12px"><strong class="mono" style="font-size:11px;letter-spacing:1px">WAITLIST (${wl.length})</strong><div class="my-list">`
          + wl.map(p=>{
            const sub=[p.rollNo, (p.regNo&&p.regNo!==p.rollNo)?("Reg:"+p.regNo):"", p.association].filter(Boolean).join(" · ");
            return `<div class="ticket-row"><div><b>WL #${esc(p.waitlistPos)} · ${esc(p.name)}</b>${sub?" ("+esc(sub)+")":""}<br><span class="id mono">${esc(p.bookingId)} · ${esc(p.phone)}</span></div></div>`;
          }).join("")
          + `</div></div>`
        : "";
      $("manifestBody").innerHTML=tableHtml+wlHtml;
    }catch(err){
      if(!silent) $("manifestBody").innerHTML=`<p class="hint" style="color:var(--red)">${esc(err.message)}</p>`;
    }
  }
  if($("manifestCloseBtn")) $("manifestCloseBtn").onclick=closeManifestModal;
  if($("manifestModal")) $("manifestModal").addEventListener("click",(e)=>{ if(e.target.id==="manifestModal") closeManifestModal(); });
  if($("manAutoRefresh")) $("manAutoRefresh").addEventListener("change",syncManifestTimer);
  if($("manRefreshBtn")) $("manRefreshBtn").onclick=()=>{ if(activeManifestSid) openManifestModal(activeManifestSid); };
  if($("manCopyBtn")) $("manCopyBtn").onclick=()=>{ if(lastManifestData) copyText(formatManifestWhatsApp(lastManifestData)); };
  if($("manCsvBtn")) $("manCsvBtn").onclick=()=>{ if(lastManifestData) downloadManifestCsv(lastManifestData); };
  if($("manEmailBtn")) $("manEmailBtn").onclick=async()=>{
    if(!lastManifestData||!lastManifestData.service) return;
    const sid=lastManifestData.service.serviceId;
    const btn=$("manEmailBtn"); btn.disabled=true;
    try{
      const j=await apiPost({action:"admin_send_manifest",serviceId:sid,email:user.email.toLowerCase(),idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      openManifestModal(sid);
      loadAdminData();
    }catch(err){ toast(err.message,"err"); }
    finally{ btn.disabled=false; }
  };

  function renderAdminBuses(){
    const genBox=$("admGeneralList"), spBox=$("admSpecialList");
    if(genBox){
      const gen=lastAdminBuses.general||[];
      genBox.innerHTML=gen.length ? gen.map((b,i)=>{
        const fareTxt=b.fare>0?`₹${esc(b.fare)}`:"FREE";
        const busTag=b.busNo?` <span class="bus-tag">${esc(b.busNo)}</span>`:"";
        const resTag=b.rescheduled?` <span class="bus-tag purpose">RESCHEDULED</span>`:"";
        return `<div class="ticket-row">
          <div>
            <strong>${esc(b.day)}, ${fmtD(b.serviceDate)} · ${esc(b.departTime)}</strong>${busTag}${resTag}${b.finalized?` <span class="bus-tag fare">ARCHIVED</span>`:""}<br>
            <span class="id">${esc(b.from)} → ${esc(b.to)} · ${esc(b.confirmedCount)}/${esc(b.totalSeats)} booked${b.waitlistCount?" · "+esc(b.waitlistCount)+" WL":""} · ${fareTxt}</span><br>
            <span class="id">Window: ${esc(b.opensAt)} → ${esc(b.closesAt)}${b.rescheduled&&b.rescheduleReason?` · Reason: ${esc(b.rescheduleReason)}`:""}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <span class="pill ${b.disabled?"CANCELLED":"CONFIRMED"}">${b.disabled?"DISABLED":"ACTIVE"}</span>
            <button type="button" class="mini-btn bus-manifest" data-sid="${escAttr(b.serviceId)}">Manifest</button>
            <button type="button" class="mini-btn gen-resched" data-idx="${i}">Reschedule</button>
            <button type="button" class="mini-btn gen-edit" data-idx="${i}">Edit / Window</button>
            <button type="button" class="${b.disabled?"mini-btn":"cancel"} gen-toggle" data-sid="${escAttr(b.serviceId)}" data-dis="${b.disabled?"0":"1"}">${b.disabled?"Enable":"Disable"}</button>
          </div>
        </div>`;
      }).join("") : `<p class="hint">No upcoming weekend buses found.</p>`;
      genBox.querySelectorAll(".bus-manifest").forEach(btn=>btn.addEventListener("click",()=>openManifestModal(btn.dataset.sid)));
      genBox.querySelectorAll(".gen-resched").forEach(btn=>btn.addEventListener("click",()=>openRescheduleModal(gen[Number(btn.dataset.idx)])));
      genBox.querySelectorAll(".gen-edit").forEach(btn=>btn.addEventListener("click",()=>openGeneralBusEditor(gen[Number(btn.dataset.idx)])));
      genBox.querySelectorAll(".gen-toggle").forEach(btn=>btn.addEventListener("click",()=>toggleBusStatus(btn.dataset.sid,btn.dataset.dis==="1")));
    }
    if(spBox){
      const sps=lastAdminBuses.specials||[];
      spBox.innerHTML=sps.length ? sps.map((b,i)=>{
        const fareTxt=b.fare>0?`₹${esc(b.fare)}`:"FREE";
        const busTag=b.busNo?` <span class="bus-tag">${esc(b.busNo)}</span>`:"";
        const resTag=b.rescheduled?` <span class="bus-tag purpose">RESCHEDULED</span>`:"";
        return `<div class="ticket-row">
          <div>
            <strong>${esc(b.serviceName)} · ${fmtD(b.serviceDate)} ${esc(b.departTime)}</strong>${busTag}${resTag}${b.tripGroup?` <span class="bus-tag">ROUND TRIP</span>`:""}${b.purpose?` <span class="bus-tag purpose">${esc(b.purpose)}</span>`:""} <span class="bus-tag">${b.allowExternal===false?"IISER ONLY":(b.externalLimit>0?`EXT: ${esc(b.externalCount||0)}/${esc(b.externalLimit)}`:"EXTERNAL OK")}</span>${b.finalized?` <span class="bus-tag fare">ARCHIVED</span>`:""}<br>
            <span class="id">${esc(b.serviceId)} · ${esc(b.from)} → ${esc(b.to)} · ${esc(b.confirmedCount)}/${esc(b.totalSeats)} booked${b.waitlistCount?" · "+esc(b.waitlistCount)+" WL":""} · ${fareTxt}</span><br>
            <span class="id">Window: ${b.opensAtInput?esc(b.opensAt):"Immediate"} → ${esc(b.closesAt)}${b.rescheduled&&b.rescheduleReason?` · Reason: ${esc(b.rescheduleReason)}`:""}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <span class="pill ${b.disabled?"CANCELLED":"CONFIRMED"}">${b.disabled?"DISABLED":"ACTIVE"}</span>
            <button type="button" class="mini-btn bus-manifest" data-sid="${escAttr(b.serviceId)}">Manifest</button>
            <button type="button" class="mini-btn sp-resched" data-idx="${i}">Reschedule</button>
            <button type="button" class="mini-btn sp-edit" data-idx="${i}">Edit / Window</button>
            <button type="button" class="${b.disabled?"mini-btn":"cancel"} sp-toggle" data-sid="${escAttr(b.serviceId)}" data-dis="${b.disabled?"0":"1"}">${b.disabled?"Enable":"Disable"}</button>
          </div>
        </div>`;
      }).join("") : `<p class="hint">No special buses added yet. Use the form below to create one.</p>`;
      spBox.querySelectorAll(".bus-manifest").forEach(btn=>btn.addEventListener("click",()=>openManifestModal(btn.dataset.sid)));
      spBox.querySelectorAll(".sp-resched").forEach(btn=>btn.addEventListener("click",()=>openRescheduleModal(sps[Number(btn.dataset.idx)])));
      spBox.querySelectorAll(".sp-edit").forEach(btn=>btn.addEventListener("click",()=>openSpecialBusEditor(sps[Number(btn.dataset.idx)])));
      spBox.querySelectorAll(".sp-toggle").forEach(btn=>btn.addEventListener("click",()=>toggleBusStatus(btn.dataset.sid,btn.dataset.dis==="1")));
    }
  }

  /* admin interface (visible only when server confirms Master Administrator) */
  function paintAdminUI(){
    const isAdm=!!(user && user.email && account.isAdmin);
    if($("adminSec")) $("adminSec").classList.toggle("hidden",!isAdm);
    if($("adminPerf")) $("adminPerf").classList.toggle("hidden",!isAdm);
    if(isAdm) setAdminTab(admActiveTab);
  }
  async function loadAdminData(){
    if(!user||!user.idToken||!account.isAdmin) return;
    const accBox=$("admAccountsList"), bkBox=$("admBookingsList");
    accBox.innerHTML=`<p class="hint">Loading…</p>`;
    bkBox.innerHTML=`<p class="hint">Loading…</p>`;
    try{
      const auth={email:user.email.toLowerCase(),idToken:user.idToken};
      const [aRes, bRes, busRes] = await Promise.all([
        apiPost(Object.assign({action:"admin_list_privileged"},auth)),
        apiPost(Object.assign({action:"admin_privileged_bookings"},auth)),
        apiPost(Object.assign({action:"admin_list_buses"},auth))
      ]);
      if(!aRes.ok) throw new Error(aRes.error);
      const accounts=aRes.accounts||[];
      accBox.innerHTML=accounts.length ? accounts.map(a=>`<div class="ticket-row">
        <div>
          <strong>${esc(a.email)}</strong> <span class="bus-tag">${esc(a.role||"MASTER_ADMIN")}</span><br>
          <span class="id">Max/booking: ${esc(a.maxPerBooking)} · Max/bus: ${a.maxPerService?esc(a.maxPerService):"bus cap"}${a.notes?" · "+esc(a.notes):""}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="pill ${a.active?"CONFIRMED":"CANCELLED"}">${a.active?"ACTIVE":"REVOKED"}</span>
          ${a.isCoreAdmin?"":`<button type="button" class="mini-btn adm-edit" style="border-color:var(--line)" data-email="${escAttr(a.email)}" data-role="${escAttr(a.role||"MASTER_ADMIN")}" data-book="${escAttr(a.maxPerBooking)}" data-bus="${escAttr(a.maxPerService)}" data-notes="${escAttr(a.notes)}">Edit</button>`}
          ${(a.active&&!a.isCoreAdmin)?`<button type="button" class="cancel adm-revoke" data-email="${escAttr(a.email)}">Revoke</button>`:""}
        </div>
      </div>`).join("") : `<p class="hint">No configured accounts yet.</p>`;

      accBox.querySelectorAll(".adm-edit").forEach(btn=>{
        btn.addEventListener("click",()=>{
          $("admEmail").value=btn.dataset.email||"";
          if($("admRole")) $("admRole").value=btn.dataset.role==="PRIVILEGED"?"PRIVILEGED":"MASTER_ADMIN";
          $("admMaxBook").value=btn.dataset.book||"5";
          $("admMaxBus").value=btn.dataset.bus||"0";
          $("admNotes").value=btn.dataset.notes||"";
          $("admEmail").focus();
        });
      });
      accBox.querySelectorAll(".adm-revoke").forEach(btn=>{
        btn.addEventListener("click",async()=>{
          const target=btn.dataset.email;
          if(!confirm("Revoke permissions for "+target+"?")) return;
          try{
            const r=await apiPost({action:"admin_revoke_privileged",targetEmail:target,email:user.email.toLowerCase(),idToken:user.idToken});
            if(!r.ok) throw new Error(r.error);
            toast(r.message,"ok");
            loadAdminData(); loadAccountContext();
          }catch(err){ toast(err.message,"err"); }
        });
      });

      if(!bRes.ok) throw new Error(bRes.error);
      lastAdminBookings=bRes.bookings||[];
      renderFilteredAdminBookings();

      if(busRes&&busRes.ok){
        lastAdminBuses={general:busRes.general||[], specials:busRes.specials||[]};
        if(busRes.weekendDefaults){
          const d=busRes.weekendDefaults;
          if($("defOpenDays")) $("defOpenDays").value=String(d.openDaysBefore??0);
          if($("defOpenTime")) $("defOpenTime").value=d.openTime||"17:30";
          if($("defCloseTime")) $("defCloseTime").value=d.closeTime||"21:00";
          if($("defDepartTime")) $("defDepartTime").value=d.departTime||"21:00";
          if($("defSeats")) $("defSeats").value=String(d.totalSeats||32);
          if($("defFare")) $("defFare").value=String(d.fare??100);
        }
        renderAdminBuses();
        populateLiveServiceSelect();
        if(admActiveTab==="live") loadLiveBookings();
      }
    }catch(e){
      accBox.innerHTML=`<p class="hint">⚠️ ${esc(e.message)}</p>`;
      bkBox.innerHTML=``;
    }
  }
  if($("admRefreshBtn")) $("admRefreshBtn").onclick=loadAdminData;
  if($("admBusesRefreshBtn")) $("admBusesRefreshBtn").onclick=loadAdminData;
  if($("admBookingsRefreshBtn")) $("admBookingsRefreshBtn").onclick=loadAdminData;

  if($("weekendDefaultsForm")) $("weekendDefaultsForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("defMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("defSaveBtn"); btn.disabled=true;
    try{
      const j=await apiPost({
        action:"admin_set_weekend_defaults",
        openDaysBefore:Number($("defOpenDays").value),
        openTime:$("defOpenTime").value,
        closeTime:$("defCloseTime").value,
        departTime:$("defDepartTime").value,
        totalSeats:Number($("defSeats").value),
        fare:$("defFare")?Number($("defFare").value):100,
        applyToUpcoming:!!$("defApplyUpcoming").checked,
        email:user.email.toLowerCase(),
        idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      msg.className="form-msg ok"; msg.textContent=j.message;
      toast(j.message,"ok");
      loadServices(); loadAdminData();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{ btn.disabled=false; }
  });

  if($("adminGenBusForm")) $("adminGenBusForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("genBusMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("genBusSaveBtn"); btn.disabled=true;
    try{
      const j=await apiPost({
        action:"admin_upsert_general_bus",
        serviceDate:$("genBusDate").value,
        departTime:$("genBusTime").value.trim(),
        busNo:$("genBusNo")?$("genBusNo").value:"V4",
        totalSeats:Number($("genBusSeats").value),
        from:$("genBusFrom").value.trim(),
        to:$("genBusTo").value.trim(),
        opensAt:$("genBusOpens").value,
        closesAt:$("genBusCloses").value,
        fare:Number($("genBusFare").value||0),
        notes:$("genBusNotes").value.trim(),
        disabled:$("genBusDisabled").checked,
        disableReason:$("genBusReason").value.trim(),
        email:user.email.toLowerCase(),
        idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      $("adminGenBusForm").classList.add("hidden");
      loadServices(); loadAdminData();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{ btn.disabled=false; }
  });

  if($("adminSpecialBusForm")) $("adminSpecialBusForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("spBusMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("spSaveBtn"); btn.disabled=true;
    try{
      const editId=$("spEditId").value.trim();
      const roundTrip=!editId && $("spRoundTrip") && $("spRoundTrip").checked;
      const busNo=$("spBusNo")?$("spBusNo").value:"";
      const payload={
        action:"admin_upsert_special_bus",
        editServiceId:editId,
        serviceId:editId?"":$("spCustomId").value.trim(),
        serviceName:$("spName").value.trim(),
        purpose:$("spPurpose").value.trim(),
        serviceDate:$("spDate").value,
        departTime:$("spTime").value.trim(),
        busNo,
        from:$("spFrom").value.trim(),
        to:$("spTo").value.trim(),
        totalSeats:Number($("spSeats").value),
        fare:Number($("spFare").value||0),
        opensAt:$("spOpens").value,
        closesAt:$("spCloses").value,
        notes:$("spNotes").value.trim(),
        allowExternal:$("spAllowExternal")?$("spAllowExternal").checked:true,
        externalLimit:$("spExternalLimit")?Number($("spExternalLimit").value||0):0,
        disabled:$("spDisabled").checked,
        disableReason:$("spReason").value.trim(),
        roundTrip,
        email:user.email.toLowerCase(),
        idToken:user.idToken
      };
      if(roundTrip){
        payload.returnBus={
          serviceName:$("spRetName").value.trim()||($("spName").value.trim()+" (Return)"),
          purpose:$("spPurpose").value.trim(),
          serviceDate:$("spRetDate").value||$("spDate").value,
          departTime:$("spRetTime").value.trim(),
          busNo:($("spRetBusNo")&&$("spRetBusNo").value)?$("spRetBusNo").value:busNo,
          from:$("spRetFrom").value.trim()||$("spTo").value.trim(),
          to:$("spRetTo").value.trim()||$("spFrom").value.trim(),
          totalSeats:Number($("spRetSeats").value||$("spSeats").value),
          fare:Number($("spRetFare").value||0),
          opensAt:$("spRetOpens").value||$("spOpens").value,
          closesAt:$("spRetCloses").value,
          allowExternal:$("spAllowExternal")?$("spAllowExternal").checked:true,
          externalLimit:($("spRetExternalLimit")&&Number($("spRetExternalLimit").value||0)>0)?Number($("spRetExternalLimit").value):($("spExternalLimit")?Number($("spExternalLimit").value||0):0),
          notes:$("spRetNotes").value.trim()
        };
      }
      const j=await apiPost(payload);
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      resetSpecialBusForm();
      msg.className="form-msg ok"; msg.textContent=j.message;
      loadServices(); loadAdminData();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{ btn.disabled=false; }
  });

  function syncReschedReturnUI(){
    const on=$("reschedHasReturn")&&$("reschedHasReturn").checked&&$("reschedReturnWrap")&&!$("reschedReturnWrap").classList.contains("hidden");
    if($("reschedReturnFields")) $("reschedReturnFields").classList.toggle("hidden",!on);
    if($("reschedRetDate")) $("reschedRetDate").required=!!on;
    if($("reschedRetTime")) $("reschedRetTime").required=!!on;
  }
  if($("reschedHasReturn")) $("reschedHasReturn").addEventListener("change",syncReschedReturnUI);

  function openRescheduleModal(b){
    if(!$("rescheduleModal")) return;
    $("reschedSid").value=b.serviceId;
    $("reschedTitle").textContent=`Reschedule · ${b.serviceName||"Bus"}`;
    $("reschedMeta").textContent=`Current: ${b.day}, ${b.serviceDate} ${b.departTime}${b.busNo?" · "+b.busNo:""}`;
    $("reschedImpact").innerHTML=`<strong>Existing Bookings Preserved:</strong> ${esc(b.confirmedCount||0)} confirmed${b.waitlistCount?` · ${esc(b.waitlistCount)} waitlisted`:""}. Seat numbers, Booking IDs &amp; waitlist order stay unchanged.`;
    $("reschedDate").value=b.serviceDate||"";
    $("reschedTime").value=b.departTime||"21:00";
    if($("reschedBusNo")) $("reschedBusNo").value=b.busNo||"V4";
    $("reschedReason").value=b.rescheduleReason||"";
    $("reschedFrom").value=b.from||"";
    $("reschedTo").value=b.to||"";
    $("reschedOpens").value=b.opensAtInput||"";
    $("reschedCloses").value=b.closesAtInput||"";

    const paired=b.tripGroup
      ? (lastAdminBuses.specials||[]).find(x=>x.tripGroup===b.tripGroup && x.serviceId!==b.serviceId)
      : null;
    if($("reschedReturnWrap")){
      $("reschedReturnWrap").classList.toggle("hidden",!paired);
      if($("reschedHasReturn")) $("reschedHasReturn").checked=false;
      if(paired){
        if($("reschedReturnLabel")) $("reschedReturnLabel").innerHTML=`<strong>Also reschedule paired Return Journey</strong> (${esc(paired.serviceName)} · ${esc(paired.serviceDate)} ${esc(paired.departTime)})`;
        if($("reschedRetSid")) $("reschedRetSid").value=paired.serviceId;
        if($("reschedRetDate")) $("reschedRetDate").value=paired.serviceDate||"";
        if($("reschedRetTime")) $("reschedRetTime").value=paired.departTime||"18:00";
        if($("reschedRetBusNo")) $("reschedRetBusNo").value=paired.busNo||"V4";
        if($("reschedRetFrom")) $("reschedRetFrom").value=paired.from||"";
        if($("reschedRetTo")) $("reschedRetTo").value=paired.to||"";
        if($("reschedRetOpens")) $("reschedRetOpens").value=paired.opensAtInput||"";
        if($("reschedRetCloses")) $("reschedRetCloses").value=paired.closesAtInput||"";
      }else if($("reschedRetSid")){
        $("reschedRetSid").value="";
      }
      syncReschedReturnUI();
    }

    if($("reschedNotify")) $("reschedNotify").checked=true;
    $("reschedMsg").className="form-msg"; $("reschedMsg").textContent="";
    $("rescheduleModal").classList.remove("hidden");
  }
  const closeRescheduleModal=()=>{ if($("rescheduleModal")) $("rescheduleModal").classList.add("hidden"); };
  if($("reschedCancelBtn")) $("reschedCancelBtn").onclick=closeRescheduleModal;
  if($("rescheduleModal")) $("rescheduleModal").addEventListener("click",(e)=>{ if(e.target.id==="rescheduleModal") closeRescheduleModal(); });
  if($("rescheduleForm")) $("rescheduleForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("reschedMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("reschedSaveBtn"); btn.disabled=true;
    try{
      const payload={
        action:"admin_reschedule_bus",
        serviceId:$("reschedSid").value,
        newDate:$("reschedDate").value,
        newDepartTime:$("reschedTime").value.trim(),
        busNo:$("reschedBusNo").value,
        reason:$("reschedReason").value.trim(),
        from:$("reschedFrom").value.trim(),
        to:$("reschedTo").value.trim(),
        opensAt:$("reschedOpens").value,
        closesAt:$("reschedCloses").value,
        notifyPassengers:$("reschedNotify")?$("reschedNotify").checked:true,
        email:user.email.toLowerCase(),
        idToken:user.idToken
      };
      if($("reschedHasReturn")&&$("reschedHasReturn").checked&&$("reschedRetSid")&&$("reschedRetSid").value){
        payload.returnBus={
          serviceId:$("reschedRetSid").value,
          newDate:$("reschedRetDate").value,
          newDepartTime:$("reschedRetTime").value.trim(),
          busNo:$("reschedRetBusNo").value,
          from:$("reschedRetFrom").value.trim(),
          to:$("reschedRetTo").value.trim(),
          opensAt:$("reschedRetOpens").value,
          closesAt:$("reschedRetCloses").value
        };
      }
      const j=await apiPost(payload);
      if(!j.ok) throw new Error(j.error);
      toast(j.message,"ok");
      closeRescheduleModal();
      loadServices(); loadAdminData();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{
      btn.disabled=false;
    }
  });

  if($("adminPrivForm")) $("adminPrivForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("adminFormMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("admSaveBtn"); btn.disabled=true;
    try{
      const j=await apiPost({
        action:"admin_upsert_privileged",
        targetEmail:$("admEmail").value.trim().toLowerCase(),
        role:$("admRole")?$("admRole").value:"MASTER_ADMIN",
        maxPerBooking:Number($("admMaxBook").value),
        maxPerService:Number($("admMaxBus").value),
        notes:$("admNotes").value.trim(),
        email:user.email.toLowerCase(),
        idToken:user.idToken
      });
      if(!j.ok) throw new Error(j.error);
      msg.className="form-msg ok"; msg.textContent=j.message;
      toast(j.message,"ok");
      $("adminPrivForm").reset();
      if($("admRole")) $("admRole").value="MASTER_ADMIN";
      $("admMaxBook").value="5"; $("admMaxBus").value="10";
      loadAdminData(); loadAccountContext();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{
      btn.disabled=false;
    }
  });

  /* Read-Only Safety & Operations Oversight Desk (DoSA / Services / ASO / Admins) */
  function paintOversightUI(){
    const show=!!(user && user.email && account.isOversight);
    if($("oversightSec")) $("oversightSec").classList.toggle("hidden",!show);
    if($("oversightPerf")) $("oversightPerf").classList.toggle("hidden",!show);
    if(show) setOversightTab(ovActiveTab);
  }
  function setOversightTab(tab){
    ovActiveTab=tab;
    const map={ fleet:"ovTabFleet", lookup:"ovTabLookup", archive:"ovTabArchive", audit:"ovTabAudit" };
    const btnMap={ fleet:"ovTabFleetBtn", lookup:"ovTabLookupBtn", archive:"ovTabArchiveBtn", audit:"ovTabAuditBtn" };
    Object.keys(map).forEach(k=>{
      if($(map[k])) $(map[k]).classList.toggle("hidden",k!==tab);
      if($(btnMap[k])) $(btnMap[k]).classList.toggle("solid",k===tab);
    });
  }
  if($("ovTabFleetBtn")) $("ovTabFleetBtn").onclick=()=>setOversightTab("fleet");
  if($("ovTabLookupBtn")) $("ovTabLookupBtn").onclick=()=>setOversightTab("lookup");
  if($("ovTabArchiveBtn")) $("ovTabArchiveBtn").onclick=()=>setOversightTab("archive");
  if($("ovTabAuditBtn")) $("ovTabAuditBtn").onclick=()=>setOversightTab("audit");

  function renderOversightFleet(){
    const box=$("ovFleetGrid");
    if(!box) return;
    const fleet=lastOversightData.fleet||[];
    if(!fleet.length){ box.innerHTML=`<p class="hint">No fleet data available.</p>`; return; }
    box.innerHTML=fleet.map(f=>{
      const trips=f.trips||[];
      const isIdle=!trips.length;
      const tripsHtml=trips.map(t=>{
        const extTxt=t.kind==="special"&&t.allowExternal!==false?(t.externalLimit>0?` · Ext ${t.externalCount||0}/${t.externalLimit}`:" · Ext OK"):"";
        return `<div style="border-top:1.5px dashed var(--line);padding-top:6px;margin-top:4px">
          <div><strong>${esc(t.serviceName)}</strong>${t.disabled?` <span class="pill CANCELLED">OFF</span>`:(t.rescheduled?` <span class="bus-tag purpose">RESCHEDULED</span>`:"")}</div>
          <div class="id">${esc(t.day)}, ${fmtD(t.serviceDate)} · ${esc(String(t.departure||"").split(" ").pop())}</div>
          <div class="id">${esc(t.route||"")}</div>
          <div class="id"><b>${esc(t.confirmedCount||0)}/${esc(t.totalSeats||0)}</b> confirmed${t.waitlistCount?` · ${esc(t.waitlistCount)} WL`:""}${extTxt}</div>
          ${t.disabled&&t.disableReason?`<div class="id">Reason: ${esc(t.disableReason)}</div>`:""}
          <div style="margin-top:6px"><button type="button" class="mini-btn ov-view-man" data-sid="${escAttr(t.serviceId)}">View Roster</button></div>
        </div>`;
      }).join("");
      return `<div class="ov-bus-card ${isIdle?"idle":""}">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong class="mono" style="font-size:16px">${esc(f.busNo)}</strong>
          <span class="pill ${isIdle?"WAITLIST":"CONFIRMED"}">${isIdle?"IDLE":`${trips.length} TRIP${trips.length>1?"S":""}`}</span>
        </div>
        ${isIdle?`<p class="hint" style="margin:2px 0">No upcoming trip assigned.</p>`:tripsHtml}
      </div>`;
    }).join("");
    box.querySelectorAll(".ov-view-man").forEach(btn=>btn.addEventListener("click",()=>openManifestModal(btn.dataset.sid)));
  }

  function populateOversightServiceFilter(){
    const sel=$("ovServiceFilter");
    if(!sel) return;
    const prev=sel.value;
    const map=new Map();
    (lastOversightData.services||[]).forEach(s=>map.set(s.serviceId, `${s.busNo?`[${s.busNo}] `:""}${s.serviceName} · ${s.serviceDate} ${String(s.departure||"").split(" ").pop()}`));
    (lastOversightData.bookings||[]).forEach(b=>{ if(b.serviceId&&!map.has(b.serviceId)) map.set(b.serviceId, `${b.busNo?`[${b.busNo}] `:""}${b.serviceName||b.serviceId} · ${b.serviceDate}`); });
    sel.innerHTML=`<option value="">All Upcoming &amp; Recent Trips</option>`
      + Array.from(map.entries()).map(([sid,lbl])=>`<option value="${escAttr(sid)}">${esc(lbl)}</option>`).join("");
    if(prev&&map.has(prev)) sel.value=prev;
  }

  function renderOversightLookup(){
    const box=$("ovLookupList");
    if(!box) return;
    const sidFilter=$("ovServiceFilter")?$("ovServiceFilter").value:"";
    const q=$("ovSearch")?$("ovSearch").value.trim().toLowerCase():"";
    const activeOnly=$("ovActiveOnly")?$("ovActiveOnly").checked:true;
    const extOnly=$("ovExtOnly")?$("ovExtOnly").checked:false;
    const rows=(lastOversightData.bookings||[]).filter(b=>{
      if(sidFilter&&b.serviceId!==sidFilter) return false;
      if(activeOnly&&b.status!=="CONFIRMED"&&b.status!=="WAITLIST") return false;
      const isExt=b.bookingType==="EXTERNAL"||!!b.association||!!b.campusPurpose;
      if(extOnly&&!isExt) return false;
      if(!q) return true;
      const hay=[b.bookingId,b.bookingRef,b.name,b.email,b.phone,b.rollNo,b.regNo,b.association,b.campusPurpose,b.serviceName,b.busNo,b.groupLabel].join(" ").toLowerCase();
      return hay.includes(q);
    });
    box.innerHTML=rows.length ? rows.slice(0,120).map(b=>{
      const isExt=b.bookingType==="EXTERNAL"||!!b.association||!!b.campusPurpose;
      const extInfo=isExt?`<br><span class="id" style="color:var(--amber)">VISITOR: ${esc(b.association||"External")}${b.campusPurpose?" · "+esc(b.campusPurpose):""}${b.regNo?" · ID: "+esc(b.regNo):""}</span>`:"";
      const meta=[b.rollNo,b.phone,b.email].filter(Boolean).map(esc).join(" · ");
      return `<div class="ticket-row">
        <div>
          <strong>${esc(b.name)}</strong> <span class="mono" style="font-size:11px">(${esc(b.bookingId)})</span>${b.busNo?` <span class="bus-tag">${esc(b.busNo)}</span>`:""}${isExt?` <span class="bus-tag purpose">EXTERNAL</span>`:""}<br>
          <span class="id">${esc(b.serviceName||b.serviceId)} · ${esc(b.departure)} · ${esc(b.route)}</span><br>
          <span class="id">${meta}${b.groupLabel?` · Group: ${esc(b.groupLabel)}`:""}</span>${extInfo}
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="pill ${escAttr(b.status)}">${esc(b.status)}${b.seatNo?" #"+esc(b.seatNo):(b.waitlistPosition?" #"+esc(b.waitlistPosition):"")}</span>
        </div>
      </div>`;
    }).join("") : `<p class="hint">No matching passenger records found.</p>`;
  }

  function renderOversightArchive(){
    const box=$("ovArchiveList");
    if(!box) return;
    const rows=lastOversightData.archives||[];
    box.innerHTML=rows.length ? rows.map(a=>`<div class="ticket-row">
      <div>
        <strong>${esc(a.serviceName)} · ${esc(a.serviceDate)}</strong> <span class="bus-tag fare">${esc(a.confirmedCount)} CONFIRMED${a.waitlistCount?` · ${esc(a.waitlistCount)} WL`:""}</span><br>
        <span class="id">${esc(a.departure)} · ${esc(a.route)} · Archived: ${esc(a.archivedAt)}</span>
        ${a.passengerSummary?`<br><span class="id">${esc(a.passengerSummary.slice(0,220))}${a.passengerSummary.length>220?"…":""}</span>`:""}
      </div>
      <div><button type="button" class="mini-btn ov-arch-man" data-sid="${escAttr(a.serviceId)}">View Roster</button></div>
    </div>`).join("") : `<p class="hint">No archived manifests yet.</p>`;
    box.querySelectorAll(".ov-arch-man").forEach(btn=>btn.addEventListener("click",()=>openManifestModal(btn.dataset.sid)));
  }

  function renderOversightAudit(){
    const box=$("ovAuditList");
    if(!box) return;
    const rows=lastOversightData.auditLogs||[];
    box.innerHTML=rows.length ? rows.map(l=>`<div class="ticket-row">
      <div>
        <strong>${esc(l.action)}</strong> <span class="id mono">${esc(l.target)}</span><br>
        <span class="id">By: ${esc(l.actor)} · ${esc(l.timestamp)}</span>
        ${l.details?`<br><span class="id">${esc(l.details)}</span>`:""}
      </div>
    </div>`).join("") : `<p class="hint">No audit log entries found.</p>`;
  }

  async function loadOversightData(){
    if(!user||!user.idToken||!account.isOversight) return;
    try{
      const j=await apiPost({action:"oversight_dashboard",email:user.email.toLowerCase(),idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      lastOversightData=j;
      if($("ovMeta")) $("ovMeta").textContent=j.serverTime?`Updated ${j.serverTime}`:"";
      populateOversightServiceFilter();
      renderOversightFleet();
      renderOversightLookup();
      renderOversightArchive();
      renderOversightAudit();
    }catch(err){
      if($("ovFleetGrid")) $("ovFleetGrid").innerHTML=`<p class="hint" style="color:var(--red)">${esc(err.message)}</p>`;
    }
  }
  if($("ovRefreshBtn")) $("ovRefreshBtn").onclick=loadOversightData;
  if($("ovServiceFilter")) $("ovServiceFilter").addEventListener("change",renderOversightLookup);
  if($("ovSearch")) $("ovSearch").addEventListener("input",renderOversightLookup);
  if($("ovActiveOnly")) $("ovActiveOnly").addEventListener("change",renderOversightLookup);
  if($("ovExtOnly")) $("ovExtOnly").addEventListener("change",renderOversightLookup);

  const syncTermsScrollLock = () => {
    const body = $("termsBody"), btn = $("termsAgreeBtn"), hint = $("termsScrollHint");
    if (!body || !btn) return;
    const atBottom = (body.scrollHeight - body.clientHeight <= 8) || (body.scrollTop + body.clientHeight >= body.scrollHeight - 12);
    btn.disabled = !atBottom;
    if (hint) {
      hint.innerHTML = atBottom
        ? "Thank you for reading. Click <strong>I Have Read &amp; Agree</strong> below."
        : "Scroll to the bottom of the Terms &amp; Conditions to enable <strong>I Have Read &amp; Agree</strong>.";
    }
  };
  const openTermsModal = () => {
    if (!$("termsModal")) return;
    $("termsModal").classList.remove("hidden");
    if ($("termsBody")) $("termsBody").scrollTop = 0;
    if ($("termsAgreeBtn")) $("termsAgreeBtn").disabled = true;
    requestAnimationFrame(syncTermsScrollLock);
  };
  const closeTermsModal = () => { if($("termsModal")) $("termsModal").classList.add("hidden"); };
  if($("termsBody")) $("termsBody").addEventListener("scroll", syncTermsScrollLock);
  if($("termsAgreeBtn")) $("termsAgreeBtn").onclick = () => {
    termsReadVerified = true;
    if($("fTermsAgree")) $("fTermsAgree").checked = true;
    closeTermsModal();
  };
  if($("fTermsAgree")) $("fTermsAgree").addEventListener("click", (e) => {
    if (!termsReadVerified) {
      e.preventDefault();
      $("fTermsAgree").checked = false;
      openTermsModal();
      return;
    }
    if (!$("fTermsAgree").checked) termsReadVerified = false;
  });
  if($("openTermsBookBtn")) $("openTermsBookBtn").onclick = openTermsModal;
  if($("openTermsFootBtn")) $("openTermsFootBtn").onclick = openTermsModal;
  if($("termsCloseBtn")) $("termsCloseBtn").onclick = closeTermsModal;
  if($("termsModal")) $("termsModal").addEventListener("click",(e)=>{ if(e.target.id==="termsModal") closeTermsModal(); });

  initAuth(); loadServices();
  if(user&&user.email){ loadMy(); loadAccountContext(); }
})();
