/**
 * Host half of the Tone Deck bundle.
 *
 * Publishes POST /plugins/tone-deck/advice. The browser panel sends the photo's
 * measured statistics and the current slider values; the host answers with a
 * short explanation plus numeric deltas, using whatever model is selected in
 * DSH. No API key, endpoint or model name is configured inside the panel.
 *
 * The call follows dsh-media-desk's host pattern: the panel posts measurements,
 * and the host resolves the current default model through agentDefaultModel and
 * llm.prepareCall. No API key, endpoint or model name is configured in the panel.
 *
 * Each message is { id, role, content: [{ type: 'text', text }], source }, which
 * is the shape @deepseek-ai/dsh-llm expects.
 */

import { randomUUID } from 'node:crypto'

const ROUTE = '/plugins/tone-deck/advice'
const MODELS_ROUTE = '/plugins/tone-deck/models'
const MAX_TEXT_CHARS = 500
const MAX_BODY_BYTES = 32 * 1024
const MAX_MODELS = 240

const TONE_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']
const COLOR_KEYS = ['temp', 'tint', 'saturation', 'vibrance']

// Routed providers can require a conversation id on every request; keep one
// stable id per plugin instance instead of leaving the header empty.
const SESSION_ID = `tone-deck-${randomUUID()}`

const SYSTEM_PROMPT = [
  '你是摄影调色助手，负责根据画面统计和当前滑块给出具体的调色数值。',
  '只能使用这些参数，数值表示相对当前值的增量，范围 -100 到 100：',
  '影调：exposure 曝光、contrast 对比度、highlights 高光、shadows 阴影、whites 白色、blacks 黑色。',
  '色彩：temp 色温（正暖负冷）、tint 色调（正绿负品红）、saturation 饱和度、vibrance 自然饱和度。',
  '已经合适的参数不要硬改，色偏不明显时不要乱给色温。不要建议局部蒙版或本工具没有的参数。',
  '只返回一个 JSON 对象，不要 Markdown 代码块，不要额外文字。',
  '格式：{"reply":"中文一两句解释","params":{"exposure":0},"color":{}}',
].join('\n')

function clampNumber(value, min, max) {
  const n = Number(value)
  if (!isFinite(n)) return 0
  return Math.max(min, Math.min(max, Math.round(n)))
}

function sanitizeSeries(source, keys) {
  const out = {}
  if (!source || typeof source !== 'object') return out
  for (const key of keys) {
    const value = Number(source[key])
    if (isFinite(value) && value !== 0) out[key] = clampNumber(value, -100, 100)
  }
  return out
}

function sanitizeStats(source) {
  if (!source || typeof source !== 'object') return null
  const pick = (key, min, max) => {
    const n = Number(source[key])
    return isFinite(n) ? Math.max(min, Math.min(max, Math.round(n * 10) / 10)) : null
  }
  return {
    lum: pick('lum', 0, 100),
    p05: pick('p05', 0, 255),
    p50: pick('p50', 0, 255),
    p95: pick('p95', 0, 255),
    clipHi: pick('clipHi', 0, 100),
    clipLo: pick('clipLo', 0, 100),
    sat: pick('sat', 0, 1),
    cast: pick('cast', -100, 100),
    tint: pick('tint', -100, 100),
  }
}

function sanitizeHistory(source) {
  if (!Array.isArray(source)) return []
  return source.slice(-6).map((item) => {
    if (!item || typeof item.text !== 'string') return null
    const text = item.text.trim().slice(0, 500)
    if (!text) return null
    return { role: item.role === 'assistant' ? 'assistant' : 'user', text }
  }).filter(Boolean)
}

