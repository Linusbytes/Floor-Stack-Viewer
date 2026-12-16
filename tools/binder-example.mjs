// Synthetic test drawing. Run "node tools/binder-example.mjs" to produce the preview.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFDocument, StandardFonts, concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';

// Each pair of partition lines is measured from the left edge of the paper, in mm.
const floors = [
  ['Reception', [122, 207], [142, 230], 'Welcome hall', 'Exhibition', 'Café', 'Concierge', 'Mail room', 'Catering'],
  ['Learning centre', [151, 226], [112, 191], 'Lecture hall', 'Tutors', 'Seminar 1', 'Resource room', 'Seminar 2', 'Classroom'],
  ['Project offices', [132, 222], [132, 222], 'Studio A', 'Studio B', 'Meeting 1', 'Studio C', 'Workroom', 'Meeting 2'],
  ['Client suites', [111, 215], [127, 203], 'Breakout', 'Gallery', 'Lounge', 'Meeting 3', 'Meeting 4', 'Client suite'],
  ['Materials lab', [138, 209], [116, 218], 'Sample library', 'Storage', 'Planning', 'Records', 'Workshop', 'Materials'],
  ['Design studio', [152, 221], [149, 228], 'Design team', 'Print room', 'Meeting 5', 'Model shop', 'Quiet room', 'Studio D'],
  ['Operations', [119, 196], [137, 218], 'Help desk', 'IT support', 'Operations', 'Facilities', 'Dispatch', 'Stores'],
  ['Administration', [131, 231], [109, 206], 'Finance', 'Accounts', 'Meeting 6', 'Archive', 'People team', 'Payroll'],
  ['Conference centre', [115, 222], [142, 222], 'Lobby', 'Boardroom', 'Meeting 7', 'Workshop', 'Media room', 'Pantry'],
  ['Staff lounge', [145, 214], [119, 185], 'Dining hall', 'Servery', 'Kitchen', 'Reading room', 'Games', 'Club lounge'],
];

const mm = 72 / 25.4;
const navy = rgb(.08, .19, .27);
const slate = rgb(.32, .43, .50);
const pale = rgb(.75, .82, .85);
const white = rgb(1, 1, 1);
const amber = rgb(.77, .30, .07);
const teal = rgb(.01, .44, .45);
const mist = rgb(.89, .96, .95);

