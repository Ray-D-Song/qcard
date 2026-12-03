import { detectCloudflareAiVision } from '@qcard/shared'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createNodeDeps, getNodeSqlJs } from '../src/adapters/node.js'
import { createApp } from '../src/app.js'
import {
  type AgentContentPart,
  type AiToolRunner,
  consumeSseReasoningStream,
  summarizeKnowledgeCoverage,
} from '../src/services/ai.js'
import { parseDocxToMarkdown } from '../src/services/document-parser.js'

function contentToString(content: string | null | undefined | AgentContentPart[]): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

function createMockToolRunner(): AiToolRunner {
  let quizRound = 0
  return {
    async runTurn(_target, messages) {
      const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
      const last = messages[messages.length - 1]

      // 1. Quiz Generation Agent Loop
      if (sys.includes('自主出题 Agent')) {
        if (last?.role === 'user') {
          return {
            assistantText: '',
            reasoningSnippet: '先查看知识库目录',
            toolCalls: [{ id: 'tc-list', name: 'list_knowledge_sections', arguments: {} }],
          }
        }
        if (last?.role === 'tool' && last.name === 'list_knowledge_sections') {
          return {
            assistantText: '',
            reasoningSnippet: '读取知识库分块',
            toolCalls: [{ id: 'tc-read', name: 'read_knowledge_chunks', arguments: { indices: [0, 1] } }],
          }
        }
        if (last?.role === 'tool' && last.name === 'read_knowledge_chunks') {
          quizRound += 1
          return {
            assistantText: '',
            reasoningSnippet: '逐题调用工具生成题目',
            toolCalls: [
              {
                id: 'tc-q1',
                name: 'add_quiz_question',
                arguments: {
                  conceptName: 'CAP 定理',
                  conceptDescription: '分布式系统的一致性、可用性与分区容错权衡',
                  questionType: 'mcq',
                  prompt: `第 ${quizRound} 轮：在网络分区发生时，分布式系统必须在哪些属性间权衡？`,
                  hint: '思考分布式系统中网络分区（P）是否可避免。',
                  options: ['一致性与可用性', '持久性与原子性', '延迟与吞吐', '扩展性与安全性'],
                  correctAnswer: '一致性与可用性',
                  explanation: 'P 必须容忍，因此只能在 C 与 A 之间权衡。',
                },
              },
              {
                id: 'tc-q2',
                name: 'add_quiz_question',
                arguments: {
                  conceptName: 'Raft 共识',
                  conceptDescription: '基于 Leader 的强一致性共识算法',
                  questionType: 'boolean',
                  prompt: 'Raft 中只有 Leader 可以处理客户端写请求。',
                  options: ['正确', '错误'],
                  correctAnswer: '正确',
                  explanation: 'Raft 强依赖单一 Leader 串行化日志复制。',
                },
              },
            ],
          }
        }
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            {
              id: 'tc-done',
              name: 'finish_quiz',
              arguments: { summary: '已完成 CAP 与 Raft 题目生成' },
            },
          ],
        }
      }

      // 2b. Coverage Evaluation Agent (check before generic '评估 Agent')
      if (sys.includes('知识覆盖度评估 Agent')) {
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            {
              id: 'tc-cov',
              name: 'report_diagnostic_coverage',
              arguments: {
                diagnosticCoverage: 90,
                coverageNote: 'Agent 重新核对目录后确认已覆盖 90% 核心知识点',
              },
            },
          ],
        }
      }

      // 2. Grading & Memory Profile Revision Agent
      if (sys.includes('评估 Agent')) {
        const userMsg = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)
        const ids = Array.from(userMsg.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]!)
        const isFirst = userMsg.includes('首次摸底建档')
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            ...ids.map((id, idx) => ({
              id: `tc-g-${idx}`,
              name: 'grade_question',
              arguments: {
                questionId: id,
                isCorrect: idx === 0 || !isFirst,
                gradingNote: idx === 0 || !isFirst ? '准确' : '请复习 Raft Leader 职责',
              },
            })),
            {
              id: 'tc-c-1',
              name: 'update_concept_mastery',
              arguments: {
                name: 'CAP 定理',
                description: '分布式权衡原则',
                suggestedMastery: 90,
                misconceptions: [],
              },
            },
            {
              id: 'tc-c-2',
              name: 'update_concept_mastery',
              arguments: {
                name: 'Raft 共识',
                description: 'Leader-based 共识',
                suggestedMastery: isFirst ? 35 : 90,
                misconceptions: isFirst ? ['混淆 Raft Leader 写路径'] : [],
              },
            },
            {
              id: 'tc-commit',
              name: 'commit_memory_profile',
              arguments: {
                overallSummary: isFirst ? '初版摸底：CAP 掌握较好，Raft 仍需加强' : '二次做题后掌握度明显提升',
                deltaSummary: isFirst ? '完成首次摸底，建立记忆档案 v1' : 'Raft 共识掌握度从 35% 提升至 85%',
                diagnosticCoverage: isFirst ? 60 : 85,
                coverageNote: isFirst
                  ? '已覆盖 CAP 与 Raft 基础，尚余部分章节待摸底'
                  : '已覆盖 85% 核心知识点，主要分布式一致性考点已评估',
              },
            },
          ],
        }
      }

      // 3. Auxiliary Model Question Follow-Up Suggestions
      if (sys.includes('问题建议器')) {
        return {
          assistantText: '为什么只有 Leader 能处理写请求？\n如果 Follower 收到写请求会怎样？\nRaft 怎么选出新 Leader？',
          reasoningSnippet: '',
          toolCalls: [],
        }
      }

      // 4. Question Follow-Up Tutor Chat
      if (sys.includes('AI 错题辅导助教')) {
        const qText = typeof last?.content === 'string' ? last.content : ''
        const longReasoning = `先核对题目与知识库原文关于 Raft 的核心约束：${'Leader 负责串行化全部客户端写请求并复制到多数派节点；'.repeat(8)}`
        return {
          assistantText: `针对你的追问「${qText}」：Raft 协议只有 Leader 可以接收写请求并向 Follower 复制日志。`,
          reasoningSnippet: longReasoning.slice(0, 240),
          reasoningText: longReasoning,
          toolCalls: [],
        }
      }

      // 4. Anki Flashcard Agent
      if (last?.role === 'user') {
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            { id: 'tc-flist', name: 'list_knowledge_sections', arguments: {} },
            {
              id: 'tc-fplan',
              name: 'plan_flashcards',
              arguments: { plannedCount: 2, rationale: '围绕 Raft 与 CAP 两个核心高频概念各自制卡 1 张' },
            },
          ],
        }
      }
      if (last?.role === 'tool') {
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            {
              id: 'tc-fc-1',
              name: 'create_flashcard',
              arguments: {
                conceptName: 'Raft 共识',
                cardType: 'basic',
                front: 'Raft 算法中由谁负责接收并复制写请求日志？',
                back: 'Leader 节点负责接收所有写请求并向 Follower 复制日志。',
                tags: ['distributed', 'raft'],
              },
            },
            {
              id: 'tc-fc-2',
              name: 'create_flashcard',
              arguments: {
                conceptName: 'CAP 定理',
                cardType: 'cloze',
                front: 'CAP 定理指出当网络分区发生时，系统只能在 {{c1::一致性(C)}} 与 {{c2::可用性(A)}} 间抉择。',
                back: '网络分区（P）在分布式系统中不可避免。',
                tags: ['distributed', 'cap'],
              },
            },
            {
              id: 'tc-fc-done',
              name: 'finish_flashcards',
              arguments: { summary: '已生成 2 张 Anki 卡片' },
            },
          ],
        }
      }

      return {
        assistantText: '',
        reasoningSnippet: '',
        toolCalls: [{ id: 'tc-fc-end', name: 'finish_flashcards', arguments: { summary: '完成' } }],
      }
    },
  }
}

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? ''
  return raw.split(';')[0] ?? ''
}

