// Se ejecuta contra Luna.MockEngine: no hace falta LUNA. `npm test`.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna; // logic.js es un script clásico que lee la global Luna
await import('../i18n.js'); // los textos: los tests comprueban el español
await import('../strings.js');
await import('../logic.js');
const L = globalThis.AddOnLogic;

const TRACK = '/sessions/abc/tracks/Voz';
const METER = `${TRACK}/outputs/main/meters/level`;
const TRIM = `${TRACK}/controls/input_trim_mono`;

async function connected() {
  const engine = new Luna.MockEngine();
  engine.addSession('abc', { name: 'Demo', tracks: ['Voz'] });
  // El trim de entrada que LUNA 3.1.2 pone en una pista mono (visto en la pista de prueba).
  engine.addNode(TRIM, {
    properties: {
      uid: 'ctl_trim', name: 'input_trim_mono', control_type: 'input_trim_mono', value: 0, real_value: 0,
      normalized_value: 0.7818181818, string_value: '0.0', automatable: true, discrete: false, num_steps: 0,
      initialized: true, touch_count: 0, real_values: [], string_values: [], taper: '+12',
    },
    // Los comandos que LUNA tiene en cada control (hechos 85 y 92 de EVIDENCE.md).
    commands: {
      set_touch: () => null,
      set_control_default_value: (_data, eng, path) => { eng.setValue(path, 'real_value', 0); return 0; },
    },
  });
  engine.setValue(TRACK, 'has_preamp', true);
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  await session.tracks.load();
  const track = session.tracks.byId('Voz');
  await Promise.all([track.loadStrip(), track.controls.load()]);
  return { engine, luna, session, track };
}

const pushMeter = async (engine, level, clip = 0) => {
  engine.setValue(METER, 'level', [level]);
  engine.setValue(METER, 'clip', [clip]);
  await engine.settled();
};

describe('Escala del medidor (medida en LUNA 3.1.2)', () => {
  it('convierte los puntos medidos a dBFS', () => {
    for (const [level, db] of L.METER_TABLE) expect(L.meterToDb(level)).toBeCloseTo(db, 1);
  });
  it('interpola entre puntos y vuelve con dbToMeter', () => {
    expect(L.meterToDb(L.dbToMeter(-15))).toBeCloseTo(-15, 1);
    expect(L.meterToDb(L.dbToMeter(-39))).toBeCloseTo(-39, 1);
  });
  it('sin señal o por debajo de -54 dBFS no da número', () => {
    expect(L.meterToDb(0)).toBeUndefined();
    expect(L.meterToDb(undefined)).toBeUndefined();
    expect(L.meterToDb(0.02)).toBeUndefined();
  });
});

describe('Asistente', () => {
  it('nivel correcto cerca de -12 dBFS', () => {
    const r = L.analyze({ peakDb: -11, clipped: false });
    expect(r.status).toBe('ok');
    expect(r.preampChangeDb).toBe(0);
  });
  it('demasiado bajo: pide subir el previo', () => {
    const r = L.analyze({ peakDb: -24, clipped: false });
    expect(r).toMatchObject({ status: 'low', preampChangeDb: 12 });
    expect(r.advice).toContain('Sube la ganancia del previo unos 12 dB');
  });
  it('fuerte sin saturar: pide bajar', () => {
    expect(L.analyze({ peakDb: -4, clipped: false })).toMatchObject({ status: 'hot', preampChangeDb: -8 });
  });
  it('saturación: pide bajar al menos 6 dB', () => {
    expect(L.analyze({ peakDb: -3, clipped: true })).toMatchObject({ status: 'clip', preampChangeDb: -9 });
    expect(L.analyze({ peakDb: 0, clipped: true })).toMatchObject({ status: 'clip', preampChangeDb: -12 });
    expect(L.analyze({ peakDb: undefined, clipped: true }).status).toBe('clip');
  });
  it('sin señal', () => {
    expect(L.analyze({ peakDb: undefined, clipped: false }).status).toBe('none');
  });
  it('descuenta el trim: con trim -12 un pico de -12 es 0 dBFS en el conversor (satura)', () => {
    const r = L.analyze({ peakDb: -12, clipped: false, trimDb: -12 });
    expect(r.converterDb).toBe(0);
    expect(r.status).toBe('clip');
  });
  it('descuenta el trim: con trim +6 un pico de -12 es -18 en el conversor (bajo)', () => {
    expect(L.analyze({ peakDb: -12, clipped: false, trimDb: 6 })).toMatchObject({ status: 'low', preampChangeDb: 6 });
  });
  it('sugiere un trim que deja los picos en -12, dentro del rango del trim', () => {
    expect(L.trimSuggestion(L.analyze({ peakDb: -15, clipped: false }))).toBe(3);
    expect(L.trimSuggestion(L.analyze({ peakDb: -40, clipped: false }))).toBe(12);
    expect(L.trimSuggestion(L.analyze({ peakDb: -1, clipped: true }))).toBeUndefined();
  });
});

