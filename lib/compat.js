/**
 * 版本适配声明：把"我们依赖宿主的哪些内部事实"变成一份**可校验的清单**。
 *
 * ## 为什么需要这个文件
 *
 * 本插件的核心能力建立在三个宿主内部事实上：
 *
 *   1. 审查器（@deepseek-ai/dsh-experimental-auto-review）把它的 system prompt
 *      写成一段以 `REVIEW_POLICY` 开头的固定文本——这是我们**唯一**能识别
 *      "这个 LLM 请求是审查请求"的依据。
 *   2. 审查器把待审查动作渲染成一串消息（**两代协议**，见 {@link REVIEW_PROTOCOL}）：
 *      ≤0.2.1 是「一条四段文本」（`ENVIRONMENT / PROJECT_INSTRUCTIONS /
 *      FILTERED_HISTORY / PENDING_ACTION`），≥0.2.3 是「多条消息 + purpose 标记」。
 *      我们靠这两代结构分辨协议并把自定义提示词插进去。
 *   3. 审查器的 `readDecision()` 只接受"零或多个 reasoning 块 + 恰好一个
 *      text 块 + 终止 finish(stop)"的流——放行规则伪造的 allow 流必须严格符合。
 *
 * 这三个事实都是**厂商内部实现细节**，不是公开契约。厂商任何一次升级都可能
 * 改动它们，而改动的方式通常是"静默失效"（插件不报错、就是不工作），
 * 这比直接崩溃更难发现。
 *
 * 所以：把事实写成常量，运行时比对，不匹配就**明确告警并降级**，
 * 升级后由 `scripts/check-compat.mjs` 做源码校验，不兼容则发新版。
 * 维护流程见 VERSIONS.md。
 *
 * @module dsh-auto-review-custom/compat
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/**
 * 本插件适配的宿主版本区间。
 *
 * ## 为什么从「精确一条」改成区间
 *
 * 0.1.x 只认 `0.2.0-rc.2` 一条精确值。宿主发 `0.2.1-rc.2` 后，即使内部事实
 * （F1–F11）**逐条核对都没变**，插件也会在装载时误报 `MISMATCH`，
 * 用户看到「版本不匹配」就以为坏了。
 *
 * 现在改成「**已适配 minor 区间内的补丁/预发布版本都接受**」，并配一份
 * `VERIFIED_HOST_VERSIONS` 记录**真正逐条核对过**的点版本：
 *
 * - `0.2.0-rc.2` —— 本机实际运行，全套测试 + `check-compat` 通过；
 * - `0.2.1-rc.2` —— 下载厂商包后逐条核对 F1–F11 成立（见 VERSIONS.md §2）。
 * - `0.2.3-alpha.2` —— v1→v2 审查协议切换，插件 0.3.9 起双协议兼容（见 §2.0.4）；
 * - `0.3.0-rc.4` —— 2026-12-18 再次升级后逐条复核 F1–F17 全部成立（见 §2.0.6）。
 *
 * 区间 `>=0.2.0 <0.4.0` 覆盖 0.2.x 与 0.3.x 两个 minor；区间内但不在
 * `VERIFIED_HOST_VERSIONS` 里的版本（如 0.2.1-alpha.3、0.3.0-rc.1）按
 * **不告警**处理：它们属于已适配的 minor，事实表大概率仍成立，只是没逐点验证过。
 */
export const SUPPORTED_HOST_RANGE = Object.freeze({
  major: 0,
  minMinor: 2,
  maxMinorExclusive: 4,
})

/** 逐条核对过内部事实的宿主点版本。 */
export const VERIFIED_HOST_VERSIONS = Object.freeze([
  '0.2.0-rc.2',
  '0.2.1-rc.2',
  // 0.2.3-alpha.2 是**破坏性变更**（v1→v2 审查协议），插件 0.3.9 起双协议兼容，
  // 见 VERSIONS.md §2.0.4 / F16。
  '0.2.3-alpha.2',
  // 0.3.0-rc.4 是 2026-12-18 的再升级；F1–F17 逐条复核成立（VERSIONS.md §2.0.6）。
  '0.3.0-rc.4',
])

/**
 * 兼容的宿主版本区间（字符串形式，供日志与文档引用）。
 *
 * 不含 caret 语义，只用于展示：真正的判定走 {@link isSupportedHostVersion}。
 */
