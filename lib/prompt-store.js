/**
 * 审查提示词的**文件存储**（Host 半区）。
 *
 * ## 为什么放回文件
 *
 * 提示词是**内容**，不是开关：一段几百字的中文塞进 `cordis.patch.yml` 会让那个
 * 文件既难手改、也没法进 git diff。所以：
 *
 * | 数据 | 存哪 | 为什么 |
 * |---|---|---|
 * | 三个开关 | Config（profile patch） | 短、结构化、设置页的标准去处 |
 * | 提示词 | `$DSH_HOME/auto-review/prompts/**` | 长文本，需要可直接编辑 |
 *
 * 浏览器不能写文件，所以这层由 Host 的 Remote 方法暴露（见 `typert.js`）。
 *
 * ## 目录布局
 *
 * ```
 * prompts/
 * ├── global.md                          ← 全局提示词
 * └── workspace/<名字>-<哈希>/
 *     ├── note.md                        ← 该工作区的提示词
 *     └── meta.json                       ← {"path": "<工作区绝对路径>"}
 * ```
 *
 * ## 0.3.0：两通道（约束 / 允许事项）
 *
 * 同一个工作区目录下还有第三类内容：
 *
 * ```
 * workspace/<名字>-<哈希>/
 * ├── note.md      ← 「不允许 / 约束」：role=constraint，永远注入
 * └── grants.md    ← 「人类点名允许」：只有被人类确认过的那一版才按
 *                     role=human-instruction 注入（见 confirmGrants）
 * ```
 *
 * 确认状态**不用单独的 json**，而是记在只追加台账
 * `$DSH_HOME/auto-review/grants.jsonl` 里：
 *
 * ```jsonl
 * {"t":"…","action":"confirm","workspace":"…","sha256":"…","chars":123}
 * ```
 *
 * 生效判据 = `grants.md` 当前正文的 sha256 **等于**该工作区最后一条
 * `confirm` 记录的 sha256。对不上就整段不注入 —— 不是降级成 constraint，
 * 因为一份"人类已允许…"的草稿变成 constraint 只会被审查器当作伪装授权，
 * 既不放行又污染判词。
 *
 * > ⚠️ **这不是密码学防线**：台账和正文都是本地文件，danger-full-access 下的
 * > agent 能同时改写两者。它的价值是「agent 起草的授权默认不生效」+
 * > 「每次确认/失效都留痕」。真正 agent 拿不到的是**确认动作本身**：
 * > 它只能由 Web UI 的 RPC 触发（见 `lib/typert.js` 的 `confirmWorkspaceGrants`）。
 *
 * 目录名带 8 位哈希是为了避免两个工作区同名（`D:\a\proj` 与 `D:\b\proj`）。
 *
 * @module dsh-auto-review-custom/prompt-store
 */

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { safeSessionId, SESSION_DIR } from './session-prompts.js'

/** 全局档文件名。 */
export const GLOBAL_PROMPT_FILE = 'global.md'
/** 全局「允许事项」文件名（0.3.0 起三档都有允许事项）。 */
export const GLOBAL_GRANTS_FILE = 'global-grants.md'
/** 工作区档文件名（「不允许 / 约束」通道）。 */
export const WORKSPACE_PROMPT_FILE = 'note.md'
/** 工作区「人类点名允许」通道文件名。 */
export const WORKSPACE_GRANTS_FILE = 'grants.md'
/** 允许事项的确认台账（只追加）。 */
export const GRANTS_LEDGER_FILE = 'grants.jsonl'
/** 工作区档元信息文件名。 */
export const WORKSPACE_META_FILE = 'meta.json'

/** 台账路径。 */
export function grantsLedgerPath(root) {
  return join(root, GRANTS_LEDGER_FILE)
}

