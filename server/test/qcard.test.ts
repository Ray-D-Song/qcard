import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createNodeDeps, getNodeSqlJs } from '../src/adapters/node.js'
import { createApp } from '../src/app.js'
import type { AiCompletionRunner } from '../src/services/ai.js'
import { parseDocxToMarkdown } from '../src/services/document-parser.js'

function createMockAiRunner(): AiCompletionRunner {
  let quizRound = 0
  return {
    async completeJson(_target, messages, schema) {
      const sys = messages[0]?.content ?? ''
      if (sys.includes('出题专家')) {
        quizRound += 1
        return schema.parse({
          questions: [
            {
              conceptName: 'CAP 定理',
              conceptDescription: '分布式系统的一致性、可用性与分区容错权衡',
              questionType: 'mcq',
              prompt: `第 ${quizRound} 轮：在网络分区发生时，分布式系统必须在哪些属性间权衡？`,
              options: ['一致性与可用性', '持久性与原子性', '延迟与吞吐', '扩展性与安全性'],
              correctAnswer: '一致性与可用性',
              explanation: 'P 必须容忍，因此只能在 C 与 A 之间权衡。',
            },
            {
              conceptName: 'Raft 共识',
              conceptDescription: '基于 Leader 的强一致性共识算法',
              questionType: 'boolean',
              prompt: 'Raft 中只有 Leader 可以处理客户端写请求。',
              options: ['正确', '错误'],
              correctAnswer: '正确',
              explanation: 'Raft 强依赖单一 Leader 串行化日志复制。',
            },
          ],
        })
      }

      if (sys.includes('评估师')) {
        const userMsg = messages[1]?.content ?? ''
        const ids = Array.from(userMsg.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]!)
        const isFirst = !userMsg.includes('"overallMastery"')
        return schema.parse({
          overallSummary: isFirst ? '初版摸底：CAP 掌握较好，Raft 仍需加强' : '二次做题后掌握度明显提升',
          deltaSummary: isFirst ? '完成首次摸底，建立记忆档案 v1' : 'Raft 共识掌握度从 35% 提升至 85%',
          questionGrades: ids.map((id, idx) => ({
            questionId: id,
            isCorrect: idx === 0 || !isFirst,
            scoreRatio: idx === 0 || !isFirst ? 1 : 0,
            gradingNote: idx === 0 || !isFirst ? '准确' : '请复习 Raft Leader 职责',
          })),
          conceptUpdates: [
            {
              name: 'CAP 定理',
              description: '分布式权衡原则',
              suggestedMastery: 90,
              misconceptions: [],
            },
            {
              name: 'Raft 共识',
              description: 'Leader-based 共识',
              suggestedMastery: isFirst ? 35 : 90,
              misconceptions: isFirst ? ['混淆 Raft Leader 写路径'] : [],
            },
          ],
        })
      }

      return schema.parse({
        cards: [
          {
            conceptName: 'Raft 共识',
            cardType: 'basic',
            front: 'Raft 算法中由谁负责接收并复制写请求日志？',
            back: 'Leader 节点负责接收所有写请求并向 Follower 复制日志。',
            tags: ['distributed', 'raft'],
          },
          {
            conceptName: 'CAP 定理',
            cardType: 'cloze',
            front: 'CAP 定理指出当网络分区发生时，系统只能在 {{c1::一致性(C)}} 与 {{c2::可用性(A)}} 间抉择。',
            back: '网络分区（P）在分布式系统中不可避免。',
            tags: ['distributed', 'cap'],
          },
        ],
      })
    },
  }
}

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? ''
  return raw.split(';')[0] ?? ''
}

