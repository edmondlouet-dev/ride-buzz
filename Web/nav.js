// The ride itself: follows a route, decides when to buzz, and adds up distance and time.
// The iPhone app runs this file outside the web page, so it keeps going with the phone locked.
(function (root) {
  const L = typeof module !== 'undefined' ? require('./logic.js') : root.L;
  const PULSES = { right: 1, left: 2, off: 5 };
  const ON = 35;        // metres from the line that still count as on the route
  const OFF_AFTER = 6;  // seconds off the line before it warns
  const REPEATS = 3;    // warnings each time you leave the route

  class Ride {
    constructor(route) {
      this.line = route && route.line.length > 1 ? route.line : null;
      if (this.line) {
        this.cum = L.along(this.line);
        this.total = this.cum[this.cum.length - 1];
        this.turns = (route.turns || []).filter((t) => t.dir).map((t) => ({ ...t, done: false }));
      }
      this.at = 0;            // metres along the route
      this.joined = false;    // has reached the route
      this.off = false;
      this.finished = false;
      this.offSince = null;
      this.warned = 0;
      this.lastWarning = 0;
      this.quietUntil = 0;
      this.jump = 0;
      this.ridden = 0;
      this.moving = 0;
      this.first = null;
      this.anchor = null;     // last place counted towards distance
      this.way = null;        // direction of travel
      this.speed = 0;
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
    fix(lon, lat, acc, speed, t) {
      const p = [lon, lat];
      let pulses = 0;
      if (this.first === null) this.first = t;
      if (acc >= 0 && acc <= 40) {
        const moved = this.count(p, acc, speed, t);
        if (this.line && !this.finished) pulses = this.follow(p, acc, moved, t);
      }
      return this.state(pulses, t);
    }

    count(p, acc, speed, t) {
      if (!this.anchor) { this.anchor = { p, t }; return 0; }
      const d = L.metres(this.anchor.p, p), dt = t - this.anchor.t;
      if (speed >= 0) this.speed = speed; else if (dt > 0) this.speed = d / dt;
      // Ignore the small wandering GPS does while you wait at lights.
      if (d < Math.max(6, acc * 0.7)) return 0;
      this.ridden += d;
      if (dt > 0 && d / dt > 0.7) this.moving += dt;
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
      if (this.at > this.total - 25 && this.ridden > this.total * 0.5) { this.finished = true; return 0; }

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
      return {
        pulses,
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
    }
  }

  // Plain text in and out, because that is all the iPhone side passes.
  let current = null;
  const Nav = {
    Ride,
    start(json) { current = new Ride(json ? JSON.parse(json) : null); },
    fix(lon, lat, acc, speed, t) { return JSON.stringify(current.fix(lon, lat, acc, speed, t)); },
  };
  if (typeof module !== 'undefined') module.exports = Nav; else root.Nav = Nav;
})(typeof globalThis !== 'undefined' ? globalThis : this);
