import { createHash, randomBytes } from 'node:crypto';

const deny = (status = 409) => { throw Object.assign(new Error('Kiosk-gennemgang ikke tilgængelig. Start igen på telefonen.'), { status }); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const eligible = (item, now) => item?.status === 'pending' && item.kind === 'other'
  && item.mealReview?.basis && !item.url && !item.expired && Date.parse(item.expiresAt) > now;

// Volatile, single-use phone authorization. This pilot never executes a purchase,
// sends a message or writes to a shopping cart. A restart loses every grant.
export function createKioskOwnerReview({ enabled, allowed, control, deviceCurrent, ownerCurrent,
  findProposal, preview, decide, transact, clock = Date.now }) {
  const pending = new Map();
  function check() { if (!enabled() || !allowed()) deny(403); control.assertAllowed(); }
  function clean() {
    for (const [code, row] of pending) if (row.expires <= clock()) pending.delete(code);
  }
  function deviceCheck(device) {
    if (!device?.scopes?.includes('act:approvals') || !deviceCurrent(device)) deny(403);
  }
  function get(code) {
    check(); clean();
    if (typeof code !== 'string' || !/^[0-9a-f]{12}$/.test(code)) deny();
    const row = pending.get(code);
    if (!row) deny();
    try { control.assertAllowed(row.scope); deviceCheck(row.device); }
    catch (error) { pending.delete(code); throw error; }
    return row;
  }
  function proposal(id) {
    const item = findProposal(id);
    if (!eligible(item, clock()) || preview(item.mealReview.planId)?.basis !== item.mealReview.basis) deny();
    return item;
  }
  function verified(code, device) {
    const row = get(code);
    deviceCheck(device);
    if (row.device.id !== device.id || row.device.fingerprint !== device.fingerprint) deny(403);
    if (row.owner && !ownerCurrent(row.owner)) { pending.delete(code); deny(403); }
    return row;
  }
  function exact(row) {
    const item = proposal(row.proposalId);
    if (digest(item) !== row.basis) deny();
    return item;
  }
  return {
    start(device) {
      check(); clean(); deviceCheck(device);
      for (const [code, row] of pending) if (row.device.id === device.id) pending.delete(code);
      if (pending.size >= 32) deny(429);
      const code = randomBytes(6).toString('hex'), expires = clock() + 120000;
      pending.set(code,{device:{id:device.id,fingerprint:device.fingerprint,scopes:[...device.scopes]},scope:control.current(),expires});
      return {code,status:'locked',expiresAt:new Date(expires).toISOString()};
    },
    authorize(code, proposalId, owner, deviceId) {
      const row = get(code);
      if (!ownerCurrent(owner) || row.owner || row.device.id !== deviceId) deny(403);
      const item = proposal(proposalId);
      row.owner=owner; row.proposalId=item.id; row.basis=digest(item);
      row.expires=Math.min(row.expires,clock()+45000,Date.parse(item.expiresAt));
      return {status:'authorized',expiresAt:new Date(row.expires).toISOString()};
    },
    review(code, device) {
      const row=verified(code,device);
      if (!row.owner) return {status:'locked',expiresAt:new Date(row.expires).toISOString()};
      const item=exact(row);
      return {status:'review',proposalId:item.id,title:item.title,description:item.description,
        impact:'Kun gennemgang. Ingen varer købes eller gemmes.',expiresAt:new Date(row.expires).toISOString()};
    },
    cancel(code, device) { verified(code,device); pending.delete(code); return {status:'closed'}; },
    async decision(code, device, proposalId, decision) {
      if (!['approve','reject'].includes(decision)) deny(400);
      return transact(async () => {
        const row=verified(code,device);
        if (!row.owner || row.proposalId!==proposalId) deny(403);
        exact(row);
        // Consume before write; errors stay terminal, never replay a grant.
        pending.delete(code);
        const item=await decide(proposalId,decision,'kiosk');
        return {status:item.status,receiptId:'approval:'+item.id,decidedAt:item.decidedAt,channel:'kiosk',executed:false};
      });
    },
  };
}

export function kioskDeviceIdentity(device, token) {
  return device && token ? {id:device.id,scopes:device.scopes,fingerprint:digest(token)} : null;
}

// Main HTTPS listener only. Never register these endpoints on the LAN HTTP
// server or expose them through the ordinary /api/kiosk/action switch.
export function createKioskOwnerReviewRoutes({review,vault,secure,session,sameOrigin,rate,ip,json,bodyJson}) {
  const paths=new Set(['/api/kiosk/owner-review/start','/api/kiosk/owner-review/read',
    '/api/kiosk/owner-review/decision','/api/kiosk/owner-review/cancel','/api/owner/kiosk-review/authorize']);
  return async (req,res,path) => {
    if (!paths.has(path)) return false;
    const send=(status,body)=>json(res,status,body,{'Cache-Control':'private, no-store'});
    if (req.method!=='POST' || req.url.includes('?')) {send(405,{error:'Kun POST uden søgeparametre.'});return true;}
    if (!secure(req)) {send(403,{error:'Sikker HTTPS kræves.'});return true;}
    const owner=path==='/api/owner/kiosk-review/authorize';
    const auth=()=> {
      if (owner) {
        if (req.headers.authorization || !req.headers.origin || !sameOrigin(req)) return null;
        return session(req)?.sessionEpoch || null;
      }
      const token=String(req.headers.authorization||'').match(/^Bearer (.+)$/)?.[1];
      if (!token || req.headers.cookie) return null;
      return kioskDeviceIdentity(vault.authenticateKioskToken(token),token);
    };
    try {
      const first=auth();
      if (!first) deny(401);
      const limit=rate('kiosk-owner-review-'+(owner?'owner':'device'),ip(req),owner?8:30,60000);
      if (!limit.allowed) deny(429);
      limit.record();
      const input=await bodyJson(req,2048);
      const current=auth();
      if (!current || (owner?first!==current:first.fingerprint!==current.fingerprint || first.id!==current.id)) deny(403);
      let result;
      if (owner) result=review.authorize(input?.code,input?.proposalId,current,input?.deviceId);
      else if (path.endsWith('/start')) result=review.start(current);
      else if (path.endsWith('/read')) result=review.review(input?.code,current);
      else if (path.endsWith('/cancel')) result=review.cancel(input?.code,current);
      else result=await review.decision(input?.code,current,input?.proposalId,input?.decision);
      send(200,result);
    } catch (error) {
      // No raw exception, proposal information or challenge leaks on denial.
      send([400,401,403,409,429].includes(error.status)?error.status:error.code==='ASSISTANT_STOPPED'?409:503,
        {error:'Kiosk-gennemgang ikke tilgængelig. Start igen på telefonen.'});
    }
    return true;
  };
}
