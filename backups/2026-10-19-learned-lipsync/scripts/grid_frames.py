"""Decode GRID videos (.cache/grid.nosync/clips/<talker>/<id>.mpg) into JPEG frames
(.cache/grid.nosync/frames/<talker>/<id>/000.jpg …) for the MediaPipe pass.
    python3 scripts/grid_frames.py        (needs OpenCV: pip's opencv-python)
"""
import glob
import os

import cv2

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".cache", "grid.nosync")

n_clips = 0
for mpg in sorted(glob.glob(os.path.join(ROOT, "clips", "*", "*.mpg"))):
    talker, clip = mpg.split(os.sep)[-2], os.path.basename(mpg)[:-4]
    out = os.path.join(ROOT, "frames", talker, clip)
    if os.path.exists(os.path.join(out, "done")):
        continue
    os.makedirs(out, exist_ok=True)
    cap = cv2.VideoCapture(mpg)
    i = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        cv2.imwrite(os.path.join(out, f"{i:03d}.jpg"), frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
        i += 1
    open(os.path.join(out, "done"), "w").write(str(i))
    n_clips += 1
print(f"decoded {n_clips} clips")
