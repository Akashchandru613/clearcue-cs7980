"""Hand/cup tremor while the cup is held, measured from a bench recording.

    python3 scripts/vidu-bench/tremor.py <tag> <start>-<end> [<start>-<end> ...]

Windows are event-log times (as on the contact sheets) when the cup is up in her hand. The cup is found
in the window's first frame by multi-scale template matching, then feature points on it are tracked frame
to frame (pyramidal Lucas-Kanade); their median motion gives the cup's path. Slow movement is removed
(0.4 s moving average) and what remains is the shake: RMS amplitude in px and as % of the cup's height,
and the peak frequency in 3-12 Hz. The same is measured on a static object (the folder) as the noise floor
of the video itself (compression, resampling): tremor counts only well above that floor.
"""
import json
import os
import sys

import cv2
import numpy as np

OUT = os.path.join(os.path.dirname(__file__), '..', '..', '.cache', 'vidu-bench')


def frames_of(path):
    if os.path.isdir(path):  # a frame sequence (the viewer's offline rendering), one image per video frame
        names = sorted(n for n in os.listdir(path) if n.endswith('.jpg'))
        return [cv2.imread(os.path.join(path, n), cv2.IMREAD_GRAYSCALE) for n in names], None
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    out = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        out.append(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY))
    return out, fps


def path_of(gray, f0, f1, box):
    x0, y0, x1, y1 = box
    mask = np.zeros_like(gray[f0])
    mask[y0:y1, x0:x1] = 255
    p = cv2.goodFeaturesToTrack(gray[f0], 80, 0.01, 3, mask=mask)
    if p is None:
        return None
    pos = [np.zeros(2)]
    for i in range(f0 + 1, f1):
        nxt, st, _ = cv2.calcOpticalFlowPyrLK(gray[i - 1], gray[i], p, None, winSize=(21, 21), maxLevel=3)
        ok = st.ravel() == 1
        if ok.sum() < 6:
            break
        d = np.median((nxt[ok] - p[ok]).reshape(-1, 2), axis=0)
        pos.append(pos[-1] + d)
        p = nxt[ok].reshape(-1, 1, 2)
    return np.array(pos)


def shake(pos, fps):
    k = max(3, int(fps * 0.4) | 1)
    if pos is None or len(pos) < 2 * k + 8:
        return None
    smooth = np.vstack([np.convolve(pos[:, j], np.ones(k) / k, mode='same') for j in range(2)]).T
    hp = (pos - smooth)[k:-k]
    rms = float(np.sqrt(np.mean(np.sum(hp ** 2, axis=1))))
    mag = np.hypot(hp[:, 0], hp[:, 1])
    spec = np.abs(np.fft.rfft(hp[:, 1] - hp[:, 1].mean())) ** 2 + np.abs(np.fft.rfft(hp[:, 0] - hp[:, 0].mean())) ** 2
    freqs = np.fft.rfftfreq(len(hp), 1 / fps)
    band = (freqs >= 3) & (freqs <= 12)
    peak = float(freqs[band][np.argmax(spec[band])]) if band.any() else None
    share = float(spec[band].sum() / spec[freqs >= 1].sum()) if spec[freqs >= 1].sum() > 0 else None
    return {'rms_px': round(rms, 2), 'p95_px': round(float(np.percentile(mag, 95)), 2), 'peak_hz': peak and round(peak, 1), 'band_3_12hz_share': share and round(share, 2), 'seconds': round(len(hp) / fps, 1)}


def main(tag, windows):
    run = json.load(open(os.path.join(OUT, f'{tag}.json')))
    scene = json.load(open(os.path.join(OUT, [n for n in os.listdir(OUT) if n.startswith('scene-')][0])))
    # --video=<file>: measure another rendering of the same session (e.g. the viewer's tremor recording);
    # it spans the same playback, so its frame rate is its frame count over the original's duration
    other = next((a.split('=', 1)[1] for a in windows if a.startswith('--video=')), None)
    windows = [a for a in windows if not a.startswith('--')]
    orig, ofps = frames_of(os.path.join(OUT, run['video']))
    dur = len(orig) / ofps
    if other:
        gray, _ = frames_of(os.path.join(OUT, other))
        fps = len(gray) / dur
        tag = other.rsplit('.', 1)[0] if '.' in other else other
    else:
        gray, fps = orig, ofps
    del orig
    n = len(gray)
    h, w = gray[0].shape
    t_stop = next(e['t'] for e in run['events'] if e['kind'] == 'stopped')
    offset = t_stop - dur
    px = lambda b: (int(b['xmin'] / 1000 * w), int(b['ymin'] / 1000 * h), int(b['xmax'] / 1000 * w), int(b['ymax'] / 1000 * h))
    objs = {o['name']: px(o['box']) for o in scene['objects']}
    cx0, cy0, cx1, cy1 = objs[run['target']['name']]
    tmpl = gray[0][cy0:cy1, cx0:cx1]
    results = []
    for win in windows:
        a, b = (float(v) for v in win.split('-'))
        f0, f1 = max(0, int((a - offset) * fps)), min(n, int((b - offset) * fps))
        g = gray[f0]
        best = (-1, None, None)
        for s in np.linspace(0.9, 1.9, 11):
            t = cv2.resize(tmpl, (int(tmpl.shape[1] * s), int(tmpl.shape[0] * s)))
            r = cv2.matchTemplate(g[: int(h * 0.85)], t, cv2.TM_CCOEFF_NORMED)
            _, mx, _, loc = cv2.minMaxLoc(r)
            if mx > best[0]:
                best = (mx, loc, t.shape)
        score, (x, y), (th, tw) = best
        cup = path_of(gray, f0, f1, (x, y, x + tw, y + th))
        floor = path_of(gray, f0, f1, objs['folder'])
        res = {'window': win, 'cup_found_score': round(score, 2), 'cup_height_px': th, 'cup': shake(cup, fps), 'static_floor': shake(floor, fps)}
        if res['cup'] and res['static_floor']:
            res['cup']['pct_of_cup_height'] = round(100 * res['cup']['rms_px'] / th, 2)
            res['above_floor_x'] = round(res['cup']['rms_px'] / max(0.01, res['static_floor']['rms_px']), 1)
        results.append(res)
        print(json.dumps(res))
    with open(os.path.join(OUT, f'{tag}-tremor.json'), 'w') as f:
        json.dump(results, f, indent=2)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
