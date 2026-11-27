// Idiomas: cada texto existe en español e inglés, con las mismas variables {…}. Mismo test en todos los add-ons.
import { describe, expect, it } from 'vitest';

await import('../i18n.js');
await import('../strings.js');
const I = globalThis.I18N;
const vars = (v) => (typeof v === 'function' ? '' : [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(','));

describe('Siete idiomas', () => {
  it('los siete idiomas tienen las mismas claves', () => {
    expect(I.LANGS).toEqual(['es', 'en', 'ca', 'fr', 'de', 'it', 'pt']);
    for (const l of I.LANGS) expect(Object.keys(I.dict[l]).sort(), l).toEqual(Object.keys(I.dict.es).sort());
    expect(Object.keys(I.dict.es).length).toBeGreaterThan(0);
  });

  it('cada texto usa las mismas variables en todos los idiomas y ninguno está vacío', () => {
    for (const k of Object.keys(I.dict.es)) {
      for (const l of I.LANGS) expect(vars(I.dict[l][k]), `${l}.${k}`).toBe(vars(I.dict.es[k]));
      for (const l of I.LANGS) if (typeof I.dict[l][k] !== 'function') expect(String(I.dict[l][k]).trim(), `${l}.${k}`).not.toBe('');
    }
  });

  it('cambia de idioma, sustituye variables y vuelve', () => {
    const k = Object.keys(I.dict.es)[0];
    I.set('en');
    expect(I.lang).toBe('en');
    expect(I.t(k)).toBe(typeof I.dict.en[k] === 'function' ? I.dict.en[k]({}) : I.dict.en[k]);
    I.set('es');
    expect(I.t('una clave que no existe')).toBe('una clave que no existe');
  });
});
