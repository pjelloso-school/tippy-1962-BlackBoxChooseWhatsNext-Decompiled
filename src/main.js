"use strict";
const $ = (id) => document.getElementById(id),
  video = $("camera"),
  canvas = $("view"),
  ctx = canvas.getContext("2d", { alpha: false });
const scan = document.createElement("canvas"),
  scanCtx = scan.getContext("2d", { willReadFrequently: true });
let stream = null,
  active = false,
  reviewing = false,
  front = false,
  mode = "photo",
  busy = false;
let target = null,
  candidate = null,
  hits = 0,
  lastSeen = 0,
  lastCandidate = 0,
  lastScan = 0,
  failed = false;
let scene = "scan",
  anchor = null,
  startedAt = 0,
  baseElevation = null,
  elevation = null,
  tiltHold = 0,
  sensorAllowed = false;
let countdown = 0,
  countdownEnd = 0;
let recorder = null,
  recording = false,
  stopping = false,
  recordStream = null,
  chunks = [],
  recordStarted = 0,
  limitTimer = null;
let lastBlob = null,
  lastFile = null,
  lastURL = null,
  toastTimer = null;
let audio = null,
  master = null,
  audioOutput = null,
  musicTimer = null,
  nextNote = 0,
  noteIndex = 0,
  soundOn = true;
const alienImages = [
  "./assets/aliens/alien-visitor.png",
  "./assets/aliens/alien-companion.png",
  "./assets/aliens/alien-pair.png",
].map((src) => {
  const image = new Image();
  image.src = src;
  return image;
});
const assetsReady = Promise.all(alienImages.map((image) => image.decode()));
assetsReady.catch(() => {});
let roll = 0,
  baseRoll = null,
  sway = 0,
  lastMotionAngle = null,
  motionAt = null,
  directionAt = null;
let stableSince = null,
  stableReference = null,
  leftHold = null,
  rightHold = null;
function lateralTilt(beta, gamma, angle) {
  const r = (angle * Math.PI) / 180;
  return gamma * Math.cos(r) + beta * Math.sin(r);
}
function updateSway() {
  const delta = baseRoll === null ? 0 : roll - baseRoll,
    quiet = Math.abs(delta) < 3 ? 0 : Math.sign(delta) * (Math.abs(delta) - 3);
  const desired = clamp(quiet / 42, -0.7, 0.7);
  sway += (desired - sway) * 0.045;
  return sway;
}
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (v) => 1 - Math.pow(1 - clamp(v), 3);
function tell(text) {
  $("toast").firstElementChild.textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}
function status(text) {
  if ($("status").textContent !== text) $("status").textContent = text;
}
function resize() {
  if (recording || stopping) return;
  const ratio = innerHeight / innerWidth;
  canvas.width = Math.round(
    Math.min(
      innerWidth * Math.min(devicePixelRatio || 1, 2),
      1080,
      1920 / ratio,
    ),
  );
  canvas.height = Math.round(canvas.width * ratio);
  scan.width = 160;
  scan.height = Math.max(64, Math.round(160 * ratio));
}
function overlap(a, b) {
  if (!a || !b) return 0;
  const n =
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return n / (a.w * a.h + b.w * b.h - n || 1);
}
function detect(image) {
  const { width: w, height: h, data } = image,
    N = w * h,
    gray = new Uint8Array(N),
    queue = new Int32Array(N);
  let best = null,
    scoreBest = 0;
  for (let i = 0; i < N; i++)
    gray[i] = Math.round(
      0.2126 * data[i * 4] +
        0.7152 * data[i * 4 + 1] +
        0.0722 * data[i * 4 + 2],
    );
  for (const threshold of [45, 75, 105]) {
    const seen = new Uint8Array(N);
    for (let seed = 0; seed < N; seed++) {
      if (seen[seed] || gray[seed] > threshold) continue;
      let head = 0,
        tail = 0,
        n = 0,
        sum = 0,
        x0 = w,
        y0 = h,
        x1 = 0,
        y1 = 0;
      queue[tail++] = seed;
      seen[seed] = 1;
      while (head < tail) {
        const p = queue[head++],
          x = p % w,
          y = Math.floor(p / w);
        n++;
        sum += gray[p];
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
        for (const q of [
          x > 0 ? p - 1 : -1,
          x < w - 1 ? p + 1 : -1,
          y > 0 ? p - w : -1,
          y < h - 1 ? p + w : -1,
        ])
          if (q >= 0 && !seen[q] && gray[q] <= threshold) {
            seen[q] = 1;
            queue[tail++] = q;
          }
      }
      const bw = x1 - x0 + 1,
        bh = y1 - y0 + 1,
        area = bw * bh,
        fill = n / area,
        ratio = bw / bh;
      if (
        area < N * 0.012 ||
        area > N * 0.8 ||
        bw < w * 0.1 ||
        bh < h * 0.08 ||
        ratio < 0.4 ||
        ratio > 2.3 ||
        fill < 0.5
      )
        continue;
      if (
        Number(x0 === 0) +
          Number(x1 === w - 1) +
          Number(y0 === 0) +
          Number(y1 === h - 1) >
        1
      )
        continue;
      let ring = 0,
        samples = 0;
      for (let y = Math.max(0, y0 - 3); y <= Math.min(h - 1, y1 + 3); y++)
        for (let x = Math.max(0, x0 - 3); x <= Math.min(w - 1, x1 + 3); x++) {
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) continue;
          ring += gray[y * w + x];
          samples++;
        }
      const contrast = samples ? ring / samples - sum / n : 0;
      if (contrast < 12 || sum / n > 95) continue;
      const score = n * fill * (0.7 + Math.min(contrast, 80) / 80);
      if (score > scoreBest) {
        scoreBest = score;
        best = { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h };
      }
    }
  }
  return best;
}
function resetDetection() {
  candidate = null;
  hits = 0;
  stableSince = null;
  stableReference = null;
}
function inspect(now) {
  if (scene !== "scan") return;
  scanCtx.drawImage(canvas, 0, 0, scan.width, scan.height);
  const found = detect(scanCtx.getImageData(0, 0, scan.width, scan.height));
  if (!found) {
    if (now - lastCandidate > 440) resetDetection();
    return;
  }
  const centered =
    found.x + found.w / 2 > 0.15 &&
    found.x + found.w / 2 < 0.85 &&
    found.y + found.h / 2 > 0.12 &&
    found.y + found.h / 2 < 0.85;
  if (!centered) {
    resetDetection();
    return;
  }
  const continuous =
    candidate &&
    now - lastCandidate <= 480 &&
    overlap(candidate, found) > 0.65 &&
    overlap(stableReference, found) > 0.55 &&
    Math.abs(found.x + found.w / 2 - candidate.x - candidate.w / 2) < 0.035 &&
    Math.abs(found.y + found.h / 2 - candidate.y - candidate.h / 2) < 0.035;
  if (!continuous) {
    candidate = { ...found };
    stableReference = { ...found };
    stableSince = now;
    hits = 1;
  } else {
    hits++;
    for (const key of ["x", "y", "w", "h"])
      candidate[key] += (found[key] - candidate[key]) * 0.25;
  }
  lastCandidate = now;
  if (hits >= 6 && stableSince !== null && now - stableSince >= 1150) {
    target = { ...candidate };
    anchor = { ...candidate };
    lastSeen = now;
    scene = "armed";
    armedAt = now;
    baseElevation = elevation;
    status(worldInstruction());
  }
}
async function requestTilt() {
  try {
    if (!window.DeviceOrientationEvent) return false;
    if (typeof DeviceOrientationEvent.requestPermission === "function")
      return (await DeviceOrientationEvent.requestPermission()) === "granted";
    return true;
  } catch {
    return false;
  }
}
function cameraElevation(beta, gamma, isFront = false) {
  return Math.asin(
    clamp(
      (isFront ? 1 : -1) *
        Math.cos((beta * Math.PI) / 180) *
        Math.cos((gamma * Math.PI) / 180),
      -1,
      1,
    ),
  );
}
function onTilt(event) {
  updateDirection(event);
  if (
    !sensorAllowed ||
    !Number.isFinite(event.beta) ||
    !Number.isFinite(event.gamma)
  )
    return;
  const now = performance.now(),
    dt = motionAt === null ? 0.016 : clamp((now - motionAt) / 1000, 0.008, 0.1),
    blend = 1 - Math.exp(-dt / 0.15);
  motionAt = now;
  const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0,
    nextRoll = lateralTilt(event.beta, event.gamma, angle);
  if (lastMotionAngle !== angle) {
    lastMotionAngle = angle;
    roll = nextRoll;
    baseRoll = nextRoll;
    tiltHold = 0;
    if (scene === "armed") baseElevation = null;
  } else {
    const d = nextRoll - roll;
    if (Math.abs(d) > 0.5) roll += clamp(d, -180 * dt, 180 * dt) * blend;
  }
  if (baseRoll === null) baseRoll = roll;
  const reading = cameraElevation(event.beta, event.gamma, front);
  elevation =
    elevation === null
      ? reading
      : elevation + clamp(reading - elevation, -3 * dt, 3 * dt) * blend;
  if (scene === "armed" && world === "space") {
    if (baseElevation === null) baseElevation = elevation;
    if (elevation - baseElevation > 0.26) {
      if (!tiltHold) tiltHold = now;
      if (now - tiltHold >= 350) launch();
    } else tiltHold = 0;
  }
  checkLookMovement();
}
addEventListener("deviceorientation", onTilt);
function launch() {
  if (!active || reviewing || !anchor || scene === "launch") return;
  scene = "launch";
  baseRoll = roll;
  sway = 0;
  startedAt = performance.now();
  beginWorld(startedAt);
  initAudio();
  if (soundOn) boing();
}

