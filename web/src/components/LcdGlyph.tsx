import { LCD_GLYPH_PATHS, type LcdGlyphName } from "./lcdGlyphPaths";

export type { LcdGlyphName };

export function LcdGlyph({ name }: { name: LcdGlyphName }) {
  return (
    <g data-lcd-glyph="" fill="currentColor" stroke="none">
      {LCD_GLYPH_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
}
