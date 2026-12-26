import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

// Preserve the draft vocabulary in tools/list. Apply the same conditional
// requirements at execution time through the SDK's Standard Schema validator.
const address = z.object({ street: z.string().optional(), city: z.string().optional() });
const contact = z.strictObject({
  name: z.string().optional(), address: address.optional().meta({ $ref: '#/$defs/address' }),
  contactMethod: z.enum(['phone', 'email']).optional(), phone: z.string().optional(), email: z.string().optional(),
}).refine(value => value[value.contactMethod ?? 'email'] !== undefined, 'Missing selected contact method').meta({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $defs: { address: { $anchor: 'addressDef', type: 'object', properties: { street: { type: 'string' }, city: { type: 'string' } } } },
  allOf: [{ anyOf: [{ required: ['phone'] }, { required: ['email'] }] }],
  if: { properties: { contactMethod: { const: 'phone' } }, required: ['contactMethod'] },
  then: { required: ['phone'] }, else: { required: ['email'] },
});

export function registerSchemaFixtures(server: McpServer) {
  server.registerTool('json_schema_2020_12_tool', {
    description: 'Validate contact data with JSON Schema 2020-12.', inputSchema: contact,
  }, data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }));
  server.registerTool('test_custom_header', {
    description: 'Echo a string mirrored in the request header.',
    inputSchema: z.object({ value: z.string().meta({ 'x-mcp-header': 'value' }) }),
  }, ({ value }) => ({ content: [{ type: 'text', text: value }] }));
}
