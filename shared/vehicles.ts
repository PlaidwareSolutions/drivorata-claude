// SCH-5: what each car may be used for. A car with every purpose (the
// default) can take any driving lesson; a road-test-only car is kept for
// road tests.

export const VEHICLE_PURPOSES = ["LESSON", "PAIR", "ROAD_TEST"] as const;
export type VehiclePurpose = (typeof VEHICLE_PURPOSES)[number];

export const VEHICLE_PURPOSE_LABELS: Record<VehiclePurpose, string> = {
  LESSON: "Lessons",
  PAIR: "Pair lessons",
  ROAD_TEST: "Road tests",
};

/** The purpose a session type needs, or null when it needs no car. */
export function purposeFor(sessionType: string | null | undefined): VehiclePurpose | null {
  switch (sessionType) {
    case "BTW_PRACTICE":
    case "BTW_OBSERVATION":
    case "DRIVE":
      return "LESSON";
    case "BTW_PAIR":
      return "PAIR";
    case "ROAD_TEST":
      return "ROAD_TEST";
    default:
      return null;
  }
}

/** Can this car be used for this kind of session? A car with no purposes set can be used for anything. */
export function vehicleFits(vehicle: { purposes?: string[] | null }, sessionType: string | null | undefined): boolean {
  const need = purposeFor(sessionType);
  if (!need) return true;
  const has = vehicle.purposes;
  if (!has || has.length === 0) return true;
  return has.includes(need);
}

/** Refusal text when the car isn't for this kind of session. */
export function purposeProblem(vehicle: { name: string; purposes?: string[] | null }, sessionType: string | null | undefined): string | null {
  if (vehicleFits(vehicle, sessionType)) return null;
  const need = purposeFor(sessionType)!;
  return `${vehicle.name} isn't used for ${VEHICLE_PURPOSE_LABELS[need].toLowerCase()}.`;
}
