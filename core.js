export const MODULE_NAME = 'tavo-sillytavern-memory';
export const MEMORY_KEY = 'tavoMemory';
export const BACKFILL_BATCH_SIZE = 200;

export const DEFAULT_SETTINGS = Object.freeze({
    baseUrl: '',
    apiKey: '',
    model: '',
    messagesPerSummary: 30,
    summaryMaxCharacters: 240,
    summaryPrompt: '请用简洁中文总结下面这段角色扮演聊天，供之后的对话保持连续性。保留重要人物关系与称呼、事件经过、承诺、物品、地点、目标、状态变化和未解决的问题。准确区分已发生的事实、角色的猜测和计划。删除重复内容、闲聊和无关描写，不要补充原文没有的信息。输出一段连贯的小总结，不要标题或解释。',
    enabled: true
});

export function createMemory() {
    return {
        summarizedMessageCount: 0,
        summaries: [],
        backfill: { active: false, targetCount: 0 }
    };
}

export function normalizeMemory(value) {
    const memory = value && typeof value === 'object' ? value : {};
    const summaries = Array.isArray(memory.summaries)
        ? memory.summaries.filter(item => item && typeof item.text === 'string').map(item => ({
            start: Math.max(0, Number(item.start) || 0),
            end: Math.max(0, Number(item.end) || 0),
            text: item.text,
            createdAt: typeof item.createdAt === 'string' ? item.createdAt : ''
        }))
        : [...(typeof memory.largeSummary === 'string' && memory.largeSummary ? [memory.largeSummary] : []),
            ...(Array.isArray(memory.smallSummaries) ? memory.smallSummaries.filter(item => typeof item === 'string') : [])]
            .map(text => ({ start: 0, end: Math.max(0, Number(memory.summarizedMessageCount) || 0), text, createdAt: '' }));
    const backfill = memory.backfill && typeof memory.backfill === 'object' ? memory.backfill : {};
    return {
        summarizedMessageCount: Math.max(0, Number(memory.summarizedMessageCount) || 0),
        summaries,
        backfill: {
            active: Boolean(backfill.active),
            targetCount: Math.max(0, Number(backfill.targetCount) || 0)
        }
    };
}

export function transcriptFromMessages(messages) {
    return messages
        .filter(message => message && !message.is_system && !message.is_user_system && typeof message.mes === 'string')
        .map(message => `${message.is_user ? '用户' : '角色'}: ${message.mes.trim()}`)
        .filter(line => !line.endsWith(':'))
        .join('\n\n');
}

export function buildSmallSummaryPrompt(messages, settings, previousSummaries = []) {
    const maxCharacters = Math.max(50, Math.floor(Number(settings.summaryMaxCharacters) || DEFAULT_SETTINGS.summaryMaxCharacters));
    const prior = previousSummaries.map(item => item.text).filter(Boolean).join('\n');
    return [
        String(settings.summaryPrompt || DEFAULT_SETTINGS.summaryPrompt).trim(),
        `长度要求：不超过 ${maxCharacters} 个汉字，尽量写成精炼的一段话。`,
        prior ? `此前已保存的小总结（仅作背景，不要重复）：\n${prior}` : '',
        `本批聊天原文：\n${transcriptFromMessages(messages)}`
    ].filter(Boolean).join('\n\n');
}

export function getSummaryBatch(messages, memory, batchSize, endLimit = messages.length, allowPartial = false) {
    const start = normalizeMemory(memory).summarizedMessageCount;
    const count = Math.max(1, Math.floor(Number(batchSize) || DEFAULT_SETTINGS.messagesPerSummary));
    const end = Math.min(messages.length, Math.max(start, Math.floor(Number(endLimit) || messages.length)));
    if (end - start < count && !allowPartial) return [];
    return messages.slice(start, Math.min(start + count, end));
}

export function formatMemoryPrompt(memory) {
    const summaries = normalizeMemory(memory).summaries;
    if (!summaries.length) return '';
    return `<tavo_memory>\n${summaries.map(item => `消息 ${item.start + 1}-${item.end}\n${item.text}`).join('\n\n')}\n</tavo_memory>`;
}

export function endpointUrl(baseUrl, resource) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '');
    if (!base) throw new Error('请先填写 API 地址');
    return /\/v\d+$/i.test(base) ? `${base}/${resource}` : `${base}/v1/${resource}`;
}

export function parseModelList(data) {
    const models = Array.isArray(data) ? data : data?.data || data?.models;
    if (!Array.isArray(models)) throw new Error('模型列表响应格式无法识别');
    return models.map(item => typeof item === 'string' ? item : item?.id || item?.name).filter(Boolean);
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

export function appendSummary(memory, summary, messageCount, maxCharacters = DEFAULT_SETTINGS.summaryMaxCharacters) {
    const next = normalizeMemory(memory);
    const count = Math.max(1, Math.floor(Number(messageCount) || 1));
    const start = next.summarizedMessageCount;
    next.summaries.push({
        start,
        end: start + count,
        text: Array.from(String(summary).trim()).slice(0, Math.max(50, Math.floor(Number(maxCharacters) || DEFAULT_SETTINGS.summaryMaxCharacters))).join(''),
        createdAt: new Date().toISOString()
    });
    next.summarizedMessageCount = start + count;
    return next;
}

export function getBackfillProgress(memory) {
    const normalized = normalizeMemory(memory);
    const target = normalized.backfill.targetCount;
    return {
        active: normalized.backfill.active,
        current: Math.min(normalized.summarizedMessageCount, target),
        target,
        remaining: Math.max(0, target - normalized.summarizedMessageCount),
        totalBatches: Math.ceil(Math.max(0, target - normalized.summarizedMessageCount) / BACKFILL_BATCH_SIZE)
    };
}

export function backfillChunkEnd(memory, chunkSize = BACKFILL_BATCH_SIZE) {
    const normalized = normalizeMemory(memory);
    return Math.min(normalized.backfill.targetCount, normalized.summarizedMessageCount + Math.max(1, Math.floor(Number(chunkSize) || BACKFILL_BATCH_SIZE)));
}
