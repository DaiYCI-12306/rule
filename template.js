
/**
 * Sub-Store sing-box 配置生成脚本
 * 适配 sing-box 1.14.x
 *
 * 功能：
 * 1. 支持单条订阅和组合订阅
 * 2. 支持 JSON / JSON5 配置模板
 * 3. 支持自定义 outbound 正则匹配
 * 4. 自动同步地区测速分组
 * 5. 自动去除重复节点
 * 6. 检查空代理分组
 * 7. 检查无效节点引用
 * 8. 防止代理分组循环引用
 */

const LOG = "[📦 sing-box 模板脚本]";

function log(message) {
    console.log(`${LOG} ${message}`);
}

function fail(message) {
    throw new Error(`${LOG} ${message}`);
}

log("🚀 开始");

// ============================================================
// 01. 读取脚本参数
// ============================================================

const args =
    typeof $arguments !== "undefined"
        ? ($arguments || {})
        : {};

let {
    type = "组合订阅",
    name = "sing-box",
    outbound = "",
    includeUnsupportedProxy = false,
    url = ""
} = args;

includeUnsupportedProxy =
    includeUnsupportedProxy === true ||
    includeUnsupportedProxy === "true" ||
    includeUnsupportedProxy === "1";

const typeMap = {
    "组合订阅": "collection",
    "组合": "collection",
    "collection": "collection",
    "单条订阅": "subscription",
    "订阅": "subscription",
    "subscription": "subscription"
};

const artifactType = typeMap[type];

if (!artifactType) {
    fail(`不支持的订阅类型：${type}`);
}

if (!name) {
    fail("未指定订阅名称");
}

log(`订阅类型：${type}`);
log(`订阅名称：${name}`);
log(`outbound 参数：${outbound}`);

// ============================================================
// 02. 读取并解析 JSON 配置模板
// ============================================================

log("① 解析配置文件");

let rawContent;

if (
    typeof $content !== "undefined" &&
    $content !== null &&
    $content !== ""
) {
    rawContent = $content;
} else if (
    typeof $files !== "undefined" &&
    Array.isArray($files) &&
    $files.length > 0
) {
    rawContent = $files[0];
} else {
    fail(
        "未找到配置模板，请将本脚本添加到文件管理，" +
        "不要添加到组合订阅的节点操作中"
    );
}

let config;

try {
    if (typeof rawContent === "object") {
        config = JSON.parse(JSON.stringify(rawContent));
    } else {
        const text = String(rawContent)
            .replace(/^\uFEFF/, "")
            .trim();

        if (
            typeof ProxyUtils !== "undefined" &&
            ProxyUtils.JSON5 &&
            typeof ProxyUtils.JSON5.parse === "function"
        ) {
            config = ProxyUtils.JSON5.parse(text);
        } else {
            config = JSON.parse(text);
        }
    }
} catch (error) {
    fail(`配置文件不是合法的 JSON / JSON5：${error.message}`);
}

if (!config || typeof config !== "object") {
    fail("配置模板不是有效对象");
}

if (!Array.isArray(config.outbounds)) {
    fail("配置模板缺少 outbounds 数组");
}

if (!Array.isArray(config.endpoints)) {
    config.endpoints = [];
}

log(`模板包含 ${config.outbounds.length} 个 outbound`);

// ============================================================
// 03. 获取 Sub-Store 订阅节点
// ============================================================

log("② 获取订阅");

let artifact;

try {
    artifact = await produceArtifact({
        type: artifactType,
        name: name,
        platform: "sing-box",
        produceType: "internal",
        includeUnsupportedProxy: includeUnsupportedProxy,
        ...(url ? { url: url } : {})
    });
} catch (error) {
    fail(`获取订阅失败：${error.message}`);
}

let data;

try {
    data =
        typeof artifact === "string"
            ? JSON.parse(artifact)
            : artifact;
} catch (error) {
    fail(`订阅节点解析失败：${error.message}`);
}

let proxyOutbounds = [];
let proxyEndpoints = [];

if (Array.isArray(data)) {
    proxyOutbounds = data;
} else if (data && typeof data === "object") {
    proxyOutbounds = Array.isArray(data.outbounds)
        ? data.outbounds
        : [];

    proxyEndpoints = Array.isArray(data.endpoints)
        ? data.endpoints
        : [];
} else {
    fail("订阅返回的数据格式不正确");
}

