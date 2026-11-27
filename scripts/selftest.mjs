/**
 * 自测：不启动 DSH，纯 Node 喂假数据验证全部纯逻辑。
 *
 * 运行：node scripts/selftest.mjs
 * 退出码 0 = 全通过。
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

import {
  REVIEW_SYSTEM_FINGERPRINT,
  cwdOfV2Messages,
  detectReviewProtocol,
  injectPromptIntoReviewText,
  injectPromptIntoV2Messages,
  isReviewRequest,
} from '../lib/compat.js'
import { decide, isPathUnder, writableRootsFor } from '../lib/rules.js'
import { composePrompts } from '../lib/prompts.js'
import { parseConfig } from '../lib/config.js'
import { applyDefaultPreset, describeDefaultPreset } from '../lib/default-preset.js'

let pass = 0
let fail = 0

/**
 * 一条断言。
 * @param {string} label
 * @param {boolean} condition
 * @param {string} [detail]
 */
function check(label, condition, detail) {
  if (condition) {
    pass += 1
    console.log(`  PASS  ${label}`)
  } else {
    fail += 1
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 一条异步断言。 */
async function acheck(label, thunk) {
  let result
  try {
    result = await thunk()
  } catch (error) {
    fail += 1
    console.log(`  FAIL  ${label} — 抛错：${String(error?.message ?? error)}`)
    return
  }
  check(label, result)
}

let section = 0
function heading(title) {
  section += 1
  console.log(`\n[${section}] ${title}`)
}

/** 造一条审查请求样例。 */
function reviewRequest({ action = { name: 'pwsh', arguments: { command: 'git status' } }, projectInstructions = [] } = {}) {
  return {
    provider: 'p',
    model: 'm',
    system: `${REVIEW_SYSTEM_FINGERPRINT}\n...rest...`,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              'ENVIRONMENT',
              JSON.stringify({ cwd: 'C:\\ws' }, null, 2),
              'PROJECT_INSTRUCTIONS',
              JSON.stringify(projectInstructions, null, 2),
              'FILTERED_HISTORY',
              '[]',
              'PENDING_ACTION',
              JSON.stringify({ name: action.name, description: 'd', parameters: {}, arguments: action.arguments }, null, 2),
            ].join('\n\n'),
          },
        ],
      },
    ],
  }
}

// ── 1. 审查请求识别 ──────────────────────────────────────────────────────
heading('审查请求识别')
check('正例：标准审查请求被识别', isReviewRequest(reviewRequest()) === true)
check(
  '反例：主对话请求（无 system）不被识别',
  isReviewRequest({ provider: 'p', model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }) === false,
)
check(
  '反例：system 只是普通内容',
  isReviewRequest({ provider: 'p', model: 'm', system: 'You are a coding agent', messages: [{ role: 'user', content: [{ type: 'text', text: 'PROJECT_INSTRUCTIONS PENDING_ACTION' }] }] }) === false,
)
check(
  '反例：多条消息（主对话特征）',
  isReviewRequest({
    provider: 'p',
    model: 'm',
    system: REVIEW_SYSTEM_FINGERPRINT,
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'a PROJECT_INSTRUCTIONS PENDING_ACTION' }] },
      { role: 'user', content: [{ type: 'text', text: 'b' }] },
    ],
  }) === false,
)
check('反例：null / 非对象不抛错', isReviewRequest(null) === false && isReviewRequest(42) === false)

// ── 1b. v2 协议（≥0.2.3-alpha.2，2026-11-27 重构） ──────────────────────
/**
 * 造一条 **v2** 审查请求样例：第一条 ENVIRONMENT（单换行），最后一条待审查调用。
 *
 * @param {{ cwd?: string, pendingText?: string }} [opts]
 */
function reviewRequestV2({ cwd = 'C:\\ws', pendingText } = {}) {
  return {
    provider: 'p',
    model: 'm',
    system: `${REVIEW_SYSTEM_FINGERPRINT}\n...rest...`,
    purpose: 'auto-review',
    temperature: 0,
    messages: [
      { role: 'user', content: [{ type: 'text', text: `ENVIRONMENT\n${JSON.stringify({ cwd }, null, 2)}` }] },
      { role: 'user', content: [{ type: 'text', text: JSON.stringify({ kind: 'tool-schema', role: 'fact', mode: 'native', name: 'pwsh', description: 'd', parameters: {} }, null, 2) }] },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              pendingText ??
              JSON.stringify({ kind: 'tool-call', role: 'fact', mode: 'native', name: 'pwsh', arguments: '{"command":"git status"}' }, null, 2),
          },
        ],
      },
    ],
  }
}

