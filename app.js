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
  members:[], goals:[], reacts:[],
  loaded:false, me:null,
  who:null,                  // whose lists are on screen (null = mine)
  cursor:today(),
  menu:false, renaming:false, showKey:false, confirm:null,
  toast:null, nowHour:new Date().getHours()
};
var app = document.getElementById('app');
var busy = new Set();
var toastTimer = 0, raf = 0, lastSig = null, loading = false, dirty = false;

/* ---------- data ---------- */
function toast(msg){
  S.toast = msg; clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ S.toast = null; render(); }, 4500);
  render();
}
function setCode(code){ S.code = code; LS.set('code', code); }
function setToken(tok){ S.token = tok; if (tok) LS.set('token', tok); else LS.del('token'); }
function applyBoard(b, tok){
  S.group = b.group || null;
  S.members = (b.members || []).map(function(m){ return {id:str(m.id,80), name:str(m.name,24).trim() || 'Someone', joinedAt:Number(m.joinedAt)||0}; });
  S.goals = (b.goals || []).map(function(x){
    var hz = x.horizon === 'day' || x.horizon === 'hour' ? x.horizon : 'week', hr = Number(x.hour);
    return {id:str(x.id,80), owner:str(x.owner,80), horizon:hz, week:str(x.week,20), period:str(x.period,20),
      hour: hz === 'hour' && hr >= 0 && hr <= 23 ? Math.floor(hr) : null,
      text:str(x.text,200), done:x.done === true, createdAt:Number(x.createdAt)||0};
  });
  S.reacts = (b.reacts || []).map(function(r){ return {goal:str(r.goal,80), from:str(r.from,80)}; });
  S.me = null;
  if (b.me) for (var i=0;i<S.members.length;i++) if (S.members[i].id === b.me) S.me = S.members[i];
  if (!S.me && tok) setToken(null);              // this device was removed from the board
  if (S.who && !S.members.some(function(m){ return m.id === S.who; })) S.who = null;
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
      if (sig !== lastSig){ lastSig = sig; applyBoard(res.data || {}, tok); }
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
  if (/not_member/.test(m)){ setToken(null); return 'This device is no longer on the board. Join again.'; }
  if (/board_full/.test(m)) return 'This board is full (30 people).';
  if (/too_many/.test(m)) return 'That is the limit for one week. Delete something first.';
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
function removeMember(id){
  S.confirm = null; S.who = null;
  var tok = S.token, self = S.me && S.me.id === id;
  if (self) S.menu = false;
  once('m:'+id, function(){ return call('oth_remove_member', {p_token:tok, p_member:id}); });
  render();
}
// "3pm gym", "9 am call mom", "14:00 lab" become a timed goal for that hour.
function parseTime(text){
  var m = /^(\d{1,2})(?::00)?\s*([ap])\.?m\.?\s+(\S.*)$/i.exec(text);
  if (m){
    var hr = Number(m[1]);
    if (hr >= 1 && hr <= 12) return {hour:(hr % 12) + (m[2].toLowerCase() === 'p' ? 12 : 0), text:m[3]};
  }
  m = /^([01]?\d|2[0-3]):00\s+(\S.*)$/.exec(text);
  if (m) return {hour:Number(m[1]), text:m[2]};
  return null;
}
function addGoal(scope, text){
  text = text.trim().slice(0,200);
  if (!text || !S.me) return;
  var wk = weekKey(S.cursor), horizon = scope, hour = null;
  if (scope === 'day'){
    var t = parseTime(text);
    if (t){ horizon = 'hour'; hour = t.hour; text = t.text; }
  }
  call('oth_add_goal', {p_token:S.token, p_horizon:horizon, p_week:wk, p_period:scope === 'week' ? wk : dayKey(S.cursor), p_hour:hour, p_text:text});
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
function nudge(g){
  if (!S.me) return;
  var me = S.me.id;
  once('r:'+g.id, function(){
    var had = S.reacts.some(function(r){ return r.goal === g.id && r.from === me; });
    S.reacts = S.reacts.filter(function(r){ return !(r.goal === g.id && r.from === me); });
    if (!had) S.reacts.push({goal:g.id, from:me});
    lastSig = null; render();
    return call('oth_react', {p_token:S.token, p_goal:g.id, p_kind:'nudge'});
  });
}
function moveCursor(d){
  var before = weekKey(S.cursor);
  S.cursor = startOfDay(d);
  if (weekKey(S.cursor) !== before){ S.goals = []; S.reacts = []; lastSig = null; load(); }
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
    if (!m){ toast('That does not look like an invite link. Paste the whole link.'); return; }
    if (m[1] !== S.code){ setCode(m[1]); setToken(null); }
  }
  S.status = 'loading'; S.loaded = false; lastSig = null;
  if (S.chan && S.sb.removeChannel){ try { S.sb.removeChannel(S.chan); } catch(e){} }
  S.chan = null;
  load(); render();
}

/* ---------- derived ---------- */
function nameOf(id){
  for (var i=0;i<S.members.length;i++) if (S.members[i].id === id) return S.members[i].name;
  return 'Someone';
}
function viewed(){
  var id = S.who || (S.me && S.me.id), i;
  for (i=0;i<S.members.length;i++) if (S.members[i].id === id) return S.members[i];
  return S.me || S.members[0] || null;
}
function dayGoals(mid, d){
  var dk = dayKey(d);
  return S.goals.filter(function(g){ return g.owner === mid && g.horizon !== 'week' && g.period === dk; }).sort(function(a,b){
    var at = a.hour == null ? 99 : a.hour, bt = b.hour == null ? 99 : b.hour;
    return (at-bt) || (a.createdAt-b.createdAt);
  });
}
function weekGoals(mid){
  var wk = weekKey(S.cursor);
  return S.goals.filter(function(g){ return g.owner === mid && g.horizon === 'week' && g.period === wk; }).sort(function(a,b){ return a.createdAt-b.createdAt; });
}
function count(gs){ return gs.filter(function(g){ return g.done; }).length+'/'+gs.length; }
function isLate(g){
  if (g.done || g.hour == null) return false;
  return Date.now() >= parseKey(g.period).getTime() + (g.hour+1)*36e5;
}

/* ---------- views ---------- */
function topEl(){
  var dot = S.status === 'live' ? 'on' : S.status === 'offline' ? 'off' : '';
  return h('header', {class:'top'},
    h('h1', {text:'On the Hook'}),
    S.me ? h('button', {type:'button', class:'me', 'aria-expanded':String(S.menu), onclick:function(){ S.menu = !S.menu; S.renaming = false; S.showKey = false; S.confirm = null; render(); }},
      h('span', {class:'dot '+dot, title:S.status === 'live' ? 'Connected' : 'Not connected'}), S.me.name) : null);
}
function menuEl(){
  var rows = [];
  rows.push(S.renaming
    ? h('form', {class:'inline', onsubmit:function(e){ e.preventDefault(); rename(document.getElementById('rename-name').value); }},
        h('label', {class:'sr', for:'rename-name', text:'Your name'}),
        h('input', {id:'rename-name', class:'field', 'data-keep':true, maxlength:'24', value:S.me.name, autocomplete:'off'}),
        h('button', {type:'submit', class:'link', text:'Save'}))
    : h('div', {class:'mrow'}, h('button', {type:'button', class:'link', onclick:function(){ S.renaming = true; render(); }}, 'Change my name')));
  rows.push(h('div', {class:'mrow'},
    h('button', {type:'button', class:'link', onclick:function(){ copy(inviteLink(), 'Invite link copied.'); }}, 'Copy invite link'),
    h('p', {text:'Send it to friends. Anyone with it can see the board.'})));
  if (S.showKey){
    rows.push(h('div', {style:'display:grid;gap:8px'},
      h('label', {class:'sr', for:'key-link', text:'Your personal link'}),
      h('input', {id:'key-link', class:'field box', readonly:true, value:keyLink(), onfocus:function(e){ e.target.select(); }}),
      h('p', {class:'note', text:'This link signs in as you. Open it on your other device. Do not send it to anyone.'}),
      h('div', null, h('button', {type:'button', class:'link', onclick:function(){ copy(keyLink(), 'Personal link copied.'); }}, 'Copy'))));
  } else {
    rows.push(h('div', {class:'mrow'},
      h('button', {type:'button', class:'link', onclick:function(){ S.showKey = true; render(); }}, 'Use on another device'),
      h('p', {text:'Sign in as you on a second phone or laptop.'})));
  }
  rows.push(S.confirm === 'leave'
    ? h('div', {class:'mrow'}, h('p', {text:'Leave and delete your goals for everyone?'}),
        h('button', {type:'button', class:'link danger', onclick:function(){ removeMember(S.me.id); }}, 'Yes, leave'),
        h('button', {type:'button', class:'link quiet', onclick:function(){ S.confirm = null; render(); }}, 'Cancel'))
    : h('div', {class:'mrow'}, h('button', {type:'button', class:'link quiet', onclick:function(){ S.confirm = 'leave'; render(); }}, 'Leave the board')));
  return h('section', {class:'menu', 'aria-label':'Settings'}, rows);
}
function peopleEl(v){
  if (S.members.length < 2) return null;
  var ms = S.members.slice();
  if (S.me) ms.sort(function(a,b){ return (b.id === S.me.id) - (a.id === S.me.id); });
  return h('nav', {class:'people', 'aria-label':'People'}, ms.map(function(m){
    var gs = dayGoals(m.id, S.cursor), mine = S.me && m.id === S.me.id;
    return h('button', {type:'button', class:'person'+(v && v.id === m.id ? ' on' : ''), 'aria-pressed':String(!!(v && v.id === m.id)),
      onclick:function(){ S.who = mine ? null : m.id; S.confirm = null; render(); }},
      mine ? 'You' : m.name, gs.length ? h('small', {text:count(gs)}) : null);
  }));
}
function calEl(v){
  var mon = monday(S.cursor), t = today(), days = [];
  for (var i=0;i<7;i++){
    (function(d){
      var gs = v ? dayGoals(v.id, d) : [], done = gs.filter(function(g){ return g.done; }).length;
      var cls = 'day'+(sameDay(d,t) ? ' today' : '')+(sameDay(d,S.cursor) ? ' sel' : '')+(gs.length ? (done === gs.length ? ' has all' : ' has') : '');
      days.push(h('button', {type:'button', class:cls, 'aria-pressed':String(sameDay(d,S.cursor)),
        'aria-label':DOW[d.getDay()]+', '+md(d)+(gs.length ? ', '+done+' of '+gs.length+' done' : ''),
        onclick:function(){ moveCursor(d); }},
        h('span', {class:'w', text:DOW[d.getDay()].charAt(0)}), h('span', {class:'n', text:String(d.getDate())}), h('span', {class:'m'})));
    })(addDays(mon,i));
  }
  var FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  return h('section', {class:'cal', 'aria-label':'Week'},
    h('div', {class:'calhead'},
      h('span', {class:'month', text:FULL[S.cursor.getMonth()]+' '+S.cursor.getFullYear()}),
      h('div', {class:'calnav'},
        sameDay(S.cursor, t) ? null : h('button', {type:'button', class:'todaybtn', onclick:function(){ moveCursor(today()); }}, 'Today'),
        h('button', {type:'button', class:'arrow', 'aria-label':'Previous week', onclick:function(){ moveCursor(addDays(S.cursor,-7)); }}, '‹'),
        h('button', {type:'button', class:'arrow', 'aria-label':'Next week', onclick:function(){ moveCursor(addDays(S.cursor,7)); }}, '›'))),
    h('div', {class:'days'}, days));
}
function itemEl(g, mine){
  var nudgers = [], iDid = false;
  S.reacts.forEach(function(r){
    if (r.goal !== g.id) return;
    if (S.me && r.from === S.me.id) iDid = true; else nudgers.push(nameOf(r.from));
  });
  var check = mine
    ? h('button', {type:'button', class:'check', 'aria-pressed':String(g.done), 'aria-label':(g.done ? 'Mark not done: ' : 'Mark done: ')+g.text, onclick:function(){ toggleGoal(g); }})
    : h('span', {class:'check', role:'img', 'aria-label':g.done ? 'Done' : 'Not done'});
  var act = null;
  if (mine) act = h('button', {type:'button', class:'del', 'aria-label':'Delete: '+g.text, onclick:function(){ deleteGoal(g); }}, '×');
  else if (S.me && !g.done) act = h('button', {type:'button', class:'nudge', 'aria-pressed':String(iDid), onclick:function(){ nudge(g); }}, iDid ? 'Nudged' : 'Nudge');
  return h('li', {class:'item'+(g.done ? ' done' : '')},
    check,
    h('span', {class:'txt'},
      g.hour != null ? h('span', {class:'time'+(isLate(g) ? ' late' : ''), text:hourLabel(g.hour)}) : null,
      g.text,
      mine && !g.done && nudgers.length ? h('span', {class:'sub', text:listNames(nudgers)+' nudged you'}) : null),
    act);
}
function listEl(title, gs, mine, scope, key, hint, emptyText){
  var id = 'add-'+scope+'-'+key;
  return h('section', {class:'sec'},
    h('h2', null, title, gs.length ? h('span', {text:count(gs)}) : null),
    gs.length ? h('ul', null, gs.map(function(g){ return itemEl(g, mine); })) : (mine ? null : h('p', {class:'none', text:emptyText})),
    mine ? h('form', {class:'add', onsubmit:function(e){ e.preventDefault(); var el = document.getElementById(id); var v = el.value; el.value = ''; addGoal(scope, v); }},
      h('span', {class:'plus', 'aria-hidden':'true', text:'+'}),
      h('label', {class:'sr', for:id, text:'Add a goal: '+title}),
      h('input', {id:id, class:'field', 'data-keep':true, maxlength:'200', autocomplete:'off', enterkeyhint:'done', placeholder:hint}),
      h('button', {type:'submit', class:'addbtn', text:'Add'})) : null);
}
function gateEl(){
  var bad = S.status === 'badcode';
  return h('section', {class:'card'},
    h('h2', {text:bad ? 'That link did not work.' : 'You need an invite link.'}),
    h('p', {text:bad ? 'Ask your friend to send it again, then paste it here.' : 'This is a private board for a group of friends. Paste the link one of them sent you.'}),
    h('form', {onsubmit:function(e){ e.preventDefault(); useInvite(document.getElementById('gate-link').value); }},
      h('label', {class:'sr', for:'gate-link', text:'Invite link'}),
      h('input', {id:'gate-link', class:'field', 'data-keep':true, autocomplete:'off', placeholder:'Paste invite link'}),
      h('button', {type:'submit', class:'go', text:'Open'})));
}
function joinEl(){
  var names = S.members.map(function(m){ return m.name; });
  return h('section', {class:'card'},
    h('h2', {text:'What should we call you?'}),
    h('p', {text:names.length ? 'On the board: '+listNames(names)+'. If one of those is you on another device, use "Use on another device" there instead of joining twice.'
      : 'You are the first one here. Add your goals, then invite your friends.'}),
    h('form', {onsubmit:function(e){ e.preventDefault(); join(document.getElementById('join-name').value); }},
      h('label', {class:'sr', for:'join-name', text:'Your name'}),
      h('input', {id:'join-name', class:'field', 'data-keep':true, maxlength:'24', autocomplete:'off', placeholder:'Your name'}),
      h('button', {type:'submit', class:'go', text:'Join'})));
}

/* ---------- paint ---------- */
function saveUi(){
  var o = {vals:{}, focus:null};
  document.querySelectorAll('[data-keep]').forEach(function(el){ o.vals[el.id] = el.value; });
  var a = document.activeElement;
  if (a && a.id && a.hasAttribute && a.hasAttribute('data-keep')) o.focus = {id:a.id, s:a.selectionStart, e:a.selectionEnd};
  return o;
}
function restoreUi(o){
  for (var id in o.vals){ var el = document.getElementById(id); if (el && o.vals[id]) el.value = o.vals[id]; }
  if (o.focus){ var f = document.getElementById(o.focus.id); if (f){ f.focus({preventScroll:true}); try { f.setSelectionRange(o.focus.s, o.focus.e); } catch(e){} } }
}
function paint(){
  var ui = saveUi();
  var page = h('div', {class:'page'}, topEl());
  var gate = S.status === 'nocode' || S.status === 'badcode';
  if (gate) append(page, gateEl());
  else if (!S.loaded) append(page, h('p', {class:S.status === 'offline' ? 'status' : 'none', text:S.status === 'offline' ? "Can't reach the board. Check your connection." : 'Loading…'}));
  else if (!S.me) append(page, joinEl());
  else {
    var v = viewed(), mine = v.id === S.me.id, t = today();
    if (S.menu) append(page, menuEl());
    if (S.status === 'offline') append(page, h('p', {class:'status', text:'Offline. This may be out of date.'}));
    append(page, peopleEl(v));
    append(page, calEl(v));
    var dayTitle = (sameDay(S.cursor, t) ? 'Today' : DOW[S.cursor.getDay()])+', '+md(S.cursor);
    append(page, listEl(dayTitle, dayGoals(v.id, S.cursor), mine, 'day', dayKey(S.cursor), 'Add a goal, or "3pm gym" for a time', 'Nothing for this day.'));
    append(page, listEl(weekKey(S.cursor) === weekKey(t) ? 'This week' : 'Week of '+md(monday(S.cursor)), weekGoals(v.id), mine, 'week', weekKey(S.cursor), 'Add a goal for the week', 'Nothing for this week.'));
    if (!mine && S.group && S.group.owner === S.me.id){
      append(page, S.confirm === v.id
        ? h('div', {class:'mrow'}, h('p', {text:'Remove '+v.name+' and their goals?'}),
            h('button', {type:'button', class:'link danger', onclick:function(){ removeMember(v.id); }}, 'Yes, remove'),
            h('button', {type:'button', class:'link quiet', onclick:function(){ S.confirm = null; render(); }}, 'Cancel'))
        : h('div', null, h('button', {type:'button', class:'link quiet', onclick:function(){ S.confirm = v.id; render(); }}, 'Remove '+v.name+' from the board')));
    }
  }
  var kids = [page];
  if (S.toast) kids.push(h('div', {class:'toast', role:'status', text:S.toast}));
  app.replaceChildren.apply(app, kids);
  restoreUi(ui);
  if (S.renaming){ var r = document.getElementById('rename-name'); if (r && document.activeElement !== r) r.focus(); }
}
function render(){
  if (raf) return;
  raf = 1;
  var run = function(){ raf = 0; paint(); };
  // Animation frames do not fire in a background tab, so fall back to a timer there.
  if (document.visibilityState === 'visible') requestAnimationFrame(run); else setTimeout(run, 0);
}

/* ---------- invite links, clock, boot ---------- */
function cleanHash(){
  try { history.replaceState(null, '', location.pathname + location.search); } catch(e){ location.hash = ''; }
}
function readHash(){
  var v = location.hash.replace(/^#/, ''), m;
  if ((m = /^key=([A-Za-z0-9]{16,64})\.([A-Za-z0-9]{32,128})$/.exec(v))){ setCode(m[1]); setToken(m[2]); cleanHash(); return true; }
  if ((m = /^join=([A-Za-z0-9]{16,64})$/.exec(v))){
    if (m[1] !== S.code){ setCode(m[1]); setToken(null); }
    cleanHash(); return true;
  }
  return false;
}
window.addEventListener('hashchange', function(){
  if (readHash()){ S.status = 'loading'; S.loaded = false; lastSig = null; load(); render(); }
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
