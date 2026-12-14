/** 用真实默认 REPL 运行手写异步函数，通过模型可见的 inspect 输出核对业务结果。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

export function hasRunCode(ctx: Context, agent: Agent): boolean {
  return ctx.tools.getAll(agent).some(tool => tool.name === 'run_code')
}

export async function runPtcFixture(ctx: Context, input: {
  agent: Agent; callId: ToolCallId; name: 'run_code'; signal: AbortSignal
  arguments: { code: string; description: string }
}) {
  const { agent, callId: id, name, signal } = input
  const code = `inspect(JSON.stringify({result: await (async () => {\n${input.arguments.code}\n})()}))`
  const batch = await ctx.tools.execute({ agent, signal, toolStep: ToolStep.capture(ctx.tools, agent), calls: [{
    type: 'tool-call', id, name, arguments: JSON.stringify({ ...input.arguments, code }),
  }] })
  const result = batch.results[0]!.result
  if (result.isError) return result
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('run_code 没有返回模型可见的文本')
  const value: unknown = JSON.parse(block.text)
  return { ...result, value }
}
