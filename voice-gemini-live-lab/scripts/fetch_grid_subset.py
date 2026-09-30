"""Fetch a subset of the GRID audio-visual corpus (CC BY 4.0, Cooke et al. 2006,
https://zenodo.org/records/3625687) for lip-sync calibration.

    python3 -I scripts/fetch_grid_subset.py [--talkers s1,s4,...] [--per-talker 90]

Only the selected sentences are downloaded (HTTP range requests into the zips).
Writes .cache/grid.nosync/clips/<talker>/<id>.{mpg,wav,align} and decodes each video
into 25 fps JPEG frames under .cache/grid.nosync/frames/<talker>/<id>/.
"""
import argparse
import os
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from remote_zip import open_remote  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".cache", "grid.nosync")
BASE = "https://zenodo.org/records/3625687/files"


def main():
    ap = argparse.ArgumentParser()
    # talkers whose video, audio and alignment ids match (several GRID talkers' video ids do not)
    ap.add_argument("--talkers", default="s1,s2,s4,s7,s16,s24")
    ap.add_argument("--per-talker", type=int, default=90)
    args = ap.parse_args()
    aligns = zipfile.ZipFile(os.path.join(ROOT, "raw", "alignments.zip"))
    audio, audio_file = open_remote(f"{BASE}/audio_25k.zip?download=1")
    for talker in args.talkers.split(","):
        video, video_file = open_remote(f"{BASE}/{talker}.zip?download=1")
        # contiguous runs spread over the archive: neighbouring members share download
        # blocks, and the runs still cover every command word (bin, lay, place, set)
        infos = sorted((i for i in video.infolist() if i.filename.startswith(f"{talker}/") and i.filename.endswith(".mpg")), key=lambda i: i.header_offset)
        runs = 4
        size = -(-args.per_talker // runs) + 3  # a few spare in case a clip lacks audio
        ids = []
        for r in range(runs):
            start = (len(infos) * r) // runs
            ids += [i.filename.split("/")[-1][:-4] for i in infos[start : start + size]]
        out = os.path.join(ROOT, "clips", talker)
        os.makedirs(out, exist_ok=True)
        done = 0
        for clip in ids:
            if done >= args.per_talker:
                break
            align_name = f"alignments/{talker}/{clip}.align"
            wav_name = f"audio_25k/{talker}/{clip}.wav"
            if align_name not in aligns.namelist() or wav_name not in audio.namelist():
                continue
            for name, data in ((f"{clip}.mpg", lambda: video.read(f"{talker}/{clip}.mpg")), (f"{clip}.wav", lambda: audio.read(wav_name)), (f"{clip}.align", lambda: aligns.read(align_name))):
                path = os.path.join(out, name)
                if not os.path.exists(path):
                    with open(path, "wb") as fh:
                        fh.write(data())
            done += 1
        print(f"{talker}: {done} clips (video {video_file.fetched / 1e6:.0f} MB fetched, audio so far {audio_file.fetched / 1e6:.0f} MB)", flush=True)


if __name__ == "__main__":
    main()
