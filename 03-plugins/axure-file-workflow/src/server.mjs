import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { TOOLS, createDispatcher } from './tools.mjs';

const dispatch = createDispatcher();
const server = new Server({ name: 'axure-file-mcp-local', version: '0.3.2' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS.map(({ method, ...tool }) => tool) }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  try {
    const value = await dispatch(request.params.name, request.params.arguments ?? {});
    return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close(); });
await server.connect(new StdioServerTransport());
