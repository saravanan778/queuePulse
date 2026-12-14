import React, {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import QRCode from 'qrcode';
import './style.css';

const labels={WAITING:'Waiting',CALLED:'Called',SERVING:'In service',COMPLETED:'Completed',CANCELLED:'Cancelled',NO_SHOW:'No-show'};
const path=location.pathname.split('/').filter(Boolean);
const state = {token:sessionStorage.getItem('queuepulse-token')};
async function api(url,method='GET',body) {
  const response=await fetch('/api'+url,{
    method,headers:{...(state.token ? {Authorization:'Bearer '+state.token} : {}),...(body ? {'Content-Type':'application/json'} : {})},
    body:body ? JSON.stringify(body) : undefined
  });
  const data=await response.json().catch(()=>null);
  if(!response.ok || data===null) throw Object.assign(new Error(data?.error||'QueuePulse API is unavailable. Try again shortly.'),{status:response.status});
  return data;
}
function useData(url, interval=0){
  const [result,setResult]=useState(null);
  const [error,setError]=useState('');
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    let active=true;
    setResult(null);
    setError('');
    if(!url) return;
    const fetchData=async()=>{
      try {const next=await api(url); if(active){setResult({url,data:next});setError('');}}
      catch(problem){if(active)setError(problem.message);}
    };
    fetchData();
    const timer=interval ? setInterval(fetchData,interval) : undefined;
    return()=>{active=false;clearInterval(timer);};
  },[url,interval,revision]);
  return {data:result?.url===url ? result.data : null,error,refresh:()=>refresh(value=>value+1)};
}
function ErrorText({error}){return error ? <p className="error" role="alert">{error}</p> : null;}
function DataStatus({query}){return query.error ? <ErrorText error={query.error}/> : query.data===null ? <p role="status">Loading…</p> : null;}
function DepartmentSelect({list,value,onChange,placeholder='Choose a department',exclude,required=true}){
  return <select aria-label="Department" required={required} value={value} onChange={event=>onChange(event.target.value)}>
    <option value="">{placeholder}</option>{list.filter(item=>item._id!==exclude).map(item=><option key={item._id} value={item._id}>{item.name}</option>)}</select>;
}
function useAction(){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function run(action){
    setBusy(true);setError('');
    try {await action();} catch(problem){setError(problem.message);} finally{setBusy(false);}
  }
  return {busy,error,run};
}
function formValues(event){return Object.fromEntries(new FormData(event.currentTarget));}

