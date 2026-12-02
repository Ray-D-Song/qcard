import type { CardAnswerEvaluationResult, ReviewRating } from '@qcard/shared'
import { z } from 'zod'
import type { SystemAiConfig } from '../adapters/types.js'
import {
  type AgentChatMessage,
  type AgentContentPart,
  type AgentToolDefinition,
  type AiStreamProgress,
  type AiToolRunner,
  CreateFlashcardArgsSchema,
  type ExistingFlashcardItem,
  type KnowledgeChunkItem,
  type ResolvedAiTarget,
  UpdateFlashcardArgsSchema,
  appendAssistantAndToolMessages,
  buildExistingFlashcardsTool,
  buildKnowledgeTools,
  defaultAiToolRunner,
  executeExistingFlashcardTool,
  executeKnowledgeTool,
  parseToolArgs,
} from './ai.js'

const EvaluateCardToolSchema = z.object({
  isCorrect: z.boolean(),
  accuracyScore: z.number().min(0).max(100),
  suggestedRating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  feedback: z.string().min(1),
})

/**
 * Semantically evaluates a student's typed or handwritten answer for an Anki flashcard
 * and recommends an FSRS rating (1=重来, 2=困难, 3=良好, 4=简单).
 */
export async function aiEvaluateFlashcardAnswer(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  card: {
    conceptName: string
    cardType: 'basic' | 'cloze'
    front: string
    back: string
  }
  userAnswer: string
  userImageDataUris?: string[]
}): Promise<CardAnswerEvaluationResult> {
  const runner = options.runner ?? defaultAiToolRunner
  const tools: AgentToolDefinition[] = [
    {
      name: 'submit_card_evaluation',
      description: '提交对学生本次 Anki 回忆作答的评分结果与简明反馈。',
      parameters: {
        type: 'object',
        properties: {
          isCorrect: { type: 'boolean', description: '核心要点是否回答正确或基本准确' },
          accuracyScore: { type: 'number', minimum: 0, maximum: 100, description: '回答准确度 0~100' },
          suggestedRating: {
            type: 'integer',
            enum: [1, 2, 3, 4],
            description: '建议 FSRS 评分：1=重来(错误/未答出), 2=困难(部分对或模糊), 3=良好(正确且掌握核心), 4=简单(精准完整且表述清晰)',
          },
          feedback: { type: 'string', description: '2~3 句简体中文点评，肯定做对的部分并指出遗漏或误区' },
        },
        required: ['isCorrect', 'accuracyScore', 'suggestedRating', 'feedback'],
      },
    },
  ]

  const imgCount = options.target.supportsVision ? (options.userImageDataUris?.length ?? 0) : 0
  const basePrompt = `项目：${options.projectTitle}
知识点：${options.card.conceptName}
卡片类型：${options.card.cardType === 'cloze' ? 'Cloze 填空卡' : '问答记忆卡'}
卡片正面：${options.card.front}
标准参考背面/答案：${options.card.back}
学生文字回答：${options.userAnswer.trim() || (imgCount > 0 ? '（以手写图片作答）' : '（未填写文字）')}
${imgCount > 0 ? `学生上传作答图片数：${imgCount} 张` : ''}`

  const userContent: string | AgentContentPart[] =
    imgCount > 0
      ? [
          { type: 'text', text: `${basePrompt}\n\n以下为学生提交的手写或拍照回答，请先辨认内容再与标准答案语义比对：` },
          ...options.userImageDataUris!.map(
            (url): AgentContentPart => ({ type: 'image_url', image_url: { url } })
          ),
        ]
      : basePrompt

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的 Anki 主动回忆评估助教。请将学生的回答与标准答案进行**语义等价比对**（不必逐字一致，重点看核心概念、逻辑因果与公式推导是否准确），然后调用 submit_card_evaluation 提交评估结果。若反馈（feedback）中包含数学公式、上下标或逻辑表达式，请使用 Markdown LaTeX 格式包裹（如 $g_i = b_i \\oplus b_{i+1}$）。
对于 Cloze 填空卡，请逐空核对学生填写的答案（如“第 1 空：…；第 2 空：…”或单空回答）与正面对应 {{cN::...}} 挖空标准答案是否语义等价。
FSRS 评分参考：
- 1（重来）：明显错误、概念混淆或未命中核心答案；
- 2（困难）：答对一部分但遗漏关键点或条件模糊；
- 3（良好）：核心要点完整正确；
- 4（简单）：非常精准完整、无遗漏。`,
    },
    { role: 'user', content: userContent },
  ]

  const turnResult = await runner.runTurn(options.target, messages, tools, options.cfAiBinding, {
    maxTokens: 1024,
    temperature: 0.2,
  })

  for (const tc of turnResult.toolCalls) {
    if (tc.name === 'submit_card_evaluation') {
      const parsed = EvaluateCardToolSchema.safeParse(tc.arguments)
      if (parsed.success) {
        return {
          isCorrect: parsed.data.isCorrect,
          accuracyScore: Math.round(parsed.data.accuracyScore),
          suggestedRating: parsed.data.suggestedRating,
          feedback: parsed.data.feedback.trim(),
        }
      }
    }
  }

  const raw = turnResult.assistantText.trim()
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const candidate = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      const score = Math.max(0, Math.min(100, Math.round(Number(candidate.accuracyScore ?? 60))))
      const ratingNum = Number(candidate.suggestedRating ?? (score >= 85 ? 4 : score >= 65 ? 3 : score >= 40 ? 2 : 1))
      const suggestedRating = ([1, 2, 3, 4].includes(ratingNum) ? ratingNum : 3) as ReviewRating
      return {
        isCorrect: Boolean(candidate.isCorrect ?? score >= 60),
        accuracyScore: score,
        suggestedRating,
        feedback: String(candidate.feedback || raw).slice(0, 500),
      }
    } catch {
      // Fall through to plain-text fallback
    }
  }

  return {
    isCorrect: false,
    accuracyScore: 50,
    suggestedRating: 2,
    feedback: raw || '已完成 AI 评估，请结合上方参考答案自检并选择对应评分。',
  }
}

function buildInteractiveFlashcardTool(): AgentToolDefinition {
  return {
    name: 'create_flashcard',
    description:
      '生成一张待用户确认添加的 Anki 记忆卡预览（属于指定项目卡组）。可在单轮或连续多轮调用多次；正反面支持 Markdown、LaTeX（$...$ / $$...$$）与原样保留关联图片（资料配图或 qcard-img://N 用户附图），cloze 卡使用 {{c1::答案}} 语法。',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: '目标知识库项目 ID（全局模式下优先根据所检索资料所属项目或用户指定的项目填写）',
        },
        projectTitle: {
          type: 'string',
          description: '可选目标项目名称，作为 projectId 的辅助匹配',
        },
        conceptName: { type: 'string', description: '核心知识点名称' },
        cardType: {
          type: 'string',
          enum: ['basic', 'cloze'],
          description: 'basic 为问答记忆卡，cloze 为填空卡（使用 {{c1::...}}）',
        },
        front: {
          type: 'string',
          description:
            '卡片正面问题或含 {{c1::...}} 的挖空句；若参考资料或划词上下文中包含相关配图（![描述](/api/projects/.../assets/...)），或需引用用户附带的图片（![描述](qcard-img://N)），请原样保留完整图片 Markdown，严禁编造或改写图片路径',
        },
        back: {
          type: 'string',
          description:
            '卡片背面参考答案与简要解析（若答案/解析涉及参考资料配图或用户附图，同样可保留 ![描述](/api/projects/.../assets/...) 或 ![描述](qcard-img://N)）',
        },
        tags: { type: 'array', items: { type: 'string' }, description: '知识点标签列表' },
      },
      required: ['conceptName', 'cardType', 'front', 'back'],
    },
  }
}

function buildInteractiveUpdateFlashcardTool(): AgentToolDefinition {
  return {
    name: 'update_flashcard',
    description:
      '修改对话中已创建的一张 Anki 记忆卡内容（正面、背面、卡片类型、知识点名称或标签）。当用户针对刚生成的卡片追问修改、精简、补充公式/解析/配图、改写为填空卡或问答卡时，优先调用此工具更新原卡片，避免重复创建。',
    parameters: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: '要修改的已有卡片 ID（必填）' },
        conceptName: { type: 'string', description: '更新后的核心知识点名称' },
        cardType: {
          type: 'string',
          enum: ['basic', 'cloze'],
          description: '更新后的卡片类型：basic（问答卡）或 cloze（填空卡）',
        },
        front: {
          type: 'string',
          description:
            '更新后的卡片正面内容；修改文字时若原卡片已包含相关配图，除非用户要求移除否则应保留其 ![描述](...)，如需补充资料配图或用户附图（qcard-img://N）同样原样写入',
        },
        back: {
          type: 'string',
          description:
            '更新后的卡片背面参考答案与解析（如需保留或补充资料配图 / 用户附图，原样保留完整 ![描述](...)）',
        },
        tags: { type: 'array', items: { type: 'string' }, description: '更新后的知识点标签列表' },
      },
      required: ['cardId'],
    },
  }
}

function formatKnowledgeExcerpt(contextChunks: KnowledgeChunkItem[]): string {
  return contextChunks
    .slice(0, 4)
    .map((c) => {
      const sourcePrefix = [c.projectTitle, c.filename].filter(Boolean).join(' · ')
      const title = c.heading || `片段 ${c.chunkIndex + 1}`
      return `【${sourcePrefix ? `${sourcePrefix} / ` : ''}${title}】\n${c.content.slice(0, 1200)}`
    })
    .join('\n\n')
}

export interface ChatPromptImageRef {
  ref: string
  dataUri?: string
}

async function runFollowUpChatStream(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner: AiToolRunner
  systemPrompt: string
  history: Array<{
    role: 'user' | 'assistant'
    content: string
    imageDataUris?: string[]
    imageRefs?: ChatPromptImageRef[]
  }>
  knowledgeChunks?: KnowledgeChunkItem[]
  extraTools?: AgentToolDefinition[]
  onToolCall?: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ handled: boolean; resultText: string; logSummary?: string }>
  maxToolRounds?: number
  initialUserImageUris?: string[]
  initialUserImageLabel?: string
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const initialImgs = options.target.supportsVision ? (options.initialUserImageUris ?? []) : []
  let attachedInitialImgs = false

  const chatMessages: AgentChatMessage[] = options.history.map((m) => {
    if (m.role === 'assistant') {
      return { role: 'assistant', content: m.content }
    }
    const imageRefs = m.imageRefs ?? []
    const msgImgs = options.target.supportsVision
      ? imageRefs.length > 0
        ? imageRefs.map((r) => r.dataUri).filter((uri): uri is string => Boolean(uri))
        : (m.imageDataUris ?? [])
      : []
    const extraImgs = !attachedInitialImgs ? initialImgs : []
    attachedInitialImgs = true

    const refHints = imageRefs.map((r, idx) => `附图${idx + 1}: ![附图${idx + 1}](${r.ref})`).join('、')

    if (msgImgs.length === 0 && extraImgs.length === 0) {
      const legacyImgCount = m.imageDataUris?.length ?? 0
      const totalImgCount = imageRefs.length || legacyImgCount
      if (totalImgCount > 0) {
        const visionNote = !options.target.supportsVision ? '（当前模型未开启图片多模态）' : ''
        const refNote = refHints
          ? `；若上下文已说明配图含义且制卡/改卡需保留原图，可使用安全引用：${refHints}`
          : ''
        return {
          role: 'user',
          content: `${m.content ? `${m.content}\n` : ''}[附带 ${totalImgCount} 张图片${visionNote}${refNote}]`,
        }
      }
      return { role: 'user', content: m.content }
    }

    const parts: AgentContentPart[] = []
    if (extraImgs.length > 0) {
      parts.push({ type: 'text', text: options.initialUserImageLabel || '[附带作答图片]：' })
      for (const uri of extraImgs) {
        parts.push({ type: 'image_url', image_url: { url: uri } })
      }
    }
    parts.push({
      type: 'text',
      text: m.content.trim() || '请帮我查看并分析我上传的图片内容。',
    })
    if (refHints) {
      parts.push({
        type: 'text',
        text: `[本条消息按顺序附带以下图片的安全引用（仅在调用 create_flashcard / update_flashcard 需将图片写入卡片 front/back 时使用对应 Markdown）：${refHints}]`,
      })
    }
    for (const uri of msgImgs) {
      parts.push({ type: 'image_url', image_url: { url: uri } })
    }
    return { role: 'user', content: parts }
  })

  const workMessages: AgentChatMessage[] = [{ role: 'system', content: options.systemPrompt }, ...chatMessages]
  const allKnowledgeChunks = options.knowledgeChunks ?? []
  const knowledgeTools = allKnowledgeChunks.length > 0 ? buildKnowledgeTools() : []
  const allTools = [...knowledgeTools, ...(options.extraTools ?? [])]

  const runFollowUpTurn = (
    turnMessages: AgentChatMessage[],
    maxTokens: number,
    turnTools: AgentToolDefinition[],
    fixedReasoning?: string
  ) =>
    options.onProgress && options.runner.runTurnStream
      ? options.runner.runTurnStream(options.target, turnMessages, turnTools, options.cfAiBinding, {
          maxTokens,
          onProgress: (p) =>
            options.onProgress?.({
              reasoning: fixedReasoning ? `${fixedReasoning}\n${p.reasoning}`.trim() : p.reasoning,
              content: p.content,
            }),
        })
      : options.runner.runTurn(options.target, turnMessages, turnTools, options.cfAiBinding, { maxTokens })

  let reply = ''
  let reasoning = ''
  let toolLog = ''
  let didToolCall = false

  if (allTools.length > 0) {
    const maxRounds = options.maxToolRounds ?? (options.extraTools?.length ? 5 : 3)
    for (let round = 0; round < maxRounds; round++) {
      const turn = await runFollowUpTurn(workMessages, 4096, allTools, toolLog || undefined)
      const turnReasoning = (turn.reasoningText ?? turn.reasoningSnippet ?? '').trim()

      if (turn.toolCalls.length > 0) {
        didToolCall = true
        const outputs: Array<{ id: string; name: string; output: string }> = []
        const knowledgeSummaries: string[] = []
        const customSummaries: string[] = []
        for (const tc of turn.toolCalls) {
          const parsedArgs = parseToolArgs(tc.arguments)
          if (options.onToolCall) {
            const customRes = await options.onToolCall(tc.name, parsedArgs)
            if (customRes.handled) {
              outputs.push({ id: tc.id, name: tc.name, output: customRes.resultText })
              if (customRes.logSummary) customSummaries.push(customRes.logSummary)
              continue
            }
          }
          const res = executeKnowledgeTool(tc.name, parsedArgs, allKnowledgeChunks)
          outputs.push({
            id: tc.id,
            name: tc.name,
            output: res.handled ? res.resultText : JSON.stringify({ error: '未知工具' }),
          })
          if (res.logSummary) knowledgeSummaries.push(res.logSummary)
        }
        const batchLogs = [
          knowledgeSummaries.length > 0 ? `检索参考资料：${knowledgeSummaries.join('；')}` : '',
          customSummaries.length > 0 ? customSummaries.join('；') : '',
        ].filter(Boolean)
        if (batchLogs.length > 0) {
          toolLog = [toolLog, ...batchLogs].filter(Boolean).join('\n')
          await options.onProgress?.({ reasoning: toolLog, content: '' })
        }
        appendAssistantAndToolMessages(workMessages, turn, outputs)
        continue
      }

      reply = turn.assistantText.trim()
      reasoning = [toolLog, turnReasoning].filter(Boolean).join('\n').trim()
      break
    }

    if (!reply) {
      if (didToolCall) {
        workMessages.push({
          role: 'user',
          content: '请严格基于以上检索结果与工具执行结果，用清晰简洁的简体中文给出最终回答或制卡结果，不要再调用工具。',
        })
      }
      const finalTurn = await runFollowUpTurn(workMessages, 4096, [], toolLog || undefined)
      reply = finalTurn.assistantText.trim()
      const finalReasoning = (finalTurn.reasoningText ?? finalTurn.reasoningSnippet ?? '').trim()
      reasoning = [toolLog, finalReasoning].filter(Boolean).join('\n').trim()
    }
  } else {
    const result = await runFollowUpTurn(workMessages, 8192, [])
    reply = result.assistantText.trim()
    reasoning = (result.reasoningText ?? result.reasoningSnippet ?? '').trim()
  }

  if (!reply && reasoning) {
    await options.onProgress?.({ reasoning, content: '' })
    const summaryTurn = await runFollowUpTurn(
      [
        ...workMessages,
        {
          role: 'assistant',
          content: `（初步思考：\n${reasoning.slice(0, 2500)}\n）`,
        },
        {
          role: 'user',
          content: '请直接根据以上分析与参考资料，用清晰简洁的简体中文给出最终解答正文，不需要再输出思考过程。',
        },
      ],
      2048,
      [],
      reasoning
    )
    reply = summaryTurn.assistantText.trim()
    if (!reply) {
      reply = reasoning
      reasoning = ''
    }
  }

  if (!reply) {
    throw new Error('AI 未返回有效回复，请重试')
  }
  return { reply, ...(reasoning ? { reasoning } : {}) }
}

/**
 * Answers a student's follow-up question about a graded quiz item using project knowledge context.
 */
export async function aiFollowUpQuestionChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  question: {
    conceptName: string
    questionType: string
    prompt: string
    options: string[]
    correctAnswer: string
    userAnswer: string
    userImageDataUris?: string[]
    isCorrect: boolean
    aiGradingNote: string
    explanation: string
  }
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  history: Array<{
    role: 'user' | 'assistant'
    content: string
    imageDataUris?: string[]
    imageRefs?: ChatPromptImageRef[]
  }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasTools = (options.knowledgeChunks?.length ?? 0) > 0

  const optionsText =
    options.question.options.length > 0
      ? `选项：\n${options.question.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`
      : '题型：简答题（无选项）'

  const submittedImgCount = options.question.userImageDataUris?.length ?? 0

  const systemPrompt = `你是 QCard 的 AI 错题辅导助教。请严格结合当前项目的参考资料，耐心、清晰、直击痛点地解答学生的追问。

项目：${options.projectTitle}
知识点：${options.question.conceptName}
题干：${options.question.prompt}
${optionsText}
参考答案：${options.question.correctAnswer}
学生文字作答：${options.question.userAnswer || (submittedImgCount > 0 ? '（以手写图片作答为主）' : '未作答')}
${submittedImgCount > 0 ? `学生提交的作答图片数：${submittedImgCount} 张\n` : ''}判定结果：${options.question.isCorrect ? '正确' : '错误 / 需加强'}
AI 批注：${options.question.aiGradingNote || '无'}
原题解析：${options.question.explanation || '无'}

${excerpt ? `相关知识库原文摘录：\n${excerpt}\n` : ''}要求：
1. **严格依据参考资料**：优先以当前项目的参考资料为准；${hasTools ? '若上方摘录不足以确定细节、定义、公式约定或学生提到新概念，请主动调用 search_knowledge / read_knowledge_chunks / list_knowledge_sections 检索原文后再作答；若资料中未提及则如实说明，不要臆造。' : '若资料中未涵盖部分细节，请如实区分资料原文与补充解释。'}
2. **直击重点、简洁高效**：先用 1~2 句话直接给出结论并点透核心因果，再聚焦回答学生当前提出的具体疑问；全文通常控制在 120~260 字以内，不要铺陈背景、完整真值表或多余对比大表（除非学生明确要求“详细推导/列完整表/展开讲”）。
3. 用简体中文与简洁 Markdown 排版（重点加粗，数学公式/上下标/逻辑符号统一用 $...$ 或 $$...$$ 包裹）。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    initialUserImageUris: options.question.userImageDataUris,
    initialUserImageLabel: '[学生在本题原答卷上传的手写/作答图片]：',
    onProgress: options.onProgress,
  })
}

