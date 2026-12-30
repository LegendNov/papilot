import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// The author's Zotero library, read and never written: each item's citation
// keys, DOI, arXiv identifier, title and year, and the PDFs attached to it.
// Zotero keeps its database open while it runs, so Papilot reads a temporary
// copy of the database together with its WAL files, which cannot disturb
// Zotero's locks and still sees the latest committed changes. Better BibTeX
// keeps its keys in a database of its own; Zotero 7 also has a citation key
// field, and older libraries pin keys in Extra.

export interface ZoteroItem {
  searchTerms?:string[];
  key: string;
  libraryID?: number;
  groupID?: number;
  citationKeys: string[];
  doi: string | null;
  arxiv: string | null;
  title: string;
  year: number | null;
  /** Absolute paths of the attached PDFs that exist on disk. */
  pdfs: string[];
  /** PDFs in Zotero's online storage, for an item synced from the account. */
  remote?: RemoteFile[];
  /** Stable identities of the attached PDFs, local or online. */
  attachments?: ZoteroAttachment[];
  /** Still in the library, but unavailable on disk (e.g. an offline volume). */
  unavailablePdfs?: string[];
  /** The user's highlights and comments, read from a local Zotero library. */
  annotations?: ZoteroAnnotation[];
  /** The item's notes as stored by Zotero. */
  notes?: ZoteroNote[];
}
/** A PDF Zotero stores online: its web API address, its file name and the
 * MD5 of its content, which changes when the file is replaced. */
export interface RemoteFile { url: string; name: string; md5: string }
export interface ZoteroAttachment { key: string; libraryID: number; itemKey: string; file?: string; remote?: RemoteFile; name?: string }
export interface ZoteroAnnotation { key: string; type: string; text: string; comment: string; page: string | null; color: string | null }
export interface ZoteroNote { key: string; title: string; html: string }

/** Values of a Firefox-style prefs.js, the file Zotero keeps its settings in. */
export function readPrefs(text: string) {
  const prefs: Record<string, string | boolean> = {};
  for (const match of text.matchAll(/user_pref\("([^"]+)",\s*("(?:[^"\\]|\\.)*"|true|false)\);/g)) {
    prefs[match[1]] = match[2] === 'true' ? true : match[2] === 'false' ? false : JSON.parse(match[2]);
  }
  return prefs;
}

function profileDirs(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  const roots = platform === 'darwin' ? [path.join(home, 'Library', 'Application Support', 'Zotero', 'Profiles')]
    : platform === 'win32' ? [path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Zotero', 'Zotero', 'Profiles')]
      : [path.join(home, '.zotero', 'zotero')];
  return roots.flatMap(root => {
    try { return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name)); }
    catch { return []; }
  });
}

/** Where Zotero keeps its database and files, and the folder linked files
 * are relative to, or null when there is no Zotero library here. */
export function findZotero(home = os.homedir(), platform = process.platform, env = process.env) {
  let dataDir = path.join(home, 'Zotero'), base: string | null = null;
  for (const dir of profileDirs(home, platform, env)) {
    let prefs: Record<string, string | boolean>;
    try { prefs = readPrefs(fs.readFileSync(path.join(dir, 'prefs.js'), 'utf8')); } catch { continue; }
    if (prefs['extensions.zotero.useDataDir'] === true && typeof prefs['extensions.zotero.dataDir'] === 'string') dataDir = prefs['extensions.zotero.dataDir'];
    if (typeof prefs['extensions.zotero.baseAttachmentPath'] === 'string') base = prefs['extensions.zotero.baseAttachmentPath'];
    break;
  }
  return fs.existsSync(path.join(dataDir, 'zotero.sqlite')) ? { dataDir, base } : null;
}

/** A stamp covering the files Zotero writes, including the WAL and shared
 * memory files, so cached reads notice changes even before a checkpoint. */
export function zoteroStamp(location: { dataDir: string; base?: string | null }) {
  const stats = ['zotero.sqlite', 'zotero.sqlite-wal', 'zotero.sqlite-shm', 'better-bibtex.sqlite', 'better-bibtex.sqlite-wal', 'better-bibtex.sqlite-shm']
    .map(name => {
      try { const stat = fs.statSync(path.join(location.dataDir, name)); return `${name}:${stat.size}:${stat.mtimeMs}:${stat.ino}`; }
      catch { return `${name}:0`; }
    });
  return `${location.dataDir}|${stats.join('|')}`;
}