function Login({onSignIn}){
  const action=useAction();
  return <section className="panel narrow"><h1>Staff sign-in</h1><form onSubmit={event=>{
    event.preventDefault();
    const fields=formValues(event);
    action.run(async()=>{const result=await api('/auth/login','POST',fields);
      state.token=result.token;sessionStorage.setItem('queuepulse-token',result.token);onSignIn(result.account);});
  }}>
    <label>Username<input name="username" autoComplete="username" required /></label>
    <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
    <button disabled={action.busy}>Sign in</button><ErrorText error={action.error}/>
  </form></section>;
}
function TokenSlip({slip,department}){
  const [qr,setQr]=useState('');
  const url=location.origin+slip.trackingPath;
  useEffect(()=>{
    let active=true;
    setQr('');
    QRCode.toDataURL(url,{width:180,margin:2}).then(result=>{if(active)setQr(result);}).catch(()=>{});
    return()=>{active=false;};
  },[url]);
  return <section className="panel slip"><h2>{slip.number}</h2><p>{department}</p>{qr&&<img src={qr} width="180" height="180" alt="QR code for patient tracking"/>}
    <p><a href={url} target="_blank" rel="noreferrer">Open patient tracking</a></p><p className="print-url">{url}</p>
    <button className="no-print" onClick={()=>print()}>Print slip</button></section>;
}
function Reception({departments}){
  const [department,setDepartment]=useState('');
  const [search,setSearch]=useState('');
  const [slip,setSlip]=useState(null);
  const queue=useData(department?'/departments/'+department+'/queue':null,5000);
  const tokens=useData(department?'/tokens?departmentId='+department+'&number='+encodeURIComponent(search.trim()):null,5000);
  const action=useAction();
  function reload(){queue.refresh();tokens.refresh();}
  return <><h1>Reception</h1><div className="grid"><section className="panel"><h2>Check in</h2>
    <form onSubmit={event=>{event.preventDefault();action.run(async()=>{const token=await api('/tokens','POST',{department});
      setSlip({...token,departmentName:departments.find(item=>item._id===department)?.name});reload();});}}>
      <DepartmentSelect list={departments} value={department} onChange={value=>{setDepartment(value);setSearch('');}}/>
      <button disabled={action.busy||!department}>Issue token</button>
    </form>{department&&<p>{queue.data ? queue.data.length+' waiting' : 'Checking queue…'}</p>}
    <ErrorText error={queue.error}/><ErrorText error={action.error}/></section>
    {slip&&<TokenSlip slip={slip} department={slip.departmentName}/>}</div>
    {department&&<section className="panel"><h2>Today's tokens</h2><label>Find a token<input value={search} placeholder="OPD-001" onChange={event=>setSearch(event.target.value)}/></label>
      <DataStatus query={tokens}/>{tokens.data?.length===0&&<p>No matching tokens.</p>}
      <ul>{tokens.data?.map(token=><li key={token._id}><strong>{token.number}</strong><span>{labels[token.status]}</span>
        {token.status==='WAITING'&&<button className="secondary" disabled={action.busy} onClick={()=>action.run(async()=>{
          await api('/tokens/'+token._id+'/status','PATCH',{status:'CANCELLED'});reload();
        })}>Cancel token</button>}</li>)}</ul></section>}
  </>;
}
function Rooms(){
  const rooms=useData('/rooms',5000);
  return <><h1>Service rooms</h1><DataStatus query={rooms}/><div className="grid">{rooms.data?.map(room=>
    <a className="panel room-link" key={room._id} href={'/staff/rooms/'+room._id}><strong>{room.name}</strong><span>{room.open?'Open':'Closed'}</span></a>)}</div>
    {rooms.data?.length===0&&<p>No rooms assigned.</p>}</>;
}
function Room({id,departments}){
  const room=useData('/rooms/'+id,3500);
  const current=room.data;
  const queue=useData(current?'/departments/'+current.department+'/queue':null,3500);
  const action=useAction();
  const [transfer,setTransfer]=useState('');
  const [destination,setDestination]=useState('');
  const active=current?.active;
  function change(url,method='POST',body){
    action.run(async()=>{try {await api(url,method,body);} finally {room.refresh();queue.refresh();}});
  }
  function status(value){change('/tokens/'+active._id+'/status','PATCH',{status:value});}
  return <><a href="/staff/rooms">All rooms</a><h1>{current?.name??'Service room'}</h1><DataStatus query={room}/>
  {current&&<div className="grid"><section className="panel"><h2>Current patient</h2>
    {active?<><div className="number">{active.number}</div><p>{labels[active.status]}</p><div className="actions">
      {active.status==='CALLED'&&<><button disabled={action.busy} onClick={()=>status('SERVING')}>Start service</button>
      <button className="secondary" disabled={action.busy} onClick={()=>change('/tokens/'+active._id+'/recall')}>Recall</button>
      <button className="secondary" disabled={action.busy} onClick={()=>status('NO_SHOW')}>Mark no-show</button></>}
      {active.status==='SERVING'&&<button disabled={action.busy} onClick={()=>status('COMPLETED')}>Complete visit</button>}</div></>:
      <><p>{current.open?'No active patient.':'Room is closed.'}</p><button disabled={!current.open||action.busy||!queue.data?.length} onClick={()=>change('/rooms/'+id+'/call-next')}>Call next</button></>}
    <ErrorText error={action.error}/></section>
    <section className="panel"><h2>Waiting queue</h2><DataStatus query={queue}/>{queue.data?.length===0&&<p>No patients waiting.</p>}
      <ul>{queue.data?.map(token=><li key={token._id}><strong>{token.number}</strong><button className="secondary" disabled={action.busy} onClick={()=>{setTransfer(token._id);setDestination('');}}>Transfer</button></li>)}</ul>
      {queue.data?.some(token=>token._id===transfer)&&<form onSubmit={event=>{event.preventDefault();change('/tokens/'+transfer+'/transfer','POST',{department:destination});}}>
        <DepartmentSelect list={departments} value={destination} onChange={setDestination} exclude={current.department} placeholder="Transfer to department"/>
        <div className="actions"><button disabled={action.busy||!destination}>Confirm transfer</button><button type="button" className="secondary" onClick={()=>setTransfer('')}>Cancel</button></div>
      </form>}</section></div>}</>;
}