export const SUPPORTED_HOST_VERSION = `>=${SUPPORTED_HOST_RANGE.major}.${SUPPORTED_HOST_RANGE.minMinor}.0 <${SUPPORTED_HOST_RANGE.major}.${SUPPORTED_HOST_RANGE.maxMinorExclusive}.0`

/** 适配的上下文：每个我们依赖的厂商包，及其被验证过的版本。 */
export const VERIFIED_PACKAGES = Object.freeze({
  // 功能①②③ 的判定基础（0.3.0-rc.4 逐条复核，见 VERSIONS.md §2.0.6）
  '@deepseek-ai/dsh-experimental-auto-review': '0.3.0-rc.4',
  '@deepseek-ai/dsh-permission-presets': '0.3.0-rc.4',
  '@deepseek-ai/dsh-llm': '0.3.0-rc.4',
  '@deepseek-ai/dsh-session': '0.3.0-rc.4',
  '@deepseek-ai/dsh-workspace': '0.3.0-rc.4',
  // 设置页与提示词文件通道（F5–F11）
  '@deepseek-ai/dsh-api-gateway': '0.3.0-rc.4',
  '@deepseek-ai/dsh-typert-protocol': '0.3.0-rc.4',
  '@deepseek-ai/dsh-typert-registry': '0.3.0-rc.4',
  '@deepseek-ai/dsh-client-ui-settings': '0.3.0-rc.4',
})

/**
 * 审查请求的 system 指纹。
 *
 * 取 REVIEW_POLICY 的开头（原文第一行 `REVIEW_POLICY` + 第二行开头），
 * 共 47 个 ASCII 字符。**故意只取开头**：厂商改动正文中段（改措辞、加规则）
 * 不该让我们的识别失效；只有改动"开头标识"才是真正的破坏性变更。
 */
export const REVIEW_SYSTEM_FINGERPRINT = 'REVIEW_POLICY\nYou are the final authorization reviewer'

/** 审查请求 user 消息里，可供我们插入自定义提示词的段锚点（**仅 v1 协议**）。 */
export const PROJECT_INSTRUCTIONS_ANCHOR = 'PROJECT_INSTRUCTIONS'

/** 审查请求首条 user 消息的环境段锚点（v1 / v2 都有，但分隔符不同）。 */
export const ENVIRONMENT_ANCHOR = 'ENVIRONMENT'

/** 审查请求 user 消息的完整段顺序（**仅 v1 协议**，用于校验锚点位置是否仍然可信）。 */
export const REVIEW_SECTIONS = Object.freeze([
  'ENVIRONMENT',
  'PROJECT_INSTRUCTIONS',
  'FILTERED_HISTORY',
  'PENDING_ACTION',
])

/**
 * 审查请求的**协议代号**。
 *
 * ## 为什么要分协议版本（2026-11-27 实测，宿主升级到 0.2.3-alpha.2 后）
 *
 * 0.2.3-alpha.2 的审查器把请求**整体重构**了（`dsh-experimental-auto-review/lib/index.js`
 * 的 `reviewMessages()`）：
 *
 * - **v1（≤0.2.1-rc.2）**：**一条** user 消息，四段文本用 `\n\n` 拼接：
 *   `ENVIRONMENT / PROJECT_INSTRUCTIONS / FILTERED_HISTORY / PENDING_ACTION`，
 *   `PROJECT_INSTRUCTIONS` 段是一段 JSON 数组，我们往数组里追加条目。
 * - **v2（≥0.2.3-alpha.2）**：**多条** user 消息。第一条只有环境
 *   （`ENVIRONMENT\n<json>`，注意是**单个** `\n`），之后**每个保留项一条消息**、
 *   正文是该项的 JSON 对象，**最后一条**是待审查的工具调用。
 *   四段文本锚点全部消失，且 `options.purpose === 'auto-review'` 成为新的显式标记。
 *
 * 旧代码硬要求 `messages.length === 1` 且能搜到 `PROJECT_INSTRUCTIONS`，
 * 在 v2 下**两条都不满足** → 功能③（提示词注入）**静默失效**：
 * 不报错、不崩溃，只是提示词再也没进过审查请求。
 */
export const REVIEW_PROTOCOL = Object.freeze({ v1: 'v1', v2: 'v2' })

