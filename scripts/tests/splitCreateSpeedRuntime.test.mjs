import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startCreateReads, receiveCreateReads, createReadBinding, consumeActive, takeCreateRead } from '../lib/splitCreateReads.mjs';

const root=process.env.NODERED_RUNTIME_ROOT;
test('native Node-RED: request-scoped join survives cloning and concurrent HTTP requests',
  {skip:!root, timeout:30000}, async()=>{
    const require=createRequire(path.join(root,'package.json'));
    assert.equal(require('node-red/package.json').version,'4.0.9');
    const RED=require('node-red'), app=require('express')(), server=http.createServer(app);
    const userDir=fs.mkdtempSync(path.join(os.tmpdir(),'lk-speed-'));
    const fn=(id,func,wires)=>({type:'function',z:'tab',id,func,outputs:1,wires:[wires]});
    const route='/lk/games/split/create';
    const nodes=[
      {type:'tab',id:'tab',label:'Synthetic only'},
      {id:'in',type:'http in',z:'tab',method:'post',url:route,wires:[['start']]},
      fn('start',`${createReadBinding}
        ${startCreateReads}
        const op=msg.req.body.operation;
        msg.method='GET'; msg.url='/subscriptions';
        msg._subscriptionBooking={tenantKey:'tenant',actorClientId:op,caller:'split',lk1BeforeCreate:true,
          managedAction:'CREATE_GAME',operationId:op,clientSubscriptionId:'sub',step:'prospective_subscriptions'};
        msg._splitCtx={action:'create',operationId:op,clientSubscriptionId:'sub'};
        return [startCreateReads(msg,'/active',msg._msgid,Date.now())];`,['delay']),
      fn('delay',`msg.statusCode=200;msg.responseUrl=msg.url;
        msg.payload=msg._splitCtx.operationId+msg.url;
        setTimeout(()=>node.send(msg),msg._lkCreateBranch.index ? 1 : 15);return null;`,['join']),
      fn('join',`${createReadBinding}
        ${receiveCreateReads}
        ${consumeActive}
        ${takeCreateRead}
        if(!receiveCreateReads(msg,Date.now()))return null;
        const first=msg.payload;
        msg._subscriptionBooking.step='lk1_operation_find';
        if(!consumeActive(msg,msg._subscriptionBooking,Date.now())) throw Error('missing active');
        msg.payload=[first,msg.payload];delete msg.headers;return msg;`,['response']),
      {id:'response',type:'http response',z:'tab',wires:[]}
    ];
    fs.writeFileSync(path.join(userDir,'flows.json'),JSON.stringify(nodes));
    try {
      RED.init(server,{userDir,flowFile:'flows.json',httpAdminRoot:false,httpNodeRoot:'/',
        disableEditor:true,logging:{console:{level:'off'}}});
      app.use(RED.httpNode);
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      const started=new Promise(resolve=>RED.events.once('flows:started',resolve));
      await RED.start(); await started;
      await Promise.all(['one','two','three'].map(async operation=>{
        const reply=await fetch('http://127.0.0.1:'+server.address().port+route,{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation}),
          signal:AbortSignal.timeout(5000)});
        assert.equal(reply.status,200);
        assert.deepEqual(await reply.json(),[operation+'/subscriptions',operation+'/active']);
      }));
    } finally {
      await RED.stop();server.closeAllConnections();server.close();
      fs.rmSync(userDir,{recursive:true,force:true});
    }
  });
