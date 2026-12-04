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
  let privMultiMode = false;
  let attendees = [{ name: "", phone: "", email: "", notes: "" }];
  try { user = JSON.parse(localStorage.getItem("swc_user") || "null"); } catch(e){ user=null; }
  // Drop restored sessions that are not IISER or whose Google token already expired
  try{
    if(user && (!user.email || String(user.email).toLowerCase().indexOf(DOMAIN)===-1)) user=null;
    if(user && user.idToken){
      const pay=JSON.parse(atob(user.idToken.split(".")[1]));
      if(pay.exp && pay.exp*1000 < Date.now()){ user=null; try{localStorage.removeItem("swc_user");}catch(e){} }
    } else if(user && !user.idToken){ user=null; try{localStorage.removeItem("swc_user");}catch(e){} }
  }catch(e){ user=null; }

  const pad = (n)=>String(n).padStart(2,"0");
  const fmtD = (iso)=>{ const p=String(iso).split("-").map(Number); return new Date(p[0],p[1]-1,p[2]).toLocaleDateString("en-IN",{weekday:"short",day:"numeric",month:"short"}); };
  const esc = (s)=>String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const escAttr = (s)=>esc(s).replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  function toast(msg, type=""){ const t=document.createElement("div"); t.className="toast "+type; t.textContent=msg; $("toasts").appendChild(t); setTimeout(()=>t.remove(),4500); }
  function showModal(title, body){ $("modalTitle").textContent=title; $("modalBody").innerHTML=body; $("modal").classList.remove("hidden"); }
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
        <button class="pick" ${can?"":"disabled"} onclick="window._prefill('${esc(s.serviceId)}')">${btn}</button>
      </div>`;
    }).join("") || `<p class="hint">No upcoming buses right now — check back soon.</p>`;
    $("fService").innerHTML=services.map(s=>`<option value="${esc(s.serviceId)}">${s.kind==="special"?esc(s.serviceName)+" · ":""}${String(s.day||"").slice(0,3)} ${fmtD(s.serviceDate)} — ${s.disabled?"off":s.available<=0?"full · waitlist":s.available+" left"}</option>`).join("");
    tick();
  }
  window._prefill=(sid)=>{ $("fService").value=sid; $("bookForm").scrollIntoView({behavior:"smooth",block:"center"}); };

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
    const ms=ev.t-now; if(ms<0){countdownEl.textContent="updating…";return;}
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
    const boot=()=>{
      try{
        google.accounts.id.initialize({client_id:cid,callback:onCred,hd:"iisertvm.ac.in",auto_select:false});
        google.accounts.id.renderButton($("gBtnWrap"),{theme:"outline",size:"large",text:"signin_with",shape:"rectangular"});
        ready=true;
      }catch(e){ setTimeout(boot,800); }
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
    el.addEventListener("focus",()=>el.blur());
  }
  function onCred(resp){
    try{
      const payload=JSON.parse(atob(resp.credential.split(".")[1]));
      const email=(payload.email||"").toLowerCase().trim();
      if(payload.hd && payload.hd.toLowerCase()!=="iisertvm.ac.in"){ toast("Only @iisertvm.ac.in IDs can book.","err"); return; }
      if(!email.endsWith(DOMAIN)){ toast("Only "+DOMAIN+" IDs can book. Signed in as "+email,"err"); return; }
      if(payload.email_verified===false){ toast("Google email not verified. Use a verified @iisertvm.ac.in ID.","err"); return; }
      user={name:payload.name||email.split("@")[0],email,idToken:resp.credential};
      try{localStorage.setItem("swc_user",JSON.stringify(user));}catch(e){}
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
    }else{
      account = { isAdmin: false, isPrivileged: false, limits: { maxPerBooking: 1, maxPerService: 1 } };
      privMultiMode = false;
      $("fEmail").value="";
      $("authGate").classList.remove("hidden");
      $("myAuthHint").textContent="🔒 Sign in with Google above to see / cancel your bookings. Email lookup is disabled — bookings load only from your signed-in ID.";
      $("myList").innerHTML=`<p class="hint">Not signed in.</p>`;
    }
    paintPrivilegedUI();
    paintAdminUI();
    if(services.length) render();
  }
  $("logoutBtn").onclick=()=>{ user=null; try{localStorage.removeItem("swc_user");}catch(e){} try{google.accounts.id.disableAutoSelect();}catch(e){} paintUser(); };

  /* privileged booking UI (hidden for normal users) */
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
      if(account.isAdmin) loadAdminData();
    }catch(e){}
  }
  function setPrivMode(multi){
    privMultiMode=!!(multi && account.isPrivileged);
    paintPrivilegedUI();
  }
  function paintPrivilegedUI(){
    const wrap=$("privModeWrap"), single=$("singlePassengerFields"), multi=$("multiPassengerFields");
    if(!wrap||!single||!multi) return;
    const isPriv=!!(user && user.email && account.isPrivileged);
    wrap.classList.toggle("hidden",!isPriv);
    if(!isPriv){
      privMultiMode=false;
      single.classList.remove("hidden");
      multi.classList.add("hidden");
      $("fName").required=true; $("fPhone").required=true;
      $("bookBtn").textContent="BOOK SEAT →";
      return;
    }
    const lim=account.limits||{maxPerBooking:1,maxPerService:0};
    $("privLimitsInfo").textContent=`Max ${lim.maxPerBooking}/booking`+(lim.maxPerService?` · ${lim.maxPerService}/bus`:"");
    $("modeSelfBtn").classList.toggle("solid",!privMultiMode);
    $("modeMultiBtn").classList.toggle("solid",privMultiMode);
    single.classList.toggle("hidden",privMultiMode);
    multi.classList.toggle("hidden",!privMultiMode);
    $("fName").required=!privMultiMode;
    $("fPhone").required=!privMultiMode;
    if(privMultiMode){
      renderAttendees();
      $("bookBtn").textContent=`BOOK ${attendees.length} TICKET${attendees.length>1?"S":""} →`;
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
        <input class="att-name" ${privMultiMode?"required":""} maxlength="60" placeholder="Passenger full name" value="${escAttr(a.name)}" />
      </label>
      <div class="two">
        <label class="fld"><span>PHONE</span>
          <input class="att-phone" ${privMultiMode?"required":""} inputmode="tel" pattern="[0-9+\\-\\s]{8,15}" placeholder="10-digit mobile" value="${escAttr(a.phone)}" />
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
  if($("modeSelfBtn")) $("modeSelfBtn").onclick=()=>setPrivMode(false);
  if($("modeMultiBtn")) $("modeMultiBtn").onclick=()=>setPrivMode(true);
  if($("addAttendeeBtn")) $("addAttendeeBtn").onclick=()=>{
    syncAttendeesFromDom();
    const maxB=(account.limits&&account.limits.maxPerBooking)||1;
    if(attendees.length>=maxB){ toast("Max "+maxB+" passengers per booking.","err"); return; }
    attendees.push({name:"",phone:"",email:"",notes:""});
    paintPrivilegedUI();
  };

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

    if(account.isPrivileged && privMultiMode){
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
        if(/sign-in|token|expired|login/i.test(err.message||"")) paintUser();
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
      if(/sign-in|token|expired|login/i.test(err.message||"")) paintUser();
    }
    finally{ $("bookBtn").disabled=false; $("bookBtn").textContent="BOOK SEAT →"; }
  });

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
    }catch(e){ box.innerHTML=`<p class="hint">⚠️ ${esc(e.message)}</p>`; return; }
    if(!list.length){ box.innerHTML=`<p class="hint">No bookings for <b>${esc(email)}</b>.</p>`; return; }
    box.innerHTML=list.map(b=>{
      const nm=b.serviceName||b.day||"";
      const dep=b.departure||b.serviceDate||"";
      const privLine=(b.bookingType==="PRIVILEGED")
        ? `<br><span class="id">Passenger: ${esc(b.name)}${b.holderEmail?" ("+esc(b.holderEmail)+")":""}${b.bookingRef?" · Ref "+esc(b.bookingRef):""}</span>`
        : "";
      return `<div class="ticket-row">
      <div><strong>${esc(nm)} · ${esc(dep)}</strong><br><span class="id">${esc(b.bookingId)}${b.seatNo?" · seat "+esc(b.seatNo):""}${b.waitlistPosition?" · WL #"+esc(b.waitlistPosition):""}</span>${privLine}</div>
      <div style="display:flex;gap:8px;align-items:center"><span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
      ${(b.status==="CONFIRMED"||b.status==="WAITLIST")?`<button class="cancel" onclick="window._cancel('${escAttr(b.bookingId)}')">Cancel</button>`:""}</div>
    </div>`;}).join("");
  }
  window._cancel=async(id)=>{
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
  };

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
      const bookings=bRes.bookings||[];
      bkBox.innerHTML=bookings.length ? bookings.map(b=>`<div class="ticket-row">
        <div>
          <strong>${esc(b.holderName)} · ${esc(b.serviceName||b.serviceDate)} (${esc(b.serviceDate)})</strong><br>
          <span class="id">${esc(b.bookingId)}${b.bookingRef?" · Ref "+esc(b.bookingRef):""} · By: ${esc(b.bookedBy)}${b.holderEmail?" · Holder: "+esc(b.holderEmail):""}${b.seatNo?" · seat "+esc(b.seatNo):""}${b.waitlistPosition?" · WL #"+esc(b.waitlistPosition):""}</span>
        </div>
        <span class="pill ${escAttr(b.status)}">${esc(b.status)}</span>
      </div>`).join("") : `<p class="hint">No privileged bookings yet.</p>`;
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
