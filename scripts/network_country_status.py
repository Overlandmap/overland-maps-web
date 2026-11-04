"""Read country overlanding statuses shared by network exports."""

import json
from pathlib import Path


def load_country_statuses(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    statuses = {}
    for country in data["countries"]:
        parameters = country.get("parameters") or {}
        code = parameters.get("adm0_a3") or country.get("id")
        status = parameters.get("overlanding")
        if code and isinstance(status, int) and not isinstance(status, bool) and status in range(4):
            statuses[code] = status
    return statuses


def overlanding_status(countries, statuses):
    known = [statuses[code] for code in countries if code in statuses]
    return min(known) if known else None
