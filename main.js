// Ganancia: una fila por pista de audio y un knob con la ganancia del previo. La lógica está en logic.js.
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
const MEASURE_SECONDS = 5;
const HOLD_MS = 1500;
const KEY = (name) => `com.example.ganancia.${name}`; // claves de localStorage con el id del add-on

const store = {
  get(name, fallback) {
    try { return localStorage.getItem(KEY(name)) ?? fallback; } catch { return fallback; }
  },
  set(name, value) {
    try { localStorage.setItem(KEY(name), String(value)); } catch {}
  },
};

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
    this.el.onclick = () => select(this.id);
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
    const paintClip = () => this.q('.clip').classList.toggle('on', (t.meter.clip.value ?? []).some(Boolean));
    const trimControl = L.trimControls(t)[0];
    this.releases.push(
      t.name.onChange(() => this.paintHeader()),
      t.hasPreamp.onChange(() => { this.paintHeader(); refreshWarnings(); }),
      t.inputDesc.onChange(() => { this.paintHeader(); refreshWarnings(); }), // si cambias la entrada en LUNA
      t.meter.onChange(() => this.paintMeter()),
      t.meter.clip.onChange(paintClip),
    );
    if (trimControl) this.releases.push(trimControl.real.onChange(() => this.paintTrim()));
    let first = true;
    const stop = L.watchPreamp(luna, t, (info) => {
      const moved = !first && info?.gainDb !== this.preamp?.gainDb;
      first = false;
      this.preamp = info;
      this.paintGain();
      if (calib?.id === this.id && typeof info?.gainDb === 'number') {
        calib.min = Math.min(calib.min ?? info.gainDb, info.gainDb);
        calib.max = Math.max(calib.max ?? info.gainDb, info.gainDb);
      }
      if (moved && !measuring && !calib) select(this.id); // has girado la rueda de este canal
      else if (selectedId === this.id) renderKnob();
    });
    this.releases.push(stop);
    await stop.first;
    paintClip();
    this.paintHeader();
    this.paintTrim();
    this.paintMeter();
  }

  /** Rango de ganancia de su entrada: el calibrado si lo hay, si no 30-65. */
  range() {
    try {
      const saved = JSON.parse(store.get(`range.${L.inputName(this.track)}`, 'null'));
      if (L.calibratedRange(saved?.min, saved?.max)) return saved;
    } catch {}
    return L.defaultRange();
  }

  /** Incluida al medir: lo que elija el usuario o, si no eligió, si entra por un previo. */
  included() {
    return this.include ?? this.track.hasPreamp.value === true;
  }

  drawTicks() {
    const ticks = this.q('.ticks');
    for (const db of [0, -6, -12, -18, -24, -36, -48]) {
      const s = document.createElement('span');
      s.style.left = `${L.dbToMeter(db) * 100}%`;
      s.textContent = db;
      ticks.prepend(s); // 0 dB el primero: su etiqueta se alinea a la derecha
    }
    this.q('.target').style.left = `calc(${L.dbToMeter(L.TARGET_DB) * 100}% - 1px)`;
  }

  paintHeader() {
    const t = this.track;
    this.q('.name').textContent = t.name.value ?? t.id;
    this.q('.name').title = t.name.value ?? t.id;
    const pre = t.hasPreamp.value === true;
    const input = this.q('.input');
    input.textContent = pre ? `🎙 ${L.shortInput(L.inputName(t))}` : (L.shortInput(L.inputName(t)) === '—' ? 'sin entrada' : `${L.shortInput(L.inputName(t))} · sin previo`);
    input.title = L.inputName(t) || '';
    input.classList.toggle('nopre', !pre);
    const inc = this.included();
    const btn = this.q('.include');
    btn.classList.toggle('on', inc);
    btn.textContent = inc ? '● MEDIR' : 'MEDIR';
    btn.setAttribute('aria-pressed', String(inc));
    btn.disabled = measuring;
    this.el.classList.toggle('excluded', !inc);
    if (selectedId === this.id) renderDetail();
  }

  paintGain() {
    const g = this.q('.gain');
    const db = this.preamp?.gainDb;
    g.textContent = typeof db === 'number' ? `${db} dB` : '—';
    g.classList.toggle('none', typeof db !== 'number');
    g.title = typeof db === 'number' ? 'Ganancia del previo de la Apollo' : 'Esta pista no entra por un previo de la Apollo';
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

let drawnRange = '';
/** Dibuja la escala del rango de la pista seleccionada (solo si cambia). */
function drawScale(range) {
  const key = `${range.min}-${range.max}`;
  if (key === drawnRange) return;
  drawnRange = key;
  const scale = document.querySelector('#knob .scale');
  scale.innerHTML = '';
  for (const { db, major, label } of L.scaleMarks(range)) {
    const a = L.gainToAngle(db, range);
    const [x1, y1] = polar(a, 70);
    const [x2, y2] = polar(a, major ? 80 : 76);
    const line = document.createElementNS(SVG, 'line');
    Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => line.setAttribute(k, v.toFixed(1)));
    if (major) line.classList.add('major');
    scale.appendChild(line);
    if (label) {
      const [tx, ty] = polar(a, 92);
      const t = document.createElementNS(SVG, 'text');
      t.setAttribute('x', tx.toFixed(1));
      t.setAttribute('y', ty.toFixed(1));
      t.textContent = db;
      scale.appendChild(t);
    }
  }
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
    tt.textContent = calib.min === undefined
      ? 'Calibrando: gira la rueda hasta el mínimo y luego hasta el tope.'
      : `Calibrando: visto ${calib.min} … ${calib.max} dB. Llega a los dos topes y pulsa Listo.`;
  } else if (!s) tt.textContent = '';
  else if (!has) tt.textContent = 'Esta pista no entra por un previo de la Apollo.';
  else if (target === undefined) tt.textContent = s.result?.status === 'ok' ? '✅ Nivel correcto' : 'Gira la rueda grande de la Apollo con este canal seleccionado.';
  else if (Math.abs(p.gainDb - target) <= 1) { tt.textContent = `✅ En el objetivo (${target} dB). Vuelve a medir.`; tt.className = 'ok'; }
  else { tt.textContent = `${p.gainDb < target ? '⬆️ Sube' : '⬇️ Baja'} hasta ${target} dB (marca amarilla)`; tt.className = 'go'; }
  tm.setAttribute('opacity', target === undefined ? '0' : '1');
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
    btn('Listo', finishCalib, true);
    btn('Cancelar', () => { calib = undefined; renderKnob(); });
    return;
  }
  btn('Calibrar rueda', () => { calib = { id: s.id }; renderKnob(); });
  const custom = range.min !== L.GAIN_MIN_DB || range.max !== L.GAIN_MAX_DB;
  const note = document.createElement('span');
  note.className = 'hint';
  note.textContent = custom ? `Escala ${range.min}–${range.max} dB` : `Escala ${range.min}–${range.max} dB (sin calibrar)`;
  box.appendChild(note);
  if (custom) btn('Restablecer', () => { store.set(`range.${L.inputName(s.track)}`, 'null'); renderKnob(); });
}

