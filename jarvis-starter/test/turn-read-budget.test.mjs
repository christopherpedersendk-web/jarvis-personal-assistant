import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurnReadBudget} from '../turn-read-budget.mjs';
test('read budget rejects identical reordered requests and bounds alternative lookups',()=>{
  const budget=createTurnReadBudget({limit:2});
  budget.admit('get_delivery_slots',{store:'nemlig',date:'2026-12-29'});
  assert.throws(()=>budget.admit('get_delivery_slots',{date:'2026-12-29',store:'nemlig'}),{noActionTaken:true});
  budget.admit('get_delivery_slots',{store:'rema1000'});
  assert.throws(()=>budget.admit('search_web',{query:'x'}),{noActionTaken:true});
  // Existing approval/journal policy, not the read budget, owns mutations.
  budget.admit('propose_calendar_event',{});
  createTurnReadBudget().admit('get_delivery_slots',{store:'nemlig'});
});
