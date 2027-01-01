import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { posix, join, basename } from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

async function convert(bytes: Buffer, ext: string) {
  const dir = await mkdtemp(join(tmpdir(), 'fl-office-'));
  try {
    const profile = join(dir, 'profile');
    const format = ext === 'ppt' ? 'pptx' : 'xlsx';
    const file = join(dir, 'source.' + ext);
    await writeFile(file, bytes);
    const binary =
      process.platform === 'win32'
        ? join(
            process.env['ProgramFiles'] ?? 'C:\\Program Files',
            'LibreOffice',
            'program',
            'soffice.com',
          )
        : process.platform === 'darwin'
          ? '/Applications/LibreOffice.app/Contents/MacOS/soffice'
          : 'soffice';
    await promisify(execFile)(
      binary,
      [
        '-env:UserInstallation=' + pathToFileURL(profile).href,
        '--headless',
        '--norestore',
        '--convert-to',
        format,
        '--outdir',
        dir,
        file,
      ],
      { timeout: 45000, windowsHide: true },
    );
    return await readFile(join(dir, 'source.' + format));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function officeText(bytes: Buffer, ext: string): Promise<string> {
  const slides = ext.startsWith('ppt');
  const zip = await JSZip.loadAsync(ext.endsWith('x') ? bytes : await convert(bytes, ext));
  let remaining = 32 * 1024 * 1024;
  async function xml(path: string) {
    const entry = zip.file(path);
    if (!entry) throw Error('Missing Office part');
    const pieces: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream();
      stream.on('data', (part: Buffer) => {
        remaining -= part.length;
        if (remaining < 0) {
          stream.pause();
          reject(Error('Document too large'));
          return;
        }
        pieces.push(part);
      });
      stream.once('error', reject);
      stream.once('end', resolve);
    });
    const raw = Buffer.concat(pieces).toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw Error('Unexpected XML');
    return new DOMParser().parseFromString(raw, 'application/xml');
  }
  type Parent = Document | Element;
  const all = (node: Parent, tag: string) => Array.from(node.getElementsByTagNameNS('*', tag));
  const text = (node: Parent) =>
    all(node, 't')
      .map((x) => x.textContent ?? '')
      .join('')
      .trim();
  const root = slides ? 'ppt' : 'xl';
  const book = slides ? 'presentation.xml' : 'workbook.xml';
  const meta = await xml(root + '/' + book);
  const rel = await xml(root + '/_rels/' + book + '.rels');
  const links = new Map(
    all(rel, 'Relationship')
      .filter((x) => x.getAttribute('TargetMode') !== 'External')
      .map((x) => [x.getAttribute('Id'), x.getAttribute('Target')]),
  );
  const strings =
    !slides && zip.file('xl/sharedStrings.xml')
      ? all(await xml('xl/sharedStrings.xml'), 'si').map(text)
      : [];
  const chunks: string[] = [];
  for (const item of all(meta, slides ? 'sldId' : 'sheet')) {
    if (['hidden', 'veryHidden'].includes(item.getAttribute('state') ?? '')) continue;
    const target = links.get(item.getAttribute('r:id'));
    if (!target) continue;
    const path = posix.resolve('/', root, target).slice(1);
    if (!path.startsWith(slides ? 'ppt/slides/' : 'xl/worksheets/')) continue;
    const doc = await xml(path);
    if (slides) {
      if (doc.documentElement.getAttribute('show') === '0') continue;
      const lines = all(doc, 'p').map(text).filter(Boolean);
      if (lines.length) chunks.push(lines.join('\n'));
    } else {
      const rows = all(doc, 'row')
        .filter((r) => r.getAttribute('hidden') !== '1')
        .map((row) =>
          all(row, 'c')
            .map((c) => {
              const v = all(c, 'v')[0]?.textContent ?? '';
              const kind = c.getAttribute('t');
              const value =
                kind === 's' && v ? strings[Number(v)] : kind === 'inlineStr' ? text(c) : v;
              return value ? (c.getAttribute('r') ?? '').replace(/\d/g, '') + ' ' + value : '';
            })
            .filter(Boolean)
            .join(' | '),
        )
        .filter(Boolean);
      if (rows.length) {
        const sheet = item.getAttribute('name') || basename(path);
        if (rows.length === 1) chunks.push(sheet + '\n' + rows[0]);
        else
          for (const row of rows.slice(1))
            chunks.push(
              sheet +
                ' · ' +
                row.split(' | ')[0]?.replace(/^[A-Z]+ /, '') +
                '\n' +
                row.replace(/(^| \| )[A-Z]+ /g, '$1') +
                '\n' +
                rows[0],
            );
      }
    }
  }
  return chunks.join('\n\n');
}