function finishCalib() {
  const s = strips.get(calib?.id);
  const range = L.calibratedRange(calib?.min, calib?.max);
  calib = undefined;
  if (s && range) {
    store.set(`range.${L.inputName(s.track)}`, JSON.stringify(range));
    $('status').textContent = `${L.inputName(s.track)}: escala calibrada a ${range.min}–${range.max} dB`;
  } else {
    $('status').textContent = 'Calibración descartada: gira la rueda de tope a tope (al menos 10 dB de recorrido).';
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
    add('p', 'hint', 'Pulsa una pista para ver el consejo completo y el trim.');
    return;
  }
  const t = s.track;
  const r = s.result;
  const name = t.name.value ?? t.id;
  if (!r) {
    add('h3', '', `${name} · ${L.inputName(t) || 'sin entrada'}`);
    add('p', 'hint', s.included() ? 'Pulsa Medir para ver el consejo de esta pista.' : 'Activa MEDIR en esta pista para incluirla en la medición.');
  } else {
    add('h3', r.status, `${L.shortResult(r).icon} ${name}: ${r.title}`);
    if (r.status !== 'none') {
      const g = typeof r.gainDb === 'number' ? ` · medido con el previo a ${r.gainDb} dB` : '';
      add('p', 'hint', `Pico en el conversor: ${L.formatDb(r.converterDb)}FS · objetivo ${L.TARGET_DB} dBFS · trim ${L.formatDb(L.trimDb(t))}${g}`);
    }
    add('p', '', r.advice);
  }

  // Trim digital opcional: iguala el nivel, pero no evita la saturación del previo.
  if (s.autoNote) add('p', s.autoNote.includes('no aplicado') ? 'hint warn' : 'hint', s.autoNote);
  const row = add('div', 'row');
  const suggestion = L.trimSuggestion(r);
  if ($('autoTrim').checked) add('span', 'hint', '🔁 Trim automático activado ·', row);
  add('span', 'hint', suggestion === undefined
    ? 'Trim digital: disponible tras medir con señal y sin saturar.'
    : `Trim para clavar ${L.TARGET_DB} dBFS: ${L.formatDb(suggestion)}${r.status !== 'ok' ? ' (mejor ajusta antes el previo)' : ''}`, row);
  if (suggestion !== undefined) {
    const apply = add('button', '', 'Aplicar trim', row);
    apply.onclick = () => run(() => L.applyTrim(session, t, suggestion), `${name}: trim aplicado (Cmd+Z para deshacer)`);
  }
  const reset = add('button', '', 'Trim a 0', row);
  reset.onclick = () => run(() => L.resetTrim(session, t), `${name}: trim a 0 dB`);
}

