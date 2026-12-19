"""Independent Python verifier for the AgentCity lab Work Proof v1 digest.

Shares no code with the Node implementation: it re-derives the canonical
bytes from the published rules and recomputes each test vector's digest.
Standard library only. Run: python3 -I packages/work-proof/verify.py
"""
import hashlib
import json
import sys
from pathlib import Path

SCHEMA = "agentcity.work-proof.lab.v1"
DOMAIN = (SCHEMA + "\n").encode("utf-8")


def canonicalize(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonicalize(v) for v in value) + "]"
    if isinstance(value, dict):
        # RFC 8785 orders keys by UTF-16 code units, not code points.
        keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonicalize(value[k]) for k in keys) + "}"
    raise ValueError(f"unsupported type: {type(value).__name__}")


def digest_hex(envelope):
    return hashlib.sha256(DOMAIN + canonicalize(envelope).encode("utf-8")).hexdigest()


def main():
    path = Path(__file__).resolve().parents[2] / "tests" / "vectors" / "work-proof-lab-v1.json"
    vectors = json.loads(path.read_text(encoding="utf-8"))["vectors"]
    failures = 0
    for v in vectors:
        canon = canonicalize(v["envelope"])
        got = digest_hex(v["envelope"])
        ok = got == v["digestSha256"] and canon == v["canonical"]
        failures += not ok
        print(("PASS" if ok else "FAIL"), v["name"], got)
    print(f"{len(vectors) - failures}/{len(vectors)} vectors match")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
