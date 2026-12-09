// Recording Level (antes «Ganancia»): lógica sin DOM, para que los tests la prueben contra Luna.MockEngine.
//
// Ideas clave (medidas en LUNA 3.1.2 con un tono de 1 kHz de nivel conocido):
// - track.meter mide PICOS, ANTES del fader y DESPUÉS del trim de entrada (input_trim_*).
// - Su escala 0..1 NO es lineal: va por tramos en dB. METER_TABLE guarda los puntos medidos.
// - La ganancia del previo de la Apollo SÍ se puede leer (no escribir): está en la propiedad
//   apollo_data de la pista, que LUNA solo entrega pidiendo la ruta con "?access=true". Es la
//   ficha del canal en Console: kPropGain (dB), kPropPad, kProp48VEnable, kPropLowCut...
//   apollo_data_count sube con cada cambio (visto en LUNA 3.1.2 girando la rueda de una Twin).

/** [valor del medidor, dBFS], medidos en LUNA 3.1.2 (de mayor a menor). */
const METER_TABLE = [
  [1.0, 0], [0.9697, -1], [0.9091, -3], [0.8182, -6], [0.7273, -9], [0.6364, -12],
  [0.4545, -18], [0.3636, -21], [0.3182, -24], [0.2727, -27], [0.2424, -30],
  [0.2121, -33], [0.1818, -36], [0.1273, -42], [0.0779, -48], [0.039, -54],
];
/** Por debajo de esto LUNA deja de enviar el medidor: lo tratamos como "sin señal". */
const FLOOR_DB = -54;

/** Texto traducido (i18n.js + strings.js); sin ellos, la clave. */
const tr = (k, p) => (globalThis.I18N ? globalThis.I18N.t(k, p) : k);
/**
 * La versión del texto para la interfaz en uso: con Apollo (previos de UA) el texto de siempre;
 * con cualquier otra interfaz, la variante `<clave>Any` si existe (sin UAD Console ni rueda de la Apollo).
 */
const ak = (k) => (AddOnLogic.apollo || !globalThis.I18N?.dict?.es?.[`${k}Any`] ? k : `${k}Any`);