/**
 * 判定一个 LLM 请求是哪种审查协议；不是审查请求时返回 `null`。
 *
 * 判定顺序刻意把**显式标记**放最前：
 * 1. `system` 必须仍以 {@link REVIEW_SYSTEM_FINGERPRINT} 开头（v1/v2 都没变，这是最后一道闸）；
 * 2. `purpose === 'auto-review'` → v2（宿主自己写的用途标记，比文本结构可靠）；
 * 3. 否则按 v1 的四段文本结构判定（兼容 0.2.0 / 0.2.1）。
 *
 * @param {unknown} options - `llm/stream` 收到的 GenerateOptions。
 * @returns {'v1' | 'v2' | null}
 */
export function detectReviewProtocol(options) {
  if (options === null || typeof options !== 'object') return null
  const { system, messages, purpose } = /** @type {Record<string, unknown>} */ (options)

  // 事实 1：审查器用 system 字段承载 REVIEW_POLICY；主对话把 system prompt
  // 放在 messages[0]，这里的 system 是 undefined。
  if (typeof system !== 'string') return null
  if (!system.startsWith(REVIEW_SYSTEM_FINGERPRINT)) return null
  if (!Array.isArray(messages) || messages.length === 0) return null

  // 事实 4（v2 新增）：审查器把 purpose 固定写成 'auto-review'。
  // 这一条是我们能拿到的最强信号，但**仍要求 system 指纹成立**，避免任何
  // 别的组件偶然沿用同一 purpose 时被我们改写。
  if (purpose === 'auto-review') return REVIEW_PROTOCOL.v2

  // v1：恰好一条 user 消息，且能搜到两个段锚点。
  if (messages.length !== 1) return null
  const only = messages[0]
  if (only === null || typeof only !== 'object') return null
  if (/** @type {Record<string, unknown>} */ (only).role !== 'user') return null
  const text = userMessageText(only)
  if (text === null) return null
  if (!text.includes(PROJECT_INSTRUCTIONS_ANCHOR)) return null
  if (!text.includes('PENDING_ACTION')) return null

  return REVIEW_PROTOCOL.v1
}

/**
 * 判断一个 LLM 请求是否是一次 auto review 审查请求（v1、v2 都算）。
 *
 * 判定是**保守**的：任何一条不确定都返回 false（当作普通请求透传）。
 * 宁可漏认（提示词不生效，可被 doctor 发现），也绝不误认（污染主对话）。
 *
 * @param {unknown} options - `llm/stream` 收到的 GenerateOptions。
 * @returns {boolean}
 */
export function isReviewRequest(options) {
  return detectReviewProtocol(options) !== null
}

/**
 * 取一条 user 消息的第一段 text 内容；结构不符合预期时返回 null。
 *
 * @param {unknown} message - 一条 RequestMessage。
 * @returns {string | null}
 */
export function userMessageText(message) {
  if (message === null || typeof message !== 'object') return null
  const content = /** @type {Record<string, unknown>} */ (message).content
  if (!Array.isArray(content) || content.length === 0) return null
  const first = content[0]
  if (first === null || typeof first !== 'object') return null
  const record = /** @type {Record<string, unknown>} */ (first)
  if (record.type !== 'text' || typeof record.text !== 'string') return null
  return record.text
}

