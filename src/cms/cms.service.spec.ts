// CMS service rules against an in-memory fake of the two CMS tables (no database, no generated Prisma client).
// The fake enforces what the real migration enforces: one PUBLISHED and one DRAFT revision per page, unique
// (page, version), and a transaction that rolls everything back when it throws.
const mockAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../common/utils/audit.util', () => ({ recordAudit: (...a: any[]) => mockAudit(...a) }));

import { CmsService } from './cms.service';
import { CMS_PAGES } from './cms-registry';

function fake() {
  const st: { pages: any[]; revs: any[]; n: number } = { pages: [], revs: [], n: 0 };
  const id = () => `id${++st.n}`;
  const dupe = () => Object.assign(new Error('unique'), { code: 'P2002' });
  const match = (row: any, where: any) => Object.entries(where || {}).every(([k, v]: any) =>
    v && typeof v === 'object' && 'not' in v ? row[k] !== v.not : v && typeof v === 'object' && 'in' in v ? v.in.includes(row[k]) : row[k] === v);
  const checkRev = (r: any, others: any[]) => {
    if (others.some(o => o.id !== r.id && o.pageId === r.pageId && o.version === r.version)) throw dupe();
    for (const s of ['PUBLISHED', 'DRAFT']) if (r.status === s && others.some(o => o.id !== r.id && o.pageId === r.pageId && o.status === s)) throw dupe();
  };
  const api: any = {
    cmsPage: {
      findUnique: async ({ where, select }: any) => {
        const p = st.pages.find(x => match(x, where)); if (!p) return null;
        const out: any = { ...p };
        out.publishedRevision = st.revs.find(r => r.id === p.publishedRevisionId) ?? null;
        out.draftRevision = st.revs.find(r => r.id === p.draftRevisionId) ?? null;
        return select ? Object.fromEntries(Object.keys(select).map(k => [k, out[k]])) : p;
      },
      findMany: async ({ where }: any) => st.pages.filter(p => match(p, where)).map(p => ({
        ...p, publishedRevision: st.revs.find(r => r.id === p.publishedRevisionId) ?? null, draftRevision: st.revs.find(r => r.id === p.draftRevisionId) ?? null,
      })),
      create: async ({ data }: any) => { if (st.pages.some(p => p.key === data.key)) throw dupe(); const p = { id: id(), draftRevisionId: null, publishedRevisionId: null, ...data }; st.pages.push(p); return p; },
      update: async ({ where, data }: any) => Object.assign(st.pages.find(p => p.id === where.id), data),
    },
    cmsRevision: {
      findUnique: async ({ where }: any) => st.revs.find(r => r.id === where.id) ?? null,
      findFirst: async ({ where }: any) => st.revs.filter(r => match(r, where)).sort((a, b) => b.version - a.version)[0] ?? null,
      findMany: async ({ where, take }: any) => st.revs.filter(r => match(r, where)).sort((a, b) => b.version - a.version).slice(0, take ?? 1000),
      create: async ({ data }: any) => { const r = { id: id(), createdAt: new Date(), publishedAt: null, publishedById: null, restoredFromId: null, ...data }; checkRev(r, st.revs); st.revs.push(r); return r; },
      updateMany: async ({ where, data }: any) => { const rows = st.revs.filter(r => match(r, where)); rows.forEach(r => { const next = { ...r, ...data }; checkRev(next, st.revs); Object.assign(r, data); }); return { count: rows.length }; },
    },
    user: { findMany: async ({ where }: any) => where.id.in.map((i: string) => ({ id: i, profile: { fullName: `Admin ${i}` } })) },
    $transaction: async (fn: any) => {
      const snap = JSON.stringify(st);
      try { return await fn(api); } catch (e) { const s = JSON.parse(snap); st.pages = s.pages; st.revs = s.revs; st.n = s.n; throw e; }
    },
  };
  return { prisma: api, st };
}

const H = (v: string) => ({ 'hero.title': v });
let ctx: ReturnType<typeof fake>; let svc: CmsService;
beforeEach(() => { mockAudit.mockClear(); ctx = fake(); svc = new CmsService(ctx.prisma); });
const save = (content: any, baseVersion: number, user = 'a1', key = 'home', note?: string) => svc.saveDraft(key, user, { content, baseVersion, note });

