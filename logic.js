// Ganancia: lógica sin DOM, para que los tests la prueben contra Luna.MockEngine.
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

const AddOnLogic = {
  METER_TABLE,
  FLOOR_DB,
  TARGET_DB: -12,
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
   * Rango de ganancia del previo en el knob, en dB. En la Twin del usuario, con previo Unison,
   * LUNA y Console no bajan de 30 dB, y el usuario quiere que el knob nunca baje de ahí.
   * Calibrar (girar de tope a tope) puede acortar el rango por arriba o subir el mínimo, nunca bajarlo de 30.
   */
  GAIN_MIN_DB: 30,
  GAIN_MAX_DB: 65,
  defaultRange() {
    return { min: AddOnLogic.GAIN_MIN_DB, max: AddOnLogic.GAIN_MAX_DB };
  },

  /** Rango calibrado a partir de lo visto al girar, o undefined si no es creíble (menos de 10 dB). */
  calibratedRange(min, max) {
    if (typeof min !== 'number' || typeof max !== 'number' || max > 80) return undefined;
    const lo = Math.max(AddOnLogic.GAIN_MIN_DB, min);
    if (max - lo < 10) return undefined;
    return { min: lo, max };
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
      case 'ok': return { icon: '✅', text: 'OK' };
      case 'none': return { icon: '❔', text: 'Sin señal' };
      case 'clip': return { icon: '⛔', text: `Previo ${sign(result.preampChangeDb)}` };
      default: return { icon: result.status === 'low' ? '⬆️' : '⬇️', text: `Previo ${sign(result.preampChangeDb)}` };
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
          messages.push(`${a.label} y ${b.label} usan la misma pista: elige pistas distintas.`);
          continue;
        }
        const ia = AddOnLogic.inputName(a.track);
        if (ia && ia === AddOnLogic.inputName(b.track)) {
          messages.push(`${a.label} y ${b.label} graban de la misma entrada (${ia}): medirán lo mismo.`);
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
  SOURCES: {
    mic: { label: '🎤 Micro', play: 'canta o toca lo más fuerte que vayas a hacerlo en la toma' },
    hiz: {
      label: '🎸 Instrumento (Hi-Z)',
      play: 'toca con el volumen del instrumento como en la toma y con tu ataque más fuerte (rasgueos, golpes de púa o slap)',
    },
    line: { label: '🎛 Línea', play: 'reproduce la parte más fuerte del sinte, la caja de ritmos o el equipo de línea' },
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
      const name = AddOnLogic.inputName(track) || 'sin entrada';
      return `La entrada de esta pista (${name}) no tiene jack Hi-Z. Elige la entrada MIC/LINE/HIZ de tu Apollo en la pista y enchufa el instrumento al jack Hi-Z frontal.`;
    }
    if (source !== 'hiz' && AddOnLogic.supportsHiZ(track)) {
      return 'Ojo: si hay algo enchufado en el jack Hi-Z frontal, la Apollo usa ese jack en lugar del conector trasero.';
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
    // LUNA mantiene encendido el indicador de saturación y un add-on no puede apagarlo, así que
    // solo cuenta si se enciende DURANTE la medición (o si el nivel llega a 0 dBFS).
    // Ojo: LUNA solo envía el medidor mientras alguien lo escucha; main.js lo escucha siempre,
    // así que este valor de partida está al día.
    const clipBefore = (track.meter.clip.value ?? []).map((c) => !!c);
    const read = () => {
      // Solo `level`: el `peak` de LUNA es un pico retenido y puede traer un valor de antes de medir.
      for (const l of track.meter.level.value ?? []) if (typeof l === 'number' && l > maxLevel) maxLevel = l;
      (track.meter.clip.value ?? []).forEach((c, i) => {
        if (c && !clipBefore[i]) clipped = true;
      });
    };
    const off = track.meter.onChange(read);
    return {
      stop() {
        read(); // los avisos del medidor llegan un instante tarde: última lectura del valor actual
        off();
        if (maxLevel >= 0.999) clipped = true;
        return { peakDb: AddOnLogic.meterToDb(maxLevel), clipped };
      },
    };
  },

  /**
   * El asistente. A partir de lo medido y del trim, dice qué hacer con el previo.
   * status: 'none' (sin señal) | 'clip' | 'hot' | 'ok' | 'low'.
   * preampChangeDb: cuánto girar el previo (+ subir, - bajar), redondeado a 1 dB.
   */
  analyze({ peakDb, clipped, trimDb = 0, gainDb, range = AddOnLogic.defaultRange(), source = 'mic', targetDb = AddOnLogic.TARGET_DB, toleranceDb = AddOnLogic.TOLERANCE_DB }) {
    const r = AddOnLogic.analyzeLevel({ peakDb, clipped, trimDb, source, targetDb, toleranceDb });
    if (typeof gainDb !== 'number') return r;
    r.gainDb = gainDb;
    r.range = range;
    if (r.status === 'none' || r.status === 'ok') return r;
    const to = AddOnLogic.targetGain(r);
    const wanted = gainDb + r.preampChangeDb;
    let extra = ` Tu previo está en ${gainDb} dB: ponlo en ${to} dB.`;
    if (wanted > range.max) {
      extra = ` Tu previo está en ${gainDb} dB y solo llega a ${range.max} dB: súbelo al máximo y completa con el trim o acerca la fuente.`;
    } else if (wanted < range.min) {
      extra = ` Tu previo está en ${gainDb} dB y no baja de ${range.min} dB: activa el PAD (-20 dB) o baja la fuente.`;
    }
    r.advice += extra;
    return r;
  },

  /** El cálculo de analyze() sin saber la ganancia del previo. */
  analyzeLevel({ peakDb, clipped, trimDb, source, targetDb, toleranceDb }) {
    if (typeof peakDb !== 'number' && !clipped) {
      return { status: 'none', title: 'No llega señal', advice: AddOnLogic.noSignalAdvice(source) };
    }
    // El medidor está después del trim: deshacemos el trim para saber el nivel real en el conversor.
    const converterDb = typeof peakDb === 'number' ? peakDb - trimDb : 0;
    const change = Math.round(targetDb - converterDb);
    if (clipped || converterDb >= -0.5) {
      const down = Math.max(6, -change);
      return {
        status: 'clip',
        converterDb,
        preampChangeDb: -down,
        title: '¡Satura!',
        advice:
          `La señal ha llegado al máximo y se ha distorsionado. Baja la ganancia del previo al menos ${down} dB ` +
          '(en UAD Console o con la ruedecilla de la Apollo) y vuelve a medir. El trim digital no arregla esto: la saturación ocurre antes.' +
          (source === 'hiz'
            ? ' Si el previo ya está al mínimo, baja el volumen del instrumento o apaga el boost: las pastillas activas pueden saturar la entrada Hi-Z.'
            : ''),
      };
    }
    if (Math.abs(change) <= toleranceDb) {
      return {
        status: 'ok',
        converterDb,
        preampChangeDb: 0,
        title: 'Nivel correcto',
        advice: `Tus picos llegan a ${AddOnLogic.formatDb(converterDb)}FS, cerca del objetivo de ${targetDb} dBFS. ¡Listo para grabar!`,
      };
    }
    if (change < 0) {
      return {
        status: 'hot',
        converterDb,
        preampChangeDb: change,
        title: 'Un poco fuerte',
        advice: `Baja la ganancia del previo unos ${-change} dB (en UAD Console o con la ruedecilla de la Apollo) y vuelve a medir.`,
      };
    }
    return {
      status: 'low',
      converterDb,
      preampChangeDb: change,
      title: 'Demasiado bajo',
      advice: `Sube la ganancia del previo unos ${change} dB (en UAD Console o con la ruedecilla de la Apollo) y vuelve a medir.`,
    };
  },

  /** Qué revisar cuando no llega señal, según lo que haya conectado. */
  noSignalAdvice(source) {
    const common = 'Comprueba que la pista tiene la entrada correcta de la Apollo y que la ganancia del previo no está al mínimo.';
    const bySource = {
      mic:
        'Revisa el cable XLR. Si el micro es de condensador, activa la alimentación 48V en UAD Console ' +
        '(nunca en un micro de cinta antiguo: puede dañarlo).',
      hiz:
        'Enchufa el instrumento al jack Hi-Z frontal de la Apollo (no al trasero), sube el volumen del instrumento ' +
        'y, si tiene pastillas activas, comprueba la pila.',
      line: 'Comprueba que el equipo está encendido, con su volumen de salida subido, y conectado a la entrada de línea.',
      any:
        'Revisa el cable y que lo conectado esté encendido y con volumen. Si es un micro de condensador, activa los 48V; ' +
        'si es una guitarra o un bajo, enchúfalo al jack Hi-Z frontal.',
    };
    return `No he medido nada. ${bySource[source] ?? bySource.any} ${common} Luego vuelve a medir.`;
  },

  /**
   * Trim digital que deja los picos en el objetivo, limitado al rango del trim.
   * undefined cuando no tiene sentido (sin señal o saturando).
   */
  trimSuggestion(result, targetDb = AddOnLogic.TARGET_DB) {
    if (!result || result.status === 'none' || result.status === 'clip') return undefined;
    const want = Math.round((targetDb - result.converterDb) * 10) / 10;
    return Math.min(AddOnLogic.TRIM_MAX_DB, Math.max(AddOnLogic.TRIM_MIN_DB, want));
  },

  /** Aplica el trim (dB) a la pista. Un solo paso de deshacer. */
  async applyTrim(session, track, db) {
    const controls = AddOnLogic.trimControls(track);
    if (controls.length === 1) return controls[0].real.set(db); // un clic: el SDK hace touch y lo deja en el historial
    await session.transaction('Ajustar trim de entrada', async () => {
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
    if (result.status === 'none') return 'Trim automático: no aplicado, no llegó señal.';
    if (result.status === 'clip') return 'Trim automático: no aplicado, la señal satura. Baja antes el previo.';
    const db = AddOnLogic.trimSuggestion(result);
    if (db === undefined) return '';
    if (Math.abs(db - currentTrimDb) < 0.5) return `Trim automático: sin cambios, ya estaba en ${AddOnLogic.formatDb(currentTrimDb)}.`;
    return `Trim automático: aplicado ${AddOnLogic.formatDb(db)}${db === AddOnLogic.TRIM_MAX_DB ? ' (el máximo; sube también el previo)' : ''}.`;
  },

  /** Aplica el plan de autoTrimPlan como UNA sola entrada de deshacer. */
  async applyTrims(session, plan) {
    if (plan.length === 0) return;
    if (plan.length === 1) return AddOnLogic.applyTrim(session, plan[0].track, plan[0].db);
    await session.transaction('Trim automático', async () => {
      for (const { track, db } of plan) for (const c of AddOnLogic.trimControls(track)) await c.real.set(db);
    });
  },

  /** Vuelve el trim al valor por defecto de LUNA (0 dB). */
  async resetTrim(session, track) {
    const controls = AddOnLogic.trimControls(track);
    if (controls.length === 1) return controls[0].resetToDefault();
    await session.transaction('Restablecer trim de entrada', async () => {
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

globalThis.AddOnLogic = AddOnLogic;