heading('v2 协议：识别 / cwd / 注入')
{
  const req = reviewRequestV2()
  check('v2 正例被识别为 v2', detectReviewProtocol(req) === 'v2')
  check('v2 也满足 isReviewRequest', isReviewRequest(req) === true)
  check('v1 正例仍识别为 v1', detectReviewProtocol(reviewRequest()) === 'v1')
  check('无 purpose 的多条消息不被误认', detectReviewProtocol({ system: `${REVIEW_SYSTEM_FINGERPRINT}\nx`, messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }] }, { role: 'user', content: [{ type: 'text', text: 'b' }] }] }) === null)
  check('purpose 无 system 指纹时不被误认', detectReviewProtocol({ purpose: 'auto-review', messages: req.messages }) === null)
  check('v2 cwd 提取正确', cwdOfV2Messages(req.messages) === 'C:\\ws')
  check('v2 cwd 缺消息时返回 undefined', cwdOfV2Messages([]) === undefined)

  const injected = injectPromptIntoV2Messages(req.messages, '本项目测试用 pnpm')
  check('v2 注入成功', injected.ok === true, injected.ok ? '' : injected.reason)
  if (injected.ok) {
    check('v2 只追加 1 条消息', injected.messages.length === req.messages.length + 1)
    check('v2 最后一条仍是原待审查调用', JSON.stringify(injected.messages.at(-1)) === JSON.stringify(req.messages.at(-1)))
    const entry = JSON.parse(injected.messages.at(-2).content[0].text)
    check('v2 条目 kind=user-message', entry.kind === 'user-message')
    check('v2 条目 role=constraint（只能收窄）', entry.role === 'constraint')
    check('v2 条目内容正确', entry.content[0].text === '本项目测试用 pnpm')
    check('v2 环境消息没被破坏', injected.messages[0].content[0].text.startsWith('ENVIRONMENT\n'))
  }

  const grant = { scope: 'workspace', text: '允许跑 pnpm', confirmedAt: '2026-11-01T00:00:00Z', sha256: 'abcdef0123456789' }
  const withGrant = injectPromptIntoV2Messages(req.messages, '', [grant])
  check('v2 允许事项注入成功', withGrant.ok === true)
  if (withGrant.ok) {
    const entry = JSON.parse(withGrant.messages.at(-2).content[0].text)
    check('v2 允许事项 role=user-instruction', entry.role === 'user-instruction', entry.role)
    check('v2 允许事项带 standing-grant 出处', entry.source.form === 'standing-grant')
  }

  check('v2 空内容返回 ok:false', injectPromptIntoV2Messages(req.messages, '', []).ok === false)
  check('v2 消息不足返回 ok:false', injectPromptIntoV2Messages([req.messages[0]], 'x').ok === false)

  // 防御：最后一条不是待审查调用时必须拒绝注入（宿主改版时不能静默插错位置）。
  const notPending = reviewRequestV2()
  notPending.messages[notPending.messages.length - 1] = {
    role: 'user',
    content: [{ type: 'text', text: JSON.stringify({ kind: 'tool-schema', role: 'fact', mode: 'native', name: 'pwsh' }) }],
  }
  const rejected = injectPromptIntoV2Messages(notPending.messages, 'x')
  check('v2 末条非 tool-call 时拒绝注入', rejected.ok === false, rejected.ok ? '' : rejected.reason)

  const badTail = reviewRequestV2()
  badTail.messages[badTail.messages.length - 1] = { role: 'user', content: [{ type: 'text', text: 'not json' }] }
  check('v2 末条非 JSON 时拒绝注入', injectPromptIntoV2Messages(badTail.messages, 'x').ok === false)
}

