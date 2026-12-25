import {readFileSync,writeFileSync} from 'node:fs'
const D='/workspace/.notes/artifacts/mobile-thread-options/', L='/workspace/web/node_modules/lucide-react/dist/esm/icons/'
const names=['chevron-left','chevron-down','pencil','sticky-note','square-terminal','bot-message-square','ellipsis','folder','activity','triangle-alert','send','zap','image-plus','maximize-2','x','info']
const out={}
for(const n of names){
  const {__iconData:{node}}=await import(L+n+'.mjs')
  out[n]=node.map(([t,{key,...p}])=>`<${t} ${Object.entries(p).map(([k,v])=>`${k}="${v}"`).join(' ')}/>`).join('')
}
writeFileSync(D+'index.html',readFileSync(D+'index.src.html','utf8').replace('/*ICONS*/{}',()=>JSON.stringify(out)))