canvas.addEventListener("pointerup", interactWorld);
function rounded(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function oval(x, y, rx, ry, fill, stroke) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}
function alien(x, y, s, t, variant = 0) {
  const spec = [
    { i: 0, a: 0, b: 1 },
    { i: 1, a: 0, b: 1 },
    { i: 2, a: 0, b: 0.49 },
    { i: 2, a: 0.51, b: 1 },
  ][variant];
  const image = alienImages[spec.i];
  if (!image.complete || !image.naturalWidth) return;
  const sx = image.naturalWidth * spec.a,
    sw = image.naturalWidth * (spec.b - spec.a),
    h = s * 1.25,
    w = (h * sw) / image.naturalHeight;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.sin(t * 1.5) * 0.06 + sway * 0.12);
  ctx.drawImage(image, sx, 0, sw, image.naturalHeight, -w / 2, -h * 0.8, w, h);
  ctx.restore();
}
function saucer(x, y, s, t, angle = 0, learner = false, variant = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  oval(0, s * 0.12, s * 0.48, s * 0.11, "rgba(0,0,0,.2)");
  const dome = ctx.createLinearGradient(0, -s * 0.37, 0, 0);
  dome.addColorStop(0, "rgba(194,248,231,.85)");
  dome.addColorStop(1, "rgba(49,120,126,.75)");
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, -s * 0.06, s * 0.25, s * 0.28, 0, Math.PI, Math.PI * 2);
  ctx.lineTo(s * 0.25, -s * 0.06);
  ctx.closePath();
  ctx.fillStyle = dome;
  ctx.fill();
  ctx.strokeStyle = "#b2e8d5";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
  alien(0, -s * 0.08, s * 0.27, t, variant);
  const metal = ctx.createLinearGradient(0, -s * 0.05, 0, s * 0.16);
  metal.addColorStop(0, "#e8e9df");
  metal.addColorStop(0.4, "#707f88");
  metal.addColorStop(1, "#263540");
  oval(0, s * 0.025, s * 0.5, s * 0.14, metal, "#c1cec9");
  ctx.shadowColor = "#ffcf67";
  ctx.shadowBlur = s * 0.06;
  for (let i = 0; i < 7; i++)
    oval(
      (-3 + i) * s * 0.115,
      s * 0.075 + Math.abs(i - 3) * -0.006 * s,
      s * 0.025,
      s * 0.014,
      Math.sin(t * 4 + i) > 0.1 ? "#ffcf67" : "#6d754a",
    );
  ctx.shadowBlur = 0;
  if (learner) {
    ctx.fillStyle = "#c94840";
    rounded(-s * 0.065, s * 0.015, s * 0.13, s * 0.13, s * 0.01);
    ctx.fill();
    ctx.fillStyle = "white";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `bold ${s * 0.095}px Arial`;
    ctx.fillText("L", 0, s * 0.08);
  }
  ctx.restore();
}
function spaceScene(now) {
  const drift = updateSway(),
    W = canvas.width,
    H = canvas.height,
    t = scene === "launch" ? (now - startedAt) / 1000 : 0;
  const tilt =
    elevation !== null && baseElevation !== null
      ? clamp(elevation - baseElevation, -0.15, 0.45)
      : 0;
  const roof = clamp(
    anchor.y * H + Math.tan(tilt) * H * 0.8,
    H * 0.28,
    H * 0.9,
  );
  const cx = clamp((anchor.x + anchor.w / 2) * W, W * 0.25, W * 0.75),
    s = clamp(anchor.w * W, W * 0.3, W * 0.62);
  const colors = ["#a9ff8c", "#94f5ff", "#d3adff"];
  ctx.save();
  ctx.translate(drift * W * 0.025, 0);
  const portalAlpha = scene === "armed" ? 1 : 1 - clamp((t - 7.7) / 0.8);
  if (portalAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = portalAlpha;
    ctx.lineWidth = Math.max(1, W * 0.003);
    ctx.shadowColor = "#ffcf67";
    ctx.shadowBlur = 14;
    oval(cx, roof, s * 0.42, s * 0.065, "rgba(255,207,103,.07)", "#ffcf67");
    oval(cx, roof, s * 0.33, s * 0.04, null, "rgba(255,235,170,.7)");
    ctx.restore();
  }
  if (scene === "armed") {
    ctx.restore();
    return;
  }
  const arrival = ease(t / 2.2);
  ctx.save();
  ctx.globalAlpha = arrival * 0.45;
  ctx.lineWidth = Math.max(1, W * 0.002);
  for (let i = 0; i < 36; i++) {
    const x =
      W * (0.04 + ((i * 0.618) % 0.92)) + Math.sin(t * 0.35 + i) * W * 0.018;
    const y =
      H * (0.13 + ((i * 0.137) % 0.53)) + Math.cos(t * 0.45 + i) * H * 0.012;
    const size = W * (0.003 + 0.003 * (0.5 + 0.5 * Math.sin(t * 2 + i)));
    ctx.strokeStyle = colors[i % 3];
    ctx.beginPath();
    ctx.moveTo(x - size, y);
    ctx.lineTo(x + size, y);
    ctx.moveTo(x, y - size);
    ctx.lineTo(x, y + size);
    ctx.stroke();
  }
  ctx.restore();
  const fleet = [
    { x: 0.5, y: 0.145, z: 0.62, start: 0, v: 0 },
    { x: 0.88, y: 0.22, z: 0.33, start: 1.1, v: 1 },
    { x: 0.1, y: 0.22, z: 0.26, start: 2.2, v: 2 },
    { x: 0.88, y: 0.66, z: 0.25, start: 3.1, v: 3 },
  ];
  for (let i = 0; i < fleet.length; i++) {
    const f = fleet[i];
    if (t < f.start) continue;
    const r = ease((t - f.start) / 2),
      x =
        cx * (1 - r) +
        (W * f.x + Math.sin(t * (0.8 + i * 0.2) + i) * W * 0.025) * r;
    const y =
      (roof + s * 0.15) * (1 - r) +
      (H * f.y + Math.sin(t * 1.7 + i) * H * 0.012) * r;
    ctx.save();
    if (r < 1) {
      ctx.beginPath();
      ctx.rect(-W, 0, W * 3, roof + 2);
      ctx.clip();
    }
    ctx.strokeStyle = colors[i % 3];
    ctx.lineWidth = Math.max(1, W * 0.004);
    ctx.globalAlpha = 0.24 * r;
    ctx.beginPath();
    ctx.moveTo(x - s * f.z * 0.45, y + s * f.z * 0.025);
    ctx.quadraticCurveTo(
      x - s * f.z * 0.8,
      y - H * 0.025,
      x - s * f.z,
      y + Math.sin(t * 2 + i) * H * 0.018,
    );
    ctx.stroke();
    ctx.globalAlpha = 1;
    const rotation =
      i === 1 && t > 4
        ? Math.PI + Math.sin(t) * 0.16
        : Math.sin(t * (1.7 + i * 0.2) + i) * 0.12;
    saucer(x, y, s * f.z, t + i, rotation, i === 0, f.v);
    ctx.restore();
  }
  const positions = [
    [0.095, 0.34],
    [0.905, 0.35],
    [0.08, 0.49],
    [0.92, 0.49],
    [0.1, 0.62],
    [0.9, 0.6],
    [0.14, 0.18],
    [0.1, 0.28],
    [0.89, 0.7],
    [0.12, 0.71],
    [0.9, 0.28],
    [0.74, 0.14],
  ];
  for (let i = 0; i < positions.length; i++) {
    const start = 1.5 + i * 0.38;
    if (t < start) continue;
    const r = ease((t - start) / 1.8),
      phase = t * (0.8 + (i % 4) * 0.18) + i * 2.3;
    const depth = 0.65 + (i % 3) * 0.19,
      large = i < 2,
      sz = s * (large ? 0.25 : 0.17 + (i % 3) * 0.015);
    const x =
      cx * (1 - r) +
      (W * positions[i][0] +
        Math.sin(phase) * W * 0.025 +
        drift * W * 0.01 * depth) *
        r;
    const y =
      (roof + sz) * (1 - r) +
      (H * positions[i][1] + Math.cos(phase * 1.3) * H * 0.014) * r;
    ctx.save();
    if (r < 1) {
      ctx.beginPath();
      ctx.rect(-W, 0, W * 3, roof + 2);
      ctx.clip();
    }
    ctx.globalAlpha = 0.13 * r;
    ctx.strokeStyle = colors[i % 3];
    ctx.lineWidth = Math.max(1, W * 0.002);
    ctx.beginPath();
    ctx.moveTo(x, y + sz * 0.25);
    ctx.quadraticCurveTo(
      x + Math.sin(phase) * sz * 0.3,
      y + sz * 0.6,
      x + Math.cos(phase) * sz * 0.16,
      y + sz * 0.85,
    );
    ctx.stroke();
    ctx.globalAlpha = 1;
    alien(x, y, sz, t + i, i % 4);
    ctx.restore();
  }
  ctx.restore();
  $("caption").textContent = "";
  status(t < 6 ? "Tilt left or right ↔" : "");
}

