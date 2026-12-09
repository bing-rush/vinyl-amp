#!/usr/bin/env python3
"""
黑胶功放 HiFi (VinylAmp) 本地音频元数据、无损流式播放与网易云收歌引擎。
仅监听 127.0.0.1，随主 App 启动而启动、随主 App 退出而关闭，零后台常驻。
"""

import argparse
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from mutagen import File as MutagenFile
from mutagen.flac import FLAC
from mutagen.id3 import ID3
from mutagen.mp4 import MP4

HOME_DIR = Path.home()
APP_HOME = Path(__file__).resolve().parent
UI_DIR = APP_HOME / "ui"
SETTINGS_FILE = APP_HOME / "settings.json"
STATE_FILE = APP_HOME / "state.json"
DEFAULT_MUSIC_ROOT = HOME_DIR / "Music"
AUDIO_EXTS = {".flac", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".aiff", ".alac"}

MUSIC_RADAR_ROOT = HOME_DIR / ".gemini" / "config" / "plugins" / "music-radar"
MUSIC_RADAR_PY = MUSIC_RADAR_ROOT / ".venv" / "bin" / "python"
SYNC_SCRIPT = MUSIC_RADAR_ROOT / "skills" / "music-radar" / "scripts" / "netease_sync.py"
FETCH_SCRIPT = MUSIC_RADAR_ROOT / "skills" / "music-radar" / "scripts" / "music_fetch.py"


