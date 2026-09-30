"""Vidu object-interaction bench: measures one recorded session (run.mjs output).

    python3 scripts/vidu-bench/analyze.py .cache/vidu-bench/<tag>.json

For each pick-up / put-down cycle it reports, from the video alone:
  - lift: how far the cup rose above its spot on the table (px, and in cup heights)
  - reach: when the hand region started moving after the command, and for how long it moved
  - tremor: oscillation of the held cup (3-12 Hz band power of its tracked position, RMS px, peak Hz)
  - duplicate: a second cup still standing on the table while one is held (template-match peak on the old spot)
  - scene: how much each other object's patch changed from the first frame (end of cycle, hand away),
    which catches objects that moved, merged or morphed
and writes contact sheets (frames every 0.5 s) for looking at the cycles.

Video time is aligned to the event log by the end of the recording (it stops at the hang-up); the
first speech onset is printed as a check.
"""
import json
import math
import os
import sys

import cv2
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, '.cache', 'vidu-bench')


def load(tag_json):
    with open(tag_json) as f:
        run = json.load(f)
    with open(os.path.join(OUT, [n for n in os.listdir(OUT) if n.startswith('scene-')][0])) as f:
        scene = json.load(f)
    return run, scene


def read_frames(path, scale_w=None):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    frames = []
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        frames.append(fr)
    cap.release()
    return frames, fps


def box_px(box, w, h):
    return (int(box['xmin'] / 1000 * w), int(box['ymin'] / 1000 * h), int(box['xmax'] / 1000 * w), int(box['ymax'] / 1000 * h))


def subpixel(res, loc):
    x, y = loc
    dx = dy = 0.0
    if 0 < x < res.shape[1] - 1:
        l, c, r = res[y, x - 1], res[y, x], res[y, x + 1]
        den = l - 2 * c + r
        dx = 0.5 * (l - r) / den if den != 0 else 0.0
    if 0 < y < res.shape[0] - 1:
        u, c, d = res[y - 1, x], res[y, x], res[y + 1, x]
        den = u - 2 * c + d
        dy = 0.5 * (u - d) / den if den != 0 else 0.0
    return x + dx, y + dy


