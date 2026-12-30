import { useEffect, useRef, useState } from 'react';
import type { SourceFile, SourcePlace, SourceSave } from '../shared.ts';
import type { SourceCodeEditor } from './source-codemirror.ts';
import { Icon } from './icons.tsx';
import { t } from './i18n.ts';
import { locateSourceTarget, type SourceLocateContext } from './source-locate.ts';
import './tex-source-pane.css';

// A docked LaTeX source column between the pages and the side panels. Unlike
// the side panels it stays where the author put it, can be collapsed on its
// own, and edits the file directly with Ctrl+S / Save.
type Api = <T>(route: string, body?: unknown, signal?: AbortSignal, wait?: number) => Promise<T>;
const plain = (text: string) => text.replace(/\r\n/g, '\n');
const uuid = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

interface SourceMeta { file: string; revision: string; base: string | null; savedText?: string }

export function TexSourcePane({ api, projectId, document, buildKey, version, peek, onPlace, onExpandEditor }: {
  api: Api; projectId: string; document?: string; buildKey?: string; version?: string;
  peek: { file: string; text: string; lines?: [number, number]; word?: [number, number] } | null;
  onPlace?: (place: SourcePlace, context?: SourceLocateContext) => void;
  onExpandEditor?: (file: string) => void;
}) {
  const apiRef = useRef(api); apiRef.current = api;
  const projectRef = useRef(projectId); projectRef.current = projectId;
  const buildKeyRef = useRef(buildKey); buildKeyRef.current = buildKey;
  const onPlaceRef = useRef(onPlace); onPlaceRef.current = onPlace;
  const peekRef = useRef(peek); peekRef.current = peek;
  const editorRef = useRef<SourceCodeEditor | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef('');
  const revisionRef = useRef('');
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const placeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [editorReady, setEditorReady] = useState(false);
  const [meta, setMeta] = useState<SourceMeta | null>(null);
  const [savedOverride, setSavedOverride] = useState<{ file: string; text: string; peekText?: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const targetFile = peek?.file ?? document ?? '';
  const peekText = peek ? plain(peek.text) : undefined;
  const metaForTarget = meta && meta.file === targetFile ? meta : null;
  const incomingText = peekText ?? metaForTarget?.savedText;
  const override = savedOverride && savedOverride.file === targetFile && (peekText === undefined || peekText === savedOverride.peekText) ? savedOverride : null;
  const editorText = override ? override.text : incomingText;

  // A save changes the shown text even while an older peek is still in state
  // from the PDF; a new peek for the same file supersedes it.
  const peekKey = peek?.file && peekText !== undefined ? `${peek.file}\0${peekText}` : '';
  useEffect(() => {
    if (!peek) return;
    const text = plain(peek.text);
    setSavedOverride(current => current && current.file === peek.file && current.peekText === text ? current : null);
  }, [peekKey]);

  // Read the file's current revision (needed for saving) whenever the shown
  // file, the project or the compiled manuscript changes.
  useEffect(() => {
    const file = peek?.file ?? document ?? '';
    if (!file) { setMeta(null); return; }
    let alive = true;
    void apiRef.current<SourceFile>(`/projects/${encodeURIComponent(projectId)}/manuscript/source?file=${encodeURIComponent(file)}`)
      .then(source => {
        if (!alive) return;
        setMeta({
          file: source.file || file, revision: source.revision,
          base: source.base === null ? null : plain(source.base), savedText: plain(source.text),
        });
      }, () => {
        if (alive) setMeta({ file, revision: '', base: null });
      });
    return () => { alive = false; };
  }, [peek?.file, document, projectId, version]);

  // Mount CodeMirror lazily, like the larger source editor.
  const saveRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    const timer = setTimeout(() => {
      void import('./source-codemirror.ts').then(({ SourceCodeEditor }) => {
        if (!alive) return;
        const editor = new SourceCodeEditor({
          parent: host,
          label: t('LaTeX source'),
          onChange: () => {
            if (!dirtyRef.current) { dirtyRef.current = true; setDirty(true); }
            setStatus(''); setError('');
          },
          onSave: () => { void saveRef.current(); },
          onEscape: () => false,
          onCursor: (line, column) => queuePlace(line, column),
        });
        editorRef.current = editor;
        setEditorReady(true);
      }).catch(() => undefined);
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(placeTimerRef.current);
      editorRef.current?.destroy();
      editorRef.current = null;
      setEditorReady(false);
    };
  }, []);

  // Load the shown source into the editor unless the author has unsaved edits
  // in the same file. Follow the source pane's lines without taking focus.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !editorReady || !targetFile || editorText === undefined) return;
    const line = peek?.lines?.[0];
    const reveal = () => {
      if (line !== undefined && !dirtyRef.current && editorRef.current === editor && editor.text === editorText)
        editor.reveal([line, line + 1], { mark: true, caret: false, word: peek?.word });
    };
    if (editor.text === editorText && fileRef.current === targetFile) {
      if (!dirtyRef.current && metaForTarget?.revision) revisionRef.current = metaForTarget.revision;
      if (!dirtyRef.current && line !== undefined) {
        const frame = requestAnimationFrame(reveal);
        return () => cancelAnimationFrame(frame);
      }
      return;
    }
    if (dirtyRef.current && fileRef.current === targetFile) return;
    editor.load(editorText, metaForTarget?.base ?? null, targetFile);
    fileRef.current = targetFile;
    revisionRef.current = metaForTarget?.revision || '';
    dirtyRef.current = false; setDirty(false); setError(''); setStatus('');
    if (line !== undefined) {
      const frame = requestAnimationFrame(reveal);
      return () => cancelAnimationFrame(frame);
    }
  }, [editorReady, targetFile, editorText, meta?.revision, meta?.base, peek?.lines?.[0], peek?.lines?.[1], peek?.word?.[0], peek?.word?.[1]]);

  function queuePlace(line: number, column = 0) {
    clearTimeout(placeTimerRef.current);
    placeTimerRef.current = setTimeout(() => {
      const file = fileRef.current, key = buildKeyRef.current;
      if (!file || !key) return;
      const peeked = peekRef.current?.file === file ? plain(peekRef.current.text) : '';
      const text = editorRef.current?.text ?? peeked;
      void locateSourceTarget(apiRef.current, { projectId: projectRef.current, key, file, text, line, column })
        .then(result => { if (result.place) onPlaceRef.current?.(result.place, result.context); }, () => undefined);
    }, 240);
  }

  async function reload() {
    const file = fileRef.current || targetFile;
    if (!file) return;
    setError('');
    try {
      const source = await apiRef.current<SourceFile>(`/projects/${encodeURIComponent(projectRef.current)}/manuscript/source?file=${encodeURIComponent(file)}`);
      const text = plain(source.text);
      const saved = source.file || file;
      editorRef.current?.load(text, source.base === null ? null : plain(source.base), saved);
      fileRef.current = saved; revisionRef.current = source.revision;
      dirtyRef.current = false; setDirty(false); setSavedOverride(null); setStatus('');
      setMeta({ file: saved, revision: source.revision, base: source.base === null ? null : plain(source.base), savedText: text });
    } catch (err) { setError(messageOf(err)); }
  }

  async function save() {
    const editor = editorRef.current;
    if (!editor || savingRef.current) return;
    const file = fileRef.current;
    if (!file) return;
    savingRef.current = true; setSaving(true); setError(''); setStatus('');
    try {
      let revision = revisionRef.current;
      if (!revision) {
        const source = await apiRef.current<SourceFile>(`/projects/${encodeURIComponent(projectRef.current)}/manuscript/source?file=${encodeURIComponent(file)}`);
        revision = source.revision;
        revisionRef.current = revision;
      }
      const text = editor.text;
      const result = await apiRef.current<SourceSave>(`/projects/${encodeURIComponent(projectRef.current)}/manuscript/source`, { id: uuid(), file, revision, text }, undefined, 60000);
      const saved = result.source, savedText = plain(saved.text);
      revisionRef.current = saved.revision;
      const currentPeek = peekRef.current;
      dirtyRef.current = false; setDirty(false); setStatus(t('Saved and recompiling…'));
      if (editor.text !== savedText) {
        editor.load(savedText, saved.base === null ? null : plain(saved.base), saved.file);
        fileRef.current = saved.file; revisionRef.current = saved.revision;
      }
      setSavedOverride({
        file: saved.file, text: savedText,
        peekText: currentPeek && currentPeek.file === saved.file ? plain(currentPeek.text) : undefined,
      });
      setMeta(current => current && current.file === saved.file
        ? { ...current, revision: saved.revision, savedText }
        : { file: saved.file, revision: saved.revision, base: saved.base === null ? null : plain(saved.base), savedText });
      window.dispatchEvent(new Event('papilot:manuscript'));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      savingRef.current = false; setSaving(false);
    }
  }
  saveRef.current = save;

  return <div className="tex-source-pane" aria-label={t('LaTeX source')}>
    <div className="tex-source-pane-file">
      <Icon name="toolSource" size={13}/>
      <span className="tex-source-pane-name" title={targetFile || document}>{targetFile || document || t('No file')}</span>
      {dirty && <span className="tex-source-pane-dirty" title={t('Unsaved changes')} aria-label={t('Unsaved changes')}/>}
      <button type="button" className="tex-source-pane-save" disabled={!dirty || saving} aria-busy={saving || undefined} onClick={() => void save()}>{saving ? t('Saving…') : t('Save')}</button>
      {targetFile && onExpandEditor && <button type="button" className="tex-source-pane-edit" onClick={() => onExpandEditor(targetFile)} title={t('Open in source editor')} aria-label={t('Open in source editor')}><Icon name="external" size={13}/></button>}
    </div>
    {error && <p className="tex-source-pane-error" role="alert">{error} <button type="button" className="note-link" onClick={() => void reload()}>{t('Reload')}</button></p>}
    {status && !error && <p className="tex-source-pane-status" role="status">{status}</p>}
    <div ref={hostRef} className="tex-source-pane-editor" hidden={!targetFile || !editorReady}/>
    {!targetFile && <p className="tex-source-pane-empty">{t('Double-click text on the PDF to see its LaTeX source.')}</p>}
  </div>;
}
