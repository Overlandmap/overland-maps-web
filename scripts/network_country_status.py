"""Read country overlanding statuses shared by network exports."""

import json
from pathlib import Path


def extract_country_statuses(countries):
    statuses = {}
    for country in countries:
        properties = country.get("properties") if isinstance(country, dict) else None
        parameters = (country.get("parameters") or (properties.get("parameters") if isinstance(properties, dict) else None) or {}) if isinstance(country, dict) else {}
        status = parameters.get("overlanding")
        if status is None and isinstance(properties, dict):
            status = properties.get("overlanding")
        if not isinstance(status, int) or isinstance(status, bool) or status not in range(4):
            continue
        codes = [
            parameters.get("adm0_a3"),
            parameters.get("iso_a3"),
            country.get("id") if isinstance(country, dict) else None,
            country.get("iso_a3") if isinstance(country, dict) else None,
            properties.get("ADM0_A3") if isinstance(properties, dict) else None,
            properties.get("ISO_A3") if isinstance(properties, dict) else None,
            properties.get("id") if isinstance(properties, dict) else None,
        ]
        for code in codes:
            if isinstance(code, str) and code.strip() and code.strip() != "-99":
                statuses[code.strip().upper()] = status
    return statuses


def load_country_statuses(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if isinstance(data, dict) and "countries" in data:
        return extract_country_statuses(data["countries"])
    if isinstance(data, dict) and "features" in data:
        return extract_country_statuses(data["features"])
    if isinstance(data, list):
        return extract_country_statuses(data)
    return {}


def overlanding_status(countries, statuses):
    known = [statuses[code.strip().upper()] for code in countries if isinstance(code, str) and code.strip().upper() in statuses]
    return min(known) if known else None