def main(tag_json):
    run, scene = load(tag_json)
    video = os.path.join(OUT, run['video'])
    frames, fps = read_frames(video)
    n = len(frames)
    h, w = frames[0].shape[:2]
    dur = n / fps
    ev = run['events']
    t_stop = next(e['t'] for e in ev if e['kind'] == 'stopped')
    # recording ends at the hang-up: video time = event time - (t_stop - dur)
    offset = t_stop - dur
    to_frame = lambda t: int(round((t - offset) * fps))
    print(f"{run['tag']}: {n} frames, {fps:.1f} fps, {w}x{h}, {dur:.1f} s; event->video offset {offset:.2f} s")

    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in frames]
    objs = {o['name']: box_px(o['box'], w, h) for o in scene['objects']}
    cx0, cy0, cx1, cy1 = objs[run['target']['name']]
    cup_h = cy1 - cy0
    tmpl = gray[0][cy0:cy1, cx0:cx1].copy()
    # search region: right half of the picture, table height and above (where her left hand can take it)
    sx0, sy0 = int(w * 0.40), int(h * 0.25)
    region = lambda g: g[sy0:h, sx0:w]

    track = []  # per frame: (x, y, score, score_at_home)
    for g in gray:
        res = cv2.matchTemplate(region(g), tmpl, cv2.TM_CCOEFF_NORMED)
        _, mx, _, loc = cv2.minMaxLoc(res)
        px, py = subpixel(res, loc)
        home = cv2.matchTemplate(g[max(0, cy0 - 6):cy1 + 6, max(0, cx0 - 6):cx1 + 6], tmpl, cv2.TM_CCOEFF_NORMED).max()
        track.append((px + sx0, py + sy0, float(mx), float(home)))
    track = np.array(track)

    # a second cup anywhere on the table (any size: the phantom cups were ~1.5x too big) while the home spot
    # still shows the cup: that is a duplicate, not a pick-up. Checked on every 3rd frame.
    tx0, ty0 = 0, int(h * 0.45)
    pad = int(cup_h * 0.6)
    extra = np.zeros(n)
    for i in range(0, n, 3):
        g = gray[i][ty0:h, tx0:w].copy()
        g[max(0, cy0 - pad - ty0):cy1 + pad - ty0, max(0, cx0 - pad):cx1 + pad] = 0  # hide the home spot
        best = 0.0
        for s in (1.0, 1.35, 1.7):
            t = cv2.resize(tmpl, (int(tmpl.shape[1] * s), int(tmpl.shape[0] * s)))
            if t.shape[0] < g.shape[0] and t.shape[1] < g.shape[1]:
                best = max(best, float(cv2.matchTemplate(g, t, cv2.TM_CCOEFF_NORMED).max()))
        extra[i:i + 3] = best

    # motion energy around the cup and her left hand (hand comes from above / her left = picture right)
    hx0, hy0, hx1, hy1 = max(0, cx0 - cup_h), max(0, cy0 - 2 * cup_h), min(w, cx1 + 2 * cup_h), min(h, cy1 + cup_h // 2)
    energy = np.zeros(n)
    for i in range(1, n):
        energy[i] = np.mean(cv2.absdiff(gray[i][hy0:hy1, hx0:hx1], gray[i - 1][hy0:hy1, hx0:hx1]))
    base = np.median(energy[1:max(2, to_frame(next(e['t'] for e in ev if e['kind'] == 'pick')))])

    first = gray[min(n - 1, max(0, to_frame(next(e['t'] for e in ev if e['kind'] == 'pick')) - int(fps)))]
    picks = [e for e in ev if e['kind'] == 'pick']
    puts = [e for e in ev if e['kind'] == 'put']
    cycles = []
    for c, (pk, pt) in enumerate(zip(picks, puts), start=1):
        nxt = picks[c]['t'] if c < len(picks) else t_stop
        f_pick, f_put, f_end = to_frame(pk['t']), to_frame(pt['t']), min(n - 1, to_frame(nxt) - 1)
        seg = slice(max(0, f_pick), max(f_pick + 1, f_put))
        ys = track[seg, 1]
        scores = track[seg, 2]
        good = scores > 0.45
        lift_px = float(cy0 - np.min(ys[good])) if good.any() else float('nan')
        # held phase: frames where the tracked cup is clearly above its spot
        held = good & ((cy0 - ys) > 0.25 * cup_h)
        tremor_rms = peak_hz = float('nan')
        if held.sum() >= int(fps * 1.0):
            idx = np.where(held)[0]
            run_start, best = idx[0], (idx[0], idx[0])
            for a, b in zip(idx, idx[1:]):
                if b != a + 1:
                    run_start = b
                if b - run_start > best[1] - best[0]:
                    best = (run_start, b)
            s, e = best
            xy = track[seg][s:e + 1, :2]
            if len(xy) >= int(fps * 1.0):
                k = max(3, int(fps * 0.4) | 1)
                smooth = np.vstack([np.convolve(xy[:, j], np.ones(k) / k, mode='same') for j in range(2)]).T
                hp = (xy - smooth)[k:-k] if len(xy) > 2 * k + 4 else xy - smooth
                tremor_rms = float(np.sqrt(np.mean(np.sum(hp ** 2, axis=1))))
                spec = np.abs(np.fft.rfft(hp[:, 1] - hp[:, 1].mean())) ** 2
                freqs = np.fft.rfftfreq(len(hp), 1 / fps)
                band = (freqs >= 3) & (freqs <= 12)
                peak_hz = float(freqs[band][np.argmax(spec[band])]) if band.any() and spec[band].max() > 0 else float('nan')
        # duplicate: while held high, the old spot still looks like the cup
        dup = bool(np.any(held & (track[seg, 3] > 0.75))) if held.any() else False
        # reach: hand-region motion after the command
        e_seg = energy[seg]
        active = np.where(e_seg > base * 3 + 0.5)[0]
        onset = float(active[0] / fps) if len(active) else float('nan')
        moving_s = float(len(active) / fps)
        # scene: each other object's patch at the end of the cycle (hand away) vs the first frame
        end_g = gray[max(0, f_end - int(fps * 0.5))]
        changes = {}
        for name, (x0, y0, x1, y1) in objs.items():
            a = first[y0:y1, x0:x1].astype(np.float32)
            b = end_g[y0:y1, x0:x1].astype(np.float32)
            if a.size == 0:
                continue
            changes[name] = round(float(np.mean(np.abs(a - b))), 1)
        home_end = float(track[max(0, f_end - int(fps * 0.5)), 3])
        cyc = slice(max(0, f_pick), max(f_pick + 1, f_end))
        dup_frames = (extra[cyc] > 0.7) & (track[cyc, 3] > 0.8)
        cycles.append({
            'second_cup_s': round(float(dup_frames.sum() / fps), 2),
            'second_cup_max_score': round(float(extra[cyc].max()), 2),
            'cycle': c,
            'lift_px': round(lift_px, 1), 'lift_cup_heights': round(lift_px / cup_h, 2) if not math.isnan(lift_px) else None,
            'held_s': round(float(held.sum() / fps), 2),
            'tremor_rms_px': None if math.isnan(tremor_rms) else round(tremor_rms, 2),
            'tremor_peak_hz': None if math.isnan(peak_hz) else round(peak_hz, 1),
            'duplicate_on_table_while_held': dup,
            'reach_onset_s': None if math.isnan(onset) else round(onset, 2),
            'hand_region_moving_s': round(moving_s, 2),
            'cup_back_home_score': round(home_end, 2),
            'patch_change_end_of_cycle': changes,
        })
        sheet(frames, fps, f_pick - int(fps), f_put + int(fps * 9), os.path.join(OUT, f"{run['tag']}-c{c}.jpg"), (hx0, hy0, hx1, hy1), offset)
        export_frames(frames, fps, f_pick - int(fps), min(f_end, f_put + int(fps * 9)), os.path.join(OUT, f"{run['tag']}-c{c}"), offset)
    out = {'tag': run['tag'], 'condition': run['condition'], 'fps': fps, 'offset': offset, 'cup_h_px': cup_h, 'cycles': cycles}
    with open(os.path.join(OUT, f"{run['tag']}-metrics.json"), 'w') as f:
        json.dump(out, f, indent=2)
    print(json.dumps(out, indent=1))


def export_frames(frames, fps, f0, f1, folder, offset, step_s=0.5):
    """The judge's frames: every step_s, the table's right half at 640 px wide, named by event-log time."""
    os.makedirs(folder, exist_ok=True)
    for name in os.listdir(folder):
        os.remove(os.path.join(folder, name))
    n = len(frames)
    h, w = frames[0].shape[:2]
    x0, y0 = int(w * 0.30), int(h * 0.20)
    for i in range(max(0, f0), min(n, f1), max(1, int(fps * step_s))):
        t = frames[i][y0:h, x0:w]
        t = cv2.resize(t, (640, int(t.shape[0] * 640 / t.shape[1])))
        cv2.imwrite(os.path.join(folder, f"f_{i / fps + offset:06.2f}.jpg"), t, [cv2.IMWRITE_JPEG_QUALITY, 85])


def sheet(frames, fps, f0, f1, path, roi, offset, step_s=0.5, cols=6):
    """Frames every step_s from f0 to f1, cropped around the table's right half, labelled with event-log time."""
    n = len(frames)
    h, w = frames[0].shape[:2]
    x0, y0 = int(w * 0.30), int(h * 0.30)
    idx = [i for i in range(max(0, f0), min(n, f1), max(1, int(fps * step_s)))]
    tiles = []
    for i in idx:
        t = frames[i][y0:h, x0:w]
        t = cv2.resize(t, (int(t.shape[1] * 0.42), int(t.shape[0] * 0.42)))
        cv2.putText(t, f"{i / fps + offset:5.1f}s", (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 255), 2)
        tiles.append(t)
    if not tiles:
        return
    th, tw = tiles[0].shape[:2]
    rows = math.ceil(len(tiles) / cols)
    img = np.full((rows * th, cols * tw, 3), 255, np.uint8)
    for k, t in enumerate(tiles):
        r, c = divmod(k, cols)
        img[r * th:(r + 1) * th, c * tw:(c + 1) * tw] = t
    cv2.imwrite(path, img, [cv2.IMWRITE_JPEG_QUALITY, 85])


if __name__ == '__main__':
    main(sys.argv[1])
