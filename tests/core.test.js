import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyLargeSummary,
    buildLargeSummaryPrompt,
    buildSmallSummaryPrompt,
    endpointUrl,
    formatMemoryPrompt,
    getSummaryBatch,
    normalizeMemory,
    parseCompletion,
    parseModelList,
    rollupSummaries,
    transcriptFromMessages
} from '../core.js';

test('summary batches use the stored cursor and wait for the configured message count', () => {
    const messages = Array.from({ length: 61 }, (_, index) => ({ mes: `message ${index}` }));
    const memory = { summarizedMessageCount: 30 };
    assert.equal(getSummaryBatch(messages, memory, 30).length, 30);
    assert.equal(getSummaryBatch(messages.slice(0, 59), memory, 30).length, 0);
});

test('memory normalization tolerates old or malformed chat metadata', () => {
    assert.deepEqual(normalizeMemory(null), {
        summarizedMessageCount: 0,
        largeSummary: '',
        smallSummaries: [],
        updatedAt: ''
    });
    assert.equal(normalizeMemory({ summarizedMessageCount: -2 }).summarizedMessageCount, 0);
});

test('summaries are injected with the large digest and remaining small summaries', () => {
    const memory = { largeSummary: '长期线索', smallSummaries: ['最近事件'] };
    assert.match(formatMemoryPrompt(memory), /长期线索/);
    assert.match(formatMemoryPrompt(memory), /最近事件/);
    assert.equal(formatMemoryPrompt({}), '');
});

test('large summaries replace small summaries only after a successful rollup', () => {
    const first = rollupSummaries({ smallSummaries: ['一'] }, '二', 2);
    assert.equal(first.shouldRollup, true);
    assert.deepEqual(first.memory.smallSummaries, ['一', '二']);
    assert.deepEqual(applyLargeSummary(first.memory, '大总结').smallSummaries, []);
});

test('prompts and transcripts retain role labels and current context', () => {
    const messages = [
        { is_user: true, mes: '你好' },
        { is_user: false, mes: '欢迎回来' }
    ];
    assert.match(transcriptFromMessages(messages), /用户: 你好/);
    assert.match(transcriptFromMessages(messages), /角色: 欢迎回来/);
    assert.match(buildSmallSummaryPrompt(messages, { largeSummary: '旧记忆' }), /旧记忆/);
    assert.match(buildLargeSummaryPrompt({ smallSummaries: ['新线索'] }), /新线索/);
});

test('OpenAI-compatible URL and response parsers accept common response forms', () => {
    assert.equal(endpointUrl('https://api.example.com/v1/', 'models'), 'https://api.example.com/v1/models');
    assert.equal(endpointUrl('https://api.example.com', 'chat/completions'), 'https://api.example.com/v1/chat/completions');
    assert.deepEqual(parseModelList({ data: [{ id: 'model-a' }] }), ['model-a']);
    assert.deepEqual(parseModelList({ models: [{ name: 'model-b' }] }), ['model-b']);
    assert.equal(parseCompletion({ choices: [{ message: { content: '完成' } }] }), '完成');
    assert.equal(parseCompletion({ choices: [{ message: { content: [{ text: '分段' }] } }] }), '分段');
});