function buildUserText(text, history, stats, params, color) {
  const lines = []
  if (history.length) {
    lines.push('最近对话：')
    for (const item of history) lines.push(`${item.role === 'user' ? '用户' : '助手'}：${item.text}`)
    lines.push('')
  }
  if (stats) {
    lines.push(
      `画面统计：平均亮度 ${stats.lum}%，反差 p5–p95 = ${stats.p05}–${stats.p95}，`
        + `高光剪切 ${stats.clipHi}%，暗部剪切 ${stats.clipLo}%，平均饱和度 ${stats.sat}，`
        + `色偏 ${stats.cast}（正=偏暖），色调 ${stats.tint}（正=偏绿）。`,
    )
  }
  lines.push(`当前影调：${JSON.stringify(params)}`)
  lines.push(`当前色彩：${JSON.stringify(color)}`)
  lines.push(`用户要求：${text}`)
  return lines.join('\n')
}

function userMessage(text) {
  return {
    id: `tone-deck-${Date.now()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function stripFence(value) {
  const out = String(value || '').trim()
  const fence = out.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/)
  return fence ? fence[1].trim() : out
}

function parseAnswer(raw) {
  const text = stripFence(raw)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return { reply: text.slice(0, 600), params: {}, color: {} }
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return { reply: text.slice(0, 600), params: {}, color: {} }
  }
  const reply = typeof data.reply === 'string' && data.reply.trim() ? data.reply.trim() : ''
  return {
    reply,
    params: sanitizeSeries(data.params, TONE_KEYS),
    color: sanitizeSeries(data.color, COLOR_KEYS),
  }
}

/** 解析本次请求要用的模型：优先用面板里选的，否则跟随 DSH 默认模型。 */
function resolveSelection(ctx, requested) {
  const llm = ctx.get('llm')
  const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (!requested || typeof requested.provider !== 'string' || typeof requested.model !== 'string') return fallback
  if (!requested.provider || !requested.model) return fallback
  const known = typeof llm?.listProviders === 'function' ? llm.listProviders() : []
  return known.some((p) => p.id === requested.provider)
    ? { provider: requested.provider, model: requested.model }
    : fallback
}

/** 列出 DSH 里已注册且能列目录的模型，供面板下拉选择。 */
async function listModelGroups(ctx) {
  const llm = ctx.get('llm')
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
    throw new Error('当前 DSH 版本没有提供模型目录')
  }
  const current = ctx.get('agentDefaultModel')?.currentSelection?.() || null
  const providers = llm.listProviders()

  // 并行读取各 provider 的模型目录；单个 provider 最多等 3 秒，避免一个慢源拖住整个下拉。
  const loaded = await Promise.all(providers.map(async (provider) => {
    let models = []
    try {
      models = await Promise.race([
        llm.listModels(provider.id),
        new Promise((resolve) => setTimeout(() => resolve([]), 3000)),
      ])
    } catch {
      models = []
    }
    const rows = []
    for (const model of models) {
      if (!model || typeof model.id !== 'string' || typeof model.name !== 'string') continue
      if (Array.isArray(model.inputModalities) && !model.inputModalities.includes('text')) continue
      rows.push({
        id: model.id,
        name: model.name,
        description: typeof model.description === 'string' ? model.description : '',
        badge: model.badge && typeof model.badge.text === 'string' ? model.badge.text : '',
      })
    }
    return rows.length ? { provider: provider.id, name: provider.name || provider.id, models: rows } : null
  }))

  const groups = []
  let total = 0
  for (const group of loaded) {
    if (!group || total >= MAX_MODELS) continue
    const models = group.models.slice(0, MAX_MODELS - total)
    total += models.length
    groups.push({ ...group, models })
  }

  // 把当前默认模型所在的 provider 排到最前，减少一次下拉查找。
  if (current && current.provider) {
    groups.sort((a, b) => (a.provider === current.provider ? -1 : b.provider === current.provider ? 1 : 0))
  }
  return { current, groups }
}

async function streamAdvice(ctx, text, history, stats, params, color, requested, signal) {
  const selection = resolveSelection(ctx, requested)
  if (!selection || !selection.provider || !selection.model) {
    throw new Error('DSH 还没有选择默认模型')
  }
  const llm = ctx.get('llm')
  if (!llm || typeof llm.prepareCall !== 'function') {
    throw new Error('当前 DSH 版本没有提供模型服务')
  }

  const call = await llm.prepareCall(
    { provider: selection.provider, model: selection.model, maxTokens: 1600 },
    signal,
    (controls, model) => {
      // 调色建议不需要深度推理，优先用该模型最轻的推理档，回复更快、也不容易把 token 花在思考上。
      const effort = model?.reasoning?.efforts?.[0]?.id
      return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
    },
  )

  let output = ''
  const stream = call.stream({
    ...call.config,
    system: SYSTEM_PROMPT,
    messages: [userMessage(buildUserText(text, history, stats, params, color))],
    sessionId: SESSION_ID,
    signal,
  })
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') {
      output += chunk.text
    } else if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text') {
      if (!output) output += chunk.block.text
    } else if (chunk.type === 'finish') {
      const reason = chunk.reason
      if (reason && reason.kind === 'error') {
        const failure = reason.failure
        throw new Error(failure && failure.message ? failure.message : '模型调用失败')
      }
      if (reason && reason.kind === 'aborted') throw new Error('模型调用已取消')
      break
    }
  }

  if (!output.trim()) throw new Error('模型没有返回内容')
  return { ...parseAnswer(output), model: selection.model }
}

/** 插件路由不走宿主鉴权，必须自己检查来源与登录状态。 */
function requestRejection(ctx, req) {
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection !== 'function') return 403
  return connection.requestRejection({ headers: req.headers })
}

function readJsonBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limitBytes) {
        fail(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('error', fail)
    req.on('end', () => {
      if (settled) return
      settled = true
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

export const inject = ['webServer', 'connection']

export function apply(ctx) {
  ctx.effect(() => {
    const disposeAdvice = ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: async (req, res) => {
        const rejection = requestRejection(ctx, req)
        if (rejection) {
          sendJson(res, rejection, { error: '未授权' })
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: '请使用 POST' })
          return
        }

        const controller = new AbortController()
        res.on('close', () => controller.abort())

        try {
          const body = await readJsonBody(req, MAX_BODY_BYTES)
          const text = body && typeof body.text === 'string' ? body.text.trim() : ''
          if (!text) {
            sendJson(res, 400, { error: '缺少调整描述' })
            return
          }
          if (text.length > MAX_TEXT_CHARS) {
            sendJson(res, 413, { error: `描述不能超过 ${MAX_TEXT_CHARS} 个字` })
            return
          }

          const stats = sanitizeStats(body.stats)
          const params = sanitizeSeries(body.params, TONE_KEYS)
          const color = sanitizeSeries(body.color, COLOR_KEYS)
          const history = sanitizeHistory(body.history)
          const answer = await streamAdvice(ctx, text, history, stats, params, color, body.model, controller.signal)

          if (!answer.reply) {
            const hasNumbers = Object.keys(answer.params).length > 0 || Object.keys(answer.color).length > 0
            answer.reply = hasNumbers ? '按当前画面给出一组建议。' : '当前参数已经比较合适，可以只做微调。'
          }

          sendJson(res, 200, answer)
        } catch (err) {
          if (controller.signal.aborted) return
          const message = err && err.message ? String(err.message) : String(err)
          ctx.logger?.warn?.(`[tone-deck] ${message}`)
          sendJson(res, 500, { error: message })
        }
      },
    })

    const disposeModels = ctx.webServer.register({
      kind: 'exact',
      path: MODELS_ROUTE,
      handler: async (req, res) => {
        const rejection = requestRejection(ctx, req)
        if (rejection) {
          sendJson(res, rejection, { error: '未授权' })
          return
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: '请使用 GET' })
          return
        }
        try {
          sendJson(res, 200, await listModelGroups(ctx))
        } catch (err) {
          const message = err && err.message ? String(err.message) : String(err)
          ctx.logger?.warn?.(`[tone-deck] ${message}`)
          sendJson(res, 500, { error: message })
        }
      },
    })

    return () => {
      disposeAdvice()
      disposeModels()
    }
  }, 'dsh-tone-deck: advice routes')
}
