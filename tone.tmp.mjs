// Verificación del futuro medidor de mezcla: reproduce tonos conocidos y lee lo que mide LUNA.
// Ejecutar desde ~/luna-addons/ganancia (usa su logic.js para pasar el medidor a dBFS).
import { Luna } from '@uaudio/luna-builder-sdk';
import { writeFileSync } from 'node:fs';
globalThis.Luna = Luna;
await import('./logic.js');
const L = globalThis.AddOnLogic;
const OUT = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = performance.now(); const ts = () => ((performance.now() - t0) / 1000).toFixed(2).padStart(6) + 's';
const log = (...a) => console.log(ts(), ...a);

// ---------- 1. Archivo de prueba ----------
const SR = 48000, AMP = 10 ** (-20 / 20);
const THIRDS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
const segs = []; // { name, from, to, f, l, r }
let cur = 1;
const add = (name, dur, f, l, r) => { segs.push({ name, from: cur, to: cur + dur, f, l, r }); cur += dur; };
add('1k estéreo -20', 25, 1000, 1, 1);
const TOTAL = cur + 1;
const n = Math.round(TOTAL * SR);
const pcm = new Int16Array(n * 2);
for (const sg of segs) {
  const a = Math.round(sg.from * SR), b = Math.round(sg.to * SR), fade = Math.round(0.01 * SR);
  for (let i = a; i < b; i++) {
    const env = Math.min(1, (i - a) / fade, (b - 1 - i) / fade);
    const v = AMP * env * Math.sin((2 * Math.PI * sg.f * (i - a)) / SR);
    pcm[i * 2] = Math.round(v * sg.l * 32767);
    pcm[i * 2 + 1] = Math.round(v * sg.r * 32767);
  }
}
const wav = new Uint8Array(44 + pcm.byteLength);
const dv = new DataView(wav.buffer);
const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE'); str(12, 'fmt ');
dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, SR, true);
dv.setUint32(28, SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, pcm.byteLength, true);
wav.set(new Uint8Array(pcm.buffer), 44);
log('archivo de prueba', TOTAL.toFixed(0), 's,', (wav.length / 1e6).toFixed(1), 'MB');

