// Shared extractor & test for docs/APPROVED_MESSAGES.md behavior snapshot.
// Fails if ANY user-visible toast, block/guard-rail, modal error, voice sentence, alert/confirm,
// or dialog title is added, removed, or changed compared to docs/APPROVED_MESSAGES.md.
// Run directly with `node tests/test-behavior-snapshot.test.mjs`
// or regenerate ONLY with owner approval: `node tests/test-behavior-snapshot.test.mjs --write`
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DOC_PATH = path.join(ROOT, 'docs', 'APPROVED_MESSAGES.md');
const WRITE_MODE = process.argv.includes('--write');

const TARGET_FILES = [
  'src/main.js',
  'src/audio.js',
  'src/data.js',
  'src/dayReportRenderer.js',
  'src/settlementHistoryModals.js',
  'src/adminUiHandlers.js',
  'src/scel.js',
  'app/index.html'
];

function normText(s) {
  return String(s || '')
    .replace(/\$\{[^}]*\}/g, '<expr>')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '/')
    .trim();
}

function unquote(tok) {
  const t = tok.trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')) || (t.startsWith('`') && t.endsWith('`'))) {
    return t.slice(1, -1).replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, ' ');
  }
  return null;
}

function readFirstArgString(src, openParenIdx) {
  let i = openParenIdx + 1;
  while (i < src.length && /\s/.test(src[i])) i++;
  const q = src[i];
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (q === '`' && src[j] === '$' && src[j + 1] === '{') {
      let depth = 1; j += 2;
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      continue;
    }
    if (src[j] === q) return src.slice(i, j + 1);
    j++;
  }
  return null;
}

