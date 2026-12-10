/* 黑胶功放 HiFi · VA-70 专业播放主控逻辑 */

const FAV_KEY = "vinylamp_favorites_v1";
const RECENT_KEY = "vinylamp_recent_v1";

const state = {
  albums: [],
  musicRoots: [],
  allTracks: [],
  filteredTracks: [],
  selectedView: "__ALL__",
  searchQuery: "",
  currentTrack: null,
  currentIndex: -1,
  playMode: 0, // 0: 顺序, 1: 随机, 2: 单曲
  volume: 0.8,
  muted: false,
  favorites: new Set(JSON.parse(localStorage.getItem(FAV_KEY) || "[]")),
  recentIds: JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"),
  lyrics: [],
  activeLyricIdx: -1,
  syncPolling: null,
  eq: { bass: 0, mid: 0, treble: 0, preset: "原音直出" },
  directBypass: false,
  loudness: false,
};

const MODES = [
  { label: "顺序", title: "顺序循环" },
  { label: "随机", title: "随机漫游" },
  { label: "单曲", title: "单曲循环" },
];

const EQ_PRESETS = {
  flat:    { name: "原音直出",   bass: 0, mid: 0, treble: 0 },
  airpods: { name: "AirPods 专属", bass: 3, mid: 2, treble: 2 },
  warm:    { name: "复古暖声",   bass: 4, mid: 1, treble: -2 },
  bass:    { name: "重低音",     bass: 8, mid: -1, treble: 1 },
  vocal:   { name: "人声清亮",   bass: -1, mid: 5, treble: 3 },
  rock:    { name: "摇滚现场",   bass: 5, mid: -2, treble: 5 },
  jazz:    { name: "爵士厅堂",   bass: 3, mid: 2, treble: 4 },
};

const audio = document.getElementById("audioEl");
const ampDeck = document.getElementById("ampDeck");
const vinylDisc = document.getElementById("vinylDisc");
const tonearm = document.getElementById("tonearm");
const coverImg = document.getElementById("coverImg");
const coverFallback = document.getElementById("coverFallback");

const vfdTitle = document.getElementById("vfdTitle");
const vfdArtist = document.getElementById("vfdArtist");
const vfdSpecs = document.getElementById("vfdSpecs");
const badgeCodec = document.getElementById("badgeCodec");
const badgeHires = document.getElementById("badgeHires");
const badgeDirect = document.getElementById("badgeDirect");
const badgeEq = document.getElementById("badgeEq");
const btnDirect = document.getElementById("btnDirect");
const chkLoudness = document.getElementById("chkLoudness");
const eqDirectBanner = document.getElementById("eqDirectBanner");

const dockCoverImg = document.getElementById("dockCoverImg");
const dockCoverPh = document.getElementById("dockCoverPh");
const dockTitle = document.getElementById("dockTitle");
const dockArtist = document.getElementById("dockArtist");
const btnDockFav = document.getElementById("btnDockFav");

const btnPlay = document.getElementById("btnPlay");
const svgPlay = document.getElementById("svgPlay");
const svgPause = document.getElementById("svgPause");
const btnPrev = document.getElementById("btnPrev");
const btnNext = document.getElementById("btnNext");
const btnMode = document.getElementById("btnMode");
const modeLabel = document.getElementById("modeLabel");
const btnLyricsDock = document.getElementById("btnLyricsDock");

const timeCur = document.getElementById("timeCur");
const timeDur = document.getElementById("timeDur");
const progressRail = document.getElementById("progressRail");
const progressFill = document.getElementById("progressFill");
const progressThumb = document.getElementById("progressThumb");

const btnMute = document.getElementById("btnMute");
const svgVolOn = document.getElementById("svgVolOn");
const svgVolOff = document.getElementById("svgVolOff");
const volumeSlider = document.getElementById("volumeSlider");
const volumeVal = document.getElementById("volumeVal");

const tabTracks = document.getElementById("tabTracks");
const tabLyrics = document.getElementById("tabLyrics");
const trackView = document.getElementById("trackView");
const lyricsView = document.getElementById("lyricsView");
const lyricsScroll = document.getElementById("lyricsScroll");

const albumList = document.getElementById("albumList");
const trackList = document.getElementById("trackList");
const shelfStats = document.getElementById("shelfStats");
const searchInput = document.getElementById("searchInput");
const listTitle = document.getElementById("listTitle");
const listSub = document.getElementById("listSub");

/* ========== Web Audio API：真实双声道 VU 电平表 + 3 段 EQ + Loudness + DIRECT 真旁路 ========== */
let audioCtx = null;
let mediaSource = null;
let splitterNode = null;
let analyserL = null;
let analyserR = null;
let dataL = null;
let dataR = null;
let filterBass = null;
let filterMid = null;
let filterTreble = null;
let filterLoudLow = null;
let filterLoudHigh = null;
let vuSmoothL = 0;
let vuSmoothR = 0;

