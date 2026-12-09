// Tutorial «?» común a los add-ons (copia en cada uno: tour.js). Ilumina cada zona y la explica en una tarjeta.
// Uso: const tour = Tour.create({ steps, t, storageKey, accent, onStart, onEnd, onStep });
//   steps: [{ sel: ['#a', '.b'], up?: 'section' (ilumina el contenedor más cercano), when?: () => bool (si no, se salta) }]
//   t(key, vars): textos tourStep, tourPrev, tourNext, tourDone, tourClose y tour<N>T / tour<N>B (N desde 1).
//   onStart(): pone datos de ejemplo si hace falta; onEnd(): los quita. onStep(i): antes de pintar el paso i.
// Se abre solo la primera vez (storageKey) con tour.auto(). Escape cierra; flechas pasan.
(() => {
  const css = (accent) => `
    #tourBlock { position: fixed; inset: 0; z-index: 9990; }
    #tourHole { position: fixed; z-index: 9991; border-radius: 8px; box-shadow: 0 0 0 3px ${accent}, 0 0 0 9999px rgba(0, 0, 0, .62); pointer-events: none; transition: all .18s ease; }
    #tourCard { position: fixed; z-index: 9992; width: 370px; max-width: calc(100vw - 12px); background: #1f2128; border: 1px solid #454b57; border-radius: 10px; padding: 12px 16px 14px; box-shadow: 0 10px 30px rgba(0, 0, 0, .55); color: #e4e6eb; font: 13px system-ui, -apple-system, sans-serif; text-align: left; }
    #tourCard .tstep { font-size: 10.5px; color: #9aa0ab; letter-spacing: .5px; } #tourCard h4 { margin: 2px 0 6px; font-size: 15px; color: ${accent}; }
    #tourCard p { font-size: 12.5px; line-height: 1.5; color: #d6d8de; margin: 0 0 12px; white-space: pre-line; }
    #tourCard .tacts { display: flex; gap: 6px; justify-content: flex-end; }
    #tourCard button { font: 600 12px system-ui, -apple-system, sans-serif; border-radius: 6px; padding: 5px 12px; cursor: pointer; background: #2a2d35; color: #e4e6eb; border: 1px solid #454b57; }
    #tourCard button:disabled { opacity: .4; cursor: default; } #tourCard button.pri { background: ${accent}; border-color: ${accent}; color: #111; } #tourCard button.skip { margin-right: auto; background: none; border: 0; color: #9aa0ab; }
    .tourHelp { width: 26px; height: 26px; min-width: 26px; border-radius: 50%; border: 1px solid #555; background: none; color: ${accent}; font: 700 14px system-ui, sans-serif; cursor: pointer; padding: 0; } .tourHelp:hover { border-color: ${accent}; }`;
  function create({ steps, t, storageKey, accent = '#4fd1c5', onStart, onEnd, onStep }) {
    let at = -1, box = null;
    const st = document.createElement('style'); st.textContent = css(accent); document.head.append(st);
    function build() {
      if (box) return;
      box = document.createElement('div'); box.id = 'tour'; box.hidden = true;
      box.innerHTML = '<div id="tourBlock"></div><div id="tourHole"></div><div id="tourCard"><div class="tstep"></div><h4></h4><p></p><div class="tacts"><button class="skip"></button><button class="prev"></button><button class="pri next"></button></div></div>';
      document.body.append(box);
      const q = (s) => box.querySelector(s);
      q('.skip').onclick = end; q('.prev').onclick = () => go(-1); q('.next').onclick = () => (next(at, 1) < 0 ? end() : go(1));
      addEventListener('keydown', (ev) => { if (at < 0) return; ev.stopImmediatePropagation(); if (ev.key === 'Escape') end(); else if (ev.key === 'ArrowRight') q('.next').click(); else if (ev.key === 'ArrowLeft' && !q('.prev').disabled) go(-1); }, true);
      addEventListener('resize', paint);
    }
    const ok = (i) => !steps[i].when || steps[i].when();
    const next = (i, d) => { for (let j = i + d; j >= 0 && j < steps.length; j += d) if (ok(j)) return j; return -1; };
    function go(d) { const j = next(at, d); if (j >= 0) { at = j; paint(); } }
    function start() { if (at >= 0) return; build(); onStart?.(); at = ok(0) ? 0 : next(0, 1); if (at < 0) return; box.hidden = false; requestAnimationFrame(paint); }
    function end() { if (at < 0) return; at = -1; box.hidden = true; try { localStorage.setItem(storageKey, 'true'); } catch {} onEnd?.(); }
    function paint() {
      if (at < 0) return;
      onStep?.(at);
      const visibles = steps.map((_, i) => i).filter(ok), n = visibles.length, k = visibles.indexOf(at), q = (s) => box.querySelector(s);
      q('.tstep').textContent = t('tourStep', { i: k + 1, n }); q('h4').textContent = t(`tour${at + 1}T`); q('p').textContent = t(`tour${at + 1}B`);
      q('.skip').textContent = t('tourClose'); q('.prev').textContent = t('tourPrev'); q('.prev').disabled = k === 0; q('.next').textContent = t(k === n - 1 ? 'tourDone' : 'tourNext');
      const s = steps[at];
      let els = s.sel.flatMap((x) => [...document.querySelectorAll(x)].slice(0, 1)).filter((e) => e.offsetParent || e.getClientRects().length);
      if (s.up) els = els.map((e) => e.closest(s.up) ?? e);
      if (!els.length) els = [document.body];
      els[0].scrollIntoView?.({ block: 'nearest' });
      const rs = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height), pad = 5; if (!rs.length) return;
      const u = { left: Math.min(...rs.map((r) => r.left)) - pad, top: Math.min(...rs.map((r) => r.top)) - pad, right: Math.max(...rs.map((r) => r.right)) + pad, bottom: Math.max(...rs.map((r) => r.bottom)) + pad };
      u.top = Math.max(2, u.top); u.left = Math.max(2, u.left); u.right = Math.min(innerWidth - 2, u.right); u.bottom = Math.min(innerHeight - 2, u.bottom);
      Object.assign(q('#tourHole').style, { left: `${u.left}px`, top: `${u.top}px`, width: `${u.right - u.left}px`, height: `${u.bottom - u.top}px` });
      const card = q('#tourCard'), cw = card.offsetWidth, ch = card.offsetHeight, gap = 12; let x, y;
      if (u.bottom + gap + ch < innerHeight - 6) { y = u.bottom + gap; x = u.left; }
      else if (u.top - gap - ch > 6) { y = u.top - gap - ch; x = u.left; }
      else if (u.right + gap + cw < innerWidth - 6) { x = u.right + gap; y = u.top; }
      else if (u.left - gap - cw > 6) { x = u.left - gap - cw; y = u.top; }
      else { x = u.right - cw - 20; y = u.bottom - ch - 20; } // zona casi a pantalla completa: abajo a la derecha, donde menos tapa
      card.style.left = `${Math.max(6, Math.min(innerWidth - cw - 6, x))}px`; card.style.top = `${Math.max(6, Math.min(innerHeight - ch - 6, y))}px`;
    }
    function auto(ms = 800) { let seen = false; try { seen = localStorage.getItem(storageKey) === 'true'; } catch {} if (!seen) setTimeout(start, ms); }
    /** Botón «?» listo para poner donde haga falta. */
    function button(title) { const b = document.createElement('button'); b.className = 'tourHelp'; b.type = 'button'; b.textContent = '?'; b.title = title ?? ''; b.onclick = start; return b; }
    return { start, end, paint, auto, button, get active() { return at >= 0; }, get step() { return at; } };
  }
  globalThis.Tour = { create };
})();