// ── 2. 提示词注入 ────────────────────────────────────────────────────────
heading('PROJECT_INSTRUCTIONS 注入')
{
  const req = reviewRequest()
  const text = req.messages[0].content[0].text
  const result = injectPromptIntoReviewText(text, '本项目测试用 pnpm')
  check('注入成功', result.ok === true, result.ok ? '' : result.reason)
  if (result.ok) {
    const items = JSON.parse(
      result.text.slice(
        result.text.indexOf('PROJECT_INSTRUCTIONS\n\n') + 'PROJECT_INSTRUCTIONS\n\n'.length,
        result.text.indexOf('\n\nFILTERED_HISTORY'),
      ),
    )
    check('注入后仍是合法 JSON 数组', Array.isArray(items))
    check('追加了 1 个条目', items.length === 1)
    check('role 是 constraint（只能收窄，符合 REVIEW_POLICY）', items[0].role === 'constraint')
    check('内容正确', items[0].content[0].text === '本项目测试用 pnpm')
    check('其它段没被破坏', result.text.includes('PENDING_ACTION') && result.text.includes('FILTERED_HISTORY'))
  }

  const missing = injectPromptIntoReviewText('没有锚点的文本', 'x')
  check('缺锚点时返回 ok:false 而不是抛错', missing.ok === false)
}

// ── 3. 提示词合成（全局 + 工作区） ───────────────────────────────────────
heading('提示词合成：全局 + 工作区')
{
  const root = mkdtempSync(join(tmpdir(), 'arc-'))
  mkdirSync(join(root, 'prompts', 'workspace'), { recursive: true })
  writeFileSync(join(root, 'prompts', 'global.md'), '# 注释行\n全局提示词\n')
  const wsDir = join(root, 'prompts', 'workspace', 'ws-hash')
  mkdirSync(wsDir, { recursive: true })
  writeFileSync(join(wsDir, 'note.md'), '工作区提示词\n')

  const globalOnly = composePrompts({ root, cwd: undefined })
  check('只有全局档时合成 1 段', globalOnly.parts.length === 1 && globalOnly.text.includes('全局提示词'))
  check('注释行被剔除', !globalOnly.text.includes('注释行'))

  const withWs = composePrompts({ root, cwd: 'D:\\some\\workspace' })
  check('给了 cwd 仍只产出全局（无匹配工作区文件）', withWs.parts.length === 1, JSON.stringify(withWs.parts))

  const full = composePrompts({ root: join(root, 'nope'), cwd: undefined })
  check('目录不存在时不抛错', full.text === '')

  rmSync(root, { recursive: true, force: true })
}

