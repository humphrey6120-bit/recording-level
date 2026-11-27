// i18n: siete idiomas, uno cada vez, elegido en un desplegable. Los textos van en strings.js como
// I18N.add({ es: {...}, en: {...}, ca: {...}, fr: {...}, de: {...}, it: {...}, pt: {...} }).
// Si falta un texto en un idioma, cae al inglés y luego al español.
//
// - I18N.t('clave', { nombre: valor }) devuelve el texto en el idioma actual, con {nombre} sustituido.
//   Un valor del diccionario también puede ser una función (params) => texto, para plurales.
// - El idioma se recuerda en localStorage; la primera vez se toma del idioma del sistema.
// - En el HTML: data-i18n="clave" (texto), data-i18n-html (con <b>…, solo textos propios),
//   data-i18n-title (title), data-i18n-ph (placeholder).
// - I18N.select(elemento <select>) llena el desplegable de idiomas y lo mantiene al día.

const I18N = {
  LANGS: ['es', 'en', 'ca', 'fr', 'de', 'it', 'pt'],
  /** Nombre de cada idioma en su propio idioma. */
  NAMES: { es: 'Español', en: 'English', ca: 'Català', fr: 'Français', de: 'Deutsch', it: 'Italiano', pt: 'Português' },
  lang: 'es',
  dict: { es: {}, en: {}, ca: {}, fr: {}, de: {}, it: {}, pt: {} },
  key: 'addon',
  listeners: [],

  add(strings) {
    for (const l of I18N.LANGS) Object.assign(I18N.dict[l], strings[l] ?? {});
  },

  /** Elige el idioma: el guardado, o el del sistema si es uno de los siete, o inglés. */
  init(storageKey) {
    I18N.key = storageKey;
    let saved;
    try { saved = localStorage.getItem(`${storageKey}.lang`); } catch {}
    const sys = (globalThis.navigator?.language ?? 'es').toLowerCase().slice(0, 2);
    I18N.lang = I18N.LANGS.includes(saved) ? saved : I18N.LANGS.includes(sys) ? sys : 'en';
    return I18N.lang;
  },

  t(k, params = {}) {
    let v = I18N.dict[I18N.lang]?.[k] ?? I18N.dict.en[k] ?? I18N.dict.es[k];
    if (v === undefined) return k;
    if (typeof v === 'function') v = v(params);
    return String(v).replace(/\{(\w+)\}/g, (m, n) => (params[n] !== undefined ? String(params[n]) : m));
  },

  set(lang) {
    if (!I18N.LANGS.includes(lang) || lang === I18N.lang) return;
    I18N.lang = lang;
    try { localStorage.setItem(`${I18N.key}.lang`, lang); } catch {}
    if (globalThis.document) I18N.apply();
    for (const cb of I18N.listeners) cb(lang);
  },

  onChange(cb) {
    I18N.listeners.push(cb);
  },

  /** Traduce los textos fijos del HTML. */
  apply(root = globalThis.document) {
    if (!root) return;
    root.documentElement && (root.documentElement.lang = I18N.lang);
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = I18N.t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = I18N.t(el.dataset.i18nHtml); // solo textos propios de strings.js
    for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = I18N.t(el.dataset.i18nTitle);
    for (const el of root.querySelectorAll('[data-i18n-ph]')) el.placeholder = I18N.t(el.dataset.i18nPh);
  },

  /** Desplegable de idiomas: lo llena y lo mantiene al día. */
  select(sel) {
    sel.innerHTML = '';
    for (const l of I18N.LANGS) {
      const o = document.createElement('option');
      o.value = l;
      o.textContent = I18N.NAMES[l];
      sel.appendChild(o);
    }
    sel.value = I18N.lang;
    sel.onchange = () => I18N.set(sel.value);
    I18N.onChange(() => { sel.value = I18N.lang; });
  },

  /** Pestañas de idioma dentro de `el` (ya no se usa: con siete idiomas va el desplegable). */
  switcher(el) {
    el.classList.add('lang-switch');
    el.setAttribute('role', 'tablist');
    const paint = () => {
      el.innerHTML = '';
      for (const l of I18N.LANGS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = I18N.NAMES[l] ?? l.toUpperCase();
        b.setAttribute('role', 'tab');
        b.className = l === I18N.lang ? 'on' : '';
        b.setAttribute('aria-pressed', String(l === I18N.lang));
        b.onclick = () => I18N.set(l);
        el.appendChild(b);
      }
    };
    paint();
    I18N.onChange(paint);
  },
};

globalThis.I18N = I18N;
