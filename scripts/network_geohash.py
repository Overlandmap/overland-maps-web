"""Geohashes for route-network nodes (longitude, latitude coordinates)."""

import math

GEOHASH_PRECISION = 7
_ALPHABET = "0123456789bcdefghjkmnpqrstuvwxyz"


def geohash(coordinate, precision=GEOHASH_PRECISION):
    lon, lat = coordinate[:2]
    if (not math.isfinite(lon) or not math.isfinite(lat)
            or not -180 <= lon <= 180 or not -90 <= lat <= 90):
        raise ValueError(f"Invalid geohash coordinate: {coordinate}")
    lon_min, lon_max, lat_min, lat_max = -180.0, 180.0, -90.0, 90.0
    result, value, count, even = [], 0, 0, True
    while len(result) < precision:
        if even:
            midpoint = (lon_min + lon_max) / 2
            bit = lon >= midpoint
            if bit:
                lon_min = midpoint
            else:
                lon_max = midpoint
        else:
            midpoint = (lat_min + lat_max) / 2
            bit = lat >= midpoint
            if bit:
                lat_min = midpoint
            else:
                lat_max = midpoint
        value = (value << 1) | bit
        count += 1
        even = not even
        if count == 5:
            result.append(_ALPHABET[value])
            value = count = 0
    return "".join(result)
