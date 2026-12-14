import express from 'express';
import { MongoClient } from 'mongodb';
import jwt from 'jsonwebtoken';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const {MONGODB_URI, JWT_SECRET, ADMIN_PASSWORD, PORT = 3000, HOST, HOSPITAL_TIME_ZONE = 'Asia/Kolkata'} = process.env;
if (!MONGODB_URI || !JWT_SECRET || JWT_SECRET.length < 32) throw Error('Set MONGODB_URI and a JWT_SECRET of at least 32 characters.');
const client = await new MongoClient(MONGODB_URI,{serverSelectionTimeoutMS:5000}).connect();
const db = client.db();
const tickets = db.collection('tickets');
const sequences = db.collection('sequences');
const staff = db.collection('staff');
const departments = db.collection('departments');
const rooms = db.collection('rooms');
const queueOrder = {queuedAt:1,day:1,sequence:1,_id:1};
try {
await tickets.createIndex({department:1, day:1, sequence:1}, {unique:true});
await tickets.createIndex({activeRoom:1}, {unique:true, sparse:true});
await tickets.createIndex({department:1,status:1,...queueOrder});
await tickets.createIndex({trackingKey:1}, {unique:true});
await departments.createIndex({code:1}, {unique:true});

if (!await staff.findOne({_id:'admin'})) {
  if (typeof ADMIN_PASSWORD !== 'string' || ADMIN_PASSWORD.length < 12) throw Error('Set an ADMIN_PASSWORD of at least 12 characters to bootstrap the administrator.');
  await staff.updateOne({_id:'admin'},{$setOnInsert:{role:'admin',password:hash(ADMIN_PASSWORD),department:null}},{upsert:true});
}
await departments.updateOne({_id:'opd'},{$setOnInsert:{code:'OPD',name:'General Outpatient'}},{upsert:true});
for (const n of [1,2]) {
  await rooms.updateOne({_id:'opd-'+n},{$setOnInsert:{department:'opd',name:'Room '+n,open:true}},{upsert:true});
}
} catch (error) {
  await client.close();
  throw error;
}

