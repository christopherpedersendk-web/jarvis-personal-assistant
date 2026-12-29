import {encryptEnvelope,decryptEnvelope} from './secret-vault.mjs';
import {previewChange} from './owner-watchlist.mjs';

// The state bundle and journal only receive ciphertext. Keep the key outside
// the state tree. Do not silently interpret an unreadable vault as an empty list.
export function createPortfolioStorage({key,previous=[]}) {
  const purpose='astinus-owner-watchlist-v1';
  let cached=null;
  function validate(value) {
    if (!value || !Number.isSafeInteger(value.revision) || value.revision<0 ||
        !Array.isArray(value.items) || value.items.length>500 ||
        value.items.some(x=>!x?.id || !Array.isArray(x.aliases) || !Array.isArray(x.clientIds)))
      throw new Error('Ugyldig overvågningsliste.');
    return value;
  }
  function seal(value) {
    return encryptEnvelope({purpose,portfolio:validate(value)},key);
  }
  function read(state) {
    if (state.ownerWatchlist===undefined) return {revision:0,items:[]};
    const signature=JSON.stringify(state.ownerWatchlist);
    if (cached?.signature!==signature) {
      const {data}=decryptEnvelope(state.ownerWatchlist,[key,...previous]);
      if (data?.purpose!==purpose) throw new Error('Forkert beskyttet datasæt.');
      cached={signature,value:validate(data.portfolio)};
    }
    return structuredClone(cached.value);
  }
  return {
    initialize(state) {
      const stored=state.ownerWatchlist;
      if (stored===undefined) return;
      // Migrate 10.2 rows and rotate envelopes before DurableState.initialize writes.
      state.ownerWatchlist=seal(stored?.encrypted===true ? read(state) : validate(stored));
    },
    read,
    change(state,input) {
      const result=previewChange({ownerWatchlist:read(state)},input);
      if (input.confirm===true) state.ownerWatchlist=seal(result);
      return result;
    },
  };
}