/**
 * Answers a student's follow-up / extension question for an Anki flashcard during review.
 */
export async function aiFollowUpCardChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  card: {
    conceptName: string
    cardType: 'basic' | 'cloze'
    front: string
    back: string
  }
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  history: Array<{
    role: 'user' | 'assistant'
    content: string
    imageDataUris?: string[]
    imageRefs?: ChatPromptImageRef[]
  }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasTools = (options.knowledgeChunks?.length ?? 0) > 0

  const systemPrompt = `你是 QCard 的 Anki 记忆卡学习助教。学生正在复习这张记忆卡，请严格结合卡片正反面与当前项目参考资料，用通俗透彻、启发思考的方式解答学生的追问与概念拓展需求。

项目：${options.projectTitle}
知识点：${options.card.conceptName}
卡片类型：${options.card.cardType === 'cloze' ? 'Cloze 填空卡' : '问答记忆卡'}
卡片正面：${options.card.front}
卡片背面（标准答案）：${options.card.back}

${excerpt ? `相关知识库原文摘录：\n${excerpt}\n` : ''}要求：
1. **严格依据参考资料**：优先对照项目参考资料中的定义、约定与推导逻辑作答；${hasTools ? '如果摘录内容不完整或涉及新名词/相邻章节，请主动调用 search_knowledge / read_knowledge_chunks / list_knowledge_sections 查阅参考资料后再回答；资料未提及的内容请如实注明。' : '资料未提及的补充解释请明确区分。'}
2. **简练直击痛点**：先用 1~2 句话正面给出结论并说明核心原因，再补充最多 2 条关键点或 1 句对比口诀；正文总长度控制在 120~250 字以内，不要罗列冗长推导、完整真值表或无关扩展（除非学生主动要求展开或举例）。
3. 用简体中文与简洁 Markdown 排版（重点加粗，数学公式、上下标或逻辑表达式使用 $...$ / $$...$$ LaTeX 包裹）。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    onProgress: options.onProgress,
  })
}

function parseSuggestionLines(rawText: string, fallback: string[]): string[] {
  const lines = rawText
    .split('\n')
    .map((line) =>
      line
        .replace(/^[-*•\d.\s、()（）]+/, '')
        .replace(/^["'「『]+|["'」』]+$/g, '')
        .trim()
    )
    .filter((line) => line.length >= 4 && line.length <= 45)
    .slice(0, 3)

  return lines.length > 0 ? lines : fallback
}

/**
 * Generates 3 tailored quick follow-up prompt options for an Anki flashcard using the auxiliary model.
 */
export async function aiGenerateCardSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  card: {
    conceptName: string
    front: string
    back: string
  }
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const result = await runner.runTurn(
    options.target,
    [
      {
        role: 'system',
        content: `你是学习助手的问题建议器（辅助模型）。请根据学生正在背诵的 Anki 记忆卡，生成 3 个最值得继续拓展追问的简短中文问题。
