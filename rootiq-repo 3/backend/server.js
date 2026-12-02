import 'dotenv/config';import express from 'express';import helmet from 'helmet';import cors from 'cors';import rateLimit from 'express-rate-limit';
import pg from 'pg';import bcrypt from 'bcryptjs';import jwt from 'jsonwebtoken';import {z} from 'zod';import crypto from 'crypto';import http from 'http';import {WebSocketServer} from 'ws';
const {JWT_SECRET,DATABASE_URL,PORT=3000,CORS_ORIGIN}=process.env;if(!JWT_SECRET||JWT_SECRET.length<24||!DATABASE_URL)throw new Error('Set JWT_SECRET (24+ chars) and DATABASE_URL');
const pool=new pg.Pool({connectionString:DATABASE_URL}),q=(t,p)=>pool.query(t,p);
const app=express();app.use(helmet({contentSecurityPolicy:{useDefaults:false,directives:{defaultSrc:["'self'"],scriptSrc:["'self'","'unsafe-inline'"],scriptSrcAttr:["'unsafe-inline'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'",'data:'],connectSrc:["'self'"]}}}),cors({origin:CORS_ORIGIN||false}),express.json({limit:'20kb'}),rateLimit({windowMs:6e4,limit:300}));
const wrap=f=>(a,b,c)=>f(a,b,c).catch(e=>{console.error(e);b.status(e.status||500).json({error:e.status?e.message:'Server error'})});
const fail=(s,m)=>{throw Object.assign(new Error(m),{status:s})};
const parse=(s,d)=>{const r=s.safeParse(d);if(!r.success)fail(400,r.error.issues.map(i=>i.path.join('.')+': '+i.message).join('; '));return r.data};
/* realtime */
const server=http.createServer(app),wss=new WebSocketServer({server,path:'/ws'}),socks=new Map();
wss.on('connection',(ws,req)=>{try{const t=new URL(req.url,'http://x').searchParams.get('token'),{id}=jwt.verify(t,JWT_SECRET);(socks.get(id)||socks.set(id,new Set()).get(id)).add(ws);ws.on('close',()=>socks.get(id)?.delete(ws))}catch{ws.close(1008)}});
const push=(uid,ev)=>socks.get(uid)?.forEach(w=>w.readyState===1&&w.send(JSON.stringify(ev)));
async function notify(uid,type,msg){const d=await q("select 1 from notifications where user_id=$1 and type=$2 and msg=$3 and ts>now()-interval '6 hours'",[uid,type,msg]);if(d.rowCount)return;await q('insert into notifications(user_id,type,msg)values($1,$2,$3)',[uid,type,msg]);push(uid,{t:'notification',type,msg})}
/* auth */
const sign=u=>jwt.sign({id:u.id},JWT_SECRET,{expiresIn:'7d'});
const auth=wrap(async(req,_,next)=>{try{req.uid=jwt.verify((req.headers.authorization||'').replace('Bearer ',''),JWT_SECRET).id}catch{fail(401,'Not authenticated')}next()});
const authLimit=rateLimit({windowMs:15*6e4,limit:20});
app.post('/api/auth/register',authLimit,wrap(async(req,res)=>{const d=parse(z.object({email:z.string().email(),password:z.string().min(8).max(100),name:z.string().min(2).max(80),farm:z.string().min(2).max(80),lat:z.number().min(-90).max(90),lon:z.number().min(-180).max(180)}),req.body);
 const r=await q('insert into users(email,pw_hash,name,farm,lat,lon)values($1,$2,$3,$4,$5,$6)on conflict do nothing returning id',[d.email.toLowerCase(),await bcrypt.hash(d.password,12),d.name,d.farm,d.lat,d.lon]);if(!r.rowCount)fail(409,'Email already registered');
 const uid=r.rows[0].id;await q("insert into zones(user_id,name,crop,soil)values($1,'Zone 1','Tomato','Loam')",[uid]);res.json({token:sign({id:uid})})}));
app.post('/api/auth/login',authLimit,wrap(async(req,res)=>{const d=parse(z.object({email:z.string().email(),password:z.string().max(100)}),req.body);const u=(await q('select * from users where email=$1',[d.email.toLowerCase()])).rows[0];
 if(!u||!await bcrypt.compare(d.password,u.pw_hash))fail(401,'Incorrect email or password');res.json({token:sign(u)})}));
