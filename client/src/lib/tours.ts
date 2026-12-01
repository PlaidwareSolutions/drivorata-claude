// B3: guided tours. Each walks the real screen, one highlighted spot at a
// time. A tour's key is the slug of the how-to article it acts out.
// Targets are the screens' data-testid markers (the same ones our tests use);
// a step whose target isn't on screen shows its text without a highlight.
// Kept free of React so the server tests can check it.

export interface TourStep {
  /** CSS selectors tried in order; the first visible match is highlighted. */
  target: string[];
  title: string;
  text: string;
}

export interface Tour {
  key: string;
  title: string;
  /** Where the tour runs (path with optional query). */
  page: string;
  /** Instructor tours run in the instructor app. */
  forInstructor?: boolean;
  steps: TourStep[];
}

const tid = (id: string) => `[data-testid="${id}"]`;
const tidStarts = (prefix: string) => `[data-testid^="${prefix}"]`;

export const TOURS: Tour[] = [
  {
    key: "approve-and-schedule",
    title: "Approve a new enrollment and book the first lesson",
    page: "/admin",
    steps: [
      { target: [tid("section-approvals")], title: "New enrollments wait here", text: "When a family pays, the enrollment shows under Waiting for approval. If the list isn't here, nobody is waiting right now." },
      { target: [tidStarts("button-approve-")], title: "Approve and schedule", text: "Press this, then Approve. The family gets an email with their next step." },
      { target: [tid("section-needs-lesson"), tid("today-view")], title: "Then book the first lesson", text: "Next, the Lessons page opens with the student ready to place. Students with hours left and nothing booked also wait here." },
    ],
  },
  {
    key: "book-by-dragging",
    title: "Book a lesson by dragging",
    page: "/admin/driving",
    steps: [
      { target: [tid("panel-driving-queue"), tid("panel-driving-queue-phone")], title: "Students who need a lesson", text: "Everyone with driving hours left. Search by name at the top." },
      { target: [tidStarts("column-instructor-")], title: "One column per instructor", text: "Times run down the side. Grey times are outside the instructor's hours." },
      { target: [tidStarts("queue-student-")], title: "Drag a student onto a time", text: "Drag a name onto a free time. On a phone, tap the name, then tap the time." },
      { target: [tidStarts("lesson-")], title: "Move or stretch a lesson", text: "Drag a lesson to move it, or drag its bottom edge to make it longer or shorter. You can undo a move for a few seconds." },
      { target: [tid("bar-confirm"), tid("select-driving-location")], title: "Check, then confirm", text: "After you drop, a bar shows the car and whether to email the family. Nothing is saved until you press Confirm." },
    ],
  },
  {
    key: "publish-times",
    title: "Publish times families can book",
    page: "/admin/instructor-availability?tab=book",
    steps: [
      { target: [tid("select-slot-location")], title: "Pick a location", text: "Times are published per location." },
      { target: [tid("input-slot-from")], title: "Pick the dates", text: "From and to. Two weeks ahead is a good start." },
      { target: [tid("select-slot-type")], title: "What kind of lesson", text: "Driving, observing, pair lesson or road test." },
      { target: [tid("button-preview-slots")], title: "Preview first", text: "See how many times would go on your website. Nothing is published yet." },
      { target: [tid("button-publish-slots")], title: "Publish", text: "Families can book these times on your website straight away. You can take times back later." },
    ],
  },
  {
    key: "my-day",
    title: "Your day on the phone",
    page: "/admin/my-day",
    forInstructor: true,
    steps: [
      { target: [tidStarts("card-my-session-"), tidStarts("day-")], title: "Your lessons", text: "Today and the next 7 days, with the student, the car and the place." },
      { target: [tidStarts("button-attended-")], title: "After each lesson", text: "Mark Attended or No-show. A no-show may add a fee that the office decides on." },
      { target: [tidStarts("input-note-")], title: "Leave a short note", text: "What to work on next time. The next instructor sees it." },
      { target: [tid("tab-my-availability")], title: "Change your hours", text: "Your weekly hours and time off live under My availability." },
    ],
  },
];

export function tourByKey(key: string): Tour | undefined {
  return TOURS.find((t) => t.key === key);
}

/** Tours that run on this path (ignores the query string). */
export function toursForPath(path: string, instructor = false): Tour[] {
  const clean = path.split("?")[0].replace(/\/+$/, "") || "/admin";
  return TOURS.filter((t) => (t.page.split("?")[0] === clean) && !!t.forInstructor === instructor);
}
