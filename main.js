// Recording Level (antes «Ganancia»): una fila por pista de audio y un knob con la ganancia del previo. La lógica está en logic.js.
//
// - El knob rojo muestra la ganancia del previo de la Apollo de la pista seleccionada, leída de
//   LUNA. Al girar la rueda de la Apollo, se selecciona sola la pista de ese canal.
// - Cada tira muestra en directo el medidor de su pista (convertido a dBFS con la tabla medida),
//   su fuente (micro, Hi-Z o línea), su resultado y su trim.
// - "Medir" mide a la vez todas las tiras con MEDIR activado: activa su escucha de entrada,
//   mide N segundos, la deja como estaba y pide consejo al asistente para cada una.
// - Al pulsar una tira, abajo se ve el consejo completo y los botones del trim.
// - Guarda cada "desuscribir" y los suelta al quitar una tira o cambiar de sesión.

const $ = (id) => document.getElementById(id);
const L = AddOnLogic;
const t = (k, p) => I18N.t(k, p);
/** El objetivo elegido en el desplegable (picos o media). */
const target = () => L.TARGETS.find((x) => x.id === $('target')?.value) ?? L.TARGETS[0];
let statusFn = () => t('connecting'); // el estado se guarda como función para traducirlo al cambiar de idioma
const setStatus = (fn) => { statusFn = fn; const txt = fn(); $('status').textContent = txt; $('status').title = txt; };
const HOLD_MS = 1500;
const ID = 'com.juanbru.recordinglevel';
const KEY = (name) => `${ID}.${name}`; // claves de localStorage con el id del add-on
// Hasta la versión de desarrollo el id era el de ejemplo (com.example.ganancia): se copian una vez sus
// preferencias (idioma, objetivo, calibración del knob, pistas incluidas) al id nuevo.
(function migrateStorage(oldId = 'com.example.ganancia') {
  try {
    if (localStorage.getItem(`${ID}.migrated`)) return;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(`${oldId}.`)) continue;
      const nk = ID + k.slice(oldId.length);
      if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k));
    }
    localStorage.setItem(`${ID}.migrated`, '1');
  } catch {}
})();

const store = {
  get(name, fallback) {
    try { return localStorage.getItem(KEY(name)) ?? fallback; } catch { return fallback; }
  },
  set(name, value) {
    try { localStorage.setItem(KEY(name), String(value)); } catch {}
    if (SYNCED(name)) { prefsDirty.add(name); savePrefs(); }
  },
};

// Preferencias también en LUNA (luna.storage, SDK 3.1.3): localStorage puede vaciarse al actualizar el
// add-on. localStorage sigue siendo la copia rápida que se lee al abrir; LUNA guarda un registro `prefs`
// con las claves globales (SYNCED). Al conectar, si LUNA tiene valores que aquí faltan o difieren (tras una
// actualización), se copian y se recarga la página una vez para aplicarlos; las que solo había aquí se suben.
const SYNCED = (name) => ['target', 'countIn', 'duration', 'lang', 'tourSeen'].includes(name) || name.startsWith('range.');
let lunaPrefs = null;
let prefsTimer = 0;
const prefsDirty = new Set(); // cambiadas en esta página antes de conectar: no las pisa LUNA
function localPrefs() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(`${ID}.`) && SYNCED(k.slice(ID.length + 1))) out[k.slice(ID.length + 1)] = localStorage.getItem(k);
    }
  } catch {}
  return out;
}
function flushPrefs() {
  clearTimeout(prefsTimer);
  prefsTimer = 0;
  if (lunaPrefs) lunaPrefs.set('prefs', localPrefs()).catch(() => {});
}
function savePrefs() {
  if (!lunaPrefs) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(flushPrefs, 300);
}
/** Lee las preferencias guardadas en LUNA. Devuelve true si va a recargar la página para aplicarlas. */
async function syncPrefs() {
  let changed = false;
  try {
    const ctx = luna.storage.context(ID);
    const saved = await ctx.get('prefs');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        if (!SYNCED(k) || typeof v !== 'string' || prefsDirty.has(k)) continue;
        try { if (localStorage.getItem(`${ID}.${k}`) !== v) { localStorage.setItem(`${ID}.${k}`, v); changed = true; } } catch {}
      }
    }
    lunaPrefs = ctx;
    await ctx.set('prefs', localPrefs());
  } catch { lunaPrefs = null; return false; } // sin luna.storage: se queda con localStorage
  // Una sola recarga seguida: la marca solo queda puesta entre la recarga y la conexión siguiente.
  let reloaded = false;
  try { reloaded = sessionStorage.getItem(`${ID}.prefsReloaded`) === '1'; sessionStorage.removeItem(`${ID}.prefsReloaded`); } catch {}
  if (!changed || reloaded) return false;
  try { sessionStorage.setItem(`${ID}.prefsReloaded`, '1'); } catch {}
  location.reload();
  return true;
}

