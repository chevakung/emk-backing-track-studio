// Strings in playing order from low E to high E. x = muted, 0 = open.
// Fingering digits 1..4 are index through little finger. A repeated digit is a barre.
const open: Record<string, [string, string]> = {
  C: ['x32010','032010'], 'C/E': ['032010','032010'], 'C/G': ['332010','432010'],
  Amaj7: ['x02120','002130'], Cmaj7: ['x32000','032000'],
  D: ['xx0232','000132'], Dm: ['xx0231','000231'], D7: ['xx0212','000213'],
  Dsus4: ['xx0233','000134'], Dsus2: ['xx0230','000130'], 'D/F#': ['2x0232','100243'],
  'E/G#': ['422100','423100'], E: ['022100','023100'], Em: ['022000','023000'], E7: ['020100','020100'],
  Em7: ['020000','020000'], Esus4: ['022200','012300'], Fmaj7: ['xx3210','003210'],
  G: ['320003','210003'], G7: ['320001','320001'], 'G/B': ['x20003','020003'],
  A: ['x02220','001230'], Am: ['x02210','002310'], A7: ['x02020','001020'],
  Am7: ['x02010','002010'], Asus4: ['x02230','001230'], Asus2: ['x02200','001200'],
  B7: ['x21202','021304']
};
const roots = ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
const tuning = [40,45,50,55,59,64];
const intervals: Record<string, number[]> = {
  '': [0,4,7], m:[0,3,7], '7':[0,4,7,10], m7:[0,3,7,10], maj7:[0,4,7,11],
  sus2:[0,2,7], sus4:[0,5,7]
};
// Movable E and A shapes. Prefer a low position, using open voicings first.
const movable: Record<string, [string,string][]> = {
  '': [['022100','134211'], ['x02220','012341']],
  m: [['022000','134111'], ['x02210','013421']],
  '7': [['020100','131211'], ['x02020','013141']],
  m7: [['020000','131111'], ['x02010','013121']],
  sus4: [['022200','123411'], ['x02230','012341']],
  sus2: [['x02200','013411']],
  maj7: [['x02120','013241']]
};

export function gripFor(shape: string) {
  const match = /^([A-G][#b]?)(m7|m|7|maj7|sus2|sus4)?(?:\/([A-G][#b]?))?$/.exec(shape);
  if (!match) return;
  const [, root, quality = '', bass = root] = match;
  const pc = roots.indexOf(root);
  if (pc < 0) return;
  let pattern = open[shape];
  let offset = 0;
  if (!pattern) {
    if (bass !== root) return;
    const choices = movable[quality].map(p => ({ p, fret: (pc - (p[0][0] === 'x' ? 9 : 4) + 12) % 12 }));
    const best = choices.filter(c => c.fret > 0).sort((a,b) => a.fret - b.fret)[0];
    if (!best) return;
    pattern = best.p;
    offset = best.fret;
  }
  const frets = [...pattern[0]].map(v => v === 'x' ? -1 : Number(v) + offset);
  const fingers = [...pattern[1]].map(Number);
  const pitches = frets.flatMap((f,i) => f < 0 ? [] : [tuning[i]+f]);
  const actual = new Set(pitches.map(p => (p - pc + 12) % 12));
  if (Math.min(...pitches) % 12 !== roots.indexOf(bass === 'G#' ? 'Ab' : bass) ||
      actual.size !== intervals[quality].length || !intervals[quality].every(p => actual.has(p))) return;
  if (frets.some((f,i) => (f > 0) !== (fingers[i] > 0))) return;
  const contacts = [1,2,3,4].flatMap(finger => {
    const low = fingers.indexOf(finger), high = fingers.lastIndexOf(finger);
    return low < 0 ? [] : [{ finger, low, high, fret: frets[low] }];
  });
  for (const c of contacts) {
    if (frets.slice(c.low, c.high + 1).some(f => f < c.fret) || frets[c.high] !== c.fret) return;
  }
  return { frets, fingers, contacts, first: Math.max(1, offset) };
}
