"""Kinetag FastAPI backend.

Storage layout, for an image folder ``F``::

    F/frame_0001.jpg
    F/kinetag_labels/frame_0001.jpg.json    <- one label file per image (autosaved)
    F/kinetag_prefill/frame_0001.jpg.json    <- optional model predictions (hook)
    F/kinetag_export_<schema>.json        <- COCO keypoints export
    F/kinetag_trash/                      <- removed images (with their labels)

Label file format (pixel coordinates in the full frame)::

    {
      "image": "frame_0001.jpg", "width": 1920, "height": 1080,
      "schema": "halpe26",
      "persons": [
        {"id": 1,
         "bbox": [x, y, w, h] | null,          # drawn box, null = derive from points
         "keypoints": [[x, y, v] | null, ...]} # v: 2 visible, 1 occluded/guessed,
      ],                                       #    0 not in picture; null = not labelled yet
      "updated": "2026-12-11T20:10:00Z"
    }
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .skeletons import SCHEMAS, DEFAULT_SCHEMA

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
LABEL_DIR = "kinetag_labels"
PREFILL_DIR = "kinetag_prefill"
TRASH_DIR = "kinetag_trash"
BBOX_MARGIN = 0.10  # auto box = points' extent + 10% each side
STATIC_DIR = Path(__file__).resolve().parent.parent / "web"


class State:
    folder: Path = Path.cwd()


state = State()
app = FastAPI(title="Kinetag", docs_url="/api/docs", redoc_url=None)


# ---------------------------------------------------------------- helpers
def _natural_key(s: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def _list_images(folder: Path) -> list[str]:
    if not folder.is_dir():
        return []
    names = [p.name for p in folder.iterdir()
             if p.is_file() and p.suffix.lower() in IMAGE_EXTS and not p.name.startswith(".")]
    return sorted(names, key=_natural_key)


def _image_path(name: str) -> Path:
    # Only bare file names inside the open folder are allowed.
    if not name or name != os.path.basename(name) or name.startswith("."):
        raise HTTPException(400, "bad image name")
    p = state.folder / name
    if p.suffix.lower() not in IMAGE_EXTS or not p.is_file():
        raise HTTPException(404, f"image not found: {name}")
    return p


def _label_path(name: str) -> Path:
    return state.folder / LABEL_DIR / (name + ".json")


def _read_json(p: Path):
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _atomic_write_json(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp_", suffix=".json", dir=p.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=1)
        os.replace(tmp, p)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _status(label) -> str:
    if not label:
        return "empty"
    persons = label.get("persons") or []
    kps = [k for p in persons for k in (p.get("keypoints") or [])]
    if not kps or all(k is None for k in kps):
        return "empty"
    if all(k is not None for k in kps):
        return "done"
    return "partial"


def _person_bbox(person, width, height):
    """Drawn box if present, else the labelled points' extent plus a margin."""
    if person.get("bbox"):
        x, y, w, h = person["bbox"]
        return [float(x), float(y), float(w), float(h)], False
    pts = [k for k in person.get("keypoints") or [] if k and k[2] > 0]
    if not pts:
        return None, True
    xs = [k[0] for k in pts]
    ys = [k[1] for k in pts]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    mx = max((x1 - x0) * BBOX_MARGIN, 4.0)
    my = max((y1 - y0) * BBOX_MARGIN, 4.0)
    x0, y0 = max(0.0, x0 - mx), max(0.0, y0 - my)
    x1 = min(float(width or x1 + mx), x1 + mx)
    y1 = min(float(height or y1 + my), y1 + my)
    return [round(x0, 2), round(y0, 2), round(x1 - x0, 2), round(y1 - y0, 2)], True


# ---------------------------------------------------------------- API
@app.get("/api/config")
def get_config():
    return {"folder": str(state.folder), "schemas": SCHEMAS, "default_schema": DEFAULT_SCHEMA,
            "label_dir": LABEL_DIR, "prefill_dir": PREFILL_DIR}


class FolderReq(BaseModel):
    folder: str


@app.post("/api/folder")
def set_folder(req: FolderReq):
    p = Path(os.path.expanduser(req.folder.strip())).resolve()
    if not p.is_dir():
        raise HTTPException(404, f"folder not found: {p}")
    state.folder = p
    return {"folder": str(p)}


