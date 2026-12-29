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
  throw Error('Für Gäste den optionalen Party-Container einrichten und in den Einstellungen aktivieren.')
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
 if(!songs.length)throw Error('Keine Titel mit lokaler Bibliotheks-ID. Bibliothekszuordnung prüfen.')
 return songs
}
async function prepare(c,k){
 save(c,'preview','')
 const songs=await playlist(c)
 const sample=songs.length<=32?songs:Array.from({length:32},(_,i)=>songs[Math.floor(i*songs.length/32)])
 await engine(c,'/features',{tracks:sample.map(({artist,title})=>({artist,title})),paths:sample.map(t=>t.path),prepare:c.settings?.scan!==false})
 save(c,k,{name:c.playlist.name,songs})
 return {message:c.playlist.name+' · '+songs.length+' Titel gespeichert.'+(c.settings?.sidecar?' Stichprobe angefordert.':'')}
}
function distinct(list){return [...new Map(list.map(t=>[t.id,t])).values()]}
function allowed(c,t){
 const blocked=(c.settings?.block||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean)
 return !blocked.includes((t.artist||'').toLowerCase().trim())
}
function context(c){
 if(c.snapshot)return {...c.snapshot,a:c.snapshot.a.filter(t=>allowed(c,t)),b:c.snapshot.b.filter(t=>allowed(c,t))}
 const a=load(c,'a',{}).songs||[],b=load(c,'b',{}).songs||[]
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
 if(!trackIds.length||trackIds.length>200)throw Error('Bitte 1 bis 200 Titel planen. Aurral begrenzt eine Aktion auf 200 Titel.')
 return {message:message+' · '+trackIds.length+' Titel',playback:{mode,trackIds,label:'Party Mode'}}
}
const title=t=>[t.artist,t.title].filter(Boolean).join(' · ')||'Titel '+t.id
const refresh=message=>({message,refresh:'page'})
const clip=(s,n=180)=>String(s).slice(0,n)
const plan=c=>load(c,'plan',null)
const timeLabel=ms=>new Date(ms).toLocaleTimeString('de-DE',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit'})
function deadline(input,now=Date.now()){
 const when=input.trim().toLowerCase()
 if(when==='jetzt')return {kind:'now'}
 if(when==='ende')return {kind:'end'}
 if(/^#[1-9]\d{0,2}$/.test(when))return {kind:'count',remaining:Number(when.slice(1))}
 if(/^\+[1-9]\d{0,3}$/.test(when)&&+when<=1440)return {kind:'time',at:now+Number(when)*60000}
 if(/^([01]\d|2[0-3]):[0-5]\d$/.test(when)){
  const end=new Date(now)
  end.setHours(...when.split(':').map(Number),0,0)
  if(+end<=now)end.setDate(end.getDate()+1)
  return {kind:'time',at:+end}
 }
 throw Error('Bitte Jetzt, +30, 21:00, #5 oder Ende eingeben.')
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
 if(!b.length)throw Error('Zuerst eine Zielplaylist vorbereiten.')
 const blocked=new Set(recent.map(t=>t.id))
 const limit=Math.min(196,Math.max(1,Math.floor(values.limit||196)))
 const target=b.filter(t=>!blocked.has(t.id)).slice(0,limit)
 if(!target.length)throw Error('Ziel enthält nur kürzlich gestartete Titel.')
 const targets=new Set(b.map(x=>x.id))
 const old=a.filter(t=>!blocked.has(t.id)&&!targets.has(t.id))
 const lead=[]
 let label='Direkt'
 if(values.mode==='smart'){
  const steps=Math.max(1,Math.min(3,Number(values.steps)||1))
  lead.push(...await bridge(recent,target[0],steps))
  if(lead.length)label='Smart · '+lead.length+' Brückensong(s)'
 }
 const rest=target.filter(t=>!lead.some(x=>x.id===t.id))
 if(values.mode!=='direct'&&!lead.length){
  for(const t of old.slice(0,2)){
   if(rest.length<2)break
   lead.push(rest.shift(),t)
  }
  if(lead.length)label='Soft'
 }
 if(values.mode==='smart'&&!label.startsWith('Smart'))label+=' · Ersatz für Smart'
 const songs=[...lead,...rest]
 const summary=label+' · '+songs.length+' Titel'+(c.settings?.sidecar?' · '+known+' Profile, davon '+tagged+' mit Stimmungstag':' · Aurral')
 return {songs,summary,detail:[...lead.map(t=>'↳ '+title(t)),...rest.slice(0,3).map(title)].join('\n')}
}
// Only the explicitly configured host credential can authorize future events.
// Do not forward it to the analysis container, to redirects or to other accounts.
async function host(c){
 if(!c.settings?.timerKey)throw Error('Live-Timer benötigt den persönlichen Schlüssel des Gastgebers in den Plugin-Einstellungen.')
 const ctx={...c,userApi:{url:'http://127.0.0.1:3001/api',key:c.settings.timerKey}}
 const me=await call(ctx,'/auth/me')
 if(!me.user||me.user.id!==c.user.id||me.user.id<=0)throw Error('Der Timer gehört einem anderen Konto. Persönlichen Schlüssel prüfen.')
 return ctx
}
function advance(c,p,message){
 const [next,...rest]=p.future||[]
 if(!next)return done(c,message)
 save(c,'plan',{...next,future:rest})
 save(c,'notice',message+' · Nächster Wechsel um '+timeLabel(next.at))
}
function done(c,message){
 save(c,'notice',message)
 save(c,'plan',null)
}
async function tick(c,state){
 if(!remember(c,state))return
 const p=plan(c)
 if(!p||p.busy)return
 if(p.expires<Date.now())return done(c,'Abgelaufener Wechsel verworfen.')
 if(state.device?.id!==p.device||state.isShuffleEnabled||state.repeatMode==='one')return done(c,'Timer gestoppt. Gerät gewechselt oder Shuffle bzw. Wiederholung aktiv.')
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
  save(c,'preview',m.summary+'\n'+m.detail)
  const ids=result(m.songs).playback.trackIds
  const {state:live}=await call(ctx,'/player/state')
  if(plan(c)?.token!==p.token)return
  if(live.status!=='playing'||live.device?.id!==p.device||live.track?.entryId!==state.track.entryId||live.isShuffleEnabled||live.repeatMode==='one')throw Error('Wiedergabe geändert')
  const ack=await call(ctx,'/player/commands',{deviceId:p.device,command:{type:'queue_next',trackIds:ids,label:'Party Mode'}})
  if(!ack.ok)throw Error('Keine Bestätigung')
  if(plan(c)?.token===p.token)advance(c,p,'Eingereiht · '+m.summary)
 }catch{
  if(plan(c)?.token===p.token)done(c,'Timer gestoppt. Queue und Verbindung prüfen, bevor du erneut planst.')
 }
}
async function transition(c){
 const v=c.values||{}
 const d=deadline(v.when||'Jetzt')
 const state=(await call(c,'/player/state').catch(()=>null))?.state
 if(state)remember(c,state)
 if(v.preview){
  const m=await mix(c,v)
  save(c,'preview',m.summary+'\n'+m.detail)
  return refresh('Vorschau aktualisiert. Keine Änderung der Queue.')
 }
 const existing=plan(c)
 if(existing&&(existing.busy||!existing.at||!d.at||!/^\d\d:/.test(v.when.trim())))throw Error('Bitte eine spätere Uhrzeit ergänzen oder den bisherigen Plan löschen.')
 if(d.kind==='now'||d.kind==='end'){
  if(d.kind==='end'&&state?.repeatMode&&state.repeatMode!=='off')throw Error('Wiederholung zuerst ausschalten.')
  const m=await mix(c,v)
  save(c,'preview',m.summary+'\n'+m.detail)
  return result(m.songs,d.kind==='end'?'addToQueue':'queueNext',d.kind==='end'?'Am Ende':m.summary)
 }
 if(!state?.device?.id||!remember(c,state))throw Error('Zuerst einen lokalen Song im Aurral-Player starten.')
 if(state.isShuffleEnabled||state.repeatMode==='one')throw Error('Shuffle und Einzelwiederholung ausschalten.')
 const {a,b}=context(c)
 if(!b.length)throw Error('Bitte eine Zielplaylist mit lokalen Titeln wählen.')
 if(existing){
  const list=existing.future||[]
  const last=list.at(-1)||existing
  if(list.length>=9||d.at<=last.at||existing.device!==state.device.id)throw Error('Bis zu zehn aufsteigende Uhrzeiten am selben Gerät möglich.')
  await host(c)
  const current=plan(c)
  if(current?.token!==existing.token||current.busy)throw Error('Plan wurde geändert. Bitte neu öffnen.')
  const now=Date.now()
  const next={...d,token:String(now),expires:now+26*3600000,device:state.device.id,name:load(c,'b',{}).name,snapshot:{a:last.snapshot.b,b},values:v}
  save(c,'plan',{...current,future:[...list,next]})
  return refresh('Weiterer Wechsel um '+timeLabel(d.at)+' gespeichert.')
 }
 if(ready(d,state)){
  const m=await mix(c,v)
  return result(m.songs,'queueNext',m.summary)
 }
 await host(c)
 const now=Date.now()
 save(c,'plan',{...d,token:String(now),expires:now+26*3600000,device:state.device.id,name:load(c,'b',{}).name,snapshot:{a,b},values:v})
 save(c,'notice','Wechsel geplant. Der laufende Song wird ausgespielt.')
 return refresh('Timer aktiv · '+(d.at?timeLabel(d.at):d.remaining+' Titel inklusive aktuellem'))
}
async function insert(c,wishes){
 if(!wishes.length||wishes.length>10||wishes.some(t=>!allowed(c,t)))throw Error('Bitte 1 bis 10 freigegebene Titel wählen.')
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
 save(c,'preview','Smart Insert\n'+seq.map(title).join('\n'))
 return result(seq)
}
async function moderate(c,action){
 const {requests}=await engine(c,'/status')
 const ids=action==='accept'?[...new Set(c.values.ids.split(',').map(Number))]:[Number(c.itemId)]
 const songs=ids.map(id=>requests.find(t=>t.id===id))
 if(songs.some(t=>!t))return refresh('Wunschliste hat sich geändert.')
 if(action!=='reject'){
  const state=(await call(c,'/player/state')).state
  if(!state?.device?.id||!remember(c,state))return refresh('Bitte zuerst lokal Musik starten.')
  const pool=context(c).pool
  const selected=songs.map(t=>pool.find(x=>x.id===t.id)||t)
  const out=await insert({...c,values:{after:action==='radio'?'radio':c.values?.after}},selected)
  const reply=await call(c,'/player/commands',{deviceId:state.device.id,command:{type:'queue_next',trackIds:out.playback.trackIds,label:'Gästewünsche'}})
  if(!reply.ok)return refresh('Keine Bestätigung. Bitte zuerst die Queue prüfen.')
 }
 try{await engine(c,'/remove',{ids})}
 catch{return refresh('Liste konnte nicht aktualisiert werden. Vor erneutem Einfügen Queue prüfen.')}
 return refresh(action==='reject'?'Abgelehnt':'Wünsche eingereiht.')
}
function button(id,label){return {id,label}}
function textSection(title,body){return {type:'text',title,body:clip(body,3800)}}
async function home(c){
 const s=await engine(c,'/status').catch(()=>null)
 const p=plan(c),history=load(c,'recent')
 const actions=[button('transition','Wechsel planen')]
 if(p)actions.push(button('cancel','Timer löschen'))
 const sections=[]
 const a=load(c,'a',{}),b=load(c,'b',{})
 const line=t=>t.songs?.length?clip(t.name)+' · '+t.songs.length:'Im Playlist-Menü auswählen'
 sections.push({type:'text',title:'Dein Set',items:[
  {label:'A · Ausgang',value:line(a)},{label:'B · Ziel',value:line(b)},
  {label:'Analyse',value:s?.native?'Aurral · integrierte Brückensuche':s?s.count+' gespeichert · '+s.pending+' offen · '+(s.failed||0)+' übersprungen'+(s.online?' · Last.fm aktiv':' · lokal'):'Dienst offline · nur Aurral-Daten'},
  {label:'Live-Timer',value:p?clip(p.name)+' · '+(p.busy?'Übergabe prüfen':p.at?timeLabel(p.at):p.remaining+' Titel inkl. laufendem'):'Kein Wechsel geplant'}
 ]})
 if(p?.future?.length)sections.push({type:'text',title:'Danach',items:p.future.map(t=>({label:timeLabel(t.at),value:clip(t.name)+' · '+t.values.mode}))})
 if(p||load(c,'notice',''))sections.push(textSection('Status',load(c,'notice','')))
 if(history.length)sections.push({type:'recordings',title:'Zuletzt gestartet',items:history.map((t,i)=>({id:String(i),title:clip(t.title||title(t)),detail:clip(t.artist||'Bibliothek'),meta:['45 %','25 %','15 %'][i]}))})
 const preview=load(c,'preview','')
 if(preview)sections.push(textSection('Letzte Berechnung',preview))
 if(s?.link&&c.user.role==='admin'){
  actions.push(button('close','Gäste schließen'))
  sections.push(textSection('QR-Code · Link im Browser öffnen',s.link))
  if(s.requests.length){
   sections.push({type:'links',title:'Wünsche nach Stimmen',items:s.requests.map(t=>({
    id:String(t.id),title:clip(t.name),meta:'ID '+t.id+' · '+t.votes+' ×',
    actions:[button('approve','Einfügen'),button('radio','Mit Radio'),button('reject','Ablehnen')]
   }))})
   sections.push({type:'links',title:'Mehrere Wünsche',items:[{id:'chain',title:'Reihenfolge selbst festlegen',actions:[button('accept','Kette planen')]}]})
  }
 }
 sections.push({type:'links',title:'Vorlage',items:[{id:'sets',title:'Playlist-Paar',detail:'Speichert die vorbereiteten Titellisten ohne Timer.',actions:[button('saveplan','Speichern'),button('restore','Laden')]}]})
 sections.push(textSection('So funktioniert der Wechsel','Jetzt reiht nach dem aktuellen Song ein. Ende hängt an die Queue an. +30, 22:00 oder #3 wechseln an Songgrenzen. Für spätere Wechsel den persönlichen Schlüssel einrichten. Shuffle ausschalten.'))
 return {header:{title:'Party Mode',label:'BETA 0.5 · 2',detail:history[0]?clip(title(history[0])):'Erst A und B über ihre Playlist-Menüs vorbereiten',actions},sections}
}
const wrap=fn=>async c=>{
 try{return await fn(c)}
 catch(e){return {message:clip(e.message||'Aktion fehlgeschlagen',280)}}
}
const handlers={
 source:c=>prepare(c,'a'),target:c=>prepare(c,'b'),transition,
 insert:c=>insert(c,c.tracks.map(t=>({...t,id:Number(t.id)}))),
 async invite(c){
  const songs=(await playlist(c)).filter(t=>allowed(c,t)).slice(0,500).map(t=>({id:t.id,name:title(t),title:t.title,artist:t.artist}))
  if(!songs.length)throw Error('Kein freigegebener Titel.')
  const s=await engine(c,'/open',{songs})
  return {message:s.link?'Gästelink im Party Mode verfügbar.':'Gästezugang in Compose deaktiviert.'}
 },
 cancel(c){done(c,'Plan gelöscht. Bereits eingereihte Titel bleiben erhalten.');return refresh('Timer gelöscht.')},
 saveplan(c){
  const a=load(c,'a',{}),b=load(c,'b',{})
  if(!a.songs||!b.songs)throw Error('Bitte A und B vorbereiten.')
  save(c,'template',{a,b})
  return refresh('Vorlage gespeichert.')
 },
 restore(c){
  const t=load(c,'template',null)
  if(!t)return refresh('Noch keine Vorlage gespeichert.')
  save(c,'a',t.a);save(c,'b',t.b)
  return refresh('Vorlage geladen. Aktive Timer bleiben unverändert.')
 },
 async close(c){await engine(c,'/close');return refresh('Gästezugang beendet')}
}
for(const id of ['accept','approve','reject','radio'])handlers[id]=c=>moderate(c,id)
export default {
 async test(c){
  if(!c.settings?.sidecar)return {message:'Nativ aktiv. Kein Zusatzcontainer erforderlich. Zum Test A und B vorbereiten und die Vorschau öffnen.'}
  let s
  try{s=await engine({...c,user:{id:0}},'/status')}
  catch{throw Error('party-engine:3020 nicht erreichbar. Gemeinsames Compose-Netz, Ordnerrechte und Verbindungscode prüfen.')}
  if(!s.music)throw Error('Musik-Mount fehlt oder UID 1002 hat keine Leserechte.')
  return {message:'Analyse erreichbar · Musikordner lesbar · '+s.count+' Profile · Gäste '+(s.guests?'aktiv':'aus')+' · Last.fm '+(s.online?'konfiguriert':'aus')}
 },
 events:{'playback.changed':c=>tick(c,c)},
 actions:Object.fromEntries(Object.entries(handlers).map(([id,f])=>[id,wrap(f)])),
 page:home
}