// ---------- Común ----------
function included() {
  return [...strips.values()].filter((s) => s.included());
}

function refreshWarnings() {
  const { block, messages } = L.channelWarnings(included().map((s) => ({ label: s.track.name.value ?? s.id, track: s.track })));
  $('warnings').textContent = messages.join(' ');
  $('measure').disabled = measuring || block || included().length === 0;
  $('measure').title = included().length ? '' : 'Activa MEDIR en alguna pista';
}

async function run(fn, okText) {
  try {
    await fn();
    $('status').textContent = okText;
  } catch (e) {
    $('status').textContent = `Error: ${e.message}`;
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
    const results = await L.withInputMonitors(picked.map((s) => s.track), async () => {
      const meters = picked.map((s) => L.startMeasurement(s.track));
      for (let n = MEASURE_SECONDS; n > 0; n--) {
        btn.textContent = `● Midiendo… ${n}`;
        await new Promise((r) => setTimeout(r, 1000));
      }
      return meters.map((m) => m.stop());
    });
    const alive = picked.filter((s) => strips.get(s.id) === s); // por si una pista desapareció mientras medía
    picked.forEach((s, i) => {
      if (alive.includes(s)) s.setResult(L.analyze({ ...results[i], trimDb: L.trimDb(s.track), gainDb: gains[i], range: s.range(), source: 'any' }));
    });
    if (!strips.has(selectedId) && picked[0]) select(picked[0].id);
    let msg = `Sesión: ${session.name.value ?? session.uid} · medidas ${picked.length} pista(s)`;
    for (const s of alive) s.autoNote = $('autoTrim').checked ? L.autoTrimNote(s.result, L.trimDb(s.track)) : '';
    if ($('autoTrim').checked) {
      const plan = L.autoTrimPlan(alive.map((s) => ({ track: s.track, result: s.result })));
      if (plan.length) {
        await L.applyTrims(session, plan);
        const list = plan.map((p) => `${p.track.name.value ?? p.track.id} ${L.formatDb(p.db)}`).join(', ');
        msg += ` · trim automático: ${list} (Cmd+Z para deshacer)`;
      } else {
        msg += ' · trim automático: nada que cambiar';
      }
      if (alive.some((s) => s.result?.status === 'clip')) msg += ' · no toco el trim de las que saturan: baja el previo';
    }
    $('status').textContent = msg;
    $('status').title = msg;
    renderDetail();
  } catch (e) {
    $('status').textContent = e.code === 'uasrv.invalid_value'
      ? 'LUNA no deja activar la escucha de entrada (¿está activa la Apollo?).'
      : `Error al medir: ${e.message}`;
  } finally {
    btn.textContent = '● Medir';
    setBusy(false);
  }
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
  $('empty').textContent = 'Crea una pista de audio en LUNA con la entrada de tu Apollo.';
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
  if (!strips.has(selectedId)) select([...strips.values()].find((s) => s.included())?.id ?? rows[0]?.id);
  refreshWarnings();
}

async function bindSession() {
  releaseAll(sessionReleases);
  for (const s of strips.values()) s.destroy();
  strips.clear();
  selectedId = undefined;
  session = luna.sessions.current();
  if (!session) {
    $('status').textContent = 'no hay ninguna sesión abierta';
    $('empty').hidden = false;
    $('empty').textContent = 'Abre una sesión en LUNA.';
    renderDetail();
    renderKnob();
    refreshWarnings();
    return;
  }
  await session.ready();
  await session.tracks.load();
  $('status').textContent = `Sesión: ${session.name.value ?? session.uid}`;
  await Promise.all(session.visibleTracks.map((t) => t.loadStrip()));
  await syncStrips();
  sessionReleases.push(session.tracks.onChange(async () => {
    await Promise.all(session.visibleTracks.map((t) => t.loadStrip()));
    await syncStrips();
  }));
}

async function connect() {
  $('secs').textContent = MEASURE_SECONDS;

  $('measure').onclick = measure;
  $('autoTrim').checked = store.get('autoTrim', '0') === '1';
  $('autoTrim').onchange = () => { store.set('autoTrim', $('autoTrim').checked ? '1' : '0'); renderDetail(); };
  for (;;) {
    try {
      luna = await Luna.connect();
      break;
    } catch (e) {
      $('status').textContent = e instanceof Luna.NotRunning ? 'esperando a LUNA…' : e.message;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  Luna.bindShortcuts(luna);
  await luna.sessions.ready();
  luna.sessions.focused.onChange(bindSession);
  luna.sessions.items.onChange(bindSession);
  luna.status.onChange(() => {
    if (luna.status.value === 'disconnected') $('status').textContent = 'reconectando…';
  });
  await bindSession();
}

connect();
