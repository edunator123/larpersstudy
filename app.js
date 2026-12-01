(function(){
'use strict';

/* ---------- small helpers ---------- */
function h(tag, attrs){
  var el = document.createElement(tag), k, v;
  if (attrs) for (k in attrs){
    v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.slice(0,2) === 'on') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
  return el;
}
function append(el, kid){
  if (kid == null || kid === false) return;
  if (Array.isArray(kid)) { kid.forEach(function(x){ append(el, x); }); return; }
  el.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
}
function pad(n){ return String(n).padStart(2,'0'); }
function ymd(d){ return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function startOfDay(d){ return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d,n){ return new Date(d.getFullYear(), d.getMonth(), d.getDate()+n); }
function monday(d){ return addDays(d, -((d.getDay()+6)%7)); }
function dayKey(d){ return 'd-'+ymd(d); }
function weekKey(d){ return 'w-'+ymd(monday(d)); }
function parseKey(k){ var p = String(k).slice(2).split('-').map(Number); return new Date(p[0], (p[1]||1)-1, p[2]||1); }
function today(){ return startOfDay(new Date()); }
function sameDay(a,b){ return ymd(a) === ymd(b); }
var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
var DOW = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function md(d){ return MON[d.getMonth()]+' '+d.getDate(); }
function hourLabel(n){ return (n%12||12)+' '+(n<12?'AM':'PM'); }
function listNames(names){
  if (names.length <= 1) return names.join('');
  return names.slice(0,-1).join(', ')+' and '+names[names.length-1];
}
function str(v, max){ return (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max); }
var LS = {
  get:function(k){ try { return localStorage.getItem('oth.'+k); } catch(e){ return null; } },
  set:function(k,v){ try { localStorage.setItem('oth.'+k, v); } catch(e){} },
  del:function(k){ try { localStorage.removeItem('oth.'+k); } catch(e){} }
};

/* ---------- state ---------- */
var CFG = window.OTH_CONFIG || {};
var S = {
  sb:null, chan:null,
  code:LS.get('code'), token:LS.get('token'), group:null,
  status:'loading',          // loading | live | offline | nocode | badcode
  members:[], goals:[], reacts:[], checkins:[],
  loaded:false, me:null,
  view:'week', cursor:today(),
  allHours:false, renaming:false, confirmRemove:null, confirmLeave:false, showKey:false,
  toast:null, nowHour:new Date().getHours()
};
var app = document.getElementById('app');
var busy = new Set();
var toastTimer = 0, raf = 0, lastSig = null, loading = false, dirty = false;

/* ---------- example board, shown only until the first person joins ---------- */
function exampleCtx(){
  var t = today(), wk = weekKey(t), dk = dayKey(t), now = new Date().getHours();
  var hrs = [Math.max(6, now-2), Math.max(7, now-1), Math.min(22, now+1)];
  function g(id, owner, horizon, text, done, hour){
    return {id:id, owner:owner, horizon:horizon, week:wk, period:horizon==='week'?wk:dk, hour:hour==null?null:hour, text:text, done:done, createdAt:+id.slice(1)};
  }
  return {
    example:true, me:null,
    members:[{id:'a',name:'Alex',joinedAt:1},{id:'b',name:'Sam',joinedAt:2},{id:'c',name:'Jordan',joinedAt:3}],
    goals:[
      g('g1','a','week','Finish the econ problem set',true), g('g2','a','week','Gym three times',false), g('g3','a','week','Send five internship emails',false),
      g('g4','b','week','Outline the history paper',true), g('g5','b','week','Read two chapters of stats',true),
      g('g6','a','day','Email the TA about office hours',true), g('g7','a','day','Run two miles',false),
      g('g8','b','day','Draft the paper intro',false), g('g9','c','day','Laundry',true),
      g('g10','a','hour','Lecture notes cleanup',true,hrs[0]), g('g11','a','hour','Library: stats review',false,hrs[2]),
      g('g12','b','hour','Gym',true,hrs[1]), g('g13','c','hour','Group project call',false,hrs[2])
    ],
    reacts:[{goal:'g2',from:'b',kind:'nudge'},{goal:'g4',from:'a',kind:'props'}],
    checkins:[
      {id:'c1',from:'b',text:'Paper outline is done. Starting the intro tonight.',at:Date.now()-36e5},
      {id:'c2',from:'a',text:'Behind on the gym. Going tomorrow at 8, hold me to it.',at:Date.now()-2*36e5}
    ]
  };
}
function useExample(){
  if (S.status === 'nocode' || S.status === 'badcode') return true;
  return S.loaded && S.members.length === 0;
}
function ctx(){
  if (useExample()) return exampleCtx();
  return {example:false, me:S.me, members:S.members, goals:S.goals, reacts:S.reacts, checkins:S.checkins};
}
function canAct(c){ return !c.example && !!S.me; }
function isOwner(){ return !!(S.me && S.group && S.group.owner === S.me.id); }
function nameOf(c, id){
  for (var i=0;i<c.members.length;i++) if (c.members[i].id === id) return c.members[i].name || 'Someone';
  return 'Someone';
}

/* ---------- data ---------- */
function toast(msg){
  S.toast = msg; clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ S.toast = null; render(); }, 5000);
  render();
}
function setCode(code){ S.code = code; LS.set('code', code); }
function setToken(tok){ S.token = tok; if (tok) LS.set('token', tok); else LS.del('token'); }
function applyBoard(b){
  S.group = b.group || null;
  S.members = (b.members || []).map(function(m){ return {id:str(m.id,80), name:str(m.name,24).trim() || 'Someone', joinedAt:Number(m.joinedAt)||0}; });
  S.goals = (b.goals || []).map(function(x){
    var hz = x.horizon === 'day' || x.horizon === 'hour' ? x.horizon : 'week', hr = Number(x.hour);
    return {id:str(x.id,80), owner:str(x.owner,80), horizon:hz, week:str(x.week,20), period:str(x.period,20),
      hour: hz === 'hour' && hr >= 0 && hr <= 23 ? Math.floor(hr) : null,
      text:str(x.text,200), done:x.done === true, createdAt:Number(x.createdAt)||0};
  });
  S.reacts = (b.reacts || []).map(function(r){ return {goal:str(r.goal,80), from:str(r.from,80), kind:r.kind === 'props' ? 'props' : 'nudge'}; });
  S.checkins = (b.checkins || []).map(function(c){ return {id:str(c.id,80), from:str(c.from,80), text:str(c.text,500), at:Number(c.at)||0}; });
  S.me = null;
  if (b.me) for (var i=0;i<S.members.length;i++) if (S.members[i].id === b.me) S.me = S.members[i];
  if (!S.me && S.token) setToken(null);          // this device was removed from the board
}
function load(){
  if (!S.sb || !S.code) return Promise.resolve();
  if (loading){ dirty = true; return Promise.resolve(); }
  loading = true;
  var wk = weekKey(S.cursor), tok = S.token || null;
  function done(res){
    loading = false;
    var err = res && res.error;
    if (err){
      if (/bad_code/.test(err.message || '')) S.status = 'badcode';
      else if (S.status !== 'badcode') S.status = 'offline';
      render();
    } else if (wk !== weekKey(S.cursor) || tok !== (S.token || null)){
      dirty = true;                               // answer is for an older week or sign-in; ask again
    } else {
      var sig = JSON.stringify(res.data);
      var changed = sig !== lastSig || S.status !== 'live' || !S.loaded;
      if (sig !== lastSig){ lastSig = sig; applyBoard(res.data || {}); }
      S.status = 'live'; S.loaded = true;
      subscribe();
      if (changed) render();
    }
    if (dirty){ dirty = false; return load(); }
  }
  return Promise.resolve(S.sb.rpc('oth_board', {p_code:S.code, p_week:wk, p_token:tok}))
    .then(done, function(e){ return done({error:e || {}}); });
}
function subscribe(){
  if (S.chan || !S.group || !S.sb.channel) return;
  try {
    S.chan = S.sb.channel('oth:'+S.group.id).on('broadcast', {event:'changed'}, function(){ load(); }).subscribe();
  } catch(e){ S.chan = null; }
}
function explain(err){
  var m = (err && err.message) || '';
  if (/not_member/.test(m)){ setToken(null); return 'This device is no longer on the board. Join again to keep going.'; }
  if (/board_full/.test(m)) return 'This board is full (30 people).';
  if (/too_many/.test(m)) return 'That is the limit for one week. Delete something to add more.';
  if (/bad_code/.test(m)) return 'That invite link does not match a board.';
  if (/forbidden/.test(m)) return 'You can only change your own goals.';
  return "That didn't save. Check your connection and try again.";
}
function call(fn, args){
  return Promise.resolve(S.sb.rpc(fn, args)).then(function(res){
    if (res && res.error){ toast(explain(res.error)); return null; }
    return res && res.data != null ? res.data : true;
  }, function(e){ toast(explain(e)); return null; }).then(function(r){
    lastSig = null; load();
    if (r != null && S.chan){ try { S.chan.send({type:'broadcast', event:'changed', payload:{}}); } catch(e){} }   // tell friends' screens to refresh
    return r;
  });
}
function once(key, fn){
  if (busy.has(key)) return Promise.resolve(null);
  busy.add(key);
  return fn().then(function(r){ busy.delete(key); return r; }, function(){ busy.delete(key); return null; });
}

/* ---------- actions ---------- */
function join(name){
  name = name.trim().slice(0,24);
  if (!name || !S.code) return;
  once('join', function(){
    return call('oth_join', {p_code:S.code, p_name:name}).then(function(r){
      if (r && r.token){ setToken(r.token); lastSig = null; return load(); }
    });
  });
}
function rename(name){
  name = name.trim().slice(0,24);
  S.renaming = false;
  if (!name || !S.me || name === S.me.name){ render(); return; }
  S.me.name = name; lastSig = null;
  once('me', function(){ return call('oth_rename', {p_token:S.token, p_name:name}); });
  render();
}
function removeMember(m){
  S.confirmRemove = null;
  once('m:'+m.id, function(){ return call('oth_remove_member', {p_token:S.token, p_member:m.id}); });
  render();
}
function leave(){
  S.confirmLeave = false; S.showKey = false;
  if (!S.me) return;
  var id = S.me.id, tok = S.token;
  once('me', function(){ return call('oth_remove_member', {p_token:tok, p_member:id}); });
  render();
}
function addGoal(horizon, text, hour){
  text = text.trim().slice(0,200);
  if (!text || !S.me) return;
  var wk = weekKey(S.cursor);
  call('oth_add_goal', {p_token:S.token, p_horizon:horizon, p_week:wk, p_period:horizon === 'week' ? wk : dayKey(S.cursor),
    p_hour:horizon === 'hour' ? hour : null, p_text:text});
}
function toggleGoal(g){
  once('g:'+g.id, function(){
    var done = !g.done;
    S.goals.forEach(function(x){ if (x.id === g.id) x.done = done; });
    lastSig = null; render();
    return call('oth_set_done', {p_token:S.token, p_goal:g.id, p_done:done});
  });
}
function deleteGoal(g){
  once('g:'+g.id, function(){
    S.goals = S.goals.filter(function(x){ return x.id !== g.id; });
    lastSig = null; render();
    return call('oth_delete_goal', {p_token:S.token, p_goal:g.id});
  });
}
function react(g, kind){
  if (!S.me) return;
  var me = S.me.id;
  once('r:'+g.id, function(){
    var had = S.reacts.some(function(r){ return r.goal === g.id && r.from === me; });
    S.reacts = S.reacts.filter(function(r){ return !(r.goal === g.id && r.from === me); });
    if (!had) S.reacts.push({goal:g.id, from:me, kind:kind});
    lastSig = null; render();
    return call('oth_react', {p_token:S.token, p_goal:g.id, p_kind:kind});
  });
}
function postCheckin(text){
  text = text.trim().slice(0,500);
  if (!text || !S.me) return;
  call('oth_checkin', {p_token:S.token, p_week:weekKey(S.cursor), p_text:text});
}
function deleteCheckin(c){
  once('c:'+c.id, function(){
    S.checkins = S.checkins.filter(function(x){ return x.id !== c.id; });
    lastSig = null; render();
    return call('oth_delete_checkin', {p_token:S.token, p_id:c.id});
  });
}
function moveCursor(d){
  var before = weekKey(S.cursor);
  S.cursor = startOfDay(d);
  if (weekKey(S.cursor) !== before){ S.goals = []; S.reacts = []; S.checkins = []; lastSig = null; load(); }
  render();
}
function baseUrl(){ return location.origin + location.pathname; }
function inviteLink(){ return baseUrl()+'#join='+S.code; }
function keyLink(){ return baseUrl()+'#key='+S.code+'.'+S.token; }
function copy(text, okMsg){
  function fallback(){ toast('Copy did not work here. Select the link and copy it by hand.'); }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function(){ toast(okMsg); }, fallback);
    else fallback();
  } catch(e){ fallback(); }
}
function useInvite(raw){
  raw = (raw || '').trim();
  var m = /key=([A-Za-z0-9]{16,64})\.([A-Za-z0-9]{32,128})/.exec(raw);
  if (m){ setCode(m[1]); setToken(m[2]); }
  else {
    m = /join=([A-Za-z0-9]{16,64})/.exec(raw) || /^([A-Za-z0-9]{16,64})$/.exec(raw);
    if (!m){ toast('That does not look like an invite link. Paste the whole link your friend sent.'); return; }
    if (m[1] !== S.code){ setCode(m[1]); setToken(null); }
  }
  S.status = 'loading'; S.loaded = false; lastSig = null;
  if (S.chan && S.sb.removeChannel){ try { S.sb.removeChannel(S.chan); } catch(e){} }
  S.chan = null;
  load(); render();
}

