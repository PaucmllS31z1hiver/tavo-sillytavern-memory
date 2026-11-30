export const MODULE_NAME = 'tavo-sillytavern-memory';
export const MEMORY_KEY = 'tavoMemory';

export const DEFAULT_SETTINGS = Object.freeze({
    baseUrl: '',
    apiKey: '',
    model: '',
    messagesPerSummary: 30,
    summariesPerDigest: 5,
    enabled: true
});

export function createMemory() {
    return {
        summarizedMessageCount: 0,
        largeSummary: '',
        smallSummaries: [],
        updatedAt: ''
    };
}

export function normalizeMemory(value) {
    const memory = value && typeof value === 'object' ? value : {};
    return {
        summarizedMessageCount: Math.max(0, Number(memory.summarizedMessageCount) || 0),
        largeSummary: typeof memory.largeSummary === 'string' ? memory.largeSummary : '',
        smallSummaries: Array.isArray(memory.smallSummaries)
            ? memory.smallSummaries.filter(item => typeof item === 'string' && item.trim())
            : [],
        updatedAt: typeof memory.updatedAt === 'string' ? memory.updatedAt : ''
    };
}

export function transcriptFromMessages(messages) {
    return messages
        .filter(message => message && !message.is_system && !message.is_user_system && typeof message.mes === 'string')
        .map(message => `${message.is_user ? '用户' : '角色'}: ${message.mes.trim()}`)
        .filter(line => !line.endsWith(':'))
        .join('\n\n');
}

export function buildSmallSummaryPrompt(messages, previousMemory) {
    const memory = normalizeMemory(previousMemory);
    return [
        '请将下面的角色扮演聊天整理成供后续对话使用的记忆。只输出简洁、准确的中文总结。',
        '优先保留人物关系与称呼、重要事件、承诺、物品、地点、当前目标、未解决的问题和状态变化。不要编造内容。',
        memory.largeSummary ? `已有长期记忆：\n${memory.largeSummary}` : '',
        memory.smallSummaries.length ? `近期小结：\n${memory.smallSummaries.join('\n')}` : '',
        `需要总结的新聊天：\n${transcriptFromMessages(messages)}`
    ].filter(Boolean).join('\n\n');
}

export function buildLargeSummaryPrompt(memory) {
    const normalized = normalizeMemory(memory);
    return [
        '请把已有长期记忆和近期小结合并为一份更精炼、准确的长期记忆。只输出总结，不要解释。',
        '保留仍然有效的人物关系、关键经历、重要承诺、持续目标、物品与未解决事项；合并重复信息，避免推测。',
        normalized.largeSummary ? `已有长期记忆：\n${normalized.largeSummary}` : '',
        `新增小结：\n${normalized.smallSummaries.join('\n')}`
    ].filter(Boolean).join('\n\n');
}

export function getSummaryBatch(messages, memory, batchSize) {
    const start = normalizeMemory(memory).summarizedMessageCount;
    const count = Math.max(1, Math.floor(Number(batchSize) || DEFAULT_SETTINGS.messagesPerSummary));
    if (messages.length - start < count) return [];
    return messages.slice(start, start + count);
}

export function formatMemoryPrompt(memory) {
    const normalized = normalizeMemory(memory);
    const sections = [];
    if (normalized.largeSummary) sections.push(`长期记忆\n${normalized.largeSummary}`);
    if (normalized.smallSummaries.length) sections.push(`近期记忆\n${normalized.smallSummaries.join('\n')}`);
    return sections.length ? `<tavo_memory>\n${sections.join('\n\n')}\n</tavo_memory>` : '';
}

export function normalizeApiBaseUrl(value) {
    return String(value || '').trim().replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '');
}

export function endpointUrl(baseUrl, resource) {
    const base = normalizeApiBaseUrl(baseUrl);
    if (!base) throw new Error('请先填写 API 地址');
    if (/\/v\d+$/i.test(base)) return `${base}/${resource}`;
    return `${base}/v1/${resource}`;
}

export function parseModelList(data) {
    if (Array.isArray(data)) return data.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean);
    if (Array.isArray(data?.data)) return data.data.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean);
    if (Array.isArray(data?.models)) return data.models.map(item => typeof item === 'string' ? item : item?.id || item?.name).filter(Boolean);
    throw new Error('模型列表响应格式无法识别');
}

export function parseCompletion(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string' && content.trim()) return content.trim();
    if (Array.isArray(content)) {
        const text = content.map(part => part?.text || '').join('').trim();
        if (text) return text;
    }
    throw new Error('模型返回内容为空或格式不受支持');
}

export function rollupSummaries(memory, summary, maxSmallSummaries) {
    const next = normalizeMemory(memory);
    next.smallSummaries.push(String(summary).trim());
    const threshold = Math.max(1, Math.floor(Number(maxSmallSummaries) || DEFAULT_SETTINGS.summariesPerDigest));
    if (next.smallSummaries.length >= threshold) {
        return { memory: next, shouldRollup: true };
    }
    return { memory: next, shouldRollup: false };
}

export function applyLargeSummary(memory, summary) {
    const next = normalizeMemory(memory);
    next.largeSummary = String(summary).trim();
    next.smallSummaries = [];
    return next;
}
