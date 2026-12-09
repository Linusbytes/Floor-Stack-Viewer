import { formatCsv, parseCsv, sniffDelimiter } from './csv.ts';
import { readXlsx, writeXlsx } from './xlsx.ts';

export const FIELDS = ['id', 'level', 'x', 'y', 'service', 'direction', 'stack', 'include'] as const;
export type Field = (typeof FIELDS)[number];

const HEADERS: Record<Field, string> = {
  id: 'ID',
  level: 'Level',
  x: 'X',
  y: 'Y',
  service: 'Service',
  direction: 'Direction',
  stack: 'Stack ID',
  include: 'Include',
};

const ALIASES: Record<Field, string[]> = {
  id: ['id', 'riserid', 'riser', 'ref', 'reference'],
  level: ['level', 'floor', 'storey', 'lvl'],
  x: ['x', 'xpx', 'xcoord'],
  y: ['y', 'ypx', 'ycoord'],
  service: ['service', 'system', 'services'],
  direction: ['direction', 'dir'],
  stack: ['stackid', 'stack', 'riserstack'],
  include: ['include', 'includeyn', 'incl', 'included'],
};

const canon = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface Row {
  key: number;
  cells: string[];
}

export interface Dirs {
  up: boolean;
  down: boolean;
  in: boolean;
  out: boolean;
}

export class Register {
  columns: string[] = [];
  rows: Row[] = [];
  col = {} as Record<Field, number>;
  delimiter = ',';
  nextKey = 1;

  static fromTable(table: string[][], delimiter = ','): Register {
    const reg = new Register();
    reg.delimiter = delimiter;
    reg.columns = table.length ? [...table[0]] : [];
    const norm = reg.columns.map(canon);
    for (const f of FIELDS) {
      let idx = -1;
      for (const alias of ALIASES[f]) {
        idx = norm.indexOf(alias);
        if (idx >= 0) break;
      }
      if (idx < 0) {
        idx = reg.columns.length;
        reg.columns.push(HEADERS[f]);
        norm.push(canon(HEADERS[f]));
      }
      reg.col[f] = idx;
    }
    for (let i = 1; i < table.length; i++) {
      const cells = [...table[i]];
      while (cells.length < reg.columns.length) cells.push('');
      while (reg.columns.length < cells.length) {
        reg.columns.push('');
        for (const r of reg.rows) r.cells.push('');
      }
      reg.rows.push({ key: reg.nextKey++, cells });
    }
    return reg;
  }

  static fromCsv(text: string): Register {
    const delim = sniffDelimiter(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return Register.fromTable(parseCsv(text, delim), delim);
  }

  static fromXlsx(bytes: Uint8Array): Register {
    return Register.fromTable(readXlsx(bytes));
  }

  toTable(): string[][] {
    return [this.columns, ...this.rows.map((r) => r.cells)];
  }

  toCsv(): string {
    return formatCsv(this.toTable(), this.delimiter);
  }

  toXlsx(): Uint8Array {
    return writeXlsx(this.toTable());
  }

  get(row: Row, field: Field): string {
    return row.cells[this.col[field]] ?? '';
  }

  set(row: Row, field: Field, value: string): void {
    row.cells[this.col[field]] = value;
  }

  byKey(key: number | null): Row | undefined {
    return key == null ? undefined : this.rows.find((r) => r.key === key);
  }

  add(init: Partial<Record<Field, string>>): Row {
    const cells = this.columns.map(() => '');
    const row: Row = { key: this.nextKey++, cells };
    for (const f of FIELDS) if (init[f] != null) this.set(row, f, init[f]!);
    this.rows.push(row);
    return row;
  }

  remove(key: number): void {
    this.rows = this.rows.filter((r) => r.key !== key);
  }

  nextId(prefix = 'R-'): string {
    const taken = new Set(this.rows.map((r) => this.get(r, 'id')));
    for (let n = this.rows.length + 1; ; n++) {
      const id = prefix + String(n).padStart(3, '0');
      if (!taken.has(id)) return id;
    }
  }

  snapshot(): string {
    return JSON.stringify({ columns: this.columns, rows: this.rows, nextKey: this.nextKey });
  }

  restore(snap: string): void {
    const s = JSON.parse(snap);
    this.columns = s.columns;
    this.rows = s.rows;
    this.nextKey = s.nextKey;
  }
}

export function parseInclude(s: string): boolean {
  const t = s.trim().toLowerCase();
  return t === '' || t === 'y' || t === 'yes' || t === 'true' || t === '1';
}

export function parseDirection(s: string): Dirs {
  const tokens = s.toLowerCase().split(/[^a-z]+/);
  const has = (...words: string[]) => tokens.some((t) => words.includes(t));
  return {
    up: has('up', 'u', 'rise', 'rises'),
    down: has('down', 'dn', 'd', 'drop', 'drops'),
    in: has('in', 'i', 'inlet'),
    out: has('out', 'o', 'outlet'),
  };
}
