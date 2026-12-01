import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createNodeDeps, getNodeSqlJs } from '../src/adapters/node.js'
import { createApp } from '../src/app.js'
import type { AiToolRunner } from '../src/services/ai.js'
import { parseDocxToMarkdown } from '../src/services/document-parser.js'

function createMockToolRunner(): AiToolRunner {
  let quizRound = 0
  return {
    async runTurn(_target, messages) {
      const sys = messages[0]?.content ?? ''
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

      // 2. Grading & Memory Profile Revision Agent
      if (sys.includes('评估 Agent')) {
        const userMsg = messages[1]?.content ?? ''
        const ids = Array.from(userMsg.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]!)
        const isFirst = !userMsg.includes('"overallMastery"')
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
        return {
          assistantText: `针对你的追问「${qText}」：Raft 协议只有 Leader 可以接收写请求并向 Follower 复制日志。`,
          reasoningSnippet: '',
          toolCalls: [],
        }
      }

      // 4. Anki Flashcard Agent
      if (last?.role === 'user') {
        return {
          assistantText: '',
          reasoningSnippet: '',
          toolCalls: [{ id: 'tc-flist', name: 'list_knowledge_sections', arguments: {} }],
        }
      }
      if (last?.role === 'tool' && last.name === 'list_knowledge_sections') {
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
    const d1 = (await r1.json()) as { user: { role: string } }
    expect(d1.user.role).toBe('admin')
    const adminCookie = extractCookie(r1)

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
    expect(chatRes.status).toBe(200)
    const chatData = (await chatRes.json()) as { reply: string }
    expect(chatData.reply).toContain('Raft')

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
      body: JSON.stringify({ count: 6, preferWeak: true, cardTypes: ['basic', 'cloze'] }),
    })
    expect(genCardsRes.status).toBe(201)
    const genCardsData = (await genCardsRes.json()) as { cards: Array<{ id: string }> }
    expect(genCardsData.cards.length).toBe(2)

    const revRes = await app.request(`/api/cards/${genCardsData.cards[0]!.id}/review`, {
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
        const sys = messages[0]?.content ?? ''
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
          const userMsg = messages[1]?.content ?? ''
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
    expect(cardGenRes.status).toBe(201)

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
})
