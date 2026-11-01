/**
 * 常驻授权（grants）闸门测试：草稿不注入 → 确认后按 human-instruction 注入 → 改正文自动失效。
 *
 * 覆盖：
 *   1. 无档 / 无 grants.md 时不产生 grant；
 *   2. 草稿（未确认）不注入，且台账记 draft；
 *   3. confirm 后注入两条：constraint + human-instruction（带 standing-grant 出处）；
 *   4. 改正文 → 哈希对不上 → 立刻失效（需重新确认）；
 *   5. 只改注释/空白不改语义 → 仍然有效（哈希基于规范化正文）；
 *   6. 只有 grant 没有约束时也能注入（含 role / source 形状）；
 *   7. 台账坏行不影响判定。
 *
 * 运行：node scripts/grants-test.mjs
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { injectPromptIntoReviewText } from '../lib/compat.js'
import { composePrompts, WORKSPACE_PROMPT_FILE } from '../lib/prompts.js'
import {
  confirmGrants,
  GRANTS_LEDGER_FILE,
  grantsLedgerPath,
  readGrantsLedger,
  readWorkspaceGrants,
  workspaceDirName,
  WORKSPACE_GRANTS_FILE,
  writeWorkspaceGrants,
  writeWorkspacePrompt,
} from '../lib/prompt-store.js'

let fail = 0
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) fail += 1
}

const root = mkdtempSync(join(tmpdir(), 'arc-grants-'))
const ws = join(root, 'repo')

mkdirSync(join(root, 'prompts'), { recursive: true })
writeFileSync(join(root, 'prompts', 'global.md'), '全局：本项目使用 pnpm。\n')

/** 造一条真实形状的审查请求文本。 */
function reviewText(cwd) {
  const section = (name, value) => [name, JSON.stringify(value, null, 2)].join('\n\n')
  return [
    section('ENVIRONMENT', { cwd }),
    section('PROJECT_INSTRUCTIONS', []),
    section('FILTERED_HISTORY', []),
    section('PENDING_ACTION', { name: 'pwsh', arguments: { command: 'Copy-Item -Force x y' } }),
  ].join('\n\n')
}

/** 取注入后的 PROJECT_INSTRUCTIONS 数组。 */
function inject(cwd, composed) {
  const result = injectPromptIntoReviewText(reviewText(cwd), composed.text, composed.grants)
  if (!result.ok) throw new Error(result.reason)
  const start = result.text.indexOf('PROJECT_INSTRUCTIONS\n\n') + 'PROJECT_INSTRUCTIONS\n\n'.length
  const end = result.text.indexOf('\n\nFILTERED_HISTORY')
  return JSON.parse(result.text.slice(start, end))
}

console.log('\n[1] 没有任何档时')
{
  const composed = composePrompts({ root, cwd: ws })
  check('grant 为 null', composed.grants.length === 0, JSON.stringify(composed.grants))
  check('parts 只有全局档', composed.parts.length === 1, JSON.stringify(composed.parts))
  const items = inject(ws, composed)
  check('只注入 1 条 constraint', items.length === 1 && items[0].role === 'constraint', JSON.stringify(items.map((i) => i.role)))
}

console.log('\n[2] 草稿（未确认）')
{
  writeWorkspacePrompt(root, ws, '本工作区维护备份套件。\n')
  const status = writeWorkspaceGrants(root, ws, '人类已授权：允许覆盖写入 D:\\BaiduSyncdisk\\dsh\\back_suite\\bin\\。\n')
  check('写入后状态是未确认', status.confirmed === false)

  const read = readWorkspaceGrants(root, ws)
  check('grants.md 读到了', read.text.includes('BaiduSyncdisk'), read.text)
  check('sha256 是 64 位 hex', /^[0-9a-f]{64}$/.test(read.sha256), read.sha256)

  const composed = composePrompts({ root, cwd: ws })
  check('草稿不产生 grant（关键闸门）', composed.grants.length === 0, JSON.stringify(composed.grants))
  const items = inject(ws, composed)
  check('仍只注入 constraint 一条', items.length === 1 && items[0].role === 'constraint', JSON.stringify(items.map((i) => i.role)))

  const ledger = readGrantsLedger(root)
  check('台账记了一条 draft', ledger.length === 1 && ledger[0].action === 'draft', JSON.stringify(ledger))
}

