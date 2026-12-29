import {createHash} from 'node:crypto';
import {currentClaim, preferenceGroups, reviewedPreference} from './personal-claims.mjs';
import {currentTargetPrice} from './price-watch-evidence.mjs';

const hour = 3600000;
const clock = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short',hourCycle:'h23'});
const local = ms => clock.format(ms).replace(' ','T');
const iso = ms => new Date(ms).toISOString();
// Only unambiguous local hours (00, 06, 08 and 22) are used as boundaries.
function boundary(date, time) {
  const target = Date.parse(date+'T'+time+':00Z');
  let ms = target;
  for (let i=0;i<2;i++) ms += target-Date.parse(local(ms)+':00Z');
  return ms;
}
const digest = value => createHash('sha256').update(value).digest('hex').slice(0,32);

export function preferences(state, now = new Date()) {
  const records = [];
  for (const claim of state.personalClaims || []) {
    const preference = reviewedPreference(claim);
    if (!preference) continue;
    const {id,status,revision,source,expiresAt,updatedAt,createdAt} = claim;
    records.push({...preference,id,status,revision,source,expiresAt,observedAt:updatedAt || createdAt,
      active:currentClaim(claim,now)});
  }
  for (const group of Object.keys(preferenceGroups)) {
    const active = records.filter(r=>r.group===group && r.active);
    if (active.length>1) for (const r of active) r.active=false;
  }
  return {groups:preferenceGroups,records};
}

