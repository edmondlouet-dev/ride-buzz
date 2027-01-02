// Pure route maths: no map or page code, so it can be tested on its own.
(function (root) {
  const RAD = Math.PI / 180;
  function metres(a, b) {
    const dLat = (b[1] - a[1]) * RAD, dLon = (b[0] - a[0]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(h));
  }
  const length = (line) => line.reduce((s, p, i) => (i ? s + metres(line[i - 1], p) : 0), 0);

  // Points every `step` metres along a line.
  function sample(line, step) {
    if (!line.length) return [];
    const out = [line[0].slice(0, 2)];
    let left = step;
    for (let i = 1; i < line.length; i++) {
      let a = line[i - 1], d = metres(a, line[i]);
      while (d >= left && d > 0) {
        const t = left / d;
        a = [a[0] + (line[i][0] - a[0]) * t, a[1] + (line[i][1] - a[1]) * t];
        out.push(a);
        d -= left;
        left = step;
      }
      left -= d;
    }
    return out;
  }

  // Turns a finger scribble into at most `max` evenly spaced places to ride through.
  function waypoints(line, max) {
    const total = length(line);
    if (total === 0) return [];
    const n = Math.max(2, Math.min(max, Math.round(total / 1200) + 1));
    const pts = sample(line, total / (n - 1));
    const last = line[line.length - 1];
    if (pts.length < n) pts.push(last.slice(0, 2));
    else pts[n - 1] = last.slice(0, 2);
    return pts.slice(0, n);
  }

  // Share of a route that goes back along itself (0 to about 0.5).
  function overlap(line) {
    const pts = sample(line, 60);
    if (pts.length < 2) return 0;
    let again = 0;
    for (let i = 0; i < pts.length; i++) {
      for (let j = 0; j < i - 8; j++) {
        if (metres(pts[i], pts[j]) < 30) { again++; break; }
      }
    }
    return again / pts.length;
  }

  // Share of distance on streets, paths, tracks and cycleways (openrouteservice waytypes 3 to 7).
  function quiet(line, waytypes) {
    if (!waytypes || !waytypes.length) return null;
    let q = 0, all = 0;
    for (const [from, to, type] of waytypes) {
      const d = length(line.slice(from, to + 1));
      all += d;
      if (type >= 3 && type <= 7) q += d;
    }
    return all ? q / all : null;
  }

  // Compass direction from a to b, in degrees.
  function bearing(a, b) {
    const y = Math.sin((b[0] - a[0]) * RAD) * Math.cos(b[1] * RAD);
    const x = Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) - Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos((b[0] - a[0]) * RAD);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }
  // Signed change of direction: negative is left, positive is right.
  const swing = (from, to) => ((to - from + 540) % 360) - 180;

  // Distance along the line at each of its points.
  function along(line) {
    const out = [0];
    for (let i = 1; i < line.length; i++) out.push(out[i - 1] + metres(line[i - 1], line[i]));
    return out;
  }
  function pointAt(line, cum, at) {
    at = Math.max(0, Math.min(cum[cum.length - 1], at));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= at) lo = m; else hi = m; }
    const t = cum[hi] > cum[lo] ? (at - cum[lo]) / (cum[hi] - cum[lo]) : 0;
    return [0, 1].map((k) => line[lo][k] + (line[hi][k] - line[lo][k]) * t);
  }
  // How far the route swings between two places on it, measured just before and just after.
  function angle(line, cum, from, to = from, reach = 20) {
    return swing(bearing(pointAt(line, cum, from - reach), pointAt(line, cum, from - 2)), bearing(pointAt(line, cum, to + 2), pointAt(line, cum, to + reach)));
  }

  const SIDE = { 0: 'left', 2: 'left', 4: 'left', 12: 'left', 1: 'right', 3: 'right', 5: 'right', 13: 'right', 9: 'uturn' };
  const SLIGHT = [4, 5, 12, 13];
  // openrouteservice steps become turns. `buzz` is false where you just carry on.
  function turns(steps, line) {
    const cum = along(line), out = [];
    for (const s of steps) {
      const at = cum[s.way_points[0]], name = s.name && s.name !== '-' ? s.name : '';
      if (s.type === 7) {
        const a = angle(line, cum, at, cum[s.way_points[1]], 25);
        const dir = a < -35 ? 'left' : a > 35 ? 'right' : 'straight';
        out.push({ at, dir, name, exit: s.exit_number || null, round: true, buzz: dir !== 'straight' });
      } else if (SIDE[s.type]) {
        const bend = SLIGHT.includes(s.type) && Math.abs(angle(line, cum, at)) < 20;
        out.push({ at, dir: SIDE[s.type], name, slight: SLIGHT.includes(s.type), buzz: SIDE[s.type] !== 'uturn' && !bend });
      }
    }
    // A left and a right a few metres apart is usually one junction: judge it as a whole.
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i], b = out[i + 1];
      if (b.at - a.at > 12 || !a.buzz || !b.buzz || a.dir === b.dir) continue;
      const net = angle(line, cum, a.at, b.at);
      const dir = net < -35 ? 'left' : net > 35 ? 'right' : 'straight';
      out.splice(i, 2, { at: a.at, dir, name: b.name || a.name, buzz: dir !== 'straight' });
    }
    return out;
  }

  // Fewer points, staying within `tol` metres of the original line.
  function simplify(line, tol) {
    if (line.length < 3) return line.slice();
    const keep = new Uint8Array(line.length), stack = [[0, line.length - 1]];
    keep[0] = keep[line.length - 1] = 1;
    while (stack.length) {
      const [a, b] = stack.pop();
      let far = 0, at = -1;
      for (let i = a + 1; i < b; i++) { const d = offset(line[i], line[a], line[b]).d; if (d > far) { far = d; at = i; } }
      if (far > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    return line.filter((_, i) => keep[i]);
  }
  // Distance from p to the piece of line a-b, and how far along that piece (0 to 1).
  function offset(p, a, b) {
    const kx = 111320 * Math.cos(p[1] * RAD), ky = 111320;
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    return { d: Math.hypot(ax + t * dx, ay + t * dy), t };
  }

  /* ---------- cycling physics ---------- */
  // Power = rolling + gravity + air, through a 97% efficient chain.
  const CRR = 0.005, CDA = 0.36, AIR = 1.2, TOP = 13.5;
  function speedFor(watts, mass, slope, headwind) {
    let lo = 0.8, hi = TOP;
    const need = (v) => ((CRR + slope) * mass * 9.81 + 0.5 * AIR * CDA * (v + headwind) * Math.abs(v + headwind)) * v / 0.97;
    if (need(hi) <= watts) return hi;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (need(m) > watts) hi = m; else lo = m; }
    return lo;
  }
  // The effort that holds a speed on a flat, still road. Hills and wind then slow or speed up that same effort.
  function effortFor(speed, mass) {
    return (CRR * mass * 9.81 + 0.5 * AIR * CDA * speed * speed) * speed / 0.97;
  }
  // Seconds of riding at a steady effort in watts. wind = { speed m/s at 10 m, from degrees } or null.
  function seconds(line, watts, mass, wind) {
    const cum = along(line), total = cum[cum.length - 1], step = 100;
    const ele = [];
    let j = 0;
    for (let at = 0; at <= total; at += step) {
      while (j < cum.length - 2 && cum[j + 1] < at) j++;
      const t = cum[j + 1] > cum[j] ? (at - cum[j]) / (cum[j + 1] - cum[j]) : 0;
      ele.push((line[j][2] || 0) + ((line[j + 1]?.[2] || 0) - (line[j][2] || 0)) * t);
    }
    // Map heights are lumpy, so average over about 300 m.
    const smooth = ele.map((_, i) => { const w = ele.slice(Math.max(0, i - 1), i + 2); return w.reduce((a, b) => a + b, 0) / w.length; });
    let s = 0;
    for (let i = 0; i * step < total; i++) {
      const d = Math.min(step, total - i * step);
      const slope = i + 1 < smooth.length ? (smooth[i + 1] - smooth[i]) / step : 0;
      let head = 0;
      if (wind) {
        const way = bearing(pointAt(line, cum, i * step), pointAt(line, cum, i * step + d));
        // Houses and trees roughly halve the forecast wind at rider height.
        head = 0.5 * wind.speed * Math.cos((wind.from - way) * RAD);
      }
      s += d / speedFor(watts, mass, slope, head);
    }
    return s;
  }
  // The flat-road speed you'd need to finish in `target` seconds.
  function paceFor(line, target, mass, wind) {
    let lo = 2, hi = TOP;
    for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (seconds(line, effortFor(m, mass), mass, wind) > target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  // Lower is better. Hitting the target matters most, then doubling back, then the wishes.
  function score(r, want) {
    const got = want.seconds ? r.seconds / want.seconds : r.distance / want.distance;
    let s = Math.abs(got - 1) * 8 + r.overlap * 2 + (r.rough || 0) / 20;
    const perKm = 1 / Math.max(r.distance / 1000, 1), climb = r.ascent * perKm;
    if (want.hills === 'flat') s += climb / 15;
    if (want.hills === 'hilly') s -= climb / 15;
    if (want.scene === 'green' && r.green != null) s -= r.green * 1.5;
    if (want.scene === 'water' && r.water != null) s -= r.water * 2;
    // Steady training: every turn is a break in the effort.
    if (want.steady) s += r.turns.length * perKm * 0.2;
    return s;
  }

  // Best three that are not near-copies of each other.
  function best(list, want) {
    const out = [];
    for (const r of [...list].sort((a, b) => score(a, want) - score(b, want))) {
      const mine = sample(r.line, 500);
      const copy = out.some((o) => {
        const theirs = sample(o.line, 120);
        return mine.filter((p) => theirs.some((q) => metres(p, q) < 150)).length / mine.length > 0.8;
      });
      if (!copy) out.push(r);
      if (out.length === 3) break;
    }
    return out;
  }

  /* ---------- no gravel ---------- */
  // openrouteservice surface numbers: unpaved, compacted, gravel, dirt, ground, sand, grass.
  const LOOSE = new Set([2, 8, 9, 10, 11, 12, 15, 16, 17, 18]);
  // Finds loose ground on a route, plus steps, and paths or tracks whose surface nobody has recorded.
  function rough(line, surface, waytypes) {
    const code = new Array(line.length - 1).fill(0), way = code.slice();
    for (const [a, b, v] of surface || []) code.fill(v, a, b);
    for (const [a, b, v] of waytypes || []) way.fill(v, a, b);
    let bad = 0, run = [];
    const spots = [];
    const close = () => {
      if (run.length > 1) {
        const c = along(run), total = c[c.length - 1], n = Math.max(1, Math.round(total / 400));
        bad += total;
        if (total >= 4) for (let i = 0; i < n; i++) spots.push(pointAt(run, c, (total * (i + 0.5)) / n).map((v) => +v.toFixed(6)));
      }
      run = [];
    };
    for (let i = 0; i < code.length; i++) {
      if (LOOSE.has(code[i]) || way[i] === 8 || (code[i] === 0 && (way[i] === 4 || way[i] === 5))) {
        if (!run.length) run.push(line[i]);
        run.push(line[i + 1]);
      } else close();
    }
    close();
    return { metres: Math.round(bad), spots };
  }
  // Small boxes for the router to keep out of.
  function boxes(spots, half = 7) {
    return { type: 'MultiPolygon', coordinates: spots.map(([x, y]) => {
      const w = half / (111320 * Math.cos(y * RAD)), h = half / 111320, q = (a, b) => [+(x + a * w).toFixed(6), +(y + b * h).toFixed(6)];
      return [[q(-1, -1), q(1, -1), q(1, 1), q(-1, 1), q(-1, -1)]];
    }) };
  }

  /* ---------- learning from your rides ---------- */
  // Marks the turns you know: taken at least three times, and nearly always this way.
  function markKnown(turns, line, rides) {
    const cum = along(line);
    return turns.map((t) => {
      const { known, ...turn } = t;
      if (known) turn.buzz = true;
      if (!turn.buzz) return turn;
      const a = pointAt(line, cum, turn.at - 35), b = pointAt(line, cum, turn.at + 35), way = bearing(pointAt(line, cum, turn.at - 60), a);
      let same = 0, other = 0;
      for (const r of rides) {
        const l = r.line;
        for (let i = 1; i < l.length; i++) {
          if (Math.min(l[i - 1][1], l[i][1]) > a[1] + 0.0003 || Math.max(l[i - 1][1], l[i][1]) < a[1] - 0.0003) continue;
          if (offset(a, l[i - 1], l[i]).d > 22 || Math.abs(swing(way, bearing(l[i - 1], l[i]))) > 50) continue;
          // Which way did that ride go next?
          let far = 0, hit = false;
          for (; i < l.length && far < 170; i++) { if (offset(b, l[i - 1], l[i]).d < 22) hit = true; far += metres(l[i - 1], l[i]); }
          if (hit) same++; else other++;
        }
      }
      return same >= 3 && same / (same + other) >= 0.7 ? { ...turn, buzz: false, known: true } : turn;
    });
  }

  // Did two rides take the same route, the same way round?
  function sameRoute(a, b) {
    const la = length(a), lb = length(b);
    if (la < 500 || la / lb > 1.12 || lb / la > 1.12) return false;
    const share = (x, y) => { const p = sample(x, 150); let n = 0; for (const q of p) { for (let i = 1; i < y.length; i++) if (offset(q, y[i - 1], y[i]).d < 45) { n++; break; } } return n / p.length; };
    const quarter = (l, d) => pointAt(l, along(l), d / 4);
    return metres(quarter(a, la), quarter(b, lb)) < 500 && share(a, b) > 0.88 && share(b, a) > 0.88;
  }

  // Finds stretches of `track` you've ridden twice before, this way, without stopping. Tracks are [lon, lat, height, seconds, speed].
  function findStretches(track, others, have) {
    const STEP = 25, CELL = 30 / 111320;
    const walk = (t, timed) => {
      const pts = sample(t, STEP), out = [];
      let cum, j = 0;
      if (timed) cum = along(t);
      for (let i = 1; i < pts.length - 1; i++) {
        const o = { p: pts[i], at: i * STEP, way: bearing(pts[i - 1], pts[i + 1]), stop: false };
        if (timed) {
          // Twelve seconds or more over 25 metres means you stopped or crawled.
          const time = (at) => { while (j < cum.length - 2 && cum[j + 1] < at) j++; const d = cum[j + 1] - cum[j]; return t[j][3] + (d > 0 ? Math.min(1, (at - cum[j]) / d) : 0) * (t[j + 1][3] - t[j][3]); };
          const a = time(o.at - STEP); o.stop = time(o.at) - a > 12;
        }
        out.push(o);
      }
      return out;
    };
    const grid = new Map(), key = (p, dx, dy) => Math.floor(p[0] / (CELL / 0.62)) + dx + ',' + (Math.floor(p[1] / CELL) + dy);
    const add = (list, ride) => { for (const o of list) { const k = key(o.p, 0, 0); if (!grid.has(k)) grid.set(k, []); grid.get(k).push({ ...o, ride }); } };
    const mine = walk(track, true);
    others.forEach((t, i) => add(walk(t), i));
    add(mine, 'me');
    const done = new Map();
    for (const h of have) for (const o of walk(h.line)) { const k = key(o.p, 0, 0); if (!done.has(k)) done.set(k, []); done.get(k).push(o); }
    const close = (map, o) => { const out = []; for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const q of map.get(key(o.p, x, y)) || []) if (Math.abs(swing(o.way, q.way)) < 45 && metres(o.p, q.p) < 28) out.push(q); return out; };
    const good = mine.map((o) => {
      if (o.stop || close(done, o).length) return false;
      const passes = new Set();
      for (const q of close(grid, o)) if (q.ride !== 'me') passes.add(q.ride); else if (Math.abs(q.at - o.at) > 400) passes.add('me' + Math.round(q.at / 300));
      return passes.size >= 2;
    });
    // Ignore a dropout of a sample or two, but never a stop.
    for (let i = 2; i < good.length - 2; i++) if (!good[i] && !mine[i].stop && (good[i - 1] || good[i - 2]) && (good[i + 1] || good[i + 2]) && !close(done, mine[i]).length) good[i] = true;
    const found = [];
    for (let i = 0; i < good.length; i++) {
      if (!good[i]) continue;
      let j = i;
      // Stop at a lap: a stretch never runs over itself.
      const again = (k) => { for (let m = i; m < k - 16; m += 1) if (metres(mine[m].p, mine[k].p) < 28 && Math.abs(swing(mine[m].way, mine[k].way)) < 45) return true; return false; };
      while (j + 1 < good.length && good[j + 1] && !again(j + 1)) j++;
      // Keep clear of the junctions at each end.
      const a = mine[i].at + 50, b = mine[j].at - 50;
      if (b - a >= 800) {
        const cum = along(track), line = [pointAt(track, cum, a), ...track.filter((_, k) => cum[k] > a && cum[k] < b).map((q) => [q[0], q[1]]), pointAt(track, cum, b)];
        found.push({ line: simplify(line, 4).map((q) => q.map((v) => +v.toFixed(6))), distance: Math.round(b - a) });
      }
      while (j + 1 < good.length && good[j + 1] && found.length && again(j + 1)) j++;
      i = j;
    }
    return found.sort((x, y) => y.distance - x.distance).slice(0, 4);
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function gpx(route) {
    const pts = route.line.map((p) => `<trkpt lat="${p[1]}" lon="${p[0]}">${p.length > 2 ? `<ele>${p[2]}</ele>` : ''}${p[3] ? `<time>${new Date(p[3] * 1000).toISOString()}</time>` : ''}${p[5] > 0 ? `<extensions><x:TrackPointExtension><x:hr>${p[5]}</x:hr></x:TrackPointExtension></extensions>` : ''}</trkpt>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Squiggle" xmlns="http://www.topografix.com/GPX/1/1" xmlns:x="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>${esc(route.name)}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>\n`;
  }

  const api = { metres, length, sample, waypoints, overlap, quiet, bearing, swing, along, pointAt, angle, turns, simplify, offset, rough, boxes, markKnown, sameRoute, findStretches, speedFor, effortFor, seconds, paceFor, score, best, gpx, esc };
  if (typeof module !== 'undefined') module.exports = api; else root.L = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
