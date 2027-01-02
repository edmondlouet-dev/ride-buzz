(() => {
  const $ = (id) => document.getElementById(id);
  const all = (sel, el = document) => [...el.querySelectorAll(sel)];
  const HEIGIT = 'https://api.heigit.org';
  const native = window.webkit?.messageHandlers?.app;
  const call = (type, more) => native.postMessage({ type, ...more });
  const { esc } = L;

  const data = {
    key: '', keyOk: false, home: null, routes: [], rides: [], pins: [], places: [], seeded: 0, riding: null,
    me: { kg: 75, bike: 9, kmh: null },
  };
  let tab = 'plan', how = 'loop';
  let shown = null;         // { kind: 'route' | 'ride', item }
  let results = [], points = [], start = null, mate = null, spots = [];
  let tapping = null;       // what the next tap on the map is for
  let busy = false, wind = null, riding = false, follow = false, here = null, facing = null;

  /* ---------- saving, messages, small helpers ---------- */
  const save = () => call('save', { data: JSON.stringify(data) }).catch(() => toast("Couldn't save to the phone.", true));
  let toastTimer;
  function toast(text, bad, stay) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = !text;
    t.classList.toggle('bad', !!bad);
    clearTimeout(toastTimer);
    if (!stay) toastTimer = setTimeout(() => (t.hidden = true), bad ? 7000 : 3500);
  }
  const num = (v) => parseFloat(String(v).replace(',', '.'));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const km = (m, d = 1) => (m / 1000).toFixed(d) + ' km';
  const pc = (v) => Math.round(v * 100) + '%';
  const clock = (s) => { const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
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

  async function task(button, label, work) {
    if (busy) return;
    busy = true;
    const old = button.textContent;
    button.textContent = label;
    button.disabled = true;
    try { await work(); } catch (e) { toast(e?.message || String(e), true); }
    busy = false;
    button.textContent = old;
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

  async function directions(coords, options, name) {
    const body = { coordinates: coords, elevation: true, instructions: true, extra_info: ['waytype'] };
    if (options) body.options = options; else body.radiuses = coords.map(() => 600);
    const f = (await ors('/openrouteservice/v2/directions/cycling-road/geojson', body)).features[0];
    const line = f.geometry.coordinates.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6), ...(p.length > 2 ? [Math.round(p[2] * 10) / 10] : [])]);
    return {
      name, line,
      distance: f.properties.summary?.distance ?? L.length(line),
      ascent: f.properties.ascent ?? null,
      overlap: L.overlap(line),
      quiet: L.quiet(line, f.properties.extras?.waytypes?.values),
      turns: L.turns((f.properties.segments || []).flatMap((s) => s.steps || []), line),
    };
  }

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
  let markers = [];
  function draw() {
    markers.forEach((m) => m.remove());
    markers = [];
    for (const p of data.places) markers.push(marker(p.ll, 'lm', `${ICON.star}<b>${esc(p.name)}</b>`, { anchor: 'top', offset: [0, -14] }));
    for (const p of data.pins) {
      const m = marker(p.ll, 'note', ICON.note, { anchor: 'bottom' });
      m.setPopup(new maplibregl.Popup({ offset: 40, closeButton: false }).setHTML(`${esc(p.text)}<br><small>${esc(day(p.date))}</small>`));
      markers.push(m);
    }
    if (data.home) markers.push(marker(data.home, 'home', ICON.home));
    if (riding && gateNow()) markers.push(marker(gateNow(), 'gate', ICON.flag, { anchor: 'bottom-left', offset: [-4, 2] }));
    if (mate && tab === 'meet') markers.push(marker(mate.ll, 'pt mate', 'F'));
    if (tab === 'meet') spots.forEach((s, i) => markers.push(marker(s.ll, 'pt', 'ABC'[i])));
    if (tab === 'plan' && how === 'points') points.forEach((p, i) => markers.push(marker(p, 'pt', String(i + 1))));
    far();
    loaded.then(() => map.getSource('route').setData(shown ? lineOf(shown.item.line) : EMPTY));
  }
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const lineOf = (line) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: line.map((p) => [p[0], p[1]]) } });
  const topInset = () => parseFloat(getComputedStyle($('haze')).height) || 0;
  function fit(pts) {
    const b = new maplibregl.LngLatBounds();
    pts.forEach((p) => b.extend([p[0], p[1]]));
    const room = window.innerHeight - topInset();
    map.fitBounds(b, { padding: { top: topInset() + 30, left: 34, right: 96, bottom: Math.min((riding ? $('riding') : $('panel')).offsetHeight + 46, room * 0.74) }, duration: 500, maxZoom: 16 });
  }

  /* ---------- where you are, and which way you face ---------- */
  function showHere() {
    if (!here) return;
    if (!here.marker) {
      here.marker = marker(here.ll, 'me', '<div class="cone"></div>');
      here.marker.getElement().style.zIndex = 5;
    }
    here.marker.setLngLat(here.ll);
    const cone = here.marker.getElement().querySelector('.cone');
    cone.style.opacity = facing === null ? 0 : 1;
    if (facing !== null) {
      // Turn the short way round, so passing north doesn't spin it.
      here.turn = (here.turn ?? facing) + L.swing(here.turn ?? facing, facing);
      cone.style.transform = `rotate(${here.turn}deg)`;
    }
    if (follow) map.easeTo({ center: here.ll, zoom: Math.max(map.getZoom(), 15.5), duration: 400, offset: [0, riding ? -60 : -110] });
  }
  function setFollow(on) {
    follow = on;
    $('me').classList.toggle('on', on);
    if (on) showHere();
  }
  $('me').onclick = async () => {
    try { await call('watch', { ask: true }); } catch (e) { return toast(e?.message || String(e), true); }
    setFollow(!follow);
    if (follow && !here) toast('Finding you…');
  };
  window.fromApp = (m) => {
    if (m.type === 'here') { here = { ...here, ll: [m.lon, m.lat] }; showHere(); if (riding) growTrail([m.lon, m.lat], m.acc); }
    if (m.type === 'facing') { facing = m.deg; showHere(); }
    if (m.type === 'ride') showRide(JSON.parse(m.state));
  };

  /* ---------- a route or a ride, in the panel ---------- */
  function fold(on) { $('panel').classList.toggle('folded', on); }
  $('grab').onclick = () => fold(!$('panel').classList.contains('folded'));

  /* Swipe down to tuck the panel away, up to bring it back. It follows your finger. */
  let swipe = null;
  const inside = () => (shown ? $('detail') : $('body'));
  $('panel').addEventListener('touchstart', (e) => {
    if (e.touches.length > 1 || e.target.closest('input')) return (swipe = null);
    swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), on: false, folded: $('panel').classList.contains('folded'), list: e.target.closest('#lapList') };
  }, { passive: true });
  $('panel').addEventListener('touchmove', (e) => {
    if (!swipe) return;
    const dx = e.touches[0].clientX - swipe.x, dy = e.touches[0].clientY - swipe.y;
    if (!swipe.on) {
      if (Math.hypot(dx, dy) < 8) return;
      // Leave sideways moves alone, and let a scrolled list scroll first.
      const scrolled = inside().scrollTop > 0 || swipe.list?.scrollTop > 0;
      if (Math.abs(dx) > Math.abs(dy) || (swipe.folded ? dy > 0 : dy < 0 || scrolled)) return (swipe = null);
      swipe.on = true;
      fold(false);
      swipe.full = inside().offsetHeight;
      inside().style.overflow = 'hidden';
      inside().style.transition = 'none';
    }
    e.preventDefault();
    swipe.dy = dy;
    inside().style.height = clamp(swipe.folded ? -dy : swipe.full - dy, 0, swipe.full) + 'px';
  }, { passive: false });
  const letGo = () => {
    if (!swipe?.on) return (swipe = null);
    const el = inside(), { dy, folded, full, t } = swipe, flick = Math.abs(dy) / (Date.now() - t) > 0.5;
    swipe = null;
    const moved = Math.abs(dy) > Math.min(90, full * 0.3) || flick;
    const close = folded ? !(moved && dy < 0) : moved && dy > 0;
    el.style.transition = 'height .18s ease-out';
    el.style.height = (close ? 0 : full) + 'px';
    setTimeout(() => {
      fold(close);
      for (const k of ['height', 'transition', 'overflow']) el.style[k] = '';
    }, 190);
  };
  $('panel').addEventListener('touchend', letGo);
  $('panel').addEventListener('touchcancel', letGo);

  function chips(r, ride) {
    const c = ride
      ? [km(r.distance, 2), clock(r.moving) + ' moving', r.moving ? 'Average ' + ((r.distance / r.moving) * 3.6).toFixed(1) + ' km/h' : '', r.laps?.length ? `${r.laps.length} lap${r.laps.length > 1 ? 's' : ''}` : '', r.top ? 'Top ' + one(r.top * 3.6) + ' km/h' : '', r.predicted ? 'Predicted ' + clock(r.predicted) : '']
      : [km(r.distance, 2), r.ascent != null ? Math.round(r.ascent) + ' m climb' : '', `${r.turns.length} turns`, r.green != null ? pc(r.green) + ' green' : '', r.water != null ? pc(r.water) + ' by water' : '', r.quiet != null ? pc(r.quiet) + ' quiet roads' : ''];
    return c.filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('');
  }
  function show(item, kind = 'route', zoom = true) {
    shown = item ? { item, kind } : null;
    $('detail').hidden = !item;
    $('body').hidden = !!item;
    fold(false);
    draw();
    if (!item) return;
    const ride = kind === 'ride';
    $('title').textContent = item.name;
    $('results').hidden = !results.includes(item);
    if (!$('results').hidden) $('results').innerHTML = results.map((r, i) => `<button data-i="${i}" class="${r === item ? 'on' : ''}">${'ABC'[i]} · ${km(r.distance)}</button>`).join('');
    $('stats').innerHTML = chips(item, ride);
    const laps = (ride && item.laps) || [];
    $('lapList').innerHTML = laps.map((l, i) => {
      const same = laps.filter((x) => x.line === l.line);
      const top = same.length > 1 && l.seconds === Math.min(...same.map((x) => x.seconds));
      return `<div class="${top ? 'best' : ''}"><b>Lap ${i + 1}</b><b>${lapClock(l.seconds)}</b><span>${km(l.distance, 2)} · ${one((l.distance / l.seconds) * 3.6)} km/h${top ? ' · Best' : ''}</span></div>`;
    }).join('');
    $('graphNote').hidden = true;
    graph(ride ? [] : item.line.filter((p) => p.length > 2).map((p) => p[2]), '#CCF31F', 30);
    if (ride) call('load', { name: 'ride-' + item.id }).then((t) => {
      if (shown?.item !== item || !t) return;
      graph(speeds(JSON.parse(t)).map((v) => v * 3.6), '#74DEF0', 10, 0);
      $('graphNote').hidden = false;
    }).catch(() => {});
    $('physics').hidden = ride;
    $('go').hidden = ride;
    $('save').hidden = ride || data.routes.includes(item);
    $('del').hidden = !(ride || data.routes.includes(item));
    $('del').textContent = 'Delete';
    if (!ride) { $('vIn').value = one(item.kmh || usual()); predict(); getWind(item.line[0]).then(() => shown?.item === item && predict()); }
    if (zoom) fit(item.line);
  }
  // `least` stops small wobbles looking like mountains.
  function graph(values, fill, least, floor) {
    $('profile').style.display = values.length > 1 ? '' : 'none';
    if (values.length < 2) return;
    const lo = floor ?? Math.min(...values), span = Math.max(Math.max(...values) - lo, least), step = Math.max(1, Math.floor(values.length / 300));
    const pts = values.filter((_, i) => i % step === 0).map((v, i, a) => `${((i / Math.max(a.length - 1, 1)) * 300).toFixed(1)},${(46 - ((v - lo) / span) * 42).toFixed(1)}`);
    $('profile').innerHTML = `<polygon points="0,50 ${pts.join(' ')} 300,50" fill="${fill}" stroke="#1F1A4D" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
  }
  const one = (v) => (Math.round(v * 10) / 10).toFixed(1);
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
    if ($('del').textContent !== 'Sure?') return ($('del').textContent = 'Sure?');
    const { item, kind } = shown;
    const list = kind === 'ride' ? data.rides : data.routes;
    list.splice(list.indexOf(item), 1);
    if (kind === 'ride') call('delete', { name: 'ride-' + item.id });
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
    slider.oninput = () => (box.value = slider.value);
    box.onfocus = () => setTimeout(() => box.select(), 0);
    box.onchange = () => {
      const v = clamp(num(box.value) || +slider.value, lo, hi);
      box.value = +v.toFixed(places);
      slider.value = v;
    };
  }
  pairUp($('kmIn'), $('km'), 2, 100, 2);
  pairUp($('minIn'), $('min'), 15, 240, 0);
  seg('hills'); seg('scene'); seg('zone', () => zoneText());
  // UT1 is about 30% more effort than UT2, which is roughly 10% more speed on a bike.
  const zoneKmh = () => usual() * (picked('zone') === 'ut1' ? 1.1 : 1);
  const zoneText = () => ($('zoneW').textContent = one(zoneKmh()) + ' km/h');

  $('find').onclick = () => task($('find'), 'Finding loops…', async () => {
    document.activeElement?.blur();
    const train = how === 'train';
    const from = start ? start.ll : needHome();
    const kmh = zoneKmh();
    const want = { scene: picked('scene'), hills: train ? 'flat' : picked('hills'), steady: train };
    if (train) {
      want.seconds = num($('minIn').value) * 60;
      await getWind(from);
      want.distance = Math.min(100000, (want.seconds * kmh) / 3.6);
    } else want.distance = num($('kmIn').value) * 1000;

    const found = [];
    let failed = null;
    const attempt = async (tries) => {
      const batch = await Promise.allSettled(tries.map(async (t) => {
        const r = await directions([from], { round_trip: { ...t, length: Math.round(clamp(t.length, 500, 100000)) } }, 'Loop');
        r.ask = t;
        if (train) { r.kmh = kmh; r.seconds = secondsAt(r.line, kmh); }
        return r;
      }));
      const ok = batch.filter((b) => b.status === 'fulfilled').map((b) => b.value);
      failed = batch.find((b) => b.status === 'rejected')?.reason || failed;
      found.push(...ok);
      return ok;
    };
    // The service only aims roughly at a length. Ask for the same loops again, corrected, to close in on the target.
    const fix = (r) => ({ ...r.ask, length: r.ask.length * clamp(train ? want.seconds / r.seconds : want.distance / r.distance, 0.5, 2) });
    const first = await attempt([3, 4, 5, 3].map((points) => ({ length: want.distance, points, seed: Math.floor(Math.random() * 90000) })));
    if (!first.length) throw failed || new Error('No loops found.');
    const second = await attempt(first.map(fix));
    await attempt(L.best(second.length ? second : first, want).map(fix));

    try { for (const r of found) await scenery(r); } catch (e) { found.forEach((r) => { delete r.green; delete r.water; }); if (want.scene !== 'any') toast("Couldn't check scenery, so these ignore it.", true); }
    if (tab !== 'plan') openTab('plan');
    results = L.best(found, want);
    results.forEach((r, i) => { r.name = train ? `${Math.round(want.seconds / 60)} min ${picked('zone').toUpperCase()} loop ${'ABC'[i]}` : `${+(r.distance / 1000).toFixed(1)} km loop ${'ABC'[i]}`; delete r.ask; });
    show(results[0]);
  });

  async function through(list, homeBothEnds, name) {
    let coords = list.map((p) => [p[0], p[1]]);
    if (homeBothEnds) { const home = needHome(); coords = [home, ...coords, home]; }
    if (coords.length < 2) throw new Error('Add at least two places, or start at home.');
    const route = await directions(coords, null, name);
    try { await scenery(route); } catch (e) { /* the route is still good without it */ }
    if (tab !== 'plan') openTab('plan');
    show(route);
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
    $('panel').hidden = on;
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
    const between = await directions([home, mate.ll], null, '');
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
    $('spots').innerHTML = spots.map((s, i) => `<div class="item"><b>${'ABC'[i]} · ${esc(s.name)}</b><small>${s.kind} · you ${Math.round(s.you / 60)} min, friend ${Math.round(s.them / 60)} min</small><div class="row"><button class="mini go" data-a="ride" data-i="${i}">Ride there</button><button class="mini" data-a="loop" data-i="${i}">Loop from it</button><button class="mini" data-a="share" data-i="${i}">Share</button></div></div>`).join('');
    draw();
    fit([home, mate.ll, ...spots.map((s) => s.ll)]);
  });
  $('spots').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const s = spots[+b.dataset.i];
    if (b.dataset.a === 'ride') task(b, 'Routing…', async () => show(await directions([needHome(), s.ll], null, 'To ' + s.name)));
    if (b.dataset.a === 'loop') { setStart(s); openTab('plan'); openHow('loop'); }
    if (b.dataset.a === 'share') share({ text: `Meet at ${s.name}? About ${Math.round(s.them / 60)} min ride for you, ${Math.round(s.you / 60)} for me. https://maps.apple.com/?ll=${s.ll[1].toFixed(5)},${s.ll[0].toFixed(5)}&q=${encodeURIComponent(s.name)}` });
  };

  /* ---------- riding ---------- */
  async function startRide(route) {
    await call('rideStart', { route: route ? JSON.stringify({ line: route.line, turns: route.turns }) : null });
    data.riding = { name: route?.name || 'Ride', predicted: route ? secondsAt(route.line, route.kmh || usual()) : null, line: route?.line || null, at: Date.now(), gates: [] };
    save();
    shown = route ? { item: route, kind: 'route' } : null;
    rideScreen(true);
    draw();
    setFollow(true);
  }
  function rideScreen(on) {
    riding = on;
    $('panel').hidden = on;
    $('gear').hidden = on;
    $('riding').hidden = !on;
    $('nav').hidden = !(on && data.riding?.line);
    askingLap = false;
    lap = null;
    trail = [];
    trailAt = 0;
    paintTrail();
    if (on) {
      $('rNote').hidden = !data.riding?.line;
      $('rLeftBox').hidden = !data.riding?.line;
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
  let trail = [], trailAt = 0;
  const paintTrail = () => loaded.then(() => map.getSource('trail').setData(trail.length > 1 ? lineOf(trail) : EMPTY));
  const readings = (text) => text.trim().split('\n').map((l) => l.split(',').map(Number)).filter((p) => p.length >= 5 && p.every(Number.isFinite));
  function growTrail(ll, acc) {
    const gap = Date.now() - trailAt;
    trailAt = Date.now();
    // The page sleeps while the phone is locked, so catch up from the recording.
    if (gap > 4000) return loadTrail();
    if (acc > 30 || (trail.length && L.metres(trail[trail.length - 1], ll) < 5)) return;
    trail.push(ll);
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
  let lap = null, askingLap = false;
  const gateNow = () => data.riding?.gates?.at(-1)?.ll || null;
  function showLap() {
    const on = !!gateNow();
    $('lapAsk').hidden = on || askingLap;
    $('lapWhere').hidden = on || !askingLap;
    $('lapLast').hidden = !data.lastGate;
    $('lapRun').hidden = !on;
    if (!on) return;
    const going = lap?.since != null;
    $('lapTime').textContent = going ? lapClock(Date.now() / 1000 - lap.since) : 'Ready';
    $('lapName').textContent = going ? `Lap ${lap.number}` : 'Cross the line to start';
    $('lapBest').innerHTML = lap?.last != null ? `Last ${lapClock(lap.last)}<br>Best ${lapClock(lap.best)}` : '';
  }
  setInterval(() => { if (riding && lap?.since != null) showLap(); }, 500);
  async function setGate(ll) {
    try { await call('gate', { at: ll ? JSON.stringify(ll) : null }); } catch (e) { return toast(e?.message || String(e), true); }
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
    const count = new Nav.Ride(null), gates = [...(meta.gates || [])];
    let end = null;
    const track = [];
    for (const [lon, lat, ele, t, acc, v = -1] of pts) {
      while (gates.length && t >= gates[0].at) count.setGate(gates.shift().ll);
      const before = count.ridden;
      end = count.fix(lon, lat, acc, v, t);
      if (!track.length || count.ridden > before) track.push([lon, lat, ele, t, v]);
    }
    data.riding = null;
    setFollow(false);
    rideScreen(false);
    if (!end || end.ridden < 100) {
      await call('rideClear');
      save(); show(null);
      return toast('Too short to save.', true);
    }
    const ride = { id: id(), name: `${meta.name}, ${day(pts[0][3] * 1000)}`, date: pts[0][3] * 1000, distance: end.ridden, moving: end.moving, elapsed: end.elapsed, predicted: meta.predicted || null, top: speeds(track).reduce((a, b) => Math.max(a, b), 0), laps: count.laps, line: L.simplify(track, 8).map((p) => [p[0], p[1]]) };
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
  }

  /* ---------- lists ---------- */
  let showAll = false;
  function lists() {
    $('savedList').innerHTML = data.routes.length ? data.routes.map((r, i) => `<button class="item" data-i="${i}"><b>${esc(r.name)}</b><small>${km(r.distance)}${r.ascent != null ? ` · ${Math.round(r.ascent)} m climb` : ''}</small></button>`).join('') : '<p>No saved routes yet. Find a loop, then tap Save.</p>';
    calendar();
    const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sum = (l) => l.reduce((s, r) => s + r.distance, 0);
    $('totals').innerHTML = `<div><b>${km(sum(data.rides.filter((r) => r.date >= monday)))}</b>this week</div><div><b>${km(sum(data.rides))}</b>${data.rides.length} ride${data.rides.length === 1 ? '' : 's'}</div>`;
    $('allRides').textContent = showAll ? 'Hide all rides' : 'Show all rides';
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
  const turnMonth = (by) => { month = new Date(month.getFullYear(), month.getMonth() + by, 1); chosen = null; calendar(); };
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
  $('pinGo').onclick = () => tapFor('Tap the exact spot.', (ll) => { pinAt = ll; $('pinText').value = ''; $('pinBox').showModal(); });
  seg('pinKind');
  $('pinX').onclick = () => $('pinBox').close();
  $('pinSave').onclick = () => {
    const text = $('pinText').value.trim();
    if (!text) return $('pinText').focus();
    if (picked('pinKind') === 'place') data.places.push({ name: text, ll: pinAt }); else data.pins.push({ text, ll: pinAt, date: Date.now() });
    save(); draw();
    $('pinBox').close();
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
  function openHow(v) {
    how = v;
    all('button', $('how')).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    all('[data-how]').forEach((el) => (el.hidden = !el.dataset.how.split(' ').includes(v)));
    $('find').textContent = v === 'train' ? 'Find training loops' : 'Find loops';
    draw();
  }
  $('how').onclick = (e) => { const b = e.target.closest('button'); if (b) openHow(b.dataset.v); };
  function openTab(t) {
    tab = t;
    tapping = null;
    all('button', $('dock')).forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    all('[data-tab]').forEach((el) => (el.hidden = el.dataset.tab !== t));
    lists();
    show(null);
  }
  $('dock').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b?.dataset.t) return;
    // Tapping the tab you're on tucks the panel away.
    if (b.dataset.t === tab && !shown) return fold(!$('panel').classList.contains('folded'));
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
    for (const k of ['kg', 'bike', 'kmh']) $(k).value = data.me[k] ?? '';
    $('hits').innerHTML = '';
    settingsText();
    if (!$('settings').open) $('settings').showModal();
    document.activeElement?.blur();
  }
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
  $('homeMap').onclick = () => { $('settings').close(); tapFor('Tap your front door on the map.', (ll) => { setHome(ll, 'picked on the map'); toast('Home set.'); }); };
  const LIMITS = { kg: [30, 150], bike: [5, 30], kmh: [8, 45] };
  for (const k of Object.keys(LIMITS)) $(k).onchange = () => { 
    const v = num($(k).value);
    data.me[k] = v ? clamp(v, ...LIMITS[k]) : k === 'kmh' ? null : data.me[k];
    $(k).value = data.me[k] ?? '';
    save(); settingsText(); zoneText();
  };
  $('gear').onclick = openSettings;
  $('done').onclick = () => $('settings').close();

  // The key is left out of backups.
  $('backup').onclick = async () => {
    const tracks = {};
    for (const r of data.rides) { try { tracks[r.id] = JSON.parse(await call('load', { name: 'ride-' + r.id })); } catch (e) { /* keep the rest */ } }
    share({ name: 'squiggle-backup.json', text: JSON.stringify({ app: 'ride-buzz', home: data.home, me: data.me, routes: data.routes, rides: data.rides, pins: data.pins, places: data.places, tracks }) });
  };
  const okLine = (l) => Array.isArray(l) && l.length > 1 && l.every((p) => Array.isArray(p) && p.every(Number.isFinite));
  $('restore').onchange = async (e) => {
    try {
      const b = JSON.parse(await e.target.files[0].text());
      if (b.app !== 'ride-buzz') throw new Error();
      const have = (list, k) => new Set(list.map((x) => JSON.stringify(x[k])));
      const merge = (to, from, k, ok) => { const h = have(to, k); const add = (from || []).filter((x) => ok(x) && !h.has(JSON.stringify(x[k]))); to.push(...add); return add; };
      const routes = merge(data.routes, b.routes, 'line', (r) => okLine(r.line) && typeof r.name === 'string' && Array.isArray(r.turns));
      const rides = merge(data.rides, b.rides, 'id', (r) => okLine(r.line) && typeof r.name === 'string' && /^[a-z0-9]{1,30}$/.test(r.id));
      for (const r of rides) if (okLine(b.tracks?.[r.id])) await call('save', { name: 'ride-' + r.id, data: JSON.stringify(b.tracks[r.id]) });
      data.rides.sort((x, y) => y.date - x.date);
      const okAt = (p) => Array.isArray(p.ll) && p.ll.every(Number.isFinite);
      merge(data.pins, b.pins, 'll', okAt);
      merge(data.places, b.places, 'll', okAt);
      if (!data.home && Array.isArray(b.home) && b.home.every(Number.isFinite)) data.home = b.home;
      save(); lists(); draw(); settingsText();
      $('settings').close();
      toast(`Restored ${routes.length} routes and ${rides.length} rides.`);
    } catch (err) { $('settings').close(); toast("That file isn't a Squiggle backup.", true); }
    e.target.value = '';
  };

  /* ---------- start up ---------- */
  (async () => {
    openHow('loop');
    openTab('plan');
    if (!native) return toast('Open this inside the Squiggle app.', true, true);
    try {
      const stored = await call('load');
      if (stored) { const { me, ...rest } = JSON.parse(stored); Object.assign(data, rest); for (const k of ['kg', 'bike', 'kmh']) if (me?.[k]) data.me[k] = me[k]; }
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
