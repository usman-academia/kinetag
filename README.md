# Kinetag

Kinetag is a fast, simple tool for labelling human body keypoints on images.
It runs in your browser and saves labels in the standard COCO keypoints format.

## Install

Requires Python 3.9 or newer.

```bash
pip install -r requirements.txt
```

## Run

```bash
python run.py --images path/to/your/images
```

Your browser opens at http://127.0.0.1:8765. Press **H** in the app to see all shortcuts.

## Controls

| Action | Control |
|---|---|
| Place next point (visible) | Left click |
| Place next point (hidden / guessed) | Shift + left click |
| Point not in the picture | S |
| Undo last point | Right click (once per point) |
| Undo / redo | Ctrl+Z / Ctrl+Y |
| Move a point | Drag it (a magnifier appears) |
| Redo a specific point | Click its name in the right panel |
| Zoom in / out | Mouse wheel, or Ctrl + / Ctrl − |
| Move the image | Hold Space and drag |
| Fit image to screen | F |
| Previous / next image | A / D |
| New person | N |
| Draw a box around a person | B, then drag |
| Switch person | Tab |
| Rename or remove an image | Right click it in the left list |

## Output

Everything is saved automatically inside your image folder, after every click.

| File | Contents |
|---|---|
| `kinetag_labels/` | One JSON label file per image |
| `kinetag_export_halpe26.json` | All labels in COCO keypoints format, created with **Export COCO** |
| `kinetag_trash/` | Removed images (move them back to restore) |

Points are saved in full-image pixel coordinates. Visibility follows COCO:
2 = visible, 1 = hidden, 0 = not in picture. Choose 26 or 17 points at the top of the app.
