import path from 'node:path';
import yauzl from 'yauzl';
import type { ReviewLine } from '../ai-review.ts';

export function pdfMarkdown(lines: ReviewLine[]) {
  const margins = new Map<string, Set<number>>();
  const edge = (l: ReviewLine) => l.rect[1] < .085 || l.rect[3] > .925;
  for (const l of lines) if (edge(l)) {
    if (!margins.has(l.text)) margins.set(l.text, new Set());
    margins.get(l.text)!.add(l.page);
  }
  let result = '', previousHeading = false, previous: ReviewLine | undefined;
  for (const l of lines) {
    const s = l.text.replace(/^\d{3,4}\s+(?=\D)/, match => l.rect[0] < .05 ? '' : match);
    if (edge(l) && (/^\d+$/.test(s) || (margins.get(s)?.size ?? 0) > 1)) continue;
    const heading = /^(?:\d+(?:\.\d+)*\.?\s+)?(?:abstract|introduction|related work|method(?:ology|s)?|experiments?|results?|discussion|conclusions?|references|appendix|摘要|引言|结论|参考文献)$/i.test(s);
    const same = previous && previous.page === l.page && l.rect[1] >= previous.rect[1] &&
      l.rect[1] - previous.rect[3] < .012 && !heading && !previousHeading;
    if (!previous || previous.page !== l.page) result += '\n\n<!-- page '+(l.page+1)+' -->\n\n';
    else if (!same || /^(?:[•▪]|(?:Definition|Theorem|Lemma|Proof|Figure|Table)\b)/.test(s)) result += '\n\n';
    else if (/[a-z]-$/.test(result) && /^[a-z]/.test(s) && !/\b(self|state|cross|data|non|multi|well|pre|post)-$/i.test(result)) result = result.slice(0,-1);
    else if (!/[\p{Script=Han}。！？，]$/u.test(result)) result += ' ';
    result += (heading ? '## ' : '') + s;
    previousHeading = heading;
    previous = l;
  }
  return result.trim();
}

// Only expand files explicitly included in the upload. Never execute TeX or resolve host paths.
export function texMarkdown(main: string, files: Map<string,string>) {
  const seen = new Set<string>();
  const read = (file: string): string => {
    if (seen.has(file) || !files.has(file)) return '[Unresolved include: '+file+']';
    seen.add(file);
    const content = files.get(file)!;
    let body = file !== main || !content.includes('\\begin{document}'), line = 0, raw = '';
    return content.split(/\r?\n/).map(original => {
      line++;
      let s = original.replace(/(?<!\\)%.*/, '');
      if (raw) { if (s.includes('\\end{'+raw+'}')) raw = ''; return original; }
      const env = s.match(/\\begin\{(align\*?|equation\*?|tabular\*?|tikzpicture|verbatim|lstlisting|gather\*?)\}/)?.[1];
      if (env) { if (!s.includes('\\end{'+env+'}')) raw = env; return original; }
      s = s.replace(/\\(?:input|include)\s*\{([^{}]+)\}/g, (_, name:string) =>
        '\n'+read(path.posix.join(path.posix.dirname(file),name.endsWith('.tex') ? name : name+'.tex'))+'\n');
      if (s.includes('\\begin{document}')) body = true;
      if (!body) return s;
      if (!s.trim()) return '';
      return '<!-- '+file.replace(/--/g,'-')+':'+line+' -->\n'+s
        .replace(/\\(chapter|section|subsection|subsubsection|paragraph)\*?\{([^{}]+)\}/g, (_,cmd,title) => '#'.repeat(['chapter','section','subsection','subsubsection','paragraph'].indexOf(cmd)+1)+' '+title)
        .replace(/\\(textbf|textit|emph)\{([^{}]+)\}/g, (_,cmd,v)=>cmd==='textbf'?'**'+v+'**':'*'+v+'*')
        .replace(/\\item\b/g,'-').replace(/\\(?:begin|end)\{(?:document|enumerate|itemize)\}/g,'')
        .replace(/\\begin\{abstract\}/g,'## Abstract\n').replace(/\\end\{abstract\}/g,'')
        .replace(/\\caption\{([^{}]+)\}/g,'**Caption** $1').replace(/\\includegraphics(?:\[[^\]]*\])?\{([^{}]+)\}/g,'![]($1)');
    }).join('\n');
  };
  return read(main);
}

export async function docxMarkdown(data:Buffer) {
  const zip = await new Promise<yauzl.ZipFile>((resolve,reject)=>yauzl.fromBuffer(data,{lazyEntries:true},(e,z)=>e?reject(e):resolve(z)));
  try {
    const xml = await new Promise<string>((resolve,reject)=>{
      zip.on('error', reject).on('end',()=>reject(new Error('Missing Word document.'))).on('entry',(entry:yauzl.Entry)=>{
        if (entry.fileName !== 'word/document.xml') return zip.readEntry();
        if (entry.uncompressedSize > 32*1024*1024) return reject(new Error('Word XML exceeds 32 MB.'));
        zip.openReadStream(entry,(e,stream)=>{
          if (e) return reject(e);
          let content = '';
          stream.setEncoding('utf8').on('data',chunk=>content+=chunk).on('error',reject).on('end',()=>resolve(content));
        });
      });
      zip.readEntry();
    });
    return xml.replace(/<w:pStyle\b[^>]*w:val="Heading(\d)"[^>]*>/gi,(_,level)=>'#'.repeat(+level)+' ')
      .replace(/<w:tab\b[^>]*>/g,'\t').replace(/<\/w:p>/g,'\n\n').replace(/<\/w:tc>/g,' | ').replace(/<\/w:tr>/g,'\n')
      .replace(/<[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
  } finally { zip.close(); }
}
