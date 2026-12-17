"""Track metadata, ferry endpoint countries, and cached OSM city lookups."""
import json
import math
from pathlib import Path
import re
import time
from urllib import parse, request, error

from pyproj import Geod, Transformer
from shapely.geometry import Point
from shapely.ops import transform
from segment_routes import NetworkBuilder, near_box


def track_references(network):
    references = {}
    for route in network.get('routes', []):
        index = 0
        for part_index, part in enumerate(route.get('parts', [])):
            for entry in part.get('segments', []):
                ref = {'track_id': route['id'], 'track_name': route.get('name', ''),
                       'index': index, 'part_index': part_index, 'direction': entry['direction']}
                references.setdefault(entry['segment_id'], []).append(ref)
                index += 1
    return references


def ferry_terminal_hints(network):
    """Return the ends of each ferry track part, with optional destination hints."""
    segments = {segment['id']: segment for segment in network['segments']}
    result = {}
    for route in network.get('routes', []):
        if route.get('mode') != 'ferry':
            continue
        names = re.split(r'\s+-\s+', ferry_name(route.get('name', '')), maxsplit=1)
        for part in route.get('parts', []):
            entries = part.get('segments', [])
            if not entries:
                continue
            for side, entry in ((0, entries[0]), (1, entries[-1])):
                segment = segments[entry['segment_id']]
                start = (side == 0) == (entry['direction'] == 'forward')
                node_id = segment['start_node' if start else 'end_node']
                result.setdefault(node_id, names[side] if len(names) == 2 else None)
    return result


# Ferry segments shorter than this are too short to need a city name at each end.
SHORT_FERRY_LIMIT_M = 1000


def short_ferry_endpoint_nodes(segments, limit_m=SHORT_FERRY_LIMIT_M):
    """Nodes whose ferry segments are all shorter than limit_m; they are not geocoded.

    A node that is also an end of a longer ferry keeps its city lookup.
    """
    long_ferry_nodes = set()
    short_ferry_nodes = set()
    for segment in segments:
        if segment.get('mode') != 'ferry':
            continue
        ends = (segment['start_node'], segment['end_node'])
        if segment['length_m'] < limit_m:
            short_ferry_nodes.update(ends)
        else:
            long_ferry_nodes.update(ends)
    return short_ferry_nodes - long_ferry_nodes


# Segments that do not cross land are labelled by the countries at their two ends.
ENDPOINT_COUNTRY_MODES = ('ferry', 'shipping')


def segment_port_segments(segments, limit_m=1000):
    """Return ferry and shipping segments longer than the port lookup threshold."""
    return [segment for segment in segments
            if segment.get('mode') in ENDPOINT_COUNTRY_MODES and segment.get('length_m', 0) > limit_m]


def ferry_country_codes(segments, country_features, references):
    """Country code at each end of every ferry and shipping segment, in traversal order."""
    builder = NetworkBuilder([], country_features, [], [])
    result, evidence = {}, {}
    for segment in segments:
        if segment.get('mode') not in ENDPOINT_COUNTRY_MODES:
            continue
        codes = []
        for coord in (segment['coordinates'][0], segment['coordinates'][-1]):
            point = Point(coord[:2])
            covered = list(builder.country_tree.query(point, predicate='covered_by'))
            if covered:
                code, distance = builder.countries[min(covered)][0], 0.0
            else:
                # Coastline generalization often leaves ferry docks just offshore.
                candidates = []
                for radius in (20000, 100000, 500000, 1000000):
                    window = near_box(coord, radius)
                    indices = builder.country_tree.query(window)
                    if len(indices):
                        local = Transformer.from_crs('EPSG:4326',
                            f'+proj=aeqd +lat_0={coord[1]} +lon_0={coord[0]} +datum=WGS84 +units=m',
                            always_xy=True).transform
                        for idx in indices:
                            code, geometry = builder.countries[int(idx)]
                            clipped = geometry.intersection(window)
                            if not clipped.is_empty:
                                candidates.append((transform(local, clipped).distance(Point(0, 0)), code))
                        if candidates and min(candidates)[0] <= radius * 0.9:
                            break
                if not candidates:
                    raise ValueError(f'No country polygon near {segment["mode"]} endpoint {coord}')
                distance, code = min(candidates)
            codes.append(code)
            evidence[f'{coord[0]:.12f},{coord[1]:.12f}'] = {'country': code, 'distance_m': round(distance, 1)}
        if references[segment['id']][0]['direction'] == 'reverse':
            codes.reverse()
        result[segment['id']] = codes
    return result, evidence


def city_cache_key(coords):
    return f'{coords[0]:.12f},{coords[1]:.12f}'


