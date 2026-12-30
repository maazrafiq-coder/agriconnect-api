import { validateContent, cleanNote, changedKeys, publicContent, effectiveContent, MAX_NOTE_CHARS } from './cms-content.util';
import { CMS_PAGES, CMS_PAGE_KEYS, isCmsPage } from './cms-registry';

describe('CMS registry', () => {
  it('defines the pages the brief lists, each with editable keys and defaults inside their own limits', () => {
    expect(CMS_PAGE_KEYS).toEqual(['home', 'nav', 'footer', 'help', 'disputes', 'contact', 'terms']);
    for (const [pk, page] of Object.entries(CMS_PAGES)) {
      expect(Object.keys(page.fields).length).toBeGreaterThan(0);
      for (const [k, f] of Object.entries(page.fields)) {
        expect(f.default.length).toBeGreaterThan(0);
        expect(f.default.length).toBeLessThanOrEqual(f.max);
        expect(f.default).not.toMatch(/[<>]/);                 // defaults obey the same rules as edits
        expect(`${pk}.${k}`).toMatch(/^[a-z]+\.[A-Za-z0-9.]+$/);
      }
    }
  });
  it('recognises only its own pages (no prototype keys)', () => {
    expect(isCmsPage('home')).toBe(true);
    expect(isCmsPage('toString')).toBe(false);
    expect(isCmsPage('__proto__')).toBe(false);
    expect(isCmsPage('admin')).toBe(false);
  });
});

describe('validateContent', () => {
  it('accepts known keys and trims', () => {
    const r = validateContent('home', { 'hero.title': '  A new headline  ' });
    expect(r.errors).toEqual([]);
    expect(r.clean).toEqual({ 'hero.title': 'A new headline' });
  });
  it('rejects unknown pages, unknown keys and non-text values', () => {
    expect(validateContent('nope', {}).errors[0]).toMatch(/Unknown page/);
    expect(validateContent('home', { 'evil.key': 'x' }).errors[0]).toMatch(/not an editable field/);
    expect(validateContent('home', JSON.parse('{"__proto__":"x"}')).errors[0]).toMatch(/not an editable field/);
    expect(validateContent('home', { 'hero.title': 5 as any }).errors[0]).toMatch(/must be text/);
    expect(validateContent('home', [] as any).errors[0]).toMatch(/object/);
    expect(validateContent('home', null as any).errors[0]).toMatch(/object/);
  });
  it('rejects HTML, script and data links, hidden characters', () => {
    for (const bad of ['<b>hi</b>', 'a < b', 'x > y', '<script>alert(1)</script>', '<img src=x onerror=alert(1)>']) {
      expect(validateContent('home', { 'hero.title': bad }).errors[0]).toMatch(/HTML is not allowed/);
    }
    expect(validateContent('home', { 'hero.title': 'click javascript:alert(1)' }).errors[0]).toMatch(/scripts/);
    expect(validateContent('home', { 'hero.title': 'a\u202Eb' }).errors[0]).toMatch(/not allowed/);
    expect(validateContent('home', { 'hero.title': 'a\u0000b' }).errors[0]).toMatch(/not allowed/);
  });
  it('enforces each field\'s length limit', () => {
    expect(validateContent('home', { 'hero.eyebrow': 'x'.repeat(121) }).errors[0]).toMatch(/limit is 120/);
    expect(validateContent('home', { 'hero.eyebrow': 'x'.repeat(120) }).errors).toEqual([]);
    expect(validateContent('terms', { 'who.text': 'x'.repeat(1201) }).errors[0]).toMatch(/limit is 1200/);
  });
  it('keeps line breaks only in paragraph fields', () => {
    expect(validateContent('terms', { 'who.text': 'one\r\ntwo' }).clean['who.text']).toBe('one\ntwo');
    expect(validateContent('home', { 'hero.title': 'one\ntwo' }).clean['hero.title']).toBe('one two');
  });
  it('a blank value means "use the built-in text" and is dropped', () => {
    expect(validateContent('home', { 'hero.title': '   ' })).toEqual({ clean: {}, errors: [] });
  });
  it('reports every problem at once', () => {
    const r = validateContent('home', { 'hero.title': '<b>', 'nope': 'x', 'hero.eyebrow': 'ok' });
    expect(r.errors).toHaveLength(2);
    expect(r.clean).toEqual({ 'hero.eyebrow': 'ok' });
  });
});

describe('helpers', () => {
  it('cleans notes', () => {
    expect(cleanNote('  fixed typo\n ')).toBe('fixed typo');
    expect(cleanNote('fixed\u0000typo\u007f')).toBe('fixed typo');
    expect(cleanNote('x'.repeat(500))!.length).toBe(MAX_NOTE_CHARS);
    expect(cleanNote('')).toBeNull();
    expect(cleanNote(5)).toBeNull();
  });
  it('lists changed keys, sorted', () => {
    expect(changedKeys({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' })).toEqual(['b', 'c']);
    expect(changedKeys({ a: '1' }, {})).toEqual(['a']);
    expect(changedKeys(null, undefined)).toEqual([]);
  });
  it('publicContent drops keys the registry no longer has and non-text values', () => {
    expect(publicContent('home', { 'hero.title': 'ok', 'old.removed': 'x', 'hero.eyebrow': 5 })).toEqual({ 'hero.title': 'ok' });
    expect(publicContent('nope', { a: 'b' })).toEqual({});
    expect(publicContent('home', null)).toEqual({});
  });
  it('effectiveContent layers published over the built-in text key by key', () => {
    const e = effectiveContent('home', { 'hero.title': 'New' });
    expect(e['hero.title']).toBe('New');
    expect(e['hero.eyebrow']).toBe(CMS_PAGES.home.fields['hero.eyebrow'].default);
  });
});
