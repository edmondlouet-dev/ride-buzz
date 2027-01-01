(() => {
  const $ = (id) => document.getElementById(id);
  const ORS = 'https://api.openrouteservice.org';
  const native = window.webkit?.messageHandlers?.app;
  const call = (msg) => native.postMessage(msg);

  const data = { key: '', home: null, routes: [] };
  let mode = 'loop', current = null, results = [], points = [], drawing = false, pickingHome = false, busy = false, here = null;

  /* ---------- storage ---------- */
  const save = () => call({ type: 'save', data: JSON.stringify(data) }).catch(() => toast("Couldn't save to the phone."));

  let toastTimer;
  function toast(text, stay) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = !text;
    clearTimeout(toastTimer);
    if (!stay) toastTimer = setTimeout(() => (t.hidden = true), 5000);
  }

  /* ---------- openrouteservice ---------- */
  async function ors(path, body) {
    if (!data.key) { openSettings(); throw new Error('Add your openrouteservice key first.'); }
    const res = await call({ type: 'api', url: ORS + path, key: data.key, body: body ? JSON.stringify(body) : null });
    let json = null;
    try { json = JSON.parse(res.text); } catch (e) { /* handled below */ }
    if (res.status === 401 || res.status === 403) throw new Error('openrouteservice rejected the key. Check it in settings.');
    if (res.status === 429) throw new Error('Too many requests. Wait a minute and try again.');
    if (res.status !== 200 || !json) throw new Error(json?.error?.message || (typeof json?.error === 'string' ? json.error : 'Routing failed (' + res.status + ').'));
    return json;
  }

  async function directions(coords, options, name) {
    const body = { coordinates: coords, elevation: true, instructions: true, extra_info: ['waytype'] };
    if (options) body.options = options; else body.radiuses = coords.map(() => 600);
    const json = await ors('/v2/directions/cycling-road/geojson', body);
    const f = json.features[0], line = f.geometry.coordinates;
    return {
      name,
      line,
      distance: f.properties.summary?.distance ?? L.length(line),
      ascent: f.properties.ascent ?? 0,
      overlap: L.overlap(line),
      quiet: L.quiet(line, f.properties.extras?.waytypes?.values),
      // Turns are kept for ride mode's buzzes.
      turns: (f.properties.segments || []).flatMap((s) => s.steps || []).map((s) => ({ type: s.type, at: s.way_points[0], name: s.name })),
    };
  }

  /* ---------- scenery from map tiles ---------- */
  let template = null;
  const tiles = new Map();
  async function tile(x, y) {
    const key = x + '/' + y;
    if (!tiles.has(key)) {
      tiles.set(key, (async () => {
        template ||= (await (await fetch('https://tiles.openfreemap.org/planet')).json()).tiles[0];
        const res = await fetch(template.replace('{z}', 13).replace('{x}', x).replace('{y}', y));
        if (!res.ok) throw new Error('tile ' + res.status);
        const vt = new VT.VectorTile(new VT.Pbf(await res.arrayBuffer()));
        const read = (layer, keep) => {
          const l = vt.layers[layer], out = [];
          for (let i = 0; l && i < l.length; i++) {
            const f = l.feature(i);
            if (keep(f.properties)) out.push({ area: f.type === 3, rings: f.loadGeometry(), extent: l.extent });
          }
          return out;
        };
        return {
          green: [...read('park', () => true), ...read('landcover', (p) => p.class === 'wood' || p.class === 'grass')],
          water: [...read('water', (p) => p.class !== 'swimming_pool'), ...read('waterway', (p) => p.class === 'river' || p.class === 'canal')],
        };
      })().catch((e) => { tiles.delete(key); throw e; }));
    }
    return tiles.get(key);
  }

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
    for (const [lon, lat] of L.sample(route.line, 200)) {
      const X = ((lon + 180) / 360) * 8192;
      const Y = ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * 8192;
      const t = await tile(Math.floor(X), Math.floor(Y));
      n++;
      // At London's latitude a z13 tile is about 3 km, so 100 units is roughly 75 m.
      if (touches(t.green, X % 1, Y % 1, 60)) green++;
      if (touches(t.water, X % 1, Y % 1, 200)) water++;
    }
    route.green = green / n;
    route.water = water / n;
  }

  /* ---------- map ---------- */
  const C = { land: '#F3FAC8', park: '#DCF09A', wood: '#C6E77C', water: '#74DEF0', ink: '#1F1A4D', road: '#FFC629', route: '#7C5CFF' };
  const W = (a, b, c) => ['interpolate', ['exponential', 1.6], ['zoom'], 10, a, 13, b, 16, c];
  const cls = (...v) => ['in', ['get', 'class'], ['literal', v]];
  const src = (id, type, layer, more) => ({ id, type, source: 'osm', 'source-layer': layer, ...more });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  const road = (id, classes, casing, fill, colour, min) => [
    src(id + '-c', 'line', 'transportation', { filter: cls(...classes), minzoom: min, layout: round, paint: { 'line-color': C.ink, 'line-width': W(...casing) } }),
    src(id, 'line', 'transportation', { filter: cls(...classes), minzoom: min, layout: round, paint: { 'line-color': colour, 'line-width': W(...fill) } }),
  ];
  const halo = { 'text-color': C.ink, 'text-halo-color': '#fff', 'text-halo-width': 2 };
  const text = (more) => ({ 'text-font': ['Noto Sans Bold'], 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']], ...more });
  const roadNames = (id, classes, min, size) => src(id, 'symbol', 'transportation_name', {
    filter: cls(...classes), minzoom: min, paint: halo,
    layout: text({ 'symbol-placement': 'line', 'text-size': size, 'symbol-spacing': 260 }),
  });
  const empty = { type: 'FeatureCollection', features: [] };
  const style = {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap · OpenMapTiles · OpenFreeMap' },
      route: { type: 'geojson', data: empty },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.land } },
      src('grass', 'fill', 'landcover', { paint: { 'fill-color': ['match', ['get', 'class'], 'wood', C.wood, C.park] } }),
      src('park', 'fill', 'park', { paint: { 'fill-color': C.park, 'fill-opacity': 0.75 } }),
      src('water', 'fill', 'water', { paint: { 'fill-color': C.water } }),
      src('water-ink', 'line', 'water', { paint: { 'line-color': C.ink, 'line-width': W(0.5, 1.5, 3) } }),
      src('stream', 'line', 'waterway', { filter: cls('stream', 'ditch', 'drain'), paint: { 'line-color': '#2FC3EC', 'line-width': W(0.6, 1.4, 3) } }),
      src('rail', 'line', 'transportation', { filter: cls('rail'), minzoom: 11, paint: { 'line-color': '#8C88AD', 'line-width': 1.2, 'line-dasharray': [3, 2] } }),
      ...road('minor', ['minor', 'service'], [1, 2.5, 11], [0.4, 1.2, 8], '#fff', 12.5),
      src('path', 'line', 'transportation', { filter: cls('path', 'track'), minzoom: 12.5, paint: { 'line-color': '#2E9E3E', 'line-width': W(0.6, 1.2, 2.6), 'line-dasharray': [2, 1.5] } }),
      ...road('mid', ['secondary', 'tertiary'], [1.4, 4, 15], [0.6, 2.4, 11.5], '#fff', 9),
      ...road('major', ['motorway', 'trunk', 'primary'], [2.4, 5.5, 18], [1.2, 3.4, 14], C.road, 5),
      { id: 'route-c', type: 'line', source: 'route', layout: round, paint: { 'line-color': C.ink, 'line-width': W(6, 9, 15), 'line-opacity': 0.9 } },
      { id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': C.route, 'line-width': W(3.5, 5.5, 10) } },
      { id: 'arrows', type: 'symbol', source: 'route', layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'text-field': '>', 'text-font': ['Noto Sans Bold'], 'text-size': 15, 'text-keep-upright': false, 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } },
      roadNames('names-major', ['motorway', 'trunk', 'primary'], 11, 13),
      roadNames('names-mid', ['secondary', 'tertiary'], 12, 12.5),
      roadNames('names-minor', ['minor', 'service', 'path', 'track'], 14, 12),
      src('refs', 'symbol', 'transportation_name', { filter: ['all', cls('motorway', 'trunk', 'primary'), ['has', 'ref']], minzoom: 10, paint: { 'text-color': C.ink, 'text-halo-color': C.road, 'text-halo-width': 3 }, layout: text({ 'text-field': ['get', 'ref'], 'symbol-placement': 'line', 'text-rotation-alignment': 'viewport', 'text-size': 12, 'symbol-spacing': 400 }) }),
      src('water-name', 'symbol', 'water_name', { paint: halo, layout: text({ 'text-size': 13 }) }),
      src('river-name', 'symbol', 'waterway', { filter: cls('river'), minzoom: 11, paint: halo, layout: text({ 'symbol-placement': 'line', 'text-size': 13, 'symbol-spacing': 350 }) }),
      src('poi', 'symbol', 'poi', { filter: cls('railway', 'park', 'cafe', 'bicycle', 'toilets', 'drinking_water'), minzoom: 14, paint: halo, layout: text({ 'text-size': 11.5, 'text-field': ['coalesce', ['get', 'name'], ['match', ['get', 'class'], 'toilets', 'Toilets', 'drinking_water', 'Water tap', '']] }) }),
      src('places', 'symbol', 'place', { filter: cls('city', 'town', 'village', 'suburb'), maxzoom: 15.5, paint: halo, layout: text({ 'text-size': ['match', ['get', 'class'], 'city', 18, 'town', 16, 14], 'text-padding': 6 }) }),
    ],
  };

  const map = new maplibregl.Map({ container: 'map', style, center: [-0.24, 51.47], zoom: 12, dragRotate: false, pitchWithRotate: false, attributionControl: false, preserveDrawingBuffer: false });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
  map.touchZoomRotate.disableRotation();
  window.testMap = map;
  const loaded = new Promise((r) => map.on('load', r));
  // The map credit starts open and would sit under the buttons: start it closed.
  loaded.then(() => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));

  let markers = [];
  function pin(ll, label, extra) {
    const el = document.createElement('div');
    el.className = 'pin' + (extra ? ' ' + extra : '');
    el.textContent = label;
    markers.push(new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map));
  }
  async function draw() {
    markers.forEach((m) => m.remove());
    markers = [];
    if (data.home) pin(data.home, 'Home');
    if (mode === 'points') points.forEach((p, i) => pin(p, String(i + 1), 'pt'));
    await loaded;
    map.getSource('route').setData(current ? { type: 'Feature', geometry: { type: 'LineString', coordinates: current.line.map((p) => [p[0], p[1]]) } } : empty);
  }

  /* ---------- route detail ---------- */
  const km = (m) => (m / 1000).toFixed(1) + ' km';
  const pc = (v) => Math.round(v * 100) + '%';
  function facts(r) {
    return [km(r.distance), Math.round(r.ascent) + ' m climb', r.green != null && pc(r.green) + ' green', r.water != null && pc(r.water) + ' by water', r.quiet != null && pc(r.quiet) + ' quiet roads'].filter(Boolean).join(' · ');
  }
  function show(route, fit = true) {
    current = route;
    $('detail').hidden = !route;
    draw();
    // Fold the controls away so the route and its details have room.
    fold(!!route);
    $('results').hidden = !results.includes(route);
    if (!route) return;
    $('stats').textContent = facts(route);
    const ele = route.line.filter((p) => p.length > 2).map((p) => p[2]);
    if (ele.length > 1) {
      const lo = Math.min(...ele), span = Math.max(Math.max(...ele) - lo, 30);
      const step = Math.max(1, Math.floor(ele.length / 300));
      const pts = ele.filter((_, i) => i % step === 0).map((v, i, a) => `${(i / Math.max(a.length - 1, 1)) * 300},${56 - ((v - lo) / span) * 50}`);
      $('profile').innerHTML = `<polygon points="0,60 ${pts.join(' ')} 300,60" fill="#CCF31F" stroke="#1F1A4D" stroke-width="1.5"/>`;
    } else $('profile').innerHTML = '';
    if (fit) {
      const b = new maplibregl.LngLatBounds();
      route.line.forEach((p) => b.extend([p[0], p[1]]));
      const bottom = Math.min($('panel').offsetHeight + 30, window.innerHeight * 0.6);
      map.fitBounds(b, { padding: { top: 60, left: 30, right: 70, bottom }, duration: 500 });
    }
  }

  function fold(on) {
    $('panel').classList.toggle('folded', on);
    $('fold').textContent = on ? '▴' : '▾';
  }

  function needHome() {
    if (data.home) return data.home;
    toast('Set your home first, in settings.');
    openSettings();
    return null;
  }

  async function task(button, label, work) {
    if (busy) return;
    busy = true;
    const old = button.textContent;
    button.textContent = label;
    button.disabled = true;
    try { await work(); } catch (e) { toast(e.message || 'Something went wrong.'); }
    busy = false;
    button.textContent = old;
    button.disabled = false;
  }

  /* ---------- loops ---------- */
  const picked = (id) => $(id).querySelector('.on').dataset.v;
  $('find').onclick = () => task($('find'), 'Finding loops…', async () => {
    const home = needHome();
    if (!home) return;
    const want = { distance: $('km').value * 1000, hills: picked('hills'), scene: picked('scene') };
    const found = [];
    let problem = null, stretch = 1.15;
    // Two rounds: the second asks for a corrected length, as the first is often long or short.
    for (const count of [4, 4]) {
      const batch = await Promise.allSettled(Array.from({ length: count }, () =>
        directions([home], { round_trip: { length: Math.round(want.distance / stretch), points: 3 + Math.floor(Math.random() * 3), seed: Math.floor(Math.random() * 100000) } }, 'Loop')));
      const ok = batch.filter((b) => b.status === 'fulfilled').map((b) => b.value);
      problem = batch.find((b) => b.status === 'rejected')?.reason || problem;
      if (!ok.length) break;
      stretch *= ok.reduce((s, r) => s + r.distance, 0) / ok.length / want.distance;
      stretch = Math.max(0.7, Math.min(2, stretch));
      found.push(...ok);
    }
    if (!found.length) throw problem || new Error('No loops found.');
    try { for (const r of found) await scenery(r); } catch (e) { found.forEach((r) => { delete r.green; delete r.water; }); toast("Couldn't check scenery, so loops ignore it."); }
    results = L.best(found, want);
    results.forEach((r, i) => (r.name = `${Math.round(r.distance / 1000)} km loop ${'ABC'[i]}`));
    listResults(0);
    show(results[0]);
  });
  function listResults(on) {
    $('results').innerHTML = results.map((r, i) => `<button class="card${i === on ? ' on' : ''}" data-i="${i}">${'ABC'[i]} · ${km(r.distance)}</button>`).join('');
  }
  $('results').onclick = (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    listResults(+c.dataset.i);
    show(results[+c.dataset.i]);
  };

  /* ---------- through chosen places ---------- */
  async function through(list, closeAtHome, name) {
    let coords = list.map((p) => [p[0], p[1]]);
    if (closeAtHome) {
      const home = needHome();
      if (!home) return false;
      coords = [home, ...coords, home];
    }
    if (coords.length < 2) throw new Error('Add at least two places, or start at home.');
    const route = await directions(coords, null, name);
    try { await scenery(route); } catch (e) { /* the route is still good without it */ }
    show(route);
    return true;
  }
  $('ptGo').onclick = () => task($('ptGo'), 'Routing…', async () => {
    if (!points.length) throw new Error('Tap the map to add a place first.');
    await through(points, $('ptHome').checked, 'My route');
  });
  $('undo').onclick = () => { points.pop(); countPoints(); draw(); };
  $('clearPts').onclick = () => { points = []; countPoints(); show(null); };
  const countPoints = () => ($('ptCount').textContent = points.length ? points.length + ' places' : '');

  /* ---------- sketching ---------- */
  let stroke = [];
  function sketching(on) {
    drawing = on;
    $('pad').hidden = !on;
    $('pad').innerHTML = '<svg><polyline fill="none" stroke="#F05BB2" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    $('panel').hidden = on;
    if (on) toast('Draw your route with one finger.', true); else toast('');
  }
  $('drawGo').onclick = () => { if ($('drawHome').checked && !needHome()) return; show(null); sketching(true); };
  let active = null;
  $('pad').addEventListener('pointerdown', (e) => { if (active !== null) return; active = e.pointerId; stroke = [[e.clientX, e.clientY]]; $('pad').setPointerCapture(e.pointerId); });
  $('pad').addEventListener('pointermove', (e) => {
    if (e.pointerId !== active) return;
    stroke.push([e.clientX, e.clientY]);
    $('pad').querySelector('polyline').setAttribute('points', stroke.map((p) => p.join(',')).join(' '));
  });
  $('pad').addEventListener('pointercancel', () => { active = null; sketching(false); });
  $('pad').addEventListener('pointerup', (e) => {
    if (e.pointerId !== active) return;
    active = null;
    const line = stroke.map((p) => { const ll = map.unproject(p); return [ll.lng, ll.lat]; });
    sketching(false);
    const closeAtHome = $('drawHome').checked;
    // Home takes two of the places.
    const pts = L.waypoints(line, closeAtHome ? 14 : 16);
    if (pts.length < 2) return toast('That was too short. Try a longer line.');
    task($('drawGo'), 'Snapping to roads…', async () => { await through(pts, closeAtHome, 'Sketched route'); });
  });

  /* ---------- saved ---------- */
  function listSaved() {
    $('savedList').innerHTML = data.routes.length
      ? data.routes.map((r, i) => `<div class="saved"><button class="card" data-i="${i}">${L.esc(r.name)}<small>${km(r.distance)} · ${Math.round(r.ascent)} m climb</small></button><button class="mini" data-del="${i}">Delete</button></div>`).join('')
      : '<p>Nothing saved yet.</p>';
  }
  let armed = null;
  $('savedList').onclick = (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      // Two taps, so one stray tap can't delete a route.
      if (armed !== del) { armed = del; del.textContent = 'Sure?'; return; }
      data.routes.splice(+del.dataset.del, 1);
      save();
      return listSaved();
    }
    const c = e.target.closest('.card');
    if (c) show(data.routes[+c.dataset.i]);
  };
  $('save').onclick = () => {
    if (!current) return;
    if (data.routes.includes(current)) return toast('Already saved.');
    const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    current.name = current.name + ', ' + date;
    data.routes.unshift(current);
    save();
    listSaved();
    toast('Saved.');
  };
  const share = (name, body) => call({ type: 'share', name, text: body }).catch(() => toast("Couldn't share the file."));
  $('gpx').onclick = () => current && share(current.name.replace(/[^\w -]/g, '') + '.gpx', L.gpx(current));
  $('drop').onclick = () => show(null);
  // The key is left out of backups.
  $('backup').onclick = () => share('ride-buzz-backup.json', JSON.stringify({ home: data.home, routes: data.routes }));
  $('restore').onchange = async (e) => {
    try {
      const b = JSON.parse(await e.target.files[0].text());
      const good = (b.routes || []).filter((r) => typeof r.name === 'string' && Array.isArray(r.line) && r.line.length > 1 && r.line.every((p) => p.every(Number.isFinite)) && Number.isFinite(r.distance) && Number.isFinite(r.ascent));
      const have = new Set(data.routes.map((r) => r.name + r.distance));
      data.routes.push(...good.filter((r) => !have.has(r.name + r.distance)));
      if (!data.home && Array.isArray(b.home) && b.home.every(Number.isFinite)) data.home = b.home;
      save(); listSaved(); draw();
      toast(good.length + ' routes in the backup.');
    } catch (err) { toast("That file isn't a Ride Buzz backup."); }
    e.target.value = '';
  };

  /* ---------- panel, settings, location ---------- */
  $('tabs').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'fold') return fold(!$('panel').classList.contains('folded'));
    mode = b.dataset.m;
    armed = null;
    $('tabs').querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('[data-p]').forEach((p) => (p.hidden = p.dataset.p !== mode));
    fold(false);
    if (mode === 'saved') listSaved();
    draw();
  };
  $('km').oninput = () => ($('kmOut').textContent = $('km').value + ' km');
  for (const id of ['hills', 'scene']) $(id).onclick = (e) => {
    const b = e.target.closest('button');
    if (b) $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  };

  function openSettings() {
    $('key').value = data.key;
    $('hits').innerHTML = '';
    $('homeState').textContent = data.home ? 'Home is set.' : 'Home is not set yet.';
    if (!$('settings').open) $('settings').showModal();
  }
  function setHome(ll) {
    data.home = [+ll[0].toFixed(6), +ll[1].toFixed(6)];
    save();
    $('homeState').textContent = 'Home is set.';
    draw();
    map.easeTo({ center: data.home, zoom: 14 });
  }
  const keepKey = () => { const k = $('key').value.trim(); if (k !== data.key) { data.key = k; save(); } };
  $('gear').onclick = openSettings;
  $('key').onchange = keepKey;
  $('done').onclick = () => { keepKey(); $('settings').close(); };
  $('settings').addEventListener('close', keepKey);
  $('homeMap').onclick = () => { keepKey(); $('settings').close(); pickingHome = true; toast('Tap your front door on the map.', true); };
  let hits = [];
  $('searchGo').onclick = () => task($('searchGo'), '…', async () => {
    keepKey();
    const q = $('search').value.trim();
    if (!q) return;
    const json = await ors('/geocode/search?boundary.country=GB&size=4&text=' + encodeURIComponent(q));
    hits = json.features;
    $('hits').innerHTML = hits.map((h, i) => `<button class="card" data-i="${i}">${L.esc(h.properties.label)}</button>`).join('') || '<p>No matches. Try tapping the map instead.</p>';
  });
  $('hits').onclick = (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    setHome(hits[+c.dataset.i].geometry.coordinates);
    $('hits').innerHTML = '';
    $('search').value = '';
  };
  map.on('click', (e) => {
    const ll = [e.lngLat.lng, e.lngLat.lat];
    if (pickingHome) { pickingHome = false; toast('Home set.'); setHome(ll); }
    else if (mode === 'points') { if (points.length >= 40) return toast("That's the most places for one route."); points.push(ll); countPoints(); draw(); }
  });
  $('me').onclick = async () => {
    try {
      const p = await call({ type: 'locate' });
      here?.remove();
      const el = document.createElement('div');
      el.className = 'dot';
      here = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
      map.easeTo({ center: [p.lon, p.lat], zoom: 15 });
    } catch (e) { toast("Couldn't find where you are. Check location is allowed."); }
  };

  (async () => {
    if (!native) return toast('Open this inside the Ride Buzz app.', true);
    try {
      const stored = await call({ type: 'load' });
      if (stored) Object.assign(data, JSON.parse(stored));
    } catch (e) { toast("Couldn't read saved routes."); }
    draw();
    if (data.home) map.jumpTo({ center: data.home, zoom: 13.5 });
    if (!data.key) openSettings();
  })();
})();
