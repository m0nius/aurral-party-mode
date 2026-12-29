import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function file(c,key){return path.join(c.dataFolder,Number(c.user.id)+'-'+key+'.json')}
function save(c,k,v){
 const f=file(c,k)
 fs.mkdirSync(c.dataFolder,{recursive:true})
 fs.writeFileSync(f+'.tmp',JSON.stringify(v),{mode:0o600})
 fs.renameSync(f+'.tmp',f)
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
 else if(c.settings?.pair)headers['X-Party-Key']=c.settings.pair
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
const norm=t=>({id:Number(t.libraryTrackId),title:t.trackName||t.title,artist:t.artistName||t.artist,duration:t.durationMs||t.duration,album:Number(t.libraryAlbumId)||undefined})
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
function slotForm(c,list,rows){
 const choices=[['none','Choose a playlist…'],...list.slice(0,99).map(t=>['id:'+t.id,(t.flow?'Flow · ':'')+t.name])]
 const actions=[['draft','Save for later'],['fade','Smart fade next · up to 2 bridges'],['source','Set as source']]
 if(c.user.role==='admin'&&c.settings?.sidecar)actions.push(['invite','Open guest requests'])
 return {type:'form',id:'add-'+(rows[0]?.key||'new'),title:'Add a playlist',
  detail:list.length>99?'The first 99 playlists are shown. Use the playlist menu for any other playlist.':'Save a draft now and choose its start time later.',
  actionId:'slot',submitLabel:'Apply',fields:[
   choose('playlist','Playlist',choices,'none'),choose('use','Action',actions,'draft')
  ]}
}
async function slot(c){
 const v=c.values||{}
 if(!v.playlist||v.playlist==='none')throw Error('Choose a playlist first.')
 const found=(await library(c)).find(t=>'id:'+t.id===v.playlist)
 if(!found)throw Error('Playlist unavailable. Refresh the list.')
 const ctx={...c,playlist:{...found,tracks:[]}}
 if(v.use==='fade')return fade(ctx)
 if(v.use==='source')return prepare(ctx,'a')
 if(v.use==='invite'&&c.user.role==='admin'&&c.settings?.sidecar)return invite(ctx)
 return addDraft(c,found)
}
async function invite(c){
 const songs=(await playlist(c)).filter(t=>allowed(c,t)).slice(0,500).map(t=>({id:t.id,name:title(t),title:t.title,artist:t.artist}))
 if(!songs.length)throw Error('No eligible tracks.')
 const s=await engine(c,'/open',{songs})
 return refresh(s.link?'Guest link available in Party Mode.':'Guest access is disabled in Compose.')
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
  extra=await engine(c,'/features',{tracks:items.map(({artist,title})=>({artist,title})),paths:items.map(t=>t.path),prepare:c.settings.scan!==false}).catch(()=>[])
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
 const ma=tags(a),mb=tags(b)
 if(ma.length&&mb.length)add(Number(settings.mood??30),1-ma.filter(t=>mb.includes(t)).length/new Set([...ma,...mb]).size)
 for(const [k,w] of [['language',Number(settings.language??10)],['genre',20],['initialkey',5]]){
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
 const signature=JSON.stringify([h.map(t=>t.id),to.id,steps,avoid.map(t=>t.id).slice(0,30),c.settings?.block,c.settings?.mood,c.settings?.language,c.userSettings?.strength||'smooth',c.settings?.sidecar,c.userSettings?.samples!==false,source.map(t=>t.id),extra.slice(0,8).map(t=>t.id)])
 const saved=load(c,'paths6')
 const hit=saved.find(r=>r.key===signature&&Date.now()-r.at<6*3600000)
 if(hit&&hit.tracks.every(t=>safeCandidate(c,t,ban)))return hit.tracks
 const native=await call(c,'/library/bridge',{from:current.id,to:to.id,length:5,avoid:[...h.slice(1),...avoid].map(t=>t.id).filter(id=>id&&id!==current.id&&id!==to.id).slice(0,18)}).catch(()=>null)
 const candidates=distinct((native?.tracks||[]).filter(Boolean).map(norm)).filter(t=>safeCandidate(c,t,ban))
 candidates.forEach(t=>t.via='Aurral audio match')
 const pool=distinct([...candidates,...sample(extra,6),...source]).filter(t=>safeCandidate(c,t,ban))
 const seen=new Set()
 const unique=pool.filter(t=>{if(seen.has(identity(t)))return false;seen.add(identity(t));return true})
 const deadline=c.measureUntil||Date.now()+3200
 const scoreContext={...c,destination:sample(extra,6)}
 await features(c,[current,to,...candidates,...h.slice(1),...unique,...source],deadline)
 let best=[],lowest=Infinity
 const direct=distance(current,to,c.settings)
 const max=clamp(steps,1,3)
 function visit(chain){
  if(chain.length){
   const cost=pathCost([current,...chain,to],h,source,scoreContext)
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
  if(lowest>baseline+.025||direct<.075)best=[]
 }else if(direct===null||!isFinite(lowest)){
  const clean=candidates.filter(t=>!artistRepeat(t,current)&&!artistRepeat(t,to))
  const picks=clean.length?clean:candidates
  const n=Math.min(max,picks.length)
  best=Array.from({length:n},(_,i)=>picks[Math.floor((i+.5)*picks.length/n)])
 }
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
async function mix(c,slot,state){
 const h=historyFor(c,state)
 const limit=slot.limit||itemLimit(c)
 const tracks=distinct(slot.songs).filter(t=>valid(t)&&allowed(c,t)&&!h.some(x=>x.id===t.id||identity(t)===identity(x))).slice(0,limit)
 if(!tracks.length)throw Error('No eligible tracks left in '+clip(slot.name))
 const src=slot.source||[]
 let lead=[],method=slot.mode
 if(slot.mode==='smart'){
  const picked=await bridges({...c,source:src},h,tracks[0],slot.steps,tracks)
  lead=markBridge(picked,slot.name)
  if(!lead.length)method='direct · no reliable bridge'
 }else if(slot.mode==='soft'){
  const ids=new Set([...tracks,...h].map(t=>t.id))
  for(const old of src.filter(t=>!ids.has(t.id)&&allowed(c,t)).slice(0,2)){
   if(tracks.length<2)break
   lead.push(tracks.shift(),old)
  }
  if(!lead.length)method='direct · no source tracks'
 }
 const songs=[...lead,...tracks.filter(t=>!lead.some(x=>x.id===t.id))]
 const curve=slot.mode==='smart'&&h.length?contour([h[0],...lead,tracks[0]]):''
 return {name:slot.name,curve,from:h[0]?.id,anchor:state?.track?.entryId,method,songs,protect:lead.length+1,info:method+' · '+songs.length+' tracks'}
}
async function requests(c,wishes,radio){
 if(!wishes.length||wishes.length>10||wishes.some(t=>!valid(t)||!allowed(c,t)))throw Error('Select 1–10 allowed tracks.')
 const [state,q]=await current(c)
 remember(c,state)
 let h=historyFor(c,state),songs=[],resume
 const ctx={...c,measureUntil:Date.now()+4200,until:Date.now()+8500}
 for(const t of wishes){
  const lead=markBridge(await bridges(ctx,h,t,1,[],[...wishes,...songs]),t.title||t.name)
  songs.push(...lead,{...t,request:true})
  h=[t,...lead,...h].slice(0,3)
 }
 if(radio){
  const reply=await call(c,'/library/radio',{trackIds:[String(h[0].id)],exclude:songs.map(t=>String(t.id)),limit:5})
  songs.push(...distinct(reply.tracks.map(norm)).filter(t=>allowed(c,t)&&!songs.some(x=>x.id===t.id)).map(t=>({...t,radio:true})))
 }else{
  const next=nextTracks(q,state)[0]
  resume=next?.id
  if(next)songs.push(...markBridge(await bridges(ctx,h,next,1,[],songs),next.title))
 }
 return {name:c.guest?'Guest request':'Smart Insert',method:'insert',songs,resume,protect:radio?wishes.length+songs.filter(t=>t.leadTo).length:songs.length,anchor:state?.track?.entryId,info:'Requests queued'}
}
process.env.TZ='Europe/Berlin'
const work=new Map()
function latestPreferences(c){
 const pref={priority:c.userSettings?.priority||'clock',manual:Boolean(c.userSettings?.manual)}
 if(JSON.stringify(load(c,'policy6',null))!==JSON.stringify(pref))save(c,'policy6',pref)
}
function withPolicy(c,items){
 const policy=load(c,'policy6',null)
 if(policy)for(const t of items){
  t.priority=policy.priority
  if(policy.manual||!c.settings?.timerKey)t.manual=true
 }
 return items
}
function serial(c,fn){
 const id=c.user.id
 const task=(work.get(id)||Promise.resolve()).catch(()=>{}).then(fn)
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
 if(load(c,'plan',null))save(c,'plan',null)
}
function notice(c,message){save(c,'notice6',clip(message,420))}
function clockAt(value,now){
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw Error('Use 24-hour time, for example 22:30.')
 const d=new Date(now)
 d.setHours(...value.split(':').map(Number),0,0)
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
  const eligible=s.kind==='now'||s.kind==='count'&&s.remaining<=1||s.kind==='end'&&s.remaining<=1&&s.tail===Number(state.track.libraryTrackId)||s.at&&s.at<=estimateEnd(state,now)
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
  songs:m.songs.map(({id,title,artist,duration,leadTo,step,total,request,radio,f,via})=>({id,title,artist,duration,leadTo,step,total,request,radio,f:leadTo?f:undefined,via}))}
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
 const saved=load(c,'preview6',null)
 if(allowPreview&&saved&&saved.key===slot.key&&state?.track?.entryId&&saved.anchor===state.track.entryId&&
    saved.settings===settingsKey(c,slot)&&saved.songs.every(t=>allowed(c,t))&&Date.now()-saved.at<3600000)return saved
 const m=await mix(c,slot,state)
 return {...m,settings:settingsKey(c,slot)}
}
const settingsKey=(c,t)=>JSON.stringify([t.mode,t.steps,t.limit,t.songs.slice(0,196).map(x=>x.id),c.settings?.block,c.userSettings?.strength||'smooth',c.userSettings?.samples!==false,c.settings?.mood,c.settings?.language,c.settings?.sidecar])
async function host(c){
 if(!c.settings?.timerKey)return null
 const ctx={...c,userApi:{url:'http://127.0.0.1:3001/api',key:c.settings.timerKey}}
 const me=await call(ctx,'/auth/me')
 return me?.user?.id===c.user.id&&me.user.id>0?ctx:null
}
async function tick(c,state){
 if(!remember(c,state)||state.status!=='playing'||Date.now()>=c.until)return
 const list=readPlan(c)
 if(!list.length)return
 const prior=JSON.stringify(list)
 const due=dueSlots(list,state)
 if(prior!==JSON.stringify(list))writePlan(c,list)
 if(!due.length||protectedRun(c,state)||state.isShuffleEnabled||['one','smart'].includes(state.repeatMode))return
 const s=due.find(x=>!(x.kind==='end'&&state.repeatMode&&state.repeatMode!=='off')&&!x.manual&&!x.warning&&Date.now()-x.created<=26*3600000)
 if(!s)return
 let sent=false
 try{
  const owner=await host(c)
  if(!owner){s.manual=true;writePlan(c,list);return}
  const ctx={...owner,userSettings:s.preferences||{},measureUntil:Math.min(Date.now()+1600,c.until-3500)}
  const m=await calculate(ctx,s,state)
  if(ctx.until-Date.now()<1000)throw Error('Player response too slow')
  const live=(await call(ctx,'/player/state')).state
  if(live?.status!=='playing'||live.track?.entryId!==state.track.entryId||live.device?.id!==s.device||live.isShuffleEnabled||['one','smart'].includes(live.repeatMode))return
  const ids=result(m.songs).playback.trackIds
  s.sending=true
  writePlan(c,list)
  sent=true
  const reply=await call(ctx,'/player/commands',{deviceId:s.device,command:{type:'queue_next',trackIds:ids,label:'Party Mode'}})
  if(!reply.ok)throw Error('Command not confirmed')
  logSend(c,m,state)
  writePlan(c,list.filter(x=>x.key!==s.key))
 }catch{
  s.manual=true
  s.sending=false
  s.warning=sent?'Check player before retrying':'Could not prepare · play manually'
  writePlan(c,list)
  notice(c,s.warning)
 }
}
function prefs(c){
 return {strength:c.userSettings?.strength||'smooth',samples:c.userSettings?.samples!==false,limit:itemLimit(c)}
}
async function makeSlot(c,v,state,q){
 const source=nextTracks(q,state)
 const songs=(await playlist(c)).filter(t=>allowed(c,t)).slice(0,196)
 if(!songs.length)throw Error('No eligible tracks.')
 return {...trigger(v),key:c.itemId||randomUUID(),created:Date.now(),name:c.playlist.name,id:String(c.playlist.id),
  steps:clamp(Number(v.steps)||2,1,3),mode:v.mode||'smart',limit:itemLimit(c),
  source:sample(source.length?source:load(c,'a',{}).songs||[],20),songs,preferences:prefs(c),
  priority:c.userSettings?.priority||'clock',last:state?.track?.entryId,device:state?.device?.id}
}
async function submit(c,v,preview=false){
 const [state,q]=await current(c)
 if(!state?.track?.libraryTrackId&&!preview&&['now','end'].includes(v.timing))throw Error('Start a local track first.')
 remember(c,state)
 const s=await makeSlot(c,v,state,q)
 if(preview)return showPreview(c,await calculate(c,s,state),s.key)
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
 if(!state?.device?.id||!state?.track?.libraryTrackId)throw Error('Start a Library track before scheduling.')
 s.manual=true
 if(!c.userSettings?.manual&&c.settings?.timerKey){
  try{s.manual=!(await host(c))}catch{s.manual=true}
 }
 const previous=list.findIndex(x=>x.key===s.key)
 if(previous>=0)list.splice(previous,1)
 list.push(s)
 const due=dueSlots(list,state)
 writePlan(c,list)
 if(c.itemId)discard(c,c.itemId)
 save(c,'lastTarget',{name:s.name,id:s.id,songs:s.songs})
 if(state.status==='playing'&&due.length&&!protectedRun(c,state)&&!state.isShuffleEnabled&&!['one','smart'].includes(state.repeatMode)){
  const winner=due.find(x=>!x.manual&&!x.warning)||s
  if(!winner.manual&&winner.key===s.key){
   try{return await runSlot({...c,itemId:s.key})}catch{notice(c,'Slot saved · check player before retrying.')}
  }
 }
 return refresh(s.manual?'Saved · select Play next when ready.':'Scheduled · '+clip(s.name))
}
async function sendNow(c,s,state,append=false){
 if(!state?.track?.libraryTrackId||['one','smart'].includes(state.repeatMode))throw Error('Play a local track and turn off repeat one.')
 const m=await calculate(c,s,state)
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
async function schedule(c){
 const old=readPlan(c).find(x=>x.key===c.itemId)
 if(!old)return submit({...c,playlist:draftById(c)},c.values||{})
 const v=c.values||{}
 if(v.timing==='now'){
  const updated={...old,steps:clamp(Number(v.steps)||2,1,3),mode:v.mode||'smart'}
  const out=await sendNow(c,updated,(await call(c,'/player/state')).state)
  writePlan(c,readPlan(c).filter(t=>t.key!==old.key))
  return out
 }
 if(!old.id)throw Error('Choose a new playlist for this imported slot.')
 return submit({...c,playlist:{id:old.id,name:old.name}},v)
}
async function preview(c){
 const s=readPlan(c).find(t=>t.key===c.itemId)
 if(!s)return submit({...c,playlist:draftById(c)},{mode:'smart',steps:2,timing:'now'},true)
 const state=(await call(c,'/player/state')).state
 return showPreview(c,await calculate(c,s,state),s.key)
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
  const label=t.leadTo?'Bridge '+t.step+'/'+t.total+' → '+t.leadTo:t.request?(t.group||'Request'):t.radio?'Song radio':t.group
  const metrics=t.leadTo?describe(t):''
  return {id:prefix+i,title:clip(t.title||'Track '+t.id),detail:clip([t.artist,metrics].filter(Boolean).join(' · ')||'Library',295),
   ...(label?{label:clip(label,119)}:{}),meta:i===0?'Next':String(i+1).padStart(2,'0')}
 })
}
function playerRows(c,state,q){
 const tracks=nextTracks(q,state)
 const history=load(c,'handoffs').filter(h=>Date.now()-h.at<24*3600000)
 const current=Number(state?.track?.libraryTrackId)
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
function scheduleRow(t,state){
 const mismatch=t.device&&state?.device?.id!==t.device
 const status=Date.now()-t.created>26*3600000?'Expired · play manually':t.sending?'Check queue before retrying':t.warning||(state?.isShuffleEnabled||['one','smart'].includes(state?.repeatMode)?'Turn off shuffle or repeat':mismatch?'Waiting for original player':t.dueAt?(t.manual?'Ready · confirm':'Due · waiting for boundary'):t.manual?'Confirm when due':'Automatic')
 return {id:t.key,title:clip(t.name),label:clip(slotLabel(t),120),detail:clip((t.order?'#'+t.order+' in line · ':'')+status+' · '+t.mode+' · '+Math.min(t.songs.length,t.limit||196)+' tracks',290),
  actions:[button('run','Play next'),button('preview','Preview'),button('remove','Remove')]}
}
function previewSection(c,state,slots,rows){
 const p=load(c,'preview6',null)
 if(!p||![...rows,...slots].some(t=>t.key===p.key))return null
 const old=!p.anchor||state?.track?.entryId!==p.anchor||Date.now()-p.at>=3600000
 const items=trackRows(p.songs.slice(0,5),[],'peek')
 items[0].actions=[button('preview','Preview again'),button('schedule','Set timing'),button(rows.some(t=>t.key===p.key)?'fadeDraft':'run','Play next')]
 items[0].id=p.key
 return {type:'links',title:clip('Preview · '+p.name,120),detail:old?'Playback context changed. Preview again before playing.':clip(['No changes to playback',p.info,p.curve].filter(Boolean).join(' · '),298),items}
}
async function home(c){
 latestPreferences(c)
 const [s,catalog,player,q]=await Promise.all([
  engine(c,'/status').catch(()=>null),library(c).then(list=>({list})).catch(e=>({list:[],error:e.message})),
  call(c,'/player/state').catch(()=>null),call(c,'/play-queue').catch(()=>null)])
 const state=player?.state,slots=readPlan(c).sort(slotOrder),rows=drafts(c)
 if(state?.track?.entryId&&state.status==='playing'){dueSlots(slots,state);slots.sort(slotOrder)}
 const waiting=slots.filter(t=>t.dueAt&&!t.manual&&!t.sending&&!t.warning&&t.device===state?.device?.id)
 if(waiting.length>1)waiting.forEach((s,i)=>s.order=i+1)
 const actions=[button('reload','Refresh')]
 if(c.page!=='queue')actions.push(button('focus','Open queue'))
 if(slots.length)actions.push(button('cancel','Clear schedule'))
 const sections=[]
 const upcoming=playerRows(c,state,q?.queue)
 if(upcoming.items.length)sections.push({type:'links',title:'Up next',...upcoming})
 else sections.push(textSection('Up next',q?'No upcoming tracks reported by the player.':'Waiting for the player to sync.'))
 if(slots.length)sections.push({type:'links',title:'Scheduled',detail:'Play next wins. On ties, '+(c.userSettings?.priority==='relative'?'countdowns':'clock times')+' go first. Preview → Set timing to edit.',items:slots.map(t=>scheduleRow(t,state))})
 const preview=previewSection(c,state,slots,rows)
 if(preview)sections.push(preview)
 if(rows.length)sections.push({type:'links',title:'Saved for later',detail:'Preview tests a two-track smart transition without starting it.',items:rows.map(t=>({
  id:t.key,title:clip(t.name),meta:'Draft',actions:[button('preview','Preview'),button('schedule','Schedule'),button('clear','Remove')]}))})
 if(catalog.list.length)sections.push(slotForm(c,catalog.list,rows))
 else sections.push(textSection('Add a playlist',catalog.error?clip(catalog.error)+' · Refresh to retry.':'Open a playlist and choose Add to Party Queue.'))
 if(s?.link&&c.user.role==='admin'){
  sections.push({type:'links',title:'Guest access',items:[{id:'guest',title:'Open this address for the QR code',detail:clip(s.link,300),actions:[button('close','Close requests')]}]})
  if(s.requests.length){
   sections.push({type:'links',title:'Guest requests',items:s.requests.slice(0,50).map(t=>({
    id:String(t.id),title:clip(t.name),meta:'ID '+t.id+' · '+t.votes+' votes',
    actions:[button('approve','Queue next'),button('radio','With radio'),button('reject','Decline')]}))})
   sections.push({type:'links',items:[{id:'chain',title:'Multiple requests',actions:[button('accept','Set order')]}]})
  }
 }
 const a=load(c,'a',{}),b=load(c,'lastTarget',{})
 if(a.name&&b.name||load(c,'template',null))sections.push({type:'links',title:'Playlist pair',items:[{id:'pair',title:clip((a.name||'Player queue')+' → '+(b.name||'Target')),actions:[button('saveplan','Save pair'),button('restore','Load pair')]}]})
 const note=load(c,'notice6',''),profile=load(c,'measurements',{})
 const status=!c.settings?.sidecar?'Off · native mode':!s?'Unreachable':s.music?'Connected · music folder readable':'Connected · check music folder'
 sections.push({type:'text',title:'Session',items:[
  {label:'Party Engine',value:status},
  {label:'Local samples',value:c.userSettings?.samples===false?'Off':Object.keys(profile).length+' cached · FFmpeg'},
  {label:'Timers',value:c.userSettings?.manual||!c.settings?.timerKey?'Confirm when due · no API key needed':'Automatic for the linked host only. Other accounts confirm when due.'},
  ...(note?[{label:'Last action',value:note}]:[])]})
 return {header:{title:'Party Mode',label:state?.status==='playing'?'NOW PLAYING':state?.status==='paused'?'PAUSED':'QUEUE',
  detail:state?.track?clip(title(state.track)):'Choose a playlist to get started.',actions},sections}
}
async function moderate(c,action){
 if(c.user.role!=='admin')throw Error('Host access required.')
 const {requests:pending}=await engine(c,'/status')
 const ids=action==='accept'?[...new Set(c.values.ids.split(',').map(Number))]:[Number(c.itemId)]
 const songs=ids.map(id=>pending.find(t=>t.id===id))
 if(songs.some(t=>!t))return refresh('Requests changed. Please refresh.')
 if(action!=='reject'){
  const state=(await call(c,'/player/state')).state
  if(!state?.device?.id||!remember(c,state))return refresh('Start a local track first.')
  const m=await requests({...c,guest:true},songs,action==='radio'||c.values?.after==='radio')
  const live=(await call(c,'/player/state')).state
  if(live?.track?.entryId!==state.track.entryId||m.anchor!==state.track.entryId||live.device?.id!==state.device.id)return refresh('Playback changed. Try again.')
  const reply=await call(c,'/player/commands',{deviceId:state.device.id,command:{type:'queue_next',trackIds:result(m.songs).playback.trackIds,label:'Guest requests'}})
  if(!reply.ok)return refresh('No confirmation. Check the player queue first.')
  logSend(c,m,state)
 }
 try{await engine(c,'/remove',{ids})}
 catch{return refresh('Could not update requests. Check the queue before retrying.')}
 return refresh(action==='reject'?'Declined':'Requests queued.')
}
const handlers={
 slot,remove,preview,run:runSlot,focus:()=>({destination:{type:'page',page:'queue'},message:'Queue opened',refresh:'page'}),
 reload:()=>refresh('Queue refreshed'),
 clear(c){discard(c,c.itemId);return refresh('Draft removed.')},
 fade,target:c=>addDraft(c,c.playlist),schedule,
 fadeDraft:c=>fade({...c,playlist:draftById(c)}),
 async insert(c){
  const m=await requests(c,c.tracks.map(t=>({...t,id:Number(t.id),duration:t.durationMs})),c.values?.after==='radio')
  const out=result(m.songs)
  const state=(await call(c,'/player/state')).state
  if(m.anchor!==state?.track?.entryId)throw Error('Player changed. Try again on the current song.')
  logSend(c,m,state)
  return {...out,refresh:'page'}
 },
 cancel(c){writePlan(c,[]);notice(c,'Schedule cleared. Player queue and drafts unchanged.');return refresh('Schedule cleared.')},
 saveplan(c){
  const a=load(c,'a',{}),b=load(c,'lastTarget',{})
  if(!a.songs||!b.songs)throw Error('Select a source and target first.')
  save(c,'template',{a,b})
  return refresh('Playlist pair saved.')
 },
 restore(c){
  const t=load(c,'template',null)
  if(!t?.b?.id)return refresh('Save a playlist pair first.')
  addDraft(c,t.b);save(c,'a',t.a)
  return refresh('Pair loaded. Active slots are unchanged.')
 },
 async close(c){await engine(c,'/close');return refresh('Guest access closed')}
}
for(const id of ['accept','approve','reject','radio'])handlers[id]=c=>moderate(c,id)
const wrap=f=>async c=>{
 try{return await serial(c,()=>{latestPreferences(c);return f(c)})}
 catch(e){return refresh(clip(e.message||'Action failed',280))}
}
export default {
 async test(c){
  if(!c.settings?.sidecar)return {message:'Party Engine off · native mode. Use Preview to check bridge selection.'}
  const s=await engine({...c,user:{id:0}},'/status')
  return {message:'Engine connected · Music readable: '+Boolean(s.music)+' · Guests: '+Boolean(s.guests)+' · Last.fm configured: '+Boolean(s.online)}
 },
 events:{'playback.changed':c=>{const until=Date.now()+8700;return serial(c,()=>tick({...c,until},c))}},
 actions:Object.fromEntries(Object.entries(handlers).map(([id,f])=>[id,wrap(f)])),
 page:home
}
