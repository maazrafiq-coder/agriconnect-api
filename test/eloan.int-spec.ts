/** eLoan against a real PostgreSQL: complete journeys, refusals and simultaneous requests. */
import { PrismaClient } from '@prisma/client';
import { InstitutionsService } from '../src/institutions/institutions.service';
import { LoanProductsService } from '../src/loans/loan-products.service';
import { LoanApplicationsService } from '../src/loans/loan-applications.service';
import { LoanPledgesService } from '../src/loans/loan-pledges.service';
import { LoansService } from '../src/loans/loans.service';
import { LoanRemindersService } from '../src/loans/loan-reminders.service';
import { addMonths, todayPk } from '../src/loans/loan-math.util';
import { buildServices, connect, describeDb, makeUser, makeWarehouse } from './helpers/integration';

const file = (name = 'doc.pdf') => ({ filename: `loan-documents/${Math.random()}.pdf`, originalname: name, mimetype: 'application/pdf', size: 1000 });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const ok = (r: PromiseSettledResult<any>[]) => r.filter((x) => x.status === 'fulfilled').length;
let counter = 0;

describeDb('eLoan (real database)', () => {
  let prisma: PrismaClient; let svc: ReturnType<typeof buildServices>;
  let inst: InstitutionsService, products: LoanProductsService, apps: LoanApplicationsService, pledges: LoanPledgesService, loans: LoansService, reminders: LoanRemindersService;
  let admin: any, operator: any, farmer: any, stranger: any, wh: any;
  let bank: { id: string; manager: any; approver: any; preparer: any }, rival: typeof bank;
  let product: any;
  const as = (u: any) => ({ id: u.id, role: u.role });

  async function makeBank(name: string) {
    const [manager, approver, preparer] = await Promise.all([1, 2, 3].map(() => makeUser(prisma, 'BANK' as any)));
    await inst.create(manager.id, 'BANK', {
      name, licenceNumber: `LIC-${Date.now()}-${++counter}`, licenceAuthority: 'Test regulator', licenceExpiresAt: iso(addMonths(new Date(), 12)), address: '1 Test Road', city: 'Lahore',
      contactName: 'Test', contactEmail: 'bank@example.test', contactPhone: '03000000000', offersConventional: true, offersIslamic: false,
    });
    await expect(inst.submit(manager.id)).rejects.toThrow(/Upload your licence/);
    const doc = await inst.addDocument(manager.id, { docType: 'Licence' }, file());
    await inst.submit(manager.id);
    const id = (await inst.mine(manager.id)).institution!.id;
    await expect(inst.adminDecide(admin.id, id, { action: 'APPROVE' })).rejects.toThrow(/accept at least the licence/);
    await inst.adminReviewDocument(admin.id, doc.id, { status: 'ACCEPTED' });
    await inst.adminDecide(admin.id, id, { action: 'APPROVE' });
    for (const [u, memberRole] of [[approver, 'APPROVER'], [preparer, 'PREPARER']] as const) {
      const { agriConnectSeq } = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      await inst.addMember(manager.id, { identifier: `AGC-${String(agriConnectSeq).padStart(6, '0')}`, memberRole });
    }
    return { id, manager, approver, preparer };
  }
  const terms = (over: any = {}) => ({
    name: 'Seasonal storage finance', structure: 'CONVENTIONAL', eligibleRoles: ['FARMER', 'TRADER'], eligibleCommodities: ['Rice'], minAmount: 10000, maxAmount: 5000000, financingPct: 60, minTenureMonths: 1, maxTenureMonths: 12,
    annualRatePct: 12, repaymentType: 'INSTALMENTS', instalmentEveryMonths: 3, processingFeeFixed: 1000, otherCharges: [{ label: 'Stamp duty', amount: 200 }], requiredDocuments: ['Land record'], ...over,
  }) as any;

  beforeAll(async () => {
    prisma = await connect(); svc = buildServices(prisma);
    const p = prisma as any;
    inst = new InstitutionsService(p, svc.storage, svc.notifications);
    products = new LoanProductsService(p, svc.settings, inst);
    apps = new LoanApplicationsService(p, svc.storage, svc.notifications, svc.settings, svc.stock, inst, products);
    pledges = new LoanPledgesService(p, svc.notifications, svc.stock, inst, apps);
    loans = new LoansService(p, svc.storage, svc.notifications, inst, apps, pledges);
    reminders = new LoanRemindersService(p, svc.notifications, inst, apps);
    [admin, operator, farmer, stranger] = await Promise.all([makeUser(prisma, 'ADMIN'), makeUser(prisma, 'WAREHOUSE'), makeUser(prisma, 'FARMER'), makeUser(prisma, 'FARMER')]);
    wh = await makeWarehouse(prisma, operator.id, { isVerified: true });
    await svc.settings.setCommodityPrice('Rice', 100000, admin.id);
    await svc.settings.setEloanEnabled(true, admin.id);
    bank = await makeBank('First Test Bank'); rival = await makeBank('Second Test Bank');
    product = await products.create(bank.manager.id, terms());
    await products.setStatus(bank.manager.id, product.id, 'ACTIVE');
  });
  afterAll(async () => { await svc.settings.setEloanEnabled(false, admin.id); await prisma.$disconnect(); });

  async function stored(tons = 10) {
    const { booking } = (await svc.warehouse.bookStorage(farmer.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: tons, entryDate: new Date().toISOString(), durationDays: 200 } as any)) as any;
    await svc.warehouse.acceptBooking(operator.id, booking.id);
    const receipt: any = await svc.warehouse.issueReceipt(operator.id, booking.id, {}, tons);
    return { bookingId: booking.id as string, receiptId: receipt.id as string };
  }
  const draft = (receiptId: string, over: any = {}) => apps.createDraft(as(farmer), { productId: product.id, receiptId, requestedAmount: 600000, requestedTenureMonths: 6, purpose: 'Next season inputs', ...over });
  const yes = { declaration: true, kycConsent: true };
  async function submitted(receiptId?: string) {
    const id = (receiptId ?? (await stored()).receiptId);
    const a = await draft(id);
    await apps.addBorrowerDocument(farmer.id, a.id, { label: 'land record' }, file());
    return apps.submit(as(farmer), a.id, yes);
  }
  const approval = (over: any = {}) => ({ approvedAmount: 500000, approvedTenureMonths: 6, annualRatePct: 12, processingFee: 1000, validUntil: iso(todayPk()), ...over });
  async function accepted() {
    const a = await submitted();
    await apps.approve(bank.approver.id, a.id, approval());
    const doc: any = await apps.addBankDocument(bank.preparer.id, a.id, { label: 'Agreement', kind: 'AGREEMENT' }, file('agreement.pdf'));
    return (await apps.acceptAgreement(farmer.id, a.id, { agreementDocumentId: doc.id, accept: true })) as any;
  }
  const disbursement = (over: any = {}) => ({ date: iso(todayPk()), reference: `TT-${++counter}`, method: 'Bank transfer', ...over });
  async function active() {
    const a = await accepted();
    await pledges.acknowledge(operator.id, a.pledge.id);
    const l = await loans.prepareDisbursement(bank.preparer.id, a.loan.id, disbursement());
    const loan = await loans.confirmDisbursement(bank.approver.id, a.loan.id, { preparedAt: l.disbursementPreparedAt });
    return { app: a, loan, id: a.loan.id as string, receiptId: a.receipt.id as string };
  }
  async function pay(loanId: string, amount: number) {
    const reference = `PAY-${++counter}`;
    const l = await loans.reportPayment(farmer.id, loanId, { amount, paidOn: iso(todayPk()), reference });
    return l.payments.find((p: any) => p.reference === reference).id as string;
  }

  it('a complete loan: apply, approve, accept, pledge, disburse, repay, settle, release', async () => {
    const { bookingId, receiptId } = await stored();
    const e = await apps.eligibility(as(farmer), { productId: product.id, receiptId });
    expect(e).toMatchObject({ eligible: true, collateralTons: 10, collateralValue: 1_000_000, eligibleAmount: 600_000 });
    const d = await draft(receiptId);
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(10); // a draft holds nothing
    await expect(apps.submit(as(farmer), d.id, yes)).rejects.toThrow(/Land record/);
    await apps.addBorrowerDocument(farmer.id, d.id, { label: 'Land record' }, file());
    await expect(apps.submit(as(farmer), d.id, { declaration: true, kycConsent: false })).rejects.toThrow(/both statements/);
    const a: any = await apps.submit(as(farmer), d.id, yes);
    expect(a.applicationNumber).toMatch(/^LAP-/);
    expect(a.pledge).toMatchObject({ status: 'HELD', quantityTons: 10 });
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId, 1)).rejects.toThrow(/on hold/);

    await apps.requestInfo(bank.preparer.id, a.id, 'Please add your lease');
    await apps.respond(farmer.id, a.id, 'Lease attached');
    await expect(apps.approve(bank.preparer.id, a.id, approval())).rejects.toThrow(/Only an approver/);
    await expect(apps.approve(bank.approver.id, a.id, approval({ approvedAmount: 600001 }))).rejects.toThrow(/cannot approve more/);
    await expect(apps.approve(bank.approver.id, a.id, approval({ bankPricePerTon: 80000 }))).rejects.toThrow(/most you can approve is ₨480,000/);
    await apps.approve(bank.approver.id, a.id, approval());
    await expect(apps.acceptAgreement(farmer.id, a.id, { agreementDocumentId: a.id, accept: true })).rejects.toThrow(/not uploaded/);
    const old: any = await apps.addBankDocument(bank.preparer.id, a.id, { label: 'Agreement', kind: 'AGREEMENT' }, file());
    const doc: any = await apps.addBankDocument(bank.preparer.id, a.id, { label: 'Agreement v2', kind: 'AGREEMENT' }, file());
    await expect(apps.acceptAgreement(farmer.id, a.id, { agreementDocumentId: old.id, accept: true })).rejects.toThrow(/newer agreement/);
    const signed: any = await apps.acceptAgreement(farmer.id, a.id, { agreementDocumentId: doc.id, accept: true });
    const id = signed.loan.id;
    expect(signed.loan.status).toBe('AWAITING_DISBURSEMENT');
    await expect(apps.withdraw(farmer.id, a.id)).rejects.toThrow(/Ask the bank/);

    await expect(loans.prepareDisbursement(bank.preparer.id, id, disbursement())).rejects.toThrow(/warehouse confirms/);
    await pledges.acknowledge(operator.id, signed.pledge.id);
    await expect(loans.prepareDisbursement(bank.preparer.id, id, disbursement({ date: iso(new Date(Date.now() + 3 * 86400000)) }))).rejects.toThrow(/future/);
    const p = await loans.prepareDisbursement(bank.approver.id, id, disbursement());
    await expect(loans.confirmDisbursement(bank.approver.id, id, { preparedAt: p.disbursementPreparedAt })).rejects.toThrow(/Someone else/);
    await expect(loans.confirmDisbursement(bank.preparer.id, id, { preparedAt: p.disbursementPreparedAt })).rejects.toThrow(/Only an approver/);
    expect(await loans.getForBorrower(farmer.id, id)).toMatchObject({ status: 'AWAITING_DISBURSEMENT', disbursementReference: null, schedule: [] });
    await loans.prepareDisbursement(bank.preparer.id, id, disbursement());
    await expect(loans.confirmDisbursement(bank.approver.id, id, { preparedAt: p.disbursementPreparedAt })).rejects.toThrow(/changed while/);
    const again = await loans.getForBank(bank.approver.id, id);
    const live = await loans.confirmDisbursement(bank.approver.id, id, { preparedAt: again.disbursementPreparedAt });
    // 500,000 at 12% in two quarterly instalments: 15,000 + 7,500 markup; 1,200 charges
    expect(live).toMatchObject({ status: 'ACTIVE', outstanding: { principal: 500000, markup: 22500, charges: 1200, total: 523700 }, nextPayment: { number: 1, amount: 266200 } });
    await loans.confirmReceipt(farmer.id, id);

    const pay1 = await pay(id, 266200);
    expect((await loans.getForBorrower(farmer.id, id)).outstanding.total).toBe(523700); // reporting changes nothing
    const after = await loans.verifyPayment(bank.approver.id, id, pay1, {});
    expect(after.outstanding.total).toBe(257500);
    expect(after.schedule.map((s: any) => s.status)).toEqual(['PAID', 'UPCOMING']);
    await expect(loans.prepareSettlement(bank.preparer.id, id, { reference: 'SET-1' })).rejects.toThrow(/257,500 is still outstanding/);
    const pay2 = await pay(id, 257500);
    await expect(loans.reportPayment(farmer.id, id, { amount: 1, paidOn: iso(todayPk()), reference: `pay-${counter}` })).rejects.toThrow(/already recorded/);
    await loans.verifyPayment(bank.manager.id, id, pay2, {});
    await loans.prepareSettlement(bank.approver.id, id, { reference: 'SET-1' });
    await expect(loans.confirmSettlement(bank.approver.id, id)).rejects.toThrow(/Someone else/);
    const done = await loans.confirmSettlement(bank.manager.id, id);
    expect(done.status).toBe('SETTLED');
    // settled is not released: the warehouse still has to confirm
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(0);
    const [mine] = (await pledges.listForWarehouse(operator.id)).filter((x) => x.id === signed.pledge.id);
    expect(JSON.stringify(mine)).not.toMatch(/500000|principal/i);
    const race = await Promise.allSettled([1, 2].map(() => pledges.acknowledgeRelease(operator.id, mine.id, mine.releases[0].id)));
    expect(ok(race)).toBe(1);
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(10);
    expect((await prisma.warehouseReceipt.findUnique({ where: { id: receiptId } }))?.status).toBe('ACTIVE');
    expect((await loans.statementUrl(as(farmer), id)).url).toBeTruthy();
    await svc.warehouse.requestGateOut(operator.id, bookingId);
    const dash = await loans.borrowerDashboard(farmer.id);
    expect(dash.totals).toMatchObject({ settled: 1, repaid: 523700, outstanding: 0 });
  });

  it('the same goods can never back two loans, even when submitted at the same moment', async () => {
    for (let i = 0; i < 4; i++) {
      const { receiptId, bookingId } = await stored();
      const ids = [(await draft(receiptId)).id, (await draft(receiptId)).id];
      for (const id of ids) await apps.addBorrowerDocument(farmer.id, id, { label: 'Land record' }, file());
      const r = await Promise.allSettled([...ids.map((id) => apps.submit(as(farmer), id, yes)), svc.warehouse.requestGateOut(operator.id, bookingId)]);
      expect(ok(r)).toBe(1);
      expect(await prisma.loanPledge.count({ where: { receiptId } })).toBeLessThanOrEqual(1);
    }
  });

  it('refuses ineligible applications', async () => {
    const { receiptId } = await stored();
    await expect(draft(receiptId, { requestedAmount: 600001 })).rejects.toThrow(/most you can request/);
    await expect(draft(receiptId, { requestedAmount: 9999 })).rejects.toThrow(/minimum/);
    await expect(draft(receiptId, { requestedTenureMonths: 13 })).rejects.toThrow(/between 1 and 12/);
    await expect(apps.eligibility(as(stranger), { productId: product.id, receiptId })).rejects.toThrow(/Receipt not found/);
    expect((await apps.eligibility({ id: farmer.id, role: 'EXPORTER' }, { productId: product.id, receiptId })).problems[0]).toMatch(/type of account/);
    const strict = await products.create(bank.manager.id, terms({ requiresEwr: true, requiresAccreditedWarehouse: true, eligibleCommodities: ['Wheat'] }));
    await expect(apps.eligibility(as(farmer), { productId: strict.id, receiptId })).rejects.toThrow(/no longer available/); // still a draft
    await products.setStatus(bank.manager.id, strict.id, 'ACTIVE');
    expect((await apps.eligibility(as(farmer), { productId: strict.id, receiptId })).problems).toHaveLength(3);
    await pledges.setEwrNumber(operator.id, receiptId, 'EWR-1');
    await pledges.setAccreditation(admin.id, wh.id, { accreditationNumber: 'ACC-1' });
    expect((await apps.eligibility(as(farmer), { productId: strict.id, receiptId })).problems).toHaveLength(1);
    await products.setStatus(bank.manager.id, strict.id, 'WITHDRAWN');
  });

  it('a product changed after the draft must be reviewed again; submitted terms stay as they were', async () => {
    const { receiptId } = await stored();
    const d = await draft(receiptId);
    await apps.addBorrowerDocument(farmer.id, d.id, { label: 'Land record' }, file());
    const other = await submitted();
    await products.update(bank.manager.id, product.id, terms({ annualRatePct: 15 }));
    await expect(apps.submit(as(farmer), d.id, yes)).rejects.toThrow(/changed this product/);
    expect((await apps.getForBank(bank.approver.id, other.id)).productSnapshot.annualRatePct).toBe(12);
    await products.update(bank.manager.id, product.id, terms());
  });

  it('rejecting, withdrawing and expiring free the goods at once', async () => {
    const free = async (a: any) => expect(+(await svc.stock.position(prisma, a.receipt.id)).available).toBe(10);
    const a = await submitted(); await apps.reject(bank.approver.id, a.id, 'Outside our area'); await free(a);
    const b = await submitted(); await apps.withdraw(farmer.id, b.id); await free(b);
    const c = await submitted(); await apps.approve(bank.approver.id, c.id, approval());
    await prisma.loanApplication.update({ where: { id: c.id }, data: { approvalValidUntil: new Date(Date.now() - 3 * 86400000) } });
    await apps.expireApprovals(); await free(c);
    expect((await apps.getForBorrower(farmer.id, c.id)).status).toBe('EXPIRED');
    const d = await submitted();
    const r = await Promise.allSettled([apps.approve(bank.approver.id, d.id, approval()), apps.reject(bank.manager.id, d.id, 'No longer offered')]);
    expect(ok(r)).toBe(1);
  });

  it('a cancelled loan frees the goods, and cannot be cancelled once disbursed', async () => {
    const a = await accepted();
    await expect(loans.cancel(bank.preparer.id, a.loan.id, 'Changed policy')).rejects.toThrow(/Only an approver/);
    await loans.cancel(bank.approver.id, a.loan.id, 'Changed policy');
    expect(+(await svc.stock.position(prisma, a.receipt.id)).available).toBe(10);
    const { id } = await active();
    await expect(loans.cancel(bank.approver.id, id, 'Too late now')).rejects.toThrow(/active/);
  });

  it('nobody else can see or touch a loan', async () => {
    const { app, id } = await active();
    await expect(apps.getForBorrower(stranger.id, app.id)).rejects.toThrow(/not found/);
    await expect(loans.getForBorrower(stranger.id, id)).rejects.toThrow(/not found/);
    await expect(loans.reportPayment(stranger.id, id, { amount: 1, paidOn: iso(todayPk()), reference: 'XXX' })).rejects.toThrow(/not found/);
    await expect(apps.getForBank(rival.manager.id, app.id)).rejects.toThrow(/not found/);
    await expect(apps.kyc(rival.manager.id, app.id)).rejects.toThrow(/not found/);
    await expect(loans.getForBank(rival.manager.id, id)).rejects.toThrow(/not found/);
    await expect(loans.addCharge(rival.manager.id, id, { amount: 1, reason: 'Not ours' })).rejects.toThrow(/not found/);
    await expect(loans.statementUrl(as(stranger), id)).rejects.toThrow(/Loan not found/);
    await expect(apps.documentUrl(stranger, app.id, app.documents[0].id)).rejects.toThrow(/not found/);
    await expect(apps.documentUrl(rival.manager, app.id, app.documents[0].id)).rejects.toThrow(/not found/);
    const otherOperator = await makeUser(prisma, 'WAREHOUSE');
    await expect(pledges.acknowledge(otherOperator.id, app.pledge.id)).rejects.toThrow(/not found/);
    await apps.kyc(bank.preparer.id, app.id);
    expect(await prisma.loanEvent.count({ where: { applicationId: app.id, type: 'KYC_VIEWED' } })).toBe(1);
  });

  it('payments: rejected, verified once, reversed, split by the bank', async () => {
    const { id } = await active();
    const bad = await pay(id, 1000);
    await loans.rejectPayment(bank.approver.id, id, bad, 'Not in our account');
    expect((await loans.getForBank(bank.approver.id, id)).outstanding.total).toBe(523700);
    await expect(pay(id, 523701)).rejects.toThrow(/more than the outstanding/);
    const good = await pay(id, 100000);
    const r = await Promise.allSettled([bank.approver, bank.manager].map((u) => loans.verifyPayment(u.id, id, good, { split: { principal: 100000, markup: 0, charges: 0 } })));
    expect(ok(r)).toBe(1);
    expect((await loans.getForBank(bank.approver.id, id)).outstanding).toMatchObject({ principal: 400000, total: 423700 });
    const rev = await Promise.allSettled([1, 2].map(() => loans.reversePayment(bank.approver.id, id, good, 'Cheque bounced')));
    expect(ok(rev)).toBe(1);
    expect((await loans.getForBank(bank.approver.id, id)).outstanding.total).toBe(523700);
    // recorded by the bank: still needs a second person
    const own = await loans.recordPayment(bank.approver.id, id, { amount: 5000, paidOn: iso(todayPk()), reference: 'COUNTER-1' });
    const entry = own.payments.find((p: any) => p.reference === 'COUNTER-1').id;
    await expect(loans.verifyPayment(bank.approver.id, id, entry, {})).rejects.toThrow(/Someone else/);
    await loans.verifyPayment(bank.manager.id, id, entry, {});
  });

  it('the same payment sent twice is recorded once', async () => {
    const { id } = await active();
    const dto = { amount: 500, paidOn: iso(todayPk()), reference: 'DOUBLE-1' };
    await Promise.all([1, 2].map(() => loans.reportPayment(farmer.id, id, dto, undefined, 'same-key-12345')));
    expect(await prisma.loanPayment.count({ where: { loanId: id } })).toBe(1);
  });

  it('charges and waivers move the balance and cancel a prepared settlement', async () => {
    const { id } = await active();
    await loans.addCharge(bank.approver.id, id, { amount: 300, reason: 'Late fee under clause 4' });
    await expect(loans.waive(bank.approver.id, id, { component: 'CHARGES', amount: 1501, reason: 'Goodwill gesture' })).rejects.toThrow(/Only ₨1,500/);
    await loans.verifyPayment(bank.approver.id, id, await pay(id, 524000), {});
    await loans.prepareSettlement(bank.preparer.id, id, { reference: 'SET-9' });
    await loans.addCharge(bank.approver.id, id, { amount: 50, reason: 'Missed courier fee' });
    await expect(loans.confirmSettlement(bank.manager.id, id)).rejects.toThrow(/prepare the settlement/);
    await loans.waive(bank.approver.id, id, { component: 'CHARGES', amount: 50, reason: 'Goodwill gesture' });
    await loans.prepareSettlement(bank.preparer.id, id, { reference: 'SET-10' });
    expect(ok(await Promise.allSettled([bank.manager, bank.approver].map((u) => loans.confirmSettlement(u.id, id))))).toBe(1);
  });

  it('part of the goods is released only while the rest covers the loan', async () => {
    const { id, app, receiptId } = await active();
    await expect(pledges.partialRelease(bank.preparer.id, id, { quantityTons: 1 })).rejects.toThrow(/Only an approver/);
    await expect(pledges.partialRelease(bank.approver.id, id, { quantityTons: 2 })).rejects.toThrow(/would cover/);
    await loans.verifyPayment(bank.approver.id, id, await pay(id, 300000), {}); // 223,700 left: 4 tons cover 240,000
    await expect(pledges.partialRelease(bank.approver.id, id, { quantityTons: 6.5 })).rejects.toThrow(/would cover/);
    const both = await Promise.allSettled([1, 2].map(() => pledges.partialRelease(bank.approver.id, id, { quantityTons: 6 })));
    expect(ok(both)).toBe(1);
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(0);
    const rel = (await prisma.loanStockRelease.findFirstOrThrow({ where: { pledgeId: app.pledge.id } })).id;
    await pledges.acknowledgeRelease(operator.id, app.pledge.id, rel);
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(6);
    // settle while nothing else is waiting: only the remaining 4 tons are released
    await loans.verifyPayment(bank.approver.id, id, await pay(id, 223700), {});
    await loans.prepareSettlement(bank.preparer.id, id, { reference: 'SET-11' });
    await loans.confirmSettlement(bank.manager.id, id);
    const last = await prisma.loanStockRelease.findFirstOrThrow({ where: { pledgeId: app.pledge.id, isFinal: true } });
    expect(+last.quantityTons).toBe(4);
    await pledges.acknowledgeRelease(operator.id, app.pledge.id, last.id);
    expect(+(await svc.stock.position(prisma, receiptId)).available).toBe(10);
    expect((await prisma.loanPledgeEvent.findMany({ where: { pledgeId: app.pledge.id } })).length).toBe(6);
  });

  it('the bank cannot charge more or lend longer than agreed', async () => {
    const a = await accepted();
    await pledges.acknowledge(operator.id, a.pledge.id);
    const start = todayPk();
    const row = (m: number, principal: number, markup: number, charges = 0) => ({ dueDate: iso(addMonths(start, m)), principal, markup, charges });
    const tryIt = (schedule: any[]) => loans.prepareDisbursement(bank.preparer.id, a.loan.id, disbursement({ schedule }));
    await expect(tryIt([row(6, 500000, 90000)])).rejects.toThrow(/more than the agreed 12%/);
    await expect(tryIt([row(6, 500000, 30000, 1201)])).rejects.toThrow(/borrower agreed/);
    await expect(tryIt([row(7, 500000, 30000)])).rejects.toThrow(/after the agreed 6 months/);
    await expect(tryIt([row(6, 499999, 30000)])).rejects.toThrow(/adds up/);
    expect((await tryIt([row(6, 500000, 30000, 1200)])).schedule).toHaveLength(1);
  });

  it('overdue: reminders are sent once, default needs something overdue', async () => {
    const { id } = await active();
    await expect(loans.setDefault(bank.approver.id, id, true, 'No contact')).rejects.toThrow(/Nothing is overdue/);
    // A schedule is frozen after disbursement, so an old loan is made by switching that rule off for this one row.
    const [first] = await prisma.loanScheduleItem.findMany({ where: { loanId: id }, orderBy: { number: 'asc' } });
    await prisma.$transaction([
      prisma.$executeRawUnsafe('ALTER TABLE "loan_schedule_items" DISABLE TRIGGER loan_schedule_frozen_trg'),
      prisma.loanScheduleItem.update({ where: { id: first.id }, data: { dueDate: new Date(+todayPk() - 5 * 86400000) } }),
      prisma.$executeRawUnsafe('ALTER TABLE "loan_schedule_items" ENABLE TRIGGER loan_schedule_frozen_trg'),
    ]);
    const l = await loans.getForBorrower(farmer.id, id);
    expect(l).toMatchObject({ overdueDays: 5, overdueAmount: 266200 });
    const sent = await Promise.all([reminders.repayments(), reminders.repayments()]);
    expect(sent[0] + sent[1]).toBe(1);
    await loans.setDefault(bank.approver.id, id, true, 'No contact for 5 days');
    await expect(pledges.partialRelease(bank.approver.id, id, { quantityTons: 1 })).rejects.toThrow(/in default/);
    await loans.setDefault(bank.approver.id, id, false, 'Paid at the branch');
  });

  it('a suspended bank takes no new business but can finish existing loans', async () => {
    const { id } = await active(); const waiting = await submitted();
    const paid = await pay(id, 1000);
    await inst.adminDecide(admin.id, bank.id, { action: 'SUSPEND', note: 'Licence query' });
    try {
      expect((await products.listPublic()).products.some((p: any) => p.institutionId === bank.id)).toBe(false);
      await expect(apps.approve(bank.approver.id, waiting.id, approval())).rejects.toThrow(/suspended/);
      await expect(products.create(bank.manager.id, terms())).rejects.toThrow(/suspended/);
      await loans.verifyPayment(bank.approver.id, id, paid, {});
      await apps.reject(bank.approver.id, waiting.id, 'Bank suspended');
    } finally { await inst.adminDecide(admin.id, bank.id, { action: 'REINSTATE' }); }
  });

  it('institution staff: no poaching, no probing, always one manager', async () => {
    const { agriConnectSeq } = await prisma.user.findUniqueOrThrow({ where: { id: rival.approver.id } });
    const same = /cannot be added/;
    await expect(inst.addMember(bank.manager.id, { identifier: `AGC-${agriConnectSeq}`, memberRole: 'PREPARER' })).rejects.toThrow(same);
    await expect(inst.addMember(bank.manager.id, { identifier: 'nobody@example.test', memberRole: 'PREPARER' })).rejects.toThrow(same);
    await expect(inst.addMember(bank.approver.id, { identifier: 'x@example.test', memberRole: 'PREPARER' })).rejects.toThrow(/Only a manager/);
    const m = (await inst.mine(rival.manager.id)).institution!.members;
    await expect(inst.updateMember(rival.manager.id, m.find((x: any) => x.memberRole === 'MANAGER').id, { isActive: false })).rejects.toThrow(/at least one active manager/);
    await inst.updateMember(rival.manager.id, m.find((x: any) => x.memberRole === 'APPROVER').id, { isActive: false });
    await expect(loans.listForBank(rival.approver.id)).rejects.toThrow(/not an active member/);
  });

  it('disputes go to AgriConnect, which records an outcome without touching the loan', async () => {
    const { id } = await active();
    await loans.raiseDispute(as(farmer), id, { subject: 'Money not received', description: 'Nothing has arrived in my account.' });
    const d = (await loans.adminOverview()).disputes.find((x: any) => x.loan.id === id)!;
    await loans.resolveDispute(admin.id, d.id, 'Bank confirmed the transfer; borrower agrees.');
    await expect(loans.resolveDispute(admin.id, d.id, 'Again')).rejects.toThrow(/already resolved/);
    expect((await loans.getForBorrower(farmer.id, id)).outstanding.total).toBe(523700);
  });

  it('the database itself refuses changes to agreed terms, ledger and history', async () => {
    const { id, app } = await active();
    const entry = await prisma.loanLedgerEntry.findFirstOrThrow({ where: { loanId: id } });
    await expect(prisma.loanLedgerEntry.update({ where: { id: entry.id }, data: { amount: 1 } })).rejects.toThrow(/permanent/);
    await expect(prisma.loan.update({ where: { id }, data: { principal: 1 } })).rejects.toThrow(/principal cannot/);
    await expect(prisma.loan.update({ where: { id }, data: { disbursementReference: 'X' } })).rejects.toThrow(/confirmed disbursement/);
    await expect(prisma.loanScheduleItem.deleteMany({ where: { loanId: id } })).rejects.toThrow(/frozen/);
    await expect(prisma.loanApplication.update({ where: { id: app.id }, data: { approvedAmount: 1 } })).rejects.toThrow(/approved loan terms/);
    await expect(prisma.loanEvent.deleteMany({ where: { applicationId: app.id } })).rejects.toThrow(/permanent/);
  });
});