function Tracking({trackingKey}){
  const query=useData('/tracking/'+encodeURIComponent(trackingKey),3500);
  const ticket=query.data;
  return <section className="panel narrow patient"><h1>Patient tracking</h1><DataStatus query={query}/>
    {ticket&&<><p>{ticket.department}</p><div className="number">{ticket.number}</div><p className="pill">{labels[ticket.status]}</p>
    {ticket.ahead!==null&&<p>{ticket.ahead===0?'You are next in the queue.':ticket.ahead+' waiting ahead of you.'}</p>}
    {ticket.room&&<h2>{ticket.status==='CALLED'?'Please proceed to ':''}{ticket.room}</h2>}</>}</section>;
}
function Display({id}){
  const query=useData('/display/'+encodeURIComponent(id),3500);
  return <section className="display"><h1>{query.data?.department??'Waiting-room display'}</h1><DataStatus query={query}/>
    {query.data&&<><p className="pill">{query.data.waiting} waiting</p><h2>Now calling</h2>
      {query.data.calling.length===0&&<p>No tokens are being called.</p>}
      <div className="grid">{query.data.calling.map(token=><article className="panel" key={token.number}><div className="number">{token.number}</div><h2>{token.room}</h2></article>)}</div></>}</section>;
}
function Home(){
  const departments=useData('/public/departments');
  return <section className="panel"><h1>Outpatient queues</h1><p>Select your department to see the waiting-room board.</p><DataStatus query={departments}/>
    <ul>{departments.data?.map(department=><li key={department._id}><a href={'/display/'+department._id}>{department.name}</a></li>)}</ul><a href="/login">Staff sign-in</a></section>;
}
function Admin({section,departments,refreshDepartments}){
  const resource='/'+section;
  const query=useData(resource);
  const action=useAction();
  const [edit,setEdit]=useState(null);
  const [department,setDepartment]=useState('');
  const [role,setRole]=useState('reception');
  function open(record){
    setEdit(record);
    setRole(record?.role??'reception');
    setDepartment(record?.department??'');
  }
  function save(event){
    event.preventDefault();
    const fields=formValues(event);
    const payload={...fields,department,role,open:fields.open==='on',disabled:fields.disabled==='on'};
    action.run(async()=>{await api(resource+(edit?'/'+edit._id:''),edit?'PATCH':'POST',payload);
      open(null);query.refresh();if(section==='departments')refreshDepartments();});
  }
  return <><h1>{section==='staff'?'Staff accounts':section==='rooms'?'Manage rooms':'Manage departments'}</h1><div className="grid">
    <section className="panel"><h2>Records</h2><DataStatus query={query}/><ul>{query.data?.map(record=><li key={record._id}>
      <div><strong>{record.name??record._id}</strong><small>{record.code??(record.role?record.role+(record.disabled?' · Disabled':''):(record.open?'Open':'Closed'))}</small></div>
      {record.role!=='admin'&&<button className="secondary" onClick={()=>open(record)}>Edit</button>}</li>)}</ul></section>
    <section className="panel"><h2>{edit?'Edit record':'Add record'}</h2>
      <form key={edit?._id??'new'} onSubmit={save}>
        {section==='staff'?<>
          {edit?<p>{edit._id} · {edit.role}</p>:<><label>Username<input name="username" required maxLength="48"/></label>
            <label>Password<input name="password" type="password" minLength="12" maxLength="128" required/></label>
            <label>Role<select value={role} onChange={event=>setRole(event.target.value)}><option value="reception">Reception</option><option value="operator">Room staff</option></select></label></>}
          {role==='operator'&&<DepartmentSelect list={departments} value={department} onChange={setDepartment}/>}
          {edit&&<label className="check"><input type="checkbox" name="disabled" defaultChecked={edit.disabled}/> Disable account</label>}
        </>:<>
          <label>Name<input name="name" defaultValue={edit?.name} required maxLength="80"/></label>
          {section==='departments'&&!edit&&<label>Code<input name="code" maxLength="8" required/></label>}
          {section==='rooms'&&!edit&&<DepartmentSelect list={departments} value={department} onChange={setDepartment}/>}
          {section==='rooms'&&edit&&<label className="check"><input type="checkbox" name="open" defaultChecked={edit.open}/> Open for calls</label>}
        </>}
        <div className="actions"><button disabled={action.busy}>{edit?'Save changes':'Create'}</button>{edit&&<button type="button" className="secondary" onClick={()=>open(null)}>Cancel</button>}</div>
        <ErrorText error={action.error}/>
      </form>
    </section></div></>;
}
function Reports({departments}){
  const [day,setDay]=useState('');
  const [department,setDepartment]=useState('');
  const query=useData('/reports/daily?'+new URLSearchParams({day,departmentId:department}));
  const exportAction=useAction();
  async function exportCsv(){
    const params=new URLSearchParams({day:query.data.day,departmentId:department});
    const response=await fetch('/api/reports/daily.csv?'+params,{headers:state.token?{Authorization:'Bearer '+state.token}:{}});
    if(!response.ok){
      const problem=await response.json().catch(()=>null);
      throw new Error(problem?.error||'Unable to export report.');
    }
    const download=URL.createObjectURL(await response.blob());
    const link=document.createElement('a');
    link.href=download;
    link.download='daily-report-'+query.data.day+'.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(download),1000);
  }
  const stats=[['total','Tokens'],['completed','Completed'],['noShows','No-shows'],['cancelled','Cancelled'],['averageWaitMinutes','Average wait (min)'],['averageServiceMinutes','Average service (min)']];
  return <><h1>Daily reports</h1><section className="panel"><div className="actions"><label>Date<input type="date" value={day||query.data?.day||''} onChange={event=>setDay(event.target.value)}/></label>
    <DepartmentSelect list={departments} value={department} onChange={setDepartment} required={false} placeholder="All departments"/></div>
    <button disabled={!query.data||exportAction.busy} onClick={()=>exportAction.run(exportCsv)}>Export CSV</button><ErrorText error={exportAction.error}/>
    <DataStatus query={query}/>{query.data&&<div className="stats">{stats.map(([key,label])=><div key={key}><strong>{query.data[key]===null?'—':Number(query.data[key].toFixed(1))}</strong><small>{label}</small></div>)}</div>}</section></>;
}
function Activity({departments}){
  const [filters,setFilters]=useState({day:'',departmentId:'',number:''});
  const [department,setDepartment]=useState('');
  const [page,setPage]=useState(1);
  const query=useData('/audit-events?'+new URLSearchParams({...filters,page}));
  function applyFilters(event){
    event.preventDefault();
    const {day,number}=formValues(event);
    setFilters({day,departmentId:department,number:number.trim()});
    setPage(1);
  }
  return <section className="panel"><h1>Activity log</h1>
    <form className="actions" onSubmit={applyFilters}>
      <label>Date<input type="date" name="day"/></label>
      <DepartmentSelect list={departments} value={department} onChange={setDepartment} required={false} placeholder="All departments"/>
      <label>Token number<input name="number" maxLength="80"/></label>
      <button>Apply filters</button>
    </form>
    <DataStatus query={query}/>{query.data?.items.length===0&&<p>No activity matches these filters.</p>}
    <ul>{query.data?.items.map(({id,token,event})=><li key={id}><strong>{event.action.replaceAll('_',' ')} · {token}</strong><span>{event.actor} · {new Date(event.at).toLocaleString()}</span></li>)}</ul>
    <div className="actions">
      <button className="secondary" disabled={page===1||!query.data} onClick={()=>setPage(page-1)}>Previous</button>
      <span>Page {page}</span>
      <button className="secondary" disabled={!query.data?.hasNext} onClick={()=>setPage(page+1)}>Next</button>
    </div></section>;
}
function Workspace(){
  const accountQuery=useData(state.token?'/auth/me':null);
  const [account,setAccount]=useState(null);
  const user=account??accountQuery.data;
  const departments=useData(user?'/departments':null);
  if(!user&&state.token&&!accountQuery.error)return <p role="status">Checking session…</p>;
  if(!user)return <Login onSignIn={setAccount}/>;
  const admin=user.role==='admin';
  const reception=admin||user.role==='reception';
  const operator=admin||user.role==='operator';
  const section=path[1];
  let page;
  if(path[0]==='admin'&&admin){
    if(section==='reports')page=<Reports departments={departments.data??[]}/>;
    else if(section==='activity')page=<Activity departments={departments.data??[]}/>;
    else if(['departments','rooms','staff'].includes(section))page=<Admin section={section} departments={departments.data??[]} refreshDepartments={departments.refresh}/>;
  }else if(path[0]==='staff'){
    if(section==='reception'&&reception)page=<Reception departments={departments.data??[]}/>;
    if(section==='rooms'&&operator)page=path[2]?<Room id={path[2]} departments={departments.data??[]}/>:<Rooms/>;
  }else if(path[0]==='login'){
    page=reception?<Reception departments={departments.data??[]}/>:<Rooms/>;
  }
  return <><nav aria-label="Staff workspace">
    {reception&&<a href="/staff/reception">Reception</a>}{operator&&<a href="/staff/rooms">Rooms</a>}
    {admin&&[['departments','Departments'],['rooms','Manage rooms'],['staff','Staff'],['reports','Reports'],['activity','Activity']].map(([key,label])=><a key={key} href={'/admin/'+key}>{label}</a>)}
    <button className="secondary" onClick={()=>{sessionStorage.removeItem('queuepulse-token');location.assign('/login');}}>Sign out</button>
  </nav><ErrorText error={departments.error}/>{page??<p>This page is unavailable for your account.</p>}</>;
}
function App(){
  let page=<Home/>;
  if(path[0]==='track'&&path[1])page=<Tracking trackingKey={path[1]}/>;
  if(path[0]==='display'&&path[1])page=<Display id={path[1]}/>;
  if(['login','staff','admin'].includes(path[0]))page=<Workspace/>;
  return <><header><a className="brand" href="/"><span aria-hidden="true">+</span> QueuePulse</a><span>Hospital outpatient services</span></header><main>{page}</main></>;
}
createRoot(document.getElementById('root')).render(<App/>);
