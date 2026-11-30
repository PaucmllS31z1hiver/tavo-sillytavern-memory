import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BACKFILL_BATCH_SIZE,
    appendSummary,
    backfillChunkEnd,
    buildSmallSummaryPrompt,
    createMemory,
    endpointUrl,
    formatMemoryPrompt,
    getBackfillProgress,
    getSummaryBatch,
    normalizeMemory,
    parseCompletion,
    parseModelList,
    transcriptFromMessages
} from '../core.js';

test('normal summaries wait for a full configured batch and backfill accepts a partial tail', () => {
    const messages = Array.from({ length: 61 }, (_, index) => ({ mes: `message ${index}` }));
    const memory = { summarizedMessageCount: 30 };
    assert.equal(getSummaryBatch(messages, memory, 30).length, 30);
    assert.equal(getSummaryBatch(messages.slice(0, 59), memory, 30).length, 0);
    assert.equal(getSummaryBatch(messages.slice(0, 59), memory, 30, 59, true).length, 29);
});

test('old memory summaries migrate and malformed metadata gets defaults', () => {
    assert.deepEqual(normalizeMemory(null), createMemory());
    assert.equal(normalizeMemory({ summarizedMessageCount: -2 }).summarizedMessageCount, 0);
    assert.deepEqual(normalizeMemory({ summarizedMessageCount: 20, smallSummaries: ['old'] }).summaries[0], {
        start: 0, end: 20, text: 'old', createdAt: ''
    });
});

test('small summary instructions include the character limit, custom prompt and role-labelled transcript', () => {
    const messages = [
        { is_user: true, mes: '你好' },
        { is_user: false, mes: '欢迎回来' }
    ];
    const prompt = buildSmallSummaryPrompt(messages, { summaryMaxCharacters: 180, summaryPrompt: '保留人物和事件' });
    assert.match(prompt, /不超过 180 个汉字/);
    assert.match(prompt, /保留人物和事件/);
    assert.match(transcriptFromMessages(messages), /用户: 你好/);
    assert.match(transcriptFromMessages(messages), /角色: 欢迎回来/);
});

test('each result is stored with its covered message range and included in future context', () => {
    const memory = appendSummary({ summarizedMessageCount: 12, summaries: [] }, '事件摘要', 8);
    assert.equal(memory.summarizedMessageCount, 20);
    assert.deepEqual(memory.summaries[0], {
        start: 12, end: 20, text: '事件摘要', createdAt: memory.summaries[0].createdAt
    });
    assert.match(formatMemoryPrompt(memory), /消息 13-20/);
    assert.match(formatMemoryPrompt(memory), /事件摘要/);
});

test('small summary length limit is enforced even when the model ignores its prompt', () => {
    const memory = appendSummary(createMemory(), '记'.repeat(60), 2, 50);
    assert.equal(Array.from(memory.summaries[0].text).length, 50);
});

test('backfill advances in chunks no larger than 200 messages', () => {
    assert.equal(BACKFILL_BATCH_SIZE, 200);
    assert.equal(backfillChunkEnd({ summarizedMessageCount: 0, backfill: { active: true, targetCount: 650 } }), 200);
    assert.equal(backfillChunkEnd({ summarizedMessageCount: 400, backfill: { active: true, targetCount: 650 } }), 600);
    assert.deepEqual(getBackfillProgress({ summarizedMessageCount: 200, backfill: { active: true, targetCount: 650 } }), {
        active: true, current: 200, target: 650, remaining: 450, totalBatches: 3
    });
});

test('OpenAI-compatible connection response parsers accept common response formats', () => {
    assert.equal(endpointUrl('https://api.example.com/v1/', 'models'), 'https://api.example.com/v1/models');
    assert.equal(endpointUrl('https://api.example.com', 'chat/completions'), 'https://api.example.com/v1/chat/completions');
    assert.deepEqual(parseModelList({ data: [{ id: 'model-a' }] }), ['model-a']);
    assert.deepEqual(parseModelList({ models: [{ name: 'model-b' }] }), ['model-b']);
    assert.equal(parseCompletion({ choices: [{ message: { content: '完成' } }] }), '完成');
});
