/**
 * HTTP behaviour that depends on NestJS and Express rather than on our own
 * code, so a package upgrade could change it without any other test noticing.
 * Boots the real AppModule; only the database and the sign-in guards are faked.
 */
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.JWT_SECRET = 'test-jwt-secret-123456789012345678901234567890';

import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuctionLiveService } from '../auctions/auction-live.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { KycAuthGuard } from '../common/guards/kyc-auth.guard';

describe('HTTP behaviour provided by the framework', () => {
  let app: INestApplication;
  let base: string;
  const findMany = jest.fn().mockResolvedValue([]);
  const closed: string[] = [];

  beforeAll(async () => {
    const model = new Proxy({}, { get: (_t, m) => (m === 'findMany' ? findMany : async () => (m === 'count' ? 0 : null)) });
    const prisma = new Proxy({}, {
      get: (_t, p) => {
        if (p === 'onModuleDestroy') return async () => { closed.push('database'); };
        if (p === 'then' || p === 'onModuleInit') return undefined;
        if (p === '$transaction') return (x: any) => Promise.all(x);
        if (typeof p === 'string' && p.startsWith('$')) return async () => [];
        return model;
      },
    });
    const allow = { canActivate: (c: any) => { c.switchToHttp().getRequest().user = { id: 'u1', role: 'ADMIN' }; return true; } };
    const ref = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideGuard(JwtAuthGuard).useValue(allow)
      .overrideGuard(KycAuthGuard).useValue(allow)
      .overrideGuard(RolesGuard).useValue({ canActivate: () => true })
      .compile();
    app = ref.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const live = app.get(AuctionLiveService);
    const stop = live.onModuleDestroy.bind(live);
    live.onModuleDestroy = () => { closed.push('live auctions'); stop(); };
  }, 60_000);

  it('refuses a request without a body instead of crashing', async () => {
    expect((await fetch(`${base}/auth/login`, { method: 'POST' })).status).toBe(400);
  });

  it('applies a plain filter but never turns brackets into a database operator', async () => {
    findMany.mockClear();
    await fetch(`${base}/users/admin/list?kycStatus=APPROVED`);
    expect(findMany.mock.calls[0][0].where.kycStatus).toBe('APPROVED');
    findMany.mockClear();
    await fetch(`${base}/users/admin/list?kycStatus[not]=APPROVED`);
    expect(findMany).toHaveBeenCalled();
    expect(findMany.mock.calls[0][0].where.kycStatus).toBeUndefined();
  });

  it('answers 400 when a file is sent under an unknown field name', async () => {
    const form = new FormData();
    form.append('unknown', new Blob(['x']), 'a.jpg');
    expect((await fetch(`${base}/auth/kyc/submit`, { method: 'POST', body: form })).status).toBe(400);
  });

  it('answers 404 for a missing old upload', async () => {
    expect((await fetch(`${base}/uploads/none.jpg`)).status).toBe(404);
  });

  it('closes live auction streams before the database', async () => {
    await app.close();
    expect(closed).toEqual(['live auctions', 'database']);
  });
});