def lookup_port_cities(nodes, cache_path, url):
    cache_path = Path(cache_path)
    data = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else {'entries': {}}
    entries = data.setdefault('entries', {})
    unresolved = {city_cache_key(n['coordinate']): n['coordinate'] for n in nodes
                  if city_cache_key(n['coordinate']) not in entries}
    geod = Geod(ellps='WGS84')
    for radius in (50000, 200000, 500000, 1000000):
        keys = list(unresolved)
        for start in range(0, len(keys), 8):
            batch = keys[start:start + 8]
            if not batch:
                continue
            searches = ''.join(f'node["place"="city"]["name"](around:{radius},{unresolved[k][1]},{unresolved[k][0]});' for k in batch)
            query = f'[out:json][timeout:90];({searches});out body;'
            req = request.Request(url, data=parse.urlencode({'data': query}).encode(),
                                  headers={'User-Agent': 'OverlandMapsRouteTiles/1.0 (https://overlanding.io/)'})
            print(f'Looking up {len(batch)} ferry ports within {radius // 1000} km', flush=True)
            try:
                with request.urlopen(req, timeout=120) as response:
                    cities = json.load(response)['elements']
            except (error.URLError, TimeoutError, OSError) as exc:
                raise RuntimeError(f'City lookup failed at {url}: {exc}') from exc
            for key in batch:
                lon, lat = unresolved[key][:2]
                candidates = []
                for city in cities:
                    _, _, distance = geod.inv(lon, lat, city['lon'], city['lat'])
                    if distance <= radius:
                        candidates.append((distance, city['id'], city))
                if candidates:
                    distance, _, city = min(candidates)
                    entries[key] = {'name': city['tags'].get('name:en') or city['tags']['name'],
                                    'osm_id': city['id'], 'distance_m': round(distance),
                                    'latitude': city['lat'], 'longitude': city['lon']}
                    del unresolved[key]
            data['provider'] = 'OpenStreetMap city nodes via Overpass API'
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            temporary = cache_path.with_name(cache_path.name + '.tmp')
            temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
            temporary.replace(cache_path)
            time.sleep(1)
        if not unresolved:
            break
    if unresolved:
        raise RuntimeError(f'No OpenStreetMap city within 1000 km of {len(unresolved)} ferry endpoint(s): {list(unresolved)}')
    return {n['id']: entries[city_cache_key(n['coordinate'])] for n in nodes}


def ferry_name(name):
    return re.sub(r'^ferry\s+', '', name, count=1, flags=re.IGNORECASE)


def reverse_geocode_ports(nodes, cache_path, url='https://nominatim.openstreetmap.org/reverse'):
    """Use Nominatim's nearby indexed address; this is not an exact nearest-city search."""
    cache_path = Path(cache_path)
    data = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else {'entries': {}}
    entries = data.setdefault('entries', {})
    for node in nodes:
        coords = node['coordinate']
        key = city_cache_key(coords)
        if key in entries:
            continue
        params = parse.urlencode({'format': 'jsonv2', 'lat': coords[1], 'lon': coords[0],
                                  'zoom': 10, 'addressdetails': 1, 'accept-language': 'en'})
        req = request.Request(url + '?' + params, headers={'User-Agent': 'OverlandMapsRouteTiles/1.0 (https://overlanding.io/)'})
        print(f'Reverse geocoding ferry port {node["id"]}', flush=True)
        try:
            with request.urlopen(req, timeout=30) as response:
                result = json.load(response)
        except (error.URLError, TimeoutError, OSError) as exc:
            raise RuntimeError(f'Reverse geocoding failed at {url}: {exc}') from exc
        address = result.get('address', {})
        name = next((address[k] for k in ('city', 'town', 'municipality', 'village') if address.get(k)), None)
        if not name:
            # A city-level reverse lookup can resolve only to a large rural
            # district. Ask for the more detailed address in that case.
            time.sleep(1.1)
            detail_params = parse.urlencode({'format': 'jsonv2', 'lat': coords[1], 'lon': coords[0],
                                             'zoom': 18, 'addressdetails': 1, 'accept-language': 'en'})
            detail_req = request.Request(url + '?' + detail_params, headers={'User-Agent': 'OverlandMapsRouteTiles/1.0 (https://overlanding.io/)'})
            try:
                with request.urlopen(detail_req, timeout=30) as response:
                    result = json.load(response)
            except (error.URLError, TimeoutError, OSError) as exc:
                raise RuntimeError(f'Reverse geocoding failed at {url}: {exc}') from exc
            address = result.get('address', {})
            name = next((address[k] for k in ('city', 'town', 'municipality', 'village', 'hamlet') if address.get(k)), None)
        if not name and isinstance(result.get('display_name'), str):
            name = result['display_name'].split(',', 1)[0].strip()
        if not name:
            raise RuntimeError(f'No settlement returned for ferry port {node["id"]}: {result.get("display_name", result)}')
        entries[key] = {'name': name, 'osm_type': result.get('osm_type'), 'osm_id': result.get('osm_id'),
                        'method': 'Nominatim reverse geocoding (approximate)'}
        data['provider'] = 'OpenStreetMap Nominatim reverse geocoding (approximate)'
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = cache_path.with_name(cache_path.name + '.tmp')
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        temporary.replace(cache_path)
        time.sleep(1.1)
    return {n['id']: entries[city_cache_key(n['coordinate'])] for n in nodes}