describe('Con LUNA (simulado)', () => {
  it('lista las pistas de audio y marca las que entran por un previo', async () => {
    const { session } = await connected();
    expect(L.inputTracks(session)).toMatchObject([{ id: 'Voz', name: 'Voz', hasPreamp: true }]);
  });

  it('mide el pico máximo del periodo, en dBFS', async () => {
    const { engine, track } = await connected();
    const m = L.startMeasurement(track);
    await pushMeter(engine, L.dbToMeter(-20));
    await pushMeter(engine, L.dbToMeter(-9));
    await pushMeter(engine, L.dbToMeter(-30));
    const r = m.stop();
    expect(r.peakDb).toBeCloseTo(-9, 1);
    expect(r.clipped).toBe(false);
  });

  it('una saturación de antes de medir no cuenta; una nueva sí', async () => {
    const { engine, track } = await connected();
    // Como main.js: el medidor se escucha todo el rato (LUNA solo lo envía mientras alguien escucha).
    track.meter.onChange(() => {});
    await pushMeter(engine, 0.5, 1); // CLIP ya encendido antes
    const m1 = L.startMeasurement(track);
    await pushMeter(engine, L.dbToMeter(-12), 1);
    expect(m1.stop().clipped).toBe(false);

    await pushMeter(engine, 0.5, 0);
    const m2 = L.startMeasurement(track);
    await pushMeter(engine, L.dbToMeter(-2), 1); // se enciende durante la medición
    expect(m2.stop().clipped).toBe(true);
  });

  it('activa la escucha de entrada solo mientras mide y la deja como estaba', async () => {
    const { engine, track } = await connected();
    expect(engine.value(TRACK, 'input_monitor')).toBe(false);
    let during;
    await L.withInputMonitor(track, async () => {
      await engine.settled();
      during = engine.value(TRACK, 'input_monitor');
    });
    await engine.settled();
    expect(during).toBe(true);
    expect(engine.value(TRACK, 'input_monitor')).toBe(false);
  });

  it('si la escucha ya estaba activada, no la apaga', async () => {
    const { engine, track } = await connected();
    await track.inputMonitor.set(true);
    await engine.settled();
    await L.withInputMonitor(track, async () => {});
    await engine.settled();
    expect(engine.value(TRACK, 'input_monitor')).toBe(true);
  });

  it('aplica el trim como una sola edición (touch on/off) y lo restablece', async () => {
    const { engine, session, track } = await connected();
    await L.applyTrim(session, track, 3);
    await engine.settled();
    expect(engine.value(TRIM, 'real_value')).toBe(3);
    expect(L.trimDb(track)).toBe(3);
    // El SDK rodea la escritura con set_touch (on, escribir, off): una entrada en deshacer.
    const reqs = engine.requests.filter((r) => r.path.includes('input_trim_mono')).map((r) => r.path.split('/').pop());
    expect(reqs).toEqual(['set_touch', 'real_value', 'set_touch']);
    await L.resetTrim(session, track);
    await engine.settled();
    expect(engine.requests.some((r) => r.path.endsWith('input_trim_mono/set_control_default_value'))).toBe(true);
  });
});

describe('Instrumento Hi-Z', () => {
  // input_desc tal como lo da LUNA 3.1.2 con una Apollo (copiado de la pista TRACK).
  const desc = (name, index) => ({
    name, stem_format: 'mono', device_channels: [index - 1], IOType: ['MicLineHiZ'],
    ChannelIndex: [index], Name: [name], DeviceHwID: [921901911], hardware_index: 0,
  });

  it('reconoce el jack Hi-Z por el nombre de la entrada, no por IOType', async () => {
    const { engine, track } = await connected();
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE/HIZ 1', 1));
    await engine.settled();
    expect(L.inputName(track)).toBe('MIC/LINE/HIZ 1');
    expect(L.supportsHiZ(track)).toBe(true);
    // MIC/LINE 2 también dice IOType "MicLineHiZ", pero no tiene jack Hi-Z.
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE 2', 2));
    await engine.settled();
    expect(L.supportsHiZ(track)).toBe(false);
  });

  it('avisa si eliges instrumento en una entrada sin Hi-Z', async () => {
    const { engine, track } = await connected();
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE 2', 2));
    await engine.settled();
    expect(L.sourceWarning('hiz', track)).toContain('no tiene jack Hi-Z');
    expect(L.sourceWarning('mic', track)).toBe('');
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE/HIZ 1', 1));
    await engine.settled();
    expect(L.sourceWarning('hiz', track)).toBe('');
    expect(L.sourceWarning('mic', track)).toContain('jack Hi-Z frontal');
  });

  it('lista la entrada y si tiene Hi-Z en las pistas', async () => {
    const { engine, session } = await connected();
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE/HIZ 1', 1));
    await engine.settled();
    expect(L.inputTracks(session)[0]).toMatchObject({ inputName: 'MIC/LINE/HIZ 1', supportsHiZ: true });
  });

  it('el consejo sin señal cambia según la fuente', () => {
    expect(L.analyze({ peakDb: undefined, clipped: false, source: 'hiz' }).advice).toContain('jack Hi-Z frontal');
    expect(L.analyze({ peakDb: undefined, clipped: false, source: 'mic' }).advice).toContain('48V');
    expect(L.analyze({ peakDb: undefined, clipped: false, source: 'hiz' }).advice).not.toContain('48V');
  });

  it('con instrumento, la saturación menciona el volumen y las pastillas activas', () => {
    expect(L.analyze({ peakDb: -1, clipped: true, source: 'hiz' }).advice).toContain('pastillas activas');
    expect(L.analyze({ peakDb: -1, clipped: true, source: 'mic' }).advice).not.toContain('pastillas');
  });

  it('el cálculo del previo es el mismo con micro o con instrumento', () => {
    const mic = L.analyze({ peakDb: -20, clipped: false, source: 'mic' });
    const hiz = L.analyze({ peakDb: -20, clipped: false, source: 'hiz' });
    expect(hiz.preampChangeDb).toBe(mic.preampChangeDb);
    expect(hiz.status).toBe('low');
  });
});

