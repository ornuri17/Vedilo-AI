// A TrueType font built here, for tests of icon fonts: every lower-case letter, digit and the
// underscore is a glyph 0.6 em wide, and each given word is a ligature (`liga`, on by default) drawn
// as one glyph 1 em wide, the way an icon font draws "more_vert" as a single picture. No font file is
// copied from anywhere; the tables are the smallest set Chromium's font sanitizer takes.

const UNITS = 1000;
const LETTER_ADVANCE = 600;
const ICON_ADVANCE = 1000;
const CHARACTERS = "abcdefghijklmnopqrstuvwxyz0123456789_";

class Writer {
  private bytes: number[] = [];
  u8(value: number) { this.bytes.push(value & 0xff); return this; }
  u16(value: number) { return this.u8(value >> 8).u8(value); }
  i16(value: number) { return this.u16(value < 0 ? value + 0x10000 : value); }
  u32(value: number) { return this.u16(Math.floor(value / 0x10000)).u16(value & 0xffff); }
  tag(text: string) { for (const char of text) this.u8(char.charCodeAt(0)); return this; }
  raw(data: Buffer | number[]) { for (const byte of data) this.u8(byte); return this; }
  zeros(count: number) { for (let index = 0; index < count; index++) this.u8(0); return this; }
  get length() { return this.bytes.length; }
  buffer() { return Buffer.from(this.bytes); }
}

/** A glyph outline: one rectangle, so each glyph has ink. */
function rectangleGlyph(left: number, right: number, top: number): Buffer {
  const writer = new Writer().i16(1).i16(left).i16(0).i16(right).i16(top).u16(3).u16(0);
  for (let index = 0; index < 4; index++) writer.u8(0x01); // on curve, 16-bit deltas
  for (const dx of [left, right - left, 0, left - right]) writer.i16(dx);
  for (const dy of [0, 0, top, 0]) writer.i16(dy);
  return writer.buffer();
}

function searchFields(count: number, unit: number): [number, number, number] {
  let power = 1;
  let exponent = 0;
  while (power * 2 <= count) {
    power *= 2;
    exponent++;
  }
  return [power * unit, exponent, count * unit - power * unit];
}

function checksum(table: Buffer): number {
  const padded = Buffer.concat([table, Buffer.alloc((4 - (table.length % 4)) % 4)]);
  let sum = 0;
  for (let offset = 0; offset < padded.length; offset += 4) sum = (sum + padded.readUInt32BE(offset)) >>> 0;
  return sum;
}

