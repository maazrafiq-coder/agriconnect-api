import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { IsObject, IsOptional, IsInt, Min, IsString, IsBoolean, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { recordAudit } from '../common/utils/audit.util';
import { CMS_PAGES, CMS_PAGE_KEYS, isCmsPage } from './cms-registry';
import { validateContent, cleanNote, changedKeys, publicContent, effectiveContent } from './cms-content.util';

export class SaveDraftDto {
  @IsObject() content!: Record<string, string>;
  // The version number of the newest revision the editor was looking at (0 for a page with none yet).
  // If someone else has saved or published since, the save is refused instead of silently overwriting them.
  @IsInt() @Min(0) baseVersion!: number;
  @IsOptional() @IsString() @MaxLength(400) note?: string;
}

export class PublishDto {
  // The exact draft the admin previewed: publishing a different (newer) draft is refused.
  @IsString() revisionId!: string;
  @IsBoolean() confirm!: boolean;
}

const same = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a).sort(); const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
};

@Injectable()
export class CmsService {
  constructor(private prisma: PrismaService) {}

  private def(key: string) {
    if (!isCmsPage(key)) throw new NotFoundException('Page not found');
    return CMS_PAGES[key];
  }

  private async pageRow(key: string) {
    return this.prisma.cmsPage.findUnique({ where: { key } });
  }

