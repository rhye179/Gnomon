/* ============================================================================
 * Gnomon — 2D Quantum Well Complex Field Heatmap Simulator
 *   Exact eigenfunction expansion (hbar = 1, m = 1) on [-Lx/2, Lx/2] x [-Ly/2, Ly/2]
 *   High-DPI canvas + offscreen ImageData + 256-step perceptually uniform LUTs
 *   Linear / Log10 / Complex-Phase modes, Marching Squares contours,
 *   Lagrangian streamline particles (RK2) & static vector arrows.
 * ============================================================================ */
(function () {
  'use strict';

  const PI = Math.PI;
  const TWO_PI = 2 * Math.PI;
  const N_MODES = 14;         // 14x14 = 196 exact 2D eigenstates
  const BASE_GRID = 224;      // High-res offscreen buffer long-edge resolution
  const SIMPSON_N = 128;      // Even number of intervals for 1D Simpson projection

  // --------------------------------------------------------------------------
  // 1. Perceptually uniform 256-step LUTs (RGB Uint8Array[768])
  // --------------------------------------------------------------------------
  const CMAP_STOPS = {
    // 紅炎 (Inferno)
    inferno: [
      [0.00, 1, 0, 5],
      [0.14, 33, 12, 74],
      [0.28, 87, 16, 110],
      [0.42, 138, 34, 106],
      [0.56, 188, 55, 84],
      [0.70, 228, 90, 49],
      [0.84, 249, 149, 10],
      [0.94, 250, 209, 60],
      [1.00, 252, 255, 164]
    ],
    // 翠青 (Viridis)
    viridis: [
      [0.00, 68, 1, 84],
      [0.14, 72, 36, 117],
      [0.28, 65, 68, 135],
      [0.42, 53, 95, 141],
      [0.56, 42, 120, 142],
      [0.70, 34, 168, 132],
      [0.84, 122, 209, 81],
      [1.00, 253, 231, 37]
    ],
    // 暗紫 (Plasma)
    plasma: [
      [0.00, 13, 8, 135],
      [0.14, 70, 3, 159],
      [0.28, 114, 1, 168],
      [0.42, 156, 23, 158],
      [0.56, 189, 55, 134],
      [0.70, 216, 87, 107],
      [0.84, 237, 121, 83],
      [0.94, 251, 159, 58],
      [1.00, 240, 249, 33]
    ],
    // 白黒 (Monograph Grayscale)
    gray: [
      [0.00, 12, 11, 17],
      [0.25, 58, 56, 68],
      [0.50, 118, 116, 130],
      [0.75, 184, 182, 194],
      [1.00, 244, 244, 250]
    ]
  };

  function buildLut(stops) {
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let j = 0;
      while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
      const a = stops[j];
      const b = stops[j + 1];
      const u = (t - a[0]) / Math.max(1e-9, b[0] - a[0]);
      lut[i * 3]     = Math.round(a[1] + (b[1] - a[1]) * u);
      lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
      lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
    }
    return lut;
  }

  const LUTS = {
    inferno: buildLut(CMAP_STOPS.inferno),
    viridis: buildLut(CMAP_STOPS.viridis),
    plasma:  buildLut(CMAP_STOPS.plasma),
    gray:    buildLut(CMAP_STOPS.gray)
  };

  // Smooth cyclic phase wheel LUT (256 entries, -pi .. +pi, perceptually balanced)
  const PHASE_LUT = (function () {
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const angle = (i / 256) * TWO_PI - PI; // -pi .. +pi
      // Cosine-based perceptually smooth cyclic palette (cyan -> blue -> magenta -> orange -> lime -> cyan)
      const r = 0.56 + 0.44 * Math.cos(angle - 0.35);
      const g = 0.54 + 0.44 * Math.cos(angle - 2.35);
      const b = 0.58 + 0.42 * Math.cos(angle + 1.85);
      lut[i * 3]     = Math.round(Math.max(0, Math.min(1, r)) * 255);
      lut[i * 3 + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
      lut[i * 3 + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
    }
    return lut;
  })();

  // --------------------------------------------------------------------------
  // 2. Marching Squares lookup table (edges: 0=bottom, 1=right, 2=top, 3=left)
  //    bit0=BL(x0,y0), bit1=BR(x1,y0), bit2=TR(x1,y1), bit3=TL(x0,y1)
  // --------------------------------------------------------------------------
  const MS_TABLE = [
    [],
    [[3, 0]],
    [[0, 1]],
    [[3, 1]],
    [[1, 2]],
    [[3, 2], [0, 1]], // saddle (resolved dynamically via center value)
    [[0, 2]],
    [[3, 2]],
    [[2, 3]],
    [[2, 0]],
    [[3, 0], [1, 2]], // saddle (resolved dynamically via center value)
    [[2, 1]],
    [[1, 3]],
    [[1, 0]],
    [[0, 3]],
    []
  ];

  // --------------------------------------------------------------------------
  // 3. Presets (Representative quantum states)
  // --------------------------------------------------------------------------
  const PRESETS = {
    wavepacket: {
      label: 'ガウス波束',
      formula: '\\psi_0(\\mathbf{r}) \\propto \\exp\\!\\left(-\\frac{|\\mathbf{r}-\\mathbf{r}_0|^2}{4\\sigma^2} + i\\mathbf{k}_0\\cdot\\mathbf{r}\\right)',
      desc: '任意の初期位置・初期運動量で発射された局在波束。井戸壁での反射と自己干渉・量子リバイバルを観測できます。図上をクリック／ドラッグして直接配置・発射できます。',
      x0: -0.22, y0: -0.12, kx: 11.0, ky: 7.5, sigma: 0.11
    },
    vortex: {
      label: '量子渦 |1,2⟩+i|2,1⟩',
      formula: '\\psi(0) = \\tfrac{1}{\\sqrt{2}}\\bigl(|1,2\\rangle + i\\,|2,1\\rangle\\bigr)',
      desc: '縮退した励起準位の複素重ね合わせ。原点に位相特異点（ノード）が生じ、その周囲を確率流が定常的に循環します。',
      modes: [[1, 2, 1, 0], [2, 1, 0, 1]]
    },
    beat: {
      label: '量子ビート',
      formula: '\\psi(0) \\propto |1,1\\rangle + 0.9|2,1\\rangle + 0.9|1,2\\rangle + 0.8i|2,2\\rangle',
      desc: '異なるエネルギー固有状態の重ね合わせにより、確率密度と確率流が井戸内を周期的に往復・回転する非定常状態です。',
      modes: [[1, 1, 1.0, 0], [2, 1, 0.9, 0], [1, 2, 0.9, 0], [2, 2, 0, 0.8]]
    },
    lissajous: {
      label: 'リサージュ共鳴',
      formula: '\\psi(0) \\propto |3,1\\rangle + i|1,3\\rangle + 0.65|2,2\\rangle',
      desc: '複数の位相特異点と渦対が対称に現れる高次干渉状態。位相表示と流線粒子を併用すると渦の反転がよく見えます。',
      modes: [[3, 1, 1.0, 0], [1, 3, 0, 1.0], [2, 2, 0.65, 0]]
    },
    eigen: {
      label: '固有状態 |3,2⟩',
      formula: '\\psi(0) = |3,2\\rangle, \\quad \\Delta E = 0,\\; \\mathbf{j} \\equiv \\mathbf{0}',
      desc: '単一のエネルギー固有状態。確率密度は時間不変、確率流密度は恒等的にゼロ、エネルギー揺らぎ ΔE = 0 であることを検証できます。',
      modes: [[3, 2, 1, 0]]
    }
  };

  // --------------------------------------------------------------------------
  // 4. Core Simulator Class
  // --------------------------------------------------------------------------
  class QuantumWellSimulator {
    constructor(root) {
      this.root = root;
      this.canvas = root.querySelector('#simCanvas');
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      this.stage = root.querySelector('#simStage');

      // Offscreen ImageData buffer
      this.offCanvas = document.createElement('canvas');
      this.offCtx = this.offCanvas.getContext('2d');
      this.imgData = null;

      // Simulation parameters
      this.state = {
        preset: 'wavepacket',
        Lx: 1.0,
        Ly: 1.0,
        x0: PRESETS.wavepacket.x0,
        y0: PRESETS.wavepacket.y0,
        kx: PRESETS.wavepacket.kx,
        ky: PRESETS.wavepacket.ky,
        sigma: PRESETS.wavepacket.sigma,
        speed: 1.0,
        t: 0,
        playing: true,
        cmap: 'inferno',
        scaleMode: 'linear',      // 'linear' | 'log10' | 'phase'
        logRange: 3.0,            // decades for log10 mode (1.5 .. 6.0)
        contours: true,
        contourLevels: 7,
        vectorMode: 'particles',  // 'particles' | 'arrows' | 'none'
        crosshair: true
      };

      // Mode coefficients c[nx * N + ny] (real & imag) and energies E[nx * N + ny]
      this.cRe = new Float64Array(N_MODES * N_MODES);
      this.cIm = new Float64Array(N_MODES * N_MODES);
      this.E = new Float64Array(N_MODES * N_MODES);

      // Basis matrices & spatial fields (allocated by rebuildGeometry)
      this.gw = 0;
      this.gh = 0;
      this.dx = 0;
      this.dy = 0;

      // Exact physical invariants & live telemetry
      this.metrics = {
        normModes: 1,
        normGrid: 1,
        energy: 0,
        dE: 0,
        meanX: 0,
        meanY: 0,
        rhoMin: 0,
        rhoMax: 1,
        jMax: 0
      };

      // Plot layout geometry in CSS pixels (updated on resize / geometry change)
      this.layout = {
        w: 600, h: 520, dpr: 1,
        plotX: 54, plotY: 20, plotW: 440, plotH: 440,
        cbX: 512, cbY: 20, cbW: 14, cbH: 440
      };

      // Lagrangian streamline particles
      this.numParticles = 260;
      this.trailLen = 14;
      this.particles = [];

      // Interaction state
      this.hover = { active: false, x: 0, y: 0, cx: 0, cy: 0 };
      this.drag = { active: false, x0: 0, y0: 0, x1: 0, y1: 0, moved: false };

      // Animation lifecycle
      this.rafId = 0;
      this.activeView = false;
      this.lastFrameTime = 0;
      this.uiSyncAccum = 0;

      // Cache DOM elements
      this.dom = this.queryDom();

      // Initialize geometry, state, particles, UI, and observers
      this.rebuildGeometry();
      this.rebuildState();
      this.initParticles();
      this.bindUI();
      this.bindCanvasEvents();
      this.setupResizeObserver();
      this.evaluateField();
      this.syncReadouts(true);
      this.render();
    }

    queryDom() {
      const q = sel => this.root.querySelector(sel);
      return {
        playBtn: q('#simPlayBtn'),
        resetBtn: q('#simResetBtn'),
        presetBtns: Array.from(this.root.querySelectorAll('[data-sim-preset]')),
        presetDesc: q('#simPresetDesc'),
        scaleBtns: Array.from(this.root.querySelectorAll('[data-sim-scale]')),
        cmapBtns: Array.from(this.root.querySelectorAll('[data-sim-cmap]')),
        vecBtns: Array.from(this.root.querySelectorAll('[data-sim-vec]')),
        contourChk: q('#simContourChk'),
        crosshairChk: q('#simCrosshairChk'),
        logRow: q('#simLogRow'),
        logRange: q('#simLogRange'),
        logRangeVal: q('#simLogRangeVal'),
        contourRow: q('#simContourRow'),
        contourLevels: q('#simContourLevels'),
        contourLevelsVal: q('#simContourLevelsVal'),
        speed: q('#simSpeed'),
        speedVal: q('#simSpeedVal'),
        lx: q('#simLx'),
        lxVal: q('#simLxVal'),
        ly: q('#simLy'),
        lyVal: q('#simLyVal'),
        sigma: q('#simSigma'),
        sigmaVal: q('#simSigmaVal'),
        kx: q('#simKx'),
        kxVal: q('#simKxVal'),
        ky: q('#simKy'),
        kyVal: q('#simKyVal'),
        wpControls: q('#simWpControls'),
        // Telemetry & probe
        mTime: q('#simMTime'),
        mNorm: q('#simMNorm'),
        mEnergy: q('#simMEnergy'),
        mDE: q('#simMDE'),
        mMeanPos: q('#simMMeanPos'),
        mJMax: q('#simMJMax'),
        probeCoords: q('#simProbeCoords'),
        probeRho: q('#simProbeRho'),
        probeRel: q('#simProbeRel'),
        probePhase: q('#simProbePhase'),
        probeFlow: q('#simProbeFlow')
      };
    }

    // ------------------------------------------------------------------------
    // Geometry & precomputed 1D eigenbasis matrices
    // ------------------------------------------------------------------------
    rebuildGeometry() {
      const { Lx, Ly } = this.state;
      const aspect = Lx / Ly;
      if (aspect >= 1) {
        this.gw = BASE_GRID;
        this.gh = Math.max(112, Math.round(BASE_GRID / aspect));
      } else {
        this.gh = BASE_GRID;
        this.gw = Math.max(112, Math.round(BASE_GRID * aspect));
      }
      this.dx = Lx / (this.gw - 1);
      this.dy = Ly / (this.gh - 1);

      // Allocate offscreen ImageData matching exact grid resolution
      this.offCanvas.width = this.gw;
      this.offCanvas.height = this.gh;
      this.imgData = this.offCtx.createImageData(this.gw, this.gh);

      // Basis tables: phiX[ix * N + n], dphiX[ix * N + n]
      const gw = this.gw, gh = this.gh;
      this.xCoords = new Float64Array(gw);
      this.yCoords = new Float64Array(gh);
      this.phiX = new Float64Array(gw * N_MODES);
      this.dphiX = new Float64Array(gw * N_MODES);
      this.phiY = new Float64Array(gh * N_MODES);
      this.dphiY = new Float64Array(gh * N_MODES);

      const normX = Math.sqrt(2 / Lx);
      const normY = Math.sqrt(2 / Ly);

      for (let ix = 0; ix < gw; ix++) {
        const x = -0.5 * Lx + ix * this.dx;
        this.xCoords[ix] = x;
        const u = (x + 0.5 * Lx) / Lx;
        const base = ix * N_MODES;
        for (let n = 0; n < N_MODES; n++) {
          const k = (n + 1) * PI / Lx;
          const arg = (n + 1) * PI * u;
          this.phiX[base + n] = normX * Math.sin(arg);
          this.dphiX[base + n] = normX * k * Math.cos(arg);
        }
      }
      for (let iy = 0; iy < gh; iy++) {
        const y = -0.5 * Ly + iy * this.dy;
        this.yCoords[iy] = y;
        const v = (y + 0.5 * Ly) / Ly;
        const base = iy * N_MODES;
        for (let m = 0; m < N_MODES; m++) {
          const k = (m + 1) * PI / Ly;
          const arg = (m + 1) * PI * v;
          this.phiY[base + m] = normY * Math.sin(arg);
          this.dphiY[base + m] = normY * k * Math.cos(arg);
        }
      }

      // Energies E_{nx, ny} = (pi^2 / 2) * (nx^2 / Lx^2 + ny^2 / Ly^2)
      const invLx2 = 1 / (Lx * Lx);
      const invLy2 = 1 / (Ly * Ly);
      const halfPi2 = 0.5 * PI * PI;
      for (let nx = 0; nx < N_MODES; nx++) {
        const ex = (nx + 1) * (nx + 1) * invLx2;
        for (let ny = 0; ny < N_MODES; ny++) {
          const ey = (ny + 1) * (ny + 1) * invLy2;
          this.E[nx * N_MODES + ny] = halfPi2 * (ex + ey);
        }
      }

      // Working buffers for separable matrix multiplication
      // A[iy * N + nx] = sum_ny C(t)[nx, ny] * phiY[iy, ny]
      this.aRe = new Float64Array(gh * N_MODES);
      this.aIm = new Float64Array(gh * N_MODES);
      this.ayRe = new Float64Array(gh * N_MODES);
      this.ayIm = new Float64Array(gh * N_MODES);

      // Output physical fields on grid (row-major: iy * gw + ix, iy=0 is y=-Ly/2 bottom)
      const total = gw * gh;
      this.psiRe = new Float32Array(total);
      this.psiIm = new Float32Array(total);
      this.rho = new Float32Array(total);
      this.phase = new Float32Array(total);
      this.jx = new Float32Array(total);
      this.jy = new Float32Array(total);
      this.jMag = new Float32Array(total);
      this.scalarVis = new Float32Array(total); // normalized [0,1] for contours

      this.updatePlotLayout();
    }

    // ------------------------------------------------------------------------
    // Exact state projection, normalization, and invariant computation
    // ------------------------------------------------------------------------
    projectGaussian1D(L, center, k0, sigma) {
      const aRe = new Float64Array(N_MODES);
      const aIm = new Float64Array(N_MODES);
      const h = L / SIMPSON_N;
      const norm = Math.sqrt(2 / L);
      const inv4s2 = 1 / (4 * sigma * sigma);

      for (let i = 0; i <= SIMPSON_N; i++) {
        const w = (i === 0 || i === SIMPSON_N) ? 1 : (i % 2 === 1 ? 4 : 2);
        const s = -0.5 * L + i * h;
        const d = s - center;
        const env = Math.exp(-d * d * inv4s2);
        const ph = k0 * s;
        const gRe = env * Math.cos(ph) * w;
        const gIm = env * Math.sin(ph) * w;
        const u = (s + 0.5 * L) / L;
        for (let n = 0; n < N_MODES; n++) {
          const basis = norm * Math.sin((n + 1) * PI * u);
          aRe[n] += basis * gRe;
          aIm[n] += basis * gIm;
        }
      }
      const scale = h / 3;
      for (let n = 0; n < N_MODES; n++) {
        aRe[n] *= scale;
        aIm[n] *= scale;
      }
      return { re: aRe, im: aIm };
    }

    rebuildState() {
      this.cRe.fill(0);
      this.cIm.fill(0);

      const presetKey = this.state.preset;
      const preset = PRESETS[presetKey];

      if (presetKey === 'wavepacket') {
        const { Lx, Ly, x0, y0, kx, ky, sigma } = this.state;
        // Clamp center slightly inside walls so projection never vanishes
        const cx = Math.max(-0.46 * Lx, Math.min(0.46 * Lx, x0));
        const cy = Math.max(-0.46 * Ly, Math.min(0.46 * Ly, y0));
        const px = this.projectGaussian1D(Lx, cx, kx, sigma);
        const py = this.projectGaussian1D(Ly, cy, ky, sigma);
        for (let nx = 0; nx < N_MODES; nx++) {
          for (let ny = 0; ny < N_MODES; ny++) {
            const idx = nx * N_MODES + ny;
            this.cRe[idx] = px.re[nx] * py.re[ny] - px.im[nx] * py.im[ny];
            this.cIm[idx] = px.re[nx] * py.im[ny] + px.im[nx] * py.re[ny];
          }
        }
      } else if (preset && preset.modes) {
        for (const [nx1, ny1, re, im] of preset.modes) {
          const idx = (nx1 - 1) * N_MODES + (ny1 - 1);
          this.cRe[idx] = re;
          this.cIm[idx] = im;
        }
      }

      // Normalize strictly: sum |c|^2 = 1
      let norm2 = 0;
      for (let i = 0; i < N_MODES * N_MODES; i++) {
        norm2 += this.cRe[i] * this.cRe[i] + this.cIm[i] * this.cIm[i];
      }
      if (norm2 < 1e-18) {
        this.cRe[0] = 1;
        norm2 = 1;
      }
      const invNorm = 1 / Math.sqrt(norm2);
      let sumNorm = 0;
      let sumE = 0;
      let sumE2 = 0;
      for (let i = 0; i < N_MODES * N_MODES; i++) {
        this.cRe[i] *= invNorm;
        this.cIm[i] *= invNorm;
        const p = this.cRe[i] * this.cRe[i] + this.cIm[i] * this.cIm[i];
        const e = this.E[i];
        sumNorm += p;
        sumE += p * e;
        sumE2 += p * e * e;
      }

      this.metrics.normModes = sumNorm;
      this.metrics.energy = sumE;
      this.metrics.dE = Math.sqrt(Math.max(0, sumE2 - sumE * sumE));
    }

    // ------------------------------------------------------------------------
    // Exact time evolution evaluation on full 2D grid
    // ------------------------------------------------------------------------
    evaluateField() {
      const t = this.state.t;
      const gw = this.gw, gh = this.gh;

      // 1. Time-evolved mode coefficients C(t) = c * exp(-i E t)
      const ctRe = new Float64Array(N_MODES * N_MODES);
      const ctIm = new Float64Array(N_MODES * N_MODES);
      for (let i = 0; i < N_MODES * N_MODES; i++) {
        const cr = this.cRe[i], ci = this.cIm[i];
        if (cr === 0 && ci === 0) continue;
        const ang = -this.E[i] * t;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        ctRe[i] = cr * ca - ci * sa;
        ctIm[i] = cr * sa + ci * ca;
      }

      // 2. Contract along y: A[iy, nx] = sum_ny C(t)[nx, ny] * phiY[iy, ny]
      const aRe = this.aRe, aIm = this.aIm;
      const ayRe = this.ayRe, ayIm = this.ayIm;
      const phiY = this.phiY, dphiY = this.dphiY;

      for (let iy = 0; iy < gh; iy++) {
        const yBase = iy * N_MODES;
        for (let nx = 0; nx < N_MODES; nx++) {
          const cBase = nx * N_MODES;
          let sr = 0, si = 0, dyr = 0, dyi = 0;
          for (let ny = 0; ny < N_MODES; ny++) {
            const tr = ctRe[cBase + ny];
            const ti = ctIm[cBase + ny];
            if (tr === 0 && ti === 0) continue;
            const py = phiY[yBase + ny];
            const dpy = dphiY[yBase + ny];
            sr += tr * py;
            si += ti * py;
            dyr += tr * dpy;
            dyi += ti * dpy;
          }
          aRe[yBase + nx] = sr;
          aIm[yBase + nx] = si;
          ayRe[yBase + nx] = dyr;
          ayIm[yBase + nx] = dyi;
        }
      }

      // 3. Contract along x to obtain psi, dpsi/dx, dpsi/dy, rho, phase, j
      const phiX = this.phiX, dphiX = this.dphiX;
      const psiRe = this.psiRe, psiIm = this.psiIm;
      const rho = this.rho, phase = this.phase;
      const jxArr = this.jx, jyArr = this.jy, jMagArr = this.jMag;
      const xCoords = this.xCoords, yCoords = this.yCoords;

      let rhoMin = Infinity;
      let rhoMax = 0;
      let jMax = 0;
      let normGrid = 0;
      let meanX = 0;
      let meanY = 0;
      const dA = this.dx * this.dy;

      for (let iy = 0; iy < gh; iy++) {
        const yBase = iy * N_MODES;
        const rowOff = iy * gw;
        const yVal = yCoords[iy];
        const wy = (iy === 0 || iy === gh - 1) ? 0.5 : 1.0;

        for (let ix = 0; ix < gw; ix++) {
          const xBase = ix * N_MODES;
          let pr = 0, pi = 0;
          let dxr = 0, dxi = 0;
          let dyr = 0, dyi = 0;

          for (let nx = 0; nx < N_MODES; nx++) {
            const px = phiX[xBase + nx];
            const dpx = dphiX[xBase + nx];
            const ar = aRe[yBase + nx];
            const ai = aIm[yBase + nx];
            pr += ar * px;
            pi += ai * px;
            dxr += ar * dpx;
            dxi += ai * dpx;
            dyr += ayRe[yBase + nx] * px;
            dyi += ayIm[yBase + nx] * px;
          }

          const idx = rowOff + ix;
          const r2 = pr * pr + pi * pi;
          const jx = pr * dxi - pi * dxr;
          const jy = pr * dyi - pi * dyr;
          const jm = Math.hypot(jx, jy);

          psiRe[idx] = pr;
          psiIm[idx] = pi;
          rho[idx] = r2;
          phase[idx] = Math.atan2(pi, pr);
          jxArr[idx] = jx;
          jyArr[idx] = jy;
          jMagArr[idx] = jm;

          if (r2 < rhoMin) rhoMin = r2;
          if (r2 > rhoMax) rhoMax = r2;
          if (jm > jMax) jMax = jm;

          const wx = (ix === 0 || ix === gw - 1) ? 0.5 : 1.0;
          const w = wx * wy * dA * r2;
          normGrid += w;
          meanX += w * xCoords[ix];
          meanY += w * yVal;
        }
      }

      this.metrics.rhoMin = rhoMin;
      this.metrics.rhoMax = Math.max(rhoMax, 1e-12);
      this.metrics.jMax = jMax;
      this.metrics.normGrid = normGrid;
      this.metrics.meanX = normGrid > 1e-9 ? meanX / normGrid : 0;
      this.metrics.meanY = normGrid > 1e-9 ? meanY / normGrid : 0;
    }

    // ------------------------------------------------------------------------
    // Bilinear field sampling at physical (x, y)
    // ------------------------------------------------------------------------
    sampleField(x, y) {
      const { Lx, Ly } = this.state;
      const u = ((x + 0.5 * Lx) / Lx) * (this.gw - 1);
      const v = ((y + 0.5 * Ly) / Ly) * (this.gh - 1);
      const ix = Math.max(0, Math.min(this.gw - 2, Math.floor(u)));
      const iy = Math.max(0, Math.min(this.gh - 2, Math.floor(v)));
      const fx = Math.max(0, Math.min(1, u - ix));
      const fy = Math.max(0, Math.min(1, v - iy));

      const i00 = iy * this.gw + ix;
      const i10 = i00 + 1;
      const i01 = i00 + this.gw;
      const i11 = i01 + 1;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const pr = this.psiRe[i00] * w00 + this.psiRe[i10] * w10 + this.psiRe[i01] * w01 + this.psiRe[i11] * w11;
      const pi = this.psiIm[i00] * w00 + this.psiIm[i10] * w10 + this.psiIm[i01] * w01 + this.psiIm[i11] * w11;
      const r2 = pr * pr + pi * pi;
      const jx = this.jx[i00] * w00 + this.jx[i10] * w10 + this.jx[i01] * w01 + this.jx[i11] * w11;
      const jy = this.jy[i00] * w00 + this.jy[i10] * w10 + this.jy[i01] * w01 + this.jy[i11] * w11;

      return {
        rho: r2,
        rel: r2 / this.metrics.rhoMax,
        phase: Math.atan2(pi, pr),
        jx, jy,
        jMag: Math.hypot(jx, jy)
      };
    }

    // ------------------------------------------------------------------------
    // Lagrangian streamline particles (RK2 advection in probability velocity v = j / rho)
    // ------------------------------------------------------------------------
    initParticles() {
      this.particles = [];
      for (let i = 0; i < this.numParticles; i++) {
        const p = {
          x: 0, y: 0,
          age: Math.floor(Math.random() * 70),
          maxAge: 55 + Math.floor(Math.random() * 55),
          trail: []
        };
        this.respawnParticle(p, true);
        this.particles.push(p);
      }
    }

    respawnParticle(p, staggerAge = false) {
      const { Lx, Ly } = this.state;
      // Rejection sampling biased toward higher probability density
      let bx = 0, by = 0, bestRho = -1;
      const rhoMax = this.metrics.rhoMax || 1;
      for (let tries = 0; tries < 8; tries++) {
        const rx = (Math.random() - 0.5) * 0.94 * Lx;
        const ry = (Math.random() - 0.5) * 0.94 * Ly;
        const s = this.sampleField(rx, ry);
        if (s.rho > bestRho) {
          bestRho = s.rho;
          bx = rx;
          by = ry;
        }
        if (s.rho / rhoMax > Math.random() * 0.75) break;
      }
      p.x = bx;
      p.y = by;
      p.age = staggerAge ? Math.floor(Math.random() * p.maxAge) : 0;
      p.trail = [[bx, by]];
    }

    stepParticles(dtPhys) {
      if (this.state.vectorMode !== 'particles') return;
      const { Lx, Ly } = this.state;
      const halfX = 0.49 * Lx;
      const halfY = 0.49 * Ly;
      const rhoMax = this.metrics.rhoMax;
      const eps = rhoMax * 0.015 + 1e-9;
      const jMax = this.metrics.jMax;
      if (jMax < 1e-6) return;

      // Advect smoothly along probability flow velocity v = j / (rho + eps)
      const stepDt = Math.min(0.014, Math.max(0.0025, dtPhys * 1.15));
      const maxSpeed = 14.0 * Math.min(Lx, Ly);

      const velAt = (x, y) => {
        const s = this.sampleField(x, y);
        const denom = s.rho + eps;
        let vx = s.jx / denom;
        let vy = s.jy / denom;
        const spd = Math.hypot(vx, vy);
        if (spd > maxSpeed) {
          const sc = maxSpeed / spd;
          vx *= sc;
          vy *= sc;
        }
        return [vx, vy, s.jMag];
      };

      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        p.age++;
        if (p.age > p.maxAge) {
          this.respawnParticle(p, false);
          continue;
        }
        // RK2 midpoint step
        const [vx1, vy1, jm1] = velAt(p.x, p.y);
        if (jm1 < jMax * 0.008) {
          this.respawnParticle(p, false);
          continue;
        }
        const mx = p.x + 0.5 * stepDt * vx1;
        const my = p.y + 0.5 * stepDt * vy1;
        const [vx2, vy2] = velAt(mx, my);
        p.x += stepDt * vx2;
        p.y += stepDt * vy2;

        if (Math.abs(p.x) > halfX || Math.abs(p.y) > halfY) {
          this.respawnParticle(p, false);
          continue;
        }
        p.trail.push([p.x, p.y]);
        if (p.trail.length > this.trailLen) p.trail.shift();
      }
    }

    // ------------------------------------------------------------------------
    // Rendering: Offscreen ImageData -> High-DPI Main Canvas
    // ------------------------------------------------------------------------
    updatePlotLayout() {
      const rect = this.stage.getBoundingClientRect();
      const w = Math.max(280, Math.round(rect.width));
      const h = Math.max(280, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 3);

      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.canvas.style.width = w + 'px';
        this.canvas.style.height = h + 'px';
      }

      // Margins for axes, ticks, labels, and colorbar
      const mLeft = 52;
      const mTop = 20;
      const mBottom = 42;
      const mRight = 76; // space for colorbar + numeric ticks

      const availW = Math.max(100, w - mLeft - mRight);
      const availH = Math.max(100, h - mTop - mBottom);
      const aspect = this.state.Lx / this.state.Ly;

      // Preserve exact 1:1 physical aspect ratio (no geometric distortion!)
      let plotW, plotH;
      if (availW / availH > aspect) {
        plotH = availH;
        plotW = plotH * aspect;
      } else {
        plotW = availW;
        plotH = plotW / aspect;
      }
      plotW = Math.floor(plotW);
      plotH = Math.floor(plotH);

      const plotX = Math.floor(mLeft + (availW - plotW) * 0.5);
      const plotY = Math.floor(mTop + (availH - plotH) * 0.5);

      this.layout = {
        w, h, dpr,
        plotX, plotY, plotW, plotH,
        cbX: plotX + plotW + 16,
        cbY: plotY,
        cbW: 12,
        cbH: plotH
      };
    }

    physToCanvas(x, y) {
      const { plotX, plotY, plotW, plotH } = this.layout;
      const { Lx, Ly } = this.state;
      const cx = plotX + ((x + 0.5 * Lx) / Lx) * plotW;
      const cy = plotY + (1 - (y + 0.5 * Ly) / Ly) * plotH;
      return [cx, cy];
    }

    canvasToPhys(cx, cy) {
      const { plotX, plotY, plotW, plotH } = this.layout;
      const { Lx, Ly } = this.state;
      const u = (cx - plotX) / plotW;
      const v = 1 - (cy - plotY) / plotH;
      return [
        -0.5 * Lx + u * Lx,
        -0.5 * Ly + v * Ly,
        u >= 0 && u <= 1 && v >= 0 && v <= 1
      ];
    }

    fillHeatmapBuffer() {
      const gw = this.gw, gh = this.gh;
      const data = this.imgData.data;
      const rho = this.rho;
      const phase = this.phase;
      const vis = this.scalarVis;
      const rhoMax = this.metrics.rhoMax;
      const invRhoMax = 1 / rhoMax;
      const mode = this.state.scaleMode;
      const logRange = this.state.logRange;
      const lut = LUTS[this.state.cmap] || LUTS.inferno;

      // Write ImageData top-to-bottom (row 0 = top = y = +Ly/2 = iy = gh-1)
      for (let iy = 0; iy < gh; iy++) {
        const srcRow = iy * gw;
        const dstRow = (gh - 1 - iy) * gw;
        for (let ix = 0; ix < gw; ix++) {
          const sIdx = srcRow + ix;
          const rel = rho[sIdx] * invRhoMax;
          let normVal;
          if (mode === 'log10') {
            const lg = rel > 1e-12 ? Math.log10(rel) : -logRange;
            normVal = Math.max(0, Math.min(1, (lg + logRange) / logRange));
          } else {
            normVal = Math.max(0, Math.min(1, rel));
          }
          vis[sIdx] = normVal;

          const pIdx = (dstRow + ix) * 4;
          if (mode === 'phase') {
            // Complex phase coloring: hue = arg(psi), lightness = amplitude |psi|/|psi|_max
            const amp = Math.sqrt(Math.max(0, Math.min(1, rel)));
            // Gentle gamma curve so low-amplitude interference remains legible on dark canvas
            const lum = Math.pow(amp, 0.78);
            const phIdx = Math.floor(((phase[sIdx] + PI) / TWO_PI) * 255.999) & 255;
            const cBase = phIdx * 3;
            data[pIdx]     = Math.round(12 + (PHASE_LUT[cBase]     - 12) * lum);
            data[pIdx + 1] = Math.round(11 + (PHASE_LUT[cBase + 1] - 11) * lum);
            data[pIdx + 2] = Math.round(18 + (PHASE_LUT[cBase + 2] - 18) * lum);
            data[pIdx + 3] = 255;
          } else {
            const cIdx = Math.min(255, Math.max(0, Math.round(normVal * 255))) * 3;
            data[pIdx]     = lut[cIdx];
            data[pIdx + 1] = lut[cIdx + 1];
            data[pIdx + 2] = lut[cIdx + 2];
            data[pIdx + 3] = 255;
          }
        }
      }
      this.offCtx.putImageData(this.imgData, 0, 0);
    }

    drawContours(ctx) {
      if (!this.state.contours) return;
      const gw = this.gw, gh = this.gh;
      const vis = this.scalarVis;
      const { plotX, plotY, plotW, plotH } = this.layout;
      const sx = plotW / (gw - 1);
      const sy = plotH / (gh - 1);
      const nLevels = this.state.contourLevels;

      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX, plotY, plotW, plotH);
      ctx.clip();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const isGray = this.state.cmap === 'gray' && this.state.scaleMode !== 'phase';

      for (let li = 1; li <= nLevels; li++) {
        const level = li / (nLevels + 1);
        const alpha = 0.22 + 0.30 * (li / nLevels);
        ctx.strokeStyle = isGray
          ? `rgba(216, 245, 0, ${(alpha * 0.85).toFixed(3)})`
          : `rgba(239, 239, 246, ${alpha.toFixed(3)})`;
        ctx.lineWidth = li % 2 === 0 ? 1.05 : 0.72;
        ctx.beginPath();

        for (let iy = 0; iy < gh - 1; iy++) {
          const r0 = iy * gw;
          const r1 = r0 + gw;
          const py0 = plotY + plotH - iy * sy;
          const py1 = py0 - sy;

          for (let ix = 0; ix < gw - 1; ix++) {
            const v0 = vis[r0 + ix];     // BL
            const v1 = vis[r0 + ix + 1]; // BR
            const v2 = vis[r1 + ix + 1]; // TR
            const v3 = vis[r1 + ix];     // TL

            const idx = (v0 >= level ? 1 : 0) |
                        (v1 >= level ? 2 : 0) |
                        (v2 >= level ? 4 : 0) |
                        (v3 >= level ? 8 : 0);
            if (idx === 0 || idx === 15) continue;

            let segs = MS_TABLE[idx];
            // Saddle disambiguation via cell center average
            if (idx === 5 || idx === 10) {
              const center = 0.25 * (v0 + v1 + v2 + v3);
              if (idx === 5) segs = center >= level ? [[3, 2], [0, 1]] : [[3, 0], [1, 2]];
              else           segs = center >= level ? [[3, 0], [1, 2]] : [[3, 2], [0, 1]];
            }

            const px0 = plotX + ix * sx;
            const px1 = px0 + sx;

            for (let s = 0; s < segs.length; s++) {
              const eA = segs[s][0];
              const eB = segs[s][1];
              let ax, ay, bx, by;

              if (eA === 0)      { const t = (level - v0) / (v1 - v0 || 1e-12); ax = px0 + t * sx; ay = py0; }
              else if (eA === 1) { const t = (level - v1) / (v2 - v1 || 1e-12); ax = px1; ay = py0 - t * sy; }
              else if (eA === 2) { const t = (level - v3) / (v2 - v3 || 1e-12); ax = px0 + t * sx; ay = py1; }
              else               { const t = (level - v0) / (v3 - v0 || 1e-12); ax = px0; ay = py0 - t * sy; }

              if (eB === 0)      { const t = (level - v0) / (v1 - v0 || 1e-12); bx = px0 + t * sx; by = py0; }
              else if (eB === 1) { const t = (level - v1) / (v2 - v1 || 1e-12); bx = px1; by = py0 - t * sy; }
              else if (eB === 2) { const t = (level - v3) / (v2 - v3 || 1e-12); bx = px0 + t * sx; by = py1; }
              else               { const t = (level - v0) / (v3 - v0 || 1e-12); bx = px0; by = py0 - t * sy; }

              ctx.moveTo(ax, ay);
              ctx.lineTo(bx, by);
            }
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    drawVectorOverlay(ctx) {
      const mode = this.state.vectorMode;
      if (mode === 'none') return;
      const { plotX, plotY, plotW, plotH } = this.layout;
      const jMax = this.metrics.jMax;
      if (jMax < 1e-6) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX, plotY, plotW, plotH);
      ctx.clip();

      if (mode === 'particles') {
        ctx.lineCap = 'round';
        for (let i = 0; i < this.particles.length; i++) {
          const p = this.particles[i];
          const tr = p.trail;
          const len = tr.length;
          if (len < 2) continue;

          // Fade in/out by particle lifecycle
          const lifeFrac = p.age / p.maxAge;
          const lifeEnv = Math.min(1, p.age / 6) * Math.min(1, (1 - lifeFrac) * 4);
          if (lifeEnv <= 0.02) continue;

          for (let k = 1; k < len; k++) {
            const frac = k / (len - 1);
            const alpha = frac * frac * 0.78 * lifeEnv;
            const [x0, y0] = this.physToCanvas(tr[k - 1][0], tr[k - 1][1]);
            const [x1, y1] = this.physToCanvas(tr[k][0], tr[k][1]);
            ctx.strokeStyle = `rgba(216, 245, 0, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 0.8 + 1.15 * frac;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
          }
          // Bright head dot
          const [hx, hy] = this.physToCanvas(tr[len - 1][0], tr[len - 1][1]);
          ctx.fillStyle = `rgba(244, 255, 160, ${(0.88 * lifeEnv).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(hx, hy, 1.45, 0, TWO_PI);
          ctx.fill();
        }
      } else if (mode === 'arrows') {
        const { Lx, Ly } = this.state;
        const nx = Math.max(9, Math.round(15 * Math.min(1.4, Lx / Math.max(Lx, Ly) * 1.2)));
        const ny = Math.max(9, Math.round(15 * Math.min(1.4, Ly / Math.max(Lx, Ly) * 1.2)));
        const cellPx = Math.min(plotW / nx, plotH / ny);
        const maxLen = cellPx * 0.76;

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let iy = 0; iy < ny; iy++) {
          const y = -0.5 * Ly + ((iy + 0.5) / ny) * Ly;
          for (let ix = 0; ix < nx; ix++) {
            const x = -0.5 * Lx + ((ix + 0.5) / nx) * Lx;
            const s = this.sampleField(x, y);
            const rel = s.jMag / jMax;
            if (rel < 0.03) continue;

            const magNorm = Math.pow(rel, 0.55);
            const len = maxLen * (0.28 + 0.72 * magNorm);
            const ang = Math.atan2(-s.jy, s.jx); // canvas y points down
            const [cx, cy] = this.physToCanvas(x, y);

            const x0 = cx - Math.cos(ang) * len * 0.45;
            const y0 = cy - Math.sin(ang) * len * 0.45;
            const x1 = cx + Math.cos(ang) * len * 0.55;
            const y1 = cy + Math.sin(ang) * len * 0.55;

            const alpha = 0.25 + 0.68 * magNorm;
            ctx.strokeStyle = `rgba(216, 245, 0, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 0.9 + 0.65 * magNorm;

            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            const head = Math.max(3.2, len * 0.34);
            ctx.moveTo(x1 - head * Math.cos(ang - 0.52), y1 - head * Math.sin(ang - 0.52));
            ctx.lineTo(x1, y1);
            ctx.lineTo(x1 - head * Math.cos(ang + 0.52), y1 - head * Math.sin(ang + 0.52));
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    drawAxesAndColorbar(ctx) {
      const { plotX, plotY, plotW, plotH, cbX, cbY, cbW, cbH } = this.layout;
      const { Lx, Ly, crosshair, scaleMode, logRange, cmap } = this.state;

      // 1. Origin crosshair
      if (crosshair) {
        const [ox, oy] = this.physToCanvas(0, 0);
        ctx.save();
        ctx.strokeStyle = 'rgba(239, 239, 246, 0.26)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(ox, plotY);
        ctx.lineTo(ox, plotY + plotH);
        ctx.moveTo(plotX, oy);
        ctx.lineTo(plotX + plotW, oy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(216, 245, 0, 0.72)';
        ctx.beginPath();
        ctx.arc(ox, oy, 2.2, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }

      // 2. Plot border
      ctx.strokeStyle = '#3c3654';
      ctx.lineWidth = 1;
      ctx.strokeRect(plotX + 0.5, plotY + 0.5, plotW - 1, plotH - 1);

      // 3. Axis ticks & labels
      const makeTicks = (L) => {
        const half = 0.5 * L;
        const step = L <= 0.8 ? 0.2 : (L <= 1.4 ? 0.25 : 0.4);
        const vals = [0];
        for (let v = step; v <= half + 1e-6; v += step) {
          vals.push(v, -v);
        }
        return vals.sort((a, b) => a - b);
      };

      ctx.font = '10.5px "Geist Mono", monospace';
      ctx.fillStyle = '#9b95b3';
      ctx.strokeStyle = '#4c4569';
      ctx.lineWidth = 1;

      // X axis ticks
      const xTicks = makeTicks(Lx);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const xv of xTicks) {
        const [tx] = this.physToCanvas(xv, 0);
        if (tx < plotX - 1 || tx > plotX + plotW + 1) continue;
        ctx.beginPath();
        ctx.moveTo(tx, plotY + plotH);
        ctx.lineTo(tx, plotY + plotH + 4);
        ctx.stroke();
        const lbl = Math.abs(xv) < 1e-6 ? '0' : xv.toFixed(2).replace(/\.?0+$/, '');
        ctx.fillText(lbl, tx, plotY + plotH + 7);
      }
      ctx.fillStyle = '#b4b0c7';
      ctx.fillText('x / L₀', plotX + plotW * 0.5, plotY + plotH + 23);

      // Y axis ticks
      const yTicks = makeTicks(Ly);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#9b95b3';
      for (const yv of yTicks) {
        const [, ty] = this.physToCanvas(0, yv);
        if (ty < plotY - 1 || ty > plotY + plotH + 1) continue;
        ctx.beginPath();
        ctx.moveTo(plotX - 4, ty);
        ctx.lineTo(plotX, ty);
        ctx.stroke();
        const lbl = Math.abs(yv) < 1e-6 ? '0' : yv.toFixed(2).replace(/\.?0+$/, '');
        ctx.fillText(lbl, plotX - 7, ty);
      }
      ctx.save();
      ctx.translate(14, plotY + plotH * 0.5);
      ctx.rotate(-PI * 0.5);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#b4b0c7';
      ctx.fillText('y / L₀', 0, 0);
      ctx.restore();

      // 4. Colorbar (256-step LUT or cyclic phase bar)
      const lut = scaleMode === 'phase' ? PHASE_LUT : (LUTS[cmap] || LUTS.inferno);
      const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
      const stops = 32;
      for (let i = 0; i <= stops; i++) {
        const t = i / stops;
        const idx = Math.min(255, Math.round(t * 255)) * 3;
        grad.addColorStop(t, `rgb(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]})`);
      }
      ctx.fillStyle = grad;
      ctx.fillRect(cbX, cbY, cbW, cbH);
      ctx.strokeStyle = '#3c3654';
      ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);

      // Colorbar tick labels & min/max readouts
      ctx.font = '10px "Geist Mono", monospace';
      ctx.fillStyle = '#9b95b3';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      const cbLabelX = cbX + cbW + 6;
      if (scaleMode === 'phase') {
        const labels = [
          [1.0, '+π'],
          [0.75, '+π/2'],
          [0.5, '0'],
          [0.25, '-π/2'],
          [0.0, '-π']
        ];
        for (const [f, txt] of labels) {
          const ty = cbY + cbH * (1 - f);
          ctx.beginPath();
          ctx.moveTo(cbX + cbW, ty);
          ctx.lineTo(cbX + cbW + 3, ty);
          ctx.stroke();
          ctx.fillText(txt, cbLabelX, ty);
        }
        ctx.fillStyle = '#b4b0c7';
        ctx.textAlign = 'center';
        ctx.fillText('arg ψ', cbX + cbW * 0.5, cbY - 10);
      } else if (scaleMode === 'log10') {
        const steps = 4;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const ty = cbY + cbH * (1 - f);
          const dec = -logRange * (1 - f);
          ctx.beginPath();
          ctx.moveTo(cbX + cbW, ty);
          ctx.lineTo(cbX + cbW + 3, ty);
          ctx.stroke();
          const txt = i === steps ? '0' : dec.toFixed(1);
          ctx.fillText(txt, cbLabelX, ty);
        }
        ctx.fillStyle = '#b4b0c7';
        ctx.textAlign = 'center';
        ctx.fillText('log₁₀', cbX + cbW * 0.5, cbY - 10);
      } else {
        const rhoMax = this.metrics.rhoMax;
        const rhoMin = this.metrics.rhoMin;
        const steps = 4;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const ty = cbY + cbH * (1 - f);
          const val = rhoMin + (rhoMax - rhoMin) * f;
          ctx.beginPath();
          ctx.moveTo(cbX + cbW, ty);
          ctx.lineTo(cbX + cbW + 3, ty);
          ctx.stroke();
          ctx.fillText(val < 0.005 ? '0' : val.toFixed(2), cbLabelX, ty);
        }
        ctx.fillStyle = '#b4b0c7';
        ctx.textAlign = 'center';
        ctx.fillText('|ψ|²', cbX + cbW * 0.5, cbY - 10);
      }

      // Min / Max badge at bottom-right of plot
      ctx.font = '10px "Geist Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#7f7a96';
      const minMaxText = `min ${this.metrics.rhoMin.toExponential(1)} · max ${this.metrics.rhoMax.toFixed(3)}`;
      ctx.fillText(minMaxText, plotX, 4);
    }

    drawInteractiveOverlays(ctx) {
      const { plotX, plotY, plotW, plotH } = this.layout;

      // Hover measurement crosshair
      if (this.hover.active && !this.drag.active) {
        const [hx, hy] = this.physToCanvas(this.hover.x, this.hover.y);
        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();
        ctx.strokeStyle = 'rgba(216, 245, 0, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, plotY);
        ctx.lineTo(hx, plotY + plotH);
        ctx.moveTo(plotX, hy);
        ctx.lineTo(plotX + plotW, hy);
        ctx.stroke();
        ctx.fillStyle = '#d8f500';
        ctx.beginPath();
        ctx.arc(hx, hy, 3, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }

      // Drag wavepacket launch vector preview
      if (this.drag.active) {
        const [x0, y0] = this.physToCanvas(this.drag.x0, this.drag.y0);
        const [x1, y1] = this.physToCanvas(this.drag.x1, this.drag.y1);
        const rPx = (this.state.sigma / this.state.Lx) * plotW;

        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();

        // 1-sigma envelope circle
        ctx.strokeStyle = 'rgba(216, 245, 0, 0.72)';
        ctx.fillStyle = 'rgba(216, 245, 0, 0.12)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x0, y0, rPx, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        // Momentum arrow
        const dist = Math.hypot(x1 - x0, y1 - y0);
        if (dist > 4) {
          const ang = Math.atan2(y1 - y0, x1 - x0);
          ctx.strokeStyle = '#d8f500';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          const head = 8;
          ctx.moveTo(x1 - head * Math.cos(ang - 0.48), y1 - head * Math.sin(ang - 0.48));
          ctx.lineTo(x1, y1);
          ctx.lineTo(x1 - head * Math.cos(ang + 0.48), y1 - head * Math.sin(ang + 0.48));
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    render() {
      const { w, h, dpr, plotX, plotY, plotW, plotH } = this.layout;
      const ctx = this.ctx;

      this.fillHeatmapBuffer();

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Clear background matching Gnomon --bg-paper
      ctx.fillStyle = '#0f0e14';
      ctx.fillRect(0, 0, w, h);

      // Draw offscreen ImageData onto crisp plot rect
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.offCanvas, plotX, plotY, plotW, plotH);

      // Overlays
      this.drawContours(ctx);
      this.drawVectorOverlay(ctx);
      this.drawAxesAndColorbar(ctx);
      this.drawInteractiveOverlays(ctx);

      ctx.restore();
    }

    // ------------------------------------------------------------------------
    // Telemetry & Probe UI synchronization
    // ------------------------------------------------------------------------
    syncReadouts(force = false) {
      const m = this.metrics;
      const d = this.dom;
      if (d.mTime) d.mTime.textContent = this.state.t.toFixed(4);
      if (d.mNorm) d.mNorm.textContent = `${m.normModes.toFixed(6)} (grid ${m.normGrid.toFixed(4)})`;
      if (d.mEnergy) d.mEnergy.textContent = m.energy.toFixed(3);
      if (d.mDE) d.mDE.textContent = m.dE.toFixed(3);
      if (d.mMeanPos) d.mMeanPos.textContent = `(${m.meanX >= 0 ? '+' : ''}${m.meanX.toFixed(3)}, ${m.meanY >= 0 ? '+' : ''}${m.meanY.toFixed(3)})`;
      if (d.mJMax) d.mJMax.textContent = m.jMax.toFixed(3);

      if (this.hover.active) {
        const s = this.sampleField(this.hover.x, this.hover.y);
        if (d.probeCoords) d.probeCoords.textContent = `(${this.hover.x >= 0 ? '+' : ''}${this.hover.x.toFixed(3)}, ${this.hover.y >= 0 ? '+' : ''}${this.hover.y.toFixed(3)})`;
        if (d.probeRho) d.probeRho.textContent = s.rho.toFixed(4);
        if (d.probeRel) d.probeRel.textContent = (s.rel * 100).toFixed(1) + '%';
        if (d.probePhase) d.probePhase.textContent = `${s.phase >= 0 ? '+' : ''}${(s.phase / PI).toFixed(2)}π`;
        if (d.probeFlow) d.probeFlow.textContent = `${s.jMag.toFixed(3)} (${s.jx >= 0 ? '+' : ''}${s.jx.toFixed(2)}, ${s.jy >= 0 ? '+' : ''}${s.jy.toFixed(2)})`;
      } else if (force) {
        if (d.probeCoords) d.probeCoords.textContent = '図上にカーソルを乗せて計測';
        if (d.probeRho) d.probeRho.textContent = '—';
        if (d.probeRel) d.probeRel.textContent = '—';
        if (d.probePhase) d.probePhase.textContent = '—';
        if (d.probeFlow) d.probeFlow.textContent = '—';
      }
    }

    // ------------------------------------------------------------------------
    // UI Binding & Canvas Direct Manipulation
    // ------------------------------------------------------------------------
    bindUI() {
      const d = this.dom;

      const updatePresetUI = () => {
        const p = PRESETS[this.state.preset];
        d.presetBtns.forEach(b => b.classList.toggle('on', b.dataset.simPreset === this.state.preset));
        if (d.presetDesc && p) d.presetDesc.textContent = p.desc;
        if (d.wpControls) d.wpControls.classList.toggle('is-muted', this.state.preset !== 'wavepacket');
      };

      const updateScaleUI = () => {
        d.scaleBtns.forEach(b => b.classList.toggle('on', b.dataset.simScale === this.state.scaleMode));
        if (d.logRow) d.logRow.hidden = this.state.scaleMode !== 'log10';
      };

      const updateCmapUI = () => {
        d.cmapBtns.forEach(b => b.classList.toggle('on', b.dataset.simCmap === this.state.cmap));
      };

      const updateVecUI = () => {
        d.vecBtns.forEach(b => b.classList.toggle('on', b.dataset.simVec === this.state.vectorMode));
      };

      const updatePlayUI = () => {
        if (!d.playBtn) return;
        d.playBtn.textContent = this.state.playing ? '一時停止' : '再生';
        d.playBtn.classList.toggle('is-playing', this.state.playing);
      };

      const recomputeNow = (resetParticles = false) => {
        this.evaluateField();
        if (resetParticles) this.initParticles();
        this.syncReadouts();
        this.render();
      };

      if (d.playBtn) {
        d.playBtn.addEventListener('click', () => {
          this.state.playing = !this.state.playing;
          updatePlayUI();
          this.lastFrameTime = performance.now();
        });
      }

      if (d.resetBtn) {
        d.resetBtn.addEventListener('click', () => {
          this.state.t = 0;
          recomputeNow(true);
        });
      }

      d.presetBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.simPreset;
          if (!PRESETS[key]) return;
          this.state.preset = key;
          this.state.t = 0;
          if (key === 'wavepacket') {
            const wp = PRESETS.wavepacket;
            this.state.x0 = wp.x0;
            this.state.y0 = wp.y0;
            this.state.kx = wp.kx;
            this.state.ky = wp.ky;
            this.state.sigma = wp.sigma;
            if (d.kx) { d.kx.value = wp.kx; d.kxVal.textContent = wp.kx.toFixed(1); }
            if (d.ky) { d.ky.value = wp.ky; d.kyVal.textContent = wp.ky.toFixed(1); }
            if (d.sigma) { d.sigma.value = wp.sigma; d.sigmaVal.textContent = wp.sigma.toFixed(2); }
          }
          updatePresetUI();
          this.rebuildState();
          recomputeNow(true);
        });
      });

      d.scaleBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          this.state.scaleMode = btn.dataset.simScale;
          updateScaleUI();
          this.render();
        });
      });

      d.cmapBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          this.state.cmap = btn.dataset.simCmap;
          updateCmapUI();
          this.render();
        });
      });

      d.vecBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          this.state.vectorMode = btn.dataset.simVec;
          updateVecUI();
          if (this.state.vectorMode === 'particles') this.initParticles();
          this.render();
        });
      });

      if (d.contourChk) {
        d.contourChk.addEventListener('change', () => {
          this.state.contours = d.contourChk.checked;
          if (d.contourRow) d.contourRow.hidden = !this.state.contours;
          this.render();
        });
      }

      if (d.crosshairChk) {
        d.crosshairChk.addEventListener('change', () => {
          this.state.crosshair = d.crosshairChk.checked;
          this.render();
        });
      }

      if (d.logRange) {
        d.logRange.addEventListener('input', () => {
          this.state.logRange = parseFloat(d.logRange.value);
          d.logRangeVal.textContent = this.state.logRange.toFixed(1) + ' 桁';
          this.render();
        });
      }

      if (d.contourLevels) {
        d.contourLevels.addEventListener('input', () => {
          this.state.contourLevels = parseInt(d.contourLevels.value, 10);
          d.contourLevelsVal.textContent = this.state.contourLevels + ' 本';
          this.render();
        });
      }

      if (d.speed) {
        d.speed.addEventListener('input', () => {
          this.state.speed = parseFloat(d.speed.value);
          d.speedVal.textContent = this.state.speed.toFixed(2) + '×';
        });
      }

      const onGeometryChange = () => {
        this.state.Lx = parseFloat(d.lx.value);
        this.state.Ly = parseFloat(d.ly.value);
        d.lxVal.textContent = this.state.Lx.toFixed(2);
        d.lyVal.textContent = this.state.Ly.toFixed(2);
        this.rebuildGeometry();
        this.rebuildState();
        recomputeNow(true);
      };
      if (d.lx) d.lx.addEventListener('input', onGeometryChange);
      if (d.ly) d.ly.addEventListener('input', onGeometryChange);

      const onWavepacketParamChange = () => {
        this.state.preset = 'wavepacket';
        this.state.sigma = parseFloat(d.sigma.value);
        this.state.kx = parseFloat(d.kx.value);
        this.state.ky = parseFloat(d.ky.value);
        d.sigmaVal.textContent = this.state.sigma.toFixed(2);
        d.kxVal.textContent = this.state.kx.toFixed(1);
        d.kyVal.textContent = this.state.ky.toFixed(1);
        this.state.t = 0;
        updatePresetUI();
        this.rebuildState();
        recomputeNow(true);
      };
      if (d.sigma) d.sigma.addEventListener('input', onWavepacketParamChange);
      if (d.kx) d.kx.addEventListener('input', onWavepacketParamChange);
      if (d.ky) d.ky.addEventListener('input', onWavepacketParamChange);

      updatePresetUI();
      updateScaleUI();
      updateCmapUI();
      updateVecUI();
      updatePlayUI();
      if (d.contourRow) d.contourRow.hidden = !this.state.contours;
    }

    bindCanvasEvents() {
      const getLocalXY = (e) => {
        const rect = this.canvas.getBoundingClientRect();
        return [e.clientX - rect.left, e.clientY - rect.top];
      };

      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const [cx, cy] = getLocalXY(e);
        const [px, py, inside] = this.canvasToPhys(cx, cy);
        if (!inside) return;

        this.canvas.setPointerCapture(e.pointerId);
        this.drag.active = true;
        this.drag.moved = false;
        this.drag.x0 = px;
        this.drag.y0 = py;
        this.drag.x1 = px;
        this.drag.y1 = py;
        this.render();
      });

      this.canvas.addEventListener('pointermove', (e) => {
        const [cx, cy] = getLocalXY(e);
        const [px, py, inside] = this.canvasToPhys(cx, cy);

        if (this.drag.active) {
          const clampedX = Math.max(-0.5 * this.state.Lx, Math.min(0.5 * this.state.Lx, px));
          const clampedY = Math.max(-0.5 * this.state.Ly, Math.min(0.5 * this.state.Ly, py));
          this.drag.x1 = clampedX;
          this.drag.y1 = clampedY;
          if (Math.hypot(clampedX - this.drag.x0, clampedY - this.drag.y0) > 0.025) {
            this.drag.moved = true;
          }
          this.render();
          return;
        }

        this.hover.active = inside;
        if (inside) {
          this.hover.x = px;
          this.hover.y = py;
          this.hover.cx = cx;
          this.hover.cy = cy;
          this.syncReadouts();
        } else {
          this.syncReadouts(true);
        }
        if (!this.state.playing) this.render();
      });

      const finishDrag = (e) => {
        if (!this.drag.active) return;
        this.drag.active = false;
        try { this.canvas.releasePointerCapture(e.pointerId); } catch {}

        // Apply clicked/dragged wavepacket initial condition
        this.state.preset = 'wavepacket';
        this.state.x0 = this.drag.x0;
        this.state.y0 = this.drag.y0;
        if (this.drag.moved) {
          const scaleK = 34.0;
          this.state.kx = Math.max(-24, Math.min(24, (this.drag.x1 - this.drag.x0) * scaleK));
          this.state.ky = Math.max(-24, Math.min(24, (this.drag.y1 - this.drag.y0) * scaleK));
          if (this.dom.kx) {
            this.dom.kx.value = this.state.kx.toFixed(1);
            this.dom.kxVal.textContent = this.state.kx.toFixed(1);
          }
          if (this.dom.ky) {
            this.dom.ky.value = this.state.ky.toFixed(1);
            this.dom.kyVal.textContent = this.state.ky.toFixed(1);
          }
        }
        this.state.t = 0;

        // Sync preset highlight
        this.dom.presetBtns.forEach(b => b.classList.toggle('on', b.dataset.simPreset === 'wavepacket'));
        if (this.dom.presetDesc) this.dom.presetDesc.textContent = PRESETS.wavepacket.desc;
        if (this.dom.wpControls) this.dom.wpControls.classList.remove('is-muted');

        this.rebuildState();
        this.evaluateField();
        this.initParticles();
        this.syncReadouts();
        this.render();
      };

      this.canvas.addEventListener('pointerup', finishDrag);
      this.canvas.addEventListener('pointercancel', finishDrag);
      this.canvas.addEventListener('pointerleave', () => {
        if (!this.drag.active) {
          this.hover.active = false;
          this.syncReadouts(true);
          if (!this.state.playing) this.render();
        }
      });
    }

    setupResizeObserver() {
      this.ro = new ResizeObserver(() => {
        if (!this.activeView) return;
        this.updatePlotLayout();
        this.render();
      });
      this.ro.observe(this.stage);
    }

    // ------------------------------------------------------------------------
    // View activation / Animation loop
    // ------------------------------------------------------------------------
    setActive(on) {
      this.activeView = Boolean(on);
      if (this.activeView) {
        this.updatePlotLayout();
        this.evaluateField();
        this.syncReadouts(true);
        this.render();
        if (!this.rafId) {
          this.lastFrameTime = performance.now();
          this.rafId = requestAnimationFrame(this.loop.bind(this));
        }
      } else if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    }

    loop(now) {
      if (!this.activeView) {
        this.rafId = 0;
        return;
      }
      const dtReal = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;

      if (this.state.playing) {
        // Physical time step (dimensionless units, scaled for visual clarity)
        const dtPhys = dtReal * 0.036 * this.state.speed;
        this.state.t += dtPhys;
        this.evaluateField();
        this.stepParticles(dtPhys);
        this.render();

        this.uiSyncAccum += dtReal;
        if (this.uiSyncAccum >= 0.05) {
          this.uiSyncAccum = 0;
          this.syncReadouts();
        }
      }
      this.rafId = requestAnimationFrame(this.loop.bind(this));
    }
  }

  // Expose initializer on window for index.html router integration
  let instance = null;
  window.GnomonSim = {
    mount() {
      const root = document.getElementById('page-sim');
      if (!root) return null;
      if (!instance) instance = new QuantumWellSimulator(root);
      return instance;
    },
    setActive(on) {
      if (on && !instance) this.mount();
      if (instance) instance.setActive(on);
    }
  };
})();
