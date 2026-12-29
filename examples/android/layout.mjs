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