let luna;
let session;
let measuring = false;
let selectedId;
let sessionReleases = [];
const strips = new Map(); // track id -> Strip
const releaseAll = (list) => { for (const u of list.splice(0)) u(); };

// ---------- Una tira del mixer ----------
class Strip {
  constructor(track) {
    this.track = track;
    this.id = track.id;
    this.releases = [];
    this.held = { level: 0, at: 0 };
    this.result = undefined;
    this.preamp = undefined; // { gainDb, pad, phantom, lowCut, phase } o undefined sin Apollo
    const saved = store.get(`include.${this.id}`, '');
    this.include = saved === '' ? undefined : saved === '1'; // undefined: según tenga previo

    this.el = $('stripTemplate').content.firstElementChild.cloneNode(true);
    this.q = (sel) => this.el.querySelector(sel);
    I18N.apply(this.el);
    this.el.onclick = () => select(this.id);
    // Botones de pista: grabar, I, S y M. Cambian en LUNA; el encendido lo pinta paintButtons al llegar el aviso.
    for (const [cls, which] of [['.rec', 'rec'], ['.inp', 'input'], ['.solo', 'solo'], ['.mute', 'mute']]) {
      this.q(cls).onclick = async (e) => {
        e.stopPropagation();
        try {
          await L.toggleStripButton(this.track, which);
        } catch (err) {
          const name = this.track.name.value ?? this.id;
          setStatus(() => t('btnError', { name, msg: err.message }));
        }
        this.paintButtons();
      };
    }
    this.q('.include').onclick = (e) => {
      e.stopPropagation();
      this.include = !this.included();
      store.set(`include.${this.id}`, this.include ? '1' : '0');
      this.paintHeader();
      refreshWarnings();
    };
    this.drawTicks();
  }

  async load() {
    const t = this.track;
    await Promise.all([t.loadStrip(), t.controls.load()]);
    const paintClip = () => {
      const on = (t.meter.clip.value ?? []).some(Boolean);
      const db = this.q('.db');
      db.classList.toggle('clipped', on);
      db.title = on ? 'CLIP' : I18N.t('peakTitle');
    };
    const trimControl = L.trimControls(t)[0];
    this.releases.push(
      t.name.onChange(() => this.paintHeader()),
      t.hasPreamp.onChange(() => { updateMode(); this.paintHeader(); refreshWarnings(); }),
      t.inputDesc.onChange(() => { this.paintHeader(); refreshWarnings(); }), // si cambias la entrada en LUNA
      t.meter.onChange(() => this.paintMeter()),
      t.meter.clip.onChange(paintClip),
      // Si los pulsas en LUNA, se encienden aquí también.
      t.recordEnabled.onChange(() => this.paintButtons()),
      t.inputMonitor.onChange(() => this.paintButtons()),
      t.solo.real.onChange(() => this.paintButtons()),
      t.mute.real.onChange(() => this.paintButtons()),
    );
    if (trimControl) this.releases.push(trimControl.real.onChange(() => this.paintTrim()));
    let first = true;
    const stop = L.watchPreamp(luna, t, (info) => {
      const moved = !first && info?.gainDb !== this.preamp?.gainDb;
      first = false;
      this.preamp = info;
      this.paintGain();
      if (this.loaded) updateMode(); // la ficha del previo puede llegar o desaparecer después
      if (calib?.id === this.id && typeof info?.gainDb === 'number') {
        calib.min = Math.min(calib.min ?? info.gainDb, info.gainDb);
        calib.max = Math.max(calib.max ?? info.gainDb, info.gainDb);
      }
      if (moved && !measuring && !calib) select(this.id); // has girado la rueda de este canal
      else if (selectedId === this.id) renderKnob();
    });
    this.releases.push(stop);
    await stop.first;
    this.loaded = true;
    paintClip();
    this.paintButtons();
    this.paintHeader();
    this.paintTrim();
    this.paintMeter();
  }

