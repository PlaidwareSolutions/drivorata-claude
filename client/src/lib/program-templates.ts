// A2: Texas program templates. The owner picks one, types a price, and gets a
// ready program; everything can be changed later on the program's page.
// Kept free of React so the server tests can check it.

export interface ProgramTemplate {
  key: "teen-full" | "teen-drive" | "adult-6hr" | "adult-drive" | "road-test" | "lessons-road-test";
  title: string;
  /** One sentence on who it is for. */
  text: string;
  /** Sent to POST /api/tenants/:id/packages, plus the owner's name and price. */
  program: {
    name: string;
    description: string;
    kind: "COHORT_BASED" | "SIMPLE";
    audience: "TEENS" | "ADULTS" | "BOTH";
    classroomHoursRequired: number;
    driveHoursRequired: number;
    ageMin: number | null;
    ageMax: number | null;
    requiresPermit: boolean;
    lessonDurationMinutes: number | null;
    features: string[];
  };
  /** True when families need a class group (dated classroom run) to enroll. */
  needsClassGroup: boolean;
  /** What the program includes, posted to /packages/:id/components after it is made. */
  components: Array<{ type: "IN_CLASS" | "BTW_OBSERVATION" | "BTW_PRACTICE" | "ROAD_TEST"; label: string; hours: number; quantity: number }>;
}

export const TX_TEMPLATES: ProgramTemplate[] = [
  {
    key: "teen-full",
    title: "Teen driver ed (classroom and driving)",
    text: "For teens 14 to 17: 32 hours of classroom, then 14 hours behind the wheel (7 driving, 7 watching).",
    program: {
      name: "Teen Driver Education",
      description: "Texas teen driver education: 32 hours of classroom instruction and 14 hours behind the wheel (7 hours driving and 7 hours observing).",
      kind: "COHORT_BASED",
      audience: "TEENS",
      classroomHoursRequired: 32,
      driveHoursRequired: 14,
      ageMin: 14,
      ageMax: 17,
      requiresPermit: false,
      lessonDurationMinutes: 60,
      features: ["32 hours of classroom", "7 hours driving with an instructor", "7 hours observing", "Completion certificate"],
    },
    needsClassGroup: true,
    components: [{ type: "IN_CLASS", label: "Classroom", hours: 32, quantity: 1 }, { type: "BTW_PRACTICE", label: "Driving", hours: 7, quantity: 7 }, { type: "BTW_OBSERVATION", label: "Observing", hours: 7, quantity: 7 }],
  },
  {
    key: "teen-drive",
    title: "Teen driving lessons only",
    text: "For teens who did their classroom hours somewhere else (for example online) and have a learner permit.",
    program: {
      name: "Teen Behind-the-Wheel",
      description: "Behind-the-wheel lessons for teens who finished classroom instruction: 7 hours driving and 7 hours observing.",
      kind: "SIMPLE",
      audience: "TEENS",
      classroomHoursRequired: 0,
      driveHoursRequired: 14,
      ageMin: 15,
      ageMax: 17,
      requiresPermit: true,
      lessonDurationMinutes: 60,
      features: ["7 hours driving with an instructor", "7 hours observing", "Learner permit required"],
    },
    needsClassGroup: false,
    components: [{ type: "BTW_PRACTICE", label: "Driving", hours: 7, quantity: 7 }, { type: "BTW_OBSERVATION", label: "Observing", hours: 7, quantity: 7 }],
  },
  {
    key: "adult-6hr",
    title: "Adult 6-hour course",
    text: "For adults 18 and over who need the 6-hour adult driver education course in a classroom.",
    program: {
      name: "Adult 6-Hour Course",
      description: "The 6-hour adult driver education course for new drivers 18 and over.",
      kind: "COHORT_BASED",
      audience: "ADULTS",
      classroomHoursRequired: 6,
      driveHoursRequired: 0,
      ageMin: 18,
      ageMax: null,
      requiresPermit: false,
      lessonDurationMinutes: null,
      features: ["6 hours of classroom", "Completion certificate"],
    },
    needsClassGroup: true,
    components: [{ type: "IN_CLASS", label: "Classroom", hours: 6, quantity: 1 }],
  },
  {
    key: "adult-drive",
    title: "Adult driving lessons",
    text: "For adults who want practice behind the wheel; change the hours to the package you sell.",
    program: {
      name: "Adult Driving Lessons",
      description: "Private behind-the-wheel lessons for adult drivers.",
      kind: "SIMPLE",
      audience: "ADULTS",
      classroomHoursRequired: 0,
      driveHoursRequired: 4,
      ageMin: 18,
      ageMax: null,
      requiresPermit: false,
      lessonDurationMinutes: 60,
      features: ["4 hours driving with an instructor", "Pick-up times that suit you"],
    },
    needsClassGroup: false,
    components: [{ type: "BTW_PRACTICE", label: "Driving", hours: 4, quantity: 4 }],
  },
  {
    key: "road-test",
    title: "Road test only",
    text: "For anyone 16 or over who is ready to take the driving test at your school, with your car and examiner.",
    program: {
      name: "Road Test",
      description: "The Texas driving (road) test at our school, in our car. We report the result to DPS.",
      kind: "SIMPLE",
      audience: "BOTH",
      classroomHoursRequired: 0,
      driveHoursRequired: 0,
      ageMin: 16,
      ageMax: null,
      requiresPermit: true,
      lessonDurationMinutes: 60,
      features: ["Road test in our car", "Result reported to DPS"],
    },
    needsClassGroup: false,
    components: [{ type: "ROAD_TEST", label: "Road test", hours: 1, quantity: 1 }],
  },
  {
    key: "lessons-road-test",
    title: "Driving lessons plus road test",
    text: "A warm-up bundle: a few hours of driving practice, then the road test. Change the hours to what you sell.",
    program: {
      name: "4 Hours Plus Road Test",
      description: "Four hours of driving practice with an instructor, then the Texas road test at our school.",
      kind: "SIMPLE",
      audience: "BOTH",
      classroomHoursRequired: 0,
      driveHoursRequired: 4,
      ageMin: 16,
      ageMax: null,
      requiresPermit: true,
      lessonDurationMinutes: 60,
      features: ["4 hours driving with an instructor", "Road test in our car"],
    },
    needsClassGroup: false,
    components: [{ type: "BTW_PRACTICE", label: "Driving", hours: 4, quantity: 4 }, { type: "ROAD_TEST", label: "Road test", hours: 1, quantity: 1 }],
  },
];

/** The request body for a template, with the owner's name and price (dollars). */
export function templateBody(t: ProgramTemplate, name: string, priceDollars: number) {
  return {
    ...t.program,
    name: name.trim() || t.program.name,
    price: Math.round(priceDollars * 100),
    creditClassroom: t.program.classroomHoursRequired,
    creditDrive: t.program.driveHoursRequired,
    active: true,
    sellableStandalone: true,
    availableAsUpsell: false,
    tier: "PRIMARY" as const,
    locationScopeMode: "ALL_LOCATIONS" as const,
    cohorts: [],
  };
}