function wireAudioRouting() {
  if (!audioCtx || !mediaSource) return;
  try {
    mediaSource.disconnect();
    filterBass.disconnect();
    filterMid.disconnect();
    filterTreble.disconnect();
    filterLoudLow.disconnect();
    filterLoudHigh.disconnect();
  } catch (_) {}

  if (state.directBypass) {
    // DIRECT 纯直通：跳过全部 EQ 与响度滤波器，原始信号直达输出（仅只读分路给 VU 表）
    mediaSource.connect(audioCtx.destination);
    mediaSource.connect(splitterNode);
  } else {
    // 调音链路：source -> Bass -> Mid -> Treble -> Loudness(低/高) -> 输出 & VU 表
    mediaSource.connect(filterBass);
    filterBass.connect(filterMid);
    filterMid.connect(filterTreble);
    filterTreble.connect(filterLoudLow);
    filterLoudLow.connect(filterLoudHigh);
    filterLoudHigh.connect(audioCtx.destination);
    filterLoudHigh.connect(splitterNode);
  }
}

function ensureAudioGraph() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") audioCtx.resume();
    return;
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  try {
    audioCtx = new Ctx();
    mediaSource = audioCtx.createMediaElementSource(audio);

    filterBass = audioCtx.createBiquadFilter();
    filterBass.type = "lowshelf";
    filterBass.frequency.value = 100;
    filterBass.gain.value = state.eq.bass;

    filterMid = audioCtx.createBiquadFilter();
    filterMid.type = "peaking";
    filterMid.frequency.value = 1000;
    filterMid.Q.value = 1.0;
    filterMid.gain.value = state.eq.mid;

    filterTreble = audioCtx.createBiquadFilter();
    filterTreble.type = "highshelf";
    filterTreble.frequency.value = 8000;
    filterTreble.gain.value = state.eq.treble;

    filterLoudLow = audioCtx.createBiquadFilter();
    filterLoudLow.type = "lowshelf";
    filterLoudLow.frequency.value = 65;
    filterLoudLow.gain.value = state.loudness ? 4.5 : 0;

    filterLoudHigh = audioCtx.createBiquadFilter();
    filterLoudHigh.type = "highshelf";
    filterLoudHigh.frequency.value = 10000;
    filterLoudHigh.gain.value = state.loudness ? 3.0 : 0;

    splitterNode = audioCtx.createChannelSplitter(2);
    analyserL = audioCtx.createAnalyser();
    analyserR = audioCtx.createAnalyser();
    analyserL.fftSize = 512;
    analyserR.fftSize = 512;
    analyserL.smoothingTimeConstant = 0.72;
    analyserR.smoothingTimeConstant = 0.72;
    dataL = new Uint8Array(analyserL.fftSize);
    dataR = new Uint8Array(analyserR.fftSize);

    splitterNode.connect(analyserL, 0);
    splitterNode.connect(analyserR, 1);
    wireAudioRouting();
  } catch (e) {
    console.warn("WebAudio init skipped:", e);
  }
}

function applyEqGains() {
  if (filterBass) filterBass.gain.value = state.eq.bass;
  if (filterMid) filterMid.gain.value = state.eq.mid;
  if (filterTreble) filterTreble.gain.value = state.eq.treble;
  if (filterLoudLow) filterLoudLow.gain.value = state.loudness ? 4.5 : 0;
  if (filterLoudHigh) filterLoudHigh.gain.value = state.loudness ? 3.0 : 0;

  document.getElementById("valBass").textContent = `${state.eq.bass > 0 ? "+" : ""}${state.eq.bass} dB`;
  document.getElementById("valMid").textContent = `${state.eq.mid > 0 ? "+" : ""}${state.eq.mid} dB`;
  document.getElementById("valTreble").textContent = `${state.eq.treble > 0 ? "+" : ""}${state.eq.treble} dB`;

  const loudSuffix = state.loudness ? " + LOUD" : "";
  badgeEq.textContent = `EQ: ${state.eq.preset}${loudSuffix}`;
  badgeEq.style.display = state.directBypass ? "none" : "inline-block";
  badgeDirect.style.display = state.directBypass ? "inline-block" : "none";
  btnDirect.classList.toggle("active", state.directBypass);
  eqDirectBanner.style.display = state.directBypass ? "block" : "none";
  document.getElementById("eqPopover").classList.toggle("bypassed", state.directBypass);
  chkLoudness.checked = state.loudness;
}

function toggleDirectBypass() {
  state.directBypass = !state.directBypass;
  ensureAudioGraph();
  wireAudioRouting();
  applyEqGains();
  persistStateSoon(true);
}

function calcRms(analyser, buf) {
  if (!analyser || !buf) return 0;
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / buf.length);
  return Math.min(1, Math.pow(rms * 2.8, 0.75));
}

