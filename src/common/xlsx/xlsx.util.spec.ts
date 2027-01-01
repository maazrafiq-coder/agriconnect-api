import { unzip } from '../../../test/helpers/unzip';
import { renderXlsx } from './xlsx.util';

it('writes text and numbers, and never a formula', () => {
  const files = unzip(renderXlsx([{ name: 'One/two', widths: [10, 20], headings: [0], rows: [['Name', 'Value'], ['=HYPERLINK("x")', 7.25], ['<b>&\u0001', null]] }, { name: 'Second', widths: [5], rows: [['چاول']] }]));
  const one = files['xl/worksheets/sheet1.xml'];
  expect(one).toContain('<c r="B2" s="2"><v>7.25</v></c>');
  expect(one).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t>');
  expect(one).not.toContain('<f>');
  expect(one).toContain('&lt;b&gt;&amp;</t>');
  expect(files['xl/worksheets/sheet2.xml']).toContain('چاول');
  expect(files['xl/workbook.xml']).toContain('name="One two"');
});
