const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
const http = require('node:http');
const mongoose = require('mongoose');
const { io: client } = require('socket.io-client');
const app = require('../src/app');
const { attachQueueEvents } = require('../src/sockets/queueEvents');
const User = require('../src/models/User');
const Service = require('../src/models/Service');
const Counter = require('../src/models/Counter');
const Token = require('../src/models/Token');
const TokenSequence = require('../src/models/TokenSequence');
const uri = process.env.QUEUE_TEST_MONGODB_URI;

test('authenticated HTTP and Socket.IO full queue lifecycle on a real replica set', { timeout: 60000, skip: !uri && 'Set QUEUE_TEST_MONGODB_URI to a disposable database ending in _test.' }, async () => {
  assert.match(new URL(uri).pathname, /_test$/i, 'Use a disposable database ending in _test.');
  const prefix = randomUUID();
  const password = 'IntegrationTestPassword123!';
  const email = role => `${prefix}-${role}@example.com`;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  let server, io, socket, anonymous, serviceId;
  try {
    await mongoose.connect(uri);
    await Promise.all([User, Service, Counter, Token, TokenSequence].map(model=>model.init()));
    await User.create({name:'Integration admin',email:email('admin'),password,role:'ADMIN'});
    server = http.createServer(app);
    io = attachQueueEvents(server, app);
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const request = async (path, {method='GET', body, token}={}) => {
      const res = await fetch(base+'/api'+path, {method,headers:{ ...(token?{Authorization:'Bearer '+token}:{}), ...(body!==undefined?{'Content-Type':'application/json'}:{}) }, ...(body!==undefined?{body:JSON.stringify(body)}:{})});
      return {status:res.status, body:await res.json()};
    };
    const login = async role => {
      const res = await request('/auth/login',{method:'POST',body:{email:email(role),password}});
      assert.equal(res.status,200);
      return res.body.token;
    };
    const admin = await login('admin');
    const service = await request('/services',{method:'POST',token:admin,body:{name:'Integration '+prefix,description:'Demo',averageServiceTime:8}});
    assert.equal(service.status,201);
    serviceId = service.body.service.id;
    const counter = await request('/counters',{method:'POST',token:admin,body:{name:'Counter One',service:serviceId}});
    assert.equal(counter.status,201);
    const counterId = counter.body.counter.id;
    const staffCreated = await request('/users/staff',{token:admin,method:'POST',body:{name:'Integration Staff',email:email('staff'),password}});
    assert.equal(staffCreated.status,201);
    assert.equal(staffCreated.body.user.role,'STAFF');
    assert.equal(staffCreated.body.user.password,undefined);
    const staff = await login('staff');
    const staffListing = await request('/users/staff',{token:admin});
    assert.ok(staffListing.body.staff.some(s=>s.email===email('staff')));
    for(const role of ['customer','second']) {
      const result=await request('/auth/register',{method:'POST',body:{name:'Integration '+role,email:email(role),password,role:'ADMIN'}});
      assert.equal(result.status,201);
      assert.equal(result.body.user.role,'CUSTOMER');
    }
    const customer = await login('customer');
    const second = await login('second');
    assert.equal((await request('/queue/overview',{token:customer})).status,403);
    assert.equal((await request('/users/staff',{token:staff})).status,403);
    anonymous=client(base,{autoConnect:false,reconnection:false});
    const rejected=new Promise((resolve,reject)=>{anonymous.once('connect_error',resolve);anonymous.once('connect',()=>reject(Error('Unexpected anonymous socket connection')));});
    anonymous.connect();
    await rejected;
    socket=client(base,{auth:{token:customer},autoConnect:false,reconnection:false});
    await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);socket.connect();});
    const event = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Socket event missing')),5000);
      socket.once('queue:changed',(...args)=>{clearTimeout(timer);resolve(args);});
    });
    const first = await request('/queue/tokens',{method:'POST',token:customer,body:{serviceId}});
    assert.equal(first.status,201);
    assert.deepEqual(await event,[]);
    const duplicate = await request('/queue/tokens',{method:'POST',token:customer,body:{serviceId}});
    assert.equal(duplicate.status,200);
    assert.equal(duplicate.body.token.id,first.body.token.id);
    const secondTicket = await request('/queue/tokens',{method:'POST',token:second,body:{serviceId}});
    assert.equal(secondTicket.status,201);
    assert.equal(secondTicket.body.token.number,first.body.token.number+1);
    assert.equal((await request('/queue/tokens/'+first.body.token.id,{token:second})).status,404);
    const my = await request('/queue/mine',{token:second});
    assert.equal(my.status,200);
    assert.equal(my.body.tokens.length,1);
    assert.equal(my.body.tokens[0].peopleAhead,1);
    assert.equal(my.body.tokens[0].estimatedWaitingMinutes,8);
    const callPath='/queue/counters/'+counterId+'/call-next';
    const call = await request(callPath,{token:staff,method:'POST',body:{}});
    assert.equal(call.body.token.id,first.body.token.id);
    assert.equal(call.body.token.status,'CALLED');
    assert.equal((await request(callPath,{token:staff,method:'POST',body:{}})).status,409);
    const statusPath = '/queue/counters/'+counterId+'/tokens/'+first.body.token.id+'/status';
    assert.equal((await request(statusPath,{token:admin,method:'PATCH',body:{status:'COMPLETED'}})).status,409);
    assert.equal((await request(statusPath,{token:staff,method:'PATCH',body:{status:'SERVING'}})).body.token.status,'SERVING');
    assert.equal((await request(statusPath,{token:admin,method:'PATCH',body:{status:'COMPLETED'}})).body.token.status,'COMPLETED');
    const next = await request(callPath,{token:admin,method:'POST',body:{}});
    assert.equal(next.body.token.id,secondTicket.body.token.id);
    const overview=await request('/queue/overview',{token:staff});
    assert.equal(overview.status,200);
    assert.equal(overview.body.counters.find(c=>c.id===counterId).currentToken,next.body.token.id);
    assert.equal(overview.body.tokens.find(t=>t.id===first.body.token.id).status,'COMPLETED');
    assert.equal(overview.body.tokens.find(t=>t.id===first.body.token.id).customer,undefined);
    assert.equal((await request('/queue/mine',{token:customer})).body.tokens[0].status,'COMPLETED');
  } finally {
    socket?.disconnect();anonymous?.disconnect();
    if (io) await new Promise(resolve=>io.close(resolve));
    if (mongoose.connection.readyState===1) {
      if(serviceId){
        await Token.deleteMany({service:serviceId});
        await Counter.deleteMany({service:serviceId});
        await TokenSequence.deleteMany({service:serviceId});
        await Service.deleteOne({_id:serviceId});
      }
      await User.deleteMany({email:{$in:['admin','staff','customer','second'].map(email)}});
    }
    await mongoose.disconnect();
    if(previousSecret===undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET=previousSecret;
  }
});