/** 正文的稳定哈希：注入内容与确认哈希必须用同一份规范化结果。 */
export function grantHash(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

/**
 * 把绝对路径变成一个稳定、可读、无冲突的目录名。
 *
 * @param {string} workspacePath
 * @returns {string}
 */
export function workspaceDirName(workspacePath) {
  const normalized = resolve(workspacePath)
  const hash = createHash('sha1').update(normalized.toLowerCase()).digest('hex').slice(0, 8)
  const leaf = basename(normalized).replace(/[^\w.-]+/g, '_').slice(0, 40) || 'workspace'
  return `${leaf}-${hash}`
}

/** 正文规范化：去掉整行注释与首尾空白（读、写、哈希三处必须一致）。 */
function normalizeBody(raw) {
  return String(raw ?? '')
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
    .trim()
}

/** 读一个 .md；不存在或只有注释/空白时返回空串。 */
function readPromptFile(path) {
  if (!existsSync(path)) return ''
  try {
    return normalizeBody(readFileSync(path, 'utf8'))
  } catch {
    return ''
  }
}

/**
 * 读全局提示词。
 *
 * @param {string} root - 数据根目录（`$DSH_HOME/auto-review`）。
 * @returns {string}
 */
export function readGlobalPrompt(root) {
  return readPromptFile(join(root, 'prompts', GLOBAL_PROMPT_FILE))
}

/**
 * 写全局提示词；传空串等于删除。
 *
 * @param {string} root
 * @param {string} text
 */
export function writeGlobalPrompt(root, text) {
  const path = join(root, 'prompts', GLOBAL_PROMPT_FILE)
  const body = String(text ?? '').trim()
  mkdirSync(join(root, 'prompts'), { recursive: true })
  if (body === '') {
    rmSync(path, { force: true })
    return
  }
  writeFileSync(path, `${body}\n`, 'utf8')
}

/**
 * 列出所有工作区提示词档。
 *
 * @param {string} root
 * @returns {Array<{ name: string, path: string, prompt: string }>}
 */
export function listWorkspacePrompts(root) {
  const dir = join(root, 'prompts', 'workspace')
  if (!existsSync(dir)) return []

  /** @type {Array<{ name: string, path: string, prompt: string }>} */
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    try {
      if (!statSync(full).isDirectory()) continue
    } catch {
      continue
    }
    const metaPath = join(full, WORKSPACE_META_FILE)
    if (!existsSync(metaPath)) continue
    let meta
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    } catch {
      continue
    }
    if (meta === null || typeof meta !== 'object' || typeof meta.path !== 'string') continue
    out.push({
      name: entry,
      path: meta.path,
      prompt: readPromptFile(join(full, WORKSPACE_PROMPT_FILE)),
    })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 按工作区路径找出**已存在的**目录名。
 *
 * 目录名的来源有两代：早期 CLI 用 `--name`（如 `autoreview-project`），
 * 现在按 `<basename>-<hash>` 生成。不先查重的话，同一条路径会被写成两个档。
 *
 * @param {string} root
 * @param {string} normalizedPath - 已 `resolve` 的绝对路径。
 * @returns {string | null}
 */
export function findWorkspaceDirName(root, normalizedPath) {
  const dir = join(root, 'prompts', 'workspace')
  if (!existsSync(dir)) return null
  const target = normalizedPath.toLowerCase()
  for (const entry of readdirSync(dir)) {
    const metaPath = join(dir, entry, WORKSPACE_META_FILE)
    if (!existsSync(metaPath)) continue
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      if (typeof meta?.path === 'string' && resolve(meta.path).toLowerCase() === target) return entry
    } catch {
      /* 坏档跳过 */
    }
  }
  return null
}

/**
 * 写（或新建）一个工作区提示词档。
 *
 * 已有同路径的档会就地更新，不会新建重复目录。
 *
 * @param {string} root
 * @param {string} workspacePath - 工作区绝对路径。
 * @param {string} text - 提示词；空串等于删除该档。
 * @returns {string} 目录名。
 */