describe('Dos entradas a la vez', () => {
  const desc = (name, index) => ({
    name, stem_format: 'mono', device_channels: [index - 1], IOType: ['MicLineHiZ'],
    ChannelIndex: [index], Name: [name], DeviceHwID: [921901911], hardware_index: 0,
  });
  const GTR = '/sessions/abc/tracks/Guitarra';

  async function twoTracks() {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Demo', tracks: ['Voz', 'Guitarra', 'Bajo'] });
    engine.setValue(TRACK, 'has_preamp', true);
    engine.setValue(TRACK, 'input_desc', desc('MIC/LINE 2', 2));
    engine.setValue(GTR, 'has_preamp', true);
    engine.setValue(GTR, 'input_desc', desc('MIC/LINE/HIZ 1', 1));
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const session = await luna.session();
    await session.tracks.load();
    await Promise.all(session.visibleTracks.map((t) => t.loadStrip()));
    return { engine, session, voz: session.tracks.byId('Voz'), gtr: session.tracks.byId('Guitarra'), bajo: session.tracks.byId('Bajo') };
  }

  it('nombre corto de la entrada para la tira', () => {
    expect(L.shortInput('MIC/LINE/HIZ 1')).toBe('HIZ 1');
    expect(L.shortInput('MIC/LINE 2')).toBe('IN 2');
    expect(L.shortInput('')).toBe('—');
    expect(L.shortInput('S/PDIF L')).toBe('S/PDIF L');
  });

  it('resumen corto del resultado para la tira', () => {
    expect(L.shortResult(L.analyze({ peakDb: -24, clipped: false }))).toEqual({ icon: '⬆️', text: 'Previo +12' });
    expect(L.shortResult(L.analyze({ peakDb: -1, clipped: true }))).toEqual({ icon: '⛔', text: 'Previo -11' });
    expect(L.shortResult(L.analyze({ peakDb: -12, clipped: false }))).toEqual({ icon: '✅', text: 'OK' });
    expect(L.shortResult(undefined)).toEqual({ icon: '', text: '' });
  });

  it('bloquea medir con la misma pista dos veces y avisa de la misma entrada', async () => {
    const { engine, voz, gtr, bajo } = await twoTracks();
    expect(L.channelWarnings([{ label: 'A', track: voz }, { label: 'B', track: voz }]).block).toBe(true);
    expect(L.channelWarnings([{ label: 'A', track: voz }, { label: 'B', track: gtr }])).toEqual({ block: false, messages: [] });
    engine.setValue('/sessions/abc/tracks/Bajo', 'input_desc', desc('MIC/LINE 2', 2));
    await engine.settled();
    const w = L.channelWarnings([{ label: 'A', track: voz }, { label: 'B', track: bajo }]);
    expect(w.block).toBe(false);
    expect(w.messages[0]).toContain('misma entrada (MIC/LINE 2)');
  });

  it('mide las dos pistas a la vez, cada una con su pico', async () => {
    const { engine, voz, gtr } = await twoTracks();
    voz.meter.onChange(() => {});
    gtr.meter.onChange(() => {});
    const a = L.startMeasurement(voz);
    const b = L.startMeasurement(gtr);
    engine.setValue(`${TRACK}/outputs/main/meters/level`, 'level', [L.dbToMeter(-10)]);
    engine.setValue(`${GTR}/outputs/main/meters/level`, 'level', [L.dbToMeter(-27)]);
    await engine.settled();
    expect(a.stop().peakDb).toBeCloseTo(-10, 1);
    expect(b.stop().peakDb).toBeCloseTo(-27, 1);
    expect(L.analyze({ peakDb: -27, clipped: false, source: 'hiz' })).toMatchObject({ status: 'low', preampChangeDb: 15 });
  });

  it('activa la escucha de las dos pistas mientras mide y deja cada una como estaba', async () => {
    const { engine, voz, gtr } = await twoTracks();
    await gtr.inputMonitor.set(true); // la guitarra ya la tenía activada
    await engine.settled();
    let during;
    await L.withInputMonitors([voz, gtr, voz], async () => {
      await engine.settled();
      during = [engine.value(TRACK, 'input_monitor'), engine.value(GTR, 'input_monitor')];
    });
    await engine.settled();
    expect(during).toEqual([true, true]);
    expect([engine.value(TRACK, 'input_monitor'), engine.value(GTR, 'input_monitor')]).toEqual([false, true]);
  });
});