// ---------- 2. Preparar LUNA ----------
const luna = await Luna.connect();
const s = await luna.session(); await s.ready(); await s.tracks.load(); await s.buses.load();
const tr = s.transport;
const get = async (p, f) => (await luna.raw.get(p, { children: false, commands: false, flatvalue: true, propfilter: f })).properties;
const master = s.buses.items.find((b) => b.busType.value === 'master');
const mon = (await luna.audioInputs()).find((i) => i.name === 'MON');
const dev = (await luna.raw.get('/devices', { flatvalue: true, levels: 1, properties: false, commands: false })).children[0].path;
const monPath = `/devices/${dev}/inputs/${mon.uid}`;
const meterPath = `${master.path}/outputs/main/meters/level`;
const flagsM = ['spectrum_analysis_enabled'];
const flagsI = ['loudness_analysis_enabled', 'spectrum_analysis_enabled', 'signal_level_analysis_enabled', 'stereo_detect_analysis_enabled'];
const savedS = await get(s.path, ['play_start', 'loop_start', 'loop_stop', 'looping']);
const wasM = await get(master.path, flagsM), wasI = await get(monPath, flagsI);
log('guardado', JSON.stringify(savedS), JSON.stringify(wasM), JSON.stringify(wasI));
const db = (lvl) => (Array.isArray(lvl) ? lvl.map((v) => L.meterToDb(v)?.toFixed(1) ?? '<-54') : '—');
const BEAT_S = 60 / (tr.tempo.value ?? 120);
const START = 200 * Luna.WHOLE_NOTE; // compás 201
let track, source;
const samples = [];
try {
  [track] = await s.newTrack({ name: 'PRUEBA medidor (borrar)', trackType: 'audio', stemFormat: 'stereo' });
  for (let i = 0; i < 80 && !s.playlistFor(track); i++) { await s.playlists.reload(); await sleep(25); }
  log('subiendo audio…');
  source = await s.uploadFile({ bytes: wav, name: 'prueba-medidor.wav' });
  const stop = START + Math.round((TOTAL / BEAT_S) * Luna.TICKS_PER_BEAT);
  await s.insertClip({ trackUid: track.id, sourceUid: source.id, startTick: START, stopTick: stop });
  await track.loadStrip();
  await track.solo.real.set(true);
  for (const f of flagsM) await luna.raw.set(`${master.path}/${f}`, true);
  for (const f of flagsI) await luna.raw.set(`${monPath}/${f}`, true);
  let meter = {};
  const offM = luna.raw.subscribe(meterPath, (e) => { const k = String(e.path).split('/').pop(); if (k === 'level' || k === 'peak' || k === 'clip') meter[k] = e.data; });
  const offA = luna.raw.subscribe(master.path, () => {});
  const offB = luna.raw.subscribe(monPath, () => {});
  await tr.looping.set(false);
  await tr.playStart.set(START);
  log('clip en el compás 201, pista en solo. Empieza en 3 s…');
  await sleep(3000);
  log('>>> PLAY');
  await tr.playing.set(true);
  const p0 = performance.now();
  while (performance.now() - p0 < (TOTAL + 0.5) * 1000) {
    const m = await get(master.path, ['spectrum']);
    const i = await get(monPath, ['loudness', 'signal_level_peak', 'spectrum', 'stereo_detect']);
    const tick = tr.tick;
    samples.push({ wall: (performance.now() - p0) / 1000, pos: tick !== undefined ? ((tick - START) / Luna.TICKS_PER_BEAT) * BEAT_S : null,
      level: meter.level, peak: meter.peak, clip: meter.clip, spec: m.spectrum, lufs: i.loudness, monPeak: i.signal_level_peak, monSpec: i.spectrum, stereo: i.stereo_detect });
    const x = samples.at(-1);
    if (samples.length % 5 === 0) log(`pos ${x.pos?.toFixed(1)} s | MON LUFS mom ${x.lufs?.momentary_lufs?.toFixed(2)} | MON pico ${(20 * Math.log10(x.monPeak || 1e-9)).toFixed(2)} dBFS | master ${JSON.stringify(db(x.level))}`);
    await sleep(100);
  }
  await tr.playing.set(false);
  log('>>> STOP;', samples.length, 'muestras');
  offM(); offA(); offB();
} catch (e) {
  log('ERROR', e.stack ?? e.message);
} finally {
  await tr.playing.set(false).catch(() => {});
  if (track) await s.deleteTracks([track.id]).catch((e) => log('borrar pista falló', e.message));
  if (source) await luna.raw.post('/workspace/delete_audio_files', { session_package_uid: s.sessionPackageUid.value, files: [source.id], move_to_trash: true }).catch((e) => log('borrar audio falló', e.message));
  for (const f of flagsM) await luna.raw.set(`${master.path}/${f}`, wasM[f]).catch(() => {});
  for (const f of flagsI) await luna.raw.set(`${monPath}/${f}`, wasI[f]).catch(() => {});
  await tr.looping.set(savedS.looping).catch(() => {});
  await tr.setLoop(savedS.loop_start, savedS.loop_stop).catch(() => {});
  await tr.playStart.set(savedS.play_start).catch(() => {});
  await sleep(300);
  log('RESTAURADO', JSON.stringify(await get(s.path, ['play_start', 'loop_start', 'loop_stop', 'looping'])), JSON.stringify(await get(master.path, flagsM)), JSON.stringify(await get(monPath, flagsI)), '| pistas', s.visibleTracks.map((x) => x.name.value).join(', '));
}

// ---------- 3. Análisis ----------
writeFileSync(OUT, JSON.stringify({ segs, samples }));
const xs = samples.filter((x) => x.pos !== null && x.pos > 2 && x.pos < 25.5 && x.lufs);
const mom = xs.map((x) => x.lufs.momentary_lufs), pk = xs.map((x) => 20 * Math.log10(x.monPeak || 1e-9));
log(`RESUMEN MON LUFS momentáneo: mín ${Math.min(...mom).toFixed(2)} máx ${Math.max(...mom).toFixed(2)} | MON pico: mín ${Math.min(...pk).toFixed(2)} máx ${Math.max(...pk).toFixed(2)} | ${xs.length} lecturas`);
process.exit(0);
