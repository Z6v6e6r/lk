import assert from 'node:assert/strict';
import test from 'node:test';
import ingress from '../lib/lk147StationPhotoHttpIngress.cjs';

const send = '/lk/communities/:communityId/message-photos';
const read = send + '/:messageId';

function request(path, fields={}) {
  const reply = {};
  const response = {
    setHeader(name,value) { reply[name]=value; },
    status(status) { reply.status=status; return this; },
    json(body) { reply.body=body; },
  };
  const actualPath=path.replace(':communityId','fixture-station').replace(':messageId','fixture-photo');
  ingress({ route:{path}, path:actualPath, method:'POST', headers:{'content-length':'4096'}, socket:{remoteAddress:'127.0.0.1'}, ...fields },
    response, () => { reply.pass=true; });
  return reply;
}

test('photo ingress accepts the nginx peer and preserves ordinary routes', () => {
  assert.deepEqual(request(send), {pass:true});
  assert.deepEqual(request(read,{method:'GET',headers:{}}), {pass:true});
  assert.deepEqual(request('/lk/communities/:communityId/messages',{headers:{},socket:{remoteAddress:'192.0.2.10'}}), {pass:true});
});

test('direct peers cannot send or open photos through forged forwarding headers', () => {
  for(const route of [send, read]){
    const result=request(route,{socket:{remoteAddress:'192.0.2.10'},headers:{'x-forwarded-for':'127.0.0.1'}});
    assert.equal(result.status,404);
    assert.equal(result['Cache-Control'],'no-store');
  }
});

test('aliases of the matched Express route cannot bypass the edge limits', () => {
  assert.equal(request(send,{path:'/lk/communities/fixture-station/MESSAGE-PHOTOS'}).status,404);
  assert.equal(request(send,{path:'/lk/communities/fixture-station/message-photos/'}).pass,true);
});

test('upload limit is checked against the declared uncompressed body before parsing', () => {
  assert.equal(request(send,{headers:{'content-length':String(736*1024)}}).pass,true);
  assert.equal(request(send,{headers:{'content-length':String(736*1024+1)}}).status,413);
  assert.equal(request(send,{headers:{'transfer-encoding':'chunked'}}).status,411);
  assert.equal(request(send,{headers:{'content-length':'4096','content-encoding':'gzip'}}).status,415);
});
