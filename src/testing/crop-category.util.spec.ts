import { cropCategoryFor } from './crop-category.util';

describe('cropCategoryFor', () => {
  it('maps paddy and rice-like category slugs onto the Rice crop', () => {
    expect(cropCategoryFor('paddy')).toBe('rice');
    expect(cropCategoryFor(' Paddy ')).toBe('rice');
    expect(cropCategoryFor('rice-paddy')).toBe('rice');
  });
  it('treats any listing with rice details as rice, whatever its category slug', () => {
    expect(cropCategoryFor('basmati-rice-1509', true)).toBe('rice');
    expect(cropCategoryFor(null, true)).toBe('rice');
  });
  it('leaves other categories alone and returns null when there is none', () => {
    expect(cropCategoryFor('wheat')).toBe('wheat');
    expect(cropCategoryFor('oil-seeds')).toBe('oil-seeds');
    expect(cropCategoryFor('')).toBeNull();
    expect(cropCategoryFor(undefined)).toBeNull();
  });
});