describe('Previo de la Apollo (solo lectura)', () => {
  // Recorte de apollo_data tal como lo da LUNA 3.1.2 con una Apollo Twin (pista TRACK 1).
  const ficha = (gain, extra = {}) => ({
    name: 'mixer_object',
    attributes: { type: 'kInput', relative_index: '1' },
    children: [
      { name: 'property', attributes: { id: 'kPropStereoName', type: 'kPTString' }, text: 'ANALOG 2' },
      { name: 'property', attributes: { id: 'kPropGain' }, text: String(gain) },
      { name: 'property', attributes: { id: 'kPropPad' }, text: extra.pad ?? '0' },
      { name: 'property', attributes: { id: 'kProp48VEnable' }, text: extra.phantom ?? '1' },
      { name: 'property', attributes: { id: 'kPropLowCut' }, text: '0' },
      { name: 'property', attributes: { id: 'kPropPhaseInvert' }, text: '0' },
      { name: 'preamp_effect', attributes: {}, children: [
        { name: 'plugin_name', text: 'UAD API Preamp' },
        { name: 'property', attributes: { id: 'kPropGain' }, text: '99' }, // de un plugin: no cuenta
      ] },
    ],
  });

  it('lee ganancia, pad, 48V, low cut y fase de la ficha del canal', () => {
    expect(L.parseApolloData(ficha(35))).toEqual({
      gainDb: 35, pad: false, phantom: true, lowCut: false, phase: false, preampName: 'UAD API Preamp',
    });
    expect(L.parseApolloData(null)).toBeUndefined();
  });

  it('el knob va de -135° (30 dB) a +135° (65 dB), centrado en 47.5 dB; nada por debajo de 30', () => {
    expect(L.gainToAngle(30)).toBe(-135);
    expect(L.gainToAngle(65)).toBe(135);
    expect(L.gainToAngle(47.5)).toBe(0);
    expect(L.gainToAngle(10)).toBe(-135);
    expect(L.gainToAngle(undefined)).toBe(-135);
  });

  it('con la ganancia conocida, el consejo dice a cuántos dB poner el previo', () => {
    const r = L.analyze({ peakDb: -18, clipped: false, gainDb: 32 });
    expect(r).toMatchObject({ status: 'low', preampChangeDb: 6, gainDb: 32 });
    expect(r.advice).toContain('ponlo en 38 dB');
    expect(L.targetGain(r)).toBe(38);
  });

  it('avisa si el previo no llega: ni por arriba ni por abajo', () => {
    const alto = L.analyze({ peakDb: -40, clipped: false, gainDb: 60 });
    expect(L.targetGain(alto)).toBe(65);
    expect(alto.advice).toContain('solo llega a 65 dB');
    const bajo = L.analyze({ peakDb: -1, clipped: true, gainDb: 32 });
    expect(L.targetGain(bajo)).toBe(30);
    expect(bajo.advice).toContain('PAD');
  });

  it('sin ganancia conocida, el consejo es el de siempre', () => {
    const r = L.analyze({ peakDb: -24, clipped: false });
    expect(L.targetGain(r)).toBeUndefined();
    expect(r.advice).not.toContain('Tu previo');
  });

  it('sigue el previo: avisa al empezar y cuando cambia la ganancia', async () => {
    const { engine, luna, track } = await connected();
    engine.setValue(TRACK, 'apollo_data', ficha(32));
    engine.setValue(TRACK, 'apollo_data_count', 1);
    await engine.settled();
    const seen = [];
    const stop = L.watchPreamp(luna, track, (p) => seen.push(p?.gainDb));
    await stop.first;
    expect(seen).toEqual([32]);
    engine.setValue(TRACK, 'apollo_data', ficha(38));
    engine.setValue(TRACK, 'apollo_data_count', 2);
    await engine.settled();
    await expect.poll(() => seen, { timeout: 1000 }).toEqual([32, 38]);
    stop();
    engine.setValue(TRACK, 'apollo_data', ficha(40));
    engine.setValue(TRACK, 'apollo_data_count', 3);
    await new Promise((r) => setTimeout(r, 40));
    expect(seen).toEqual([32, 38]); // parado: ya no avisa
  });

  it('una pista sin Apollo da undefined', async () => {
    const { luna, track } = await connected();
    expect(await L.readPreamp(luna, track)).toBeUndefined();
  });

  it('solo lee: no envía ningún cambio a LUNA', async () => {
    const { engine, luna, track } = await connected();
    engine.setValue(TRACK, 'apollo_data', ficha(32));
    engine.setValue(TRACK, 'apollo_data_count', 1);
    await engine.settled();
    const before = engine.requests.length;
    expect((await L.readPreamp(luna, track)).gainDb).toBe(32);
    expect(engine.requests.length).toBeGreaterThan(before);
    const sent = engine.requests.slice(before).filter((r) => r.verb !== 'get');
    expect(sent).toEqual([]);
  });
});

