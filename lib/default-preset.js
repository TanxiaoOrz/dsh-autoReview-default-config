/**
 * 功能①的**纯逻辑**：判断一个新会话该不该切到 `auto`，并在该切时切。
 *
 * ## 为什么单独一个模块
 *
 * `lib/index.js` 要 import `schemastery`（`Config` schema），测试从工作区跑
 * 解析不到它，所以逻辑留在 `index.js` 里就只能做「源码字符串断言」，
 * 测不到真正的分支行为。
 *
 * 而功能①在 0.2.3 上**静默失效过一次**（见 VERSIONS.md §2.0.5 / F17）：
 * 挂在 `session/created` 上 append 事件必然抛错，异常又被吞成会被日志级别
 * 过滤的 `warn()`，`probe.log` 里一行痕迹都没有。这种"静默"类 bug 必须靠
 * 行为级测试兜住，不能只靠读代码。
 *
 * ## 与宿主的约定（0.2.3 实测）
 *
 * - 切预设必须 **append 事件**（`permission/preset` + `sandbox/mode` +
 *   `approval/policy`），所以**只能在 `agent/created` 里做**；
 *   `session/created` 的同步派发期间会话是只读的
 *   （`dsh-session` 的 `publicationEntry()` 会抛
 *   `session "<id>" cannot append before session/created completes`）。
 * - 宿主的 `pinInitialPermission()` 用 `{prepend:true}` 挂在同一个
 *   `agent/created` 上，所以轮到我们时默认预设已经写好了。
 *
 * @module dsh-auto-review-custom/default-preset
 */

/**
 * 一次判定的结果码（全部会写进 `probe.log`，便于事后复盘）。
 *
 * @typedef {'switched'
 *   | 'disabled'
 *   | 'no-session'
 *   | 'subagent'
 *   | 'no-auto'
 *   | 'restored'
 *   | 'already-auto'
 *   | 'manual'
 *   | 'failed'} DefaultPresetOutcome
 */

/**
 * 对一个新会话执行"该不该切 auto"的完整判定，并在该切时切。
 *
 * 纯函数式地依赖注入 `presets` / `projections` / `config`，不 import 任何 Harness 包，
 * 因此可以被测试用假对象驱动。
 *
 * @param {object} input
 * @param {{ defaultPreset?: string }} input.config - 插件配置（`defaultPreset: 'auto' | 'off'`）。
 * @param {{ id?: string, header?: { origin?: string } } | null | undefined} input.session - 新会话。
 * @param {{
 *   names: string[],
 *   defaultPreset: string,
 *   current: (session: any) => string,
 *   set: (session: any, name: string) => void,
 * }} input.presets - `ctx.permissionPresets`。
 * @param {{ stateOf: (session: any, key: string) => any }} input.projections - `ctx.sessionProjections`。
 * @returns {{ outcome: DefaultPresetOutcome, current?: string, message?: string }}
 */
export function applyDefaultPreset({ config, session, presets }) {
  if (session === undefined || session === null) return { outcome: 'no-session' }
  if (config?.defaultPreset !== 'auto') return { outcome: 'disabled' }

  // 子会话不碰：权限归属父会话，这里改写会连带改变子 agent 的审查行为与成本。
  if (session.header?.origin === 'subagent') return { outcome: 'subagent' }

  const names = Array.isArray(presets?.names) ? presets.names : []
  if (!names.includes('auto')) return { outcome: 'no-auto' }

  // 恢复 / 分叉会话带着自己的历史，尊重它。
  //
  // ⚠️ 这里**不能**用 `sessionProjections.stateOf(s,'permissions').seeded`：
  // 0.2.3 的 Session 构造器只要 `seed !== undefined`（**空数组也算**）就会
  // append 一条 `session/end-seed`（`dsh-session/lib/index.js` 构造函数），
  // 投影随之把 `seeded` 置 true —— 于是**全新会话也是 seeded=true**，
  // 该护栏会把每个会话都跳掉。真正表示"继承自历史"的是 `header.isSeeded`
  // （fork 时显式写 true，新会话默认 false）。
  if (session.header?.isSeeded === true) return { outcome: 'restored' }

  // 已经被人手动选过预设的，尊重现状。
  const current = presets.current(session)
  // 已经在 auto 上了（例如两个钩子先后到达、或用户本来就选了 auto）：
  // 这不是"手动选过别的预设"，单独区分，避免日志里出现误导性的 skip manual。
  if (current === 'auto') return { outcome: 'already-auto', current }
  if (current !== presets.defaultPreset) return { outcome: 'manual', current }

  try {
    presets.set(session, 'auto')
  } catch (error) {
    return { outcome: 'failed', current, message: String(error?.message ?? error) }
  }
  return { outcome: 'switched', current }
}

/**
 * 把 {@link applyDefaultPreset} 的结果渲染成一行探针文本。
 *
 * 集中在这里是为了让 `index.js` 的监听器保持"薄"，也方便测试逐字校验文案。
 *
 * @param {{ outcome: DefaultPresetOutcome, current?: string, message?: string }} result
 * @param {string} [sessionId]
 * @returns {string}
 */
export function describeDefaultPreset(result, sessionId = '') {
  const id = sessionId === '' ? '' : ` session=${sessionId}`
  switch (result.outcome) {
    case 'switched':
      return `default-preset: switched${id} ${result.current}->auto`
    case 'disabled':
      return 'default-preset: skip disabled'
    case 'no-session':
      return 'default-preset: skip no-session'
    case 'subagent':
      return 'default-preset: skip subagent'
    case 'no-auto':
      return 'default-preset: skip auto-unavailable'
    case 'restored':
      return `default-preset: skip restored${id}`
    case 'already-auto':
      return `default-preset: already auto${id}`
    case 'manual':
      return `default-preset: skip manual current=${result.current}${id}`
    case 'failed':
      return `default-preset: FAILED ${result.message ?? 'unknown'}${id}`
    /* v8 ignore next 2 -- 结果码是闭合集合，这里只是防御 */
    default:
      return `default-preset: unknown outcome=${String(result.outcome)}`
  }
}
