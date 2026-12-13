"""Renders cards and PDFs with the server package under an app root and writes their hashes.

    python _render_probe.py APP_ROOT IN.json OUT.json

IN.json: {"renders": [{"model", "watermark", "mode"}], "pdfs": [payload]}. A render's "mode" of null
calls render_card_image without asset_mode, so an older server package can run the same jobs. PDFs are
made with ReportLab's invariant mode so equal input gives equal bytes.
"""
import hashlib
import json
import sys

app_root, src, dst = sys.argv[1:4]
sys.path.insert(0, app_root)

from reportlab import rl_config  # noqa: E402

rl_config.invariant = 1

from server.pdf_builder import build_deck_pdf  # noqa: E402
from server.renderer import render_card_image  # noqa: E402

jobs = json.loads(open(src).read())
out = {"renders": [], "pdfs": []}
for job in jobs.get("renders", []):
    args = (job["model"], job.get("watermark"))
    img = render_card_image(*args) if job.get("mode") is None else render_card_image(*args, job["mode"])
    out["renders"].append(f"{img.mode}:{img.size}:{hashlib.sha256(img.tobytes()).hexdigest()}")
for payload in jobs.get("pdfs", []):
    out["pdfs"].append(hashlib.sha256(build_deck_pdf(payload)).hexdigest())
open(dst, "w").write(json.dumps(out))
