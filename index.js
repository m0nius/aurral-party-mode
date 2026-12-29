import fs from 'node:fs'
import path from 'node:path'

function file(c,key){return path.join(c.dataFolder,Number(c.user.id)+'-'+key+'.json')}
function save(c,k,v){
 const f=file(c,k)
 fs.mkdirSync(c.dataFolder,{recursive:true})
 fs.writeFileSync(f+'.tmp',JSON.stringify(v))
 fs.renameSync(f+'.tmp',f)
}
function load(c,k,fallback=[]){
 const f=file(c,k)
 return fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):fallback
}
async function call(c,route,data,engine=false){
 const base=engine?'http://party-engine:3020':c.userApi.url
 const headers={'Content-Type':'application/json'}
 if(!engine)headers['X-Api-Key']=c.userApi.key
 else if(c.settings?.pair)headers['X-Party-Key']=c.settings.pair
 const r=await fetch(base+route,{redirect:'error',headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(3500)})
 if(!r.ok)throw Error(route+' · '+r.status)
 return r.json()
}
async function engine(c,r,data={}){
 if(!c.settings?.sidecar){
  if(r==='/features')return []
  if(r==='/status')return {native:true,requests:[]}
  throw Error('Enable the companion service to use guest requests.')
 }
 return call(c,r,{...data,user:c.user.id},true)
}
const key=t=>[t.artist,t.title].join('|').toLowerCase().trim()
const norm=t=>({id:Number(t.libraryTrackId),title:t.trackName||t.title,artist:t.artistName||t.artist,duration:t.durationMs})
async function playlist(c){
 const files=new Map()
 for(const t of c.playlist.tracks)files.set(key(t),files.has(key(t))?null:t.path)
 const jobs=await call(c,'/playlists/jobs/'+encodeURIComponent(c.playlist.id))
 const seen=new Set(),songs=[]
 for(const j of jobs){
  const t=norm(j)
  if(!Number.isSafeInteger(t.id)||t.id<1||seen.has(t.id))continue
  seen.add(t.id)
  songs.push({...t,path:files.get(key(t))})
 }
 if(!songs.length)throw Error('No playable local tracks. Check the playlist’s library matches.')
 return songs
}
async function prepare(c,k){
 save(c,'preview3','')
 save(c,'draft',{})
 const songs=await playlist(c)
 const sample=songs.length<=32?songs:Array.from({length:32},(_,i)=>songs[Math.floor(i*songs.length/32)])
 await engine(c,'/features',{tracks:sample.map(({artist,title})=>({artist,title})),paths:sample.map(t=>t.path),prepare:c.settings?.scan!==false})
 save(c,k,{id:String(c.playlist.id),name:c.playlist.name,songs,revision:Date.now()})
 return {refresh:'page',message:clip(c.playlist.name)+' · '+songs.length+' tracks selected.'+(c.settings?.sidecar?' Analysis requested.':'')}
}
function distinct(list){return [...new Map(list.map(t=>[t.id,t])).values()]}
function allowed(c,t){
 const blocked=(c.settings?.block||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean)
 return !blocked.includes((t.artist||'').toLowerCase().trim())
}
function context(c){
 if(c.snapshot)return {...c.snapshot,a:c.snapshot.a.filter(t=>allowed(c,t)),b:c.snapshot.b.filter(t=>allowed(c,t))}
 const a=c.sourceOverride||load(c,'a',{}).songs||[],b=load(c,'b',{}).songs||[]
 return {a:a.filter(t=>allowed(c,t)),b:b.filter(t=>allowed(c,t)),h:load(c,'recent'),pool:distinct([...a,...b])}
}
function diff(a,b,settings={}){
 const mood=Number(settings.mood??30)
 const lang=Number(settings.language??10)
 let sum=0,w=0
 for(const [field,weight,range] of [['mood',mood],['genre',20],['energy',20,1],['bpm',15,45],['language',lang],['initialkey',5]]){
  const x=a.f?.[field],y=b.f?.[field]
  if(x==null||y==null||field==='bpm'&&(!x||!y))continue
  sum+=weight*(range?Math.min(1,Math.abs(x-y)/range):Number(x!==y));w+=weight
 }
 const tags=t=>t.f?.mood?[t.f.mood]:t.f?.moods||[]
 const x=tags(a),y=tags(b)
 if(x.length&&y.length){
  if(!a.f.mood||!b.f.mood){
   sum+=mood*(1-x.filter(k=>y.includes(k)).length/new Set([...x,...y]).size)
   w+=mood
  }
 }else{
  for(const k of ['brightness','pulse','dynamic']){
   const x=a.f?.[k],y=b.f?.[k]
   if(Number.isFinite(x)&&Number.isFinite(y)){sum+=Math.abs(x-y)*mood/6;w+=mood/6}
  }
 }
 return w?sum/w:null
}
function score(t,history,a,settings){
 let sum=0,w=0
 function add(s,n){const d=diff(t,s,settings);if(d!==null){sum+=n*d;w+=n}}
 history.slice(0,3).forEach((s,i)=>add(s,[45,25,15][i]))
 for(const s of a)add(s,15/a.length)
 return w?sum/w:null
}
async function planner(c,extra=[]){
 const {a,b,h,pool}=context(c)
 const all=distinct([...extra,...pool])
 const sampled=s=>s.length<=32?s:Array.from({length:32},(_,i)=>s[Math.floor(i*s.length/32)])
 const recent=h.map(t=>all.find(s=>s.id===t.id)||t)
 const items=distinct([...recent,...extra,...sampled(a),...sampled(b)]).slice(0,100)
 const features=await engine(c,'/features',{tracks:items.map(({artist,title})=>({artist,title})),paths:items.map(t=>t.path),prepare:c.settings?.scan!==false}).catch(()=>[])
 const map=new Map(items.map((t,i)=>[t.id,features[i]]))
 for(const t of [...all,...a,...b,...recent,...extra])t.f=map.get(t.id)
 const used=new Set([...h,...extra].map(t=>t.id))
 async function bridge(hist,to,steps=1,exclude=[]){
  const profile=sampled(a).filter(t=>t.f&&Object.keys(t.f).length)
  for(const t of [...exclude,...hist])used.add(t.id)
  if(!hist.length||!to||hist[0].id===to.id)return []
  const chosen=[]
  for(let i=1;i<=steps;i++){
  const fraction=i/(steps+1)
  const ranked=items.filter(t=>allowed(c,t)&&!used.has(t.id)&&t.id!==to.id).map(t=>{
   const left=score(t,hist,profile,c.settings),right=diff(t,to,c.settings)
   const prev=chosen.at(-1)||hist[0]
   const penalty=(prev.artist&&prev.artist===t.artist?0.12:0)+0.1*(diff(prev,t,c.settings)??0.5)
   return {t,cost:left===null||right===null?Infinity:penalty+Math.max(left*(1-fraction),right*fraction)+.15*(left+right)}
  }).filter(x=>isFinite(x.cost)).sort((x,y)=>x.cost-y.cost)
  const candidate=ranked[0]?.t
  if(!candidate)break
  used.add(candidate.id);chosen.push(candidate)
  }
  if(chosen.length)return chosen
  let pick
  if(!pick&&c.userApi){
   const result=await call(c,'/library/bridge',{from:hist[0].id,to:to.id,length:5,avoid:[...used].filter(id=>id!==to.id&&id!==hist[0].id).slice(0,18)}).catch(()=>null)
   const options=(result?.tracks||[]).map(norm).filter(t=>t.id&&t.id!==to.id&&allowed(c,t)&&!used.has(t.id)&&!hist.some(h=>h.id===t.id))
   if(options.length>=steps){
    const picked=Array.from({length:steps},(_,i)=>options[Math.floor((i+.5)*options.length/steps)])
    for(const t of picked)used.add(t.id)
    return picked
   }
   pick=options[Math.floor(options.length/2)]
  }
  if(!pick)return []
  used.add(pick.id);return [pick]
 }
 return {a,b,recent,bridge,known:features.filter(x=>x&&Object.keys(x).length).length,tagged:features.filter(x=>x?.mood||x?.moods?.length).length}
}
function result(songs,mode='queueNext',message='Party Mode'){
 const trackIds=songs.map(t=>t.id)
 if(!trackIds.length||trackIds.length>200)throw Error('Choose between 1 and 200 tracks.')
 return {message:message+' · '+trackIds.length+' tracks',playback:{mode,trackIds,label:'Party Mode'}}
}
const title=t=>[t.artist,t.title].filter(Boolean).join(' · ')||'Track '+t.id
const refresh=message=>({message,refresh:'page'})
const clip=(s,n=180)=>String(s).slice(0,n)
const plan=c=>load(c,'plan',null)
const timeLabel=ms=>new Date(ms).toLocaleTimeString('en-GB',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit'})
function deadline(input,now=Date.now()){
 const when=input.trim().toLowerCase()
 if(when==='now')return {kind:'now'}
 if(when==='end')return {kind:'end'}
 if(/^#[1-9]\d{0,2}$/.test(when))return {kind:'count',remaining:Number(when.slice(1))}
 if(/^\+[1-9]\d{0,3}$/.test(when)&&+when<=1440)return {kind:'time',at:now+Number(when)*60000}
 if(/^([01]\d|2[0-3]):[0-5]\d$/.test(when)){
  const end=new Date(now)
  end.setHours(...when.split(':').map(Number),0,0)
  if(+end<=now)end.setDate(end.getDate()+1)
  return {kind:'time',at:+end}
 }
 throw Error('Use Now, +30, 21:00, #5 or End.')
}
function remember(c,state){
 const t=state.track
 if(state.status!=='playing'||t?.isPreview||!Number(t?.libraryTrackId)||!t.entryId)return false
 const h=load(c,'recent')
 if(h[0]?.entry!==t.entryId)save(c,'recent',[{...norm(t),entry:t.entryId},...h].slice(0,3))
 return true
}
function ready(p,state,now=Date.now()){
 if(p.kind==='count'){
  if(p.last&&p.last!==state.track.entryId)p.remaining--
  p.last=state.track.entryId
  return p.remaining<=1
 }
 const seconds=Number(state.duration)||Number(state.track.durationMs||0)/1000
 return p.at<=now+Math.max(0,seconds-(state.position||0))*1000
}
async function mix(c,values){
 const {a,b,recent,bridge,known,tagged}=await planner(c)
 if(!b.length)throw Error('Choose a target playlist first.')
 const blocked=new Set(recent.map(t=>t.id))
 const limit=Math.min(196,Math.max(1,Math.floor(values.limit||196)))
 const target=b.filter(t=>!blocked.has(t.id)).slice(0,limit)
 if(!target.length)throw Error('All target tracks played recently. Pick another playlist.')
 const targets=new Set(b.map(x=>x.id))
 const old=a.filter(t=>!blocked.has(t.id)&&!targets.has(t.id))
 const lead=[]
 let label='Direct'
 if(values.mode==='smart'){
  const steps=Math.max(1,Math.min(3,Number(values.steps)||1))
  lead.push(...await bridge(recent,target[0],steps))
  if(lead.length)label='Smart · '+lead.length+' bridge track(s)'
 }
 const rest=target.filter(t=>!lead.some(x=>x.id===t.id))
 if(values.mode!=='direct'&&!lead.length){
  for(const t of old.slice(0,2)){
   if(rest.length<2)break
   lead.push(rest.shift(),t)
  }
  if(lead.length)label='Soft'
 }
 if(values.mode==='smart'&&!label.startsWith('Smart'))label+=' · Smart fallback'
 const songs=[...lead,...rest]
 const summary=label+' · '+songs.length+' tracks'+(c.settings?.sidecar?' · '+known+' profiles, '+tagged+' with mood tags':' · Aurral')
 return {songs,summary,detail:[...lead.map(t=>'↳ '+title(t)),...rest.slice(0,3).map(title)].join('\n')}
}
// Only the explicitly configured host credential can authorize future events.
// Do not forward it to the analysis container, to redirects or to other accounts.
async function host(c){
 if(!c.settings?.timerKey)throw Error('Add the host’s personal API key in plugin settings for timed changes.')
 const ctx={...c,userApi:{url:'http://127.0.0.1:3001/api',key:c.settings.timerKey}}
 const me=await call(ctx,'/auth/me')
 if(!me.user||me.user.id!==c.user.id||me.user.id<=0)throw Error('The timer key belongs to a different account.')
 return ctx
}
function advance(c,p,message){
 const [next,...rest]=p.future||[]
 if(!next)return done(c,message)
 save(c,'plan',{...next,future:rest})
 save(c,'notice3',message+' · Next change at '+timeLabel(next.at))
}
function done(c,message){
 save(c,'notice3',message)
 save(c,'plan',null)
}
async function tick(c,state){
 if(!remember(c,state))return
 const p=plan(c)
 if(!p||p.busy)return
 if(p.expires<Date.now())return done(c,'Expired change removed.')
 if(state.device?.id!==p.device||state.isShuffleEnabled||state.repeatMode==='one')return done(c,'Schedule stopped. Check the device, shuffle and repeat settings.')
 const due=ready(p,state)
 save(c,'plan',p)
 if(!due)return
 p.busy=true
 save(c,'plan',p)
 try{
  const ctx=await host(c)
  const snap={...p.snapshot,h:load(c,'recent')}
  snap.pool=distinct([...snap.a,...snap.b])
  const m=await mix({...ctx,snapshot:snap},p.values)
  save(c,'preview3',m.summary+'\n'+m.detail)
  const ids=result(m.songs).playback.trackIds
  const {state:live}=await call(ctx,'/player/state')
  if(plan(c)?.token!==p.token)return
  if(live.status!=='playing'||live.device?.id!==p.device||live.track?.entryId!==state.track.entryId||live.isShuffleEnabled||live.repeatMode==='one')throw Error('Playback changed')
  const ack=await call(ctx,'/player/commands',{deviceId:p.device,command:{type:'queue_next',trackIds:ids,label:'Party Mode'}})
  if(!ack.ok)throw Error('No confirmation')
  journal(c,p.name,m.songs,'playlist',p.values.mode)
  if(plan(c)?.token===p.token)advance(c,p,'Queued · '+m.summary)
 }catch{
  if(plan(c)?.token===p.token)done(c,'Schedule stopped. Check the player queue and connection before retrying.')
 }
}
async function transition(c){
 const v=c.values||{}
 const d=deadline(v.when||'Now')
 const state=(await call(c,'/player/state').catch(()=>null))?.state
 if(state)remember(c,state)
 if(v.preview){
  const m=await mix(c,v)
  save(c,'preview3',m.summary+'\n'+m.detail)
  return refresh('Preview ready. The queue is unchanged.')
 }
 const existing=plan(c)
 if(d.kind==='time'&&existing&&(existing.busy||!existing.at||!d.at||!/^\d\d:/.test(v.when.trim())))throw Error('Choose a later clock time or clear the current schedule.')
 if(d.kind==='now'||d.kind==='end'){
  if(d.kind==='end'&&state?.repeatMode&&state.repeatMode!=='off')throw Error('Turn off repeat first.')
  const m=await mix(c,v)
  save(c,'preview3',m.summary+'\n'+m.detail)
  return dispatch(c,m,d.kind==='end'?'addToQueue':'queueNext',d.kind==='end'?'At queue end':m.summary)
 }
 if(!state?.device?.id||!remember(c,state))throw Error('Start a local track in Aurral first.')
 if(state.isShuffleEnabled||state.repeatMode==='one')throw Error('Turn off shuffle and repeat one.')
 const {a,b}=context(c)
 if(!b.length)throw Error('Choose a playlist with local tracks.')
 if(existing&&d.kind==='count')throw Error('Remove the current schedule before adding a track countdown.')
 if(existing){
  const list=existing.future||[]
  const last=list.at(-1)||existing
  if(list.length>=9||d.at<=last.at||existing.device!==state.device.id)throw Error('Use up to ten ascending times on the same device.')
  await host(c)
  const current=plan(c)
  if(current?.token!==existing.token||current.busy)throw Error('Schedule changed. Refresh and retry.')
  const now=Date.now()
  const next={...d,token:String(now),expires:now+26*3600000,device:state.device.id,name:load(c,'b',{}).name,snapshot:{a:last.snapshot.b,b},values:v}
  save(c,'plan',{...current,future:[...list,next]})
  return refresh('Next change at '+timeLabel(d.at)+' saved.')
 }
 if(ready(d,state)){
  const m=await mix(c,v)
  return dispatch(c,m,'queueNext',m.summary)
 }
 await host(c)
 const now=Date.now()
 save(c,'plan',{...d,token:String(now),expires:now+26*3600000,device:state.device.id,name:load(c,'b',{}).name,snapshot:{a,b},values:v})
 save(c,'notice3','Scheduled. The current track will finish.')
 return refresh('Scheduled · '+(d.at?timeLabel(d.at):d.remaining+' tracks including the current one'))
}
async function insert(c,wishes){
 if(!wishes.length||wishes.length>10||wishes.some(t=>!allowed(c,t)))throw Error('Choose 1 to 10 allowed tracks.')
 const live=(await call(c,'/player/state').catch(()=>null))?.state
 if(live)remember(c,live)
 const {a,recent,bridge}=await planner(c,wishes)
 let hist=recent,seq=[]
 for(const t of wishes){
  const part=[...await bridge(hist,t),t]
  seq.push(...part)
  hist=[...part.reverse(),...hist].slice(0,3)
 }
 if(c.values?.after==='radio'){
  const radio=await call(c,'/library/radio',{trackIds:[String(hist[0].id)],exclude:seq.map(t=>String(t.id)),limit:5})
  seq.push(...radio.tracks.map(norm).filter(t=>t.id&&allowed(c,t)&&!seq.some(x=>x.id===t.id)))
 }else{
  const q=(await call(c,'/play-queue').catch(()=>null))?.queue
  const following=q?.tracks?.[q.currentIndex+1]
  const next=a.find(t=>t.id===Number(following?.libraryTrackId))||a.find(t=>![...seq,...recent].some(s=>s.id===t.id))
  if(next)seq.push(...await bridge(hist,next,1,seq))
 }
 save(c,'preview3','Smart Insert\n'+seq.map(title).join('\n'))
 const out=result(seq)
 if(!c.moderating)journal(c,'Smart Insert',seq,'insert',c.values?.after,wishes)
 return {...out,refresh:'page'}
}
async function moderate(c,action){
 const {requests}=await engine(c,'/status')
 const ids=action==='accept'?[...new Set(c.values.ids.split(',').map(Number))]:[Number(c.itemId)]
 const songs=ids.map(id=>requests.find(t=>t.id===id))
 if(songs.some(t=>!t))return refresh('Requests changed. Please refresh.')
 if(action!=='reject'){
  const state=(await call(c,'/player/state')).state
  if(!state?.device?.id||!remember(c,state))return refresh('Start a local track first.')
  const pool=context(c).pool
  const selected=songs.map(t=>pool.find(x=>x.id===t.id)||t)
  const out=await insert({...c,moderating:true,values:{after:action==='radio'?'radio':c.values?.after}},selected)
  const reply=await call(c,'/player/commands',{deviceId:state.device.id,command:{type:'queue_next',trackIds:out.playback.trackIds,label:'Guest requests'}})
  if(!reply.ok)return refresh('No confirmation. Check the player queue first.')
  journal(c,'Guest request',out.playback.trackIds.map(id=>({id})),'request',action,selected)
 }
 try{await engine(c,'/remove',{ids})}
 catch{return refresh('Could not update requests. Check the queue before retrying.')}
 return refresh(action==='reject'?'Declined':'Requests queued.')
}
function button(id,label){return {id,label}}
function textSection(title,body){return {type:'text',title,body:clip(body,3800)}}
async function library(c){
 const data=await call(c,'/playlists/status')
 return [...(data.staticPlaylists||[]),...(data.flows||[]).map(t=>({...t,flow:true}))]
  .filter(t=>t.id!=null&&t.name&&String(t.id).length<=115)
  .sort((a,b)=>a.name.localeCompare(b.name))
}
function journal(c,name,songs,kind,mode,wishes=[]){
 const entry={name,kind,mode,summary:clip((wishes.length?wishes:songs).slice(0,3).map(title).join(' → '),210),ids:songs.map(x=>x.id),wishes:wishes.map(x=>x.id),at:Date.now()}
 save(c,'sent',[entry,...load(c,'sent')].slice(0,20))
}
function dispatch(c,m,mode,message){
 const out=result(m.songs,mode,message)
 journal(c,load(c,'b',{}).name,m.songs,'playlist',mode)
 return {...out,refresh:'page'}
}
function remove(c){
 const p=plan(c)
 if(!p||p.busy)return refresh('Refresh before changing the schedule.')
 const list=[p,...p.future||[]]
 const i=list.findIndex(t=>t.token===c.itemId)
 if(i<0)return refresh('This slot is no longer scheduled.')
 const [removed]=list.splice(i,1)
 if(list[i])list[i].snapshot.a=removed.snapshot.a
 if(!list.length)done(c,'Slot removed.')
 else{
  save(c,'plan',{...list[0],future:list.slice(1)})
  save(c,'notice3','Slot removed.')
 }
 return refresh('Slot removed.')
}
function choose(key,label,choices,value){
 return {key,label,type:'select',default:value,options:choices.map(([value,label])=>({value,label:clip(label,80)}))}
}
function slotForm(list,b,p){
 const rows=[['none','Choose a playlist…']]
 if(b.songs?.length)rows.push(['selected',b.name+' · selected'])
 for(const t of list){
  if(rows.length>=100)break
  if(b.songs?.length&&String(t.id)===b.id)continue
  rows.push(['id:'+t.id,(t.flow?'Flow · ':'')+t.name])
 }
 const fields=[
  choose('playlist','Target playlist',rows,b.songs?.length?'selected':'none'),
  choose('timing','Start',[['now','After this song'],['clock','At a specific time'],['delay','In a few minutes'],['count','After a number of songs'],['end','At the end of the player queue']],p?.at?'clock':'now'),
  {key:'amount',label:'Time, minutes or song count',type:'text',placeholder:'22:30, 30 or 3',help:'Leave blank for after this song or queue end. Song counts include the current track.'},
  choose('mode','Transition',[['smart','Smart · find bridge tracks'],['soft','Soft · alternate playlists'],['direct','Direct · no bridge']],'smart'),
  choose('steps','Smart bridge length',[['1','1 track'],['2','Up to 2 tracks'],['3','Up to 3 tracks']],'1'),
  {key:'limit',label:'Maximum tracks from playlist',type:'number',min:1,max:196,step:1,default:196},
  {key:'preview',label:'Preview only',type:'boolean',default:false}
 ]
 return {type:'form',id:'slot-'+(b.revision||0)+'-'+(p?.future?.length||0)+'-'+(p?.token||'empty'),title:'Add a slot',
  detail:list.length>98?'Use Set as target playlist in a playlist menu for more choices.':'Choose a playlist here or use Set as target playlist in its menu.',
  actionId:'slot',submitLabel:'Apply slot',fields}
}
async function slot(c){
 const v=c.values||{},n=String(v.amount||'').trim()
 const when={now:'Now',end:'End',clock:n,delay:'+'+n,count:'#'+n}[v.timing]
 if(!when||v.timing==='clock'&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(n)
    ||['count','delay'].includes(v.timing)&&!/^\d+$/.test(n))throw Error('Use 24-hour time (22:30) or a positive whole number.')
 deadline(when)
 if(!['smart','soft','direct'].includes(v.mode))throw Error('Choose a transition.')
 if(v.playlist!=='selected'){
  if(!v.playlist||v.playlist==='none')throw Error('Choose a playlist first.')
  const found=(await library(c)).find(t=>'id:'+t.id===v.playlist)
  if(!found)throw Error('Playlist unavailable. Refresh the list.')
  await prepare({...c,playlist:{...found,tracks:[]}},'b')
 }
 if(!load(c,'b',{}).songs?.length)throw Error('Choose a playlist first.')
 let sourceOverride
 if(!load(c,'a',{}).songs?.length){
  const q=(await call(c,'/play-queue').catch(()=>null))?.queue
  sourceOverride=q?.tracks?.slice(q.currentIndex+1,q.currentIndex+51).map(norm).filter(t=>t.id)
 }
 const out=await transition({...c,sourceOverride,values:{when,mode:v.mode,steps:Number(v.steps)||1,preview:v.preview===true,limit:Math.min(196,Math.max(1,Number(v.limit)||196))}})
 if(v.preview===true){const chosen=load(c,'b',{});save(c,'b',{...chosen,revision:Date.now()+1});save(c,'draft',{...v,playlist:'selected',preview:false})}else{
  save(c,'draft',{})
  save(c,'lastTarget',load(c,'b',{}))
  save(c,'b',{revision:Date.now()})
 }
 return {...out,refresh:'page'}
}
function upcoming(c,q,state){
 const upcoming=[]
 const sent=load(c,'sent').filter(x=>Date.now()-x.at<12*3600000)
 const current=Number(state?.track?.libraryTrackId)
 const idx=q?.currentIndex??-1
 const aligned=q&&(!current||current===Number(q.tracks[idx]?.libraryTrackId))
 const tracks=aligned?q.tracks.slice(idx+1).map(norm):[]
 const ids=tracks.map(t=>t.id)
 const matched=new Set()
 for(const [i,t] of tracks.slice(0,8).entries()){
  const entry=sent.find(x=>x.ids.some((id,j)=>id===t.id&&
   (x.ids.length===1||x.ids[j+1]===ids[i+1]&&ids[i+1]||j&&x.ids[j-1]===(i?ids[i-1]:current))))
  if(entry)matched.add(entry)
  let meta='Player queue'
  if(entry?.kind==='playlist')meta=entry.name
  else if(entry)meta=entry.wishes.includes(t.id)?(entry.kind==='request'?'Guest request':'Smart Insert'):entry.mode==='radio'&&entry.ids.indexOf(t.id)>entry.ids.indexOf(entry.wishes.at(-1))?'Song radio':'Bridge'
  upcoming.push({id:'track-'+i,title:clip(t.title||'Track '+t.id),detail:clip(t.artist||'Library'),meta:clip((i+1)+' · '+meta,120)})
 }
 const last=sent[0]
 if(last&&!matched.has(last)&&Date.now()-last.at<60000)
  upcoming.unshift({id:'handoff',title:clip(last.name),detail:clip((last.summary||'')+' · Refresh to confirm the player order',290),meta:'Just sent'})
 return upcoming
}
async function home(c){
 const [s,list,player,queue]=await Promise.all([
  engine(c,'/status').catch(()=>null),library(c).catch(()=>[]),
  call(c,'/player/state').catch(()=>null),call(c,'/play-queue').catch(()=>null)])
 const state=player?.state,p=plan(c),a=load(c,'a',{}),b=load(c,'b',{})
 const actions=[button('reload','Refresh')]
 if(c.page!=='queue')actions.push(button('focus','Open queue'))
 if(p)actions.push(button('cancel','Clear schedule'))
 const sections=[],items=[]
 const scheduled=p?[p,...p.future||[]]:[]
 for(const t of scheduled){
  const label=t.at?timeLabel(t.at):'After '+t.remaining+' tracks'
  items.push({id:t.token,title:clip(t.name),meta:t.busy?'Sending…':label,
   detail:clip([t.values.mode.toUpperCase(),Math.min(t.snapshot.b.length,t.values.limit||196)+' tracks',t.at?new Date(t.at).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'Europe/Berlin'}):'Including current track'].join(' · '),290),
   actions:[button('remove','Remove')]})
 }
 if(b.songs?.length)items.push({id:'pending',title:clip(b.name),detail:b.songs.length+' tracks · choose a start below',meta:'Selected',actions:[button('clear','Clear')]})
 if(items.length)sections.push({type:'links',title:'Party slots',items})
 const tracks=upcoming(c,queue?.queue,state)
 if(tracks.length)sections.push({type:'links',title:'Up next',items:tracks.slice(0,5)})
 if(!items.length&&!tracks.length)sections.push(textSection('Up next',queue===null?'Player queue unavailable. Choose a playlist below or refresh.':queue?.queue&&state?.track?'Waiting for the player queue. Refresh after playback syncs.':'No upcoming tracks reported. Choose a playlist below.'))
 const form=slotForm(list,b,p)
 if(b.songs?.length)form.values=load(c,'draft',{})
 sections.push(form)
 const preview=load(c,'preview3','')
 if(preview)sections.push(textSection('Last transition',preview.split('\n').slice(0,6).join('\n')))
 if(s?.link&&c.user.role==='admin'){
  sections.push({type:'links',title:'Guest access',items:[{id:'guest',title:'Open this address for the QR code',detail:clip(s.link,300),actions:[button('close','Close requests')]}]})
  if(s.requests.length){
   sections.push({type:'links',title:'Requests by votes',items:s.requests.map(t=>({
    id:String(t.id),title:clip(t.name),meta:'ID '+t.id+' · '+t.votes+' votes',
    actions:[button('approve','Queue next'),button('radio','With radio'),button('reject','Decline')]
   }))})
   sections.push({type:'links',items:[{id:'chain',title:'Multiple requests',actions:[button('accept','Set order')]}]})
  }
 }
 sections.push({type:'links',title:'Playlist pair',items:[{id:'pair',title:clip((a.name||'Player queue')+' → '+(b.name||load(c,'lastTarget',{}).name||'Choose a target')),detail:'To change the source, open a playlist menu and select Set as source.',actions:[button('saveplan','Save pair'),button('restore','Load pair')]}]})
 const note=load(c,'notice3','')
 sections.push({type:'text',title:'Playback',items:[
  {label:'Schedule',value:p?'Active · Europe/Berlin':c.settings?.timerKey?'Ready':'For timed slots, add your personal API key in plugin settings.'},
  {label:'Analysis',value:s?.native?'Aurral bridge search':s?s.count+' saved · '+s.pending+' pending':'Engine offline'},
  ...(note?[{label:'Last update',value:clip(note,480)}]:[])]})
 return {header:{title:'Party Mode',label:state?.status==='playing'?'NOW PLAYING':state?.status==='paused'?'PAUSED':'QUEUE',
  detail:state?.track?clip(title(state.track)):'Start a track or choose your next playlist.',actions},sections}
}
const wrap=fn=>async c=>{
 try{return await fn(c)}
 catch(e){return {message:clip(e.message||'Action failed',280),refresh:'page'}}
}
const handlers={
 slot,remove,focus:()=>({destination:{type:'page',page:'queue'},message:'Queue opened',refresh:'page'}),
 reload:()=>refresh('Queue refreshed'),
 clear(c){save(c,'b',{});save(c,'preview3','');return refresh('Selection cleared. Scheduled changes are unaffected.')},

 source:c=>prepare(c,'a'),target:async c=>({...await prepare(c,'b'),destination:{type:'page',page:'queue'},refresh:'page'}),
 insert:c=>insert(c,c.tracks.map(t=>({...t,id:Number(t.id)}))),
 async invite(c){
  const songs=(await playlist(c)).filter(t=>allowed(c,t)).slice(0,500).map(t=>({id:t.id,name:title(t),title:t.title,artist:t.artist}))
  if(!songs.length)throw Error('No eligible tracks.')
  const s=await engine(c,'/open',{songs})
  return {message:s.link?'Guest link available in Party Mode.':'Guest access is disabled in Compose.'}
 },
 cancel(c){done(c,'Schedule cleared. Tracks already sent to the player remain queued.');return refresh('Schedule cleared.')},
 saveplan(c){
  const a=load(c,'a',{}),b=load(c,'b',{}).songs?load(c,'b'):load(c,'lastTarget',{})
  if(!a.songs||!b.songs)throw Error('Select a source and target first.')
  save(c,'template',{a,b})
  return refresh('Playlist pair saved.')
 },
 restore(c){
  const t=load(c,'template',null)
  if(!t)return refresh('No saved pair yet.')
  save(c,'a',t.a);save(c,'b',{...t.b,revision:Date.now()})
  return refresh('Pair loaded. Active timers are unchanged.')
 },
 async close(c){await engine(c,'/close');return refresh('Guest access closed')}
}
for(const id of ['accept','approve','reject','radio'])handlers[id]=c=>moderate(c,id)
export default {
 async test(c){
  if(!c.settings?.sidecar)return {message:'Native mode enabled. Select a playlist and preview a transition in Party Mode.'}
  let s
  try{s=await engine({...c,user:{id:0}},'/status')}
  catch{throw Error('Check the Compose network, folder permissions and pairing code.')}
  if(!s.music)throw Error('Music mount missing or unreadable.')
  return {message:'Engine connected · '+s.count+' profiles · Guests '+(s.guests?'on':'off')+' · Last.fm '+(s.online?'configured':'off')}
 },
 events:{'playback.changed':c=>tick(c,c)},
 actions:Object.fromEntries(Object.entries(handlers).map(([id,f])=>[id,wrap(f)])),
 page:home
}