let world = "space",
  armedAt = 0,
  viewHeading = null,
  viewPitch = 0,
  sceneHeading = null,
  scenePitch = 0;
let forestPatches = [],
  tapAt = -1e9,
  pointerStart = null,
  lookStep = "waiting",
  lookLeft = false,
  lookRight = false,
  lookBaseHeading = null,
  lookBaseRoll = 0,
  textAnchor = null,
  textAt = 0;
const effectLayer = document.createElement("canvas"),
  effectCtx = effectLayer.getContext("2d");
let effectLast = -Infinity;
const models = {},
  colorCache = {};
function wrapAngle(a) {
  return ((((a + 180) % 360) + 360) % 360) - 180;
}
function cameraDirection(alpha, beta, gamma, isFront = false) {
  const a = (alpha * Math.PI) / 180,
    b = (beta * Math.PI) / 180,
    g = (gamma * Math.PI) / 180,
    k = isFront ? -1 : 1;
  return {
    heading:
      (Math.atan2(
        k *
          (-Math.cos(a) * Math.sin(g) -
            Math.sin(a) * Math.sin(b) * Math.cos(g)),
        k *
          (-Math.sin(a) * Math.sin(g) +
            Math.cos(a) * Math.sin(b) * Math.cos(g)),
      ) *
        180) /
      Math.PI,
    pitch: Math.asin(clamp(k * (-Math.cos(b) * Math.cos(g)), -1, 1)),
  };
}
function updateDirection(event) {
  if (
    !sensorAllowed ||
    ![event.alpha, event.beta, event.gamma].every(Number.isFinite)
  )
    return;
  const d = cameraDirection(event.alpha, event.beta, event.gamma, front),
    now = performance.now(),
    dt =
      directionAt === null
        ? 0.016
        : clamp((now - directionAt) / 1000, 0.008, 0.1),
    blend = 1 - Math.exp(-dt / 0.15);
  directionAt = now;
  if (viewHeading === null) {
    viewHeading = d.heading;
    viewPitch = d.pitch;
  } else {
    const turn = wrapAngle(d.heading - viewHeading);
    if (Math.abs(turn) > 0.3)
      viewHeading = wrapAngle(
        viewHeading + clamp(turn, -180 * dt, 180 * dt) * blend,
      );
    if (Math.abs(d.pitch - viewPitch) > 0.005)
      viewPitch += clamp(d.pitch - viewPitch, -3 * dt, 3 * dt) * blend;
  }
  if (lookStep === "looking" && lookBaseHeading === null)
    lookBaseHeading = viewHeading;
  if (lookStep === "revealed" && textAnchor && textAnchor.heading === null) {
    textAnchor.heading = viewHeading;
    textAnchor.pitch = viewPitch + 0.22;
  }
  if (sceneHeading === null && scene === "launch") {
    sceneHeading = viewHeading;
    scenePitch = viewPitch;
  }
}
function resetLook() {
  lookStep = "waiting";
  lookLeft = false;
  lookRight = false;
  lookBaseHeading = null;
  lookBaseRoll = roll;
  textAnchor = null;
  textAt = 0;
  leftHold = null;
  rightHold = null;
}
function resetExperience() {
  forestPatches = [];
  sceneHeading = null;
  scenePitch = 0;
  viewHeading = null;
  viewPitch = 0;
  motionAt = null;
  directionAt = null;
  resetLook();
  effectLast = -Infinity;
}
function worldInstruction() {
  return world === "forest"
    ? "Tap to grow your world."
    : world === "ocean"
      ? "Hold steady. Catch the current."
      : sensorAllowed && elevation !== null
        ? "Tilt up ↑"
        : "Tap to reveal";
}

const campusWorlds = ["day", "night"],
  allWorlds = ["space", "forest", "ocean", ...campusWorlds];
const isCampus = () => campusWorlds.includes(world);
const campusImages = {};
campusImages.day = new Image();
campusImages.day.src = "./assets/worlds/day.webp";
campusImages.night = new Image();
campusImages.night.src = "./assets/worlds/night.webp";
let segmenter = null,
  segmentLoading = null,
  segmentBusy = false,
  segmentError = false;
let segmentEpoch = 0,
  personAt = 0,
  lastSegment = 0,
  panOffset = 0,
  panOrigin = null,
  panValue = 0.56;
const segmentInput = document.createElement("canvas"),
  personLayer = document.createElement("canvas");
const segmentCtx = segmentInput.getContext("2d"),
  personCtx = personLayer.getContext("2d");
const SEGMENT_CDN =
  "https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1.1675465747/";
