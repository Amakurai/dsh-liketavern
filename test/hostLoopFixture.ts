/** 在手动组合各服务的测试中按宿主顺序启动投影、工具根和 Agent 工厂。 */
import { Service, type Context } from '@deepseek-ai/cordis'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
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
  // PTC 按会话投影读取目录和策略。直接构造服务时需显式完成 Cordis 的启动步骤。
  await ctx.get('workingDirectory')?.[Service.init]()
  await ctx.get('sandboxPolicy')?.[Service.init]()
  const loop = new AgentLoop(ctx, AgentLoop.Config({}))
  await loop[Service.init]()
  return loop
}
