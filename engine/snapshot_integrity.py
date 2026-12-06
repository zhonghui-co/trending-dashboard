"""Hash the immutable browser assets before activating a release."""
import hashlib
import json

def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024), b""):
            h.update(chunk)
    return h.hexdigest()

def record(folder):
    hashes={p.name:digest(p) for p in sorted(folder.glob("*.js"))}
    (folder/"checksums.json").write_text(json.dumps(hashes,sort_keys=True),encoding="ascii")

def valid(folder,names):
    try:
        hashes=json.loads((folder/"checksums.json").read_text(encoding="ascii"))
        return isinstance(hashes,dict) and names==set(hashes) and all(digest(folder/n)==hashes[n] for n in names)
    except (OSError,ValueError):
        return False
