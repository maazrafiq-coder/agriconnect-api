import {
  Injectable, NotFoundException, ForbiddenException, BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { withResolvedMediaUrls } from '../common/storage/media-url.util';
import { CreateProductDto, UpdateProductDto, ProductQueryDto } from './dto/product.dto';
import { ProductStatus, OrderStatus, NotificationType, RiceStage } from '@prisma/client';
import { STAGE_LABELS, splitStageFilter, stageFromText, stagesMatchingSearch } from './stage.util';
import { recordAudit } from '../common/utils/audit.util';
import { NotificationsService } from '../notifications/notifications.service';
import { StockService } from '../stock/stock.service';

import { destination } from '../notifications/destinations';
import { normalizePaymentTerms } from '../offers/terms/payment-terms';
import { UnitIndex } from '../catalog/unit-index';
@Injectable()
export class ProductsService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private notifications: NotificationsService,
    private stock: StockService,
  ) {}

  // Round 2, Milestone 4 — every product query below includes `media`
  // (ProductMedia rows). This resolves each one's `url` to a fresh
  // presigned bucket URL (or leaves legacy rows untouched) — see
  // common/storage/media-url.util.ts for the full reasoning.
  private async resolveProductMedia<T extends { media: any[] }>(product: T): Promise<T> {
    return { ...product, media: await withResolvedMediaUrls(this.storage, product.media) };
  }

  private async resolveProductsMedia<T extends { media: any[] }>(products: T[]): Promise<T[]> {
    return Promise.all(products.map((p) => this.resolveProductMedia(p)));
  }

  // A non-rice crop's stage must be one of the catalogue stages for that category.
  // Returns the catalogue's own spelling, or null when no stage was given.
  private async resolveStageName(category: string, stageName?: string | null): Promise<string | null> {
    const wanted = stageName?.trim();
    if (!wanted) return null;
    const stages: any[] = await (this.prisma as any).cropStage.findMany({
      where: { isActive: true, crop: { isActive: true, categorySlug: category } },
    });
    const hit = stages.find((s) => s.name.toLowerCase() === wanted.toLowerCase());
    if (!hit) {
      throw new BadRequestException(stages.length
        ? `"${wanted}" is not a stage for this crop. Choose one of: ${stages.map((s) => s.name).join(', ')}`
        : 'No stages are set up for this category yet');
    }
    return hit.name;
  }

  // ─── CREATE ───────────────────────────────────────────────────────────────
  async create(sellerId: string, dto: CreateProductDto) {
    const { riceDetails, paymentTerms, stageName, ...productData } = dto;

    // Category is now admin-managed data, not a hardcoded enum — validate
    // the slug is real and active so listings can't reference a category
    // an admin removed or that never existed.
    const category = await this.prisma.category.findUnique({ where: { slug: productData.category } });
    if (!category || !category.isActive) {
      throw new BadRequestException(`"${productData.category}" is not a valid or active category`);
    }

    // Units are scoped per-category (e.g. "Bales" only valid for Cotton) or
    // global (e.g. "kg" valid everywhere). Confirm the chosen unit is
    // actually offered for this category before accepting the listing.
    const validUnit = await this.prisma.unit.findFirst({
      where: {
        name: productData.unit,
        isActive: true,
        OR: [{ categoryId: null }, { categoryId: category.id }],
      },
    });
    if (!validUnit) {
      throw new BadRequestException(`"${productData.unit}" is not a valid unit for the "${category.name}" category`);
    }

    const resolvedStage = riceDetails ? null : await this.resolveStageName(productData.category, stageName);
    const create = (db: any) => db.product.create({
      data: {
        ...productData,
        ...(resolvedStage && { stageName: resolvedStage }),
        ...(paymentTerms ? { paymentTerms: normalizePaymentTerms(paymentTerms) as any } : {}),
        askingPrice: productData.askingPrice,
        sellerId,
        harvestDate: productData.harvestDate ? new Date(productData.harvestDate) : null,
        // Listings go live only after admin review — see adminApprove()/
        // adminReject() below. Previously this was ACTIVE immediately,
        // meaning anything a seller submitted appeared on the public
        // marketplace instantly with no review at all.
        status: ProductStatus.PENDING_REVIEW,
        ...(riceDetails && {
          riceDetails: { create: riceDetails },
        }),
      },
      include: {
        riceDetails: true,
        seller: { select: { id: true, profile: { select: { fullName: true, city: true } }, kycStatus: true } },
      },
    });
    if (!productData.receiptId) return create(this.prisma);
    // Goods listed from a warehouse receipt must be the seller's, free, and not pledged to a bank.
    return this.prisma.$transaction(async (tx) => {
      await this.stock.assertListable(tx, { receiptId: productData.receiptId as string, sellerId, quantity: productData.quantity, unit: productData.unit, category: productData.category });
      return create(tx);
    });
  }

  // ─── FIND ALL (with search & filters) ─────────────────────────────────────
  async findAll(query: ProductQueryDto) {
    const { search, category, province, city, variety, stage, minPrice, maxPrice, displayUnit, minQty, verifiedOnly, maxMoisture, minGrainLength, maxBroken, sortBy, page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;

    const where: any = { status: ProductStatus.ACTIVE };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { locationCity: { contains: search, mode: 'insensitive' } },
        { locationProvince: { contains: search, mode: 'insensitive' } },
        { category: { contains: search, mode: 'insensitive' } },
        { riceDetails: { variety: { contains: search, mode: 'insensitive' } } },
        // Milestone 7: searching "paddy" or "milled white" also matches the product stage.
        { stageName: { contains: search, mode: 'insensitive' } },
        ...(stagesMatchingSearch(search).length ? [{ riceDetails: { stage: { in: stagesMatchingSearch(search) } } }] : []),
        { seller: { profile: { fullName: { contains: search, mode: 'insensitive' } } } },
        { seller: { profile: { businessName: { contains: search, mode: 'insensitive' } } } },
      ];
    }
    if (category) where.category = category;
    if (province) where.locationProvince = { contains: province, mode: 'insensitive' };
    if (city) where.locationCity = { contains: city, mode: 'insensitive' };
    // Milestone 2B: with a display unit, price/quantity filters mean "per that
    // unit" and are applied per listing unit; without one they are unchanged.
    let unitIndex: UnitIndex | null = null;
    let target: ReturnType<UnitIndex['displayTarget']> = null;
    if (displayUnit) {
      unitIndex = await UnitIndex.load(this.prisma);
      target = unitIndex.displayTarget(displayUnit);
      if (!target) throw new BadRequestException(`"${displayUnit}" is not available as a display unit`);
      const clauses = unitIndex.filterClauses(target, { minPrice, maxPrice, minQty });
      if (clauses.length) where.AND = [...(where.AND || []), ...clauses];
    } else {
      if (minPrice || maxPrice) {
        where.askingPrice = {};
        if (minPrice) where.askingPrice.gte = minPrice;
        if (maxPrice) where.askingPrice.lte = maxPrice;
      }
      if (minQty !== undefined) where.quantity = { gte: minQty };
    }
    // NOTE: riceDetails filter object must be built in one place — building
    // it incrementally across two separate `if` blocks meant `variety`
    // silently did nothing unless `stage` happened to run first and create
    // the object. Combining them here fixes that.
    const hasSpecFilter = maxMoisture !== undefined || minGrainLength !== undefined || maxBroken !== undefined;
    if (variety || hasSpecFilter) {
      where.riceDetails = {
        ...(variety && { variety: { contains: variety, mode: 'insensitive' } }),
        // Listings without the measurement are excluded when its filter is used.
        ...(maxMoisture !== undefined && { moisturePct: { lte: maxMoisture } }),
        ...(minGrainLength !== undefined && { grainLengthMm: { gte: minGrainLength } }),
        ...(maxBroken !== undefined && { brokenPct: { lte: maxBroken } }),
      };
    }
    // A stage is either a rice stage (riceDetails.stage) or a catalogue stage name
    // of another crop (Product.stageName). Several can be given; any one matches.
    if (stage) {
      const { rice, names } = splitStageFilter(stage);
      const ors: any[] = [
        ...(rice.length ? [{ riceDetails: { stage: { in: rice } } }] : []),
        ...names.map((n) => ({ stageName: { equals: n, mode: 'insensitive' } })),
      ];
      if (ors.length) where.AND = [...(where.AND || []), { OR: ors }];
    }
    if (verifiedOnly) where.seller = { ...(where.seller || {}), kycStatus: 'APPROVED' };

    const orderBy: any = (() => {
      switch (sortBy) {
        case 'price_asc': return { askingPrice: 'asc' };
        case 'price_desc': return { askingPrice: 'desc' };
        case 'newest': return { createdAt: 'desc' };
        default: return [{ viewCount: 'desc' }, { createdAt: 'desc' }];
      }
    })();

    const include = {
      riceDetails: true,
      seller: {
        select: {
          id: true,
          kycStatus: true,
          profile: { select: { fullName: true, city: true, profilePhotoUrl: true } },
        },
      },
      media: { where: { type: 'image' }, take: 1, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
      _count: { select: { offers: true } },
    } as any;

    let data: any[];
    let total: number;
    if (target && unitIndex && (sortBy === 'price_asc' || sortBy === 'price_desc')) {
      // Sorting by price must compare like with like: Rs 400/Kg vs Rs 15,000/Maund.
      // So rank by price per display unit (listings that can't be converted go last),
      // then page the ranked ids. Prisma cannot ORDER BY a per-unit computed value.
      const rows = await this.prisma.product.findMany({ where, select: { id: true, unit: true, category: true, askingPrice: true, createdAt: true } });
      const dir = sortBy === 'price_asc' ? 1 : -1;
      const ranked = rows
        .map((r: any) => ({ id: r.id, price: unitIndex!.priceIn(r, target!), t: +new Date(r.createdAt) }))
        .sort((a: any, b: any) => {
          if (a.price === null && b.price === null) return b.t - a.t;
          if (a.price === null) return 1;
          if (b.price === null) return -1;
          return (a.price - b.price) * dir || b.t - a.t;
        });
      total = ranked.length;
      const pageIds = ranked.slice(skip, skip + limit).map((r: any) => r.id);
      const found = await this.prisma.product.findMany({ where: { id: { in: pageIds } }, include });
      const byId = new Map(found.map((p: any) => [p.id, p]));
      data = pageIds.map((id: string) => byId.get(id)).filter(Boolean) as any[];
    } else {
      [data, total] = await Promise.all([
        this.prisma.product.findMany({ where, include, orderBy, skip, take: limit }),
        this.prisma.product.count({ where }),
      ]);
    }

    const resolved = await this.resolveProductsMedia(data);
    return {
      data: unitIndex && target ? resolved.map((p: any) => ({ ...p, converted: unitIndex!.convert(p, target!) })) : resolved,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit), ...(target && { displayUnit: target.name }) },
    };
  }

  // ─── STAGE OPTIONS (Milestone 7, extended to other crops) ─────────────────
  // What the marketplace stage filter offers, with how many live listings each
  // stage has right now (optionally within one category). Rice stages come from
  // riceDetails; other crops' stages come from the crop catalogue. No prices.
  async stageOptions(category?: string) {
    const live = { status: ProductStatus.ACTIVE, ...(category && { category }) };
    const [riceRows, nameRows, crops]: any[] = await Promise.all([
      (this.prisma.riceProductDetail as any).groupBy({ by: ['stage'], where: { product: live }, _count: { _all: true } }),
      (this.prisma.product as any).groupBy({ by: ['stageName'], where: { ...live, stageName: { not: null } }, _count: { _all: true } }),
      (this.prisma as any).crop.findMany({
        where: { isActive: true, ...(category && { categorySlug: category }) },
        include: { stages: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] } },
      }),
    ]);
    const riceCounts = new Map<string, number>(riceRows.map((r: any) => [r.stage, r._count._all]));
    const nameCounts = new Map<string, number>(nameRows.map((r: any) => [String(r.stageName).toLowerCase(), r._count._all]));

    const out: { value: string; label: string; count: number }[] = [];
    // Rice stages: always for "all categories" and for rice; for other categories only if they have any.
    const riceTotal = Array.from(riceCounts.values()).reduce((a, b) => a + b, 0);
    if (!category || category === 'rice' || riceTotal > 0) {
      for (const v of Object.keys(STAGE_LABELS) as RiceStage[]) out.push({ value: v, label: STAGE_LABELS[v], count: riceCounts.get(v) ?? 0 });
    }
    // Catalogue stages of other crops (rice-named ones are already covered above).
    const seen = new Set<string>();
    for (const crop of crops) {
      for (const st of crop.stages) {
        const key = st.name.toLowerCase();
        if (stageFromText(st.name) || seen.has(key)) continue;
        const count = nameCounts.get(key) ?? 0;
        if (!category && count === 0) continue;   // without a category, only stages that exist on live listings
        seen.add(key);
        out.push({ value: st.name, label: st.name, count });
      }
    }
    return out;
  }

  // ─── FIND ONE ─────────────────────────────────────────────────────────────
  // Listing states a guest/other user may open. Everything else (DRAFT,
  // PENDING_REVIEW, REJECTED, PAUSED, REMOVED) is visible only to the
  // owner, admins/moderators, or someone who already has an offer on it.
  private static readonly PUBLIC_STATUSES: ProductStatus[] = [
    ProductStatus.ACTIVE, ProductStatus.UNDER_OFFER, ProductStatus.SOLD,
  ];

  async findOne(id: string, viewer?: { id: string; role: string }, displayUnit?: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        riceDetails: true,
        seller: {
          select: {
            id: true,
            kycStatus: true,
            createdAt: true,
            // Public page: never expose CNIC, DOB, address, bank/IBAN, NTN.
            profile: {
              select: {
                fullName: true, businessName: true, city: true, province: true,
                profilePhotoUrl: true, farmLocation: true,
              },
            },
            ratingsReceived: {
              select: { rating: true },
              take: 100,
            },
          },
        },
        media: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
        certDocuments: true,
        _count: { select: { offers: true } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');

    const isOwner = !!viewer && product.sellerId === viewer.id;
    const isStaff = viewer?.role === 'ADMIN' || viewer?.role === 'MODERATOR';
    if (!ProductsService.PUBLIC_STATUSES.includes(product.status) && !isOwner && !isStaff) {
      const hasOffer = viewer
        ? await this.prisma.offer.findFirst({ where: { productId: id, buyerId: viewer.id }, select: { id: true } })
        : null;
      // Same message as a missing product so IDs can't be probed.
      if (!hasOffer) throw new NotFoundException('Product not found');
    }

    // Increment view count (not for the owner browsing their own listing)
    if (!isOwner) {
      await this.prisma.product.update({ where: { id }, data: { viewCount: { increment: 1 } } });
    }

    // Calculate seller rating
    const ratings = product.seller.ratingsReceived;
    const avgRating = ratings.length > 0
      ? ratings.reduce((sum, r) => sum + r.rating, 0) / ratings.length
      : 0;

    // Milestone 2B: the same listing expressed in the buyer's preferred unit.
    // An unknown / unavailable unit is ignored here (the page still opens).
    let converted: any = null;
    if (displayUnit) {
      const index = await UnitIndex.load(this.prisma);
      const target = index.displayTarget(displayUnit);
      converted = target ? index.convert(product, target) : null;
    }

    return {
      ...product,
      converted,
      media: await withResolvedMediaUrls(this.storage, product.media),
      seller: {
        ...product.seller,
        avgRating: Math.round(avgRating * 10) / 10,
        totalReviews: ratings.length,
        ratingsReceived: undefined,
      },
    };
  }

  // ─── PUBLIC SELLER PROFILE (marketplace "view seller" click-through) ───────
  async getSellerPublicProfile(sellerId: string) {
    const seller = await this.prisma.user.findFirst({
      // Public marketplace page — restrict to users who actually have at
      // least one product, so this can't be used to probe arbitrary user
      // ids (buyers, warehouse operators, etc. have no "seller" page).
      where: { id: sellerId, productsAsSeller: { some: {} } },
      select: {
        id: true,
        kycStatus: true,
        createdAt: true,
        profile: { select: { fullName: true, businessName: true, city: true, province: true, profilePhotoUrl: true } },
        ratingsReceived: { select: { rating: true }, take: 200 },
      },
    });
    if (!seller) throw new NotFoundException('Seller not found');

    const [listings, completedSalesCount] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where: { sellerId, status: { in: [ProductStatus.ACTIVE, ProductStatus.UNDER_OFFER] } },
        include: { media: { orderBy: { sortOrder: 'asc' }, take: 1 } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.order.count({ where: { sellerId, status: OrderStatus.COMPLETED } }),
    ]);

    const ratings = seller.ratingsReceived;
    const avgRating = ratings.length > 0 ? ratings.reduce((sum, r) => sum + r.rating, 0) / ratings.length : 0;

    return {
      id: seller.id,
      verified: seller.kycStatus === 'APPROVED',
      memberSince: seller.createdAt,
      fullName: seller.profile?.fullName,
      businessName: seller.profile?.businessName,
      city: seller.profile?.city,
      province: seller.profile?.province,
      profilePhotoUrl: seller.profile?.profilePhotoUrl,
      avgRating: Math.round(avgRating * 10) / 10,
      totalReviews: ratings.length,
      completedSalesCount,
      listings: await Promise.all(listings.map(async (p) => ({
        ...p,
        media: await withResolvedMediaUrls(this.storage, p.media),
        // Shaped to match findOne()'s product.seller so the frontend can
        // run these through the same adaptProduct()/ProductCard it already
        // has, instead of a second bespoke listing shape.
        seller: {
          id: seller.id,
          kycStatus: seller.kycStatus,
          profile: { fullName: seller.profile?.fullName, businessName: seller.profile?.businessName },
          avgRating: Math.round(avgRating * 10) / 10,
        },
      }))),
    };
  }

  // ─── UPDATE ───────────────────────────────────────────────────────────────
  async update(id: string, sellerId: string, dto: UpdateProductDto) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Product not found');
    if (product.sellerId !== sellerId) throw new ForbiddenException('Not your listing');

    // Editing a rejected listing is how a seller "resubmits" it — sends it
    // back to admin review rather than leaving it rejected forever, and
    // clears the old rejection note since it no longer applies to the
    // (presumably corrected) new version.
    const resubmitting = product.status === ProductStatus.REJECTED;

    if (product.status === ProductStatus.SOLD || product.status === ProductStatus.REMOVED) {
      throw new BadRequestException(`A ${product.status.toLowerCase()} listing cannot be edited.`);
    }

    const { riceDetails, paymentTerms, stageName, ...fields } = dto;
    // '' clears the stage; a name must exist in the catalogue for this listing's category.
    const resolvedStage = stageName === undefined ? undefined
      : stageName.trim() === '' ? null
      : await this.resolveStageName(product.category, stageName);
    const nextQty = fields.quantity ?? product.quantity;
    const nextMin = fields.minOrderQty ?? product.minOrderQty;
    if (nextMin > nextQty) {
      throw new BadRequestException('Minimum order cannot be more than the quantity available.');
    }

    const save = (db: any) => db.product.update({
      where: { id },
      data: {
        ...fields,
        ...(resolvedStage !== undefined && { stageName: resolvedStage }),
        ...(paymentTerms ? { paymentTerms: normalizePaymentTerms(paymentTerms) as any } : {}),
        ...(fields.harvestDate && { harvestDate: new Date(fields.harvestDate) }),
        ...(riceDetails && {
          // The listing may have been created without rice quality details.
          riceDetails: { upsert: { create: riceDetails, update: riceDetails } },
        }),
        ...(resubmitting && { status: ProductStatus.PENDING_REVIEW, rejectionNote: null }),
      },
      include: { riceDetails: true },
    });
    if (!product.receiptId || (fields.quantity === undefined && !resubmitting)) return save(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      await this.stock.assertListable(tx, { receiptId: product.receiptId as string, sellerId, quantity: nextQty, unit: (fields as any).unit ?? product.unit, category: product.category, productId: id });
      return save(tx);
    });
  }

  // ─── DELETE (seller's own listing) ─────────────────────────────────────────
  async remove(id: string, sellerId: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Product not found');
    if (product.sellerId !== sellerId) throw new ForbiddenException('Not your listing');
    if (product.status === ProductStatus.SOLD) {
      throw new ForbiddenException('A sold listing is part of your transaction history and cannot be deleted.');
    }

    try {
      await this.prisma.product.delete({ where: { id } });
      return { message: 'Listing deleted.', archived: false };
    } catch (e: any) {
      // Offer.product has no onDelete: Cascade (deliberately — it would
      // silently wipe out a buyer's offer history). A listing that already
      // has offers on it hits that foreign-key constraint (P2003) instead
      // of deleting, so fall back to the same soft-remove admin uses
      // rather than surfacing a raw DB error to the seller.
      if (e?.code === 'P2003') {
        await this.prisma.product.update({ where: { id }, data: { status: ProductStatus.REMOVED } });
        return { message: 'This listing has offers on it, so it was taken off the marketplace instead of permanently deleted.', archived: true };
      }
      throw e;
    }
  }

  // ─── CHANGE STATUS ────────────────────────────────────────────────────────
  // Sellers may only toggle between a small set of safe, already-approved
  // states — never set PENDING_REVIEW/ACTIVE/REJECTED/REMOVED directly.
  // Without this allow-list, a seller could call this exact endpoint with
  // { status: 'ACTIVE' } immediately after create() and bypass admin
  // review entirely — the approval gate above means nothing if this stays
  // wide open.
  private static readonly SELLER_ALLOWED_TRANSITIONS: Partial<Record<ProductStatus, ProductStatus[]>> = {
    [ProductStatus.ACTIVE]: [ProductStatus.PAUSED, ProductStatus.SOLD],
    [ProductStatus.PAUSED]: [ProductStatus.ACTIVE, ProductStatus.SOLD],
  };

  async changeStatus(id: string, sellerId: string, status: ProductStatus) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Product not found');
    if (product.sellerId !== sellerId) throw new ForbiddenException('Not your listing');

    const allowed = ProductsService.SELLER_ALLOWED_TRANSITIONS[product.status] || [];
    if (!allowed.includes(status)) {
      throw new ForbiddenException(
        product.status === ProductStatus.PENDING_REVIEW
          ? 'This listing is still awaiting admin review.'
          : product.status === ProductStatus.REJECTED
            ? 'This listing was rejected — edit and save it to resubmit for review.'
            : `Cannot change a ${product.status} listing to ${status}.`,
      );
    }

    if (status !== ProductStatus.ACTIVE) return this.prisma.product.update({ where: { id }, data: { status } });
    return this.goLive(product, { status });
  }

  // Every path that puts a listing on sale: its goods must still be free and not pledged to a bank.
  private async goLive(p: { id: string; receiptId?: string | null; sellerId: string; quantity: number; unit: string; category: string }, data: any) {
    if (!p.receiptId) return this.prisma.product.update({ where: { id: p.id }, data });
    return this.prisma.$transaction(async (tx) => {
      await this.stock.assertListable(tx, { receiptId: p.receiptId as string, sellerId: p.sellerId, quantity: p.quantity, unit: p.unit, category: p.category, productId: p.id });
      return tx.product.update({ where: { id: p.id }, data });
    });
  }

  // ─── UPLOAD MEDIA ─────────────────────────────────────────────────────────
  // Photo rules (Milestone 1). Real content type is verified from the file's
  // bytes by the storage engine; here we enforce the business limits.
  static readonly MAX_IMAGES_PER_LISTING = 10;
  static readonly MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  static readonly IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

  private async discardUploads(files: any[]) {
    // Uploaded to the bucket before the service ran — remove what we refuse.
    for (const f of files) {
      if (f?.filename && this.storage.isBucketKey?.(f.filename)) {
        await this.storage.deleteObject(f.filename).catch(() => undefined);
      }
    }
  }

  async addMedia(productId: string, sellerId: string, files: any[], type: string) {
    const list = files || [];
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) { await this.discardUploads(list); throw new NotFoundException('Product not found'); }
    if (product.sellerId !== sellerId) { await this.discardUploads(list); throw new ForbiddenException('Not your listing'); }
    if (product.status === ProductStatus.REMOVED) {
      await this.discardUploads(list);
      throw new BadRequestException('This listing has been removed and cannot be edited');
    }
    if (type !== 'image' && type !== 'document') {
      await this.discardUploads(list);
      throw new BadRequestException('type must be "image" or "document"');
    }
    if (list.length === 0) throw new BadRequestException('No files received');

    if (type === 'image') {
      const bad = list.find((f) => !ProductsService.IMAGE_MIMES.includes(f.mimetype));
      if (bad) {
        await this.discardUploads(list);
        throw new BadRequestException(`"${bad.originalname}" is not a JPG, PNG or WebP image`);
      }
      const big = list.find((f) => (f.size ?? 0) > ProductsService.MAX_IMAGE_BYTES);
      if (big) {
        await this.discardUploads(list);
        throw new BadRequestException(`"${big.originalname}" is larger than 5 MB`);
      }
    }

    const existing = await this.prisma.productMedia.findMany({
      where: { productId, type },
      select: { id: true, isPrimary: true, sortOrder: true },
    });
    if (type === 'image' && existing.length + list.length > ProductsService.MAX_IMAGES_PER_LISTING) {
      await this.discardUploads(list);
      throw new BadRequestException(
        `A listing can have at most ${ProductsService.MAX_IMAGES_PER_LISTING} photos (it already has ${existing.length})`,
      );
    }

    const hasPrimary = existing.some((m) => m.isPrimary);
    const nextOrder = existing.reduce((m, x) => Math.max(m, x.sortOrder ?? 0), -1) + 1;

    const created = await this.prisma.$transaction(
      list.map((file, index) =>
        this.prisma.productMedia.create({
          data: {
            productId,
            type,
            // Placeholder — real URL is a presigned bucket link generated
            // fresh on every read; `s3Key` (folder-prefixed) is the
            // source of truth. See common/storage/media-url.util.ts.
            url: `/uploads/products/${file.filename}`,
            s3Key: file.filename,
            label: type === 'image' ? undefined : file.originalname,
            sortOrder: nextOrder + index,
            // The first image on a listing with no display picture becomes
            // the display picture automatically; the seller can change it.
            isPrimary: type === 'image' && !hasPrimary && index === 0,
          },
        }),
      ),
    );
    return withResolvedMediaUrls(this.storage, created);
  }

  // Remove one photo/document. If it was the display picture, the next image
  // (by order) is promoted so the listing never loses its card photo while
  // other photos remain.
  async removeMedia(mediaId: string, sellerId: string) {
    const media = await this.prisma.productMedia.findUnique({ where: { id: mediaId }, include: { product: true } });
    if (!media) throw new NotFoundException('Media not found');
    if (media.product.sellerId !== sellerId) throw new ForbiddenException('Not your listing');
    if (media.product.status === ProductStatus.REMOVED) {
      throw new BadRequestException('This listing has been removed and cannot be edited');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.productMedia.delete({ where: { id: mediaId } });
      if (media.isPrimary && media.type === 'image') {
        const next = await tx.productMedia.findFirst({
          where: { productId: media.productId, type: 'image' },
          orderBy: { sortOrder: 'asc' },
        });
        if (next) await tx.productMedia.update({ where: { id: next.id }, data: { isPrimary: true } });
      }
    });
    // Best-effort bucket cleanup; legacy rows (bare filename) have nothing to delete.
    if (this.storage.isBucketKey?.(media.s3Key)) {
      await this.storage.deleteObject(media.s3Key as string).catch(() => undefined);
    }
    return { message: 'Removed' };
  }

  // Sets which image shows on the listing card face — clears any previous flag first.
  async setPrimaryMedia(mediaId: string, sellerId: string) {
    const media = await this.prisma.productMedia.findUnique({ where: { id: mediaId }, include: { product: true } });
    if (!media) throw new NotFoundException('Media not found');
    if (media.product.sellerId !== sellerId) throw new ForbiddenException('Not your listing');

    await this.prisma.$transaction([
      this.prisma.productMedia.updateMany({ where: { productId: media.productId }, data: { isPrimary: false } }),
      this.prisma.productMedia.update({ where: { id: mediaId }, data: { isPrimary: true } }),
    ]);
    return { message: 'Display picture updated' };
  }

  // ─── SELLER LISTINGS ─────────────────────────────────────────────────────
  async getSellerProducts(sellerId: string) {
    const products = await this.prisma.product.findMany({
      where: { sellerId, auctionId: null }, // goods sold by auction are shown with the auction, not as a listing
      include: {
        riceDetails: true,
        // Show the display picture specifically — not just "whatever image
        // happens to sort first" — so the seller's own card matches what
        // buyers see on the marketplace.
        media: { where: { type: 'image' }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
        _count: { select: { offers: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return this.resolveProductsMedia(products);
  }

  // ─── SAVE PRODUCT ─────────────────────────────────────────────────────────
  async saveProduct(userId: string, productId: string) {
    const existing = await this.prisma.savedProduct.findUnique({
      where: { userId_productId: { userId, productId } },
    });
    if (existing) {
      await this.prisma.savedProduct.delete({ where: { id: existing.id } });
      return { saved: false };
    }
    await this.prisma.savedProduct.create({ data: { userId, productId } });
    return { saved: true };
  }

  // ─── SAVED PRODUCTS ───────────────────────────────────────────────────────
  async getSavedProducts(userId: string) {
    const saved = await this.prisma.savedProduct.findMany({
      where: { userId },
      include: {
        product: {
          include: {
            riceDetails: true,
            media: { where: { type: 'image' }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 1 },
            seller: { select: { profile: { select: { fullName: true } }, kycStatus: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(
      saved.map(async (s) => ({ ...s, product: await this.resolveProductMedia(s.product) })),
    );
  }

  // ─── ADMIN MODERATION ─────────────────────────────────────────────────────
  // The PRD calls for "Review Listings / Remove Fraudulent Listings" in the
  // admin portal. These were previously missing entirely.

  async adminFindAll(status?: ProductStatus, page = 1, limit = 20) {
    const where: any = {};
    if (status) where.status = status;

    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: {
          seller: { select: { id: true, kycStatus: true, profile: { select: { fullName: true } } } },
          riceDetails: true,
          _count: { select: { offers: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.product.count({ where }),
    ]);

    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  /**
   * Admin approves a PENDING_REVIEW listing — this is what actually makes
   * a listing appear on the public marketplace for the first time (see
   * findAll(), which only ever returns status: ACTIVE).
   */
  async adminApprove(productId: string, actorId?: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found');
    const updated = await this.goLive(product, { status: ProductStatus.ACTIVE, rejectionNote: null });
    await recordAudit(this.prisma, actorId, 'product_approved', 'product', productId);
    await this.notifications.notify({
      userId: product.sellerId,
      type: NotificationType.SYSTEM,
      title: 'Your listing is live',
      body: `${product.name} was approved and is now visible on the marketplace.`,
      data: destination('/seller', { tab: 'listings', entityType: 'listing', entityId: productId }),
    });
    return updated;
  }

  /**
   * Admin declines a PENDING_REVIEW listing. Distinct from adminRemove():
   * REJECTED means it never went live in the first place and the seller
   * can edit + resubmit (see update(), which flips REJECTED back to
   * PENDING_REVIEW automatically on save) — REMOVED means it WAS live and
   * got taken down for fraud/policy violation, a heavier action with no
   * self-service path back.
   */
  async adminReject(productId: string, reason: string, actorId?: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found');
    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: { status: ProductStatus.REJECTED, rejectionNote: reason },
    });
    await recordAudit(this.prisma, actorId, 'product_rejected', 'product', productId, { reason });
    await this.notifications.notify({
      userId: product.sellerId,
      type: NotificationType.SYSTEM,
      title: 'Your listing needs changes',
      body: `${product.name} was not approved: ${reason}. Edit it and save to resubmit.`,
      data: destination('/seller', { tab: 'listings', entityType: 'listing', entityId: productId }),
    });
    return updated;
  }

  /**
   * Admin removes a listing for fraud/policy violation. Unlike the seller's
   * own changeStatus(), this bypasses the ownership check entirely — an
   * admin can act on any listing — and records the reason for audit.
   */
  async adminRemove(productId: string, reason: string, actorId?: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found');

    const removed = await this.prisma.product.update({
      where: { id: productId },
      data: { status: ProductStatus.REMOVED, description: `${product.description || ''}\n\n[REMOVED BY ADMIN: ${reason}]`.trim() },
    });
    await recordAudit(this.prisma, actorId, 'product_removed', 'product', productId, { reason });
    return removed;
  }

  async adminRestore(productId: string, actorId?: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found');
    const restored = await this.goLive(product, { status: ProductStatus.ACTIVE });
    await recordAudit(this.prisma, actorId, 'product_restored', 'product', productId);
    return restored;
  }
}
