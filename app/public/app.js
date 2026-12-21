/* ===== Omnicard Delivery Console — frontend (API-driven) ===== */
const App = (() => {
  const TKEY='oc_token';
  const STATUSES=['Initial discussion','BRD sent','Proposal sent','Deal closed','Handed to tech','Development started','On UAT','On production'];
  /* Value buckets by status: pipeline (up to Proposal sent) · development (Deal closed → On UAT) · delivered (On production) */
  const PIPE_ST=['Initial discussion','BRD sent','Proposal sent'];
  const DEV_ST=['Deal closed','Handed to tech','Development started','On UAT'];
  const DELIV_ST=['On production'];
  const sumBy=(P,arr)=>P.filter(p=>arr.includes(p.status)).reduce((s,p)=>s+comTotal(p),0);
  const DONE='On production';
  const SCLASS={'Initial discussion':'wait','BRD sent':'sky','Proposal sent':'new','Deal closed':'uat','Handed to tech':'indigo','Development started':'prog','On UAT':'teal','On production':'done'};
  const PERMS=[['view','View'],['add','Add requirements'],['edit','Edit & update'],['delete','Delete'],['manage','Manage users']];
  const ROLE_DEFAULTS={
    'CTO':{view:1,add:1,edit:1,delete:1,manage:1},
    'Product Head':{view:1,add:1,edit:1,delete:1,manage:1},
    'Sales':{view:1,add:1,edit:1,delete:0,manage:0,ownonly:1}
  };
  const AV=['#6366f1','#0891b2','#d946ef','#f59e0b','#10b981','#ef4444','#8b5cf6','#14b8a6'];

  const state={ me:null, users:[], projects:[] };
  let route='overview', search='', openId=null, docSeq=0, reqSeq=0, pendingBrd=null, board='pipeline', ownerFilter='', scope='all';
  const CLOSED_COMM=['Signed off','Invoiced','Paid'];
  // Commercial is "closed/actual" once the deliverable reaches Deal closed or beyond; tentative before that.
  const isDealClosed=p=>STATUSES.indexOf(p.status) >= STATUSES.indexOf('Deal closed');
  // Commercial TYPE derived from the commercial status: Tentative (not quoted) → Quoted → Final commercial.
  const commType=c=>c==='Quoted'?'Quoted':(CLOSED_COMM.includes(c)?'Final commercial':'Tentative');
  const commColor=c=>c==='Quoted'?'var(--wait)':(CLOSED_COMM.includes(c)?'var(--done)':'#94a3b8');
  const commBadge=c=>{const t=commType(c);const sub=CLOSED_COMM.includes(c)?` <span class="no-link">· ${esc(c)}</span>`:'';return `<span style="color:${commColor(c)};font-weight:600">${t}</span>${sub}`;};
  // Commercial amount is split into one-time + monthly + yearly. comTotal sums them for roll-ups; comDisplay shows the breakdown.
  const comTotal=p=>(+p.amount||0)+(+(p.amountMonthly)||0)+(+(p.amountYearly)||0);
  // A requirement may be a plain string (legacy) or an object with its own commercial. Normalise to an object.
  const reqNorm=r=>(r&&typeof r==='object')?{text:String(r.text||'').trim(),once:+r.once||0,monthly:+r.monthly||0,yearly:+r.yearly||0}:{text:String(r||'').trim(),once:0,monthly:0,yearly:0};
  const reqHasMoney=reqs=>(reqs||[]).some(r=>{const o=reqNorm(r);return o.once||o.monthly||o.yearly;});

  /* ---------- api ---------- */
  const api={
    token: localStorage.getItem(TKEY)||'',
    async req(method,url,body){
      const r=await fetch(url,{method,headers:{'Content-Type':'application/json',...(this.token?{Authorization:'Bearer '+this.token}:{})},
        body:body?JSON.stringify(body):undefined});
      if(r.status===401){ logout(); throw new Error('Session expired'); }
      const data=r.status===204?null:await r.json().catch(()=>({}));
      if(!r.ok) throw new Error((data&&data.error)||('Error '+r.status));
      return data;
    },
    get(u){return this.req('GET',u);}, post(u,b){return this.req('POST',u,b);},
    put(u,b){return this.req('PUT',u,b);}, patch(u,b){return this.req('PATCH',u,b);}, del(u){return this.req('DELETE',u);}
  };

  /* ---------- helpers ---------- */
  const esc=s=>(s==null?'':String(s)).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const money=n=>n?'₹'+Number(n).toLocaleString('en-IN'):'—';
  const moneyShort=n=>{n=+n||0;return n>=1e7?'₹'+(n/1e7).toFixed(2)+'Cr':n>=1e5?'₹'+(n/1e5).toFixed(1)+'L':'₹'+n.toLocaleString('en-IN');};
  // Breakdown display: shows only the non-zero commercial parts (one-time / monthly / yearly).
  function comDisplay(p){const parts=[];if(+p.amount)parts.push(money(p.amount)+' <span class="no-link">one-time</span>');if(+(p.amountMonthly))parts.push(money(p.amountMonthly)+' <span class="no-link">/mo</span>');if(+(p.amountYearly))parts.push(money(p.amountYearly)+' <span class="no-link">/yr</span>');return parts.length?parts.join('<br>'):'—';}
  const fmt=d=>d?new Date(d).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'2-digit'}):'—';
  const fmtDT=ts=>new Date(ts).toLocaleString('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
  const daysTo=d=>Math.round((new Date(d)-new Date(new Date().toDateString()))/864e5);
  const isLate=r=>r.status!==DONE&&r.due&&daysTo(r.due)<0;
  const avColor=s=>AV[[...String(s||'?')].reduce((a,c)=>a+c.charCodeAt(0),0)%AV.length];
  const initials=n=>String(n||'?').split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase();
  const shortClient=c=>String(c).replace(/\b(Pvt|Ltd|Technologies|Private|Limited|Inc|LLP)\b\.?/g,'').trim();
  const can=p=>!!(state.me&&state.me.perms&&state.me.perms[p]);
  function dueInfo(r){if(r.status===DONE)return{cls:'due-done',txt:'Live'};if(!r.due)return{cls:'due-ok',txt:'no date'};
    const n=daysTo(r.due);if(n<0)return{cls:'due-late',txt:Math.abs(n)+'d overdue'};if(n===0)return{cls:'due-soon',txt:'due today'};
    if(n<=7)return{cls:'due-soon',txt:'in '+n+'d'};return{cls:'due-ok',txt:'in '+n+'d'};}
  const CATS=['Customization','API integration','Customization + API integration'];
  function catShort(c){return c==='Customization + API integration'?'Custom + API':c;}
  function catHasApi(c){return c&&c!=='Customization';}
  function timeAgo(ts){const s=(Date.now()-ts)/1000;if(s<3600)return Math.max(1,Math.floor(s/60))+'m ago';
    if(s<86400)return Math.floor(s/3600)+'h ago';if(s<604800)return Math.floor(s/86400)+'d ago';return fmt(new Date(ts).toISOString().slice(0,10));}
  function toast(msg,err){const t=document.getElementById('toast');t.textContent=msg;t.className='toast show'+(err?' err':'');setTimeout(()=>t.className='toast',2200);}

  /* ---------- boot / auth ---------- */
  async function boot(){
    if(!api.token){ showLogin(); return; }
    try{ state.me=await api.get('/api/me'); await refresh(); showApp(); render(); }
    catch(e){ showLogin(); }
  }
  async function refresh(){ const [p,u]=await Promise.all([api.get('/api/projects'),api.get('/api/users')]); state.projects=p; state.users=u;
    state.deleted = can('delete') ? await api.get('/api/projects/deleted').catch(()=>[]) : []; }
  function showLogin(){ document.getElementById('login').style.display='grid'; document.getElementById('appRoot').style.display='none';
    document.getElementById('loginHint').innerHTML='<b>Accounts</b> (password <b>omnicard@123</b>):<br>abhinav@omnicard.app · CTO<br>ankan@omnicard.app · Product Head'; }
  function showApp(){ document.getElementById('login').style.display='none'; document.getElementById('appRoot').style.display='flex'; }
  async function login(){
    const email=document.getElementById('le').value.trim(), password=document.getElementById('lp').value;
    const err=document.getElementById('loginErr');
    try{ const r=await api.post('/api/login',{email,password}); api.token=r.token; localStorage.setItem(TKEY,r.token); state.me=r.user;
      err.className='login-err'; document.getElementById('lp').value=''; await refresh(); showApp(); render(); }
    catch(e){ err.textContent=e.message; err.className='login-err show'; }
  }
  function logout(){ api.token=''; localStorage.removeItem(TKEY); state.me=null; showLogin(); }

  /* ---------- shell ---------- */
  function applyChrome(){
    const m=state.me;
    document.querySelectorAll('.admin-only').forEach(e=>e.style.display=can('manage')?'':'none');
    document.querySelectorAll('.del-only').forEach(e=>e.style.display=can('delete')?'':'none');
    document.getElementById('sideUser').innerHTML=`<div class="av" style="background:${avColor(m.name)}">${initials(m.name)}</div>
      <div style="flex:1;min-width:0"><div class="nm">${esc(m.name)}</div><div class="rl">${esc(m.role)}</div></div>
      <button class="sb-ic" onclick="App.openPw()" title="Change password">🔑</button>
      <button class="logout" onclick="App.logout()" title="Sign out">Sign out</button>`;
    document.getElementById('addBtn').disabled=!can('add');
    document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.route===route));
  }
  function go(r){ route=r; search=''; document.getElementById('gsearch').value=''; document.getElementById('sidebar').classList.remove('open'); render(); }
  function onSearch(v){ search=v.toLowerCase(); if(route==='requirements'||route==='clients')render(); else{ route='requirements'; render(); } }

  const TITLES={overview:['Overview','Delivery health at a glance'],requirements:['Deliverables','Pipeline vs closed — split by delivery status'],
    clients:['Clients','Projects grouped by customer'],users:['Users & Permissions','Control who can see and do what'],
    deleted:['Deleted items','Removed deliverables — restore them, or delete permanently'],settings:['Settings','Workspace configuration']};

  function render(){
    if((route==='users'||route==='settings')&&!can('manage'))route='overview';
    if(route==='deleted'&&!can('delete'))route='overview';
    const [t,s]=TITLES[route]; document.getElementById('pageTitle').textContent=t; document.getElementById('pageSub').textContent=s;
    const c=document.getElementById('content');
    c.innerHTML = route==='overview'?viewOverview() : route==='requirements'?viewRequirements()
      : route==='clients'?viewClients() : route==='users'?viewUsers() : route==='deleted'?viewDeleted() : viewSettings();
    applyChrome();
    if(openId!=null&&state.projects.find(p=>p.id===openId))renderDrawer(openId);
  }

  /* ---------- OVERVIEW (rich dashboard) ---------- */
  const I={box:'<svg viewBox="0 0 24 24"><path d="M21 16V8l-9-5-9 5v8l9 5 9-5zM3.3 7L12 12l8.7-5M12 12v9"/></svg>',
    bell:'<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    clock:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    alert:'<svg viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h0"/></svg>',
    check:'<svg viewBox="0 0 24 24"><path d="M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4 12 14.01l-3-3"/></svg>',
    cash:'<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 12h0M18 12h0"/></svg>'};
  const kpi=(cls,icon,num,lbl)=>`<div class="kcard"><div class="kic ${cls}">${icon}</div><div><div class="num">${num}</div><div class="lbl">${lbl}</div></div></div>`;

  function viewOverview(){
    const P=state.projects, active=P.filter(p=>p.status!==DONE);
    const k={active:active.length,new:P.filter(p=>!p.seen).length,
      week:P.filter(p=>p.status!==DONE&&p.due&&daysTo(p.due)>=0&&daysTo(p.due)<=7).length,
      over:P.filter(isLate).length,done:P.filter(p=>p.status===DONE).length,
      pipeVal:sumBy(P,PIPE_ST),devVal:sumBy(P,DEV_ST),delivVal:sumBy(P,DELIV_ST)};
    const kpis=`<div class="kgrid">
      ${kpi('ic-indigo',I.box,k.active,'Active projects')}
      ${kpi('ic-teal',I.bell,k.new,'New / unseen')}
      ${kpi('ic-amber',I.clock,k.week,'Due this week')}
      ${kpi('ic-rose',I.alert,k.over,'Overdue')}
      ${kpi('ic-green',I.check,k.done,'Live (production)')}
      ${kpi('ic-violet',I.cash,moneyShort(k.pipeVal),'Pipeline value')}
      ${kpi('ic-amber',I.cash,moneyShort(k.devVal),'Development value')}
      ${kpi('ic-green',I.cash,moneyShort(k.delivVal),'Delivered value')}</div>`;
    return kpis
      + `<div class="g21">${wTimeline(active)}${wGauge(active)}</div>`
      + `<div class="g3">${wFunnel(P)}${wDonut(P)}${wWorkload(active)}</div>`
      + wStageAmount(P)
      + `<div class="g2">${wUpcoming(active)}${wActivity(P)}</div>`;
  }

  function wStageAmount(P){
    const rows=STATUSES.map(s=>({s,val:P.filter(p=>p.status===s).reduce((a,p)=>a+comTotal(p),0),n:P.filter(p=>p.status===s).length})).filter(x=>x.n);
    const max=Math.max(1,...rows.map(r=>r.val));
    const total=rows.reduce((a,r)=>a+r.val,0);
    const body=rows.length?rows.map(r=>`
      <div class="stg-row">
        <div class="stg-lbl"><span class="pill ${SCLASS[r.s]}">${r.s}</span><small>${r.n} deal${r.n!==1?'s':''}</small></div>
        <div class="stg-barwrap"><div class="stg-bar" style="width:${Math.max(3,r.val/max*100)}%;background:var(--${SCLASS[r.s]})"></div></div>
        <div class="stg-val">${moneyShort(r.val)}</div>
      </div>`).join(''):'<div class="empty">No amounts recorded yet.</div>';
    return `<div class="panel"><h3>Amount by stage <span class="h-sub">how much value is sitting at each status · total ${moneyShort(total)}</span></h3><div class="stages">${body}</div></div>`;
  }

  function wTimeline(active){
    const DAYS=45;
    const items=active.filter(p=>p.due).map(p=>({p,n:daysTo(p.due)})).filter(x=>x.n<=DAYS).sort((a,b)=>a.n-b.n).slice(0,8);
    const weeks=[0,1,2,3,4,5,6].map(w=>`<div class="tl-week ${w===0?'now':''}" style="left:${w*7/DAYS*100}%">${w===0?'Today':'+'+w+'w'}</div>`).join('');
    const grid=[1,2,3,4,5,6].map(w=>`<div class="tl-grid" style="left:${w*7/DAYS*100}%"></div>`).join('')+`<div class="tl-now" style="left:0"></div>`;
    const rows=items.map(({p,n})=>{const d=dueInfo(p);const late=n<0;const pos=late?0:(n/DAYS*100);
      const cls=late?'due-late':(n<=7?'due-soon':'due-ok');
      return `<div class="tl-row" onclick="App.openDrawer(${p.id})">
        <div class="tl-label">${esc(shortClient(p.client))}<small>${esc(p.title)}</small></div>
        <div class="tl-track">${grid}
          <div class="tl-bar ${cls}" style="left:0;width:${Math.max(2,pos)}%"></div>
          <div class="tl-chip ${d.cls}" style="left:${Math.min(94,Math.max(3,pos))}%">${d.txt}</div>
          <div class="tl-dot ${cls}" style="left:${Math.min(99,Math.max(0,pos))}%"></div></div></div>`;}).join('')
      ||'<div class="empty">No deliveries scheduled in the next 45 days.</div>';
    return `<div class="panel"><h3>Delivery timeline <span class="h-sub">next ${DAYS} days · click a lane to open</span></h3><div class="tl"><div class="tl-head">${weeks}</div>${rows}</div></div>`;
  }

  function wGauge(active){
    const total=active.length||1, onTrack=active.filter(p=>!isLate(p)).length;
    const pct=Math.round(onTrack/total*100), C=Math.PI*70, len=pct/100*C;
    const col=pct>=66?'var(--done)':pct>=33?'var(--prog)':'var(--risk)';
    return `<div class="panel"><h3>Portfolio health</h3>
      <div class="gauge"><svg viewBox="0 0 190 108">
        <path d="M18 100 A77 77 0 0 1 172 100" fill="none" stroke="var(--line)" stroke-width="15" stroke-linecap="round"/>
        <path d="M18 100 A77 77 0 0 1 172 100" fill="none" stroke="${col}" stroke-width="15" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${(C-len).toFixed(1)}"/>
        </svg><div class="gauge-c"><b>${pct}%</b><span>on track</span></div></div>
      <div class="g-insight"><b>${onTrack}</b> of <b>${active.length}</b> active on track${active.length-onTrack?` · <span style="color:var(--risk)">${active.length-onTrack} need attention</span>`:''}</div></div>`;
  }

  function wDonut(P){
    const segs=STATUSES.map(s=>({s,n:P.filter(p=>p.status===s).length})).filter(x=>x.n);
    const total=P.length||1, R=52, C=2*Math.PI*R; let off=0;
    const rings=segs.map(x=>{const len=x.n/total*C;const el=`<circle cx="70" cy="70" r="${R}" fill="none" stroke="var(--${SCLASS[x.s]})" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(C-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"/>`;off+=len;return el;}).join('');
    const legend=segs.map(x=>`<div class="l"><i style="background:var(--${SCLASS[x.s]})"></i>${x.s}<span class="v">${x.n}</span></div>`).join('');
    return `<div class="panel"><h3>Pipeline by status</h3><div class="chartwrap">
      <div class="donut-c"><svg viewBox="0 0 140 140" style="width:140px;height:140px"><circle cx="70" cy="70" r="52" fill="none" stroke="var(--line)" stroke-width="16"/>${rings}</svg>
      <div class="center"><b>${P.length-P.filter(p=>p.status===DONE).length}</b><span>open</span></div></div>
      <div class="leg">${legend||'<span class="no-link">No data</span>'}</div></div></div>`;
  }

  function wFunnel(P){
    // Grouped by commercial TYPE: Tentative (not quoted) → Quoted → Final commercial (signed off / invoiced / paid).
    const buckets=[{s:'Tentative',m:['Not quoted yet'],col:'#94a3b8'},{s:'Quoted',m:['Quoted'],col:'var(--wait)'},{s:'Final commercial',m:CLOSED_COMM,col:'var(--done)'}];
    const data=buckets.map(b=>({s:b.s,col:b.col,val:P.filter(p=>b.m.includes(p.comm)).reduce((a,p)=>a+comTotal(p),0),n:P.filter(p=>b.m.includes(p.comm)).length}));
    const max=Math.max(1,...data.map(d=>d.val));
    return `<div class="panel"><h3>Commercial pipeline <span class="h-sub">by commercial type</span></h3><div class="funnel">${data.map(d=>`
      <div class="fn-row"><div class="fn-lbl">${d.s}<small>${d.n} project${d.n!==1?'s':''}</small></div>
        <div class="fn-barwrap"><div class="fn-bar" style="width:${d.val/max*100}%;background:${d.col}"></div></div>
        <div class="fn-val">${moneyShort(d.val)}</div></div>`).join('')}</div></div>`;
  }

  function wWorkload(active){
    const owners={}; active.forEach(p=>{const o=p.owner||'Unassigned';owners[o]=(owners[o]||0)+1;});
    const arr=Object.entries(owners).sort((a,b)=>b[1]-a[1]); const max=Math.max(1,...arr.map(x=>x[1]));
    return `<div class="panel"><h3>Workload by owner <span class="h-sub">active</span></h3><div class="wl">${arr.map(([o,n])=>`
      <div class="wl-row"><span class="av-sm" style="background:${avColor(o)}">${initials(o)}</span>
      <div class="wl-main"><div class="wl-top"><span>${esc(o)}</span><b>${n}</b></div>
      <div class="wl-bar"><i style="width:${n/max*100}%;background:${avColor(o)}"></i></div></div></div>`).join('')||'<div class="empty">No active work.</div>'}</div></div>`;
  }

  function wUpcoming(active){
    const up=active.filter(p=>p.due).sort((a,b)=>a.due.localeCompare(b.due)).slice(0,5).map(p=>{const d=dueInfo(p);
      return `<div class="u" onclick="App.openDrawer(${p.id})"><div class="av-sm" style="background:${avColor(p.client)}">${initials(p.client)}</div>
        <div class="ud"><div class="uc">${esc(p.client)}</div><div class="ut">${esc(p.title)}</div></div><span class="duechip ${d.cls}">${d.txt}</span></div>`;}).join('')
      ||'<div class="empty">Nothing scheduled.</div>';
    return `<div class="panel"><h3>Upcoming deliveries</h3><div class="upnext">${up}</div></div>`;
  }

  function wActivity(P){
    const feed=[]; P.forEach(p=>p.notes.forEach(n=>feed.push({...n,client:p.client,pid:p.id})));
    feed.sort((a,b)=>b.ts-a.ts);
    const items=feed.slice(0,6).map(n=>`<div class="act" onclick="App.openDrawer(${n.pid})">
      <span class="av-sm" style="background:${avColor(n.author)};width:30px;height:30px">${initials(n.author)}</span>
      <div class="act-main"><div class="act-top"><b>${esc(n.author)}</b> · <span class="act-cl">${esc(shortClient(n.client))}</span><span class="act-t">${timeAgo(n.ts)}</span></div>
      <div class="act-tx">${esc(n.text)}</div></div></div>`).join('')||'<div class="empty">No activity yet.</div>';
    return `<div class="panel"><h3>Recent activity</h3><div class="actfeed">${items}</div></div>`;
  }

  /* ---------- REQUIREMENTS ---------- */
  function filtered(){return state.projects.filter(p=>!search||(p.client+' '+p.title+' '+(p.desc||'')+' '+((p.reqs||[]).map(r=>reqNorm(r).text).join(' '))).toLowerCase().includes(search));}
  function viewRequirements(){
    const ofilt=p=>!ownerFilter||(ownerFilter==='__un'?!p.owner:p.owner===ownerFilter);
    const base=filtered().filter(ofilt);
    const myName=state.me&&state.me.name;
    // "Pending with me" = I'm the owner and it's not yet live (On production).
    const scoped = scope==='mine' ? base.filter(p=>p.owner===myName && p.status!==DONE) : base;
    const pipe=scoped.filter(p=>!isDealClosed(p));
    const closed=scoped.filter(isDealClosed);
    const set=(board==='closed'?closed:pipe).slice();
    const rows=board==='closed'
      ? set.sort((a,b)=>((isLate(b)?1:0)-(isLate(a)?1:0))||((a.due||'9999-99-99').localeCompare(b.due||'9999-99-99')))
      : set.sort((a,b)=>(a.seen-b.seen)||((a.due||'').localeCompare(b.due||'')));
    const sum=arr=>arr.reduce((s,p)=>s+comTotal(p),0);
    const weekN=arr=>arr.filter(p=>{if(p.status===DONE||!p.due)return false;const n=daysTo(p.due);return n>=0&&n<=7;}).length;
    const kpis=board==='closed'
      ? `<div class="bk"><b>${moneyShort(sum(closed))}</b><span>Committed value</span></div><div class="bk"><b style="color:var(--risk)">${closed.filter(isLate).length}</b><span>Overdue</span></div><div class="bk"><b>${weekN(closed)}</b><span>Due this week</span></div>`
      : `<div class="bk"><b>${pipe.filter(p=>p.comm==='Not quoted yet').length}</b><span>Tentative</span></div><div class="bk"><b>${pipe.filter(p=>p.comm==='Quoted').length}</b><span>Quoted</span></div><div class="bk"><b>${moneyShort(sum(pipe))}</b><span>Pipeline value</span></div>`;
    const owners=(state.users||[]).map(u=>u.name);
    const ownerSel=`<select class="ownersel" onchange="App.setOwnerFilter(this.value)">
      <option value="" ${!ownerFilter?'selected':''}>All owners</option>
      ${owners.map(n=>`<option value="${esc(n)}" ${ownerFilter===n?'selected':''}>${esc(n)}</option>`).join('')}
      <option value="__un" ${ownerFilter==='__un'?'selected':''}>Unassigned</option>
    </select>`;
    const seg=`<div class="boardbar">
      <div class="boardleft">
        <div class="boardseg">
          <button class="${board==='closed'?'on':''}" onclick="App.setBoard('closed')">✅ Closed <span>${closed.length}</span></button>
          <button class="${board!=='closed'?'on':''}" onclick="App.setBoard('pipeline')">🗂 Pipeline <span>${pipe.length}</span></button>
        </div>
        ${!can('ownonly')?`<div class="boardseg scopeseg">
          <button class="${scope!=='mine'?'on':''}" onclick="App.setScope('all')">All deliverables</button>
          <button class="${scope==='mine'?'on':''}" onclick="App.setScope('mine')">Pending with me</button>
        </div>`:''}
        <label class="ownerfilt">Owner ${ownerSel}</label>
      </div>
      <div class="boardkpis">${kpis}</div></div>
      <div class="boardnote ${board==='closed'?'bn-closed':'bn-pipe'}">${board==='closed'
        ? '✓ Status is Deal closed or beyond — the commercial value is actual/committed, so overdue items need action first.'
        : '○ Still at discussion / BRD sent / proposal sent — the commercial value here is tentative until the deal is closed.'}</div>`;
    const body=!rows.length?`<tr><td colspan="9" class="empty">No deliverables in this board${search?' match your search':''}.</td></tr>`:rows.map(p=>{const d=dueInfo(p);
      return `<tr onclick="App.openDrawer(${p.id})">
        <td class="c-req"><span class="prio-dot pd-${p.prio}"></span>${!p.seen?'<span class="badge-new">NEW</span>':''}${esc(p.title)}</td>
        <td class="cell-cust">${esc(p.client)||'<span class="no-link">— not set —</span>'}</td>
        <td>${esc(catShort(p.cat))}${catHasApi(p.cat)?`<br><span class="no-link">${esc(p.integ)}</span>`:''}</td>
        <td><span class="duechip ${d.cls}">${d.txt}</span><br><span class="no-link">${fmt(p.due)}${p.rev?' → '+fmt(p.rev):''}</span>${p.due?`<br><span class="datekind dk-${p.dueKind}">${esc(p.dueKind||'Tentative')}</span>`:''}</td>
        <td><span class="pill ${SCLASS[p.status]}">${p.status}</span></td>
        <td>${p.owner?`<span style="display:inline-flex;align-items:center;gap:7px"><span class="av-sm" style="background:${avColor(p.owner)}">${initials(p.owner)}</span>${esc(p.owner)}</span>`:'<span class="no-link">— not assigned —</span>'}</td>
        <td>${p.creator?`<span style="display:inline-flex;align-items:center;gap:7px"><span class="av-sm" style="background:${avColor(p.creator)}">${initials(p.creator)}</span>${esc(p.creator)}</span>`:'<span class="no-link">—</span>'}</td>
        <td>${comDisplay(p)}<br>${commBadge(p.comm)}</td>
        <td class="cell-link">${p.brd?`<button class="btn sm" onclick="event.stopPropagation();App.downloadBrd(${p.id})" title="Download ${esc(p.brd.filename)}">⬇ Download BRD</button>`:(p.files&&p.files.length?`<button class="btn sm" onclick="event.stopPropagation();App.downloadFile(${p.files[0].id})" title="Download ${esc(p.files[0].filename)}">⬇ Download BRD</button>`:'')}${p.folder?`<a class="btn sm" href="${esc(p.folder)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="Open the mother folder in OneDrive">📁 Mother folder</a>`:''}${(!p.brd&&!(p.files&&p.files.length)&&!p.folder)?'<span class="no-link">—</span>':''}</td></tr>`;}).join('');
    return `${seg}<div class="tablecard"><div class="tscroll"><table><thead><tr>
      <th>Deliverable</th><th>Customer</th><th>Type</th><th>Delivery</th><th>Status</th><th>Owner</th><th>Creator</th><th>Commercial</th><th>Documents</th>
      </tr></thead><tbody>${body}</tbody></table></div></div>`;
  }
  function setBoard(b){ board=b; render(); }
  function setOwnerFilter(v){ ownerFilter=v; render(); }
  function setScope(v){ scope=v; render(); }

  /* ---------- CLIENTS ---------- */
  function viewClients(){
    const vsum=a=>a.reduce((s,p)=>s+comTotal(p),0);
    const names=[...new Set(filtered().map(p=>p.client).filter(Boolean))];
    const rows=names.map(c=>{
      const ps=state.projects.filter(p=>p.client===c);
      const pipe=ps.filter(p=>!isDealClosed(p));
      const ongoing=ps.filter(p=>isDealClosed(p)&&p.status!==DONE);
      const delivered=ps.filter(p=>p.status===DONE);
      return {c,ps,val:vsum(ps),pipe,ongoing,delivered,over:ps.filter(isLate).length};
    }).sort((a,b)=>b.val-a.val);
    if(!rows.length)return '<div class="tablecard"><div class="empty">No clients yet. Add a deliverable with a customer name to see it here.</div></div>';
    const tot={clients:rows.length,val:rows.reduce((s,r)=>s+r.val,0),proj:rows.reduce((s,r)=>s+r.ps.length,0),
      ongoing:rows.reduce((s,r)=>s+r.ongoing.length,0),pipe:rows.reduce((s,r)=>s+r.pipe.length,0)};
    const cell=(arr)=>arr.length?`<span class="cl-count">${arr.length}</span> <span class="no-link">${moneyShort(vsum(arr))}</span>`:'<span class="no-link">—</span>';
    const body=rows.map(r=>`<tr onclick="App.go('requirements');App.onSearch('${(r.c||'').replace(/'/g,"\\'")}')" title="View ${esc(r.c)} in Deliverables">
      <td><div class="cl-cell"><span class="av-sm" style="background:${avColor(r.c)}">${initials(r.c)}</span>
        <div><div class="cl-name">${esc(r.c)}</div><div class="cl-sub">${r.over?`<span style="color:var(--risk)">${r.over} overdue</span>`:(r.delivered.length?`${r.delivered.length} live`:'—')}</div></div></div></td>
      <td class="cl-money">${money(r.val)}</td>
      <td><span class="cl-count">${r.ps.length}</span></td>
      <td>${cell(r.ongoing)}</td>
      <td>${cell(r.pipe)}</td></tr>`).join('');
    const foot=`<tr class="cl-total"><td>Total · ${tot.clients} client${tot.clients>1?'s':''}</td>
      <td class="cl-money">${money(tot.val)}</td><td><span class="cl-count">${tot.proj}</span></td>
      <td><span class="cl-count">${tot.ongoing}</span></td><td><span class="cl-count">${tot.pipe}</span></td></tr>`;
    return `<div class="tablecard"><div class="tscroll"><table class="cltable"><thead><tr>
      <th>Client</th><th>Total deal value</th><th>Projects</th><th>Ongoing <span class="no-link">(won · in delivery)</span></th><th>Pipeline <span class="no-link">(not closed)</span></th>
      </tr></thead><tbody>${body}${foot}</tbody></table></div></div>`;
  }

  /* ---------- USERS ---------- */
  function viewUsers(){
    const rows=state.users.map(u=>`<tr onclick="App.openUser('${u.id}')">
      <td><div style="display:flex;align-items:center;gap:10px"><span class="av-sm" style="background:${avColor(u.name)}">${initials(u.name)}</span>
        <div><div style="font-weight:650">${esc(u.name)}</div><div class="no-link">${esc(u.email)}</div></div></div></td>
      <td><span class="rolepill role-${esc(u.role).replace(/ /g,'-')}">${esc(u.role)}</span></td>
      <td><div class="permchips">${PERMS.filter(p=>u.perms[p[0]]).map(p=>`<span class="pc">${p[1]}</span>`).join('')||'<span class="no-link">none</span>'}</div></td>
      <td>${u.active?'<span class="pill done">Active</span>':'<span class="pill wait">Disabled</span>'}</td></tr>`).join('');
    return `<div style="display:flex;justify-content:flex-end;margin-bottom:14px"><button class="btn primary" onclick="App.openUser()">+ Add user</button></div>
      <div class="tablecard"><div class="tscroll"><table><thead><tr><th>User</th><th>Role</th><th>Permissions</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>`;
  }

  function viewSettings(){
    return `<div class="panel" style="max-width:660px;margin-bottom:18px"><h3>Your account</h3><div class="pb">
      <div class="meta"><div><div class="k">Name</div>${esc(state.me.name)}</div>
      <div><div class="k">Email</div>${esc(state.me.email)}</div>
      <div><div class="k">Designation</div>${esc(state.me.role)}</div></div>
      <button class="btn primary" style="margin-top:16px" onclick="App.openPw()">🔑 Change password</button>
      </div></div>
      <div class="panel" style="max-width:660px"><h3>Workspace</h3><div class="pb">
      <div class="meta"><div><div class="k">Product</div>Omnicard — Delivery Console</div>
      <div><div class="k">Stack</div>Node + Express · PostgreSQL · Docker</div>
      <div><div class="k">Running on</div>${esc(location.host)}</div><div><div class="k">Signed in as</div>${esc(state.me.name)} (${esc(state.me.role)})</div>
      <div><div class="k">Users</div>${state.users.length}</div><div><div class="k">Projects tracked</div>${state.projects.length}</div></div>
      <p style="color:var(--muted);font-size:13px;margin-top:16px">Data is stored in PostgreSQL and shared by everyone who logs in. Theme colours, logo, roles and fields can all be changed — just ask.</p>
      </div></div>`;
  }

  /* ---------- DRAWER ---------- */
  async function openDrawer(id){ openId=id; const p=state.projects.find(x=>x.id===id);
    document.getElementById('drawerbg').classList.add('show'); document.getElementById('drawer').classList.add('show'); renderDrawer(id);
    if(p&&!p.seen){ try{ await api.post(`/api/projects/${id}/seen`); p.seen=true; render(); }catch(e){} } }
  function closeDrawer(){ openId=null; document.getElementById('drawerbg').classList.remove('show'); document.getElementById('drawer').classList.remove('show'); }
  function renderDrawer(id){
    const p=state.projects.find(x=>x.id===id); if(!p)return; const d=dueInfo(p); const canNote=can('add')||can('edit');
    const links=p.docs.length?p.docs.map(x=>`<div class="docrow"><div class="di">${esc((x.name||'D')[0].toUpperCase())}</div>
      <div class="dn">${esc(x.name||'Document')}<small>${esc(x.url)}</small></div>
      ${x.url?`<a class="btn sm" href="${esc(x.url)}" target="_blank" rel="noopener">Open ↗</a>`:''}</div>`).join(''):'';
    const brdRow=p.brd?`<div class="docrow brd-row"><div class="di brd-di">⬇</div>
      <div class="dn">${esc(p.brd.filename)}<small>Uploaded BRD — stored in the dashboard</small></div>
      <button class="btn sm" onclick="App.downloadBrd(${p.id})">Download</button></div>`:'';
    const fileRows=(p.files||[]).map(f=>`<div class="docrow"><div class="di brd-di">📎</div>
      <div class="dn">${esc(f.filename)}<small>Uploaded document</small></div>
      <button class="btn sm" onclick="App.downloadFile(${f.id})">Download</button></div>`).join('');
    const docs=(brdRow+fileRows+links)||'<div class="no-link">No documents linked yet.</div>';
    const notes=p.notes.length?p.notes.slice().sort((a,b)=>a.ts-b.ts).map(n=>`<div class="note">
      <div class="nh"><span class="av-sm" style="background:${avColor(n.author)};width:22px;height:22px;font-size:10px">${initials(n.author)}</span>
      <b>${esc(n.author)}</b><span>${fmtDT(n.ts)}</span></div><div class="nt">${esc(n.text)}</div></div>`).join(''):'<div class="no-link">No notes yet.</div>';
    const actions=`<div class="dactions">
      ${can('edit')&&p.status!==DONE?`<button class="btn primary sm" onclick="App.markDelivered(${p.id})">✓ Mark on production</button>`:''}
      ${can('edit')?`<button class="btn sm" onclick="App.openReq(${p.id})">✎ Edit deliverable</button>`:''}
      ${can('add')?`<button class="btn sm" onclick="App.duplicate(${p.id})">⧉ Duplicate</button>`:''}</div>`;
    document.getElementById('drawer').innerHTML=`
      <div class="dh"><div class="r1"><div><h2>${esc(p.client||p.title)}</h2><div class="sub">${esc(p.client?p.title:'Client not set yet')}</div></div><button class="x" onclick="App.closeDrawer()">×</button></div>
        <div class="tags"><span class="pill ${SCLASS[p.status]}">${p.status}</span><span class="duechip ${d.cls}">${d.txt}</span>
        <span class="pill wait">${esc(catShort(p.cat))}${catHasApi(p.cat)?' · '+esc(p.integ):''}</span></div>
        ${can('edit')?actions:''}</div>
      <div class="dbody">
        <div class="meta">
          <div><div class="k">Delivery date</div>${fmt(p.due)}${p.rev?' → <b style="color:var(--prog)">'+fmt(p.rev)+'</b>':''} <span class="datekind dk-${p.dueKind}">${esc(p.dueKind||'Tentative')}</span></div>
          <div><div class="k">Owner</div>${esc(p.owner||'Unassigned')}</div>
          <div><div class="k">Creator</div>${esc(p.creator||'—')}</div>
          <div><div class="k">Priority</div>${esc(p.prio)}</div>
          <div><div class="k">Commercial · ${commBadge(p.comm)}</div>${comDisplay(p)}</div>
          ${p.reason?`<div style="grid-column:1/-1"><div class="k">Delay reason</div>${esc(p.reason)}</div>`:''}
        </div>
        ${(p.reqs&&p.reqs.length)?`<div class="sec">Requirements <span class="no-link">(${p.reqs.length})</span></div><ol class="reqlist">${p.reqs.map(r=>{const o=reqNorm(r);const amt=[o.once?money(o.once)+' one-time':'',o.monthly?money(o.monthly)+'/mo':'',o.yearly?money(o.yearly)+'/yr':''].filter(Boolean).join(' · ');return `<li>${esc(o.text)}${amt?` <span class="no-link">— ${amt}</span>`:''}</li>`;}).join('')}</ol>`:(p.desc?`<div class="sec">Requirements</div><div class="reqnote">${esc(p.desc)}</div>`:'')}
        ${can('edit')?`<div class="sec">Quick status <select class="btn sm" onchange="App.setStatus(${p.id},this.value)">${STATUSES.map(s=>`<option ${s===p.status?'selected':''}>${s}</option>`).join('')}</select></div>`:''}
        ${p.folder?`<div class="sec">Mother folder</div><a class="folderlink" href="${esc(p.folder)}" target="_blank" rel="noopener">📁 Open folder in OneDrive ↗</a>`:''}
        <div class="sec">Documents</div><div class="doclist">${docs}</div>
        <div class="sec">Notes &amp; discussion</div><div class="notes">${notes}</div>
        ${canNote?`<div class="addnote"><textarea id="newnote" placeholder="Add a note as ${esc(state.me.name)}…"></textarea>
          <div style="display:flex;justify-content:flex-end"><button class="btn primary sm" onclick="App.addNote(${p.id})">Post note</button></div></div>`
          :'<div class="no-link" style="margin-top:8px">You have view-only access — notes are disabled.</div>'}
      </div>
      <div class="df"><span>${can('delete')?`<button class="btn danger sm" onclick="App.del(${p.id})">Delete</button>`:''}</span></div>`;
  }
  async function mutate(fn,okMsg){ try{ await fn(); await refresh(); render(); if(okMsg)toast(okMsg); }catch(e){ toast(e.message,true); } }
  function setStatus(id,v){ mutate(()=>api.patch(`/api/projects/${id}`,{status:v}),'Status updated'); }
  function markDelivered(id){ mutate(()=>api.patch(`/api/projects/${id}`,{status:DONE}),'Marked on production'); }
  function addNote(id){ const t=document.getElementById('newnote').value.trim(); if(!t)return;
    mutate(()=>api.post(`/api/projects/${id}/notes`,{text:t}),'Note posted'); }
  function del(id){ if(confirm('Move this deliverable to Deleted items? You can restore it later from there.')) mutate(async()=>{await api.del(`/api/projects/${id}`);closeDrawer();},'Moved to Deleted items'); }

  /* ---------- DELETED ITEMS (trash) ---------- */
  function viewDeleted(){
    const items=(state.deleted||[]).slice().sort((a,b)=>new Date(b.deletedAt||0)-new Date(a.deletedAt||0));
    const body=items.length?items.map(p=>`<tr>
      <td><div style="font-weight:650">${esc(p.title||'—')}</div><div class="no-link">${esc(p.client||'Client not set')}</div></td>
      <td><span class="pill">${esc(catShort(p.cat))}</span></td>
      <td class="no-link">${esc(p.status)}</td>
      <td class="no-link">${p.deletedAt?fmtDT(new Date(p.deletedAt).getTime()):'—'}</td>
      <td style="white-space:nowrap">
        <button class="btn sm" onclick="App.restoreDel(${p.id})">↩ Restore</button>
        <button class="btn danger sm" onclick="App.purgeDel(${p.id})">Delete permanently</button></td></tr>`).join('')
      :`<tr><td colspan="5" class="no-link" style="text-align:center;padding:30px">Deleted items is empty. Anything you delete lands here first — nothing is lost until you remove it permanently.</td></tr>`;
    return `<div class="tablecard"><div class="tscroll"><table>
      <thead><tr><th>Deliverable</th><th>Type</th><th>Status</th><th>Deleted</th><th>Actions</th></tr></thead>
      <tbody>${body}</tbody></table></div></div>`;
  }
  function restoreDel(id){ mutate(async()=>{await api.post(`/api/projects/${id}/restore`);},'Deliverable restored'); }
  function purgeDel(id){ if(confirm('Permanently delete this deliverable? This cannot be undone — it will be gone for good, along with its notes and documents.')) mutate(async()=>{await api.del(`/api/projects/${id}/permanent`);},'Permanently deleted'); }

  /* ---------- MODAL: requirement ---------- */
  function openModal(html){document.getElementById('modal').innerHTML=html;document.getElementById('modalbg').classList.add('show');}
  function closeModal(){document.getElementById('modalbg').classList.remove('show');}
  function addDocRow(name,url){const id='d'+(docSeq++);document.getElementById('docedit').insertAdjacentHTML('beforeend',
    `<div class="doceditrow" id="${id}"><input class="nm" placeholder="Name (e.g. BRD)" value="${esc(name||'')}"><input placeholder="https://…" value="${esc(url||'')}"><button onclick="document.getElementById('${id}').remove()">✕</button></div>`);}
  function addReqRow(r){const id='r'+(reqSeq++);const box=document.getElementById('reqedit');if(!box)return;const o=reqNorm(r);box.insertAdjacentHTML('beforeend',
    `<div class="reqrow" id="${id}"><span class="reqnum"></span><input class="rq-txt" placeholder="One requirement, e.g. Nightly sync of approved spends to ERPNext" value="${esc(o.text)}"><input class="rq-amt rq-once" type="number" title="One-time ₹" placeholder="once" value="${o.once||''}"><input class="rq-amt rq-mo" type="number" title="Monthly ₹" placeholder="/mo" value="${o.monthly||''}"><input class="rq-amt rq-yr" type="number" title="Yearly ₹" placeholder="/yr" value="${o.yearly||''}"><button type="button" title="Remove" onclick="document.getElementById('${id}').remove()">✕</button></div>`);
    const inp=box.lastElementChild.querySelector('input.rq-txt');if(inp&&r==null)inp.focus();}
  function duplicate(id){
    if(!can('add'))return;
    const s=state.projects.find(x=>x.id===id); if(!s)return;
    const seed={client:s.client,owner:s.owner,title:(s.title||'')+' (copy)',cat:s.cat,integ:s.integ,desc:s.desc,
      prio:s.prio,amount:s.amount,amountMonthly:s.amountMonthly,amountYearly:s.amountYearly,comm:s.comm,
      due:s.due,dueKind:s.dueKind,status:s.status,rev:s.rev,reason:s.reason,folder:s.folder,creator:s.creator,
      reqs:(s.reqs||[]).map(r=>reqNorm(r)),docs:(s.docs||[]).map(d=>({name:d.name,url:d.url})),files:[],brd:null};
    openReq(null,seed);
  }
  function openReq(id, seed){
    const isEdit = id!=null;
    if(!isEdit&&!can('add'))return; if(isEdit&&!can('edit'))return;
    closeDrawer(); pendingBrd=null; const p=isEdit?state.projects.find(x=>x.id===id):(seed||null);
    const ownerOpts='<option value="">— unassigned —</option>'+state.users.map(u=>`<option ${(p?p.owner===u.name:(can('ownonly')&&state.me&&state.me.name===u.name))?'selected':''}>${esc(u.name)}</option>`).join('');
    const creatorOpts=state.users.map(u=>`<option ${p&&p.creator===u.name?'selected':''}>${esc(u.name)}</option>`).join('');
    const clientOpts=[...new Set(state.projects.map(x=>x.client).filter(Boolean))].sort().map(c=>`<option value="${esc(c)}"></option>`).join('');
    const sel=(arr,v)=>arr.map(o=>`<option ${o===v?'selected':''}>${o}</option>`).join('');
    const brdHint=p&&p.brd?('Current file: '+esc(p.brd.filename)+' — upload a new one to replace it.')
      :'Upload the BRD and I\u2019ll auto-capture the customer, requirement, type, delivery date and amount below.';
    openModal(`<div class="mhead"><h2>${isEdit?'Edit Deliverable':(seed?'Duplicate → New Deliverable':'New Deliverable')}</h2><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="mbody">
        <div class="field full brd-box">
          <label>⚡ Auto-fill from BRD <span class="no-link">(PDF or Word .docx — optional)</span></label>
          <div class="brd-drop">
            <input type="file" id="f_brd" accept=".pdf,.docx" onchange="App.extractBrd()">
            <div id="brdStatus" class="brd-status">${brdHint}</div>
          </div>
        </div>
        <div class="field"><label>Customer</label><input id="f_client" list="clientList" autocomplete="off" value="${esc(p?.client||'')}" placeholder="Start typing — existing clients suggest"><datalist id="clientList">${clientOpts}</datalist></div>
        <div class="field"><label>Owner (tech)</label><select id="f_owner">${ownerOpts}</select></div>
        ${(p&&can('manage'))?`<div class="field"><label>Creator <span class="no-link">(who created this lead)</span></label><select id="f_creator">${creatorOpts}</select></div>`:''}
        <div class="field full"><label>Deliverable name * <span class="no-link">(only this is required — save and finish later)</span></label><input id="f_title" value="${esc(p?.title||'')}" placeholder="e.g. ERPNext integration for Acme"></div>
        <div class="field full"><label>Requirements <span class="no-link">(one line each — add a commercial per requirement; the deliverable total below is their sum)</span></label>
          <div class="reqhead"><span class="rh-txt">Requirement</span><span class="rh-amt">One-time</span><span class="rh-amt">Monthly</span><span class="rh-amt">Yearly</span><span class="rh-x"></span></div>
          <div class="reqedit" id="reqedit"></div>
          <button class="linklike" type="button" onclick="App.addReqRow()">+ Add requirement</button></div>
        <div class="field"><label>Type *</label><select id="f_cat" onchange="App.toggleInteg()">${sel(CATS,p?.cat||'Customization')}</select></div>
        <div class="field" id="integwrap"><label>Integration with</label><select id="f_integ">${sel(['ERPNext','Zoho Books','Tally','SAP','Other'],p?.integ||'ERPNext')}</select></div>
        <div class="field"><label>Priority</label><select id="f_prio">${sel(['High','Medium','Low'],p?.prio||'Medium')}</select></div>
        <div class="field"><label>Delivery date</label><input id="f_due" type="date" value="${p?.due||''}"></div>
        <div class="field"><label>Date status</label><select id="f_duekind">${sel(['Tentative','Finalized'],p?.dueKind||'Tentative')}</select></div>
        <div class="field"><label>Status</label><select id="f_status">${sel(STATUSES,p?.status||'Initial discussion')}</select></div>
        <div class="field"><label>Revised date</label><input id="f_rev" type="date" value="${p?.rev||''}"></div>
        <div class="field full"><label>Deliverable commercial total <span class="no-link">(auto-summed from the requirements above when those have amounts; otherwise enter the total here — at least one required)</span></label>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
            <div><span class="no-link" style="display:block;font-size:11px;margin-bottom:3px">One-time (₹)</span><input id="f_amount" type="number" value="${p?.amount||''}" placeholder="150000"></div>
            <div><span class="no-link" style="display:block;font-size:11px;margin-bottom:3px">Monthly (₹/mo)</span><input id="f_amount_m" type="number" value="${p?.amountMonthly||''}" placeholder="0"></div>
            <div><span class="no-link" style="display:block;font-size:11px;margin-bottom:3px">Yearly (₹/yr)</span><input id="f_amount_y" type="number" value="${p?.amountYearly||''}" placeholder="0"></div>
          </div></div>
        <div class="field"><label>Commercial status <span class="no-link">(Not quoted = Tentative · Signed off/Invoiced/Paid = Final)</span></label><select id="f_comm">${sel(['Not quoted yet','Quoted','Signed off','Invoiced','Paid'],p?.comm||'Not quoted yet')}</select></div>
        <div class="field full"><label>Delay reason (if revised)</label><input id="f_reason" value="${esc(p?.reason||'')}" placeholder="optional"></div>
        <div class="field full"><label>📁 Mother folder <span class="no-link">(OneDrive link — where all documents live, optional)</span></label><input id="f_folder" value="${esc(p?.folder||'')}" placeholder="https://onedrive.…/this-client-folder"></div>
        <div class="field full"><label>Documents</label>
          <div class="uploadedit" id="uploadedit"></div>
          <input type="file" id="docfile" style="display:none" onchange="App.uploadDoc()">
          <div class="docbtns"><button class="linklike" onclick="document.getElementById('docfile').click()">⬆ Upload from PC</button>
            <button class="linklike" onclick="App.addDocRow()">+ Add link instead</button></div>
          <div class="docedit" id="docedit"></div></div>
        <div class="field full"><label>Add a note <span class="no-link">(optional — posts to the discussion thread)</span></label><textarea id="f_note" placeholder="e.g. Discussed scope with client on call…"></textarea></div>
      </div>
      <div class="mfoot"><button class="btn" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.saveReq('${isEdit?id:''}')">Save</button></div>`);
    if(p&&p.reqs&&p.reqs.length)p.reqs.forEach(t=>addReqRow(t)); else addReqRow('');
    if(p&&p.docs.length)p.docs.forEach(d=>addDocRow(d.name,d.url));
    if(p&&p.files)p.files.forEach(f=>addUploadRow(f.id,f.filename));
    toggleInteg();
  }
  function toggleInteg(){const w=document.getElementById('integwrap');if(w)w.style.display=catHasApi(document.getElementById('f_cat').value)?'flex':'none';}
  function saveReq(id){
    const g=i=>document.getElementById(i).value.trim();
    if(!g('f_title')){toast('Deliverable name is required — the rest you can fill in later.',true);document.getElementById('f_title').focus();return;}
    const docs=[...document.querySelectorAll('#docedit .doceditrow')].map(r=>{const i=r.querySelectorAll('input');return{name:i[0].value.trim(),url:i[1].value.trim()};}).filter(d=>d.name||d.url);
    const reqs=[...document.querySelectorAll('#reqedit .reqrow')].map(row=>({
      text:(row.querySelector('.rq-txt')?.value||'').trim(),
      once:+(row.querySelector('.rq-once')?.value)||0,
      monthly:+(row.querySelector('.rq-mo')?.value)||0,
      yearly:+(row.querySelector('.rq-yr')?.value)||0
    })).filter(r=>r.text);
    // If any requirement carries a commercial, the deliverable total = sum of the requirements; else use the manual total fields.
    const reqMoney=reqs.some(r=>r.once||r.monthly||r.yearly);
    const amtOnce=reqMoney?reqs.reduce((s,r)=>s+r.once,0):(+g('f_amount')||0);
    const amtMo=reqMoney?reqs.reduce((s,r)=>s+r.monthly,0):(+g('f_amount_m')||0);
    const amtYr=reqMoney?reqs.reduce((s,r)=>s+r.yearly,0):(+g('f_amount_y')||0);
    if(!(amtOnce||amtMo||amtYr)){toast('Enter at least one commercial amount — on a requirement above, or in the deliverable total (even if tentative).',true);document.getElementById('f_amount').focus();return;}
    const uploadIds=[...document.querySelectorAll('#uploadedit .uprow')].map(r=>+r.dataset.fid).filter(Boolean);
    const note=(document.getElementById('f_note')?document.getElementById('f_note').value.trim():'');
    const body={client:g('f_client'),owner:g('f_owner'),title:g('f_title'),reqs,cat:g('f_cat'),folder:g('f_folder'),
      integ:g('f_integ'),prio:g('f_prio'),due:g('f_due'),dueKind:g('f_duekind'),status:g('f_status'),rev:g('f_rev'),amount:amtOnce,amountMonthly:amtMo,amountYearly:amtYr,comm:g('f_comm'),reason:g('f_reason'),docs,uploadIds};
    const cr=document.getElementById('f_creator'); if(cr&&cr.value)body.creator=cr.value;
    if(pendingBrd&&pendingBrd.fileId)body.brdFileId=pendingBrd.fileId;
    mutate(async()=>{ let pid=id;
      if(id)await api.put(`/api/projects/${id}`,body); else {const saved=await api.post('/api/projects',body); pid=saved.id;}
      if(note&&pid)await api.post(`/api/projects/${pid}/notes`,{text:note});
      pendingBrd=null; closeModal(); if(route==='overview')route='requirements'; },'Saved');
  }
  async function extractBrd(){
    const inp=document.getElementById('f_brd'); const file=inp&&inp.files&&inp.files[0]; if(!file)return;
    const st=document.getElementById('brdStatus'); st.className='brd-status loading'; st.textContent='Reading '+file.name+' …';
    const fd=new FormData(); fd.append('file',file);
    try{
      const r=await fetch('/api/extract',{method:'POST',headers:api.token?{Authorization:'Bearer '+api.token}:{},body:fd});
      const data=await r.json().catch(()=>({})); if(!r.ok)throw new Error(data.error||'Upload failed');
      pendingBrd={fileId:data.fileId,filename:data.filename};
      const f=data.fields||{};
      const setv=(id,v)=>{const el=document.getElementById(id); if(el&&v!=null&&v!=='')el.value=v;};
      setv('f_client',f.client); setv('f_title',f.title);
      if(f.desc){const fr=document.querySelector('#reqedit .reqrow .rq-txt'); if(fr&&!fr.value)fr.value=f.desc; else if(!fr)addReqRow(f.desc);}
      if(Array.isArray(f.reqs))f.reqs.forEach(t=>{if(t)addReqRow(t);});
      if(f.cat){const c=document.getElementById('f_cat'); if(c){c.value=f.cat; toggleInteg();}}
      if(catHasApi(f.cat))setv('f_integ',f.integ);
      setv('f_prio',f.prio); setv('f_due',f.due); setv('f_amount',f.amount);
      if(f.comm){const cm=document.getElementById('f_comm'); if(cm)cm.value=f.comm;}
      const keys=['client','title','desc','due','amount']; let filled=keys.filter(k=>f[k]!==''&&f[k]!=null).length;
      if(catHasApi(f.cat)&&f.integ)filled++;
      if(data.note){ st.className='brd-status warn'; st.textContent=data.note; }
      else{ st.className='brd-status ok'; st.textContent='✓ Captured from '+esc(data.filename)+' — '+filled+' field'+(filled!==1?'s':'')+' filled in. Please review everything below before saving.'; }
    }catch(e){ st.className='brd-status err'; st.textContent=e.message; pendingBrd=null; }
  }
  async function downloadBrd(id){
    try{
      const r=await fetch(`/api/projects/${id}/brd`,{headers:api.token?{Authorization:'Bearer '+api.token}:{}});
      if(!r.ok)throw new Error('Download failed');
      const blob=await r.blob(); const cd=r.headers.get('Content-Disposition')||''; const m=cd.match(/filename="(.+?)"/);
      const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=m?m[1]:'brd';
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    }catch(e){ toast(e.message,true); }
  }

  function addUploadRow(fid,filename){
    const row=document.createElement('div'); row.className='doceditrow uprow'; row.dataset.fid=fid;
    row.innerHTML=`<span class="upname">📎 ${esc(filename)}</span><button type="button" title="Remove" onclick="App.removeUpload(this,${fid})">✕</button>`;
    document.getElementById('uploadedit').appendChild(row);
  }
  async function uploadDoc(){
    const inp=document.getElementById('docfile'); const file=inp&&inp.files&&inp.files[0]; if(!file)return;
    const fd=new FormData(); fd.append('file',file);
    try{
      const r=await fetch('/api/upload',{method:'POST',headers:api.token?{Authorization:'Bearer '+api.token}:{},body:fd});
      const data=await r.json().catch(()=>({})); if(!r.ok)throw new Error(data.error||'Upload failed');
      addUploadRow(data.fileId,data.filename); toast('File uploaded');
    }catch(e){ toast(e.message,true); }
    inp.value='';
  }
  async function removeUpload(btn,id){ try{ await api.del('/api/files/'+id); }catch(e){} const row=btn.closest('.doceditrow'); if(row)row.remove(); }
  async function downloadFile(id){
    try{
      const r=await fetch('/api/files/'+id,{headers:api.token?{Authorization:'Bearer '+api.token}:{}});
      if(!r.ok)throw new Error('Download failed');
      const blob=await r.blob(); const cd=r.headers.get('Content-Disposition')||''; const m=cd.match(/filename="(.+?)"/);
      const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=m?m[1]:'file';
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    }catch(e){ toast(e.message,true); }
  }

  /* ---------- MODAL: user ---------- */
  function openUser(id){
    if(!can('manage'))return; const u=id?state.users.find(x=>x.id==id):null;
    const roleSet=[...new Set([...Object.keys(ROLE_DEFAULTS),...state.users.map(x=>x.role)])].filter(Boolean);
    const roleOpts=roleSet.map(r=>`<option value="${esc(r)}"></option>`).join('');
    const perms=u?u.perms:{view:1,add:1,edit:1,delete:0,manage:0};
    const toggles=PERMS.map(p=>`<div class="perm-tog ${perms[p[0]]?'on':''}" data-perm="${p[0]}" onclick="this.classList.toggle('on')">${p[1]}</div>`).join('');
    openModal(`<div class="mhead"><h2>${u?'Edit User':'Add User'}</h2><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="mbody">
        <div class="field"><label>Name *</label><input id="u_name" value="${esc(u?.name||'')}" placeholder="Full name"></div>
        <div class="field"><label>Email *</label><input id="u_email" value="${esc(u?.email||'')}" placeholder="name@omnicard.app"></div>
        <div class="field"><label>Designation / Role <span class="no-link">(pick one or type a new one)</span></label>
          <input id="u_role" list="rolelist" value="${esc(u?.role||'')}" placeholder="e.g. CTO, Product Head, Developer…" oninput="App.rolePreset()" autocomplete="off">
          <datalist id="rolelist">${roleOpts}</datalist></div>
        <div class="field"><label>Status</label><select id="u_active"><option ${u&&!u.active?'':'selected'}>Active</option><option ${u&&!u.active?'selected':''}>Disabled</option></select></div>
        ${!u
          ? `<div class="field full"><label>Temporary password <span class="no-link">(share this with the new user)</span></label><input id="u_pw" value="omnicard@123"></div>`
          : `<div class="field full"><label>Reset password <span class="no-link">(leave blank to keep current)</span></label><input id="u_pw" type="password" placeholder="Set a new password for this user"></div>`}
        <div class="field full"><label>Permissions <span class="no-link">(role sets defaults — adjust individually)</span></label><div class="perm-matrix" id="permMatrix">${toggles}</div></div>
      </div>
      <div class="mfoot">${u&&u.id!=state.me.id?`<button class="btn danger" onclick="App.delUser('${u.id}')">Remove</button>`:'<span></span>'}
        <div style="display:flex;gap:10px"><button class="btn" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.saveUser('${u?u.id:''}')">Save</button></div></div>`);
  }
  function rolePreset(){const r=document.getElementById('u_role').value,def=ROLE_DEFAULTS[r];
    if(!def)return; // custom designation: keep the permissions the admin has toggled
    document.querySelectorAll('#permMatrix .perm-tog').forEach(t=>t.classList.toggle('on',!!def[t.dataset.perm]));}
  function saveUser(id){
    const name=document.getElementById('u_name').value.trim(),email=document.getElementById('u_email').value.trim();
    if(!name||!email){toast('Name and email are required.',true);return;}
    const role=document.getElementById('u_role').value,active=document.getElementById('u_active').value==='Active';
    const perms={};document.querySelectorAll('#permMatrix .perm-tog').forEach(t=>perms[t.dataset.perm]=t.classList.contains('on')?1:0);
    // "own-only" visibility (Sales) isn't a toggle — carry it from the role's defaults.
    perms.ownonly=(ROLE_DEFAULTS[role]&&ROLE_DEFAULTS[role].ownonly)?1:0;
    const body={name,email,role,active,perms}; const pwEl=document.getElementById('u_pw'); if(pwEl)body.password=pwEl.value;
    mutate(async()=>{ if(id)await api.put(`/api/users/${id}`,body); else await api.post('/api/users',body); closeModal(); },'User saved');
  }
  function delUser(id){ if(confirm('Remove this user?')) mutate(async()=>{await api.del(`/api/users/${id}`);closeModal();},'User removed'); }

  /* ---------- change my password ---------- */
  function openPw(){
    openModal(`<div class="mhead"><h2>Change password</h2><button class="x" onclick="App.closeModal()">×</button></div>
      <div class="mbody">
        <div class="field full"><label>Current password</label><input id="pw_cur" type="password" placeholder="Your current password"></div>
        <div class="field full"><label>New password <span class="no-link">(at least 6 characters)</span></label><input id="pw_new" type="password" placeholder="New password"></div>
        <div class="field full"><label>Confirm new password</label><input id="pw_new2" type="password" placeholder="Repeat new password"></div>
      </div>
      <div class="mfoot"><span></span><div style="display:flex;gap:10px"><button class="btn" onclick="App.closeModal()">Cancel</button><button class="btn primary" onclick="App.savePw()">Update password</button></div></div>`);
  }
  function savePw(){
    const cur=document.getElementById('pw_cur').value, nw=document.getElementById('pw_new').value, nw2=document.getElementById('pw_new2').value;
    if(nw.length<6){toast('New password must be at least 6 characters.',true);return;}
    if(nw!==nw2){toast('New passwords do not match.',true);return;}
    mutate(async()=>{ await api.post('/api/me/password',{current:cur,next:nw}); closeModal(); },'Password updated — use it next sign-in');
  }

  /* ---------- wire up ---------- */
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeModal();closeDrawer();}});
  // Modal/drawer only close via the ✕ or Cancel button (or Esc) — not by clicking the background.
  document.querySelectorAll('.nav-item').forEach(n=>n.addEventListener('click',()=>go(n.dataset.route)));
  boot();

  return {login,logout,go,onSearch,openDrawer,closeDrawer,setStatus,markDelivered,addNote,del,
    openReq,duplicate,closeModal,addDocRow,addReqRow,toggleInteg,saveReq,extractBrd,downloadBrd,uploadDoc,removeUpload,downloadFile,setBoard,setOwnerFilter,setScope,openUser,rolePreset,saveUser,delUser,openPw,savePw,restoreDel,purgeDel};
})();
