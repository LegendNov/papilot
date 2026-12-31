import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { AppOptions } from '../app.ts';
import { ReviewSnapshots } from '../review-snapshot.ts';
import { kinds, templates, type Template, type Kind } from '../../knowledge.ts';
import { Knowledge, hash, requireValue, write } from './shelf.ts';
import { pdfMarkdown, docxMarkdown, texMarkdown } from './convert.ts';

export function registerKnowledge(app:FastifyInstance,{store,workspace,manuscripts}:AppOptions,local:(r:FastifyRequest)=>boolean) {
  const root=path.join(path.dirname(store.file),'knowledge');
  const reader=new ReviewSnapshots();
  let instance:Knowledge|undefined;
  const get=()=>instance??=new Knowledge(root);
  workspace.knowledgeContext=(task,text)=>{
    if(!task.document || !instance && !fs.existsSync(path.join(root,'knowledge.sqlite'))) return '';
    try { return get().context(task.projectId,task.document,text); }
    catch { return ''; } // A damaged optional index must not block editing.
  };
  workspace.knowledgeSearch=async (task,args)=>{
    if(!task.document) throw new Error('This task has no manuscript document.');
    return get().agentSearch(task.projectId,task.document,args.kind,args.query,args.source,args.limit);
  };
  app.addHook('onClose',async()=>{ workspace.knowledgeContext=undefined; workspace.knowledgeSearch=undefined; instance?.close(); await reader.stop(); });
  app.post<{Params:{id:string};Body:Record<string,any>}>('/api/projects/:id/knowledge',{
    config:{resource:{project:'id'}}, bodyLimit:64*1024*1024
  },async req=>{
    if (!local(req)) throw Object.assign(new Error('Manage knowledge on the local computer.'),{statusCode:403});
    const p=store.project(req.params.id), b=req.body, k=get();
    const task=b.task ? store.findTask(b.task):undefined;
    if(b.task) requireValue(task?.projectId===p.id && task.document,'Task document unavailable.');
    const main=task?.document??await manuscripts.document(p.id,p.path);
    requireValue(main,'Choose a root document first.');
    const doc=k.register(p.id,main);
    requireValue(b.action==='open'||b.doc===doc,'Active paper changed. Reopen the knowledge panel.');
    const kind:Kind=b.kind, ids:string[]=b.ids??[];
    const entries=()=>{requireValue(Array.isArray(ids)&&ids.length);return ids.map(id=>k.item(doc,id));};
    const extractPdf=async(data:Buffer,h:string)=>{
      const saved=k.source(h);
      if(fs.existsSync(saved)) return await fs.promises.readFile(saved,'utf8');
      requireValue(data.subarray(0,5).toString()==='%PDF-','Invalid PDF.');
      const file=path.join(path.dirname(saved),'original.pdf');
      await fs.promises.mkdir(path.dirname(saved),{recursive:true});
      await fs.promises.writeFile(file,data);
      const snap=await reader.run(file,h);
      const body=pdfMarkdown(snap.lines);
      write(file+'.json',JSON.stringify(snap.lines));
      return body;
    };
    switch(b.action) {
      case 'open': case 'refresh': break;
      case 'settings': k.configure(doc,b.settings);break;
      case 'prompt':
        requireValue(!b.personal||b.confirm===true);
        k.savePrompt(doc,b.key,b.value,!!b.personal,b.expected);break;
      case 'import': {
        const scope: Kind[] = b.kinds;
        requireValue(Array.isArray(scope) && scope.length && scope.every(x => kinds.includes(x)));
        const title = b.name;
        requireValue(typeof title === 'string' && title.trim(), 'Invalid file name.');
        const ext = path.extname(title).toLowerCase();
        const data = Buffer.from(b.data ?? '', 'base64');
        const files = new Map<string, string>();
        if (ext === '.tex') {
          for (const entry of b.includes ?? []) {
            requireValue(typeof entry.path === 'string' && typeof entry.body === 'string');
            files.set(entry.path, entry.body);
          }
          files.set(title, data.toString());
        }
        const h = hash(ext === '.tex' ? JSON.stringify([title, [...files]]) : Buffer.concat([Buffer.from(ext + '\0'), data]));
        let body: string;
        if (ext === '.pdf') body = await extractPdf(data, h);
        else if (ext === '.docx') body = await docxMarkdown(data);
        else if (ext === '.tex') body = texMarkdown(title, files);
        else {
          requireValue(['.md', '.markdown', '.txt', '.bib'].includes(ext), 'Unsupported file.');
          body = data.toString();
        }
        requireValue(body.trim(), 'No usable text. Scans require OCR.');
        for (const key of scope) k.add(doc, key, title, h, body, 'Local');
        break;
      }
      case 'detail':return k.detail(doc,b.id);
      case 'pin':
        k.setPin(doc,b.id,b.scope,b.body,!!b.on,!!b.once);break;
      case 'search':requireValue(kinds.includes(kind));return k.search(doc,kind,b.query,true);
      case 'edit': {
        requireValue(k.detail(doc,b.id).analysis===b.expected,'Analysis changed. Reload first.');
        k.edit(doc,b.id,b.value);break;
      }
      case 'toggle':for(const i of entries())k.db.prepare('UPDATE access SET enabled=? WHERE doc=? AND id=?').run(+!!b.enabled,doc,i.id);break;
      case 'remove': {
        const selected=entries();
        k.db.exec('BEGIN');
        try {
          for(const i of selected) k.detach(doc,i.id);
          k.db.exec('COMMIT');
        } catch(e) { k.db.exec('ROLLBACK'); throw e; }
        break;
      }
      case 'share':
        for(const i of entries()) k.grant(doc,i.id,b.target,!!b.allow);break;
      case 'estimate': {
        const selected=entries();
        requireValue(kinds.includes(kind)&&selected.every(x=>x.kind===kind && x.owner===doc));
        const prompt=k.prompt(doc,(kind+'-learn') as Template).effective;
        return k.estimate(doc,ids,kind,b.depth,prompt,b.relearn===true);
      }
      case 'learn': {
        requireValue(b.confirm===true && kinds.includes(kind));
        if(!b.resume) requireValue(b.version===hash(k.prompt(doc,(kind+'-learn') as Template).effective),'Prompt changed. Reopen before saving.');
        if(!b.resume) requireValue(entries().every(i=>!i.learned||i.stale||b.relearn===true),'Already analyzed. Select relearn explicitly.');
        void k.start(doc,ids,kind,b.depth,async(instructions,prompt,signal)=>workspace.quickReply({
          instructions,prompt,signal,projectId:p.id,what:'Analyze selected writing samples'
        }),b.resume,{relearn:b.relearn===true});
        break;
      }
      case 'pause':case 'cancel':k.control(doc,b.id,b.action==='pause'?'paused':'cancelled');break;
      default:requireValue(false);
    }
    const prompts=Object.fromEntries((Object.keys(templates) as Template[]).map(key=>[key,k.prompt(doc,key,true)]));
    const targets=k.db.prepare('SELECT * FROM docs WHERE doc<>?').all(doc).flatMap(r=>{
      const target=store.findProject(String(r.project));
      return target?[{id:r.doc,name:target.name+' / '+r.main}]:[];
    });
    const grants=k.db.prepare('SELECT a.id,a.doc AS target FROM access a JOIN entries e ON e.id=a.id WHERE e.owner=? AND a.doc<>?').all(doc,doc);
    return {doc,main,settings:k.settings(doc),materials:k.list(doc),usage:k.usage.get(doc),prompts,targets,grants,
      jobs:k.jobs(doc).map(({id,status,total,done,error,kind})=>({id,status,total,done,error,kind}))};
  });
  return (project:string,from:string,to?:string)=>{
    if(!instance && !fs.existsSync(path.join(root,'knowledge.sqlite')))return;
    try {get().move(project,from,to);}
    catch { console.warn('Could not update writing library path.'); }
  };
}
