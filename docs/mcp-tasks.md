# Background trip planning (beta)

Hosts can request background planning on MCP `2026-07-28`. Only `plan_trip` can return a task. Legacy hosts, requests without the Tasks capability and all other tools keep their ordinary responses. The service remains anonymous and sessionless.

## Host integration

Look for `io.modelcontextprotocol/tasks` in the `server/discover` extensions. With the pinned TypeScript SDK, register `TasksClientExtension` on a modern client and call `tasks.callTool` for `plan_trip`. Handle both possible outcomes. A host that always wants a synchronous plan should omit the extension from that request.

For a wire client, include this field in the normal `params._meta` envelope on the initial call and every follow-up.

```json
{
  "io.modelcontextprotocol/clientCapabilities": {
    "extensions": { "io.modelcontextprotocol/tasks": {} }
  }
}
```

A task response has `resultType: "task"`, a private `taskId`, a creation time, a five-minute lifetime and a suggested two-second polling interval. Send the ID as both `params.taskId` and the `Mcp-Name` header on `tasks/get`, `tasks/cancel` and `tasks/update`. Never put it in a URL, shared transcript, analytics event or request log. Anyone with the ID can retrieve or cancel that trip until it expires.

- Use `tasks/get` until status is `completed`, `failed` or `cancelled`. A completed task carries the tool result, including any tool-level `isError`. Use the plan's own freshness and `asOf` values when presenting it.
- Use `tasks/cancel` to stop a pending plan. Cancellation is cooperative. A terminal task keeps its status.
- Planning never asks for additional input. The SDK acknowledges `tasks/update` for existing tasks without changing them. Resolve ambiguous endpoints with the rider and make a fresh planning call.
- An unknown or expired ID returns `-32602`. There is no task list, recovery by user identity or session cookie.

## Status subscriptions

Follow the [Tasks extension](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) and [base subscription protocol](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions). A host can send a modern `subscriptions/listen` POST with `Mcp-Method: subscriptions/listen`, the Tasks capability above and up to four IDs in `params.notifications.taskIds`. Include `text/event-stream` in `Accept`. Omit `Mcp-Name` on this request.

Check the first event, `notifications/subscriptions/acknowledged`, for the IDs accepted. Unknown and expired IDs are omitted. The server sends the current snapshot for each accepted task, then a `notifications/tasks` event when a pending task finishes. Every event carries `io.modelcontextprotocol/subscriptionId` in `params._meta`. The stream ends with a successful response to the original request after all tasks finish or expire. Closing a stream leaves the task available for polling until expiry.

The pinned SDK implements task polling. Its HTTP router handles subscriptions before extension dispatch and knows only the core filters. A narrow adapter handles the task filter after SDK validation. The adapter checks pending tasks every two seconds, stops on disconnect and never subscribes to a task outside the acknowledged set.

## Storage and operations

The `JOURNEY_TASKS` binding enables this capability in a dedicated SQLite Durable Object namespace. Each call creates one object named by the digest of a random 256-bit bearer ID. The object saves an AES-GCM encrypted request and replaces it with the encrypted result once the planner finishes. Keys derive from `MCP_REQUEST_STATE_KEY` via HKDF with a task-specific context. Secret rotation can make outstanding tasks unreadable. The object also stores timestamps and status. Cancellation drops the saved payload.

The creation transaction queues an alarm. The alarm schedules cleanup before running the same planner used by synchronous calls. Access expires five minutes after creation even if the cleanup alarm runs late. The cleanup alarm deletes the object's data. Responses use `Cache-Control: private, no-store`. Automatic invocation logs are disabled because requests carry the credential in a header. Keep upstream proxies and clients from logging that header and body as well.

Run `bunx vitest run --config vitest.workers.config.ts tests/workers/mcp-tasks.test.ts` for local Worker coverage. To check a deployment, run `bun scripts/probe-tasks.ts https://transitmcp.com`. This uses the SDK to plan from Dupont Circle to Metro Center, verifies the subscription stream over HTTP, polls the final result and checks that cancellation preserves a completed task. The summary reports transport success separately from trip outcome and itinerary count. A completed task with unavailable data still requires investigation of the feeds.