/* ---------- derived ---------- */
function goalsFor(c, mid, view){
  var wk = weekKey(S.cursor), dk = dayKey(S.cursor);
  return c.goals.filter(function(g){
    if (g.owner !== mid) return false;
    if (view === 'week') return g.horizon === 'week' && g.period === wk;
    if (view === 'day') return g.horizon === 'day' && g.period === dk;
    return g.horizon === 'hour' && g.period === dk;
  }).sort(function(a,b){
    return view === 'hours' ? (a.hour-b.hour) || (a.createdAt-b.createdAt) : a.createdAt-b.createdAt;
  });
}
function periodEnd(g){
  var d = parseKey(g.period);
  if (g.horizon === 'week') return addDays(d,7).getTime();
  if (g.horizon === 'day') return addDays(d,1).getTime();
  return d.getTime() + ((g.hour||0)+1)*36e5;
}
function isLate(g){ return !g.done && Date.now() >= periodEnd(g); }
function orderedMembers(c){
  var ms = c.members.slice();
  if (c.me) ms.sort(function(a,b){ return (b.id === c.me.id) - (a.id === c.me.id); });
  return ms;
}

/* ---------- views ---------- */
function mastEl(c){
  var pill;
  if (S.status === 'nocode' || S.status === 'badcode') pill = ['', 'Preview'];
  else if (S.status === 'offline') pill = ['bad', 'Offline'];
  else if (S.status === 'loading') pill = ['', 'Connecting'];
  else pill = ['live', 'Live'];
  var who = h('div', {class:'who'}, h('span', {class:'pill '+pill[0]}, h('i'), pill[1]));
  if (!c.example && S.me){
    if (S.renaming){
      who.appendChild(h('form', {class:'rename', onsubmit:function(e){ e.preventDefault(); rename(e.target.elements[0].value); }},
        h('label', {class:'sr', for:'rename-name', text:'Your name'}),
        h('input', {id:'rename-name', 'data-keep':true, maxlength:'24', value:S.me.name, autocomplete:'off'}),
        h('button', {type:'submit', text:'Save'})));
    } else {
      who.appendChild(h('button', {type:'button', class:'mebtn', title:'Change your name', onclick:function(){ S.renaming = true; render(); }}, 'You are '+S.me.name));
    }
  }
  return h('header', {class:'mast'}, h('div', {class:'wrap'},
    h('div', null, h('h1', {class:'mark', text:'On the Hook'}), h('p', {class:'tag', text:'Say it. Do it. Get checked.'})),
    who));
}
function gateEl(){
  var bad = S.status === 'badcode';
  return h('section', {class:'gate', 'aria-labelledby':'gate-h'},
    h('h2', {id:'gate-h', text:bad ? 'That link did not work' : 'You need an invite'}),
    h('p', {text:bad ? 'The invite link does not match a board. Ask your friend to send it again, then paste it here.'
      : 'On the Hook is a private board for a group of friends. Ask a friend on the board for the invite link, then open it or paste it here. Below is an example of what a board looks like.'}),
    h('form', {onsubmit:function(e){ e.preventDefault(); useInvite(document.getElementById('gate-link').value); }},
      h('div', {class:'field'}, h('label', {for:'gate-link', text:'Invite link'}),
        h('input', {id:'gate-link', class:'inp', 'data-keep':true, autocomplete:'off', placeholder:'Paste the link here'})),
      h('button', {type:'submit', class:'btn', text:'Open the board'})));
}
function noticeEl(){
  if (S.status === 'offline') return h('p', {class:'notice bad', text:S.loaded ? 'Lost the connection. What you see may be out of date. Still trying.' : "Can't reach the board. Check your connection. Still trying."});
  return null;
}
function joinEl(){
  return h('section', {class:'join', 'aria-labelledby':'join-h'},
    h('h2', {id:'join-h', text:'Put your name on the board'}),
    h('p', {text:'Everyone who joins gets a card. You set your goals for the week, the day, or the hour. Your friends see them, nudge you when you stall, and see every one you check off.'}),
    h('form', {onsubmit:function(e){ e.preventDefault(); join(document.getElementById('join-name').value); }},
      h('div', {class:'field'}, h('label', {for:'join-name', text:'Your name'}),
        h('input', {id:'join-name', class:'inp', 'data-keep':true, maxlength:'24', autocomplete:'off', placeholder:'First name or nickname'})),
      h('button', {type:'submit', class:'btn', text:'Join the board'})),
    S.members.length ? h('p', {text:'Already joined on another phone or laptop? Do not join twice. On that device, open "Use on another device" at the bottom of the page and open that link here.'}) : null);
}
function navEl(){
  var tabs = [['week','Week'],['day','Day'],['hours','Hours']];
  var t = today(), lbl, flag = null, step = S.view === 'week' ? 7 : 1;
  if (S.view === 'week'){
    var mon = monday(S.cursor), sun = addDays(mon,6);
    lbl = 'Week of '+md(mon)+' to '+md(sun);
    if (weekKey(t) === weekKey(S.cursor)) flag = 'This week';
  } else {
    lbl = DOW[S.cursor.getDay()]+', '+md(S.cursor);
    if (sameDay(t, S.cursor)) flag = 'Today';
  }
  return h('nav', {class:'nav', 'aria-label':'Time span'},
    h('div', {class:'tabs'}, tabs.map(function(x){
      return h('a', {href:'#'+x[0], class:'tab'+(S.view === x[0] ? ' on' : ''), 'aria-current':S.view === x[0] ? 'page' : null, text:x[1]});
    })),
    h('div', {class:'period'},
      h('button', {type:'button', class:'step', 'aria-label':S.view === 'week' ? 'Previous week' : 'Previous day', onclick:function(){ moveCursor(addDays(S.cursor,-step)); }}, '‹'),
      h('span', {class:'lbl'}, lbl, flag ? h('em', {text:flag}) : null),
      h('button', {type:'button', class:'step', 'aria-label':S.view === 'week' ? 'Next week' : 'Next day', onclick:function(){ moveCursor(addDays(S.cursor,step)); }}, '›'),
      flag ? null : h('button', {type:'button', class:'btn ghost sm', onclick:function(){ moveCursor(today()); }}, S.view === 'week' ? 'Back to this week' : 'Back to today')));
}
function tallyEl(c){
  var title = S.view === 'week' ? 'Weekly goals' : S.view === 'day' ? 'Daily goals' : 'Hour blocks';
  var rows = orderedMembers(c).map(function(m){
    var gs = goalsFor(c, m.id, S.view), done = gs.filter(function(g){ return g.done; }).length;
    return {m:m, gs:gs, done:done, left:gs.length-done};
  }).sort(function(a,b){
    var pa = a.gs.length ? a.done/a.gs.length : -1, pb = b.gs.length ? b.done/b.gs.length : -1;
    return pb-pa || b.done-a.done;
  });
  return h('section', {class:'tally', 'aria-labelledby':'tally-h'},
    h('h2', {id:'tally-h', text:title+': who is on the hook'}),
    rows.map(function(r){
      var chip = !r.gs.length ? h('span', {class:'chip none', text:'Nothing set'})
        : r.left === 0 ? h('span', {class:'chip clear', text:'Off the hook'})
        : h('span', {class:'chip hook', text:r.left+' to go'});
      return h('div', {class:'trow'},
        h('span', {class:'tname'}, r.m.name, c.me && c.me.id === r.m.id ? h('span', {class:'you', text:'You'}) : null),
        h('span', {class:'segs', role:'img', 'aria-label':r.done+' of '+r.gs.length+' done'},
          r.gs.map(function(g){ return h('span', {class:'seg'+(g.done ? ' d' : isLate(g) ? ' l' : '')}); })),
        h('span', {class:'tnum'}, String(r.done), h('small', {text:'/'+r.gs.length})),
        chip);
    }));
}
function goalRow(c, g, mine){
  var can = canAct(c), late = isLate(g);
  var nudges = [], props = [], iDid = false;
  c.reacts.forEach(function(r){
    if (r.goal !== g.id) return;
    var who = c.me && r.from === c.me.id ? 'you' : nameOf(c, r.from);
    if (c.me && r.from === c.me.id) iDid = true;
    (r.kind === 'props' ? props : nudges).push(who);
  });
  var punch = mine && can
    ? h('button', {type:'button', class:'punch', 'aria-pressed':String(g.done), 'aria-label':(g.done ? 'Mark not done: ' : 'Mark done: ')+g.text, onclick:function(){ toggleGoal(g); }})
    : h('span', {class:'punch', role:'img', 'aria-label':g.done ? 'Done' : 'Not done'});
  var meta = null;
  if (!g.done && nudges.length) meta = h('span', {class:'gmeta nudged', text:'Nudged by '+listNames(nudges)});
  else if (g.done && props.length) meta = h('span', {class:'gmeta props', text:'Props from '+listNames(props)});
  var act = null;
  if (can && mine) act = h('button', {type:'button', class:'x', 'aria-label':'Delete: '+g.text, onclick:function(){ deleteGoal(g); }}, '×');
  else if (can) act = g.done
    ? h('button', {type:'button', class:'act', 'aria-pressed':String(iDid), onclick:function(){ react(g,'props'); }}, 'Props')
    : h('button', {type:'button', class:'act', 'aria-pressed':String(iDid), onclick:function(){ react(g,'nudge'); }}, iDid ? 'Nudged' : 'Nudge');
  return h('li', {class:'goal'+(g.done ? ' done' : '')+(late ? ' late' : '')},
    punch,
    h('div', {class:'gbody'}, h('span', {class:'gtext', text:g.text}), late ? h('span', {class:'stamp', text:'Missed'}) : null, meta),
    act);
}
function dayStrip(c, m){
  var mon = monday(S.cursor), t = today(), out = [];
  for (var i=0;i<7;i++){
    (function(d){
      var dk = dayKey(d);
      var gs = c.goals.filter(function(g){ return g.owner === m.id && g.horizon !== 'week' && g.period === dk; });
      var done = gs.filter(function(g){ return g.done; }).length;
      var cls = !gs.length ? '' : done === gs.length ? ' all' : done ? ' some' : d < t ? ' missed' : '';
      var say = DOW[d.getDay()]+': '+(gs.length ? done+' of '+gs.length+' done' : 'nothing set');
      out.push(h('button', {type:'button', class:'dayb'+cls+(sameDay(d,t) ? ' today' : ''), 'aria-label':say, title:say,
        disabled:c.example, onclick:function(){ S.cursor = d; location.hash = 'day'; S.view = 'day'; render(); }},
        DOW[d.getDay()].charAt(0), h('i')));
    })(addDays(mon,i));
  }
  return h('div', {class:'days'}, out);
}
function cardEl(c, m){
  var mine = !!(c.me && c.me.id === m.id), can = canAct(c);
  var gs = goalsFor(c, m.id, S.view), done = gs.filter(function(g){ return g.done; }).length;
  var span = S.view === 'week' ? 'week' : 'day';
  var key = S.view === 'week' ? weekKey(S.cursor) : dayKey(S.cursor);
  var list = gs.length
    ? h('ul', {class:'goals'}, gs.map(function(g){ return goalRow(c, g, mine); }))
    : h('div', {class:'goals'}, h('p', {class:'empty', text:mine ? 'Nothing set for this '+span+' yet. Add your first goal below.' : 'Nothing set for this '+span+'.'}));
  var foot = null;
  if (S.view === 'day'){
    var hb = goalsFor(c, m.id, 'hours');
    if (hb.length) foot = h('div', {class:'cfoot'}, h('a', {class:'inline', href:'#hours', text:hb.filter(function(g){ return g.done; }).length+' of '+hb.length+' hour blocks done'}));
  }
  var rm = null;
  if (!c.example && isOwner() && !mine){
    rm = S.confirmRemove === m.id
      ? h('div', {class:'cfoot'}, 'Remove '+m.name+' and their goals?',
          h('button', {type:'button', class:'linkbtn', onclick:function(){ removeMember(m); }}, 'Yes, remove'),
          h('button', {type:'button', class:'linkbtn', onclick:function(){ S.confirmRemove = null; render(); }}, 'Cancel'))
      : h('div', {class:'cfoot'}, h('button', {type:'button', class:'linkbtn', onclick:function(){ S.confirmRemove = m.id; render(); }}, 'Remove from board'));
  }
  var add = null;
  if (mine && can){
    var id = 'add-'+key;
    add = h('form', {class:'add', onsubmit:function(e){ e.preventDefault(); var el = document.getElementById(id); var v = el.value; el.value = ''; addGoal(S.view === 'week' ? 'week' : 'day', v); }},
      h('label', {class:'sr', for:id, text:'New goal for this '+span}),
      h('input', {id:id, class:'inp', 'data-keep':true, maxlength:'200', autocomplete:'off', placeholder:S.view === 'week' ? 'A goal for this week' : 'A goal for this day'}),
      h('button', {type:'submit', class:'btn', text:'Add'}));
  }
  return h('article', {class:'tcard'+(mine ? ' me' : '')},
    h('div', {class:'chead'},
      h('h3', null, m.name, mine ? h('span', {class:'you', text:'You'}) : null),
      h('span', {class:'cnum', text:done+'/'+gs.length+' done'})),
    S.view === 'week' ? dayStrip(c, m) : null,
    list, foot, rm, add);
}
function hoursEl(c){
  var ms = orderedMembers(c), dk = dayKey(S.cursor), can = canAct(c);
  var isToday = sameDay(S.cursor, today()), nowH = new Date().getHours(), past = S.cursor < today();
  var lo = 7, hi = 23;
  if (S.allHours){ lo = 0; hi = 23; }
  else c.goals.forEach(function(g){ if (g.horizon === 'hour' && g.period === dk && g.hour != null){ lo = Math.min(lo, g.hour); hi = Math.max(hi, g.hour); } });
  var grid = h('div', {class:'tc', style:'grid-template-columns:76px repeat('+ms.length+',minmax(170px,1fr))'});
  grid.appendChild(h('div', {class:'hd hr', text:''}));
  ms.forEach(function(m){ grid.appendChild(h('div', {class:'hd'}, m.name, c.me && c.me.id === m.id ? h('span', {class:'you', text:'You'}) : null)); });
  for (var hr = lo; hr <= hi; hr++){
    (function(hr){
      var now = isToday && hr === nowH, gone = past || (isToday && hr < nowH);
      grid.appendChild(h('div', {class:'hr'+(now ? ' now' : '')}, hourLabel(hr), now ? h('span', {class:'sr', text:' (now)'}) : null));
      ms.forEach(function(m){
        var mine = !!(c.me && c.me.id === m.id);
        var gs = c.goals.filter(function(g){ return g.owner === m.id && g.horizon === 'hour' && g.period === dk && g.hour === hr; })
          .sort(function(a,b){ return a.createdAt-b.createdAt; });
        var cell = h('div', {class:'cell'+(now ? ' now' : gone ? ' past' : '')});
        if (gs.length) cell.appendChild(h('ul', null, gs.map(function(g){ return goalRow(c, g, mine); })));
        else if (mine && can){
          var id = 'hr-'+dk+'-'+hr;
          cell.appendChild(h('form', {class:'hrform', onsubmit:function(e){ e.preventDefault(); var el = document.getElementById(id); var v = el.value; el.value = ''; addGoal('hour', v, hr); }},
            h('label', {class:'sr', for:id, text:'Plan for '+hourLabel(hr)}),
            h('input', {id:id, class:'hrinp', 'data-keep':true, maxlength:'200', autocomplete:'off', enterkeyhint:'done', placeholder:'Plan this hour'})));
        } else cell.appendChild(h('span', {class:'dash', 'aria-hidden':'true', text:'—'}));
        grid.appendChild(cell);
      });
    })(hr);
  }
  return h('section', {'aria-label':'Hour by hour', class:'maincol'},
    h('div', {class:'tcbar'},
      h('span', {text:can ? 'Type what you will do in an hour and press Enter. Punch it when it is done.' : 'Each row is an hour. A filled punch means done.'}),
      h('button', {type:'button', class:'btn ghost sm', 'aria-pressed':String(S.allHours), onclick:function(){ S.allHours = !S.allHours; render(); }}, S.allHours ? 'Show 7 AM to 11 PM' : 'Show all 24 hours')),
    h('div', {class:'tcwrap', id:'tcwrap', tabindex:'0', role:'region', 'aria-label':'Hourly timecard'}, grid));
}
function feedEl(c){
  var can = canAct(c), id = 'checkin-'+weekKey(S.cursor);
  var form = can ? h('form', {onsubmit:function(e){ e.preventDefault(); var el = document.getElementById(id); var v = el.value; el.value = ''; postCheckin(v); }},
    h('label', {class:'sr', for:id, text:'Your check-in'}),
    h('textarea', {id:id, class:'inp', 'data-keep':true, maxlength:'500', placeholder:'Where are you at? Be honest.'}),
    h('button', {type:'submit', class:'btn', text:'Post check-in'})) : null;
  var posts = c.checkins.slice().sort(function(a,b){ return b.at-a.at; }).map(function(p){
    var d = new Date(p.at);
    var when = DOW[d.getDay()].slice(0,3)+' '+d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
    var mine = c.me && p.from === c.me.id;
    return h('li', {class:'post'},
      h('div', {class:'phead'}, h('b', {text:nameOf(c, p.from)}),
        h('span', null, when, mine && can ? h('button', {type:'button', class:'x', 'aria-label':'Delete your check-in', onclick:function(){ deleteCheckin(p); }}, '×') : null)),
      h('p', {class:'ptext', text:p.text}));
  });
  return h('aside', {class:'feed', 'aria-labelledby':'feed-h'},
    h('h2', {id:'feed-h', text:'Check-ins this week'}),
    form,
    posts.length ? h('ul', null, posts) : h('p', {class:'empty', text:'No check-ins yet this week.'}));
}
function panelEl(){
  var keyBox = null;
  if (S.showKey){
    keyBox = h('div', {class:'keybox'},
      h('label', {class:'sr', for:'key-link', text:'Your personal link'}),
      h('input', {id:'key-link', class:'inp', readonly:true, value:keyLink(), onfocus:function(e){ e.target.select(); }}),
      h('p', {class:'warn', text:'This link signs in as you. Open it on your other device and do not send it to anyone else.'}),
      h('div', {class:'prow'},
        h('button', {type:'button', class:'btn sm', onclick:function(){ copy(keyLink(), 'Personal link copied.'); }}, 'Copy my personal link'),
        h('button', {type:'button', class:'btn ghost sm', onclick:function(){ S.showKey = false; render(); }}, 'Hide')));
  }
  return h('section', {class:'panel', 'aria-labelledby':'panel-h'},
    h('h2', {id:'panel-h', text:'Friends and devices'}),
    h('div', {class:'prow'},
      h('p', {text:'Add a friend: send them the invite link. Anyone with it can see the board and join, so keep it in the group.'}),
      h('button', {type:'button', class:'btn sm', onclick:function(){ copy(inviteLink(), 'Invite link copied. Send it to your friends.'); }}, 'Copy invite link')),
    h('div', {class:'prow'},
      h('p', {text:'This device remembers you. To use the board as yourself on another phone or laptop, open your personal link there.'}),
      S.showKey ? null : h('button', {type:'button', class:'btn ghost sm', onclick:function(){ S.showKey = true; render(); }}, 'Use on another device')),
    keyBox,
    h('div', {class:'prow'},
      S.confirmLeave
        ? [h('p', {text:'Leave the board? Your card, goals and check-ins are deleted for everyone.'}),
           h('button', {type:'button', class:'linkbtn', onclick:leave}, 'Yes, leave'),
           h('button', {type:'button', class:'linkbtn', onclick:function(){ S.confirmLeave = false; render(); }}, 'Cancel')]
        : h('button', {type:'button', class:'linkbtn', onclick:function(){ S.confirmLeave = true; render(); }}, 'Leave the board')));
}

