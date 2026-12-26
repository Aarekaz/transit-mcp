import { MCP_PROTOCOL_VERSION, SERVER_VERSION } from './config';
import { effectiveCapabilities } from './mcp/tools/global/shared';
import { getCoverageMode, getCoverages } from './regions/manifest';
import type { Env } from './types';

export function getServerInfo(baseUrl: string, timestamp = new Date().toISOString(), env?: Env) {
  // The original station and bus tools serve DC and NYC even with global tools off.
  const legacy = {
    dc: { name: 'Washington DC Metro', system: 'WMATA', stations: 102, lines: 6,
      features: ['departures', 'real-time', 'alerts', 'elevators', 'search', 'line-info', 'bus-routes', 'bus-stops', 'bus-positions', 'train-positions'] },
    nyc: { name: 'New York City Subway', system: 'MTA', stations: 496, lines: 29,
      features: ['departures', 'real-time', 'alerts', 'search', 'line-info', 'transfers', 'route-info'] },
  };
  const cities = [...getCoverages()].sort((a, b) => a.id.localeCompare(b.id)).flatMap(coverage => {
    const code = coverage.id;
    const original = code === 'dc' || code === 'nyc' ? legacy[code] : undefined;
    const global = env && getCoverageMode(code, env) === 'on'
      ? effectiveCapabilities({ env, era: 'modern' }, coverage) : undefined;
    if (!global && !original) return [];
    const features = new Set(original?.features ?? ['search']);
    if (global?.planning) features.add('trip-planning');
    if (global?.schedules) features.add('departures');
    if (global?.realtimeDepartures) features.add('real-time');
    if (global?.alerts) features.add('alerts');
    if (global?.accessibility) features.add('elevators');
    if (global?.vehicles) features.add('vehicle-positions');
    return [{ code, name: global || !original ? coverage.displayName : original.name,
      system: original?.system ?? '511 SF Bay', stations: original?.stations, lines: original?.lines,
      features: [...features], globalCapabilities: global }];
  });
  return {
    name: 'Transit MCP',
    version: SERVER_VERSION,
    description: cities.some(city => city.code === 'sfbay')
      ? 'MCP server for US transit in New York, Washington DC and the SF Bay Area'
      : 'MCP server for US transit in New York and Washington DC',
    protocolVersion: MCP_PROTOCOL_VERSION,
    status: 'operational',
    statusScope: 'transport',
    timestamp,
    author: 'Anurag Dhungana',
    links: {
      author: 'https://anuragd.me',
      github: 'https://github.com/Aarekaz/transit-mcp',
      mcpServer: `${baseUrl}/mcp`,
      mcpServerLegacy: `${baseUrl}/sse`,
      serverCard: `${baseUrl}/server-card.json`,
      aiCatalog: `${baseUrl}/.well-known/ai-catalog.json`,
      skill: `${baseUrl}/skills/transit-mcp/SKILL.md`,
      health: `${baseUrl}/health/deep`,
      website: baseUrl,
      documentation: 'https://transitmcp.com/docs/',
      privacy: 'https://transitmcp.com/privacy/',
      terms: 'https://transitmcp.com/terms/',
      support: 'https://transitmcp.com/support/',
    },
    capabilities: {
      tools: {},
      resources: {},
      prompts: {},
      completions: {},
    },
    modernExtensions: { skills: ['transit-mcp'], events: ['transit.service_changed'],
      ...(env?.JOURNEY_TASKS ? { tasks: { tools: ['plan_trip'], ttlMs: 300_000, notifications: true } } : {}) },
    cities,
    stats: {
      stationAndLineScope: 'DC Metrorail and NYC Subway only',
      totalStations: legacy.dc.stations + legacy.nyc.stations,
      totalLines: legacy.dc.lines + legacy.nyc.lines,
      citiesSupported: cities.length,
      toolsAvailable: 18,
      resourcesAvailable: 4,
      promptsAvailable: 3
    },
    endpoints: {
      mcp: ['/mcp', '/sse'],
      mcpRecommended: '/mcp'
    },
    transport: {
      type: 'streamable-http',
      stateless: true,
      note: 'MCP stateless Streamable HTTP transport with request-scoped JSON or SSE responses.',
      supportsJSON: true,
      supportsSSEResponses: true,
      supportsServerPush: Boolean(env?.JOURNEY_TASKS),
      supportsResumability: false
    },
    authentication: { type: 'none' },
    tools: [
      'get_station_predictions',
      'search_stations',
      'get_stations_by_line',
      'get_incidents',
      'get_elevator_incidents',
      'get_all_stations',
      'get_bus_predictions',
      'get_bus_routes',
      'get_bus_stops',
      'get_bus_positions',
      'get_train_positions',
      'get_station_transfers',
      'get_route_info',
      'find_transit',
      'plan_trip',
      'get_departures',
      'get_service_status',
      'get_vehicle_status'
    ]
  };
}
