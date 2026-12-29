import {proshopProductUrl} from './proshop-session.mjs';
import {proshopProduct} from './proshop.mjs';

// One operator-selected URL, one existing watch. Never reuse shopping sessions,
// write observed prices to the notification pipeline, or follow a redirect.
export function pricePreview({url, state, control, allowed, read, now=Date.now}) {
  let target;
  try { target = proshopProductUrl(url).href; } catch { return null; }
  let pending=false, next=0, observation=null;
  function watch() {
    if (!allowed() || control.isStopped()) return null;
    const matches=(state.priceWatches || []).filter(w=>w.url===target);
    if (matches.length!==1 || !Number.isFinite(matches[0].targetPriceDkk) || matches[0].targetPriceDkk<=0) return null;
    return matches[0];
  }
  const basis=w=>JSON.stringify([w.id,w.url,w.title,w.store,w.updatedAt,w.targetPriceDkk,w.checkIntervalMinutes]);
  return {
    async tick() {
      const row=watch();
      if (!row || pending || now()<next) return;
      pending=true;
      observation=null;
      const before=basis(row), started=now();
      const interval=Math.min(1440,Math.max(30,Number(row.checkIntervalMinutes)||180));
      next=started+interval*60000;
      try {
        const scope=control.current();
        const page=await control.controlled(signal=>read(target,{signal}),scope);
        control.assertAllowed(scope);
        const live=watch();
        if (!live || before!==basis(live) || now()>=next || page.status!==200 || page.redirectOrigin) return;
        const product=proshopProduct(page.html,target);
        if (product.unitPriceMinor<=0 || !/^proshop(?: a\/s)?$/i.test(product.seller.trim())) return;
        const at=new Date(started).toISOString();
        observation={scope,before,price:{id:row.id,lastPriceDkk:product.unitPriceMinor/100,
          targetPriceDkk:row.targetPriceDkk,lastCheckedAt:at,lastObservedAt:at,
          lastObservationStatus:'ok',checkIntervalMinutes:interval}};
      } catch { observation=null; } finally { pending=false; }
    },
    peek() {
      const row=watch();
      if (!observation || !row || basis(row)!==observation.before || now()>=next) return null;
      try { control.assertAllowed(observation.scope); } catch { return null; }
      return {...observation.price};
    }
  };
}
