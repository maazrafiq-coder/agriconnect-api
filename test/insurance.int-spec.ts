/** eInsurance against a real PostgreSQL: complete journeys, refusals, simultaneous requests and the rules the database enforces. */
import { PrismaClient } from '@prisma/client';
import { InstitutionsService } from '../src/institutions/institutions.service';
import { InsuranceConfigService } from '../src/insurance/insurance-config.service';
import { InsuranceCoreService } from '../src/insurance/insurance-core.service';
import { InsuranceProductsService } from '../src/insurance/insurance-products.service';
import { InsuranceSubjectsService } from '../src/insurance/insurance-subjects.service';
import { InsuranceQuotesService } from '../src/insurance/insurance-quotes.service';
import { InsurancePoliciesService } from '../src/insurance/insurance-policies.service';
import { InsuranceClaimsService } from '../src/insurance/insurance-claims.service';
import { InsuranceOverviewService } from '../src/insurance/insurance-overview.service';
import { LoanProductsService } from '../src/loans/loan-products.service';
import { LoanApplicationsService } from '../src/loans/loan-applications.service';
import { LoanPledgesService } from '../src/loans/loan-pledges.service';
import { LoansService } from '../src/loans/loans.service';
import { LoanRemindersService } from '../src/loans/loan-reminders.service';
import { addMonths, todayPk } from '../src/loans/loan-math.util';
import { buildServices, connect, describeDb, makeUser, makeWarehouse, uniq } from './helpers/integration';

const DAY = 86_400_000;
const file = (name = 'doc.pdf', mimetype = 'application/pdf') => ({ filename: `insurance-documents/${Math.random()}.pdf`, originalname: name, mimetype, size: 1000 });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const inDays = (n: number) => iso(new Date(+todayPk() + n * DAY));
const wins = (r: PromiseSettledResult<any>[]) => r.filter((x) => x.status === 'fulfilled').length;
let counter = 0;

