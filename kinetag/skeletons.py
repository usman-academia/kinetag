"""Keypoint sets Kinetag can label.

The Halpe-26 order is the one used by RTMPose / MMPose (``halpe26``): its first
17 points are exactly the COCO-17 points in COCO order, so a 26-point label can
be exported as COCO-17 by keeping the first 17 entries.
"""

HALPE26_NAMES = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
    "head", "neck", "hip",
    "left_big_toe", "right_big_toe", "left_small_toe", "right_small_toe",
    "left_heel", "right_heel",
]

COCO17_NAMES = HALPE26_NAMES[:17]


def _links(names, pairs):
    idx = {n: i for i, n in enumerate(names)}
    return [[idx[a], idx[b]] for a, b in pairs]


_COCO_PAIRS = [
    ("left_ankle", "left_knee"), ("left_knee", "left_hip"),
    ("right_ankle", "right_knee"), ("right_knee", "right_hip"),
    ("left_hip", "right_hip"),
    ("left_shoulder", "left_hip"), ("right_shoulder", "right_hip"),
    ("left_shoulder", "right_shoulder"),
    ("left_shoulder", "left_elbow"), ("right_shoulder", "right_elbow"),
    ("left_elbow", "left_wrist"), ("right_elbow", "right_wrist"),
    ("left_eye", "right_eye"), ("nose", "left_eye"), ("nose", "right_eye"),
    ("left_eye", "left_ear"), ("right_eye", "right_ear"),
    ("left_ear", "left_shoulder"), ("right_ear", "right_shoulder"),
]

_HALPE_PAIRS = [
    ("left_ankle", "left_knee"), ("left_knee", "left_hip"), ("left_hip", "hip"),
    ("right_ankle", "right_knee"), ("right_knee", "right_hip"), ("right_hip", "hip"),
    ("head", "neck"), ("neck", "hip"),
    ("neck", "left_shoulder"), ("left_shoulder", "left_elbow"), ("left_elbow", "left_wrist"),
    ("neck", "right_shoulder"), ("right_shoulder", "right_elbow"), ("right_elbow", "right_wrist"),
    ("left_eye", "right_eye"), ("nose", "left_eye"), ("nose", "right_eye"),
    ("left_eye", "left_ear"), ("right_eye", "right_ear"),
    ("left_ear", "left_shoulder"), ("right_ear", "right_shoulder"),
    ("left_ankle", "left_big_toe"), ("left_ankle", "left_small_toe"), ("left_ankle", "left_heel"),
    ("right_ankle", "right_big_toe"), ("right_ankle", "right_small_toe"), ("right_ankle", "right_heel"),
]


def _side(name):
    if name.startswith("left_"):
        return "L"
    if name.startswith("right_"):
        return "R"
    return "C"


SCHEMAS = {
    "halpe26": {
        "id": "halpe26",
        "label": "Halpe 26 (COCO 17 + head, neck, hip, feet)",
        "names": HALPE26_NAMES,
        "skeleton": _links(HALPE26_NAMES, _HALPE_PAIRS),
        "sides": [_side(n) for n in HALPE26_NAMES],
    },
    "coco17": {
        "id": "coco17",
        "label": "COCO 17",
        "names": COCO17_NAMES,
        "skeleton": _links(COCO17_NAMES, _COCO_PAIRS),
        "sides": [_side(n) for n in COCO17_NAMES],
    },
}

DEFAULT_SCHEMA = "halpe26"
