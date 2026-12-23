"""Trim the AAC encoder padding, make a share copy and check both deliveries."""

import json
import sys
from pathlib import Path
from subprocess import check_output, run
from tempfile import TemporaryDirectory
import wave

feed = "--swarm-feed" in sys.argv
film = "Swarm" if feed or "--swarm" in sys.argv else "Brace" if "--brace" in sys.argv else "Once"
name = "Swarm-Feed" if feed else film
master = Path(f"out/Mezair-{name}.mp4")
share = master.with_stem(master.stem + "-1080p")
ffmpeg = ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y"]
probe = ["ffprobe", "-v", "error"]
with wave.open(f"public/{film.lower()}.wav") as source:
    samples = source.getnframes()
    rate = source.getframerate()
if film in ("Swarm", "Brace"):
    assert rate == 48000 and samples == 384000
seconds = samples / rate
fps = 60
frames = round(seconds * fps)


def verify(path, width):
    v, a = json.loads(check_output([*probe, "-show_streams", "-of", "json", path]))["streams"]
    assert v["width"] == width and v["height"] == (1350 if feed else width * 9 // 16)
    assert v["avg_frame_rate"] == "60/1" and int(v["nb_frames"]) == frames
    assert int(a["sample_rate"]) == rate and a["channels"] == 2
    for stream in (v, a):
        assert float(stream["start_time"]) == 0
        assert abs(float(stream["duration"]) - seconds) < 1 / rate, stream
    raw = check_output(
        [
            *probe,
            "-show_entries",
            "packet=pts_time",
            "-select_streams",
            "v:0",
            "-of",
            "csv=p=0",
            path,
        ],
        text=True,
    )
    pts = sorted(map(float, raw.splitlines()))
    assert len(pts) == frames and all(abs(t - i / fps) < 1e-5 for i, t in enumerate(pts))
    print(path, width, frames, "frames", seconds, "seconds", flush=True)


with TemporaryDirectory(dir=master.parent) as tmp:
    ready = Path(tmp) / master.name
    # AAC packets span 1024 samples. Preserve the final partial packet, setting
    # its presentation duration to match the last picture exactly.
    flags = ["-movflags", "+faststart", "-movie_timescale", str(rate)]
    run(
        [
            *ffmpeg,
            "-i",
            master,
            "-t",
            f"{seconds:.8f}",
            "-c",
            "copy",
            "-bsf:a",
            f"setts=duration='min(DURATION,{samples}-PTS)'",
            "-metadata",
            f"title=Mezair — {film}",
            "-metadata",
            "artist=Mezair",
            *flags,
            ready,
        ],
        check=True,
    )
    verify(ready, 1080 if feed else 3840)
    ready.replace(master)
    if feed:
        sys.exit(0)
    music = Path(tmp) / master.with_suffix(".m4a").name
    run(
        [
            *ffmpeg,
            "-i",
            master,
            "-vn",
            "-c:a",
            "copy",
            "-metadata",
            f"title={film}",
            "-metadata",
            "genre=Electronic",
            *flags,
            music,
        ],
        check=True,
    )
    music.replace(master.with_suffix(".m4a"))
    small = Path(tmp) / share.name
    run(
        [
            *ffmpeg,
            "-i",
            master,
            "-vf",
            "scale=1920:1080:flags=lanczos,format=yuv420p",
            "-c:v",
            "libx264",
            "-crf",
            "17",
            "-maxrate",
            "16M",
            "-bufsize",
            "32M",
            "-preset",
            "veryfast",
            "-c:a",
            "copy",
            *flags,
            small,
        ],
        check=True,
    )
    verify(small, 1920)
    small.replace(share)
