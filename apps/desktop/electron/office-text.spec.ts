import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { officeText } from './office-text';

it('reads slide order from relationships, skipping hidden slides', async () => {
  const zip = new JSZip();
  zip.file(
    'ppt/presentation.xml',
    '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldId r:id="b"/><p:sldId r:id="a"/><p:sldId r:id="c"/></p:presentation>',
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    '<Relationships>' +
      ['a', 'b', 'c']
        .map((k) => '<Relationship Id="' + k + '" Target="slides/' + k + '.xml"/>')
        .join('') +
      '</Relationships>',
  );
  for (const k of ['a', 'b', 'c'])
    zip.file(
      'ppt/slides/' + k + '.xml',
      '<sld xmlns:a="a" show="' +
        (k === 'c' ? '0' : '1') +
        '"><a:p><a:t>' +
        k +
        '</a:t></a:p></sld>',
    );
  expect(await officeText(await zip.generateAsync({ type: 'nodebuffer' }), 'pptx')).toBe('b\n\na');
});
it('keeps visible spreadsheet text and cached values without evaluating formulas', async () => {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheet name="Plan" r:id="a"/></workbook>');
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Id="a" Target="/xl/worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Lesson</t></si></sst>');
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><row><c r="A1" t="s"><v>0</v></c></row><row><c r="A2" t="inlineStr"><is><t>Math</t></is></c><c r="B2"><f>1+1</f><v>2</v></c></row><row hidden="1"><c r="A3"><v>secret</v></c></row></worksheet>',
  );
  const value = await officeText(await zip.generateAsync({ type: 'nodebuffer' }), 'xlsx');
  expect(value).toContain('Lesson');
  expect(value).toContain('Math | 2');
  expect(value).not.toMatch(/secret|1\+1/);
});