describe('Trim automático al medir', () => {
  const trimNode = (engine, track) => engine.addNode(`${track}/controls/input_trim_mono`, {
    properties: {
      uid: `trim_${track.split('/').pop()}`, name: 'input_trim_mono', control_type: 'input_trim_mono', value: 0, real_value: 0,
      normalized_value: 0.78, string_value: '0.0', automatable: true, discrete: false, num_steps: 0,
      initialized: true, touch_count: 0, real_values: [], string_values: [], taper: '+12',
    },
    commands: { set_touch: () => null, set_control_default_value: (_d, eng, path) => { eng.setValue(path, 'real_value', 0); return 0; } },
  });

  async function setup() {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Demo', tracks: ['Voz', 'Guitarra', 'Bajo'] });
    trimNode(engine, '/sessions/abc/tracks/Voz');
    trimNode(engine, '/sessions/abc/tracks/Guitarra');
    trimNode(engine, '/sessions/abc/tracks/Bajo');
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const session = await luna.session();
    await session.tracks.load();
    const [voz, gtr, bajo] = ['Voz', 'Guitarra', 'Bajo'].map((id) => session.tracks.byId(id));
    await Promise.all([voz, gtr, bajo].map((t) => Promise.all([t.loadStrip(), t.controls.load()])));
    return { engine, session, voz, gtr, bajo };
  }

  it('calcula el trim de cada pista: como máximo +12, nada si satura o no hay señal', async () => {
    const { voz, gtr, bajo } = await setup();
    const plan = L.autoTrimPlan([
      { track: voz, result: L.analyze({ peakDb: -15, clipped: false }) }, // faltan 3 dB
      { track: gtr, result: L.analyze({ peakDb: -40, clipped: false }) }, // faltan 28: se queda en +12
      { track: bajo, result: L.analyze({ peakDb: -2, clipped: true }) }, // satura: no se toca
    ]);
    expect(plan.map((p) => [p.track.id, p.db])).toEqual([['Voz', 3], ['Guitarra', 12]]);
    expect(L.autoTrimPlan([{ track: voz, result: L.analyze({ peakDb: undefined, clipped: false }) }])).toEqual([]);
  });

  it('puede bajar el trim si la señal va fuerte sin saturar', async () => {
    const { voz } = await setup();
    const [p] = L.autoTrimPlan([{ track: voz, result: L.analyze({ peakDb: -4, clipped: false }) }]);
    expect(p.db).toBe(-8);
  });

  it('no cambia una pista que ya tiene ese trim', async () => {
    const { engine, session, voz } = await setup();
    await L.applyTrim(session, voz, 3);
    await engine.settled();
    // Medido con trim +3: un pico de -12.2 en el medidor es -15.2 en el conversor → trim 3.2, ya está.
    const r = L.analyze({ peakDb: -12.2, clipped: false, trimDb: 3 });
    expect(L.autoTrimPlan([{ track: voz, result: r }])).toEqual([]);
  });

  it('aplica el trim de varias pistas en un solo paso de deshacer', async () => {
    const { engine, session, voz, gtr } = await setup();
    const before = engine.requests.length;
    await L.applyTrims(session, [{ track: voz, db: 3 }, { track: gtr, db: 12 }]);
    await engine.settled();
    expect(engine.value('/sessions/abc/tracks/Voz/controls/input_trim_mono', 'real_value')).toBe(3);
    expect(engine.value('/sessions/abc/tracks/Guitarra/controls/input_trim_mono', 'real_value')).toBe(12);
    const sent = engine.requests.slice(before).map((r) => r.path.split('/').pop());
    expect(sent[0]).toBe('begin_transaction');
    expect(sent.at(-1)).toBe('commit_transaction');
    expect(sent.filter((x) => x === 'real_value')).toHaveLength(2);
  });
});

