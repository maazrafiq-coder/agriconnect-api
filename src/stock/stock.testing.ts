// Test helper: a StockService stand-in for specs that mock the database.
// The real rules are tested against PostgreSQL in test/stock-ledger.int-spec.ts.
import { Prisma } from '@prisma/client';

export const stockStub = (over: { balance?: number; held?: number; legacyLien?: boolean } = {}) => {
  const D = (n: number) => new Prisma.Decimal(n);
  const balance = over.balance ?? 50;
  const held = over.held ?? 0;
  const pos = { receiptId: 'r-1', received: D(50), balance: D(balance), held: D(held), available: D(over.legacyLien ? 0 : Math.max(balance - held, 0)), legacyLien: !!over.legacyLien, consistent: true };
  return {
    lock: jest.fn().mockResolvedValue(pos), position: jest.fn().mockResolvedValue(pos),
    hold: jest.fn().mockResolvedValue({ id: 'hold-1' }), release: jest.fn().mockResolvedValue(true), consume: jest.fn().mockResolvedValue({ id: 'hold-1' }),
    recordReceived: jest.fn().mockResolvedValue({}), liveSales: jest.fn().mockResolvedValue({ listings: 0, orders: 0 }), assertListable: jest.fn().mockResolvedValue(undefined),
    holdForAuction: jest.fn().mockResolvedValue({ id: 'hold-1' }), moveHold: jest.fn().mockResolvedValue({ id: 'hold-1' }),
  };
};