function drawVUMeter(canvas, level) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const grad = ctx.createRadialGradient(w * 0.5, h * 0.92, 10, w * 0.5, h * 0.5, w * 0.72);
  grad.addColorStop(0, "#ffe4a1");
  grad.addColorStop(0.55, "#f2b857");
  grad.addColorStop(1, "#a6691e");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 1.22;
  const radius = h * 0.96;
  const startAngle = -Math.PI * 0.78;
  const endAngle = -Math.PI * 0.22;
  const zeroAngle = startAngle + (endAngle - startAngle) * 0.72;

  ctx.lineWidth = 2;
  ctx.strokeStyle = "#2b1c0a";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, zeroAngle);
  ctx.stroke();

  ctx.lineWidth = 3;
  ctx.strokeStyle = "#b8251c";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, zeroAngle, endAngle);
  ctx.stroke();

  const ticks = [
    { p: 0.0, l: "-20" }, { p: 0.22, l: "-10" }, { p: 0.42, l: "-5" },
    { p: 0.6, l: "-3" }, { p: 0.72, l: "0" }, { p: 0.86, l: "+2" }, { p: 1.0, l: "+3" },
  ];
  ctx.font = "bold 9px -apple-system, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const tk of ticks) {
    const a = startAngle + (endAngle - startAngle) * tk.p;
    const isRed = tk.p > 0.72;
    ctx.strokeStyle = isRed ? "#b8251c" : "#2b1c0a";
    ctx.lineWidth = tk.p === 0.72 ? 2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (radius - 6), cy + Math.sin(a) * (radius - 6));
    ctx.lineTo(cx + Math.cos(a) * (radius + 3), cy + Math.sin(a) * (radius + 3));
    ctx.stroke();
    ctx.fillStyle = isRed ? "#b8251c" : "#2b1c0a";
    ctx.fillText(tk.l, cx + Math.cos(a) * (radius - 16), cy + Math.sin(a) * (radius - 16));
  }

  ctx.fillStyle = "rgba(43, 28, 10, 0.78)";
  ctx.font = "800 12px -apple-system, sans-serif";
  ctx.fillText("VU", cx, h * 0.68);

  const clamped = Math.max(0, Math.min(1, level));
  const needleAngle = startAngle + (endAngle - startAngle) * clamped;
  ctx.strokeStyle = "#19120a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(needleAngle) * (radius + 4), cy + Math.sin(needleAngle) * (radius + 4));
  ctx.stroke();

  ctx.fillStyle = "#1a140d";
  ctx.beginPath();
  ctx.arc(cx, h + 3, 13, Math.PI, 0);
  ctx.fill();
}

const canvasMain = document.getElementById("vuMain");
function vuLoop() {
  let target = 0.02;
  if (!audio.paused && audioCtx && analyserL && analyserR && !audio.muted) {
    const l = calcRms(analyserL, dataL);
    const r = calcRms(analyserR, dataR);
    target = Math.max(0.04, (l + r) * 0.55);
  }
  vuSmoothL += (target - vuSmoothL) * (target > vuSmoothL ? 0.32 : 0.12);
  if (canvasMain) drawVUMeter(canvasMain, vuSmoothL);
  requestAnimationFrame(vuLoop);
}
requestAnimationFrame(vuLoop);

/* ========== 工具函数 ========== */
function fmtTime(sec) {
  if (!sec || !isFinite(sec)) return "00:00";
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
function fmtSampleRate(sr) {
  if (!sr) return "-- kHz";
  return `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`;
}
function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function saveFavorites() {
  localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
  updateSmartCounts();
  persistStateSoon(true);
}
function recordRecent(trackId) {
  state.recentIds = [trackId, ...state.recentIds.filter((id) => id !== trackId)].slice(0, 50);
  localStorage.setItem(RECENT_KEY, JSON.stringify(state.recentIds));
  updateSmartCounts();
  persistStateSoon(true);
}

let persistTimer = null;
let lastSavedSec = -1;

function buildPersistPayload() {
  return {
    track_id: state.currentTrack?.id || "",
    position: Number((audio.currentTime || 0).toFixed(2)),
    selected_view: state.selectedView,
    play_mode: state.playMode,
    volume: state.volume,
    muted: state.muted,
    eq: state.eq,
    direct_bypass: state.directBypass,
    loudness: state.loudness,
    favorites: [...state.favorites],
    recent_ids: state.recentIds,
  };
}

function persistStateNow() {
  const payload = buildPersistPayload();
  const body = JSON.stringify(payload);
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/state", new Blob([body], { type: "application/json" }));
      return;
    }
  } catch (_) {}
  fetch("/api/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

function persistStateSoon(immediate = false) {
  if (immediate) {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    persistStateNow();
    return;
  }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistStateNow();
  }, 1500);
}

function applyTrackDisplay(track) {
  vfdTitle.textContent = track.title;
  vfdArtist.textContent = `${track.artist}${track.album ? " — " + track.album : ""}`;
  badgeCodec.textContent = track.codec;
  badgeHires.style.display = track.is_hires ? "inline-block" : "none";
  vfdSpecs.innerHTML = `
    <span>${fmtSampleRate(track.sample_rate)}</span><span class="sep">/</span>
    <span>${track.bit_depth ? track.bit_depth + "-bit" : "PCM"}</span><span class="sep">·</span>
    <span>${track.bitrate_kbps || "---"} kbps</span><span class="sep">·</span>
    <span>${track.size_mb} MB</span>
  `;

  dockTitle.textContent = track.title;
  dockArtist.textContent = track.artist;
  updateDockFav();

  if (track.has_cover) {
    const url = `/api/cover?id=${encodeURIComponent(track.id)}`;
    coverImg.src = url;
    coverImg.style.display = "block";
    coverFallback.style.display = "none";
    dockCoverImg.src = url;
    dockCoverImg.style.display = "block";
    dockCoverPh.style.display = "none";
  } else {
    coverImg.style.display = "none";
    coverFallback.style.display = "flex";
    dockCoverImg.style.display = "none";
    dockCoverPh.style.display = "inline";
  }
}

