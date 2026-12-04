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
  let account = { isAdmin: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
  let privMode = "self"; // "self" | "multi" | "bulk" (bulk = Admin only)
  let attendees = [{ name: "", phone: "", email: "", notes: "" }];
  let bulkRows = Array.from({ length: 5 }, () => ({ name: "", rollNo: "" }));
  let lastMyBookings = [];
  let lastAdminBookings = [];
  let lastModalCopyText = "";
  let lastAutoRefreshAt = 0;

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
    lastMyBookings=[];
    lastAdminBookings=[];
    try{sessionStorage.removeItem("swc_user");}catch(e){}
    try{localStorage.removeItem("swc_user");}catch(e){}
    try{google.accounts.id.disableAutoSelect();}catch(e){}
  }
  try {
    user = JSON.parse(sessionStorage.getItem("swc_user") || "null");
    try{localStorage.removeItem("swc_user");}catch(e){}
  } catch(e){ user=null; }
  // Drop restored sessions that are not IISER or whose Google token already expired
  try{
    if(user && (!user.email || !String(user.email).toLowerCase().trim().endsWith(DOMAIN))) user=null;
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
  function showModal(title, body, copyText){
    $("modalTitle").textContent=title;
    $("modalBody").innerHTML=body;
    lastModalCopyText=copyText||"";
    if($("modalCopyBtn")) $("modalCopyBtn").classList.toggle("hidden",!lastModalCopyText);
    $("modal").classList.remove("hidden");
  }
  if($("modalCopyBtn")) $("modalCopyBtn").onclick=()=>{ if(lastModalCopyText) copyText(lastModalCopyText); };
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
        : s.available>0?(`${s.waitlistCount? s.waitlistCount+" on waitlist · ":""}Closes ${timeOnly}`)
        :(`All ${s.totalSeats} filled`+(s.waitlistCount?` · ${s.waitlistCount} waiting`:" — join waitlist"));
      const isAdm=!!(user&&user.email&&account.isAdmin);
      const can=s.bookingOpen||(isAdm&&!s.disabled&&s.window==="upcoming");
      const btn=s.disabled?"NOT OPERATING":s.window==="upcoming"?(isAdm?"ADMIN PRE-BOOK (OPENS "+esc(s.opensAt)+")":"OPENS "+esc(s.opensAt)):s.window==="closed"?"BOOKING CLOSED":s.available>0?"BOOK THIS BUS":"JOIN WAITLIST";
      return `<div class="bus ${s.disabled?"off":""} ${s.available<=0&&!s.disabled?"full":""}">
        <div class="bus-top"><div><div class="bus-day">${title}</div></div>${stamp(s)}</div>
        <div class="bus-lines">
          <div><span>BUS TIME:</span> <strong>${busTime}</strong></div>
          <div><span>ROUTE:</span> <strong>${routeLine}</strong></div>
          <div><span>BOOKING TIME:</span> <strong>${bookingLine}</strong></div>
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
    const prevSel=$("fService").value;
    $("fService").innerHTML=services.map(s=>{
      const allowSel=s.bookingOpen||(isAdm&&!s.disabled&&s.window==="upcoming");
      const tag=s.kind==="special"?esc(s.serviceName)+" · ":"";
      const stTxt=s.disabled?"off":s.window==="closed"?"closed":s.window==="upcoming"?(isAdm?"pre-book":"opens "+esc(s.opensAt)):s.available<=0?"full · waitlist":s.available+" left";
      return `<option value="${escAttr(s.serviceId)}" ${allowSel?"":"disabled"}>${tag}${esc(String(s.day||"").slice(0,3))} ${fmtD(s.serviceDate)} — ${stTxt}</option>`;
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
        google.accounts.id.initialize({client_id:cid,callback:onCred,hd:"iisertvm.ac.in",auto_select:false});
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
      if(payload.hd && payload.hd.toLowerCase()!=="iisertvm.ac.in"){ toast("Only @iisertvm.ac.in IDs can book.","err"); return; }
      if(!email.endsWith(DOMAIN)){ toast("Only "+DOMAIN+" IDs can book. Signed in as "+email,"err"); return; }
      if(payload.email_verified===false){ toast("Google email not verified. Use a verified @iisertvm.ac.in ID.","err"); return; }
      user={name:payload.name||email.split("@")[0],email,idToken:resp.credential};
      try{sessionStorage.setItem("swc_user",JSON.stringify(user));}catch(e){}
      paintUser();
      if(!$("fName").value&&payload.name) $("fName").value=payload.name;
      toast("Verified "+email,"ok");
      loadMy();
      loadAccountContext();
    }catch(e){ toast("Sign-in failed.","err"); }
  }
  function paintUser(){
    const has=!!(user&&user.email);
    $("loginBtn").classList.toggle("hidden",has);
    $("userChip").classList.toggle("hidden",!has);
    if(has){
      $("userEmail").textContent=user.email;
      $("fEmail").value=user.email; // auto-fill only, never typed
      $("authGate").classList.add("hidden");
      $("myAuthHint").textContent="Signed in as "+user.email+" — showing your bookings.";
      if(CFG.GOOGLE_CLIENT_ID) $("bookBtn").disabled=false;
    }else{
      account = { isAdmin: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
      privMode = "self";
      lastMyBookings = [];
      lastAdminBookings = [];
      $("fEmail").value="";
      $("authGate").classList.remove("hidden");
      $("myAuthHint").textContent="🔒 Sign in with Google above to see / cancel your bookings. Email lookup is disabled — bookings load only from your signed-in ID.";
      $("myList").innerHTML=`<p class="hint">Not signed in.</p>`;
      $("bookBtn").disabled=true;
    }
    paintPrivilegedUI();
    paintAdminUI();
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
        isPrivileged:!!j.isPrivileged,
        limits:j.limits||{maxPerBooking:1,maxPerService:1}
      };
      paintPrivilegedUI();
      paintAdminUI();
      if(services.length) render();
      if(lastMyBookings.length) renderMyBookings(lastMyBookings);
      if(account.isAdmin) loadAdminData();
    }catch(e){}
  }
  function setPrivMode(mode){
    if(mode==="bulk" && !account.isAdmin) mode="self";
    if(mode==="multi" && !account.isPrivileged) mode="self";
    privMode=mode;
    paintPrivilegedUI();
  }
  function parseBulkRosterText(txt){
    const lines=String(txt||"").split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
    const parsed=[];
    for(let line of lines){
      line=line.replace(/^(?:#?\d+[.):\-]\s*|[-*•]\s+)/,"").trim();
      if(!line) continue;
      let name=line, rollNo="";
      if(line.includes("\t")){
        const parts=line.split("\t").map(s=>s.trim());
        name=parts[0]||""; rollNo=parts[1]||"";
      }else if(line.includes(",")){
        const parts=line.split(",").map(s=>s.trim());
        name=parts[0]||""; rollNo=parts.slice(1).join(" ").trim();
      }else if(/\s[-–|]\s/.test(line)){
        const parts=line.split(/\s[-–|]\s/).map(s=>s.trim());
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
      if(name) parsed.push({name:name.slice(0,60), rollNo:rollNo.slice(0,32)});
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
      rollNo:r.querySelector(".blk-roll").value
    }));
  }
  function resizeBulkRows(n){
    const count=Math.max(1,Math.min(50,parseInt(n,10)||1));
    syncBulkRosterFromDom();
    while(bulkRows.length<count) bulkRows.push({name:"",rollNo:""});
    if(bulkRows.length>count) bulkRows=bulkRows.slice(0,count);
    if($("bulkCount")) $("bulkCount").value=String(count);
    paintPrivilegedUI();
  }
  function renderBulkRoster(){
    const box=$("bulkRosterList");
    if(!box) return;
    const count=Math.max(1,Math.min(50,parseInt($("bulkCount").value,10)||bulkRows.length||5));
    while(bulkRows.length<count) bulkRows.push({name:"",rollNo:""});
    if(bulkRows.length>count) bulkRows=bulkRows.slice(0,count);
    const reqName=(privMode==="bulk" && !$("bulkPlaceholders").checked) ? "required" : "";
    box.innerHTML=bulkRows.map((r,i)=>`<div class="bulk-row" data-idx="${i}">
      <span class="bulk-num">#${i+1}</span>
      <input class="blk-name" ${reqName} maxlength="60" placeholder="Passenger name" value="${escAttr(r.name)}" />
      <input class="blk-roll" maxlength="32" placeholder="Roll No" value="${escAttr(r.rollNo)}" />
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
        <label class="fld"><span>HOLDER EMAIL (optional)</span>
          <input class="att-email" type="email" maxlength="100" placeholder="passenger@email" value="${escAttr(a.email)}" />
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
    bulkRows=capped.map(p=>({name:p.name, rollNo:p.rollNo}));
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
    const lines=[
      `*SWC Bus Slip · ${g.groupLabel || g.serviceName || "Group Booking"}*`,
      `Ref: ${g.bookingRef}`,
      `Bus: ${g.serviceName || ""} (${g.departure || g.serviceDate || ""})`,
      g.route ? `Route: ${g.route}` : "",
      g.contacts ? `Contact: ${g.contacts}` : "",
      "",
      ...list.map((t,i)=>{
        const stTxt=t.status==="CONFIRMED"?`Seat ${t.seatNo}`:t.status==="WAITLIST"?`WL #${t.waitlistPosition}`:"CANCELLED";
        const rn=t.rollNo?` (${t.rollNo})`:"";
        return `${i+1}. ${t.name||t.holderName}${rn} — ${stTxt} [${t.bookingId}]`;
      })
    ].filter(x=>x!==null && x!==undefined);
    return lines.join("\n");
  }

  /* book — email comes ONLY from Google login, never from the input */
  $("bookForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    const msg=$("formMsg"); msg.className="form-msg"; msg.textContent="";
    if(!user||!user.email||!user.idToken){
      msg.className="form-msg err"; msg.textContent="Please sign in with your @iisertvm.ac.in Google account first.";
      toast("Google sign-in required.","err");
      return;
    }
    const serviceId=$("fService").value;
    const svc=services.find(x=>x.serviceId===serviceId) || {};
    const email=user.email.toLowerCase(); // authoritative source — ignore anything in #fEmail
    $("fEmail").value=email; // re-sync in case DevTools tampered with it
    if(!email.endsWith(DOMAIN)){ msg.className="form-msg err"; msg.textContent="Only "+DOMAIN+" IDs can book. You are signed in as "+email+"."; return; }

    if(account.isAdmin && privMode==="bulk"){
      syncBulkRosterFromDom();
      const seatCount=Math.max(1,Math.min(50,parseInt($("bulkCount").value,10)||bulkRows.length));
      const groupLabel=$("bulkGroup").value.trim() || "Admin Group";
      const contact1=$("bulkContact1").value.trim();
      const contact2=$("bulkContact2").value.trim();
      const contactEmail=$("bulkContactEmail")?$("bulkContactEmail").value.trim().toLowerCase():"";
      const allowPlaceholders=$("bulkPlaceholders").checked;
      const passengers=bulkRows.slice(0,seatCount).map(r=>({name:String(r.name||"").trim(), rollNo:String(r.rollNo||"").trim()}));
      $("bookBtn").disabled=true; $("bookBtn").textContent="BOOKING…";
      try{
        const j=await apiPost({
          action:"admin_bulk_book", serviceId, serviceDate:svc.serviceDate,
          seatCount, groupLabel, contact1, contact2, contactEmail, allowPlaceholders, passengers,
          email, idToken:user.idToken
        });
        if(!j.ok) throw new Error(j.error);
        const slipText=buildWhatsAppSlip({
          bookingRef:j.bookingRef, groupLabel:j.groupLabel, serviceName:j.serviceName,
          departure:j.departure||j.serviceDate, route:j.route||svc.route, contacts:j.contacts, tickets:j.tickets
        });
        const listHtml=(j.tickets||[]).map((tk,idx)=>{
          const stTxt=tk.status==="CONFIRMED"?`CONFIRMED · Seat ${esc(tk.seatNo)}`:`WAITLIST #${esc(tk.waitlistPosition)}`;
          return `<div style="margin:3px 0">${idx+1}. <b>${esc(tk.name)}</b>${tk.rollNo?" ("+esc(tk.rollNo)+")":""} — ${esc(tk.bookingId)} (${stTxt})</div>`;
        }).join("");
        msg.className="form-msg ok"; msg.textContent=j.message;
        showModal("Bulk seats booked ✅",
          `Group: <b>${esc(j.groupLabel)}</b> · Ref: <b>${esc(j.bookingRef)}</b><br>Contacts: <b>${esc(j.contacts)}</b>${j.contactEmail?" · <b>"+esc(j.contactEmail)+"</b>":""}<br><br>${listHtml}<br>Confirmation mail sent to <b>${esc(j.contactEmail||email)}</b>.`,
          slipText);
        bulkRows=Array.from({length:5},()=>({name:"",rollNo:""}));
        if($("bulkCount")) $("bulkCount").value="5";
        if($("bulkPaste")) $("bulkPaste").value="";
        if($("bulkParseInfo")) $("bulkParseInfo").textContent="";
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
        const j=await apiPost({action:"book_privileged",serviceId,serviceDate:svc.serviceDate,attendees:cleaned,email,idToken:user.idToken});
        if(!j.ok) throw new Error(j.error);
        const tag=svc.serviceName?esc(svc.serviceName)+" · ":"";
        const listHtml=(j.tickets||[]).map(tk=>{
          const stTxt=tk.status==="CONFIRMED"?`CONFIRMED · Seat ${esc(tk.seatNo)}`:`WAITLIST #${esc(tk.waitlistPosition)}`;
          return `<div style="margin:4px 0"><b>${esc(tk.name)}</b> — ${esc(tk.bookingId)} (${stTxt})</div>`;
        }).join("");
        msg.className="form-msg ok"; msg.textContent=`Booked ${j.totalTickets} ticket(s) · Ref ${j.bookingRef}`;
        showModal("Group booking ✅",`Ref: <b>${esc(j.bookingRef)}</b> · ${tag}<b>${esc(svc.serviceDate||"")}</b><br><br>${listHtml}<br>Summary mail sent to <b>${esc(email)}</b>.`);
        attendees=[{name:"",phone:"",email:"",notes:""}];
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
    $("bookBtn").disabled=true; $("bookBtn").textContent="BOOKING…";
    try{
      const j=await apiPost({action:"book",serviceId,serviceDate:svc.serviceDate,name,email,phone,idToken:user.idToken});
      if(!j.ok) throw new Error(j.error);
      const tag=svc.serviceName?esc(svc.serviceName)+" · ":"";
      if(j.status==="CONFIRMED"){
        msg.className="form-msg ok"; msg.textContent="Booked! Mail sent to "+email;
        showModal("Seat booked ✅",`Hi <b>${esc(name)}</b> — ${tag}<b>${esc(svc.serviceDate||"")}</b> confirmed.<br><br>ID: <b>${esc(j.bookingId)}</b><br>Mail from <b>SWC.IISER.TVM</b> sent to <b>${esc(email)}</b>.<br>Be ready 15 min early with college ID.`);
      }else{
        msg.className="form-msg ok"; msg.textContent=`All ${svc.totalSeats||""} filled — waitlist #${j.waitlistPosition}`;
        showModal("Waitlist #"+j.waitlistPosition,`Sorry, all seats are filled.<br><br>You are <b>#${esc(j.waitlistPosition)}</b> for ${tag}<b>${esc(svc.serviceDate||"")}</b> (ID <b>${esc(j.bookingId)}</b>).<br>Auto-confirm + mail if someone cancels.`);
      }
      loadServices(); loadMy();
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
    const hasGroups=list.some(b=>!!b.bookingRef);
    if(!allowAdminGroupTools && !hasGroups){
      containerEl.innerHTML=list.map(b=>{
        const nm=b.serviceName||b.day||"";
        const dep=b.departure||b.serviceDate||"";
        return `<div class="ticket-row">
        <div><strong>${esc(nm)} · ${esc(dep)}</strong><br><span class="id">${esc(b.bookingId)}${b.seatNo?" · seat "+esc(b.seatNo):""}${b.waitlistPosition?" · WL #"+esc(b.waitlistPosition):""}</span></div>
        <div style="display:flex;gap:8px;align-items:center"><span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
        ${(b.status==="CONFIRMED"||b.status==="WAITLIST")?`<button type="button" class="cancel tk-cancel" data-bid="${escAttr(b.bookingId)}">Cancel</button>`:""}</div>
      </div>`;}).join("");
      containerEl.querySelectorAll(".tk-cancel").forEach(btn=>btn.addEventListener("click",()=>cancelSingleBooking(btn.dataset.bid)));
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
          <div style="display:flex;gap:8px;align-items:center"><span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
          ${(b.status==="CONFIRMED"||b.status==="WAITLIST")?`<button type="button" class="cancel tk-cancel" data-bid="${escAttr(b.bookingId)}">Cancel</button>`:""}</div>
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
        const stInfo=t.seatNo?`seat ${esc(t.seatNo)}`:(t.waitlistPosition?`WL #${esc(t.waitlistPosition)}`:"");
        return `<div class="group-ticket-item">
          <span>${ti+1}. <b>${esc(pName)}</b>${pRoll} <span class="id">· ${esc(t.bookingId)}${stInfo?" · "+stInfo:""}</span></span>
          <span style="display:flex;gap:6px;align-items:center">
            <span class="pill ${escAttr(t.status)}">${esc(t.status)}</span>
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
          ${(allowAdminGroupTools && activeC)?`<button type="button" class="mini-btn grp-edit" data-idx="${idx}">Edit Roster</button>`:""}
          <button type="button" class="mini-btn grp-copy" data-idx="${idx}">Copy WhatsApp</button>
          <button type="button" class="mini-btn grp-toggle" data-idx="${idx}">Passengers (${g.tickets.length})</button>
          ${activeC?`<button type="button" class="cancel grp-cancel" data-ref="${escAttr(g.bookingRef)}">Cancel Group</button>`:""}
        </div>
        <div class="group-tickets hidden" id="grpTk_${escAttr(containerEl.id)}_${idx}">${tkRows}</div>
      </div>`;
    }).join("");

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
      return `<div class="bulk-row roster-edit-row" data-bid="${escAttr(t.bookingId)}">
        <span class="bulk-num">#${i+1}</span>
        <input class="re-name" required maxlength="60" placeholder="Passenger name" value="${escAttr(pName)}" />
        <input class="re-roll" maxlength="32" placeholder="Roll No" value="${escAttr(pRoll)}" />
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
        rollNo:r.querySelector(".re-roll").value.trim()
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

  /* admin interface (visible only when server confirms Main Administrator) */
  function paintAdminUI(){
    const isAdm=!!(user && user.email && account.isAdmin);
    if($("adminSec")) $("adminSec").classList.toggle("hidden",!isAdm);
    if($("adminPerf")) $("adminPerf").classList.toggle("hidden",!isAdm);
  }
  async function loadAdminData(){
    if(!user||!user.idToken||!account.isAdmin) return;
    const accBox=$("admAccountsList"), bkBox=$("admBookingsList");
    accBox.innerHTML=`<p class="hint">Loading…</p>`;
    bkBox.innerHTML=`<p class="hint">Loading…</p>`;
    try{
      const [aRes, bRes] = await Promise.all([
        apiPost({action:"admin_list_privileged",email:user.email.toLowerCase(),idToken:user.idToken}),
        apiPost({action:"admin_privileged_bookings",email:user.email.toLowerCase(),idToken:user.idToken})
      ]);
      if(!aRes.ok) throw new Error(aRes.error);
      const accounts=aRes.accounts||[];
      accBox.innerHTML=accounts.length ? accounts.map(a=>`<div class="ticket-row">
        <div>
          <strong>${esc(a.email)}</strong><br>
          <span class="id">Max/booking: ${esc(a.maxPerBooking)} · Max/bus: ${a.maxPerService?esc(a.maxPerService):"bus cap"}${a.notes?" · "+esc(a.notes):""}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="pill ${a.active?"CONFIRMED":"CANCELLED"}">${a.active?"ACTIVE":"REVOKED"}</span>
          <button type="button" class="mini-btn adm-edit" data-email="${escAttr(a.email)}" data-book="${escAttr(a.maxPerBooking)}" data-bus="${escAttr(a.maxPerService)}" data-notes="${escAttr(a.notes)}">Edit</button>
          ${a.active?`<button type="button" class="cancel adm-revoke" data-email="${escAttr(a.email)}">Revoke</button>`:""}
        </div>
      </div>`).join("") : `<p class="hint">No privileged accounts configured yet.</p>`;

      accBox.querySelectorAll(".adm-edit").forEach(btn=>{
        btn.addEventListener("click",()=>{
          $("admEmail").value=btn.dataset.email||"";
          $("admMaxBook").value=btn.dataset.book||"5";
          $("admMaxBus").value=btn.dataset.bus||"0";
          $("admNotes").value=btn.dataset.notes||"";
          $("admEmail").focus();
        });
      });
      accBox.querySelectorAll(".adm-revoke").forEach(btn=>{
        btn.addEventListener("click",async()=>{
          const target=btn.dataset.email;
          if(!confirm("Revoke privileged permissions for "+target+"?")) return;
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
    }catch(e){
      accBox.innerHTML=`<p class="hint">⚠️ ${esc(e.message)}</p>`;
      bkBox.innerHTML=``;
    }
  }
  if($("admRefreshBtn")) $("admRefreshBtn").onclick=loadAdminData;
  if($("adminPrivForm")) $("adminPrivForm").addEventListener("submit",async(e)=>{
    e.preventDefault();
    if(!user||!user.idToken||!account.isAdmin) return;
    const msg=$("adminFormMsg"); msg.className="form-msg"; msg.textContent="";
    const btn=$("admSaveBtn"); btn.disabled=true;
    try{
      const j=await apiPost({
        action:"admin_upsert_privileged",
        targetEmail:$("admEmail").value.trim().toLowerCase(),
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
      $("admMaxBook").value="5"; $("admMaxBus").value="10";
      loadAdminData(); loadAccountContext();
    }catch(err){
      msg.className="form-msg err"; msg.textContent=err.message; toast(err.message,"err");
    }finally{
      btn.disabled=false;
    }
  });

  initAuth(); loadServices();
  if(user&&user.email){ loadMy(); loadAccountContext(); }
})();