function hash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({limit:'16kb'}));
app.use('/api', (_req,res,next) => {res.set('Cache-Control','no-store'); next();});
const fail = (status,message) => {throw Object.assign(new Error(message),{status});};
const required = (value,label,max=80) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400,'Enter a valid '+label+'.');
  return value.trim();
};
const dayFormat = new Intl.DateTimeFormat('en-CA',{timeZone:HOSPITAL_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'});
const dayOf = date => dayFormat.format(date);
function validDay(day) {
  if(typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day) fail(400,'Use a valid date.');
  return day;
}
const date = () => new Date();
const getDepartment = async id => await departments.findOne({_id:id}) ?? fail(404,'Department not found.');
const getRoom = async id => await rooms.findOne({_id:id}) ?? fail(404,'Room not found.');
const getTicket = async id => await tickets.findOne({_id:id}) ?? fail(404,'Token not found.');
const event = (action, actor, details = {}) => ({action,actor,at:date(),...details});
const safeStaff = ({password, ...account}) => account;
const safeTicket = ({trackingKey, history, ...ticket}) => ticket;
const dailyReportDefaults = {total:0,completed:0,cancelled:0,noShows:0,averageWaitMinutes:null,averageServiceMinutes:null};

function auth(...roles) {
  return async (req,_res,next) => {
    let claims;
    try { claims = jwt.verify(req.headers.authorization?.split(' ')[1],JWT_SECRET,{algorithms:['HS256']}); }
    catch { fail(401,'Sign in to continue.'); }
    req.user = await staff.findOne({_id:claims.sub});
    if (!req.user || req.user.disabled) fail(401,'Account unavailable.');
    if (!roles.includes(req.user.role)) fail(403,'Access denied.');
    next();
  };
}
const admin = auth('admin');
const reception = auth('admin','reception');
const operator = auth('admin','operator');
const employee = auth('admin','reception','operator');
const checkDepartment = (user, department) => {
  if (user.role === 'operator' && user.department !== department) fail(403,'This department is outside your assignment.');
};

async function allocate(department) {
  const day = dayOf(date());
  const counter = await sequences.findOneAndUpdate({_id:department._id+':'+day},{$inc:{value:1}},{upsert:true,returnDocument:'after'});
  return {department:department._id,day,sequence:counter.value,number:department.code+'-'+String(counter.value).padStart(3,'0')};
}

app.post('/api/auth/login', async (req,res) => {
  const username = required(req.body?.username,'username').toLowerCase();
  const password = required(req.body?.password,'password',128);
  const account = await staff.findOne({_id:username});
  const stored = account?.password ?? hash('invalid','dummy');
  const calculated = hash(password,stored.split(':')[0]);
  if (!timingSafeEqual(Buffer.from(stored),Buffer.from(calculated)) || !account || account.disabled) fail(401,'Invalid username or password.');
  res.json({token:jwt.sign({},JWT_SECRET,{subject:account._id,expiresIn:'8h',algorithm:'HS256'}),account:safeStaff(account)});
});
app.get('/api/auth/me',employee,(req,res)=>res.json(safeStaff(req.user)));
app.get('/api/departments',employee,async (_req,res)=>res.json(await departments.find().sort({name:1}).toArray()));
app.post('/api/departments',admin,async (req,res)=>{
  const code = required(req.body?.code,'department code',8).toUpperCase();
  if (!/^[A-Z][A-Z0-9]*$/.test(code)) fail(400,'Use letters and numbers for the department code.');
  const record = {_id:randomUUID(),code,name:required(req.body?.name,'name')};
  await departments.insertOne(record);
  res.status(201).json(record);
});
app.patch('/api/departments/:id',admin,async (req,res)=>{
  await getDepartment(req.params.id);
  res.json(await departments.findOneAndUpdate({_id:req.params.id},{$set:{name:required(req.body?.name,'name')}},{returnDocument:'after'}));
});
app.get('/api/rooms',employee,async (req,res)=>{
  const filter = req.user.role === 'operator' ? {department:req.user.department} : {};
  res.json(await rooms.find(filter).sort({name:1}).toArray());
});
app.post('/api/rooms',admin,async (req,res)=>{
  const department=await getDepartment(required(req.body?.department,'department'));
  const record={_id:randomUUID(),department:department._id,name:required(req.body?.name,'room name'),open:true};
  await rooms.insertOne(record);
  res.status(201).json(record);
});
app.get('/api/rooms/:id',operator,async (req,res)=>{
  const room=await getRoom(req.params.id);
  checkDepartment(req.user,room.department);
  const active=await tickets.findOne({activeRoom:room._id});
  res.json({...room,active:active ? safeTicket(active) : null});
});
app.patch('/api/rooms/:id',admin,async (req,res)=>{
  await getRoom(req.params.id);
  if(typeof req.body?.open !== 'boolean') fail(400,'Provide room availability.');
  res.json(await rooms.findOneAndUpdate({_id:req.params.id},{$set:{name:required(req.body.name,'room name'),open:req.body.open}},{returnDocument:'after'}));
});
app.get('/api/staff',admin,async (_req,res)=>res.json((await staff.find().sort({_id:1}).toArray()).map(safeStaff)));
app.post('/api/staff',admin,async (req,res)=>{
  const username=required(req.body?.username,'username',48).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(username)) fail(400,'Use letters, numbers, dots, underscores or hyphens in usernames.');
  const role=req.body?.role;
  if (!['reception','operator'].includes(role)) fail(400,'Choose a staff role.');
  const password=required(req.body?.password,'password',128);
  if(password.length<12) fail(400,'Use at least 12 characters for the password.');
  const department=role==='operator' ? (await getDepartment(required(req.body?.department,'department')))._id : null;
  const account={_id:username,role,department,password:hash(password)};
  await staff.insertOne(account);
  res.status(201).json(safeStaff(account));
});
app.patch('/api/staff/:id',admin,async (req,res)=>{
  const account=await staff.findOne({_id:req.params.id});
  if(!account || account.role==='admin') fail(404,'Editable staff account not found.');
  if(typeof req.body?.disabled!=='boolean') fail(400,'Provide account availability.');
  const department=account.role==='operator' ? (await getDepartment(required(req.body.department,'department')))._id : null;
  res.json(safeStaff(await staff.findOneAndUpdate({_id:account._id},{$set:{department,disabled:req.body.disabled}},{returnDocument:'after'})));
});

app.post('/api/tokens',reception,async (req,res)=>{
  const department=await getDepartment(required(req.body?.department,'department'));
  const now=date();
  const token={_id:randomUUID(),trackingKey:randomBytes(24).toString('base64url'),...await allocate(department),status:'WAITING',
    issuedAt:now,queuedAt:now,history:[event('ISSUED',req.user._id,{department:department._id})]};
  await tickets.insertOne(token);
  res.status(201).json({...safeTicket(token),trackingPath:'/track/'+token.trackingKey});
});
app.get('/api/tokens',reception,async (req,res)=>{
  const department=await getDepartment(required(req.query.departmentId,'department'));
  const filter={department:department._id,day:dayOf(date())};
  if(req.query.number) filter.number=required(req.query.number,'token number').toUpperCase();
  const list=await tickets.find(filter).sort({sequence:-1}).limit(100).toArray();
  res.json(list.map(safeTicket));
});
app.get('/api/departments/:id/queue',employee,async (req,res)=>{
  checkDepartment(req.user,req.params.id);
  const list=await tickets.find({department:req.params.id,status:'WAITING'}).sort(queueOrder).toArray();
  res.json(list.map(safeTicket));
});
app.post('/api/rooms/:id/call-next',operator,async (req,res)=>{
  const room=await getRoom(req.params.id);
  checkDepartment(req.user,room.department);
  if (!room.open) fail(409,'This room is closed.');
  const now=date();
  const token=await tickets.findOneAndUpdate(
    {department:room.department,status:'WAITING'},
    {$set:{status:'CALLED',activeRoom:room._id,calledAt:now,lastCalledAt:now},
     $push:{history:event('CALLED',req.user._id,{room:room._id})}},
    {sort:queueOrder,returnDocument:'after'});
  if(!token) fail(409,'No patients are waiting.');
  res.json(safeTicket(token));
});
const transitions={
  CANCELLED:{from:'WAITING',roles:['admin','reception']},
  SERVING:{from:'CALLED',roles:['admin','operator'],field:'startedAt'},
  COMPLETED:{from:'SERVING',roles:['admin','operator'],field:'completedAt'},
  NO_SHOW:{from:'CALLED',roles:['admin','operator']}
};
app.patch('/api/tokens/:id/status',employee,async (req,res)=>{
  const status=req.body?.status;
  if(typeof status!=='string' || !Object.hasOwn(transitions,status)) fail(400,'Invalid status.');
  const transition=transitions[status];
  if(!transition.roles.includes(req.user.role)) fail(403,'Access denied.');
  const ticket=await getTicket(req.params.id);
  checkDepartment(req.user,ticket.department);
  const set={status};
  if(transition.field) set[transition.field]=date();
  const update={$set:set,$push:{history:event(status,req.user._id)}};
  if(status!=='SERVING') update.$unset={activeRoom:''};
  const updated=await tickets.findOneAndUpdate({_id:ticket._id,department:ticket.department,status:transition.from},update,{returnDocument:'after'});
  if(!updated) fail(409,'This status change is unavailable for the current token.');
  res.json(safeTicket(updated));
});
app.post('/api/tokens/:id/recall',operator,async (req,res)=>{
  const ticket=await getTicket(req.params.id);
  checkDepartment(req.user,ticket.department);
  const updated=await tickets.findOneAndUpdate({_id:ticket._id,department:ticket.department,status:'CALLED'},
    {$set:{lastCalledAt:date()},$push:{history:event('RECALLED',req.user._id)}},{returnDocument:'after'});
  if(!updated) fail(409,'Only a called token can be recalled.');
  res.json(safeTicket(updated));
});
app.post('/api/tokens/:id/transfer',operator,async (req,res)=>{
  const ticket=await getTicket(req.params.id);
  checkDepartment(req.user,ticket.department);
  const target=await getDepartment(required(req.body?.department,'destination'));
  if(ticket.department===target._id) fail(400,'Choose a different department.');
  if(ticket.status!=='WAITING') fail(409,'Only waiting tokens can be transferred.');
  const allocation=await allocate(target);
  const updated=await tickets.findOneAndUpdate({_id:ticket._id,department:ticket.department,sequence:ticket.sequence,day:ticket.day,status:'WAITING'},
    {$set:{...allocation,queuedAt:date()},$push:{history:event('TRANSFERRED',req.user._id,{from:ticket.department,to:target._id,previousNumber:ticket.number})}},
    {returnDocument:'after'});
  if(!updated) fail(409,'The token changed while you were transferring it.');
  res.json(safeTicket(updated));
});

app.get('/api/public/departments',async (_req,res)=>res.json(await departments.find().project({name:1}).sort({name:1}).toArray()));
app.get('/api/tracking/:key',async (req,res)=>{
  const ticket=await tickets.findOne({trackingKey:req.params.key});
  if(!ticket) fail(404,'Tracking link not found.');
  const department=await getDepartment(ticket.department);
  const room=ticket.activeRoom ? await getRoom(ticket.activeRoom) : null;
  const ahead=ticket.status==='WAITING' ? await tickets.countDocuments({department:ticket.department,status:'WAITING',
    $or:[
      {queuedAt:{$lt:ticket.queuedAt}},
      {queuedAt:ticket.queuedAt,day:{$lt:ticket.day}},
      {queuedAt:ticket.queuedAt,day:ticket.day,sequence:{$lt:ticket.sequence}}
    ]}) : null;
  res.json({number:ticket.number,status:ticket.status,department:department.name,room:room?.name,ahead});
});
app.get('/api/display/:id',async (req,res)=>{
  const department=await getDepartment(req.params.id);
  const [waiting,calling,roomList]=await Promise.all([
    tickets.countDocuments({department:department._id,status:'WAITING'}),
    tickets.find({department:department._id,status:'CALLED'}).sort({lastCalledAt:-1}).toArray(),
    rooms.find({department:department._id}).toArray()
  ]);
  const names=new Map(roomList.map(room=>[room._id,room.name]));
  res.json({department:department.name,waiting,calling:calling.map(ticket=>({number:ticket.number,room:names.get(ticket.activeRoom)}))});
});
async function dailyReport(query) {
  const day=validDay(query.day || dayOf(date()));
  const department=query.departmentId ? (await getDepartment(required(query.departmentId,'department')))._id : null;
  const [summary]=await tickets.aggregate([
    {$match:{day,...(department ? {department} : {})}},
    {$group:{_id:null,total:{$sum:1},
      completed:{$sum:{$cond:[{$eq:['$status','COMPLETED']},1,0]}},
      cancelled:{$sum:{$cond:[{$eq:['$status','CANCELLED']},1,0]}},
      noShows:{$sum:{$cond:[{$eq:['$status','NO_SHOW']},1,0]}},
      averageWaitMinutes:{$avg:{$divide:[{$subtract:['$calledAt','$queuedAt']},60000]}},
      averageServiceMinutes:{$avg:{$divide:[{$subtract:['$completedAt','$startedAt']},60000]}}
    }},
    {$project:{_id:0}}
  ]).toArray();
  return {day,department,...(summary ?? dailyReportDefaults)};
}
const csvCell = value => {
  const text=value===null || value===undefined ? '' : String(value);
  return '"'+text.replaceAll('"','""')+'"';
};
app.get('/api/reports/daily',admin,async (req,res)=>{
  res.json(await dailyReport(req.query));
});
app.get('/api/reports/daily.csv',admin,async (req,res)=>{
  const summary=await dailyReport(req.query);
  const columns=['day','department','total','completed','cancelled','noShows','averageWaitMinutes','averageServiceMinutes'];
  const csv=[columns,columns.map(column=>summary[column])].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
  res.type('text/csv; charset=utf-8');
  res.attachment('daily-report-'+summary.day+'.csv');
  res.send(csv);
});
app.get('/api/audit-events',admin,async (req,res)=>{
  const {departmentId,day,number,page='1',limit='25'}=req.query;
  if(typeof page!=='string' || !/^[1-9]\d{0,5}$/.test(page) ||
     typeof limit!=='string' || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit)>100) fail(400,'Use valid pagination values.');
  const department=departmentId ? (await getDepartment(required(departmentId,'department')))._id : null;
  const tokenNumber=number ? required(number,'token number').toUpperCase() : null;
  const filter={};
  if(day) filter.eventDay=validDay(day);
  if(department) filter.$or=[{eventDepartment:department},{'event.from':department}];
  if(tokenNumber) filter.$and=[{$or:[{token:tokenNumber},{'event.previousNumber':tokenNumber}]}];
  const items=await tickets.aggregate([
    {$set:{event:'$history'}},
    {$unwind:{path:'$event',includeArrayIndex:'eventIndex'}},
    {$set:{nextTransfer:{$first:{$filter:{
      input:{$slice:['$history',{$add:['$eventIndex',1]},{$size:'$history'}]},
      cond:{$eq:['$$this.action','TRANSFERRED']}
    }}}}},
    {$set:{
      eventDay:{$dateToString:{date:'$event.at',format:'%Y-%m-%d',timezone:HOSPITAL_TIME_ZONE}},
      eventDepartment:{$ifNull:['$event.to','$event.department','$nextTransfer.from','$department']},
      token:{$ifNull:['$nextTransfer.previousNumber','$number']}
    }},
    {$match:filter},
    {$sort:{'event.at':-1,_id:1,eventIndex:1}},
    {$skip:(Number(page)-1)*Number(limit)},
    {$limit:Number(limit)+1},
    {$project:{_id:0,id:{$concat:[{$toString:'$_id'},':',{$toString:'$eventIndex'}]},token:1,event:1}}
  ]).toArray();
  res.json({items:items.slice(0,Number(limit)),page:Number(page),hasNext:items.length>Number(limit)});
});
app.use('/api',(_req,_res)=>fail(404,'API route not found.'));
if(existsSync(resolve('dist','index.html'))){
  app.use(express.static(resolve('dist')));
  app.get('/{*path}',(_req,res)=>res.sendFile(resolve('dist','index.html')));
}
app.use((error,_req,res,_next)=>{
  if(error.code===11000) return res.status(409).json({error:'This value already exists or the room already has an active token.'});
  const status=error.status ?? 500;
  if(status>=500) console.error(error);
  res.status(status).json({error:status>=500 ? 'Something went wrong. Try again.' : error.message});
});
export const server = app.listen(Number(PORT),HOST);
server.once('listening',()=>console.log('QueuePulse API listening on '+server.address().port));
server.once('close',()=>{void client.close();});