async function restoreSavedState() {
  try {
    const res = await fetch("/api/state");
    const saved = await res.json();
    if (!saved || typeof saved !== "object") return;

    if (Array.isArray(saved.favorites) && saved.favorites.length) {
      state.favorites = new Set(saved.favorites);
      localStorage.setItem(FAV_KEY, JSON.stringify(saved.favorites));
    }
    if (Array.isArray(saved.recent_ids) && saved.recent_ids.length) {
      state.recentIds = saved.recent_ids;
      localStorage.setItem(RECENT_KEY, JSON.stringify(saved.recent_ids));
    }
    if (typeof saved.volume === "number") setVolume(saved.volume);
    if (typeof saved.muted === "boolean") {
      state.muted = saved.muted;
      audio.muted = saved.muted;
      updateMuteUI();
    }
    if (typeof saved.play_mode === "number" && MODES[saved.play_mode]) {
      state.playMode = saved.play_mode;
      modeLabel.textContent = MODES[state.playMode].label;
      btnMode.title = `当前模式：${MODES[state.playMode].title}（点击切换）`;
    }
    if (saved.eq && typeof saved.eq === "object") {
      state.eq = {
        bass: Number(saved.eq.bass || 0),
        mid: Number(saved.eq.mid || 0),
        treble: Number(saved.eq.treble || 0),
        preset: saved.eq.preset || "原音直出",
      };
      eqBass.value = state.eq.bass;
      eqMid.value = state.eq.mid;
      eqTreble.value = state.eq.treble;
    }
    if (typeof saved.direct_bypass === "boolean") state.directBypass = saved.direct_bypass;
    if (typeof saved.loudness === "boolean") state.loudness = saved.loudness;
    applyEqGains();
    if (saved.selected_view) {
      state.selectedView = saved.selected_view;
    }

    updateSmartCounts();
    renderSidebar();
    applyFilter();

    if (saved.track_id) {
      let idx = state.filteredTracks.findIndex((t) => t.id === saved.track_id);
      if (idx < 0) {
        state.selectedView = "__ALL__";
        renderSidebar();
        applyFilter();
        idx = state.filteredTracks.findIndex((t) => t.id === saved.track_id);
      }
      if (idx >= 0) {
        const track = state.filteredTracks[idx];
        state.currentTrack = track;
        state.currentIndex = idx;
        applyTrackDisplay(track);
        audio.src = `/api/audio?id=${encodeURIComponent(track.id)}`;
        audio.volume = state.volume;
        audio.muted = state.muted;

        const targetPos = Math.max(0, Number(saved.position || 0));
        const dur = track.duration || 0;
        timeCur.textContent = fmtTime(targetPos);
        timeDur.textContent = fmtTime(dur);
        const pct = dur ? Math.min(100, (targetPos / dur) * 100) : 0;
        progressFill.style.width = `${pct}%`;
        progressThumb.style.left = `${pct}%`;

        audio.addEventListener("loadedmetadata", () => {
          if (targetPos > 0 && targetPos < (audio.duration || dur) - 1) {
            try { audio.currentTime = targetPos; } catch (_) {}
          }
        }, { once: true });

        renderTracks();
        renderQueue();
        loadLyrics(track.id).then(() => syncLyrics(targetPos));
        const activeRow = trackList.querySelector(".track-row.playing");
        if (activeRow) activeRow.scrollIntoView({ behavior: "instant", block: "center" });
        notifyNativeNowPlaying();
      }
    }
  } catch (e) {
    console.warn("Restore state skipped:", e);
  }
}
function notifyNativeNowPlaying() {
  const title = state.currentTrack?.title || "黑胶功放 HiFi";
  const artist = state.currentTrack?.artist || "";
  const album = state.currentTrack?.folder || "";
  const playing = !audio.paused;

  // 1. 同步状态给顶部菜单栏复古迷你黑胶面板
  try {
    window.webkit?.messageHandlers?.nowPlaying?.postMessage({
      title,
      artist,
      album,
      duration: audio.duration || state.currentTrack?.duration || 0,
      elapsed: audio.currentTime || 0,
      playing,
    });
  } catch (_) {}

  // 2. 通过唯一标准 MediaSession 上报给 macOS 控制中心（杜绝重复两条）
  if ("mediaSession" in navigator) {
    try {
      const artwork = state.currentTrack?.has_cover
        ? [{ src: `${location.origin}/api/cover?id=${encodeURIComponent(state.currentTrack.id)}`, sizes: "512x512", type: "image/jpeg" }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album, artwork });
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      if (audio.duration && isFinite(audio.duration) && navigator.mediaSession.setPositionState) {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          playbackRate: 1,
          position: Math.min(audio.currentTime || 0, audio.duration),
        });
      }
    } catch (_) {}
  }
}

if ("mediaSession" in navigator) {
  try {
    navigator.mediaSession.setActionHandler("play", () => { if (audio.paused) togglePlay(); });
    navigator.mediaSession.setActionHandler("pause", () => { if (!audio.paused) audio.pause(); });
    navigator.mediaSession.setActionHandler("previoustrack", () => playPrev());
    navigator.mediaSession.setActionHandler("nexttrack", () => playNext(false));
    navigator.mediaSession.setActionHandler("seekto", (d) => {
      if (d && typeof d.seekTime === "number" && audio.duration) audio.currentTime = d.seekTime;
    });
  } catch (_) {}
}

/* ========== 曲库加载与视图筛选 ========== */
function updateSmartCounts() {
  document.getElementById("cntAll").textContent = state.allTracks.length;
  document.getElementById("cntFav").textContent = state.allTracks.filter((t) => state.favorites.has(t.id)).length;
  document.getElementById("cntRecent").textContent = state.recentIds.filter((id) => state.allTracks.some((t) => t.id === id)).length;
  document.getElementById("cntHires").textContent = state.allTracks.filter((t) => t.is_hires).length;
}