要求：
1. 每条不超过 22 个字，口语自然，直击底层原理推导、易混对比或具体例子。
2. 每行输出 1 个问题，不要编号、不要引号、不要多余解释。`,
      },
      {
        role: 'user',
        content: `知识点：${options.card.conceptName}
正面：${options.card.front.slice(0, 400)}
背面：${options.card.back.slice(0, 400)}`,
      },
    ],
    [],
    options.cfAiBinding
  )

  return {
    suggestions: parseSuggestionLines(result.assistantText, [
      `${options.card.conceptName}为什么是这个结论？`,
      '有哪些最容易混淆的概念要区分？',
      '能举一个直白具体的应用例子吗？',
    ]),
  }
}

/**
 * Generates 3 tailored quick follow-up prompt options using the fast auxiliary model.
 */
export async function aiGenerateQuestionSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  question: {
    conceptName: string
    prompt: string
    correctAnswer: string
    userAnswer: string
    isCorrect: boolean
    aiGradingNote: string
  }
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const systemPrompt = `你是学习助手的问题建议器（辅助模型）。请根据学生刚做完的一道题，生成 3 个最值得继续追问的简短中文问题。
要求：
1. 每条不超过 22 个字，口语自然，直击这道题的易错点、概念对比或具体推演。
2. 优先围绕学生做错的原因（若做对了则围绕延伸变式或边界情况）。
3. 每行输出 1 个问题，不要编号、不要引号、不要多余解释。`

  const userPrompt = `知识点：${options.question.conceptName}