log(
    `获取到 ${proxyOutbounds.length} 个节点，` +
    `${proxyEndpoints.length} 个端点`
);

if (
    proxyOutbounds.length === 0 &&
    proxyEndpoints.length === 0
) {
    fail("订阅没有返回任何代理节点");
}

// ============================================================
// 04. 清理并去重代理节点
// ============================================================

log("③ 清理代理节点");

const excludedTypes = new Set([
    "selector",
    "urltest",
    "direct",
    "block",
    "dns"
]);

const existingTags = new Set([
    ...config.outbounds.map(item => item.tag),
    ...config.endpoints.map(item => item.tag)
]);

const seenTags = new Set(existingTags);

const cleanOutbounds = [];
const cleanEndpoints = [];

for (const node of proxyOutbounds) {
    if (!node || typeof node.tag !== "string") {
        continue;
    }

    if (!node.tag.trim()) {
        continue;
    }

    if (excludedTypes.has(node.type)) {
        continue;
    }

    if (seenTags.has(node.tag)) {
        log(`跳过重复节点：${node.tag}`);
        continue;
    }

    seenTags.add(node.tag);
    cleanOutbounds.push(node);
}

for (const node of proxyEndpoints) {
    if (!node || typeof node.tag !== "string") {
        continue;
    }

    if (!node.tag.trim()) {
        continue;
    }

    if (seenTags.has(node.tag)) {
        continue;
    }

    seenTags.add(node.tag);
    cleanEndpoints.push(node);
}

const allProxyNodes = [
    ...cleanOutbounds,
    ...cleanEndpoints
];

log(`去重后可用节点：${allProxyNodes.length}`);

if (allProxyNodes.length === 0) {
    fail("清理后没有可用代理节点");
}

// ============================================================
// 05. 解析 outbound 匹配规则
// ============================================================

log("④ outbound 规则解析");

function parseRegex(value) {
    let pattern = String(value || "").trim();
    let flags = "";

    if (pattern.startsWith("ℹ️")) {
        flags = "i";
        pattern = pattern.slice("ℹ️".length);
    } else if (pattern.startsWith("ℹ")) {
        flags = "i";
        pattern = pattern.slice("ℹ".length);
    }

    if (!pattern) {
        fail("发现空正则表达式");
    }

    try {
        return new RegExp(pattern, flags);
    } catch (error) {
        fail(
            `无效正则表达式：${pattern}，` +
            `${error.message}`
        );
    }
}

const outboundRules = [];

if (typeof outbound === "string" && outbound.trim()) {
    const ruleStrings = outbound
        .split("🕳")
        .map(item => item.trim())
        .filter(Boolean);

    for (const ruleString of ruleStrings) {
        const separator = ruleString.indexOf("🏷");

        if (separator < 0) {
            fail(`outbound 规则缺少 🏷：${ruleString}`);
        }

        const groupPattern =
            ruleString.slice(0, separator);

        const nodePattern =
            ruleString.slice(
                separator + "🏷".length
            );

        const groupRegex = parseRegex(groupPattern);
        const nodeRegex = parseRegex(nodePattern);

        outboundRules.push({
            groupRegex,
            nodeRegex
        });

        log(
            `分组 ${groupRegex} ` +
            `匹配节点 ${nodeRegex}`
        );
    }
}

// ============================================================
// 06. 默认地区匹配规则
// 快捷脚本没有提供规则时使用
// ============================================================

const regionDefinitions = [
    {
        manual: "🇭🇰 香港手动",
        auto: "🇭🇰 香港自动",
        regex: /🇭🇰|香港|Hong[\s-]*Kong|\bHK\b/i
    },
    {
        manual: "🇯🇵 日本手动",
        auto: "🇯🇵 日本自动",
        regex: /🇯🇵|日本|Japan|\bJP\b/i
    },
    {
        manual: "🇸🇬 狮城手动",
        auto: "🇸🇬 狮城自动",
        regex: /🇸🇬|新加坡|狮城|Singapore|\bSG\b/i
    },
    {
        manual: "🇺🇲 美国手动",
        auto: "🇺🇲 美国自动",
        regex: /🇺🇸|🇺🇲|美国|United States|\bUS\b|\bUSA\b/i
    }
];