def mapbox_geocode_ports(nodes, cache_path, token, hints=None):
    """Store Mapbox permanent reverse-geocoding results in a separate cache."""
    if not token:
        raise ValueError('MAPBOX_ACCESS_TOKEN is required for Mapbox geocoding')
    cache_path = Path(cache_path)
    data = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else {'entries': {}}
    if data.get('provider') not in (None, 'Mapbox permanent reverse geocoding'):
        raise ValueError('Choose a separate cache for Mapbox geocoding results')
    entries = data.setdefault('entries', {})
    for node in nodes:
        coords = node['coordinate']
        key = city_cache_key(coords)
        if key in entries:
            continue
        print(f'Looking up Mapbox place for ferry port {node["id"]}', flush=True)
        features = []
        geod = Geod(ellps='WGS84')
        # Reverse geocoding may return nothing just offshore. Sample nearby
        # coordinates in widening rings until Mapbox returns a place.
        for radius in (0, 3000, 10000):
            candidates = []
            bearings = (0,) if radius == 0 else range(0, 360, 45)
            for bearing in bearings:
                lon, lat, _ = geod.fwd(coords[0], coords[1], bearing, radius)
                params = parse.urlencode({'longitude': lon, 'latitude': lat, 'types': 'place',
                                          'permanent': 'true', 'language': 'en', 'access_token': token})
                req = request.Request('https://api.mapbox.com/search/geocode/v6/reverse?' + params,
                                      headers={'User-Agent': 'OverlandMapsRouteTiles/1.0'})
                try:
                    with request.urlopen(req, timeout=30) as response:
                        result = json.load(response)
                except error.HTTPError as exc:
                    raise RuntimeError(f'Mapbox geocoding failed for {node["id"]}: HTTP {exc.code} {exc.reason}') from None
                except (error.URLError, TimeoutError, OSError) as exc:
                    raise RuntimeError(f'Mapbox geocoding failed for {node["id"]}: {exc.reason if isinstance(exc, error.URLError) else exc}') from None
                for feature in result.get('features', []):
                    center = feature.get('geometry', {}).get('coordinates', [lon, lat])
                    _, _, distance = geod.inv(coords[0], coords[1], center[0], center[1])
                    candidates.append((distance, feature))
            if candidates:
                features = [min(candidates, key=lambda item: item[0])[1]]
                break
        method = 'Mapbox permanent reverse geocoding, place'
        if not features and (hints or {}).get(node['id']):
            hint = hints[node['id']]
            print(f'Looking up ferry destination name {hint}', flush=True)
            params = parse.urlencode({'q': hint, 'proximity': f'{coords[0]},{coords[1]}', 'types': 'place',
                                      'permanent': 'true', 'language': 'en', 'limit': 1, 'access_token': token})
            req = request.Request('https://api.mapbox.com/search/geocode/v6/forward?' + params,
                                  headers={'User-Agent': 'OverlandMapsRouteTiles/1.0'})
            try:
                with request.urlopen(req, timeout=30) as response:
                    features = json.load(response).get('features', [])
            except error.HTTPError as exc:
                raise RuntimeError(f'Mapbox geocoding failed for {node["id"]}: HTTP {exc.code} {exc.reason}') from None
            except (error.URLError, TimeoutError, OSError) as exc:
                raise RuntimeError(f'Mapbox geocoding failed for {node["id"]}: {exc.reason if isinstance(exc, error.URLError) else exc}') from None
            if features:
                center = features[0].get('geometry', {}).get('coordinates')
                if not center or geod.inv(coords[0], coords[1], center[0], center[1])[2] > 200000:
                    features = []
            method = 'Mapbox permanent forward geocoding, ferry track destination hint'
        if not features:
            raise RuntimeError(f'Mapbox returned no nearby place for ferry port {node["id"]} at {coords}')
        props = features[0].get('properties', {})
        name = props.get('name')
        if not name:
            raise RuntimeError(f'Mapbox returned an unnamed place for ferry port {node["id"]}')
        entries[key] = {'name': name, 'mapbox_id': props.get('mapbox_id'),
                        'method': method, 'search_radius_m': radius}
        data['provider'] = 'Mapbox permanent reverse geocoding'
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = cache_path.with_name(cache_path.name + '.tmp')
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        temporary.replace(cache_path)
    return {n['id']: entries[city_cache_key(n['coordinate'])] for n in nodes}