/* TODO forgot-password: add a reset_tokens table and send mail via SMTP (nodemailer). Not implemented. */
app.get('/api/me',auth,wrap(async(req,res)=>{res.json((await q('select id,email,name,farm,lat,lon,mode from users where id=$1',[req.uid])).rows[0])}));
app.patch('/api/me',auth,wrap(async(req,res)=>{const d=parse(z.object({name:z.string().min(2).max(80).optional(),farm:z.string().min(2).max(80).optional(),lat:z.number().min(-90).max(90).optional(),lon:z.number().min(-180).max(180).optional(),mode:z.enum(['auto','manual']).optional()}),req.body);
 for(const[k,v]of Object.entries(d))await q(`update users set ${k}=$1 where id=$2`,[v,req.uid]);res.json({ok:true})}));
/* weather (Open-Meteo, no key) */
const wc=new Map();
async function weather(lat,lon){const k=lat.toFixed(2)+','+lon.toFixed(2),c=wc.get(k);if(c&&Date.now()-c.t<9e5)return c.d;
 try{const r=await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max&timezone=auto`,{signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw 0;const d=await r.json();wc.set(k,{t:Date.now(),d});return d}catch{if(c)return{...c.d,stale:true};return null}}
app.get('/api/weather',auth,wrap(async(req,res)=>{const u=(await q('select lat,lon from users where id=$1',[req.uid])).rows[0],w=await weather(u.lat,u.lon);w?res.json(w):fail(502,'Weather service unavailable')}));
/* decision engine */
export function decide({moisture,valid,threshold,rainP,rainMm,saturated}){
 if(!valid||moisture==null||moisture<0||moisture>100)return{a:'hold',r:'Sensor invalid or unavailable. Pump locked.'};
 if(saturated)return{a:'stop',r:'Persistent saturation. Irrigation blocked (possible waterlogging).'};
 if(moisture>=threshold)return{a:'skip',r:'Moisture above threshold.'};
 const rain=rainP>=60||rainMm>=5;
 if(rain&&moisture>=threshold-10)return{a:'delay',r:`Rain expected (${rainP}%, ${rainMm} mm); soil only slightly dry.`};
 return{a:'irrigate',r:rain?'Soil critically dry despite forecast rain.':'Below threshold, no significant rain expected.'}}
async function ctx(z,u){const r=(await q('select moisture,valid,ts from readings where zone_id=$1 order by ts desc limit 6',[z.id])).rows,l=r[0];
 const fresh=l&&Date.now()-new Date(l.ts)<5*6e4&&l.valid,w=await weather(u.lat,u.lon);
 return{moisture:l?.moisture,valid:!!fresh,threshold:z.threshold,rainP:w?.daily.precipitation_probability_max[0]??0,rainMm:w?.daily.precipitation_sum[0]??0,saturated:r.length>=6&&r.every(x=>x.valid&&x.moisture>=85),last:l}}
async function enqueue(z,action,minutes,mode,reason){if((await q("select 1 from commands where zone_id=$1 and status in('pending','sent') and created>now()-interval '2 minutes'",[z.id])).rowCount)return'A command is already in progress';
 await q('insert into commands(zone_id,action,minutes,mode,reason)values($1,$2,$3,$4,$5)',[z.id,action,minutes,mode,reason]);return''}
async function tickZone(z,u){const c=await ctx(z,u);
 if(!c.valid)await notify(u.id,'device','Sensor data missing or invalid. Pump locked.');
 if(c.valid&&c.moisture<z.threshold-8)await notify(u.id,'moisture',`Soil moisture too low (${Math.round(c.moisture)}%) in ${z.name}.`);
 if(c.valid&&c.moisture>=85)await notify(u.id,'moisture',`Soil moisture too high in ${z.name}.`);
 if(c.saturated)await notify(u.id,'waterlogging',`Possible waterlogging in ${z.name}. Check drainage.`);
 if(z.pump_on){let why='';if(!c.valid)why='Safety: sensor invalid';else if(c.saturated)why='Safety: saturation';else if(c.moisture>=z.target)why='Target moisture reached';else if(z.pump_ends&&new Date()>=new Date(z.pump_ends))why='Duration completed';
  if(why)await enqueue(z,'OFF',0,'auto',why);return}
 if(u.mode!=='auto')return;const d=decide(c);if(d.a!=='irrigate')return;
 if((await q("select 1 from irrigation_log where zone_id=$1 and ended>now()-interval '30 minutes'",[z.id])).rowCount)return;
 await enqueue(z,'ON',Math.min(15,z.max_min),'auto',d.r)}
setInterval(async()=>{try{const zs=(await q('select z.*,u.mode as umode from zones z join users u on u.id=z.user_id where z.device_id is not null')).rows;
 for(const z of zs){const u=(await q('select id,lat,lon,mode from users where id=$1',[z.user_id])).rows[0];await tickZone(z,u).catch(console.error);
  const h=(await q('select last_seen from device_health where zone_id=$1',[z.id])).rows[0];if(!h||Date.now()-new Date(h.last_seen)>3*6e4)await notify(u.id,'device','ESP32 offline: no data received for 3 minutes.')}}catch(e){console.error(e)}},30000);
/* user API */
const zoneOf=async(uid,id)=>{const z=(await q('select * from zones where id=$1 and user_id=$2',[id,uid])).rows[0];if(!z)fail(404,'Zone not found');return z};
app.get('/api/zones',auth,wrap(async(req,res)=>res.json((await q('select id,name,crop,soil,threshold,target,max_min,flow_lpm,device_id,pump_on,pump_ends from zones where user_id=$1 order by id',[req.uid])).rows)));
app.post('/api/zones',auth,wrap(async(req,res)=>{const d=parse(z.object({name:z.string().min(2).max(60),crop:z.string().max(40),soil:z.enum(['Sandy','Loam','Clay']),threshold:z.number().int().min(5).max(90),target:z.number().int().min(10).max(95)}),req.body);
 res.json((await q('insert into zones(user_id,name,crop,soil,threshold,target)values($1,$2,$3,$4,$5,$6)returning id',[req.uid,d.name,d.crop,d.soil,d.threshold,d.target])).rows[0])}));
app.post('/api/zones/:id/device',auth,wrap(async(req,res)=>{const zn=await zoneOf(req.uid,+req.params.id),key='rk_'+crypto.randomBytes(24).toString('hex'),id='RIQ-'+crypto.randomBytes(3).toString('hex').toUpperCase();
 await q('update zones set device_id=$1,key_hash=$2 where id=$3',[id,crypto.createHash('sha256').update(key).digest('hex'),zn.id]);res.json({device_id:id,api_key:key,note:'Shown once. Put it in the firmware.'})}));
app.get('/api/zones/:id/status',auth,wrap(async(req,res)=>{const zn=await zoneOf(req.uid,+req.params.id),u=(await q('select id,lat,lon,mode from users where id=$1',[req.uid])).rows[0],c=await ctx(zn,u);
 const h=(await q('select * from device_health where zone_id=$1',[zn.id])).rows[0];res.json({zone:zn.name,moisture:c.last?.moisture??null,sensorValid:c.valid,mode:u.mode,pump_on:zn.pump_on,decision:decide(c),waterlogging:c.saturated?'high':c.moisture>=80?'watch':'low',device:h||null})}));
app.get('/api/zones/:id/readings',auth,wrap(async(req,res)=>{const zn=await zoneOf(req.uid,+req.params.id),h=Math.min(+req.query.hours||24,720);
 res.json((await q("select to_timestamp(floor(extract(epoch from ts)/$3)*$3) as ts,avg(moisture) as moisture,bool_and(valid) as valid from readings where zone_id=$1 and ts>now()-($2||' hours')::interval group by 1 order by 1",[zn.id,h,h>48?600:60])).rows)}));
app.post('/api/zones/:id/pump',auth,wrap(async(req,res)=>{const d=parse(z.object({action:z.enum(['on','off']),minutes:z.number().int().min(1).max(60).optional()}),req.body),zn=await zoneOf(req.uid,+req.params.id);
 if(d.action==='off'){const e=await enqueue(zn,'OFF',0,'manual','Manual / emergency stop');if(e)await q("insert into commands(zone_id,action,minutes,mode,reason)values($1,'OFF',0,'manual','Emergency stop')",[zn.id]);return res.json({ok:true})}
 const u=(await q('select id,lat,lon,mode from users where id=$1',[req.uid])).rows[0],c=await ctx(zn,u);
 if(!c.valid)fail(409,'Blocked: sensor invalid or offline');if(c.saturated||c.moisture>=95)fail(409,'Blocked: soil saturated');if(zn.pump_on)fail(409,'Pump already running');
 const e=await enqueue(zn,'ON',Math.min(d.minutes||15,zn.max_min),'manual','Manual start');if(e)fail(429,e);res.json({ok:true,minutes:Math.min(d.minutes||15,zn.max_min)})}));
app.get('/api/history',auth,wrap(async(req,res)=>res.json((await q("select l.* from irrigation_log l join zones z on z.id=l.zone_id where z.user_id=$1 and l.started>now()-($2||' days')::interval order by l.started desc",[req.uid,Math.min(+req.query.days||30,365)])).rows)));
app.get('/api/history.csv',auth,wrap(async(req,res)=>{const r=(await q('select l.started,l.ended,l.minutes,l.litres_est,l.mode,l.reason from irrigation_log l join zones z on z.id=l.zone_id where z.user_id=$1 order by l.started desc',[req.uid])).rows;
 const e=v=>'"'+String(v??'').replace(/"/g,'""')+'"';res.type('text/csv').send('started,ended,minutes,litres_estimated,mode,reason\n'+r.map(x=>Object.values(x).map(e).join(',')).join('\n'))}));
app.get('/api/notifications',auth,wrap(async(req,res)=>res.json((await q('select * from notifications where user_id=$1 order by ts desc limit 200',[req.uid])).rows)));
app.post('/api/notifications/read',auth,wrap(async(req,res)=>{await q('update notifications set read=true where user_id=$1',[req.uid]);res.json({ok:true})}));
/* device API (Bearer device key) */
const dev=wrap(async(req,_,next)=>{const k=(req.headers.authorization||'').replace('Bearer ','');const z=(await q('select * from zones where key_hash=$1',[crypto.createHash('sha256').update(k).digest('hex')])).rows[0];if(!z)fail(401,'Bad device key');req.z=z;await q('insert into device_health(zone_id)values($1)on conflict(zone_id)do update set last_seen=now()',[z.id]);next()});
app.post('/api/device/readings',dev,wrap(async(req,res)=>{const d=parse(z.object({moisture:z.number().min(-1).max(101).nullable(),valid:z.boolean()}),req.body),ok=d.valid&&d.moisture!=null&&d.moisture>=0&&d.moisture<=100;
 await q('insert into readings(zone_id,moisture,valid)values($1,$2,$3)',[req.z.id,ok?d.moisture:null,ok]);push(req.z.user_id,{t:'reading',zone:req.z.id,moisture:ok?d.moisture:null,valid:ok});res.json({ok:true})}));
app.post('/api/device/health',dev,wrap(async(req,res)=>{const d=parse(z.object({rssi:z.number().int(),uptime_s:z.number().int().nonnegative(),fw:z.string().max(20),sensor_ok:z.boolean()}),req.body);
 await q('update device_health set rssi=$2,uptime_s=$3,fw=$4,sensor_ok=$5 where zone_id=$1',[req.z.id,d.rssi,d.uptime_s,d.fw,d.sensor_ok]);if(!d.sensor_ok)await notify(req.z.user_id,'device','Soil sensor disconnected.');res.json({ok:true})}));
app.get('/api/device/commands',dev,wrap(async(req,res)=>{const c=(await q("update commands set status='sent' where id=(select id from commands where zone_id=$1 and status='pending' and created>now()-interval '2 minutes' order by id limit 1)returning id,action,minutes",[req.z.id])).rows[0];
 await q("update commands set status='expired' where zone_id=$1 and status='pending' and created<=now()-interval '2 minutes'",[req.z.id]);res.json({command:c||null,max_min:req.z.max_min})}));
app.post('/api/device/pump-status',dev,wrap(async(req,res)=>{const d=parse(z.object({on:z.boolean(),minutes:z.number().int().min(0).max(60).optional(),command_id:z.number().int().optional()}),req.body),zn=req.z;
 if(d.command_id)await q("update commands set status='done' where id=$1 and zone_id=$2",[d.command_id,zn.id]);
 if(d.on&&!zn.pump_on){await q("update zones set pump_on=true,pump_started=now(),pump_ends=now()+($2||' minutes')::interval where id=$1",[zn.id,d.minutes||15]);await notify(zn.user_id,'irrigation','Irrigation started.')}
 if(!d.on&&zn.pump_on){const m=(Date.now()-new Date(zn.pump_started))/6e4,cm=(await q("select mode,reason from commands where zone_id=$1 order by id desc limit 1",[zn.id])).rows[0];
  await q('insert into irrigation_log(zone_id,started,ended,minutes,litres_est,mode,reason)values($1,$2,now(),$3,$4,$5,$6)',[zn.id,zn.pump_started,m,m*zn.flow_lpm,cm?.mode||'auto',cm?.reason||'']);
  await q('update zones set pump_on=false,pump_started=null,pump_ends=null where id=$1',[zn.id]);await notify(zn.user_id,'irrigation','Irrigation stopped.')}
 push(zn.user_id,{t:'pump',zone:zn.id,on:d.on});res.json({ok:true})}));
app.post('/api/device/sync',dev,wrap(async(req,res)=>res.json({threshold:req.z.threshold,target:req.z.target,max_min:req.z.max_min,server_time:Date.now()})));
import path from 'path';import {fileURLToPath} from 'url';
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)),'public')));
app.use((_,res)=>res.status(404).json({error:'Not found'}));
server.listen(PORT,()=>console.log('ROOT IQ API on :'+PORT));