async function loadLibrary(rescan = false) {
  const res = await fetch(`/api/library${rescan ? "?rescan=1" : ""}`);
  const data = await res.json();
  state.albums = data.albums || [];
  state.musicRoots = data.music_roots || [];
  state.allTracks = data.tracks || [];
  shelfStats.textContent = `共 ${data.total_tracks} 首 · ${data.lossless_tracks} 首无损`;
  updateSmartCounts();
  renderSidebar();
  renderMountedRoots();
  applyFilter();
}

function renderMountedRoots() {
  const section = document.getElementById("mountSection");
  const list = document.getElementById("mountList");
  const extraRoots = state.musicRoots.slice(1);
  if (!extraRoots.length) {
    section.style.display = "none";
    list.innerHTML = "";
    return;
  }
  section.style.display = "block";
  list.innerHTML = "";
  for (const r of extraRoots) {
    const baseName = r.split("/").filter(Boolean).pop() || r;
    const li = document.createElement("li");
    li.className = "mount-item";
    li.title = r;
    li.innerHTML = `<span class="mount-name">📁 ${escapeHtml(baseName)}</span><button class="unmount-btn" title="取消挂载（不会删除原文件）">✕</button>`;
    li.querySelector(".unmount-btn").onclick = async () => {
      await fetch("/api/roots/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: r }),
      });
      if (state.selectedView.startsWith(baseName)) state.selectedView = "__ALL__";
      loadLibrary(false);
    };
    list.appendChild(li);
  }
}

document.getElementById("btnMountFolder").onclick = () => {
  const handler = window.webkit?.messageHandlers?.pickFolder;
  if (handler) {
    handler.postMessage({});
  } else {
    const manual = prompt("请输入要挂载的本地音乐文件夹完整路径：");
    if (manual) window.__onFolderPicked([manual.trim()]);
  }
};

window.__onFolderPicked = async (paths) => {
  if (!Array.isArray(paths) || !paths.length) return;
  for (const p of paths) {
    await fetch("/api/roots/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: p }),
    });
  }
  loadLibrary(false);
};

function renderSidebar() {
  document.querySelectorAll("#smartNavList .nav-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.view === state.selectedView);
    el.onclick = () => {
      state.selectedView = el.dataset.view;
      renderSidebar();
      applyFilter();
    };
  });

  albumList.innerHTML = "";
  for (const a of state.albums) {
    const li = document.createElement("li");
    li.className = `nav-item${state.selectedView === a.name ? " active" : ""}`;
    li.innerHTML = `<span class="nav-label">💿 ${escapeHtml(a.name)}</span><span class="nav-badge">${a.count}</span>`;
    li.onclick = () => {
      state.selectedView = a.name;
      renderSidebar();
      applyFilter();
    };
    albumList.appendChild(li);
  }
}