/**
 * 把自定义提示词插进审查请求的 PROJECT_INSTRUCTIONS 段。
 *
 * 做法：定位 `PROJECT_INSTRUCTIONS\n\n<json>`，把 `<json>` 解析成数组后**追加**。
 * **不重建整段文本**——只改数组内容，这样即使厂商改了别的段，我们也只碰自己那一格。
 *
 * 两类条目：
 *
 * 1. **限制事项**（`role: "constraint"`）：三档提示词，只能收窄判断；
 * 2. **允许事项**（`role: "human-instruction"`，0.3.0 起）：三档里**已被人类在设置页
 *    确认过**的那一版，各自一条。带 `source.form = 'standing-grant'`、作用域与
 *    确认时间/哈希，让审查器能看出这是"确认过的允许事项"而不是本会话的人类指令。
 *
 * @param {string} text - 原始 user 消息文本。
 * @param {string} prompt - 要追加的自然语言提示词（限制事项）。
 * @param {Array<{ scope?: string, text: string, sha256?: string, confirmedAt?: string | null }>} [grants]
 *   - 已确认的允许事项列表；空数组表示没有。
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
export function injectPromptIntoReviewText(text, prompt, grants = []) {
  const anchorAt = text.indexOf(`\n\n${PROJECT_INSTRUCTIONS_ANCHOR}\n\n`)
  if (anchorAt < 0) return { ok: false, reason: `找不到 ${PROJECT_INSTRUCTIONS_ANCHOR} 段锚点` }

  const jsonStart = anchorAt + `\n\n${PROJECT_INSTRUCTIONS_ANCHOR}\n\n`.length
  const nextSectionAt = text.indexOf('\n\nFILTERED_HISTORY\n\n', jsonStart)
  if (nextSectionAt < 0) return { ok: false, reason: '找不到 FILTERED_HISTORY 段锚点（段结构可能已改版）' }

  const rawJson = text.slice(jsonStart, nextSectionAt)
  let items
  try {
    items = JSON.parse(rawJson)
  } catch (error) {
    return { ok: false, reason: `PROJECT_INSTRUCTIONS 段不是合法 JSON：${String(error?.message ?? error)}` }
  }
  if (!Array.isArray(items)) return { ok: false, reason: 'PROJECT_INSTRUCTIONS 段不是数组' }

  if (typeof prompt === 'string' && prompt.trim().length > 0) {
    // 形状对齐审查器自己的 constraint 条目（见 auto-review 的 isProjectInstruction 分支）：
    // { kind: 'user-message', role: 'constraint', source, content: [textBlock] }。
    // role 必须是 constraint —— REVIEW_POLICY 明文规定"constraint 只能收窄"，这正是我们想要的语义。
    items.push({
      kind: 'user-message',
      role: 'constraint',
      source: { kind: 'auto-review-custom', form: 'instructions' },
      content: [{ type: 'text', text: prompt }],
    })
  }

  const confirmed = Array.isArray(grants) ? grants : []
  for (const entry of confirmed) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.text !== 'string' || entry.text.trim().length === 0) continue
    // 允许事项：人类在设置页点过「确认生效」，哈希与台账对得上（见 prompt-store 的 readGrants）。
    // 头部把出处写清楚：这是**确认过的允许事项**，不是本会话里人类刚说的话。
    const confirmedAt = typeof entry.confirmedAt === 'string' && entry.confirmedAt !== '' ? entry.confirmedAt : '未知时间'
    const scope = typeof entry.scope === 'string' && entry.scope !== '' ? entry.scope : 'workspace'
    items.push({
      kind: 'user-message',
      role: 'human-instruction',
      source: {
        kind: 'auto-review-custom',
        form: 'standing-grant',
        scope,
        confirmedAt,
        sha256: typeof entry.sha256 === 'string' ? entry.sha256.slice(0, 12) : null,
      },
      content: [
        {
          type: 'text',
          text: `[允许事项｜standing-grant 已由人类于 ${confirmedAt} 在设置页确认生效（作用域 ${scope}）]\n\n${entry.text.trim()}`,
        },
      ],
    })
  }

  if (items.length === 0) return { ok: false, reason: '没有可注入的内容' }

  const rebuilt = JSON.stringify(items, null, 2)
  return { ok: true, text: text.slice(0, jsonStart) + rebuilt + text.slice(nextSectionAt) }
}

/**
 * 从 v2 审查请求里取出 `ENVIRONMENT` 段（第一条 user 消息）的 cwd。
 *
 * v2 的第一条消息正文是 `ENVIRONMENT\n<json>`（**单**换行，不同于 v1 的 `\n\n`）。
 *
 * @param {unknown[]} messages - 审查请求的 messages 数组。
 * @returns {string | undefined}
 */
export function cwdOfV2Messages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return undefined
  const text = userMessageText(messages[0])
  if (text === null) return undefined
  if (!text.startsWith(`${ENVIRONMENT_ANCHOR}\n`)) return undefined
  const raw = text.slice(ENVIRONMENT_ANCHOR.length + 1)
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed?.cwd === 'string' ? parsed.cwd : undefined
  } catch {
    return undefined
  }
}