async function waitForQuizStatus(
  app: ReturnType<typeof createApp>,
  sessionId: string,
  cookie: string,
  pendingStatus: 'generating' | 'grading'
) {
  for (let i = 0; i < 60; i++) {
    const res = await app.request(`/api/quizzes/${sessionId}`, {
      headers: { Cookie: cookie },
    })
    const data = (await res.json()) as {
      session: {
        id: string
        mode: string
        status: string
        score: number | null
        generationLogs: Array<{ step: string; status: string }>
      }
      questions: Array<{ id: string }>
      memoryProfile: { version: number } | null
    }
    if (data.session.status !== pendingStatus) {
      return data
    }
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out waiting for quiz ${pendingStatus}`)
}

async function waitForQuizReady(
  app: ReturnType<typeof createApp>,
  sessionId: string,
  cookie: string
) {
  return waitForQuizStatus(app, sessionId, cookie, 'generating')
}

async function waitForChatReply(
  app: ReturnType<typeof createApp>,
  questionId: string,
  assistantMessageId: string,
  cookie: string
) {
  for (let i = 0; i < 60; i++) {
    const res = await app.request(`/api/quizzes/questions/${questionId}/messages`, {
      headers: { Cookie: cookie },
    })
    const data = (await res.json()) as {
      messages: Array<{
        id: string
        role: string
        status: string
        content: string
        reasoning: string
        errorMessage: string
      }>
    }
    const target = data.messages.find((m) => m.id === assistantMessageId)
    if (target && target.status !== 'generating') return target
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Timed out waiting for chat job')
}

async function waitForCardGenJob(
  app: ReturnType<typeof createApp>,
  projectId: string,
  cookie: string
) {
  for (let i = 0; i < 60; i++) {
    const res = await app.request(`/api/projects/${projectId}/cards/jobs`, {
      headers: { Cookie: cookie },
    })
    const data = (await res.json()) as {
      job: {
        id: string
        status: string
        plannedCount: number
        createdCount: number
        rationale: string
        errorMessage: string
        generationLogs: Array<{ step: string; status: string; detail: string }>
      } | null
    }
    if (data.job && data.job.status !== 'generating') return data.job
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Timed out waiting for card generation job')
}

describe('QCard POC End-to-End', () => {
  it('enforces first-user admin, registration toggle, and tenant isolation', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: createMockToolRunner() })

    const r1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@qcard.dev', name: 'Admin', password: 'password123' }),
    })
    expect(r1.status).toBe(201)
    const d1 = (await r1.json()) as { user: { role: string }; token?: string }
    expect(d1.user.role).toBe('admin')
    expect(typeof d1.token).toBe('string')
    const adminCookie = extractCookie(r1)

    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@qcard.dev', password: 'password123' }),
    })
    expect(loginRes.status).toBe(200)
    const loginData = (await loginRes.json()) as { token?: string }
    expect(typeof loginData.token).toBe('string')

    const bearerMe = await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${loginData.token}` },
    })
    expect(bearerMe.status).toBe(200)

    const r2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user2@qcard.dev', name: 'User2', password: 'password123' }),
    })
    expect(r2.status).toBe(201)
    const d2 = (await r2.json()) as { user: { role: string } }
    expect(d2.user.role).toBe('user')
    const user2Cookie = extractCookie(r2)

    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Admin Private Deck', description: '' }),
    })
    const projData = (await projRes.json()) as { project: { id: string } }

    const forbiddenRead = await app.request(`/api/projects/${projData.project.id}`, {
      headers: { Cookie: user2Cookie },
    })
    expect(forbiddenRead.status).toBe(404)

    const nonAdminToggle = await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: user2Cookie },
      body: JSON.stringify({ registrationEnabled: false }),
    })
    expect(nonAdminToggle.status).toBe(403)

    const adminToggle = await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ registrationEnabled: false }),
    })
    expect(adminToggle.status).toBe(200)

    const r3 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'blocked@qcard.dev', name: 'Blocked', password: 'password123' }),
    })
    expect(r3.status).toBe(403)
  })

  it('parses DOCX OOXML into structured markdown', () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>分布式共识基础</w:t></w:r></w:p>
          <w:p><w:r><w:t>Raft 将共识拆解为领导者选举与日志复制。</w:t></w:r></w:p>
        </w:body>
      </w:document>`

    const docxBytes = zipSync({
      'word/document.xml': new TextEncoder().encode(docXml),
    })

    const md = parseDocxToMarkdown(docxBytes)
    expect(md).toContain('# 分布式共识基础')
    expect(md).toContain('Raft 将共识拆解为领导者选举与日志复制。')
  })

  it('runs full POC loop with tool-calling Agent: upload -> diagnostic -> profile v1 -> cards & FSRS -> .apkg -> practice -> profile v2', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: createMockToolRunner() })

    const regRes = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'learner@qcard.dev', name: 'Learner', password: 'password123' }),
    })
    const cookie = extractCookie(regRes)

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '分布式系统', description: 'POC 测试' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const form = new FormData()
    form.append(
      'files',
      new File(
        ['# CAP 定理\n分区容错时权衡 C 和 A。\n\n# Raft 共识\nLeader 负责处理写请求。'],
        'notes.md',
        { type: 'text/markdown' }
      )
    )
    const upRes = await app.request(`/api/projects/${project.id}/documents`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form,
    })
    expect(upRes.status).toBe(201)

    const q1Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ questionCount: 4 }),
    })
    expect(q1Res.status).toBe(202)
    const q1Created = (await q1Res.json()) as { session: { id: string; mode: string; status: string } }
    expect(q1Created.session.mode).toBe('diagnostic')

    const q1Data = await waitForQuizReady(app, q1Created.session.id, cookie)
    expect(q1Data.session.status).toBe('in_progress')
    expect(q1Data.session.generationLogs).toHaveLength(4)
    expect(q1Data.session.generationLogs.every((l) => l.status === 'done')).toBe(true)
    expect(q1Data.questions).toHaveLength(2)

    const sub1Res = await app.request(`/api/quizzes/${q1Data.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [
          { questionId: q1Data.questions[0]!.id, userAnswer: '一致性与可用性' },
          { questionId: q1Data.questions[1]!.id, userAnswer: '错误' },
        ],
      }),
    })
    expect(sub1Res.status).toBe(202)
    const sub1Queued = (await sub1Res.json()) as { session: { status: string } }
    expect(sub1Queued.session.status).toBe('grading')
    const sub1Data = await waitForQuizStatus(app, q1Data.session.id, cookie, 'grading')
    expect(sub1Data.session.status).toBe('completed')
    expect(sub1Data.session.score).toBe(50)
    expect(sub1Data.memoryProfile?.version).toBe(1)
    expect(sub1Data.session.generationLogs.some((l) => l.step === 'grade_commit' && l.status === 'done')).toBe(
      true
    )

    const sugRes = await app.request(`/api/quizzes/questions/${q1Data.questions[1]!.id}/suggestions`, {
      headers: { Cookie: cookie },
    })
    expect(sugRes.status).toBe(200)
    const sugData = (await sugRes.json()) as { suggestions: string[]; model: string }
    expect(sugData.suggestions).toHaveLength(3)
    expect(sugData.suggestions[0]).toContain('Leader')

    const chatRes = await app.request(`/api/quizzes/questions/${q1Data.questions[1]!.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '为什么不是所有节点都接收写请求？' }],
      }),
    })
    expect(chatRes.status).toBe(202)
    const chatQueued = (await chatRes.json()) as { assistantMessage: { id: string } }
    const chatDone = await waitForChatReply(app, q1Data.questions[1]!.id, chatQueued.assistantMessage.id, cookie)
    expect(chatDone.status).toBe('completed')
    expect(chatDone.content).toContain('Raft')
    expect(chatDone.reasoning).toContain('核心约束')
    expect(chatDone.reasoning.length).toBeGreaterThan(240)

    const saveMyAi = await app.request('/api/auth/me/ai-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'cloudflare_ai',
        model: '@cf/qwen/qwen3.8-27b',
        auxModel: '@cf/meta/llama-3.1-8b-instruct-fast',
      }),
    })
    expect(saveMyAi.status).toBe(200)
    const saveMyAiData = (await saveMyAi.json()) as { aiConfig: { model: string; auxModel: string } }
    expect(saveMyAiData.aiConfig.model).toBe('@cf/qwen/qwen3.8-27b')
    expect(saveMyAiData.aiConfig.auxModel).toBe('@cf/meta/llama-3.1-8b-instruct-fast')

    const genCardsRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ preferWeak: true, cardTypes: ['basic', 'cloze'] }),
    })
    expect(genCardsRes.status).toBe(202)
    const genQueued = (await genCardsRes.json()) as { job: { id: string; status: string } }
    expect(genQueued.job.status).toBe('generating')

    const finishedJob = await waitForCardGenJob(app, project.id, cookie)
    expect(finishedJob.status).toBe('completed')
    expect(finishedJob.plannedCount).toBe(2)
    expect(finishedJob.createdCount).toBe(2)
    expect(finishedJob.rationale).toContain('Raft')
    expect(finishedJob.generationLogs.length).toBe(4)
    expect(finishedJob.generationLogs.every((l) => l.status === 'done')).toBe(true)

    const cardsListRes = await app.request(`/api/projects/${project.id}/cards`, {
      headers: { Cookie: cookie },
    })
    const cardsListData = (await cardsListRes.json()) as { cards: Array<{ id: string }> }
    expect(cardsListData.cards.length).toBe(2)

    const revRes = await app.request(`/api/cards/${cardsListData.cards[0]!.id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ rating: 3, durationMs: 2500 }),
    })
    expect(revRes.status).toBe(200)
    const revData = (await revRes.json()) as { card: { reps: number } }
    expect(revData.card.reps).toBe(1)

    const apkgRes = await app.request(`/api/projects/${project.id}/cards/export.apkg`, {
      headers: { Cookie: cookie },
    })
    expect(apkgRes.status).toBe(200)
    const apkgBytes = new Uint8Array(await apkgRes.arrayBuffer())
    const unzipped = unzipSync(apkgBytes)
    expect(unzipped['collection.anki2']).toBeDefined()
    expect(unzipped['media']).toBeDefined()

    const sqlJs = await getNodeSqlJs()
    const ankiDb = new sqlJs.Database(unzipped['collection.anki2'])
    expect(ankiDb.exec('SELECT COUNT(*) FROM notes')[0]?.values[0]?.[0]).toBe(2)
    expect(ankiDb.exec('SELECT COUNT(*) FROM cards')[0]?.values[0]?.[0]).toBe(2)
    ankiDb.close()

    const q2Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'weak_focus', questionCount: 4 }),
    })
    expect(q2Res.status).toBe(202)
    const q2Created = (await q2Res.json()) as { session: { id: string; mode: string } }
    expect(q2Created.session.mode).toBe('weak_focus')
    const q2Data = await waitForQuizReady(app, q2Created.session.id, cookie)

    const sub2Res = await app.request(`/api/quizzes/${q2Data.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [
          { questionId: q2Data.questions[0]!.id, userAnswer: '一致性与可用性' },
          { questionId: q2Data.questions[1]!.id, userAnswer: '正确' },
        ],
      }),
    })
    expect(sub2Res.status).toBe(202)
    const sub2Data = await waitForQuizStatus(app, q2Data.session.id, cookie, 'grading')
    expect(sub2Data.session.status).toBe('completed')
    expect(sub2Data.session.score).toBe(100)
    expect(sub2Data.memoryProfile?.version).toBe(2)
    expect(sub2Data.memoryProfile?.diagnosticCoverage).toBe(100)
    expect(sub2Data.memoryProfile?.coverageNote).toContain('100%')

    const covRes = await app.request(`/api/projects/${project.id}/coverage`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    expect(covRes.status).toBe(200)
    const covData = (await covRes.json()) as { diagnosticCoverage: number; coverageNote: string }
    expect(covData.diagnosticCoverage).toBe(100)
    expect(covData.coverageNote).toContain('100%')

    const projDetailAfterCov = (await (
      await app.request(`/api/projects/${project.id}`, { headers: { Cookie: cookie } })
    ).json()) as { memoryProfile?: { diagnosticCoverage: number; coverageNote: string } }
    expect(projDetailAfterCov.memoryProfile?.diagnosticCoverage).toBe(100)
    expect(projDetailAfterCov.memoryProfile?.coverageNote).toContain('100%')

    const q3Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    expect(q3Res.status).toBe(202)
    const q3Created = (await q3Res.json()) as { session: { id: string; mode: string } }
    expect(q3Created.session.mode).toBe('diagnostic')
    const q3Data = await waitForQuizReady(app, q3Created.session.id, cookie)
    expect(
      (q3Data.session.generationLogs as Array<{ step: string; detail?: string }>).some(
        (l) => l.step === 'agent_planning' && l.detail?.includes('增量摸底')
      )
    ).toBe(true)

    const hintRes = await app.request(`/api/quizzes/questions/${q3Data.questions[0]!.id}/hint`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    expect(hintRes.status).toBe(200)
    const hintData = (await hintRes.json()) as { hint: string; hintViewed: boolean }
    expect(hintData.hint).toContain('网络分区')
    expect(hintData.hintViewed).toBe(true)

    const draftRes = await app.request(`/api/quizzes/${q3Created.session.id}/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [{ questionId: q3Data.questions[0]!.id, userAnswer: '一致性与可用性' }],
      }),
    })
    expect(draftRes.status).toBe(200)
    const draftData = (await draftRes.json()) as { ok: boolean; savedCount: number }
    expect(draftData.savedCount).toBe(1)

    const reloadQuizRes = await app.request(`/api/quizzes/${q3Created.session.id}`, {
      headers: { Cookie: cookie },
    })
    const reloadedQuiz = (await reloadQuizRes.json()) as {
      questions: Array<{ userAnswer: string | null; hintViewed: boolean }>
    }
    expect(reloadedQuiz.questions[0]!.userAnswer).toBe('一致性与可用性')
    expect(reloadedQuiz.questions[0]!.hintViewed).toBe(true)

    const delInProgressRes = await app.request(`/api/quizzes/${q3Created.session.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    })
    expect(delInProgressRes.status).toBe(200)
    const checkDeletedRes = await app.request(`/api/quizzes/${q3Created.session.id}`, {
      headers: { Cookie: cookie },
    })
    expect(checkDeletedRes.status).toBe(404)
  })

  it('imports .zip bundle with markdown + images, serves assets securely, and embeds media into .apkg', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    let capturedImageUrl = ''

    const imageAwareToolRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        for (const msg of messages) {
          const text = typeof msg.content === 'string' ? msg.content : ''
          const match = text.match(/\/api\/projects\/[^/]+\/assets\/[a-zA-Z0-9-]+/)
          if (match) capturedImageUrl = match[0]
        }

        if (sys.includes('自主出题 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [{ id: 'tc-r', name: 'read_knowledge_chunks', arguments: { indices: [0] } }],
            }
          }
          if (last?.role === 'tool' && last.name === 'read_knowledge_chunks') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'tc-add',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '与门符号',
                    questionType: 'boolean',
                    prompt: `下图表示与门电路符号。\n\n![与门电路符号](${capturedImageUrl})`,
                    options: ['正确', '错误'],
                    correctAnswer: '正确',
                    explanation: '矩形或 D 形符号表示与门。',
                  },
                },
                { id: 'tc-fin', name: 'finish_quiz', arguments: { summary: 'ok' } },
              ],
            }
          }
        }

        if (sys.includes('评估 Agent')) {
          const userMsg = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)
          const id = userMsg.match(/"id":\s*"([^"]+)"/)?.[1] ?? ''
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              { id: 'tc-g', name: 'grade_question', arguments: { questionId: id, isCorrect: true, gradingNote: '正确' } },
              {
                id: 'tc-u',
                name: 'update_concept_mastery',
                arguments: { name: '与门符号', description: '逻辑门基础', suggestedMastery: 60, misconceptions: [] },
              },
              {
                id: 'tc-c',
                name: 'commit_memory_profile',
                arguments: { overallSummary: '已掌握与门电路符号', deltaSummary: '建立数电记忆档案 v1' },
              },
            ],
          }
        }

        if (last?.role === 'user') {
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [{ id: 'tc-rk', name: 'read_knowledge_chunks', arguments: { indices: [0] } }],
          }
        }

        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [
            {
              id: 'tc-cf',
              name: 'create_flashcard',
              arguments: {
                conceptName: '与门符号',
                cardType: 'basic',
                front: `识别该逻辑门电路符号：\n![与门电路符号](${capturedImageUrl})`,
                back: '与门（AND）',
                tags: ['数电'],
              },
            },
            { id: 'tc-ff', name: 'finish_flashcards', arguments: { summary: 'done' } },
          ],
        }
      },
    }

    const app = createApp(deps, { aiRunner: imageAwareToolRunner })
    const reg1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zip1@qcard.dev', name: 'ZipUser', password: 'password123' }),
    })
    const cookie1 = extractCookie(reg1)

    const reg2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zip2@qcard.dev', name: 'OtherUser', password: 'password123' }),
    })
    const cookie2 = extractCookie(reg2)

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ title: '数电', description: '' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    const zipBytes = zipSync({
      '__MACOSX/._notes.md': new TextEncoder().encode('ignored'),
      '数电知识点合集.md': new TextEncoder().encode('# 逻辑门\n\n![与门电路符号](assets/figure-01.png)'),
      'assets/figure-01.png': fakePng,
    })

    const form = new FormData()
    form.append('files', new File([zipBytes], '数电知识点合集_含图片.zip', { type: 'application/zip' }))

    const upRes = await app.request(`/api/projects/${project.id}/documents`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
      body: form,
    })
    expect(upRes.status).toBe(201)
    const upData = (await upRes.json()) as {
      documents: Array<{ id: string; filename: string }>
      assetsCount: number
    }
    expect(upData.documents).toHaveLength(1)
    expect(upData.assetsCount).toBe(1)

    const previewRes = await app.request(
      `/api/projects/${project.id}/documents/${upData.documents[0]!.id}/preview`,
      { headers: { Cookie: cookie1 } }
    )
    const previewData = (await previewRes.json()) as { markdownContent: string }
    const assetUrlMatch = previewData.markdownContent.match(/\/api\/projects\/[^/]+\/assets\/[a-zA-Z0-9-]+/)
    expect(assetUrlMatch).not.toBeNull()
    const assetUrl = assetUrlMatch![0]

    const assetRes = await app.request(assetUrl, { headers: { Cookie: cookie1 } })
    expect(assetRes.status).toBe(200)
    expect(new Uint8Array(await assetRes.arrayBuffer())).toEqual(fakePng)

    const otherAssetRes = await app.request(assetUrl, { headers: { Cookie: cookie2 } })
    expect(otherAssetRes.status).toBe(404)

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ questionCount: 3 }),
    })
    expect(qRes.status).toBe(202)
    const qCreated = (await qRes.json()) as { session: { id: string } }
    const qData = await waitForQuizReady(app, qCreated.session.id, cookie1)

    const qSubRes = await app.request(`/api/quizzes/${qCreated.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ answers: [{ questionId: qData.questions[0]!.id, userAnswer: '正确' }] }),
    })
    expect(qSubRes.status).toBe(202)
    const qSubData = await waitForQuizStatus(app, qCreated.session.id, cookie1, 'grading')
    expect(qSubData.session.status).toBe('completed')

    const cardGenRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ count: 3, preferWeak: true, cardTypes: ['basic'] }),
    })
    expect(cardGenRes.status).toBe(202)
    await waitForCardGenJob(app, project.id, cookie1)

    const apkgRes = await app.request(`/api/projects/${project.id}/cards/export.apkg`, {
      headers: { Cookie: cookie1 },
    })
    expect(apkgRes.status).toBe(200)
    const apkgZip = unzipSync(new Uint8Array(await apkgRes.arrayBuffer()))
    const mediaMap = JSON.parse(new TextDecoder().decode(apkgZip.media)) as Record<string, string>
    expect(Object.keys(mediaMap)).toEqual(['0'])
    expect(mediaMap['0']).toMatch(/^qcard_.*\.png$/)
    expect(apkgZip['0']).toEqual(fakePng)
  })

  it('auto-detects CF AI vision, enforces global/personal multimodal caps, and passes handwritten images to grading and chat', async () => {
    expect(detectCloudflareAiVision('@cf/qwen/qwen3.8-27b')).toBe(true)
    expect(detectCloudflareAiVision('@cf/meta/llama-4-scout-17b-16e-instruct')).toBe(true)
    expect(detectCloudflareAiVision('@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toBe(false)
    expect(detectCloudflareAiVision('@cf/meta/llama-3.1-8b-instruct-fast')).toBe(false)

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    deps.ai = {
      cfAiBinding: {
        async run() {
          return { response: '' }
        },
        async models(params) {
          if (params?.search?.includes('future-vl-model')) {
            return [
              {
                name: '@cf/custom/future-vl-model',
                task: { name: 'Image-to-Text' },
                tags: ['vision', 'multimodal'],
              },
            ]
          }
          return []
        },
        async toMarkdown() {
          return []
        },
      },
    }

    let gradingImageUrlsCount = 0
    let chatImageUrlsCount = 0

    const visionRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]

        if (sys.includes('自主出题 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'tc-q1',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '微积分求导',
                    questionType: 'short_answer',
                    prompt: '请写出 f(x) = x^3 + 2x 的导数推导过程。',
                    hint: '利用幂函数求导法则。',
                    options: [],
                    correctAnswer: "f'(x) = 3x^2 + 2",
                    explanation: '逐项求导即可。',
                  },
                },
                { id: 'tc-fin', name: 'finish_quiz', arguments: { summary: 'ok' } },
              ],
            }
          }
        }

        if (sys.includes('评估 Agent')) {
          const userContent = messages[1]?.content
          if (Array.isArray(userContent)) {
            gradingImageUrlsCount = userContent.filter(
              (p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')
            ).length
          }
          const userMsg = contentToString(userContent as string | AgentContentPart[] | undefined)
          const id = userMsg.match(/"id":\s*"([^"]+)"/)?.[1] ?? ''
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              {
                id: 'tc-g',
                name: 'grade_question',
                arguments: { questionId: id, isCorrect: true, gradingNote: '手写推导步骤清晰正确' },
              },
              {
                id: 'tc-u',
                name: 'update_concept_mastery',
                arguments: { name: '微积分求导', description: '基础求导', suggestedMastery: 92, misconceptions: [] },
              },
              {
                id: 'tc-c',
                name: 'commit_memory_profile',
                arguments: { overallSummary: '掌握求导', deltaSummary: '建立档案 v1' },
              },
            ],
          }
        }

        if (sys.includes('错题辅导助教')) {
          chatImageUrlsCount = 0
          for (const m of messages) {
            if (m.role === 'user' && Array.isArray(m.content)) {
              chatImageUrlsCount += m.content.filter(
                (p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')
              ).length
            }
          }
          return { assistantText: '你的手写推导过程完全正确，第二步幂次化简准确。', reasoningSnippet: '', toolCalls: [] }
        }

        return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const app = createApp(deps, { aiRunner: visionRunner })
    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'vision@qcard.dev', name: 'VisionAdmin', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    // Catalog-assisted CF AI vision auto-detection
    const cfDetectRes = await app.request(
      `/api/auth/cf-model-vision?model=${encodeURIComponent('@cf/custom/future-vl-model')}`,
      { headers: { Cookie: cookie } }
    )
    expect(cfDetectRes.status).toBe(200)
    const cfDetect = (await cfDetectRes.json()) as { supportsVision: boolean; source: string }
    expect(cfDetect.supportsVision).toBe(true)
    expect(cfDetect.source).toBe('catalog')

    // Default CF AI model (@cf/qwen/qwen3.8-27b) auto-detects vision support = true
    const meDefaultRes = await app.request('/api/auth/me', { headers: { Cookie: cookie } })
    const meDefault = (await meDefaultRes.json()) as {
      capabilities: { supportsVision: boolean; systemSupportsVision: boolean }
    }
    expect(meDefault.capabilities.supportsVision).toBe(true)
    expect(meDefault.capabilities.systemSupportsVision).toBe(true)

    // Admin switches global config to OpenAI-compatible WITHOUT vision, then WITH vision
    await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        systemAiMode: 'openai_compatible',
        systemAiBaseUrl: 'https://api.example.com/v1',
        systemAiApiKey: 'sk-sys-key',
        systemAiModel: 'deepseek-chat',
        systemAiSupportsVision: false,
      }),
    })
    const adminAfterOff = (await (await app.request('/api/admin/settings', { headers: { Cookie: cookie } })).json()) as {
      systemAi: { mode: string; supportsVision: boolean }
    }
    expect(adminAfterOff.systemAi.mode).toBe('openai_compatible')
    expect(adminAfterOff.systemAi.supportsVision).toBe(false)

    const meOff = (await (await app.request('/api/auth/me', { headers: { Cookie: cookie } })).json()) as {
      capabilities: { supportsVision: boolean }
    }
    expect(meOff.capabilities.supportsVision).toBe(false)

    // Create project, upload markdown, upload handwritten PNG asset
    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '高数导数', description: '' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const mdForm = new FormData()
    mdForm.append('files', new File(['# 导数\n\n$(x^n)\' = n x^{n-1}$'], 'calc.md', { type: 'text/markdown' }))
    expect((await app.request(`/api/projects/${project.id}/documents`, { method: 'POST', headers: { Cookie: cookie }, body: mdForm })).status).toBe(201)

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8])
    const imgForm = new FormData()
    imgForm.append('file', new File([pngBytes], 'handwriting.png', { type: 'image/png' }))
    const assetUpRes = await app.request(`/api/projects/${project.id}/assets`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: imgForm,
    })
    expect(assetUpRes.status).toBe(201)
    const { asset } = (await assetUpRes.json()) as { asset: { url: string } }
    expect(asset.url).toContain(`/api/projects/${project.id}/assets/`)

    // Generate quiz while global supportsVision=false -> switch personal BYOK to vision=true
    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ questionCount: 3 }),
    })
    expect(qRes.status).toBe(202)
    const { session } = (await qRes.json()) as { session: { id: string } }
    const qData = await waitForQuizReady(app, session.id, cookie)
    const qId = qData.questions[0]!.id

    // Save draft with handwritten image only (no typed text), then verify reload
    const draftRes = await app.request(`/api/quizzes/${session.id}/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [{ questionId: qId, userAnswer: '', userImages: [asset.url] }],
      }),
    })
    expect(draftRes.status).toBe(200)

    const reloaded = (await (await app.request(`/api/quizzes/${session.id}`, { headers: { Cookie: cookie } })).json()) as {
      questions: Array<{ userImages: string[] }>
    }
    expect(reloaded.questions[0]!.userImages).toEqual([asset.url])

    // Enable vision in personal OpenAI-compatible config before grading
    await app.request('/api/auth/me/ai-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-user-vision',
        model: 'gpt-4o',
        supportsVision: true,
      }),
    })
    const meOn = (await (await app.request('/api/auth/me', { headers: { Cookie: cookie } })).json()) as {
      capabilities: { supportsVision: boolean }
    }
    expect(meOn.capabilities.supportsVision).toBe(true)

    // Submit and grade: grading agent should receive the handwritten image as data:image/png;base64,...
    const subRes = await app.request(`/api/quizzes/${session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [{ questionId: qId, userAnswer: '', userImages: [asset.url] }],
      }),
    })
    expect(subRes.status).toBe(202)
    const graded = await waitForQuizStatus(app, session.id, cookie, 'grading')
    expect(graded.session.status).toBe('completed')
    expect(gradingImageUrlsCount).toBe(1)

    // Follow-up chat with uploaded chat image receives both question handwritten image + chat image
    const chatRes = await app.request(`/api/quizzes/questions/${qId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '请检查我这两张图里的推导过程', images: [asset.url] }],
      }),
    })
    expect(chatRes.status).toBe(202)
    const chatQueued = (await chatRes.json()) as { assistantMessage: { id: string } }
    const chatDone = await waitForChatReply(app, qId, chatQueued.assistantMessage.id, cookie)
    expect(chatDone.status).toBe('completed')
    expect(chatDone.content).toContain('手写推导')
    expect(chatImageUrlsCount).toBe(2)

    // Switching personal config to CF text-only model auto-disables vision & rejects chat images
    await app.request('/api/auth/me/ai-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'cloudflare_ai',
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      }),
    })
    const blockedChatRes = await app.request(`/api/quizzes/questions/${qId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '再看图', images: [asset.url] }],
      }),
    })
    expect(blockedChatRes.status).toBe(400)
  })

  it('streams live reasoning and partial content to DB while ChatWorkflow is generating', async () => {
    // 1. Verify SSE parser handles OpenAI delta.reasoning_content and Workers AI <think> streams
    const encoder = new TextEncoder()
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"delta":{"reasoning_content":"第一步分析题干；"}}]}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"delta":{"reasoning_content":"第二步检查边界。"}}]}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"最终解答正文"}}]}\n\n')
        )
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    const progressEvents: Array<{ reasoning: string; content: string }> = []
    const parsedOpenAi = await consumeSseReasoningStream(sseBody, (p) => {
      progressEvents.push({ ...p })
    })
    expect(parsedOpenAi.reasoningText).toBe('第一步分析题干；第二步检查边界。')
    expect(parsedOpenAi.assistantText).toBe('最终解答正文')
    expect(progressEvents.length).toBeGreaterThanOrEqual(2)
    expect(progressEvents[0]!.reasoning).toContain('第一步分析题干')

    const cfThinkBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"response":"<thi"}\n\n'))
        controller.enqueue(encoder.encode('data: {"response":"nk>内部推理过程"}\n\n'))
        controller.enqueue(encoder.encode('data: {"response":"</think>真实结论"}\n\n'))
        controller.close()
      },
    })
    const cfEvents: Array<{ reasoning: string; content: string }> = []
    const parsedCf = await consumeSseReasoningStream(cfThinkBody, (p) => {
      cfEvents.push({ ...p })
    })
    expect(parsedCf.reasoningText).toBe('内部推理过程')
    expect(parsedCf.assistantText).toBe('真实结论')
    // Ensure partial "<thi" tag never leaked into streaming content
    expect(cfEvents.some((e) => e.content.includes('<thi'))).toBe(false)

    // 2. Verify live GET /messages exposes partial reasoning while status is still 'generating'
    let releaseChatTurn!: () => void
    const chatTurnGate = new Promise<void>((resolve) => {
      releaseChatTurn = resolve
    })
    let firstProgressFlushed!: () => void
    const firstProgressReady = new Promise<void>((resolve) => {
      firstProgressFlushed = resolve
    })

    const baseRunner = createMockToolRunner()
    const streamingRunner: AiToolRunner = {
      runTurn: baseRunner.runTurn,
      async runTurnStream(_target, _messages, _tools, _cf, options) {
        await options?.onProgress?.({ reasoning: '正在推导半加器 S 表达式...', content: '' })
        firstProgressFlushed()
        await chatTurnGate
        await options?.onProgress?.({
          reasoning: '正在推导半加器 S 表达式...\n化简完成。',
          content: 'S 与 Co 都正确时需要符合化简规范。',
        })
        return {
          assistantText: 'S 与 Co 都正确时需要符合化简规范。',
          reasoningSnippet: '正在推导半加器 S 表达式...',
          reasoningText: '正在推导半加器 S 表达式...\n化简完成。',
          toolCalls: [],
        }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: streamingRunner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'stream@qcard.dev', name: 'Streamer', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Stream Test' }),
    })
    const { project } = (await projRes.json()) as { project: { id: string } }

    const mdForm = new FormData()
    mdForm.append('files', new File(['# 共识机制\n\nRaft 与共识机制基础。'], 'raft.md', { type: 'text/markdown' }))
    const docRes = await app.request(`/api/projects/${project.id}/documents`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: mdForm,
    })
    expect(docRes.status).toBe(201)

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    expect(qRes.status).toBe(202)
    const { session } = (await qRes.json()) as { session: { id: string } }
    const ready = await waitForQuizReady(app, session.id, cookie)
    const qId = ready.questions[0]!.id

    const subRes = await app.request(`/api/quizzes/${session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ answers: [{ questionId: qId, userAnswer: 'test' }] }),
    })
    expect(subRes.status).toBe(202)
    await waitForQuizStatus(app, session.id, cookie, 'grading')

    const chatRes = await app.request(`/api/quizzes/questions/${qId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '没化简也算错吗？' }],
      }),
    })
    expect(chatRes.status).toBe(202)
    const { assistantMessage } = (await chatRes.json()) as { assistantMessage: { id: string } }

    await firstProgressReady
    // Give the serialized D1 flush promise a tick to settle while stream is still paused
    await new Promise((r) => setTimeout(r, 40))

    const liveRes = await app.request(`/api/quizzes/questions/${qId}/messages`, {
      headers: { Cookie: cookie },
    })
    expect(liveRes.status).toBe(200)
    const liveData = (await liveRes.json()) as {
      messages: Array<{ id: string; status: string; reasoning: string; content: string }>
    }
    const liveAssistant = liveData.messages.find((m) => m.id === assistantMessage.id)
    expect(liveAssistant?.status).toBe('generating')
    expect(liveAssistant?.reasoning).toContain('正在推导半加器 S 表达式')

    releaseChatTurn()
    const finished = await waitForChatReply(app, qId, assistantMessage.id, cookie)
    expect(finished.status).toBe('completed')
    expect(finished.reasoning).toContain('化简完成')
    expect(finished.content).toContain('符合化简规范')
  })

  it('tests OpenAI-compatible connectivity, aux model, and multimodal image capability for admin and users', async () => {
    const seenApiKeys: string[] = []
    let visionBehavior: 'ok' | 'http_error' | 'refusal' = 'ok'

    const probeRunner: AiToolRunner = {
      async runTurn(target, messages) {
        seenApiKeys.push(target.apiKey ?? '')
        const last = messages[messages.length - 1]
        const isImageProbe =
          Array.isArray(last?.content) && last.content.some((p) => p.type === 'image_url')
        if (isImageProbe) {
          if (visionBehavior === 'http_error') {
            throw new Error('AI 服务请求失败 (400): image_url is not supported for this model')
          }
          if (visionBehavior === 'refusal') {
            return {
              assistantText: '抱歉，我无法查看图片内容，仅支持纯文本对话。',
              reasoningSnippet: '',
              toolCalls: [],
            }
          }
          return {
            assistantText: '这是一张红色纯色图片，可以正常识别。',
            reasoningSnippet: '',
            toolCalls: [],
          }
        }
        return {
          assistantText: 'OK',
          reasoningSnippet: '',
          toolCalls: [],
        }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: probeRunner })

    // Register admin user
    const adminReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin-test@qcard.dev', name: 'Admin', password: 'password123' }),
    })
    const adminCookie = extractCookie(adminReg)

    // Register regular user
    const userReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user-test@qcard.dev', name: 'User', password: 'password123' }),
    })
    const userCookie = extractCookie(userReg)

    // Missing API key with no saved key returns 400
    const missingKeyRes = await app.request('/api/auth/me/ai-config/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({
        baseUrl: 'https://api.example.com/v1',
        apiKey: '',
        model: 'gpt-4o',
        testVision: true,
      }),
    })
    expect(missingKeyRes.status).toBe(400)

    // Admin tests system OpenAI config before saving (connection + auxModel + vision)
    const adminTestRes = await app.request('/api/admin/settings/test-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-admin-secret',
        model: 'gpt-4o',
        auxModel: 'gpt-4o-mini',
        testVision: true,
      }),
    })
    expect(adminTestRes.status).toBe(200)
    const adminTestJson = (await adminTestRes.json()) as {
      connection: { ok: boolean; model: string }
      auxConnection?: { ok: boolean; model: string }
      vision?: { ok: boolean; replyPreview?: string }
    }
    expect(adminTestJson.connection.ok).toBe(true)
    expect(adminTestJson.auxConnection?.ok).toBe(true)
    expect(adminTestJson.auxConnection?.model).toBe('gpt-4o-mini')
    expect(adminTestJson.vision?.ok).toBe(true)
    expect(adminTestJson.vision?.replyPreview).toContain('红色')

    // Save admin OpenAI config, then verify testing with masked key ('••••••••') reuses stored key
    await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        systemAiMode: 'openai_compatible',
        systemAiBaseUrl: 'https://api.example.com/v1',
        systemAiApiKey: 'sk-admin-saved',
        systemAiModel: 'gpt-4o',
      }),
    })
    seenApiKeys.length = 0
    const maskedAdminTest = await app.request('/api/admin/settings/test-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        baseUrl: 'https://api.example.com/v1',
        apiKey: '••••••••',
        model: 'gpt-4o',
        testVision: false,
      }),
    })
    expect(maskedAdminTest.status).toBe(200)
    expect(seenApiKeys).toContain('sk-admin-saved')

    // Save user personal OpenAI config & verify masked test with HTTP vision error and refusal text
    await app.request('/api/auth/me/ai-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({
        mode: 'openai_compatible',
        baseUrl: 'https://api.user.example/v1',
        apiKey: 'sk-user-saved',
        model: 'deepseek-chat',
        supportsVision: false,
      }),
    })

    visionBehavior = 'http_error'
    const userHttpErrRes = await app.request('/api/auth/me/ai-config/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({
        baseUrl: 'https://api.user.example/v1',
        apiKey: '••••••••',
        model: 'deepseek-chat',
        testVision: true,
      }),
    })
    expect(userHttpErrRes.status).toBe(200)
    const userHttpErrJson = (await userHttpErrRes.json()) as {
      connection: { ok: boolean }
      vision?: { ok: boolean; error?: string }
    }
    expect(userHttpErrJson.connection.ok).toBe(true)
    expect(userHttpErrJson.vision?.ok).toBe(false)
    expect(userHttpErrJson.vision?.error).toContain('image_url')

    visionBehavior = 'refusal'
    const userRefusalRes = await app.request('/api/auth/me/ai-config/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({
        baseUrl: 'https://api.user.example/v1',
        apiKey: '••••••••',
        model: 'deepseek-chat',
        testVision: true,
      }),
    })
    expect(userRefusalRes.status).toBe(200)
    const userRefusalJson = (await userRefusalRes.json()) as {
      connection: { ok: boolean }
      vision?: { ok: boolean; error?: string }
    }
    expect(userRefusalJson.connection.ok).toBe(true)
    expect(userRefusalJson.vision?.ok).toBe(false)
    expect(userRefusalJson.vision?.error).toContain('无法读取图片')
  })

  it('lists project-wide chat histories, tracks question chatMessageCount, and enforces isolation', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: createMockToolRunner() })

    const ownerReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'history-owner@qcard.dev', name: 'Owner', password: 'password123' }),
    })
    const ownerCookie = extractCookie(ownerReg)

    const otherReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'history-other@qcard.dev', name: 'Other', password: 'password123' }),
    })
    const otherCookie = extractCookie(otherReg)

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ title: 'Chat History Project' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const mdForm = new FormData()
    mdForm.append('files', new File(['# 共识\n\nRaft 领导者选举细节。'], 'raft.md', { type: 'text/markdown' }))
    expect(
      (
        await app.request(`/api/projects/${project.id}/documents`, {
          method: 'POST',
          headers: { Cookie: ownerCookie },
          body: mdForm,
        })
      ).status
    ).toBe(201)

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const { session } = (await qRes.json()) as { session: { id: string } }
    const ready = await waitForQuizReady(app, session.id, ownerCookie)
    const q1 = ready.questions[0]!

    const subRes = await app.request(`/api/quizzes/${session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ answers: [{ questionId: q1.id, userAnswer: 'test' }] }),
    })
    expect(subRes.status).toBe(202)
    const graded = await waitForQuizStatus(app, session.id, ownerCookie, 'grading')
    expect(graded.questions[0]?.chatMessageCount).toBe(0)

    // Initially empty project chat histories
    const emptyHistRes = await app.request(`/api/projects/${project.id}/chat-histories`, {
      headers: { Cookie: ownerCookie },
    })
    expect(emptyHistRes.status).toBe(200)
    expect(((await emptyHistRes.json()) as { histories: unknown[] }).histories).toHaveLength(0)

    // Send a follow-up question
    const chatRes = await app.request(`/api/quizzes/questions/${q1.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ messages: [{ role: 'user', content: '为什么领导者只保留单条日志路径？' }] }),
    })
    expect(chatRes.status).toBe(202)
    const queued = (await chatRes.json()) as { assistantMessage: { id: string } }
    await waitForChatReply(app, q1.id, queued.assistantMessage.id, ownerCookie)

    // Quiz endpoint now reports chatMessageCount = 2 (user + assistant)
    const quizAfter = (await (
      await app.request(`/api/quizzes/${session.id}`, { headers: { Cookie: ownerCookie } })
    ).json()) as { questions: Array<{ id: string; chatMessageCount?: number }> }
    expect(quizAfter.questions.find((q) => q.id === q1.id)?.chatMessageCount).toBe(2)

    // Project chat-histories returns the thread summary with embedded question
    const histRes = await app.request(`/api/projects/${project.id}/chat-histories`, {
      headers: { Cookie: ownerCookie },
    })
    expect(histRes.status).toBe(200)
    const histJson = (await histRes.json()) as {
      histories: Array<{
        questionId: string
        sessionId: string
        messageCount: number
        lastUserPreview: string
        lastAssistantPreview: string
        question: { id: string; conceptName: string }
      }>
    }
    expect(histJson.histories).toHaveLength(1)
    expect(histJson.histories[0]!.questionId).toBe(q1.id)
    expect(histJson.histories[0]!.messageCount).toBe(2)
    expect(histJson.histories[0]!.lastUserPreview).toContain('领导者')
    expect(histJson.histories[0]!.lastAssistantPreview.length).toBeGreaterThan(0)
    expect(histJson.histories[0]!.question.conceptName).toBe(q1.conceptName)

    // Global /api/chat/question-histories lists cross-project question follow-ups with projectTitle
    const globalHistRes = await app.request('/api/chat/question-histories', {
      headers: { Cookie: ownerCookie },
    })
    expect(globalHistRes.status).toBe(200)
    const globalHistJson = (await globalHistRes.json()) as {
      histories: Array<{ projectId: string; projectTitle: string; questionId: string; messageCount: number }>
    }
    expect(globalHistJson.histories).toHaveLength(1)
    expect(globalHistJson.histories[0]!.questionId).toBe(q1.id)
    expect(globalHistJson.histories[0]!.projectId).toBe(project.id)
    expect(globalHistJson.histories[0]!.projectTitle.length).toBeGreaterThan(0)

    const otherGlobalHistRes = await app.request('/api/chat/question-histories', {
      headers: { Cookie: otherCookie },
    })
    expect(otherGlobalHistRes.status).toBe(200)
    expect(((await otherGlobalHistRes.json()) as { histories: unknown[] }).histories).toHaveLength(0)

    // Another tenant cannot view histories
    const otherRes = await app.request(`/api/projects/${project.id}/chat-histories`, {
      headers: { Cookie: otherCookie },
    })
    expect(otherRes.status).toBe(404)

    // Clearing messages removes thread from project chat-histories
    const delRes = await app.request(`/api/quizzes/questions/${q1.id}/messages`, {
      method: 'DELETE',
      headers: { Cookie: ownerCookie },
    })
    expect(delRes.status).toBe(200)
    const afterDel = (await (
      await app.request(`/api/projects/${project.id}/chat-histories`, { headers: { Cookie: ownerCookie } })
    ).json()) as { histories: unknown[] }
    expect(afterDel.histories).toHaveLength(0)
  })

  it('passes historical tested questions to grading agent and never resets coverage to 25 across quizzes', async () => {
    // 1. Unit check: summarizeKnowledgeCoverage matches tokenized phrases & exceeds 25% without hard cap
    const multiChunks = [
      { chunkIndex: 0, heading: '1. 反演律（德摩根律）', content: '逻辑代数的德摩根定律变换。' },
      { chunkIndex: 1, heading: '2. CMOS 门电路与三态输出', content: 'PMOS 上拉与 NMOS 下拉。' },
      { chunkIndex: 2, heading: '3. 二进制与格雷码转换', content: '相邻两位异或转换。' },
      { chunkIndex: 3, heading: '4. 卡诺图化简冗余圈', content: '消除冗余项。' },
      { chunkIndex: 4, heading: '5. 半加器与全加器', content: 'S 与 Co 表达式。' },
      { chunkIndex: 5, heading: '6. 双 JK 触发器时序', content: '特性方程与次态表。' },
      { chunkIndex: 6, heading: '7. DAC 分辨率与精度', content: '数模转换位宽。' },
      { chunkIndex: 7, heading: '8. ROM 与 RAM 容量扩展', content: '字扩展与位扩展。' },
    ]
    const snap = summarizeKnowledgeCoverage(
      multiChunks,
      ['反函数与德摩根律', 'CMOS 与三态输出', '格雷码转换', '卡诺图化简', '半加器', 'JK 触发器'],
      { testedQuestionsCount: 8 }
    )
    expect(snap.matchedChunks).toBeGreaterThanOrEqual(6)
    expect(snap.fallbackPercentage).toBeGreaterThan(25)

    // 2. E2E check: Round 1 establishes 45% -> Round 2 passes historical questions & keeps >= 45% even if agent under-reports 25%
    let gradePromptRound = 0
    let secondRoundSawHistory = false
    const conceptsRound1 = ['反函数与德摩根律', 'CMOS 与三态输出', '格雷码转换']
    const conceptsRound2 = ['卡诺图化简冗余圈', '半加器与全加器', 'JK 触发器时序']

    let quizGenRound = 0
    const runner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]

        if (sys.includes('出题 Agent')) {
          if (last?.role === 'user') {
            quizGenRound += 1
            const batch = quizGenRound === 1 ? conceptsRound1 : conceptsRound2
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                ...batch.map((c, idx) => ({
                  id: `q_${quizGenRound}_${idx}`,
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: c,
                    conceptDescription: `${c} 核心要点`,
                    questionType: 'short_answer',
                    prompt: `第${quizGenRound}轮测试：请简述${c}的核心原理。`,
                    options: [],
                    correctAnswer: `${c}核心原理`,
                    explanation: '详见教材章节。',
                    hint: '回想关键定义。',
                  },
                })),
                {
                  id: `fin_${quizGenRound}`,
                  name: 'finish_quiz_generation',
                  arguments: { quizSummary: `第${quizGenRound}轮测验` },
                },
              ],
            }
          }
          return { assistantText: 'done', reasoningSnippet: '', toolCalls: [] }
        }

        let coverageAgentCalls = 0
        if (sys.includes('覆盖度评估 Agent')) {
          coverageAgentCalls += 1
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              {
                id: 'cov_manual',
                name: 'report_diagnostic_coverage',
                arguments: {
                  coveredChunkIndices: [0, 1, 2, 3],
                  diagnosticCoverage: 50,
                  coverageNote: '已覆盖前 4 章内容',
                },
              },
            ],
          }
        }

        if (sys.includes('学习评估 Agent')) {
          const userMsg = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)
          if (last?.role === 'user') {
            gradePromptRound += 1
            if (gradePromptRound === 2) {
              secondRoundSawHistory =
                userMsg.includes('历史已完成测验记录') && userMsg.includes('反函数与德摩根律')
            }
            const parsedIds = Array.from(userMsg.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]!)
            const roundConcepts = gradePromptRound === 1 ? conceptsRound1 : conceptsRound2
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                ...parsedIds.map((id, idx) => ({
                  id: `gr_${gradePromptRound}_${idx}`,
                  name: 'grade_question',
                  arguments: { questionId: id, isCorrect: true, gradingNote: '回答正确' },
                })),
                ...roundConcepts.map((c, idx) => ({
                  id: `uc_${gradePromptRound}_${idx}`,
                  name: 'update_concept_mastery',
                  arguments: { name: c, suggestedMastery: 88, misconceptions: [] },
                })),
                {
                  id: `cm_${gradePromptRound}`,
                  name: 'commit_memory_profile',
                  arguments: {
                    overallSummary: '稳步推进',
                    deltaSummary: '新增知识点建档',
                    // Deliberately pass 25 on round 2 to simulate conservative LLM output;
                    // with no new docs uploaded, cumulative coverage must not regress below 45!
                    diagnosticCoverage: 25,
                    coverageNote: '已完成部分章节测验',
                  },
                },
              ],
            }
          }
          return { assistantText: 'done', reasoningSnippet: '', toolCalls: [] }
        }

        return { assistantText: 'OK', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: runner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cov-acc@qcard.dev', name: 'CovUser', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '数字逻辑摸底' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const mdContent = multiChunks
      .map((c) => `## ${c.heading}\n\n${c.content}${' 详细解析与例题推导过程补充说明，确保每个知识点分块超过分块阈值。'.repeat(25)}`)
      .join('\n\n')
    const mdForm = new FormData()
    mdForm.append('files', new File([mdContent], 'logic.md', { type: 'text/markdown' }))
    expect(
      (
        await app.request(`/api/projects/${project.id}/documents`, {
          method: 'POST',
          headers: { Cookie: cookie },
          body: mdForm,
        })
      ).status
    ).toBe(201)

    // Quiz 1
    const q1Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const { session: s1 } = (await q1Res.json()) as { session: { id: string } }
    const s1Ready = await waitForQuizReady(app, s1.id, cookie)
    await app.request(`/api/quizzes/${s1.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: s1Ready.questions.map((q) => ({ questionId: q.id, userAnswer: 'ok' })),
      }),
    })
    await waitForQuizStatus(app, s1.id, cookie, 'grading')

    // Re-evaluate coverage after Quiz 1 -> hits signature ledger deterministically at 38% (3 / 8 chunks), repeat call stays identical
    const evalRes = await app.request(`/api/projects/${project.id}/coverage`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    expect(evalRes.status).toBe(200)
    const eval1 = (await evalRes.json()) as { diagnosticCoverage: number; coveredChunkCount: number }
    expect(eval1.diagnosticCoverage).toBe(38)
    expect(eval1.coveredChunkCount).toBe(3)

    const evalRepeat = await app.request(`/api/projects/${project.id}/coverage`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    expect(evalRepeat.status).toBe(200)
    const eval2 = (await evalRepeat.json()) as { diagnosticCoverage: number; coveredChunkCount: number }
    expect(eval2.diagnosticCoverage).toBe(eval1.diagnosticCoverage)
    expect(eval2.coveredChunkCount).toBe(eval1.coveredChunkCount)

    // Quiz 2 -> grading agent sees historical tested questions and increases coverage from 50% to 75% (6/8)
    const q2Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const { session: s2 } = (await q2Res.json()) as { session: { id: string } }
    const s2Ready = await waitForQuizReady(app, s2.id, cookie)
    await app.request(`/api/quizzes/${s2.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: s2Ready.questions.map((q) => ({ questionId: q.id, userAnswer: 'ok' })),
      }),
    })
    await waitForQuizStatus(app, s2.id, cookie, 'grading')

    expect(secondRoundSawHistory).toBe(true)
    const projDetail = (await (
      await app.request(`/api/projects/${project.id}`, { headers: { Cookie: cookie } })
    ).json()) as { memoryProfile: { diagnosticCoverage: number; concepts: Array<{ name: string }> } }
    expect(projDetail.memoryProfile.concepts.length).toBe(6)
    expect(projDetail.memoryProfile.diagnosticCoverage).toBeGreaterThanOrEqual(75)
  })

  it('plans Anki card count autonomously by Agent and keeps coverage deterministic across repeated re-evaluations and new docs', async () => {
    let coverageRunCount = 0
    let flashcardSawExistingStats = false
    let flashcardSawWrongQuestion = false

    const agentRunner: AiToolRunner = {
      async runTurn(_target, messages, tools, _cf, turnOpts) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        const firstUser = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)

        if (sys.includes('自主 Anki 制卡 Agent')) {
          if (last?.role === 'user') {
            flashcardSawExistingStats = firstUser.includes('各知识点现有卡片统计')
            flashcardSawWrongQuestion = firstUser.includes('近期答错/待加强题目')
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'f-sec', name: 'list_knowledge_sections', arguments: {} },
                {
                  id: 'f-plan',
                  name: 'plan_flashcards',
                  arguments: {
                    plannedCount: 3,
                    rationale: '针对答错的卡诺图化简和时序触发器共规划 3 张原子卡片',
                  },
                },
              ],
            }
          }
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              {
                id: 'f-c1',
                name: 'create_flashcard',
                arguments: {
                  conceptName: '卡诺图化简',
                  cardType: 'basic',
                  front: '卡诺图合并相邻 1 格时，每次圈选的数量必须是？',
                  back: '2 的整数次幂（1、2、4、8...）',
                  tags: ['logic'],
                },
              },
              {
                id: 'f-c2',
                name: 'create_flashcard',
                arguments: {
                  conceptName: 'JK 触发器',
                  cardType: 'cloze',
                  front: 'JK 触发器当 J=1, K=1 时输出状态会 {{c1::翻转}}。',
                  back: 'Q^{n+1} = ¬Q^n',
                  tags: ['logic'],
                },
              },
              {
                id: 'f-c3',
                name: 'create_flashcard',
                arguments: {
                  conceptName: '卡诺图化简',
                  cardType: 'basic',
                  front: '什么是卡诺图中的冗余圈？',
                  back: '圈内所有最小项已被其他主蕴含项完全覆盖的圈。',
                  tags: ['logic'],
                },
              },
              // Extra card beyond plannedCount (3) should be rejected cleanly by cap guard
              {
                id: 'f-c4-overcap',
                name: 'create_flashcard',
                arguments: {
                  conceptName: '冗余项',
                  cardType: 'basic',
                  front: '超出规划的卡片',
                  back: '不应写入',
                  tags: ['logic'],
                },
              },
              { id: 'f-done', name: 'finish_flashcards', arguments: { summary: '完成 3 张' } },
            ],
          }
        }

        if (sys.includes('覆盖度审计 Agent')) {
          coverageRunCount += 1
          // Assert deterministic temperature 0 is passed for chunk classification
          expect(turnOpts?.temperature).toBe(0)
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              {
                id: 'cov-ledger',
                name: 'report_diagnostic_coverage',
                arguments: {
                  coveredChunkIndices: [0, 1],
                  coverageNote: '已覆盖前两章',
                },
              },
            ],
          }
        }

        if (sys.includes('出题 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'qr1', name: 'read_knowledge_chunks', arguments: { indices: [0, 1] } },
                {
                  id: 'qq1',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '卡诺图化简',
                    questionType: 'short_answer',
                    prompt: '如何识别卡诺图冗余圈？',
                    options: [],
                    correctAnswer: '检查是否所有格都被覆盖',
                    explanation: '无独立最小项即可删去。',
                    hint: '看有没有孤立 1',
                    sourceChunkIndices: [0],
                  },
                },
                {
                  id: 'qq2',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: 'JK 触发器',
                    questionType: 'short_answer',
                    prompt: '写出 J=K=1 时 JK 触发器行为',
                    options: [],
                    correctAnswer: '翻转',
                    explanation: '特性方程决定',
                    hint: 'Q* = ¬Q',
                    sourceChunkIndices: [1],
                  },
                },
                {
                  id: 'qq3',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '组合逻辑竞争冒险',
                    questionType: 'boolean',
                    prompt: '增加冗余项可消除部分竞争冒险。',
                    options: ['正确', '错误'],
                    correctAnswer: '正确',
                    explanation: '代数消元',
                    hint: '看卡诺图相邻切圈',
                    sourceChunkIndices: [0],
                  },
                },
                { id: 'qf', name: 'finish_quiz', arguments: { summary: '完成出题' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }

        if (sys.includes('学习评估 Agent')) {
          if (last?.role === 'user') {
            const ids = Array.from(firstUser.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]!)
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                ...ids.map((id, i) => ({
                  id: `g-${i}`,
                  name: 'grade_question',
                  arguments: { questionId: id, isCorrect: i === 2, gradingNote: i === 2 ? '对' : '误区待补' },
                })),
                {
                  id: 'c-1',
                  name: 'update_concept_mastery',
                  arguments: { name: '卡诺图化简', suggestedMastery: 45, misconceptions: ['漏看冗余圈'] },
                },
                {
                  id: 'c-2',
                  name: 'update_concept_mastery',
                  arguments: { name: 'JK 触发器', suggestedMastery: 50, misconceptions: ['次态方程记忆混淆'] },
                },
                {
                  id: 'cm',
                  name: 'commit_memory_profile',
                  arguments: {
                    overallSummary: '前两章有薄弱点',
                    deltaSummary: '建档 v1',
                    coverageNote: '已测前两章',
                    coveredChunkIndices: [0, 1],
                  },
                },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }

        // Ensure unused tools parameter doesn't complain
        void tools
        return { assistantText: 'OK', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: agentRunner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'plan-ledger@qcard.dev', name: 'Planner', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '稳定进度与自主制卡测试' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    // Doc 1 with 4 distinct chunks (>600 chars per section so chunkMarkdown splits into 4 chunks; 2 covered -> 50%)
    const pad = '这是该章节的详尽推导与典型例题解析内容，用于展开核心公式与定义说明。'.repeat(22)
    const doc1 = new FormData()
    doc1.append(
      'files',
      new File(
        [
          `# 1. 卡诺图\n卡诺图化简规则。${pad}\n\n# 2. JK 触发器\n翻转特性。${pad}\n\n# 3. 编码器\n优先编码。${pad}\n\n# 4. 译码器\n3-8 译码器。${pad}`,
        ],
        'ch1.md',
        { type: 'text/markdown' }
      )
    )
    expect(
      (
        await app.request(`/api/projects/${project.id}/documents`, {
          method: 'POST',
          headers: { Cookie: cookie },
          body: doc1,
        })
      ).status
    ).toBe(201)

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const { session } = (await qRes.json()) as { session: { id: string } }
    const ready = await waitForQuizReady(app, session.id, cookie)
    await app.request(`/api/quizzes/${session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: ready.questions.map((q) => ({ questionId: q.id, userAnswer: '错误' })),
      }),
    })
    await waitForQuizStatus(app, session.id, cookie, 'grading')

    // Call /coverage 3 times with unchanged docs & quizzes -> 0 LLM calls because signature matches grading ledger!
    const c1 = (await (
      await app.request(`/api/projects/${project.id}/coverage`, { method: 'POST', headers: { Cookie: cookie } })
    ).json()) as { diagnosticCoverage: number; coveredChunkCount: number; totalChunkCount: number }
    const c2 = (await (
      await app.request(`/api/projects/${project.id}/coverage`, { method: 'POST', headers: { Cookie: cookie } })
    ).json()) as { diagnosticCoverage: number }
    expect(c1.diagnosticCoverage).toBe(50)
    expect(c1.coveredChunkCount).toBe(2)
    expect(c1.totalChunkCount).toBe(4)
    expect(c2.diagnosticCoverage).toBe(50)
    expect(coverageRunCount).toBe(0)

    // Upload Doc 2 with 4 new chunks -> signature invalidates, coverage recalculates deterministically to 2/8 = 25%
    const doc2 = new FormData()
    doc2.append(
      'files',
      new File(
        [
          `# 5. ROM\n只读存储器。${pad}\n\n# 6. RAM\n随机访问。${pad}\n\n# 7. DAC\n转换器。${pad}\n\n# 8. ADC\n逐次逼近。${pad}`,
        ],
        'ch2.md',
        { type: 'text/markdown' }
      )
    )
    expect(
      (
        await app.request(`/api/projects/${project.id}/documents`, {
          method: 'POST',
          headers: { Cookie: cookie },
          body: doc2,
        })
      ).status
    ).toBe(201)

    const cAfterDoc = (await (
      await app.request(`/api/projects/${project.id}/coverage`, { method: 'POST', headers: { Cookie: cookie } })
    ).json()) as { diagnosticCoverage: number; coveredChunkCount: number; totalChunkCount: number }
    expect(coverageRunCount).toBe(1)
    expect(cAfterDoc.coveredChunkCount).toBe(2)
    expect(cAfterDoc.totalChunkCount).toBe(8)
    expect(cAfterDoc.diagnosticCoverage).toBe(25)

    // Repeat call after new doc hits new signature immediately (still coverageRunCount = 1, same 25%)
    const cAfterDocRepeat = (await (
      await app.request(`/api/projects/${project.id}/coverage`, { method: 'POST', headers: { Cookie: cookie } })
    ).json()) as { diagnosticCoverage: number }
    expect(coverageRunCount).toBe(1)
    expect(cAfterDocRepeat.diagnosticCoverage).toBe(25)

    // Agent autonomous Anki generation without passing count (async 202 + progress logs)
    const cardGenRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ preferWeak: true, cardTypes: ['basic', 'cloze'] }),
    })
    expect(cardGenRes.status).toBe(202)
    const cardJobDone = await waitForCardGenJob(app, project.id, cookie)
    expect(cardJobDone.status).toBe('completed')
    expect(cardJobDone.plannedCount).toBe(3)
    expect(cardJobDone.createdCount).toBe(3)
    expect(cardJobDone.rationale).toContain('规划 3 张')
    expect(cardJobDone.generationLogs).toHaveLength(4)
    expect(cardJobDone.generationLogs.every((l) => l.status === 'done')).toBe(true)
    expect(flashcardSawExistingStats).toBe(true)
    expect(flashcardSawWrongQuestion).toBe(true)

    const listedCardsRes = await app.request(`/api/projects/${project.id}/cards`, {
      headers: { Cookie: cookie },
    })
    const listedCards = (await listedCardsRes.json()) as { cards: Array<{ id: string }> }
    expect(listedCards.cards).toHaveLength(3)
  })

  it('evaluates Anki typed and handwritten answers via AI and suggests FSRS ratings', async () => {
    let seenImageUrisCount = 0

    const evalRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (sys.includes('Anki 主动回忆评估助教')) {
          if (Array.isArray(last?.content)) {
            seenImageUrisCount += last.content.filter((p) => p.type === 'image_url').length
          }
          const userStr = contentToString(last?.content as string | AgentContentPart[] | undefined)
          const studentAnswerLine = userStr.match(/学生文字回答：([^\n]*)/)?.[1] ?? ''
          const hasCorrect = studentAnswerLine.includes('翻转')
          return {
            assistantText: '',
            reasoningSnippet: '',
            toolCalls: [
              {
                id: 'eval_1',
                name: 'submit_card_evaluation',
                arguments: {
                  isCorrect: hasCorrect || seenImageUrisCount > 0,
                  accuracyScore: hasCorrect ? 92 : seenImageUrisCount > 0 ? 85 : 25,
                  suggestedRating: hasCorrect ? 4 : seenImageUrisCount > 0 ? 3 : 1,
                  feedback: hasCorrect
                    ? '准确答出 J=K=1 时输出翻转的核心特性！'
                    : seenImageUrisCount > 0
                      ? '手写公式推导清晰，建议评分良好。'
                      : '漏掉了翻转条件，建议重来巩固。',
                },
              },
            ],
          }
        }
        if (sys.includes('出题 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'eq1',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: 'JK 触发器',
                    questionType: 'short_answer',
                    prompt: 'JK 触发器 J=1, K=1 的功能是什么？',
                    options: [],
                    correctAnswer: '翻转',
                    explanation: '特性方程',
                    hint: '计数翻转',
                  },
                },
                { id: 'eqf', name: 'finish_quiz', arguments: { summary: 'ok' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        if (sys.includes('学习评估 Agent')) {
          if (last?.role === 'user') {
            const firstUser = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)
            const qId = firstUser.match(/"id":\s*"([^"]+)"/)?.[1] ?? 'q'
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'eg1', name: 'grade_question', arguments: { questionId: qId, isCorrect: true, gradingNote: '对' } },
                {
                  id: 'ec1',
                  name: 'update_concept_mastery',
                  arguments: { name: 'JK 触发器', suggestedMastery: 70, misconceptions: [] },
                },
                {
                  id: 'ecm',
                  name: 'commit_memory_profile',
                  arguments: { overallSummary: 'ok', deltaSummary: 'ok', diagnosticCoverage: 100, coverageNote: 'ok' },
                },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        if (sys.includes('自主 Anki 制卡 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'ep', name: 'plan_flashcards', arguments: { plannedCount: 1, rationale: '1张卡' } },
                {
                  id: 'ecard',
                  name: 'create_flashcard',
                  arguments: {
                    conceptName: 'JK 触发器',
                    cardType: 'basic',
                    front: 'JK 触发器在 J=1, K=1 时发生什么状态变化？',
                    back: '状态翻转（Q^{n+1} = ¬Q^n）',
                    tags: ['jk'],
                  },
                },
                { id: 'edone', name: 'finish_flashcards', arguments: { summary: 'done' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        return { assistantText: 'OK', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: evalRunner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'card-eval@qcard.dev', name: 'Reviewer', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    // Enable vision on user's BYOK so image upload in card review is accepted
    await app.request('/api/auth/me/ai-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-vision',
        model: 'gpt-4o',
        supportsVision: true,
      }),
    })

    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Review Eval Project' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    const docForm = new FormData()
    docForm.append('files', new File(['# JK 触发器\n\n当 J=1, K=1 时状态翻转。'], 'jk.md', { type: 'text/markdown' }))
    expect(
      (await app.request(`/api/projects/${project.id}/documents`, { method: 'POST', headers: { Cookie: cookie }, body: docForm })).status
    ).toBe(201)

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const { session } = (await qRes.json()) as { session: { id: string } }
    const ready = await waitForQuizReady(app, session.id, cookie)
    await app.request(`/api/quizzes/${session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ answers: [{ questionId: ready.questions[0]!.id, userAnswer: '翻转' }] }),
    })
    await waitForQuizStatus(app, session.id, cookie, 'grading')

    const genRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ preferWeak: true, cardTypes: ['basic'] }),
    })
    expect(genRes.status).toBe(202)
    await waitForCardGenJob(app, project.id, cookie)

    const cardsRes = await app.request(`/api/projects/${project.id}/cards`, { headers: { Cookie: cookie } })
    const { cards } = (await cardsRes.json()) as { cards: Array<{ id: string }> }
    const cardId = cards[0]!.id

    // Empty answer & no image -> 400
    const emptyEval = await app.request(`/api/cards/${cardId}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ userAnswer: '   ' }),
    })
    expect(emptyEval.status).toBe(400)

    // Accurate text answer -> suggestedRating = 4
    const goodEval = await app.request(`/api/cards/${cardId}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ userAnswer: '输出会翻转，即次态取反。' }),
    })
    expect(goodEval.status).toBe(200)
    const goodJson = (await goodEval.json()) as {
      isCorrect: boolean
      accuracyScore: number
      suggestedRating: number
      feedback: string
    }
    expect(goodJson.isCorrect).toBe(true)
    expect(goodJson.accuracyScore).toBe(92)
    expect(goodJson.suggestedRating).toBe(4)

    // Wrong text answer -> suggestedRating = 1
    const badEval = await app.request(`/api/cards/${cardId}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ userAnswer: '保持不变' }),
    })
    expect(badEval.status).toBe(200)
    expect(((await badEval.json()) as { suggestedRating: number }).suggestedRating).toBe(1)

    // Handwritten PNG upload evaluation -> resolves data URI and passes to vision evaluator
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    const imgForm = new FormData()
    imgForm.append('file', new File([pngBytes], 'jk_note.png', { type: 'image/png' }))
    const assetUp = await app.request(`/api/projects/${project.id}/assets`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: imgForm,
    })
    expect(assetUp.status).toBe(201)
    const { asset } = (await assetUp.json()) as { asset: { url: string } }

    const imgEval = await app.request(`/api/cards/${cardId}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ userAnswer: '', userImages: [asset.url] }),
    })
    expect(imgEval.status).toBe(200)
    expect(seenImageUrisCount).toBe(1)
    expect(((await imgEval.json()) as { suggestedRating: number }).suggestedRating).toBe(3)
  })

  it('supports Anki card side extension chat with suggestions, async persistence, retry, and tenant isolation', async () => {
    const cardChatRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (sys.includes('问题建议器')) {
          return {
            assistantText: '1. 与非门与或非门禁用状态为什么相反？\n2. 如何防止约束失效？',
            reasoningSnippet: '',
            toolCalls: [],
          }
        }
        if (sys.includes('Anki 记忆卡学习助教')) {
          return {
            assistantText: '与非型低有效在 $\\neg S = \\neg R = 0$ 时两个输出端都会被强行拉高为 1，从而违反互补约束。',
            reasoningSnippet: '对比低有效与高有效门电路真值表',
            toolCalls: [],
          }
        }
        if (sys.includes('出题 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'cq_1',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '与非型SR锁存器约束',
                    questionType: 'boolean',
                    prompt: '与非型基本 SR 锁存器禁用状态是 00。',
                    options: ['正确', '错误'],
                    correctAnswer: '正确',
                    explanation: '低有效输入全 0 时 Q 与 ¬Q 同为 1。',
                  },
                },
                { id: 'cq_f', name: 'finish_quiz', arguments: { summary: 'ok' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        if (sys.includes('学习评估 Agent')) {
          if (last?.role === 'user') {
            const firstUser = contentToString(messages[1]?.content as string | AgentContentPart[] | undefined)
            const qId = firstUser.match(/"id":\s*"([^"]+)"/)?.[1] ?? 'q'
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'cg_q', name: 'grade_question', arguments: { questionId: qId, isCorrect: true, gradingNote: '对' } },
                {
                  id: 'cg_m',
                  name: 'update_concept_mastery',
                  arguments: {
                    name: '与非型SR锁存器约束',
                    suggestedMastery: 50,
                    misconceptions: ['易与或非型禁用组合混淆'],
                  },
                },
                {
                  id: 'cg_c',
                  name: 'commit_memory_profile',
                  arguments: { overallSummary: '需要区分门级约束。' },
                },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        if (sys.includes('自主 Anki 制卡 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'cc_p',
                  name: 'plan_flashcards',
                  arguments: { plannedCount: 1, rationale: '补充锁存器约束对比卡片' },
                },
                {
                  id: 'cc_1',
                  name: 'create_flashcard',
                  arguments: {
                    conceptName: '与非型SR锁存器约束',
                    cardType: 'basic',
                    front: '与非型（低有效）基本 SR 锁存器的禁用组合与保持组合分别是什么？',
                    back: '禁用组合为 00，保持组合为 11。',
                    tags: ['数字逻辑'],
                  },
                },
                { id: 'cc_f', name: 'finish_flashcards', arguments: { summary: 'ok' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        return { assistantText: 'done', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: cardChatRunner })

    const reg1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cardchat1@example.com', name: 'CardUser', password: 'password123' }),
    })
    const cookie1 = reg1.headers.get('set-cookie')!.split(';')[0]!

    const reg2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cardchat2@example.com', name: 'OtherUser', password: 'password123' }),
    })
    const cookie2 = reg2.headers.get('set-cookie')!.split(';')[0]!

    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ title: 'SR 锁存器拓展对话测试' }),
    })
    const { project } = (await projRes.json()) as { project: { id: string } }

    const form = new FormData()
    form.append('files', new File(['# 锁存器\n与非型低有效基本 SR 锁存器禁用 00，保持 11。'], 'latch.md', { type: 'text/markdown' }))
    await app.request(`/api/projects/${project.id}/documents`, { method: 'POST', headers: { Cookie: cookie1 }, body: form })

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const qCreated = (await qRes.json()) as { session: { id: string } }
    const qReady = await waitForQuizStatus(app, qCreated.session.id, cookie1, 'generating')
    await app.request(`/api/quizzes/${qCreated.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ answers: qReady.questions.map((q) => ({ questionId: q.id, userAnswer: '正确' })) }),
    })
    await waitForQuizStatus(app, qCreated.session.id, cookie1, 'grading')

    const genRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ preferWeak: true, cardTypes: ['basic'] }),
    })
    expect(genRes.status).toBe(202)
    await waitForCardGenJob(app, project.id, cookie1)

    const dueRes = await app.request(`/api/projects/${project.id}/cards/due`, { headers: { Cookie: cookie1 } })
    const dueData = (await dueRes.json()) as { cards: Array<{ id: string; chatMessageCount: number }> }
    expect(dueData.cards).toHaveLength(1)
    const cardId = dueData.cards[0]!.id
    expect(dueData.cards[0]!.chatMessageCount).toBe(0)

    // Suggestions
    const sugRes = await app.request(`/api/cards/${cardId}/suggestions`, { headers: { Cookie: cookie1 } })
    expect(sugRes.status).toBe(200)
    const sugData = (await sugRes.json()) as { suggestions: string[] }
    expect(sugData.suggestions).toHaveLength(2)

    // Tenant isolation on suggestions/messages/chat
    const evilSug = await app.request(`/api/cards/${cardId}/suggestions`, { headers: { Cookie: cookie2 } })
    expect(evilSug.status).toBe(404)
    const evilChat = await app.request(`/api/cards/${cardId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ messages: [{ role: 'user', content: '偷看' }] }),
    })
    expect(evilChat.status).toBe(404)

    // Send card chat follow-up (async 202)
    const chatRes = await app.request(`/api/cards/${cardId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '为什么与非型禁用组合是 00 而不是 11？' }],
      }),
    })
    expect(chatRes.status).toBe(202)
    const chatData = (await chatRes.json()) as {
      userMessage: { id: string }
      assistantMessage: { id: string; status: string }
    }
    expect(chatData.assistantMessage.status).toBe('generating')

    // Wait for completion
    let msgs: Array<{ id: string; role: string; status: string; content: string; reasoning?: string }> = []
    for (let i = 0; i < 30; i++) {
      const mRes = await app.request(`/api/cards/${cardId}/messages`, { headers: { Cookie: cookie1 } })
      expect(mRes.status).toBe(200)
      const body = (await mRes.json()) as { messages: typeof msgs }
      msgs = body.messages
      if (msgs.some((m) => m.id === chatData.assistantMessage.id && m.status === 'completed')) break
      await new Promise((r) => setTimeout(r, 20))
    }
    const assistantDone = msgs.find((m) => m.id === chatData.assistantMessage.id)
    expect(assistantDone?.status).toBe('completed')
    expect(assistantDone?.content).toContain('互补约束')
    expect(assistantDone?.reasoning).toContain('真值表')

    // chatMessageCount updated in card due list
    const dueAfter = await app.request('/api/cards/due', { headers: { Cookie: cookie1 } })
    const dueAfterData = (await dueAfter.json()) as { cards: Array<{ id: string; chatMessageCount: number }> }
    expect(dueAfterData.cards.find((c) => c.id === cardId)?.chatMessageCount).toBe(2)

    // Retry assistant message
    const retryRes = await app.request(`/api/cards/${cardId}/messages/${chatData.assistantMessage.id}/retry`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    })
    expect(retryRes.status).toBe(202)
    for (let i = 0; i < 30; i++) {
      const mRes = await app.request(`/api/cards/${cardId}/messages`, { headers: { Cookie: cookie1 } })
      const body = (await mRes.json()) as { messages: typeof msgs }
      msgs = body.messages
      if (msgs.some((m) => m.id === chatData.assistantMessage.id && m.status === 'completed')) break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(msgs.find((m) => m.id === chatData.assistantMessage.id)?.status).toBe('completed')

    // Clear messages
    const delRes = await app.request(`/api/cards/${cardId}/messages`, {
      method: 'DELETE',
      headers: { Cookie: cookie1 },
    })
    expect(delRes.status).toBe(200)
    const afterDel = await app.request(`/api/cards/${cardId}/messages`, { headers: { Cookie: cookie1 } })
    expect(((await afterDel.json()) as { messages: unknown[] }).messages).toHaveLength(0)

    // Record review history (both direct recite & AI evaluation modes) and verify review history endpoints
    const r1 = await app.request(`/api/cards/${cardId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ rating: 1, durationMs: 4200, reviewMode: 'recite' }),
    })
    expect(r1.status).toBe(200)

    // Rating=1 (Again / 不会) keeps card due across due endpoints and project dueCount
    const dueAfterAgain = await app.request('/api/cards/due', { headers: { Cookie: cookie1 } })
    expect(((await dueAfterAgain.json()) as { cards: unknown[] }).cards).toHaveLength(1)
    const projDueAfterAgain = await app.request(`/api/projects/${project.id}/cards/due`, {
      headers: { Cookie: cookie1 },
    })
    expect(((await projDueAfterAgain.json()) as { cards: unknown[] }).cards).toHaveLength(1)
    const projsAfterAgain = (await (
      await app.request('/api/projects', { headers: { Cookie: cookie1 } })
    ).json()) as { projects: Array<{ id: string; dueCount: number }> }
    expect(projsAfterAgain.projects.find((p) => p.id === project.id)?.dueCount).toBe(1)

    const r2 = await app.request(`/api/cards/${cardId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        rating: 4,
        durationMs: 9800,
        reviewMode: 'ai_eval',
        userAnswer: '禁用组合 00，保持组合 11',
        aiAccuracyScore: 96,
        aiFeedback: '精准区分与非型低有效约束！',
      }),
    })
    expect(r2.status).toBe(200)

    const histProj = await app.request(`/api/projects/${project.id}/cards/reviews`, {
      headers: { Cookie: cookie1 },
    })
    expect(histProj.status).toBe(200)
    const histData = (await histProj.json()) as {
      logs: Array<{
        rating: number
        reviewMode: string
        userAnswer: string
        aiAccuracyScore: number | null
        aiFeedback: string
        projectTitle: string
      }>
      summary: {
        totalReviews: number
        passRate: number
        avgDurationMs: number
        ratingCounts: Record<string, number>
      }
    }
    expect(histData.summary.totalReviews).toBe(2)
    expect(histData.summary.passRate).toBe(50)
    expect(histData.summary.avgDurationMs).toBe(7000)
    expect(histData.summary.ratingCounts['1']).toBe(1)
    expect(histData.summary.ratingCounts['4']).toBe(1)
    expect(histData.logs).toHaveLength(2)
    const aiLog = histData.logs.find((l) => l.reviewMode === 'ai_eval')
    expect(aiLog?.aiAccuracyScore).toBe(96)
    expect(aiLog?.userAnswer).toContain('禁用组合 00')
    expect(aiLog?.aiFeedback).toContain('低有效约束')

    // Rating filter keeps full summary counts while filtering logs
    const histFiltered = await app.request('/api/cards/reviews?rating=4', {
      headers: { Cookie: cookie1 },
    })
    expect(histFiltered.status).toBe(200)
    const filteredData = (await histFiltered.json()) as typeof histData
    expect(filteredData.logs).toHaveLength(1)
    expect(filteredData.logs[0]?.rating).toBe(4)
    expect(filteredData.summary.totalReviews).toBe(2)

    // After rating=4, due list is empty while ?scope=all returns all non-suspended project cards for free practice
    const dueNow = await app.request(`/api/projects/${project.id}/cards/due`, { headers: { Cookie: cookie1 } })
    expect(((await dueNow.json()) as { cards: unknown[] }).cards).toHaveLength(0)
    const projAll = await app.request(`/api/projects/${project.id}/cards/due?scope=all`, { headers: { Cookie: cookie1 } })
    expect(((await projAll.json()) as { cards: unknown[] }).cards).toHaveLength(1)
    const globalAll = await app.request('/api/cards/due?scope=all', { headers: { Cookie: cookie1 } })
    expect(((await globalAll.json()) as { cards: unknown[] }).cards).toHaveLength(1)

    // Tenant isolation
    const evilProjHist = await app.request(`/api/projects/${project.id}/cards/reviews`, {
      headers: { Cookie: cookie2 },
    })
    expect(evilProjHist.status).toBe(404)
    const otherGlobalHist = await app.request('/api/cards/reviews', { headers: { Cookie: cookie2 } })
    expect(((await otherGlobalHist.json()) as typeof histData).logs).toHaveLength(0)
  })

  it('supports tutor knowledge-tool retrieval and global/personal follow-up suggestion toggles', async () => {
    const baseRunner = createMockToolRunner()
    const capturedToolNames: string[] = []
    const capturedToolResults: string[] = []
    let suggestionCalls = 0

    const runner: AiToolRunner = {
      async runTurn(target, messages, tools, options) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (sys.includes('建议器')) {
          suggestionCalls += 1
          return {
            assistantText: 'R-2R 梯形网络的优点？\n量化误差怎么算？',
            reasoningSnippet: '',
            toolCalls: [],
          }
        }
        if (sys.includes('学习助教')) {
          if (tools) {
            for (const t of tools) capturedToolNames.push(t.name)
          }
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'tc-search-r2r',
                  name: 'search_knowledge',
                  arguments: { keyword: 'R-2R' },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'search_knowledge') {
            capturedToolResults.push(contentToString(last.content))
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'tc-read-r2r',
                  name: 'read_knowledge_chunks',
                  arguments: { indices: [0] },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'read_knowledge_chunks') {
            capturedToolResults.push(contentToString(last.content))
            return {
              assistantText: '根据项目资料（dac-notes.md），R-2R 梯形网络输出电压为 Vout = -Vref * D / 2^n。',
              reasoningSnippet: '已检索参考资料并核对公式',
              toolCalls: [],
            }
          }
          return { assistantText: '未查到相关信息', reasoningSnippet: '', toolCalls: [] }
        }
        if (sys.includes('自主 Anki 制卡 Agent')) {
          if (last?.role === 'user') {
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                { id: 'p1', name: 'plan_flashcards', arguments: { plannedCount: 1, rationale: 'test' } },
                {
                  id: 'c1',
                  name: 'create_flashcard',
                  arguments: {
                    conceptName: 'CAP 定理',
                    cardType: 'basic',
                    front: 'DAC 分辨率定义？',
                    back: '最小分辨电压与满量程之比。',
                    tags: ['dac'],
                  },
                },
                { id: 'f1', name: 'finish_flashcards', arguments: { summary: 'done' } },
              ],
            }
          }
          return { assistantText: '', reasoningSnippet: '', toolCalls: [] }
        }
        return baseRunner.runTurn(target, messages, tools, options)
      },
      async runTurnStream(target, messages, tools, cfAiBinding, options) {
        const res = await this.runTurn(target, messages, tools, cfAiBinding, options)
        if (res.assistantText) {
          await options?.onProgress?.({
            content: res.assistantText,
            reasoning: res.reasoningSnippet,
          })
        }
        return res
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: runner })

    const adminReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin-pref@example.com', name: 'Admin', password: 'password123' }),
    })
    const adminCookie = extractCookie(adminReg)

    const userReg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member-pref@example.com', name: 'Member', password: 'password123' }),
    })
    const userCookie = extractCookie(userReg)

    // Admin creates a project + quiz + card for testing retrieval & suggestions
    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'DAC 资料检索项目' }),
    })
    const { project } = (await projRes.json()) as { project: { id: string } }

    const form = new FormData()
    form.append(
      'files',
      new File(['# R-2R 梯形电阻网络\nR-2R 梯形网络输出电压公式为 Vout = -Vref * D / 2^n。'], 'dac-notes.md', {
        type: 'text/markdown',
      })
    )
    await app.request(`/api/projects/${project.id}/documents`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    })

    const qRes = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'diagnostic', questionCount: 3 }),
    })
    const qCreated = (await qRes.json()) as { session: { id: string } }
    const qReady = await waitForQuizStatus(app, qCreated.session.id, adminCookie, 'generating')
    await app.request(`/api/quizzes/${qCreated.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ answers: qReady.questions.map((q) => ({ questionId: q.id, userAnswer: 'A' })) }),
    })
    await waitForQuizStatus(app, qCreated.session.id, adminCookie, 'grading')
    const questionId = qReady.questions[0]!.id

    const cardGenRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ preferWeak: false, cardTypes: ['basic'] }),
    })
    expect(cardGenRes.status).toBe(202)
    await waitForCardGenJob(app, project.id, adminCookie)
    const dueRes = await app.request(`/api/projects/${project.id}/cards/due`, { headers: { Cookie: adminCookie } })
    const cardId = ((await dueRes.json()) as { cards: Array<{ id: string }> }).cards[0]!.id

    // 1. Follow-up tutor retrieves knowledge via tools and includes doc content in tool result
    const chatRes = await app.request(`/api/cards/${cardId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'R-2R 梯形网络的公式是什么？' }] }),
    })
    expect(chatRes.status).toBe(202)
    const { assistantMessage } = (await chatRes.json()) as { assistantMessage: { id: string } }

    let msgsSnapshot: Array<{ id: string; status: string; content: string; errorMessage?: string }> = []
    let doneMsg: { id: string; status: string; content: string; errorMessage?: string } | undefined
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/cards/${cardId}/messages`, { headers: { Cookie: adminCookie } })
      const body = (await mRes.json()) as { messages: typeof msgsSnapshot }
      msgsSnapshot = body.messages
      const hit = body.messages.find((m) => m.id === assistantMessage.id)
      if (hit?.status === 'completed' || hit?.status === 'failed') {
        doneMsg = hit
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(doneMsg, JSON.stringify(msgsSnapshot)).toBeDefined()
    expect(doneMsg?.status, doneMsg?.errorMessage).toBe('completed')
    expect(doneMsg?.content).toContain('Vout = -Vref * D / 2^n')
    expect(capturedToolNames).toContain('search_knowledge')
    expect(capturedToolNames).toContain('read_knowledge_chunks')
    expect(capturedToolNames).toContain('list_knowledge_sections')
    expect(capturedToolResults.join('\n')).toContain('"keyword":"r-2r"')
    expect(capturedToolResults.join('\n')).toContain('R-2R 梯形电阻网络')
    expect(capturedToolResults.join('\n')).toContain('Vout = -Vref * D / 2^n')

    // 2. Global + Personal followUpSuggestions toggles
    // Member cannot change admin settings
    const forbiddenAdmin = await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({ followUpSuggestionsEnabled: false }),
    })
    expect(forbiddenAdmin.status).toBe(403)

    // Default ON -> question & card suggestions call AI
    const qSugBefore = await app.request(`/api/quizzes/questions/${questionId}/suggestions`, {
      headers: { Cookie: adminCookie },
    })
    expect(qSugBefore.status).toBe(200)
    expect(((await qSugBefore.json()) as { suggestions: string[] }).suggestions).toHaveLength(2)
    expect(suggestionCalls).toBe(1)

    // Global OFF -> member + admin both inherit OFF, suggestions short-circuit with disabled: true
    const patchOff = await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ followUpSuggestionsEnabled: false }),
    })
    expect(patchOff.status).toBe(200)

    const adminSettingsOff = (await (
      await app.request('/api/admin/settings', { headers: { Cookie: adminCookie } })
    ).json()) as { followUpSuggestionsEnabled: boolean }
    expect(adminSettingsOff.followUpSuggestionsEnabled).toBe(false)

    const meOff = (await (await app.request('/api/auth/me', { headers: { Cookie: adminCookie } })).json()) as {
      capabilities: { followUpSuggestionsEnabled: boolean; systemFollowUpSuggestionsEnabled: boolean }
    }
    expect(meOff.capabilities.followUpSuggestionsEnabled).toBe(false)
    expect(meOff.capabilities.systemFollowUpSuggestionsEnabled).toBe(false)

    const qSugDisabled = (await (
      await app.request(`/api/quizzes/questions/${questionId}/suggestions`, { headers: { Cookie: adminCookie } })
    ).json()) as { suggestions: string[]; disabled?: boolean }
    expect(qSugDisabled.disabled).toBe(true)
    expect(qSugDisabled.suggestions).toHaveLength(0)

    const cSugDisabled = (await (
      await app.request(`/api/cards/${cardId}/suggestions`, { headers: { Cookie: adminCookie } })
    ).json()) as { suggestions: string[]; disabled?: boolean }
    expect(cSugDisabled.disabled).toBe(true)
    expect(cSugDisabled.suggestions).toHaveLength(0)
    expect(suggestionCalls).toBe(1) // no AI call made while disabled

    // Personal override ON while global OFF -> effective ON
    const prefOn = await app.request('/api/auth/me/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ followUpSuggestions: 'enabled' }),
    })
    expect(prefOn.status).toBe(200)
    const prefOnBody = (await prefOn.json()) as {
      capabilities: { followUpSuggestionsEnabled: boolean; systemFollowUpSuggestionsEnabled: boolean }
    }
    expect(prefOnBody.capabilities.followUpSuggestionsEnabled).toBe(true)
    expect(prefOnBody.capabilities.systemFollowUpSuggestionsEnabled).toBe(false)

    const cSugOverrideOn = (await (
      await app.request(`/api/cards/${cardId}/suggestions`, { headers: { Cookie: adminCookie } })
    ).json()) as { suggestions: string[]; disabled?: boolean }
    expect(cSugOverrideOn.disabled).toBeUndefined()
    expect(cSugOverrideOn.suggestions).toHaveLength(2)
    expect(suggestionCalls).toBe(2)

    // Global ON + Personal OFF -> effective OFF
    await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ followUpSuggestionsEnabled: true }),
    })
    const prefOff = (await (
      await app.request('/api/auth/me/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ followUpSuggestions: 'disabled' }),
      })
    ).json()) as {
      capabilities: { followUpSuggestionsEnabled: boolean; systemFollowUpSuggestionsEnabled: boolean }
    }
    expect(prefOff.capabilities.followUpSuggestionsEnabled).toBe(false)
    expect(prefOff.capabilities.systemFollowUpSuggestionsEnabled).toBe(true)
  })

  it('supports standalone Chat across global/project knowledge bases and dynamic Anki flashcard creation', async () => {
    const baseRunner = createMockToolRunner()
    const capturedScopes: Array<{ sectionResult: string; toolNames: string[] }> = []

    const runner: AiToolRunner = {
      async runTurn(target, messages, tools, options) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (sys.includes('推荐提问生成器')) {
          return {
            assistantText: '对比这两门课的核心概念\n制作两张 Anki 记忆卡\n总结最容易出错的条件',
            reasoningSnippet: '',
            toolCalls: [],
          }
        }
        if (sys.includes('学习问答与制卡助手')) {
          const toolNames = (tools ?? []).map((t) => t.name)
          if (last?.role === 'user') {
            const uText = contentToString(last.content)
            if (uText.includes('精简')) {
              const allAssistantText = messages
                .filter((m) => m.role === 'assistant')
                .map((m) => contentToString(m.content))
                .join('\n')
              const cidMatch = allAssistantText.match(/cardId="([^"]+)"/)
              if (cidMatch?.[1]) {
                return {
                  assistantText: '',
                  reasoningSnippet: '定位已有卡片并调用修改工具',
                  toolCalls: [
                    {
                      id: 'tc-upd-card',
                      name: 'update_flashcard',
                      arguments: {
                        cardId: cidMatch[1],
                        front: '泰勒展开中，皮亚诺余项的形式是 {{c1::o((x-x_0)^n)}}。',
                      },
                    },
                  ],
                }
              }
            }
            if (uText.includes('制卡') || uText.includes('卡片')) {
              return {
                assistantText: '',
                reasoningSnippet: '',
                toolCalls: [
                  {
                    id: 'tc-list-k',
                    name: 'list_knowledge_sections',
                    arguments: {},
                  },
                ],
              }
            }
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [{ id: 'tc-list-only', name: 'list_knowledge_sections', arguments: {} }],
            }
          }
          if (last?.role === 'tool' && last.name === 'list_knowledge_sections') {
            const sectionText = contentToString(last.content)
            capturedScopes.push({ sectionResult: sectionText, toolNames })
            // Check whether user asked to make flashcards
            const userAsk = contentToString(messages.find((m) => m.role === 'user')?.content)
            if (userAsk.includes('制卡') || userAsk.includes('卡片')) {
              const targetProjMatch = sectionText.match(/项目：高数/)
              return {
                assistantText: '',
                reasoningSnippet: '',
                toolCalls: [
                  {
                    id: 'tc-mk-card',
                    name: 'create_flashcard',
                    arguments: {
                      ...(targetProjMatch ? { projectTitle: '高数' } : {}),
                      conceptName: '泰勒展开余项',
                      cardType: 'cloze',
                      front: '函数在 $x_0$ 处的泰勒展开皮亚诺余项为 {{c1::o((x-x_0)^n)}}。',
                      back: '皮亚诺余项表示比 $(x-x_0)^n$ 更高阶的无穷小。',
                      tags: ['高数', '微积分'],
                    },
                  },
                ],
              }
            }
            return {
              assistantText: '已完成全局知识库检索（覆盖数电与高数）。',
              reasoningSnippet: '检索跨项目资料完成',
              toolCalls: [],
            }
          }
          if (last?.role === 'tool' && last.name === 'create_flashcard') {
            return {
              assistantText: '已为你制作 1 张关于「泰勒展开余项」的 Anki 填空卡并存入项目。',
              reasoningSnippet: '调用制卡工具完成',
              toolCalls: [],
            }
          }
          if (last?.role === 'tool' && last.name === 'update_flashcard') {
            return {
              assistantText: '已为你精简该张卡片的正面表达。',
              reasoningSnippet: '已更新原 Anki 卡片内容',
              toolCalls: [],
            }
          }
          return { assistantText: '好的', reasoningSnippet: '', toolCalls: [] }
        }
        return baseRunner.runTurn(target, messages, tools, options)
      },
      async runTurnStream(target, messages, tools, cfAiBinding, options) {
        const res = await this.runTurn(target, messages, tools, cfAiBinding, options)
        if (res.assistantText) {
          await options?.onProgress?.({
            content: res.assistantText,
            reasoning: res.reasoningSnippet,
          })
        }
        return res
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: runner })

    const reg1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chat1@example.com', name: 'ChatUser1', password: 'password123' }),
    })
    const cookie1 = extractCookie(reg1)

    const reg2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chat2@example.com', name: 'ChatUser2', password: 'password123' }),
    })
    const cookie2 = extractCookie(reg2)

    // Create 2 projects with docs under user 1
    const p1 = (
      (await (
        await app.request('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
          body: JSON.stringify({ title: '数电' }),
        })
      ).json()) as { project: { id: string } }
    ).project
    const f1 = new FormData()
    f1.append('files', new File(['# 卡诺图\n卡诺图用于化简逻辑函数。'], 'digital.md', { type: 'text/markdown' }))
    await app.request(`/api/projects/${p1.id}/documents`, { method: 'POST', headers: { Cookie: cookie1 }, body: f1 })

    const p2 = (
      (await (
        await app.request('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
          body: JSON.stringify({ title: '高数' }),
        })
      ).json()) as { project: { id: string } }
    ).project
    const f2 = new FormData()
    f2.append('files', new File(['# 泰勒展开\n皮亚诺余项为 o((x-x0)^n)。'], 'calculus.md', { type: 'text/markdown' }))
    await app.request(`/api/projects/${p2.id}/documents`, { method: 'POST', headers: { Cookie: cookie1 }, body: f2 })

    // Create default global thread (projectId: null)
    const tCreateRes = await app.request('/api/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({}),
    })
    expect(tCreateRes.status).toBe(201)
    const { thread } = (await tCreateRes.json()) as { thread: { id: string; projectId: string | null } }
    expect(thread.projectId).toBeNull()

    // Upload image via standalone chat asset route & verify tenant isolation
    const imgForm = new FormData()
    imgForm.append('file', new File([new Uint8Array([137, 80, 78, 71])], 'note.png', { type: 'image/png' }))
    const assetUp = await app.request('/api/chat/assets', { method: 'POST', headers: { Cookie: cookie1 }, body: imgForm })
    expect(assetUp.status).toBe(201)
    const { asset } = (await assetUp.json()) as { asset: { url: string } }
    expect((await app.request(asset.url, { headers: { Cookie: cookie2 } })).status).toBe(404)

    // Tenant isolation on thread messages
    expect(
      (await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie2 } })).status
    ).toBe(404)

    // Global chat message -> sees BOTH projects + creates Anki card into 高数
    const sendGlobal = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        projectId: null,
        messages: [{ role: 'user', content: '请帮我根据泰勒展开制作卡片' }],
      }),
    })
    expect(sendGlobal.status).toBe(202)
    const sendGlobalBody = (await sendGlobal.json()) as { assistantMessage: { id: string } }

    let globalDone:
      | { status: string; content: string; createdCards: Array<{ id: string; projectId: string; projectTitle: string; conceptName: string; status?: string }> }
      | undefined
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie1 } })
      const body = (await mRes.json()) as { messages: Array<typeof globalDone & { id: string }> }
      const hit = body.messages.find((m) => m.id === sendGlobalBody.assistantMessage.id)
      if (hit?.status === 'completed') {
        globalDone = hit
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(globalDone?.status).toBe('completed')
    expect(globalDone?.createdCards).toHaveLength(1)
    expect(globalDone?.createdCards[0]?.projectId).toBe(p2.id)
    expect(globalDone?.createdCards[0]?.projectTitle).toBe('高数')
    expect(globalDone?.createdCards[0]?.conceptName).toBe('泰勒展开余项')
    expect(globalDone?.createdCards[0]?.status).toBe('pending')
    expect(capturedScopes[0]?.toolNames).toContain('create_flashcard')
    expect(capturedScopes[0]?.toolNames).toContain('search_existing_flashcards')
    expect(capturedScopes[0]?.sectionResult).toContain('项目：数电')
    expect(capturedScopes[0]?.sectionResult).toContain('项目：高数')

    // Pending draft cards are NOT added to /api/cards/due until user confirms
    const dueBeforeConfirm = (await (await app.request('/api/cards/due', { headers: { Cookie: cookie1 } })).json()) as {
      cards: Array<{ id: string; projectId: string }>
    }
    expect(dueBeforeConfirm.cards.some((c) => c.id === globalDone?.createdCards[0]?.id)).toBe(false)

    // Switch scope to 数电 (p1) -> next turn only sees 数电 chunks
    const sendScoped = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        projectId: p1.id,
        messages: [{ role: 'user', content: '卡诺图是什么？' }],
      }),
    })
    expect(sendScoped.status).toBe(202)
    const sendScopedBody = (await sendScoped.json()) as { assistantMessage: { id: string } }
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie1 } })
      const body = (await mRes.json()) as { messages: Array<{ id: string; status: string }> }
      if (body.messages.find((m) => m.id === sendScopedBody.assistantMessage.id)?.status === 'completed') break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(capturedScopes[1]?.sectionResult).toContain('项目：数电')
    expect(capturedScopes[1]?.sectionResult).not.toContain('项目：高数')

    // Follow-up modification updates the pending draft card via update_flashcard (still pending until confirm)
    const cardId = globalDone?.createdCards[0]?.id!
    const followUpUpdate = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        projectId: p2.id,
        messages: [{ role: 'user', content: '把刚刚那张卡片正面精简一下' }],
      }),
    })
    expect(followUpUpdate.status).toBe(202)
    const followUpBody = (await followUpUpdate.json()) as { assistantMessage: { id: string } }
    let updateDone:
      | { status: string; createdCards: Array<{ id: string; front: string; action?: string; status?: string }> }
      | undefined
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie1 } })
      const body = (await mRes.json()) as { messages: Array<typeof updateDone & { id: string }> }
      const hit = body.messages.find((m) => m.id === followUpBody.assistantMessage.id)
      if (hit?.status === 'completed') {
        updateDone = hit
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(updateDone?.createdCards).toHaveLength(1)
    expect(updateDone?.createdCards[0]?.id).toBe(cardId)
    expect(updateDone?.createdCards[0]?.action).toBe('updated')
    expect(updateDone?.createdCards[0]?.status).toBe('pending')
    expect(updateDone?.createdCards[0]?.front).toContain('泰勒展开中，皮亚诺余项的形式是')

    // Tenant isolation on confirm endpoint
    const confirmBlocked = await app.request(
      `/api/chat/threads/${thread.id}/messages/${followUpBody.assistantMessage.id}/cards/${cardId}/confirm`,
      { method: 'POST', headers: { Cookie: cookie2 } }
    )
    expect(confirmBlocked.status).toBe(404)

    // User manually confirms the updated card -> enters flashcards DB and is idempotent on repeat
    const confirmRes = await app.request(
      `/api/chat/threads/${thread.id}/messages/${followUpBody.assistantMessage.id}/cards/${cardId}/confirm`,
      { method: 'POST', headers: { Cookie: cookie1 } }
    )
    expect(confirmRes.status).toBe(201)
    const confirmBody = (await confirmRes.json()) as { ok: boolean; card: { status?: string } }
    expect(confirmBody.ok).toBe(true)
    expect(confirmBody.card.status).toBe('added')

    const confirmRepeat = await app.request(
      `/api/chat/threads/${thread.id}/messages/${followUpBody.assistantMessage.id}/cards/${cardId}/confirm`,
      { method: 'POST', headers: { Cookie: cookie1 } }
    )
    expect(confirmRepeat.status).toBe(200)
    expect(((await confirmRepeat.json()) as { alreadyAdded: boolean }).alreadyAdded).toBe(true)

    const dueAfterConfirm = (await (await app.request('/api/cards/due', { headers: { Cookie: cookie1 } })).json()) as {
      cards: Array<{ id: string; front: string }>
    }
    expect(dueAfterConfirm.cards.find((c) => c.id === cardId)?.front).toContain('泰勒展开中，皮亚诺余项的形式是')

    // Starter suggestions
    const sugRes = await app.request('/api/chat/suggestions', { headers: { Cookie: cookie1 } })
    expect(sugRes.status).toBe(200)
    expect(((await sugRes.json()) as { suggestions: string[] }).suggestions).toHaveLength(3)
  })

  it('exposes qcard-img refs for uploaded chat images, transfers them to project_assets on card save for apkg export, and allows doc assets on non-vision models', async () => {
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1])
    let capturedPromptWithImg = ''

    const imgCardRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (!sys.includes('学习问答与制卡助手')) {
          return { assistantText: 'ok', reasoningSnippet: '', toolCalls: [] }
        }
        if (last?.role === 'user') {
          const promptText = contentToString(last.content as string | AgentContentPart[])
          capturedPromptWithImg = promptText
          const refMatch = /qcard-img:\/\/\d+/.exec(promptText)
          const imgRef = refMatch?.[0] ?? 'qcard-img://1'
          return {
            assistantText: '',
            reasoningSnippet: '附带用户上传图片并生成卡片',
            toolCalls: [
              {
                id: 'tc-card-img',
                name: 'create_flashcard',
                arguments: {
                  conceptName: '手写电路图识图制卡',
                  cardType: 'basic',
                  front: `观察下图电路结构，分析输出 Z 的逻辑表达式：\n\n![上传电路图](${imgRef})`,
                  back: '按激励方程逐级求解即可。',
                  tags: ['附图'],
                },
              },
            ],
          }
        }
        if (last?.role === 'tool') {
          return { assistantText: '已将你上传的图片附入记忆卡正面。', reasoningSnippet: '', toolCalls: [] }
        }
        return { assistantText: 'ok', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    deps.ai = {
      cfAiBinding: {
        async run() {
          return { response: '' }
        },
        async models() {
          return []
        },
        async toMarkdown() {
          return []
        },
      },
    }
    const app = createApp(deps, { aiRunner: imgCardRunner })

    const reg1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'imgcard1@example.com', name: 'ImgUser1', password: 'password123' }),
    })
    const cookie1 = extractCookie(reg1)

    const reg2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'imgcard2@example.com', name: 'ImgUser2', password: 'password123' }),
    })
    const cookie2 = extractCookie(reg2)

    const p1 = (
      (await (
        await app.request('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
          body: JSON.stringify({ title: '附图测试项目' }),
        })
      ).json()) as { project: { id: string } }
    ).project

    const proj2 = (
      (await (
        await app.request('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
          body: JSON.stringify({ title: 'User2Project' }),
        })
      ).json()) as { project: { id: string } }
    ).project

    // Upload a chat image under user 1
    const imgForm = new FormData()
    imgForm.append('file', new File([fakePng], 'circuit.png', { type: 'image/png' }))
    const upRes = await app.request('/api/chat/assets', { method: 'POST', headers: { Cookie: cookie1 }, body: imgForm })
    expect(upRes.status).toBe(201)
    const { asset: chatAsset } = (await upRes.json()) as { asset: { url: string } }

    // Create thread scoped to p1
    const tRes = await app.request('/api/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ projectId: p1.id }),
    })
    const { thread } = (await tRes.json()) as { thread: { id: string } }

    const sendRes = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        projectId: p1.id,
        messages: [{ role: 'user', content: '请用这张图片制作一张记忆卡', images: [chatAsset.url] }],
      }),
    })
    expect(sendRes.status).toBe(202)
    const sendBody = (await sendRes.json()) as { assistantMessage: { id: string } }

    let doneMsg:
      | { status: string; createdCards: Array<{ id: string; front: string }> }
      | undefined
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie1 } })
      const body = (await mRes.json()) as { messages: Array<typeof doneMsg & { id: string }> }
      const hit = body.messages.find((m) => m.id === sendBody.assistantMessage.id)
      if (hit?.status === 'completed') {
        doneMsg = hit
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }

    expect(doneMsg?.status).toBe('completed')
    expect(capturedPromptWithImg).toContain('qcard-img://1')
    expect(doneMsg?.createdCards).toHaveLength(1)
    expect(doneMsg?.createdCards[0]?.status).toBe('pending')
    const cardFront = doneMsg?.createdCards[0]?.front ?? ''
    expect(cardFront).toContain(`/api/projects/${p1.id}/assets/`)
    expect(cardFront).not.toContain('qcard-img://')

    // Confirm the drafted card before exporting .apkg
    const imgCardConfirm = await app.request(
      `/api/chat/threads/${thread.id}/messages/${sendBody.assistantMessage.id}/cards/${doneMsg?.createdCards[0]?.id}/confirm`,
      { method: 'POST', headers: { Cookie: cookie1 } }
    )
    expect(imgCardConfirm.status).toBe(201)

    // Export .apkg and verify transferred chat image is bundled as Anki media
    const apkgRes = await app.request(`/api/projects/${p1.id}/cards/export.apkg`, {
      headers: { Cookie: cookie1 },
    })
    expect(apkgRes.status).toBe(200)
    const apkgZip = unzipSync(new Uint8Array(await apkgRes.arrayBuffer()))
    const mediaMap = JSON.parse(new TextDecoder().decode(apkgZip.media)) as Record<string, string>
    expect(Object.keys(mediaMap)).toEqual(['0'])
    expect(mediaMap['0']).toMatch(/^qcard_.*\.png$/)
    expect(apkgZip['0']).toEqual(fakePng)

    // Extract the transferred project asset URL and verify tenant isolation
    const projectAssetUrl = cardFront.match(/\/api\/projects\/[^/]+\/assets\/[a-zA-Z0-9-]+/)?.[0] ?? ''
    expect(projectAssetUrl).toBeTruthy()
    expect((await app.request(projectAssetUrl, { headers: { Cookie: cookie2 } })).status).toBe(404)

    // Non-vision text-only system model should block uploaded /api/chat/assets/ (400) but allow project asset URLs (202)
    await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        systemAiMode: 'openai_compatible',
        systemAiBaseUrl: 'https://api.example.com/v1',
        systemAiApiKey: 'sk-sys-key',
        systemAiModel: 'deepseek-chat',
        systemAiSupportsVision: false,
      }),
    })
    const t2Res = await app.request('/api/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ projectId: proj2.id }),
    })
    const { thread: t2 } = (await t2Res.json()) as { thread: { id: string } }

    const chatAssetBlocked = await app.request(`/api/chat/threads/${t2.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({
        projectId: proj2.id,
        messages: [{ role: 'user', content: '看图', images: ['/api/chat/assets/nonexistent'] }],
      }),
    })
    expect(chatAssetBlocked.status).toBe(400)

    const projAssetAllowed = await app.request(`/api/chat/threads/${t2.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({
        projectId: proj2.id,
        messages: [{ role: 'user', content: '划词制卡', images: [`/api/projects/${proj2.id}/assets/sample-fig`] }],
      }),
    })
    expect(projAssetAllowed.status).toBe(202)
  })

  it('allows up to 10 images per message (rejects 11) and exposes search_existing_flashcards to card-making agents', async () => {
    let searchToolOutput = ''
    const searchAgentRunner: AiToolRunner = {
      async runTurn(_target, messages, tools) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]
        if (sys.includes('学习问答与制卡助手')) {
          if (last?.role === 'user') {
            expect(tools.some((t) => t.name === 'search_existing_flashcards')).toBe(true)
            return {
              assistantText: '',
              reasoningSnippet: '',
              toolCalls: [
                {
                  id: 'tc-search-cards',
                  name: 'search_existing_flashcards',
                  arguments: { keyword: '电路图' },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'search_existing_flashcards') {
            searchToolOutput = contentToString(last.content)
            return {
              assistantText: '已检索到已有卡片，避免重复制卡。',
              reasoningSnippet: '核对了已有卡片库',
              toolCalls: [],
            }
          }
        }
        return { assistantText: 'ok', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: searchAgentRunner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'limit10@example.com', name: 'LimitUser', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const proj = (
      (await (
        await app.request('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ title: '数电实验' }),
        })
      ).json()) as { project: { id: string } }
    ).project

    const tRes = await app.request('/api/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ projectId: proj.id }),
    })
    const { thread } = (await tRes.json()) as { thread: { id: string } }

    // Seed an existing card first via a quick card creation in flashcards table
    await deps.db.insert((await import('../src/db/schema.js')).flashcards).values({
      id: 'seed-card-1',
      projectId: proj.id,
      userId: (await (await app.request('/api/auth/me', { headers: { Cookie: cookie } })).json() as { user: { id: string } }).user.id,
      conceptName: '触发器电路图',
      cardType: 'basic',
      front: '双 JK 触发器电路图的关键特征是什么？',
      back: '两片 JK 共用时钟 CP。',
      tagsJson: '["数电"]',
      dueAt: new Date().toISOString(),
      stability: 0,
      difficulty: 0,
      elapsedDays: 0,
      scheduledDays: 0,
      reps: 0,
      lapses: 0,
      state: 0,
      lastReviewAt: null,
      suspended: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    // 11 images -> rejected by schema (max 10)
    const elevenImgs = Array.from({ length: 11 }, (_, i) => `/api/projects/${proj.id}/assets/fig-${i + 1}`)
    const overLimit = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        projectId: proj.id,
        messages: [{ role: 'user', content: '附带11张图', images: elevenImgs }],
      }),
    })
    expect(overLimit.status).toBe(400)

    // 10 images -> accepted (202) and agent successfully queries existing cards via search_existing_flashcards
    const tenImgs = elevenImgs.slice(0, 10)
    const okTen = await app.request(`/api/chat/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        projectId: proj.id,
        messages: [{ role: 'user', content: '附带10张图先查已有卡片', images: tenImgs }],
      }),
    })
    expect(okTen.status).toBe(202)
    const okBody = (await okTen.json()) as { assistantMessage: { id: string } }

    let doneStatus = ''
    for (let i = 0; i < 40; i++) {
      const mRes = await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: { Cookie: cookie } })
      const body = (await mRes.json()) as { messages: Array<{ id: string; status: string }> }
      const hit = body.messages.find((m) => m.id === okBody.assistantMessage.id)
      if (hit?.status === 'completed') {
        doneStatus = hit.status
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(doneStatus).toBe('completed')
    expect(searchToolOutput).toContain('seed-card-1')
    expect(searchToolOutput).toContain('触发器电路图')
  })

  it('creates and updates markdown documents with formula content and refreshes chunks', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps)

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'mdedit@example.com', name: 'MdUser', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '高数笔记' }),
    })
    const { project } = (await projRes.json()) as { project: { id: string } }

    const createRes = await app.request(`/api/projects/${project.id}/documents/markdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        filename: '泰勒公式',
        markdownContent: '# 泰勒展开\n\n$$e^x = \\sum_{n=0}^{\\infty} \\frac{x^n}{n!}$$',
      }),
    })
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as {
      document: { id: string; filename: string; charCount: number; chunkCount: number }
    }
    expect(created.document.filename).toBe('泰勒公式.md')
    expect(created.document.chunkCount).toBeGreaterThanOrEqual(1)

    const updateRes = await app.request(
      `/api/projects/${project.id}/documents/${created.document.id}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          filename: '泰勒展开与余项',
          markdownContent: '# 泰勒展开（修订）\n\n行内 $f(x) = \\sin x$ 与拉格朗日余项 $R_n(x)$。',
        }),
      }
    )
    expect(updateRes.status).toBe(200)
    const updated = (await updateRes.json()) as {
      document: { id: string; filename: string; markdownContent: string; charCount: number }
    }
    expect(updated.document.filename).toBe('泰勒展开与余项.md')
    expect(updated.document.markdownContent).toContain('修订')

    const previewRes = await app.request(
      `/api/projects/${project.id}/documents/${created.document.id}/preview`,
      { headers: { Cookie: cookie } }
    )
    expect(previewRes.status).toBe(200)
    const preview = (await previewRes.json()) as { filename: string; markdownContent: string }
    expect(preview.filename).toBe('泰勒展开与余项.md')
    expect(preview.markdownContent).toContain('$f(x) = \\sin x$')
  })

  it('supports agent-decided quiz questionCount based on knowledge volume and exposes attempted history to avoid duplicates', async () => {
    let seenUserPromptRound1 = ''
    let seenUserPromptRound2 = ''
    let seenExistingToolOutput = ''
    let seenDuplicateWarning = ''
    let quizSessionNum = 0

    const smartRunner: AiToolRunner = {
      async runTurn(_target, messages) {
        const sys = contentToString(messages[0]?.content as string | AgentContentPart[] | undefined)
        const last = messages[messages.length - 1]

        if (sys.includes('自主出题 Agent')) {
          if (last?.role === 'user') {
            quizSessionNum += 1
            const userPrompt = contentToString(last.content as string | AgentContentPart[] | undefined)
            if (quizSessionNum === 1) seenUserPromptRound1 = userPrompt
            else seenUserPromptRound2 = userPrompt
            return {
              assistantText: '',
              reasoningSnippet: '浏览知识库目录',
              toolCalls: [{ id: `tc-ls-${quizSessionNum}`, name: 'list_knowledge_sections', arguments: {} }],
            }
          }
          if (last?.role === 'tool' && last.name === 'list_knowledge_sections') {
            return {
              assistantText: '',
              reasoningSnippet: '核对历史已做习题',
              toolCalls: [
                {
                  id: `tc-ex-${quizSessionNum}`,
                  name: 'search_existing_questions',
                  arguments: { onlyAttempted: quizSessionNum > 1 },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'search_existing_questions') {
            if (quizSessionNum > 1) seenExistingToolOutput = contentToString(last.content as string)
            return {
              assistantText: '',
              reasoningSnippet: '规划本次出题数量',
              toolCalls: [
                {
                  id: `tc-plan-${quizSessionNum}`,
                  name: 'plan_quiz',
                  arguments: {
                    plannedCount: quizSessionNum === 1 ? 3 : 3,
                    rationale:
                      quizSessionNum === 1
                        ? '资料含 2 个核心章节，规划 3 题完成首轮摸底'
                        : '避开历史原题并规划 3 道变式强化题',
                  },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'plan_quiz') {
            return {
              assistantText: '',
              reasoningSnippet: '读取原文',
              toolCalls: [{ id: `tc-read-${quizSessionNum}`, name: 'read_knowledge_chunks', arguments: { indices: [0, 1] } }],
            }
          }
          if (last?.role === 'tool' && last.name === 'read_knowledge_chunks') {
            if (quizSessionNum === 1) {
              return {
                assistantText: '',
                reasoningSnippet: '生成首次摸底 3 题',
                toolCalls: [
                  {
                    id: 'q1-1',
                    name: 'add_quiz_question',
                    arguments: {
                      conceptName: '触发器特征方程',
                      questionType: 'boolean',
                      prompt: 'JK 触发器在 J=1, K=1 时下一个状态为原状态的翻转。',
                      hint: '回忆 JK 触发器特性表',
                      options: ['正确', '错误'],
                      correctAnswer: '正确',
                      explanation: 'Q^{n+1} = JQ̄ + K̄Q。',
                    },
                  },
                  {
                    id: 'q1-2',
                    name: 'add_quiz_question',
                    arguments: {
                      conceptName: '锁存器与触发器区别',
                      questionType: 'mcq',
                      prompt: '边沿触发器相对于电平触发锁存器的主要优势是什么？',
                      hint: '考虑抗干扰与空翻问题',
                      options: ['消除空翻并只在时钟边沿采样', '不需要时钟信号', '静态功耗为零', '只能存储多位数据'],
                      correctAnswer: '消除空翻并只在时钟边沿采样',
                      explanation: '边沿触发仅在时钟跳变瞬间采样输入。',
                    },
                  },
                  {
                    id: 'q1-3',
                    name: 'add_quiz_question',
                    arguments: {
                      conceptName: 'D 触发器',
                      questionType: 'boolean',
                      prompt: 'D 触发器具有置 0 和置 1 的功能，不存在约束条件。',
                      hint: '比较 D 触发器与 RS 触发器',
                      options: ['正确', '错误'],
                      correctAnswer: '正确',
                      explanation: 'D 触发器无输入约束。',
                    },
                  },
                ],
              }
            }
            // Round 2: intentionally test duplicateWarning on first question, plus 2 fresh questions
            return {
              assistantText: '',
              reasoningSnippet: '生成强化题',
              toolCalls: [
                {
                  id: 'q2-dup',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '触发器特征方程',
                    questionType: 'boolean',
                    prompt: 'JK 触发器在 J=1, K=1 时下一个状态为原状态的翻转。',
                    hint: '检查 JK 翻转',
                    options: ['正确', '错误'],
                    correctAnswer: '正确',
                    explanation: '重复测试用',
                  },
                },
                {
                  id: 'q2-new1',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '触发器特征方程',
                    questionType: 'short_answer',
                    prompt: '已知 JK 触发器当前状态 Q=1，若希望下一拍保持不变且不置零，可输入哪两组 (J, K)？',
                    hint: '分别考虑保持与置 1 两种方式',
                    options: [],
                    correctAnswer: '(0,0) 保持 或 (1,0) 置 1',
                    explanation: '根据 JK 特征表推导。',
                  },
                },
                {
                  id: 'q2-new2',
                  name: 'add_quiz_question',
                  arguments: {
                    conceptName: '建立时间与保持时间',
                    questionType: 'mcq',
                    prompt: '数字电路中触发器的建立时间 t_su 是指什么？',
                    hint: '时钟有效边沿之前输入需保持稳定的时间',
                    options: [
                      '时钟边沿到来前输入数据必须保持稳定的最短时间',
                      '时钟边沿之后输出变化所需延迟',
                      '电源上电初始化时间',
                      '清零信号脉冲最小宽度',
                    ],
                    correctAnswer: '时钟边沿到来前输入数据必须保持稳定的最短时间',
                    explanation: '建立时间要求数据提前稳定。',
                  },
                },
              ],
            }
          }
          if (last?.role === 'tool' && last.name === 'add_quiz_question') {
            for (const m of messages) {
              if (m.role === 'tool' && m.name === 'add_quiz_question') {
                const out = contentToString(m.content as string)
                if (out.includes('duplicateWarning')) seenDuplicateWarning = out
              }
            }
            return {
              assistantText: '',
              reasoningSnippet: '结束出题',
              toolCalls: [{ id: `tc-fin-${quizSessionNum}`, name: 'finish_quiz', arguments: { summary: '完成出题' } }],
            }
          }
          return {
            assistantText: '',
            reasoningSnippet: '结束出题',
            toolCalls: [{ id: `tc-fin2-${quizSessionNum}`, name: 'finish_quiz', arguments: { summary: '完成出题' } }],
          }
        }

        // Grade agent
        if (sys.includes('批改与记忆档案更新 Agent')) {
          const allTools = messages.filter((m) => m.role === 'tool')
          if (allTools.length === 0) {
            return {
              assistantText: '',
              reasoningSnippet: '批量批改',
              toolCalls: [
                { id: 'g-1', name: 'submit_question_grade', arguments: { orderIndex: 0, isCorrect: false, gradingNote: '需巩固翻转条件' } },
                { id: 'g-2', name: 'submit_question_grade', arguments: { orderIndex: 1, isCorrect: true, gradingNote: '正确' } },
                { id: 'g-3', name: 'submit_question_grade', arguments: { orderIndex: 2, isCorrect: true, gradingNote: '正确' } },
              ],
            }
          }
          return {
            assistantText: '',
            reasoningSnippet: '生成档案',
            toolCalls: [
              {
                id: 'g-prof',
                name: 'commit_memory_profile',
                arguments: {
                  overallMastery: 70,
                  summary: '已完成首次摸底，触发器特征方程待加强',
                  diagnosticCoverage: 85,
                  coverageNote: '已覆盖触发器核心章节',
                  concepts: [
                    { name: '触发器特征方程', mastery: 35, status: 'weak', description: 'JK 翻转条件', misconceptions: ['J=K=1 易混'] },
                    { name: '锁存器与触发器区别', mastery: 85, status: 'mastered', description: '边沿采样', misconceptions: [] },
                  ],
                },
              },
            ],
          }
        }

        return { assistantText: 'ok', reasoningSnippet: '', toolCalls: [] }
      },
    }

    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: smartRunner })

    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'smartquiz@example.com', name: 'SmartUser', password: 'password123' }),
    })
    const cookie = extractCookie(reg)

    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '数字逻辑' }),
    })
    const { project } = (await projRes.json()) as { project: { id: string } }

    const mdRes = await app.request(`/api/projects/${project.id}/documents/markdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        filename: '时序逻辑.md',
        markdownContent:
          '# 触发器特征方程\nJK 触发器在 J=1, K=1 时发生翻转。\n\n# 建立与保持时间\n边沿触发器需要满足建立时间与保持时间约束。',
      }),
    })
    expect(mdRes.status).toBe(201)

    // 1. Omit questionCount -> smart planning by Agent
    const q1Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'diagnostic' }),
    })
    expect(q1Res.status).toBe(202)
    const q1Created = (await q1Res.json()) as { session: { id: string; questionCount: number } }
    expect(q1Created.session.questionCount).toBe(0)

    const q1Data = await waitForQuizReady(app, q1Created.session.id, cookie)
    expect(q1Data.session.questionCount).toBe(3)
    expect(q1Data.questions).toHaveLength(3)
    expect(seenUserPromptRound1).toContain('由 Agent 根据知识总量智能决定')
    expect(
      (q1Data.session.generationLogs as Array<{ step: string; detail?: string }>).some(
        (l) => l.step === 'agent_planning' && l.detail?.includes('规划 3 题')
      )
    ).toBe(true)

    // Submit quiz 1 so answers + isCorrect are persisted
    const sub1Res = await app.request(`/api/quizzes/${q1Data.session.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        answers: [
          { questionId: q1Data.questions[0]!.id, userAnswer: '错误' },
          { questionId: q1Data.questions[1]!.id, userAnswer: '消除空翻并只在时钟边沿采样' },
          { questionId: q1Data.questions[2]!.id, userAnswer: '正确' },
        ],
      }),
    })
    expect(sub1Res.status).toBe(202)
    await waitForQuizStatus(app, q1Data.session.id, cookie, 'grading')

    // 2. Subsequent quiz -> Agent sees attempted questions in prompt + search_existing_questions tool
    const q2Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'weak_focus' }),
    })
    expect(q2Res.status).toBe(202)
    const q2Created = (await q2Res.json()) as { session: { id: string } }
    const q2Data = await waitForQuizReady(app, q2Created.session.id, cookie)
    expect(q2Data.questions).toHaveLength(3)

    expect(seenUserPromptRound2).toContain('历史已出/已做习题（共 3 题，其中已作答 3 题')
    expect(seenUserPromptRound2).toContain('JK 触发器在 J=1, K=1 时下一个状态为原状态的翻转')
    expect(seenUserPromptRound2).toContain('[已答错]')
    expect(seenUserPromptRound2).toContain('[已答对]')

    const toolJson = JSON.parse(seenExistingToolOutput) as {
      totalQuestionsInProject: number
      attemptedCount: number
      questions: Array<{ prompt: string; isCorrect?: boolean }>
    }
    expect(toolJson.totalQuestionsInProject).toBe(3)
    expect(toolJson.attemptedCount).toBe(3)
    expect(toolJson.questions.some((q) => q.prompt.includes('JK 触发器') && q.isCorrect === false)).toBe(true)
    expect(seenDuplicateWarning).toContain('duplicateWarning')
  })
})