/* ---------- paint ---------- */
function saveUi(){
  var o = {vals:{}, focus:null, sx:0};
  document.querySelectorAll('[data-keep]').forEach(function(el){ o.vals[el.id] = el.value; });
  var a = document.activeElement;
  if (a && a.id && a.hasAttribute && a.hasAttribute('data-keep')) o.focus = {id:a.id, s:a.selectionStart, e:a.selectionEnd};
  var w = document.getElementById('tcwrap'); if (w) o.sx = w.scrollLeft;
  return o;
}
function restoreUi(o){
  for (var id in o.vals){ var el = document.getElementById(id); if (el && o.vals[id]) el.value = o.vals[id]; }
  if (o.focus){ var f = document.getElementById(o.focus.id); if (f){ f.focus({preventScroll:true}); try { f.setSelectionRange(o.focus.s, o.focus.e); } catch(e){} } }
  var w = document.getElementById('tcwrap'); if (w && o.sx) w.scrollLeft = o.sx;
}
function paint(){
  var ui = saveUi();
  var c = ctx();
  var main = h('main', {class:'wrap'});
  append(main, noticeEl());
  var gate = S.status === 'nocode' || S.status === 'badcode';
  if (!gate && !S.loaded){
    append(main, h('p', {class:'empty', text:S.status === 'offline' ? '' : 'Opening the board…'}));
  } else {
    if (gate) append(main, gateEl());
    else if (!S.me) append(main, joinEl());
    if (c.example) append(main, h('p', {class:'exflag'}, h('b', {text:'Example board. '}),
      gate ? 'Alex, Sam and Jordan are made up to show how it works.' : 'Alex, Sam and Jordan are made up to show how it works. They disappear when the first real person joins.'));
    append(main, navEl());
    append(main, h('div', {class:'cols'},
      h('div', {class:'maincol'}, tallyEl(c),
        S.view === 'hours' ? hoursEl(c) : h('section', {class:'cards', 'aria-label':'Everyone’s goals'}, orderedMembers(c).map(function(m){ return cardEl(c, m); }))),
      feedEl(c)));
    if (!c.example && S.me) append(main, panelEl());
  }
  var kids = [mastEl(c), main];
  if (S.toast) kids.push(h('div', {class:'toast', role:'status', text:S.toast}));
  app.replaceChildren.apply(app, kids);
  restoreUi(ui);
  if (S.renaming){ var r = document.getElementById('rename-name'); if (r && document.activeElement !== r) r.focus(); }
}
function render(){
  if (raf) return;
  raf = requestAnimationFrame(function(){ raf = 0; paint(); });
}