const AddOnLogic = {
  METER_TABLE,
  FLOOR_DB,
  TARGET_DB: -12,
  /** Objetivos elegibles: picos (peak) o media aproximada (avg), en dBFS. El primero es el de siempre. */
  TARGETS: [
    { id: 'peak12', mode: 'peak', db: -12, key: 'tgPeak12' },
    { id: 'peak10', mode: 'peak', db: -10, key: 'tgPeak10' },
    { id: 'peak6', mode: 'peak', db: -6, key: 'tgPeak6' },
    { id: 'avg18', mode: 'avg', db: -18, key: 'tgAvg18' },
    { id: 'avg20', mode: 'avg', db: -20, key: 'tgAvg20' },
  ],
  /** Cuenta atrás antes de medir (s): tiempo para coger el instrumento o llegar al micro. 0 = sin cuenta. */
  COUNT_IN_OPTIONS: [0, 3, 5],
  COUNT_IN_DEFAULT: 3,
  /** Duración de la medición (s). */
  DURATION_OPTIONS: [5, 10],
  DURATION_DEFAULT: 5,
  /** Un valor guardado (texto o número) si está en la lista; si no, el de por defecto. */
  pickOption(value, options, fallback) {
    const n = Number(value);
    return value !== null && value !== '' && options.includes(n) ? n : fallback;
  },
  /**
   * Lo medido, con otro objetivo: para volver a pedir consejo al cambiar el objetivo sin medir otra vez.
   * Se guarda el trim que había al medir, que es el que corresponde a los picos medidos.
   */
  retarget(input, tg) {
    return input && { ...input, mode: tg.mode, targetDb: tg.db };
  },
  /** Con objetivo de media, el trim nunca deja los picos por encima de esto. */
  PEAK_GUARD_DB: -1,
  TOLERANCE_DB: 2,
  /** El trim de entrada de LUNA llega hasta +12 dB (taper "+12"). */
  TRIM_MAX_DB: 12,
  TRIM_MIN_DB: -24,

  /** Valor del medidor (0..1) a dBFS. undefined si no hay señal medible. */
  meterToDb(level) {
    if (typeof level !== 'number' || !(level > 0)) return undefined;
    if (level >= 1) return 0;
    const last = METER_TABLE[METER_TABLE.length - 1];
    if (level < last[0]) return undefined; // por debajo de -54 dBFS
    for (let i = 1; i < METER_TABLE.length; i++) {
      const [l1, d1] = METER_TABLE[i - 1];
      const [l2, d2] = METER_TABLE[i];
      if (level >= l2) return d2 + ((level - l2) / (l1 - l2)) * (d1 - d2);
    }
    return undefined;
  },

  /** dBFS a posición del medidor (0..1), para dibujar la marca del objetivo. */
  dbToMeter(db) {
    if (db >= 0) return 1;
    for (let i = 1; i < METER_TABLE.length; i++) {
      const [l1, d1] = METER_TABLE[i - 1];
      const [l2, d2] = METER_TABLE[i];
      if (db >= d2) return l2 + ((db - d2) / (d1 - d2)) * (l1 - l2);
    }
    return 0;
  },

  formatDb(db) {
    if (typeof db !== 'number') return '—';
    const r = Math.round(db * 10) / 10;
    return `${r > 0 ? '+' : ''}${r.toFixed(1)} dB`;
  },

  // ---------- Interfaz: Apollo o cualquier otra ----------
  /** true si la sesión usa previos de UA (Apollo): knob del previo y textos de UAD Console. */
  apollo: true,

  /**
   * ¿Llega de verdad la ficha del previo de un Apollo (UAD Console) en alguna pista? Se mira el dato,
   * no solo la marca de LUNA: una interfaz que LUNA marque "con previo" sin ficha de Console se trata
   * como otra interfaz. `items`: [{ preamp }] con lo leído por readPreamp.
   */
  sessionHasApollo(items) {
    return items.some((x) => typeof x?.preamp?.gainDb === 'number');
  },

  /**
   * Si una pista se mide por defecto (sin que el usuario lo haya elegido): con Apollo, las que
   * entran por un previo; con otra interfaz (LUNA no marca sus previos), las que tienen una entrada.
   */
  defaultIncluded(track, apollo = AddOnLogic.apollo) {
    return apollo ? track.hasPreamp?.value === true : !!AddOnLogic.inputName(track);
  },

  /** Pistas de audio que se pueden medir, con si entran por un previo de la Apollo. */
  inputTracks(session) {
    return session.visibleTracks
      .filter((t) => (t.trackType.value ?? 'audio') === 'audio')
      .map((t) => ({
        id: t.id,
        name: t.name.value ?? t.id,
        hasPreamp: t.hasPreamp.value === true,
        inputName: AddOnLogic.inputName(t),
        supportsHiZ: AddOnLogic.supportsHiZ(t),
      }));
  },

  /**
   * Rango de ganancia del previo en el knob, en dB, por defecto. En la Twin X Gen 1 del usuario, con
   * previo Unison, LUNA y Console no bajan de 30 dB. Otros Apollo pueden bajar más: entonces la escala
   * se amplía con lo que informa el aparato (rangeFor) o al calibrar girando de tope a tope.
   */
  GAIN_MIN_DB: 30,
  GAIN_MAX_DB: 65,
  defaultRange() {
    return { min: AddOnLogic.GAIN_MIN_DB, max: AddOnLogic.GAIN_MAX_DB };
  },

  /**
   * Rango calibrado a partir de lo visto al girar, o undefined si no es creíble (menos de 10 dB).
   * El mínimo lo dice el aparato: en la Twin del usuario nunca baja de 30, pero otros Apollo sí pueden.
   */
  calibratedRange(min, max) {
    if (typeof min !== 'number' || typeof max !== 'number' || max > 80 || min < 0) return undefined;
    if (max - min < 10) return undefined;
    return { min, max };
  },

  /**
   * El rango que se dibuja: el guardado (calibrado) o 30-65, ampliado si el previo informa de una
   * ganancia fuera de él (otro modelo de Apollo), redondeando a 5 dB.
   */
  rangeFor(saved, gainDb) {
    const base = AddOnLogic.calibratedRange(saved?.min, saved?.max) ?? AddOnLogic.defaultRange();
    if (typeof gainDb !== 'number') return base;
    return {
      min: gainDb < base.min ? Math.max(0, Math.floor(gainDb / 5) * 5) : base.min,
      max: gainDb > base.max ? Math.ceil(gainDb / 5) * 5 : base.max,
    };
  },

  /** Marcas de la escala: una cada 5 dB; con número los extremos y las decenas que no los pisan. */
  scaleMarks({ min, max } = AddOnLogic.defaultRange()) {
    const marks = [];
    const add = (db) => {
      const ends = db === min || db === max;
      const label = ends || (db % 10 === 0 && db - min >= 4 && max - db >= 4);
      marks.push({ db, major: label, label });
    };
    add(min);
    for (let db = Math.ceil((min + 1) / 5) * 5; db < max; db += 5) add(db);
    add(max);
    return marks;
  },
  /** Recorrido del knob: de -135° (mínimo) a +135° (máximo). */
  KNOB_SWEEP_DEG: 270,

  /**
   * Saca los ajustes del previo de apollo_data (la ficha del canal en Console).
   * Solo mira las propiedades de primer nivel: las de dentro son de los plugins.
   * Devuelve undefined si no es una ficha de canal.
   */
  parseApolloData(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.children)) return undefined;
    const p = {};
    for (const c of data.children) if (c?.name === 'property' && c.attributes?.id) p[c.attributes.id] = c.text;
    const num = (v) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
    const on = (v) => (v === undefined ? undefined : v === '1' || v === 'true');
    const preamp = data.children.find((c) => c?.name === 'preamp_effect');
    return {
      gainDb: num(p.kPropGain),
      pad: on(p.kPropPad),
      phantom: on(p.kProp48VEnable),
      lowCut: on(p.kPropLowCut),
      phase: on(p.kPropPhaseInvert),
      preampName: preamp?.children?.find((c) => c.name === 'plugin_name')?.text,
    };
  },

  /** Lee el previo de la pista. undefined si la pista no tiene ficha de la Apollo. */
  async readPreamp(luna, track) {
    const r = await luna.raw.get(`${track.path}?access=true`, {
      children: false, commands: false, flatvalue: true, propfilter: ['apollo_data', 'apollo_data_count'],
    });
    const info = AddOnLogic.parseApolloData(r?.properties?.apollo_data);
    return info && { ...info, count: r.properties.apollo_data_count };
  },

  /**
   * Sigue el previo de la pista: onPreamp(info) al empezar y cada vez que cambia.
   * LUNA avisa cuando sube apollo_data_count (unas 2-3 veces por segundo mientras giras la rueda;
   * más rápido no lo da), y entonces se relee la ficha. Por si se pierde un aviso (p. ej. al
   * reconectar), también se comprueba cada `fallbackMs`. Devuelve stop(); stop.first es la 1.ª lectura.
   */
  watchPreamp(luna, track, onPreamp, { fallbackMs = 2000 } = {}) {
    let stopped = false;
    let lastKey;
    let busy = false;
    let again = false;
    let timer;
    const read = async () => {
      if (busy) { again = true; return; } // ya se está leyendo: se repite al acabar
      busy = true;
      try {
        do {
          again = false;
          const info = await AddOnLogic.readPreamp(luna, track).catch(() => null);
          if (stopped || info === null) break; // lectura fallida: lo reintenta el respaldo
          const key = JSON.stringify(info ?? null);
          if (key !== lastKey) { lastKey = key; onPreamp(info); }
        } while (again && !stopped);
      } finally {
        busy = false;
      }
    };
    const off = luna.raw.subscribe(track.path, (e) => {
      if (!stopped && String(e?.path ?? '').endsWith('apollo_data_count')) read();
    });
    const poll = () => { if (!stopped) read().finally(() => { if (!stopped) timer = setTimeout(poll, fallbackMs); }); };
    const first = read().then(() => { if (!stopped) timer = setTimeout(poll, fallbackMs); });
    return Object.assign(() => { stopped = true; clearTimeout(timer); off(); }, { first });
  },

  /** Ganancia (dB) a ángulo del knob, en grados (0 = arriba). Se limita al rango del previo. */
  gainToAngle(db, { min: lo, max: hi } = AddOnLogic.defaultRange()) {
    const sweep = AddOnLogic.KNOB_SWEEP_DEG;
    const v = Math.min(hi, Math.max(lo, typeof db === 'number' ? db : lo));
    return -sweep / 2 + ((v - lo) / (hi - lo)) * sweep;
  },

  /**
   * A qué ganancia poner el previo según la medición: la ganancia con la que se midió más el
   * cambio que pide el asistente, dentro del rango. undefined si no se sabe o no hay que tocarlo.
   */
  targetGain(result) {
    if (!result || typeof result.gainDb !== 'number' || typeof result.preampChangeDb !== 'number') return undefined;
    const { min: lo, max: hi } = result.range ?? AddOnLogic.defaultRange();
    return Math.min(hi, Math.max(lo, result.gainDb + result.preampChangeDb));
  },

  /** Nombre corto de la entrada para la tira: "MIC/LINE/HIZ 1" → "HIZ 1", "MIC/LINE 2" → "IN 2". */
  shortInput(name) {
    if (!name) return '—';
    const n = name.match(/(\d+)\s*$/)?.[1];
    if (/HI-?Z/i.test(name)) return n ? `HIZ ${n}` : 'HIZ';
    if (/^MIC/i.test(name)) return n ? `IN ${n}` : name;
    return name.length > 10 ? `${name.slice(0, 9)}…` : name;
  },

  /** Resultado en pocas palabras, para la tira: { icon, text }. */
  shortResult(result) {
    if (!result) return { icon: '', text: '' };
    const sign = (v) => `${v > 0 ? '+' : ''}${v}`;
    switch (result.status) {
      case 'ok': return { icon: '✅', text: tr('srOk') };
      case 'none': return { icon: '❔', text: tr('srNone') };
      case 'clip': return { icon: '⛔', text: tr('srPreamp', { v: sign(result.preampChangeDb) }) };
      default: return { icon: result.status === 'low' ? '⬆️' : '⬇️', text: tr('srPreamp', { v: sign(result.preampChangeDb) }) };
    }
  },

  /**
   * Avisos al medir varias entradas a la vez. `channels`: [{ label, track }].
   * Devuelve { block, messages }: block=true si no se puede medir (misma pista dos veces).
   */
  channelWarnings(channels) {
    const messages = [];
    let block = false;
    const used = channels.filter((c) => c.track);
    for (let i = 0; i < used.length; i++) {
      for (let j = i + 1; j < used.length; j++) {
        const a = used[i];
        const b = used[j];
        if (a.track.id === b.track.id) {
          block = true;
          messages.push(tr('warnSameTrack', { a: a.label, b: b.label }));
          continue;
        }
        const ia = AddOnLogic.inputName(a.track);
        if (ia && ia === AddOnLogic.inputName(b.track)) {
          messages.push(tr('warnSameInput', { a: a.label, b: b.label, input: ia }));
        }
      }
    }
    return { block, messages };
  },

  /** Como withInputMonitor, para varias pistas a la vez (cada una vuelve a como estaba). */
  async withInputMonitors(tracks, fn) {
    const unique = [...new Map(tracks.map((t) => [t.id, t])).values()];
    const run = (i) => (i >= unique.length ? fn() : AddOnLogic.withInputMonitor(unique[i], () => run(i + 1)));
    return run(0);
  },

  /** Lo que se conecta a la entrada. LUNA no informa de ello: lo elige el usuario. */
  get SOURCES() {
    return {
      mic: { label: tr('srcMicLabel'), play: tr('srcMicPlay') },
      hiz: { label: tr('srcHizLabel'), play: tr('srcHizPlay') },
      line: { label: tr('srcLineLabel'), play: tr('srcLinePlay') },
    };
  },

  /** Nombre de la entrada de la Apollo asignada a la pista, p. ej. "MIC/LINE/HIZ 1". */
  inputName(track) {
    const d = track.inputDesc.value;
    return (d && typeof d === 'object' && (d.name ?? d.Name?.[0])) || '';
  },

  /**
   * ¿La entrada tiene jack Hi-Z? LUNA marca IOType "MicLineHiZ" también en entradas SIN Hi-Z
   * (visto en MIC/LINE 2 de una Apollo), así que la única pista fiable es el nombre.
   * LUNA tampoco dice si hay algo enchufado en el jack Hi-Z.
   */
  supportsHiZ(track) {
    return /HI-?Z/i.test(AddOnLogic.inputName(track));
  },

  /** Aviso para la fuente elegida en esta pista, o '' si todo cuadra. */
  sourceWarning(source, track) {
    if (source === 'hiz' && !AddOnLogic.supportsHiZ(track)) {
      return tr('swHizMissing', { name: AddOnLogic.inputName(track) || tr('noInput') });
    }
    if (source !== 'hiz' && AddOnLogic.supportsHiZ(track)) {
      return tr('swHizPriority');
    }
    return '';
  },

  /** Los controles de trim de entrada de la pista: uno si es mono, dos si es estéreo. */
  trimControls(track) {
    const mono = track.controls.get('input_trim_mono');
    if (mono) return [mono];
    return ['input_trim_left', 'input_trim_right'].map((n) => track.controls.get(n)).filter(Boolean);
  },

  /** Trim actual en dB (el primero si hay dos). */
  trimDb(track) {
    const c = AddOnLogic.trimControls(track)[0];
    const v = c?.real.value;
    return typeof v === 'number' ? v : 0;
  },

  /**
   * Empieza a medir el medidor de la pista. Devuelve { stop() } y stop() devuelve
   * { peakDb, clipped }: el pico máximo (dBFS, tras el trim) y si LUNA marcó saturación.
   */
  startMeasurement(track) {
    let maxLevel = 0;
    let clipped = false;
    let energy = 0;
    let reads = 0;
    // LUNA mantiene encendido el indicador de saturación y un add-on no puede apagarlo, así que
    // solo cuenta si se enciende DURANTE la medición (o si el nivel llega a 0 dBFS).
    // Ojo: LUNA solo envía el medidor mientras alguien lo escucha; main.js lo escucha siempre,
    // así que este valor de partida está al día.
    const clipBefore = (track.meter.clip.value ?? []).map((c) => !!c);
    const read = (countAvg = true) => {
      // Solo `level`: el `peak` de LUNA es un pico retenido y puede traer un valor de antes de medir.
      let loud = 0;
      for (const l of track.meter.level.value ?? []) {
        if (typeof l !== 'number') continue;
        if (l > maxLevel) maxLevel = l;
        if (l > loud) loud = l;
      }
      // Media aproximada: cada lectura (~30 por segundo) cuenta como una senoide de su pico; se ignora el silencio.
      const db = AddOnLogic.meterToDb(loud);
      if (countAvg && typeof db === 'number') { energy += 10 ** (db / 10) / 2; reads++; }
      (track.meter.clip.value ?? []).forEach((c, i) => {
        if (c && !clipBefore[i]) clipped = true;
      });
    };
    const off = track.meter.onChange(read);
    return {
      stop() {
        read(false); // los avisos llegan un instante tarde: última lectura para el pico (no cuenta para la media, ya se contó)
        off();
        if (maxLevel >= 0.999) clipped = true;
        return { peakDb: AddOnLogic.meterToDb(maxLevel), avgDb: reads ? 10 * Math.log10(energy / reads) : undefined, clipped };
      },
    };
  },

  /**
   * El asistente. A partir de lo medido y del trim, dice qué hacer con el previo.
   * status: 'none' (sin señal) | 'clip' | 'hot' | 'ok' | 'low'.
   * preampChangeDb: cuánto girar el previo (+ subir, - bajar), redondeado a 1 dB.
   */
  analyze({ peakDb, avgDb, clipped, trimDb = 0, gainDb, range = AddOnLogic.defaultRange(), source = 'mic', mode = 'peak', targetDb = AddOnLogic.TARGET_DB, toleranceDb = AddOnLogic.TOLERANCE_DB }) {
    const r = AddOnLogic.analyzeLevel({ peakDb, avgDb, clipped, trimDb, source, mode, targetDb, toleranceDb });
    if (typeof gainDb !== 'number') return r;
    r.gainDb = gainDb;
    r.range = range;
    if (r.status === 'none' || r.status === 'ok') return r;
    const to = AddOnLogic.targetGain(r);
    const wanted = gainDb + r.preampChangeDb;
    let extra = tr('aGainTo', { gain: gainDb, to });
    if (wanted > range.max) extra = tr('aGainMax', { gain: gainDb, max: range.max });
    else if (wanted < range.min) extra = tr('aGainMin', { gain: gainDb, min: range.min });
    r.advice += extra;
    return r;
  },

  /** El cálculo de analyze() sin saber la ganancia del previo. */
  analyzeLevel({ peakDb, avgDb, clipped, trimDb, source, mode = 'peak', targetDb, toleranceDb }) {
    if (typeof peakDb !== 'number' && !clipped) {
      return { status: 'none', mode, targetDb, title: tr('tNone'), advice: AddOnLogic.noSignalAdvice(source) };
    }
    // El medidor está después del trim: deshacemos el trim para saber el nivel real en el conversor.
    const converterDb = typeof peakDb === 'number' ? peakDb - trimDb : 0;
    const avgMode = mode === 'avg' && typeof avgDb === 'number';
    const levelDb = avgMode ? avgDb - trimDb : converterDb; // lo que se compara con el objetivo
    let change = Math.round(targetDb - levelDb);
    // Con objetivo de media, no pedir tanta ganancia que los picos pasen del límite.
    const guarded = avgMode && change > AddOnLogic.PEAK_GUARD_DB - converterDb;
    if (guarded) change = Math.floor(AddOnLogic.PEAK_GUARD_DB - converterDb);
    const base = { mode: avgMode ? 'avg' : 'peak', targetDb, levelDb, converterDb, guarded };
    const guardNote = guarded ? tr('aPeakGuard', { db: AddOnLogic.PEAK_GUARD_DB }) : '';
    if (clipped || converterDb >= -0.5) {
      const down = Math.max(6, -change);
      return {
        ...base,
        status: 'clip',
        preampChangeDb: -down,
        title: tr('tClip'),
        advice: tr(ak('aClip'), { down }) + (source === 'hiz' ? tr('aClipHiz') : ''),
      };
    }
    if (Math.abs(change) <= toleranceDb) {
      return {
        ...base,
        status: 'ok',
        preampChangeDb: 0,
        title: tr('tOk'),
        advice: avgMode
          ? tr('aOkAvg', { avg: AddOnLogic.formatDb(levelDb), target: targetDb })
          : tr('aOk', { peak: AddOnLogic.formatDb(converterDb), target: targetDb }),
      };
    }
    if (change < 0) {
      return {
        ...base,
        status: 'hot',
        preampChangeDb: change,
        title: tr('tHot'),
        advice: tr(ak('aHot'), { db: -change }),
      };
    }
    return {
      ...base,
      status: 'low',
      preampChangeDb: change,
      title: tr('tLow'),
      advice: tr(ak('aLow'), { db: change }) + guardNote,
    };
  },

  /** Qué revisar cuando no llega señal, según lo que haya conectado. */
  noSignalAdvice(source) {
    const key = { mic: 'nsMic', hiz: 'nsHiz', line: 'nsLine', any: 'nsAny' }[source] ?? 'nsAny';
    return tr('nsWrap', { src: tr(key), common: tr(ak('nsCommon')) });
  },


  /**
   * Trim digital que deja el nivel (picos o media, según el objetivo) en el objetivo, limitado al
   * rango del trim. Con objetivo de media, los picos nunca pasan de PEAK_GUARD_DB.
   * undefined cuando no tiene sentido (sin señal o saturando).
   */
  trimSuggestion(result, targetDb = result?.targetDb ?? AddOnLogic.TARGET_DB) {
    if (!result || result.status === 'none' || result.status === 'clip') return undefined;
    const level = result.levelDb ?? result.converterDb;
    let want = Math.round((targetDb - level) * 10) / 10;
    if (result.mode === 'avg') want = Math.min(want, Math.floor((AddOnLogic.PEAK_GUARD_DB - result.converterDb) * 10) / 10);
    return Math.min(AddOnLogic.TRIM_MAX_DB, Math.max(AddOnLogic.TRIM_MIN_DB, want));
  },

  /** Aplica el trim (dB) a la pista. Un solo paso de deshacer. */
  async applyTrim(session, track, db) {
    const controls = AddOnLogic.trimControls(track);
    if (controls.length === 1) return controls[0].real.set(db); // un clic: el SDK hace touch y lo deja en el historial
    await session.transaction(tr('undoTrim'), async () => {
      for (const c of controls) await c.real.set(db);
    });
  },

  /**
   * Trim automático tras medir: qué trim poner en cada pista. `items`: [{ track, result }].
   * Se salta las pistas sin señal o saturando (el trim no arregla una saturación) y las que ya
   * tienen ese trim (menos de 0.5 dB de diferencia). Devuelve [{ track, db }].
   */
  autoTrimPlan(items) {
    const plan = [];
    for (const { track, result } of items) {
      const db = AddOnLogic.trimSuggestion(result);
      if (db === undefined || AddOnLogic.trimControls(track).length === 0) continue;
      if (Math.abs(db - AddOnLogic.trimDb(track)) < 0.5) continue;
      plan.push({ track, db });
    }
    return plan;
  },

  /** Qué hace el trim automático con esta pista y por qué, en una frase (antes de aplicarlo). */
  autoTrimNote(result, currentTrimDb = 0) {
    if (!result) return '';
    if (result.status === 'none') return tr('atNone');
    if (result.status === 'clip') return tr('atClip');
    const db = AddOnLogic.trimSuggestion(result);
    if (db === undefined) return '';
    if (Math.abs(db - currentTrimDb) < 0.5) return tr('atSame', { db: AddOnLogic.formatDb(currentTrimDb) });
    return tr('atApplied', { db: AddOnLogic.formatDb(db), max: db === AddOnLogic.TRIM_MAX_DB ? tr('atMax') : '' });
  },

  /** Aplica el plan de autoTrimPlan como UNA sola entrada de deshacer. */
  async applyTrims(session, plan) {
    if (plan.length === 0) return;
    if (plan.length === 1) return AddOnLogic.applyTrim(session, plan[0].track, plan[0].db);
    await session.transaction(tr('undoAutoTrim'), async () => {
      for (const { track, db } of plan) for (const c of AddOnLogic.trimControls(track)) await c.real.set(db);
    });
  },

  /**
   * Los botones de la pista, como en el mezclador de LUNA: grabar (armar), I (escucha de
   * entrada), S (solo) y M (mute). state() dice cuáles están encendidos; toggle() cambia uno.
   */
  stripButtons(track) {
    return {
      rec: track.recordEnabled.value === true,
      input: track.inputMonitor.value === true,
      solo: track.solo?.on === true,
      mute: track.mute?.on === true,
    };
  },
  toggleStripButton(track, which) {
    switch (which) {
      case 'rec': return track.recordEnabled.set(track.recordEnabled.value !== true);
      case 'input': return track.inputMonitor.set(track.inputMonitor.value !== true);
      case 'solo': return track.solo.toggle();
      case 'mute': return track.mute.toggle();
      default: return undefined;
    }
  },

  /** Vuelve el trim al valor por defecto de LUNA (0 dB). */
  async resetTrim(session, track) {
    const controls = AddOnLogic.trimControls(track);
    if (controls.length === 1) return controls[0].resetToDefault();
    await session.transaction(tr('undoResetTrim'), async () => {
      for (const c of controls) await c.resetToDefault();
    });
  },

  /**
   * Ejecuta fn() con la escucha de entrada de la pista activada, y después la deja como estaba.
   * Hace falta para que el medidor muestre lo que entra por la Apollo.
   */
  async withInputMonitor(track, fn) {
    const before = track.inputMonitor.value === true;
    if (!before) await track.inputMonitor.set(true);
    try {
      return await fn();
    } finally {
      if (!before) await track.inputMonitor.set(false).catch(() => {});
    }
  },
};

AddOnLogic.ak = ak;
globalThis.AddOnLogic = AddOnLogic;
