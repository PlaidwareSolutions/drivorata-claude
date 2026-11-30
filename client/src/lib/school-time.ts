// G2: show every school time in the school's time zone.
//
// Office pages format times with Date#toLocale*String. Without a timeZone
// option those use the device's zone, so a lesson at 4 PM in Dallas showed as
// 10 PM on a laptop set to UTC, while the Lessons board and My day (which use
// the location's zone) showed 4 PM. While a school is open, the three
// toLocale*String methods default to the school's zone; an explicit timeZone
// option still wins. Outside a school (platform pages) nothing changes.

let schoolZone: string | null = null;

export function setSchoolTimeZone(tz: string | null | undefined): void {
  schoolZone = tz && isValidZone(tz) ? tz : null;
}

export function getSchoolTimeZone(): string | null {
  return schoolZone;
}

function isValidZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

type LocaleMethod = "toLocaleString" | "toLocaleDateString" | "toLocaleTimeString";
const PATCHED = Symbol.for("drivorata.schoolTime");

function patch(name: LocaleMethod) {
  const proto = Date.prototype as any;
  const original = proto[name] as (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => string;
  if ((original as any)[PATCHED]) return;
  const wrapped = function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    if (schoolZone && !options?.timeZone) options = { ...(options ?? {}), timeZone: schoolZone };
    return original.call(this, locales, options);
  };
  (wrapped as any)[PATCHED] = true;
  proto[name] = wrapped;
}

if (typeof Date !== "undefined") {
  patch("toLocaleString");
  patch("toLocaleDateString");
  patch("toLocaleTimeString");
}