  /** Rango de ganancia de su entrada: el calibrado si lo hay, si no 30-65. */
  range() {
    let saved = null;
    try { saved = JSON.parse(store.get(`range.${L.inputName(this.track)}`, 'null')); } catch {}
    return L.rangeFor(saved, this.preamp?.gainDb); // se amplía si este Apollo baja de 30 dB
  }

  /** Incluida al medir: lo que elija el usuario o, si no eligió, lo de por defecto según la interfaz. */
  included() {
    return this.include ?? L.defaultIncluded(this.track);
  }

  drawTicks() {
    const ticks = this.q('.ticks');
    for (const db of [0, -6, -12, -18, -24, -36, -48]) {
      const s = document.createElement('span');
      s.style.left = `${L.dbToMeter(db) * 100}%`;
      s.textContent = db;
      ticks.prepend(s); // 0 dB el primero: su etiqueta se alinea a la derecha
    }
    this.paintTarget();
  }

  /** La marca amarilla del medidor, en el objetivo elegido. */
  paintTarget() {
    const tg = target();
    const mark = this.q('.target');
    mark.style.left = `calc(${L.dbToMeter(tg.db) * 100}% - 1px)`;
    mark.title = t(tg.key);
  }

  paintHeader() {
    const tk = this.track;
    this.q('.name').textContent = tk.name.value ?? tk.id;
    this.q('.name').title = tk.name.value ?? tk.id;
    const pre = tk.hasPreamp.value === true;
    const input = this.q('.input');
    const short = L.shortInput(L.inputName(tk));
    // Con otra interfaz LUNA no marca ningún previo: se muestra la entrada tal cual, sin "sin previo".
    input.textContent = short === '—' ? t('noInput') : pre ? `🎙 ${short}` : L.apollo ? t('inputNoPreamp', { input: short }) : short;
    input.title = L.inputName(tk) || '';
    input.classList.toggle('nopre', L.apollo && !pre);
    const inc = this.included();
    const btn = this.q('.include');
    btn.classList.toggle('on', inc);
    btn.textContent = inc ? t('includeOn') : t('includeOff');
    btn.setAttribute('aria-pressed', String(inc));
    btn.disabled = measuring;
    this.el.classList.toggle('excluded', !inc);
    if (selectedId === this.id) renderDetail();
  }

  paintButtons() {
    const st = L.stripButtons(this.track);
    this.q('.rec').classList.toggle('on', st.rec);
    this.q('.inp').classList.toggle('on', st.input);
    this.q('.solo').classList.toggle('on', st.solo);
    this.q('.mute').classList.toggle('on', st.mute);
    for (const [cls, on] of [['.rec', st.rec], ['.inp', st.input], ['.solo', st.solo], ['.mute', st.mute]]) this.q(cls).setAttribute('aria-pressed', String(on));
  }

  paintGain() {
    const g = this.q('.gain');
    const db = this.preamp?.gainDb;
    g.textContent = typeof db === 'number' ? `${db} dB` : '—';
    g.classList.toggle('none', typeof db !== 'number');
    g.title = typeof db === 'number' ? t('gainTitle') : t('notPreamp');
  }

  paintTrim() {
    this.q('.trimval').textContent = L.formatDb(L.trimDb(this.track)).replace(' dB', '');
  }

  paintMeter() {
    const levels = this.track.meter.level.value ?? [];
    const level = Math.min(1, Math.max(0, ...levels, 0));
    this.q('.fill').style.transform = `scaleX(${1 - level})`; // la máscara tapa desde la derecha
    const now = performance.now();
    if (level >= this.held.level || now - this.held.at > HOLD_MS) this.held = { level, at: now };
    const hold = this.q('.hold');
    hold.style.transform = `translateX(${this.held.level * (this.q('.meter').clientWidth - 2)}px)`;
    hold.style.opacity = this.held.level > 0 ? '1' : '0'; // sin señal, sin marca de pico
    this.q('.db').textContent = this.held.level > 0 ? L.formatDb(L.meterToDb(this.held.level)).replace(' dB', '') : '—';
  }

  setResult(result) {
    this.result = result;
    const short = L.shortResult(result);
    this.q('.res .icon').textContent = short.icon;
    const text = this.q('.res .text');
    text.textContent = short.text;
    text.className = `text ${result?.status ?? ''}`;
    if (selectedId === this.id) { renderDetail(); renderKnob(); }
  }

  destroy() {
    releaseAll(this.releases);
    this.el.remove();
  }
}

// ---------- Detalle de la tira seleccionada ----------
function select(id) {
  selectedId = id;
  for (const s of strips.values()) s.el.classList.toggle('selected', s.id === id);
  strips.get(id)?.el.scrollIntoView({ block: 'nearest' });
  renderDetail();
  renderKnob();
}

