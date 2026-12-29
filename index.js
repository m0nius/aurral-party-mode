import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function file(c,key){return path.join(c.dataFolder,Number(c.user.id)+'-'+key+'.json')}
function save(c,k,v){
 const f=file(c,k)
 fs.mkdirSync(c.dataFolder,{recursive:true})
 const tmp=f+'.'+randomUUID()+'.tmp'
 fs.writeFileSync(tmp,JSON.stringify(v),{mode:0o600})
 fs.renameSync(tmp,f)
}
function load(c,k,fallback=[]){
 const f=file(c,k)
 return fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):fallback
}
async function call(c,route,data,engine=false){
 if(!engine&&!c.userApi)throw Error('Sign in to Aurral and enable Listener access for Party Mode.')
 const base=engine?'http://party-engine:3020':c.userApi.url
 const headers={'Content-Type':'application/json'}
 if(!engine)headers['X-Api-Key']=c.userApi.key
 else if(c.settings?.pair)headers['X-Party-Key']=c.settings.pair.trim()
 const timeout=c.until?Math.min(c.until-Date.now(),route==='/player/commands'?3200:1250):3500
 if(timeout<100)throw Error('Playback event expired.')
 const r=await fetch(base+route,{redirect:'error',headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(timeout)})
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
const norm=t=>({...(typeof t.genre==='string'?{f:{genre:t.genre}}:{}),mbid:lbUUID(t.trackMbid||t.recordingMbid),id:Number(t.libraryTrackId),title:t.trackName||t.title,artist:t.artistName||t.artist,duration:t.durationMs||t.duration,album:Number(t.libraryAlbumId)||undefined})
async function playlist(c){
 const files=new Map()
 for(const t of c.playlist.tracks||[])files.set(key(t),files.has(key(t))?null:t.path)
 let jobs=await call(c,'/playlists/jobs/'+encodeURIComponent(c.playlist.id))
 if(!Array.isArray(jobs))jobs=jobs?.jobs||[]
 if(jobs.some(j=>!Number(j.libraryTrackId))){
  const refs=jobs.slice(0,1000).map(j=>j.id?{jobId:String(j.id)}:null)
  const resolved=await call(c,'/play-queue/resolve',{refs}).catch(()=>null)
  if(resolved?.tracks)jobs=jobs.map((j,i)=>j.libraryTrackId?j:(resolved.tracks[i]||j))
 }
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
function distinct(list){return [...new Map(list.map(t=>[t.id,t])).values()]}
function allowed(c,t){
 const blocked=(c.settings?.block||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean)
 return !blocked.includes((t.artist||'').toLowerCase().trim())
}
function result(songs,mode='queueNext',message='Party Mode'){
 const trackIds=songs.map(t=>t.id)
 if(!trackIds.length||trackIds.length>200)throw Error('Choose between 1 and 200 tracks.')
 return {message:message+' · '+trackIds.length+' tracks',playback:{mode,trackIds,label:'Party Mode'}}
}
const title=t=>[t.artist,t.title].filter(Boolean).join(' · ')||'Track '+t.id
const refresh=message=>({message,refresh:'page'})
const clip=(s,n=180)=>String(s).slice(0,n)
const timeLabel=ms=>new Date(ms).toLocaleTimeString('en-GB',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit'})
function button(id,label){return {id,label}}
function textSection(title,body){return {type:'text',title,body:clip(body,3800)}}
async function library(c){
 const data=await call(c,'/playlists/status')
 return [...(data.staticPlaylists||[]),...(data.flows||[]).map(t=>({...t,flow:true}))]
  .filter(t=>t.id!=null&&t.name&&String(t.id).length<=115)
  .sort((a,b)=>a.name.localeCompare(b.name))
}
function choose(key,label,choices,value){
 return {key,label,type:'select',default:value,options:choices.map(([value,label])=>({value,label:clip(label,80)}))}
}
function drafts(c){
 const saved=load(c,'drafts4',null)
 if(saved)return saved
 const old=load(c,'b',{})
 return old.id&&old.songs?.length?[{id:old.id,name:old.name,key:'previous-target'}]:[]
}
function addDraft(c,pl){
 const list=drafts(c)
 if(list.length>=40)throw Error('Remove or schedule a draft first. You can keep up to 40 drafts.')
 const id=String(pl.id)
 const entry={key:randomUUID(),id,name:pl.name,flow:pl.kind==='flow'||Boolean(pl.flow)}
 // Only store a reference. Resolve the latest tracks when the slot is used.
 save(c,'drafts4',[entry,...list])
 return refresh(clip(pl.name)+' · Saved in Party Mode. No start time set.')
}
const discard=(c,id)=>save(c,'drafts4',drafts(c).filter(t=>t.key!==id))
function draftById(c){
 const item=drafts(c).find(t=>t.key===c.itemId)
 if(!item)throw Error('Draft no longer available. Refresh Party Mode.')
 return {...item,tracks:[]}
}
function playlistPicker(list,id,title,submitLabel){
 const choices=[['none','Choose a playlist…'],...list.slice(0,99).map(t=>['id:'+t.id,(t.flow?'Flow · ':'')+t.name])]
 return {type:'form',id,title,actionId:'slot',submitLabel,fields:[choose('playlist','Playlist',choices,'none')]}
}
function quickPicker(c,list,e=null){
 const size=36, pages=Math.ceil(list.length/size)
 const page=Math.min(pages-1,Math.max(0,load(c,e?'replacePage':'pickPage',0)))
 const token=e?.token||'new', items=[]
 const batch=list.slice(page*size,(page+1)*size)
 for(let i=0;i<batch.length;){
  const first=i,actions=[]
  while(i<batch.length&&actions.length<3){
   const t=batch[i],label=(t.flow?'Flow · ':'')+t.name
   if(label.length>40&&actions.length)break
   actions.push({id:'slot',label:label.length>40?'Select':label,payload:{pick:String(t.id),picker:token}})
   i++
   if(label.length>40)break
  }
  // Aurral requires a nonempty row title. Only long names need a visible caption.
  const full=(batch[first].flow?'Flow · ':'')+batch[first].name
  const title=full.length>40?clip(full):'\u200b'
  items.push({id:'list-'+first,title,actions})
 }
 if(pages>1){
  const actions=[]
  for(const [p,label] of [[page-1,'Previous'],[page+1,'Next']])if(p>=0&&p<pages)actions.push({id:'slot',label,payload:{picker:token,listPage:p}})
  items.push({id:'browse',title:'Page '+(page+1)+' of '+pages,actions})
 }
 return {type:'links',id:e?'replace-'+token:'pick-list',title:e?'Choose another playlist':'Add a playlist',items}
}
async function selectPlaylist(c){
 const p=c.payload,e=load(c,'quick6',null)
 if(e?(!e.changing||p.picker!==e.token):p.picker!=='new')throw Error('Refresh the playlist list first.')
 if(Number.isSafeInteger(p.listPage)){
  save(c,e?'replacePage':'pickPage',p.listPage)
  return refresh('Page '+(p.listPage+1))
 }
 const t=(await library(c)).find(t=>String(t.id)===p.pick)
 if(!t)throw Error('Playlist unavailable. Refresh the list.')
 if(!e)return openEditor(c,t,null)
 Object.assign(e,{name:t.name,id:String(t.id),flow:t.flow,changing:false,preview:null})
 save(c,'quick6',e)
 return refresh(clip(t.name))
}
const groups={
 timing:[['now','▶ Next'],['end','⏭ Queue end'],['draft','☆ Later'],['count','♫ Tracks'],['delay','◷ Minutes'],['clock','◴ At time']],
 mode:[['smart','✦ Smart'],['soft','≈ Soft'],['direct','→ Direct']],
 steps:[['1','Up to 1'],['2','Up to 2'],['3','Up to 3']]
}
const inputSpec={
 count:['Tracks including the current one','3','1 queues the transition after this track.'],
 delay:['Minutes from now','15','The timer starts when you save.'],
 clock:['Berlin time · 24 h','22:30','Use HH:MM. A time already past means tomorrow.']
}
function openEditor(c,t,key){
 const timing=t.kind|| (key?'clock':'draft')
 const amount=timing==='clock'&&t.at?timeLabel(t.at):timing==='delay'?String(Math.max(1,Math.ceil((t.at-Date.now())/60000))):timing==='count'?String(t.remaining):''
 const e={key,token:randomUUID(),id:String(t.id||''),name:t.name,flow:t.flow,scheduled:!!t.kind,timing,mode:t.mode||'smart',steps:String(t.steps||2),amount,revision:0}
 save(c,'quick6',e)
 save(c,'editor',key||null)
 return refresh('Choose how to start.')
}
function edit(c){
 const t=[...drafts(c),...readPlan(c)].find(x=>x.key===c.itemId)
 if(!t)throw Error('Slot no longer available.')
 return openEditor(c,t,t.key)
}
function quickButton(e,key,value,label){
 const active=e[key]===value&&(key!=='steps'||e.mode==='smart')
 return {id:'slot',label:(active?'✓ ':'')+label,payload:{token:e.token,option:key,value}}
}
function quickView(c,e){
 const opt=(key,val,label)=>quickButton(e,key,val,label)
 const cancel=opt('exit','cancel','✕ Cancel')
 const header={title:clip(e.name),label:e.scheduled?'EDIT SCHEDULE':'SCHEDULE PLAYLIST',actions:[opt('change','yes','Change playlist'),cancel]}
 if(e.changing)return library(c).catch(()=>[]).then(list=>({header:{...header,actions:[opt('change','no','Back'),cancel]},sections:[list.length?quickPicker(c,list,e):textSection('Playlists unavailable','Go back to keep the current playlist.')]}))
 const row=(id,title,key,choices,detail)=>({id,title,...(detail?{detail}:{}),actions:choices.map(([v,label])=>opt(key,v,label))})
 const info={smart:'Match the vibe and use a bridge when it helps.',soft:'Alternate tracks from both playlists.',direct:'Start the playlist without a bridge.'}
 const items=[
  row('order','Start','timing',groups.timing.slice(0,3)),
  row('time','Schedule','timing',groups.timing.slice(3)),
  row('transition','Transition','mode',groups.mode,info[e.mode]),
  row('length','Bridge length','steps',groups.steps,e.mode==='smart'?'Maximum number of bridge tracks.':'Selecting a length enables Smart.')
 ]
 const sections=[{type:'links',id:'choices-'+e.token,items}]
 const spec=inputSpec[e.timing]
 const label={draft:'Save for later',now:'Play next',end:'Schedule at queue end'}[e.timing]||(e.scheduled?'Save changes':'Schedule playlist')
 const status=e.timing==='draft'?'Inactive until you schedule it.':e.timing==='now'?'Starts after the current track.':c.userSettings?.manual||!timerAvailable(c)?'Manual confirmation required when due.' :e.timing==='clock'?(personal(c)?'First playlist track at Berlin time. May interrupt playback.':'First playlist track at the next song boundary at or after Berlin time.'):'Automatic for the linked listener only.'
 const summary=({smart:'Smart · up to '+e.steps,soft:'Soft mix',direct:'Direct'})[e.mode]
 if(spec){
  sections.push({type:'form',id:'apply-'+e.token+'-'+e.timing+'-'+e.revision,title:spec[0],detail:status,actionId:'slot',submitLabel:label,
   fields:[{key:'amount',label:e.timing==='clock'?'HH:MM':e.timing==='delay'?'Minutes':'Tracks',type:'text',required:true,default:e.amount,placeholder:spec[1],help:spec[2]}]})
 }else{
  sections.push({type:'links',id:'finish-'+e.token,items:[{id:'apply',title:summary,detail:status,actions:[opt('apply',e.timing,label)]}]})
 }
 if(e.preview)sections.push({type:'links',title:'Preview',detail:'First five tracks · no change to playback',items:trackRows(e.preview.songs.slice(0,5),[],'quick')})
 if(e.preview)sections.push(...newMusic(c,[]))
 header.actions.unshift(opt('peek','preview','Preview'))
 return {header,sections}
}
function closeEditor(c){
 save(c,'editor',null)
 save(c,'quick6',null)
}
async function quickAction(c){
 const e=load(c,'quick6',null),p=c.payload||{},section=c.sectionId||''
 const stale=()=>{throw Error('This editor is out of date. Open Schedule again.')}
 if(!e)stale()
 if(p.option&&p.token!==e.token)stale()
 if(p.option==='exit'){closeEditor(c);return refresh('Changes discarded.')}
 if(e.key){
  const t=(e.scheduled?readPlan(c):drafts(c)).find(t=>t.key===e.key)
  if(!t){closeEditor(c);stale()}
 }
 if(section==='replace-'+e.token&&e.changing){
  const t=(await library(c)).find(x=>'id:'+x.id===c.values?.playlist)
  if(!t)throw Error('Choose a playlist first.')
  Object.assign(e,{name:t.name,id:String(t.id),flow:t.flow,changing:false,preview:null})
 }else if(p.option==='change')e.changing=p.value==='yes'
 else if(p.option==='peek'){
  const ctx={...c,itemId:e.key||e.token,playlist:{id:e.id,name:e.name,tracks:[]}}
  const [state,q]=await current(ctx)
  const s=await makeSlot(ctx,{...e,timing:'now'},state,q)
  const m=await calculate(ctx,s,state)
  await autoFind(ctx,s,state).catch(()=>{})
  e.preview={...m,key:s.key,at:Date.now()}
 }else if(Object.hasOwn(groups,p.option)){
  if(!groups[p.option].some(([v])=>v===p.value))stale()
  if(p.option==='timing'&&e.timing!==p.value){
   e.amount=({delay:'15',count:'3'})[p.value]||''
   e.revision++
  }
  if(p.option==='steps')e.mode='smart'
  e[p.option]=p.value
  e.preview=null
 }else{
  if(e.changing)stale()
  if(Object.hasOwn(inputSpec,e.timing)){
   if(section!=='apply-'+e.token+'-'+e.timing+'-'+e.revision)stale()
   e.amount=String(c.values?.amount??'').trim()
   trigger(e)
  }else if(p.option!=='apply'||p.value!==e.timing||p.token!==e.token)stale()
  const values={playlist:'id:'+e.id,timing:e.timing,amount:e.amount,mode:e.mode,steps:e.steps}
  const out=await commitSlot({...c,sectionId:e.key?'edit-'+e.key:'add',values},e)
  closeEditor(c)
  return out
 }
 save(c,'quick6',e)
 const note=Object.hasOwn(groups,p.option)?groups[p.option].find(([v])=>v===p.value)?.[1]:null
 return refresh(note||(p.option==='peek'?'Preview ready.':p.option==='change'?'Playlist selection':e.name))
}
async function slot(c){
 if(c.payload?.checkLocal)return checkLocal(c)
 if(c.payload?.power)return powerAction(c)
 if(c.payload?.insertReturn)return finishInsert(c)
 if(c.sectionId==='advanced7'||c.payload?.preferences)return changePreferences(c)
 if(c.payload?.picker)return selectPlaylist(c)
 if(c.payload?.option||/^(apply|replace)-/.test(c.sectionId||''))return quickAction(c)
 if(c.sectionId?.startsWith('pick-')){
  const pl=(await library(c)).find(t=>'id:'+t.id===c.values?.playlist)
  if(!pl)throw Error('Choose a playlist first.')
  return openEditor(c,pl,null)
 }
 return commitSlot(c)
}
async function commitSlot(c,quick=null){
 const v=c.values||{},key=c.sectionId?.startsWith('edit-')?c.sectionId.slice(5):null
 const old=key&&readPlan(c).find(x=>x.key===key),saved=key&&drafts(c).find(x=>x.key===key)
 if(key&&(!old&&!saved||key!==load(c,'editor',null)))throw Error('This editor is out of date. Reopen the slot.')
 if(!v.playlist||v.playlist==='none')throw Error('Choose a playlist first.')
 const found=quick&&String((old||saved)?.id)===quick.id?(old||saved):v.playlist==='current'?(old||saved):(await library(c)).find(t=>'id:'+t.id===v.playlist)
 if(!found?.id)throw Error('Select an available playlist.')
 const playlist={id:found.id,name:found.name,flow:found.flow,tracks:[]}
 const ctx={...c,itemId:key||undefined,quickPreview:quick?.preview,previewKey:quick?.token,playlist}
 if(c.sectionId==='guests')return invite(ctx)
 const timing=v.timing||(v.use==='fade'?'now':'draft')
 let out
 if(timing==='draft'){
  const list=drafts(c)
  if(!saved&&list.length>=40)throw Error('Remove or schedule a draft first.')
  const entry={id:String(found.id),name:found.name,key:key||randomUUID(),flow:!!found.flow,mode:v.mode||'smart',steps:clamp(Number(v.steps)||2,1,3)}
  save(c,'drafts4',saved?list.map(t=>t.key===key?entry:t):[entry,...list])
  if(old)writePlan(c,readPlan(c).filter(t=>t.key!==key))
  out=refresh('Saved for later · no start time set.')
 }else{
  out=await submit(ctx,{...v,timing})
  if(old&&timing==='now')writePlan(c,readPlan(c).filter(t=>t.key!==key))
 }
 if(!key)save(c,'addRevision',randomUUID())
 if(key){save(c,'editor',null);save(c,'preview6',null)}
 return out
}
function canHost(c,s){
 return Boolean(c.userApi&&c.user.id>0&&c.settings?.sidecar&&(c.user.role==='admin'||(c.settings.guestHosts!==false&&s?.multiHost)))
}
async function invite(c){
 const status=await engine(c,'/status')
 if(!canHost(c,status))throw Error('Host access required.')
 if(status.link)throw Error('Close your existing room first.')
 const songs=(c.loadedSongs||await playlist(c)).filter(t=>allowed(c,t)).slice(0,500).map(t=>({id:t.id,name:title(t),title:t.title,artist:t.artist}))
 if(!songs.length)throw Error('No eligible tracks.')
 const s=await engine(c,'/open',{songs})
 return refresh(s.link?'Guest link available in Party Mode.':'Guest access is disabled in Compose.')
}
function powerState(c){
 if(!c.settings?.sidecar||!pairKey(c)||!fs.existsSync(path.join(c.dataFolder,'standby72')))return null
 const stamp=fs.statSync(file(c,'awake72'),{throwIfNoEntry:false})?.mtimeMs||0
 const until=stamp+43200000
 return {until,on:until>Date.now()&&load(c,'awake72',false)===true}
}
async function powerAction(c){
 const p=c.sleeping?{on:false}:powerState(c)
 if(!p||!c.userApi||!(c.user?.id>0))throw Error('Check the Party Engine installation.')
 if(c.payload.power==='start'){
  if(!p.on)revoke(c)
  save(c,'awake72',true)
  return refresh('Starting Party Engine for 12 hours. Refresh in a few seconds.')
 }
 if(c.payload.power!=='sleep'||!p.on)throw Error('Refresh Party Mode.')
 const r=load(c,chainKey,null)
 if(r?.personal&&Date.now()-r.at<7200000&&activeChain(c,(await call(c,'/player/state')).state))throw Error('Finish the current Smart Insert first.')
 if(ticket(c)&&readPlan(c).some(s=>s.personal&&!s.manual))throw Error('Pause personal timers first.')
 await engine(c,'/close').catch(()=>{})
 revoke(c)
 save(c,'awake72',false)
 return refresh('Session ended. Standby starts when all listeners are done.')
}
function configured(c){
 const power=powerState(c)
 if(power&&!power.on)c={...c,settings:{...c.settings,sidecar:false},sleeping:true}
 const pref=load(c,'advanced7',null)
 const legacy=pref||{priority:load(c,'policy6',{}).priority,lbSource:load(c,'lbPolicy',{}).lbSource}
 return {...c,userSettings:{...legacy,...c.userSettings}}
}
function preferenceView(c){
 const v=c.userSettings||{}
 const fields=[
  choose('strength','Energy direction',[['smooth','Follow the destination'],['rise','Build energy'],['cool','Wind down']],v.strength||'smooth'),
  choose('priority','When two slots are due',[['clock','Clock time first'],['relative','Countdown first']],v.priority||'clock'),
  {key:'limit',type:'number',label:'Maximum tracks per playlist',min:1,max:196,step:1,default:itemLimit(c)}
 ]
 if(lbOn(c))fields.push({key:'lbSource',type:'text',label:'Optional ListenBrainz discovery source',default:lbInput(c),help:'Public username or playlist URL only. Leave empty for tag matching alone. Never paste an API key.'})
 return {header:{title:'Party preferences',label:'THIS LISTENER',actions:[{id:'slot',label:'Back',payload:{preferences:'close'}}]},sections:[{type:'form',title:'Playback',id:'advanced7',fields,actionId:'slot',submitLabel:'Save preferences'}]}
}
function changePreferences(c){
 if(c.sectionId==='advanced7'){
  const v=c.values||{},limit=Number(v.limit)
  if(!['smooth','rise','cool'].includes(v.strength)||!['relative','clock'].includes(v.priority)||!Number.isInteger(limit)||limit<1||limit>196)throw Error('Check playback preferences.')
  const lbSource=lbOn(c)?String(v.lbSource||'').trim():lbInput(c)
  if(lbSource&&!lbId(lbSource)&&(!/^[^/?#]{1,80}$/.test(lbSource)||/^[\da-f-]{32,}$/i.test(lbSource)))throw Error('Enter a public username or playlist URL.')
  const pref={strength:v.strength,priority:v.priority,limit,lbSource}
  save(c,'advanced7',pref)
  latestPreferences({...c,userSettings:{...c.userSettings,...pref}})
 }
 if(c.payload?.preferences==='pause'){
  const list=readPlan(c)
  for(const s of list)s.manual=true
  writePlan(c,list)
  revoke(c)
  return refresh('Timers paused. Pending slots are kept.')
 }
 save(c,'prefOpen7',c.payload?.preferences==='open')
 return refresh(c.sectionId==='advanced7'?'Preferences saved.':'Party Mode')
}
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
// Only the opt-in personal timer setting is delegated. Listener tokens are never persisted.
function personal(c){return String(c.userSettings?.personalTimer||'').trim()}
function pairKey(c){
 const value=String(c.settings?.pair||'').trim()
 if(!c.settings?.sidecar||value.length<24)return null
 return createHash('sha256').update('party-mode/timers/v1\0'+value).digest()
}
function liveWorker(c){
 try{return Math.abs(Date.now()-fs.statSync(path.join(c.dataFolder,'worker7.live')).mtimeMs)<35000}catch{return false}
}
function revoke(c){fs.rmSync(file(c,'ticket7'),{force:true})}
function ticket(c){
 if(powerState(c)?.on===false)return null
 const key=pairKey(c)
 if(!key)return null
 try{
  const {iv,tag,data}=load(c,'ticket7',null)
  const dec=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64'))
  dec.setAAD(Buffer.from('listener/'+c.user.id))
  dec.setAuthTag(Buffer.from(tag,'base64'))
  const record=JSON.parse(Buffer.concat([dec.update(Buffer.from(data,'base64')),dec.final()]).toString())
  return record.expires>Date.now()?record:null
 }catch{return null}
}
function delegate(c){
 const key=pairKey(c),secret=personal(c)
 if(powerState(c)?.on===false)return
 if(!secret||!key||c.userSettings?.manual)return
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
 cipher.setAAD(Buffer.from('listener/'+c.user.id))
 const data=Buffer.concat([cipher.update(JSON.stringify({secret,expires:Date.now()+26*3600000,block:c.settings.block||'',scan:c.settings.scan!==false})),cipher.final()])
 save(c,'ticket7',{iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')})
}
function timerAvailable(c){
 return Boolean(c.settings?.timerKey||personal(c)||ticket(c))
}
async function locked(c,fn){
 const name=file(c,'timerlock')
 fs.mkdirSync(c.dataFolder,{recursive:true})
 const start=Date.now()
 for(let n=0;;n++){
  try{fs.writeFileSync(name,'',{flag:'wx',mode:0o600});break}
  catch(e){
   if(e.code!=='EEXIST')throw e
   try{if(Date.now()-fs.statSync(name).mtimeMs>150000){fs.unlinkSync(name);continue}}catch{}
   if(c.worker)return
   if(n>=160||Date.now()-start>7500)throw Error('Player is busy. Please retry.')
   await new Promise(r=>setTimeout(r,45))
  }
 }
 try{return await fn()}finally{fs.rmSync(name,{force:true})}
}
async function pollListener(folder,pair,id){
 const c={worker:true,user:{id},dataFolder:folder,settings:{sidecar:true,pair},until:Date.now()+8600}
 await locked(c,async()=>{
  const t=ticket(c)
  if(!t)return
  const list=readPlan(c)
  const chain=load(c,chainKey,null)
  const follow=chain?.personal&&Date.now()-chain.at<=7200000
  if(!list.length&&!follow){revoke(c);return}
  if(!follow&&!list.some(s=>!s.manual&&eligibleAuto(s)))return
  Object.assign(c.settings,{block:t.block,scan:t.scan})
  const check=await automation(c)
  if(!check.owner)return
  const state=(await call(check.owner,'/player/state')).state
  if(!state)return
  const prev=load(c,'lastPoll',{})
  if(prev.entry!==state.track?.entryId||Date.now()-prev.at>30000)save(c,'lastPoll',{at:Date.now(),entry:state.track?.entryId})
  await tick(c,state)
 })
}
// Public ListenBrainz metadata only. Never pass account credentials or follow remote links.
const lbUUID=x=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(x))?String(x).toLowerCase():''
function lbId(value){
 for(const x of [value].flat()){
  const id=lbUUID(String(x||'').split(/[?#]/)[0].split('/').filter(Boolean).at(-1))
  if(id)return id
 }
 return ''
}
const lbOn=c=>c.userSettings?.listenbrainz===true
const lbInput=c=>String(c.userSettings?.lbSource||'').trim()
function lbSaved(c){
 if(!lbOn(c)||!lbInput(c))return null
 const data=load(c,'lbDiscovery',null)
 return data?.source===lbInput(c)?data:null
}
let lbNext=0
async function lbGet(route,timeout=4500){
 const now=Date.now(),start=Math.max(now,lbNext)
 if(start-now>timeout-250)throw Error('ListenBrainz is busy. Try again shortly.')
 lbNext=start+550
 if(start>now)await new Promise(r=>setTimeout(r,start-now))
 const res=await fetch('https://api.listenbrainz.org/1/'+route,{redirect:'error',headers:{Accept:'application/json','User-Agent':'AurralPartyMode/0.6.0-beta.4'},signal:AbortSignal.timeout(timeout-(start-now))})
 if(res.status===429)lbNext=Date.now()+Math.max(30000,Math.min(300000,(Number(res.headers.get('Retry-After'))||0)*1000))
 if(!res.ok||res.status===204)throw Error('ListenBrainz returned '+res.status+'. Check your public source.')
 const chunks=[]
 let size=0
 for await(const part of res.body){
  size+=part.length
  if(size>6000000)throw Error('Choose a smaller public playlist.')
  chunks.push(part)
 }
 return JSON.parse(Buffer.concat(chunks).toString())
}
async function lbResolve(c,rows){
 const reply=await call(c,'/play-queue/resolve',{refs:rows.map(r=>({songId:'song:recording:'+r.mbid}))})
 if(!Array.isArray(reply.tracks)||reply.tracks.length!==rows.length)throw Error('Library lookup unavailable.')
 return rows.map(({artist,title,mbid},i)=>{
  const t=reply.tracks[i]
  const local=t&&lbUUID(t.trackMbid)===mbid?norm(t):null
  return {artist,title,mbid,...(valid(local)?{local}:{})}
 })
}
async function syncBrainz(c){
 if(!lbOn(c)||!c.userApi)throw Error('Enable ListenBrainz in My plugins first.')
 const source=lbInput(c)
 if(c.payload?.browse){
  const d=lbSaved(c)
  if(!d)return refresh('Sync first.')
  const count=d.rows.filter(t=>!t.local&&allowed(c,t)).length
  d.page=Math.max(0,Math.min(Math.ceil(count/8)-1,(d.page||0)+(c.payload.browse==='next'?1:-1)))
  save(c,'lbDiscovery',d)
  return refresh('Discoveries · page '+(d.page+1))
 }
 if(!source)throw Error('Add your public username or a playlist URL in My plugins.')
 let ids=[lbId(source)].filter(Boolean)
 if(!ids.length){
  if(source.length>80||/[/?#]/.test(source)||/^\.+$/.test(source))throw Error('Enter a username or public playlist URL.')
  const list=await lbGet('user/'+encodeURIComponent(source)+'/playlists/createdfor?count=3')
  ids=[...new Set((list.playlists||list.payload?.playlists||[]).map(x=>lbId((x.playlist||x).identifier||x.playlist_mbid)).filter(Boolean))].slice(0,3)
 }
 if(!ids.length)throw Error('No public mixes found. Try a public ListenBrainz playlist URL.')
 const all=new Map()
 for(const id of ids){
  const res=await lbGet('playlist/'+id)
  const p=res.playlist||res
  for(const t of (p.track||[]).slice(0,100)){
   const mbid=lbId(t.identifier)||lbUUID(t.recording_mbid)
   if(!mbid||!t.title||!t.creator)continue
   const row={mbid,title:clip(t.title,150),artist:clip(t.creator,140)}
   if(allowed(c,row))all.set(mbid,row)
  }
 }
 if(!all.size)throw Error('No identified tracks in this source. Previous results kept.')
 const rows=await lbResolve(c,[...all.values()])
 await cacheTags(c,rows.map(r=>r.mbid),3000)
 save(c,'lbDiscovery',{source,rows,at:Date.now(),checked:Date.now()})
 return refresh('ListenBrainz · '+rows.filter(t=>t.local).length+' local matches from '+rows.length+' recordings.')
}
async function discovery(c,h,to){
 let d=lbSaved(c)
 const extra=()=> (finderData(c)?.rows||[]).filter(r=>r.local&&allowed(c,r.local)).map(r=>({...r.local,via:'MusicBrainz'}))
 if(!d)return extra()
 if(!c.until&&Date.now()-d.checked>3600000){
  try{
   const rows=await lbResolve(c,d.rows)
   d={...d,rows,checked:Date.now()}
   save(c,'lbDiscovery',d)
  }catch{return []}
 }
 return distinct([...extra(),...rankedDiscovery(c,d.rows.filter(r=>r.local&&allowed(c,r.local)),h,to).map(r=>({...r.local,via:'ListenBrainz'}))])
}
function lbSections(c){
 if(!lbOn(c))return []
 if(!lbInput(c))return [textSection('ListenBrainz tags','Matching both playlists · '+Object.values(load(c,'lbTags',{})).filter(x=>x.labels?.length).length+' tagged recordings cached. No profile needed.')]
 const d=lbSaved(c),rows=(d?.rows||[]).filter(t=>allowed(c,t))
 const unmatched=rankedDiscovery(c,rows.filter(t=>!t.local),recent(c))
 const page=Math.min(d?.page||0,Math.max(0,Math.ceil(unmatched.length/8)-1))
 const status=d?(rows.length-unmatched.length)+' local matches · '+unmatched.length+' unconfirmed':'Sync a public playlist or your personalized mixes'
 const items=[{id:'lb-sync',title:status,detail:'Only confirmed Library tracks can play. Sync refreshes the source and checks availability.',actions:[button('syncBrainz','Sync')]}]
 if(page)items[0].actions.push({...button('syncBrainz','Previous'),payload:{browse:'previous'}})
 if((page+1)*8<unmatched.length)items[0].actions.push({...button('syncBrainz','Next'),payload:{browse:'next'}})
 for(const t of unmatched.slice(page*8,page*8+8))items.push({id:t.mbid,title:t.title,detail:t.artist,label:'Discovery · no local match',destination:{type:'url',url:'https://musicbrainz.org/recording/'+t.mbid}})
 return [{type:'links',title:'ListenBrainz',detail:lbInput(c)?'Suggestions by recent tag overlap · Page '+(page+1)+' of '+Math.max(1,Math.ceil(unmatched.length/8))+'. Open a title for recording details.':'Set a username or public playlist URL in My plugins for discoveries. Recording tags are enabled.',items}]
}
function lbProfile(m){
 const rows=(m?.tag?.recording||[]).filter(x=>x?.tag&&Number(x.count)>0).sort((a,b)=>b.count-a.count).slice(0,12)
 const labels=rows.map(x=>words(x.tag).slice(0,50))
 const moods=Object.entries({happy:['happy','uplifting','cheerful','feel good'],calm:['calm','mellow','relaxing','chill','chillout'],dark:['dark','moody','haunting'],sad:['sad','melancholic','melancholy'],intense:['energetic','intense','aggressive'],romantic:['romantic','love song'],party:['party','danceable','club']}).filter(([,terms])=>labels.some(v=>terms.includes(v))).map(([k])=>k)
 return {labels,moods,genres:rows.filter(x=>x.genre_mbid).map(x=>x.tag.slice(0,50)),genre:rows.find(x=>x.genre_mbid)?.tag?.slice(0,50)}
}
async function cacheTags(c,ids,timeout){
 const store=load(c,'lbTags',{})
 const fresh=[...new Set(ids.map(lbUUID).filter(id=>id&&!(store[id]?.until>Date.now())))]
 for(let i=0;i<fresh.length;i+=20){
  const batch=fresh.slice(i,i+20)
  try{
   const data=await lbGet('metadata/recording/?inc=tag&recording_mbids='+batch.join(','),timeout)
   for(const id of batch){
    const p=lbProfile(data[id])
    store[id]={...p,until:Date.now()+(p.labels.length?30:2)*86400000}
   }
   if(c.until)break
  }catch{break}
 }
 if(fresh.length)save(c,'lbTags',store)
}
function tagAffinity(a,b){
 const x=a?.labels,y=b?.labels
 return x?.length&&y?.length?x.filter(t=>y.includes(t)).length/Math.sqrt(x.length*y.length):0
}
function rankedDiscovery(c,rows,h,to){
 const cache=load(c,'lbTags',{})
 const known=load(c,'lbMap',{})
 const source=h.map(t=>cache[t.mbid||known[t.id+'|'+identity(t)]]||{labels:t.f?.lbTags})
 const target=cache[to?.mbid]||{labels:to?.f?.lbTags}
 function score(t){
  const profile=cache[t.mbid]
  const a=source.reduce((n,x,i)=>n+tagAffinity(x,profile)*[.6,.25,.15][i],0)
  const b=tagAffinity(target,profile)
  return .5*a+.35*b+.15*Math.min(a,b)
 }
 return rows.map(t=>({t,score:score(t)})).sort((a,b)=>b.score-a.score).map(x=>x.t)
}
async function enrich(c,items){
 if(!lbOn(c))return
 const candidates=items.slice(0,32)
 const known=load(c,'lbMap',{})
 for(const t of candidates)t.mbid=lbUUID(t.mbid||known[t.id+'|'+identity(t)])
 if(!c.until){
  const missing=candidates.filter(t=>!lbUUID(t.mbid))
  if(missing.length){
   const r=await call(c,'/play-queue/resolve',{refs:missing.map(t=>({trackId:t.id}))}).catch(()=>null)
   missing.forEach((t,i)=>{const a=r?.tracks?.[i];if(Number(a?.libraryTrackId)===t.id){t.mbid=lbUUID(a.trackMbid);t.album=Number(a.libraryAlbumId)||t.album}})
  }
  let changed=false
  for(const t of candidates){
   const key=t.id+'|'+identity(t)
   if(t.mbid&&known[key]!==t.mbid){known[key]=t.mbid;changed=true}
  }
  if(changed)save(c,'lbMap',known)
  await cacheTags(c,candidates.map(t=>t.mbid),1700)
 }
 const store=load(c,'lbTags',{})
 for(const t of items){
  const p=store[lbUUID(t.mbid)]
  if(!p?.labels?.length)continue
  t.f.lbTags=p.labels
  t.f.lbGenres=p.genres||[]
  if(!t.f.genre&&p.genre)t.f.genre=p.genre
  if(!t.f.mood&&!t.f.moods?.length)t.f.moods=p.moods
 }
}
function finderData(c){
 return lbOn(c)?load(c,'finder76',null):null
}
function finderRows(c){
 return (finderData(c)?.rows||[]).filter(t=>!t.local&&allowed(c,t))
}
function newMusic(c,slots){
 const data=finderData(c)
 if(!lbOn(c))return []
 const active=new Set(slots.filter(x=>x.mode==='smart').map(x=>String(x.id)))
 const preview=load(c,'quick6',null)
 if(preview?.mode==='smart'&&preview.preview)active.add(String(preview.id))
 const saved=load(c,'preview6',null)
 if(saved&&Date.now()-saved.at<3600000&&saved.destination)active.add(String(saved.destination))
 if(!data||!active.size)return []
 const items=[]
 for(const plan of data.plans.filter(p=>active.has(p.id))){
  const rows=finderRows(c).filter(t=>plan.ids.includes(t.mbid)).slice(0,3)
  for(const t of rows)items.push({id:'mb-'+t.mbid,title:clip(t.artist+' — '+t.title),detail:clip(plan.from+' → '+plan.to+' · '+plan.name,200),label:'New bridge'})
  if(!rows.length&&plan.message)items.push({id:'note-'+items.length,title:clip(plan.name),detail:plan.message})
 }
 if(!items.length)return []
 const unique=[...new Map(items.map(t=>[t.id,t])).values()].slice(0,5)
 const available=unique.some(t=>t.id.startsWith('mb-'))
 return [{type:'links',id:'bridge-picks',title:'New bridge tracks',detail:available?'Search “party bridge” in Aurral to add a track. Check library after it is indexed.':'Your scheduled transitions still use available library tracks.',items:unique},
 ...(available?[{type:'links',title:'After import',items:[{id:'verify76',title:'Library availability',actions:[{id:'slot',label:'Check library',payload:{checkLocal:true}}]}]}]:[])]
}
function searchBridges(input){
 const c=configured(input),q=words(c.query)
 if(!lbOn(c)||q.length<3)return []
 const rows=[...new Map([...finderRows(c),...(lbSaved(c)?.rows||[]).filter(t=>!t.local&&allowed(c,t))].map(t=>[t.mbid,t])).values()]
 const match=/^bridge (\d{1,2})$/.exec(q)
 const picks=match?[rows[Number(match[1])-1]].filter(Boolean):q.startsWith('party bridge ')?rows.filter(t=>q.slice(13).split(' ').includes(t.mbid)):q==='party bridge'?rows:rows.filter(t=>words(t.artist+' '+t.title).includes(q))
 return picks.slice(0,5).map(({title,artist,mbid})=>({type:'track',id:mbid,title,artist,mbid}))
}
function genreVote(c,list,weights){
 const cache=load(c,'lbTags',{}),map=load(c,'lbMap',{}),counts=new Map()
 for(const [i,t] of list.entries()){
  const info=cache[t.mbid||map[t.id+'|'+identity(t)]]
  const labels=genres({f:{...t.f,lbTags:info?.labels||t.f?.lbTags,lbGenres:info?.genres||t.f?.lbGenres}})
  for(const g of labels)if(familyMap.has(g)||hybridGenres.has(g))counts.set(g,(counts.get(g)||0)+(weights?.[i]??1))
 }
 return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]
}
async function autoFind(c,s,state){
 if(s.mode!=='smart'||!lbOn(c)||!c.userApi)return
 const h=historyFor(c,state),src=sample(s.source||[],4),dest=sample(s.songs,6)
 const old=finderData(c)||{plans:[],rows:[]}
 const id=String(s.id),at=Date.now()
 const measured=load(c,'measurements',{})
 for(const t of [...h,...dest,...src])t.f={...measured[JSON.stringify([t.id,identity(t)])],...t.f}
 const from=genreVote(c,h,[6,2.5,1.5])||genreVote(c,src),to=genreVote(c,dest)
 const plan={id,from,to,name:s.name,at,ids:[]}
 let rows=[]
 const cached=old.plans.find(p=>p.from===from&&p.to===to&&p.ids.length&&at-p.at<3600000)
 if(!from||!to)plan.message='Missing genre tags on one side. Local matching stays active.'
 else if(cached)rows=old.rows.filter(r=>cached.ids.includes(r.mbid))
 else{
  try{rows=await findNew(c,from,to)}
  catch(e){plan.message=clip(e.message,150)+' · Local matching stays active.'}
  if(!rows.length&&!plan.message)plan.message='No cross-genre recordings found for '+from+' → '+to+'.'
 }
 if(!rows.length&&from&&to){
  const tags=load(c,'lbTags',{})
  rows=(lbSaved(c)?.rows||[]).filter(t=>{
   const candidate={f:{lbTags:tags[t.mbid]?.labels}}
   return [from,to].every(g=>{const gap=genreGap(candidate,{f:{genre:g}});return gap!==null&&gap<=.35})
  })
  if(rows.length)delete plan.message
 }
 const skip=new Set([...h,...s.songs,...src].map(identity))
 rows=rows.filter(t=>!skip.has(identity(t))).slice(0,12)
 plan.ids=rows.map(t=>t.mbid)
 const plans=[plan,...old.plans.filter(p=>p.id!==id)].slice(0,8)
 const keep=new Set(plans.flatMap(p=>p.ids))
 const all=[...new Map([...old.rows.filter(t=>keep.has(t.mbid)),...rows].map(t=>[t.mbid,t])).values()]
 save(c,'finder76',{plans,rows:all,at,checked:at})
}
async function findNew(c,from,to){
 const group=x=>familyMap.get(x)||x
 const hybrids=[...hybridGenres].filter(([,g])=>group(from)!==group(to)&&g.includes(group(from))&&g.includes(group(to))).map(([k])=>k)
 const term=x=>'tag:"'+x+'"'
 const query=['('+term(from)+' AND '+term(to)+')',...hybrids.map(term)].join(' OR ')
 const last=load(c,'musicQuery74',0)
 const wait=last+1200-Date.now()
 if(wait>0&&wait<=1200)await new Promise(resolve=>setTimeout(resolve,wait))
 save(c,'musicQuery74',Date.now())
 const response=await fetch('https://musicbrainz.org/ws/2/recording/?fmt=json&limit=40&query='+encodeURIComponent(query),{headers:{Accept:'application/json','User-Agent':'AurralPartyMode/0.7.6 (https://github.com/lklynet/aurral)'},redirect:'error',signal:AbortSignal.timeout(2600)})
 if(!response.ok)throw Error('MusicBrainz HTTP '+response.status)
 const list=new Map()
 for(const x of (await response.json()).recordings||[]){
  const mbid=lbUUID(x.id),artist=(x['artist-credit']||[]).map(a=>(a.name||a.artist?.name||'')+(a.joinphrase||'')).join('').trim()
  if(!mbid||!artist||!x.title||!allowed(c,{artist})||/karaoke|tribute to|nightcore|sped up/i.test(x.title))continue
  const t={mbid,title:clip(x.title,150),artist:clip(artist,140)}
  if(!list.has(identity(t)))list.set(identity(t),t)
 }
 const rows=list.size?await lbResolve(c,[...list.values()]):[]
 return rows
}
// Suggestions are metadata. Only exact local recording matches enter playback.
function bridgeIdeas(c,slots){
 const d=lbSaved(c)
 const plans=slots.filter(s=>s.mode==='smart'&&s.songs?.length)
 if(!plans.length||!lbOn(c)||!lbInput(c))return []
 if(!d)return [textSection('Bridge suggestions',lbInput(c)?'Choose Sync under ListenBrainz to compare discoveries with your scheduled playlists.':'Add a public ListenBrainz playlist or username in Session → Preferences, then choose Sync.')]
 const store=load(c,'lbTags',{}),map=load(c,'lbMap',{})
 const tags=t=>store[t.mbid||map[t.id+'|'+identity(t)]]?.labels||[]
 const ignore=new Set(['music','favorites','favourites','seen live','spotify','english','male vocalists','female vocalists','popularity'])
 function profile(list,weights){
  const out=new Map()
  list.forEach((t,i)=>{for(const tag of new Set(tags(t)))if(!ignore.has(tag))out.set(tag,(out.get(tag)||0)+(weights?.[i]??1/list.length))})
  return out
 }
 const left=profile(recent(c),[.6,.25,.15])
 const rows=[]
 for(const s of plans){
  const right=profile(sample(s.songs,5))
  const skip=new Set([...recent(c),...s.songs,...s.source||[]].map(identity))
  const options=[]
  for(const t of d.rows){
   if(t.local||!allowed(c,t)||skip.has(identity(t))||/\b(karaoke|tribute to|sped up|nightcore)\b/i.test(t.title))continue
   const labels=tags(t)
   const common=p=>labels.filter(v=>p.has(v)).sort((a,b)=>p.get(b)-p.get(a))
   const a=common(left),b=common(right)
   if(!a.length||!b.length)continue
   const score=(m,p)=>m.reduce((v,k)=>v+p.get(k),0)
   const x=score(a,left),y=score(b,right)
   const pair=b.find(v=>v!==a[0])||b[0]
   options.push({t,score:2*x*y/(x+y)/Math.sqrt(labels.length),why:pair===a[0]?'Shared tag · '+pair:a[0]+' → '+pair})
  }
  const seen=new Set()
  for(const {t,why} of options.sort((a,b)=>b.score-a.score)){
   if(seen.has(identity(t)))continue
   seen.add(identity(t))
   rows.push({id:'idea-'+rows.length,title:clip(t.artist+' — '+t.title),label:clip('→ '+s.name,110),detail:clip(slotLabel(s)+' · '+why+' · No confirmed library match',290),destination:{type:'url',url:'https://musicbrainz.org/recording/'+t.mbid}})
   if(seen.size===3||rows.length===30)break
  }
  if(rows.length===30)break
 }
 if(!rows.length)return [textSection('Bridge suggestions','No new recordings with matching tags on both sides. Local matching stays active.')]
 return [{type:'links',title:'Bridge suggestions',detail:'Based on your last three tracks and scheduled playlists. Open a recording for details. Only verified library tracks can play.',items:[{id:'check-library',title:'Library availability',detail:'Check after importing. Automatic checks start 15 minutes or 4 tracks before an automated switch.',actions:[{id:'slot',label:'Check library',payload:{checkLocal:true}}]},...rows]}]
}
async function checkLocal(c){
 let count=0
 for(const [k,d] of [['finder76',finderData(c)],['lbDiscovery',lbSaved(c)]]){
  if(!d?.rows.length)continue
  const rows=await lbResolve(c,d.rows)
  const changed=rows.some((r,i)=>r.local?.id!==d.rows[i].local?.id)
  save(c,k,{...d,rows,checked:Date.now(),page:0,at:changed?Date.now():d.at})
  count+=rows.filter(t=>t.local).length
 }
 return refresh(count+' recording matches in your library.')
}
async function prepareLocal(c,list,state,due){
 const ctx={...c,userSettings:{...c.userSettings,...load(c,'lbPolicy',{})}}
 const d=[finderData(ctx),lbSaved(ctx)].filter(x=>x?.rows.length).sort((a,b)=>a.checked-b.checked)[0]
 if(!d||!d.rows.length)return
 const near=list.some(s=>s.mode==='smart'&&s.device===state.device.id&&eligibleAuto(s)&&!s.manual&&(s.dueAt||s.at&&s.at-Date.now()<=900000||s.remaining<=4))
 if(!near||Date.now()-d.checked<(due?5000:60000))return
 const owner=ctx.userApi&&due?ctx:(await automation(ctx)).owner
 if(owner)await checkLocal(owner)
}
const familyMap=new Map()
for(const [group,sub] of Object.entries({
 rock:'alternative rock|indie rock|hard rock|classic rock|punk rock|grunge|garage rock|psychedelic rock|progressive rock',
 metal:'heavy metal|death metal|metalcore|black metal|thrash metal|nu metal|power metal',
 pop:'dance pop|indie pop|synthpop|electropop|k pop|pop music|synth pop',
 electronic:'house|techno|hard techno|melodic techno|minimal techno|acid techno|industrial techno|breakbeat|breaks|uk garage|dance|edm|electronic dance music|drum and bass|trance|deep house|tech house|dubstep|ambient|electronica|electro|idm|disco',
 'hip hop':'hiphop|rap|trap|gangsta rap|german hip hop|deutschrap|boom bap',
 'r&b':'rhythm and blues|contemporary r&b|rnb|soul|neo soul|funk',
 jazz:'bebop|swing|smooth jazz|vocal jazz|jazz fusion',
 classical:'baroque|classical music|opera|orchestral|chamber music',
 reggae:'dub|dancehall|ska',latin:'salsa|reggaeton|bachata',folk:'americana|folk music|acoustic folk|singer songwriter|acoustic|indie folk|folk pop',
 country:'bluegrass|modern country',punk:'hardcore punk|pop punk',blues:'delta blues|electric blues'
}))for(const name of [group,...sub.split('|')])familyMap.set(name,group)
function genreKey(x){return words(x).replace(/[-_]+/g,' ').replace(/\s+/g,' ').replace(/^r\s*&\s*b$/,'r&b').trim()}
const hybridGenres=new Map(['hip house','electro rap','electronic hip hop','electronic rap','electro hip hop','electro hop','trap edm','edm trap','glitch hop','hip hop electronic'].map(g=>[g,['electronic','hip hop']]))
for(const [g,families] of [['rap rock',['hip hop','rock']],['pop rap',['pop','hip hop']],['dance pop',['pop','electronic']],['electropop',['pop','electronic']],['folk rock',['folk','rock']]])hybridGenres.set(g,families)
function genres(t){
 const f=t?.f||{}
 return [...new Set([f.genre,...(f.lbGenres||[]),...[...(f.lbTags||[]),...(f.tags||[])].filter(x=>familyMap.has(genreKey(x))||hybridGenres.has(genreKey(x)))].filter(Boolean).flatMap(v=>String(v).split(/[,;/|]/)).map(genreKey).flatMap(g=>[g,...(hybridGenres.get(g)||[])]).filter(x=>x&&!['other','unknown','misc','various'].includes(x)))].slice(0,8)
}
function genreGap(a,b){
 const x=genres(a),y=genres(b)
 if(!x.length||!y.length)return null
 if(x.some(g=>y.includes(g)))return 0
 if(x.some(g=>familyMap.has(g)&&y.some(z=>familyMap.get(z)===familyMap.get(g))))return .35
 return 1
}
function dominant(list){
 const counts=new Map()
 for(const t of list)for(const g of genres(t))counts.set(g,(counts.get(g)||0)+1)
 return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([g])=>g)
}
function sides(h,src,to,destination){
 const profile=(main,others)=>{
  const anchors=genres(main)
  const gl=anchors.length?anchors:dominant(others)
  const weights=new Map()
  for(const [i,t] of [main,...others].entries()){
   const labels=new Set([...genres(t),...[...(t?.f?.lbTags||[]),...(t?.f?.tags||[])].map(genreKey),...tags(t)])
   for(const v of labels)weights.set(v,(weights.get(v)||0)+(i===0?4:i<3?2:1))
  }
  return {f:{lbGenres:gl},weights}
 }
 return [profile(h[0],[...h.slice(1),...src]),profile(to,destination.filter(t=>t.id!==to.id))]
}
function crossFit(t,profiles){
 const labels=new Set([...genres(t),...[...(t.f?.lbTags||[]),...(t.f?.tags||[])].map(genreKey),...tags(t)])
 const matches=profiles.map(side=>{
  const exact=[...labels].filter(v=>side.weights.has(v)).sort((a,b)=>side.weights.get(b)-side.weights.get(a))
  const gap=genreGap(t,side)
  const genre=genres(t).find(v=>genres(side).includes(v))
  return {label:genre||exact[0],value:Math.max(gap==null?0:1-gap,Math.min(.85,exact.reduce((s,v)=>s+side.weights.get(v),0)/7))}
 })
 const [a,b]=matches
 const link=a.label&&b.label&&a.label!==b.label?a.label+' → '+b.label:''
 return {score:.65*Math.min(a.value,b.value)+.175*(a.value+b.value),link}
}
async function localPicks(c,h,dst){
 if(!h.length||!dst.length)return []
 const ids=distinct([...h,...sample(dst,3)]).map(t=>String(t.id))
 const reply=await call(c,'/library/radio',{trackIds:ids,exclude:ids,limit:12}).catch(()=>null)
 return distinct((reply?.tracks||[]).map(norm)).filter(t=>valid(t)&&allowed(c,t))
}
async function prepareTags(c,s,state){
 if(s.mode!=='smart')return
 const h=historyFor(c,state)
 const pool=await localPicks(c,h,s.songs)
 s.pool=pool
 if(!lbOn(c))return
 const rows=distinct([...h,...sample(s.source,4),...sample(s.songs,5),...pool]).map(t=>({...t,f:{...t.f}}))
 await features({...c,userSettings:{...c.userSettings,samples:false}},rows,Date.now())
 const byId=new Map(rows.map(t=>[t.id,t.f]))
 for(const t of [...s.songs,...s.source,...h])if(byId.has(t.id))t.f=byId.get(t.id)
 save(c,"recent",h.slice(0,3))
}
// A tempo match cannot establish a connection between unrelated musical styles.
function compatibleChain(chain,profiles){
 const [a,b]=profiles
 if(!genres(a).length||!genres(b).length)return true
 const gap=genreGap(a,b)
 if(gap!==1)return chain.every(t=>genreGap(a,t)!==1||genreGap(t,b)!==1)
 // Across genre families require evidence at every edge. Unknown tags are not evidence.
 const route=[a,...chain,b]
 return route.slice(1).every((t,i)=>{
  const d=genreGap(route[i],t)
  return d!==null&&d<1
 })
}
import {spawn} from 'node:child_process'
import {Readable} from 'node:stream'
const clamp=(x,lo=0,hi=1)=>Math.min(hi,Math.max(lo,x))
const words=x=>String(x||'').trim().toLowerCase()
const artist=t=>words(t?.artist)
const identity=t=>artist(t)+'|'+words(t.title).replace(/\s*[(\[][^\])]*(remaster|version|edit)[^\])]*[\])]/g,'').trim()
const itemLimit=c=>clamp(Math.trunc(Number(c.userSettings?.limit)||196),1,196)
const valid=t=>Number.isSafeInteger(t?.id)&&t.id>0
const recent=c=>load(c,'recent').slice(0,3)
function embeddedTags(data){
 const out={}
 const fields=new Map([['mood','mood'],['tmoo','mood'],['genre','genre'],['language','language'],['tlan','language'],['initialkey','initialkey'],['key','initialkey'],['tkey','initialkey'],['bpm','bpm'],['tbpm','bpm'],['tempo','bpm']])
 for(const line of data.split(/\r?\n/)){
  const eq=line.indexOf('='),k=fields.get(words(line.slice(0,eq)))
  if(!k||eq<1)continue
  let value=line.slice(eq+1).replace(/[\x00-\x1f]/g,'').trim().slice(0,50)
  if(!value||/^(unknown|und|undefined|n\/a)$/i.test(value))continue
  if(k==='bpm'){
   if(Number(value)>=40&&Number(value)<=240)out.bpm=Math.round(Number(value))
  }else if(k==='language'){
   const lang=words(value).split(/[;,/]/)[0].trim()
   out.language=new Map(Object.entries({eng:'en',english:'en',deu:'de',ger:'de',german:'de',deutsch:'de',fra:'fr',fre:'fr',spa:'es',ita:'it',por:'pt'})).get(lang)||lang
  }else out[k]=value
 }
 return out
}
function analyze(buf){
 const frames=[],onsets=[]
 let delta=0,prev=0,sum=0
 for(let offset=0;offset+320<=buf.length;offset+=320){
  let square=0
  for(let i=offset;i<offset+320;i+=2){
   const x=buf.readInt16LE(i)/32768
   square+=x*x
   delta+=Math.abs(x-prev)
   prev=x
  }
  const rms=Math.sqrt(square/160)
  onsets.push(Math.max(0,rms-(frames.at(-1)??rms)))
  frames.push(rms)
  sum+=rms
 }
 if(frames.length<250||sum/frames.length<.0005)return {}
 const avg=sum/frames.length,mean=onsets.reduce((a,b)=>a+b)/onsets.length
 let best=0,bpm=0
 for(let lag=17;lag<=46;lag++){
  let a=0,b=0,d=0
  for(let i=lag;i<onsets.length;i++){
   const x=onsets[i]-mean,y=onsets[i-lag]-mean
   a+=x*y;b+=x*x;d+=y*y
  }
  const r=a/Math.sqrt(b*d+1e-16)
  if(r>best){best=r;bpm=Math.round(3000/lag)}
 }
 const dynamic=clamp(Math.sqrt(frames.reduce((s,v)=>s+(v-avg)**2,0)/frames.length)/avg)
 const brightness=clamp(delta/(frames.length*160*avg))
 const energy=clamp(.65*clamp((20*Math.log10(avg)+35)/24)+.2*brightness+.15*clamp(mean/avg*4))
 return {energy,brightness,dynamic,pulse:best,...(best>.22?{bpm}:{})}
}
// Decode one bounded excerpt from the signed-in listener's local Library.
// No file paths, URLs or API keys are handed to FFmpeg.
async function measure(c,t,timeout){
 if(!c.userApi||!valid(t)||!Number.isSafeInteger(t.album)||t.album<1)return {}
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),timeout)
 let child
 try{
  const response=await fetch(c.userApi.url+'/library/stream/'+t.album+'/'+t.id,{
   signal:ctrl.signal,redirect:'error',headers:{'X-Api-Key':c.userApi.key,Range:'bytes=0-4194303'}})
  if(!response.ok||!response.body)return {}
  child=spawn('ffmpeg',['-v','error','-threads','1','-protocol_whitelist','pipe','-format_whitelist','mp3,flac,mov,ogg,wav,aac,aiff','-i','pipe:0','-ss','5','-t','16','-vn','-ar','8000','-ac','1','-f','s16le','pipe:1','-map_metadata','0','-f','ffmetadata','pipe:3'],{stdio:['pipe','pipe','ignore','pipe']})
  const bytes=[]
  let metadata=''
  child.stdio[3].setEncoding('utf8')
  child.stdio[3].on('data',b=>{if(metadata.length<16384)metadata=(metadata+b).slice(0,16384)})
  const finished=new Promise(resolve=>{
   child.once('error',()=>resolve(false))
   child.once('close',code=>resolve(code===0))
   child.stdout.on('data',b=>bytes.push(b))
   child.stdin.on('error',()=>{})
  })
  ctrl.signal.addEventListener('abort',()=>child.kill('SIGKILL'),{once:true})
  const stream=Readable.fromWeb(response.body)
  let n=0
  stream.on('error',()=>child.stdin.destroy())
  stream.on('data',b=>{n+=b.length;if(n>4194304){stream.destroy();child.stdin.end()}})
  stream.pipe(child.stdin)
  await finished
  return {...analyze(Buffer.concat(bytes)),...embeddedTags(metadata)}
 }catch{return {}}
 finally{clearTimeout(timer);ctrl.abort()}
}
let decoding=false
async function features(c,tracks,deadline){
 const items=distinct(tracks.filter(valid)).slice(0,80)
 const cache=load(c,'measurements',{})
 const keyOf=t=>JSON.stringify([t.id,identity(t)])
 let extra=[]
 if(c.settings?.sidecar){
  extra=await engine(c,'/features',{tracks:items.map(({artist,title,mbid,duration})=>({artist,title,mbid,duration})),paths:items.map(t=>t.path),prepare:c.settings.scan!==false&&c.userSettings?.samples!==false}).catch(()=>[])
 }
 for(const [i,t] of items.entries())t.f={...cache[keyOf(t)],...t.f,...extra[i]}
 if(c.userSettings?.samples!==false&&!decoding&&Date.now()<deadline){
  decoding=true
  try{
   const missing=items.filter(t=>!Number.isFinite(t.f.energy)).slice(0,9)
   const refs=missing.filter(t=>!t.album)
   if(refs.length){
    const res=await call(c,'/play-queue/resolve',{refs:refs.map(t=>({trackId:t.id}))}).catch(()=>null)
    refs.forEach((t,i)=>{const x=res?.tracks?.[i];if(Number(x?.libraryTrackId)===t.id)t.album=Number(x.libraryAlbumId)})
   }
   for(const t of missing){
    const left=deadline-Date.now()
    if(left<160)break
    const f=await measure(c,t,Math.min(left,1100))
    if(Object.keys(f).length){Object.assign(t.f,f);cache[keyOf(t)]=f}
   }
   if(missing.length)save(c,'measurements',cache)
  }finally{decoding=false}
 }
 await enrich(c,items)
 const values=new Map(items.map(t=>[t.id,t.f]))
 for(const t of tracks)t.f=values.get(t.id)||{}
}
function tags(t){
 const list=[t.f?.mood,...(t.f?.moods||[])].filter(Boolean).flatMap(v=>String(v).split(/[,;/]/)).map(words).filter(Boolean)
 return [...new Set(list)]
}
function distance(a,b,settings={}){
 const x=a.f||{},y=b.f||{}
 let weight=0,total=0
 function add(w,d){weight+=w;total+=clamp(d)*w}
 if(x.lbTags?.length&&y.lbTags?.length){
  const match=x.lbTags.filter(t=>y.lbTags.includes(t)).length
  add(14,1-match/Math.sqrt(x.lbTags.length*y.lbTags.length))
 }
 const ma=tags(a),mb=tags(b)
 if(ma.length&&mb.length)add(Number(settings.mood??30),1-ma.filter(t=>mb.includes(t)).length/new Set([...ma,...mb]).size)
 const genre=genreGap(a,b)
 if(genre!==null)add(30,genre)
 for(const [k,w] of [['language',Number(settings.language??10)],['initialkey',5]]){
  if(x[k]&&y[k])add(w,Number(words(x[k])!==words(y[k])))
 }
 for(const [k,w] of [['energy',20],['brightness',6],['dynamic',5],['pulse',4]]){
  if(Number.isFinite(x[k])&&Number.isFinite(y[k]))add(w,Math.abs(x[k]-y[k]))
 }
 if(x.bpm&&y.bpm){
  const gap=Math.abs(Math.log2(x.bpm/y.bpm))
  add(15,Math.min(gap,Math.abs(1-gap)+.07)/.40)
 }
 return weight>=12?total/weight:null
}
function artistRepeat(a,b){return !!artist(a)&&artist(a)===artist(b)}
function pathCost(path,history,profile,c){
 const legs=[],last=path.length-1
 let cost=0
 for(let i=1;i<=last;i++){
  const prev=path[i-1],next=path[i],dist=distance(prev,next,c.settings)
  if(dist===null)return Infinity
  legs.push(dist)
  if(artistRepeat(prev,next))cost+=.22
  if(i===last)continue
  if(history.some(t=>artistRepeat(t,next)))cost+=.08
  const p=i/last,from=path[0].f,to=path[last].f
  for(const [k,w] of [['energy',.45],['brightness',.16],['pulse',.12]]){
   if([from[k],to[k],next.f[k]].every(Number.isFinite)){
    let ideal=from[k]*(1-p)+to[k]*p
    if(k==='energy')ideal=clamp(ideal+({rise:.08,cool:-.08}[c.userSettings?.strength]||0))
    cost+=w*Math.abs(next.f[k]-ideal)
   }
  }
  if(i===1){
   const pairs=[...history.map((t,j)=>[t,[45,25,15][j]]),...profile.map(t=>[t,15/profile.length])]
   let sum=0,w=0
   for(const [t,n] of pairs){const d=distance(t,next,c.settings);if(d!==null){sum+=n*d;w+=n}}
   if(w)cost+=.4*sum/w
  }
  if(i===last-1&&c.destination?.length){
   const gaps=c.destination.map(t=>distance(next,t,c.settings)).filter(Number.isFinite).sort((a,b)=>a-b)
   if(gaps.length)cost+=.16*gaps[Math.floor(gaps.length/2)]
  }
 }
 return cost+Math.max(...legs)*1.25+legs.reduce((a,b)=>a+b,0)/last+.045*(last-1)
}
function describe(t){
 const f=t.f||{},details=[]
 if(Number.isFinite(f.energy)){
  const n=Math.round(5*clamp(f.energy))
  details.push('Energy '+'▰'.repeat(n)+'▱'.repeat(5-n)+' '+Math.round(100*f.energy)+'%')
 }
 if(f.bpm>0)details.push('~'+Math.round(f.bpm)+' BPM')
 if(tags(t).length)details.push(tags(t)[0])
 else if(f.genre)details.push(f.genre)
 else if(f.language)details.push(f.language.toUpperCase())
 else if(Number.isFinite(f.pulse))details.push('Pulse '+Math.round(100*f.pulse)+'%')
 if(!details.length&&t.via)details.push(t.via)
 if(details.length<3&&t.duration>0)details.push(Math.floor(t.duration/60000)+':'+String(Math.floor(t.duration/1000)%60).padStart(2,'0'))
 return details.slice(0,3).join(' · ')
}

function contour(points){
 const labels=[]
 if(points.every(t=>Number.isFinite(t?.f?.energy)))labels.push('Energy '+points.map(t=>Math.round(t.f.energy*100)+'%').join(' → '))
 if(points.every(t=>t?.f?.bpm>0))labels.push('BPM '+points.map(t=>Math.round(t.f.bpm)).join(' → '))
 const moods=points.map(t=>tags(t)[0])
 if(moods.every(Boolean))labels.push('Mood '+moods.join(' → '))
 return labels.join('  ·  ')
}
function safeCandidate(c,t,banned){
 return valid(t)&&allowed(c,t)&&!banned.has(t.id)&&!banned.has(identity(t))&&
  !/\b(karaoke|live at|tribute to|sped up|nightcore|slowed down)\b/i.test(t.title||'')
}
function sample(a,n){return a.length<=n?a:Array.from({length:n},(_,i)=>a[Math.floor(i*a.length/n)])}
async function bridges(c,h,to,steps,extra=[],avoid=[]){
 if(!h?.[0]||!to||to.id===h[0].id||!steps)return []
 const current=h[0]
 const ban=new Set([...h,to,...avoid].flatMap(t=>[t.id,identity(t)]))
 const source=sample(c.source||[],10)
 const discover=await discovery(c,h,to)
 const signature=JSON.stringify(['v70',lbOn(c),discover.map(t=>t.id),h.map(t=>t.id),to.id,steps,avoid.map(t=>t.id).slice(0,30),c.settings?.block,c.settings?.mood,c.settings?.language,c.userSettings?.strength||'smooth',c.settings?.sidecar,c.userSettings?.samples!==false,source.map(t=>t.id),extra.slice(0,8).map(t=>t.id)])
 const saved=load(c,'paths6')
 const hit=saved.find(r=>r.key===signature&&r.tracks.length&&Date.now()-r.at<6*3600000)
 if(hit&&!c.settings?.sidecar&&compatibleChain(hit.tracks,sides(h,source,to,extra))&&hit.tracks.every(t=>safeCandidate(c,t,ban)))return hit.tracks
 const native=await call(c,'/library/bridge',{from:current.id,to:to.id,length:5,avoid:[...h.slice(1),...avoid].map(t=>t.id).filter(id=>id&&id!==current.id&&id!==to.id).slice(0,18)}).catch(()=>null)
 const candidates=distinct((native?.tracks||[]).filter(Boolean).map(norm)).filter(t=>safeCandidate(c,t,ban))
 candidates.forEach(t=>t.via='Aurral audio match')
 const profiles=sides(h,source,to,extra)
 const conflict=genreGap(...profiles)===1
 const radio=c.pool?.length?c.pool:!c.until&&(lbOn(c)||conflict||c.userSettings?.matchStart===false)?await localPicks(c,h,extra.length?extra:[to]):[]
 const pool=distinct([...candidates,...discover.slice(0,8),...radio,...sample(extra,6),...source]).filter(t=>safeCandidate(c,t,ban))
 const seen=new Set()
 const unique=pool.filter(t=>{if(seen.has(identity(t)))return false;seen.add(identity(t));return true})
 const deadline=c.measureUntil||Date.now()+3200
 const scoreContext={...c,destination:sample(extra,6)}
 await features(c,[current,to,...candidates,...h.slice(1),...unique,...source],deadline)
 const sidesNow=sides(h,source,to,extra)
 const hard=genreGap(...sidesNow)===1
 const fit=new Map(unique.map(t=>[t.id,crossFit(t,sidesNow)]))
 unique.sort((a,b)=>fit.get(b.id).score-fit.get(a.id).score)
 let best=[],lowest=Infinity,pair=[],pairCost=Infinity
 const direct=distance(current,to,c.settings)
 const max=clamp(steps,1,3)
 function visit(chain){
  if(chain.length&&compatibleChain(chain,sidesNow)){
   const cost=pathCost([current,...chain,to],h,source,scoreContext)-.32*chain.reduce((sum,t)=>sum+fit.get(t.id).score,0)/chain.length
   if(chain.length===2&&cost<pairCost){pair=chain;pairCost=cost}
   if(cost<lowest){lowest=cost;best=chain}
  }
  if(chain.length>=max)return
  for(const t of unique.slice(0,13)){
   if(chain.some(prev=>t.id===prev.id||artistRepeat(t,prev)))continue
   if((artistRepeat(t,current)||artistRepeat(t,to))&&unique.length>3)continue
   if(distance(chain.at(-1)||current,t,c.settings)===null)continue
   visit([...chain,t])
  }
 }
 if(direct!==null)visit([])
 if(best.length){
  const baseline=pathCost([current,to],h,source,scoreContext)
  // Prefer no detour to a bridge that makes the worst jump larger.
  if(max===2&&pair.length&&pairCost<=lowest+.08&&pairCost<=baseline+.025)best=pair
  if(lowest>baseline+.025||direct<.075)best=[]
 }else if(direct===null||!isFinite(lowest)){
  const clean=candidates.filter(t=>!artistRepeat(t,current)&&!artistRepeat(t,to))
  const picks=(clean.length?clean:candidates).filter(t=>compatibleChain([t],sidesNow))
  const n=Math.min(max,picks.length)
  best=Array.from({length:n},(_,i)=>picks[Math.floor((i+.5)*picks.length/n)])
 }
 if(hard&&!best.length){
  const credible=unique.find(t=>compatibleChain([t],sidesNow)&&fit.get(t.id).score>=.55&&distance(current,t,c.settings)!==null&&distance(to,t,c.settings)!==null)
  if(credible)best=[credible]

 }
 if(!compatibleChain(best,sidesNow))best=[]
 for(const t of best)t.tagLink=fit.get(t.id)?.link||''
 if(best.length||direct!==null)save(c,'paths6',[{key:signature,at:Date.now(),tracks:best},...saved.filter(r=>r.key!==signature)].slice(0,48))
 return best
}
function remember(c,state){
 const t=state?.track
 if(!t?.entryId||t.isPreview||!Number(t.libraryTrackId)||!['playing','paused'].includes(state.status))return false
 const h=recent(c)
 if(h[0]?.entry!==t.entryId)save(c,'recent',[{...norm(t),entry:t.entryId},...h].slice(0,3))
 return true
}
function historyFor(c,state){
 const h=recent(c)
 if(state?.track?.entryId&&Number(state.track.libraryTrackId)&&state.track.entryId!==h[0]?.entry)
  return [norm(state.track),...h].slice(0,3)
 return h
}
function markBridge(list,target){
 return list.map((t,i)=>({...t,leadTo:target,step:i+1,total:list.length}))
}
// Pick a real member of the destination before deciding whether a bridge is needed.
async function opening(c,h,tracks,source){
 if(!h.length)return null
 const pool=distinct([tracks[0],...tracks.slice(1,3),tracks.at(-1),...sample(tracks,6),...sample(tracks,24)])
 const focus=sample(source,6)
 await features(c,[...h,...pool,...focus],Math.min(c.measureUntil,Date.now()+1400))
 if(c.userSettings?.matchStart===false)return null
 let winner=null,score=Infinity,compared=0
 for(const t of pool){
  const gap=distance(h[0],t,c.settings)
  if(gap==null)continue
  compared++
  let sum=0,w=0
  for(const [x,n] of [...h.map((x,i)=>[x,[45,25,15][i]]),...focus.map(x=>[x,15/focus.length])]){
   const d=distance(x,t,c.settings)
   if(d!==null){sum+=n*d;w+=n}
  }
  const next=tracks[0]===t?tracks[1]:tracks[0]
  const onward=next?distance(t,next,c.settings):null
  const cost=.72*sum/w+.28*gap+.09*(onward??gap)+(artistRepeat(t,h[0]) ? .055 : 0)
  if(cost<score){score=cost;winner={t,gap}}
 }
 if(!winner||compared<2)return null
 const index=tracks.indexOf(winner.t)
 tracks.unshift(...tracks.splice(index,1))
 return winner.gap
}
async function mix(c,slot,state){
 const h=state?.track&&!Number(state.track.libraryTrackId)?[]:historyFor(c,state)
 const limit=slot.limit||itemLimit(c)
 const tracks=distinct(slot.songs).map(t=>({...t})).filter(t=>valid(t)&&allowed(c,t)).filter((t,i)=>i===0&&slot.mode==="smart"&&c.userSettings?.matchStart===false||!h.some(x=>x.id===t.id||identity(t)===identity(x)))
 if(!tracks.length)throw Error('No eligible tracks left in '+clip(slot.name))
 const src=slot.source||[]
 let lead=[],method=slot.mode
 if(slot.mode==='smart'){
  const ctx={...c,pool:slot.pool,source:src,measureUntil:c.measureUntil||Date.now()+3400}
  const gap=await opening(ctx,h,tracks,src)
  const jump=Math.abs(h[0]?.f?.energy-tracks[0].f?.energy)||0
  const conflict=h.length&&genreGap(...sides(h,src,tracks[0],tracks))===1
  const steps=conflict||gap===null?slot.steps:gap<=.11&&jump<.25?0:gap<=.2&&jump<.52?1:slot.steps
  tracks[0].opener=slot.name
  tracks[0].matched=gap!==null
  if(!c.until)ctx.measureUntil=Date.now()+2100
  const picked=steps?await bridges(ctx,h,tracks[0],steps,tracks,tracks.slice(1)):[]
  lead=markBridge(picked,slot.name)
  if(!lead.length)method=conflict?'Genre change · no suitable local bridge':steps?'Direct · no reliable bridge':'Matched opener · no bridge needed'
 }else if(slot.mode==='soft'){
  tracks.splice(limit)
  const ids=new Set([...tracks,...h].map(t=>t.id))
  for(const old of src.filter(t=>!ids.has(t.id)&&allowed(c,t)).slice(0,2)){
   if(tracks.length<2)break
   lead.push(tracks.shift(),old)
  }
  if(!lead.length)method='direct · no source tracks'
 }
 tracks.splice(Math.max(1,limit-(slot.mode==='soft'?lead.length/2:0)))
 const songs=[...lead,...tracks.filter(t=>!lead.some(x=>x.id===t.id))]
 const curve=slot.mode==='smart'&&h.length?contour([h[0],...lead,tracks[0]]):''
 return {name:slot.name,curve,from:h[0]?.id,anchor:state?.track?.entryId,method,songs,protect:lead.length+1,info:method+' · '+songs.length+' tracks'}
}
// The player API can prepend or append, but cannot splice a sent block.
// Keep the mutable end here and commit each leg once its predecessor starts.
const chainKey='insert71'
function activeChain(c,state){
 const r=load(c,chainKey,null)
 if(!r||r.device!==state?.device?.id||Date.now()-r.at>2*3600000)return null
 if(state.track?.entryId===r.anchor)return r
 return r.sent.some(t=>t.id===Number(state.track?.libraryTrackId))?r:null
}
function protectChain(c,r){
 const ids=[...r.sent,...r.pending,...r.outro].map(t=>t.id)
 ids.push(r.resume?.id||-1)
 save(c,'guard',{anchor:r.anchor,at:r.at,device:r.device,ids})
 save(c,chainKey,r)
}
function endChain(c){
 save(c,chainKey,null)
 if(!readPlan(c).length)revoke(c)
}
function historyAfter(h,songs){
 return distinct([...songs].reverse().concat(h)).slice(0,3)
}
async function composeRequests(c,wishes,radio,state,q){
 if(!state?.track?.entryId||!state.device?.id||!remember(c,state))throw Error('Start a local track first.')
 if(!wishes.length||wishes.length>10||wishes.some(t=>!valid(t)||!allowed(c,t)))throw Error('Select 1–10 allowed tracks.')
 const old=activeChain(c,state)
 if(old?.sending||old?.error)throw Error('Check player delivery before adding another request.')
 const id=Number(state.track.libraryTrackId)
 const before=old?[...old.sent,...old.pending]:[]
 const existing=new Set(before.map(t=>t.id))
 const incoming=distinct(wishes).filter(t=>!existing.has(t.id)&&t.id!==id)
 if(!incoming.length)throw Error('Already in this request chain.')
 if(before.filter(t=>t.request).length+incoming.length>10)throw Error('Finish this set of ten requests first.')
 const tail=old?.sent.at(-1)
 const playingTail=tail&&id===tail.id&&state.track.entryId!==old.anchor
 const check=await automation(c)
 const auto=!!check.owner&&(!personal(c)||workerSupportsInsert(c))
 if(old?.auto&&!auto&&old.pending.length)throw Error('Reconnect the timer account before adding more requests.')
 const first=!old||playingTail&&!old.pending.length
 const resume=old?old.resume:nextTracks(q,state)[0]
 const deferred=auto&&!first
 const ctx={...c,measureUntil:Date.now()+4200,until:Date.now()+11500}
 let h=historyAfter(historyFor(c,state),before)
 const songs=[],avoid=[...before,...incoming,...(resume?[resume]:[])]
 for(const t of incoming){
  const lead=markBridge(await bridges(ctx,h,t,1,[],[...avoid,...songs]),t.title||t.name)
  songs.push(...lead,{...t,request:true})
  h=historyAfter(h,[...lead,t])
 }
 const outro=[]
 if(radio){
  const reply=await call(c,'/library/radio',{trackIds:[String(h[0].id)],exclude:[...before,...songs].map(t=>String(t.id)),limit:5})
  outro.push(...distinct(reply.tracks.map(norm)).filter(t=>valid(t)&&allowed(c,t)&&![...before,...songs].some(x=>x.id===t.id)).map(t=>({...t,radio:true})))
 }else if(resume&&resume.id!==h[0].id){
  outro.push(...markBridge(await bridges(ctx,h,resume,1,[],[...before,...songs]),resume.title))
 }
 const label=c.guest?'Guest request':'Smart Insert'
 const pending=deferred?[...old.pending,...songs]:[]
 const send=deferred?[]:auto||!radio?songs:[...songs,...outro]
 const r={device:state.device.id,at:Date.now(),anchor:first?state.track.entryId:old.anchor,
  sent:first?send:send.length?[...old.sent,...send]:old.sent,pending,token:randomUUID(),outro:auto||!radio?outro:[],resume,auto,
  label,personal:auto&&!!personal(c),radio}
 const live=(await call(c,'/player/state')).state
 if(live?.track?.entryId!==state.track.entryId||live.device?.id!==state.device.id)throw Error('Playback changed. Try again.')
 const append=!first&&!auto
 const m={name:label,method:'insert',songs:send,protect:send.length,info:'Requests queued'}
 return {r,send,append,m}
}
function workerSupportsInsert(c){
 try{return ['0.7.2','0.7.3','0.7.4','0.7.6','0.7.7','0.7.9'].includes(fs.readFileSync(path.join(c.dataFolder,'worker7.live'),'utf8').trim())}catch{return false}
}
async function insertRequests(c,wishes,radio){
 const [state,q]=await current(c)
 const {r,send,append,m}=await composeRequests(c,wishes,radio,state,q)
 let out=refresh('Added after the last request · return updated.')
 if(send.length){
  const playback=result(send,append?'addToQueue':'queueNext')
  if(c.guest){
   const reply=await call(c,'/player/commands',{deviceId:r.device,command:{type:append?'add_to_queue':'queue_next',trackIds:playback.playback.trackIds,label:'Guest requests'}})
   if(!reply.ok)throw Error('No confirmation. Check the queue before retrying.')
  }else out={...playback,refresh:'page'}
  logSend(c,m,state,append)
 }
 if(r.personal)delegate(c)
 protectChain(c,r)
 return out
}
async function stepInsert(c,state){
 const r=load(c,chainKey,null)
 if(!r||r.device!==state.device?.id)return false
 if(!activeChain(c,state)){endChain(c);return false}
 if(r.anchor===state.track.entryId||Number(state.track.libraryTrackId)!==r.sent.at(-1)?.id)return true
 if(!r.auto)return false
 if(!r.pending.length&&!r.outro.length){endChain(c);return false}
 if(r.sending||r.error||['one','smart'].includes(state.repeatMode))return true
 if(load(c,"policy6",{}).manual)return false
 if(r.personal&&!ticket(c))return false
 const {owner}=await automation(c)
 if(!owner)return false
 const live=(await call(owner,'/player/state')).state
 if(live?.track?.entryId!==state.track.entryId||live.device?.id!==r.device||live.status!=='playing')return true
 if(r.personal&&!r.pending.length&&!r.radio&&live.duration>0&&live.position>=0&&live.duration-live.position>22)return true
 const next=r.pending.length?r.pending:r.outro
 if(next.some(t=>!allowed(c,t))){endChain(c);return false}
 // Never overwrite a listener's new return target with an obsolete bridge.
 if(!r.pending.length&&!r.radio){
  const q=(await call(owner,'/play-queue').catch(()=>null))?.queue
  const head=nextTracks(q,state)[0]
  if(!head&&r.personal)return true
  if(head?.id!==r.resume?.id){endChain(c);return false}
 }
 r.sending=true
 save(c,chainKey,r)
 try{
  const result=await call(owner,'/player/commands',{deviceId:r.device,command:{type:'queue_next',trackIds:next.map(t=>t.id),label:r.label}})
  if(!result.ok)throw Error('Missing acknowledgement')
 }catch{
  r.error='Check player · request delivery unconfirmed'
  save(c,chainKey,r)
  notice(c,r.error)
  return true
 }
 const more=r.pending.length>0
 logSend(c,{name:r.label,method:'insert',songs:next,protect:next.length,resume:r.resume?.id,info:'Requests queued'},state)
 if(more)protectChain(c,{...r,sending:false,anchor:state.track.entryId,sent:next,pending:[],at:Date.now()})
 else endChain(c)
 return true
}
async function finishInsert(c){
 const [state,q]=await current(c)
 const r=activeChain(c,state)
 if(!r||r.auto||r.token!==c.payload.insertReturn||r.sent.at(-1).id!==Number(state.track.libraryTrackId)||!r.outro.length||nextTracks(q,state)[0]?.id!==r.resume?.id||!allowed(c,r.outro[0]))return refresh('Queue changed. Refresh Party Mode.')
 const out=result(r.outro)
 logSend(c,{method:'insert',name:r.label,songs:r.outro,protect:1,info:'Return bridge'},state)
 endChain(c)
 return {...out,refresh:'page'}
}
process.env.TZ='Europe/Berlin'
const work=new Map()
function latestPreferences(c){
 if(c.userSettings&&fs.existsSync(file(c,'ticket7'))){
  const t=ticket(c)
  if(c.userSettings.manual||!t||t.secret!==personal(c))revoke(c)
 }
 const lb={listenbrainz:lbOn(c),lbSource:lbOn(c)?lbInput(c):''}
 if(JSON.stringify(load(c,'lbPolicy',null))!==JSON.stringify(lb))save(c,'lbPolicy',lb)
 const pref={matchStart:c.userSettings?.matchStart!==false,priority:c.userSettings?.priority||'clock',manual:Boolean(c.userSettings?.manual)}
 if(JSON.stringify(load(c,'policy6',null))!==JSON.stringify(pref))save(c,'policy6',pref)
}
function withPolicy(c,items){
 const policy=load(c,'policy6',null)
 if(policy)for(const t of items){
  t.priority=policy.priority
  if(policy.manual||!timerAvailable(c)||t.personal&&!ticket(c))t.manual=true
 }
 return items
}
function serial(c,fn){
 const id=c.user.id
 const task=(work.get(id)||Promise.resolve()).catch(()=>{}).then(()=>locked(c,fn))
 work.set(id,task)
 return task.finally(()=>{if(work.get(id)===task)work.delete(id)})
}
function readPlan(c){
 const items=load(c,'timeline6',null)
 if(items)return withPolicy(c,items)
 const legacy=load(c,'plan',null)
 if(!legacy)return []
 return [legacy,...legacy.future||[]].map((p,i)=>({
  key:p.token||('legacy-'+i),name:p.name,kind:p.at?'clock':'count',at:p.at,remaining:p.remaining,last:p.last,
  mode:p.values?.mode||'smart',limit:Number(p.values?.limit)||196,steps:Number(p.values?.steps)||2,source:sample(p.snapshot?.a||[],20),songs:p.snapshot?.b||[],
  created:Date.now()+i,device:p.device,manual:true,warning:'Imported slot · confirm to play'
 }))
}
function writePlan(c,items){
 save(c,'timeline6',items)
 if(!items.length&&!load(c,chainKey,null)?.personal)revoke(c)
 if(load(c,'plan',null))save(c,'plan',null)
}
function notice(c,message){save(c,'notice6',clip(message,420))}
function clockAt(value,now){
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw Error('Use 24-hour time, for example 22:30.')
 const d=new Date(now)
 d.setHours(...value.split(':').map(Number),0,0)
 if(now-Number(d)>=0&&now-Number(d)<60000)return now
 if(+d<=now)d.setDate(d.getDate()+1)
 return +d
}
function trigger(v,now=Date.now()){
 const kind=v.timing||'now',n=String(v.amount??'').trim()
 if(kind==='clock')return {kind,at:clockAt(n,now)}
 if(['delay','count'].includes(kind)){
  if(!/^[1-9]\d{0,3}$/.test(n)||+n>1440)throw Error('Enter a whole number from 1 to 1440.')
  return kind==='delay'?{kind,at:now+Number(n)*60000}:{kind,remaining:Number(n)}
 }
 if(['now','end'].includes(kind))return {kind}
 throw Error('Choose a start.')
}
function byPriority(a,b){
 return a.rank-b.rank||(a.dueAt||a.at||a.created)-(b.dueAt||b.at||b.created)||a.created-b.created||a.key.localeCompare(b.key)
}
function rank(s){
 if(s.kind==='now')return 0
 if(s.kind==='end')return 4
 return (s.kind==='clock')!==(s.priority==='relative')?1:2
}
function estimateEnd(state,now){
 const seconds=Number(state.duration)||Number(state.track?.durationMs||0)/1000
 return now+Math.max(0,seconds-(state.position||0))*1000
}
function dueSlots(list,state,now=Date.now()){
 const due=[]
 for(const s of list){
  if(s.sending||s.device&&s.device!==state.device?.id)continue
  if(['count','end'].includes(s.kind)&&state.track?.entryId!==s.last){
   if(s.last)s.remaining=Math.max(1,s.remaining-1)
   s.last=state.track.entryId
  }
  const eligible=s.kind==='now'||s.kind==='count'&&s.remaining<=1||s.kind==='end'&&s.remaining<=1&&s.tail===Number(state.track.libraryTrackId)||s.at&&s.at<=(s.kind==='clock'&&s.personal&&!s.manual?now:estimateEnd(state,now))
  if(eligible){
   s.dueAt??=s.at||now
   s.rank=rank(s)
   due.push(s)
  }else if(!s.sending)delete s.dueAt
 }
 return due.sort(byPriority)
}
function nextTracks(q,state){
 if(!q||!Array.isArray(q.tracks))return []
 const id=Number(state?.track?.libraryTrackId)
 if(id&&id!==Number(q.tracks[q.currentIndex]?.libraryTrackId))return []
 return q.tracks.slice(q.currentIndex+1,q.currentIndex+201).map(norm).filter(valid)
}
async function current(c){
 const [p,q]=await Promise.all([call(c,'/player/state'),call(c,'/play-queue').catch(()=>null)])
 return [p.state,q?.queue]
}
function logSend(c,m,state,append=false){
 const block={at:Date.now(),anchor:state?.track?.entryId,name:m.name,append,method:m.method,
  songs:m.songs.map(({id,title,artist,duration,tagLink,opener,matched,leadTo,step,total,request,radio,f,via})=>({id,title,artist,duration,tagLink,opener,matched,leadTo,step,total,request,radio,f:leadTo||opener?f:undefined,via}))}
 save(c,'handoffs',[block,...load(c,'handoffs')].slice(0,15))
 if(!append){
  const guard={at:block.at,anchor:block.anchor,device:state?.device?.id,ids:m.songs.slice(0,m.protect).map(t=>t.id)}
  if(m.resume)guard.ids.push(m.resume)
  save(c,'guard',guard)
 }
 notice(c,'Sent · '+clip(m.name)+' · '+m.info)
}
function protectedRun(c,state){
 const g=load(c,'guard',null)
 if(!g||Date.now()-g.at>2*3600000||g.device!==state.device?.id)return false
 if(state.track?.entryId===g.anchor)return true
 const i=g.ids.indexOf(Number(state.track?.libraryTrackId))
 if(i>=0&&i<g.ids.length-1)return true
 save(c,'guard',null)
 return false
}
function showPreview(c,m,key){
 save(c,'preview6',{...m,key,at:Date.now(),songs:m.songs.slice(0,200)})
 return refresh('Preview only · nothing was added to the player.')
}
async function calculate(c,slot,state,allowPreview=true){
 const saved=c.quickPreview||load(c,'preview6',null)
 if(allowPreview&&saved&&(saved.key===slot.key||saved.key===c.previewKey)&&state?.track?.entryId&&saved.anchor===state.track.entryId&&
    saved.settings===settingsKey(c,slot)&&saved.songs.every(t=>allowed(c,t))&&Date.now()-saved.at<3600000)return saved
 const m=await mix(c,slot,state)
 return {...m,settings:settingsKey(c,slot)}
}
const settingsKey=(c,t)=>JSON.stringify(['v70',lbOn(c),lbSaved(c)?.at,finderData(c)?.at,c.userSettings?.matchStart!==false,t.mode,t.steps,t.limit,t.songs.slice(0,196).map(x=>x.id),c.settings?.block,c.userSettings?.strength||'smooth',c.userSettings?.samples!==false,c.settings?.mood,c.settings?.language,c.settings?.sidecar])
async function automation(c){
 if(c.userSettings?.manual)return {reason:'Manual confirmation enabled in My plugins'}
 const entered=personal(c)
 if(entered&&(c.sleeping||powerState(c)?.on===false))return {reason:"Start a Party Engine session first"}
 if(entered&&!pairKey(c))return {reason:'Personal timers require a paired Party Engine'}
 if(entered&&!liveWorker(c))return {reason:'Timer worker offline · check the Party Engine and shared folder'}
 const key=entered||ticket(c)?.secret||String(c.settings?.timerKey||'').trim()
 if(!key)return {reason:'No host key · Settings → Plugins → Party Mode'}
 const ctx={...c,userApi:{url:c.worker?'http://aurral:3001/api':'http://127.0.0.1:3001/api',key}}
 try{
  const me=await call(ctx,'/auth/me')
  if(!(me?.user?.id>0)||Number(me.user.id)!==Number(c.user.id))return {reason:'Host key does not match this listener'}
  return {owner:ctx}
 }catch(e){
  if(/401|403/.test(e.message))return {reason:'Host key rejected · check your personal API key'}
  return {reason:'Aurral temporarily unreachable',retry:true}
 }
}
function eligibleAuto(s){
 return !s.sending&&!s.warning&&Date.now()-s.created<=26*3600000
}
function moveSlot(s,state){
 if(s.kind==='end'||!state.device?.id||s.device===state.device.id)return
 s.device=state.device.id
 s.last=state.track.entryId
 s.source=[]
 delete s.pool
 delete s.prepared
 delete s.roll
}
async function followPlayer(c,list,state){
 if(!state.device?.id||!state.track?.libraryTrackId)return
 const moved=list.filter(s=>!s.manual&&eligibleAuto(s)&&s.kind!=='end'&&s.device!==state.device.id)
 if(!moved.length)return
 const {owner}=await automation(c)
 if(!owner)return
 const live=(await call(owner,'/player/state')).state
 if(live?.status!=='playing'||live.device?.id!==state.device.id||live.track?.entryId!==state.track.entryId)return
 for(const s of moved)moveSlot(s,state)
}
async function arm(c){
 const check=await automation(c)
 if(!check.owner)throw Error(check.reason)
 const state=(await call(check.owner,'/player/state')).state
 if(!state?.device?.id||!state.track?.entryId||state.track.isPreview)throw Error('Start a full track on the intended player first.')
 const list=readPlan(c)
 let n=0
 for(const s of list){
  if(!eligibleAuto(s)||s.kind==='end'&&s.device!==state.device.id)continue
  moveSlot(s,state)
  s.personal=!!personal(c);s.manual=false;delete s.problem;n++
 }
 if(!n)throw Error('No eligible slots on this player. Check expired or unconfirmed commands.')
 delegate(c)
 writePlan(c,list)
 await tick({...c,until:Date.now()+8500},state)
 return refresh('Checked '+n+' slots · see Scheduled and Up next.')
}
function schedulerMessage(c,state,slots,check){
 if(check.reason)return 'Confirmation only · '+check.reason
 if(!state?.track?.entryId||state.track.isPreview)return 'Start a full track on your connected player.'
 if(state.status!=='playing')return 'Waiting for playback.'
 if(['one','smart'].includes(state.repeatMode))return 'Turn off single-track repeat.'
 const last=load(c,'lastEvent',{})
 const seen=last.entry===state.track.entryId&&last.device===state.device?.id
 if(slots.length&&slots.every(t=>t.device!==state.device?.id))return slots.every(t=>t.kind==='end')?'Queue end belongs to the original player.':'Waiting for player sync · Enable timers to move eligible slots.'
 if(ticket(c)&&liveWorker(c))return 'Personal timer active · playback events and 6-second checks.'
 if(!seen)return 'No event for this track yet. Check playback.changed in Plugin settings. Last event '+(last.at?timeLabel(last.at):'never')+'.'
 if(slots.some(s=>s.manual&&!s.warning))return 'Host verified. Use Enable timers to activate pending manual slots.'
 return 'Host verified · playback event '+timeLabel(last.at)+' · Berlin time. Transitions start after the current track.'
}
function clockStart(m){
 const songs=m.songs.filter(t=>!t.leadTo)
 return {...m,songs,protect:1,info:'Scheduled playlist start'}
}
async function prepareClock(c,list,state){
 const now=Date.now(),end=estimateEnd(state,now)
 const s=list.filter(t=>t.kind==='clock'&&!t.manual&&eligibleAuto(t)&&t.device===state.device.id&&t.at>now&&t.at-now<900000).sort((a,b)=>a.at-b.at)[0]
 if(!s||s.prepared?.anchor===state.track.entryId||s.roll||(!s.personal&&s.mode!=='smart'))return
 const {owner}=await automation(c)
 if(!owner)return
 const ctx={...owner,userSettings:{...s.preferences,...load(c,'policy6',{}),...load(c,'lbPolicy',{}),samples:false},measureUntil:Date.now()+1000}
 const m=await calculate(ctx,s,state)
 s.prepared={anchor:state.track.entryId,key:settingsKey(ctx,s),mix:m}
 writePlan(c,list)
 if(s.mode!=='smart'||end<=now||end>=s.at||state.isShuffleEnabled)return
 const lead=m.songs.filter(t=>t.leadTo)
 let finish=end
 for(const [i,t] of lead.entries()){
  if(!(t.duration>0))break
  finish+=t.duration
  if(finish<s.at-1500)continue
  if(finish>s.at+(s.personal?20000:1500))break
  const live=(await call(ctx,'/player/state')).state
  if(live?.track?.entryId!==state.track.entryId||live.device?.id!==s.device||live.status!=='playing'||Math.abs(estimateEnd(live,Date.now())-end)>2500)return
  const songs=lead.slice(0,i+1)
  s.roll=true
  writePlan(c,list)
  const reply=await call(ctx,'/player/commands',{deviceId:s.device,command:{type:'queue_next',trackIds:songs.map(x=>x.id),label:'Bridge to '+s.name}})
  if(reply.ok)logSend(c,{...m,songs,protect:songs.length,info:'Before scheduled start'},state)
  break
 }
}
async function tick(c,state){
 if(c.event==='playback.changed')save(c,'lastEvent',{entry:state.track?.entryId,device:state.device?.id,at:Date.now()})
 if(!state.track?.entryId||state.track.isPreview||!['playing','paused'].includes(state.status)||Date.now()>=c.until)return
 remember(c,state)
 if(state.status!=='playing')return
 const inserting=await stepInsert(c,state)
 const list=readPlan(c)
 if(!list.length)return
 const prior=JSON.stringify(list)
 await followPlayer(c,list,state).catch(()=>{})
 const due=dueSlots(list,state)
 if(prior!==JSON.stringify(list))writePlan(c,list)
 if(!inserting&&!due.length)await prepareLocal(c,list,state,false).catch(()=>{})
 if(!inserting&&!due.length&&!['one','smart'].includes(state.repeatMode)&&!protectedRun(c,state))await prepareClock(c,list,state).catch(()=>{})
 if(inserting||!due.length||protectedRun(c,state)||['one','smart'].includes(state.repeatMode))return
 const s=due.find(x=>!(x.kind==='end'&&(state.isShuffleEnabled||state.repeatMode&&state.repeatMode!=='off'))&&!x.manual&&!x.warning&&Date.now()-x.created<=26*3600000)
 if(!s)return
 let sent=false
 try{
  const {owner,reason,retry}=await automation(c)
  if(!owner){s.manual=!retry;s.problem=reason;writePlan(c,list);return}
  delete s.problem
  const ctx={...owner,userSettings:{...s.preferences,...load(c,'policy6',{}),...load(c,'lbPolicy',{})},measureUntil:Math.min(Date.now()+1600,c.until-3500)}
  if(s.kind!=='clock'&&s.mode==="smart"&&ctx.until-Date.now()>5000)await prepareLocal(ctx,[s],state,true).catch(()=>{})
  const fast={...ctx,userSettings:{...ctx.userSettings,samples:false}}
  const exact=s.kind==='clock'&&s.personal
  const ready=s.kind==='clock'&&s.prepared&&(s.roll||s.prepared.anchor===state.track.entryId)&&s.prepared.key===settingsKey(fast,s)
  let m=ready?s.prepared.mix:await calculate(ctx.until-Date.now()<3900?fast:ctx,s,state)
  if(s.kind==='clock')m=clockStart(m)
  if(ctx.until-Date.now()<1000)throw Error('Player response too slow')
  const live=(await call(ctx,'/player/state')).state
  if(live?.status!=='playing'||live.track?.entryId!==state.track.entryId||live.device?.id!==s.device||(s.kind==='end'&&live.isShuffleEnabled)||['one','smart'].includes(live.repeatMode))return
  const ids=result(m.songs).playback.trackIds
  s.sending=true
  writePlan(c,list)
  sent=true
  const reply=await call(ctx,'/player/commands',{deviceId:s.device,command:{type:'queue_next',trackIds:ids,label:'Party Mode'}})
  if(!reply.ok)throw Error('Command not confirmed')
  if(exact){
   const after=(await call(ctx,'/player/state')).state
   if(after?.status==='playing'&&after.device?.id===s.device&&after.track?.entryId===live.track.entryId){
    const advance=await call(ctx,'/player/commands',{deviceId:s.device,command:{type:'next'}})
    if(!advance.ok)throw Error('Start unconfirmed')
   }
  }
  logSend(c,m,state)
  writePlan(c,list.filter(x=>x.key!==s.key))
 }catch(e){
  s.sending=false
  if(sent){
   s.manual=true
   s.warning='Check player before retrying · no command confirmation'
  }else if(/No eligible tracks/.test(e.message)){
   s.manual=true
   s.warning='No eligible tracks · edit the target'
  }else s.problem='Preparation failed · retry on next playback event'
  writePlan(c,list)
  notice(c,s.warning||s.problem)
 }
}
function prefs(c){
 return {matchStart:c.userSettings?.matchStart!==false,strength:c.userSettings?.strength||'smooth',samples:c.userSettings?.samples!==false,limit:itemLimit(c)}
}
async function makeSlot(c,v,state,q){
 const source=nextTracks(q,state)
 const songs=(c.loadedSongs||await playlist(c)).filter(t=>allowed(c,t)).slice(0,196)
 if(!songs.length)throw Error('No eligible tracks.')
 return {...trigger(v),key:c.itemId||randomUUID(),created:Date.now(),name:c.playlist.name,id:String(c.playlist.id),
  steps:clamp(Number(v.steps)||2,1,3),mode:v.mode||'smart',limit:itemLimit(c),
  source:sample(source,20),songs,preferences:prefs(c),
  priority:c.userSettings?.priority||'clock',last:state?.track?.entryId,device:state?.device?.id}
}
async function submit(c,v,preview=false){
 const scheduled=!preview&&['clock','delay','count','end'].includes(v.timing)
 if(scheduled)trigger(v)
 const [[state,q],loadedSongs,verified]=await Promise.all([current(c),playlist(c),scheduled?automation(c):null])
 c={...c,loadedSongs}
 if(!state?.track?.libraryTrackId&&!preview&&['now','end'].includes(v.timing))throw Error('Start a local track first.')
 remember(c,state)
 const s=await makeSlot(c,v,state,q)
 if(preview){
  const m=await calculate(c,s,state)
  await autoFind(c,s,state).catch(()=>{})
  return showPreview(c,{...m,destination:s.id},s.key)
 }
 const list=readPlan(c)
 if(s.kind==='end'){
  if(state.repeatMode&&state.repeatMode!=='off'||state.isShuffleEnabled)throw Error('Turn off shuffle and repeat first.')
  if(!q||Number(q.tracks?.[q.currentIndex]?.libraryTrackId)!==Number(state.track.libraryTrackId))throw Error('Wait for the player queue to sync first.')
  s.tail=Number(q.tracks.at(-1)?.libraryTrackId)
  s.remaining=q.tracks.length-q.currentIndex
  if(!s.tail)throw Error('The last track needs a Library match.')
 }
 if(s.kind==='now'){
  const out=await sendNow(c,s,state)
  if(c.itemId)discard(c,c.itemId)
  return out
 }
 if(list.length>=30&&!list.some(t=>t.key===s.key))throw Error('Remove a pending slot first (30 maximum).')
 if(!state?.device?.id||!state?.track?.entryId||state.track.isPreview)throw Error('Start a full track before scheduling.')
 const old=list.find(x=>x.key===s.key&&String(x.id)===s.id)
 const reuse=old&&old.mode===s.mode&&old.songs.length===s.songs.length&&old.songs.every((t,i)=>t.id===s.songs[i].id)
 if(reuse){
  s.songs.forEach((t,i)=>{if(old.songs[i].f)t.f={...old.songs[i].f,...t.f}})
  if(old.device===s.device&&old.last===s.last)s.pool=old.pool
 }else{
  await prepareTags(c,s,state).catch(()=>{})
  await autoFind(c,s,state).catch(()=>{})
 }
 const check=verified||await automation(c)
 if(check.owner)delegate(c)
 s.personal=!!personal(c)
 s.manual=!check.owner&&(!check.retry||!!personal(c))
 s.problem=check.reason
 const previous=list.findIndex(x=>x.key===s.key)
 if(previous>=0)list.splice(previous,1)
 list.push(s)
 const due=dueSlots(list,state)
 writePlan(c,list)
 if(c.itemId)discard(c,c.itemId)
 save(c,'lastTarget',{name:s.name,id:s.id,songs:s.songs})
 if(s.kind==='clock'&&(!s.personal||s.at-Date.now()<15000)&&!s.manual&&state.status==='playing'&&!due.length&&!protectedRun(c,state)&&!['one','smart'].includes(state.repeatMode))await prepareClock({...c,until:Date.now()+4500},list,state).catch(()=>{})
 if(state.status==='playing'&&due.length&&!protectedRun(c,state)&&!['one','smart'].includes(state.repeatMode)){
  const winner=due.find(x=>!x.manual&&!x.warning)||s
  if(check.owner&&!winner.manual&&winner.key===s.key){
   try{return await runSlot({...c,itemId:s.key})}catch{notice(c,'Slot saved · check player before retrying.')}
  }
 }
 return refresh(s.manual?'Saved for confirmation only · '+check.reason:check.retry?'Saved · retrying on next playback event':'Scheduled · '+clip(s.name))
}
async function sendNow(c,s,state,append=false){
 if(!state?.track?.entryId||state.track.isPreview||['one','smart'].includes(state.repeatMode))throw Error('Play a full track and turn off repeat one.')
 let m=await calculate(c,s,state)
 if(s.kind==='clock')m=clockStart(m)
 const live=(await call(c,'/player/state')).state
 if(!live?.track||live.track.entryId!==state.track.entryId||state.device?.id!==live.device?.id)throw Error('Player changed. Try again on the current song.')
 const out=result(m.songs,append?'addToQueue':'queueNext',clip(m.name))
 logSend(c,m,state,append)
 save(c,'lastTarget',{id:s.id,name:s.name,songs:s.songs})
 if(load(c,'preview6',null)?.key===s.key)save(c,'preview6',null)
 return {...out,refresh:'page'}
}
async function runSlot(c){
 const list=readPlan(c),s=list.find(t=>t.key===c.itemId)
 if(!s)throw Error('Slot no longer pending.')
 const state=(await call(c,'/player/state')).state
 remember(c,state)
 const out=await sendNow(c,s,state)
 writePlan(c,list.filter(x=>x.key!==s.key))
 return out
}
function remove(c){
 writePlan(c,readPlan(c).filter(s=>s.key!==c.itemId))
 if(load(c,'preview6',null)?.key===c.itemId)save(c,'preview6',null)
 return refresh('Slot removed. Other slots remain scheduled.')
}
function fade(c){return submit(c,{timing:'now',steps:2,mode:'smart'})}
async function preview(c){
 const s=readPlan(c).find(t=>t.key===c.itemId)
 if(!s){const d=draftById(c);return submit({...c,playlist:d},{mode:d.mode||'smart',steps:d.steps||2,timing:'now'},true)}
 const state=(await call(c,'/player/state')).state
 const m=await calculate(c,s,state)
 await autoFind(c,s,state).catch(()=>{})
 return showPreview(c,{...m,destination:s.id},s.key)
}
function trackRows(tracks,history=[],prefix='q'){
 const consumed=new Set()
 const ids=tracks.map(t=>t.id)
 return tracks.map((track,i)=>{
  let t=track
  for(const block of history){
   const j=block.songs.findIndex((v,j)=>v.id===t.id&&!consumed.has(v)&&(
    block.songs.length===1||ids[i+1]&&ids[i+1]===block.songs[j+1]?.id||
    i>0&&ids[i-1]===block.songs[j-1]?.id||i===0&&j>0&&block.songs[j-1].id===block.current))
   if(j===-1)continue
   consumed.add(block.songs[j])
   t={...t,...block.songs[j],group:block.name}
   break
  }
  const label=t.leadTo?'Bridge '+t.step+'/'+t.total+' → '+t.leadTo:t.opener?(t.matched?'Vibe match · ':'First track · ')+t.opener:t.request?(t.group||'Request'):t.radio?'Song radio':t.group
  const metrics=t.leadTo||t.opener?[t.tagLink,describe(t),t.via==='ListenBrainz'?'ListenBrainz pick':t.f?.lbTags?.length?'ListenBrainz tags':''].filter(Boolean).join(' · '):''
  return {id:prefix+i,title:clip(t.title||'Track '+t.id),detail:clip([t.artist,metrics].filter(Boolean).join(' · ')||'Library',295),
   ...(label?{label:clip(label,119)}:{}),meta:i===0?'Next':String(i+1).padStart(2,'0')}
 })
}
function playerRows(c,state,q){
 const tracks=nextTracks(q,state)
 const history=load(c,'handoffs').filter(h=>Date.now()-h.at<24*3600000)
 const current=Number(state?.track?.libraryTrackId)
 const chain=activeChain(c,state)
 if(chain&&!chain.error&&!chain.sending){
  const pos=state.track.entryId===chain.anchor?-1:chain.sent.findIndex(t=>t.id===current)
  const next=[...chain.sent.slice(pos+1),...chain.pending,...(chain.auto?chain.outro:[])]
  if(next.length)return {items:trackRows(next.slice(0,50).map(t=>({...t,group:chain.label}))),detail:chain.auto?"Smart Insert · includes planned transitions":"Smart Insert · request order, excluding other manually queued tracks"}
 }
 for(const h of history)h.current=current
 const head=history[0]
 if(head&&!head.append&&head.anchor&&state?.track?.entryId===head.anchor&&head.songs[0].id!==tracks[0]?.id&&Date.now()-head.at<30000){
  return {items:trackRows(head.songs.slice(0,5).map(t=>({...t,group:head.name}))),detail:'Sent to player · waiting for queue sync'}
 }
 return {items:trackRows(tracks.slice(0,6),history).slice(0,5)}
}
function slotLabel(t){
 if(t.kind==='end')return 'Queue end · '+t.remaining+' left'
 if(t.kind==='count')return t.remaining+' track'+(t.remaining===1?'':'s')+' left'
 if(!t.at)return 'Next'
 const time=timeLabel(t.at)
 const day=d=>new Date(d).toLocaleDateString('en-GB',{timeZone:'Europe/Berlin'})
 const date=day(t.at)===day(Date.now())?'':day(t.at).slice(0,5)+' · '
 return date+time+(t.kind==='delay'?' · timer':'')
}
function slotOrder(a,b){
 if(a.dueAt&&b.dueAt)return byPriority(a,b)
 if(a.dueAt||b.dueAt)return a.dueAt?-1:1
 return (a.at||Infinity)-(b.at||Infinity)||a.created-b.created
}
function scheduleRow(t,state,active){
 const mismatch=t.device&&state?.device?.id!==t.device
 const status=Date.now()-t.created>26*3600000?'Expired · play manually':t.sending?'Check queue before retrying':t.warning||(t.problem&&(t.manual?'Manual · confirm · ':'')+t.problem)||(t.kind==='end'&&state?.isShuffleEnabled||['one','smart'].includes(state?.repeatMode)?'Turn off shuffle or repeat':mismatch?(t.kind==='end'?'Waiting for original queue':'Waiting for player sync'):t.dueAt?(t.manual?'Ready · confirm':'Due · waiting for boundary'):t.manual?'Confirm when due':'Automatic')
 return {id:t.key,title:clip(t.name),label:clip(slotLabel(t),120),detail:clip((t.order?'#'+t.order+' in line · ':'')+status+' · '+t.mode+' · '+Math.min(t.songs.length,t.limit||196)+' tracks',290),
  actions:[active?button('preview','Preview'):button('run','Play next'),button('edit',active?'Close editor':'Edit'),button('remove','Remove')]}
}
function previewSection(c,state,slots,rows){
 const p=load(c,'preview6',null)
 if(!p||![...rows,...slots].some(t=>t.key===p.key))return null
 const old=!p.anchor||state?.track?.entryId!==p.anchor||Date.now()-p.at>=3600000
 const items=trackRows(p.songs.slice(0,5),[],'peek')
 items[0].actions=[button('preview','Preview again'),button('edit',load(c,'editor',null)===p.key?'Close editor':'Edit'),button(rows.some(t=>t.key===p.key)?'fadeDraft':'run','Play next')]
 items[0].id=p.key
 return {type:'links',title:clip('Preview · '+p.name,120),detail:old?'Playback context changed. Preview again before playing.':clip(['No changes to playback',p.info,p.curve].filter(Boolean).join(' · '),298),items}
}
async function home(c){
 latestPreferences(c)
 const e=load(c,'quick6',null)
 if(e){
  if(!e.key||(e.scheduled?readPlan(c):drafts(c)).some(t=>t.key===e.key))return quickView(c,e)
  closeEditor(c)
 }
 if(load(c,'prefOpen7',false))return preferenceView(c)
 const [s,catalog,player,q,check]=await Promise.all([
  engine(c,'/status').catch(()=>null),library(c).then(list=>({list})).catch(e=>({list:[],error:e.message})),
  call(c,'/player/state').catch(()=>null),call(c,'/play-queue').catch(()=>null),automation(c)])
 const state=player?.state,slots=readPlan(c).sort(slotOrder),rows=drafts(c)
 if(state?.track?.entryId&&state.status==='playing'){dueSlots(slots,state);slots.sort(slotOrder)}
 const waiting=slots.filter(t=>t.dueAt&&!t.manual&&!t.sending&&!t.warning&&t.device===state?.device?.id)
 if(waiting.length>1)waiting.forEach((s,i)=>s.order=i+1)
 const timing=schedulerMessage(c,state,slots,check)
 const actions=[button('reload','Refresh')]
 if(slots.length)actions.push(button('arm','Enable timers'))
 if(slots.length)actions.push(button('cancel','Clear schedule'))
 const sections=[]
 const upcoming=playerRows(c,state,q?.queue)
 if(upcoming.items.length)sections.push({type:'links',title:'Up next',...upcoming})
 else sections.push(textSection('Up next',q?'No upcoming tracks reported by the player.':'Waiting for the player to sync.'))
 const chain=activeChain(c,state)
 if(chain?.error)sections.push(textSection('Smart Insert',chain.error))
 else if(chain&&!chain.auto&&chain.outro.length){
  const ready=Number(state.track.libraryTrackId)===chain.sent.at(-1).id
  sections.push({type:'links',title:'Smart Insert',detail:'Without a timer key, add the return bridge during the last request or let the queue resume directly.',items:[{id:'return',title:chain.outro[0].title,detail:'Bridge → '+chain.resume.title,...(ready?{actions:[{id:'slot',label:'Add return bridge',payload:{insertReturn:chain.token}}]}:{})}]})
 }
 if(slots.length)sections.push({type:'links',title:'Scheduled',detail:timing,items:slots.map(t=>scheduleRow(t,state,false))})

 sections.push(...newMusic(c,slots))
 sections.push(...bridgeIdeas(c,slots))
 const preview=previewSection(c,state,slots,rows)
 if(preview)sections.push(preview)
 if(rows.length)sections.push({type:'links',title:'Saved for later',detail:'Choose Schedule to set a start here. Drafts never start automatically.',items:rows.map(t=>({
  id:t.key,title:clip(t.name),meta:'Draft',detail:(t.mode||'smart')==='smart'?'Smart fade · up to '+(t.steps||2)+' bridges':t.mode,actions:[button('edit','Schedule'),button('preview','Preview'),button('clear','Remove')]}))})

 if(catalog.list.length)sections.push(quickPicker(c,catalog.list))
 else sections.push(textSection('Add a playlist',catalog.error?clip(catalog.error)+' · Refresh to retry.':'Open a playlist and choose Add to Party Queue.'))
 if(canHost(c,s)&&s?.guests&&catalog.list.length&&!s?.link)sections.push({type:'form',id:'guests',title:'Guest requests',detail:'Share up to 500 playable tracks from one playlist. You approve each request.',actionId:'slot',submitLabel:'Open guest requests',fields:[playlistPicker(catalog.list,'guests','Guest requests','Open').fields[0]]})
 if(s?.link&&canHost(c,s)){
  sections.push({type:'links',title:'Guest access',detail:'Anyone with the link can request music until the room expires (up to 12 hours). Refresh to see votes.',items:[{id:'guest',title:'Open this address to show the QR code',detail:clip(s.link+(s.multiHost?'#qr':''),300),actions:[button('close','Close requests')]}]})
  if(s.requests.length){
   sections.push({type:'links',title:'Guest requests',items:s.requests.slice(0,50).map(t=>({
    id:String(t.id),title:clip(t.name),meta:'ID '+t.id+' · '+t.votes+' votes',
    actions:[button('approve','Queue next'),button('radio','With radio'),button('reject','Decline')]}))})
   sections.push({type:'links',items:[{id:'chain',title:'Multiple requests',actions:[button('smartOrder','Smart order'),button('accept','Set order')]}]})
  }
 }
 sections.push(...lbSections(c))
 const note=load(c,'notice6',''),profile=load(c,'measurements',{})
 const status=c.sleeping?"Standby · native mode":!c.settings?.sidecar?'Off · native mode':!s?'Check container and pairing code':s.music?'Connected · music folder readable':'Connected · check music folder'
 const power=c.sleeping?{on:false}:powerState(c)
 if(power)sections.push({type:"links",title:"Party Engine",items:[{id:"power",title:power.on?"Active until "+timeLabel(power.until):"Standby",detail:power.on?"End session closes your guest room. Other listeners keep their sessions.":"12 hours per session. Personal timers and guest rooms need an active session.",actions:[{id:"slot",label:power.on?"End session":"Start engine",payload:{power:power.on?"sleep":"start"}},...(power.on?[{id:"slot",label:"Extend to 12h",payload:{power:"start"}}]:[])]}]})
 const tools=[{id:'slot',label:'Preferences',payload:{preferences:'open'}}]
 if(slots.some(t=>!t.manual)||ticket(c))tools.push({id:'slot',label:'Pause timers',payload:{preferences:'pause'}})
 sections.push({type:'links',title:'Session',items:[{id:'preferences',title:'Playback',detail:timing,actions:tools}]})
 sections.push({type:'text',title:'Status',items:[
  {label:'Party Engine',value:status},
  ...(s&&!s.native?[{label:'Engine analysis',value:(s.indexed??0)+' indexed · '+(s.count??0)+' analyzed · '+(s.pending??0)+' queued'+(s.indexing?' · indexing':'')+(s.failed?' · '+s.failed+' failed':'')},{label:'Last.fm',value:s.online?'Enabled':'Off'}]:[]),
  {label:'Local samples',value:c.userSettings?.samples===false?'Off':Object.keys(profile).length+' cached · FFmpeg'},
  ...(note?[{label:'Last action',value:note}]:[])]})
 return {header:{title:'Party Mode',label:state?.status==='playing'?'NOW PLAYING':state?.status==='paused'?'PAUSED':'QUEUE',
  detail:state?.track?clip(title(state.track)):'Choose a playlist to get started.',actions},sections}
}
async function moderate(c,action){
 const room=await engine(c,'/status')
 if(!canHost(c,room)||!room.link)throw Error('Host access required.')
 const pending=room.requests
 const ids=action==='smartOrder'?pending.slice(0,10).map(t=>t.id):action==='accept'?[...new Set(c.values.ids.split(',').map(Number))]:[Number(c.itemId)]
 const songs=ids.map(id=>pending.find(t=>t.id===id))
 if(songs.some(t=>!t))return refresh('Requests changed. Please refresh.')
 if(action!=='reject'){
  const state=(await call(c,'/player/state')).state
  if(!state?.device?.id||!remember(c,state))return refresh('Start a local track first.')
  if(action==='smartOrder'){
   const anchor=norm(state.track)
   await features(c,[anchor,...songs],Date.now()+2200)
   let prev=anchor
   for(let i=0;i<songs.length;i++){
    const cost=t=>(distance(prev,t,c.settings)??.6)+(artistRepeat(t,prev)?.16:0)-.025*Math.min(6,t.votes||1)
    let best=i
    for(let j=i+1;j<songs.length;j++)if(cost(songs[j])<cost(songs[best]))best=j
    prev=songs.splice(best,1)[0];songs.splice(i,0,prev)
   }
  }
  await insertRequests({...c,guest:true},songs,action==='radio'||c.values?.after==='radio')

 }
 try{await engine(c,'/remove',{ids})}
 catch{return refresh('Could not update requests. Check the queue before retrying.')}
 return refresh(action==='reject'?'Declined':'Requests queued.')
}
const handlers={
 syncBrainz,edit,slot,remove,preview,run:runSlot,arm,
 reload:()=>refresh('Queue refreshed'),
 clear(c){discard(c,c.itemId);return refresh('Draft removed.')},
 fade,target:c=>addDraft(c,c.playlist),
 fadeDraft:c=>{const d=draftById(c);return submit({...c,playlist:d},{timing:'now',mode:d.mode||'smart',steps:d.steps||2})},
 insert:c=>insertRequests(c,c.tracks.map(t=>({...t,id:Number(t.id),duration:t.durationMs})),c.values?.after==='radio'),
 cancel(c){writePlan(c,[]);notice(c,'Schedule cleared. Player queue and drafts unchanged.');return refresh('Schedule cleared.')},
 async close(c){if(!canHost(c,await engine(c,'/status')))throw Error('Host access required.');await engine(c,'/close');return refresh('Guest access closed')}
}
for(const id of ['smartOrder','accept','approve','reject','radio'])handlers[id]=c=>moderate(c,id)
const wrap=f=>async c=>{
 c=configured(c)
 try{return await serial(c,()=>{latestPreferences(c);return f(c)})}
 catch(e){return refresh(clip(e.message||'Action failed',280))}
}
export default {
 search:searchBridges,
 async test(c){
  if(!c.settings?.sidecar)return {message:'Party Engine off · native mode.'}
  if(!pairKey(c))throw Error('Save the contents of pair.key under Party Engine pairing code first.')
  let files
  try{files=fs.readdirSync(c.dataFolder)}catch{throw Error('Cannot read the Party Mode data folder. Check permissions.')}
  if(!files.includes('standby72'))throw Error('Standby marker missing. Check the engine container and shared /party-state mount.')
  const awake=files.some(name=>{
   const id=/^([1-9]\d*)-awake72\.json$/.exec(name)?.[1]
   return id&&powerState({...c,user:{id}})?.on
  })
  if(!awake)return {message:'Standby detected. Open Party Mode → Start engine, wait 10 seconds, then test again. Pairing not yet verified.'}
  let s
  try{s=await engine({...c,user:{id:0}},'/status')}
  catch(e){
   if(e.message.includes('403'))throw Error('Pairing rejected. Check that the saved code matches pair.key.')
   throw Error('Cannot reach party-engine:3020. Check the engine log and shared Docker network. '+(e.cause?.code||e.message))
  }
  return {message:'Engine connected · Music readable: '+Boolean(s.music)+' · Guests: '+Boolean(s.guests)+' · Last.fm configured: '+Boolean(s.online)}
 },
 events:{'playback.changed':c=>{const until=Date.now()+8700;return serial(c,()=>tick({...c,until,event:'playback.changed'},c))}},
 actions:Object.fromEntries(Object.entries(handlers).map(([id,f])=>[id,wrap(f)])),
 page:c=>home(configured(c))
}