function extractMessagesFromSource(file, src) {
  const found = [];
  const lineOf = (idx) => src.slice(0, idx).split('\n').length;
  const add = (category, rawText, idx, behavior = 'warns') => {
    const text = normText(rawText);
    if (!text || text.length < 2) return;
    found.push({ category, file, line: lineOf(idx), text, behavior });
  };

  if (file.endsWith('.html')) {
    const dlgRe = /<dialog[^>]*id="([^"]+)"[\s\S]*?(?=<\/dialog>|$)/g;
    let dm;
    while ((dm = dlgRe.exec(src)) !== null) {
      const id = dm[1];
      const block = dm[0];
      const hm = block.match(/<(?:h[1-4]|span[^>]*class="[^"]*modal-title[^"]*"|div[^>]*class="[^"]*modal-title[^"]*")[^>]*>([\s\S]*?)<\/(?:h[1-4]|span|div)>/i);
      if (hm) {
        const clean = hm[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&middot;/g, '·').replace(/&times;/g, '×');
        add('dialog-title', `${id}: ${clean}`, dm.index, 'shows popup');
      }
    }
    return found;
  }

  const callPatterns = [
    { re: /\bshowToast\s*\(/g, category: 'toast', behavior: 'warns' },
    { re: /\bshowCounterGuardRailError\s*\(/g, category: 'guard-rail', behavior: 'blocks/warns' },
    { re: /\bshowModalError\s*\(/g, category: 'modal-error', behavior: 'warns' },
    { re: /\bvoice\.speakError\s*\(/g, category: 'voice-error', behavior: 'warns (voice)' },
    { re: /\bvoice\.speak\s*\(/g, category: 'voice', behavior: 'speaks' },
    { re: /\bthis\.speakError\s*\(/g, category: 'voice-error', behavior: 'warns (voice)' },
    { re: /\bthis\.speak\s*\(/g, category: 'voice', behavior: 'speaks' },
    { re: /\balert\s*\(/g, category: 'alert', behavior: 'warns' },
    { re: /\bconfirm\s*\(/g, category: 'confirm', behavior: 'asks confirm' }
  ];
  for (const cp of callPatterns) {
    let m;
    while ((m = cp.re.exec(src)) !== null) {
      const parenIdx = m.index + m[0].length - 1;
      const arg = readFirstArgString(src, parenIdx);
      const u = arg ? unquote(arg) : null;
      if (u) add(cp.category, u, m.index, cp.behavior);
    }
  }

  const constRe = /\b(NOT_TICKET_BARCODE_MSG|NOT_TICKET_BARCODE_VOICE_MSG)\s*=\s*(['"`])([^'"`]+)\2/g;
  let cm;
  while ((cm = constRe.exec(src)) !== null) {
    add(cm[1].includes('VOICE') ? 'voice-error' : 'guard-rail', cm[3], cm.index, cm[1].includes('VOICE') ? 'warns (voice)' : 'blocks/warns');
  }

  const titleAssignRe = /\bscanActionTitle\.textContent\s*=\s*(['"`])([^'"`\n]+)\1/g;
  let tm;
  while ((tm = titleAssignRe.exec(src)) !== null) {
    add('status-title', tm[2], tm.index, 'warns');
  }

  const ljRe = /\bheaderText\s*:\s*(['"`])([^'"`\n]+)\1/g;
  let lm;
  while ((lm = ljRe.exec(src)) !== null) {
    add('popup-header', lm[2], lm.index, 'blocks/asks override');
  }

  return found;
}

function collectCurrent() {
  const all = [];
  const seen = new Set();
  for (const file of TARGET_FILES) {
    const abs = path.join(ROOT, file);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    for (const item of extractMessagesFromSource(file, src)) {
      const key = `${item.category}|${item.file}|${item.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push({ ...item, key });
    }
  }
  all.sort((a, b) => a.category.localeCompare(b.category) || a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
  return all;
}

function getBaselineDateMap() {
  const commits = [
    { ref: '1c4393a', date: '2026-12-16' },
    { ref: '16aa445', date: '2026-12-17' },
    { ref: 'c94c9db', date: '2026-12-21' },
    { ref: '43638fc', date: '2026-12-22' }
  ];
  const sets = new Map();
  for (const c of commits) {
    const s = new Set();
    for (const file of TARGET_FILES) {
      try {
        const src = execFileSync('git', ['show', `${c.ref}:${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
        for (const it of extractMessagesFromSource(file, src)) {
          s.add(`${it.category}|${it.file}|${it.text}`);
        }
      } catch (_) {}
    }
    sets.set(c.ref, s);
  }
  return (key) => {
    if (sets.get('1c4393a').has(key)) return 'pre-2026-12-17';
    if (sets.get('16aa445').has(key)) return '2026-12-17';
    if (sets.get('c94c9db').has(key)) return '2026-12-21';
    if (sets.get('43638fc').has(key)) return '2026-12-22 (43638fc)';
    return '2026-12-22 (working tree)';
  };
}

function parseDocKeys(md) {
  const keys = new Set();
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?):\d+\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/);
    if (!m || m[1] === 'Category' || /^-+$/.test(m[1])) continue;
    if (/^removed\b/i.test(m[5])) continue;
    keys.add(`${m[1]}|${m[2]}|${m[3]}`);
  }
  return keys;
}

const current = collectCurrent();

if (WRITE_MODE) {
  const getDate = getBaselineDateMap();
  const recent = current.filter(it => getDate(it.key) !== 'pre-2026-12-17');
  const lines = [
    '# LottoTrack Pro — Approved User-Visible Messages Snapshot',
    '',
    'Generated from the working folder for `tests/test-behavior-snapshot.test.mjs`.',
    'Do NOT add, remove, or change any user-visible popup, block, toast, banner, or voice message without owner approval.',
    '',
    `- Total entries locked: **${current.length}**`,
    `- Added or changed since **16 Dec 2026** (post-\`1c4393a\`): **${recent.length}**`,
    '',
    '| Category | Location | Text | Behavior | Since |',
    '| --- | --- | --- | --- | --- |'
  ];
  for (const it of current) {
    lines.push(`| ${it.category} | ${it.file}:${it.line} | ${it.text} | ${it.behavior} | ${getDate(it.key)} |`);
  }
  fs.writeFileSync(DOC_PATH, lines.join('\n') + '\n', 'utf8');
  console.log(`WROTE ${DOC_PATH} (${current.length} entries, ${recent.length} added/changed since 2026-12-16)`);
  process.exit(0);
}

assert.equal(fs.existsSync(DOC_PATH), true, 'docs/APPROVED_MESSAGES.md must exist');
const approvedKeys = parseDocKeys(fs.readFileSync(DOC_PATH, 'utf8'));
const currentKeys = new Set(current.map(c => c.key));

const added = [...currentKeys].filter(k => !approvedKeys.has(k));
const removed = [...approvedKeys].filter(k => !currentKeys.has(k));

if (added.length > 0 || removed.length > 0) {
  const details = [
    added.length ? `ADDED (${added.length}):\n  - ${added.slice(0, 20).join('\n  - ')}` : '',
    removed.length ? `REMOVED (${removed.length}):\n  - ${removed.slice(0, 20).join('\n  - ')}` : ''
  ].filter(Boolean).join('\n');
  assert.fail(`User-visible messages drifted from docs/APPROVED_MESSAGES.md:\n${details}`);
}

console.log(`PASS: Behavior snapshot matches docs/APPROVED_MESSAGES.md (${current.length} entries, 0 added, 0 removed).`);