const excludedNodeName =
    /官网|剩余|流量|套餐|免费|订阅|到期|全球直连|Expire\s*Date|Traffic|使用教程|客户端|\d+\s*GB/i;

const usableProxyNodes = allProxyNodes.filter(
    node => !excludedNodeName.test(node.tag)
);

const usableProxyTags = new Set(
    usableProxyNodes.map(node => node.tag)
);

// ============================================================
// 07. 将节点插入匹配的代理分组
// ============================================================

log("⑤ outbound 插入节点");

for (const group of config.outbounds) {
    if (
        group.type !== "selector" &&
        group.type !== "urltest"
    ) {
        continue;
    }

    if (!Array.isArray(group.outbounds)) {
        group.outbounds = [];
    }

    for (const rule of outboundRules) {
        if (!rule.groupRegex.test(group.tag)) {
            continue;
        }

        const matchedTags = usableProxyNodes
            .filter(node => rule.nodeRegex.test(node.tag))
            .map(node => node.tag);

        group.outbounds = [
            ...new Set([
                ...group.outbounds,
                ...matchedTags
            ])
        ];

        log(
            `🕳 ${group.tag}：` +
            `匹配 ${matchedTags.length} 个节点`
        );
    }
}

// ============================================================
// 08. 添加实际代理节点及 endpoints
// ============================================================

log("⑥ 添加实际代理节点");

config.outbounds.push(...cleanOutbounds);
config.endpoints.push(...cleanEndpoints);

const outboundMap = new Map(
    config.outbounds.map(item => [item.tag, item])
);

const endpointMap = new Map(
    config.endpoints.map(item => [item.tag, item])
);

function unique(items) {
    return [...new Set(items)];
}

function isProxyNode(tag) {
    if (!usableProxyTags.has(tag)) {
        return false;
    }

    if (endpointMap.has(tag)) {
        return true;
    }

    const node = outboundMap.get(tag);

    return Boolean(
        node && !excludedTypes.has(node.type)
    );
}

// ============================================================
// 09. 强制同步地区自动测速分组
// 本次核心修复
// ============================================================

log("⑦ 同步地区自动测速分组");

for (const region of regionDefinitions) {
    const manualGroup =
        outboundMap.get(region.manual);

    const autoGroup =
        outboundMap.get(region.auto);

    if (!manualGroup && !autoGroup) {
        log(`跳过不存在的地区：${region.manual}`);
        continue;
    }

    if (!manualGroup || !autoGroup) {
        fail(
            `地区分组不完整：` +
            `${region.manual} / ${region.auto}`
        );
    }

    if (manualGroup.type !== "selector") {
        fail(`${region.manual} 必须是 selector 类型`);
    }

    if (autoGroup.type !== "urltest") {
        fail(`${region.auto} 必须是 urltest 类型`);
    }

    let nodeTags = unique([
        ...(manualGroup.outbounds || []),
        ...(autoGroup.outbounds || [])
    ]).filter(isProxyNode);

    // 正则参数没有匹配到节点时，
    // 自动使用内置地区规则重新匹配。
    if (nodeTags.length === 0) {
        nodeTags = usableProxyNodes
            .filter(node => region.regex.test(node.tag))
            .map(node => node.tag);

        nodeTags = unique(nodeTags);
    }

    // 不使用 direct 作为空分组兜底，
    // 防止代理流量意外直连。
    if (nodeTags.length === 0) {
        fail(`${region.auto} 没有可用地区节点`);
    }

    // 自动测速分组只保留实际代理节点。
    autoGroup.outbounds = nodeTags;

    // 保留模板已有测速设置。
    autoGroup.url =
        autoGroup.url ||
        "https://www.gstatic.com/generate_204";

    autoGroup.interval =
        autoGroup.interval || "5m";

    autoGroup.tolerance =
        autoGroup.tolerance ?? 50;

    // 手动分组第一项为对应地区自动测速。
    manualGroup.outbounds = [
        region.auto,
        ...nodeTags
    ];

    log(
        `✅ ${region.manual}：` +
        `${manualGroup.outbounds.length} 个选项`
    );

    log(
        `✅ ${region.auto}：` +
        `${autoGroup.outbounds.length} 个测速节点`
    );
}

