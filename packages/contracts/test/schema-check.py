"""Independent Draft 2020-12 validation of the published v1 JSON Schema."""
import copy
from datetime import datetime
import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1] / "v1"
schema = json.loads((ROOT / "schemas.json").read_text(encoding="utf-8"))
examples = json.loads((ROOT / "examples.json").read_text(encoding="utf-8"))
Draft202012Validator.check_schema(schema)
formats = FormatChecker()

@formats.checks("date-time", raises=ValueError)
def utc_datetime(value):
    if not isinstance(value, str):
        return True
    datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ")
    return True

def validator(name):
    return Draft202012Validator(
        {"$schema": schema["$schema"], "$defs": schema["$defs"], "$ref": "#/$defs/" + name},
        format_checker=formats,
    )

cases = 0
def check(name, value, valid):
    global cases
    assert validator(name).is_valid(value) == valid, (name, "expected valid" if valid else "expected invalid")
    cases += 1

for name, key in (("append", "message"), ("decision", "decision"), ("effect", "effect"), ("page", "page")):
    check(name, examples[key], True)
check("event", examples["page"]["events"][0], True)
check("intent", examples["effect"]["intent"], True)
for value, ok in (("🧱" * 256, True), ("🧱" * 257, False), ("x\n", False), ("\ud800", False), ("a\u007f", False)):
    check("append", dict(examples["message"], id=value), ok)
for value, ok in (("x" * 512, True), ("x" * 513, False), ("\u0000", False)):
    check("page", dict(examples["page"], nextCursor=value), ok)
for value in ("4\n", "04", 4, "-1", "1234567890123456789"):
    check("page", dict(examples["page"], epoch=value), False)
for value in ("2026-02-30T12:00:00.000Z", "2026-12-27T12:00:61.000Z", "2026-12-27T12:00:00+00:00"):
    page = copy.deepcopy(examples["page"])
    page["events"][0]["at"] = value
    check("page", page, False)
check("append", dict(examples["message"], unknown=True), False)
check("append", dict(examples["message"], parts=[]), False)
check("append", dict(examples["message"], mentions=["x", "x"]), False)
check("append", dict(examples["message"], parts=[{"kind": "text", "text": "x" * 32769}]), False)
check("page", dict(examples["page"], future="ignored"), True)
check("decision", dict(examples["decision"], decision="approve_always"), False)
check("effect", dict(examples["effect"], v=2), False)
print(f"Independent Draft 2020-12: {cases} cases passed, date-time checking enabled")