const fileStamp = (file: string) => {
  try { const stat = fs.statSync(file); return `${stat.size}:${stat.mtimeMs}:${stat.ino}`; }
  catch { return ''; }
};

// Zotero holds its database open, and a read-only connection to a WAL database
// would need write access to create its shared-memory file. Reading a private
// copy (main file plus WAL) gives the same committed snapshot without touching
// or locking Zotero's files. The shared-memory index is not copied: SQLite
// rebuilds it from the WAL in the temporary folder. A copy that overlapped a
// checkpoint or write is detected by comparing file stamps and retried.
function withSnapshot<T>(file: string, read: (db: DatabaseSync) => T): T {
  let lastError: unknown = new Error('Could not read the Zotero database. Try again.');
  for (let attempt = 0; attempt < 3; attempt++) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'papilot-zotero-'));
    const copy = path.join(dir, path.basename(file));
    try {
      const before = [fileStamp(file), fileStamp(file + '-wal')];
      fs.copyFileSync(file, copy);
      if (fs.existsSync(file + '-wal')) {
        try { fs.copyFileSync(file + '-wal', copy + '-wal'); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; // WAL checkpointed while copying
          throw error;
        }
      }
      const after = [fileStamp(file), fileStamp(file + '-wal')];
      if (before[0] !== after[0] || before[1] !== after[1]) continue;
      const db = new DatabaseSync(copy);
      try { return read(db); }
      finally { db.close(); }
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !fs.existsSync(file)) throw error;
      // A write that overlapped the copy can leave a torn snapshot; try again.
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  throw lastError;
}
const open = <T>(file: string, read: (db: DatabaseSync) => T) => withSnapshot(file, read);

export const cleanDoi = (value: string) => value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').toLowerCase();
const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const ARXIV = /(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*|10\.48550\/arxiv\.)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})/i;
/** The arXiv identifier in any of an item's fields, without its version. */
export const arxivIn = (...values: (string | undefined | null)[]) => {
  for (const value of values) { const match = ARXIV.exec(value || ''); if (match) return match[1].toLowerCase(); }
  return null;
};

/** An item's title, year, DOI, arXiv identifier and citation keys, from
 * its fields as Zotero names them, in the database or the web API. */
export function itemFacts(fields: Partial<Record<'title' | 'DOI' | 'date' | 'url' | 'extra' | 'citationKey' | 'archiveID' | 'number', string>>) {
  const { title = '', DOI: doi, date, url, extra = '', citationKey, archiveID, number } = fields;
  const doiValue = doi || /^DOI:\s*(\S+)/im.exec(extra)?.[1];
  const cleaned = doiValue && DOI.test(doiValue) ? cleanDoi(DOI.exec(doiValue)![1]) : null;
  const pinned = /^Citation Key:\s*(\S+)/im.exec(extra)?.[1];
  return {
    title, year: Number(/\b(\d{4})\b/.exec(date || '')?.[1]) || null, doi: cleaned,
    arxiv: arxivIn(archiveID, url, extra, cleaned, number && /arxiv/i.test(archiveID || '') ? `arXiv:${number}` : null),
    citationKeys: [citationKey, pinned].filter((key): key is string => Boolean(key)),
  };
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  try { return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(row => row.name)); }
  catch { return new Set(); }
}
const cleanText = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function annotationColor(value: unknown) {
  const colors: Record<string, string> = { '#ffd400': 'yellow', '#2ea8e5': 'blue', '#5fb236': 'green', '#ff6666': 'red', '#a28ae5': 'purple', '#e56eee': 'magenta', '#f19837': 'orange', '#aaaaaa': 'gray' };
  const color = cleanText(value).toLowerCase();
  return colors[color] ?? (color || null);
}

/** The annotations attached below an item or one of its attachments, grouped
 * under their regular item. Annotation shapes differ slightly by Zotero
 * version, so available columns are selected dynamically. */
