// The cartoon map: same look as Boathouse Run, with road names.
window.STYLE = (() => {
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
      route: { type: 'geojson', data: empty, lineMetrics: true },
      rides: { type: 'geojson', data: empty },
      trail: { type: 'geojson', data: empty },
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
      { id: 'rides', type: 'line', source: 'rides', layout: round, paint: { 'line-color': '#F05BB2', 'line-width': W(2.5, 4.5, 9), 'line-opacity': 0.75 } },
      { id: 'route-c', type: 'line', source: 'route', layout: round, paint: { 'line-color': C.ink, 'line-width': W(6, 9, 15), 'line-opacity': 0.9 } },
      { id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': C.route, 'line-width': W(3.5, 5.5, 10) } },
      // Where you've already ridden today, painted over the route.
      { id: 'trail-c', type: 'line', source: 'trail', layout: round, paint: { 'line-color': C.ink, 'line-width': W(6, 9, 15) } },
      { id: 'trail', type: 'line', source: 'trail', layout: round, paint: { 'line-color': '#F05BB2', 'line-width': W(3.5, 5.5, 10) } },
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
  return style;
})();
