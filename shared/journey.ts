import type { JourneyAudience } from "./schema";

// STU-2: the default journey steps, in order, with their wording. Shared so
// the settings page can show what a school is rewording.

export type JourneyStepKey =
  | "ENROLL_PAY"
  | "APPROVAL"
  | "CLASSROOM"
  | "ADULT_COURSE"
  | "PERMIT"
  | "DRIVING"
  | "ROAD_TEST_ELIGIBLE"
  | "ROAD_TEST"
  | "DONE";

export interface StepDef {
  key: JourneyStepKey;
  label: string;
  action: string | null;
  href: string | null;
}

const BOOKINGS = "/admin/my-bookings";
const PROFILE = "/admin/my-profile";

/** Default wording, also listed in Settings so a school can reword it. */
export const DEFAULT_STEPS: Record<JourneyAudience, StepDef[]> = {
  TEEN: [
    { key: "ENROLL_PAY", label: "Enroll and pay", action: "Finish paying for your enrollment", href: null },
    { key: "APPROVAL", label: "Office approval", action: "Wait for the office to approve your enrollment", href: null },
    { key: "CLASSROOM", label: "Classroom hours", action: "Book your next class", href: BOOKINGS },
    { key: "PERMIT", label: "Learner permit", action: "Upload your learner permit", href: PROFILE },
    { key: "DRIVING", label: "Driving and observation hours", action: "Book your next driving lesson", href: BOOKINGS },
    { key: "ROAD_TEST_ELIGIBLE", label: "Road test eligible", action: "Finish what the road test needs", href: null },
    { key: "ROAD_TEST", label: "Road test", action: "Book your road test", href: BOOKINGS },
    { key: "DONE", label: "Done", action: null, href: null },
  ],
  ADULT: [
    { key: "ENROLL_PAY", label: "Enroll and pay", action: "Finish paying for your enrollment", href: null },
    { key: "ADULT_COURSE", label: "Adult driver education course", action: "Book your next class", href: BOOKINGS },
    { key: "DRIVING", label: "Driving hours", action: "Book your next driving lesson", href: BOOKINGS },
    { key: "ROAD_TEST", label: "Road test", action: "Book your road test", href: BOOKINGS },
  ],
};

