// Access rules on the CMS routes, read from the decorators themselves: the admin routes are ADMIN-only behind
// the JWT + roles guards (moderators excluded), and the public routes carry no guard but are cache-limited.
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../common/utils/audit.util', () => ({ recordAudit: jest.fn() }));
import 'reflect-metadata';
import { PublicCmsController, CmsAdminController } from './cms.controller';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';

const routes = (c: any) => Object.getOwnPropertyNames(c.prototype).filter(n => n !== 'constructor').map(n => ({
  name: n, method: Reflect.getMetadata('method', c.prototype[n]), path: Reflect.getMetadata('path', c.prototype[n]),
  headers: Reflect.getMetadata('__headers__', c.prototype[n]) as Array<{ name: string; value: string }> | undefined,
}));

describe('CMS controllers', () => {
  it('admin controller is guarded as a whole, for ADMIN only', () => {
    expect(Reflect.getMetadata('__guards__', CmsAdminController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata('roles', CmsAdminController)).toEqual(['ADMIN']);
    expect(Reflect.getMetadata('path', CmsAdminController)).toBe('cms/admin');
    // no admin method opts out or widens the role
    for (const r of routes(CmsAdminController)) {
      expect(Reflect.getMetadata('__guards__', CmsAdminController.prototype[r.name])).toBeUndefined();
      expect(Reflect.getMetadata('roles', CmsAdminController.prototype[r.name])).toBeUndefined();
    }
  });
  it('exposes the planned admin routes and nothing that deletes', () => {
    const list = routes(CmsAdminController).map(r => `${r.method} ${r.path}`).sort();
    expect(list).toHaveLength(8);
    expect(list.some(x => /delete/i.test(x))).toBe(false);
  });
  it('public controller has no guards and only two read-only routes, both cache-limited', () => {
    expect(Reflect.getMetadata('__guards__', PublicCmsController)).toBeUndefined();
    const rs = routes(PublicCmsController);
    expect(rs.map(r => r.path).sort()).toEqual(['bundle', 'pages/:key']);
    for (const r of rs) {
      expect(Reflect.getMetadata('__guards__', PublicCmsController.prototype[r.name])).toBeUndefined();
      expect(r.method).toBe(0); // RequestMethod.GET
      expect(r.headers?.find(h => h.name === 'Cache-Control')?.value).toMatch(/public, max-age=60/);
    }
  });
});