// ---------- El knob ----------
const SVG = 'http://www.w3.org/2000/svg';
const C = 110; // centro del dibujo (viewBox 220x220)
const polar = (deg, r) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [C + r * Math.cos(a), C + r * Math.sin(a)];
};

/** Estrías del borde del faldón (giran con el mando): 72 rayitas entre r=51 y r=57. */
function drawKnurl() {
  const g = document.querySelector('#knob .knurl');
  if (!g || g.childElementCount) return;
  for (let i = 0; i < 72; i++) {
    const [x1, y1] = polar(i * 5, 51);
    const [x2, y2] = polar(i * 5, 57);
    const l = document.createElementNS(SVG, 'line');
    l.setAttribute('x1', x1.toFixed(2)); l.setAttribute('y1', y1.toFixed(2));
    l.setAttribute('x2', x2.toFixed(2)); l.setAttribute('y2', y2.toFixed(2));
    g.appendChild(l);
  }
}

/** Arco del recorrido entre dos ángulos del knob (grados, 0 = arriba), en el radio r. */
function arcPath(a1, a2, r) {
  const [x1, y1] = polar(a1, r);
  const [x2, y2] = polar(a2, r);
  const large = Math.abs(a2 - a1) > 180 ? 1 : 0;
  const sweep = a2 > a1 ? 1 : 0;
  return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${large} ${sweep} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

let drawnRange = '';
/** Dibuja la escala del rango de la pista seleccionada (solo si cambia). */
function drawScale(range) {
  const key = `${range.min}-${range.max}`;
  if (key === drawnRange) return;
  drawnRange = key;
  const scale = document.querySelector('#knob .scale');
  scale.innerHTML = '';
  // Escala de puntos, como en los previos clásicos: uno en cada marca y otro entre cada dos.
  const marks = L.scaleMarks(range);
  const dot = (db, r) => {
    const [x, y] = polar(L.gainToAngle(db, range), 72);
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('cx', x.toFixed(1));
    c.setAttribute('cy', y.toFixed(1));
    c.setAttribute('r', String(r));
    scale.appendChild(c);
  };
  marks.forEach(({ db, label }, i) => {
    dot(db, label ? 3.6 : 3);
    if (i + 1 < marks.length) dot((db + marks[i + 1].db) / 2, 2.4);
    if (label) {
      const [tx, ty] = polar(L.gainToAngle(db, range), 92);
      const txt = document.createElementNS(SVG, 'text');
      txt.setAttribute('x', tx.toFixed(1));
      txt.setAttribute('y', ty.toFixed(1));
      txt.textContent = db;
      scale.appendChild(txt);
    }
  });
}

/** Pone el knob en la ganancia del previo de la pista seleccionada. */
function renderKnob() {
  const s = strips.get(selectedId);
  const p = s?.preamp;
  const has = typeof p?.gainDb === 'number';
  const range = s ? s.range() : L.defaultRange();
  drawScale(range);
  $('knobPanel').classList.toggle('off', !has);
  document.querySelector('#knob .rotor').style.transform = `rotate(${L.gainToAngle(has ? p.gainDb : range.min, range)}deg)`;
  document.querySelector('#knob .rotor').style.transformOrigin = `${C}px ${C}px`;
  const name = s ? s.track.name.value ?? s.id : '—';
  $('kName').innerHTML = '';
  $('kName').append(name);
  if (s) {
    const inp = document.createElement('span');
    inp.className = 'in';
    inp.textContent = L.shortInput(L.inputName(s.track));
    $('kName').append(inp);
  }
  $('kGain').firstChild.textContent = has ? String(p.gainDb) : '—';
  for (const [cls, key] of [['phantom', 'phantom'], ['pad', 'pad'], ['lowcut', 'lowCut'], ['phase', 'phase']]) {
    $('kChips').querySelector(`.${cls}`).classList.toggle('on', has && p[key] === true);
  }
  const tm = document.querySelector('#knob .tmark');
  const target = has && s.result ? L.targetGain({ ...s.result, range }) : undefined;
  const tt = $('kTarget');
  tt.className = 'hint';
  renderCalib(s, has, range);
  if (calib && s && calib.id === s.id) {
    tt.className = 'go';
    tt.textContent = calib.min === undefined ? t('kCalibStart') : t('kCalib', { min: calib.min, max: calib.max });
  } else if (!s) tt.textContent = '';
  else if (!has) tt.textContent = t('notPreamp');
  else if (target === undefined) tt.textContent = s.result?.status === 'ok' ? t('kOk') : t('kTurn');
  else if (Math.abs(p.gainDb - target) <= 1) { tt.textContent = t('kOnTarget', { target }); tt.className = 'ok'; }
  else { tt.textContent = t(p.gainDb < target ? 'kUp' : 'kDown', { target }); tt.className = 'go'; }
  tm.setAttribute('opacity', target === undefined ? '0' : '1');
  // Recorrido: de la ganancia actual a la marca amarilla (ámbar mientras falta, verde al llegar).
  const arc = document.querySelector('#knob .tarc');
  if (target !== undefined && has) {
    const a1 = L.gainToAngle(p.gainDb, range);
    const a2 = L.gainToAngle(target, range);
    const onTarget = Math.abs(p.gainDb - target) <= 1;
    arc.setAttribute('d', Math.abs(a2 - a1) < 0.5 ? arcPath(a1 - 0.5, a1 + 0.5, 64) : arcPath(a1, a2, 64));
    arc.classList.toggle('ok', onTarget);
    arc.setAttribute('opacity', '0.9');
  } else arc.setAttribute('opacity', '0');
  tm.style.transformOrigin = `${C}px ${C}px`;
  tm.style.transform = `rotate(${L.gainToAngle(target ?? range.min, range)}deg)`;
}

// ---------- Calibrar la rueda: girar de tope a tope y guardar el rango de esa entrada ----------
let calib; // { id, min, max } mientras se calibra

function renderCalib(s, has, range) {
  const box = $('kCal');
  box.innerHTML = '';
  if (!s || !has) return;
  const btn = (text, fn, primary) => {
    const b = document.createElement('button');
    b.textContent = text;
    if (primary) b.className = 'primary';
    b.onclick = fn;
    box.appendChild(b);
  };
  if (calib && calib.id === s.id) {
    btn(t('calDone'), finishCalib, true);
    btn(t('calCancel'), () => { calib = undefined; renderKnob(); });
    return;
  }
  btn(t('calStart'), () => { calib = { id: s.id }; renderKnob(); });
  const custom = range.min !== L.GAIN_MIN_DB || range.max !== L.GAIN_MAX_DB;
  const note = document.createElement('span');
  note.className = 'hint';
  note.textContent = t(custom ? 'calScale' : 'calScaleDefault', { min: range.min, max: range.max });
  box.appendChild(note);
  if (custom) btn(t('calReset'), () => { store.set(`range.${L.inputName(s.track)}`, 'null'); renderKnob(); });
}

function finishCalib() {
  const s = strips.get(calib?.id);
  const range = L.calibratedRange(calib?.min, calib?.max);
  calib = undefined;
  if (s && range) {
    store.set(`range.${L.inputName(s.track)}`, JSON.stringify(range));
    const input = L.inputName(s.track);
    setStatus(() => t('calSaved', { input, min: range.min, max: range.max }));
  } else {
    setStatus(() => t('calDiscarded'));
  }
  renderKnob();
}

function renderDetail() {
  const box = $('detail');
  box.innerHTML = '';
  const s = strips.get(selectedId);
  const add = (tag, className, text, parent = box) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.appendChild(el);
    return el;
  };
  if (!s) {
    add('p', 'hint', t('dPick'));
    return;
  }
  const tk = s.track;
  const r = s.result;
  const name = tk.name.value ?? tk.id;
  if (!r) {
    add('h3', '', `${name} · ${L.inputName(tk) || t('noInput')}`);
    add('p', 'hint', s.included() ? t('dMeasureFirst') : t('dEnable'));
  } else {
    add('h3', r.status, `${L.shortResult(r).icon} ${name}: ${r.title}`);
    if (r.status !== 'none') {
      const g = typeof r.gainDb === 'number' ? t('dMeasuredWith', { gain: r.gainDb }) : '';
      add('p', 'hint', t('dPeak', { peak: L.formatDb(r.converterDb), target: r.targetDb ?? L.TARGET_DB, trim: L.formatDb(L.trimDb(tk)), gain: g }));
      if (r.mode === 'avg') add('p', 'hint', t('dLevel', { avg: L.formatDb(r.levelDb) }));
    }
    add('p', '', r.advice);
  }

  // Trim digital opcional: iguala el nivel, pero no evita la saturación del previo.
  if (s.autoArgs) {
    const note = L.autoTrimNote(...s.autoArgs);
    if (note) add('p', ['none', 'clip'].includes(s.autoArgs[0]?.status) ? 'hint warn' : 'hint', note);
  }
  const row = add('div', 'row');
  const suggestion = L.trimSuggestion(r);
  add('span', 'hint', t('dAutoOn'), row);
  add('span', 'hint', suggestion === undefined
    ? t('dTrimNA')
    : t('dTrimFor', { target: r.targetDb ?? L.TARGET_DB, db: L.formatDb(suggestion), hint: r.status !== 'ok' ? t('dTrimHint') : '' }), row);
  if (suggestion !== undefined) {
    const apply = add('button', '', t('dApply'), row);
    apply.onclick = () => run(() => L.applyTrim(session, tk, suggestion), () => t('dApplied', { name }));
  }
  const reset = add('button', '', t('dZero'), row);
  reset.onclick = () => run(() => L.resetTrim(session, tk), () => t('dZeroed', { name }));
}

