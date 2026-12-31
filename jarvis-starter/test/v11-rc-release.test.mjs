import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareVersions,validateReleasePackage,UpdateManager} from '../update-manager.mjs';

test('RC metadata is exact, compatible, and sorts before its stable release',()=>{
  const pkg=JSON.stringify({version:'11.0.0-rc.1',jarvisSchemaVersion:1,jarvisReadableSchemaFrom:0});
  assert.equal(validateReleasePackage(pkg,'v11.0.0-rc.1'),'11.0.0-rc.1');
  for(const tag of ['v11.0.0','v11.0.0-rc.2','v11.0.0-rc.0','v11.0.0-beta.1']) assert.throws(()=>validateReleasePackage(pkg,tag));
  assert.equal(compareVersions('v11.0.0-rc.1','v10.6.3'),1);
  assert.equal(compareVersions('v11.0.0-rc.1','v11.0.0-rc.2'),-1);
  assert.equal(compareVersions('v11.0.0','v11.0.0-rc.2'),1);
  assert.equal(compareVersions('v11.0.0-rc.1','v11.0.0-rc.1'),0);
});

test('stable updater does not discover RC tags; RC installation can see later stable version',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'astinus-rc-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let tags='a'.repeat(40)+'\trefs/tags/v10.6.3\n'+'b'.repeat(40)+'\trefs/tags/v11.0.0-rc.1\n';
  const options={repository:'git@github.com:fixture/astinus.git',dataDirectory:dir,stagingDirectory:join(dir,'staging'),
    command:async()=>({stdout:tags})};
  const stable=await new UpdateManager({...options,currentVersion:'v10.6.3'}).load();
  await stable.check();assert.equal(stable.snapshot().available,null);
  const rc=await new UpdateManager({...options,currentVersion:'v11.0.0-rc.1'}).load();
  await rc.check();assert.equal(rc.snapshot().available,null);
  tags+='c'.repeat(40)+'\trefs/tags/v11.0.0\n';
  await rc.check();assert.equal(rc.snapshot().available.version,'v11.0.0');
});