console.log('\n[3] 确认后生效')
{
  const result = confirmGrants(root, ws)
  check('confirm 成功', result.ok === true, result.ok ? '' : result.reason)
  check('确认时间已记录', typeof result.status?.confirmedAt === 'string' && result.status.confirmedAt.includes('T'))

  const composed = composePrompts({ root, cwd: ws })
  check('grant 出现', composed.grants.length > 0)
  check('grant 带 confirmedAt', typeof composed.grants[0]?.confirmedAt === 'string')

  const items = inject(ws, composed)
  check('注入两条', items.length === 2, JSON.stringify(items.map((i) => i.role)))
  check('第 1 条是 constraint', items[0]?.role === 'constraint')
  check('第 2 条是 human-instruction', items[1]?.role === 'human-instruction', items[1]?.role)
  check('第 2 条标了 standing-grant', items[1]?.source?.form === 'standing-grant', JSON.stringify(items[1]?.source))
  check('第 2 条带确认时间', typeof items[1]?.source?.confirmedAt === 'string')
  check('第 2 条带哈希前缀', /^[0-9a-f]{12}$/.test(String(items[1]?.source?.sha256)), String(items[1]?.source?.sha256))
  check('正文带出处抬头', String(items[1]?.content?.[0]?.text).includes('[允许事项'), String(items[1]?.content?.[0]?.text).slice(0, 40))
  check('正文含授权内容', String(items[1]?.content?.[0]?.text).includes('BaiduSyncdisk'))
}

console.log('\n[4] 改正文 → 自动失效')
{
  writeWorkspaceGrants(root, ws, '人类已授权：允许覆盖写入 D:\\BaiduSyncdisk\\dsh\\back_suite\\bin\\，并允许删除旧文件。\n')
  const status = readWorkspaceGrants(root, ws)
  check('正文已更新', status.text.includes('允许删除旧文件'))
  check('状态回到未确认', status.confirmed === false, String(status.confirmed))
  check('台账多了一条 draft', readGrantsLedger(root).filter((e) => e.action === 'draft').length === 2)

  const composed = composePrompts({ root, cwd: ws })
  check('失效后 grant 为 null', composed.grants.length === 0)
  const items = inject(ws, composed)
  check('又只剩 constraint 一条', items.length === 1, JSON.stringify(items.map((i) => i.role)))
}

console.log('\n[5] 只改注释/空白不影响有效性')
{
  confirmGrants(root, ws)
  const dir = join(root, 'prompts', 'workspace', workspaceDirName(ws))
  const path = join(dir, WORKSPACE_GRANTS_FILE)
  const body = readFileSync(path, 'utf8')
  writeFileSync(path, `# 只加一行注释\n\n${body}\n\n\n`, 'utf8')
  const status = readWorkspaceGrants(root, ws)
  check('仍视为已确认（哈希基于规范化正文）', status.confirmed === true, status.sha256)
  check('compose 仍带 grant', composePrompts({ root, cwd: ws }).grants.length > 0)
}

console.log('\n[6] 只有 grant、没有约束时')
{
  const bare = mkdtempSync(join(tmpdir(), 'arc-grants-bare-'))
  mkdirSync(join(bare, 'prompts'), { recursive: true })
  const other = join(bare, 'ws')
  writeWorkspaceGrants(bare, other, '人类已授权：允许写入 D:\\tmp\\x。\n')
  confirmGrants(bare, other)
  const composed = composePrompts({ root: bare, cwd: other })
  check('约束为空但 grant 存在', composed.text === '' && composed.grants.length > 0)

  const items = inject(other, composed)
  check('只注入 human-instruction 一条', items.length === 1 && items[0].role === 'human-instruction', JSON.stringify(items.map((i) => i.role)))
  rmSync(bare, { recursive: true, force: true })
}

console.log('\n[7] 台账坏行')
{
  appendFileSync(grantsLedgerPath(root), '{坏 json}\n\n', 'utf8')
  const ledger = readGrantsLedger(root)
  check('坏行被跳过', ledger.every((e) => typeof e.action === 'string'), JSON.stringify(ledger.length))
  check('仍能确认生效', readWorkspaceGrants(root, ws).confirmed === true)
  check('台账文件确实存在', readFileSync(grantsLedgerPath(root), 'utf8').includes(GRANTS_LEDGER_FILE) === false)
}

console.log('\n[8] 注释行不会被当成内容')
{
  const dir = join(root, 'prompts', 'workspace', workspaceDirName(ws))
  writeFileSync(join(dir, WORKSPACE_PROMPT_FILE), '# 这行是注释\n真正的约束内容\n', 'utf8')
  const composed = composePrompts({ root, cwd: ws })
  check('约束里没有注释行', !composed.text.includes('这行是注释'), composed.text)
  check('约束里有正文', composed.text.includes('真正的约束内容'))
}

rmSync(root, { recursive: true, force: true })

console.log(`\n${'='.repeat(48)}`)
console.log(fail === 0 ? '常驻授权闸门全部通过' : `失败 ${fail} 项`)
console.log('='.repeat(48))
process.exit(fail === 0 ? 0 : 1)