export function writeWorkspacePrompt(root, workspacePath, text) {
  const normalized = resolve(String(workspacePath ?? '').trim())
  if (normalized.length === 0) throw new Error('工作区路径不能为空')
  const existing = findWorkspaceDirName(root, normalized)
  const name = existing ?? workspaceDirName(normalized)
  const dir = join(root, 'prompts', 'workspace', name)
  const body = String(text ?? '').trim()

  if (body === '') {
    // ⚠️ 空串 = **只清空「限制事项」**，不删档（0.3.6 修）：
    // 目录、meta.json、允许事项（grants.md）全部保留，否则"清空限制事项"
    // 会把允许事项一起带走，该工作区随即从列表里消失、无法再编辑。
    // 删整档请用 removeWorkspacePrompt（CLI `rm-workspace` / UI 删除按钮）。
    mkdirSync(dir, { recursive: true })
    const blankMeta = join(dir, WORKSPACE_META_FILE)
    if (!existsSync(blankMeta)) {
      writeFileSync(blankMeta, `${JSON.stringify({ path: normalized }, null, 2)}\n`, 'utf8')
    }
    rmSync(join(dir, WORKSPACE_PROMPT_FILE), { force: true })
    return name
  }

  mkdirSync(dir, { recursive: true })
  // 已有档的 meta 里存的是首次写入时的路径拼写，保留它——避免调用方传了
  // 不同大小写/斜杠就把用户原本的记录冲掉。
  const metaPath = join(dir, WORKSPACE_META_FILE)
  let recordedPath = normalized
  if (existsSync(metaPath)) {
    try {
      const previous = JSON.parse(readFileSync(metaPath, 'utf8'))
      if (typeof previous?.path === 'string' && previous.path.length > 0) recordedPath = previous.path
    } catch {
      /* 坏档就用新路径 */
    }
  }
  writeFileSync(metaPath, `${JSON.stringify({ path: recordedPath }, null, 2)}\n`, 'utf8')
  writeFileSync(join(dir, WORKSPACE_PROMPT_FILE), `${body}\n`, 'utf8')
  return name
}

/**
 * 按目录名删除一个工作区提示词档。
 *
 * @param {string} root
 * @param {string} name - 目录名（不是路径）。
 * @returns {boolean} 是否真的删掉了。
 */
export function removeWorkspacePrompt(root, name) {
  const safe = String(name ?? '').trim()
  // 只接受单段目录名，挡住目录穿越。
  if (safe === '' || safe === '.' || safe === '..' || /[\\/]/.test(safe)) return false
  const dir = join(root, 'prompts', 'workspace', safe)
  if (!existsSync(dir)) return false
  rmSync(dir, { recursive: true, force: true })
  return true
}

/**
 * 读确认台账（坏行跳过）。
 *
 * @param {string} root
 * @returns {Array<{ t?: string, action?: string, workspace?: string, sha256?: string, chars?: number }>}
 */
export function readGrantsLedger(root) {
  const path = grantsLedgerPath(root)
  if (!existsSync(path)) return []
  /** @type {any[]} */
  const out = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const record = JSON.parse(trimmed)
      if (record !== null && typeof record === 'object') out.push(record)
    } catch {
      /* 坏行跳过：台账只用于判定与审计，不该让一行损坏拖垮注入 */
    }
  }
  return out
}

/** 追加一行台账。 */
function appendGrantsLedger(root, record) {
  mkdirSync(root, { recursive: true })
  appendFileSync(grantsLedgerPath(root), `${JSON.stringify(record)}\n`, 'utf8')
}

/** 台账里代表「全局档」的键（工作区目录名是 `<叶名>-<哈希>`，不会撞上）。 */
export const GLOBAL_GRANTS_KEY = 'global'

/** 台账里代表「会话档」的键前缀。 */
export const SESSION_GRANTS_PREFIX = 'session:'

/** 某个作用域（`global` / 工作区目录名 / `session:<id>`）的「允许事项」文件路径。 */
function grantsPathOf(root, key) {
  if (key === GLOBAL_GRANTS_KEY) return join(root, 'prompts', GLOBAL_GRANTS_FILE)
  if (key.startsWith(SESSION_GRANTS_PREFIX)) {
    return join(root, 'prompts', SESSION_DIR, `${safeSessionId(key.slice(SESSION_GRANTS_PREFIX.length))}.grants.md`)
  }
  return join(root, 'prompts', 'workspace', key, WORKSPACE_GRANTS_FILE)
}

