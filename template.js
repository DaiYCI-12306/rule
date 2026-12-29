/**
 * sing-box 配置模板处理脚本
 *
 * 原始作者：xream
 * 原始项目：https://github.com/xream/scripts
 * 自定义维护：DaiYCI-12306
 *
 * 功能：
 * 1. 读取单订阅或组合订阅
 * 2. 将节点转换为 sing-box 格式
 * 3. 根据正则表达式插入代理分组
 * 4. 自动处理空 outbounds
 * 5. 支持 JSON / JSON5 配置模板
 * 6. 检查脚本运行环境
 * 7. 提供详细的中文错误提示
 *
 * 注意：
 * 本脚本仅用于 Sub-Store「文件」中的快捷脚本。
 * 禁止添加到单订阅或组合订阅的节点操作中。
 */

// ========== 初始化 ==========

log(`🚀 开始`)

// 检查是否处于文件处理环境
if (
  typeof $content === 'undefined' &&
  typeof $files === 'undefined'
) {
  throw new Error(
    '运行环境错误：template.js 只能添加到「文件」的快捷脚本操作，不能添加到订阅或组合订阅的节点操作中'
  )
}

// ========== 获取脚本参数 ==========

let {
  type,
  name,
  outbound,
  includeUnsupportedProxy,
  url
} = $arguments

log(`传入参数 type: ${type}, name: ${name}, outbound: ${outbound}`)

// 检查订阅名称
if (!url && (typeof name !== 'string' || !name.trim())) {
  throw new Error(
    '缺少订阅名称，请设置 name 参数，例如 name=sing-box'
  )
}

// 检查代理分组规则
if (typeof outbound !== 'string' || !outbound.trim()) {
  throw new Error('缺少 outbound 分组规则')
}

// 判断订阅类型
type = /^1$|col|组合/i.test(type)
  ? 'collection'
  : 'subscription'

// ========== 解析原始配置 ==========

const parser = ProxyUtils.JSON5 || JSON

log(
  `① 使用 ${ProxyUtils.JSON5 ? 'JSON5' : 'JSON'} 解析配置文件`
)

let config

const input =
  (typeof $content !== 'undefined'
    ? $content
    : undefined)
  ??
  (typeof $files !== 'undefined'
    ? $files?.[0]
    : undefined)

if (typeof input !== 'string' || !input.trim()) {
  throw new Error(
    '原始配置为空或不是文本，请检查文件来源'
  )
}

try {
  config = parser.parse(input)
} catch (e) {
  log(`${e.message ?? e}`)

  throw new Error(
    `配置文件不是合法的 ${
      ProxyUtils.JSON5 ? 'JSON5' : 'JSON'
    } 格式：${e.message ?? e}`
  )
}

if (
  !config ||
  typeof config !== 'object' ||
  Array.isArray(config)
) {
  throw new Error('原始配置必须是 sing-box JSON 对象')
}

// ========== 获取订阅节点 ==========

log(`② 获取订阅`)

let proxies = []
let outbounds = []
let endpoints = []
let data = {}

if (url) {

  log(`直接从 URL 读取订阅`)

  data = await produceArtifact({
    name,
    type,
    platform: 'sing-box',

    produceOpts: {
      'include-unsupported-proxy':
        includeUnsupportedProxy,
    },

    subscription: {
      name,
      url,
      source: 'remote',
    },
  })

} else {

  log(
    `将读取名称为 ${name} 的 ${
      type === 'collection' ? '组合' : ''
    }订阅`
  )

  data = await produceArtifact({
    name,
    type,
    platform: 'sing-box',

    produceOpts: {
      'include-unsupported-proxy':
        includeUnsupportedProxy,
    },
  })
}

data = JSON.parse(data)

outbounds = data.outbounds ?? []
endpoints = data.endpoints ?? []

proxies = [...outbounds, ...endpoints]

log(
  `获取到 ${outbounds.length} 个节点, ${endpoints.length} 个端点`
)

// ========== 解析 outbound 分组规则 ==========

log(`③ outbound 规则解析`)

const outboundRules = outbound
  .split('🕳')
  .map(i => i.trim())
  .filter(i => i)
  .map(i => {

    let [
      outboundPattern,
      tagPattern = '.*'
    ] = i.split('🏷')

    const tagRegex = createTagRegExp(tagPattern)

    log(
      `匹配 🏷 ${tagRegex} 的节点将插入匹配 🕳 ${
        createOutboundRegExp(outboundPattern)
      } 的 outbound 中`
    )

    return [outboundPattern, tagRegex]
  })

// ========== 插入代理节点 ==========

log(`④ outbound 插入节点`)

if (!Array.isArray(config.outbounds)) {
  config.outbounds = []
}

config.outbounds.map(outbound => {

  outboundRules.map(
    ([outboundPattern, tagRegex]) => {

      const outboundRegex =
        createOutboundRegExp(outboundPattern)

      if (outboundRegex.test(outbound.tag)) {

        if (!Array.isArray(outbound.outbounds)) {
          outbound.outbounds = []
        }

        const tags = getTags(proxies, tagRegex)

        log(
          `🕳 ${outbound.tag} 匹配 ${outboundRegex}, 插入 ${tags.length} 个 🏷 匹配 ${tagRegex} 的节点`
        )

        outbound.outbounds.push(...tags)
      }
    }
  )
})

// ========== 空代理分组检查 ==========

const compatible_outbound = {
  tag: 'COMPATIBLE',
  type: 'direct',
}

let compatible

log(`⑤ 空 outbounds 检查`)

config.outbounds.map(outbound => {

  outboundRules.map(
    ([outboundPattern, tagRegex]) => {

      const outboundRegex =
        createOutboundRegExp(outboundPattern)

      if (outboundRegex.test(outbound.tag)) {

        if (!Array.isArray(outbound.outbounds)) {
          outbound.outbounds = []
        }

        if (outbound.outbounds.length === 0) {

          if (!compatible) {

            config.outbounds.push(
              compatible_outbound
            )

            compatible = true
          }

          log(
            `🕳 ${outbound.tag} 的 outbounds 为空, 自动插入 COMPATIBLE(direct)`
          )

          outbound.outbounds.push(
            compatible_outbound.tag
          )
        }
      }
    }
  )
})

// ========== 合并节点与端点 ==========

config.outbounds.push(...outbounds)

if (!Array.isArray(config.endpoints)) {
  config.endpoints = []
}

config.endpoints.push(...endpoints)

// ========== 输出完整配置 ==========

$content = JSON.stringify(config, null, 2)

// ========== 工具函数 ==========

// 根据正则表达式获取节点名称
function getTags(proxies, regex) {
  return (
    regex
      ? proxies.filter(p => regex.test(p.tag))
      : proxies
  ).map(p => p.tag)
}

// 中文日志
function log(v) {
  console.log(`[📦 sing-box 模板脚本] ${v}`)
}

// 创建节点名称匹配正则
function createTagRegExp(tagPattern) {
  return new RegExp(
    tagPattern.replace('ℹ️', ''),
    tagPattern.includes('ℹ️') ? 'i' : undefined
  )
}

// 创建代理分组匹配正则
function createOutboundRegExp(outboundPattern) {
  return new RegExp(
    outboundPattern.replace('ℹ️', ''),
    outboundPattern.includes('ℹ️') ? 'i' : undefined
  )
}

log(`🔚 结束`)
