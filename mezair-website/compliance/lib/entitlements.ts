export const TRIAL_LIMITS = {
  projects: 1,
  members: 3,
  customFrameworks: 1,
  mcpWrites: 250,
  exports: 3,
} as const;
export type Meter = keyof typeof TRIAL_LIMITS;

export function canWrite(entitlement: string, trialEndsAt: Date, now = new Date()) {
  return entitlement === "active" || (entitlement === "trialing" && trialEndsAt > now);
}

export function assertWritable(entitlement: string, trialEndsAt: Date) {
  if (!canWrite(entitlement, trialEndsAt)) throw new Error("ORGANISATION_READ_ONLY");
}

export function assertEntitled(input: {
  entitlement: string;
  trialEndsAt: Date;
  meter: Meter;
  usage: number;
}) {
  assertWritable(input.entitlement, input.trialEndsAt);
  if (input.entitlement === "trialing" && input.usage >= TRIAL_LIMITS[input.meter])
    throw new Error(`TRIAL_${input.meter.toUpperCase()}_LIMIT`);
}