describe('Rango de la rueda por canal (calibración)', () => {
  const hiz = { min: 30, max: 65 }; // lo que dieron LUNA y Console en MIC/LINE/HIZ 1 de una Twin

  it('el knob recorre todo su giro dentro del rango calibrado', () => {
    expect(L.gainToAngle(30, hiz)).toBe(-135);
    expect(L.gainToAngle(65, hiz)).toBe(135);
    expect(L.gainToAngle(47.5, hiz)).toBe(0);
    expect(L.gainToAngle(20, hiz)).toBe(-135); // por debajo del mínimo se queda en el tope
  });

  it('solo acepta calibraciones con al menos 10 dB de recorrido', () => {
    expect(L.calibratedRange(30, 65)).toEqual(hiz);
    expect(L.calibratedRange(30, 35)).toBeUndefined();
    expect(L.calibratedRange(10, 65)).toEqual({ min: 10, max: 65 }); // otro Apollo que baja de 30
    expect(L.calibratedRange(32, 38)).toBeUndefined(); // menos de 10 dB de recorrido
    expect(L.calibratedRange(undefined, 65)).toBeUndefined();
  });

  it('marcas de la escala: extremos con número y decenas que no los pisan', () => {
    const labels = L.scaleMarks(hiz).filter((m) => m.label).map((m) => m.db);
    expect(labels).toEqual([30, 40, 50, 60, 65]);
    expect(L.scaleMarks().filter((m) => m.label).map((m) => m.db)).toEqual([30, 40, 50, 60, 65]);
    expect(L.scaleMarks({ min: 32, max: 65 }).filter((m) => m.label).map((m) => m.db)).toEqual([32, 40, 50, 60, 65]);
  });

  it('con mínimo 30, si hay que bajar más pide el PAD', () => {
    const r = L.analyze({ peakDb: -1, clipped: true, gainDb: 32, range: hiz });
    expect(L.targetGain(r)).toBe(30);
    expect(r.advice).toContain('no baja de 30 dB');
  });
});

describe('Sin elegir fuente', () => {
  it('sin señal da un consejo que vale para micro, instrumento o línea', () => {
    const r = L.analyze({ peakDb: undefined, clipped: false, source: 'any' });
    expect(r.status).toBe('none');
    expect(r.advice).toContain('48V');
    expect(r.advice).toContain('Hi-Z');
  });
});

describe('Explicación del trim automático', () => {
  it('dice por qué no lo aplica o qué ha aplicado', () => {
    expect(L.autoTrimNote(L.analyze({ peakDb: undefined, clipped: false }))).toContain('no llegó señal');
    expect(L.autoTrimNote(L.analyze({ peakDb: -2, clipped: true }))).toContain('satura');
    expect(L.autoTrimNote(L.analyze({ peakDb: -15, clipped: false }), 0)).toBe('Trim automático: aplicado +3.0 dB.');
    expect(L.autoTrimNote(L.analyze({ peakDb: -40, clipped: false }), 0)).toContain('el máximo');
    expect(L.autoTrimNote(L.analyze({ peakDb: -12.2, clipped: false, trimDb: 3 }), 3)).toContain('sin cambios');
  });
});

describe('Cambiar el objetivo después de medir (1.1.0)', () => {
  it('lo medido se vuelve a valorar con el objetivo nuevo, sin medir otra vez', () => {
    // Medido con picos a -12: pico de -12 con trim 0 → correcto.
    const medido = { peakDb: -12, avgDb: -20, clipped: false, trimDb: 0, gainDb: 40, mode: 'peak', targetDb: -12 };
    expect(L.analyze(medido)).toMatchObject({ status: 'ok', targetDb: -12 });
    // Con picos a -6 ya no está bien: pide subir 6 dB, y la marca del knob va a 46 dB.
    const a6 = L.analyze(L.retarget(medido, L.TARGETS.find((x) => x.id === 'peak6')));
    expect(a6).toMatchObject({ status: 'low', targetDb: -6, preampChangeDb: 6 });
    expect(L.targetGain(a6)).toBe(46);
    // Con media a -18: sube 2 dB, dentro de la tolerancia → correcto; con media a -20 también.
    expect(L.analyze(L.retarget(medido, L.TARGETS.find((x) => x.id === 'avg18')))).toMatchObject({ status: 'ok', mode: 'avg', targetDb: -18 });
    // Lo medido no cambia: solo el objetivo.
    expect(L.retarget(medido, L.TARGETS[1])).toEqual({ ...medido, targetDb: -10 });
    expect(L.retarget(undefined, L.TARGETS[0])).toBeUndefined();
  });
});