function drawFloor(pdf, regular, bold, level) {
  const [name, north, south, ...rooms] = floors[level - 1];
  const num = String(level).padStart(2, '0');
  const large = level === 10;
  const rotated = level === 7;
  const width = large ? 450 : 420;
  const height = large ? 320 : 297;
  const page = pdf.addPage((rotated ? [height, width] : [width, height]).map((n) => n * mm));
  if (rotated) page.setRotation(degrees(90));
  // Keep the same physical scale and orientation across A3, rotated A3 and SRA3.
  page.pushOperators(pushGraphicsState(), rotated
    ? concatTransformationMatrix(0, mm, -mm, 0, 297 * mm, 0)
    : concatTransformationMatrix(mm, 0, 0, mm, (width - 420) * mm / 2, (height - 297) * mm / 2));
  const point = (x, y) => ({ x, y: 297 - y });
  function text(x, y, label, size = 3, color = navy, font = regular, centre = false) {
    const offset = centre ? font.widthOfTextAtSize(label, size) / 2 : 0;
    page.drawText(label, { ...point(x - offset, y), size, color, font });
  }
  function line(x, y, x2, y2, color = navy, thickness = .3, dashArray) {
    page.drawLine({ start: point(x, y), end: point(x2, y2), thickness, color, dashArray });
  }
  function box(x, y, w, h, color, borderColor, borderWidth = .3) {
    page.drawRectangle({ ...point(x, y + h), width: w, height: h, color, borderColor, borderWidth: borderColor ? borderWidth : 0 });
  }
  function circle(x, y, r, borderColor) {
    page.drawCircle({ ...point(x, y), size: r, borderColor, borderWidth: .3 });
  }
  function outlet(x, y) {
    box(x - 3, y - 3, 6, 6, mist, teal, .5);
    box(x - 2, y - 2, 4, 4, undefined, teal);
    line(x - 3, y - 3, x + 3, y + 3, teal);
    line(x + 3, y - 3, x - 3, y + 3, teal);
  }
  function arrow(x, y, angle) {
    const dx = Math.cos(angle), dy = Math.sin(angle);
    line(x - 4 * dx, y - 4 * dy, x + 4 * dx, y + 4 * dy, teal, .5);
    for (const side of [-1, 1]) line(x + 4 * dx, y + 4 * dy, x + 2 * dx + side * dy, y + 2 * dy - side * dx, teal, .5);
  }

  if (large) {
    for (const x of [0, 420]) for (const y of [0, 297]) {
      line(x, y + (y ? 2 : -2), x, y + (y ? 7 : -7), slate, .2);
      line(x + (x ? 2 : -2), y, x + (x ? 7 : -7), y, slate, .2);
    }
  }
  // Title strip and sheet position.
  box(10, 10, 400, 277, undefined, navy, .45);
  box(10, 10, 2.6, 30, teal);
  line(10, 40, 410, 40, navy, .45);
  line(328, 10, 328, 287, navy, .45);
  text(20, 20, 'EAST BANK    /    STUDIO HOUSE', 3.5, teal, bold);
  text(20, 33, 'Level ' + level + '   /   Supply air plan', 8.6, navy, bold);
  text(236, 22, 'SHEET  ' + num + '  /  10', 3.2, slate, bold);
  for (let i = 1; i <= 10; i++) box(230 + i * 6, 27, 4.6, 3.4, i === level ? teal : pale);
  text(311, 19, 'N', 3.6, navy, bold, true);
  line(311, 21, 311, 34, navy, .45);
  for (const x of [307, 315]) {
    line(x, 32, 311, 21, navy, .45);
    line(x, 32, 311, 30, navy, .45);
  }
  text(336, 20, 'MECHANICAL', 3.2, slate, bold);
  text(336, 33, 'M-1' + num, 9, navy, bold);
  text(385, 32, 'REV  01', 3.2, teal, bold);

  // Fixed structural grid and dimension strings, shared by all ten levels.
  const grid = [42, 132, 222, 302];
  for (const [i, x] of grid.entries()) {
    line(x, 51, x, 235, pale, .22, [4, 1, 1, 1]);
    circle(x, 240, 4.5, slate);
    text(x, 241.2, String(i + 1), 3.6, slate, bold, true);
    for (const y of [54, 67]) line(x - 1.6, y + 1.6, x + 1.6, y - 1.6, slate);
    if (i) text((x + grid[i - 1]) / 2, 64, i === 3 ? '8 000' : '9 000', 3.5, slate, regular, true);
  }
  line(42, 54, 302, 54, slate, .2);
  line(42, 67, 302, 67, slate, .2);
  text(172, 51, '26 000', 3.5, slate, bold, true);
  line(30, 86, 30, 226, slate, .2);
  for (const [i, y] of [86, 156, 226].entries()) {
    line(26, y, 312, y, pale, .22, [4, 1, 1, 1]);
    line(28.4, y + 1.6, 31.6, y - 1.6, slate);
    circle(317, y, 4.5, slate);
    text(317, y + 1.2, 'ABC'[i], 3.6, slate, bold, true);
  }
  for (const y of [121, 191]) text(21, y, '7 000', 3.4, slate, regular, true);
  box(42, 86, 260, 140, undefined, navy, 1.5);
  for (const y of [86, 226]) {
    for (const x of grid) box(x - 2, y - 2, 4, 4, navy);
    for (let i = 1; i < grid.length; i++) {
      const bay = (grid[i] - grid[i - 1]) / 3;
      for (let j = 0; j < 3; j++) {
        const x = grid[i - 1] + bay * j + 4;
        box(x, y - .75, bay - 8, 1.5, white, slate, .2);
        line(x, y, x + bay - 8, y, slate, .2);
      }
    }
  }

  // The two wings have independent partitions, room identifiers and duct drops.
  for (const [wing, partitions] of [north, south].entries()) {
    const side = wing ? 1 : -1, wall = 156 + side * 11, cy = 156 + side * 38;
    const xs = [42, ...partitions, 302];
    for (const x of partitions) line(x, wall, x, 156 + side * 69, navy, .85);
    for (let i = 0; i < 3; i++) {
      const a = xs[i], b = xs[i + 1], door = b - 18, id = 3 * wing + i;
      const cx = Math.max(87, (a + b) / 2);
      const baseline = wing ? 218 : 96;
      text(a + 4, baseline, num + '.' + (id + 1), 3, slate, bold);
      text(a + 15, baseline, rooms[id], 3.7, navy, bold);
      line(a, wall, door, wall, navy, .85);
      line(door + 10, wall, b, wall, navy, .85);
      line(door, wall, door, wall + side * 10, slate, .45);
      page.drawSvgPath('M 0 ' + side * 10 + ' Q 10 ' + side * 10 + ' 10 0',
        { ...point(door, wall), borderColor: slate, borderWidth: .24 });
      for (const x of [a + 13, b - 13]) {
        box(x - 6, cy - 10, 12, 20, undefined, pale);
        line(x - 6, cy, x + 6, cy, pale);
        for (const y of [cy - 5, cy + 5]) box(x + (x < cx ? 7 : -11), y - 2.5, 4, 5, undefined, pale);
      }
      box(cx - 1.5, Math.min(cy, 156), 3, 38, mist, teal, .4);
      arrow(cx, 156 + side * 22, side * Math.PI / 2);
      outlet(cx, cy);
    }
  }
  box(48, 149, 28, 14, mist, teal, .55);
  text(62, 157.3, 'FCU-' + num, 3.9, teal, bold, true);
  box(76, 153, 201, 6, mist, teal, .5);
  for (const x of [120, 213]) arrow(x, 156, 0);
  text(113, 151, '600 x 300', 3, teal, bold);
  text(205, 164, '600 x 300', 3, teal, bold);

  // Drawing key and an empty sign-off panel for checking page-specific markups.
  box(328.3, 40.3, 81.4, 26, mist);
  text(336, 50, 'L' + level + '    /    FUNCTION', 3, teal, bold);
  text(336, 60, name, 5.4, teal, bold);
  text(336, 80, 'SYMBOLS', 3.3, slate, bold);
  outlet(342, 93);
  box(336, 106, 12, 3.6, mist, teal, .4);
  arrow(342, 123, 0);
  for (const [i, label] of ['Ceiling diffuser', 'Supply duct', 'Airflow direction'].entries()) text(355, 94 + 15 * i, label, 3.6);
  line(336, 135, 402, 135, pale);
  text(336, 148, 'EQUIPMENT', 3.3, slate, bold);
  for (const [i, label] of ['Fan coil', 'Diffuser', 'Quantity'].entries()) {
    text(336, 161 + 11 * i, label, 3.5, slate);
    text(372, 161 + 11 * i, ['FCU-' + num, '600 x 600', '06'][i], 3.5, navy, bold);
  }
  line(336, 194, 402, 194, pale);
  text(336, 207, 'REVIEW NOTES', 3.3, slate, bold);
  box(336, 214, 66, 30, undefined, pale);
  line(10, 253, 410, 253, navy, .45);
  text(20, 267, 'TRAINING DRAWING', 3.6, amber, bold);
  text(20, 278, 'Illustrative layout only. All dimensions in millimetres.', 3.4);
  text(237, 266, 'SCALE 1:100', 3.4, slate, bold);
  for (let i = 0; i < 5; i++) box(237 + 10 * i, 272, 10, 2.6, i % 2 ? white : navy, navy);
  for (const n of [0, 1, 2, 5]) text(237 + 10 * n, 280, n === 5 ? '5 m' : String(n), 3, slate, regular, true);
  text(336, 267, 'ISSUE', 3.3, slate, bold);
  text(336, 278, 'For coordination review', 4, navy, bold);
  page.pushOperators(popGraphicsState());
}

