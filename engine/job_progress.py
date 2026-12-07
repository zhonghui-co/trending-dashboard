"""Expose the current writer's phase to the local dashboard, including CLI jobs."""
import json
import os

path = None

def report(stage, **details):
    if path is None:
        return
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(pid=os.getpid(), stage=stage, **details), ensure_ascii=False), encoding="utf8")
    os.replace(temp, path)
