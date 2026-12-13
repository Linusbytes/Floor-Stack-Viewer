// Ribbon icons. Lucide (ISC licence, https://lucide.dev) for the general glyphs, tinted by family
// so a tool can be found by colour (design-spec.md §5.2); the markup tools keep the app's own
// drawings from markup/icons.ts. Only the icons named here are bundled.
import { ICONS as MARKUP_ICONS } from '../markup/icons.ts';

const raw = import.meta.glob(
  '/node_modules/lucide-static/icons/{hand,camera,search,zoom-in,zoom-out,maximize,layers,ghost,eye,eye-off,crosshair,git-compare,circle-dashed,square-split-horizontal,box,map-pin-plus,locate-fixed,folder-open,save,undo-2,redo-2,plus,upload,download,file-spreadsheet,rotate-ccw,rotate-cw,chevron-up,chevron-down,chevron-left,chevron-right,chevrons-up,arrow-up,arrow-down,history,bookmark,message-square,message-square-text,map,badge-info,clipboard-list,keyboard,sun-moon,table,settings,x,list-filter,copy,trash-2,align-start-vertical,align-center-vertical,align-end-vertical,align-start-horizontal,align-center-horizontal,align-end-horizontal,align-horizontal-space-around,align-vertical-space-around,flip-horizontal,flip-vertical,bring-to-front,send-to-back,arrow-up-to-line,arrow-down-to-line,paintbrush,sliders-horizontal,scaling,files,droplet,pin,flag,file-down,file-up,square-stack,proportions,lock,pipette,minus,swatch-book,graduation-cap,columns-2,arrow-left-right,panel-right}.svg',
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

const lucide: Record<string, string> = {};
for (const [path, svg] of Object.entries(raw)) {
  lucide[path.slice(path.lastIndexOf('/') + 1, -4)] = svg
    .slice(svg.indexOf('<svg'))
    .replace(/\s+class="[^"]*"/, '')
    .replace(/\s+width="24"\s+height="24"/, '')
    .replace(/\s*\n\s*/g, ' ');
}

const own = (body: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const OWN: Record<string, string> = {
  /** app mark: three stacked floors */
  mark: `<svg viewBox="0 0 24 24"><path d="M2 8l10-5 10 5-10 5z" fill="currentColor"/><path d="M2 12.5l10 5 10-5M2 17l10 5 10-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  /** actual size */
  one: own('<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M8 9.5V15M16 9.5V15" /><circle cx="12" cy="10.5" r=".6" fill="currentColor"/><circle cx="12" cy="14" r=".6" fill="currentColor"/>'),
  /** line weights */
  weights: `<svg viewBox="0 0 24 24" stroke="currentColor" fill="none"><path d="M3 6h18" stroke-width="4"/><path d="M3 12.5h18" stroke-width="2.2"/><path d="M3 18.5h18" stroke-width="1"/></svg>`,
  caret: `<svg viewBox="0 0 8 8" class="caret"><path d="M1 2.5h6L4 6z" fill="currentColor"/></svg>`,
  /** depth window: floors above / below the focus floor */
  above: own('<path d="M4 6h16M4 11h16" /><path d="M3 17h18" stroke-width="3.5"/>'),
  below: own('<path d="M3 7h18" stroke-width="3.5"/><path d="M4 13h16M4 18h16"/>'),
};

/** Icon families (colour = kind of tool). */
export type Fam = 'k' | 'nav' | 'note' | 'shape' | 'measure' | 'manage' | 'arrange' | 'bad' | 'brand';

/** HTML of an icon. Names: Lucide, the shell's own, then the markup tools' drawings. */
export function icon(name: string, fam: Fam = 'k'): string {
  const svg = lucide[name] ?? OWN[name] ?? MARKUP_ICONS[name] ?? '';
  return `<span class="ic f-${fam}" aria-hidden="true">${svg}</span>`;
}