class LibraryState:
    def __init__(self):
        self.lock = threading.RLock()
        self.music_roots = self._load_music_roots()
        self.meta_cache = {}  # path_str -> (mtime_ns, size, track_dict)
        self.tracks_by_id = {}
        self.albums = []
        self.tracks = []
        self.version = ""
        self.last_scan = 0.0
        self.scan()

    @property
    def music_root(self) -> Path:
        return self.music_roots[0] if self.music_roots else DEFAULT_MUSIC_ROOT

    def _save_music_roots(self):
        SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        SETTINGS_FILE.write_text(
            json.dumps({"music_roots": [str(p) for p in self.music_roots]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def _load_music_roots(self):
        roots = []
        if SETTINGS_FILE.exists():
            try:
                data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
                raw_list = data.get("music_roots")
                if not raw_list and data.get("music_root"):
                    raw_list = [data["music_root"]]
                for item in (raw_list or []):
                    p = Path(item).expanduser().resolve()
                    if p.exists() and p.is_dir() and p not in roots:
                        roots.append(p)
            except Exception:
                pass
        if not roots:
            DEFAULT_MUSIC_ROOT.mkdir(parents=True, exist_ok=True)
            roots = [DEFAULT_MUSIC_ROOT.resolve()]
        return roots

    def add_music_root(self, new_path: str) -> Path:
        p = Path(new_path).expanduser().resolve()
        if not p.exists() or not p.is_dir():
            raise ValueError(f"目录不存在: {new_path}")
        with self.lock:
            if p not in self.music_roots:
                self.music_roots.append(p)
                self._save_music_roots()
            self.scan()
        return p

    def remove_music_root(self, target_path: str):
        p = Path(target_path).expanduser().resolve()
        with self.lock:
            if len(self.music_roots) <= 1 and p in self.music_roots:
                raise ValueError("至少保留一个主曲库目录")
            self.music_roots = [r for r in self.music_roots if r != p]
            self._save_music_roots()
            self.scan()

    @staticmethod
    def _track_id(path: Path) -> str:
        return hashlib.sha1(str(path).encode("utf-8")).hexdigest()[:16]

    @staticmethod
    def _parse_filename(stem: str):
        if " - " in stem:
            artist, title = stem.split(" - ", 1)
            return artist.strip(), title.strip()
        return "未知艺术家", stem.strip()

    def _extract_metadata(self, path: Path, rel_folder: str) -> dict:
        stat = path.stat()
        key = str(path)
        cached = self.meta_cache.get(key)
        if cached and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            item = dict(cached[2])
            item["folder"] = rel_folder
            return item

        fallback_artist, fallback_title = self._parse_filename(path.stem)
        title = fallback_title
        artist = fallback_artist
        album = rel_folder if rel_folder != "." else "默认唱片"
        duration = 0.0
        sample_rate = 0
        bit_depth = 0
        bitrate = 0
        channels = 2
        has_cover = False
        codec = path.suffix.lstrip(".").upper()

        try:
            audio = MutagenFile(path)
            if audio is not None:
                info = getattr(audio, "info", None)
                if info is not None:
                    duration = float(getattr(info, "length", 0.0) or 0.0)
                    sample_rate = int(getattr(info, "sample_rate", 0) or 0)
                    bit_depth = int(getattr(info, "bits_per_sample", 0) or 0)
                    bitrate = int(getattr(info, "bitrate", 0) or 0)
                    channels = int(getattr(info, "channels", 2) or 2)

                tags = getattr(audio, "tags", None)
                if tags:
                    def first_tag(keys):
                        for k in keys:
                            v = tags.get(k)
                            if v:
                                if isinstance(v, list):
                                    val = str(v[0]).strip()
                                else:
                                    val = str(v).strip()
                                if val:
                                    return val
                        return ""

                    t = first_tag(["title", "TITLE", "TIT2", "\xa9nam"])
                    a = first_tag(["artist", "ARTIST", "TPE1", "\xa9ART"])
                    al = first_tag(["album", "ALBUM", "TALB", "\xa9alb"])
                    if t:
                        title = t
                    if a:
                        artist = a
                    if al:
                        album = al

                if isinstance(audio, FLAC):
                    has_cover = bool(audio.pictures)
                elif isinstance(audio, MP4):
                    has_cover = bool(audio.tags and audio.tags.get("covr"))
                elif tags and any(str(k).startswith("APIC") for k in tags.keys()):
                    has_cover = True
        except Exception:
            pass

        if bitrate == 0 and duration > 0:
            bitrate = int((stat.st_size * 8) / duration)

        lrc_path = path.with_suffix(".lrc")
        has_lyrics = lrc_path.exists()

        is_lossless = codec in {"FLAC", "WAV", "ALAC", "AIFF"}
        is_hires = is_lossless and (sample_rate > 48000 or bit_depth >= 24)

        track = {
            "id": self._track_id(path),
            "title": title,
            "artist": artist,
            "album": album,
            "folder": rel_folder,
            "codec": codec,
            "duration": round(duration, 2),
            "sample_rate": sample_rate,
            "bit_depth": bit_depth,
            "bitrate_kbps": int(round(bitrate / 1000)) if bitrate else 0,
            "channels": channels,
            "size_mb": round(stat.st_size / (1024 * 1024), 2),
            "has_cover": has_cover,
            "has_lyrics": has_lyrics,
            "is_lossless": is_lossless,
            "is_hires": is_hires,
            "path": str(path),
            "mtime": stat.st_mtime,
        }
        self.meta_cache[key] = (stat.st_mtime_ns, stat.st_size, track)
        return track

    def compute_fs_version(self) -> str:
        """极轻量级检查已挂载文件夹的文件变动签名（只读 stat，不解析音频标签）"""
        h = hashlib.sha1()
        with self.lock:
            roots = list(self.music_roots)
        for root in roots:
            h.update(str(root).encode("utf-8"))
            if not root.exists():
                continue
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = sorted(
                    d for d in dirnames if not d.startswith(".") and not d.startswith("_")
                )
                for fname in sorted(filenames):
                    if fname.startswith("."):
                        continue
                    ext = Path(fname).suffix.lower()
                    if ext not in AUDIO_EXTS and ext != ".lrc":
                        continue
                    fpath = Path(dirpath) / fname
                    try:
                        st = fpath.stat()
                        h.update(f"{fpath}|{st.st_mtime_ns}|{st.st_size};".encode("utf-8"))
                    except Exception:
                        continue
        return h.hexdigest()[:16]

    def scan(self):
        with self.lock:
            folder_map = {}
            all_tracks = []
            by_id = {}
            seen_paths = set()

            for root in self.music_roots:
                if not root.exists():
                    continue
                for dirpath, dirnames, filenames in os.walk(root):
                    dirnames[:] = sorted(
                        d for d in dirnames if not d.startswith(".") and not d.startswith("_")
                    )
                    cur_dir = Path(dirpath)
                    rel = cur_dir.relative_to(root)
                    if str(rel) == ".":
                        rel_label = root.name
                    else:
                        sub = str(rel).replace(os.sep, " / ")
                        rel_label = f"{root.name} / {sub}"

                    audio_files = sorted(
                        f for f in filenames
                        if not f.startswith(".") and Path(f).suffix.lower() in AUDIO_EXTS
                    )
                    if not audio_files:
                        continue

                    bucket = folder_map.setdefault(rel_label, [])
                    for fname in audio_files:
                        fpath = (cur_dir / fname).resolve()
                        if str(fpath) in seen_paths:
                            continue
                        seen_paths.add(str(fpath))
                        try:
                            meta = self._extract_metadata(fpath, rel_label)
                            bucket.append(meta)
                            all_tracks.append(meta)
                            by_id[meta["id"]] = meta
                        except Exception:
                            continue

            albums = []
            for folder_name, items in sorted(folder_map.items(), key=lambda kv: kv[0]):
                cover_track_id = next((t["id"] for t in items if t["has_cover"]), None)
                total_dur = sum(t["duration"] for t in items)
                lossless_cnt = sum(1 for t in items if t["is_lossless"])
                albums.append({
                    "name": folder_name,
                    "count": len(items),
                    "lossless_count": lossless_cnt,
                    "total_duration": round(total_dur, 1),
                    "cover_track_id": cover_track_id,
                })

            self.albums = albums
            self.tracks = all_tracks
            self.tracks_by_id = by_id
            self.version = self.compute_fs_version()
            self.last_scan = time.time()

    def read_cover(self, track_id: str):
        with self.lock:
            meta = self.tracks_by_id.get(track_id)
        if not meta:
            return None, None
        path = Path(meta["path"])
        try:
            audio = MutagenFile(path)
            if isinstance(audio, FLAC) and audio.pictures:
                pic = audio.pictures[0]
                return pic.data, pic.mime or "image/jpeg"
            if isinstance(audio, MP4) and audio.tags and audio.tags.get("covr"):
                covr = audio.tags["covr"][0]
                mime = "image/png" if getattr(covr, "imageformat", 0) == 14 else "image/jpeg"
                return bytes(covr), mime
            tags = getattr(audio, "tags", None)
            if tags:
                for k, v in tags.items():
                    if str(k).startswith("APIC"):
                        return v.data, getattr(v, "mime", "image/jpeg") or "image/jpeg"
        except Exception:
            pass
        return None, None

    def read_lyrics(self, track_id: str):
        with self.lock:
            meta = self.tracks_by_id.get(track_id)
        if not meta:
            return []
        lrc_path = Path(meta["path"]).with_suffix(".lrc")
        if not lrc_path.exists():
            return []
        raw = lrc_path.read_bytes()
        text = ""
        for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
            try:
                text = raw.decode(enc)
                break
            except Exception:
                continue
        if not text:
            return []

        lines = []
        time_re = re.compile(r"\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]")
        for raw_line in text.splitlines():
            matches = list(time_re.finditer(raw_line))
            content = time_re.sub("", raw_line).strip()
            if not matches or not content:
                continue
            for m in matches:
                mm = int(m.group(1))
                ss = int(m.group(2))
                ms_str = m.group(3) or "0"
                ms = int(ms_str.ljust(3, "0")[:3])
                ts = mm * 60 + ss + ms / 1000.0
                lines.append({"time": round(ts, 3), "text": content})
        lines.sort(key=lambda x: x["time"])
        return lines


class SyncManager:
    def __init__(self, library: LibraryState):
        self.library = library
        self.lock = threading.Lock()
        self.running = False
        self.mode = ""
        self.query = ""
        self.logs = []
        self.status = "idle"  # idle | running | done | error
        self.message = ""
        self.started_at = 0.0
        self.finished_at = 0.0

    def get_state(self):
        with self.lock:
            return {
                "running": self.running,
                "status": self.status,
                "mode": self.mode,
                "query": self.query,
                "message": self.message,
                "logs": self.logs[-80:],
                "started_at": self.started_at,
                "finished_at": self.finished_at,
            }

    def start(self, user_input: str):
        query = (user_input or "").strip()
        if not query:
            raise ValueError("请输入网易云歌单链接，或者「歌手 歌名」")

        with self.lock:
            if self.running:
                raise RuntimeError("当前已有收录任务正在进行，请稍候完成")
            self.running = True
            self.status = "running"
            self.query = query
            self.logs = []
            self.started_at = time.time()
            self.finished_at = 0.0

            is_netease = (
                "163.com" in query
                or "163cn.tv" in query
                or bool(re.fullmatch(r"\d{6,15}", query))
            )
            self.mode = "playlist" if is_netease else "single"
            self.message = (
                "正在解析网易云歌单并全网抓取无损音轨..."
                if is_netease
                else f"正在全网搜寻「{query}」无损母带..."
            )

        t = threading.Thread(target=self._run_worker, args=(query, is_netease), daemon=True)
        t.start()

    def _append_log(self, line: str):
        clean = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", line).strip()
        if not clean:
            return
        with self.lock:
            self.logs.append(clean)
            if len(self.logs) > 200:
                self.logs = self.logs[-200:]

    def _run_worker(self, query: str, is_netease: bool):
        try:
            if not (MUSIC_RADAR_PY.exists() and SYNC_SCRIPT.exists() and FETCH_SCRIPT.exists()):
                raise FileNotFoundError("未检测到内置无损抓取引擎（music-radar），仍可正常挂载本地无损文件夹播放。")
            out_root = self.library.music_root
            if is_netease:
                cmd = [
                    str(MUSIC_RADAR_PY),
                    str(SYNC_SCRIPT),
                    query,
                    "--workers", "4",
                    "--out-root", str(out_root),
                    "--prefer", "lossless",
                    "--with-lyric",
                ]
            else:
                single_dir = out_root / "单曲点播"
                single_dir.mkdir(parents=True, exist_ok=True)
                cmd = [
                    str(MUSIC_RADAR_PY),
                    str(FETCH_SCRIPT),
                    query,
                    "--mode", "download",
                    "--out-dir", str(single_dir),
                    "--prefer", "lossless",
                    "--with-lyric",
                ]

            env = os.environ.copy()
            env["PYTHONUNBUFFERED"] = "1"
            self._append_log(f"▶ 启动收录引擎：{query}")

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=env,
            )
            assert proc.stdout is not None
            for line in proc.stdout:
                self._append_log(line)
            code = proc.wait()

            self.library.scan()
            with self.lock:
                self.running = False
                self.finished_at = time.time()
                if code == 0:
                    self.status = "done"
                    self.message = "收录完成！新唱片已自动上架到曲库。"
                    self._append_log("✅ 曲库已自动刷新。")
                else:
                    self.status = "error"
                    self.message = f"收录任务结束（返回码 {code}），请查看日志。"
        except Exception as exc:
            with self.lock:
                self.running = False
                self.finished_at = time.time()
                self.status = "error"
                self.message = f"收录出错：{exc}"
                self.logs.append(f"❌ {exc}")


def make_handler(library: LibraryState, sync_mgr: SyncManager):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):
            pass

        def _send_json(self, payload, status=HTTPStatus.OK):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, data: bytes, content_type: str, status=HTTPStatus.OK, cache="no-cache"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Range")
            self.end_headers()

        def do_HEAD(self):
            parsed = urlparse(self.path)
            if parsed.path == "/api/audio":
                tid = (parse_qs(parsed.query).get("id") or [""])[0]
                return self._stream_audio(tid, send_body=False)
            self.send_response(HTTPStatus.OK)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

        def do_GET(self):
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path == "/api/health":
                return self._send_json({"ok": True, "tracks": len(library.tracks)})

            if path == "/api/library/version":
                cur_ver = library.compute_fs_version()
                changed = cur_ver != library.version
                if changed:
                    library.scan()
                return self._send_json({"version": library.version, "changed": changed, "total_tracks": len(library.tracks)})

            if path == "/api/library":
                if qs.get("rescan") == ["1"]:
                    library.scan()
                with library.lock:
                    public_tracks = [
                        {k: v for k, v in t.items() if k != "path"}
                        for t in library.tracks
                    ]
                    return self._send_json({
                        "version": library.version,
                        "music_root": str(library.music_root),
                        "music_roots": [str(p) for p in library.music_roots],
                        "albums": library.albums,
                        "tracks": public_tracks,
                        "total_tracks": len(public_tracks),
                        "lossless_tracks": sum(1 for t in public_tracks if t["is_lossless"]),
                    })

            if path == "/api/cover":
                tid = (qs.get("id") or [""])[0]
                data, mime = library.read_cover(tid)
                if not data:
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                return self._send_bytes(data, mime, cache="public, max-age=86400")

            if path == "/api/lyrics":
                tid = (qs.get("id") or [""])[0]
                return self._send_json({"lines": library.read_lyrics(tid)})

            if path == "/api/audio":
                tid = (qs.get("id") or [""])[0]
                return self._stream_audio(tid)

            if path == "/api/sync/status":
                return self._send_json(sync_mgr.get_state())

            if path == "/api/state":
                if STATE_FILE.exists():
                    try:
                        return self._send_json(json.loads(STATE_FILE.read_text(encoding="utf-8")))
                    except Exception:
                        pass
                return self._send_json({})

            # 静态前端文件
            rel_file = "index.html" if path in ("/", "") else unquote(path.lstrip("/"))
            target = (UI_DIR / rel_file).resolve()
            if not str(target).startswith(str(UI_DIR.resolve())) or not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            mime, _ = mimetypes.guess_type(str(target))
            self._send_bytes(target.read_bytes(), mime or "application/octet-stream", cache="no-store")

        def do_POST(self):
            parsed = urlparse(self.path)
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                data = json.loads(body.decode("utf-8"))
            except Exception:
                return self._send_json({"error": "无效的请求格式"}, HTTPStatus.BAD_REQUEST)

            if parsed.path == "/api/sync":
                try:
                    sync_mgr.start(data.get("input", ""))
                    return self._send_json(sync_mgr.get_state())
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

            if parsed.path == "/api/roots/add":
                try:
                    p = library.add_music_root(data.get("path", ""))
                    return self._send_json({"ok": True, "path": str(p), "music_roots": [str(r) for r in library.music_roots]})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

            if parsed.path == "/api/roots/remove":
                try:
                    library.remove_music_root(data.get("path", ""))
                    return self._send_json({"ok": True, "music_roots": [str(r) for r in library.music_roots]})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

            if parsed.path == "/api/state":
                try:
                    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
                    STATE_FILE.write_text(
                        json.dumps(data, ensure_ascii=False, indent=2),
                        encoding="utf-8",
                    )
                    return self._send_json({"ok": True})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)

            if parsed.path == "/api/rescan":
                library.scan()
                return self._send_json({"ok": True, "total_tracks": len(library.tracks)})

            self.send_error(HTTPStatus.NOT_FOUND)

        def _stream_audio(self, tid: str, send_body: bool = True):
            with library.lock:
                meta = library.tracks_by_id.get(tid)
            if not meta:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            fpath = Path(meta["path"])
            if not fpath.exists():
                self.send_error(HTTPStatus.NOT_FOUND)
                return

            file_size = fpath.stat().st_size
            mime, _ = mimetypes.guess_type(str(fpath))
            if fpath.suffix.lower() == ".flac":
                mime = "audio/flac"
            mime = mime or "application/octet-stream"

            range_header = self.headers.get("Range")
            start = 0
            end = file_size - 1
            status = HTTPStatus.OK

            if range_header and range_header.startswith("bytes="):
                try:
                    part = range_header.replace("bytes=", "").split(",")[0].strip()
                    s_str, e_str = part.split("-", 1)
                    if s_str:
                        start = int(s_str)
                    if e_str:
                        end = int(e_str)
                    else:
                        end = file_size - 1
                    start = max(0, min(start, file_size - 1))
                    end = max(start, min(end, file_size - 1))
                    status = HTTPStatus.PARTIAL_CONTENT
                except Exception:
                    start, end, status = 0, file_size - 1, HTTPStatus.OK

            chunk_len = end - start + 1
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(chunk_len))
            self.send_header("Access-Control-Allow-Origin", "*")
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
            self.end_headers()
            if not send_body:
                return

            try:
                with fpath.open("rb") as fp:
                    fp.seek(start)
                    remaining = chunk_len
                    while remaining > 0:
                        buf = fp.read(min(65536, remaining))
                        if not buf:
                            break
                        self.wfile.write(buf)
                        remaining -= len(buf)
            except (BrokenPipeError, ConnectionResetError):
                pass

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18453)
    args = parser.parse_args()

    library = LibraryState()
    sync_mgr = SyncManager(library)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(library, sync_mgr))
    print(f"VINYLAMP_READY http://127.0.0.1:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
