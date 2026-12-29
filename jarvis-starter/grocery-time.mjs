// Compare calendar days in Copenhagen. A provider timestamp without an
// offset is a local wall time, independent of the Node process time zone.
const format = new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Copenhagen',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
export function localMinute(value) {
  if (typeof value==='number') return Number.isFinite(value) ? format.format(value) : null;
  if (typeof value!=='string') return null;
  const match=/^(\d{4}-\d\d-\d\d)[T ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i.exec(value);
  if (!match) return null;
  const [,day,hour,minute,offset]=match;
  const midnight=Date.parse(day+'T00:00:00Z');
  if (!Number.isFinite(midnight)||new Date(midnight).toISOString().slice(0,10)!==day) return null;
  return offset ? localMinute(Date.parse(value)) : day+' '+hour+':'+minute;
}

export function deliveryDay(relative, now=Date.now()) {
  if (!relative) return '';
  const day=localMinute(now).slice(0,10);
  if (relative==='i dag') return day;
  return new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
}
