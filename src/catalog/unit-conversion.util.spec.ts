import { canConvert, convertPricePerUnit, convertQuantity, isConvertible, quantityRatio, UnitConversionError, validateFactor } from './unit-conversion.util';

const kg = { name: 'Kg', dimension: 'WEIGHT', factorToBase: 1, isBase: true };
const maund = { name: 'Maund', dimension: 'WEIGHT', factorToBase: '40.0000000000' }; // Decimal-like string from Prisma
const ton = { name: 'Ton', dimension: 'WEIGHT', factorToBase: 1000 };
const bale = { name: 'Bales', dimension: null, factorToBase: null };
const litre = { name: 'Litre', dimension: 'VOLUME', factorToBase: 1, isBase: true };

describe('unit conversion maths (Milestone 2A)', () => {
  it('the brief example: 10,000 Kg @ Rs 400/Kg = 250 Maunds @ Rs 16,000/Maund', () => {
    expect(convertQuantity(10000, kg, maund)).toBe(250);
    expect(convertPricePerUnit(400, kg, maund)).toBe(16000);
  });

  it('Kg <-> Metric Ton and Maund <-> Kg', () => {
    expect(convertQuantity(2500, kg, ton)).toBe(2.5);
    expect(convertQuantity(3, ton, kg)).toBe(3000);
    expect(convertQuantity(2, maund, kg)).toBe(80);
    expect(convertPricePerUnit(16000, maund, kg)).toBe(400);
  });

  it('uses the factor stored by the administrator, not a hardcoded Maund', () => {
    const regional = { ...maund, factorToBase: '37.3242000000' };
    expect(convertQuantity(373.242, kg, regional)).toBe(10);
    expect(convertQuantity(10, kg, maund)).toBe(0.25);
  });

  it('round-trips (A -> B -> A) and is consistent through any third unit', () => {
    const q = 1234.5;
    expect(convertQuantity(convertQuantity(q, kg, maund, 10), maund, kg, 10)).toBeCloseTo(q, 6);
    const viaTon = convertQuantity(convertQuantity(q, maund, ton, 10), ton, kg, 10);
    expect(viaTon).toBeCloseTo(convertQuantity(q, maund, kg, 10), 6);
  });

  it('price x quantity (the order value) is unchanged by the unit', () => {
    const inKg = 10000 * 400;
    const inMaund = convertQuantity(10000, kg, maund) * convertPricePerUnit(400, kg, maund);
    expect(inMaund).toBeCloseTo(inKg, 4);
  });

  it('refuses unconfigured units and different dimensions with a clear error', () => {
    expect(isConvertible(bale)).toBe(false);
    expect(() => convertQuantity(1, bale, kg)).toThrow(UnitConversionError);
    expect(() => convertQuantity(1, kg, bale)).toThrow(/no conversion configured/);
    expect(() => quantityRatio(kg, litre)).toThrow(/Cannot convert/);
    expect(canConvert(kg, litre)).toBe(false);
    expect(canConvert(kg, maund)).toBe(true);
  });

  it('validates factors an admin may enter', () => {
    expect(validateFactor(40)).toBeNull();
    expect(validateFactor(0)).toMatch(/greater than zero/);
    expect(validateFactor(-3)).toMatch(/greater than zero/);
    expect(validateFactor(NaN)).toMatch(/number/);
    expect(validateFactor(1e12)).toMatch(/between/);
  });
});
