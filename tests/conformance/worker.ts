// Only the local referee build uses this entrypoint. Production has no import
// path to the diagnostic catalog or runtime switch that could enable it.
import worker from '../../src/index';
import type { Env } from '../../src/types';
import { createDiagnosticServer } from './fixtures';

export { RegionFeedHub } from '../../src/index';

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (env.ENVIRONMENT !== 'development' || new URL(request.url).hostname !== '127.0.0.1') {
      return Promise.resolve(new Response(null, { status: 403 }));
    }
    return worker.fetch(request, env, ctx, createDiagnosticServer);
  },
};