  private async names(ids: Array<string | null | undefined>): Promise<Record<string, string>> {
    const list = [...new Set(ids.filter(Boolean) as string[])];
    if (!list.length) return {};
    try {
      const users = await this.prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, profile: { select: { fullName: true } } } });
      return Object.fromEntries(users.map((u: any) => [u.id, u.profile?.fullName || 'Administrator']));
    } catch { return {}; }
  }

  // ───────────────────────────── PUBLIC (no login): published content only ─────────────────────────────
  // These two methods are the only way content leaves the CMS for visitors. They read each page's
  // publishedRevision and nothing else - no draft, note, author or revision id is ever selected.
  async publishedBundle() {
    const rows: any[] = await this.prisma.cmsPage.findMany({
      where: { publishedRevisionId: { not: null } },
      select: { key: true, publishedRevision: { select: { content: true, status: true } } },
    });
    const pages: Record<string, Record<string, string>> = {};
    for (const r of rows) {
      if (!isCmsPage(r.key) || r.publishedRevision?.status !== 'PUBLISHED') continue;
      pages[r.key] = publicContent(r.key, r.publishedRevision.content);
    }
    return { pages };
  }

  async publishedPage(key: string) {
    this.def(key);
    const row: any = await this.prisma.cmsPage.findUnique({
      where: { key }, select: { key: true, publishedRevision: { select: { content: true, status: true } } },
    });
    const live = row?.publishedRevision?.status === 'PUBLISHED' ? row.publishedRevision.content : null;
    return { key, content: publicContent(key, live) };
  }

  // ───────────────────────────── ADMIN ─────────────────────────────
  async listPages() {
    const rows: any[] = await this.prisma.cmsPage.findMany({
      select: { key: true, publishedRevision: { select: { version: true, publishedAt: true } }, draftRevision: { select: { version: true, createdAt: true } } },
    });
    const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
    return CMS_PAGE_KEYS.map(key => {
      const p = CMS_PAGES[key]; const r = byKey[key];
      return {
        key, title: p.title, route: p.route, fieldCount: Object.keys(p.fields).length,
        publishedVersion: r?.publishedRevision?.version ?? null, publishedAt: r?.publishedRevision?.publishedAt ?? null,
        hasDraft: !!r?.draftRevision, draftVersion: r?.draftRevision?.version ?? null, draftSavedAt: r?.draftRevision?.createdAt ?? null,
      };
    });
  }

  async getPage(key: string) {
    const d = this.def(key);
    const page: any = await this.pageRow(key);
    const [pub, draft, latest]: any[] = page
      ? await Promise.all([
          page.publishedRevisionId ? this.prisma.cmsRevision.findUnique({ where: { id: page.publishedRevisionId } }) : null,
          page.draftRevisionId ? this.prisma.cmsRevision.findUnique({ where: { id: page.draftRevisionId } }) : null,
          this.prisma.cmsRevision.findFirst({ where: { pageId: page.id }, orderBy: { version: 'desc' }, select: { version: true } }),
        ])
      : [null, null, null];
    const who = await this.names([pub?.publishedById, draft?.createdById]);
    const shape = (r: any) => r && ({
      id: r.id, version: r.version, status: r.status, note: r.note, content: publicContent(key, r.content),
      createdAt: r.createdAt, createdBy: who[r.createdById] ?? null, publishedAt: r.publishedAt, publishedBy: who[r.publishedById] ?? null, restoredFromId: r.restoredFromId,
    });
    return {
      key, title: d.title, route: d.route, latestVersion: latest?.version ?? 0,
      fields: Object.entries(d.fields).map(([k, f]) => ({ key: k, label: f.label, group: f.group, max: f.max, multiline: !!f.multiline, default: f.default })),
      published: shape(pub), draft: shape(draft),
    };
  }

  // What the page would show if the current draft were published (draft replaces published as a whole).
  async preview(key: string) {
    this.def(key);
    const page: any = await this.pageRow(key);
    const draft: any = page?.draftRevisionId ? await this.prisma.cmsRevision.findUnique({ where: { id: page.draftRevisionId } }) : null;
    const pub: any = page?.publishedRevisionId ? await this.prisma.cmsRevision.findUnique({ where: { id: page.publishedRevisionId } }) : null;
    const source = draft ? 'draft' : pub ? 'published' : 'builtin';
    return { key, source, revisionId: draft?.id ?? pub?.id ?? null, content: effectiveContent(key, publicContent(key, (draft ?? pub)?.content)) };
  }

  async saveDraft(key: string, userId: string, dto: SaveDraftDto) {
    const d = this.def(key);
    const { clean, errors } = validateContent(key, dto.content);
    if (errors.length) throw new BadRequestException(errors.join(' · '));
    const note = cleanNote(dto.note);

    let result: { revision: any; unchanged: boolean; before: Record<string, string> };
    try {
      result = await this.prisma.$transaction(async (tx: any) => {
        let page = await tx.cmsPage.findUnique({ where: { key } });
        if (!page) page = await tx.cmsPage.create({ data: { key, title: d.title, route: d.route } });
        const latest = await tx.cmsRevision.findFirst({ where: { pageId: page.id }, orderBy: { version: 'desc' }, select: { version: true } });
        const latestVersion = latest?.version ?? 0;
        if (dto.baseVersion !== latestVersion) {
          throw new ConflictException(`This page was changed by someone else (now at version ${latestVersion}, you were editing version ${dto.baseVersion}). Reload it and re-apply your edits.`);
        }
        const [curDraft, curPub] = await Promise.all([
          page.draftRevisionId ? tx.cmsRevision.findUnique({ where: { id: page.draftRevisionId } }) : null,
          page.publishedRevisionId ? tx.cmsRevision.findUnique({ where: { id: page.publishedRevisionId } }) : null,
        ]);
        const before = publicContent(key, (curDraft ?? curPub)?.content);
        // a second click on Save with nothing changed must not add an empty entry to the history
        if (curDraft && same(publicContent(key, curDraft.content), clean) && (curDraft.note ?? null) === note) {
          return { revision: curDraft, unchanged: true, before };
        }
        if (curDraft) await tx.cmsRevision.updateMany({ where: { pageId: page.id, status: 'DRAFT' }, data: { status: 'SUPERSEDED' } });
        const revision = await tx.cmsRevision.create({
          data: { pageId: page.id, version: latestVersion + 1, content: clean, status: 'DRAFT', note, createdById: userId },
        });
        await tx.cmsPage.update({ where: { id: page.id }, data: { draftRevisionId: revision.id } });
        return { revision, unchanged: false, before };
      });
    } catch (e: any) {
      // two admins saving at the same moment: the unique (page, version) / one-draft indexes let one through
      if (e?.code === 'P2002') throw new ConflictException('Someone else saved this page at the same moment. Reload it and try again.');
      throw e;
    }
    if (!result.unchanged) {
      await recordAudit(this.prisma, userId, 'CMS_DRAFT_SAVED', 'cms_page', key, {
        pageKey: key, revisionId: result.revision.id, version: result.revision.version, changedKeys: changedKeys(result.before, clean),
      });
    }
    return { key, revisionId: result.revision.id, version: result.revision.version, unchanged: result.unchanged };
  }

  async revisions(key: string) {
    this.def(key);
    const page: any = await this.pageRow(key);
    if (!page) return [];
    const rows: any[] = await this.prisma.cmsRevision.findMany({ where: { pageId: page.id }, orderBy: { version: 'desc' }, take: 100 });
    const who = await this.names(rows.flatMap(r => [r.createdById, r.publishedById]));
    return rows.map(r => ({
      id: r.id, version: r.version, status: r.status, note: r.note, createdAt: r.createdAt, createdBy: who[r.createdById] ?? null,
      publishedAt: r.publishedAt, publishedBy: who[r.publishedById] ?? null, restoredFromId: r.restoredFromId,
      fieldCount: Object.keys(publicContent(key, r.content)).length,
    }));
  }

  async revision(key: string, revisionId: string) {
    this.def(key);
    const page: any = await this.pageRow(key);
    const rev: any = page ? await this.prisma.cmsRevision.findUnique({ where: { id: revisionId } }) : null;
    if (!page || !rev || rev.pageId !== page.id) throw new NotFoundException('Revision not found');
    const who = await this.names([rev.createdById, rev.publishedById]);
    return {
      id: rev.id, version: rev.version, status: rev.status, note: rev.note, content: publicContent(key, rev.content), createdAt: rev.createdAt,
      createdBy: who[rev.createdById] ?? null, publishedAt: rev.publishedAt, publishedBy: who[rev.publishedById] ?? null, restoredFromId: rev.restoredFromId,
    };
  }

  async publish(key: string, userId: string, dto: PublishDto) {
    this.def(key);
    if (dto.confirm !== true) throw new BadRequestException('Publishing changes the live website. Confirm to continue.');
    const page: any = await this.pageRow(key);
    const rev: any = page ? await this.prisma.cmsRevision.findUnique({ where: { id: dto.revisionId } }) : null;
    if (!page || !rev || rev.pageId !== page.id) throw new NotFoundException('Revision not found');
    if (rev.status === 'PUBLISHED') throw new BadRequestException('This version is already live.');
    if (rev.status !== 'DRAFT') throw new BadRequestException('Only the current draft can be published. Restore an older version first if you want it back.');
    if (page.draftRevisionId !== rev.id) {
      throw new ConflictException('The draft changed after you previewed it. Reload and review the latest draft before publishing.');
    }
    const prev: any = page.publishedRevisionId ? await this.prisma.cmsRevision.findUnique({ where: { id: page.publishedRevisionId } }) : null;

    try {
      await this.prisma.$transaction(async (tx: any) => {
        if (prev) await tx.cmsRevision.updateMany({ where: { id: prev.id, status: 'PUBLISHED' }, data: { status: 'SUPERSEDED' } });
        const done = await tx.cmsRevision.updateMany({
          where: { id: rev.id, status: 'DRAFT' }, data: { status: 'PUBLISHED', publishedById: userId, publishedAt: new Date() },
        });
        // the draft was published or replaced by someone else between our check and now: undo everything
        if (done.count !== 1) throw new ConflictException('This draft was just published or replaced. Reload and review it again.');
        await tx.cmsPage.update({ where: { id: page.id }, data: { publishedRevisionId: rev.id, draftRevisionId: null } });
      });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('Someone else published this page at the same moment. Reload it and review again.');
      throw e;
    }
    await recordAudit(this.prisma, userId, 'CMS_PUBLISHED', 'cms_page', key, {
      pageKey: key, revisionId: rev.id, version: rev.version, previousRevisionId: prev?.id ?? null,
      changedKeys: changedKeys(publicContent(key, prev?.content), publicContent(key, rev.content)),
    });
    return { key, revisionId: rev.id, version: rev.version, published: true };
  }

  // Restoring never overwrites anything: it copies an old revision into a NEW draft, which still has to be
  // previewed and published like any other edit.
  async restore(key: string, userId: string, revisionId: string) {
    const d = this.def(key);
    const page: any = await this.pageRow(key);
    const old: any = page ? await this.prisma.cmsRevision.findUnique({ where: { id: revisionId } }) : null;
    if (!page || !old || old.pageId !== page.id) throw new NotFoundException('Revision not found');
    if (page.draftRevisionId === old.id) throw new BadRequestException('This version is already the current draft.');
    const content = publicContent(key, old.content);

    let revision: any; let before: Record<string, string>;
    try {
      ({ revision, before } = await this.prisma.$transaction(async (tx: any) => {
        const latest = await tx.cmsRevision.findFirst({ where: { pageId: page.id }, orderBy: { version: 'desc' }, select: { version: true } });
        const [curDraft, curPub] = await Promise.all([
          page.draftRevisionId ? tx.cmsRevision.findUnique({ where: { id: page.draftRevisionId } }) : null,
          page.publishedRevisionId ? tx.cmsRevision.findUnique({ where: { id: page.publishedRevisionId } }) : null,
        ]);
        if (curDraft) await tx.cmsRevision.updateMany({ where: { pageId: page.id, status: 'DRAFT' }, data: { status: 'SUPERSEDED' } });
        const created = await tx.cmsRevision.create({
          data: { pageId: page.id, version: (latest?.version ?? 0) + 1, content, status: 'DRAFT', note: `Restored from version ${old.version}`, createdById: userId, restoredFromId: old.id },
        });
        await tx.cmsPage.update({ where: { id: page.id }, data: { draftRevisionId: created.id } });
        return { revision: created, before: publicContent(key, curPub?.content) };
      }));
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('Someone else saved this page at the same moment. Reload it and try again.');
      throw e;
    }
    await recordAudit(this.prisma, userId, 'CMS_RESTORED', 'cms_page', key, {
      pageKey: key, fromRevisionId: old.id, fromVersion: old.version, newRevisionId: revision.id, newVersion: revision.version, changedKeys: changedKeys(before, content),
    });
    return { key, revisionId: revision.id, version: revision.version, restoredFromVersion: old.version, title: d.title };
  }
}
