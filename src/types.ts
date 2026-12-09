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