describe('Cuenta atrás y duración (1.1.0)', () => {
  it('lo guardado vale si está en la lista; si no, el de por defecto (3 s de cuenta, 5 s de medición)', () => {
    expect(L.COUNT_IN_OPTIONS).toEqual([0, 3, 5]); expect(L.DURATION_OPTIONS).toEqual([5, 10]);
    expect(L.pickOption('5', L.COUNT_IN_OPTIONS, L.COUNT_IN_DEFAULT)).toBe(5);
    expect(L.pickOption('0', L.COUNT_IN_OPTIONS, L.COUNT_IN_DEFAULT)).toBe(0);
    expect(L.pickOption(null, L.COUNT_IN_OPTIONS, L.COUNT_IN_DEFAULT)).toBe(3);
    expect(L.pickOption('', L.COUNT_IN_OPTIONS, L.COUNT_IN_DEFAULT)).toBe(3);
    expect(L.pickOption('7', L.DURATION_OPTIONS, L.DURATION_DEFAULT)).toBe(5);
    expect(L.pickOption('10', L.DURATION_OPTIONS, L.DURATION_DEFAULT)).toBe(10);
  });
  it('la pantalla tiene los dos desplegables y la versión es la misma en todas partes', async () => {
    const { readFileSync } = await import('node:fs');
    const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    expect(src('index.html')).toMatch(/id="countIn"/); expect(src('index.html')).toMatch(/id="duration"/);
    const v = JSON.parse(src('manifest.json')).version;
    expect(JSON.parse(src('package.json')).version).toBe(v);
    for (const x of [...src('index.html').matchAll(/\?v=([\d.]+)/g)].map((m) => m[1])) expect(x).toBe(v);
    // Los pasos ya no prometen 5 s: la duración se elige.
    for (const l of I18N.LANGS) expect(I18N.dict[l].steps, l).not.toMatch(/\b5 s\b/);
  });
});

describe('Inglés', () => {
  it('el asistente da el consejo en inglés y vuelve al español', () => {
    I18N.set('en');
    const r = L.analyze({ peakDb: -18, clipped: false, gainDb: 32 });
    expect(r.title).toBe('Too low');
    expect(r.advice).toContain('Raise the preamp gain by about 6 dB');
    expect(r.advice).toContain('set it to 38 dB');
    expect(L.shortResult(r)).toEqual({ icon: '⬆️', text: 'Preamp +6' });
    expect(L.autoTrimNote(L.analyze({ peakDb: -15, clipped: false }), 0)).toBe('Auto trim: applied +3.0 dB.');
    I18N.set('es');
    expect(L.analyze({ peakDb: -18, clipped: false }).title).toBe('Demasiado bajo');
  });
});

describe('Objetivo elegible (picos o media)', () => {
  it('objetivo de media a -18: compara la media, no el pico', () => {
    const r = L.analyze({ peakDb: -14, avgDb: -26, clipped: false, mode: 'avg', targetDb: -18 });
    expect(r).toMatchObject({ status: 'low', mode: 'avg', preampChangeDb: 8, guarded: false });
    expect(L.trimSuggestion(r)).toBe(8); // media -26 + 8 = -18; picos -14 + 8 = -6
  });

  it('con media, el trim no deja los picos por encima de -1 dBFS', () => {
    const r = L.analyze({ peakDb: -6, avgDb: -26, clipped: false, mode: 'avg', targetDb: -18 });
    expect(r.guarded).toBe(true);
    expect(r.preampChangeDb).toBe(5); // -6 + 5 = -1
    expect(r.advice).toContain('Lo limito para que los picos no pasen de -1 dBFS.');
    expect(L.trimSuggestion(r)).toBe(5);
  });

  it('media en el objetivo: consejo propio', () => {
    const r = L.analyze({ peakDb: -8, avgDb: -18.5, clipped: false, mode: 'avg', targetDb: -18 });
    expect(r.status).toBe('ok');
    expect(r.advice).toContain('Tu media llega a -18.5 dBFS');
  });

  it('objetivo de picos a -6: como siempre, pero con otro número', () => {
    const r = L.analyze({ peakDb: -12, avgDb: -20, clipped: false, mode: 'peak', targetDb: -6 });
    expect(r).toMatchObject({ status: 'low', preampChangeDb: 6 });
    expect(L.trimSuggestion(r)).toBe(6);
  });

  it('sin media medida, el modo media cae al pico', () => {
    const r = L.analyze({ peakDb: -24, clipped: false, mode: 'avg', targetDb: -18 });
    expect(r.mode).toBe('peak');
    expect(r.preampChangeDb).toBe(6);
  });

  it('la medición calcula la media de las lecturas del medidor', async () => {
    const { engine, track } = await connected();
    const m = L.startMeasurement(track);
    for (const db of [-12, -12, -18, -18]) await pushMeter(engine, L.dbToMeter(db));
    const r = m.stop();
    expect(r.peakDb).toBeCloseTo(-12, 1);
    expect(r.avgDb).toBeCloseTo(10 * Math.log10((10 ** -1.2 / 2 + 10 ** -1.8 / 2) / 2), 0);
  });
});

