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
function addGoal(scope, text, day){
  text = text.trim().slice(0,200);
  if (!text || !S.me) return;
  day = day || S.cursor;
  var horizon = scope, hour = null;
  if (scope === 'day'){
    var t = parseTime(text);
    if (t){ horizon = 'hour'; hour = t.hour; text = t.text; }
  }
  call('oth_add_goal', {p_token:S.token, p_horizon:horizon, p_week:weekKey(day), p_period:scope === 'week' ? weekKey(day) : dayKey(day), p_hour:hour, p_text:text});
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
/* ---------- views ---------- */
var SHORT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function rangeLabel(){
  var mon = monday(S.cursor), sun = addDays(mon,6);
  var out = md(mon)+' – '+(mon.getMonth() === sun.getMonth() ? sun.getDate() : md(sun));
  return sun.getFullYear() === new Date().getFullYear() ? out : out+', '+sun.getFullYear();
}
function allGoals(mid){
  var wk = weekKey(S.cursor);
  return S.goals.filter(function(g){ return g.owner === mid && g.week === wk; });
}
function headEl(){
  var thisWeek = weekKey(S.cursor) === weekKey(today());
  return h('header', {class:'head'},
    h('h1', {class:'title', text:rangeLabel()}),
    h('div', {class:'tools'},
      thisWeek ? null : h('button', {type:'button', onclick:function(){ moveCursor(today()); }}, 'Today'),
      h('button', {type:'button', class:'arrow', 'aria-label':'Previous week', onclick:function(){ moveCursor(addDays(S.cursor,-7)); }}, '‹'),
      h('button', {type:'button', class:'arrow', 'aria-label':'Next week', onclick:function(){ moveCursor(addDays(S.cursor,7)); }}, '›'),
      h('button', {type:'button', 'aria-expanded':String(S.menu), 'aria-label':'Menu', onclick:function(){ S.menu = !S.menu; S.renaming = false; S.showKey = false; S.confirm = null; render(); }}, S.menu ? 'Close' : 'Menu')));
}
function peopleEl(v){
  if (S.members.length < 2) return null;
  var ms = S.members.slice();
  ms.sort(function(a,b){ return (b.id === S.me.id) - (a.id === S.me.id); });
  return h('nav', {class:'people', 'aria-label':'People'}, ms.map(function(m){
    var gs = allGoals(m.id), mine = m.id === S.me.id;
    return h('button', {type:'button', class:'person'+(v.id === m.id ? ' on' : ''), 'aria-pressed':String(v.id === m.id),
      onclick:function(){ S.who = mine ? null : m.id; S.confirm = null; render(); }},
      mine ? 'You' : m.name, gs.length ? h('small', {text:count(gs)}) : null);
  }));
}
function menuEl(v){
  var rows = [], mine = v.id === S.me.id;
  rows.push(S.renaming
    ? h('form', {onsubmit:function(e){ e.preventDefault(); rename(document.getElementById('rename-name').value); }},
        h('label', {class:'sr', for:'rename-name', text:'Your name'}),
        h('input', {id:'rename-name', 'data-keep':true, maxlength:'24', value:S.me.name, autocomplete:'off'}),
        h('button', {type:'submit', text:'Save'}))
    : h('div', null, h('button', {type:'button', onclick:function(){ S.renaming = true; render(); }}, 'Change name'), h('p', {text:'You are '+S.me.name+'.'})));
  rows.push(h('div', null,
    h('button', {type:'button', onclick:function(){ copy(inviteLink(), 'Invite link copied.'); }}, 'Copy invite link'),
    h('p', {text:'Anyone with it can see this board.'})));
  rows.push(S.showKey
    ? h('div', null,
        h('label', {class:'sr', for:'key-link', text:'Your personal link'}),
        h('input', {id:'key-link', readonly:true, value:keyLink(), onfocus:function(e){ e.target.select(); }}),
        h('button', {type:'button', onclick:function(){ copy(keyLink(), 'Personal link copied.'); }}, 'Copy'),
        h('p', {text:'Signs in as you. Open it on your other device and do not share it.'}))
    : h('div', null,
        h('button', {type:'button', onclick:function(){ S.showKey = true; render(); }}, 'Use on another device')));
  if (!mine && S.group && S.group.owner === S.me.id){
    rows.push(S.confirm === v.id
      ? h('div', null, h('p', {text:'Remove '+v.name+' and their goals?'}),
          h('button', {type:'button', onclick:function(){ removeMember(v.id); }}, 'Yes, remove'),
          h('button', {type:'button', class:'quiet', onclick:function(){ S.confirm = null; render(); }}, 'Cancel'))
      : h('div', null, h('button', {type:'button', class:'quiet', onclick:function(){ S.confirm = v.id; render(); }}, 'Remove '+v.name)));
  }
  rows.push(S.confirm === 'leave'
    ? h('div', null, h('p', {text:'Leave and delete your goals for everyone?'}),
        h('button', {type:'button', onclick:function(){ removeMember(S.me.id); }}, 'Yes, leave'),
        h('button', {type:'button', class:'quiet', onclick:function(){ S.confirm = null; render(); }}, 'Cancel'))
    : h('div', null, h('button', {type:'button', class:'quiet', onclick:function(){ S.confirm = 'leave'; render(); }}, 'Leave board')));
  return h('section', {class:'menu', 'aria-label':'Menu'}, rows);
}
function itemEl(g, mine){
  var nudgers = [], iDid = false;
  S.reacts.forEach(function(r){
    if (r.goal !== g.id) return;
    if (r.from === S.me.id) iDid = true; else nudgers.push(nameOf(r.from));
  });
  var inner = [g.hour != null ? h('span', {class:'time', text:hourLabel(g.hour)}) : null, g.text,
    mine && !g.done && nudgers.length ? h('span', {class:'sub', text:listNames(nudgers)+' nudged you'}) : null];
  var txt = mine
    ? h('button', {type:'button', class:'txt', 'aria-pressed':String(g.done), title:g.done ? 'Mark not done' : 'Mark done', onclick:function(){ toggleGoal(g); }}, inner)
    : h('span', {class:'txt'}, inner);
  var act = null;
  if (mine) act = h('button', {type:'button', class:'del', 'aria-label':'Delete: '+g.text, onclick:function(){ deleteGoal(g); }}, '×');
  else if (!g.done) act = h('button', {type:'button', class:'nudge', 'aria-pressed':String(iDid), onclick:function(){ nudge(g); }}, iDid ? 'nudged' : 'nudge');
  return h('li', {class:'item'+(g.done ? ' done' : '')}, txt, act);
}
function listEl(gs, mine, scope, day, label){
  var id = 'add-'+scope+'-'+(scope === 'week' ? weekKey(day) : dayKey(day));
  return [
    gs.length ? h('ul', null, gs.map(function(g){ return itemEl(g, mine); })) : null,
    mine ? h('form', {onsubmit:function(e){ e.preventDefault(); var el = document.getElementById(id); var val = el.value; el.value = ''; addGoal(scope, val, day); }},
      h('label', {class:'sr', for:id, text:'Add a goal for '+label}),
      h('input', {id:id, class:'addin', 'data-keep':true, maxlength:'200', autocomplete:'off', enterkeyhint:'done', placeholder:'+'})) : (gs.length ? null : h('p', {class:'empty', text:'–'}))
  ];
}
function boardEl(){
  var v = viewed(), mine = v.id === S.me.id, mon = monday(S.cursor), t = today(), cols = [];
  for (var i=0;i<7;i++){
    (function(d){
      var isToday = sameDay(d,t);
      cols.push(h('section', {class:'col'+(isToday ? ' today' : ''), id:isToday ? 'today' : null},
        h('h2', {class:'label'}, h('span', {text:SHORT[d.getDay()]+(isToday ? ' · today' : '')}), h('b', {text:String(d.getDate())})),
        listEl(dayGoals(v.id, d), mine, 'day', d, DOW[d.getDay()])));
    })(addDays(mon,i));
  }
  return h('div', {class:'page'},
    headEl(),
    peopleEl(v),
    S.menu ? menuEl(v) : null,
    S.status === 'offline' ? h('p', {class:'note', text:'Offline. This may be out of date.'}) : null,
    h('main', {class:'week'}, cols),
    h('section', {class:'weekly'},
      h('h2', {class:'label'}, h('span', {text:'Any day this week'})),
      listEl(weekGoals(v.id), mine, 'week', S.cursor, 'this week')));
}
function soloEl(placeholder, id, button, note, onsubmit, maxlength){
  return h('div', {class:'solo'},
    h('h1', {text:'On the Hook'}),
    h('form', {onsubmit:function(e){ e.preventDefault(); onsubmit(document.getElementById(id).value); }},
      h('label', {class:'sr', for:id, text:placeholder}),
      h('input', {id:id, 'data-keep':true, autocomplete:'off', maxlength:maxlength, placeholder:placeholder}),
      h('button', {type:'submit', text:button})),
    note ? h('p', {text:note}) : null);
}

/* ---------- paint ---------- */
var scrolledToToday = false;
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
  var ui = saveUi(), page, board = false;
  if (S.status === 'badcode') page = soloEl('Paste invite link', 'gate-link', 'Open', 'That link did not work. Ask your friend to send it again.', useInvite, null);
  else if (S.status === 'nocode') page = soloEl('Paste invite link', 'gate-link', 'Open', 'This board is private. A friend on it can send you the link.', useInvite, null);
  else if (!S.loaded) page = h('div', {class:'solo'}, h('p', {text:S.status === 'offline' ? "Can't reach the board. Check your connection." : ''}));
  else if (!S.me){
    var names = S.members.map(function(m){ return m.name; });
    page = soloEl('Your name', 'join-name', 'Join',
      names.length ? 'Here already: '+listNames(names)+'. If that is you on another device, open Menu there and choose "Use on another device" instead of joining twice.' : null, join, '24');
  }
  else { page = boardEl(); board = true; }
  var kids = [page];
  if (S.toast) kids.push(h('div', {class:'toast', role:'status', text:S.toast}));
  app.replaceChildren.apply(app, kids);
  restoreUi(ui);
  if (S.renaming){ var r = document.getElementById('rename-name'); if (r && document.activeElement !== r) r.focus(); }
  if (board && !scrolledToToday){
    scrolledToToday = true;                       // on a phone the days stack, so start at today
    var el = document.getElementById('today');
    if (el && window.innerWidth <= 900) el.scrollIntoView({block:'start'});
  }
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
