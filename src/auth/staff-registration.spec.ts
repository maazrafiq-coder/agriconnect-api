import { ForbiddenException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/auth.dto';
import { JwtStrategy } from './strategies/jwt.strategy';

/**
 * Nobody may become staff through the public API. Two independent layers:
 *   1. public registration refuses every role the sign-up form does not offer;
 *   2. an ADMIN / MODERATOR row that is not APPROVED can never hold a session,
 *      so role-only checks (RolesGuard and the inline ones in services) are safe.
 */
const STAFF = ['ADMIN', 'MODERATOR'];
const PUBLIC = ['FARMER', 'TRADER', 'MILLER', 'EXPORTER', 'BUYER', 'TRANSPORTER', 'WAREHOUSE', 'TESTING_AGENCY', 'BANK', 'INSURANCE'];
const UNAPPROVED = ['SUBMITTED', 'RECOMMENDED', 'INFO_REQUESTED', 'REJECTED'];
const unapprovedStaff = STAFF.flatMap((role) => UNAPPROVED.map((kycStatus) => [role, kycStatus]));

describe('public registration roles', () => {
  // Same options as main.ts
  const pipe = new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: false, transform: true, transformOptions: { enableImplicitConversion: true },
  });
  const validate = (role: any) =>
    pipe.transform({ email: 'new@example.com', password: 'password1', fullName: 'New User', role }, { type: 'body', metatype: RegisterDto });

  it.each(PUBLIC)('accepts %s', async (role) => {
    await expect(validate(role)).resolves.toMatchObject({ role });
  });

  it.each([...STAFF, 'INVESTOR', 'SELLER', 'admin', '', undefined, null, ['ADMIN']])('refuses %p', async (role) => {
    await expect(validate(role)).rejects.toMatchObject({ status: 400 });
  });
});

describe('staff accounts need approval before any session', () => {
  let prisma: any;
  let auth: AuthService;
  let strategy: JwtStrategy;
  let passwordHash: string;
  const config: any = { get: (k: string) => (k === 'JWT_SECRET' ? 's'.repeat(32) : undefined) };
  const user = (role: string, kycStatus: string) => ({ id: 'u1', email: 'staff@example.com', role, kycStatus, isActive: true, passwordHash });

  beforeAll(async () => { passwordHash = await bcrypt.hash('right', 4); });
  beforeEach(() => {
    prisma = {
      user: { findFirst: jest.fn(), findUnique: jest.fn() },
      refreshToken: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      auditLog: { create: jest.fn() },
    };
    auth = new (AuthService as any)(prisma, { sign: () => 'jwt' }, config);
    strategy = new JwtStrategy(config, prisma);
  });

  const login = (password = 'right') => auth.login({ identifier: 'staff@example.com', password } as any);
  const stored = (u: any) => ({ id: 'r1', userId: 'u1', isRevoked: false, rotatedAt: null, expiresAt: new Date(Date.now() + 1e6), user: u });

  it.each(unapprovedStaff)('%s with kycStatus %s cannot use a token, log in or refresh', async (role, kycStatus) => {
    const u = user(role, kycStatus);
    prisma.user.findUnique.mockResolvedValue(u);
    await expect(strategy.validate({ sub: 'u1' })).rejects.toThrow(UnauthorizedException);

    prisma.user.findFirst.mockResolvedValue(u);
    await expect(login()).rejects.toThrow(ForbiddenException);

    prisma.refreshToken.findUnique.mockResolvedValue(stored(u));
    await expect(auth.refreshToken('raw')).rejects.toThrow(UnauthorizedException);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1' }, data: { isRevoked: true, revokedAt: expect.any(Date) } });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it.each(STAFF)('an APPROVED %s is unaffected', async (role) => {
    const u = user(role, 'APPROVED');
    prisma.user.findUnique.mockResolvedValue(u);
    await expect(strategy.validate({ sub: 'u1' })).resolves.toMatchObject({ role, kycStatus: 'APPROVED' });
    prisma.user.findFirst.mockResolvedValue(u);
    await expect(login()).resolves.toMatchObject({ accessToken: 'jwt', limitedAccess: false });
    prisma.refreshToken.findUnique.mockResolvedValue(stored(u));
    await expect(auth.refreshToken('raw')).resolves.toMatchObject({ accessToken: 'jwt' });
  });

  it.each(UNAPPROVED)('a %s buyer keeps the existing limited session', async (kycStatus) => {
    const u = user('BUYER', kycStatus);
    prisma.user.findUnique.mockResolvedValue(u);
    await expect(strategy.validate({ sub: 'u1' })).resolves.toMatchObject({ role: 'BUYER', kycStatus });
    prisma.user.findFirst.mockResolvedValue(u);
    await expect(login()).resolves.toMatchObject({ limitedAccess: true });
  });

  it('does not reveal the pending staff account to someone with the wrong password', async () => {
    prisma.user.findFirst.mockResolvedValue(user('ADMIN', 'SUBMITTED'));
    await expect(login('wrong')).rejects.toThrow('Invalid credentials');
  });
});
