"""Side-by-side clip of two bench recordings, each from its own pick-up command, with labels.

    python3 scripts/vidu-bench/compare_clip.py <out.mp4> <seconds> <tagL> <labelL> <tagR> <labelR> [--right-frames=<dir>]

Each side starts 1 s before its session's first pick-up command (from the event log). --right-frames uses an
offline rendering (frame images, e.g. with the hand tremor) instead of the right session's own video.
"""
import json
import os
import sys

import cv2
import numpy as np

OUT = os.path.join(os.path.dirname(__file__), '..', '..', '.cache', 'vidu-bench')


def video_frames(tag):
    run = json.load(open(os.path.join(OUT, f'{tag}.json')))
    cap = cv2.VideoCapture(os.path.join(OUT, run['video']))
    fps = cap.get(cv2.CAP_PROP_FPS)
    frames = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        frames.append(f)
    t_stop = next(e['t'] for e in run['events'] if e['kind'] == 'stopped')
    offset = t_stop - len(frames) / fps
    pick = next(e['t'] for e in run['events'] if e['kind'] == 'pick')
    return frames, fps, pick - offset


def main():
    out, secs, tl, ll, tr, lr = sys.argv[1:7]
    secs = float(secs)
    fl, fps, pl = video_frames(tl)
    fr, fps_r, pr = video_frames(tr)
    rf = next((a.split('=', 1)[1] for a in sys.argv[7:] if a.startswith('--right-frames=')), None)
    if rf:
        names = sorted(n for n in os.listdir(os.path.join(OUT, rf)) if n.endswith('.jpg'))
        fr = [cv2.imread(os.path.join(OUT, rf, n)) for n in names]
    h, w = fl[0].shape[:2]
    W, H = 960, int(960 * h / w)
    writer = None
    for codec in ('avc1', 'mp4v'):
        writer = cv2.VideoWriter(out, cv2.VideoWriter_fourcc(*codec), fps, (2 * W, H + 40))
        if writer.isOpened():
            break
    n = int(secs * fps)
    i0l, i0r = int((pl - 1) * fps), int((pr - 1) * fps_r)
    for k in range(n):
        a = fl[min(len(fl) - 1, i0l + k)]
        b = fr[min(len(fr) - 1, i0r + int(k * fps_r / fps))]
        canvas = np.full((H + 40, 2 * W, 3), 255, np.uint8)
        canvas[40:, :W] = cv2.resize(a, (W, H))
        canvas[40:, W:] = cv2.resize(b, (W, H))
        t = k / fps - 1
        for x, label in ((10, ll), (W + 10, lr)):
            cv2.putText(canvas, label, (x, 27), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2, cv2.LINE_AA)
        cv2.putText(canvas, f'{t:+.1f} s from "pick up the cup"', (2 * W - 330, 27), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (90, 90, 90), 1, cv2.LINE_AA)
        writer.write(canvas)
    writer.release()
    print(out, f'{n} frames, {secs} s')


if __name__ == '__main__':
    main()
