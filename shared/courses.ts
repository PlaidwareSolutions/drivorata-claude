// C: the Learn library. Short courses per role; each lesson acts out one help
// article (client/src/lib/help-articles.ts) and ends with "Try it in your
// practice school". A lesson's key is its article's slug.

export type CourseAudience = "office" | "instructor";

export interface Course {
  key: "setup" | "daily" | "instructor" | "money";
  title: string;
  /** Who it's for, in a few words. */
  who: string;
  audience: CourseAudience;
  lessons: string[];
}

export const COURSES: Course[] = [
  {
    key: "setup",
    title: "Set up your school",
    who: "Owners, first week",
    audience: "office",
    lessons: ["set-up-your-school", "add-program", "class-groups", "team-and-cars", "instructor-hours", "publish-times", "school-rules"],
  },
  {
    key: "daily",
    title: "Run a normal day",
    who: "Office staff",
    audience: "office",
    lessons: ["start-your-day", "approve-and-schedule", "book-by-dragging", "move-lesson", "confirm-cash", "check-permit", "no-show-fee", "book-road-test", "find-student"],
  },
  {
    key: "money",
    title: "Money",
    who: "Owners and office staff",
    audience: "office",
    lessons: ["money", "hours-charges-cash", "enrollments", "promotions"],
  },
  {
    key: "instructor",
    title: "Your day on the phone",
    who: "Instructors",
    audience: "instructor",
    lessons: ["my-day", "my-availability"],
  },
];

export const ALL_LESSON_KEYS: string[] = Array.from(new Set(COURSES.flatMap((c) => c.lessons)));

export function coursesFor(audience: CourseAudience): Course[] {
  return COURSES.filter((c) => c.audience === audience);
}
