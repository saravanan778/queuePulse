import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MongoClient} from 'mongodb';
import {startDevelopment} from '../dev.js';

test('development proxy and QueuePulse workflows', {timeout:240000}, async t=>{
  // This test always starts its own database and ignores any inherited app settings.
  delete process.env.MONGODB_URI;
  delete process.env.HOSPITAL_TIME_ZONE;
  const {vite,close,demoPassword}=await startDevelopment({port:0});
  t.after(close);
  const client=new MongoClient(process.env.MONGODB_URI);
  t.after(()=>client.close());
  const tickets=client.db().collection('tickets');
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  async function request(path,{method='GET',token,body,status=200,raw=false}={}) {
    const response=await fetch(origin+'/api'+path,{
      method,
      headers:{...(token&&{Authorization:'Bearer '+token}),...(body&&{'Content-Type':'application/json'})},
      body:body&&JSON.stringify(body)
    });
    const payload=raw ? await response.text() : await response.json();
    assert.equal(response.status,status,method+' '+path+' '+JSON.stringify(payload));
    return raw ? {response,payload} : payload;
  }
  const post=(path,token,body,status=200)=>request(path,{method:'POST',token,body,status});
  const patch=(path,token,body,status=200)=>request(path,{method:'PATCH',token,body,status});
  const login=async (username,password)=>(await post('/auth/login',null,{username,password})).token;
  assert.match(await (await fetch(origin)).text(),/<div id="root">/);
  assert.deepEqual(await request('/public/departments'),[{_id:'opd',name:'General Outpatient'}]);
  await request('/auth/me',{status:401});
  const admin=await login('admin',demoPassword);
  const password='workflow-staff-password';
  const lab=await post('/departments',admin,{code:'LAB',name:'Lab'},201);
  await patch('/departments/'+lab._id,admin,{name:'Laboratory'});
  const labRoom=await post('/rooms',admin,{department:lab._id,name:'Lab room'},201);
  await patch('/rooms/'+labRoom._id,admin,{name:'Lab room',open:false});
  await post('/rooms/'+labRoom._id+'/call-next',admin,undefined,409);
  await patch('/rooms/'+labRoom._id,admin,{name:'Lab room',open:true});
  await post('/staff',admin,{username:'reception',password,role:'reception'},201);
  await post('/staff',admin,{username:'operator',password,role:'operator',department:'opd'},201);
  const reception=await login('reception',password);
  const operator=await login('operator',password);
  assert.equal((await request('/auth/me',{token:reception})).role,'reception');
  assert.equal((await request('/rooms',{token:operator})).length,2);
  await request('/rooms/'+labRoom._id,{token:operator,status:403});
  await request('/staff',{token:operator,status:403});
  assert.equal((await request('/staff',{token:admin})).length,3);
  await patch('/staff/reception',admin,{disabled:true});
  await request('/auth/me',{token:reception,status:401});
  await patch('/staff/reception',admin,{disabled:false});

  const issue=(department='opd')=>post('/tokens',reception,{department},201);
  const tracking=slip=>request(slipperTrackingPath(slip));
  const call=(room,status=200)=>post('/rooms/'+room+'/call-next',operator,undefined,status);
  const move=(slip,status,token=operator,expected=200)=>patch('/tokens/'+slip._id+'/status',token,{status},expected);
  const first=await issue();
  const second=await issue();
  await move(first,'COMPLETED',operator,409);
  assert.equal((await tracking(second)).ahead,1);
  assert.equal((await request('/tokens?departmentId=opd&number='+first.number,{token:reception}))[0]._id,first._id);
  assert.equal((await call('opd-1'))._id,first._id);
  assert.deepEqual((await request('/display/opd')).calling,[{number:first.number,room:'Room 1'}]);
  assert.equal((await request('/rooms/opd-1',{token:operator})).active._id,first._id);
  await post('/tokens/'+first._id+'/recall',operator);
  await move(first,'SERVING');
  assert.equal((await request('/display/opd')).calling.length,0);
  await move(first,'COMPLETED');
  assert.equal((await tracking(first)).status,'COMPLETED');
  assert.equal((await call('opd-1'))._id,second._id);
  await move(second,'NO_SHOW');
  const cancelled=await issue();
  await move(cancelled,'CANCELLED',reception);
  const transferred=await issue();
  const transfer=await post('/tokens/'+transferred._id+'/transfer',operator,{department:lab._id});
  assert.equal((await tracking(transferred)).number,transfer.number);
  assert.equal((await tracking(transferred)).department,'Laboratory');
  assert.equal((await request('/departments/'+lab._id+'/queue',{token:admin}))[0]._id,transfer._id);

  const reportPath='?'+new URLSearchParams({day:first.day,departmentId:'opd'});
  const summary=await request('/reports/daily'+reportPath,{token:admin});
  assert.deepEqual([summary.total,summary.completed,summary.cancelled,summary.noShows],[3,1,1,1]);
  const {response,payload}=await request('/reports/daily.csv'+reportPath,{token:admin,raw:true});
  assert.match(response.headers.get('content-type'),/^text\/csv/);
  assert.match(response.headers.get('content-disposition'),/attachment; filename="?daily-report-\d{4}-\d{2}-\d{2}\.csv"?$/);
  const csvRows=payload.trimEnd().split('\r\n').map(row=>row.split(',').map(cell=>JSON.parse(cell)));
  assert.deepEqual(csvRows[1],csvRows[0].map(key=>String(summary[key]??'')));
  assert.equal((await request('/reports/daily?day=2000-01-01',{token:admin})).total,0);
  await request('/reports/daily.csv',{token:reception,status:403});

  await request('/audit-events',{token:operator,status:403});
  const audit=(params)=>request('/audit-events?'+new URLSearchParams(params),{token:admin});
  for(const departmentId of ['opd',lab._id]) {
    const {items}=await audit({departmentId,day:first.day,number:transferred.number});
    assert.ok(items.some(({event})=>event.action==='TRANSFERRED'));
  }
  assert.equal((await audit({day:'2000-01-01'})).items.length,0);
  const tiedAt=new Date();
  await tickets.updateOne({_id:first._id},{$set:{'history.$[].at':tiedAt}});
  const auditPage1=await audit({number:first.number,limit:2});
  const auditPage2=await audit({number:first.number,limit:2,page:2});
  assert.equal(auditPage1.hasNext,true);
  assert.equal(auditPage2.items.length,2);
  assert.equal(new Set([...auditPage1.items,...auditPage2.items].map(({id})=>id)).size,4);
  assert.deepEqual(await audit({number:first.number,limit:2,page:2}),auditPage2);

  const next=[await issue(),await issue()];
  await tickets.updateMany({_id:{$in:next.map(ticket=>ticket._id)}},{$set:{queuedAt:tiedAt}});
  assert.equal((await tracking(next[1])).ahead,1);
  const calls=await Promise.all([call('opd-1'),call('opd-2')]);
  assert.deepEqual(calls.map(ticket=>ticket._id).sort(),next.map(ticket=>ticket._id).sort());
  for(const ticket of calls) await move(ticket,'NO_SHOW');
  const sameRoom=[await issue(),await issue()];
  const sameRoomRequests=await Promise.all(Array.from({length:2},()=>fetch(origin+'/api/rooms/opd-1/call-next',{
    method:'POST',headers:{Authorization:'Bearer '+operator}
  })));
  assert.deepEqual(sameRoomRequests.map(response=>response.status).sort(),[200,409]);
  await Promise.all(sameRoomRequests.map(response=>response.json()));
  const active=await tickets.find({activeRoom:'opd-1'}).toArray();
  assert.deepEqual(active.map(ticket=>ticket._id),[sameRoom[0]._id]);
  assert.equal((await tickets.findOne({_id:sameRoom[1]._id})).status,'WAITING');
});

function slipperTrackingPath(slip) {
  return slip.trackingPath.replace(/^\/track\//,'/tracking/');
}
