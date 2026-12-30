/**
 * @Roles() takes plain strings, so a role that does not exist compiles and then
 * refuses everyone. Every role named on any route must be a real UserRole.
 */
import 'reflect-metadata';
import { UserRole } from '@prisma/client';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? controllerFiles(p) : p.endsWith('.controller.ts') ? [p] : [];
  });
}

it('every @Roles() name is a real UserRole', () => {
  const real = Object.values(UserRole) as string[];
  const bad: string[] = [];
  let checked = 0;
  for (const file of controllerFiles(join(__dirname, '..'))) {
    for (const Ctrl of Object.values<any>(require(file))) {
      if (typeof Ctrl !== 'function' || Reflect.getMetadata('path', Ctrl) === undefined) continue;
      const targets: Array<[string, any]> = [[Ctrl.name, Ctrl]];
      for (const key of Object.getOwnPropertyNames(Ctrl.prototype)) {
        if (typeof Ctrl.prototype[key] === 'function') targets.push([`${Ctrl.name}.${key}`, Ctrl.prototype[key]]);
      }
      for (const [name, target] of targets) {
        for (const role of (Reflect.getMetadata('roles', target) || []) as string[]) {
          checked++;
          if (!real.includes(role)) bad.push(`${name}: ${role}`);
        }
      }
    }
  }
  expect(checked).toBeGreaterThan(20); // the scan really found the routes
  expect(bad).toEqual([]);
});
