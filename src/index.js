import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { runMakeAnimationPlan, SUPPORTED_STYLES, LIMITS } from "./planner.js";

function createServer() {
  const server = new McpServer({
    name: "youtube-animation-mcp",
    version: "1.0.0"
  });

  server.registerTool(
    "make_animation_plan",
    {
      description:
        "Create a structured YouTube animation plan as JSON: concept and hook, scene-by-scene breakdown with exact durations, Bengali voiceover, visuals, camera, character actions, background and sound effects, synchronized Bengali captions (with SRT), and an ending with call to action. " +
        "Template-based: it does not research the topic, generate audio, render video, or use YouTube analytics or trends.",
      inputSchema: {
        topic: z.string().describe("Video topic, 3-200 characters. Any language."),
        duration: z
          .number()
          .optional()
          .describe(
            `Total video length in whole seconds, ${LIMITS.durationMin}-${LIMITS.durationMax}. Default ${LIMITS.durationDefault}.`
          ),
        style: z
          .enum(SUPPORTED_STYLES)
          .optional()
          .describe("Visual style. Default 2d-cartoon.")
      }
    },
    // The planner validates all input itself and returns a structured
    // { isError: true } result instead of throwing.
    async ({ topic, duration, style }) =>
      runMakeAnimationPlan({ topic, duration, style })
  );

  return server;
}

export default {
  fetch(request, env, ctx) {
    return createMcpHandler(createServer)(request, env, ctx);
  }
};
