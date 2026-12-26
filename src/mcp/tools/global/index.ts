import type { McpServer, RequestStateCodec } from '@modelcontextprotocol/server';
import type { MetroMcpContext, MetroRequestState } from '../../context';
import { registerFindTool } from './find';
import type { PlanTasks } from '../../public-extensions';
import { registerPlanTool } from './plan';
import { registerDeparturesTool } from './departures';
import { registerServiceStatusTool } from './service-status';
import { registerVehicleStatusTool } from './vehicle-status';

export function registerGlobalTools(server: McpServer, context: MetroMcpContext, codec: RequestStateCodec<MetroRequestState>, tasks?: PlanTasks): void {
  registerFindTool(server, context);
  registerPlanTool(server, context, tasks);
  registerDeparturesTool(server, context);
  registerServiceStatusTool(server, context, codec);
  registerVehicleStatusTool(server, context);
}