/* ---------- routing, clock, boot ---------- */
function cleanHash(){
  S.view = 'week';
  try { history.replaceState(null, '', location.pathname + location.search + '#week'); } catch(e){ location.hash = 'week'; }
}
function readHash(){
  var v = location.hash.replace(/^#/, ''), m;
  if ((m = /^key=([A-Za-z0-9]{16,64})\.([A-Za-z0-9]{32,128})$/.exec(v))){
    setCode(m[1]); setToken(m[2]); cleanHash(); return true;
  }
  if ((m = /^join=([A-Za-z0-9]{16,64})$/.exec(v))){
    if (m[1] !== S.code){ setCode(m[1]); setToken(null); }
    cleanHash(); return true;
  }
  S.view = v === 'day' || v === 'hours' ? v : 'week';
  return false;
}
window.addEventListener('hashchange', function(){
  if (readHash()){ S.status = 'loading'; S.loaded = false; lastSig = null; load(); }
  render();
});
document.addEventListener('visibilitychange', function(){ if (document.visibilityState === 'visible') load(); });
window.addEventListener('online', function(){ load(); });
var lastDay = ymd(today());
setInterval(function(){
  var n = new Date(), d = ymd(n);
  if (d !== lastDay){
    var wasToday = ymd(S.cursor) === lastDay;
    lastDay = d;
    if (wasToday){ moveCursor(today()); return; }
  }
  if (n.getHours() !== S.nowHour){ S.nowHour = n.getHours(); render(); }
}, 30000);
setInterval(function(){ if (document.visibilityState === 'visible') load(); }, 20000);

function boot(){
  readHash();
  try {
    S.sb = window.supabase.createClient(CFG.url, CFG.key, {auth:{persistSession:false, autoRefreshToken:false, detectSessionInUrl:false}});
  } catch(e){ S.sb = null; }
  if (!S.sb){ S.status = 'offline'; paint(); return; }
  if (!S.code){ S.status = 'nocode'; paint(); return; }
  paint();
  load();
}
boot();
})();