describe('QCard POC End-to-End', () => {
  it('enforces first-user admin, registration toggle, and tenant isolation', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: createMockAiRunner() })

    // 1. First user registers -> becomes admin
    const r1 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@qcard.dev', name: 'Admin', password: 'password123' }),
    })
    expect(r1.status).toBe(201)
    const d1 = (await r1.json()) as { user: { role: string } }
    expect(d1.user.role).toBe('admin')
    const adminCookie = extractCookie(r1)

    // 2. Second user registers -> becomes regular user
    const r2 = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user2@qcard.dev', name: 'User2', password: 'password123' }),
    })
    expect(r2.status).toBe(201)
    const d2 = (await r2.json()) as { user: { role: string } }
    expect(d2.user.role).toBe('user')
    const user2Cookie = extractCookie(r2)

    // 3. Admin creates a project; user2 cannot read it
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

    // 4. Non-admin cannot toggle admin settings
    const nonAdminToggle = await app.request('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: user2Cookie },
      body: JSON.stringify({ registrationEnabled: false }),
    })
    expect(nonAdminToggle.status).toBe(403)

    // 5. Admin disables registration -> 3rd user signup blocked (403)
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

  it('runs full POC loop: upload -> diagnostic quiz -> profile v1 -> cards & FSRS -> .apkg -> practice -> profile v2', async () => {
    const deps = createNodeDeps({ inMemory: true, jwtSecret: 'test-secret' })
    const app = createApp(deps, { aiRunner: createMockAiRunner() })

    const regRes = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'learner@qcard.dev', name: 'Learner', password: 'password123' }),
    })
    const cookie = extractCookie(regRes)

    // Create project
    const pRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '分布式系统', description: 'POC 测试' }),
    })
    const { project } = (await pRes.json()) as { project: { id: string } }

    // Upload Markdown material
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

    // Start quiz with no Memory Profile -> automatically runs diagnostic
    const q1Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ questionCount: 4 }),
    })
    expect(q1Res.status).toBe(201)
    const q1Data = (await q1Res.json()) as {
      session: { id: string; mode: string }
      questions: Array<{ id: string }>
    }
    expect(q1Data.session.mode).toBe('diagnostic')
    expect(q1Data.questions).toHaveLength(2)

    // Submit answers (first right, second wrong) -> Memory Profile v1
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
    expect(sub1Res.status).toBe(200)
    const sub1Data = (await sub1Res.json()) as {
      score: number
      memoryProfile: { version: number; concepts: Array<{ name: string; mastery: number }> }
    }
    expect(sub1Data.score).toBe(50)
    expect(sub1Data.memoryProfile.version).toBe(1)

    // Generate Anki cards based on Memory Profile
    const genCardsRes = await app.request(`/api/projects/${project.id}/cards/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ count: 6, preferWeak: true, cardTypes: ['basic', 'cloze'] }),
    })
    expect(genCardsRes.status).toBe(201)
    const genCardsData = (await genCardsRes.json()) as { cards: Array<{ id: string; cardType: string }> }
    expect(genCardsData.cards.length).toBe(2)

    // FSRS review on card 0
    const revRes = await app.request(`/api/cards/${genCardsData.cards[0]!.id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ rating: 3, durationMs: 2500 }),
    })
    expect(revRes.status).toBe(200)
    const revData = (await revRes.json()) as { card: { reps: number } }
    expect(revData.card.reps).toBe(1)

    // Export binary .apkg and verify internal SQLite collection.anki2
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
    const notesCount = ankiDb.exec('SELECT COUNT(*) FROM notes')[0]?.values[0]?.[0]
    const cardsCount = ankiDb.exec('SELECT COUNT(*) FROM cards')[0]?.values[0]?.[0]
    expect(notesCount).toBe(2)
    expect(cardsCount).toBe(2)
    ankiDb.close()

    // Second quiz (weak_focus) -> updates Memory Profile to v2
    const q2Res = await app.request(`/api/projects/${project.id}/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mode: 'weak_focus', questionCount: 4 }),
    })
    const q2Data = (await q2Res.json()) as {
      session: { id: string; mode: string }
      questions: Array<{ id: string }>
    }
    expect(q2Data.session.mode).toBe('weak_focus')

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
    const sub2Data = (await sub2Res.json()) as {
      score: number
      memoryProfile: { version: number; overallMastery: number }
    }
    expect(sub2Data.score).toBe(100)
    expect(sub2Data.memoryProfile.version).toBe(2)
  })
})