// ============================================================
// 10. 同步全局手动与自动选择
// ============================================================

log("⑧ 同步全局自动选择");

const globalManualTag = "🐸 手动选择";
const globalAutoTag = "♻️ 自动选择";

const globalManual =
    outboundMap.get(globalManualTag);

const globalAuto =
    outboundMap.get(globalAutoTag);

if (globalManual && globalAuto) {
    let globalNodeTags = unique([
        ...(globalManual.outbounds || []),
        ...(globalAuto.outbounds || [])
    ]).filter(isProxyNode);

    if (globalNodeTags.length === 0) {
        globalNodeTags = usableProxyNodes
            .map(node => node.tag);
    }

    globalNodeTags = unique(globalNodeTags);

    if (globalNodeTags.length === 0) {
        fail("全局自动选择没有可用节点");
    }

    globalAuto.outbounds = globalNodeTags;

    globalManual.outbounds = [
        globalAutoTag,
        ...globalNodeTags
    ];

    globalAuto.url =
        globalAuto.url ||
        "https://www.gstatic.com/generate_204";

    globalAuto.interval =
        globalAuto.interval || "5m";

    globalAuto.tolerance =
        globalAuto.tolerance ?? 50;

    log(
        `✅ ${globalAutoTag}：` +
        `${globalNodeTags.length} 个节点`
    );
}

// ============================================================
// 11. 最终配置完整性检查
// ============================================================

log("⑨ 配置完整性检查");

const validTags = new Set([
    ...config.outbounds.map(item => item.tag),
    ...config.endpoints.map(item => item.tag)
]);

const groupMap = new Map();

for (const group of config.outbounds) {
    if (
        group.type !== "selector" &&
        group.type !== "urltest"
    ) {
        continue;
    }

    group.outbounds = unique(
        group.outbounds || []
    );

    if (group.outbounds.length === 0) {
        fail(`代理分组为空：${group.tag}`);
    }

    for (const tag of group.outbounds) {
        if (tag === group.tag) {
            fail(`分组引用自身：${group.tag}`);
        }

        if (!validTags.has(tag)) {
            fail(
                `无效节点引用：` +
                `${group.tag} -> ${tag}`
            );
        }
    }

    if (
        group.default &&
        !group.outbounds.includes(group.default)
    ) {
        group.default = group.outbounds[0];

        log(
            `修正默认选项：` +
            `${group.tag} -> ${group.default}`
        );
    }

    groupMap.set(group.tag, group);
}

// ============================================================
// 12. 检查循环引用
// ============================================================

log("⑩ 检查代理分组循环引用");

const visited = new Set();
const visiting = new Set();

function checkCycle(tag, path = []) {
    if (visiting.has(tag)) {
        fail(
            "发现循环引用：" +
            [...path, tag].join(" -> ")
        );
    }

    if (visited.has(tag)) {
        return;
    }

    const group = groupMap.get(tag);

    if (!group) {
        return;
    }

    visiting.add(tag);

    for (const child of group.outbounds) {
        if (groupMap.has(child)) {
            checkCycle(child, [...path, tag]);
        }
    }

    visiting.delete(tag);
    visited.add(tag);
}

for (const tag of groupMap.keys()) {
    checkCycle(tag);
}

// ============================================================
// 13. 输出分组统计
// ============================================================

log("========================================");
log("📊 最终代理分组统计");
log("========================================");

for (const group of config.outbounds) {
    if (
        group.type === "selector" ||
        group.type === "urltest"
    ) {
        log(
            `✅ ${group.tag} | ` +
            `${group.type} | ` +
            `${group.outbounds.length} 个选项`
        );
    }
}

log("========================================");
log(`实际代理节点：${cleanOutbounds.length}`);
log(`实际代理端点：${cleanEndpoints.length}`);
log("所有代理分组检查通过");
log("未发现空分组或循环引用");
log("========================================");

// ============================================================
// 14. 输出最终 sing-box 配置
// ============================================================

$content = JSON.stringify(config, null, 2);

log("🔚 配置生成完成");