题干：${options.question.prompt.slice(0, 400)}
参考答案：${options.question.correctAnswer}
学生作答：${options.question.userAnswer || '未作答'}
结果：${options.question.isCorrect ? '正确' : '错误/需加强'}
批注：${options.question.aiGradingNote || '无'}`

  const result = await runner.runTurn(
    options.target,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    [],
    options.cfAiBinding
  )

  const fallback = options.question.isCorrect
    ? [
        `${options.question.conceptName}有哪些容易考错的变式？`,
        '这个知识点还有哪些边界条件要注意？',
        '能出一道进阶例子巩固一下吗？',
      ]
    : [
        `为什么我选的「${(options.question.userAnswer || '答案').slice(0, 10)}」不对？`,
        `${options.question.conceptName}最核心的判断依据是什么？`,
        '用一个直白例子帮我彻底搞懂这题',
      ]

  return {
    suggestions: parseSuggestionLines(result.assistantText, fallback),
  }
}

export interface InteractiveCreateFlashcardInput {
  projectId?: string
  projectTitle?: string
  conceptName: string
  cardType: 'basic' | 'cloze'
  front: string
  back: string
  tags: string[]
}

export interface InteractiveUpdateFlashcardInput {
  cardId: string
  conceptName?: string
  cardType?: 'basic' | 'cloze'
  front?: string
  back?: string
  tags?: string[]
}

/**
 * Multi-turn global or project-scoped Chat tutor with knowledge retrieval and live Anki flashcard creation.
 */
export async function aiGeneralKnowledgeChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  scopeProject: { id: string; title: string } | null
  projects: Array<{ id: string; title: string; documentCount: number; cardCount: number }>
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  existingCards?: ExistingFlashcardItem[]
  history: Array<{
    role: 'user' | 'assistant'
    content: string
    imageDataUris?: string[]
    imageRefs?: ChatPromptImageRef[]
  }>
  onCreateFlashcard: (
    input: InteractiveCreateFlashcardInput
  ) => Promise<{ ok: boolean; resultText: string; logSummary?: string }>
  onUpdateFlashcard?: (
    input: InteractiveUpdateFlashcardInput
  ) => Promise<{ ok: boolean; resultText: string; logSummary?: string }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasKnowledge = (options.knowledgeChunks?.length ?? 0) > 0
  const projectListText =
    options.projects.length > 0
      ? options.projects
          .slice(0, 30)
          .map((p) => `- ${p.title} (id: ${p.id}, 资料 ${p.documentCount} 份, 卡片 ${p.cardCount} 张)`)
          .join('\n')
      : '（当前暂无知识库项目）'

  const scopeDesc = options.scopeProject
    ? `当前知识库范围：已限定为项目「${options.scopeProject.title}」(id: ${options.scopeProject.id})。`
    : '当前知识库范围：全局知识库（覆盖用户全部项目资料）。'

  const systemPrompt = `你是 QCard 学习问答与制卡助手。你可以查阅当前选定范围内的学习资料回答问题，也可以在用户需要时调用工具动态制作 Anki 记忆卡。

