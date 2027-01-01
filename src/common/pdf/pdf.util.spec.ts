import { GPS_OR_EMPTY } from '../utils/gps.util';
import { pdfText, renderPdfDocument } from './pdf.util';

const spec: any = { documentTitle: 'INVOICE', documentNumber: 'X-1', issuedAt: new Date(), fromLines: ['A'], toLines: ['B'], lineItems: [{ label: 'Item', amount: 1 }], totalAmount: 1 };
const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

it('symbols the PDF fonts cannot draw are written out', () => {
  expect(pdfText('Lahore → Multan')).toBe('Lahore to Multan');
  expect(pdfText('₨ 1,500 × 2')).toBe('PKR 1,500 x 2');
  expect(pdfText('Café – “ok”')).toBe('Café – “ok”');
});
it('a short invoice is one page; a long one continues on further pages', async () => {
  expect(pages(await renderPdfDocument(spec))).toBe(1);
  expect(pages(await renderPdfDocument({ ...spec, lineItems: Array.from({ length: 60 }, (_, i) => ({ label: `Item ${i}`, amount: 1 })) }))).toBeGreaterThan(1);
});
it('documents without amounts still render', async () => {
  expect(pages(await renderPdfDocument({ ...spec, totalAmount: undefined, lineItems: [{ label: 'Goods' }], meta: [['Notes', 'long '.repeat(200)]] }))).toBe(1);
});
it('map locations', () => {
  for (const ok of ['', '31.5204,74.3587', '31.5204, 74.3587', '-90,180']) expect(GPS_OR_EMPTY.test(ok)).toBe(true);
  for (const bad of ['Lahore', '91,10', '10,181', '31.5', 'https://x,1']) expect(GPS_OR_EMPTY.test(bad)).toBe(false);
});