describe('public API: published content only', () => {
  it('serves nothing before anything is published, even when drafts exist', async () => {
    await save(H('SECRET DRAFT'), 0);
    expect(await svc.publishedBundle()).toEqual({ pages: {} });
    expect(await svc.publishedPage('home')).toEqual({ key: 'home', content: {} });
  });
  it('a draft saved on top of a published page never reaches visitors; only publishing does', async () => {
    const d1 = await save(H('Live headline'), 0);
    await svc.publish('home', 'a1', { revisionId: d1.revisionId, confirm: true });
    await save(H('Unpublished next headline'), 1);
    const bundle = await svc.publishedBundle();
    expect(bundle.pages.home).toEqual(H('Live headline'));
    expect(JSON.stringify(bundle)).not.toContain('Unpublished');
    expect((await svc.publishedPage('home')).content).toEqual(H('Live headline'));
  });
  it('exposes only content: no ids, notes, authors or versions', async () => {
    const d = await save(H('Hi'), 0, 'admin-secret-id', 'home', 'internal note');
    await svc.publish('home', 'admin-secret-id', { revisionId: d.revisionId, confirm: true });
    const out = JSON.stringify([await svc.publishedBundle(), await svc.publishedPage('home')]);
    for (const leak of ['admin-secret-id', 'internal note', d.revisionId, 'version', 'createdBy', 'note']) expect(out).not.toContain(leak);
  });
  it('drops keys the registry no longer knows, and unknown pages are 404', async () => {
    const d = await save(H('Hi'), 0);
    await svc.publish('home', 'a1', { revisionId: d.revisionId, confirm: true });
    ctx.st.revs.find(r => r.status === 'PUBLISHED').content = { 'hero.title': 'Hi', 'removed.key': 'zzz', 'hero.eyebrow': 7 };
    expect((await svc.publishedBundle()).pages.home).toEqual(H('Hi'));
    await expect(svc.publishedPage('nope')).rejects.toThrow(/not found/i);
    await expect(svc.publishedPage('__proto__')).rejects.toThrow(/not found/i);
  });
  it('a valid page with nothing published returns empty content (the website keeps its built-in text)', async () => {
    expect(await svc.publishedPage('footer')).toEqual({ key: 'footer', content: {} });
  });
});

describe('saving drafts', () => {
  it('creates the page and revision 1; every change is a new revision', async () => {
    const a = await save(H('One'), 0);
    const b = await save(H('Two'), 1);
    expect([a.version, b.version]).toEqual([1, 2]);
    expect(ctx.st.revs.map(r => r.status)).toEqual(['SUPERSEDED', 'DRAFT']);
    expect(ctx.st.revs[0].content).toEqual(H('One')); // history untouched
  });
  it('saving the same content again adds nothing to the history', async () => {
    await save(H('One'), 0);
    const again = await save(H('One'), 1);
    expect(again.unchanged).toBe(true);
    expect(ctx.st.revs).toHaveLength(1);
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });
  it('refuses a stale save instead of overwriting someone else', async () => {
    await save(H('Mine'), 0, 'admin-1');
    await expect(save(H('Theirs'), 0, 'admin-2')).rejects.toThrow(/changed by someone else/);
    expect(ctx.st.revs).toHaveLength(1);
  });
  it('rejects HTML, unknown keys and over-long text with the reasons, and saves nothing', async () => {
    await expect(save({ 'hero.title': '<script>x</script>' }, 0)).rejects.toThrow(/HTML is not allowed/);
    await expect(save({ 'not.a.key': 'x' }, 0)).rejects.toThrow(/not an editable field/);
    await expect(save({ 'hero.eyebrow': 'x'.repeat(500) }, 0)).rejects.toThrow(/limit is 120/);
    await expect(svc.saveDraft('nope', 'a1', { content: {}, baseVersion: 0 })).rejects.toThrow(/not found/i);
    expect(ctx.st.revs).toHaveLength(0);
    expect(ctx.st.pages).toHaveLength(0);
  });
  it('audits the save with the page key, revision and changed keys, never the text', async () => {
    const d = await save({ 'hero.title': 'New headline', 'hero.eyebrow': 'New eyebrow' }, 0);
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'a1', 'CMS_DRAFT_SAVED', 'cms_page', 'home',
      expect.objectContaining({ pageKey: 'home', revisionId: d.revisionId, version: 1, changedKeys: ['hero.eyebrow', 'hero.title'] }));
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain('New headline');
  });
});