// ── 4. 静态放行判定（沙箱等价） ──────────────────────────────────────────
heading('静态放行：文件类工具 + 沙箱等价路径判定')
{
  const workspace = mkdtempSync(join(tmpdir(), 'arc-ws-'))
  const inside = join(workspace, 'sub', 'a.txt')
  mkdirSync(dirname(inside), { recursive: true })
  writeFileSync(inside, 'x')

  const outside = mkdtempSync(join(tmpdir(), 'arc-out-'))

  await acheck('工作区内文件 → allow', async () => {
    const v = await decide({ toolName: 'write', args: { file_path: inside }, cwd: workspace })
    return v.action === 'allow'
  })
  await acheck('工作区内不存在的文件 → allow（新建）', async () => {
    const v = await decide({ toolName: 'write', args: { file_path: join(workspace, 'new.txt') }, cwd: workspace })
    return v.action === 'allow'
  })
  // ── 注意：测试工作区建在 tmpdir() 下，而 tmpdir() 本身就是沙箱可写根 ──
  // 因此"工作区外"的用例不能靠另建一个 tmp 子目录，必须用**明确不在任何
  // 可写根内**的路径。Windows 下用系统目录，其它平台用 /etc 之类。
  const definitelyOutside = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'Temp', 'arc-outside-x.txt')
    : '/etc/arc-outside-x.txt'

  await acheck('工作区外（不在任何可写根）→ review', async () => {
    const v = await decide({ toolName: 'write', args: { file_path: definitelyOutside }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('父目录穿越（tmp/../..）→ review', async () => {
    // tmpdir 的上一级不是可写根，因此穿越两级即可跳出
    const escaped = join(workspace, '..', '..', '..', 'escape.txt')
    const v = await decide({ toolName: 'write', args: { file_path: escaped }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('绝对路径在区外 → review', async () => {
    const v = await decide({ toolName: 'read', args: { file_path: definitelyOutside }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('read 在工作区内 → allow', async () => {
    const v = await decide({ toolName: 'read', args: { file_path: inside }, cwd: workspace })
    return v.action === 'allow'
  })
  await acheck('edit 在工作区内 → allow', async () => {
    const v = await decide({ toolName: 'edit', args: { file_path: inside }, cwd: workspace })
    return v.action === 'allow'
  })
  await acheck('命令类工具一律 review（无静态放行）', async () => {
    const v = await decide({ toolName: 'pwsh', args: { command: 'git status' }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('危险命令也交回 AI（不做静态底线）', async () => {
    const v = await decide({ toolName: 'pwsh', args: { command: 'Remove-Item -Recurse -Force C:\\Windows' }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('临时目录算可写根（与沙箱一致）', async () => {
    const v = await decide({ toolName: 'write', args: { file_path: join(tmpdir(), 'arc-tmp-x.txt') }, cwd: workspace })
    return v.action === 'allow'
  })
  await acheck('未知工具（无 file_path）→ review', async () => {
    const v = await decide({ toolName: 'web_fetch', args: { url: 'http://x' }, cwd: workspace })
    return v.action === 'review'
  })
  await acheck('无 cwd 时用进程 cwd，仍能判定', async () => {
    const v = await decide({ toolName: 'write', args: { file_path: 'C:\\definitely\\outside\\x.txt' }, cwd: undefined })
    return v.action === 'review'
  })

  // 路径包含性底层（纯词法用例，不依赖文件是否存在）
  // 注意：isPathUnder 是 async，必须 await 之后再比较，否则 Promise === true 恒为 false。
  await acheck('isPathUnder：自身', async () => (await isPathUnder(workspace, workspace)) === true)
  await acheck('isPathUnder：子路径', async () => (await isPathUnder(inside, workspace)) === true)
  await acheck('isPathUnder：亲戚路径不匹配', async () => (await isPathUnder(workspace + '-evil', workspace)) === false)
  await acheck('isPathUnder：父目录不匹配', async () => (await isPathUnder(join(workspace, '..'), workspace)) === false)

  if (process.platform === 'win32') {
    await acheck('isPathUnder：Windows 大小写不敏感', async () => (await isPathUnder(inside.toUpperCase(), workspace)) === true)
  }

  const roots = writableRootsFor(workspace)
  check('可写根包含工作区', roots.some((r) => resolve(r) === resolve(workspace)))
  check('可写根包含 tmpdir', roots.some((r) => resolve(r) === resolve(tmpdir())))

  rmSync(workspace, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
}

// ── 5. 配置解析 ──────────────────────────────────────────────────────────
heading('配置解析')
{
  check('缺省配置全关', parseConfig('{}').defaultPreset === 'off')
  check('defaultPreset=auto 被接受', parseConfig('{"defaultPreset":"auto"}').defaultPreset === 'auto')
  check('非法 defaultPreset 回落 off', parseConfig('{"defaultPreset":"nonsense"}').defaultPreset === 'off')
  check('prompts=false 生效', parseConfig('{"prompts":false}').prompts === false)
  check('非法 JSON 抛错（由上层保留上一版）', (() => { try { parseConfig('{bad'); return false } catch { return true } })())
}

// ── 6. 功能①新会话切 auto（0.3.10 修） ──────────────────────────────────
// 背景（2026-11-27 实测）：0.2.3 的 `dsh-session` 给 `session/created` 加了
// **只读窗口**——`announce()` 同步派发期间 append 会抛
// `cannot append before session/created completes`。切预设必须 append 事件，
// 所以挂在 session/created 上**必然抛错**，而旧代码把它吞成 warn()（会被
// 日志级别过滤）→ 功能①静默失效。修法：改挂 agent/created（在 session
// announce 完成之后触发，会话已可写），并把判定抽成可测的纯模块。
heading('功能①新会话切 auto（行为级）')
{
  /** 造一组假宿主对象。 */
  const fakeHost = ({ names = ['read-only', 'workspace-write', 'auto'], defaultPreset = 'workspace-write', header = {}, current = 'workspace-write', setError = null } = {}) => {
    const calls = []
    return {
      calls,
      presets: {
        names,
        defaultPreset,
        current: () => current,
        set: (session, name) => {
          calls.push(name)
          if (setError !== null) throw setError
        },
      },
    }
  }
  const session = { id: 's1', header: { origin: 'user', isSeeded: false } }
  const run = (host, config = { defaultPreset: 'auto' }, s = session) =>
    applyDefaultPreset({ config, session: s, presets: host.presets })

  const okHost = fakeHost()
  check('开关为 auto 时切到 auto', run(okHost).outcome === 'switched' && okHost.calls[0] === 'auto')
  check('开关关闭时不动', run(fakeHost(), { defaultPreset: 'off' }).outcome === 'disabled')
  check('无会话时跳过', run(fakeHost(), { defaultPreset: 'auto' }, null).outcome === 'no-session')
  check('子会话不改写', run(fakeHost(), { defaultPreset: 'auto' }, { id: 'c1', header: { origin: 'subagent' } }).outcome === 'subagent')
  check('auto 不可用时不切', run(fakeHost({ names: ['workspace-write'] })).outcome === 'no-auto')
  check('恢复会话按 header.isSeeded 跳过', run(fakeHost({ header: { isSeeded: true } }), { defaultPreset: 'auto' }, { id: 'r1', header: { origin: 'user', isSeeded: true } }).outcome === 'restored')
  check('恢复会话不调 set', fakeHost({ header: { isSeeded: true } }).calls.length === 0)
  check('manual 会话不改写', run(fakeHost({ current: 'danger-full-access' })).outcome === 'manual')
  check('已在 auto 时标记为 already-auto 而不是 manual', run(fakeHost({ current: 'auto' })).outcome === 'already-auto')
  check('已手动选过的不调 set', fakeHost({ current: 'danger-full-access' }).calls.length === 0)

  // 关键回归：全新会话（isSeeded=false）**必须**被切，不能因为投影里的
  // seeded=true（0.2.3 对空 seed 也写 end-seed）而被跳过。
  const fresh = fakeHost()
  check('全新会话会被切（不再看投影 seeded）', run(fresh).outcome === 'switched')

  const failHost = fakeHost({ setError: new Error('cannot append before session/created completes') })
  const failed = run(failHost)
  check('set 抛错时返回 failed 而不是抛出', failed.outcome === 'failed')
  check('失败原因带回调用方', String(failed.message).includes('cannot append'))

  // 探针文案：每种结果都必须能落进 probe.log（这是"不再静默"的核心）
  check('switched 探针带方向', describeDefaultPreset({ outcome: 'switched', current: 'workspace-write' }, 's1').includes('workspace-write->auto'))
  check('failed 探针含 FAILED', describeDefaultPreset({ outcome: 'failed', message: 'boom' }, 's1').includes('default-preset: FAILED'))
  check('subagent 探针可辨识', describeDefaultPreset({ outcome: 'subagent' }).includes('skip subagent'))
  check('restored 探针可辨识', describeDefaultPreset({ outcome: 'restored' }, 's1').includes('skip restored'))
  check('already-auto 探针可辨识', describeDefaultPreset({ outcome: 'already-auto' }, 's1').includes('already auto'))
  check('manual 探针带当前值', describeDefaultPreset({ outcome: 'manual', current: 'read-only' }, 's1').includes('current=read-only'))

  // 结构性兜底
  const src = readFileSync(join(__dirname, '..', 'lib', 'index.js'), 'utf8')
  const mount = /function mountDefaultPreset[\s\S]*?\n  \}\n\}/.exec(src)?.[0] ?? ''
  check('能抓到 mountDefaultPreset 源码', mount.length > 0)
  check('监听 agent/created', mount.includes("child.on('agent/created'"))
  check('同时监听 session/created（覆盖只建会话的路径）', mount.includes("child.on('session/created'"))
  check('能从容纳多种 payload 取 session', mount.includes('payload?.agent?.session'))
  check('只读窗口会重试', mount.includes('retry-after-readonly'))
  check('取不到 session 时也写探针（不再静默）', mount.includes('no-session via='))
  check('挂载成功写探针', mount.includes('default-preset: listener mounted'))
}

// ── 汇总 ─────────────────────────────────────────────────────────────────
console.log(`\n${'='.repeat(48)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(48))
process.exit(fail === 0 ? 0 : 1)
