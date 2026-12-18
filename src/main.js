'use strict';
const $ = (id) => document.getElementById(id),
  video = $('camera'),
  canvas = $('view'),
  ctx = canvas.getContext('2d', { alpha: false });
const scan = document.createElement('canvas'),
  scanCtx = scan.getContext('2d', { willReadFrequently: true });
let stream = null,
  active = false,
  reviewing = false,
  front = false,
  mode = 'photo',
  busy = false;
let renderFrame = 0;
let target = null,
  candidate = null,
  hits = 0,
  lastSeen = 0,
  lastCandidate = 0,
  lastScan = 0,
  failed = false;
let scene = 'scan',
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
  soundOn = true,
  musicEnabled = false;
const alienImages = [
  './assets/aliens/alien-visitor.png',
  './assets/aliens/alien-companion.png',
  './assets/aliens/alien-pair.png',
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
let detectionGray = new Uint8Array(0),
  detectionQueue = new Int32Array(0),
  detectionSeen = new Uint8Array(0);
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
  $('toast').firstElementChild.textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3500);
}
function status(text) {
  if ($('status').textContent !== text) $('status').textContent = text;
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
    N = w * h;
  if (detectionGray.length !== N) {
    detectionGray = new Uint8Array(N);
    detectionQueue = new Int32Array(N);
    detectionSeen = new Uint8Array(N);
  }
  const gray = detectionGray,
    queue = detectionQueue,
    seen = detectionSeen;
  let best = null,
    scoreBest = 0;
  for (let i = 0; i < N; i++)
    gray[i] = Math.round(
      0.2126 * data[i * 4] +
        0.7152 * data[i * 4 + 1] +
        0.0722 * data[i * 4 + 2],
    );
  for (const threshold of [45, 75, 105]) {
    seen.fill(0);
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
        if (x > 0 && !seen[p - 1] && gray[p - 1] <= threshold) {
          seen[p - 1] = 1;
          queue[tail++] = p - 1;
        }
        if (x < w - 1 && !seen[p + 1] && gray[p + 1] <= threshold) {
          seen[p + 1] = 1;
          queue[tail++] = p + 1;
        }
        if (y > 0 && !seen[p - w] && gray[p - w] <= threshold) {
          seen[p - w] = 1;
          queue[tail++] = p - w;
        }
        if (y < h - 1 && !seen[p + w] && gray[p + w] <= threshold) {
          seen[p + w] = 1;
          queue[tail++] = p + w;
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
  if (scene !== 'scan') return;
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
    for (const key of ['x', 'y', 'w', 'h'])
      candidate[key] += (found[key] - candidate[key]) * 0.25;
  }
  lastCandidate = now;
  if (hits >= 6 && stableSince !== null && now - stableSince >= 1150) {
    target = { ...candidate };
    anchor = { ...candidate };
    lastSeen = now;
    scene = 'armed';
    armedAt = now;
    baseElevation = elevation;
    status(worldInstruction());
  }
}
async function requestTilt() {
  try {
    if (!window.DeviceOrientationEvent) return false;
    if (typeof DeviceOrientationEvent.requestPermission === 'function')
      return (await DeviceOrientationEvent.requestPermission()) === 'granted';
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
    if (scene === 'armed') baseElevation = null;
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
  if (scene === 'armed' && world === 'space') {
    if (baseElevation === null) baseElevation = elevation;
    if (elevation - baseElevation > 0.26) {
      if (!tiltHold) tiltHold = now;
      if (now - tiltHold >= 350) launch();
    } else tiltHold = 0;
  }
  checkLookMovement();
}
addEventListener('deviceorientation', onTilt);
function launch() {
  if (!active || reviewing || !anchor || scene === 'launch') return;
  scene = 'launch';
  baseRoll = roll;
  sway = 0;
  startedAt = performance.now();
  beginWorld(startedAt);
  initAudio();
  if (soundOn) boing();
}

canvas.addEventListener('pointerup', interactWorld);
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
  oval(0, s * 0.12, s * 0.48, s * 0.11, 'rgba(0,0,0,.2)');
  const dome = ctx.createLinearGradient(0, -s * 0.37, 0, 0);
  dome.addColorStop(0, 'rgba(194,248,231,.85)');
  dome.addColorStop(1, 'rgba(49,120,126,.75)');
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, -s * 0.06, s * 0.25, s * 0.28, 0, Math.PI, Math.PI * 2);
  ctx.lineTo(s * 0.25, -s * 0.06);
  ctx.closePath();
  ctx.fillStyle = dome;
  ctx.fill();
  ctx.strokeStyle = '#b2e8d5';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
  alien(0, -s * 0.08, s * 0.27, t, variant);
  const metal = ctx.createLinearGradient(0, -s * 0.05, 0, s * 0.16);
  metal.addColorStop(0, '#e8e9df');
  metal.addColorStop(0.4, '#707f88');
  metal.addColorStop(1, '#263540');
  oval(0, s * 0.025, s * 0.5, s * 0.14, metal, '#c1cec9');
  ctx.shadowColor = '#ffcf67';
  ctx.shadowBlur = s * 0.06;
  for (let i = 0; i < 7; i++)
    oval(
      (-3 + i) * s * 0.115,
      s * 0.075 + Math.abs(i - 3) * -0.006 * s,
      s * 0.025,
      s * 0.014,
      Math.sin(t * 4 + i) > 0.1 ? '#ffcf67' : '#6d754a',
    );
  ctx.shadowBlur = 0;
  if (learner) {
    ctx.fillStyle = '#c94840';
    rounded(-s * 0.065, s * 0.015, s * 0.13, s * 0.13, s * 0.01);
    ctx.fill();
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${s * 0.095}px Arial`;
    ctx.fillText('L', 0, s * 0.08);
  }
  ctx.restore();
}
function spaceScene(now) {
  const drift = updateSway(),
    W = canvas.width,
    H = canvas.height,
    t = scene === 'launch' ? (now - startedAt) / 1000 : 0;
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
  const colors = ['#a9ff8c', '#94f5ff', '#d3adff'];
  ctx.save();
  ctx.translate(drift * W * 0.025, 0);
  const portalAlpha = scene === 'armed' ? 1 : 1 - clamp((t - 7.7) / 0.8);
  if (portalAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = portalAlpha;
    ctx.lineWidth = Math.max(1, W * 0.003);
    ctx.shadowColor = '#ffcf67';
    ctx.shadowBlur = 14;
    oval(cx, roof, s * 0.42, s * 0.065, 'rgba(255,207,103,.07)', '#ffcf67');
    oval(cx, roof, s * 0.33, s * 0.04, null, 'rgba(255,235,170,.7)');
    ctx.restore();
  }
  if (scene === 'armed') {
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
  $('caption').textContent = '';
  status(t < 6 ? 'Tilt left or right ↔' : '');
}

let world = 'space',
  armedAt = 0,
  viewHeading = null,
  viewPitch = 0,
  sceneHeading = null,
  scenePitch = 0;
let pointerStart = null,
  lookStep = 'waiting',
  lookLeft = false,
  lookRight = false,
  lookBaseHeading = null,
  lookBaseRoll = 0,
  textAnchor = null,
  textAt = 0;
let effectLast = -Infinity;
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
  if (lookStep === 'looking' && lookBaseHeading === null)
    lookBaseHeading = viewHeading;
  if (lookStep === 'revealed' && textAnchor && textAnchor.heading === null) {
    textAnchor.heading = viewHeading;
    textAnchor.pitch = viewPitch + 0.22;
  }
  if (sceneHeading === null && scene === 'launch') {
    sceneHeading = viewHeading;
    scenePitch = viewPitch;
  }
}
function resetLook() {
  lookStep = 'waiting';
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
  return sensorAllowed && elevation !== null ? 'Tilt up ↑' : 'Tap to reveal';
}

const photoWorlds = ['day', 'winter', 'magical', 'photoForest'],
  allWorlds = ['space', ...photoWorlds];
const worldLabels = {
  space: 'Space',
  day: 'Celestial & Paskong Pinoy – Daylight',
  winter: 'Winter Wonderland',
  magical: 'Magical',
  photoForest: 'Forest',
};
const isPhotoGreenScreen = () => photoWorlds.includes(world);
const photoBackgrounds = {
  day: new Image(),
  winter: new Image(),
  magical: new Image(),
  photoForest: new Image(),
};
function loadPhotoBackground(name) {
  const image = photoBackgrounds[name];
  if (!image.src)
    image.src = `./assets/worlds/${name === 'photoForest' ? 'forest' : name}.webp`;
  return image;
}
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
const segmentInput = document.createElement('canvas'),
  personLayer = document.createElement('canvas');
const segmentCtx = segmentInput.getContext('2d'),
  personCtx = personLayer.getContext('2d');
const SEGMENT_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1.1675465747/';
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
        const script = document.createElement('script');
        script.src = SEGMENT_CDN + 'selfie_segmentation.js';
        script.crossOrigin = 'anonymous';
        const timeout = setTimeout(() => {
          script.remove();
          reject(new Error('Model download timed out'));
        }, 30000);
        script.onload = () => {
          clearTimeout(timeout);
          resolve();
        };
        script.onerror = () => {
          clearTimeout(timeout);
          script.remove();
          reject(new Error('Model download failed'));
        };
        document.head.appendChild(script);
      });
    const model = new SelfieSegmentation({
      locateFile: (file) => SEGMENT_CDN + file,
    });
    model.setOptions({ modelSelection: 1, selfieMode: false });
    model.onResults((results) => {
      if (!active || !isPhotoGreenScreen() || submittedEpoch !== segmentEpoch)
        return;
      personLayer.width = segmentInput.width;
      personLayer.height = segmentInput.height;

      personCtx.drawImage(
        results.segmentationMask,
        0,
        0,
        personLayer.width,
        personLayer.height,
      );
      personCtx.globalCompositeOperation = 'source-in';
      personCtx.drawImage(
        segmentInput,
        0,
        0,
        personLayer.width,
        personLayer.height,
      );
      personCtx.globalCompositeOperation = 'source-over';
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
      'Scenery could not load. Check internet, then tap the scenery button to retry.',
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
      tell('Scenery paused. Tap the scenery button to retry.');
      console.error(error);
    })
    .finally(() => {
      segmentBusy = false;
    });
}
function photoGreenScreenReady() {
  return (
    personAt > 0 &&
    performance.now() - personAt < 800 &&
    photoBackgrounds[world]?.complete &&
    photoBackgrounds[world]?.naturalWidth > 0
  );
}
function drawPhotoGreenScreen(now) {
  updatePeople(now);
  if (!photoGreenScreenReady()) {
    status(
      segmentError
        ? 'Tap this scenery filter to retry.'
        : 'Loading scenery · keep people in view…',
    );
    $('shutter').disabled = true;
    if (recording && !stopping) {
      stopRecording();
      tell('Recording stopped because the scenery paused. Please retake.');
    }
    return;
  }
  $('shutter').disabled =
    busy || stopping || (isPhotoGreenScreen() && !photoGreenScreenReady());
  const image = photoBackgrounds[world],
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
  status('Pan slowly or swipe');
  $('caption').textContent = '';
}
let photoPanPointer = null;
canvas.addEventListener('pointerdown', (event) => {
  if (isPhotoGreenScreen()) {
    photoPanPointer = {
      id: event.pointerId,
      x: event.clientX,
      offset: panOffset,
    };
    canvas.setPointerCapture(event.pointerId);
  }
});
canvas.addEventListener('pointermove', (event) => {
  if (photoPanPointer && isPhotoGreenScreen())
    panOffset = clamp(
      photoPanPointer.offset - (event.clientX - photoPanPointer.x) / innerWidth,
      -0.56,
      0.44,
    );
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
  canvas.addEventListener(event, () => (photoPanPointer = null));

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
  resetLook();
  effectLast = -Infinity;
  for (const name of allWorlds) {
    const b = $(name + 'World');
    b.classList.toggle('selected', name === next);
    b.setAttribute('aria-pressed', String(name === next));
  }
  if (anchor) {
    scene = 'armed';
    armedAt = performance.now();
    baseElevation = elevation;
    baseRoll = roll;
    tiltHold = 0;
    status(worldInstruction());
  }
  $('caption').textContent = '';
  if (isPhotoGreenScreen()) {
    loadPhotoBackground(world);
    segmentError = false;
    loadSegmenter().catch(() => {});
  }
  controls();
}
for (const name of allWorlds)
  $(name + 'World').onclick = () => chooseWorld(name);
function beginWorld(now) {
  sceneHeading = viewHeading;
  scenePitch = viewPitch;
  resetLook();
  effectLast = -Infinity;
}
function interactWorld(event) {
  if (isPhotoGreenScreen()) return;
  if (!active || reviewing || recording || stopping || busy || countdownEnd)
    return;
  if (lookStep === 'looking' && viewHeading === null && pointerStart && event) {
    const dx = event.clientX - pointerStart.x;
    if (Math.abs(dx) > 35) {
      if (dx < 0) lookLeft = true;
      else lookRight = true;
      completeLook(performance.now());
      return;
    }
  }
  if (scene === 'armed') {
    launch();
    return;
  }
}
canvas.addEventListener('pointerdown', (event) => {
  pointerStart = { x: event.clientX, y: event.clientY };
});
function sceneDim(t) {
  return 0.15 * ease((t - 8) / 1.5);
}
function completeLook(now) {
  if (lookStep !== 'looking' || !lookLeft || !lookRight) return;
  lookStep = 'revealed';
  textAt = now;
  textAnchor = { heading: viewHeading, pitch: viewPitch + 0.22 };
}
function checkLookMovement() {
  if (lookStep !== 'looking') return;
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
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    start += widths[i];
  });
}
function drawLookAround(now) {
  if (scene !== 'launch') return;
  const t = (now - startedAt) / 1000;
  const ready = t > 8.5;
  if (lookStep === 'waiting' && ready) {
    lookStep = 'looking';
    lookBaseHeading = viewHeading;
    lookBaseRoll = roll;
  }
  if (lookStep === 'looking') {
    checkLookMovement();
    status(
      viewHeading === null && !sensorAllowed
        ? 'Look around · swipe left and right ↔'
        : 'Look around ↔',
    );
    return;
  }
  if (lookStep !== 'revealed') return;
  const W = canvas.width,
    H = canvas.height,
    f = W / (2 * Math.tan((55 * Math.PI) / 360));
  let x = W * 0.5,
    y = H * 0.33;
  if (viewHeading !== null && textAnchor.heading !== null) {
    const a = (wrapAngle(textAnchor.heading - viewHeading) * Math.PI) / 180;
    if (Math.abs(a) > 1.25) {
      status('Look around ↔');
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
  ctx.shadowColor = '#18232b';
  ctx.shadowBlur = 12;
  ctx.fillStyle = '#fff9e9';
  drawWavyLine('Choose', 0, -W * 0.045, W * 0.067, now / 1000);
  ctx.fillStyle = '#ffdd88';
  drawWavyLine("What's Next.", 0, W * 0.045, W * 0.067, now / 1000);
  ctx.restore();
  status('');
}
function drawWorld(now) {
  const t = scene === 'launch' ? (now - startedAt) / 1000 : 0;
  if (scene === 'launch') {
    ctx.save();
    ctx.fillStyle = `rgba(3,8,18,${sceneDim(t)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  spaceScene(now);
  if (lookStep === 'waiting' && scene === 'launch') status('');
  $('caption').textContent = '';
}

function gateMusic(on) {
  if (!master || !audio || musicEnabled === on) return;
  musicEnabled = on;
  master.gain.setTargetAtTime(on ? 0.12 : 0, audio.currentTime, 0.08);
}
function note(midi, start, length, volume) {
  const o = audio.createOscillator(),
    g = audio.createGain();
  o.type = 'sine';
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
  if (!audio || audio.state !== 'running') return;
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
        if (audio.state !== 'running') return;
        if (nextNote < audio.currentTime) nextNote = audio.currentTime + 0.05;
        while (nextNote < audio.currentTime + 0.2) {
          const melody = [72, 79, 76, 67, 74, 81, 69, 76];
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
    typeof MediaRecorder !== 'undefined' &&
    typeof canvas.captureStream === 'function'
  );
}
function mime() {
  return typeof MediaRecorder.isTypeSupported === 'function'
    ? [
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ].find((t) => MediaRecorder.isTypeSupported(t)) || ''
    : '';
}
function controls() {
  const locked = recording || stopping || busy || countdownEnd > 0;
  for (const id of [
    'photoMode',
    'switchCamera',
    'close',
    'delay',
    'gallery',
    'spaceWorld',
    'dayWorld',
    'winterWorld',
    'magicalWorld',
    'photoForestWorld',
  ])
    $(id).disabled = locked;
  $('gallery').disabled = locked || !lastBlob;
  $('videoMode').disabled = locked || !canRecord();
  $('shutter').disabled =
    busy || stopping || (isPhotoGreenScreen() && !photoGreenScreenReady());
  $('shutter').classList.toggle('video', mode === 'video');
  $('shutter').classList.toggle('recording', recording);
  $('shutter').setAttribute(
    'aria-label',
    recording
      ? 'Stop recording'
      : countdownEnd
        ? 'Cancel countdown'
        : mode === 'video'
          ? 'Record video'
          : 'Take photo',
  );
}
function setMode(next) {
  if (recording || stopping || busy || countdownEnd) return;
  mode = next;
  $('photoMode').classList.toggle('selected', mode === 'photo');
  $('videoMode').classList.toggle('selected', mode === 'video');
  controls();
}
$('photoMode').onclick = () => setMode('photo');
$('videoMode').onclick = () => setMode('video');
$('delay').onclick = () => {
  countdown = { 0: 3, 3: 5, 5: 0 }[countdown];
  $('delay').textContent = countdown + 's';
  $('delay').setAttribute(
    'aria-label',
    countdown ? 'Countdown ' + countdown + ' seconds' : 'Countdown off',
  );
};
function cancelCountdown() {
  countdownEnd = 0;
  $('count').hidden = true;
  controls();
}
function showPreview() {
  if (!lastBlob) return;
  reviewing = true;
  stopRender();
  gateMusic(false);
  $('review').hidden = false;
  $('hud').hidden = true;
  const isVideo = lastBlob.type.startsWith('video/');
  $('photoPreview').hidden = isVideo;
  $('videoPreview').hidden = !isVideo;
  if (isVideo) {
    $('videoPreview').src = lastURL;
    $('videoPreview')
      .play()
      .catch(() => {});
  } else $('photoPreview').src = lastURL;
}
function remember(blob) {
  if (lastURL) URL.revokeObjectURL(lastURL);
  lastBlob = blob;
  lastURL = URL.createObjectURL(blob);
  const ext = blob.type.startsWith('image/')
    ? 'jpg'
    : blob.type.includes('mp4')
      ? 'mp4'
      : 'webm';
  lastFile = new File([blob], `TIP-BlackBox-${Date.now()}.${ext}`, {
    type: blob.type,
  });
  controls();
  if (active) showPreview();
}
function retake() {
  reviewing = false;
  $('videoPreview').pause();
  $('review').hidden = true;
  $('hud').hidden = false;
  resize();
  video
    .play()
    .then(scheduleRender)
    .catch(() => tell('Close and reopen the camera to continue.'));
}
function cleanupRecording() {
  recordStream?.getVideoTracks().forEach((t) => t.stop());
  recordStream = null;
  clearTimeout(limitTimer);
}
function stopRecording() {
  if (!recorder || recorder.state === 'inactive' || stopping) return;
  stopping = true;
  controls();
  clearTimeout(limitTimer);
  recorder.stop();
}
function startRecording() {
  if (!canRecord()) {
    tell('Video recording is unavailable in this browser.');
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
      tell('Recording failed. Please try again.');
      if (recorder.state !== 'inactive') stopRecording();
      else {
        recording = false;
        stopping = false;
        cleanupRecording();
        controls();
      }
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks, {
        type: recorder.mimeType || chunks[0]?.type || 'video/webm',
      });
      recording = false;
      stopping = false;
      cleanupRecording();
      $('timer').textContent = '';
      controls();
      if (blob.size) remember(blob);
      else tell('No video was captured. Please try again.');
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
    tell('Could not record video. Photo capture is still available.');
    console.error(error);
  }
}
async function performCapture() {
  if (isPhotoGreenScreen() && !photoGreenScreenReady()) {
    tell('Wait for the scenery to finish loading.');
    return;
  }
  if (!active || reviewing || busy || recording || stopping) return;
  busy = true;
  controls();
  try {
    if (mode === 'video') startRecording();
    else {
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.95),
      );
      if (!blob) throw new Error('Empty image');
      remember(blob);
    }
  } catch (error) {
    tell('Capture failed. Please try again.');
    console.error(error);
  }
  busy = false;
  controls();
}
$('shutter').onclick = () => {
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
    $('count').firstElementChild.textContent = countdown;
    $('count').hidden = false;
    controls();
  } else performCapture();
};
function download() {
  const a = document.createElement('a');
  a.href = lastURL;
  a.download = lastFile.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  tell(
    'Check Files or Downloads. Use your phone’s save option to add it to Photos.',
  );
}
async function saveOrShare() {
  if (!lastFile) return;
  try {
    if (navigator.share && navigator.canShare?.({ files: [lastFile] })) {
      await navigator.share({
        files: [lastFile],
        title: 'My Choose What’s Next moment',
      });
      return;
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
  }
  download();
}
$('save').onclick = saveOrShare;
$('share').onclick = saveOrShare;
$('back').onclick = retake;
$('retake').onclick = retake;
$('gallery').onclick = showPreview;
$('sound').onclick = () => {
  soundOn = !soundOn;
  initAudio();
  $('sound').setAttribute('aria-pressed', String(soundOn));
  $('sound').setAttribute(
    'aria-label',
    soundOn ? 'Mute sounds' : 'Enable sounds',
  );
  $('sound').textContent = soundOn ? '♫' : '♪';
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
  scene = 'scan';
  baseElevation = null;
  elevation = null;
  tiltHold = 0;
  baseRoll = null;
  roll = 0;
  sway = 0;
  lastMotionAngle = null;
  $('caption').textContent = '';
}
async function openCamera(preserve = false) {
  const kept =
    preserve && scene === 'launch'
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
      facingMode: { ideal: front ? 'user' : 'environment' },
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
    scene = 'launch';
    baseElevation = null;
    elevation = null;
    baseRoll = null;
    sceneHeading = null;
    scenePitch = 0;
    if (lookStep === 'looking') {
      lookBaseHeading = null;
      lookBaseRoll = roll;
    }
    if (lookStep === 'revealed') textAnchor.heading = null;
  }
  active = true;
  scheduleRender();
  $('welcome').hidden = true;
  $('hud').hidden = false;
  controls();
}
$('start').onclick = async () => {
  $('start').disabled = true;
  $('error').textContent = '';
  const motion = requestTilt();
  initAudio();
  try {
    if (!isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw new Error('HTTPS_REQUIRED');
    await assetsReady;
    await openCamera();
    sensorAllowed = await motion;
  } catch (error) {
    gateMusic(false);
    $('error').textContent =
      error.message === 'HTTPS_REQUIRED'
        ? 'Open your HTTPS GitHub Pages link.'
        : error.name === 'NotAllowedError'
          ? 'Allow camera access, then try again.'
          : 'Could not start. Reopen in Safari or Chrome and retry.';
    console.error(error);
  }
  $('start').disabled = false;
};
$('switchCamera').onclick = async () => {
  if (recording || stopping || busy || countdownEnd) return;
  $('switchCamera').disabled = true;
  front = !front;
  try {
    await openCamera(true);
  } catch (error) {
    $('welcome').hidden = false;
    $('hud').hidden = true;
    $('error').textContent =
      'Could not switch cameras. Tap Start camera to retry.';
    console.error(error);
  }
  $('switchCamera').disabled = false;
};
function closeCamera() {
  if (recording || stopping || busy) return;
  cancelCountdown();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  active = false;
  stopRender();
  reviewing = false;
  gateMusic(false);
  clearInterval(musicTimer);
  musicTimer = null;
  $('videoPreview').pause();
  $('review').hidden = true;
  $('welcome').hidden = false;
  $('hud').hidden = true;
  resetScene();
}
$('close').onclick = closeCamera;
function scheduleRender() {
  if (renderFrame || !active || reviewing || document.hidden) return;
  renderFrame = requestAnimationFrame(render);
}
function stopRender() {
  if (!renderFrame) return;
  cancelAnimationFrame(renderFrame);
  renderFrame = 0;
}
function render(now) {
  renderFrame = 0;
  if (
    !active ||
    reviewing ||
    document.hidden ||
    video.paused ||
    video.readyState < 2 ||
    !video.videoWidth
  )
    return;
  scheduleRender();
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
  if (isPhotoGreenScreen()) {
    drawPhotoGreenScreen(now);
  } else {
    if (scene === 'scan' && !failed && now - lastScan >= 220) {
      lastScan = now;
      try {
        inspect(now);
      } catch (error) {
        failed = true;
        console.error(error);
        tell('Detection stopped. Close and reopen the camera.');
      }
    }
    if (scene === 'armed') {
      drawWorld(now);
      status(worldInstruction());
    } else if (scene === 'launch') drawWorld(now);
    else
      status(
        failed
          ? 'Box detection unavailable.'
          : hits > 1
            ? 'Hold steady on the box.'
            : 'Scan the box.',
      );
    drawLookAround(now);
  }
  gateMusic(soundOn && !isPhotoGreenScreen() && scene === 'launch');
  if (recording)
    $('timer').textContent =
      `● 00:${String(Math.floor((now - recordStarted) / 1000)).padStart(2, '0')} / 00:15`;
  if (countdownEnd) {
    const left = Math.ceil((countdownEnd - now) / 1000);
    if (left > 0) $('count').firstElementChild.textContent = left;
    else {
      countdownEnd = 0;
      $('count').hidden = true;
      performCapture();
    }
  }
}
addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopRender();
    gateMusic(false);
    cancelCountdown();
    if (recording) stopRecording();
  } else if (active && !reviewing)
    video.play().then(scheduleRender).catch(() => {});
});
addEventListener('pagehide', () => {
  cancelCountdown();
  if (recording) stopRecording();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  active = false;
  stopRender();
  reviewing = false;
  gateMusic(false);
  clearInterval(musicTimer);
  musicTimer = null;
  $('videoPreview').pause();
  $('review').hidden = true;
  $('hud').hidden = true;
  $('welcome').hidden = false;
  resetScene();
});
resize();
