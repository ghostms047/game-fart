import type { EngineDetection, EngineId } from '@game-fart/shared';

export interface EngineHeuristicInput {
  /** Every absolute resource URL in the graph. */
  urls: readonly string[];
  /** Lower-cased text samples from HTML and JavaScript files. */
  texts: readonly string[];
  /** True when the page contains a canvas element. */
  hasCanvas?: boolean;
}

interface Signal {
  pattern: RegExp;
  evidence: string;
}

interface EngineRule {
  id: EngineId;
  label: string;
  /** Engine API signatures. One is strong evidence. */
  api: Signal[];
  /** File name patterns. They suggest an engine but are not proof. */
  files: Signal[];
  /** Generic hints. Two are needed without an API signature. */
  hints: Signal[];
}

const RULES: EngineRule[] = [
  {
    id: 'unity',
    label: 'Unity WebGL',
    api: [
      { pattern: /createunityinstance|unityinstance/, evidence: 'Unity loader API' },
      { pattern: /unityloader\.js/, evidence: 'UnityLoader script' },
    ],
    files: [
      { pattern: /\.unityweb(\?|$)/, evidence: 'Unity .unityweb asset' },
      { pattern: /build\/[^/]+\.framework\.js$/, evidence: 'Unity framework build file' },
    ],
    hints: [
      { pattern: /\.data(\?|$)/, evidence: 'Unity .data file' },
      { pattern: /\/build\/[^/]+\.wasm(\?|$)/, evidence: 'Unity WebAssembly build' },
    ],
  },
  {
    id: 'godot',
    label: 'Godot HTML5',
    api: [{ pattern: /engine\.startgame|godotengine/, evidence: 'Godot engine entry' }],
    files: [
      { pattern: /\.pck(\?|$)/, evidence: 'Godot .pck package' },
      { pattern: /godot\.js/, evidence: 'Godot engine script' },
    ],
    hints: [
      { pattern: /\.wasm(\?|$)/, evidence: 'WebAssembly module' },
      { pattern: /\.import(\?|$)/, evidence: 'Godot import file' },
    ],
  },
  {
    id: 'construct',
    label: 'Construct',
    api: [{ pattern: /cr_createruntime/, evidence: 'Construct runtime API' }],
    files: [
      { pattern: /c2runtime\.js|c3runtime\.js/, evidence: 'Construct runtime file' },
      { pattern: /\.c3p(\?|$)/, evidence: 'Construct project file' },
    ],
    hints: [{ pattern: /construct ?3|scirra/, evidence: 'Construct export marker' }],
  },
  {
    id: 'gamemaker',
    label: 'GameMaker HTML5',
    api: [{ pattern: /game maker|gamemaker studio|yoyogames/, evidence: 'GameMaker runtime marker' }],
    files: [{ pattern: /html5game\/[^/]+\.js/, evidence: 'GameMaker html5game folder' }],
    hints: [{ pattern: /\.yy(\?|$)/, evidence: 'GameMaker project file' }],
  },
  {
    id: 'phaser',
    label: 'Phaser',
    api: [{ pattern: /new phaser\.game|phaser\.auto/, evidence: 'Phaser game bootstrap' }],
    files: [{ pattern: /phaser(\.min)?\.js/, evidence: 'Phaser script' }],
    hints: [{ pattern: /phaser/, evidence: 'Phaser reference' }],
  },
  {
    id: 'pixijs',
    label: 'PixiJS',
    api: [
      { pattern: /new pixi\.application|pixi\.autodetectrenderer/, evidence: 'PixiJS application bootstrap' },
    ],
    files: [{ pattern: /pixi(\.min)?\.js/, evidence: 'PixiJS script' }],
    hints: [{ pattern: /pixi/, evidence: 'PixiJS reference' }],
  },
  {
    id: 'threejs',
    label: 'Three.js',
    api: [{ pattern: /three\.webglrenderer|new three\.scene/, evidence: 'Three.js scene setup' }],
    files: [{ pattern: /three(\.module|\.min)?\.js/, evidence: 'Three.js script' }],
    hints: [{ pattern: /three\./, evidence: 'Three.js reference' }],
  },
  {
    id: 'babylonjs',
    label: 'Babylon.js',
    api: [{ pattern: /babylon\.engine/, evidence: 'Babylon.js engine setup' }],
    files: [{ pattern: /babylon(\.min)?\.js/, evidence: 'Babylon.js script' }],
    hints: [{ pattern: /babylon/, evidence: 'Babylon.js reference' }],
  },
  {
    id: 'playcanvas',
    label: 'PlayCanvas',
    api: [{ pattern: /pc\.application|new pc\.applicationbase/, evidence: 'PlayCanvas application' }],
    files: [{ pattern: /playcanvas(\.min)?\.js/, evidence: 'PlayCanvas script' }],
    hints: [{ pattern: /playcanvas/, evidence: 'PlayCanvas reference' }],
  },
];

function matches(signals: readonly Signal[], haystacks: readonly string[]): string[] {
  const found: string[] = [];
  for (const signal of signals) {
    if (haystacks.some((value) => signal.pattern.test(value))) found.push(signal.evidence);
  }
  return found;
}

/**
 * Guess the engine. A file name alone gives medium confidence at most; a
 * runtime API signature is needed for high confidence.
 */
export function detectEngine(input: EngineHeuristicInput): EngineDetection {
  const haystacks = [...input.urls, ...input.texts].map((value) => value.toLowerCase());
  let best: EngineDetection | null = null;
  let bestScore = 0;

  for (const rule of RULES) {
    const api = matches(rule.api, haystacks);
    const files = matches(rule.files, haystacks);
    const hints = matches(rule.hints, haystacks);
    if (api.length === 0 && files.length === 0 && hints.length < 2) continue;
    const score = api.length * 3 + files.length * 2 + hints.length;
    if (score < bestScore) continue;
    const confidence = api.length > 0 ? 'high' : files.length > 0 ? 'medium' : 'low';
    bestScore = score;
    best = {
      id: rule.id,
      label: rule.label,
      confidence,
      evidence: [...new Set([...api, ...files, ...hints])].slice(0, 6),
    };
  }

  if (best) return best;

  const hasWasm = haystacks.some((value) => /\.wasm(\?|$)/.test(value));
  const hasWebgl = haystacks.some((value) => /getcontext\(["']webgl|webglcontext/.test(value));
  const hasCanvas = input.hasCanvas === true || haystacks.some((value) => /getcontext\(["']2d/.test(value));
  if (hasWebgl) {
    return {
      id: 'custom-webgl',
      label: 'Custom WebGL',
      confidence: hasCanvas ? 'medium' : 'low',
      evidence: ['WebGL context use'],
    };
  }
  if (hasWasm) {
    return { id: 'custom-wasm', label: 'Custom WebAssembly', confidence: 'medium', evidence: ['WebAssembly module in the graph'] };
  }
  if (hasCanvas) {
    return { id: 'custom-canvas', label: 'Custom Canvas', confidence: 'low', evidence: ['Canvas drawing with no known engine'] };
  }
  if (haystacks.length > 0) {
    return { id: 'html5', label: 'HTML5 / JavaScript', confidence: 'low', evidence: ['Scripts found, no known engine marker'] };
  }
  return { id: 'unknown', label: 'Unknown', confidence: 'low', evidence: [] };
}
