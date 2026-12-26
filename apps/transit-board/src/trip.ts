import { z } from 'zod/v4';

const instant = z.iso.datetime({ offset: true });
const evidence = z.enum(['realtime', 'scheduled_only']);
const endpoints = { fromName: z.string().nullish(), toName: z.string().nullish() };
const timing = { departureTime: instant, arrivalTime: instant };
const step = z.discriminatedUnion('kind', [
  z.looseObject({
    kind: z.literal('ride'), ...endpoints, ...timing,
    routeName: z.string(), headsign: z.string(), mode: z.string(), status: evidence,
  }),
  z.looseObject({
    kind: z.literal('walk'), ...endpoints, ...timing,
    distanceMetres: z.number().nonnegative(), minutes: z.int().nonnegative(), throughStation: z.boolean(),
  }),
]);

// Keep the original itinerary intact for get_service_status, including fields the view never shows.
const trip = z.looseObject({
  ...timing, transfers: z.int().nonnegative(), walkingMetres: z.number().nonnegative(),
  steps: z.array(step), status: evidence, recheckRef: z.string().min(1).optional(),
  accessibility: z.enum(['step_free', 'no_preference']).optional(),
  accessEvidence: z.enum(['platforms_only', 'unverified_walk']).optional(),
  arriveBy: instant.optional(), leaveBy: instant.optional(),
  reading: z.looseObject({ origin: z.string().nullish(), destination: z.string().nullish() }).optional(),
  legs: z.array(z.looseObject({
    kind: z.enum(['transit', 'walk']), continuation: z.boolean().optional(),
  })).optional(),
  boardings: z.array(z.looseObject({
    legIndex: z.int().nonnegative(), marginSeconds: z.int(), walkVerified: z.boolean(),
    sharedWith: z.array(z.int().nonnegative()), boardBy: instant,
  })).optional(),
});

export const tripPlan = z.object({
  asOf: instant, notice: z.string().optional(), reasons: z.array(z.string()),
  nextAction: z.string().optional(),
  sources: z.array(z.object({ kind: z.string(), ageSeconds: z.number().nonnegative().nullish() })).optional(),
  itineraries: z.array(trip).max(3).optional(),
  options: z.array(trip).max(3).optional(),
  attribution: z.array(z.object({ text: z.string() })).optional(),
  routeHints: z.object({ direct: z.array(z.object({ name: z.string() })) }).optional(),
})
  .refine(plan => plan.options || plan.itineraries)
  .transform(plan => ({ ...plan, itineraries: plan.options ?? plan.itineraries ?? [] }));

export const tripCheck = z.object({
  asOf: instant, status: z.enum(['realtime', 'scheduled_only', 'unavailable']),
  recheck: z.object({
    basis: z.enum(['realtime', 'scheduled_only', 'unavailable']).optional(),
    outcome: z.enum(['valid', 'invalid', 'unknown']), arrivalTime: instant.optional(),
    reasons: z.array(z.string()), nextAction: z.enum(['continue', 'replan', 'verify_access', 'check_later']),
  }),
});

export type TripPlan = z.infer<typeof tripPlan>;
export type Trip = z.infer<typeof trip>;
export type TripProgress = { stage: 'not_started' } | { stage: 'on_board' | 'at_stop'; legIndex: number };
export type CheckTrip = (trip: Trip, progress: TripProgress) => Promise<unknown>;