describeDb('eInsurance (real database)', () => {
  let prisma: PrismaClient; let svc: ReturnType<typeof buildServices>;
  let inst: InstitutionsService, config: InsuranceConfigService, core: InsuranceCoreService, products: InsuranceProductsService, subjects: InsuranceSubjectsService, quotes: InsuranceQuotesService, policies: InsurancePoliciesService, claims: InsuranceClaimsService, overview: InsuranceOverviewService;
  let loanProducts: LoanProductsService, apps: LoanApplicationsService, pledges: LoanPledgesService, loans: LoansService, reminders: LoanRemindersService;
  let admin: any, operator: any, farmer: any, stranger: any, wh: any;
  let insurer: { id: string; manager: any; approver: any; preparer: any }, rival: typeof insurer;
  let product: any, rivalProduct: any;

  async function institution(role: 'INSURANCE' | 'BANK', name: string) {
    const [manager, approver, preparer] = await Promise.all([1, 2, 3].map(() => makeUser(prisma, role)));
    await inst.create(manager.id, role, {
      name, licenceNumber: `LIC-${uniq()}`, licenceAuthority: 'Test regulator', licenceExpiresAt: iso(addMonths(new Date(), 12)), address: '1 Test Road', city: 'Lahore', contactName: 'Test', contactEmail: 'office@example.test', contactPhone: '03000000000', offersConventional: true, offersIslamic: false,
    });
    const doc = await inst.addDocument(manager.id, { docType: 'Licence' }, file());
    const id = (await inst.mine(manager.id)).institution!.id;
    await inst.submit(manager.id);
    if (role === 'INSURANCE') await expect(products.create(manager.id, terms())).rejects.toThrow(/must approve/);
    await inst.adminReviewDocument(admin.id, doc.id, { status: 'ACCEPTED' });
    await inst.adminDecide(admin.id, id, { action: 'APPROVE' });
    for (const [u, memberRole] of [[approver, 'APPROVER'], [preparer, 'PREPARER']] as const) {
      const { agriConnectSeq } = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      await inst.addMember(manager.id, { identifier: `AGC-${String(agriConnectSeq).padStart(6, '0')}`, memberRole });
    }
    return { id, manager, approver, preparer };
  }
  const terms = (over: any = {}) => ({
    category: 'WAREHOUSE', name: 'Stored goods cover', structure: 'CONVENTIONAL', risks: ['FIRE', 'THEFT', 'FLOOD'], coverage: 'Loss of the stored goods by the listed risks.', exclusions: 'Slow spoilage and shortage in weight.', commodities: ['Rice'], regions: [], minSumInsured: 1000, maxSumInsured: 5_000_000, minDays: 1, maxDays: 365,
    deductible: '5% of each loss', claimsProcess: 'Report the loss and keep the damaged goods for inspection.', claimNoticeDays: 7, paymentInstructions: 'Test Insurer, account TEST-0001', ...over,
  }) as any;

  beforeAll(async () => {
    prisma = await connect(); svc = buildServices(prisma);
    const p = prisma as any;
    inst = new InstitutionsService(p, svc.storage, svc.notifications);
    config = new InsuranceConfigService(p, svc.settings); core = new InsuranceCoreService(p, svc.storage, svc.notifications, inst);
    products = new InsuranceProductsService(p, config, core); subjects = new InsuranceSubjectsService(p, svc.stock, svc.settings);
    quotes = new InsuranceQuotesService(p, core, config, products, subjects); policies = new InsurancePoliciesService(p, core, quotes, subjects);
    claims = new InsuranceClaimsService(p, core, subjects); overview = new InsuranceOverviewService(p, core, quotes, policies, claims);
    loanProducts = new LoanProductsService(p, svc.settings, inst); apps = new LoanApplicationsService(p, svc.storage, svc.notifications, svc.settings, svc.stock, inst, loanProducts);
    pledges = new LoanPledgesService(p, svc.notifications, svc.stock, inst, apps); loans = new LoansService(p, svc.storage, svc.notifications, inst, apps, pledges); reminders = new LoanRemindersService(p, svc.notifications, inst, apps);
    [admin, operator, farmer, stranger] = await Promise.all([makeUser(prisma, 'ADMIN'), makeUser(prisma, 'WAREHOUSE'), makeUser(prisma, 'FARMER'), makeUser(prisma, 'FARMER')]);
    wh = await makeWarehouse(prisma, operator.id, { isVerified: true });
    await svc.settings.setCommodityPrice('Rice', 100000, admin.id);
    await svc.settings.setEinsuranceEnabled(true, admin.id);
    await config.save({ feeEnabled: false }, admin.id);
    insurer = await institution('INSURANCE', 'First Test Insurer'); rival = await institution('INSURANCE', 'Second Test Insurer');
    product = await products.create(insurer.manager.id, terms()); await products.setStatus(insurer.manager.id, product.id, 'ACTIVE');
    rivalProduct = await products.create(rival.manager.id, terms({ name: 'Rival cover' })); await products.setStatus(rival.manager.id, rivalProduct.id, 'ACTIVE');
  });
  afterEach(async () => { await config.save({ feeEnabled: false }, admin.id); await svc.settings.setEinsuranceEnabled(true, admin.id); });
  afterAll(async () => { await svc.settings.setEinsuranceEnabled(false, admin.id); await svc.settings.setEloanEnabled(false, admin.id); await prisma.$disconnect(); });

  async function stored(tons = 10, owner = farmer) {
    const { booking } = (await svc.warehouse.bookStorage(owner.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: tons, entryDate: new Date().toISOString(), durationDays: 200 } as any)) as any;
    await svc.warehouse.acceptBooking(operator.id, booking.id);
    return ((await svc.warehouse.issueReceipt(operator.id, booking.id, {}, tons)) as any).id as string;
  }
  const ask = (subjectId: string, over: any = {}) => ({ category: 'WAREHOUSE', subjectId, quantityTons: 10, declaredValue: 1_000_000, coverFrom: inDays(0), coverTo: inDays(59), risks: ['FIRE'], productIds: [product.id], consent: true, ...over }) as any;
  const offer = (over: any = {}) => ({ sumInsured: 900_000, premium: 9000, tax: 1440, insurerFee: 200, deductible: '5% of each loss', coverFrom: inDays(0), coverTo: inDays(59), coverage: 'Loss of the stored goods by fire, theft or flood.', exclusions: 'Slow spoilage.', validUntil: inDays(0), ...over }) as any;
  async function quoted(subjectId?: string, over: any = {}, q: any = {}) {
    const r = await quotes.create(farmer.id, ask(subjectId ?? (await stored()), over));
    await quotes.quote(insurer.approver.id, r.quotes[0].id, offer(q));
    return quotes.getForUser(farmer.id, r.id);
  }
  async function applied(subjectId?: string, over: any = {}, q: any = {}) {
    const r = await quoted(subjectId, over, q);
    const fee = (await config.fee()).amount;
    return (await quotes.select(farmer.id, r.quotes[0].id, { quotedAt: r.quotes[0].quotedAt, platformFee: fee, acceptTerms: true })).policyId;
  }
  const pay = (id: string, over: any = {}) => policies.reportPayment(farmer.id, id, { amount: 10640, paidOn: inDays(0), reference: `BANK-${++counter}-${uniq()}`, ...over });
  async function paid(id: string) {
    await policies.accept(insurer.approver.id, id, { paymentDueBy: inDays(5) });
    const p = await pay(id);
    await policies.decidePayment(insurer.approver.id, id, p.payments[0].id, { outcome: 'RECEIVED' });
    return id;
  }
  const issue = (id: string, over: any = {}) => policies.issue(insurer.approver.id, id, { policyNumber: `POL-${uniq()}`, coverFrom: inDays(0), coverTo: inDays(59), ...over }, file('policy.pdf'));
  const active = async (subjectId?: string) => { const id = await paid(await applied(subjectId)); await issue(id); return id; };
  const claim = (over: any = {}) => ({ basis: 'INDIVIDUAL', incidentDate: inDays(0), incidentType: 'FIRE', location: 'Store 3, Lahore', description: 'A fire damaged part of the stored rice overnight.', estimatedLoss: 300_000, ...over }) as any;

  it('a complete policy and claim: request, quote, apply, pay, issue, claim, inspect, approve, settle', async () => {
    const receiptId = await stored();
    const r = await quotes.create(farmer.id, ask(receiptId, { productIds: [product.id, rivalProduct.id] }));
    expect(r).toMatchObject({ requestNumber: expect.stringMatching(/^IQR-/), referenceValue: 1_000_000, valueDeviationPct: 0, subject: { storedTons: 10 } });
    const mine = r.quotes.find((q) => q.institution.id === insurer.id)!, theirs = r.quotes.find((q) => q.institution.id === rival.id)!;
    await quotes.requestInfo(insurer.preparer.id, mine.id, 'Is there a fire alarm?');
    await quotes.respond(farmer.id, mine.id, 'Yes, checked last month.');
    await expect(quotes.quote(insurer.preparer.id, mine.id, offer())).rejects.toThrow(/approver or a manager/);
    await quotes.quote(insurer.approver.id, mine.id, offer());
    await quotes.quote(rival.approver.id, theirs.id, offer({ premium: 12000 }));
    const both = await quotes.getForUser(farmer.id, r.id);
    expect(both.quotes.map((q) => q.total).sort()).toEqual([10640, 13640]);
    expect(JSON.stringify(both)).not.toContain('TEST-0001'); // payment details only when a payment is due
    const chosen = both.quotes.find((q) => q.id === mine.id)!;
    const sel = await quotes.select(farmer.id, mine.id, { quotedAt: chosen.quotedAt, platformFee: 0, acceptTerms: true });
    expect(await quotes.select(farmer.id, mine.id, { quotedAt: chosen.quotedAt, platformFee: 0, acceptTerms: true })).toEqual(sel); // a repeat is the same application
    expect((await quotes.getForUser(farmer.id, r.id)).quotes.map((q) => q.status).sort()).toEqual(['CLOSED', 'SELECTED']);
    const id = sel.policyId;

    await expect(pay(id)).rejects.toThrow(/applied/);
    await policies.requestInfo(insurer.preparer.id, id, 'Send the sprinkler certificate.'); await policies.respond(farmer.id, id, 'Attached.');
    await policies.accept(insurer.approver.id, id, { paymentDueBy: inDays(3) });
    expect((await policies.getForUser(farmer.id, id)).paymentInstructions).toContain('TEST-0001');
    await expect(pay(id, { amount: 10639.99 })).rejects.toThrow(/full amount/);
    const p1 = await pay(id);
    await expect(issue(id)).rejects.toThrow(/payment reported/); // reported is not received
    await policies.decidePayment(insurer.approver.id, id, p1.payments[0].id, { outcome: 'NOT_RECEIVED', note: 'No such transfer.' });
    expect(await policies.getForUser(farmer.id, id)).toMatchObject({ status: 'PAYMENT_DUE', statusNote: 'No such transfer.' });
    const p2 = await pay(id);
    await policies.decidePayment(insurer.approver.id, id, p2.payments.find((x: any) => x.status === 'REPORTED').id, { outcome: 'RECEIVED' });
    expect((await policies.getForUser(farmer.id, id)).status).toBe('AWAITING_POLICY');
    await expect(claims.submit(farmer.id, id, claim())).rejects.toThrow(/issued/);
    await expect(policies.issue(insurer.approver.id, id, { policyNumber: 'X-1', coverFrom: inDays(0), coverTo: inDays(59) }, undefined)).rejects.toThrow(/Attach/);
    await issue(id, { policyNumber: `POL-A-${uniq()}` });
    const p = await policies.getForUser(farmer.id, id);
    expect(p).toMatchObject({ status: 'ACTIVE', sumInsured: 900_000, total: 10640, daysLeft: 59 });
    expect((await core.documentUrl({ id: farmer.id, role: 'FARMER' }, p.policyDocumentId)).url).toBeTruthy();

    const c = await claims.submit(farmer.id, id, claim(), 'claim-key-0001');
    expect((await claims.submit(farmer.id, id, claim(), 'claim-key-0001')).id).toBe(c.id);
    await expect(claims.submit(farmer.id, id, claim())).rejects.toThrow(/already have a claim/);
    await claims.addDocument(farmer.id, c.id, { label: 'Damage', kind: 'CLAIM_PHOTO' }, file('a.jpg', 'image/jpeg'));
    await claims.review(insurer.preparer.id, c.id);
    await claims.requestInfo(insurer.preparer.id, c.id, 'When was it noticed?'); await claims.respond(farmer.id, c.id, 'At 6 in the morning.');
    await expect(claims.decide(insurer.approver.id, c.id, { decision: 'APPROVE', amount: 1000, reason: 'Too early' })).rejects.toThrow(/under review/);
    await claims.startAssessment(insurer.preparer.id, c.id, 'Surveyor visits tomorrow.');
    await expect(claims.decide(insurer.approver.id, c.id, { decision: 'APPROVE', amount: 1000, reason: 'No assessment' })).rejects.toThrow(/assessment first/);
    await claims.assess(insurer.preparer.id, c.id, { assessedLoss: 250_000, note: 'Three tons burnt.' }, file('survey.pdf'));
    const before = await claims.getForUser(farmer.id, c.id);
    expect(before).not.toHaveProperty('assessedLoss'); expect(JSON.stringify(before)).not.toContain('Three tons burnt');
    await expect(claims.decide(insurer.preparer.id, c.id, { decision: 'APPROVE', amount: 1000, reason: 'Not allowed' })).rejects.toThrow(/approver or a manager/);
    await expect(claims.decide(insurer.approver.id, c.id, { decision: 'APPROVE', amount: 900_001, reason: 'Above the limit' })).rejects.toThrow(/900,000/);
    await claims.decide(insurer.approver.id, c.id, { decision: 'PARTIAL', amount: 237_500, reason: 'After the 5% deductible.' });
    await expect(claims.settle(insurer.approver.id, c.id, { amount: 200_000, paidOn: inDays(0), reference: 'TT-1' })).rejects.toThrow(/237,500/);
    await claims.settle(insurer.approver.id, c.id, { amount: 237_500, paidOn: inDays(0), reference: 'TT-1' });
    const done = await claims.confirmReceived(farmer.id, c.id);
    expect(done).toMatchObject({ status: 'SETTLED', settlementAmount: 237_500, assessedLoss: 250_000 });
    const d = await overview.forUser(farmer.id);
    expect(d.policies.find((x) => x.id === id)).toMatchObject({ claimCount: 1 }); expect(d.totals.claimsPaid).toBeGreaterThanOrEqual(237_500);
  });

  it('the same goods cannot be insured twice, even by two requests at the same moment', async () => {
    const receiptId = await stored(10);
    const [a, b] = [await quoted(receiptId), await quoted(receiptId)];
    const pick = (r: any) => quotes.select(farmer.id, r.quotes[0].id, { quotedAt: r.quotes[0].quotedAt, platformFee: 0, acceptTerms: true });
    const out = await Promise.allSettled([pick(a), pick(b)]);
    expect(wins(out)).toBe(1);
    expect((out.find((x) => x.status === 'rejected') as any).reason.message).toMatch(/cannot be insured twice/);
    await expect(quotes.create(farmer.id, ask(receiptId, { productIds: [rivalProduct.id] }))).rejects.toThrow(/cannot be insured twice/);
    // later dates do not overlap
    await expect(quotes.create(farmer.id, ask(receiptId, { coverFrom: inDays(60), coverTo: inDays(90) }))).resolves.toBeTruthy();
    // two halves of one lot are allowed, a third part is not
    const lot = await stored(10);
    await applied(lot, { quantityTons: 5 }); await applied(lot, { quantityTons: 5 });
    await expect(quotes.create(farmer.id, ask(lot, { quantityTons: 1 }))).rejects.toThrow(/cannot be insured twice/);
  });

  it('counts insurance already sold by a warehouse, and stops new sales of it', async () => {
    const receiptId = await stored();
    await svc.settings.setEinsuranceEnabled(false, admin.id);
    await prisma.warehouseProfile.update({ where: { id: wh.id }, data: { insuranceAvailable: true, insurancePricePerTonMonth: 100 } });
    await svc.warehouse.buyInsurance(farmer.id, { receiptId });
    expect((await svc.warehouse.findOne(wh.id)).insuranceAvailable).toBe(true);
    await expect(quotes.create(farmer.id, ask(receiptId))).rejects.toThrow(/not open/);
    await svc.settings.setEinsuranceEnabled(true, admin.id);
    await expect(quotes.create(farmer.id, ask(receiptId))).rejects.toThrow(/cannot be insured twice/);
    const other = await stored();
    await expect(svc.warehouse.buyInsurance(farmer.id, { receiptId: other })).rejects.toThrow(/eInsurance/);
    await expect(svc.warehouse.bookStorage(farmer.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: 1, entryDate: new Date().toISOString(), durationDays: 30, includeInsurance: true } as any)).rejects.toThrow(/eInsurance/);
    expect((await svc.warehouse.findOne(wh.id)).insuranceAvailable).toBe(false);
    expect(await prisma.storageInsurance.count({ where: { receiptId } })).toBe(1); // cover already sold stays
  });

  it('keeps insurers and applicants apart', async () => {
    const r = await quoted();
    const q = r.quotes[0].id;
    await expect(quotes.getForInsurer(rival.manager.id, q)).rejects.toThrow(/not found/);
    await expect(quotes.quote(rival.approver.id, q, offer())).rejects.toThrow(/not found/);
    await expect(quotes.getForUser(stranger.id, r.id)).rejects.toThrow(/not found/);
    await expect(quotes.select(stranger.id, q, { quotedAt: r.quotes[0].quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/not found/);
    await expect(quotes.create(stranger.id, ask(await stored()))).rejects.toThrow(/not found/);
    const id = await active();
    await expect(policies.getForUser(stranger.id, id)).rejects.toThrow(/not found/);
    await expect(policies.getForInsurer(rival.manager.id, id)).rejects.toThrow(/not found/);
    await expect(claims.submit(stranger.id, id, claim())).rejects.toThrow(/not found/);
    const { policyDocumentId } = await policies.getForUser(farmer.id, id);
    await expect(core.documentUrl({ id: stranger.id, role: 'FARMER' }, policyDocumentId)).rejects.toThrow(/not found/);
    await expect(core.documentUrl({ id: rival.manager.id, role: 'INSURANCE' }, policyDocumentId)).rejects.toThrow(/not found/);
    await expect(core.documentUrl({ id: insurer.preparer.id, role: 'INSURANCE' }, policyDocumentId)).resolves.toBeTruthy();
  });

  it('a changed, expired or withdrawn quotation cannot be accepted', async () => {
    const r = await quoted();
    const q = r.quotes[0];
    await quotes.quote(insurer.approver.id, q.id, offer({ premium: 20000 }));
    await expect(quotes.select(farmer.id, q.id, { quotedAt: q.quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/changed this quotation/);
    const now = (await quotes.getForUser(farmer.id, r.id)).quotes[0];
    await prisma.insuranceQuote.update({ where: { id: q.id }, data: { validUntil: new Date(+todayPk() - DAY) } });
    await expect(quotes.select(farmer.id, q.id, { quotedAt: now.quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/expired/);
    await quotes.expire();
    expect((await quotes.getForUser(farmer.id, r.id)).quotes[0].status).toBe('EXPIRED');
    const w = await quoted();
    await quotes.withdraw(farmer.id, w.id);
    await expect(quotes.select(farmer.id, w.quotes[0].id, { quotedAt: w.quotes[0].quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/closed/);
    await expect(quotes.quote(insurer.approver.id, w.quotes[0].id, offer())).rejects.toThrow(/closed/);
  });

  it('refuses what a product does not cover, and quotations outside the request', async () => {
    const receiptId = await stored();
    await expect(quotes.create(farmer.id, ask(receiptId, { declaredValue: 6_000_000 }))).rejects.toThrow(/up to/);
    await expect(quotes.create(farmer.id, ask(receiptId, { quantityTons: 11 }))).rejects.toThrow(/Only 10 tons/);
    await expect(quotes.create(farmer.id, ask(receiptId, { coverFrom: inDays(-1) }))).rejects.toThrow(/past/);
    await expect(quotes.create(farmer.id, ask(receiptId, { risks: ['HAIL'] }))).rejects.toThrow(/does not belong/);
    const r = await quotes.create(farmer.id, ask(receiptId, { declaredValue: 1_600_000 }));
    expect(await quotes.getForInsurer(insurer.preparer.id, r.quotes[0].id)).toMatchObject({ request: { valueDeviationPct: 60, valueFlagged: true } });
    const q = (over: any) => quotes.quote(insurer.approver.id, r.quotes[0].id, offer(over));
    await expect(q({ sumInsured: 1_600_001 })).rejects.toThrow(/declared value/);
    await expect(q({ coverTo: inDays(60) })).rejects.toThrow(/requested dates/);
    await expect(q({ validUntil: inDays(1) })).rejects.toThrow(/after the cover starts/);
  });

  it('charges the processing fee only while the switch is on, at the amount the applicant saw, and only once cover is issued', async () => {
    await expect(config.save({ feeEnabled: true, feeAmount: 0 }, admin.id)).rejects.toThrow(/amount/);
    await config.save({ feeEnabled: true, feeAmount: 500, feeInstructions: 'Pay AgriConnect by bank transfer.' }, admin.id);
    expect((await products.listPublic()).platformFee).toBe(500);
    const r = await quoted();
    await expect(quotes.select(farmer.id, r.quotes[0].id, { quotedAt: r.quotes[0].quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/fee has changed/);
    const id = await applied();
    expect(await policies.getForUser(farmer.id, id)).toMatchObject({ total: 10640, platformFee: 500, platformFeeStatus: 'PENDING' }); // never part of the premium
    await config.save({ feeEnabled: false }, admin.id); // switching it off does not change what was agreed, and new applications are free
    expect(await policies.getForUser(farmer.id, await applied())).toMatchObject({ platformFee: 0, platformFeeStatus: 'NONE' });
    await expect(policies.reportFee(farmer.id, id, 'FEE-1')).rejects.toThrow(/No processing fee is due/);
    await paid(id); await issue(id);
    expect(await policies.getForUser(farmer.id, id)).toMatchObject({ status: 'ACTIVE', platformFeeStatus: 'DUE' }); // unpaid fee, full cover
    expect(await policies.getForInsurer(insurer.manager.id, id)).not.toHaveProperty('platformFee');
    expect(JSON.stringify((await policies.getForInsurer(insurer.manager.id, id)).events)).not.toContain('platformFee');
    await policies.reportFee(farmer.id, id, 'FEE-1');
    await policies.decideFee(admin.id, id, { outcome: 'PAID' });
    await expect(policies.decideFee(admin.id, id, { outcome: 'WAIVED', note: 'Changed my mind' })).rejects.toThrow(/no unpaid fee/);
    expect(await prisma.transaction.findMany({ where: { referenceId: id }, orderBy: { createdAt: 'asc' }, select: { type: true, amount: true } }).then((x) => x.map((t) => [t.type, +t.amount]))).toEqual([['INSURANCE_PREMIUM', 10640], ['PLATFORM_FEE', 500]]);
    // an application that never becomes cover costs nothing
    await config.save({ feeEnabled: true }, admin.id);
    const dropped = await applied();
    await policies.cancelByUser(farmer.id, dropped, 'Changed plans');
    expect((await policies.getForUser(farmer.id, dropped)).platformFeeStatus).toBe('NONE');
  });

  it('cancels unpaid applications, returns the full premium when no policy was issued, and expires cover', async () => {
    const unpaid = await applied();
    await policies.accept(insurer.approver.id, unpaid, { paymentDueBy: inDays(0) });
    await prisma.insurancePolicy.update({ where: { id: unpaid }, data: { paymentDueBy: new Date(+todayPk() - DAY) } });
    const waiting = await paid(await applied());
    await expect(policies.cancelByInsurer(insurer.approver.id, waiting, { note: 'Risk changed', refundAmount: 100, refundReference: 'RF-1', refundedOn: inDays(0) })).rejects.toThrow(/full/);
    await policies.cancelByInsurer(insurer.approver.id, waiting, { note: 'Risk changed', refundAmount: 10640, refundReference: 'RF-1', refundedOn: inDays(0) });
    await policies.expire();
    expect((await policies.getForUser(farmer.id, unpaid)).status).toBe('CANCELLED');
    const id = await paid(await applied());
    await issue(id);
    await policies.cancelByUser(farmer.id, id, 'Goods were sold'); // only a request: the insurer decides
    expect((await policies.getForUser(farmer.id, id))).toMatchObject({ status: 'ACTIVE', cancelRequestNote: 'Goods were sold' });
    await policies.cancelByInsurer(insurer.approver.id, id, { note: 'At the customer request' });
    await expect(claims.submit(farmer.id, id, claim())).resolves.toMatchObject({ status: 'SUBMITTED' }); // today was still covered
  });

  it('claims: outside the period, repeated reopening and the limit across several claims', async () => {
    const id = await active();
    await expect(claims.submit(farmer.id, id, claim({ incidentDate: inDays(-1) }))).rejects.toThrow(/covers incidents from/);
    await expect(claims.submit(farmer.id, id, claim({ incidentDate: inDays(1) }))).rejects.toThrow(/future/);
    await expect(claims.submit(farmer.id, id, claim({ basis: 'AREA_EVENT' }))).rejects.toThrow(/area-wide/);
    const ready = async (type: string, assessor = insurer.preparer) => {
      const c = await claims.submit(farmer.id, id, claim({ incidentType: type, estimatedLoss: 600_000 }));
      await claims.review(insurer.preparer.id, c.id); await claims.startAssessment(insurer.preparer.id, c.id, 'Visit arranged.');
      await claims.assess(assessor.id, c.id, { assessedLoss: 600_000, note: 'Checked on site.' });
      return c.id;
    };
    const [a, b] = [await ready('FIRE'), await ready('FLOOD')];
    const yes = (x: string) => claims.decide(insurer.approver.id, x, { decision: 'APPROVE', amount: 600_000, reason: 'Covered loss.' });
    expect(wins(await Promise.allSettled([yes(a), yes(b)]))).toBe(1); // together they would pass the 900,000 insured
    const own = await ready('THEFT', insurer.approver);
    await expect(claims.decide(insurer.approver.id, own, { decision: 'PARTIAL', amount: 1000, reason: 'Assessed by me.' })).rejects.toThrow(/Someone else/);
    await claims.decide(insurer.manager.id, own, { decision: 'REJECT', reason: 'No sign of a break-in.' });
    const complaint = await claims.complain(farmer.id, id, { subject: 'Refused theft claim', description: 'The lock was broken, see the photographs.', claimId: own });
    await expect(claims.replyToComplaint(rival.manager.id, complaint.id, 'Not ours')).rejects.toThrow(/not found/);
    await claims.replyToComplaint(insurer.manager.id, complaint.id, 'We will look again.');
    await claims.resolveComplaint(admin.id, complaint.id, 'The insurer is reviewing it again.');
    expect((await claims.getForUser(farmer.id, own)).status).toBe('REJECTED'); // closing a complaint changes no decision
    await claims.reopen(insurer.manager.id, own, 'New photographs received.');
    expect(await claims.getForUser(farmer.id, own)).toMatchObject({ status: 'UNDER_REVIEW', approvedAmount: null });
    await claims.withdraw(farmer.id, own, 'Goods were found');
  });

  it('a suspended insurer takes no new business but must finish what it owes', async () => {
    const q = await quoted(); const id = await active();
    await inst.adminDecide(admin.id, insurer.id, { action: 'SUSPEND', note: 'Licence under review' });
    try {
      expect((await products.listPublic()).products.some((p: any) => p.id === product.id)).toBe(false);
      await expect(quotes.select(farmer.id, q.quotes[0].id, { quotedAt: q.quotes[0].quotedAt, platformFee: 0, acceptTerms: true })).rejects.toThrow(/cannot take new/);
      await expect(products.setStatus(insurer.manager.id, product.id, 'ACTIVE')).rejects.toThrow(/suspended/);
      const c = await claims.submit(farmer.id, id, claim());
      await expect(claims.review(insurer.preparer.id, c.id)).resolves.toMatchObject({ status: 'UNDER_REVIEW' });
    } finally { await inst.adminDecide(admin.id, insurer.id, { action: 'REINSTATE' }); }
  });

  it('transport cover must start before the goods leave; both ends of the trade may ask, but only one can insure', async () => {
    const tp = await products.create(insurer.manager.id, terms({ category: 'TRANSPORT', name: 'Transit', risks: ['VEHICLE_ACCIDENT'], commodities: [] })); await products.setStatus(insurer.manager.id, tp.id, 'ACTIVE');
    const booking = (over: any = {}) => prisma.transportRequest.create({ data: { requestNumber: `TRQ-${uniq()}`, requesterId: farmer.id, pickupLocation: 'Store 1', pickupCity: 'Lahore', deliveryLocation: 'Dock 2', deliveryCity: 'Karachi', commodity: 'Rice', cargoWeightTons: 10, status: 'BOOKED', ...over } });
    const t = await booking();
    const over = { category: 'TRANSPORT', risks: ['VEHICLE_ACCIDENT'], productIds: [tp.id], coverTo: inDays(9) };
    await expect(quotes.create(farmer.id, ask((await booking({ status: 'REQUESTED' })).id, over))).rejects.toThrow(/Agree the price/);
    await expect(quotes.create(farmer.id, ask((await booking({ status: 'IN_TRANSIT', pickedUpAt: new Date() })).id, over))).rejects.toThrow(/already left/);
    await expect(quotes.create(farmer.id, ask(t.id, { ...over, quantityTons: 11 }))).rejects.toThrow(/10 tons/);
    const id = await applied(t.id, over, { coverTo: inDays(9) });
    expect(await policies.getForInsurer(insurer.preparer.id, id)).toMatchObject({ subject: { origin: 'Store 1, Lahore' }, records: { status: 'BOOKED' } });
    await policies.accept(insurer.approver.id, id, { paymentDueBy: inDays(3) });
    await prisma.transportRequest.update({ where: { id: t.id }, data: { status: 'PICKED_UP', pickedUpAt: new Date() } });
    await expect(pay(id)).rejects.toThrow(/already left/);
  });

  it('crop cover: plot, season, area and declared-area events', async () => {
    const cp = await products.create(insurer.manager.id, terms({ category: 'CROP', name: 'Crop', risks: ['FLOOD', 'HAIL'], commodities: ['Wheat'], seasons: ['RABI'], regions: ['Punjab'], areaTrigger: 'A tehsil declared calamity-hit by the province.' })); await products.setStatus(insurer.manager.id, cp.id, 'ACTIVE');
    const [plot] = await subjects.addPlot(farmer.id, { name: 'North field', areaAcres: 12.5, city: 'Okara', province: 'Punjab', tenure: 'OWNED' });
    const over = (x: any = {}) => ({ category: 'CROP', commodity: 'Wheat', risks: ['HAIL'], productIds: [cp.id], details: { season: 'RABI', areaAcres: 10, ...x } });
    await expect(quotes.create(farmer.id, ask(plot.id, over({ areaAcres: 13 })))).rejects.toThrow(/12.5 acres/);
    await expect(quotes.create(farmer.id, ask(plot.id, over({ season: 'KHARIF' })))).rejects.toThrow(/season/);
    const id = await paid(await applied(plot.id, over())); await issue(id);
    await expect(quotes.create(farmer.id, ask(plot.id, over()))).rejects.toThrow(/cannot be insured twice/);
    await expect(subjects.changePlot(farmer.id, plot.id, { isActive: false })).rejects.toThrow(/on a policy/);
    await expect(claims.submit(farmer.id, id, claim({ basis: 'AREA_EVENT', incidentType: 'FLOOD' }))).resolves.toMatchObject({ basis: 'AREA_EVENT' });
  });

  it('a loan that requires insurance: linked policy, disbursement, cancellation alert and replacement', async () => {
    await svc.settings.setEloanEnabled(true, admin.id);
    const bank = await institution('BANK', 'Test Bank');
    const lp = await loanProducts.create(bank.manager.id, { name: 'Storage finance', structure: 'CONVENTIONAL', eligibleRoles: ['FARMER'], eligibleCommodities: ['Rice'], minAmount: 10000, maxAmount: 5_000_000, financingPct: 60, minTenureMonths: 1, maxTenureMonths: 12, annualRatePct: 12, repaymentType: 'BULLET', insuranceRequired: true } as any);
    await loanProducts.setStatus(bank.manager.id, lp.id, 'ACTIVE');
    const receiptId = await stored();
    const as = { id: farmer.id, role: 'FARMER' };
    const d = await apps.createDraft(as, { productId: lp.id, receiptId, requestedAmount: 300_000, requestedTenureMonths: 1, purpose: 'Next season inputs' } as any);
    await apps.submit(as, d.id, { declaration: true, kycConsent: true } as any);
    await apps.approve(bank.approver.id, d.id, { approvedAmount: 300_000, approvedTenureMonths: 1, annualRatePct: 12, processingFee: 0, validUntil: inDays(0) } as any);
    const doc: any = await apps.addBankDocument(bank.preparer.id, d.id, { label: 'Agreement', kind: 'AGREEMENT' } as any, file());
    const a: any = await apps.acceptAgreement(farmer.id, d.id, { agreementDocumentId: doc.id, accept: true });
    await pledges.acknowledge(operator.id, a.pledge.id);
    const send = (over: any = {}) => loans.prepareDisbursement(bank.preparer.id, a.loan.id, { date: inDays(0), reference: 'TT-55', method: 'Transfer', ...over });
    await expect(send()).rejects.toThrow(/requires insurance/);
    await expect(send({ insuranceReference: 'OUT-1' })).rejects.toThrow(/date this insurance policy ends/);
    await expect(send({ insuranceReference: 'OUT-1', insuranceValidUntil: inDays(5) })).rejects.toThrow(/before the last repayment/);
    const id = await applied(receiptId);
    await expect(send({ insurancePolicyId: id })).rejects.toThrow(/not linked/);
    await expect(policies.linkLoan(stranger.id, id, d.id)).rejects.toThrow(/not found/);
    await policies.linkLoan(farmer.id, id, d.id);
    await expect(send({ insurancePolicyId: id })).rejects.toThrow(/must issue it first/);
    await paid(id); await issue(id);
    const l: any = await send({ insurancePolicyId: id });
    expect(l).toMatchObject({ insurancePolicyId: id, insuranceMissing: false, insurancePolicies: [{ id, status: 'ACTIVE' }] });
    expect(JSON.stringify(l.insurancePolicies)).not.toMatch(/premium|total/);
    await loans.confirmDisbursement(bank.approver.id, a.loan.id, { preparedAt: l.disbursementPreparedAt });
    await policies.cancelByInsurer(insurer.approver.id, id, { note: 'False information given' });
    expect(await loans.getForBank(bank.preparer.id, a.loan.id)).toMatchObject({ status: 'ACTIVE', insuranceMissing: true }); // alerted, not changed
    await reminders.insurance(); await reminders.insurance();
    const told = await prisma.notification.findMany({ where: { title: 'Loan insurance was cancelled', userId: { in: [farmer.id, bank.manager.id] } } });
    expect(told).toHaveLength(2); // once each
    await loans.updateInsurance(bank.preparer.id, a.loan.id, { insuranceReference: 'OUT-2', insuranceValidUntil: inDays(90) });
    expect(await loans.getForBorrower(farmer.id, a.loan.id)).toMatchObject({ insuranceReference: 'OUT-2', insuranceMissing: false });
  });

  it('the database itself refuses cover without payment and policy, changed terms and rewritten history', async () => {
    const id = await applied();
    const set = (data: any) => prisma.insurancePolicy.update({ where: { id }, data });
    await expect(set({ status: 'ACTIVE' })).rejects.toThrow(/active_needs_policy/);
    await expect(set({ premium: 1 })).rejects.toThrow(/cannot be changed|amounts/);
    await expect(set({ sumInsured: 1 })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.insuranceEvent.deleteMany({ where: { policyId: id } })).rejects.toThrow(/permanent/);
    await paid(id); await issue(id);
    await expect(set({ coverTo: new Date() })).rejects.toThrow(/issued policy cannot be changed/);
    await expect(set({ policyNumber: 'OTHER' })).rejects.toThrow(/issued policy cannot be changed/);
    await expect(prisma.insurancePayment.updateMany({ where: { policyId: id }, data: { amount: 1 } })).rejects.toThrow(/cannot be changed/);
    const c = await claims.submit(farmer.id, id, claim());
    await expect(prisma.insuranceClaim.update({ where: { id: c.id }, data: { status: 'APPROVED' } })).rejects.toThrow(/decision_complete/);
    await expect(prisma.insuranceClaim.update({ where: { id: c.id }, data: { estimatedLoss: 1 } })).rejects.toThrow(/cannot be changed/);
  });
});
