/** 在手动组合各服务的测试中按宿主顺序启动投影、工具根和 Agent 工厂。 */
import { Service, type Context } from '@deepseek-ai/cordis'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'

export function installTools(ctx: Context): ToolRuntime {
  const tools = new ToolRuntime(ctx)
  tools.setRoot(new NativeToolRegistry())
  return tools
}

export async function installAgentLoop(ctx: Context): Promise<AgentLoop> {
  if (!ctx.get('tools')) installTools(ctx)
  await ctx.systemPrompt[Service.init]()
  await ctx.agents[Service.init]()
  const loop = new AgentLoop(ctx, AgentLoop.Config({}))
  await loop[Service.init]()
  return loop
}