/** 该作用域的目录（写草稿时 ensure 用）。 */
function grantsDirOf(root, key) {
  if (key === GLOBAL_GRANTS_KEY) return join(root, 'prompts')
  if (key.startsWith(SESSION_GRANTS_PREFIX)) return join(root, 'prompts', SESSION_DIR)
  return join(root, 'prompts', 'workspace', key)
}

/** 该作用域是否存在（全局/会话档不要求工作区目录已存在）。 */
function grantsScopeExists(root, key) {
  if (key === GLOBAL_GRANTS_KEY) return true
  if (key.startsWith(SESSION_GRANTS_PREFIX)) return true
  return existsSync(join(root, 'prompts', 'workspace', key))
}

/** 该作用域最后一条 confirm 记录。 */
function lastConfirmFor(entries, key) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry?.action === 'confirm' && entry?.workspace === key) return entry
  }
  return null
}

/**
 * 读某个作用域的「允许事项」，并判定它当前是否**已确认生效**。
 *
 * 生效 = 正文非空 且 该作用域最后一条 `confirm` 记录的 sha256 等于当前正文的 sha256。
 *
 * @param {string} root
 * @param {string} key - `'global'` 或工作区目录名。
 * @returns {{ name: string | null, text: string, sha256: string, confirmed: boolean, confirmedAt: string | null }}
 */
export function readGrants(root, key) {
  const trimmed = String(key ?? '').trim()
  if (trimmed === '') return { name: null, text: '', sha256: grantHash(''), confirmed: false, confirmedAt: null }
  if (!grantsScopeExists(root, trimmed)) {
    return { name: null, text: '', sha256: grantHash(''), confirmed: false, confirmedAt: null }
  }

  const text = readPromptFile(grantsPathOf(root, trimmed))
  const sha256 = grantHash(text)
  const last = lastConfirmFor(readGrantsLedger(root), trimmed)
  const confirmed = text !== '' && last !== null && last.sha256 === sha256
  return {
    name: trimmed,
    text,
    sha256,
    confirmed,
    confirmedAt: confirmed && typeof last?.t === 'string' ? last.t : null,
  }
}

/**
 * 写「允许事项」**草稿**（写入即失效，必须再确认才生效）。
 *
 * @param {string} root
 * @param {string} key - `'global'` 或工作区目录名。
 * @param {string} text - 传空串等于删除该作用域的允许事项。
 */
export function writeGrants(root, key, text) {
  const trimmed = String(key ?? '').trim()
  if (trimmed === '') throw new Error('作用域不能为空')
  if (trimmed !== GLOBAL_GRANTS_KEY && /[\\/]/.test(trimmed)) throw new Error('非法的允许事项作用域')

  const body = normalizeBody(text)
  const path = grantsPathOf(root, trimmed)
  mkdirSync(grantsDirOf(root, trimmed), { recursive: true })
  if (body === '') rmSync(path, { force: true })
  else writeFileSync(path, `${body}\n`, 'utf8')

  const status = readGrants(root, trimmed)
  if (body !== '') {
    // 正文一改，旧确认自动失效；把"草稿态"写进台账，方便复盘谁在什么时候改过。
    appendGrantsLedger(root, {
      t: new Date().toISOString(),
      action: status.confirmed ? 'rewrite-same' : 'draft',
      workspace: trimmed,
      sha256: status.sha256,
      chars: body.length,
    })
  }
  return status
}

/**
 * 确认当前正文生效：追加一行 `confirm` 台账。
 *
 * ⚠️ 这是**人类动作**的落点：由 Web UI 的 `confirmWorkspaceGrants` /
 * `confirmGlobalGrants` 触发。CLI 也能调，但 CLI 谁都能跑，别当安全边界。
 *
 * @param {string} root
 * @param {string} key - `'global'` 或工作区目录名。
 * @returns {{ ok: true, status: ReturnType<typeof readGrants> } | { ok: false, reason: string }}
 */
export function confirmGrantsFor(root, key) {
  const status = readGrants(root, key)
  if (status.name === null) return { ok: false, reason: '该作用域还没有提示词档，先保存一次草稿' }
  if (status.text === '') return { ok: false, reason: '允许事项为空，没有可确认的内容' }

  appendGrantsLedger(root, {
    t: new Date().toISOString(),
    action: 'confirm',
    workspace: status.name,
    sha256: status.sha256,
    chars: status.text.length,
  })
  return { ok: true, status: readGrants(root, key) }
}

