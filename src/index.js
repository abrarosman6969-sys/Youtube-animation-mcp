
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({
    name: "youtube-animation-mcp",
    version: "1.0.0"
  });

  server.registerTool(
    "make_animation_plan",
    {
      description: "Create a YouTube animation video plan",
      inputSchema: {
        topic: z.string(),
        duration: z.number().optional()
      }
    },
    async ({ topic, duration }) => ({
      content: [{
        type: "text",
        text: `Create a ${duration ?? 60}-second YouTube animation about ${topic}. Include scenes, narration and visual descriptions.`
      }]
    })
  );

  return server;
}

export default {
  fetch(request, env, ctx) {
    return createMcpHandler(createServer)(request, env, ctx);
  }
};