function readAnnotations(db: DatabaseSync, items: Map<number, ZoteroItem>, parents: Map<number, number>, deleted: Set<number>) {
  const columns = tableColumns(db, 'itemAnnotations');
  if (!columns.size || !columns.has('itemID') || !columns.has('parentItemID')) return;
  const pick = (name: string) => columns.has(name) ? name : 'NULL';
  let rows: Record<string, unknown>[];
  try {
    rows = db.prepare(`SELECT i.itemID AS itemID, i.parentItemID AS parentItemID, ${pick('type')} AS type,
      ${pick('text')} AS text, ${pick('comment')} AS comment, ${pick('color')} AS color, ${pick('pageLabel')} AS pageLabel,
      ${pick('position')} AS position, ${pick('annotationPosition')} AS annotationPosition, ${pick('sortIndex')} AS sortIndex,
      ${pick('key')} AS key
      FROM itemAnnotations i`).all() as Record<string, unknown>[];
  } catch { return; }
  const top = (id: number) => {
    let current = id;
    for (let depth = 0; depth < 10 && !items.has(current) && parents.has(current); depth++) current = parents.get(current)!;
    return items.get(current);
  };
  for (const row of rows) {
    const item = top(Number(row.parentItemID));
    if (!item || deleted.has(Number(row.itemID))) continue;
    const text = cleanText(row.text), comment = cleanText(row.comment);
    if (!text && !comment) continue;
    let page = cleanText(row.pageLabel) || null;
    if (!page) {
      for (const position of [row.position, row.annotationPosition]) {
        if (typeof position !== 'string') continue;
        try { const parsed = JSON.parse(position) as { pageIndex?: number }; if (typeof parsed.pageIndex === 'number') page = String(parsed.pageIndex + 1); } catch { /* ignore */ }
        if (page) break;
      }
    }
    (item.annotations ??= []).push({
      key: cleanText(row.key) || String(row.itemID), type: cleanText(row.type),
      text, comment, page, color: annotationColor(row.color),
    });
  }
}

/** The notes attached below an item or one of its attachments. */
function readNotes(db: DatabaseSync, items: Map<number, ZoteroItem>, parents: Map<number, number>, deleted: Set<number>) {
  const columns = tableColumns(db, 'itemNotes');
  if (!columns.size || !columns.has('itemID') || !columns.has('parentItemID') || !columns.has('note')) return;
  const pick = (name: string) => columns.has(name) ? name : 'NULL';
  let rows: Record<string, unknown>[];
  try {
    rows = db.prepare(`SELECT n.itemID AS itemID, n.parentItemID AS parentItemID, n.note AS note,
      ${pick('title')} AS title, ${pick('key')} AS key FROM itemNotes n`).all() as Record<string, unknown>[];
  } catch { return; }
  const top = (id: number) => {
    let current = id;
    for (let depth = 0; depth < 10 && !items.has(current) && parents.has(current); depth++) current = parents.get(current)!;
    return items.get(current);
  };
  for (const row of rows) {
    const item = top(Number(row.parentItemID));
    if (!item || deleted.has(Number(row.itemID))) continue;
    const html = cleanText(row.note);
    if (!html) continue;
    (item.notes ??= []).push({ key: cleanText(row.key) || String(row.itemID), title: cleanText(row.title), html });
  }
}

