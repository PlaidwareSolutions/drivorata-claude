// A4: the words the office uses, each explained in one plain sentence.
// Shown on Help ("Words we use") and as tap-to-explain words in page tips.
// Kept free of React so the server tests can check it.

export interface GlossaryTerm {
  /** The word as it appears on screen. */
  term: string;
  /** Other spellings that should explain the same way (plurals, lower case is automatic). */
  also?: string[];
  meaning: string;
}

export const GLOSSARY: GlossaryTerm[] = [
  { term: "Program", also: ["Programs"], meaning: "Something a student buys, such as Teen driver ed, Adult 6-hour or a road test." },
  { term: "Class group", also: ["Class groups"], meaning: "One dated run of a classroom program, such as the June evening class. Students join a class group." },
  { term: "Class", also: ["Classes", "Classroom session", "Classroom sessions"], meaning: "One classroom session of a class group, on one date and time." },
  { term: "Lesson", also: ["Lessons", "Driving lesson", "Driving lessons"], meaning: "One behind-the-wheel session with an instructor." },
  { term: "Pair lesson", also: ["Pair lessons"], meaning: "One lesson shared by two teens: each drives half the time and watches the other half." },
  { term: "Enrollment", also: ["Enrollments"], meaning: "One student buying one program. It shows what they paid and how many hours they have." },
  { term: "Stage", also: ["Stages"], meaning: "Where an enrollment is: waiting for payment, needs your approval, active, finished, or cancelled." },
  { term: "Step", also: ["Journey"], meaning: "Where a student is on the road to a licence, for example Classroom, Permit, Driving lessons, Road test." },
  { term: "Hours left", meaning: "Classroom or driving hours the student has paid for and not used yet." },
  { term: "Balance owed", also: ["Balances owed"], meaning: "Program price not paid yet, plus any fees such as a no-show fee." },
  { term: "No-show", also: ["No-show fee"], meaning: "The student did not come to a booked lesson. Your school can charge a fee for it." },
  { term: "Availability", also: ["Weekly hours", "Working hours"], meaning: "The hours each instructor can teach. Lessons can only be booked inside them." },
  { term: "Students can book", also: ["Open slots", "Open times", "Publish times"], meaning: "Lesson times you put on your website so families can book them themselves." },
  { term: "Road test ready", meaning: "The student meets your road test rules (age, permit time, hours, nothing owed) and can be booked for the test." },
  { term: "Location", also: ["Locations"], meaning: "A branch or classroom address. Lessons, classes and money can be filtered by location." },
  { term: "Practice school", meaning: "A copy of your school with made-up students, for learning and testing. Nothing there touches real students or money." },
];

const byWord = new Map<string, GlossaryTerm>();
for (const g of GLOSSARY) for (const w of [g.term, ...(g.also ?? [])]) byWord.set(w.toLowerCase(), g);

export function lookupTerm(word: string): GlossaryTerm | undefined {
  return byWord.get(word.trim().toLowerCase());
}

// Longest words first, so "Class group" wins over "Class".
const WORDS = Array.from(byWord.keys()).sort((a, b) => b.length - a.length);
const PATTERN = new RegExp(`\\b(${WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi");

export type TextPart = string | { text: string; term: GlossaryTerm };

/** Split text so each glossary word (its first use only) can be explained on tap. */
export function splitTerms(text: string): TextPart[] {
  const out: TextPart[] = [];
  const seen = new Set<string>();
  let last = 0;
  for (const m of Array.from(text.matchAll(PATTERN))) {
    const term = lookupTerm(m[0])!;
    if (seen.has(term.term)) continue;
    seen.add(term.term);
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push({ text: m[0], term });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
