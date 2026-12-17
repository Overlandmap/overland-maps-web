"""Hand-maintained segment attributes, read from Firestore and merged into the network.

The Firestore ``segment`` collection has one document per segment, and the
document ID is the segment's geohash ID. Besides the data the uploader writes,
those documents can carry the attributes below. Only values that exist (are not
null) are copied into the segmented network JSON; a missing field means "no
information", and the app interprets it with the defaults given here.

| Field             | Type    | Applies to | Meaning                                         |
| ----------------- | ------- | ---------- | ----------------------------------------------- |
| duration_hours    | integer | all        | duration of the segment in hours                |
| duration_days     | integer | all        | duration of the segment in days                 |
| escort            | boolean | land       | true = an escort is needed; false/null = normal |
| permit            | boolean | land       | true = a permit is needed; false/null = free    |
| road_speed        | enum    | land       | 0/null unknown, 1 very slow (0-15 km/h),        |
|                   |         |            | 2 slow (15-60), 3 normal (60-100), 4 fast       |
|                   |         |            | (100-130)                                       |
| unpaved           | boolean | land       | unpaved road; null = false                      |
| is_open           | int64   | all        | status of the segment, copied unchanged         |
| shipping_transport | enum   | shipping   | roro, container, flight, truck or train;       |
|                   |         |            | null = other                                    |
| port1, port2      | string  | ferry,     | Firestore-maintained names for the segment's   |
|                   |         | shipping   | start and end ports                            |
| bike_only         | boolean | ferry,     | true = only bikes are carried;                  |
|                   |         | shipping   | false/null = any vehicle                        |
| passenger_only    | boolean | ferry      | true = only passengers and bicycles are         |
|                   |         |            | carried; false/null = vehicles too              |
| comment           | string  | ferry,     | free-text note shown in the ferry and shipping  |
|                   |         | shipping   | viewer; empty strings are ignored               |
| driver_excluded   | boolean | ferry      | true = the driver must travel separately,       |
|                   |         |            | false/null = the driver travels with the vehicle |
"""
import json
import os
from collections import Counter
from pathlib import Path

LAND, FERRY, SHIPPING = "land", "ferry", "shipping"
ALL_MODES = (LAND, FERRY, SHIPPING)
ROAD_SPEEDS = (0, 1, 2, 3, 4)
SHIPPING_TRANSPORTS = ("roro", "container", "flight", "truck", "train")
SEGMENT_COLLECTION = "segment"
REPO_ROOT = Path(__file__).resolve().parent.parent

# field name -> (value type, modes the field applies to)
ATTRIBUTE_FIELDS = {
    "duration_hours": ("int", ALL_MODES),
    "duration_days": ("int", ALL_MODES),
    "escort": ("bool", (LAND,)),
    "permit": ("bool", (LAND,)),
    "road_speed": ("enum", (LAND,)),
    "unpaved": ("bool", (LAND,)),
    "is_open": ("int64", ALL_MODES),  # imported as is: any integer, no range check
    "shipping_transport": ("transport", (SHIPPING,)),
    "port1": ("text", (FERRY, SHIPPING)),
    "port2": ("text", (FERRY, SHIPPING)),
    "driver_excluded": ("bool", (FERRY,)),
    "bike_only": ("bool", (FERRY, SHIPPING)),
    "passenger_only": ("bool", (FERRY,)),
    "comment": ("text", (FERRY, SHIPPING)),
}


def log(message):
    print(message, flush=True)


def parse_value(name, value):
    """Return the value as stored in the network, or raise ValueError."""
    kind = ATTRIBUTE_FIELDS[name][0]
    if kind == "transport":
        if isinstance(value, str) and value in SHIPPING_TRANSPORTS:
            return value
    elif kind == "bool":
        if isinstance(value, bool):
            return value
    elif kind == "text":
        if isinstance(value, str) and value.strip():
            return value.strip()
    elif not isinstance(value, bool):  # bool is an int subclass, but True is not a number
        if isinstance(value, float) and value.is_integer():
            value = int(value)
        if isinstance(value, int) and (kind == "int64" or (value in ROAD_SPEEDS if kind == "enum" else value >= 0)):
            return value
    expected = {
        "bool": "a boolean",
        "enum": "a road speed 0-4",
        "int64": "an integer",
        "transport": "one of " + ", ".join(SHIPPING_TRANSPORTS),
        "text": "a non-empty string",
    }.get(kind, "a non-negative integer")
    raise ValueError(f"{name} must be {expected}, got {value!r}")


def segment_attribute_values(segment):
    """The attribute values present on a segment (used when exporting it)."""
    return {name: segment[name] for name in ATTRIBUTE_FIELDS if segment.get(name) is not None}