export function previewPulse(state, {now=new Date(),stopped=false,price=null,forecast=null,upcoming=[],calendar=null}={}) {
  const ms = now.getTime();
  const day = local(ms).slice(0,10);
  const tomorrow = iso(Date.parse(day)+24*hour).slice(0,10);
  const weekday = new Date(day).getUTCDay();
  const start = boundary(day,'06:00'), end = boundary(day,'22:00');
  const next = ms < start ? start : ms >= end ? boundary(tomorrow,'06:00') : Math.min(end,ms+hour/2);
  const view = {shadow:true,stopped,checkedAt:iso(ms),nextCheckAt:stopped?null:iso(next),items:[],hidden:[]};
  view.selection={status:stopped?'stopped':'quiet_hours',deferredCount:0};
  if (stopped || ms < start || ms >= end) return view;
  view.selection.status='no_suggestion';
  const {records} = preferences(state,now);
  const pref = group => records.find(r=>r.group===group && r.active);
  function add(kind,title,reason,source,record,until=end,priority='normal',key='') {
    const observed = Date.parse(record.observedAt);
    const expiry = Math.min(end,until,record.expiresAt ? Date.parse(record.expiresAt) : Infinity);
    if (!Number.isFinite(observed) || observed>ms || !(expiry>ms)) return;
    // One annual occurrence, even when the owner completes it on Dec 28.
    const occurrence = kind==='newYear' ? day.slice(0,4)+'-12-28' : kind==='price' ? 'price-observation' : day;
    const stableId=digest([kind,occurrence,record.id,key].join('|'));
    const legacyId=digest([kind,day,record.id,key].join('|'));
    const id=Date.parse(state.previewDecisions?.[stableId]?.until)>ms ? stableId :
      Date.parse(state.previewDecisions?.[legacyId]?.until)>ms ? legacyId : stableId;
    const stored = state.previewDecisions?.[id];
    const hidden = stored && Date.parse(stored.until)>ms;
    const basis = record === pref('laundry') || record === pref('newYear') || record === pref('gamePrep')
      ? 'reviewed_routine' : 'observation';
    const item = {id,kind,title,reason,source,basis,observedAt:iso(observed),expiresAt:iso(expiry),priority,
      decision:hidden ? stored.action : null,snoozedUntil:hidden && stored.action==='snooze' ? stored.until : null};
    view[hidden?'hidden':'items'].push(item);
    view.nextCheckAt = iso(Math.min(Date.parse(view.nextCheckAt),expiry,hidden?Date.parse(stored.until):Infinity));
  }
  const school = pref('school'), observed = Date.parse(forecast?.observedAt);
  if (school && weekday>=1 && weekday<=5 && ms<boundary(day,'08:00') && observed<=ms && ms-observed<hour) {
    const windows = [day+'T08:00',day+'T15:00'];
    const relevant = (forecast.hours || []).filter(h=>windows.includes(h.time));
    const snow = relevant.find(h=>[71,73,75,77,85,86].includes(h.code));
    const rain = relevant.find(h=>Number.isFinite(h.mm) && h.mm>=0.8 && [51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(h.code));
    const evidence = snow || rain;
    if (evidence) add(snow?'snow':'rain',snow?'Husk handsker til børnene':'Husk regntøj til børnene',
      (snow?'Sne':'Regn')+' omkring kl. '+evidence.time.slice(11)+' på en skoledag.',
      'DMI via Open-Meteo · skolevalg',{...school,observedAt:forecast.observedAt},Math.min(observed+hour,boundary(day,'08:00')),'high');
  }
  const laundry = pref('laundry');
  if (laundry && weekday===(laundry.choice==='saturday'?6:0))
    add('laundry','Skal der sættes en vask over?','I dag er din valgte vaskedag.','Godkendt rutine',laundry);
  const game = pref('gamePrep');
  const gameTitle = title => /\b(?:d&d|dnd|dungeons (?:and|&) dragons)\b/i.test(title);
  const event = game && upcoming.find(e=>e.date===tomorrow && gameTitle(e.title));
  if (event) add('game','Skal du læse op på D&D-reglerne?','Du har D&D på listen i morgen.',
    'Planlægning · godkendt valg',game,end,'normal',event.itemId);
  if (!event && game?.choice==='calendar' && calendar?.ready && calendar.coverage?.complete &&
      calendar.rangeCovered && !calendar.lastReadError && Date.parse(calendar.expiresAt)>ms &&
      Date.parse(calendar.fetchedAt)<=ms && ms-Date.parse(calendar.fetchedAt)<hour) {
    const meeting = calendar.events.find(e=>{
      if (!e.id || e.status==='cancelled' || !gameTitle(e.title)) return false;
      if (!e.allDay && !/(?:Z|[+-]\d\d:\d\d)$/.test(e.start)) return false;
      const at = e.allDay && e.start===tomorrow ? boundary(tomorrow,'00:00') : Date.parse(e.start);
      return Number.isFinite(at) && local(at).slice(0,10)===tomorrow &&
        at>=Date.parse(calendar.coverage.start) && at<Date.parse(calendar.coverage.end);
    });
    if (meeting) add('game','Skal du læse op på D&D-reglerne?','Du har D&D i kalenderen i morgen.',
      'Google Kalender · lokalt gemt',{...game,observedAt:calendar.fetchedAt},
      Math.min(Date.parse(calendar.expiresAt),Date.parse(calendar.fetchedAt)+hour),'normal',meeting.id);
  }
  const holiday = pref('newYear');
  if (holiday && /^12-(28|29|30)$/.test(day.slice(5)))
    add('newYear','Har du husket champagne til nytår?','Nytår nærmer sig.','Godkendt årsvalg',holiday);
  const watches = (state.priceWatches || []).filter(w=>w.id!==price?.id);
  if (price) watches.unshift(price);
  for (const w of watches) {
    if (!currentTargetPrice(w,ms) || !w.id) continue;
    add('price','En overvåget vare har nået målprisen',w.lastPriceDkk+' kr. ved seneste kontrol.',
      w===price?'Proshop · enhedspris uden fragt':'Prisovervågning',{id:w.id,observedAt:w.lastObservedAt},Date.parse(w.lastObservedAt)+(w.checkIntervalMinutes??180)*60000,'normal',w.lastPriceDkk);
  }
  // Compare only eligible suggestions. No preference inferred from clicks,
  // no new calls to providers and no second suggestion sent on a busy day.
  const rank={rain:0,snow:0,game:1,laundry:2,newYear:2,price:3};
  view.items.sort((a,b)=>(rank[a.kind]??4)-(rank[b.kind]??4) ||
    Date.parse(a.expiresAt)-Date.parse(b.expiresAt) || a.id.localeCompare(b.id));
  if (view.items.length) {
    view.selection.status='suggestion';
    view.selection.deferredCount=view.items.length-1;
    view.items=view.items.slice(0,1);
  } else if (view.hidden.length) view.selection.status='handled';
  return view;
}

export function decidePreview(state, view, input) {
  const {action,id} = input || {};
  const item = (action==='undo'?view.hidden:view.items).find(r=>r.id===id);
  if (!item || !['undo','dismiss','complete','snooze'].includes(action))
    throw Object.assign(new Error('Forslaget har ændret sig.'),{status:409});
  const now=Date.parse(view.checkedAt);
  const decisions=Object.fromEntries(Object.entries(state.previewDecisions || {}).filter(([,v])=>Date.parse(v.until)>now));
  if (action==='undo') delete decisions[id];
  else {
    const day=local(now).slice(0,10);
    const annual=item.kind==='newYear' && action!=='snooze';
    const until=item.kind==='price' && action!=='snooze' ? now+7*24*hour : boundary(annual?day.slice(0,4)+'-12-30':day,'22:00');
    decisions[id]={action,until:iso(action==='snooze' ? Math.min(now+2*hour,until) : until)};
  }
  return decisions;
}
