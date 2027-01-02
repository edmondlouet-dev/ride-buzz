// How the app moves: springs, the sliding panel, pop-ups and the gliding dot.
window.UI = (() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const OUT = 'cubic-bezier(.2,.8,.2,1)';

  // Moves a number the way a spring would. Returns a function that stops it.
  function spring(from, to, speed, draw, done) {
    if (still || document.hidden) { draw(to); done?.(); return () => {}; }
    let x = from, v = speed, last = performance.now(), frame;
    const tick = (now) => {
      for (let left = Math.min(0.05, (now - last) / 1000); left > 0; left -= 0.004) {
        const dt = Math.min(0.004, left);
        v += (-420 * (x - to) - 36 * v) * dt;
        x += v * dt;
      }
      last = now;
      if (Math.abs(x - to) < 0.4 && Math.abs(v) < 12) { draw(to); return done?.(); }
      draw(x);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }
  const play = (el, frames, ms = 260, easing = OUT) => el.animate(frames, { duration: still ? 1 : ms, easing, fill: 'backwards' });
  // New content drifts in from the side you're heading to: 1 right, -1 left, 0 just fades.
  const arrive = (el, side = 0) => play(el, [{ opacity: 0, transform: `translateX(${side * 28}px)` }, { opacity: 1, transform: 'none' }]);

  /* ---------- the panel ---------- */
  // #room's height follows whatever is inside it, so every change of content glides.
  function panel(el, room, panes) {
    let height = 0, target = 0, stop = () => {}, folded = false, swipe = null, ready = false;
    const set = (h) => { height = h; room.style.height = Math.max(0, h) + 'px'; };
    const pane = () => panes.find((p) => !p.hidden);
    const want = () => (folded ? 0 : pane().offsetHeight);
    function settle(speed = 0) {
      if (el.hidden || swipe?.on) return;
      target = want();
      stop();
      if (!ready) { ready = true; return set(target); }
      stop = spring(height, target, speed, set);
    }
    const watch = new ResizeObserver(() => { if (!el.hidden && want() !== target) settle(); });
    panes.forEach((p) => watch.observe(p));
    function fold(on, speed) {
      folded = on;
      el.classList.toggle('folded', on);
      room.inert = on;
      settle(speed);
    }

    // Swipe down to tuck it away, up to bring it back. It follows your finger.
    el.addEventListener('touchstart', (e) => {
      if (e.touches.length > 1 || e.target.closest('input[type=range]')) return (swipe = null);
      const p = e.touches[0];
      swipe = { x: p.clientX, y: p.clientY, lastY: p.clientY, lastT: e.timeStamp, speed: 0, on: false, list: e.target.closest('.scroll') };
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (!swipe) return;
      const p = e.touches[0], dx = p.clientX - swipe.x, dy = p.clientY - swipe.y;
      if (!swipe.on) {
        if (Math.hypot(dx, dy) < 7) return;
        // Leave sideways moves alone, and let a scrolled list scroll first.
        const scrolled = pane().scrollTop > 0 || swipe.list?.scrollTop > 0;
        if (Math.abs(dx) > Math.abs(dy) || (folded ? dy > 0 : dy < 0 || scrolled)) return (swipe = null);
        stop();
        document.activeElement?.blur();
        Object.assign(swipe, { on: true, from: height, y: p.clientY, full: pane().offsetHeight });
      }
      if (e.cancelable) e.preventDefault();
      const dt = Math.max(1, e.timeStamp - swipe.lastT);
      swipe.speed = 0.6 * swipe.speed + 0.4 * ((swipe.lastY - p.clientY) / dt) * 1000;
      swipe.lastY = p.clientY;
      swipe.lastT = e.timeStamp;
      const h = swipe.from - (p.clientY - swipe.y);
      // Past the end it stretches a little, then springs back.
      set(h > swipe.full ? swipe.full + (h - swipe.full) * 0.18 : h);
    }, { passive: false });
    const letGo = (e) => {
      const s = swipe;
      swipe = null;
      if (!s?.on) return;
      const speed = e.timeStamp - s.lastT > 90 ? 0 : s.speed;
      const moved = height - s.from;
      const open = Math.abs(speed) > 450 ? speed > 0 : folded ? moved > Math.min(80, s.full * 0.3) : -moved < Math.min(100, s.full * 0.35);
      fold(!open, Math.max(-2500, Math.min(2500, speed)));
    };
    el.addEventListener('touchend', letGo);
    el.addEventListener('touchcancel', letGo);

    return {
      fold, settle, isFolded: () => folded,
      // Its height once it has stopped moving.
      height: () => el.offsetHeight - room.offsetHeight + want(),
    };
  }

  /* ---------- one panel leaves, another arrives ---------- */
  function slide(el, on, from = 1) {
    el.getAnimations().forEach((a) => a.cancel());
    const away = { transform: `translateY(${from * 115}%)` }, here = { transform: 'none' };
    if (on) { const was = el.hidden; el.hidden = false; if (was) play(el, [away, here], 460, SPRING); return; }
    if (el.hidden) return;
    play(el, [here, away], 200, 'cubic-bezier(.5,0,.9,.4)').onfinish = () => (el.hidden = true);
  }
  // A gentle overshoot.
  const SPRING = CSS.supports('animation-timing-function', 'linear(0,1)')
    ? 'linear(0,.06,.2,.39,.58,.74,.87,.96,1.02,1.045,1.05,1.04,1.027,1.015,1.006,1)' : 'cubic-bezier(.3,1.25,.5,1)';
  document.documentElement.style.setProperty('--spring', SPRING);

  function open(d) {
    if (d.open) return;
    d.classList.remove('going');
    d.showModal();
    play(d, [{ transform: 'translateY(60px)', opacity: 0 }, { transform: 'none', opacity: 1 }], 380, SPRING);
  }
  function close(d) {
    if (!d.open || d.classList.contains('going')) return;
    d.classList.add('going');
    play(d, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(60px)', opacity: 0 }], 180, 'ease-in').onfinish = () => { d.close(); d.classList.remove('going'); };
  }

  /* ---------- the sliding highlight in each row of choices ---------- */
  function choices(seg) {
    const thumb = document.createElement('i');
    thumb.className = 'thumb';
    let shown = false;
    const place = () => {
      const on = seg.querySelector('.on');
      if (thumb.parentNode !== seg) { seg.prepend(thumb); shown = false; }
      thumb.style.opacity = on ? 1 : 0;
      if (!on || !seg.offsetWidth) return (shown = false);
      thumb.style.transition = shown ? '' : 'none';
      thumb.style.width = on.offsetWidth + 'px';
      thumb.style.transform = `translateX(${on.offsetLeft}px)`;
      if (!shown) { thumb.offsetWidth; shown = true; }
    };
    new MutationObserver(place).observe(seg, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    new ResizeObserver(place).observe(seg);
    place();
  }

  /* ---------- the dot glides between readings instead of hopping ---------- */
  function glide(marker) {
    let frame, at = null;
    return (to, ms) => {
      cancelAnimationFrame(frame);
      const from = at, began = performance.now();
      if (!from || still || document.hidden || ms <= 0) { at = to; return marker.setLngLat(to); }
      const tick = (now) => {
        const k = Math.min(1, (now - began) / ms);
        at = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
        marker.setLngLat(at);
        if (k < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
  }

  // Draws a line on the map from its start to its end.
  let drawing;
  function drawOn(map, layers, after) {
    cancelAnimationFrame(drawing);
    const began = performance.now(), ms = still ? 1 : 800;
    const paint = (k) => layers.forEach(([id, colour]) => map.setPaintProperty(id, 'line-gradient', k >= 1 ? undefined : ['step', ['line-progress'], colour, k, 'rgba(0,0,0,0)']));
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - began) / ms)), k = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
      paint(t >= 1 ? 1 : Math.max(0.001, Math.min(0.999, k)));
      if (t < 1) drawing = requestAnimationFrame(tick); else after?.();
    };
    tick(began);
  }

  return { still, spring, play, arrive, panel, slide, open, close, choices, glide, drawOn };
})();
