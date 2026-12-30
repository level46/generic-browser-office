/**
 * The printer and material settings of the slicer: the Monoprice Cadet (a rebadged Weedo Tina 2:
 * 100 × 100 × 105 mm, 0.4 mm nozzle, 1.75 mm filament, Marlin, auto bed levelling with G29), the
 * material presets, and the settings kept on this device (localStorage).
 */
import { txt } from '../../../shared/lang.js';


export const PRINTER = {
  name: 'Monoprice Cadet',
  bed: [100, 100], // origin front left
  height: 105,
  nozzle: 0.4,
  filament: 1.75,
  heatedBed: false,
  // After heating (the slicer puts M104/M109 in front): home, level, prime line along the front.
  start: [
    'G28 Z',
    'G28 X Y ; Home',
    'G1 X55 Y55 F1000',
    'G1 Z10 F200',
    'G29 ; Auto bed levelling',
    'G1 Z15 F100',
    'M107 ; Fan off',
    'G90 ; Absolute positioning',
    'M82 ; Extruder absolute',
    'G92 E0',
    'G1 X90 Y6 Z0.27 F2000',
    'G1 X20 Y6 Z0.27 E15 F1000 ; Prime line',
    'G92 E0',
    'M203 Z5',
  ].join('\n'),
  end: [
    'M104 S0 ; Nozzle off',
    'M140 S0',
    'M107 ; Fan off',
    'G91',
    'G1 E-1 F300',
    'G90',
    'G1 Z105 F300',
    'G28 X0 Y0',
    'G1 Y90 F1000 ; Present the print',
    'M203 Z30',
    'M84 ; Motors off',
  ].join('\n'),
};

/** Material presets: temperatures (°C), fan (%), speeds (mm/s), retraction (mm, mm/s). */
export const MATERIALS = {
  pla: { name: 'PLA', temp: 205, bed: 0, fan: 100, retract: 1.5, retractSpeed: 30, flow: 100, density: 1.24, speed: 40 },
  plaplus: { name: 'PLA+', temp: 215, bed: 0, fan: 100, retract: 1.5, retractSpeed: 30, flow: 100, density: 1.24, speed: 40 },
  petg: { name: 'PETG', temp: 235, bed: 0, fan: 40, retract: 1.0, retractSpeed: 25, flow: 100, density: 1.27, speed: 30 },
};

export const QUALITIES = [
  [0.12, txt('0,12 mm – fein')],
  [0.16, txt('0,16 mm – gut')],
  [0.2, txt('0,2 mm – normal')],
  [0.28, txt('0,28 mm – schnell')],
];

export const DEFAULTS = {
  material: 'pla',
  materials: structuredClone(MATERIALS),
  layer: 0.2,
  firstLayer: 0.2,
  walls: 2,
  shell: 0.8, // top and bottom thickness, mm
  infill: 20, // %
  support: 'none', // none | bed | everywhere
  supportAngle: 50, // degrees from vertical
  adhesion: 'skirt', // skirt | brim | raft | none
  flat: true, // largest flat face on the bed
  scale: 100, // %
  firstLayerSpeed: 15,
  travelSpeed: 100,
  minLayerTime: 8,
  start: PRINTER.start,
  end: PRINTER.end,
};

const KEY = 'gbof.slicer.v1';

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const s = { ...structuredClone(DEFAULTS), ...saved };
    s.materials = { ...structuredClone(MATERIALS), ...(saved.materials || {}) };
    for (const k of Object.keys(MATERIALS)) s.materials[k] = { ...MATERIALS[k], ...s.materials[k] };
    if (!s.materials[s.material]) s.material = 'pla';
    return s;
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

/** Everything the slicer needs, from the settings shown in the dialog. */
export function sliceOptions(s) {
  const m = s.materials[s.material];
  const v = m.speed;
  return {
    bed: PRINTER.bed, height: PRINTER.height, nozzle: PRINTER.nozzle, filament: PRINTER.filament,
    layer: s.layer, firstLayer: s.firstLayer, walls: s.walls, shell: s.shell, infill: s.infill,
    support: s.support, supportAngle: s.supportAngle, adhesion: s.adhesion, flat: s.flat, scale: s.scale,
    temp: m.temp, bedTemp: m.bed, fan: m.fan, retract: m.retract, retractSpeed: m.retractSpeed, flow: m.flow, density: m.density,
    speeds: { outer: Math.round(v * 0.6), inner: v, skin: Math.round(v * 0.75), infill: Math.round(v * 1.2), support: v, skirt: Math.round(v * 0.75), first: s.firstLayerSpeed, travel: s.travelSpeed },
    minLayerTime: s.minLayerTime, start: s.start, end: s.end, material: m.name, printer: PRINTER.name,
  };
}