def apply_segment_attributes(network, documents):
    """Copy attribute values from Firestore documents onto the network's segments.

    ``documents`` maps a document ID to its fields. Firestore is the source of
    truth, so any attributes already on a segment are cleared first. Values of
    the wrong type, or for a mode the field does not apply to, are not copied
    and are listed in the report.
    """
    segments = network["segments"]
    ids = {segment["id"] for segment in segments}
    applied, ignored, invalid = Counter(), [], []
    with_document = with_values = 0
    for segment in segments:
        for name in ATTRIBUTE_FIELDS:
            segment.pop(name, None)
        document = documents.get(segment["id"])
        if document is None:
            continue
        with_document += 1
        mode = segment.get("mode", LAND)
        found = False
        for name, (_, modes) in ATTRIBUTE_FIELDS.items():
            value = document.get(name)
            if value is None:
                continue
            if mode not in modes:
                ignored.append({"segment_id": segment["id"], "field": name, "mode": mode})
                continue
            try:
                segment[name] = parse_value(name, value)
            except ValueError as error:
                invalid.append({"segment_id": segment["id"], "field": name, "value": repr(value), "problem": str(error)})
                continue
            applied[name] += 1
            found = True
        with_values += found
    # Hand-entered values for IDs that are not in this network would silently disappear.
    orphans = sorted(doc_id for doc_id, document in documents.items()
                     if doc_id not in ids and any(document.get(name) is not None for name in ATTRIBUTE_FIELDS))
    report = {
        "firestore_documents": len(documents),
        "segments_with_document": with_document,
        "segments_without_document": len(segments) - with_document,
        "segments_with_attributes": with_values,
        "values_applied": {name: applied[name] for name in ATTRIBUTE_FIELDS if applied[name]},
        "ignored_not_applicable": ignored,
        "invalid_values": invalid,
        "orphan_documents_with_attributes": orphans,
    }
    network.setdefault("report", {})["segment_attributes"] = report
    warnings = network["report"].setdefault("warnings", [])
    if ignored:
        warnings.append(f"{len(ignored)} segment attribute value(s) in Firestore do not apply to the segment's mode and were ignored.")
    if invalid:
        warnings.append(f"{len(invalid)} segment attribute value(s) in Firestore have an invalid type or value and were ignored.")
    if orphans:
        warnings.append(f"{len(orphans)} Firestore segment document(s) have attributes but their ID is not in this network "
                        "(segment IDs change when tracks change); their values are not used.")
    log(f"Segment attributes: {with_document}/{len(segments)} segments have a Firestore document, "
        f"{with_values} carry attribute values ({sum(applied.values())} values)")
    for label, items in (("not applicable to the segment mode", ignored), ("invalid", invalid)):
        if items:
            log(f"  WARNING: {len(items)} value(s) {label}, for example {items[0]}")
    if orphans:
        log(f"  WARNING: {len(orphans)} Firestore document(s) with attributes are not in this network, for example {orphans[0]}")
    return report


def _env_value(name):
    """Environment variable, falling back to .env.local and .env in the repository root."""
    if os.environ.get(name):
        return os.environ[name]
    for path in (REPO_ROOT / ".env.local", REPO_ROOT / ".env"):
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            key, separator, value = line.strip().partition("=")
            if separator and key.strip() == name:
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                    value = value[1:-1]
                if value:
                    return value
    return None


def firestore_client(project=None):
    """A Firestore client for the emulator, a service account key, or default credentials."""
    try:
        from google.cloud import firestore
    except ImportError:
        raise RuntimeError("Reading segment attributes needs google-cloud-firestore: pip install -r "
                           "scripts/requirements-route-segmentation.txt (or pass --skip-firestore)") from None
    if os.environ.get("FIRESTORE_EMULATOR_HOST"):
        # The emulator needs no credentials; never read the real key in this mode.
        return firestore.Client(project=project or "demo-overland")
    key_text = _env_value("FIREBASE_SERVICE_ACCOUNT_KEY")
    account = None
    if key_text:
        try:
            account = json.loads(key_text)
        except ValueError:
            raise RuntimeError("FIREBASE_SERVICE_ACCOUNT_KEY must contain valid JSON") from None
    if project and account and account.get("project_id") and account["project_id"] != project:
        raise RuntimeError("The service account project does not match --firestore-project")
    project = project or (account or {}).get("project_id") or _env_value("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
    if not project:
        raise RuntimeError("No Firebase project: pass --firestore-project or set FIREBASE_SERVICE_ACCOUNT_KEY (or pass --skip-firestore)")
    if account:
        from google.oauth2 import service_account
        return firestore.Client(project=project, credentials=service_account.Credentials.from_service_account_info(account))
    return firestore.Client(project=project)


def fetch_segment_documents(project=None, client=None):
    """Read the attribute fields of every document in the ``segment`` collection.

    Returns ``{document_id: {field: value}}``. Only the attribute fields are
    requested, so the geometry subcollections and the other fields are not read.
    This only reads from Firestore.
    """
    client = client or firestore_client(project)
    documents = {document.id: document.to_dict() or {}
                 for document in client.collection(SEGMENT_COLLECTION).select(list(ATTRIBUTE_FIELDS)).stream()}
    log(f"Read {len(documents)} segment documents from Firestore project {client.project}")
    return documents