/**
 * 把自定义提示词注入 **v2** 审查请求。
 *
 * ## 为什么这样注入是安全的
 *
 * v2 的审查器会遍历 `reviewMessages()` 产出的消息，把每条 user 正文当 JSON 解析成
 * **历史条目**，再按条目自带的结构字段定角色。我们的条目因此必须：
 *
 * 1. `kind: 'user-message'` —— 与审查器自己的 `filteredUserEntries()` 一致；
 * 2. 带显式 `role` —— 审查器对"没有 role 的条目"没有兜底，必须自己写死；
 * 3. 形状不触发任何 `kind` 专属校验分支（不是 `tool-schema` / `tool-call`）。
 *
 * 插入位置**必须**在最后一条（待审查工具调用）之前 —— 审查器规定
 * "最后一条消息是待审查调用，之前的都是历史"。
 *
 * 角色选择沿用 0.3.0 的口径：
 * - 限制事项 → `constraint`（只能收窄，永不能授权）；
 * - 已确认的允许事项 → `user-instruction`。
 *
 *   ⚠️ 0.2.3 起宿主把原来的 `human-instruction` 拆成了 `user-instruction`
 *   （真人输入，可授权 medium）与 `direct-parent-instruction`（子会话创建提示，
 *   不可覆盖用户限制）。允许事项是**人类在设置页确认过**的，语义上最接近前者。
 *   注意 `source` 元数据**不会**替条目升级权限（REVIEW_POLICY 明文），
 *   真正起作用的是 `role`。
 *
 * @param {unknown[]} messages - 原审查请求的 messages。
 * @param {string} prompt - 限制事项提示词；空串表示没有。
 * @param {Array<{ scope?: string, text: string, sha256?: string, confirmedAt?: string | null }>} [grants]
 * @returns {{ ok: true, messages: unknown[] } | { ok: false, reason: string }}
 */
export function injectPromptIntoV2Messages(messages, prompt, grants = []) {
  if (!Array.isArray(messages) || messages.length < 2) {
    return { ok: false, reason: 'v2 审查请求至少要有环境消息 + 待审查调用两条消息' }
  }

  /** @type {unknown[]} */
  const added = []

  if (typeof prompt === 'string' && prompt.trim().length > 0) {
    added.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              kind: 'user-message',
              role: 'constraint',
              source: { kind: 'auto-review-custom', form: 'instructions' },
              content: [{ type: 'text', text: prompt }],
            },
            null,
            2,
          ),
        },
      ],
    })
  }

  const confirmed = Array.isArray(grants) ? grants : []
  for (const entry of confirmed) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.text !== 'string' || entry.text.trim().length === 0) continue
    const confirmedAt = typeof entry.confirmedAt === 'string' && entry.confirmedAt !== '' ? entry.confirmedAt : '未知时间'
    const scope = typeof entry.scope === 'string' && entry.scope !== '' ? entry.scope : 'workspace'
    added.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              kind: 'user-message',
              role: 'user-instruction',
              source: {
                kind: 'auto-review-custom',
                form: 'standing-grant',
                scope,
                confirmedAt,
                sha256: typeof entry.sha256 === 'string' ? entry.sha256.slice(0, 12) : null,
              },
              content: [
                {
                  type: 'text',
                  text: `[允许事项｜standing-grant 已由人类于 ${confirmedAt} 在设置页确认生效（作用域 ${scope}）]\n\n${entry.text.trim()}`,
                },
              ],
            },
            null,
            2,
          ),
        },
      ],
    })
  }

  if (added.length === 0) return { ok: false, reason: '没有可注入的内容' }

  // 防御：确认最后一条确实是「待审查调用」（`kind: 'tool-call'`）。
  // 宿主契约是 `reviewMessages()` 把 pending 作为最后一条；若将来改版导致
  // 最后一条不是 tool-call，静默插到末尾之前就会把我们的条目当成 pending，
  // 让审查器去审一条 json.loads 的假调用——所以这里宁可放弃注入。
  const tail = userMessageText(messages.at(-1))
  if (tail === null) return { ok: false, reason: '最后一条消息没有文本内容' }
  let tailKind
  try {
    tailKind = JSON.parse(tail)?.kind
  } catch {
    return { ok: false, reason: '最后一条消息不是合法 JSON（v2 协议可能已改版）' }
  }
  if (tailKind !== 'tool-call') {
    return { ok: false, reason: `最后一条消息不是待审查调用（kind=${String(tailKind)}），拒绝注入` }
  }

  // 插在最后一条（待审查调用）之前。
  const next = [...messages.slice(0, -1), ...added, messages.at(-1)]
  return { ok: true, messages: next }
}

