import { completable, type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

const briefingCitySchema = z.enum(['dc', 'nyc']).describe('Transit system');
const planningCitySchema = z.enum(['dc', 'nyc', 'sfbay']);

const briefingCity = completable(briefingCitySchema, prefix => briefingCitySchema.options.filter(city => city.startsWith(prefix.toLowerCase())));
const planningCity = completable(planningCitySchema, prefix => planningCitySchema.options.filter(city => city.startsWith(prefix.toLowerCase())));
/** Register the three canned transit prompts in wire-visible order. */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'service-briefing',
    {
      title: 'Service briefing',
      description: 'Concise briefing on current transit service — full system or a single line.',
      argsSchema: z.object({
        city: briefingCity,
        lineCode: z.string().optional().describe(
          'Optional specific line (e.g., "RD", "A"). Omit for whole-system.',
        ),
      }),
    },
    ({ city, lineCode }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: lineCode
            ? `Using get_incidents(city: "${city}") and get_stations_by_line(city: "${city}", lineCode: "${lineCode}"), give me a 3-sentence briefing on the ${lineCode} line right now: active incidents, impact, what a commuter should expect.`
            : `Using get_incidents(city: "${city}"), give me a 3-sentence briefing on overall ${city.toUpperCase()} transit service right now.`,
        },
      }],
    }),
  );

  server.registerPrompt(
    'commute-planner',
    {
      title: 'Commute planner',
      description: 'Plan a commute and report the tightest boarding, access limits and freshness.',
      argsSchema: z.object({
        city: planningCity,
        fromStation: z.string().describe('Origin station name'),
        toStation: z.string().describe('Destination station name'),
      }),
    },
    ({ city, fromStation, toStation }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Call plan_trip directly with ${JSON.stringify({ coverage: city, origin: { query: fromStation }, destination: { query: toStation } })}. Explain the tightest boarding and whether times are scheduled or realtime. Follow nextAction and stop on an expired timetable. Never construct journeys from predictions. For separate DC or NYC lookups get_station_predictions and get_incidents do not provide a full journey planner.`,
        },
      }],
    }),
  );

  server.registerPrompt(
    'accessibility-check',
    {
      title: 'Accessibility check',
      description: 'Check elevator/escalator status across a route on the DC Metro.',
      argsSchema: z.object({
        stationNames: z.string().describe(
          'Comma-separated DC Metro station names along the route (e.g., "Dupont Circle, Metro Center, Capitol South")',
        ),
      }),
    },
    ({ stationNames }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Using get_elevator_incidents (DC only), check whether any of these stations currently have elevator outages: ${stationNames}. Flag any that do, explain the impact, and suggest alternatives if available.`,
        },
      }],
    }),
  );
}