/** @returns {Promise<Uint8Array>} A reproducible, unannotated ten-page PDF for binder tests. */
export async function makeTrainingBinder() {
  const pdf = await PDFDocument.create();
  const date = new Date('2026-01-01T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  pdf.setTitle('East Bank / Studio House - Supply air plans');
  pdf.setSubject('Synthetic training drawings for Floor Stack Viewer');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let level = 1; level <= floors.length; level++) drawFloor(pdf, regular, bold, level);
  return pdf.save();
}

/** A conventional annotated source, independent of the binder export under test. */
export async function makeReviewedBinder() {
  const { exportAnnotatedPdf } = await import('../src/markup/pdfio.ts');
  const { toolDefaults } = await import('../src/markup/model.ts');
  const review = [
    [1, 'Welcome hall', 'Align the diffuser with the\nreception counter.'],
    [3, 'Studio B', 'Check ceiling clearance\nabove the north desks.'],
    [5, 'Workshop', 'Keep the access panel\nclear of the partition.'],
    [7, 'Help desk', 'Move the diffuser away\nfrom the service hatch.'],
    [9, 'Boardroom', 'Check the branch against\nthe lighting layout.'],
  ];
  const dpi = 200;
  const px = dpi / 25.4;
  const date = '2026-01-02T08:00:00.000Z';
  let bytes = await makeTrainingBinder();
  for (const [page, room, message] of review) {
    const level = 'L' + page;
    const sheet = {
      id: 'M-' + (100 + page), level, page, dpi,
      align: [1, 0, 0, 1, 0, 0], fileName: 'Training review.pdf',
    };
    const note = {
      id: 'training-' + level, type: 'textbox', level, sheet: sheet.id,
      // Three millimetres inset from the printed review panel, in visible sheet coordinates.
      pts: [[339 * px, 217 * px], [399 * px, 241 * px]],
      text: level + '  /  ' + room + '\n' + message,
      style: { ...toolDefaults('textbox'), stroke: '#bd4b12', fill: '#fff4df', textColor: '#823208', fontSize: 12, width: 1 },
      author: 'Design review', subject: 'Coordination', created: date, modified: date, state: 'None', replies: [],
    };
    bytes = await exportAnnotatedPdf(bytes, sheet, [note], { page });
  }
  return bytes;
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const directory = resolve(dirname(script), '..', '..', 'Binder preview');
  await mkdir(directory, { recursive: true });
  for (const [name, create] of [['Training binder.pdf', makeTrainingBinder], ['Training review.pdf', makeReviewedBinder]]) {
    const output = resolve(directory, name);
    await writeFile(output, await create());
    console.log(output);
  }
}
