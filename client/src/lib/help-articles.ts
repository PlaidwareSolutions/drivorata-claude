// HELP-2: short how-to articles, linked from each page's tip ("How to") and
// listed on the Help page. Kept free of React so the server tests can check
// that every office page with a tip has at least one article.

import type { HubKey } from "./office-nav";

export interface HelpArticle {
  slug: string;
  title: string;
  /** Office hub it belongs to; "instructor" for the instructor app. */
  hub: HubKey | "instructor";
  /** Pages whose tip links here (paths as in office-nav). */
  pages: string[];
  /** One sentence: what this gets done. */
  summary: string;
  steps: string[];
  /** Things worth knowing that aren't steps. */
  notes?: string[];
}

export const HELP_ARTICLES: HelpArticle[] = [
  // Today
  {
    slug: "start-your-day",
    title: "Start your day with Today",
    hub: "today",
    pages: ["/admin"],
    summary: "Today lists everything that needs the office, oldest first, each with one button that does the job.",
    steps: [
      "Open Today. Pick a location in the header if you only look after one.",
      "Work down the lists: Waiting for approval, Payments to check, No-show fees to decide, Permits to check, Ready for a road test, and Hours left, nothing booked.",
      "Use the button on each row; the row leaves the list once it's done.",
      "Check Today's lessons and classes at the bottom for who is coming in.",
    ],
    notes: ["While your school is still being set up, Today starts with a Finish setting up checklist. Each line opens the screen that fixes it."],
  },
  {
    slug: "set-up-your-school",
    title: "Set up a new school, step by step",
    hub: "today",
    pages: ["/admin"],
    summary: "Seven short steps take an empty school to one families can book online.",
    steps: [
      "On Today, choose Open the step-by-step setup (a new school opens it by itself the first time).",
      "Fill in your school's phone and email, then your first location.",
      "Pick a Texas program template and type your price.",
      "Choose who teaches (choose I teach lessons myself if you do), the days and the hours.",
      "Add a car, turn on cash at the office or set up card payments, then publish lesson times.",
    ],
    notes: ["Each step saves on its own. Skip any and come back from Today; the checklist there shows what is left."],
  },
  {
    slug: "approve-and-schedule",
    title: "Approve a new enrollment and book the first lesson",
    hub: "today",
    pages: ["/admin"],
    summary: "A paid enrollment waits for the office when your school approves each new enrollment.",
    steps: [
      "On Today, find the student under Waiting for approval.",
      "Choose Approve. The family gets an approval email.",
      "The student now appears in Schedule > Lessons under students needing lessons.",
      "Drag them onto an open time to book the first lesson (see Book a lesson by dragging).",
    ],
    notes: ["Turn approval on or off in Settings > School: Approve each new enrollment."],
  },
  {
    slug: "confirm-cash",
    title: "Confirm a cash payment",
    hub: "today",
    pages: ["/admin", "/admin/enrollments"],
    summary: "Walk-in and phone enrollments paid in cash wait until someone confirms the money arrived.",
    steps: [
      "On Today, open Payments to check.",
      "Find the student and amount, then choose Confirm cash.",
      "The payment becomes completed and the student's hours are granted.",
    ],
  },
  {
    slug: "no-show-fee",
    title: "Decide a no-show fee",
    hub: "today",
    pages: ["/admin"],
    summary: "When an instructor marks a no-show, the school's fee waits for the office to take or waive it.",
    steps: [
      "On Today, open No-show fees to decide.",
      "Choose Charge fee to keep it owed, or Waive fee and write why.",
      "A charged fee shows on the family's Payments page; they can pay it by card.",
    ],
    notes: ["Fee amounts and whether owed fees block booking are in Settings > Fees and policies."],
  },
  {
    slug: "check-permit",
    title: "Check a learner permit photo",
    hub: "today",
    pages: ["/admin", "/admin/students"],
    summary: "Families send a permit photo and its issue date from their account; the date counts only after you confirm it.",
    steps: [
      "On Today, open Permits to check and choose Check permit.",
      "Compare the photo with the issue date the family typed.",
      "Choose Confirm permit (fix the date first if needed), or Can't use it with a short note the family will see.",
    ],
    notes: ["The road test waiting period starts from the confirmed issue date."],
  },
  {
    slug: "book-road-test",
    title: "Book a road test",
    hub: "today",
    pages: ["/admin"],
    summary: "Students show under Ready for a road test once hours, permit days and money owed all pass your rules.",
    steps: [
      "On Today, find the student under Ready for a road test and choose Book road test.",
      "Pick the time and instructor on the Lessons grid.",
      "The student's road test card now shows the booking.",
    ],
    notes: ["Road test rules live in Settings > Journey and road test."],
  },

  // Schedule
  {
    slug: "book-by-dragging",
    title: "Book a lesson by dragging",
    hub: "schedule",
    pages: ["/admin/driving"],
    summary: "The Lessons grid shows each instructor's day; drag a student onto an open time to book.",
    steps: [
      "Open Schedule > Lessons and pick the day and location.",
      "Find the student in the side list (type part of the name).",
      "Drag them onto a shaded open time in an instructor's column.",
      "Confirm. The car is picked for you, and the student's hours left go down.",
    ],
    notes: [
      "A drop that can't work is refused with the reason, such as Busy elsewhere, Time off, or Finish classroom hours first.",
      "Times are in the location's time zone.",
    ],
  },
  {
    slug: "move-lesson",
    title: "Move, lengthen or cancel a lesson",
    hub: "schedule",
    pages: ["/admin/driving"],
    summary: "Change a booked lesson straight on the grid; the family is emailed.",
    steps: [
      "Drag the lesson to another time or instructor to move it.",
      "Drag its bottom edge to make it longer or shorter.",
      "Open the lesson to cancel it.",
    ],
  },
  {
    slug: "pair-lessons",
    title: "Teen pair lessons",
    hub: "schedule",
    pages: ["/admin/driving"],
    summary: "Two teens share one instructor and car: each drives half the time and observes the other half.",
    steps: [
      "On Schedule > Lessons, drag the first teen onto a time as a Pair lesson.",
      "Drag a second teen onto the same lesson.",
      "Each teen gets practice and observation hours for their half.",
    ],
    notes: [
      "If one teen cancels, the other keeps the lesson; fill the seat or make it a solo lesson.",
      "Set the pair lesson length in Settings > Scheduling rules.",
    ],
  },
  {
    slug: "instructor-hours",
    title: "Set instructor hours and time off",
    hub: "schedule",
    pages: ["/admin/instructor-availability"],
    summary: "Weekly hours decide when lessons can be booked; time off blocks them.",
    steps: [
      "Open Schedule > Availability.",
      "Add Time Block: instructor, location, day and hours.",
      "Add Time Off for days away.",
      "Changes instructors make themselves show as Pending approval; choose Approve.",
    ],
  },
  {
    slug: "publish-times",
    title: "Publish times families can book",
    hub: "schedule",
    pages: ["/admin/instructor-availability", "/admin/slots"],
    summary: "Families only see the lesson times you publish; the rest of the free time stays for the office.",
    steps: [
      "Open Schedule > Availability > Students can book.",
      "Choose location, lesson type, length, dates, earliest and latest times, and instructors.",
      "Choose Preview to check the list, then Publish.",
      "Take back any time you no longer want to offer.",
    ],
    notes: ["How far ahead families may book, the notice needed and how many lessons they may hold are in Settings > Scheduling rules."],
  },
  {
    slug: "class-groups",
    title: "Add a class group and its classes",
    hub: "schedule",
    pages: ["/admin/calendar", "/admin/packages"],
    summary: "A class group is one dated run of a program, such as the June evening class.",
    steps: [
      "Open Programs and the program with classroom hours.",
      "Add a class group with its location, dates, seats and instructor.",
      "Add the classes in the class group.",
      "They show in Schedule > Classes and on your website's schedule.",
    ],
  },

  // Students
  {
    slug: "find-student",
    title: "Find a student",
    hub: "students",
    pages: ["/admin/students"],
    summary: "Search from any page, or filter the Students list.",
    steps: [
      "Type part of a name, email, phone or parent's name in the search box at the top.",
      "Pick the student to open their profile.",
      "Or open Students and filter by program, journey step, Owes money, Road test ready, No lesson booked, or guest checkout.",
    ],
  },
  {
    slug: "student-profile",
    title: "Read a student's profile",
    hub: "students",
    pages: ["/admin/students"],
    summary: "The top of the profile answers the usual phone questions; the tabs hold the detail.",
    steps: [
      "The top strip shows next lesson, hours left, journey step, balance and road test status.",
      "Use Book lesson, Take payment or Email family from there.",
      "The tabs below hold lessons, payments, forms, notes and emails.",
    ],
  },
  {
    slug: "hours-charges-cash",
    title: "Add hours, charges and cash payments",
    hub: "students",
    pages: ["/admin/students"],
    summary: "Fix a student's hours and money by hand, with a reason the history keeps.",
    steps: [
      "Open the student's profile.",
      "Extra hours: add hours with a reason; they show in the hours history.",
      "Add a charge for a late cancel or other fee, or waive one with a reason.",
      "Record cash sale for money taken at the desk.",
    ],
  },
  {
    slug: "forms",
    title: "Print and keep the school's forms",
    hub: "students",
    pages: ["/admin/forms", "/admin/students"],
    summary: "Upload a PDF form once; Drivorata fills in each student's details.",
    steps: [
      "Open Students > Forms and upload the blank PDF; match its fields to student details and save.",
      "On a student's profile, choose Print forms.",
      "After signing, Upload signed copy to keep it on the profile.",
    ],
  },
  {
    slug: "enrollments",
    title: "Enrollments, stages and refunds",
    hub: "students",
    pages: ["/admin/enrollments"],
    summary: "Each enrollment is one program purchase, grouped by stage.",
    steps: [
      "Open Students > Enrollments; use the tabs Waiting for approval, Active, Completed and Cancelled.",
      "Filter by payment: Unpaid, Paid or Refunded.",
      "Open an enrollment to see its payments and hours, resend the confirmation email, or refund it.",
    ],
  },

  // Programs
  {
    slug: "add-program",
    title: "Add a program",
    hub: "programs",
    pages: ["/admin/packages"],
    summary: "A program is what a student buys; its components say which hours it includes.",
    steps: [
      "Open Programs > Programs and choose to add one: In person or Online course.",
      "Name it, set the audience and price, and pick the locations that sell it (with a price per location if needed).",
      "Add components: classroom, driving practice, observation, road test, with hours.",
      "Mark smaller programs as available as an upsell at checkout if you want them offered there.",
    ],
  },
  {
    slug: "promotions",
    title: "Sales and discount codes",
    hub: "programs",
    pages: ["/admin/promotions"],
    summary: "A promotion can show as a banner, discount automatically, or need a code.",
    steps: [
      "Open Programs > Promotions and create one.",
      "Choose the location and program it applies to, and the dates.",
      "Set the discount (percent or dollar amount) and, if wanted, a promo code.",
    ],
  },

  // Money
  {
    slug: "money",
    title: "Find a payment and see who owes",
    hub: "money",
    pages: ["/admin/payments", "/admin/money/balances", "/admin/money/revenue"],
    summary: "Money shows every payment, every balance still owed, and revenue.",
    steps: [
      "Payments: search by the reference on a receipt or bank line.",
      "Balances owed: students who owe part of a program or a fee; open one to take the payment.",
      "Revenue: totals by location and program. Pick a location in the header to narrow it.",
    ],
  },

  // Settings
  {
    slug: "school-rules",
    title: "Set your school's rules",
    hub: "settings",
    pages: ["/admin/settings"],
    summary: "Settings > School holds the rules every other screen follows.",
    steps: [
      "School: name, contact, logo, and whether each new enrollment needs approval.",
      "Scheduling rules: pair lesson length and what families may book online.",
      "Journey and road test: step wording, step emails and road test eligibility.",
      "Fees and policies: no-show and late-change fees, and whether owed fees block booking.",
      "Emails: change the wording of any email the school sends.",
    ],
  },
  {
    slug: "team-and-cars",
    title: "Add your team, locations and cars",
    hub: "settings",
    pages: ["/admin/members", "/admin/locations", "/admin/vehicles"],
    summary: "People, places and cars are what the schedule is built from.",
    steps: [
      "Locations: add each location with its time zone.",
      "Team: invite people as School admin, Office manager or Instructor, and limit them to locations if needed.",
      "Vehicles: add each car at its location, tick what it is used for, and add unavailable times for servicing.",
    ],
  },
  {
    slug: "practice-school",
    title: "Practise in your practice school",
    hub: "settings",
    pages: ["/admin/settings"],
    summary: "A copy of your school with made-up students, for learning and for training staff.",
    steps: [
      "Settings > School: Make a practice school (owners only), or Open it if you have one.",
      "Work in it as you would in your real school. A blue strip shows you're practising.",
      "Choose Start over at any time to bring back the made-up students and copy your latest setup.",
      "Choose Back to your school when you're done.",
    ],
    notes: ["Made-up students get no emails and no real money moves. Your real school is never changed."],
  },

  // Instructor app
  {
    slug: "my-day",
    title: "Your day on the phone",
    hub: "instructor",
    pages: ["/admin/my-day"],
    summary: "My day lists your lessons today and the next 7 days.",
    steps: [
      "Open My day. Each lesson shows the student, type, car, place and hours left.",
      "After the lesson, tap Attended or No-show.",
      "Write a short note on what to work on next and tap Save note; the student and parent see it.",
    ],
    notes: ["A no-show records the school's fee for the office to take or waive."],
  },
  {
    slug: "my-availability",
    title: "Change your hours",
    hub: "instructor",
    pages: ["/admin/instructor-availability"],
    summary: "Your weekly hours decide when students can book you.",
    steps: [
      "Open My availability.",
      "Add or change a time block, or add time off.",
      "If your school checks changes, they show as Pending approval until the office approves them.",
    ],
  },
];

export function articleBySlug(slug: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((a) => a.slug === slug);
}

/** Articles linked from a page, for its tip's "How to" link. */
export function articlesForPage(url: string, instructor = false): HelpArticle[] {
  return HELP_ARTICLES.filter((a) => a.pages.includes(url) && (a.hub === "instructor") === instructor);
}

/** Simple word search over titles, summaries and steps. */
export function searchArticles(q: string): HelpArticle[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return HELP_ARTICLES;
  return HELP_ARTICLES.filter((a) => {
    const text = [a.title, a.summary, ...a.steps, ...(a.notes ?? [])].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