describe('publishing', () => {
  it('needs explicit confirmation', async () => {
    const d = await save(H('X'), 0);
    await expect(svc.publish('home', 'a1', { revisionId: d.revisionId, confirm: false })).rejects.toThrow(/Confirm/);
    await expect(svc.publish('home', 'a1', {} as any)).rejects.toThrow(/Confirm/);
    expect((await svc.publishedBundle()).pages).toEqual({});
  });
  it('publishes the previewed draft, supersedes the old live version and records who and when', async () => {
    const a = await save(H('First'), 0); await svc.publish('home', 'admin-1', { revisionId: a.revisionId, confirm: true });
    const b = await save(H('Second'), 1); await svc.publish('home', 'admin-2', { revisionId: b.revisionId, confirm: true });
    expect(ctx.st.revs.map(r => r.status)).toEqual(['SUPERSEDED', 'PUBLISHED']);
    expect(ctx.st.revs[1]).toMatchObject({ publishedById: 'admin-2' });
    expect(ctx.st.revs[1].publishedAt).toBeInstanceOf(Date);
    expect(ctx.st.pages[0]).toMatchObject({ publishedRevisionId: b.revisionId, draftRevisionId: null });
    expect((await svc.publishedPage('home')).content).toEqual(H('Second'));
  });
  it('refuses to publish a draft that is not the one previewed (a newer draft exists)', async () => {
    const a = await save(H('Previewed'), 0);
    await save(H('Edited after preview'), 1);
    await expect(svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true })).rejects.toThrow(/Only the current draft/);
    expect((await svc.publishedBundle()).pages).toEqual({});
  });
  it('is not repeatable: a live version cannot be published again, and unknown revisions are 404', async () => {
    const a = await save(H('X'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    await expect(svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true })).rejects.toThrow(/already live/);
    await expect(svc.publish('home', 'a1', { revisionId: 'nope', confirm: true })).rejects.toThrow(/not found/i);
    const other = await save({ 'title': 'Help centre' }, 0, 'a1', 'help');
    await expect(svc.publish('home', 'a1', { revisionId: other.revisionId, confirm: true })).rejects.toThrow(/not found/i); // another page's revision
  });
  it('rolls back completely if the draft was taken between the check and the write', async () => {
    const a = await save(H('Live'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    const b = await save(H('Next'), 1);
    const realUpdateMany = ctx.prisma.cmsRevision.updateMany;
    ctx.prisma.cmsRevision.updateMany = async (args: any) => {
      if (args.where.status === 'DRAFT' && args.data.status === 'PUBLISHED') return { count: 0 }; // someone else got there first
      return realUpdateMany(args);
    };
    await expect(svc.publish('home', 'a1', { revisionId: b.revisionId, confirm: true })).rejects.toThrow(/just published or replaced/);
    expect(ctx.st.revs.find(r => r.id === a.revisionId).status).toBe('PUBLISHED'); // the live page was not knocked off
    expect((await svc.publishedPage('home')).content).toEqual(H('Live'));
  });
  it('audits CMS_PUBLISHED with what changed', async () => {
    const a = await save({ 'hero.title': 'A', 'hero.eyebrow': 'E' }, 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    mockAudit.mockClear();
    const b = await save({ 'hero.title': 'B', 'hero.eyebrow': 'E' }, 1); mockAudit.mockClear();
    await svc.publish('home', 'a9', { revisionId: b.revisionId, confirm: true });
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'a9', 'CMS_PUBLISHED', 'cms_page', 'home',
      expect.objectContaining({ pageKey: 'home', revisionId: b.revisionId, previousRevisionId: a.revisionId, changedKeys: ['hero.title'] }));
  });
});