function applyFilter() {
  const q = state.searchQuery.trim().toLowerCase();
  let base = state.allTracks;
  let titleText = "全部无损曲库";

  if (state.selectedView === "__FAV__") {
    base = state.allTracks.filter((t) => state.favorites.has(t.id));
    titleText = "红心收藏";
  } else if (state.selectedView === "__RECENT__") {
    const byId = new Map(state.allTracks.map((t) => [t.id, t]));
    base = state.recentIds.map((id) => byId.get(id)).filter(Boolean);
    titleText = "最近播放";
  } else if (state.selectedView === "__HIRES__") {
    base = state.allTracks.filter((t) => t.is_hires);
    titleText = "Hi-Res 母带";
  } else if (state.selectedView !== "__ALL__") {
    base = state.allTracks.filter((t) => t.folder === state.selectedView);
    titleText = state.selectedView;
  }

  state.filteredTracks = q
    ? base.filter((t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.folder.toLowerCase().includes(q)
      )
    : base;

  listTitle.textContent = titleText;
  listSub.textContent = `${state.filteredTracks.length} 首曲目`;

  if (state.currentTrack) {
    state.currentIndex = state.filteredTracks.findIndex((t) => t.id === state.currentTrack.id);
  }
  renderTracks();
  renderQueue();
}

function renderTracks() {
  trackList.innerHTML = "";
  if (!state.filteredTracks.length) {
    trackList.innerHTML = `<li style="padding:40px;text-align:center;color:#777d88;font-size:13px;">当前列表暂无曲目</li>`;
    return;
  }
  state.filteredTracks.forEach((t, idx) => {
    const isPlaying = state.currentTrack && state.currentTrack.id === t.id;
    const isFav = state.favorites.has(t.id);
    const li = document.createElement("li");
    li.className = `track-row${isPlaying ? " playing" : ""}`;
    const specBadge = t.is_hires
      ? `<span class="badge-mini hires">HI-RES</span>`
      : `<span class="badge-mini">${escapeHtml(t.codec)}</span>`;
    const lrcBadge = t.has_lyrics ? `<span class="badge-mini lrc">词</span>` : "";

    li.innerHTML = `
      <span class="tr-idx">${isPlaying ? "♪" : idx + 1}</span>
      <button class="row-fav${isFav ? " active" : ""}" title="${isFav ? "取消红心" : "加入红心收藏"}">${isFav ? "♥" : "♡"}</button>
      <div class="tr-main">
        <div class="tr-title">${escapeHtml(t.title)}</div>
        <div class="tr-artist">${escapeHtml(t.artist)} · ${escapeHtml(t.folder)}</div>
      </div>
      <div class="tr-spec">${specBadge}${lrcBadge}<span>${t.bitrate_kbps ? t.bitrate_kbps + "k" : ""}</span></div>
      <span class="tr-dur">${fmtTime(t.duration)}</span>
    `;
    li.querySelector(".row-fav").onclick = (e) => {
      e.stopPropagation();
      toggleFavorite(t.id);
    };
    li.onclick = () => playTrackAt(idx);
    trackList.appendChild(li);
  });
}

function toggleFavorite(trackId) {
  if (!trackId) return;
  if (state.favorites.has(trackId)) state.favorites.delete(trackId);
  else state.favorites.add(trackId);
  saveFavorites();
  updateDockFav();
  if (state.selectedView === "__FAV__") applyFilter();
  else renderTracks();
}

function updateDockFav() {
  const isFav = state.currentTrack && state.favorites.has(state.currentTrack.id);
  btnDockFav.classList.toggle("active", Boolean(isFav));
}

function renderQueue() {
  const qList = document.getElementById("queueList");
  document.getElementById("queueTitle").textContent = `当前播放队列（${state.filteredTracks.length} 首）`;
  qList.innerHTML = "";
  state.filteredTracks.forEach((t, idx) => {
    const li = document.createElement("li");
    li.className = `queue-item${state.currentTrack && state.currentTrack.id === t.id ? " playing" : ""}`;
    li.innerHTML = `<span>${idx + 1}. ${escapeHtml(t.title)}</span><span style="color:#7d8390;font-size:11px;">${escapeHtml(t.artist)}</span>`;
    li.onclick = () => playTrackAt(idx);
    qList.appendChild(li);
  });
}

/* ========== 播放核心控制 ========== */
async function playTrackAt(index) {
  if (index < 0 || index >= state.filteredTracks.length) return;
  const track = state.filteredTracks[index];
  state.currentTrack = track;
  state.currentIndex = index;

  ensureAudioGraph();
  audio.src = `/api/audio?id=${encodeURIComponent(track.id)}`;
  audio.volume = state.volume;
  audio.muted = state.muted;
  recordRecent(track.id);

  // 更新 VFD 屏 + 底部控制栏
  applyTrackDisplay(track);

  renderTracks();
  renderQueue();
  loadLyrics(track.id);
  persistStateSoon(true);

  try {
    await audio.play();
  } catch (e) {
    console.warn("Play error:", e);
  }
  updatePlayUI();
  notifyNativeNowPlaying();
}

function updatePlayUI() {
  const playing = !audio.paused;
  svgPlay.style.display = playing ? "none" : "block";
  svgPause.style.display = playing ? "block" : "none";
  vinylDisc.classList.toggle("spinning", playing);
  tonearm.classList.toggle("engaged", playing);
}

function togglePlay() {
  if (!state.currentTrack) {
    if (state.filteredTracks.length) playTrackAt(0);
    return;
  }
  ensureAudioGraph();
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

function playNext(auto = false) {
  if (!state.filteredTracks.length) return;
  if (auto && state.playMode === 2) {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  if (state.playMode === 1 && state.filteredTracks.length > 1) {
    let n = state.currentIndex;
    while (n === state.currentIndex) n = Math.floor(Math.random() * state.filteredTracks.length);
    playTrackAt(n);
    return;
  }
  playTrackAt((state.currentIndex + 1) % state.filteredTracks.length);
}

function playPrev() {
  if (!state.filteredTracks.length) return;
  if (audio.currentTime > 4) { audio.currentTime = 0; return; }
  playTrackAt((state.currentIndex - 1 + state.filteredTracks.length) % state.filteredTracks.length);
}

/* ========== 同步歌词 ========== */
async function loadLyrics(trackId) {
  state.lyrics = [];
  state.activeLyricIdx = -1;
  try {
    const res = await fetch(`/api/lyrics?id=${encodeURIComponent(trackId)}`);
    const data = await res.json();
    state.lyrics = data.lines || [];
  } catch (_) {}

  if (!state.lyrics.length) {
    lyricsScroll.innerHTML = `<div class="lyrics-empty">这首无损曲目暂无匹配歌词（.lrc）</div>`;
    return;
  }
  lyricsScroll.innerHTML = state.lyrics
    .map((l, i) => `<div class="lyric-line" data-idx="${i}">${escapeHtml(l.text)}</div>`)
    .join("");
  lyricsScroll.querySelectorAll(".lyric-line").forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.idx);
      if (state.lyrics[i]) {
        audio.currentTime = state.lyrics[i].time;
        if (audio.paused) audio.play().catch(() => {});
      }
    };
  });
}