function clearPeople() {
  segmentEpoch++;
  personAt = 0;
  personCtx.clearRect(0, 0, personLayer.width, personLayer.height);
}
async function loadSegmenter() {
  if (segmenter) return segmenter;
  if (segmentLoading) return segmentLoading;
  segmentError = false;
  segmentLoading = (async () => {
    if (!window.SelfieSegmentation)
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = SEGMENT_CDN + "selfie_segmentation.js";
        script.crossOrigin = "anonymous";
        const timeout = setTimeout(() => {
          script.remove();
          reject(new Error("Model download timed out"));
        }, 30000);
        script.onload = () => {
          clearTimeout(timeout);
          resolve();
        };
        script.onerror = () => {
          clearTimeout(timeout);
          script.remove();
          reject(new Error("Model download failed"));
        };
        document.head.appendChild(script);
      });
    const model = new SelfieSegmentation({
      locateFile: (file) => SEGMENT_CDN + file,
    });
    model.setOptions({ modelSelection: 1, selfieMode: false });
    model.onResults((results) => {
      if (!active || !isCampus() || submittedEpoch !== segmentEpoch) return;
      personLayer.width = segmentInput.width;
      personLayer.height = segmentInput.height;
      // Copy the mask and its exact source frame together to avoid moving edge ghosts.
      personCtx.drawImage(
        results.segmentationMask,
        0,
        0,
        personLayer.width,
        personLayer.height,
      );
      personCtx.globalCompositeOperation = "source-in";
      personCtx.drawImage(
        segmentInput,
        0,
        0,
        personLayer.width,
        personLayer.height,
      );
      personCtx.globalCompositeOperation = "source-over";
      personAt = performance.now();
    });
    await model.initialize();
    segmenter = model;
    return model;
  })().catch((error) => {
    segmentError = true;
    segmentLoading = null;
    console.error(error);
    tell(
      "Scenery could not load. Check internet, then tap the scenery button to retry.",
    );
    throw error;
  });
  return segmentLoading;
}
let submittedEpoch = 0;
function updatePeople(now) {
  if (
    segmentBusy ||
    segmentError ||
    now - lastSegment < 66 ||
    !video.videoWidth
  )
    return;
  if (!segmenter) {
    loadSegmenter().catch(() => {});
    return;
  }
  segmentBusy = true;
  lastSegment = now;
  submittedEpoch = segmentEpoch;
  segmentInput.width = Math.min(640, video.videoWidth);
  segmentInput.height = Math.round(
    (segmentInput.width * video.videoHeight) / video.videoWidth,
  );
  segmentCtx.drawImage(video, 0, 0, segmentInput.width, segmentInput.height);
  segmenter
    .send({ image: segmentInput })
    .catch((error) => {
      segmentError = true;
      segmenter = null;
      segmentLoading = null;
      clearPeople();
      tell("Scenery paused. Tap the scenery button to retry.");
      console.error(error);
    })
    .finally(() => {
      segmentBusy = false;
    });
}
function campusReady() {
  return (
    personAt > 0 &&
    performance.now() - personAt < 800 &&
    campusImages[world]?.complete &&
    campusImages[world]?.naturalWidth > 0
  );
}
function drawCampus(now) {
  updatePeople(now);
  if (!campusReady()) {
    status(
      segmentError
        ? "Tap this scenery filter to retry."
        : "Loading scenery · keep people in view…",
    );
    $("shutter").disabled = true;
    if (recording && !stopping) {
      stopRecording();
      tell("Recording stopped because the scenery paused. Please retake.");
    }
    return;
  }
  $("shutter").disabled = busy || stopping || (isCampus() && !campusReady());
  const image = campusImages[world],
    W = canvas.width,
    H = canvas.height;
  if (panOrigin === null && viewHeading !== null) panOrigin = viewHeading;
  const target = clamp(
    0.56 +
      panOffset +
      (viewHeading === null || panOrigin === null
        ? 0
        : wrapAngle(viewHeading - panOrigin) / 110),
  );
  panValue += (target - panValue) * 0.12;
  const scale = Math.max(W / image.naturalWidth, H / image.naturalHeight),
    width = image.naturalWidth * scale,
    height = image.naturalHeight * scale;
  ctx.drawImage(
    image,
    -(width - W) * panValue,
    (H - height) / 2,
    width,
    height,
  );
  const pScale = Math.max(W / personLayer.width, H / personLayer.height),
    sw = W / pScale,
    sh = H / pScale;
  ctx.save();
  if (front) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    personLayer,
    (personLayer.width - sw) / 2,
    (personLayer.height - sh) / 2,
    sw,
    sh,
    0,
    0,
    W,
    H,
  );
  ctx.restore();
  status("");
  $("caption").textContent =
    (world === "day" ? "☀️ Day Campus" : "🌙 Night Campus") +
    " · Pan slowly or swipe ↔";
}
let campusPointer = null;
canvas.addEventListener("pointerdown", (event) => {
  if (isCampus()) {
    campusPointer = {
      id: event.pointerId,
      x: event.clientX,
      offset: panOffset,
    };
    canvas.setPointerCapture(event.pointerId);
  }
});
canvas.addEventListener("pointermove", (event) => {
  if (campusPointer && isCampus())
    panOffset = clamp(
      campusPointer.offset - (event.clientX - campusPointer.x) / innerWidth,
      -0.56,
      0.44,
    );
});
for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
  canvas.addEventListener(event, () => (campusPointer = null));

function chooseWorld(next) {
  if (
    recording ||
    stopping ||
    busy ||
    countdownEnd ||
    reviewing ||
    (next === world && !segmentError)
  )
    return;
  clearPeople();
  panOffset = 0;
  panOrigin = viewHeading;
  panValue = 0.56;
  world = next;
  forestPatches = [];
  resetLook();
  effectLast = -Infinity;
  for (const name of allWorlds) {
    const b = $(name + "World");
    b.classList.toggle("selected", name === next);
    b.setAttribute("aria-pressed", String(name === next));
  }
  if (anchor) {
    scene = "armed";
    armedAt = performance.now();
    baseElevation = elevation;
    baseRoll = roll;
    tiltHold = 0;
    status(worldInstruction());
  }
  $("caption").textContent = "";
  if (isCampus()) {
    segmentError = false;
    loadSegmenter().catch(() => {});
  }
  controls();
}
for (const name of allWorlds)
  $(name + "World").onclick = () => chooseWorld(name);
