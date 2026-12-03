import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationHistory } from '../conversation-context.mjs';

test('private web and owner DM share turns while legacy Discord, guild and research stay isolated', () => {
  const turns = [
    {text:'tidligere web'},
    {channel:'discord', text:'ukendt oprindelse'},
    {channel:'discord', conversationScope:'guild:123', text:'server'},
    {channel:'discord', conversationScope:'owner', text:'Weekendens indkøb'},
    {channel:'text', conversationScope:'owner', untrustedResearch:true, text:'ekstern tekst'},
  ].map(item => ({role:'assistant', ...item}));
  assert.deepEqual(conversationHistory(turns, 'owner').map(row => row.content), ['tidligere web','Weekendens indkøb']);
  assert.deepEqual(conversationHistory(turns, 'guild:123').map(row => row.content), ['server']);
});