function syncLyrics(cur) {
  if (!state.lyrics.length) return;
  let idx = -1;
  for (let i = 0; i < state.lyrics.length; i++) {
    if (cur >= state.lyrics[i].time - 0.15) idx = i;
    else break;
  }
  if (idx === state.activeLyricIdx) return;
  state.activeLyricIdx = idx;
  const nodes = lyricsScroll.querySelectorAll(".lyric-line");
  nodes.forEach((n, i) => n.classList.toggle("active", i === idx));
  if (idx >= 0 && nodes[idx] && lyricsView.style.display !== "none") {
    nodes[idx].scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

/* ========== 音量 & 静音 ========== */
function setVolume(v) {
  state.volume = Math.max(0, Math.min(1, v));
  audio.volume = state.volume;
  if (state.volume > 0 && state.muted) {
    state.muted = false;
    audio.muted = false;
  }
  const pct = Math.round(state.volume * 100);
  volumeSlider.value = String(pct);
  volumeVal.textContent = `${pct}%`;
  updateMuteUI();
}
function toggleMute() {
  state.muted = !state.muted;
  audio.muted = state.muted;
  updateMuteUI();
}
function updateMuteUI() {
  const silent = state.muted || state.volume === 0;
  svgVolOn.style.display = silent ? "none" : "block";
  svgVolOff.style.display = silent ? "block" : "none";
}
setVolume(0.8);

volumeSlider.addEventListener("input", () => setVolume(Number(volumeSlider.value) / 100));
btnMute.onclick = toggleMute;

/* ========== 进度条点击与拖动 ========== */
let seeking = false;
function seekAtClientX(clientX) {
  if (!audio.duration) return;
  const rect = progressRail.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  audio.currentTime = ratio * audio.duration;
}
progressRail.addEventListener("mousedown", (e) => { seeking = true; seekAtClientX(e.clientX); });
window.addEventListener("mousemove", (e) => { if (seeking) seekAtClientX(e.clientX); });
window.addEventListener("mouseup", () => { seeking = false; });

/* ========== Audio 事件绑定 ========== */
audio.addEventListener("play", () => { updatePlayUI(); notifyNativeNowPlaying(); persistStateSoon(true); });
audio.addEventListener("pause", () => { updatePlayUI(); notifyNativeNowPlaying(); persistStateSoon(true); });
audio.addEventListener("ended", () => playNext(true));
audio.addEventListener("timeupdate", () => {
  const dur = audio.duration || state.currentTrack?.duration || 0;
  const cur = audio.currentTime || 0;
  timeCur.textContent = fmtTime(cur);
  timeDur.textContent = fmtTime(dur);
  const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
  progressFill.style.width = `${pct}%`;
  progressThumb.style.left = `${pct}%`;
  syncLyrics(cur);
  const sec = Math.floor(cur);
  if (sec !== lastSavedSec) {
    notifyNativeNowPlaying();
  }
  if (Math.abs(sec - lastSavedSec) >= 3) {
    lastSavedSec = sec;
    persistStateSoon(false);
  }
});
window.addEventListener("pagehide", persistStateNow);
window.addEventListener("beforeunload", persistStateNow);

/* ========== 控制按钮事件 ========== */
btnPlay.onclick = togglePlay;
btnPrev.onclick = playPrev;
btnNext.onclick = () => playNext(false);
btnDockFav.onclick = () => toggleFavorite(state.currentTrack?.id);
document.getElementById("btnPlayAll").onclick = () => {
  if (state.filteredTracks.length) playTrackAt(0);
};
btnMode.onclick = () => {
  state.playMode = (state.playMode + 1) % MODES.length;
  modeLabel.textContent = MODES[state.playMode].label;
  btnMode.title = `当前模式：${MODES[state.playMode].title}（点击切换）`;
};

function showLyricsTab(show) {
  tabTracks.classList.toggle("active", !show);
  tabLyrics.classList.toggle("active", show);
  btnLyricsDock.classList.toggle("active", show);
  trackView.style.display = show ? "none" : "flex";
  lyricsView.style.display = show ? "flex" : "none";
  if (show && state.activeLyricIdx >= 0) {
    const activeEl = lyricsScroll.querySelector(".lyric-line.active");
    if (activeEl) activeEl.scrollIntoView({ behavior: "instant", block: "center" });
  }
}
tabTracks.onclick = () => showLyricsTab(false);
tabLyrics.onclick = () => showLyricsTab(true);
btnLyricsDock.onclick = () => showLyricsTab(lyricsView.style.display === "none");

const btnToggleDeck = document.getElementById("btnToggleDeck");
btnToggleDeck.onclick = () => {
  const collapsed = ampDeck.classList.toggle("collapsed");
  btnToggleDeck.textContent = collapsed ? "▼ 展开仪表台" : "▲ 收起仪表台";
};

searchInput.addEventListener("input", () => {
  state.searchQuery = searchInput.value;
  applyFilter();
});
document.getElementById("btnRescan").onclick = () => loadLibrary(true);

/* ========== EQ 音调弹窗 & 播放队列弹窗 ========== */
const eqPopover = document.getElementById("eqPopover");
const queuePopover = document.getElementById("queuePopover");
const eqBass = document.getElementById("eqBass");
const eqMid = document.getElementById("eqMid");
const eqTreble = document.getElementById("eqTreble");

btnDirect.onclick = toggleDirectBypass;
chkLoudness.addEventListener("change", () => {
  state.loudness = chkLoudness.checked;
  ensureAudioGraph();
  applyEqGains();
  persistStateSoon(true);
});

document.getElementById("btnEq").onclick = () => {
  queuePopover.classList.remove("open");
  eqPopover.classList.toggle("open");
};
document.getElementById("btnCloseEq").onclick = () => eqPopover.classList.remove("open");

document.getElementById("btnQueue").onclick = () => {
  eqPopover.classList.remove("open");
  queuePopover.classList.toggle("open");
};
document.getElementById("btnCloseQueue").onclick = () => queuePopover.classList.remove("open");

document.querySelectorAll("#eqPresets .preset-chip").forEach((chip) => {
  chip.onclick = () => {
    const p = EQ_PRESETS[chip.dataset.preset];
    if (!p) return;
    document.querySelectorAll("#eqPresets .preset-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    state.eq = { bass: p.bass, mid: p.mid, treble: p.treble, preset: p.name };
    eqBass.value = p.bass;
    eqMid.value = p.mid;
    eqTreble.value = p.treble;
    ensureAudioGraph();
    applyEqGains();
  };
});

[eqBass, eqMid, eqTreble].forEach((slider) => {
  slider.addEventListener("input", () => {
    document.querySelectorAll("#eqPresets .preset-chip").forEach((c) => c.classList.remove("active"));
    state.eq = {
      bass: Number(eqBass.value),
      mid: Number(eqMid.value),
      treble: Number(eqTreble.value),
      preset: "自定义",
    };
    ensureAudioGraph();
    applyEqGains();
  });
});

/* ========== 键盘快捷键 & 原生媒体键桥接 ========== */
window.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (e.code === "Space") {
    e.preventDefault();
    if (document.activeElement?.tagName === "BUTTON") document.activeElement.blur();
    togglePlay();
  }
  else if (e.code === "ArrowRight") { e.preventDefault(); playNext(false); }
  else if (e.code === "ArrowLeft") { e.preventDefault(); playPrev(); }
  else if (e.code === "ArrowUp") { e.preventDefault(); setVolume(state.volume + 0.05); persistStateSoon(false); }
  else if (e.code === "ArrowDown") { e.preventDefault(); setVolume(state.volume - 0.05); persistStateSoon(false); }
  else if (e.key === "m" || e.key === "M") { e.preventDefault(); toggleMute(); persistStateSoon(true); }
  else if (e.key === "d" || e.key === "D") { e.preventDefault(); toggleDirectBypass(); }
  else if (e.key === "l" || e.key === "L") { e.preventDefault(); showLyricsTab(lyricsView.style.display === "none"); }
}, true);

window.__vinylAmpControl = (cmd) => {
  if (cmd === "toggle") togglePlay();
  else if (cmd === "play") { if (audio.paused) togglePlay(); }
  else if (cmd === "pause") { if (!audio.paused) audio.pause(); }
  else if (cmd === "next") playNext(false);
  else if (cmd === "prev") playPrev();
  else if (cmd === "saveState") persistStateNow();
};

/* ========== 内置「收录新唱片」抽屉 ========== */
const syncDrawer = document.getElementById("syncDrawer");
const syncBackdrop = document.getElementById("syncBackdrop");
const syncInput = document.getElementById("syncInput");
const btnStartSync = document.getElementById("btnStartSync");
const syncDot = document.getElementById("syncDot");
const syncStatusText = document.getElementById("syncStatusText");
const syncLog = document.getElementById("syncLog");

function openDrawer() {
  syncDrawer.classList.add("open");
  syncBackdrop.classList.add("open");
  setTimeout(() => syncInput.focus(), 180);
  pollSyncStatus();
}
function closeDrawer() {
  syncDrawer.classList.remove("open");
  syncBackdrop.classList.remove("open");
}

document.getElementById("btnOpenSync").onclick = openDrawer;
document.getElementById("btnCloseSync").onclick = closeDrawer;
syncBackdrop.onclick = closeDrawer;

async function pollSyncStatus() {
  try {
    const res = await fetch("/api/sync/status");
    const st = await res.json();
    syncDot.className = `status-dot ${st.status}`;
    syncStatusText.textContent = st.message || "待命中";
    if (st.logs && st.logs.length) {
      syncLog.textContent = st.logs.join("\n");
      syncLog.scrollTop = syncLog.scrollHeight;
    }
    btnStartSync.disabled = st.running;
    if (st.running) {
      if (!state.syncPolling) state.syncPolling = setInterval(pollSyncStatus, 1200);
    } else if (state.syncPolling) {
      clearInterval(state.syncPolling);
      state.syncPolling = null;
      if (st.status === "done") loadLibrary(false);
    }
  } catch (_) {}
}

btnStartSync.onclick = async () => {
  const val = syncInput.value.trim();
  if (!val) return;
  btnStartSync.disabled = true;
  try {
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: val }),
    });
    const data = await res.json();
    if (!res.ok) {
      syncStatusText.textContent = data.error || "启动失败";
      btnStartSync.disabled = false;
      return;
    }
    syncInput.value = "";
    pollSyncStatus();
  } catch (_) {
    syncStatusText.textContent = "网络请求失败";
    btnStartSync.disabled = false;
  }
};
syncInput.addEventListener("keydown", (e) => { if (e.key === "Enter") btnStartSync.click(); });

let lastLibraryVersion = "";
async function checkAutoWatch() {
  try {
    const res = await fetch("/api/library/version");
    const data = await res.json();
    if (lastLibraryVersion && data.version && data.version !== lastLibraryVersion) {
      lastLibraryVersion = data.version;
      await loadLibrary(false);
    } else if (data.version) {
      lastLibraryVersion = data.version;
    }
  } catch (_) {}
}

loadLibrary(false).then(async () => {
  await restoreSavedState();
  checkAutoWatch();
});
setInterval(checkAutoWatch, 4000);