// ---------- Común ----------
function included() {
  return [...strips.values()].filter((s) => s.included());
}

function refreshWarnings() {
  const { block, messages } = L.channelWarnings(included().map((s) => ({ label: s.track.name.value ?? s.id, track: s.track })));
  $('warnings').textContent = messages.join(' ');
  $('measure').disabled = measuring || block || included().length === 0;
  $('measure').title = included().length ? '' : t('needInclude');
}

async function run(fn, okText) {
  try {
    await fn();
    setStatus(okText);
  } catch (e) {
    setStatus(() => t('error', { msg: e.message }));
  }
}

function setBusy(busy) {
  measuring = busy;
  for (const s of strips.values()) s.paintHeader();
  refreshWarnings();
}

async function measure() {
  const picked = included();
  if (!picked.length || measuring) return;
  const btn = $('measure');
  const gains = picked.map((s) => s.preamp?.gainDb); // la ganancia con la que se mide
  setBusy(true);
  try {
    const countIn = L.pickOption(store.get('countIn', null), L.COUNT_IN_OPTIONS, L.COUNT_IN_DEFAULT);
    const seconds = L.pickOption(store.get('duration', null), L.DURATION_OPTIONS, L.DURATION_DEFAULT);
    const results = await L.withInputMonitors(picked.map((s) => s.track), async () => {
      // Cuenta atrás con la escucha de entrada ya puesta: te oyes mientras te preparas, pero aún no se mide.
      for (let n = countIn; n > 0; n--) {
        btn.textContent = t('startsIn', { n });
        await new Promise((r) => setTimeout(r, 1000));
      }
      const meters = picked.map((s) => L.startMeasurement(s.track));
      for (let n = seconds; n > 0; n--) {
        btn.textContent = t('measuring', { n });
        await new Promise((r) => setTimeout(r, 1000));
      }
      return meters.map((m) => m.stop());
    });
    const alive = picked.filter((s) => strips.get(s.id) === s); // por si una pista desapareció mientras medía
    picked.forEach((s, i) => {
      if (!alive.includes(s)) return;
      const tg = target();
      s.lastInput = { ...results[i], trimDb: L.trimDb(s.track), gainDb: gains[i], range: s.range(), source: 'any', mode: tg.mode, targetDb: tg.db }; // para retraducir el consejo
      s.setResult(L.analyze(s.lastInput));
    });
    if (!strips.has(selectedId) && picked[0]) select(picked[0].id);
    const sname = session.name.value ?? session.uid;
    const parts = [() => t('stMeasured', { name: sname, n: picked.length })];
    // El trim automático va siempre: cada medición deja cada pista en el objetivo elegido.
    for (const s of alive) s.autoArgs = [s.result, L.trimDb(s.track)];
    {
      const plan = L.autoTrimPlan(alive.map((s) => ({ track: s.track, result: s.result })));
      if (plan.length) {
        await L.applyTrims(session, plan);
        const list = plan.map((p) => `${p.track.name.value ?? p.track.id} ${L.formatDb(p.db)}`).join(', ');
        parts.push(() => t('stAuto', { list }));
      } else {
        parts.push(() => t('stAutoNone'));
      }
      if (alive.some((s) => s.result?.status === 'clip')) parts.push(() => t('stNoTouchClip'));
    }
    setStatus(() => parts.map((f) => f()).join(''));
    renderDetail();
  } catch (e) {
    setStatus(() => (e.code === 'uasrv.invalid_value' ? t(L.ak('errMonitor')) : t('errMeasure', { msg: e.message })));
  } finally {
    btn.textContent = t('measure');
    setBusy(false);
  }
}