/**
 * 按**工作区路径**读允许事项（保留给按路径调用的地方）。
 *
 * @param {string} root
 * @param {string} workspacePath
 */
export function readWorkspaceGrants(root, workspacePath) {
  const raw = String(workspacePath ?? '').trim()
  if (raw === '') return readGrants(root, '')
  return readGrants(root, findWorkspaceDirName(root, resolve(raw)) ?? '')
}

/** 按**工作区路径**写允许事项草稿（必要时建 meta.json）。 */
export function writeWorkspaceGrants(root, workspacePath, text) {
  const raw = String(workspacePath ?? '').trim()
  if (raw === '') throw new Error('工作区路径不能为空')
  const normalized = resolve(raw)
  const name = findWorkspaceDirName(root, normalized) ?? workspaceDirName(normalized)
  const metaPath = join(root, 'prompts', 'workspace', name, WORKSPACE_META_FILE)
  if (!existsSync(metaPath)) {
    mkdirSync(join(root, 'prompts', 'workspace', name), { recursive: true })
    writeFileSync(metaPath, `${JSON.stringify({ path: normalized }, null, 2)}\n`, 'utf8')
  }
  return writeGrants(root, name, text)
}

/** 按**工作区路径**确认允许事项生效。 */
export function confirmGrants(root, workspacePath) {
  const raw = String(workspacePath ?? '').trim()
  if (raw === '') return { ok: false, reason: '工作区路径不能为空' }
  const name = findWorkspaceDirName(root, resolve(raw))
  if (name === null) return { ok: false, reason: '该工作区还没有提示词档，先保存一次草稿' }
  return confirmGrantsFor(root, name)
}

/** 全局「允许事项」。 */
export function readGlobalGrants(root) {
  return readGrants(root, GLOBAL_GRANTS_KEY)
}
export function writeGlobalGrants(root, text) {
  return writeGrants(root, GLOBAL_GRANTS_KEY, text)
}
export function confirmGlobalGrants(root) {
  return confirmGrantsFor(root, GLOBAL_GRANTS_KEY)
}

/** 会话「允许事项」。 */
export function readSessionGrants(root, sessionId) {
  const safe = safeSessionId(sessionId)
  if (safe === '') return readGrants(root, '')
  return readGrants(root, `${SESSION_GRANTS_PREFIX}${safe}`)
}
export function writeSessionGrants(root, sessionId, text) {
  const safe = safeSessionId(sessionId)
  if (safe === '') throw new Error('会话 id 不能为空')
  return writeGrants(root, `${SESSION_GRANTS_PREFIX}${safe}`, text)
}
export function confirmSessionGrants(root, sessionId) {
  const safe = safeSessionId(sessionId)
  if (safe === '') return { ok: false, reason: '会话 id 不能为空' }
  return confirmGrantsFor(root, `${SESSION_GRANTS_PREFIX}${safe}`)
}

/**
 * 读全部提示词状态（供 Remote 方法一次返回）。
 *
 * @param {string} root
 * @returns {{
 *   global: string,
 *   globalGrants: string,
 *   globalGrantsConfirmed: boolean,
 *   globalGrantsConfirmedAt: string | null,
 *   workspaces: Array<{ name: string, path: string, prompt: string, grants: string, grantsConfirmed: boolean, grantsConfirmedAt: string | null }>,
 * }}
 */
export function readAllPrompts(root) {
  const globalGrants = readGlobalGrants(root)
  return {
    global: readGlobalPrompt(root),
    globalGrants: globalGrants.text,
    globalGrantsConfirmed: globalGrants.confirmed,
    globalGrantsConfirmedAt: globalGrants.confirmedAt,
    workspaces: listWorkspacePrompts(root).map((workspace) => {
      const grants = readWorkspaceGrants(root, workspace.path)
      return {
        ...workspace,
        grants: grants.text,
        grantsConfirmed: grants.confirmed,
        grantsConfirmedAt: grants.confirmedAt,
      }
    }),
  }
}
