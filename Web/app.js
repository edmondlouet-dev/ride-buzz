(() => {
  const $ = (id) => document.getElementById(id);
  const all = (sel, el = document) => [...el.querySelectorAll(sel)];
  const HEIGIT = 'https://api.heigit.org';
  const native = window.webkit?.messageHandlers?.app;
  const call = (type, more) => native.postMessage({ type, ...more });
  const { esc } = L;

  const data = {
    key: '', keyOk: false, home: null, routes: [], rides: [], pins: [], places: [], seeded: 0, riding: null,
    me: { kg: 75, bike: 9, kmh: null, easy: null },
    stretches: [],   // roads you ride often, each with your best time
    lapBests: [],    // your best lap from each start line
    rough: [],       // places the router tried to use that have loose ground
    gone: [],        // deleted rides still to be removed from the backup
  };
  let tab = 'plan', how = 'loop';
  let shown = null;         // { kind: 'route' | 'ride', item }
  let results = [], points = [], start = null, mate = null, spots = [];
  let tapping = null;       // what the next tap on the map is for
  let busy = false, wind = null, riding = false, follow = false, here = null, facing = null;

  /* ---------- saving, messages, small helpers ---------- */
  const save = () => { backUpSoon(); return call('save', { data: JSON.stringify(data) }).catch(() => toast("Couldn't save to the phone.", true)); };
  let toastTimer;
  function toast(text, bad, stay) {
    const t = $('toast');
    clearTimeout(toastTimer);
    if (!text) return UI.slide(t, false, -1.4);
    t.textContent = text;
    t.classList.toggle('bad', !!bad);
    UI.slide(t, true, -1.4);
    if (!stay) toastTimer = setTimeout(() => UI.slide(t, false, -1.4), bad ? 7000 : 3500);
  }
  const num = (v) => parseFloat(String(v).replace(',', '.'));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const km = (m, d = 1) => (m / 1000).toFixed(d) + ' km';
  const pc = (v) => Math.round(v * 100) + '%';
  const clock = (s) => { const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
  const one = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const mass = () => data.me.kg + data.me.bike;

  // Your usual speed in km/h: what you typed, or else the average of your last few rides.
  const START_KMH = 23;
  const learnt = () => {
    const r = data.rides.filter((x) => x.distance >= 3000 && x.moving > 0).slice(0, 5);
    return r.length ? { rides: r.length, kmh: (r.reduce((s, x) => s + x.distance, 0) / r.reduce((s, x) => s + x.moving, 0)) * 3.6 } : null;
  };
  const usual = () => data.me.kmh || learnt()?.kmh || START_KMH;
  const secondsAt = (line, kmh) => L.seconds(line, L.effortFor(kmh / 3.6, mass()), mass(), wind);

  const WIG = '<svg class="wig" viewBox="0 0 44 18"><path d="M2 9c5-9 9-9 13 0s9 9 13 0 9-9 14 0"/></svg>';
  async function task(button, label, work) {
    if (busy) return;
    busy = true;
    const old = button.innerHTML, big = button.classList.contains('big');
    const say = (text) => (button.innerHTML = (big ? WIG : '') + esc(text));
    say(label);
    button.disabled = true;
    try { await work(say); } catch (e) { toast(e?.message || String(e), true); }
    busy = false;
    button.innerHTML = old;
    button.disabled = false;
  }
  function seg(el, change) {
    $(el).onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      all('button', $(el)).forEach((x) => x.classList.toggle('on', x === b));
      change?.(b.dataset.v);
    };
  }
  const picked = (el) => $(el).querySelector('.on').dataset.v;

  /* ---------- openrouteservice ---------- */
  async function ors(path, body, key = data.key) {
    if (!key) { openSettings(); throw new Error('Add your openrouteservice key first.'); }
    let res;
    try { res = await call('api', { url: HEIGIT + path, key, body: body ? JSON.stringify(body) : null }); }
    catch (e) { throw new Error("Can't reach openrouteservice. Check your signal."); }
    let json = null;
    try { json = JSON.parse(res.text); } catch (e) { /* handled below */ }
    if (res.status === 200 && json) return json;
    const err = new Error(problem(res.status, json));
    err.status = res.status;
    throw err;
  }
  function problem(status, json) {
    const code = json?.error?.code;
    if (status === 401 || status === 403) return 'openrouteservice refused the key. Check it in settings.';
    if (status === 429) return 'Too many requests. Wait a minute and try again.';
    if (code === 2010) return "One of the places isn't near a road. Move it and try again.";
    if (code === 2009) return 'No cycling route connects those places.';
    if (code === 2004) return 'That route is too long for openrouteservice.';
    const said = json?.error?.message || (typeof json?.error === 'string' ? json.error : '');
    return `Routing failed (${status})${said ? ': ' + said : '.'}`;
  }

  const LOOSE = 15; // metres of possibly loose ground to let pass: about a kerb or a gateway
  const sayM = (m) => (m < 1000 ? Math.round(m / 10) * 10 + ' m' : km(m));
  // One request. Keeps out of every loose patch found so far, and remembers any new ones.
  async function ask(coords, trip, name) {
    const spots = data.rough.map((p) => ({ p, d: L.metres(coords[0], p) })).filter((x) => x.d < 45000 && coords.every((c) => L.metres(c, x.p) > 40)).sort((a, b) => a.d - b.d).slice(0, 120).map((x) => x.p);
    const body = { coordinates: coords, elevation: true, instructions: true, extra_info: ['waytype', 'surface'], options: { avoid_features: ['steps', 'ferries', 'fords'] } };
    if (trip) body.options.round_trip = trip; else body.radiuses = coords.map(() => 600);
    if (spots.length) body.options.avoid_polygons = L.boxes(spots);
    const path = '/openrouteservice/v2/directions/cycling-road/geojson';
    let f;
    try { f = (await ors(path, body)).features[0]; }
    catch (e) {
      // If the detours leave no way through, ask again without them. The result is still checked.
      if (!spots.length || !e.status || [401, 403, 429].includes(e.status)) throw e;
      delete body.options.avoid_polygons;
      f = (await ors(path, body)).features[0];
    }
    const line = f.geometry.coordinates.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6), ...(p.length > 2 ? [Math.round(p[2] * 10) / 10] : [])]);
    const extras = f.properties.extras || {}, ways = extras.waytypes?.values;
    const rough = L.rough(line, extras.surface?.values, ways);
    for (const p of rough.spots) if (!data.rough.some((q) => L.metres(p, q) < 8)) data.rough.push(p);
    data.rough = data.rough.slice(-400);
    return {
      name, line,
      distance: f.properties.summary?.distance ?? L.length(line),
      ascent: f.properties.ascent ?? null,
      overlap: L.overlap(line),
      quiet: L.quiet(line, ways),
      rough: rough.metres,
      turns: L.turns((f.properties.segments || []).flatMap((s) => s.steps || []), line),
    };
  }
  // A route through places, asked for again until it has no loose ground.
  async function directions(coords, name) {
    let best = null;
    for (let i = 0; i < 5; i++) {
      const before = data.rough.length, r = await ask(coords, null, name);
      if (!best || r.rough < best.rough) best = r;
      if (r.rough <= LOOSE || data.rough.length === before) break;
    }
    return best;
  }
  const warnRough = (r) => { if (r.rough > LOOSE) toast(`${sayM(r.rough)} of this may be gravel. No smoother way joins those places.`, true); };

  const POSTCODE = /^[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}$/i;
  // Returns [{ label, ll }]. Postcodes need no key; anything else uses openrouteservice's search.
  async function findPlace(q) {
    q = q.trim();
    if (!q) return [];
    if (POSTCODE.test(q)) {
      let res;
      try { res = await fetch('https://api.postcodes.io/postcodes/' + encodeURIComponent(q.replace(/\s/g, ''))); }
      catch (e) { throw new Error("Can't look up postcodes. Check your signal."); }
      if (res.status === 404) throw new Error("That postcode doesn't exist.");
      const r = (await res.json()).result;
      if (!r?.longitude) throw new Error("Couldn't find that postcode.");
      return [{ label: r.postcode, ll: [r.longitude, r.latitude] }];
    }
    const near = data.home ? `&focus.point.lon=${data.home[0]}&focus.point.lat=${data.home[1]}` : '';
    const json = await ors('/pelias/v1/search?boundary.country=GB&size=4&text=' + encodeURIComponent(q) + near);
    return (json.features || []).map((f) => ({ label: f.properties.label, ll: f.geometry.coordinates }));
  }

  /* ---------- wind ---------- */
  async function getWind(ll) {
    if (wind && Date.now() - wind.when < 30 * 60000) return wind;
    try {
      const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${ll[1].toFixed(1)}&longitude=${ll[0].toFixed(1)}&current=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms`);
      const c = (await res.json()).current;
      if (Number.isFinite(c?.wind_speed_10m)) wind = { speed: c.wind_speed_10m, from: c.wind_direction_10m, when: Date.now() };
    } catch (e) { /* predictions just leave the wind out */ }
    return wind;
  }

  /* ---------- scenery and places, read from the map tiles ---------- */
  let template = null;
  const tiles = new Map();
  function tile(z, x, y, read) {
    const k = `${z}/${x}/${y}`;
    if (!tiles.has(k)) {
      tiles.set(k, (async () => {
        template ||= (await (await fetch('https://tiles.openfreemap.org/planet')).json()).tiles[0];
        const res = await fetch(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
        if (!res.ok) throw new Error('tile ' + res.status);
        return read(new VT.VectorTile(new VT.Pbf(await res.arrayBuffer())));
      })().catch((e) => { tiles.delete(k); throw e; }));
    }
    return tiles.get(k);
  }
  const toTile = ([lon, lat], z) => [((lon + 180) / 360) * 2 ** z, ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * 2 ** z];
  function shapes(vt, layer, keep) {
    const l = vt.layers[layer], out = [];
    for (let i = 0; l && i < l.length; i++) {
      const f = l.feature(i);
      if (keep(f.properties)) out.push({ area: f.type === 3, rings: f.loadGeometry(), extent: l.extent });
    }
    return out;
  }
  const land = (vt) => ({
    green: [...shapes(vt, 'park', () => true), ...shapes(vt, 'landcover', (p) => p.class === 'wood' || p.class === 'grass')],
    water: [...shapes(vt, 'water', (p) => p.class !== 'swimming_pool'), ...shapes(vt, 'waterway', (p) => p.class === 'river' || p.class === 'canal')],
  });

  // Is the point inside an area, or within `near` tile units of its edge?
  function touches(features, fx, fy, near) {
    for (const f of features) {
      const x = fx * f.extent, y = fy * f.extent, d = (near * f.extent) / 4096;
      let inside = false;
      for (const ring of f.rings) {
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1], b = ring[i], dx = b.x - a.x, dy = b.y - a.y;
          if (f.area && (a.y > y) !== (b.y > y) && x < a.x + ((y - a.y) / dy) * dx) inside = !inside;
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          if (Math.hypot(x - a.x - t * dx, y - a.y - t * dy) < d) return true;
        }
      }
      if (inside) return true;
    }
    return false;
  }
  async function scenery(route) {
    let n = 0, green = 0, water = 0;
    for (const p of L.sample(route.line, 200)) {
      const [X, Y] = toTile(p, 13);
      const t = await tile(13, Math.floor(X), Math.floor(Y), land);
      n++;
      // At London's latitude a z13 tile is about 3 km, so 100 units is roughly 75 m.
      if (touches(t.green, X % 1, Y % 1, 60)) green++;
      if (touches(t.water, X % 1, Y % 1, 200)) water++;
    }
    route.green = green / n;
    route.water = water / n;
  }

  /* ---------- map ---------- */
  const map = new maplibregl.Map({ container: 'map', style: window.STYLE, center: [-0.24, 51.47], zoom: 12, dragRotate: false, pitchWithRotate: false, attributionControl: false });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
  map.touchZoomRotate.disableRotation();
  window.testMap = map;
  const loaded = new Promise((r) => map.on('load', r));
  // The credit starts open and would sit under the buttons: start it closed.
  loaded.then(() => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
  const far = () => document.body.classList.toggle('far', map.getZoom() < 11.5);
  map.on('zoom', far);
  map.on('dragstart', () => setFollow(false));

  const ICON = {
    home: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 5l8 6.5V19H4z"/></svg>',
    star: '<svg viewBox="0 0 34 34"><rect x="2" y="2" width="30" height="30" rx="9" fill="#FFD23F" stroke="#1F1A4D" stroke-width="3"/><path d="M17 8.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" fill="#fff" stroke="#1F1A4D" stroke-width="2"/></svg>',
    flag: '<svg viewBox="0 0 34 40"><path d="M5 38V4" stroke-width="4"/><path d="M5 4h25v17H5z" fill="#fff" stroke-width="3"/><path d="M5 4h8.3v5.7H5zM21.7 4H30v5.7h-8.3zM13.3 9.7h8.4v5.6h-8.4zM5 15.3h8.3V21H5zM21.7 15.3H30V21h-8.3z" fill="#1F1A4D" stroke="none"/></svg>',
    note: '<svg viewBox="0 0 40 52"><path d="M20 47.5S4.5 31 4.5 18.5a15.5 15.5 0 0 1 31 0C35.5 31 20 47.5 20 47.5z" fill="#F05BB2" stroke="#1F1A4D" stroke-width="3"/><circle cx="20" cy="18.5" r="5.8" fill="#fff" stroke="#1F1A4D" stroke-width="2.5"/></svg>',
  };
  function marker(ll, cls, html, opts) {
    const el = document.createElement('div');
    el.className = cls;
    el.innerHTML = html;
    return new maplibregl.Marker({ element: el, ...opts }).setLngLat(ll).addTo(map);
  }
  // Markers stay put between redraws, so only new ones pop in.
  const markers = new Map();
  function draw(fresh) {
    const keep = new Set();
    const put = (ll, cls, html, opts, more) => {
      const key = [cls, ll, html].join('|');
      keep.add(key);
      if (!markers.has(key)) { const m = marker(ll, cls + ' pop', html, opts); more?.(m); markers.set(key, m); }
    };
    for (const p of data.places) put(p.ll, 'lm', `${ICON.star}<b>${esc(p.name)}</b>`, { anchor: 'top', offset: [0, -14] });
    for (const p of data.pins) put(p.ll, 'note', ICON.note, { anchor: 'bottom' }, (m) => m.setPopup(new maplibregl.Popup({ offset: 40, closeButton: false }).setHTML(`${esc(p.text)}<br><small>${esc(day(p.date))}</small>`)));
    if (data.home) put(data.home, 'home', ICON.home);
    if (riding && gateNow()) put(gateNow(), 'gate', ICON.flag, { anchor: 'bottom-left', offset: [-4, 2] });
    if (mate && tab === 'meet') put(mate.ll, 'pt mate', 'F');
    if (tab === 'meet') spots.forEach((s, i) => put(s.ll, 'pt', 'ABC'[i]));
    if (tab === 'plan' && how === 'points') points.forEach((p, i) => put(p, 'pt', String(i + 1)));
    for (const [key, m] of markers) if (!keep.has(key)) { m.remove(); markers.delete(key); }
    far();
    loaded.then(() => {
      map.getSource('route').setData(shown ? lineOf(shown.item.line) : EMPTY);
      if (shown && fresh) UI.drawOn(map, [['route-c', '#1F1A4D'], ['route', '#7C5CFF']]);
    });
  }
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const lineOf = (line) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: line.map((p) => [p[0], p[1]]) } });
  const topInset = () => parseFloat(getComputedStyle($('haze')).height) || 0;
  function fit(pts) {
    const b = new maplibregl.LngLatBounds();
    pts.forEach((p) => b.extend([p[0], p[1]]));
    const room = window.innerHeight - topInset();
    map.fitBounds(b, { padding: { top: topInset() + 30, left: 34, right: 96, bottom: Math.min((riding ? $('riding').offsetHeight : panel.height()) + 46, room * 0.74) }, duration: 700, maxZoom: 16 });
  }

  /* ---------- where you are, and which way you face ---------- */
  function showHere(moved) {
    if (!here) return;
    const now = Date.now();
    if (!here.marker) {
      here.marker = marker(here.ll, 'me', '<div class="cone"></div>');
      here.marker.getElement().style.zIndex = 5;
      here.glide = UI.glide(here.marker);
    }
    // Readings come about once a second: spend that second moving, so nothing hops.
    const ms = moved ? clamp(now - (here.when || 0), 200, 1100) : 0;
    if (moved) { here.glide(here.ll, now - (here.when || 0) > 4000 ? 0 : ms); here.when = now; }
    const cone = here.marker.getElement().querySelector('.cone');
    cone.style.opacity = facing === null ? 0 : 1;
    if (facing !== null) {
      // Turn the short way round, so passing north doesn't spin it.
      here.turn = (here.turn ?? facing) + L.swing(here.turn ?? facing, facing);
      cone.style.transform = `rotate(${here.turn}deg)`;
    }
    if (!follow) return;
    const zoom = Math.max(map.getZoom(), 15.5), near = Math.abs(zoom - map.getZoom()) < 0.01;
    if (moved && near) map.easeTo({ center: here.ll, duration: ms, easing: (t) => t, offset: [0, riding ? -60 : -110] });
    else if (!moved && !near) map.easeTo({ center: here.ll, zoom, duration: 700, offset: [0, riding ? -60 : -110] });
  }
  function setFollow(on) {
    follow = on;
    $('me').classList.toggle('on', on);
    if (on && here) map.easeTo({ center: here.ll, zoom: Math.max(map.getZoom(), 15.5), duration: 700, offset: [0, riding ? -60 : -110] });
  }
  $('me').onclick = async () => {
    try { await call('watch', { ask: true }); } catch (e) { return toast(e?.message || String(e), true); }
    setFollow(!follow);
    if (follow && !here) toast('Finding you…');
  };
  window.fromApp = (m) => {
    if (m.type === 'here') { here = { ...here, ll: [m.lon, m.lat] }; showHere(true); if (riding) growTrail([m.lon, m.lat], m.acc); }
    if (m.type === 'facing') { facing = m.deg; showHere(); }
    if (m.type === 'ride') showRide(JSON.parse(m.state));
    if (m.type === 'sensors') showSensors(m);
  };

  /* ---------- a route or a ride, in the panel ---------- */
  const panel = UI.panel($('panel'), $('room'), [$('body'), $('detail')]);
  const fold = panel.fold;
  $('grab').onclick = () => fold(!panel.isFolded());

  const stat = (value, label) => `<div><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
  function figures(r, ride) {
    const avg = r.moving ? (r.distance / r.moving) * 3.6 : 0;
    $('stats').className = 'stats';
    $('stats').innerHTML = ride ? stat((r.distance / 1000).toFixed(2), 'km') + stat(clock(r.moving), 'moving') + stat(avg ? one(avg) : '–', 'km/h average')
      : stat((r.distance / 1000).toFixed(2), 'km') + (r.ascent != null ? stat(Math.round(r.ascent) + ' m', 'climb') : '') + stat(r.turns.length, 'turns');
    const more = ride
      ? [r.top ? `Top ${one(r.top * 3.6)} km/h` : '', r.hr ? `Heart ${r.hr.avg} average, ${r.hr.max} highest` : '', r.cad ? `${r.cad} rpm` : '', r.predicted ? `Predicted ${clock(r.predicted)}` : '']
      : [r.green != null ? pc(r.green) + ' green' : '', r.water != null ? pc(r.water) + ' by water' : '', r.quiet != null ? pc(r.quiet) + ' quiet roads' : '', r.rough > LOOSE ? `${sayM(r.rough)} may be gravel` : ''];
    $('more').textContent = more.filter(Boolean).join(' · ');
  }
  const gap = (s) => (Math.abs(s) >= 60 ? clock(Math.round(Math.abs(s))) + ' min' : Math.round(Math.abs(s)) + ' s');
  // The last time you rode the same route, in one line.
  function compared(ride) {
    const same = data.rides.filter((r) => r.date < ride.date && r.moving && Math.abs(r.distance / ride.distance - 1) < 0.12 && L.sameRoute(r.line, ride.line));
    if (!same.length) return '';
    const last = same[0], d = Math.round(ride.moving - last.moving), fastest = same.every((r) => r.moving > ride.moving);
    return `${d === 0 ? 'The same time as' : `${gap(d)} ${d < 0 ? 'faster' : 'slower'} than`} ${day(last.date)}.${fastest && same.length > 1 ? ` Your fastest of ${same.length + 1}.` : ''}`;
  }
  function lapRows(ride) {
    const laps = ride.laps || [];
    $('lapList').innerHTML = laps.length ? '<h3>Laps</h3>' + laps.map((l, i) => {
      const same = laps.filter((x) => x.line === l.line);
      const top = same.length > 1 && l.seconds === Math.min(...same.map((x) => x.seconds));
      return `<div class="${top ? 'best' : ''}"><b>Lap ${i + 1}</b><b>${lapClock(l.seconds)}</b><span>${km(l.distance, 2)} · ${one((l.distance / l.seconds) * 3.6)} km/h</span></div>`;
    }).join('') : '';
  }
  function stretchRows(ride) {
    const rows = (ride.efforts || []).filter((e) => data.stretches.some((s) => s.id === e.id));
    $('stretchList').innerHTML = rows.length ? '<h3>Roads you ride often</h3>' + rows.map((e) => {
      const d = e.was != null ? e.seconds - e.was : null;
      return `<button data-id="${esc(e.id)}" class="${d !== null && d < 0 ? 'best' : ''}"><b>${esc(data.stretches.find((s) => s.id === e.id).name)}</b><b>${lapClock(e.seconds)}</b><span>${d === null ? 'First time' : d < 0 ? `Best by ${gap(d)}` : `${gap(d)} off best`}</span></button>`;
    }).join('') : '';
  }
  $('stretchList').onclick = (e) => {
    const b = e.target.closest('button'), s = b && data.stretches.find((x) => x.id === b.dataset.id);
    if (!s) return;
    fit(s.line);
    toast(`${s.name}: ${km(s.distance)}, ridden ${s.count} times. Best ${lapClock(s.best.seconds)}.`);
  };
  function unsure() { $('del').classList.remove('sure'); }
  function show(item, kind = 'route', zoom = true) {
    const was = shown, changed = (was?.item || null) !== item;
    shown = item ? { item, kind } : null;
    $('detail').hidden = !item;
    $('body').hidden = !!item;
    unsure();
    if (panel.isFolded()) fold(false);
    draw(changed && zoom);
    if (changed && !!was !== !!item) UI.arrive(item ? $('detail') : $('body'), item ? 1 : -1);
    else if (changed && item) UI.arrive($('stats'), results.indexOf(item) < results.indexOf(was?.item) ? -1 : 1);
    if (!item) return;
    const ride = kind === 'ride';
    if (!!was !== !!item) $('detail').scrollTop = 0;
    $('title').textContent = item.name;
    $('results').hidden = !results.includes(item);
    if (!$('results').hidden) {
      const want = results.map((r, i) => `<button data-i="${i}">${'ABC'[i]} · ${km(r.distance)}</button>`).join('');
      if ($('results').dataset.now !== want) { $('results').innerHTML = want; $('results').dataset.now = want; }
      all('button', $('results')).forEach((b) => b.classList.toggle('on', results[+b.dataset.i] === item));
    }
    figures(item, ride);
    const same = ride ? compared(item) : '';
    $('compare').hidden = !same;
    $('compare').textContent = same;
    lapRows(ride ? item : {});
    stretchRows(ride ? item : {});
    $('graphNote').hidden = true;
    graph(ride ? [] : item.line.filter((p) => p.length > 2).map((p) => p[2]), '#CCF31F', 30);
    if (ride) call('load', { name: 'ride-' + item.id }).then((t) => {
      if (shown?.item !== item || !t) return;
      const track = JSON.parse(t), heart = track.map((p) => p[5] || 0);
      const hasHeart = heart.some((v) => v > 0);
      graph(speeds(track).map((v) => v * 3.6), '#74DEF0', 10, 0, hasHeart ? heart : null);
      $('graphNote').hidden = false;
      $('graphNote').textContent = hasHeart ? 'Speed in blue, heart rate in pink' : 'Your speed, start to finish';
    }).catch(() => {});
    $('physics').hidden = ride;
    $('go').hidden = ride;
    $('coach').hidden = !ride;
    $('save').hidden = ride || data.routes.includes(item);
    $('del').hidden = !(ride || data.routes.includes(item));
    if (!ride) { $('vIn').value = one(item.kmh || usual()); predict(); getWind(item.line[0]).then(() => shown?.item === item && predict()); }
    if (zoom) fit(item.line);
  }
  // What a coach would want to know. No places, so it's safe to paste anywhere.
  $('coach').onclick = async () => {
    const r = shown.item, when = new Date(r.date), rows = [];
    rows.push(`Bike ride, ${when.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`);
    rows.push(`${km(r.distance, 2)}, ${clock(r.moving)} moving (${clock(r.elapsed)} in total), average ${one((r.distance / Math.max(r.moving, 1)) * 3.6)} km/h, top ${one((r.top || 0) * 3.6)} km/h`);
    if (r.hr) rows.push(`Heart rate: average ${r.hr.avg}, highest ${r.hr.max}${r.hr.easy ? `, ${pc(r.hr.under)} of the time at or under ${r.hr.easy}` : ''}`);
    if (r.cad) rows.push(`Cadence while pedalling: average ${r.cad} rpm`);
    (r.laps || []).forEach((l, i) => rows.push(`Lap ${i + 1}: ${lapClock(l.seconds)} for ${km(l.distance, 2)} (${one((l.distance / l.seconds) * 3.6)} km/h)`));
    const same = compared(r);
    if (same) rows.push(`Same route: ${same}`);
    try { await call('copy', { text: rows.join('\n') }); toast('Copied. Paste it into your Coach chat.'); } catch (e) { toast("Couldn't copy that.", true); }
  };
  // `least` stops small wobbles looking like mountains.
  function graph(values, fill, least, floor, over) {
    $('profile').style.display = values.length > 1 ? '' : 'none';
    if (values.length < 2) return;
    const step = Math.max(1, Math.floor(values.length / 300));
    const trace = (list, lo, span, top, tall) => list.filter((_, i) => i % step === 0).map((v, i, a) => `${((i / Math.max(a.length - 1, 1)) * 300).toFixed(1)},${(top + tall - ((Math.max(v, lo) - lo) / span) * tall).toFixed(1)}`);
    const lo = floor ?? Math.min(...values), pts = trace(values, lo, Math.max(Math.max(...values) - lo, least), 4, 42);
    let html = `<polygon points="0,50 ${pts.join(' ')} 300,50" fill="${fill}" stroke="none"/><polyline points="${pts.join(' ')}" vector-effect="non-scaling-stroke"/>`;
    if (over) { let last = over.find((v) => v > 0); const clean = over.map((v) => (v > 0 ? (last = v) : last)), low = Math.min(...clean); html += `<polyline points="${trace(clean, low, Math.max(Math.max(...clean) - low, 30), 4, 42).join(' ')}" stroke="#F05BB2" stroke-width="3" vector-effect="non-scaling-stroke"/>`; }
    $('profile').innerHTML = html;
  }
  function predict() {
    const r = shown.item, v = clamp(num($('vIn').value) || usual(), 8, 45);
    r.predicted = secondsAt(r.line, v);
    $('tIn').value = Math.round(r.predicted / 60);
    windNote();
  }
  function windNote() {
    const from = wind && ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(wind.from / 45) % 8];
    $('windNote').textContent = `Your flat-road speed, then adjusted for hills${wind ? ` and a ${Math.round(wind.speed * 3.6)} km/h wind from the ${from}` : ''}. Stops not counted.`;
  }
  $('vIn').onchange = () => {
    const v = clamp(num($('vIn').value) || usual(), 8, 45);
    $('vIn').value = one(v);
    shown.item.kmh = v;
    predict();
  };
  $('tIn').onchange = () => {
    const min = num($('tIn').value), r = shown.item;
    if (!(min > 0)) return predict();
    const v = L.paceFor(r.line, min * 60, mass(), wind) * 3.6;
    if (v > 45) toast('That would need over 45 km/h.', true);
    else if (v < 8) toast("That works out under 8 km/h.", true);
    else { r.kmh = v; $('vIn').value = one(v); }
    predict();
  };
  $('results').onclick = (e) => { const b = e.target.closest('button'); if (b) show(results[+b.dataset.i]); };
  $('drop').onclick = () => show(null);
  $('save').onclick = () => { shown.item.id = id(); data.routes.unshift(shown.item); save(); show(shown.item, 'route', false); toast('Saved.'); };
  $('del').onclick = () => {
    // Two taps, so one stray tap can't delete anything.
    if (!$('del').classList.contains('sure')) { $('del').classList.add('sure'); setTimeout(unsure, 4000); return; }
    const { item, kind } = shown;
    const list = kind === 'ride' ? data.rides : data.routes;
    list.splice(list.indexOf(item), 1);
    if (kind === 'ride') { call('delete', { name: 'ride-' + item.id }); data.gone.push(item.id); }
    save();
    show(null);
    lists();
    toast('Deleted.');
  };
  const share = (more) => call('share', more).catch((e) => toast("Couldn't share that.", true));
  $('gpx').onclick = async () => {
    const { item, kind } = shown;
    let line = item.line;
    if (kind === 'ride') {
      try { line = JSON.parse(await call('load', { name: 'ride-' + item.id })); } catch (e) { /* the simplified line still works */ }
    }
    share({ name: item.name.replace(/[^\w -]/g, '') + '.gpx', text: L.gpx({ name: item.name, line }) });
  };

  /* ---------- planning ---------- */
  function needHome() {
    if (data.home) return data.home;
    openSettings();
    throw new Error('Set your home first.');
  }
  function setStart(s) {
    start = s;
    $('from').hidden = !s;
    if (s) $('from').querySelector('span').textContent = 'From ' + s.name;
  }
  $('fromX').onclick = () => setStart(null);

  function pairUp(box, slider, lo, hi, places) {
    const paint = () => slider.style.setProperty('--at', ((slider.value - slider.min) / (slider.max - slider.min)) * 100 + '%');
    slider.oninput = () => { box.value = slider.value; paint(); };
    paint();
    box.onfocus = () => setTimeout(() => box.select(), 0);
    box.onchange = () => {
      const v = clamp(num(box.value) || +slider.value, lo, hi);
      box.value = +v.toFixed(places);
      slider.value = v;
      paint();
    };
  }
  pairUp($('kmIn'), $('km'), 2, 100, 2);
  pairUp($('minIn'), $('min'), 15, 240, 0);
  seg('hills'); seg('scene'); seg('zone', () => zoneText());
  // UT1 is about 30% more effort than UT2, which is roughly 10% more speed on a bike.
  const zoneKmh = () => usual() * (picked('zone') === 'ut1' ? 1.1 : 1);
  const zoneText = () => ($('zoneW').textContent = one(zoneKmh()) + ' km/h');

  /* Be home by a time: the loop gets the time that's left, less what you usually lose at lights. */
  let by = 'km';
  seg('by', (v) => { by = v; all('[data-by]').forEach((el) => (el.hidden = el.dataset.by !== v)); if (v === 'clock') homeTime(); });
  const stops = () => {
    const r = data.rides.filter((x) => x.distance >= 3000 && x.moving > 0 && x.elapsed > 0).slice(0, 5);
    return r.length ? clamp(r.reduce((s, x) => s + x.elapsed, 0) / r.reduce((s, x) => s + x.moving, 0), 1.03, 1.3) : 1.1;
  };
  function homeTime() {
    if (!$('backIn').value) {
      const t = new Date(Math.ceil((Date.now() + 75 * 60000) / 900000) * 900000);
      $('backIn').value = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    }
    const [h, m] = $('backIn').value.split(':').map(Number), t = new Date();
    t.setHours(h, m, 0, 0);
    const left = (t - Date.now()) / 1000, riding = left / stops();
    $('backNote').innerHTML = left <= 0 ? 'That time has passed.' : riding < 600 ? 'Too soon for a loop.' : `About <b>${Math.min(100, Math.round((riding * usual()) / 3600))} km</b> if you leave now, with ${Math.round((left - riding) / 60)} min for stops.`;
    return riding;
  }
  $('backIn').onchange = homeTime;
  setInterval(() => { if (how === 'loop' && by === 'clock' && !shown && !riding) homeTime(); }, 20000);

  $('find').onclick = () => task($('find'), 'Finding loops…', async (say) => {
    document.body.classList.add('looking');
    try { await findLoops(say); } finally { document.body.classList.remove('looking'); }
  });
  async function findLoops(say) {
    document.activeElement?.blur();
    const train = how === 'train', clockwise = how === 'loop' && by === 'clock', timed = train || clockwise;
    const from = start ? start.ll : needHome();
    const kmh = train ? zoneKmh() : usual();
    const want = { scene: picked('scene'), hills: train ? 'flat' : picked('hills'), steady: train };
    if (timed) {
      want.seconds = train ? num($('minIn').value) * 60 : homeTime();
      if (!(want.seconds >= 600)) throw new Error(want.seconds > 0 ? "That's too soon for a loop. Pick a later time." : 'That time has passed. Pick a later one.');
      await getWind(from);
      want.distance = Math.min(100000, (want.seconds * kmh) / 3.6);
    } else want.distance = num($('kmIn').value) * 1000;

    const found = [];
    let failed = null;
    const attempt = async (tries) => {
      const batch = await Promise.allSettled(tries.map(async (t) => {
        const r = await ask([from], { ...t, length: Math.round(clamp(t.length, 500, 100000)) }, 'Loop');
        r.ask = t;
        if (timed) { r.seconds = secondsAt(r.line, kmh); if (train) { r.kmh = kmh; r.easy = picked('zone') === 'ut2'; } }
        return r;
      }));
      const ok = batch.filter((b) => b.status === 'fulfilled').map((b) => b.value);
      failed = batch.find((b) => b.status === 'rejected')?.reason || failed;
      found.push(...ok);
      return ok;
    };
    // The service only aims roughly at a length. Ask for the same loops again, corrected, to close in on the target.
    const fix = (r) => ({ ...r.ask, length: r.ask.length * clamp(timed ? want.seconds / r.seconds : want.distance / r.distance, 0.5, 2) });
    const first = await attempt([3, 4, 5, 3].map((points) => ({ length: want.distance, points, seed: Math.floor(Math.random() * 90000) })));
    if (!first.length) throw failed || new Error('No loops found.');
    const second = await attempt(first.map(fix));
    say('Keeping off gravel…');
    await attempt(L.best(second.length ? second : first, want).map(fix));
    // The router now knows the loose patches near here, so asking again goes round them.
    const near = (r) => Math.abs((timed ? r.seconds / want.seconds : r.distance / want.distance) - 1) < 0.15;
    for (let i = 0; i < 3 && found.filter((r) => r.rough <= LOOSE && near(r)).length < 2; i++) await attempt(L.best(found, want).slice(0, 2).map(fix));
    const clean = found.filter((r) => r.rough <= LOOSE);
    save();
    if (!clean.length) throw new Error("Every loop I found had some gravel. Try another distance, or search again.");
    say('Checking the scenery…');

    try { for (const r of clean) await scenery(r); } catch (e) { clean.forEach((r) => { delete r.green; delete r.water; }); if (want.scene !== 'any') toast("Couldn't check scenery, so these ignore it.", true); }
    if (tab !== 'plan') openTab('plan');
    results = L.best(clean, want);
    results.forEach((r, i) => { r.name = train ? `${Math.round(want.seconds / 60)} min ${picked('zone').toUpperCase()} loop ${'ABC'[i]}` : clockwise ? `Back by ${$('backIn').value}, loop ${'ABC'[i]}` : `${+(r.distance / 1000).toFixed(1)} km loop ${'ABC'[i]}`; delete r.ask; });
    show(results[0]);
  }

  async function through(list, homeBothEnds, name) {
    let coords = list.map((p) => [p[0], p[1]]);
    if (homeBothEnds) { const home = needHome(); coords = [home, ...coords, home]; }
    if (coords.length < 2) throw new Error('Add at least two places, or start at home.');
    const route = await directions(coords, name);
    save();
    try { await scenery(route); } catch (e) { /* the route is still good without it */ }
    if (tab !== 'plan') openTab('plan');
    show(route);
    warnRough(route);
  }
  const countPoints = () => ($('ptCount').textContent = points.length ? `${points.length} place${points.length > 1 ? 's' : ''}` : '');
  $('undo').onclick = () => { points.pop(); countPoints(); draw(); };
  $('clearPts').onclick = () => { points = []; countPoints(); draw(); };
  $('ptGo').onclick = () => task($('ptGo'), 'Routing…', async () => {
    if (!points.length) throw new Error('Tap the map to add a place first.');
    await through(points, $('ptHome').checked, 'My route');
  });

  let stroke = [], finger = null;
  function sketching(on) {
    finger = null;
    $('pad').hidden = !on;
    $('pad').innerHTML = '<svg><polyline stroke="#F05BB2" style="stroke-width:7"/></svg>';
    UI.slide($('panel'), !on);
    $('side').hidden = on;
    toast(on ? 'Draw your route with one finger.' : '', false, on);
  }
  $('drawGo').onclick = () => { try { if ($('drawHome').checked) needHome(); sketching(true); } catch (e) { toast(e.message, true); } };
  $('pad').addEventListener('pointerdown', (e) => { if (finger !== null) return; finger = e.pointerId; stroke = [[e.clientX, e.clientY]]; $('pad').setPointerCapture(finger); });
  $('pad').addEventListener('pointermove', (e) => {
    if (e.pointerId !== finger) return;
    stroke.push([e.clientX, e.clientY]);
    $('pad').querySelector('polyline').setAttribute('points', stroke.map((p) => p.join(',')).join(' '));
  });
  $('pad').addEventListener('pointercancel', () => sketching(false));
  $('pad').addEventListener('pointerup', (e) => {
    if (e.pointerId !== finger) return;
    const line = stroke.map((p) => { const ll = map.unproject(p); return [ll.lng, ll.lat]; });
    sketching(false);
    const home = $('drawHome').checked;
    const pts = L.waypoints(line, home ? 14 : 16);
    if (pts.length < 2) return toast('That was too short. Try a longer line.', true);
    task($('drawGo'), 'Snapping to roads…', () => through(pts, home, 'Sketched route'));
  });

  /* ---------- meeting a friend ---------- */
  function hitList(box, hits, choose) {
    box.innerHTML = hits.length ? hits.map((h, i) => `<button class="item" data-i="${i}">${esc(h.label)}</button>`).join('') : '<p>No matches. Try tapping the map instead.</p>';
    box.onclick = (e) => { const b = e.target.closest('.item'); if (b) { box.innerHTML = ''; choose(hits[+b.dataset.i]); } };
  }
  function setMate(p) {
    mate = { ll: p.ll, label: p.label };
    spots = [];
    $('spots').innerHTML = '';
    $('friend').value = p.label;
    draw();
    fit([p.ll, ...(data.home ? [data.home] : [])]);
  }
  $('friendGo').onclick = () => task($('friendGo'), '…', async () => {
    document.activeElement?.blur();
    const hits = await findPlace($('friend').value);
    if (hits.length === 1) { $('friendHits').innerHTML = ''; setMate(hits[0]); } else hitList($('friendHits'), hits, setMate);
  });
  $('friendMap').onclick = () => tapFor('Tap where your friend starts.', (ll) => setMate({ ll, label: 'Spot on the map' }));

  const KINDS = { cafe: 'Cafe', park: 'Park', railway: 'Station' };
  const poi = (vt) => {
    const l = vt.layers.poi, out = [];
    for (let i = 0; l && i < l.length; i++) {
      const f = l.feature(i), p = f.properties;
      if (!p.name || !KINDS[p.class]) continue;
      const g = f.loadGeometry()[0][0];
      out.push({ name: p.name, kind: KINDS[p.class], x: g.x / l.extent, y: g.y / l.extent });
    }
    return out;
  };
  $('fair').onclick = () => task($('fair'), 'Comparing rides…', async () => {
    const home = needHome();
    if (!mate) throw new Error('Add where your friend starts first.');
    // Look around the halfway point of the ride between you, not the straight line.
    const between = await ask([home, mate.ll], null, '');
    const cum = L.along(between.line), mid = L.pointAt(between.line, cum, cum[cum.length - 1] / 2);
    const [X, Y] = toTile(mid, 14).map(Math.floor);
    const spotsNear = [];
    await Promise.all([-1, 0, 1].flatMap((dx) => [-1, 0, 1].map(async (dy) => {
      for (const p of await tile(14, X + dx, Y + dy, poi)) {
        const n = Math.PI * (1 - (2 * (Y + dy + p.y)) / 16384);
        spotsNear.push({ name: p.name, kind: p.kind, ll: [((X + dx + p.x) / 16384) * 360 - 180, (Math.atan(Math.sinh(n)) * 180) / Math.PI] });
      }
    })));
    for (const p of data.places) spotsNear.push({ name: p.name, kind: 'Landmark', ll: p.ll });
    const seen = new Set();
    const list = spotsNear.map((s) => ({ ...s, d: L.metres(mid, s.ll) })).filter((s) => s.d < 2500).sort((a, b) => a.d - b.d)
      .filter((s) => !seen.has(s.name) && seen.add(s.name)).slice(0, 25);
    if (!list.length) throw new Error('No cafes, parks or stations near halfway.');
    const m = await ors('/openrouteservice/v2/matrix/cycling-road', {
      locations: [home, mate.ll, ...list.map((s) => s.ll)], sources: [0, 1], destinations: list.map((_, i) => i + 2), metrics: ['duration'],
    });
    spots = [];
    const ranked = list.map((s, i) => ({ ...s, you: m.durations[0][i], them: m.durations[1][i] })).filter((s) => s.you != null && s.them != null)
      .sort((a, b) => Math.max(a.you, a.them) + 1.5 * Math.abs(a.you - a.them) - Math.max(b.you, b.them) - 1.5 * Math.abs(b.you - b.them));
    for (const s of ranked) { if (spots.length < 3 && spots.every((o) => L.metres(o.ll, s.ll) > 300)) spots.push(s); }
    if (!spots.length) throw new Error("Couldn't find a spot you can both ride to.");
    $('spots').innerHTML = spots.map((s, i) => `<div class="spot"><b>${'ABC'[i]} · ${esc(s.name)}</b><small>${s.kind} · you ${Math.round(s.you / 60)} min, friend ${Math.round(s.them / 60)} min</small><div class="row"><button class="mini go" data-a="ride" data-i="${i}">Ride there</button><button class="mini" data-a="loop" data-i="${i}">Loop from it</button><button class="mini" data-a="share" data-i="${i}">Share</button></div></div>`).join('');
    draw();
    fit([home, mate.ll, ...spots.map((s) => s.ll)]);
  });
  $('spots').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const s = spots[+b.dataset.i];
    if (b.dataset.a === 'ride') task(b, 'Routing…', async () => { const r = await directions([needHome(), s.ll], 'To ' + s.name); show(r); warnRough(r); });
    if (b.dataset.a === 'loop') { setStart(s); openTab('plan'); openHow('loop'); }
    if (b.dataset.a === 'share') share({ text: `Meet at ${s.name}? About ${Math.round(s.them / 60)} min ride for you, ${Math.round(s.you / 60)} for me. https://maps.apple.com/?ll=${s.ll[1].toFixed(5)},${s.ll[0].toFixed(5)}&q=${encodeURIComponent(s.name)}` });
  };

  /* ---------- riding ---------- */
  async function startRide(route) {
    if (tapping) { tapping = null; toast(''); }
    const turns = route && L.markKnown(route.turns, route.line, data.rides);
    const easy = (route?.easy && data.me.easy) || null;
    await call('rideStart', { route: route ? JSON.stringify({ line: route.line, turns }) : null, extra: JSON.stringify({ stretches: data.stretches.map(({ id, name, line, best }) => ({ id, name, line, best })), easy }) });
    data.riding = { name: route?.name || 'Ride', predicted: route ? secondsAt(route.line, route.kmh || usual()) : null, easy: route?.easy || false, line: route?.line || null, at: Date.now(), gates: [] };
    save();
    shown = route ? { item: route, kind: 'route' } : null;
    rideScreen(true);
    draw();
    setFollow(true);
    const quiet = turns ? turns.filter((t) => t.known).length : 0;
    if (quiet) toast(`${quiet} turn${quiet > 1 ? 's' : ''} you know won't buzz. ${turns.filter((t) => t.buzz).length} will.`);
  }
  const change = (what) => call('rideChange', { data: JSON.stringify(what) });
  $('goHome').onclick = () => task($('goHome'), 'Finding a way…', async () => {
    if (!data.home) throw new Error('Set your home in settings after this ride.');
    if (!here) throw new Error('Still finding you. Try again in a moment.');
    const r = await directions([here.ll, data.home], 'Home');
    const turns = L.markKnown(r.turns, r.line, data.rides);
    await change({ route: { line: r.line, turns } });
    data.riding.line = r.line;
    data.riding.predicted = null;
    save();
    shown = { item: r, kind: 'route' };
    rideText();
    navCard(true);
    draw(true);
    setFollow(true);
    const s = secondsAt(r.line, usual());
    toast(`${km(r.distance)} home, about ${Math.round(s / 60)} min.${r.rough > LOOSE ? ` ${sayM(r.rough)} may be gravel.` : ''}`);
  });
  $('easyGo').onclick = async () => {
    const on = !$('easyGo').classList.contains('on');
    try { await change({ easy: on ? data.me.easy : null }); } catch (e) { return toast(e?.message || String(e), true); }
    $('easyGo').classList.toggle('on', on);
    toast(on ? `One long rumble means you're over ${data.me.easy}.` : 'Easy limit off.');
  };
  // Up to five numbers share a row. More than that wrap at four.
  function columns() {
    const n = all('.nums > div').filter((d) => !d.hidden).length;
    $('riding').style.setProperty('--cols', n <= 5 ? n : 4);
  }
  function navCard(on) {
    document.body.classList.toggle('following', on);
    UI.slide($('nav'), on, -1.6);
  }
  function rideText() {
    const line = !!data.riding?.line;
    $('rLeftBox').hidden = !line;
    columns();
    $('rNote').innerHTML = line ? '<b>1 buzz</b> right, <b>2</b> left, <b>5</b> off route. No buzz: carry on.' + (data.riding.easy && data.me.easy ? ' <b>Long rumble</b>: ease off.' : '') : '';
  }
  function rideScreen(on) {
    riding = on;
    UI.slide($('panel'), !on);
    if (!on) setTimeout(() => panel.settle(), 0);
    $('gear').hidden = on;
    UI.slide($('riding'), on);
    navCard(!!(on && data.riding?.line));
    askingLap = false;
    lap = null;
    trail = [];
    trailAt = 0;
    tip = null;
    paintTrail();
    if (on) {
      rideText();
      $('easyGo').classList.remove('on');
      $('finish').textContent = 'Finish ride';
      showRide({ ridden: 0, moving: 0, speed: 0, left: data.riding?.line ? L.length(data.riding.line) : null, route: !!data.riding?.line, joined: false });
    }
  }
  const ARROW = {
    left: 'M19 20v-6a4 4 0 0 0-4-4H5m5-5-5 5 5 5', right: 'M5 20v-6a4 4 0 0 1 4-4h10m-5-5 5 5-5 5',
    straight: 'M12 21V4m-6 6 6-6 6 6', uturn: 'M18 20v-9a5 5 0 0 0-10 0v8m-4-4 4 4 4-4', off: 'M12 4v9m0 5v.5', done: 'm5 12 5 5 9-10',
  };
  function showRide(s) {
    if (!riding) return;
    $('rKm').textContent = (s.ridden / 1000).toFixed(2);
    $('rTime').textContent = clock(s.moving);
    $('rSpeed').textContent = (Math.max(0, s.speed) * 3.6).toFixed(0);
    $('rMoving').textContent = s.paused ? 'paused' : 'moving';
    $('riding').classList.toggle('paused', !!s.paused);
    lap = s.lap || null;
    ghost = s.ghost || null;
    $('rHrBox').hidden = s.hr == null;
    $('rHr').textContent = s.hr ?? '';
    $('rCadBox').hidden = s.cad == null;
    $('rCad').textContent = s.cad ?? '';
    columns();
    $('easyGo').hidden = s.hr == null || !data.me.easy;
    $('easyGo').classList.toggle('on', !!s.easy);
    showLap();
    $('rAvg').textContent = s.moving > 20 ? one((s.ridden / s.moving) * 3.6) : '–';
    if (s.left !== null) $('rLeft').textContent = (s.left / 1000).toFixed(1);
    if (!s.route) return;
    const { icon, big, small } = s.say || Nav.say(s);
    $('nav').classList.toggle('off', !!s.off && !s.finished);
    $('navArrow').firstElementChild.setAttribute('d', ARROW[icon]);
    $('navIn').textContent = big;
    $('navName').textContent = small;
  }
  /* ---------- where you've been on this ride ---------- */
  let trail = [], trailAt = 0, tip = null;
  const paintTrail = () => loaded.then(() => map.getSource('trail').setData(trail.length > 1 ? lineOf(trail) : EMPTY));
  const readings = (text) => text.trim().split('\n').map((l) => l.split(',').map(Number)).filter((p) => p.length >= 5 && p.every(Number.isFinite));
  function growTrail(ll, acc) {
    const gap = Date.now() - trailAt;
    trailAt = Date.now();
    // The page sleeps while the phone is locked, so catch up from the recording.
    if (gap > 4000) return loadTrail();
    // One reading behind, because the dot is still gliding towards the newest one.
    const p = tip;
    tip = acc > 30 ? null : ll;
    if (!p || (trail.length && L.metres(trail[trail.length - 1], p) < 5)) return;
    trail.push(p);
    paintTrail();
  }
  async function loadTrail() {
    try {
      const line = [];
      for (const p of readings(await call('rideRecorded'))) if (p[4] <= 30 && (!line.length || L.metres(line[line.length - 1], p) >= 5)) line.push([p[0], p[1]]);
      if (!riding) return;
      trail = L.simplify(line, 2);
      paintTrail();
    } catch (e) { /* it keeps growing from here */ }
  }

  /* ---------- timed laps ---------- */
  const lapClock = (s) => { const n = Math.max(0, Math.round(s)); return clock(n); };
  let lap = null, askingLap = false, ghost = null;
  const level = (d) => (Math.round(d) === 0 ? 'Level' : `${gap(d)} ${d < 0 ? 'ahead' : 'behind'}`);
  const gateNow = () => data.riding?.gates?.at(-1)?.ll || null;
  function showLap() {
    const on = !!gateNow();
    $('lapSet').hidden = on;
    $('tools').hidden = askingLap && !on;
    // A road you ride often, against your best time on it.
    $('ghost').hidden = on || askingLap || !ghost;
    if (ghost) {
      $('ghost').classList.toggle('ahead', ghost.delta !== null && ghost.delta < 0);
      $('ghostGap').textContent = ghost.seconds != null ? `${lapClock(ghost.seconds)}${ghost.delta === null ? '' : ghost.delta < 0 ? `, best by ${gap(ghost.delta)}` : `, ${gap(ghost.delta)} off`}` : level(ghost.delta);
      $('ghostName').textContent = ghost.name;
    }
    $('lapWhere').hidden = on || !askingLap;
    $('lapLast').hidden = !data.lastGate;
    $('lapRun').hidden = !on;
    if (!on) return;
    const going = lap?.since != null;
    $('lapTime').textContent = going ? lapClock(Date.now() / 1000 - lap.since) : 'Ready';
    $('lapName').textContent = going ? `Lap ${lap.number}` : 'Cross the line to start';
    $('lapBest').innerHTML = going && ghost ? `<b>${level(ghost.delta)}</b>your best lap` : lap?.last != null ? `Last ${lapClock(lap.last)}<br>Best ${lapClock(lap.best)}` : '';
  }
  setInterval(() => { if (riding && lap?.since != null) showLap(); }, 500);
  const bestLap = (ll) => data.lapBests.find((b) => L.metres(b.ll, ll) < 60) || null;
  async function setGate(ll) {
    try { await change({ gate: ll, best: ll ? bestLap(ll) : null }); } catch (e) { return toast(e?.message || String(e), true); }
    askingLap = false;
    lap = null;
    // Kept with the time, so the laps can be worked out again from the recording.
    (data.riding.gates ||= []).push({ ll, at: Date.now() / 1000 });
    if (ll) data.lastGate = ll;
    save(); showLap(); draw();
  }
  $('lapSet').onclick = () => { askingLap = true; showLap(); };
  $('lapHere').onclick = () => (here ? setGate(here.ll) : toast('Still finding you. Try again in a moment.', true));
  $('lapLast').onclick = () => setGate(data.lastGate);
  $('lapMap').onclick = () => { setFollow(false); tapFor('Tap the road where the lap starts.', (ll) => setGate(ontoRoad(ll))); };
  $('lapStop').onclick = () => {
    if ($('lapStop').textContent !== 'Sure?') { $('lapStop').textContent = 'Sure?'; setTimeout(() => ($('lapStop').textContent = 'Stop'), 4000); return; }
    $('lapStop').textContent = 'Stop';
    setGate(null);
  };
  // A fingertip is wider than a road, so move the tap onto the nearest one.
  function ontoRoad(ll) {
    const at = map.project(ll), box = [[at.x - 26, at.y - 26], [at.x + 26, at.y + 26]];
    let best = null;
    for (const f of map.queryRenderedFeatures(box, { layers: ['major', 'mid', 'minor', 'path'] })) {
      for (const line of f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : []) {
        for (let i = 1; i < line.length; i++) {
          const o = L.offset(ll, line[i - 1], line[i]);
          if (!best || o.d < best.d) best = { d: o.d, ll: [0, 1].map((k) => +(line[i - 1][k] + (line[i][k] - line[i - 1][k]) * o.t).toFixed(6)) };
        }
      }
    }
    return best ? best.ll : ll;
  }

  $('go').onclick = () => task($('go'), 'Starting…', () => startRide(shown.item));
  $('play').onclick = async () => {
    if (busy) return;
    busy = true;
    try { await startRide(null); } catch (e) { toast(e?.message || String(e), true); }
    busy = false;
  };
  $('finish').onclick = () => {
    if ($('finish').textContent !== 'Tap again to finish') { $('finish').textContent = 'Tap again to finish'; setTimeout(() => ($('finish').textContent = 'Finish ride'), 4000); return; }
    call('rideStop').then(keepRide).catch((e) => toast("Couldn't finish: " + (e?.message || e), true));
  };
  // Speed at each point in m/s: the GPS's own reading, or worked out from the distance covered.
  function speeds(track) {
    const raw = track.map((p, i) => (p[4] >= 0 ? p[4] : i ? L.metres(track[i - 1], p) / Math.max(p[3] - track[i - 1][3], 1) : 0));
    // Anything over 90 km/h is a GPS jump. Then take the middle of seven readings, so a blip can't become your top speed.
    raw.forEach((v, i) => { if (v > 25) raw[i] = i ? raw[i - 1] : 0; });
    return raw.map((_, i) => { const w = raw.slice(Math.max(0, i - 3), i + 4).sort((a, b) => a - b); return w[w.length >> 1]; });
  }

  // Turns the phone's recording into a diary entry, then lets the phone forget its copy.
  async function keepRide(text) {
    const pts = readings(text);
    const meta = data.riding || { name: 'Ride' };
    const count = new Nav.Ride(null, { stretches: data.stretches }), gates = [...(meta.gates || [])];
    const keepBest = () => {
      if (!count.gate || !count.fastest) return;
      const old = bestLap(count.gate);
      if (old && old.seconds <= count.fastest.seconds) return;
      if (old) data.lapBests.splice(data.lapBests.indexOf(old), 1);
      data.lapBests.unshift({ ll: count.gate, ...count.fastest });
      data.lapBests.length = Math.min(data.lapBests.length, 10);
    };
    const hearts = [], turnsOver = [];
    let end = null;
    const track = [];
    for (const [lon, lat, ele, t, acc, v = -1, hr = -1, cad = -1] of pts) {
      while (gates.length && t >= gates[0].at) { keepBest(); const g = gates.shift().ll; count.setGate(g, g && bestLap(g)); }
      if (hr > 0) hearts.push(hr);
      if (cad > 0) turnsOver.push(cad);
      const before = count.ridden;
      end = count.fix(lon, lat, acc, v, t);
      if (!track.length || count.ridden > before) track.push([lon, lat, ele, t, v, ...(hr > 0 || cad >= 0 ? [Math.max(hr, 0), Math.max(cad, 0)] : [])]);
    }
    keepBest();
    data.riding = null;
    setFollow(false);
    rideScreen(false);
    if (!end || end.ridden < 100) {
      await call('rideClear');
      save(); show(null);
      return toast('Too short to save.', true);
    }
    const ride = { id: id(), name: `${meta.name}, ${day(pts[0][3] * 1000)}`, date: pts[0][3] * 1000, distance: end.ridden, moving: end.moving, elapsed: end.elapsed, predicted: meta.predicted || null, top: speeds(track).reduce((a, b) => Math.max(a, b), 0), laps: count.laps, line: L.simplify(track, 8).map((p) => [p[0], p[1]]) };
    const mean = (l) => Math.round(l.reduce((a, b) => a + b, 0) / l.length);
    if (hearts.length > 60) ride.hr = { avg: mean(hearts), max: Math.max(...hearts), easy: data.me.easy, under: data.me.easy ? hearts.filter((h) => h <= data.me.easy).length / hearts.length : null };
    if (turnsOver.length > 60) ride.cad = mean(turnsOver);
    ride.efforts = count.efforts.map((e) => { const s = data.stretches.find((x) => x.id === e.id), was = s.best?.seconds ?? null; took(s, e, ride.date); return { id: e.id, seconds: e.seconds, was }; });
    // Keep the phone's copy unless both saves work.
    await call('save', { name: 'ride-' + ride.id, data: JSON.stringify(track) });
    data.rides.unshift(ride);
    await call('save', { data: JSON.stringify(data) });
    await call('rideClear');
    month = new Date(new Date(ride.date).getFullYear(), new Date(ride.date).getMonth(), 1);
    chosen = null;
    zoneText();
    openTab('rides');
    show(ride, 'ride');
    toast('Ride saved.');
    backUp(true);
    learn(ride, track).catch(() => {});
  }

  /* ---------- roads you ride often ---------- */
  function took(s, e, date) {
    s.count = (s.count || 0) + 1;
    if (!s.best || e.seconds < s.best.seconds) s.best = { seconds: e.seconds, trace: e.trace, date };
  }
  // After a ride, look for stretches you've now done three times without stopping. Nothing to set up.
  async function learn(ride, track) {
    const box = (l) => [Math.min(...l.map((p) => p[0])), Math.min(...l.map((p) => p[1])), Math.max(...l.map((p) => p[0])), Math.max(...l.map((p) => p[1]))];
    const a = box(ride.line), others = [];
    for (const r of data.rides.filter((x) => x !== ride).slice(0, 25)) {
      const b = box(r.line);
      if (a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]) continue;
      try { const t = JSON.parse(await call('load', { name: 'ride-' + r.id })); if (t.length > 1) others.push({ r, t }); } catch (e) { /* skip it */ }
    }
    const found = L.findStretches(track, others.map((o) => o.t), data.stretches);
    if (!found.length || data.stretches.length >= 40) return;
    const fresh = [];
    for (const f of found) fresh.push({ id: id(), name: await roadName(f), line: f.line, distance: f.distance, count: 0, best: null });
    // Time the new ones on this ride and the earlier ones, oldest first.
    for (const { r, t } of [...others.reverse(), { r: ride, t: track }]) {
      const go = new Nav.Ride(null, { stretches: fresh });
      for (const p of t) go.fix(p[0], p[1], 8, p[4] ?? -1, p[3]);
      for (const e of go.efforts) { const s = fresh.find((x) => x.id === e.id), was = s.best?.seconds ?? null; took(s, e, r.date); (r.efforts ||= []).push({ id: e.id, seconds: e.seconds, was }); }
    }
    const good = fresh.filter((s) => s.best);
    if (!good.length) return;
    data.stretches.push(...good);
    save();
    if (shown?.item === ride) stretchRows(ride);
    toast(`You ride ${good.map((s) => s.name).slice(0, 2).join(' and ')} a lot, so I'll time ${good.length > 1 ? 'them' : 'it'} from now on.`);
  }
  // Names a stretch after the road it uses most.
  async function roadName(f) {
    const cum = L.along(f.line), total = cum[cum.length - 1], votes = {};
    const loop = total > 1500 && L.metres(f.line[0], f.line[f.line.length - 1]) < 250;
    try {
      for (let i = 1; i < 12; i++) {
        const [X, Y] = toTile(L.pointAt(f.line, cum, (total * i) / 12), 14), names = await tile(14, Math.floor(X), Math.floor(Y), (vt) => {
          const l = vt.layers.transportation_name, out = [];
          for (let k = 0; l && k < l.length; k++) { const t = l.feature(k); if (t.type === 2 && t.properties.name) out.push({ name: t.properties.name, rings: t.loadGeometry(), extent: l.extent }); }
          return out;
        });
        let best = null;
        for (const n of names) for (const ring of n.rings) for (let k = 1; k < ring.length; k++) {
          const p = ring[k - 1], q = ring[k], x = (X % 1) * n.extent, y = (Y % 1) * n.extent, dx = q.x - p.x, dy = q.y - p.y;
          const t = clamp(((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy || 1), 0, 1), d = Math.hypot(x - p.x - t * dx, y - p.y - t * dy);
          if (d < (70 * n.extent) / 4096 && (!best || d < best.d)) best = { d, name: n.name };
        }
        if (best) votes[best.name] = (votes[best.name] || 0) + 1;
      }
    } catch (e) { /* no signal: use the distance */ }
    const top = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    let name = top ? top[0] + (loop ? ' loop' : '') : `${km(f.distance)} ${loop ? 'loop' : 'stretch'}`;
    for (let n = 2; data.stretches.some((s) => s.name === name); n++) name = name.replace(/ \d+$/, '') + ' ' + n;
    return name;
  }

  /* ---------- lists ---------- */
  let showAll = false;
  function lists() {
    $('savedList').innerHTML = data.routes.length ? data.routes.map((r, i) => `<button class="item" data-i="${i}"><b>${esc(r.name)}</b><small>${km(r.distance)}${r.ascent != null ? ` · ${Math.round(r.ascent)} m climb` : ''}</small></button>`).join('') : '<p>No saved routes yet. Find a loop, then tap the bookmark.</p>';
    calendar();
    const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sum = (l) => l.reduce((s, r) => s + r.distance, 0);
    $('totals').innerHTML = `<div><b>${km(sum(data.rides.filter((r) => r.date >= monday)))}</b>this week</div><div><b>${km(sum(data.rides))}</b>in ${data.rides.length} ride${data.rides.length === 1 ? '' : 's'}</div>`;
    $('allRides').textContent = showAll ? 'Hide rides' : 'Show all on map';
    $('allRides').classList.toggle('on', showAll);
    loaded.then(() => map.getSource('rides').setData(showAll ? { type: 'FeatureCollection', features: data.rides.map((r) => lineOf(r.line)) } : EMPTY));
  }
  $('savedList').onclick = (e) => { const b = e.target.closest('.item'); if (b) show(data.routes[+b.dataset.i]); };
  /* The diary's calendar: a month at a time, with each day's distance on it. */
  let month = new Date(new Date().getFullYear(), new Date().getMonth(), 1), chosen = null;
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  function calendar() {
    const y = month.getFullYear(), m = month.getMonth();
    const inMonth = data.rides.filter((r) => { const d = new Date(r.date); return d.getFullYear() === y && d.getMonth() === m; });
    $('monthName').textContent = month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    const now = new Date();
    $('after').disabled = y === now.getFullYear() && m === now.getMonth();
    let html = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<i>${d}</i>`).join('') + '<u></u>'.repeat((month.getDay() + 6) % 7);
    for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
      const date = new Date(y, m, d), rides = inMonth.filter((r) => sameDay(r.date, date));
      const far = rides.reduce((s, r) => s + r.distance, 0) / 1000;
      const cls = [rides.length ? 'rode' : '', sameDay(date, now) ? 'today' : '', chosen && sameDay(date, chosen) ? 'on' : ''].join(' ');
      html += rides.length ? `<button class="${cls}" data-d="${d}" aria-label="${d}, ${far.toFixed(1)} km">${d}<small>${far < 10 ? far.toFixed(1) : Math.round(far)}</small></button>` : `<span class="${cls}">${d}</span>`;
    }
    $('calendar').innerHTML = html;
    const list = chosen ? inMonth.filter((r) => sameDay(r.date, chosen)) : inMonth;
    $('rideList').innerHTML = list.length
      ? list.map((r) => `<button class="item" data-id="${esc(r.id)}"><b>${esc(r.name)}</b><small>${km(r.distance)} · ${clock(r.moving)}${r.moving ? ` · ${one((r.distance / r.moving) * 3.6)} km/h` : ''}</small></button>`).join('')
      : `<p>${data.rides.length ? 'No rides this month.' : 'No rides yet. Tap the play button to record one.'}</p>`;
  }
  const turnMonth = (by) => { month = new Date(month.getFullYear(), month.getMonth() + by, 1); chosen = null; calendar(); UI.arrive($('calendar'), by); };
  $('before').onclick = () => turnMonth(-1);
  $('after').onclick = () => turnMonth(1);
  $('calendar').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const date = new Date(month.getFullYear(), month.getMonth(), +b.dataset.d);
    const rides = data.rides.filter((r) => sameDay(r.date, date));
    // One ride opens straight away. Several are listed, and a second tap shows the month again.
    if (rides.length === 1) return show(rides[0], 'ride');
    chosen = chosen && sameDay(chosen, date) ? null : date;
    calendar();
  };
  $('rideList').onclick = (e) => { const b = e.target.closest('.item'); if (b) show(data.rides.find((r) => r.id === b.dataset.id), 'ride'); };
  $('allRides').onclick = () => {
    if (!data.rides.length) return toast('No rides yet.');
    showAll = !showAll;
    lists();
    if (showAll) { fold(true); fit(data.rides.flatMap((r) => r.line)); }
  };

  /* ---------- pins ---------- */
  let pinAt = null;
  $('pinGo').onclick = () => tapFor('Tap the exact spot.', (ll) => { pinAt = ll; $('pinText').value = ''; UI.open($('pinBox')); });
  seg('pinKind');
  $('pinX').onclick = () => UI.close($('pinBox'));
  $('pinSave').onclick = () => {
    const text = $('pinText').value.trim();
    if (!text) return $('pinText').focus();
    if (picked('pinKind') === 'place') data.places.push({ name: text, ll: pinAt }); else data.pins.push({ text, ll: pinAt, date: Date.now() });
    save(); draw();
    UI.close($('pinBox'));
    toast('Pinned.');
  };

  /* ---------- moving around the app ---------- */
  function tapFor(text, then) { tapping = then; fold(true); toast(text, false, true); }
  map.on('click', (e) => {
    const ll = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
    if (tapping) { const go = tapping; tapping = null; toast(''); if (!riding) fold(false); go(ll); return; }
    if (tab === 'plan' && how === 'points' && !shown && !riding) {
      if (points.length >= 40) return toast("That's the most places for one route.", true);
      points.push(ll); countPoints(); draw();
    }
  });
  const HOWS = ['loop', 'train', 'sketch', 'points'], TABS = ['plan', 'meet', 'saved', 'rides'];
  function openHow(v) {
    const side = Math.sign(HOWS.indexOf(v) - HOWS.indexOf(how));
    how = v;
    all('button', $('how')).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    all('[data-how]').forEach((el) => (el.hidden = !el.dataset.how.split(' ').includes(v)));
    if (side) all('[data-tab=plan] > [data-how]').forEach((el) => !el.hidden && UI.arrive(el, side));
    if (v === 'loop' && by === 'clock') homeTime();
    draw();
  }
  $('how').onclick = (e) => { const b = e.target.closest('button'); if (b) openHow(b.dataset.v); };
  function openTab(t) {
    const side = Math.sign(TABS.indexOf(t) - TABS.indexOf(tab));
    tab = t;
    if (tapping) { tapping = null; toast(''); }
    all('button', $('dock')).forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    all('[data-tab]').forEach((el) => (el.hidden = el.dataset.tab !== t));
    lists();
    $('body').scrollTop = 0;
    show(null);
    if (side) UI.arrive(document.querySelector(`[data-tab=${t}]`), side);
  }
  $('dock').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b?.dataset.t) return;
    // Tapping the tab you're on tucks the panel away.
    if (b.dataset.t === tab && !shown) return fold(!panel.isFolded());
    openTab(b.dataset.t);
  };
  // Lift the panel above the keyboard.
  const keyboard = () => {
    const v = window.visualViewport, kb = Math.max(0, window.innerHeight - v.height - v.offsetTop);
    document.documentElement.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px');
    if (kb <= 80) window.scrollTo(0, 0);
  };
  window.visualViewport?.addEventListener('resize', keyboard);

  /* ---------- settings ---------- */
  function state(el, text, kind) { $(el).textContent = text; $(el).className = 'state ' + (kind || ''); }
  function settingsText() {
    if (!data.key) state('keyState', 'No key yet. Get a free one at openrouteservice.org.');
    else if (data.keyOk) state('keyState', '✓ Key works', 'ok');
    else state('keyState', 'Not checked yet. Tap Check.');
    if (data.home) state('homeState', `✓ Home set${data.homeName ? ': ' + data.homeName : ''}`, 'ok'); else state('homeState', 'Home is not set yet.');
    const l = learnt();
    $('kmh').placeholder = one(l?.kmh || START_KMH);
    $('speedNote').textContent = data.me.kmh ? 'Using the speed you typed. Clear it to learn from your rides.'
      : l ? `Learnt from your last ${l.rides > 1 ? l.rides + ' rides' : 'ride'}. Type a speed to override it.`
      : `Starts at ${START_KMH} km/h, then learns from your rides.`;
  }
  function openSettings() {
    $('key').value = data.key;
    for (const k of ['kg', 'bike', 'kmh', 'easy']) $(k).value = data.me[k] ?? '';
    $('hits').innerHTML = '';
    settingsText();
    UI.open($('settings'));
    document.activeElement?.blur();
    // First time: go straight to what's missing.
    $('settings').scrollTop = data.home && !data.key ? 9999 : 0;
    call('sensors', { do: 'state' }).then(showSensors).catch(() => {});
    call('backupState').then((s) => { folder = s; backText(); }).catch(() => {});
  }
  function shutSettings() {
    UI.close($('settings'));
    call('sensors', { do: 'stop' }).catch(() => {});
  }

  /* ---------- heart rate and cadence sensors ---------- */
  function showSensors(m) {
    if (!$('settings').open) return;
    const html = m.list.map((s) => `<div class="sensor"><div><b>${esc(s.name)}</b><span class="${s.on ? 'ok' : ''}">${s.saved ? (s.on ? `Connected${s.value != null ? ` · ${s.value} ${s.kind === 'heart' ? 'bpm' : 'rpm'}` : ''}` : 'Not nearby. Connects by itself when it wakes up.') : s.kind === 'heart' ? 'Heart rate' : 'Cadence'}</span></div><button class="mini ${s.saved ? '' : 'go'}" data-id="${esc(s.id)}" data-do="${s.saved ? 'forget' : 'add'}">${s.saved ? 'Forget' : 'Use this'}</button></div>`).join('');
    if ($('sensorList').innerHTML !== html) $('sensorList').innerHTML = html;
    $('sensorGo').textContent = m.scanning ? 'Stop looking' : 'Find sensors';
    $('sensorGo').dataset.on = m.scanning ? '1' : '';
    $('sensorState').textContent = m.state === 'denied' ? 'Bluetooth is blocked. Turn it on in Settings > Privacy & Security > Bluetooth > Squiggle.'
      : m.state === 'off' ? 'Bluetooth is off. Turn it on to use sensors.'
      : m.scanning ? 'Looking… Wear your strap, or turn on heart rate sharing on your watch. Spin the crank to wake a cadence sensor.'
      : m.list.length ? '' : 'Works with Bluetooth heart rate straps, watches that share heart rate, and cadence sensors.';
  }
  $('sensorGo').onclick = () => call('sensors', { do: $('sensorGo').dataset.on ? 'stop' : 'scan' }).then(showSensors).catch((e) => toast(e?.message || String(e), true));
  $('sensorList').onclick = (e) => { const b = e.target.closest('button'); if (b) call('sensors', { do: b.dataset.do, id: b.dataset.id }).then(showSensors); };
  async function checkKey() {
    const key = $('key').value.replace(/[\s"']/g, '');
    $('key').value = key;
    if (!key) { data.key = ''; data.keyOk = false; save(); return settingsText(); }
    data.key = key;
    data.keyOk = false;
    state('keyState', 'Checking…');
    try {
      // A tiny real route on public roads in Barnes: proves the key can do the job it's for.
      await ors('/openrouteservice/v2/directions/cycling-road?start=-0.2445,51.4735&end=-0.2490,51.4712', null, key);
      data.keyOk = true;
      settingsText();
    } catch (e) {
      state('keyState', '✗ ' + (e.status === 401 || e.status === 403 ? "That key doesn't work. Copy the whole key again." : e.message), 'bad');
    }
    save();
  }
  $('key').onchange = checkKey;
  $('keyGo').onclick = () => { document.activeElement?.blur(); checkKey(); };
  function setHome(ll, name) {
    data.home = [+ll[0].toFixed(6), +ll[1].toFixed(6)];
    data.homeName = name || '';
    save(); settingsText(); draw();
    map.easeTo({ center: data.home, zoom: 14.5, offset: [0, -110] });
  }
  $('searchGo').onclick = () => task($('searchGo'), '…', async () => {
    document.activeElement?.blur();
    state('homeState', 'Searching…');
    try {
      const hits = await findPlace($('search').value);
      const choose = (h) => { setHome(h.ll, h.label); $('search').value = ''; $('hits').innerHTML = ''; };
      if (hits.length === 1) choose(hits[0]); else { settingsText(); hitList($('hits'), hits, choose); }
    } catch (e) { state('homeState', '✗ ' + e.message, 'bad'); }
  });
  $('search').onkeydown = (e) => { if (e.key === 'Enter') $('searchGo').click(); };
  $('friend').onkeydown = (e) => { if (e.key === 'Enter') $('friendGo').click(); };
  $('homeMap').onclick = () => { shutSettings(); tapFor('Tap your front door on the map.', (ll) => { setHome(ll, 'picked on the map'); toast('Home set.'); }); };
  const LIMITS = { kg: [30, 150], bike: [5, 30], kmh: [8, 45], easy: [80, 210] };
  for (const k of Object.keys(LIMITS)) $(k).onchange = () => { 
    const v = num($(k).value);
    data.me[k] = v ? clamp(v, ...LIMITS[k]) : k === 'kmh' || k === 'easy' ? null : data.me[k];
    $(k).value = data.me[k] ?? '';
    save(); settingsText(); zoneText();
  };
  $('gear').onclick = openSettings;
  $('done').onclick = shutSettings;

  /* ---------- backup ---------- */
  // The key is left out of backups.
  const planner = () => ({ app: 'ride-buzz', home: data.home, homeName: data.homeName, me: data.me, routes: data.routes, rides: data.rides, pins: data.pins, places: data.places, stretches: data.stretches, lapBests: data.lapBests });
  let folder = {}, backTimer, backBad = '';
  function backText() {
    if (!folder.folder) state('backState', 'Choose a folder once, such as one in iCloud Drive. Every ride then saves there by itself.');
    else if (backBad) state('backState', `✗ The last backup didn't work: ${backBad} Choose the folder again.`, 'bad');
    else state('backState', `✓ Saving to ${folder.folder} after every ride${folder.at ? `. Last saved ${day(folder.at * 1000)}, ${new Date(folder.at * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}`, 'ok');
    $('backPick').textContent = folder.folder ? 'Change' : 'Choose folder';
    $('backPick').classList.toggle('go', !folder.folder);
  }
  async function backUp(loud) {
    clearTimeout(backTimer);
    if (!folder.folder) return;
    const gone = data.gone.slice();
    try {
      await call('backupWrite', { data: JSON.stringify(planner()), rides: data.rides.map((r) => r.id), gone });
      backBad = '';
      if (gone.length) { data.gone = data.gone.filter((g) => !gone.includes(g)); call('save', { data: JSON.stringify(data) }).catch(() => {}); }
      folder = await call('backupState');
    } catch (e) {
      backBad = String(e?.message || e).replace(/\.?$/, '.');
      if (loud) toast("Ride saved, but the backup didn't work. Check Backup in settings.", true);
    }
    if ($('settings').open) backText();
  }
  function backUpSoon() { if (folder.folder) { clearTimeout(backTimer); backTimer = setTimeout(backUp, 4000); } }
  $('backPick').onclick = async () => {
    let picked;
    try { picked = await call('backupPick'); } catch (e) { const m = e?.message || String(e); if (!/Cancelled/.test(m)) toast(m, true); return; }
    // Bring back anything already in the folder before writing to it.
    let back = null;
    try {
      const text = await call('backupRead', { have: data.rides.map((r) => r.id) });
      if (text) { const b = JSON.parse(text); back = await merge({ ...b.planner, tracks: b.tracks }); }
    } catch (e) { return toast("There's a backup in that folder, but I couldn't read it. Nothing was changed.", true); }
    folder = picked;
    backBad = '';
    await backUp();
    backText();
    if (!backBad) toast(back && (back.rides || back.routes) ? `Brought back ${back.rides} rides and ${back.routes} routes.` : 'Backed up. It now happens by itself.');
  };
  $('backup').onclick = async () => {
    const tracks = {};
    for (const r of data.rides) { try { tracks[r.id] = JSON.parse(await call('load', { name: 'ride-' + r.id })); } catch (e) { /* keep the rest */ } }
    share({ name: 'squiggle-backup.json', text: JSON.stringify({ ...planner(), tracks }) });
  };
  const okLine = (l) => Array.isArray(l) && l.length > 1 && l.every((p) => Array.isArray(p) && p.every(Number.isFinite));
  // Adds what's in a backup to what's here. Nothing here is replaced.
  async function merge(b) {
    if (b?.app !== 'ride-buzz') throw new Error('not a backup');
    const have = (list, k) => new Set(list.map((x) => JSON.stringify(x[k])));
    const add = (to, from, k, ok) => { const h = have(to, k); const more = (from || []).filter((x) => x && ok(x) && !h.has(JSON.stringify(x[k]))); to.push(...more); return more; };
    const okId = (i) => typeof i === 'string' && /^[a-z0-9]{1,30}$/.test(i);
    const routes = add(data.routes, b.routes, 'line', (r) => okLine(r.line) && typeof r.name === 'string' && Array.isArray(r.turns));
    const rides = add(data.rides, b.rides, 'id', (r) => okLine(r.line) && typeof r.name === 'string' && okId(r.id));
    for (const r of rides) if (okLine(b.tracks?.[r.id])) await call('save', { name: 'ride-' + r.id, data: JSON.stringify(b.tracks[r.id]) });
    data.rides.sort((x, y) => y.date - x.date);
    const okAt = (p) => Array.isArray(p.ll) && p.ll.every(Number.isFinite);
    add(data.pins, b.pins, 'll', okAt);
    add(data.places, b.places, 'll', okAt);
    add(data.lapBests, b.lapBests, 'll', (p) => okAt(p) && okLine(p.trace) && p.seconds > 0);
    if (!data.stretches.length) add(data.stretches, b.stretches, 'id', (s) => okId(s.id) && typeof s.name === 'string' && okLine(s.line) && okLine(s.best?.trace));
    if (!data.home && Array.isArray(b.home) && b.home.every(Number.isFinite)) { data.home = b.home; data.homeName = typeof b.homeName === 'string' ? b.homeName : ''; }
    save(); lists(); draw(); settingsText();
    return { routes: routes.length, rides: rides.length };
  }
  $('restore').onchange = async (e) => {
    const file = e.target.files[0];
    shutSettings();
    try { const n = await merge(JSON.parse(await file.text())); toast(`Brought back ${n.rides} rides and ${n.routes} routes.`); }
    catch (err) { toast("That file isn't a Squiggle backup.", true); }
    e.target.value = '';
  };

  // A light tap under your finger, and the press effect, on everything you can press.
  document.addEventListener('touchstart', () => {}, { passive: true });
  document.addEventListener('click', (e) => { if (native && e.target.closest('button,label.mini,.check')) call('tap').catch(() => {}); }, true);
  all('.seg').forEach(UI.choices);
  all('dialog').forEach((d) => (d.oncancel = (e) => { e.preventDefault(); d.id === 'settings' ? shutSettings() : UI.close(d); }));

  /* ---------- start up ---------- */
  (async () => {
    openHow('loop');
    openTab('plan');
    if (!native) return toast('Open this inside the Squiggle app.', true, true);
    try {
      const stored = await call('load');
      if (stored) { const { me, ...rest } = JSON.parse(stored); Object.assign(data, rest); for (const k of ['kg', 'bike', 'kmh', 'easy']) if (me?.[k]) data.me[k] = me[k]; }
    } catch (e) { return toast("Couldn't read your saved routes. Close the app and open it again.", true, true); }
    // Routes from the first version have no usable turns.
    data.routes.forEach((r) => (r.turns = (r.turns || []).filter((t) => t.dir)));
    try {
      const seed = JSON.parse((await call('seed')) || 'null');
      if (seed && seed.version > data.seeded) {
        data.routes.push(...seed.routes.map((r) => ({ ...r, id: id() })));
        data.places.push(...seed.places);
        data.seeded = seed.version;
        save();
      }
    } catch (e) { /* nothing to add */ }
    call('backupState').then((s) => { folder = s || {}; }).catch(() => {});
    zoneText(); lists(); draw();
    if (data.home) map.jumpTo({ center: data.home, zoom: 13.5 });
    call('watch', { ask: false }).catch(() => {});

    const s = await call('rideState');
    if (s.riding) {
      if (data.riding?.line) shown = { item: { line: data.riding.line }, kind: 'route' };
      rideScreen(true); draw(); setFollow(true);
      if (s.state) showRide(JSON.parse(s.state));
    } else if (s.leftover) {
      // The app closed mid-ride: save what was recorded.
      await keepRide(await call('rideRecorded')).catch((e) => toast("Couldn't recover your last ride.", true));
    } else if (!data.key || !data.home) openSettings();
    else if (!data.keyOk) checkKey();
  })();
})();