// ---------- Interfaz: Apollo o cualquier otra ----------
/**
 * Con Apollo (alguna pista entra por un previo de UA): knob del previo y textos de UAD Console.
 * Con cualquier otra interfaz: sin knob ni columna de ganancia, y consejos en dB para su previo.
 */
function updateMode() {
  const apollo = strips.size === 0 || L.sessionHasApollo([...strips.values()]);
  const changed = apollo !== L.apollo;
  L.apollo = apollo;
  document.body.classList.toggle('generic', !apollo);
  $('mode').dataset.i18n = apollo ? 'modeApollo' : 'modeAny';
  $('mode').textContent = t($('mode').dataset.i18n);
  const steps = document.querySelector('[data-i18n-html^="steps"]');
  if (steps) { steps.dataset.i18nHtml = L.ak('steps'); I18N.apply(steps.parentElement); }
  if (!changed) return;
  for (const s of strips.values()) {
    s.paintHeader();
    if (s.lastInput) s.setResult(L.analyze(s.lastInput)); // el consejo cambia de texto
  }
  renderKnob();
  refreshWarnings();
}

// ---------- Pistas y sesión ----------
async function syncStrips() {
  const rows = L.inputTracks(session);
  const ids = new Set(rows.map((r) => r.id));
  for (const [id, s] of strips) {
    if (!ids.has(id)) { s.destroy(); strips.delete(id); }
  }
  const mixer = $('mixer');
  $('empty').hidden = rows.length > 0;
  $('empty').dataset.i18n = L.ak('emptyCreate');
  $('empty').textContent = t(L.ak('emptyCreate'));
  const loads = [];
  for (const r of rows) {
    let s = strips.get(r.id);
    if (!s) {
      s = new Strip(session.tracks.byId(r.id));
      strips.set(r.id, s);
      loads.push(s.load());
    }
    mixer.appendChild(s.el); // appendChild mueve las que ya estaban: así quedan en el orden de LUNA
  }
  await Promise.all(loads);
  updateMode();
  if (!strips.has(selectedId)) select([...strips.values()].find((s) => s.included())?.id ?? rows[0]?.id);
  refreshWarnings();
}