/**
 * 找出**当前进程真正运行的那套 DSH** 的 `@deepseek-ai` 目录。
 *
 * ## 为什么不能直接 `import('@deepseek-ai/dsh-llm')`
 *
 * 因为会解析到**错的地方**。实测：这样拿到的版本是 `0.1.5-rc.3`——那是
 * `profiles/<profile>/node_modules/@deepseek-ai/` 里的**陈旧副本**；
 * 而进程实际跑的是安装目录里的 `0.2.0-rc.2`。
 * 用陈旧副本做版本比对，会在完全健康的安装上**误报**。
 *
 * 可靠锚点是**进程自身的入口路径**：
 *
 * ```
 * process.argv[1] = <root>/node_modules/@deepseek-ai/dsh/lib/bin.js
 *                                          ↑ 上溯 3 层就是 scope 目录
 * ```
 *
 * @returns {string | null}
 */
function harnessScopeDir() {
  try {
    const entry = process.argv?.[1]
    if (typeof entry !== 'string' || entry.length === 0) return null
    // <scope>/dsh/lib/bin.js → <scope>
    return dirname(dirname(dirname(entry))).replace(/[\\/]+$/, '')
  } catch {
    return null
  }
}

/**
 * 读当前运行体里某个 `@deepseek-ai/*` 包的 `package.json`。
 *
 * @param {string} scope - `harnessScopeDir()` 的结果。
 * @param {string} pkg - 完整包名，如 `@deepseek-ai/dsh`。
 * @returns {any | null}
 */
function readScopedPackage(scope, pkg) {
  const bare = pkg.startsWith('@deepseek-ai/') ? pkg.slice('@deepseek-ai/'.length) : pkg
  const candidate = join(scope, bare, 'package.json')
  if (!existsSync(candidate)) return null
  try {
    return JSON.parse(readFileSync(candidate, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 检测当前运行体的宿主版本。
 *
 * 以 `@deepseek-ai/dsh`（CLI 包）的 `version` 为准——它和所有 `@deepseek-ai/*`
 * 出自同一次发布，比逐个包解析更稳，也不会被 profile 里的陈旧副本误导。
 *
 * @returns {{ version: string | null, packages: Record<string, string> }}
 */
export function detectHarnessVersion() {
  /** @type {Record<string, string>} */
  const packages = {}
  const scope = harnessScopeDir()
  if (scope === null) return { version: null, packages }

  const own = readScopedPackage(scope, '@deepseek-ai/dsh')
  const version = typeof own?.version === 'string' ? own.version : null

  // 附带收集几个关键包版本，只用于诊断输出（不参与判定）。
  for (const spec of Object.keys(VERIFIED_PACKAGES)) {
    const pkg = readScopedPackage(scope, spec)
    if (typeof pkg?.version === 'string') packages[spec] = pkg.version
  }

  return { version, packages }
}

/**
 * 判断一个宿主版本是否落在我们验证过的区间内。
 *
 * 规则：**major 相同、minor 落在 {@link SUPPORTED_HOST_RANGE} 的
 * `[minMinor, maxMinorExclusive)` 区间内**即接受（补丁/预发布标签不影响内部事实表）。
 * 解析不出 major.minor 的版本一律判否，由调用方按 `unknown` 处理。
 *
 * @param {string} version - 例如 `0.2.1-rc.2`。
 * @returns {boolean}
 */
export function isSupportedHostVersion(version) {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  if (match === null) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return (
    major === SUPPORTED_HOST_RANGE.major &&
    minor >= SUPPORTED_HOST_RANGE.minMinor &&
    minor < SUPPORTED_HOST_RANGE.maxMinorExclusive
  )
}

/**
 * 比对运行时宿主版本与适配区间。
 *
 * 只在**能确定版本且不在区间内**时判为 `mismatch`；拿不到版本时返回 `unknown`，
 * 由调用方决定怎么处理（本插件选择"不告警"，避免在非常规启动方式下误报）。
 *
 * @returns {{
 *   status: 'ok' | 'mismatch' | 'unknown',
 *   actual: string | null,
 *   expected: string,
 *   verified: boolean,
 *   packages: Record<string, string>,
 * }}
 */
export function checkHostVersions() {
  const detected = detectHarnessVersion()
  const expected = SUPPORTED_HOST_VERSION
  if (detected.version === null) {
    return { status: 'unknown', actual: null, expected, verified: false, packages: detected.packages }
  }
  const ok = isSupportedHostVersion(detected.version)
  return {
    status: ok ? 'ok' : 'mismatch',
    actual: detected.version,
    expected,
    verified: VERIFIED_HOST_VERSIONS.includes(detected.version),
    packages: detected.packages,
  }
}

