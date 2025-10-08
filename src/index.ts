import { createServer } from '@modelcontextprotocol/sdk';
import Fastify from 'fastify';
import { registerWorkItemTools } from './tools/workItems.js';
import { envOrThrow } from './tools/utils.js';

// Validate env early
const ADO_ORG_URL = envOrThrow('ADO_ORG_URL');
const ADO_PROJECT = envOrThrow('ADO_PROJECT');
// PAT optional but recommended for server-side auth
const PORT = parseInt(process.env.PORT || '3000', 10);

const app = Fastify({ logger: true });

const server = createServer({
  name: 'azure-devops-mcp-selfhosted',
  version: '0.2.0'
});

registerWorkItemTools(server);

// HTTP (streamable) endpoint
app.post('/', async (req, reply) => {
  const body = await req.body;
  const response = await server.handleHTTP(body as any);
  reply.header('Content-Type', 'application/json');
  return reply.send(response);
});

// SSE endpoint
app.get('/sse', async (req, reply) => {
  return server.handleSSE(req.raw, reply.raw);
});

app.get('/healthz', async () => ({ ok: true }));

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  app.log.info(`MCP server up on :${PORT}`);
  app.log.info(`ADO_ORG_URL: ${ADO_ORG_URL} | ADO_PROJECT: ${ADO_PROJECT}`);
});