let bindGen = 0; // si LUNA avisa dos veces seguidas, solo cuenta la última
async function bindSession() {
  const gen = ++bindGen;
  releaseAll(sessionReleases);
  for (const s of strips.values()) s.destroy();
  strips.clear();
  selectedId = undefined;
  session = luna.sessions.current();
  if (!session) {
    setStatus(() => t('noSession'));
    $('empty').hidden = false;
    $('empty').dataset.i18n = 'emptyOpen';
    $('empty').textContent = t('emptyOpen');
    renderDetail();
    renderKnob();
    refreshWarnings();
    return;
  }
  await session.ready();
  await session.tracks.load();
  if (gen !== bindGen) return;
  const sname = session.name.value ?? session.uid;
  setStatus(() => t('session', { name: sname }));
  await Promise.all(session.visibleTracks.map((t) => t.loadStrip()));
  if (gen !== bindGen) return;
  await syncStrips();
  if (gen !== bindGen) return;
  sessionReleases.push(session.tracks.onChange(async () => {
    await Promise.all(session.visibleTracks.map((t) => t.loadStrip()));
    await syncStrips();
  }));
}

// ---------- Tutorial «?» (tour.js). Si la primera pista no está medida, enseña un resultado de ejemplo. ----------
let tour, demoStrip = null, demoSel;
function initTour() {
  const hay = () => strips.size > 0;
  tour = Tour.create({
    t, storageKey: KEY('tourSeen'), accent: '#F7C449',
    steps: [{ sel: ['.steps'] }, { sel: ['#target'], up: '.auto' }, { sel: ['#measure'] }, { sel: ['#mixer .strip .top'], when: hay }, { sel: ['#mixer .strip .bot'], when: hay },
      { sel: ['#knobPanel'], when: () => !document.body.classList.contains('generic') && hay() }, { sel: ['#detail'] }, { sel: ['#lang', '.tourHelp'] }],
    onStart() {
      const s = strips.values().next().value; demoSel = selectedId;
      if (s && !s.result) {
        const tg = target(); demoStrip = s;
        s.setResult(L.analyze({ peakDb: -22, avgDb: -32, clipped: false, trimDb: L.trimDb(s.track), gainDb: s.preamp?.gainDb, range: s.range(), source: 'any', mode: tg.mode, targetDb: tg.db }));
      }
      if (s) select(s.id);
    },
    onEnd() {
      prefsDirty.add('tourSeen'); savePrefs(); // visto también en LUNA: tras actualizar no vuelve a salir
      if (demoStrip && strips.get(demoStrip.id) === demoStrip) demoStrip.setResult(undefined);
      demoStrip = null; if (demoSel && strips.has(demoSel)) select(demoSel); else renderDetail();
    },
  });
  const b = tour.button(t('helpTip')); b.id = 'help';
  const fila = document.createElement('div'); fila.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;align-items:center'; $('lang').before(fila); fila.append(b, $('lang'));
  I18N.onChange(() => { b.title = t('helpTip'); if (tour.active) requestAnimationFrame(tour.paint); });
}