function beginWorld(now) {
  sceneHeading = viewHeading;
  scenePitch = viewPitch;
  forestPatches = [];
  resetLook();
  effectLast = -Infinity;
  if (world === "forest") growForest(0.2, now);
}
function growForest(normalX, now) {
  const side =
    normalX > 0.35 && normalX < 0.65
      ? forestPatches.length % 2
        ? 1
        : -1
      : normalX < 0.5
        ? -1
        : 1;
  if (forestPatches.length >= 8) forestPatches.shift();
  forestPatches.push({
    side,
    born: now,
    id: Math.floor(now) % 10000,
    slot: forestPatches.length,
  });
  effectLast = -Infinity;
}
function interactWorld(event) {
  if (isCampus()) return;
  if (!active || reviewing || recording || stopping || busy || countdownEnd)
    return;
  if (lookStep === "looking" && viewHeading === null && pointerStart && event) {
    const dx = event.clientX - pointerStart.x;
    if (Math.abs(dx) > 35) {
      if (dx < 0) lookLeft = true;
      else lookRight = true;
      completeLook(performance.now());
      return;
    }
  }
  if (scene === "armed") {
    launch();
    return;
  }
  if (scene === "launch" && world === "forest") {
    const rect = canvas.getBoundingClientRect(),
      x = event
        ? clamp((event.clientX - rect.left) / rect.width)
        : forestPatches.length % 2
          ? 0.8
          : 0.2;
    growForest(x, performance.now());
    tapAt = performance.now();
    if (soundOn) boing();
  } else if (scene === "launch" && world === "ocean") {
    tapAt = performance.now();
    if (soundOn) boing();
  }
}
canvas.addEventListener("pointerdown", (event) => {
  pointerStart = { x: event.clientX, y: event.clientY };
});
function sceneDim(t) {
  return 0.15 * ease((t - 8) / 1.5);
}
function face(out, vertices, color, glow = false) {
  out.push({ v: vertices, color, glow });
}
function sphere(out, x, y, z, rx, ry, rz, color, segments = 8, rings = 5) {
  function p(a, b) {
    return [
      x + Math.sin(a) * Math.cos(b) * rx,
      y + Math.cos(a) * ry,
      z + Math.sin(a) * Math.sin(b) * rz,
    ];
  }
  for (let j = 0; j < rings; j++)
    for (let i = 0; i < segments; i++)
      face(
        out,
        [
          p((j / rings) * Math.PI, (i / segments) * Math.PI * 2),
          p(((j + 1) / rings) * Math.PI, (i / segments) * Math.PI * 2),
          p(((j + 1) / rings) * Math.PI, ((i + 1) / segments) * Math.PI * 2),
          p((j / rings) * Math.PI, ((i + 1) / segments) * Math.PI * 2),
        ],
        color,
      );
}
function cone(out, x, y, z, r, h, color, sides = 8, top = 0) {
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2,
      b = ((i + 1) / sides) * Math.PI * 2;
    face(
      out,
      [
        [x + Math.cos(a) * r, y, z + Math.sin(a) * r],
        [x + Math.cos(b) * r, y, z + Math.sin(b) * r],
        [x + Math.cos(b) * top, y + h, z + Math.sin(b) * top],
        [x + Math.cos(a) * top, y + h, z + Math.sin(a) * top],
      ],
      color,
    );
  }
}
function boxMesh(out, x, y, z, s, color = "#17272a") {
  const v = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ].map((p) => [x + (p[0] * s) / 2, y + (p[1] * s) / 2, z + (p[2] * s) / 2]);
  for (const f of [
    [0, 1, 2, 3],
    [4, 7, 6, 5],
    [0, 4, 5, 1],
    [3, 2, 6, 7],
    [1, 5, 6, 2],
    [0, 3, 7, 4],
  ])
    face(
      out,
      f.map((i) => v[i]),
      color,
    );
  const q = s * 0.54;
  for (const dx of [-q, q])
    for (const dz of [-q, q])
      sphere(
        out,
        x + dx,
        y + s * 0.52,
        z + dz,
        0.025,
        0.025,
        0.025,
        "#d5f792",
        4,
        3,
      );
}
function model(kind) {
  if (models[kind]) return models[kind];
  const out = [];
  if (kind === "tree") {
    cone(out, 0, 0, 0, 0.16, 1.8, "#866249", 7, 0.11);
    cone(out, 0, 1.1, 0, 0.85, 1.4, "#367f57", 9);
    cone(out, 0, 1.8, 0, 0.68, 1.3, "#60aa70", 9);
    cone(out, 0, 2.5, 0, 0.45, 1.1, "#9cce8b", 9);
  } else if (kind === "fern") {
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      face(
        out,
        [
          [0, 0, 0],
          [Math.cos(a) * 0.8, 0.2, Math.sin(a) * 0.8],
          [Math.cos(a + 0.28) * 0.55, 0.65, Math.sin(a + 0.28) * 0.55],
        ],
        i % 2 ? "#8bcc77" : "#438a62",
      );
    }
  } else if (kind === "mushroom") {
    cone(out, 0, 0, 0, 0.08, 0.5, "#dbdbb9", 7, 0.06);
    sphere(out, 0, 0.5, 0, 0.42, 0.2, 0.42, "#a59bd8", 9, 4);
    for (let i = 0; i < 5; i++) {
      const a = i * 2.4;
      sphere(
        out,
        Math.cos(a) * 0.25,
        0.62,
        Math.sin(a) * 0.25,
        0.045,
        0.025,
        0.045,
        "#f4ffda",
        4,
        3,
      );
    }
  } else if (kind === "box") {
    boxMesh(out, 0, 0.35, 0, 0.7);
    sphere(out, 0, 0.71, 0, 0.4, 0.045, 0.4, "#70a267", 7, 3);
  } else if (kind === "frog") {
    sphere(out, 0, 0.3, 0, 0.5, 0.3, 0.4, "#78a863");
    for (const x of [-0.22, 0.22]) {
      sphere(out, x, 0.55, 0.2, 0.18, 0.2, 0.17, "#a0c377");
      sphere(out, x, 0.58, 0.34, 0.09, 0.11, 0.05, "#f3ecc6", 6, 4);
      sphere(out, x, 0.58, 0.38, 0.045, 0.065, 0.025, "#25382b", 5, 3);
    }
    sphere(out, 0, 0.27, 0.4, 0.23, 0.025, 0.03, "#49673c", 7, 3);
  } else if (kind === "capy") {
    sphere(out, 0, 0.35, 0, 0.48, 0.35, 0.35, "#ad8661");
    sphere(out, 0.08, 0.7, 0.12, 0.34, 0.32, 0.3, "#ba956b");
    sphere(out, 0.08, 0.6, 0.4, 0.25, 0.12, 0.13, "#957553");
    for (const x of [-0.12, 0.27]) {
      sphere(out, x, 0.77, 0.37, 0.028, 0.035, 0.02, "#261f1b", 5, 3);
      sphere(out, x, 0.94, 0.13, 0.1, 0.12, 0.08, "#9d785a", 5, 3);
    }
    sphere(out, 0.07, 1.04, 0.1, 0.14, 0.13, 0.14, "#f1a34b", 7, 4);
  } else if (kind === "seal") {
    sphere(out, 0, 0.25, 0, 0.55, 0.3, 0.4, "#c7dce4");
    sphere(out, 0.24, 0.58, 0.15, 0.33, 0.32, 0.28, "#e9f4f3");
    for (const x of [-0.42, 0.42])
      sphere(out, x, 0.08, 0.12, 0.27, 0.08, 0.17, "#99b7cb", 7, 3);
    for (const x of [0.1, 0.36]) {
      sphere(out, x, 0.65, 0.38, 0.035, 0.045, 0.025, "#263c4d", 5, 3);
      sphere(out, x + 0.01, 0.665, 0.402, 0.01, 0.012, 0.008, "#fff6dd", 4, 3);
    }
    sphere(out, 0.23, 0.54, 0.43, 0.06, 0.04, 0.035, "#2f4050", 6, 3);
    sphere(out, 0.23, 0.46, 0.44, 0.05, 0.065, 0.02, "#efa6ab", 6, 3);
  } else if (kind === "dolphin") {
    sphere(out, 0, 0.28, 0, 0.68, 0.25, 0.24, "#7eb9cb");
    sphere(out, 0.53, 0.36, 0.02, 0.28, 0.23, 0.23, "#a1d6dd");
    sphere(out, 0.8, 0.27, 0.04, 0.27, 0.085, 0.14, "#a7d9dd");
    face(
      out,
      [
        [-0.57, 0.25, 0],
        [-1, 0.54, 0],
        [-0.92, 0.18, 0],
        [-1, -0.04, 0],
      ],
      "#7ba7c0",
    );
    face(
      out,
      [
        [-0.05, 0.45, 0],
        [0.05, 0.86, 0],
        [0.35, 0.45, 0],
      ],
      "#73a7be",
    );
    face(
      out,
      [
        [0, 0.22, 0.18],
        [0.1, -0.12, 0.33],
        [0.37, 0.2, 0.18],
      ],
      "#8cbfcd",
    );
    sphere(out, 0.57, 0.42, 0.22, 0.034, 0.04, 0.025, "#233b4d", 6, 3);
    sphere(out, 0.58, 0.43, 0.245, 0.01, 0.01, 0.009, "#ffffff", 4, 3);
  } else if (kind === "puffer") {
    sphere(out, 0, 0.45, 0, 0.46, 0.46, 0.4, "#d6c28b", 10, 6);
    for (const x of [-0.17, 0.17]) {
      sphere(out, x, 0.57, 0.35, 0.12, 0.14, 0.06, "#f9f0cd", 7, 4);
      sphere(out, x, 0.57, 0.4, 0.055, 0.07, 0.025, "#24384a", 6, 3);
    }
    sphere(out, 0, 0.32, 0.4, 0.075, 0.09, 0.025, "#785d4f", 7, 4);
    for (const x of [-0.48, 0.48])
      sphere(out, x, 0.35, 0, 0.13, 0.12, 0.045, "#c4b57f", 5, 3);
  }
  return (models[kind] = out);
}
function colorShade(hex, shade) {
  const c =
    colorCache[hex] ||
    (colorCache[hex] = [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ]);
  return `rgb(${c.map((v) => Math.round(v * shade)).join(",")})`;
}
function perspectivePoint(x, y, z, W, H, yaw, pitch, camX) {
  x -= camX;
  y -= 1.7;
  const a = x * Math.cos(yaw) + z * Math.sin(yaw),
    b = -x * Math.sin(yaw) + z * Math.cos(yaw),
    c = y * Math.cos(pitch) - b * Math.sin(pitch),
    d = y * Math.sin(pitch) + b * Math.cos(pitch);
  if (d > -0.25) return null;
  const f = W / (2 * Math.tan((55 * Math.PI) / 360));
  return { x: W * 0.5 + (a / -d) * f, y: H * 0.5 - (c / -d) * f, depth: -d };
}
function addNodeFaces(list, node, W, H, yaw, pitch, camX) {
  const f = W / (2 * Math.tan((55 * Math.PI) / 360)),
    depth = node.depth,
    x = ((node.x - 0.5) * W * depth) / f,
    y = 1.7 + ((0.5 - node.y) * H * depth) / f,
    z = -depth,
    sc = (W * node.size * depth) / f,
    cy = Math.cos(node.rotation || 0),
    sy = Math.sin(node.rotation || 0),
    cz = Math.cos(node.tilt || 0),
    sz = Math.sin(node.tilt || 0);
  for (const poly of model(node.kind)) {
    const points = [],
      worlds = [];
    let skip = false;
    for (const v of poly.v) {
      const vx = v[0] * sc,
        vy = v[1] * sc * (node.growth ?? 1),
        vz = v[2] * sc,
        ax = vx * cy + vz * sy,
        az = -vx * sy + vz * cy;
      const pos = [x + ax * cz - vy * sz, y + ax * sz + vy * cz, z + az];
      worlds.push(pos);
      const p = perspectivePoint(...pos, W, H, yaw, pitch, camX);
      if (!p) {
        skip = true;
        break;
      }
      points.push(p);
    }
    if (
      skip ||
      points.every((p) => p.x < -30) ||
      points.every((p) => p.x > W + 30) ||
      points.every((p) => p.y < -30) ||
      points.every((p) => p.y > H + 30)
    )
      continue;
    const u = worlds[1].map((v, i) => v - worlds[0][i]),
      v = worlds[2].map((q, i) => q - worlds[0][i]),
      n = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ],
      len = Math.hypot(...n) || 1,
      light =
        0.65 + 0.35 * Math.abs((n[0] * -0.3 + n[1] * 0.7 + n[2] * 0.6) / len);
    list.push({
      points,
      depth: points.reduce((a, p) => a + p.depth, 0) / points.length,
      color: colorShade(poly.color, light),
    });
  }
}
function sceneNodes(now) {
  const t = (now - startedAt) / 1000,
    nodes = [];
  if (world === "forest") {
    for (let p = 0; p < forestPatches.length; p++) {
      const patch = forestPatches[p],
        age = (now - patch.born) / 1000,
        growth = ease(age / 0.9),
        slot = p % 4,
        side = patch.side,
        x = side < 0 ? 0.06 : 0.94;
      nodes.push({
        kind: "tree",
        x: x + side * 0.015 * (p % 2),
        y: 0.66 - slot * 0.065,
        depth: 6 + slot * 3,
        size: 0.235 - slot * 0.018,
        growth,
        rotation: Math.sin(t * 0.4 + p) * 0.12,
      });
      nodes.push({
        kind: "fern",
        x: side < 0 ? 0.12 : 0.88,
        y: 0.69 - slot * 0.02,
        depth: 4 + slot * 2,
        size: 0.23,
        growth,
        rotation: t * 0.04 + p,
      });
      nodes.push({
        kind: "mushroom",
        x: side < 0 ? 0.19 : 0.81,
        y: 0.7 - slot * 0.03,
        depth: 4.5 + slot,
        size: 0.15,
        growth,
        rotation: p,
      });
      nodes.push({
        kind: "box",
        x: side < 0 ? 0.2 : 0.8,
        y: 0.57 - slot * 0.08,
        depth: 7 + slot * 2,
        size: 0.14,
        growth,
        rotation: t * 0.22 + p,
      });
      if (p < 4)
        nodes.push({
          kind: p % 2 ? "frog" : "capy",
          x: side < 0 ? 0.17 : 0.83,
          y: 0.55 - slot * 0.08,
          depth: 5 + slot,
          size: 0.22,
          growth,
          rotation: Math.sin(t * 0.8 + p) * 0.22,
        });
    }
  } else {
    for (let i = 0; i < 9; i++) {
      const side = i % 2 ? -1 : 1,
        arrival = ease((t - i * 0.13) / 2.6),
        tx = side < 0 ? 0.1 : 0.9,
        entryX = side < 0 ? 1.35 : -0.35;
      nodes.push({
        kind: ["dolphin", "seal", "puffer"][i % 3],
        x:
          entryX * (1 - arrival) +
          (tx + Math.sin(t * 0.7 + i) * 0.025) * arrival,
        y: 0.27 + Math.floor(i / 2) * 0.095 + Math.sin(t * 1.4 + i) * 0.018,
        depth: 5 + (i % 3) * 3,
        size: i < 3 ? 0.23 : 0.16,
        rotation:
          Math.sin(t * 0.65 + i) * 0.4 +
          (i % 3 === 0 ? (side < 0 ? 0 : Math.PI) : 0),
        tilt: Math.sin(t * 1.5 + i) * 0.12,
      });
    }
  }
  return nodes;
}
function spatialScene(now) {
  const W = canvas.width,
    H = canvas.height,
    t = (now - startedAt) / 1000,
    drift = updateSway();
  const yaw =
      viewHeading !== null && sceneHeading !== null
        ? (wrapAngle(viewHeading - sceneHeading) * Math.PI) / 180
        : drift * 0.16,
    pitch = clamp(viewPitch - scenePitch, -0.35, 0.35);
  if (
    now - effectLast > 42 ||
    effectLayer.width !== W ||
    effectLayer.height !== H
  ) {
    effectLast = now;
    effectLayer.width = W;
    effectLayer.height = H;
    const faces = [];
    for (const node of sceneNodes(now))
      addNodeFaces(faces, node, W, H, yaw, pitch, drift * 0.18);
    faces.sort((a, b) => b.depth - a.depth);
    for (const face of faces) {
      effectCtx.fillStyle = face.color;
      effectCtx.beginPath();
      face.points.forEach((p, i) =>
        i ? effectCtx.lineTo(p.x, p.y) : effectCtx.moveTo(p.x, p.y),
      );
      effectCtx.closePath();
      effectCtx.fill();
    }
  }
  ctx.drawImage(effectLayer, 0, 0);
  ctx.save();
  if (world === "ocean") {
    const wash = ctx.createLinearGradient(0, 0, W, 0);
    wash.addColorStop(0, "rgba(52,173,191,.2)");
    wash.addColorStop(0.3, "rgba(52,173,191,0)");
    wash.addColorStop(0.7, "rgba(52,173,191,0)");
    wash.addColorStop(1, "rgba(52,173,191,.2)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(191,246,255,.32)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 27; i++) {
      const side = i % 2 ? 0.08 : 0.92,
        x = W * (side + Math.sin(t * 0.6 + i) * 0.05),
        y = H * (0.2 + ((i * 0.137 - t * 0.025 + 10) % 0.5));
      oval(
        x,
        y,
        W * (0.005 + (i % 4) * 0.002),
        W * (0.005 + (i % 4) * 0.002),
        null,
        ctx.strokeStyle,
      );
    }
    if (t < 2.8) {
      ctx.globalAlpha = (1 - t / 2.8) * 0.45;
      ctx.strokeStyle = "#c1f7fb";
      ctx.lineWidth = W * 0.035;
      ctx.beginPath();
      for (let y = 0; y <= H; y += 16) {
        const x =
          W * (-0.3 + ease(t / 2.8) * 1.65) +
          Math.sin((y / H) * 10 - t * 2) * W * 0.035;
        if (y) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  } else {
    ctx.shadowColor = "#d9ffb0";
    ctx.shadowBlur = 7;
    for (let i = 0; i < 24; i++) {
      ctx.globalAlpha = 0.25 + 0.3 * Math.abs(Math.sin(t + i));
      const x = W * (i % 2 ? 0.13 : 0.87) + Math.sin(t * 0.5 + i) * W * 0.04,
        y = H * (0.2 + ((i * 0.173 + t * 0.004) % 0.5));
      oval(x, y, W * 0.003, W * 0.003, "#ebffc5");
    }
  }
  ctx.restore();
}
function completeLook(now) {
  if (lookStep !== "looking" || !lookLeft || !lookRight) return;
  lookStep = "revealed";
  textAt = now;
  textAnchor = { heading: viewHeading, pitch: viewPitch + 0.22 };
}
function checkLookMovement() {
  if (lookStep !== "looking") return;
  const now = performance.now(),
    turn =
      viewHeading !== null && lookBaseHeading !== null
        ? wrapAngle(viewHeading - lookBaseHeading)
        : roll - lookBaseRoll;
  if (turn < -18) {
    if (leftHold === null) leftHold = now;
    if (now - leftHold >= 220) lookLeft = true;
  } else leftHold = null;
  if (turn > 18) {
    if (rightHold === null) rightHold = now;
    if (now - rightHold >= 220) lookRight = true;
  } else rightHold = null;
  completeLook(now);
}
function drawWavyLine(text, x, y, size, time) {
  const widths = [...text].map((ch) => {
    ctx.font = `700 ${size}px Arial`;
    return ctx.measureText(ch).width;
  });
  let start = x - widths.reduce((a, b) => a + b, 0) / 2;
  [...text].forEach((ch, i) => {
    ctx.save();
    ctx.translate(
      start + widths[i] / 2,
      y + Math.sin(time * 2.5 + i * 0.48) * size * 0.085,
    );
    ctx.rotate(Math.sin(time * 2 + i * 0.5) * 0.025);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    start += widths[i];
  });
}
function drawLookAround(now) {
  if (scene !== "launch") return;
  const t = (now - startedAt) / 1000;
  const ready =
    world === "forest"
      ? (forestPatches.length >= 3 && t > 6) || t > 13
      : t > 8.5;
  if (lookStep === "waiting" && ready) {
    lookStep = "looking";
    lookBaseHeading = viewHeading;
    lookBaseRoll = roll;
  }
  if (lookStep === "looking") {
    checkLookMovement();
    status(
      viewHeading === null && !sensorAllowed
        ? "Look around · swipe left and right ↔"
        : "Look around ↔",
    );
    return;
  }
  if (lookStep !== "revealed") return;
  const W = canvas.width,
    H = canvas.height,
    f = W / (2 * Math.tan((55 * Math.PI) / 360));
  let x = W * 0.5,
    y = H * 0.33;
  if (viewHeading !== null && textAnchor.heading !== null) {
    const a = (wrapAngle(textAnchor.heading - viewHeading) * Math.PI) / 180;
    if (Math.abs(a) > 1.25) {
      status("Look around ↔");
      return;
    }
    x += Math.tan(a) * f;
    y = H * 0.5 - Math.tan(textAnchor.pitch - viewPitch) * f;
  }
  ctx.save();
  const appear = ease((now - textAt) / 700);
  ctx.globalAlpha = appear;
  ctx.translate(x, y);
  ctx.scale(0.9 + 0.1 * appear, 0.9 + 0.1 * appear);
  ctx.shadowColor = "#18232b";
  ctx.shadowBlur = 12;
  ctx.fillStyle = "#fff9e9";
  drawWavyLine("Choose", 0, -W * 0.045, W * 0.067, now / 1000);
  ctx.fillStyle = "#ffdd88";
  drawWavyLine("What's Next.", 0, W * 0.045, W * 0.067, now / 1000);
  ctx.restore();
  status("");
}
function drawWorld(now) {
  const t = scene === "launch" ? (now - startedAt) / 1000 : 0;
  if (scene === "launch") {
    ctx.save();
    ctx.fillStyle = `rgba(3,8,18,${sceneDim(t)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  if (world === "space") spaceScene(now);
  else if (scene === "launch") spatialScene(now);
  if (lookStep === "waiting" && scene === "launch")
    status(
      world === "forest"
        ? "Tap to grow more."
        : world === "ocean" && t < 4
          ? "Catch the current."
          : "",
    );
  $("caption").textContent = "";
}

function gateMusic(on) {
  if (master && audio)
    master.gain.setTargetAtTime(on ? 0.12 : 0, audio.currentTime, 0.08);
}
function note(midi, start, length, volume) {
  const o = audio.createOscillator(),
    g = audio.createGain();
  o.type = "sine";
  o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
  g.gain.setValueAtTime(0.001, start);
  g.gain.exponentialRampToValueAtTime(volume, start + 0.025);
  g.gain.exponentialRampToValueAtTime(0.001, start + length);
  o.connect(g);
  g.connect(master);
  o.start(start);
  o.stop(start + length + 0.03);
  o.onended = () => {
    o.disconnect();
    g.disconnect();
  };
}
function boing() {
  if (!audio || audio.state !== "running") return;
  const t = audio.currentTime,
    o = audio.createOscillator(),
    g = audio.createGain();
  o.frequency.setValueAtTime(520, t);
  o.frequency.exponentialRampToValueAtTime(160, t + 0.16);
  o.frequency.exponentialRampToValueAtTime(680, t + 0.45);
  g.gain.setValueAtTime(0.001, t);
  g.gain.exponentialRampToValueAtTime(0.3, t + 0.03);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
  o.connect(g);
  g.connect(master);
  o.start(t);
  o.stop(t + 0.6);
  o.onended = () => {
    o.disconnect();
    g.disconnect();
  };
}
function initAudio() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!audio) {
      audio = new Audio();
      master = audio.createGain();
      master.gain.value = 0;
      audioOutput = audio.createMediaStreamDestination();
      master.connect(audio.destination);
      master.connect(audioOutput);
    }
    audio.resume().catch(() => {});
    if (!musicTimer) {
      nextNote = audio.currentTime + 0.1;
      noteIndex = 0;
      musicTimer = setInterval(() => {
        if (audio.state !== "running") return;
        if (nextNote < audio.currentTime) nextNote = audio.currentTime + 0.05;
        while (nextNote < audio.currentTime + 0.2) {
          const melody =
            world === "forest"
              ? [72, 76, 79, 83, 79, 76, 74, 79]
              : world === "ocean"
                ? [67, 74, 79, 81, 79, 74, 71, 74]
                : [72, 79, 76, 67, 74, 81, 69, 76];
          note(melody[noteIndex % 8], nextNote, 0.28, 0.32);
          if (noteIndex % 4 === 0)
            note(48 + (noteIndex % 8 === 0 ? 0 : 7), nextNote, 0.7, 0.3);
          nextNote += 0.44;
          noteIndex++;
        }
      }, 100);
    }
  } catch {}
}
function canRecord() {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof canvas.captureStream === "function"
  );
}
function mime() {
  return typeof MediaRecorder.isTypeSupported === "function"
    ? [
        "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ].find((t) => MediaRecorder.isTypeSupported(t)) || ""
    : "";
}
function controls() {
  const locked = recording || stopping || busy || countdownEnd > 0;
  for (const id of [
    "photoMode",
    "switchCamera",
    "close",
    "delay",
    "gallery",
    "spaceWorld",
    "forestWorld",
    "oceanWorld",
    "dayWorld",
    "nightWorld",
  ])
    $(id).disabled = locked;
  $("gallery").disabled = locked || !lastBlob;
  $("videoMode").disabled = locked || !canRecord();
  $("shutter").disabled = busy || stopping || (isCampus() && !campusReady());
  $("shutter").classList.toggle("video", mode === "video");
  $("shutter").classList.toggle("recording", recording);
  $("shutter").setAttribute(
    "aria-label",
    recording
      ? "Stop recording"
      : countdownEnd
        ? "Cancel countdown"
        : mode === "video"
          ? "Record video"
          : "Take photo",
  );
}
function setMode(next) {
  if (recording || stopping || busy || countdownEnd) return;
  mode = next;
  $("photoMode").classList.toggle("selected", mode === "photo");
  $("videoMode").classList.toggle("selected", mode === "video");
  controls();
}
$("photoMode").onclick = () => setMode("photo");
$("videoMode").onclick = () => setMode("video");
$("delay").onclick = () => {
  countdown = { 0: 3, 3: 5, 5: 0 }[countdown];
  $("delay").textContent = countdown + "s";
  $("delay").setAttribute(
    "aria-label",
    countdown ? "Countdown " + countdown + " seconds" : "Countdown off",
  );
};
function cancelCountdown() {
  countdownEnd = 0;
  $("count").hidden = true;
  controls();
}
function showPreview() {
  if (!lastBlob) return;
  reviewing = true;
  gateMusic(false);
  $("review").hidden = false;
  $("hud").hidden = true;
  const isVideo = lastBlob.type.startsWith("video/");
  $("photoPreview").hidden = isVideo;
  $("videoPreview").hidden = !isVideo;
  if (isVideo) {
    $("videoPreview").src = lastURL;
    $("videoPreview")
      .play()
      .catch(() => {});
  } else $("photoPreview").src = lastURL;
}
function remember(blob) {
  if (lastURL) URL.revokeObjectURL(lastURL);
  lastBlob = blob;
  lastURL = URL.createObjectURL(blob);
  const ext = blob.type.startsWith("image/")
    ? "jpg"
    : blob.type.includes("mp4")
      ? "mp4"
      : "webm";
  lastFile = new File([blob], `TIP-BlackBox-${Date.now()}.${ext}`, {
    type: blob.type,
  });
  controls();
  if (active) showPreview();
}
function retake() {
  reviewing = false;
  $("videoPreview").pause();
  $("review").hidden = true;
  $("hud").hidden = false;
  resize();
  video.play().catch(() => tell("Close and reopen the camera to continue."));
}
function cleanupRecording() {
  recordStream?.getVideoTracks().forEach((t) => t.stop());
  recordStream = null;
  clearTimeout(limitTimer);
}
function stopRecording() {
  if (!recorder || recorder.state === "inactive" || stopping) return;
  stopping = true;
  controls();
  clearTimeout(limitTimer);
  recorder.stop();
}
function startRecording() {
  if (!canRecord()) {
    tell("Video recording is unavailable in this browser.");
    return;
  }
  try {
    chunks = [];
    const type = mime(),
      cs = canvas.captureStream(30);
    recordStream = new MediaStream([
      ...cs.getVideoTracks(),
      ...(audioOutput?.stream.getAudioTracks() || []),
    ]);
    recorder = new MediaRecorder(recordStream, {
      ...(type ? { mimeType: type } : {}),
      videoBitsPerSecond: 5000000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onerror = () => {
      tell("Recording failed. Please try again.");
      if (recorder.state !== "inactive") stopRecording();
      else {
        recording = false;
        stopping = false;
        cleanupRecording();
        controls();
      }
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks, {
        type: recorder.mimeType || chunks[0]?.type || "video/webm",
      });
      recording = false;
      stopping = false;
      cleanupRecording();
      $("timer").textContent = "";
      controls();
      if (blob.size) remember(blob);
      else tell("No video was captured. Please try again.");
    };
    recorder.start(250);
    recording = true;
    recordStarted = performance.now();
    limitTimer = setTimeout(stopRecording, 15000);
    controls();
  } catch (error) {
    recording = false;
    stopping = false;
    cleanupRecording();
    controls();
    tell("Could not record video. Photo capture is still available.");
    console.error(error);
  }
}
async function performCapture() {
  if (isCampus() && !campusReady()) {
    tell("Wait for the scenery to finish loading.");
    return;
  }
  if (!active || reviewing || busy || recording || stopping) return;
  busy = true;
  controls();
  try {
    if (mode === "video") startRecording();
    else {
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.95),
      );
      if (!blob) throw new Error("Empty image");
      remember(blob);
    }
  } catch (error) {
    tell("Capture failed. Please try again.");
    console.error(error);
  }
  busy = false;
  controls();
}
$("shutter").onclick = () => {
  if (!active || reviewing || busy || stopping) return;
  initAudio();
  if (recording) {
    stopRecording();
    return;
  }
  if (countdownEnd) {
    cancelCountdown();
    return;
  }
  if (countdown) {
    countdownEnd = performance.now() + countdown * 1000;
    $("count").firstElementChild.textContent = countdown;
    $("count").hidden = false;
    controls();
  } else performCapture();
};
function download() {
  const a = document.createElement("a");
  a.href = lastURL;
  a.download = lastFile.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  tell(
    "Check Files or Downloads. Use your phone’s save option to add it to Photos.",
  );
}
async function saveOrShare() {
  if (!lastFile) return;
  try {
    if (navigator.share && navigator.canShare?.({ files: [lastFile] })) {
      await navigator.share({
        files: [lastFile],
        title: "My Choose What’s Next moment",
      });
      return;
    }
  } catch (error) {
    if (error.name === "AbortError") return;
  }
  download();
}
$("save").onclick = saveOrShare;
$("share").onclick = saveOrShare;
$("back").onclick = retake;
$("retake").onclick = retake;
$("gallery").onclick = showPreview;
$("sound").onclick = () => {
  soundOn = !soundOn;
  initAudio();
  $("sound").setAttribute("aria-pressed", String(soundOn));
  $("sound").setAttribute(
    "aria-label",
    soundOn ? "Mute sounds" : "Enable sounds",
  );
  $("sound").textContent = soundOn ? "♫" : "♪";
  if (!soundOn) gateMusic(false);
};
function resetScene() {
  clearPeople();
  panOrigin = null;
  resetExperience();
  target = null;
  resetDetection();
  anchor = null;
  lastSeen = 0;
  lastCandidate = 0;
  lastScan = 0;
  failed = false;
  scene = "scan";
  baseElevation = null;
  elevation = null;
  tiltHold = 0;
  baseRoll = null;
  roll = 0;
  sway = 0;
  lastMotionAngle = null;
  $("caption").textContent = "";
}
async function openCamera(preserve = false) {
  const kept =
    preserve && scene === "launch"
      ? { anchor: { ...anchor }, startedAt }
      : null;
  clearPeople();
  gateMusic(false);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  active = false;
  viewHeading = null;
  viewPitch = 0;
  motionAt = null;
  directionAt = null;
  if (!kept) resetScene();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: front ? "user" : "environment" },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });
  video.srcObject = stream;
  video.muted = true;
  await video.play();
  resize();
  if (kept) {
    anchor = kept.anchor;
    startedAt = kept.startedAt;
    scene = "launch";
    baseElevation = null;
    elevation = null;
    baseRoll = null;
    sceneHeading = null;
    scenePitch = 0;
    if (lookStep === "looking") {
      lookBaseHeading = null;
      lookBaseRoll = roll;
    }
    if (lookStep === "revealed") textAnchor.heading = null;
  }
  active = true;
  $("welcome").hidden = true;
  $("hud").hidden = false;
  controls();
}
$("start").onclick = async () => {
  $("start").disabled = true;
  $("error").textContent = "";
  const motion = requestTilt();
  initAudio();
  try {
    if (!isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw new Error("HTTPS_REQUIRED");
    await assetsReady;
    await openCamera();
    sensorAllowed = await motion;
  } catch (error) {
    gateMusic(false);
    $("error").textContent =
      error.message === "HTTPS_REQUIRED"
        ? "Open your HTTPS GitHub Pages link."
        : error.name === "NotAllowedError"
          ? "Allow camera access, then try again."
          : "Could not start. Reopen in Safari or Chrome and retry.";
    console.error(error);
  }
  $("start").disabled = false;
};
$("switchCamera").onclick = async () => {
  if (recording || stopping || busy || countdownEnd) return;
  $("switchCamera").disabled = true;
  front = !front;
  try {
    await openCamera(true);
  } catch (error) {
    $("welcome").hidden = false;
    $("hud").hidden = true;
    $("error").textContent =
      "Could not switch cameras. Tap Start camera to retry.";
    console.error(error);
  }
  $("switchCamera").disabled = false;
};
function closeCamera() {
  if (recording || stopping || busy) return;
  cancelCountdown();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  active = false;
  reviewing = false;
  gateMusic(false);
  clearInterval(musicTimer);
  musicTimer = null;
  $("videoPreview").pause();
  $("review").hidden = true;
  $("welcome").hidden = false;
  $("hud").hidden = true;
  resetScene();
}
$("close").onclick = closeCamera;
function render(now) {
  requestAnimationFrame(render);
  if (
    !active ||
    reviewing ||
    document.hidden ||
    video.paused ||
    video.readyState < 2 ||
    !video.videoWidth
  )
    return;
  const W = canvas.width,
    H = canvas.height,
    s = Math.max(W / video.videoWidth, H / video.videoHeight),
    sw = W / s,
    sh = H / s;
  ctx.save();
  if (front) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    video,
    (video.videoWidth - sw) / 2,
    (video.videoHeight - sh) / 2,
    sw,
    sh,
    0,
    0,
    W,
    H,
  );
  ctx.restore();
  if (isCampus()) {
    drawCampus(now);
  } else {
    if (scene === "scan" && !failed && now - lastScan >= 220) {
      lastScan = now;
      try {
        inspect(now);
      } catch (error) {
        failed = true;
        console.error(error);
        tell("Detection stopped. Close and reopen the camera.");
      }
    }
    if (scene === "armed" && world === "ocean" && now - armedAt > 1200)
      launch();
    if (scene === "armed") {
      drawWorld(now);
      status(worldInstruction());
    } else if (scene === "launch") drawWorld(now);
    else
      status(
        failed
          ? "Box detection unavailable."
          : hits > 1
            ? "Hold steady on the box."
            : "Scan the box.",
      );
    drawLookAround(now);
  }
  gateMusic(soundOn && !isCampus() && scene === "launch");
  if (recording)
    $("timer").textContent =
      `● 00:${String(Math.floor((now - recordStarted) / 1000)).padStart(2, "0")} / 00:15`;
  if (countdownEnd) {
    const left = Math.ceil((countdownEnd - now) / 1000);
    if (left > 0) $("count").firstElementChild.textContent = left;
    else {
      countdownEnd = 0;
      $("count").hidden = true;
      performCapture();
    }
  }
}
addEventListener("resize", resize);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    gateMusic(false);
    cancelCountdown();
    if (recording) stopRecording();
  } else if (active && !reviewing) video.play().catch(() => {});
});
addEventListener("pagehide", () => {
  cancelCountdown();
  if (recording) stopRecording();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  active = false;
  reviewing = false;
  gateMusic(false);
  clearInterval(musicTimer);
  musicTimer = null;
  $("videoPreview").pause();
  $("review").hidden = true;
  $("hud").hidden = true;
  $("welcome").hidden = false;
  resetScene();
});
resize();
requestAnimationFrame(render);