/** Every regular item with its keys, identifiers and existing PDFs. */
export function readZotero(location: { dataDir: string; base: string | null }, picker=false): ZoteroItem[] {
  const database = path.join(location.dataDir, 'zotero.sqlite');
  return open(database, db => {
    const items = new Map<number, ZoteroItem & { libraryID: number; fields: Record<string, string> }>();
    const regular = db.prepare(`SELECT i.itemID AS id, i.key AS key, i.libraryID AS libraryID FROM items i
      JOIN itemTypes t ON t.itemTypeID = i.itemTypeID
      WHERE t.typeName NOT IN ('attachment', 'note', 'annotation') AND i.itemID NOT IN (SELECT itemID FROM deletedItems)`).all() as { id: number; key: string; libraryID: number }[];
    for (const row of regular) items.set(row.id, { key: row.key, libraryID: row.libraryID, citationKeys: [], doi: null, arxiv: null, title: '', year: null, pdfs: [], fields: {} });
    // A type's own name for a field, such as a case's name, counts as its title.
    const fields = db.prepare(`SELECT d.itemID AS id, COALESCE(b.fieldName, f.fieldName) AS name, v.value AS value FROM itemData d
      JOIN fields f ON f.fieldID = d.fieldID
      JOIN itemDataValues v ON v.valueID = d.valueID
      JOIN items i ON i.itemID = d.itemID
      LEFT JOIN baseFieldMappings m ON m.fieldID = d.fieldID AND m.itemTypeID = i.itemTypeID
      LEFT JOIN fields b ON b.fieldID = m.baseFieldID
      WHERE COALESCE(b.fieldName, f.fieldName) IN ('title', 'DOI', 'date', 'url', 'extra', 'citationKey', 'archiveID', 'number')`).all() as { id: number; name: string; value: string }[];
    for (const row of fields) { const item = items.get(row.id); if (item) item.fields[row.name] = String(row.value); }
    for (const item of items.values()) Object.assign(item, itemFacts(item.fields));
    const parents = new Map<number, number>();
    try {
      for (const row of db.prepare('SELECT itemID, parentItemID FROM itemAttachments WHERE parentItemID IS NOT NULL').all() as { itemID: number; parentItemID: number }[]) parents.set(Number(row.itemID), Number(row.parentItemID));
    } catch { /* Minimal test or older schema. */ }
    const deleted = new Set<number>();
    try { for (const row of db.prepare('SELECT itemID FROM deletedItems').all() as { itemID: number }[]) deleted.add(Number(row.itemID)); } catch { /* ignore */ }
    const attachments = db.prepare(`SELECT a.parentItemID AS parent, a.linkMode AS mode, a.path AS file, i.key AS key, i.libraryID AS libraryID FROM itemAttachments a
      JOIN items i ON i.itemID = a.itemID
      WHERE a.contentType = 'application/pdf' AND a.parentItemID IS NOT NULL AND a.path IS NOT NULL
        AND a.itemID NOT IN (SELECT itemID FROM deletedItems)`).all() as { parent: number; mode: number; file: string; key: string; libraryID: number }[];
    for (const row of attachments) {
      const item = items.get(row.parent);
      if (!item) continue;
      // Imported files live in storage/<attachment key>/; linked files are
      // absolute, or relative to the base folder set in Zotero.
      const file = row.mode === 0 || row.mode === 1 ? path.join(location.dataDir, 'storage', row.key, row.file.replace(/^storage:/, ''))
        : row.mode === 2 ? (row.file.startsWith('attachments:') ? (location.base ? path.join(location.base, row.file.slice('attachments:'.length)) : '') : row.file) : '';
      if (file && fs.existsSync(file)) {
        item.pdfs.push(file);
        (item.attachments ??= []).push({ key: row.key, libraryID: Number(row.libraryID) || item.libraryID, itemKey: item.key, file, name: path.basename(file) });
      } else if (picker) (item.unavailablePdfs ??= []).push(row.key);
    }
    if(picker) {
      // The API addresses a group by groupID. Existing imports use the
      // profile's internal libraryID, which can be a different number.
      const groupColumns = tableColumns(db, 'groups');
      if (groupColumns.has('libraryID') && groupColumns.has('groupID')) {
        const groups = new Map((db.prepare('SELECT libraryID, groupID FROM groups').all() as { libraryID: number; groupID: number }[]).map(row => [row.libraryID, row.groupID]));
        for (const item of items.values()) {
          const groupID = groups.get(item.libraryID);
          if (groupID) item.groupID = groupID;
        }
      }
      // Optional metadata tables vary by Zotero version. Keep usable attachments if one is absent.
      for(const sql of [
        'SELECT i.itemID id, c.firstName || char(32) || c.lastName term FROM itemCreators i JOIN creators c USING(creatorID)',
        'SELECT i.itemID id,t.name term FROM itemTags i JOIN tags t USING(tagID)',
        'SELECT i.itemID id,c.collectionName term FROM collectionItems i JOIN collections c USING(collectionID)'
      ]) try {
        for(const r of db.prepare(sql).iterate()) {
          const item=items.get(Number(r.id));
          if(item&&r.term)(item.searchTerms??=[]).push(String(r.term));
        }
      } catch { /* Older or reduced metadata schema. */ }
      try { readAnnotations(db, items, parents, deleted); } catch { /* Older or reduced metadata schema. */ }
      try { readNotes(db, items, parents, deleted); } catch { /* Older or reduced metadata schema. */ }
    }
    const betterBibtex = path.join(location.dataDir, 'better-bibtex.sqlite');
    if (fs.existsSync(betterBibtex)) {
      const keys = new Map([...items.values()].map(item => [`${item.libraryID}/${item.key}`, item]));
      try {
        open(betterBibtex, bbt => {
          for (const row of bbt.prepare('SELECT libraryID, itemKey, citationKey FROM citationkey').all() as { libraryID: number; itemKey: string; citationKey: string }[]) {
            keys.get(`${row.libraryID}/${row.itemKey}`)?.citationKeys.push(row.citationKey);
          }
        });
      } catch { /* Better BibTeX versions before 6 kept keys elsewhere. */ }
    }
    return [...items.values()].map(({ fields: _fields, ...item }) => ({ ...item, citationKeys: [...new Set(item.citationKeys)] }));
  });
}
