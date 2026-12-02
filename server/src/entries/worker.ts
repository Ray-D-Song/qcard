import type { ExecutionContext } from '@cloudflare/workers-types'
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { type WorkerBindings, createCloudflareDeps } from '../adapters/cloudflare.js'
import type { CardGenJobParams, ChatJobParams, GradeJobParams, QuizJobParams } from '../adapters/types.js'
import { createApp } from '../app.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'
import {
  executeCardGenAgentJob,
  executeGradeAgentJob,
  executeQuizAgentJob,
} from '../workflows/quiz-workflow.js'

export class QuizWorkflow extends WorkflowEntrypoint<WorkerBindings, QuizJobParams> {
  async run(event: WorkflowEvent<QuizJobParams>, step: WorkflowStep): Promise<void> {
    const deps = await createCloudflareDeps(this.env, 'https://workflow.local')
    await executeQuizAgentJob(deps, event.payload, {
      do: (name, fn) => step.do(name, fn as never) as Promise<never>,
    })
  }
}

export class QuizGradeWorkflow extends WorkflowEntrypoint<WorkerBindings, GradeJobParams> {
  async run(event: WorkflowEvent<GradeJobParams>, step: WorkflowStep): Promise<void> {
    const deps = await createCloudflareDeps(this.env, 'https://workflow.local')
    await executeGradeAgentJob(deps, event.payload, {
      do: (name, fn) => step.do(name, fn as never) as Promise<never>,
    })
  }
}

export class ChatWorkflow extends WorkflowEntrypoint<WorkerBindings, ChatJobParams> {
  async run(event: WorkflowEvent<ChatJobParams>, step: WorkflowStep): Promise<void> {
    const deps = await createCloudflareDeps(this.env, 'https://workflow.local')
    await executeChatAgentJob(deps, event.payload, {
      do: (name, fn) => step.do(name, fn as never) as Promise<never>,
    })
  }
}

export class CardGenWorkflow extends WorkflowEntrypoint<WorkerBindings, CardGenJobParams> {
  async run(event: WorkflowEvent<CardGenJobParams>, step: WorkflowStep): Promise<void> {
    const deps = await createCloudflareDeps(this.env, 'https://workflow.local')
    await executeCardGenAgentJob(deps, event.payload, {
      do: (name, fn) => step.do(name, fn as never) as Promise<never>,
    })
  }
}

const app = createApp((c) => {
  const ctxObj = c as unknown as { env: WorkerBindings; executionCtx?: ExecutionContext }
  const waitUntil = ctxObj.executionCtx
    ? (p: Promise<unknown>) => ctxObj.executionCtx!.waitUntil(p)
    : undefined
  return createCloudflareDeps(ctxObj.env, c.req.url, waitUntil)
})

export default {
  async fetch(request: Request, env: WorkerBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx as never)
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request)
    }
    return app.fetch(request, env, ctx as never)
  },
}
