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

  // Lower is better. Distance matters most, then doubling back, then the wishes.
  function score(r, want) {
    let s = (Math.abs(r.distance - want.distance) / want.distance) * 4 + r.overlap * 2;
    const climb = r.ascent / Math.max(r.distance / 1000, 1); // metres climbed per km
    if (want.hills === 'flat') s += climb / 15;
    if (want.hills === 'hilly') s -= climb / 15;
    if (want.scene === 'green' && r.green != null) s -= r.green * 1.5;
    if (want.scene === 'water' && r.water != null) s -= r.water * 2;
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

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function gpx(route) {
    const pts = route.line.map((p) => `<trkpt lat="${p[1]}" lon="${p[0]}">${p.length > 2 ? `<ele>${p[2]}</ele>` : ''}</trkpt>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ride Buzz" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(route.name)}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>\n`;
  }

  const api = { metres, length, sample, waypoints, overlap, quiet, score, best, gpx, esc };
  if (typeof module !== 'undefined') module.exports = api; else root.L = api;
})(this);