describe('revision history and restore', () => {
  it('lists newest first with author names, and reads one revision with its content', async () => {
    const a = await save(H('One'), 0, 'u1'); await svc.publish('home', 'u2', { revisionId: a.revisionId, confirm: true });
    await save(H('Two'), 1, 'u1');
    const list = await svc.revisions('home');
    expect(list.map(r => [r.version, r.status])).toEqual([[2, 'DRAFT'], [1, 'PUBLISHED']]);
    expect(list[1]).toMatchObject({ createdBy: 'Admin u1', publishedBy: 'Admin u2' });
    expect((await svc.revision('home', a.revisionId)).content).toEqual(H('One'));
    await expect(svc.revision('home', 'nope')).rejects.toThrow(/not found/i);
    expect(await svc.revisions('terms')).toEqual([]);
  });
  it('restore copies an old version into a NEW draft; nothing is overwritten and nothing goes live', async () => {
    const a = await save(H('Original'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    const b = await save(H('Replacement'), 1); await svc.publish('home', 'a1', { revisionId: b.revisionId, confirm: true });
    const r = await svc.restore('home', 'a1', a.revisionId);
    expect(r).toMatchObject({ version: 3, restoredFromVersion: 1 });
    expect(ctx.st.revs.map(x => x.status)).toEqual(['SUPERSEDED', 'PUBLISHED', 'DRAFT']);
    expect(ctx.st.revs[0].content).toEqual(H('Original'));   // the old revision is untouched
    expect(ctx.st.revs[2]).toMatchObject({ restoredFromId: a.revisionId, note: 'Restored from version 1' });
    expect((await svc.publishedPage('home')).content).toEqual(H('Replacement')); // still the live one
    const p = await svc.publish('home', 'a1', { revisionId: r.revisionId, confirm: true });
    expect(p.published).toBe(true);
    expect((await svc.publishedPage('home')).content).toEqual(H('Original'));
  });
  it('restore refuses the current draft and revisions of other pages, and audits CMS_RESTORED', async () => {
    const a = await save(H('A'), 0);
    await expect(svc.restore('home', 'a1', a.revisionId)).rejects.toThrow(/already the current draft/);
    const h = await save({ 'title': 'Help' }, 0, 'a1', 'help');
    await expect(svc.restore('home', 'a1', h.revisionId)).rejects.toThrow(/not found/i);
    await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    const b = await save(H('B'), 1); await svc.publish('home', 'a1', { revisionId: b.revisionId, confirm: true }); mockAudit.mockClear();
    await svc.restore('home', 'a1', a.revisionId);
    expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'a1', 'CMS_RESTORED', 'cms_page', 'home', expect.objectContaining({ fromRevisionId: a.revisionId, fromVersion: 1 }));
  });
});

describe('admin views', () => {
  it('lists every registry page, with draft and published state', async () => {
    const a = await save(H('A'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true }); await save(H('B'), 1);
    const list = await svc.listPages();
    expect(list.map(p => p.key)).toEqual(Object.keys(CMS_PAGES));
    expect(list.find(p => p.key === 'home')).toMatchObject({ publishedVersion: 1, hasDraft: true, draftVersion: 2 });
    expect(list.find(p => p.key === 'terms')).toMatchObject({ publishedVersion: null, hasDraft: false });
  });
  it('page detail carries the field definitions with defaults, plus published and draft content', async () => {
    const a = await save(H('A'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true }); await save(H('B'), 1);
    const p = await svc.getPage('home');
    expect(p.latestVersion).toBe(2);
    expect(p.fields.find(f => f.key === 'hero.title')).toMatchObject({ default: CMS_PAGES.home.fields['hero.title'].default, max: 300 });
    expect(p.published!.content).toEqual(H('A'));
    expect(p.draft!.content).toEqual(H('B'));
    expect(await svc.getPage('terms')).toMatchObject({ latestVersion: 0, published: null, draft: null });
  });
  it('preview shows built-in text under the draft, falling back to published, then built-in', async () => {
    expect((await svc.preview('home')).source).toBe('builtin');
    const a = await save(H('Live'), 0); await svc.publish('home', 'a1', { revisionId: a.revisionId, confirm: true });
    expect(await svc.preview('home')).toMatchObject({ source: 'published' });
    await save({ 'hero.eyebrow': 'Draft eyebrow' }, 1);
    const pv = await svc.preview('home');
    expect(pv.source).toBe('draft');
    expect(pv.content['hero.eyebrow']).toBe('Draft eyebrow');
    expect(pv.content['hero.title']).toBe(CMS_PAGES.home.fields['hero.title'].default); // a draft replaces the published set as a whole
  });
});