describe('Botones de la pista (grabar, I, S, M)', () => {
  it('cada botón enciende y apaga lo suyo en LUNA', async () => {
    const { engine, track } = await connected();
    await track.controls.load();
    expect(L.stripButtons(track)).toEqual({ rec: false, input: false, solo: false, mute: false });
    for (const which of ['rec', 'input', 'solo', 'mute']) {
      await L.toggleStripButton(track, which);
      await engine.settled();
    }
    expect(engine.value(TRACK, 'record_enabled')).toBeTruthy();
    expect(engine.value(TRACK, 'input_monitor')).toBe(true);
    expect(L.stripButtons(track)).toEqual({ rec: true, input: true, solo: true, mute: true });
    for (const which of ['rec', 'input', 'solo', 'mute']) {
      await L.toggleStripButton(track, which);
      await engine.settled();
    }
    expect(L.stripButtons(track)).toEqual({ rec: false, input: false, solo: false, mute: false });
  });
});

describe('Cualquier interfaz (no solo Apollo)', () => {
  const tk = ({ preamp = false, input = '' } = {}) => ({ hasPreamp: { value: preamp }, inputDesc: { value: input ? { name: input } : null } });
  const restore = () => { L.apollo = true; };

  it('detecta Apollo si alguna pista entra por un previo de UA', () => {
    // Se decide por la ficha del previo que llega de UAD Console, no solo por la marca de LUNA.
    expect(L.sessionHasApollo([{ preamp: undefined }, { preamp: { gainDb: 46 } }])).toBe(true);
    expect(L.sessionHasApollo([{ preamp: undefined }, { preamp: null }])).toBe(false);
    expect(L.sessionHasApollo([{ preamp: { gainDb: undefined } }])).toBe(false); // marcada con previo pero sin ficha
    expect(L.sessionHasApollo([])).toBe(false);
  });

  it('escala del knob: 30-65 en la Twin; se amplía si el previo informa de menos (otro Apollo)', () => {
    expect(L.rangeFor(null, 46)).toEqual({ min: 30, max: 65 });
    expect(L.rangeFor(null, 12)).toEqual({ min: 10, max: 65 });
    expect(L.rangeFor(null, 68)).toEqual({ min: 30, max: 70 });
    expect(L.rangeFor({ min: 10, max: 65 }, 40)).toEqual({ min: 10, max: 65 });
    expect(L.rangeFor(null, undefined)).toEqual({ min: 30, max: 65 });
  });

  it('con Apollo se miden por defecto las pistas con previo; con otra interfaz, las que tienen entrada', () => {
    expect(L.defaultIncluded(tk({ preamp: true, input: 'MIC/LINE 2' }), true)).toBe(true);
    expect(L.defaultIncluded(tk({ input: 'S/PDIF L' }), true)).toBe(false);
    expect(L.defaultIncluded(tk({ input: 'Input 1' }), false)).toBe(true);
    expect(L.defaultIncluded(tk(), false)).toBe(false); // sin entrada asignada, ni con otra interfaz
  });

  it('con otra interfaz el consejo no nombra UAD Console ni la Apollo; con Apollo, sí', () => {
    const args = { peakDb: -30, clipped: false, trimDb: 0, mode: 'peak', targetDb: -12, toleranceDb: 2, source: 'any' };
    try {
      L.apollo = false;
      const low = L.analyzeLevel(args);
      expect(low.status).toBe('low');
      expect(low.advice).toContain('previo de tu interfaz');
      expect(low.advice).toContain('18 dB');
      expect(low.advice).not.toMatch(/Apollo|UAD Console/);
      const clip = L.analyzeLevel({ ...args, peakDb: 0, clipped: true });
      expect(clip.advice).not.toMatch(/Apollo|UAD Console/);
      const none = L.analyzeLevel({ ...args, peakDb: undefined });
      expect(none.advice).not.toMatch(/Apollo/);
      expect(none.advice).toContain('tu interfaz');
      L.apollo = true;
      expect(L.analyzeLevel(args).advice).toContain('Apollo');
    } finally { restore(); }
  });

  it('cada texto «Any» existe en los dos idiomas y no nombra la Apollo', () => {
    for (const lang of ['es', 'en']) {
      const keys = Object.keys(I18N.dict[lang]).filter((k) => k.endsWith('Any') && k !== 'nsAny');
      expect(keys.length).toBeGreaterThanOrEqual(7);
      for (const k of keys) expect(I18N.dict[lang][k], `${lang}.${k}`).not.toMatch(/Apollo|UAD Console/);
    }
  });
});
