#!/usr/bin/env python3
"""Start Kinetag.

    python run.py                       # labels images in ./images
    python run.py --images /path/frames # any folder of jpg/png images
    python run.py --host 0.0.0.0        # let others on your network open it
"""
import argparse
import os
import sys
import threading
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _ensure_deps():
    try:
        import fastapi, uvicorn, multipart  # noqa: F401
        return
    except ImportError:
        pass
    venv_py = HERE / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if venv_py.exists() and Path(sys.prefix).resolve() != (HERE / ".venv").resolve():
        os.execv(str(venv_py), [str(venv_py), *sys.argv])
    sys.exit("Kinetag needs fastapi, uvicorn and python-multipart:\n"
             f"    python -m pip install -r {HERE / 'requirements.txt'}")


def main():
    ap = argparse.ArgumentParser(description="Kinetag keypoint labelling tool")
    ap.add_argument("--images", default=str(HERE / "images"), help="folder of images to label")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    _ensure_deps()
    import uvicorn
    sys.path.insert(0, str(HERE))
    from kinetag.server import app, state

    folder = Path(os.path.expanduser(args.images)).resolve()
    folder.mkdir(parents=True, exist_ok=True)
    state.folder = folder

    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{args.port}"
    print(f"Kinetag: labelling {folder}\nOpen {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
