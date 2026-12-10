export type Pt = [number, number];

export interface SheetSet {
  id: string;
  name: string;
  scale?: number;
}

export interface SheetInfo {
  id: string;
  level: string;
  set: string;
  source: string;
  width: number;
  height: number;
  tileSize: number;
  overlap: number;
  format: string;
  maxLevel: number;
  tiles: string;
  pdf?: string;
  page?: number;
  /** drawing revision, from project.config.json (shown in snapshot stamps) */
  rev?: string;
  /** added in this browser (local/localsheets.ts): drawn from the file itself, not from prebuilt tiles */
  local?: 'pdf' | 'image';
  /** drawing scale written on the sheet (1:n), when known */
  drawingScale?: number;
}

export interface Project {
  name: string;
  dpi: number;
  levels: string[];
  sets: SheetSet[];
  defaultSets: string[];
  sheets: SheetInfo[];
}

export interface AutoEvidence {
  method: string;
  lines: number;
  nextBest: number;
  spreadPx: number;
  /** the sheet it was matched against */
  against?: string;
}

export interface SheetAlign {
  scale: number;
  rotation: number;
  tx: number;
  ty: number;
  points?: (Pt | null)[];
  auto?: AutoEvidence;
}

export interface AlignmentFile {
  version: number;
  units: string;
  reference: string | null;
  generatedBy?: string;
  sheets: Record<string, SheetAlign>;
}