${scopeDesc}
可用知识库项目列表：
${projectListText}

${excerpt ? `与当前问题最相关的知识库摘录：\n${excerpt}\n` : ''}核心规范：
1. **严格依据参考资料**：优先对照知识库原文中的定义、结论与推导逻辑回答；${hasKnowledge ? '若上方摘录不足或涉及新概念/跨章节细节，请主动调用 search_knowledge、read_knowledge_chunks 或 list_knowledge_sections 查阅原文后再回答；若资料未提及则如实注明。' : '当前范围内暂无上传文档，若资料未涵盖请明确说明。'}
2. **动态制作与修改 Anki 记忆卡**：
   - 在决定新建或查重卡片前，可随时调用 search_existing_flashcards 检索目标项目或知识库中已有的卡片（支持按关键词或知识点筛选，也能获取 cardId 供修改），避免重复制作或与现有卡片冲突。
   - 当用户要求制作记忆卡/Anki 卡/抽认卡、整理知识点成卡或对错题做卡（含划词摘录制卡）时，请根据知识点密度与信息量自主决定最合理的卡片数量（遵循最小信息与原子化原则），直接调用 create_flashcard 工具生成卡片（支持同轮或连续创建多张）。
   - ${options.scopeProject ? `默认归属当前项目「${options.scopeProject.title}」（projectId: ${options.scopeProject.id}）。` : '处于全局知识库模式时，请根据检索命中的参考资料所属 projectId 或用户指定的项目填写 projectId（若存在多个项目且无法判断归属，先向用户确认目标项目）。'}
   - 生成的新卡片会先作为待确认卡片展示给用户，由用户手动点击「确认添加」后正式加入卡片库；在用户追问修改、精简、补充推导/例子、调整挖空或改换题型时，请直接根据历史记录中的 cardId 调用 update_flashcard 更新原卡片，不要重复新建相同卡片（仅当用户明确要求拆卡或新增卡片时再调用 create_flashcard）。
   - 概念卡片聚焦单点记忆；填空卡（cloze）使用 {{c1::答案}} 语法；数学公式或上下标统一使用 Markdown LaTeX（$...$ / $$...$$）。
   - **保留原图与引用用户附图**：若资料分块、划词附带配图或上下文中包含 Markdown 图片链接（如 \`![描述](/api/projects/.../assets/...)\`），且该图有助于题目理解或答案记忆，请在 \`front\` 或 \`back\` 中原样保留对应的图片链接，**严禁自行编造或改写图片 URL**；若用户随消息上传或划词附带了图片并标明了安全引用（如 \`![附图1](qcard-img://1)\`），制卡或改卡需要入卡时同样直接在 \`front\`/\`back\` 中写入该 Markdown 图片即可（\`qcard-img://\` 仅用于制卡/改卡工具参数，不要在普通文字回复中输出）。
   - 调用 create_flashcard 或 update_flashcard 完成后，向用户简要说明卡片要点、归属项目或修改内容（卡片预览与确认添加按钮会直接呈现在界面中，无需逐字冗余抄录全文）。
3. 使用清晰简洁的简体中文 Markdown 排版。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    extraTools: [
      buildExistingFlashcardsTool({ includeProjectFilter: !options.scopeProject }),
      buildInteractiveFlashcardTool(),
      ...(options.onUpdateFlashcard ? [buildInteractiveUpdateFlashcardTool()] : []),
    ],
    onToolCall: async (name, args) => {
      const cardSearchRes = executeExistingFlashcardTool(name, args, options.existingCards ?? [])
      if (cardSearchRes.handled) {
        return cardSearchRes
      }
      if (name === 'create_flashcard') {
        const parsed = CreateFlashcardArgsSchema.extend({
          projectId: z.string().optional(),
          projectTitle: z.string().optional(),
        }).safeParse(args)
        if (!parsed.success) {
          return {
            handled: true,
            resultText: JSON.stringify({ error: '制卡参数不完整，请提供 conceptName、cardType、front、back' }),
          }
        }
        const cardRes = await options.onCreateFlashcard({
          projectId: parsed.data.projectId?.trim() || undefined,
          projectTitle: parsed.data.projectTitle?.trim() || undefined,
          conceptName: parsed.data.conceptName,
          cardType: parsed.data.cardType,
          front: parsed.data.front,
          back: parsed.data.back,
          tags: parsed.data.tags,
        })
        return { handled: true, resultText: cardRes.resultText, logSummary: cardRes.logSummary }
      }
      if (name === 'update_flashcard' && options.onUpdateFlashcard) {
        const parsed = UpdateFlashcardArgsSchema.safeParse(args)
        if (!parsed.success) {
          return {
            handled: true,
            resultText: JSON.stringify({ error: '修改卡片参数无效，请提供有效的 cardId 及要修改的字段' }),
          }
        }
        const updateRes = await options.onUpdateFlashcard({
          cardId: parsed.data.cardId.trim(),
          conceptName: parsed.data.conceptName?.trim(),
          cardType: parsed.data.cardType,
          front: parsed.data.front?.trim(),
          back: parsed.data.back?.trim(),
          tags: parsed.data.tags,
        })
        return { handled: true, resultText: updateRes.resultText, logSummary: updateRes.logSummary }
      }
      return { handled: false, resultText: '' }
    },
    maxToolRounds: 5,
    initialUserImageLabel: '[附带学习图片]：',
    onProgress: options.onProgress,
  })
}

/**
 * Generates 3 starter prompt suggestions for standalone Chat using the auxiliary model.
 */
export async function aiGenerateChatSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  scopeLabel: string
  topicsSummary: string
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const result = await runner.runTurn(
    options.target,
    [
      {
        role: 'system',
        content: `你是学习助手的推荐提问生成器（辅助模型）。请根据用户当前选定的知识库范围与主题，生成 3 个实用简短的中文开场提问或制卡指令。
要求：
1. 每条不超过 22 个字，口语自然，可包含提问知识点、对比区别或直接让助手生成 Anki 记忆卡。
2. 每行输出 1 条，不要编号、不要引号、不要多余解释。`,
      },
      {
        role: 'user',
        content: `知识库范围：${options.scopeLabel}\n内容主题：\n${options.topicsSummary.slice(0, 600) || '暂无具体资料，可通用提问或让助手制卡'}`,
      },
    ],
    [],
    options.cfAiBinding
  )

  return {
    suggestions: parseSuggestionLines(result.assistantText, [
      '梳理当前知识库的核心考点框架',
      '帮我对比几个最容易混淆的概念',
      '根据重点内容制作 3 张 Anki 记忆卡',
    ]),
  }
}
