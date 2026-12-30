// For this API 36 counter only. Measure visible light text, not its padded view.
// A 52 sp label occupies 104–105 rows here. Allow about 10% raster variation.
export const minimumCounterRows = 95;

export function counterRows(label, raw) {
  const bounds = label.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (!bounds) throw new Error('Missing counter geometry');
  const [left, top, right, bottom] = bounds.slice(1).map(Number);
  const width = 1280, height = 480;
  // Android 36 screencap without -p: width, height, pixel format, dataspace, pixels.
  if (raw.length !== 16 + width * height * 4 || raw.readUInt32LE(0) !== width ||
      raw.readUInt32LE(4) !== height || ![1, 2].includes(raw.readUInt32LE(8))) {
    throw new Error('Expected an RGBA or RGBX 1280 × 480 Android frame');
  }
  if (left >= right || top >= bottom || right > width || bottom > height) {
    throw new Error('Counter geometry outside the frame');
  }
  let rows = 0;
  for (let y = top; y < bottom; y++) {
    let count = 0;
    for (let x = left; x < right; x++) {
      const i = 16 + (y * width + x) * 4;
      if (raw[i] < 220 || raw[i + 1] < 220 || raw[i + 2] < 220) continue;
      if (++count === 4) {
        rows++;
        break;
      }
    }
  }
  if (!rows) throw new Error('Cannot locate light counter text on the sample background');
  return rows;
}

// Opt-in geometry check for the Android 36 emulator with horizontal system bars.
export function measureLayout(xml, windows) {
  function frame(pattern, description, text) {
    const match = text.match(pattern);
    if (!match) throw new Error('Cannot measure ' + description);
    const rect = match.slice(1).map(Number);
    if (rect[2] <= rect[0] || rect[3] <= rect[1]) throw new Error('Empty frame for ' + description);
    return rect;
  }
  function bar(type) {
    const source = windows.split('\n').find(line =>
      line.includes('type=' + type + ' ') && line.includes('visible=true'));
    return frame(/frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\]/, type, source ?? '');
  }
  const status = bar('statusBars');
  const navigation = bar('navigationBars');
  if (status[1] !== 0 || navigation[0] !== 0 || navigation[2] !== status[2] || navigation[1] <= status[3]) {
    throw new Error('Use an emulator with visible top and bottom system bars');
  }
  const nodes = xml.match(/<node\b[^>]*>/g) ?? [];
  function bounds(label) {
    const node = nodes.find(n => n.includes('package="dev.amw.counter"') && n.includes('text="' + label + '"'));
    return frame(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]/, label, node ?? '');
  }
  const title = bounds('AMW   /   COUNTER');
  const button = bounds('Add one');
  return { top: title[1] - status[3], bottom: navigation[1] - button[3], button };
}

export function checkLayout(xml, windows) {
  const { top, bottom } = measureLayout(xml, windows);
  const summary = `Title margin ${top} px, button margin ${bottom} px`;
  if (top < 0 || bottom < 0) throw new Error('System bar overlap. ' + summary);
  return summary;
}