/** The font as TrueType bytes, with `words` as ligatures of the characters a–z, 0–9 and _. */
export function ligatureFont(words: string[]): Buffer {
  for (const word of words) if (![...word].every((char) => CHARACTERS.includes(char)) || word.length < 2) throw new Error(`not a ligature word: ${word}`);
  const glyphOf = new Map([...CHARACTERS].map((char, index) => [char, index + 1]));
  const iconGlyph = (index: number) => CHARACTERS.length + 1 + index;
  const numGlyphs = CHARACTERS.length + 1 + words.length;
  const advances = [LETTER_ADVANCE, ...[...CHARACTERS].map(() => LETTER_ADVANCE), ...words.map(() => ICON_ADVANCE)];

  // glyf and loca (short offsets: every glyph has an even length).
  const glyphs = advances.map((advance, index) => (index === 0 ? Buffer.alloc(0) : rectangleGlyph(50, advance - 50, 700)));
  const glyf = new Writer();
  const loca = new Writer();
  for (const glyph of glyphs) {
    loca.u16(glyf.length / 2);
    glyf.raw(glyph);
  }
  loca.u16(glyf.length / 2);

  const head = new Writer()
    .u32(0x00010000).u32(0x00010000).u32(0).u32(0x5f0f3cf5).u16(0x000b).u16(UNITS)
    .zeros(16)
    .i16(0).i16(0).i16(ICON_ADVANCE).i16(700)
    .u16(0).u16(8).i16(2).i16(0).i16(0);
  const hhea = new Writer()
    .u32(0x00010000).i16(800).i16(-200).i16(0).u16(ICON_ADVANCE).i16(0).i16(0).i16(ICON_ADVANCE - 50)
    .i16(1).i16(0).i16(0).zeros(8).i16(0).u16(numGlyphs);
  const maxp = new Writer().u32(0x00010000).u16(numGlyphs).u16(4).u16(1).u16(0).u16(0).u16(2).zeros(18);
  const hmtx = new Writer();
  for (const [index, advance] of advances.entries()) hmtx.u16(advance).i16(index === 0 ? 0 : 50);

  // cmap: format 4, one segment per character and the closing 0xFFFF one.
  const codes = [...CHARACTERS].map((char) => char.charCodeAt(0)).sort((a, b) => a - b);
  const segments = [...codes.map((code) => ({ start: code, end: code, delta: (glyphOf.get(String.fromCharCode(code))! - code + 0x10000) % 0x10000 })), { start: 0xffff, end: 0xffff, delta: 1 }];
  const [range, selector, shift] = searchFields(segments.length, 2);
  const format4 = new Writer().u16(4).u16(16 + segments.length * 8).u16(0).u16(segments.length * 2).u16(range).u16(selector).u16(shift);
  for (const segment of segments) format4.u16(segment.end);
  format4.u16(0);
  for (const segment of segments) format4.u16(segment.start);
  for (const segment of segments) format4.u16(segment.delta);
  for (const _ of segments) format4.u16(0);
  const cmap = new Writer().u16(0).u16(1).u16(3).u16(1).u32(12).raw(format4.buffer());

  const names: [number, string][] = [[1, "Vedilo Test Icons"], [2, "Regular"], [3, "Vedilo Test Icons Regular"], [4, "Vedilo Test Icons"], [6, "VediloTestIcons-Regular"]];
  const strings = names.map(([, text]) => Buffer.from(text, "utf16le").swap16());
  const name = new Writer().u16(0).u16(names.length).u16(6 + names.length * 12);
  let stringOffset = 0;
  for (const [index, [id]] of names.entries()) {
    name.u16(3).u16(1).u16(0x409).u16(id).u16(strings[index]!.length).u16(stringOffset);
    stringOffset += strings[index]!.length;
  }
  for (const text of strings) name.raw(text);

  const maxContext = Math.max(...words.map((word) => word.length));
  const os2 = new Writer()
    .u16(4).i16(LETTER_ADVANCE).u16(400).u16(5).u16(0)
    .i16(650).i16(600).i16(0).i16(75).i16(650).i16(600).i16(0).i16(350).i16(50).i16(250)
    .i16(0).zeros(10).u32(1).u32(0).u32(0).u32(0).tag("NONE")
    .u16(0x40).u16(codes[0]!).u16(codes[codes.length - 1]!)
    .i16(800).i16(-200).i16(0).u16(800).u16(200)
    .u32(1).u32(0).i16(500).i16(700).u16(0).u16(32).u16(maxContext);
  const post = new Writer().u32(0x00030000).u32(0).i16(-100).i16(50).u32(0).zeros(16);

  // GSUB: DFLT and latn scripts, one liga feature, one ligature lookup.
  const firsts = [...new Set(words.map((word) => glyphOf.get(word[0]!)!))].sort((a, b) => a - b);
  const setFor = (first: number) =>
    words
      .map((word, index) => ({ word, glyph: iconGlyph(index) }))
      .filter(({ word }) => glyphOf.get(word[0]!) === first)
      .sort((a, b) => b.word.length - a.word.length);
  const coverage = new Writer().u16(1).u16(firsts.length);
  for (const glyph of firsts) coverage.u16(glyph);
  const sets = firsts.map((first) => {
    const ligatures = setFor(first).map(({ word, glyph }) => {
      const ligature = new Writer().u16(glyph).u16(word.length);
      for (const char of [...word].slice(1)) ligature.u16(glyphOf.get(char)!);
      return ligature.buffer();
    });
    const set = new Writer().u16(ligatures.length);
    let offset = 2 + ligatures.length * 2;
    for (const ligature of ligatures) {
      set.u16(offset);
      offset += ligature.length;
    }
    for (const ligature of ligatures) set.raw(ligature);
    return set.buffer();
  });
  const substHeader = 6 + sets.length * 2;
  const subst = new Writer().u16(1);
  const setsLength = sets.reduce((total, set) => total + set.length, 0);
  subst.u16(substHeader + setsLength).u16(sets.length);
  let setOffset = substHeader;
  for (const set of sets) {
    subst.u16(setOffset);
    setOffset += set.length;
  }
  for (const set of sets) subst.raw(set);
  subst.raw(coverage.buffer());
  const lookup = new Writer().u16(4).u16(0).u16(1).u16(8).raw(subst.buffer());
  const lookupList = new Writer().u16(1).u16(4).raw(lookup.buffer());
  const feature = new Writer().u16(0).u16(1).u16(0);
  const featureList = new Writer().u16(1).tag("liga").u16(8).raw(feature.buffer());
  const langSys = new Writer().u16(0).u16(0xffff).u16(1).u16(0);
  const script = new Writer().u16(4).u16(0).raw(langSys.buffer());
  const scriptList = new Writer().u16(2).tag("DFLT").u16(14).tag("latn").u16(14).raw(script.buffer());
  const gsub = new Writer().u16(1).u16(0).u16(10).u16(10 + scriptList.length).u16(10 + scriptList.length + featureList.length)
    .raw(scriptList.buffer()).raw(featureList.buffer()).raw(lookupList.buffer());

  const tables: [string, Buffer][] = ([
    ["GSUB", gsub], ["OS/2", os2], ["cmap", cmap], ["glyf", glyf], ["head", head], ["hhea", hhea],
    ["hmtx", hmtx], ["loca", loca], ["maxp", maxp], ["name", name], ["post", post],
  ] as [string, Writer][]).map(([tag, writer]) => [tag, writer.buffer()]);
  const [tableRange, tableSelector, tableShift] = searchFields(tables.length, 16);
  const font = new Writer().u32(0x00010000).u16(tables.length).u16(tableRange).u16(tableSelector).u16(tableShift);
  let offset = 12 + tables.length * 16;
  const body = new Writer();
  for (const [tag, table] of tables) {
    font.tag(tag).u32(checksum(table)).u32(offset).u32(table.length);
    body.raw(table).zeros((4 - (table.length % 4)) % 4);
    offset += table.length + ((4 - (table.length % 4)) % 4);
  }
  return Buffer.concat([font.buffer(), body.buffer()]);
}
