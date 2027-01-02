// The ride itself: follows a route, decides when to buzz, and adds up distance and time.
// The iPhone app runs this file outside the web page, so it keeps going with the phone locked.
(function (root) {
  const L = typeof module !== 'undefined' ? require('./logic.js') : root.L;
  const PULSES = { right: 1, left: 2, lap: 3, off: 5 };
  const ON = 35;        // metres from the line that still count as on the route
  const OFF_AFTER = 6;  // seconds off the line before it warns
  const REPEATS = 3;    // warnings each time you leave the route
  const GATE = 25;      // metres from the start line that count as crossing it
  const STILL = 5;      // seconds without moving before it pauses
  const TOO_HARD = 20;  // seconds over your easy heart rate before it says so
  const EASE_GAP = 180; // seconds before it says so again

  // An earlier, faster go at a stretch or a lap, as [lon, lat, seconds] points. Says how far ahead or behind it you are.
  class Ghost {
    constructor(trace) {
      this.line = trace;
      this.cum = L.along(trace);
      this.at = 0;
    }
    // Seconds behind (+) or ahead (-), or null if you aren't on the same road.
    behind(p, seconds, moved) {
      const hit = nearest(this.line, this.cum, p, this.at - 30, this.at + 80 + moved * 2, this.at + moved);
      if (!hit || hit.d > 40) return null;
      this.at = hit.at;
      if (hit.at < 30) return null;
      const i = Math.max(1, this.cum.findIndex((c) => c >= hit.at)), a = this.cum[i - 1], b = this.cum[i];
      const then = this.line[i - 1][2] + (b > a ? (hit.at - a) / (b - a) : 0) * (this.line[i][2] - this.line[i - 1][2]);
      return seconds - then;
    }
  }
  // Closest place on a line between two distances along it, leaning towards `expect`.
  function nearest(line, cum, p, from, to, expect) {
    let best = null;
    for (let i = 1; i < line.length; i++) {
      if (cum[i] < from) continue;
      if (cum[i - 1] > to) break;
      const o = L.offset(p, line[i - 1], line[i]), at = cum[i - 1] + o.t * (cum[i] - cum[i - 1]), cost = o.d + 0.04 * Math.abs(at - expect);
      if (!best || cost < best.cost) best = { d: o.d, at, cost };
    }
    return best;
  }

  class Ride {
    constructor(route, extra) {
      this.ridden = 0;
      this.quietUntil = 0;
      this.setRoute(route);
      this.moving = 0;
      this.first = null;
      this.anchor = null;     // last place counted towards distance
      this.way = null;        // direction of travel
      this.speed = 0;
      this.paused = false;    // shown as paused
      this.stopped = false;   // has stopped since the last counted move
      this.last = null;       // previous reading
      this.gate = null;       // start line: [lon, lat]
      this.gateNo = 0;
      this.lap = null;        // { t, ridden } when the running lap began
      this.laps = [];         // { line, seconds, distance }
      this.pass = null;       // closest approach so far while near the line
      this.armed = true;
      this.owed = false;      // a lap buzz waiting for a quiet moment
      this.trace = null;      // this lap so far, as a ghost for later ones
      this.fastest = null;    // the best lap on this line: { seconds, trace }
      this.ghost = null;
      this.behind = null;
      // Stretches you ride often: { id, name, line, best: { seconds, trace } }
      this.stretches = (extra?.stretches || []).map((s) => ({ ...s, cum: L.along(s.line), way: L.bearing(s.line[0], L.pointAt(s.line, L.along(s.line), 40)) }));
      this.runs = [];         // stretches being ridden now
      this.efforts = [];      // finished ones: { id, seconds, from, trace }
      this.shown = null;      // the last finish, left on screen for a moment
      this.easy = extra?.easy || null; // heart rate to stay under
      this.hr = null;
      this.cad = null;
      this.hard = null;       // since when it has been over
      this.eased = -1e9;
    }

    // Sets or swaps the route. Distance, time and laps carry on.
    setRoute(route) {
      this.line = route && route.line.length > 1 ? route.line : null;
      if (this.line) {
        this.cum = L.along(this.line);
        this.total = this.cum[this.cum.length - 1];
        this.turns = (route.turns || []).filter((t) => t.dir).map((t) => ({ ...t, done: false }));
      }
      this.at = 0;            // metres along the route
      this.from = this.ridden; // distance when this route began
      this.joined = false;    // has reached the route
      this.off = false;
      this.finished = false;
      this.offSince = null;
      this.warned = 0;
      this.lastWarning = 0;
      this.jump = 0;
    }

    // Sets the start line, or clears it. Finished laps are kept. `best` is your best lap on it from another day.
    setGate(p, best) {
      this.gate = p;
      this.fastest = best || null;
      this.trace = this.ghost = this.behind = null;
      if (p) this.gateNo++;
      this.lap = null;
      this.pass = null;
      this.armed = true;
      this.owed = false;
    }

    // Crossing the line starts the timer. Crossing it again ends that lap and starts the next.
    cross(p, t) {
      const from = this.last || { p, t };
      const away = L.metres(this.gate, p);
      if (this.pass && away > this.pass.d + 12) {
        const c = this.pass;
        this.pass = null;
        this.armed = false;
        if (this.lap) {
          const seconds = Math.round((c.t - this.lap.t) * 10) / 10;
          this.laps.push({ line: this.gateNo, seconds, distance: Math.round(c.ridden - this.lap.ridden) });
          const trace = [...this.trace.filter((q) => q[2] < seconds), [...this.gate, seconds]];
          if (trace.length > 5 && (!this.fastest || seconds < this.fastest.seconds)) this.fastest = { seconds, trace };
        }
        this.lap = { t: c.t, ridden: c.ridden };
        this.trace = [[...this.gate, 0], [...p, Math.round((t - c.t) * 10) / 10]];
        this.ghost = this.fastest ? new Ghost(this.fastest.trace) : null;
        this.behind = null;
        this.owed = true;
        return;
      }
      if (away > 40) this.armed = true;
      // A lap needs some distance in it, so waiting or turning round at the line can't end one.
      if (!this.armed || (this.lap && this.ridden - this.lap.ridden < 300)) return;
      const o = L.offset(this.gate, from.p, p);
      if (o.d > GATE) return;
      // Time the closest point between two readings. If you're waiting on the line, time the moment you leave.
      const waiting = this.speed < 1.5 && this.pass && o.d < this.pass.d + 6;
      if (!this.pass || o.d < this.pass.d || waiting) {
        this.pass = { d: this.pass ? Math.min(o.d, this.pass.d) : o.d, t: waiting ? t : from.t + o.t * (t - from.t), ridden: this.ridden };
      }
    }

    // Keeps the running lap's trace, and compares it with your best.
    race(p, t, moved) {
      if (!this.lap || !this.trace) return;
      const s = Math.round((t - this.lap.t) * 10) / 10;
      if (L.metres(this.trace[this.trace.length - 1], p) >= 15) this.trace.push([...p, s]);
      if (this.ghost) this.behind = this.ghost.behind(p, s, moved);
    }

    // Times the stretches you ride often. Nothing to press, and no buzzes.
    stretch(p, t, moved) {
      const from = this.last;
      if (!from) return;
      const at = (end) => { const o = L.offset(end, from.p, p); return { d: o.d, t: from.t + o.t * (t - from.t), past: o.t < 1 }; };
      for (const run of this.runs) {
        const s = run.s, total = s.cum[s.cum.length - 1], hit = nearest(s.line, s.cum, p, run.at - 40, run.at + 80 + moved * 2, run.at + moved);
        if (!hit || hit.d > 35) { if (++run.lost > 4) run.over = true; continue; }
        run.lost = 0;
        run.at = hit.at;
        const end = at(s.line[s.line.length - 1]), now = Math.round((t - run.t) * 10) / 10;
        if (run.at > total - 30 && end.d < 30 && end.past) {
          const seconds = Math.round((end.t - run.t) * 10) / 10;
          const trace = [...run.trace.filter((q) => q[2] < seconds), [...s.line[s.line.length - 1].slice(0, 2), seconds]];
          run.over = true;
          this.efforts.push({ id: s.id, seconds, from: run.t, trace });
          this.shown = { name: s.name, seconds, delta: s.best ? seconds - s.best.seconds : null, until: t + 20 };
          if (!s.best || seconds < s.best.seconds) s.best = { seconds, trace };
          continue;
        }
        if (L.metres(run.trace[run.trace.length - 1], p) >= 15) run.trace.push([...p, now]);
        run.behind = run.ghost ? run.ghost.behind(p, now, moved) : null;
      }
      this.runs = this.runs.filter((r) => !r.over);
      for (const s of this.stretches) {
        if (this.way === null || this.runs.some((r) => r.s === s) || L.metres(s.line[0], p) > 60) continue;
        const o = at(s.line[0]);
        if (o.d > 22 || !o.past || Math.abs(L.swing(this.way, s.way)) > 50) continue;
        this.runs.push({ s, t: o.t, at: 0, lost: 0, trace: [[...s.line[0].slice(0, 2), 0]], ghost: s.best ? new Ghost(s.best.trace) : null, behind: null });
      }
    }

    // Over your easy heart rate for a while: time to back off.
    effort(hr, cad, t) {
      this.hr = hr > 0 ? hr : null;
      this.cad = cad >= 0 ? cad : null;
      if (!this.easy || !this.hr || this.hr <= this.easy) { this.hard = null; return false; }
      if (this.hard === null) this.hard = t;
      return t - this.hard >= TOO_HARD && t - this.eased >= EASE_GAP;
    }

    // Closest place on the route between two distances along it. Prefers places near `expect`.
    near(p, from, to, expect, pull = 0.04) {
      let best = null;
      for (let i = 1; i < this.line.length; i++) {
        if (this.cum[i] < from) continue;
        if (this.cum[i - 1] > to) break;
        const o = L.offset(p, this.line[i - 1], this.line[i]);
        const at = this.cum[i - 1] + o.t * (this.cum[i] - this.cum[i - 1]);
        let cost = o.d + pull * Math.abs(at - expect);
        if (best && cost >= best.cost) continue;
        const way = L.bearing(this.line[i - 1], this.line[i]);
        // Where a route uses a road both ways, pick the pass that matches the way you're riding.
        if (!this.joined && Math.abs(L.swing(this.way, way)) > 90) cost += 60;
        if (!best || cost < best.cost) best = { d: o.d, at, cost, way };
      }
      return best;
    }

    // One GPS reading. t is in seconds. Returns what to show, and `pulses` if it should buzz.
    fix(lon, lat, acc, speed, t, hr = -1, cad = -1) {
      const p = [lon, lat];
      let pulses = 0, ease = false;
      if (this.first === null) this.first = t;
      const over = this.effort(hr, cad, t);
      if (acc >= 0 && acc <= 40) {
        const moved = this.count(p, acc, speed, t);
        if (this.line && !this.finished) pulses = this.follow(p, acc, moved, t);
        if (this.gate) this.cross(p, t);
        this.race(p, t, moved);
        this.stretch(p, t, moved);
        this.last = { p, t };
        // Turns matter more, so a lap buzz waits if one is close.
        const turnSoon = this.joined && !this.finished && this.turns.some((x) => x.buzz && !x.told && !x.done && x.at > this.at && x.at - this.at < 60 + this.speed * 8);
        if (this.owed && !pulses && !turnSoon && t >= this.quietUntil) { this.owed = false; pulses = this.buzz('lap', t); }
        if (over && !pulses && !turnSoon && t >= this.quietUntil) { ease = true; this.eased = t; this.quietUntil = t + 5; }
      }
      const s = this.state(pulses, t);
      s.ease = ease;
      return s;
    }

    count(p, acc, speed, t) {
      if (!this.anchor) { this.anchor = { p, t }; return 0; }
      const d = L.metres(this.anchor.p, p), dt = t - this.anchor.t;
      if (speed >= 0) this.speed = speed; else if (dt > 0) this.speed = d / dt;
      // Auto pause: stopped for a few seconds. GPS wanders a little while you wait, so ignore small moves.
      if (this.paused && speed >= 1.5) this.paused = false;
      if (d < Math.max(6, acc * 0.7)) {
        if (dt >= STILL && !(speed >= 1)) this.paused = this.stopped = true;
        return 0;
      }
      if (this.paused && speed >= 0 && speed < 1) { this.anchor = { p, t }; return 0; }
      this.ridden += d;
      // After a stop, count only the riding part of the time since the last move.
      if (this.stopped) this.moving += Math.min(dt, d / Math.max(this.speed, 1.5));
      else if (dt > 0 && d / dt > 0.7) this.moving += dt;
      this.paused = this.stopped = false;
      this.way = L.bearing(this.anchor.p, p);
      this.anchor = { p, t };
      return d;
    }

    follow(p, acc, moved, t) {
      if (this.way === null) return 0;
      const limit = Math.max(ON, acc * 1.5);
      let hit = this.joined ? this.near(p, this.at - 40, this.at + 200 + moved, this.at + moved) : this.near(p, 0, this.total, 0, 0.002);

      if (this.joined && hit.d > limit) {
        // A shortcut, or rejoining further on: accept it once two readings agree and it points the right way.
        const other = this.near(p, 0, this.total, this.at);
        const agrees = other.d < 20 && this.way !== null && Math.abs(L.swing(this.way, other.way)) < 60;
        this.jump = agrees ? this.jump + 1 : 0;
        if (this.jump >= 2) hit = other;
      } else this.jump = 0;

      if (hit.d > limit) {
        if (!this.joined) return 0;
        if (this.offSince === null) this.offSince = t;
        if (t - this.offSince < OFF_AFTER) return 0;
        if (!this.off) { this.off = true; this.warned = 0; }
        if (this.warned < REPEATS && t >= this.quietUntil && (this.warned === 0 || t - this.lastWarning >= 40)) {
          this.warned++;
          this.lastWarning = t;
          return this.buzz('off', t);
        }
        return 0;
      }

      this.joined = true;
      this.off = false;
      this.offSince = null;
      const before = this.at;
      this.at = hit.at;
      if (this.at > this.total - 25 && this.ridden - this.from > this.total * 0.5) { this.finished = true; return 0; }

      let skipped = null;
      for (const turn of this.turns) {
        if (turn.done || turn.at >= this.at - 8) continue;
        turn.done = true;
        // At a hairpin the position can hop over the corner before the cue: still give it.
        if (turn.buzz && !turn.told && turn.at > before && this.at - turn.at < 45) skipped = turn;
      }
      if (skipped && t >= this.quietUntil) return this.buzz(skipped.dir, t);
      const next = this.turns.find((x) => !x.done && x.buzz);
      // About six seconds of warning, so a faster rider hears earlier.
      let lead = Math.max(25, Math.min(70, this.speed * 6));
      // Two turns close together: buzz the first one early, to leave room for the second.
      if (next && this.turns.some((x) => x.buzz && x.at > next.at && x.at - next.at < 50)) lead += 25;
      if (next && !next.told && next.at - this.at <= lead && t >= this.quietUntil) {
        next.told = true;
        return this.buzz(next.dir, t);
      }
      return 0;
    }

    // Keeps a clear silence after each cue, so two single buzzes can't be felt as a double.
    buzz(kind, t) {
      this.quietUntil = t + PULSES[kind] - 1 + 3;
      return PULSES[kind];
    }

    state(pulses, t) {
      const next = this.line && this.joined && !this.finished ? this.turns.find((x) => !x.done) : null;
      const mine = this.laps.filter((l) => l.line === this.gateNo);
      const run = this.runs.find((r) => r.behind !== null);
      if (this.shown && t > this.shown.until) this.shown = null;
      const s = {
        pulses,
        hr: this.hr,
        cad: this.cad,
        easy: this.easy,
        // Racing your best: { name, delta in seconds, seconds once it's over }
        ghost: this.lap && this.behind !== null ? { name: 'best lap', delta: this.behind }
          : this.shown ? { name: this.shown.name, delta: this.shown.delta, seconds: this.shown.seconds }
          : run ? { name: run.s.name, delta: run.behind } : null,
        paused: this.paused,
        lap: this.gate ? { since: this.lap ? this.lap.t : null, number: mine.length + 1, last: mine.length ? mine[mine.length - 1].seconds : null, best: mine.length ? Math.min(...mine.map((l) => l.seconds)) : null } : null,
        ridden: Math.round(this.ridden),
        moving: Math.round(this.moving),
        elapsed: Math.round(t - this.first),
        speed: this.speed,
        route: !!this.line,
        joined: this.joined,
        off: this.off,
        finished: this.finished,
        left: this.line ? Math.max(0, Math.round(this.total - this.at)) : null,
        next: next ? { dir: next.dir, name: next.name || '', round: !!next.round, exit: next.exit || null, in: Math.max(0, Math.round(next.at - this.at)) } : null,
      };
      s.say = say(s);
      return s;
    }
  }

  // The words for the turn card, in the app and on the lock screen.
  function say(s) {
    if (!s.route) return null;
    if (s.finished) return { icon: 'done', big: 'Route done', small: 'Finish to save your ride' };
    if (!s.joined) return { icon: 'straight', big: 'Head to the route', small: 'Buzzes start when you reach it' };
    if (s.off) return { icon: 'off', big: 'Off route', small: 'Head back to the purple line' };
    if (!s.next) return { icon: 'straight', big: 'Follow the line', small: 'No more turns' };
    const n = s.next, way = { left: 'Left', right: 'Right', straight: 'Straight on', uturn: 'Turn round' }[n.dir];
    return {
      icon: n.dir,
      big: n.in >= 1000 ? (n.in / 1000).toFixed(1) + ' km' : Math.round(n.in / 10) * 10 + ' m',
      small: way + (n.round ? ' at the roundabout' + (n.exit ? ', exit ' + n.exit : '') : '') + (n.name ? (n.dir === 'straight' ? ', ' : ' onto ') + n.name : ''),
    };
  }

  // Plain text in and out, because that is all the iPhone side passes.
  let current = null;
  const Nav = {
    Ride,
    say,
    Ghost,
    start(json, extra) { current = new Ride(json ? JSON.parse(json) : null, extra ? JSON.parse(extra) : null); },
    // Changes during a ride: { gate, best } sets the lap line, { route } swaps the route, { easy } sets the heart rate to stay under.
    change(json) {
      const c = JSON.parse(json);
      if ('gate' in c) current.setGate(c.gate, c.best);
      if ('route' in c) current.setRoute(c.route);
      if ('easy' in c) current.easy = c.easy;
    },
    fix(lon, lat, acc, speed, t, hr, cad) { return JSON.stringify(current.fix(lon, lat, acc, speed, t, hr, cad)); },
  };
  if (typeof module !== 'undefined') module.exports = Nav; else root.Nav = Nav;
})(typeof globalThis !== 'undefined' ? globalThis : this);