async function connect() {
  I18N.init(ID);
  I18N.onChange(() => { prefsDirty.add('lang'); savePrefs(); });
  I18N.apply();
  I18N.select($('lang'));
  drawKnurl();
  initTour();
  I18N.onChange(() => {
    for (const s of strips.values()) {
      I18N.apply(s.el);
      s.paintHeader();
      s.paintGain();
      if (s.lastInput) s.setResult(L.analyze(s.lastInput));
    }
    if (!measuring) $('measure').textContent = t('measure');
    renderKnob();
    renderDetail();
    refreshWarnings();
    setStatus(statusFn);
  });

  $('measure').onclick = measure;
  const fillTargets = () => {
    const sel = $('target');
    const v = sel.value || store.get('target', 'peak12');
    sel.innerHTML = '';
    for (const x of L.TARGETS) {
      const o = document.createElement('option');
      o.value = x.id;
      o.textContent = t(x.key);
      sel.appendChild(o);
    }
    sel.value = L.TARGETS.some((x) => x.id === v) ? v : 'peak12';
  };
  fillTargets();
  I18N.onChange(fillTargets);
  $('target').onchange = () => {
    store.set('target', $('target').value);
    // Lo ya medido se vuelve a valorar con el objetivo nuevo: consejo, resultado de cada tira y marca del knob.
    // El trim automático no se repite (ya se aplicó al medir): el detalle ofrece «Aplicar» con el trim para el objetivo nuevo.
    const tg = target();
    for (const s of strips.values()) {
      s.paintTarget();
      if (s.lastInput) {
        s.lastInput = L.retarget(s.lastInput, tg);
        s.autoArgs = undefined; // su nota hablaba del objetivo anterior
        s.setResult(L.analyze(s.lastInput));
      }
    }
    renderDetail();
    renderKnob();
  };
  // Cuenta atrás y duración de la medición: se recuerdan en este ordenador.
  const fillTimes = () => {
    const fill = (sel, options, key, fallback, label) => {
      const v = L.pickOption(store.get(key, null), options, fallback);
      sel.innerHTML = '';
      for (const n of options) {
        const o = document.createElement('option');
        o.value = String(n);
        o.textContent = label(n);
        sel.appendChild(o);
      }
      sel.value = String(v);
      sel.onchange = () => store.set(key, sel.value);
    };
    fill($('countIn'), L.COUNT_IN_OPTIONS, 'countIn', L.COUNT_IN_DEFAULT, (n) => (n ? t('secs', { n }) : t('countOff')));
    fill($('duration'), L.DURATION_OPTIONS, 'duration', L.DURATION_DEFAULT, (n) => t('secs', { n }));
  };
  fillTimes();
  I18N.onChange(fillTimes);
  for (;;) {
    try {
      luna = await Luna.connect();
      break;
    } catch (e) {
      setStatus(() => (e instanceof Luna.NotRunning ? t('waiting') : e.message));
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (await syncPrefs()) return;
  window.addEventListener('pagehide', flushPrefs);
  Luna.bindShortcuts(luna);
  await luna.sessions.ready();
  luna.sessions.focused.onChange(bindSession);
  // La lista de sesiones cambia también al abrir o cerrar otra: solo se empieza de nuevo si cambia la tuya
  // (así no se pierden las mediciones).
  luna.sessions.onChange(() => {
    const cur = luna.sessions.current();
    if (cur !== session && (cur?.uid ?? null) !== (session?.uid ?? null)) bindSession();
  });
  luna.status.onChange(() => {
    if (luna.status.value === 'disconnected') setStatus(() => t('reconnecting'));
  });
  await bindSession();
  tour.auto(1200);
}

connect();