@app.get("/api/images")
def list_images():
    out = []
    for name in _list_images(state.folder):
        label = _read_json(_label_path(name))
        persons = (label or {}).get("persons") or []
        out.append({"name": name, "status": _status(label), "persons": len(persons)})
    return {"folder": str(state.folder), "images": out}


@app.get("/api/image/{name}")
def get_image(name: str):
    return FileResponse(_image_path(name), headers={"Cache-Control": "no-cache"})


@app.get("/api/labels/{name}")
def get_labels(name: str):
    _image_path(name)
    label = _read_json(_label_path(name))
    return label or {"image": name, "persons": [], "schema": None}


class Label(BaseModel):
    image: str
    width: int
    height: int
    schema_id: str = Field(alias="schema")
    persons: list[dict]


@app.put("/api/labels/{name}")
def put_labels(name: str, label: Label):
    _image_path(name)
    if label.schema_id not in SCHEMAS:
        raise HTTPException(400, "unknown schema")
    n = len(SCHEMAS[label.schema_id]["names"])
    persons = []
    for i, p in enumerate(label.persons):
        kps = list(p.get("keypoints") or [])[:n]
        kps += [None] * (n - len(kps))
        clean = []
        for k in kps:
            if k is None:
                clean.append(None)
            else:
                x, y, v = float(k[0]), float(k[1]), int(k[2])
                if v not in (0, 1, 2):
                    raise HTTPException(400, "visibility must be 0, 1 or 2")
                clean.append([round(x, 2), round(y, 2), v] if v else [0, 0, 0])
        bbox = p.get("bbox")
        if bbox is not None:
            bbox = [round(float(b), 2) for b in bbox][:4]
        persons.append({"id": int(p.get("id") or i + 1), "bbox": bbox, "keypoints": clean})
    data = {"image": name, "width": label.width, "height": label.height, "schema": label.schema_id,
            "persons": persons,
            "updated": _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    path = _label_path(name)
    if not persons and path.exists():
        path.unlink()  # nothing labelled any more
    elif persons:
        _atomic_write_json(path, data)
    return {"ok": True, "status": _status(data)}


@app.get("/api/prefill/{name}")
def get_prefill(name: str):
    """Hook for model pre-fill: returns predictions saved by any external script in
    F/kinetag_prefill/<image file name>.json, using the label-file format (scores
    in place of visibility are accepted: score >= 0.3 -> visible, else occluded)."""
    _image_path(name)
    p = state.folder / PREFILL_DIR / (name + ".json")
    if not p.exists():
        p = state.folder / PREFILL_DIR / (Path(name).stem + ".json")
    data = _read_json(p)
    if data is None:
        raise HTTPException(404, f"no predictions in {PREFILL_DIR}/ for {name}")
    for person in data.get("persons", []):
        kps = []
        for k in person.get("keypoints") or []:
            if k is None:
                kps.append(None)
                continue
            x, y, s = float(k[0]), float(k[1]), k[2]
            # integers 0/1/2 are visibility flags, anything else is a model score
            v = s if isinstance(s, int) and s in (0, 1, 2) else (2 if float(s) >= 0.3 else 1)
            kps.append([x, y, v])
        person["keypoints"] = kps
    return data


@app.post("/api/upload")
async def upload(files: list[UploadFile] = File(...)):
    saved = []
    for f in files:
        base = os.path.basename(f.filename or "")
        stem, ext = os.path.splitext(base)
        if ext.lower() not in IMAGE_EXTS or not stem:
            continue
        target = state.folder / base
        i = 1
        while target.exists():
            target = state.folder / f"{stem}_{i}{ext}"
            i += 1
        with open(target, "wb") as out:
            while chunk := await f.read(1 << 20):
                out.write(chunk)
        saved.append(target.name)
    if not saved:
        raise HTTPException(400, "no images in upload (jpg, png, bmp, webp)")
    return {"saved": saved}


class RenameReq(BaseModel):
    name: str
    new_name: str


@app.post("/api/rename")
def rename_image(req: RenameReq):
    src = _image_path(req.name)
    new = req.new_name.strip()
    if not Path(new).suffix:
        new += src.suffix                      # keep the extension if none typed
    if (not new or new != os.path.basename(new) or new.startswith(".")
            or Path(new).suffix.lower() not in IMAGE_EXTS or any(c in new for c in '<>:"\\|?*')):
        raise HTTPException(400, "invalid name (keep an image extension such as .jpg or .png)")
    dst = state.folder / new
    if dst.exists():
        raise HTTPException(409, f"{new} already exists")
    src.rename(dst)
    for d in (LABEL_DIR, PREFILL_DIR):        # labels and predictions follow the image
        old_side = state.folder / d / (req.name + ".json")
        if old_side.exists():
            if d == LABEL_DIR:
                data = _read_json(old_side) or {}
                data["image"] = new
                _atomic_write_json(state.folder / d / (new + ".json"), data)
                old_side.unlink()
            else:
                old_side.rename(state.folder / d / (new + ".json"))
    return {"name": new}


class RemoveReq(BaseModel):
    name: str


@app.post("/api/remove")
def remove_image(req: RemoveReq):
    """Moves the image (and its label file) into F/kinetag_trash/ - nothing is deleted."""
    src = _image_path(req.name)
    trash = state.folder / TRASH_DIR
    (trash / LABEL_DIR).mkdir(parents=True, exist_ok=True)
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    dst = trash / req.name
    if dst.exists():
        dst = trash / f"{src.stem}_{stamp}{src.suffix}"
    shutil.move(str(src), dst)
    lab = _label_path(req.name)
    if lab.exists():
        shutil.move(str(lab), trash / LABEL_DIR / (dst.name + ".json"))
    return {"moved_to": str(dst)}


@app.get("/api/export")
def export_coco(schema: str = DEFAULT_SCHEMA, include_partial: bool = True):
    """Write and return one COCO keypoints file for the whole folder."""
    if schema not in SCHEMAS:
        raise HTTPException(400, "unknown schema")
    sch = SCHEMAS[schema]
    n = len(sch["names"])
    images, annotations = [], []
    skipped_partial = 0
    ann_id = 1
    for img_id, name in enumerate(_list_images(state.folder), start=1):
        label = _read_json(_label_path(name))
        st = _status(label)
        if st == "empty":
            continue
        if st == "partial" and not include_partial:
            skipped_partial += 1
            continue
        w, h = label.get("width"), label.get("height")
        images.append({"id": img_id, "file_name": name, "width": w, "height": h})
        for person in label.get("persons") or []:
            kps = list(person.get("keypoints") or [])[:n]
            kps += [None] * (n - len(kps))
            flat, num = [], 0
            for k in kps:
                if k is None or k[2] == 0:
                    flat += [0, 0, 0]
                else:
                    flat += [k[0], k[1], int(k[2])]
                    num += 1
            if num == 0 and not person.get("bbox"):
                continue
            bbox, _ = _person_bbox(person, w, h)
            if bbox is None:
                continue
            annotations.append({
                "id": ann_id, "image_id": img_id, "category_id": 1, "iscrowd": 0,
                "bbox": bbox, "area": round(bbox[2] * bbox[3], 2),
                "num_keypoints": num, "keypoints": flat,
            })
            ann_id += 1
    coco = {
        "info": {"description": f"Kinetag export ({schema})",
                 "date_created": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")},
        "images": images,
        "annotations": annotations,
        "categories": [{
            "id": 1, "name": "person", "supercategory": "person",
            "keypoints": sch["names"],
            # COCO skeleton links are 1-based
            "skeleton": [[a + 1, b + 1] for a, b in sch["skeleton"]],
        }],
    }
    out = state.folder / f"kinetag_export_{schema}.json"
    _atomic_write_json(out, coco)
    return JSONResponse({"path": str(out), "images": len(images), "annotations": len(annotations),
                         "skipped_partial": skipped_partial})


@app.get("/api/export/download")
def export_download(schema: str = DEFAULT_SCHEMA):
    out = state.folder / f"kinetag_export_{schema}.json"
    if not out.exists():
        raise HTTPException(404, "export first")
    return FileResponse(out, filename=out.name, media_type="application/json")


app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="web")
