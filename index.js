import {
    DEFAULT_SETTINGS,
    MEMORY_KEY,
    MODULE_NAME,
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
    parseModelList
} from './core.js';

const context = globalThis.SillyTavern?.getContext?.();
if (!context) throw new Error('Tavo Memory could not access the SillyTavern context.');

const savedSettings = context.extensionSettings[MODULE_NAME] || {};
const settings = { ...DEFAULT_SETTINGS, ...savedSettings };
delete settings.summariesPerDigest;
let panel;
let summaryRunning = false;
let backfillTimer;

function clampSetting(name, min, max) {
    settings[name] = Math.min(max, Math.max(min, Math.floor(Number(settings[name]) || DEFAULT_SETTINGS[name])));
}

function getCurrentMemory() {
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const memory = normalizeMemory(metadata[MEMORY_KEY] || createMemory());
    metadata[MEMORY_KEY] = memory;
    return memory;
}

async function saveMetadata() {
    if (typeof context.saveMetadata === 'function') return context.saveMetadata();
    if (typeof context.saveMetadataDebounced === 'function') return context.saveMetadataDebounced();
    throw new Error('当前酒馆版本不支持保存聊天元数据');
}

function updateMemoryPrompt() {
    if (typeof context.setExtensionPrompt !== 'function') return;
    context.setExtensionPrompt(MODULE_NAME, settings.enabled ? formatMemoryPrompt(getCurrentMemory()) : '', 1, 4, false, 1);
}

function refreshUI() {
    if (!panel) return;
    const memory = getCurrentMemory();
    const progress = getBackfillProgress(memory);
    panel.querySelector('[data-summary-count]').textContent = String(memory.summaries.length);
    panel.querySelector('[data-summarized-count]').textContent = String(memory.summarizedMessageCount);
    panel.querySelector('[data-status]').textContent = summaryRunning ? '正在调用总结模型' : progress.active ? `补总结中 ${progress.current}/${progress.target}` : settings.enabled ? '自动总结已启用' : '自动总结已暂停';
    panel.querySelector('[data-backfill]').disabled = summaryRunning || progress.active || progress.remaining === 0;
    panel.querySelector('[data-pause-backfill]').hidden = !progress.active;
    const button = panel.querySelector('[data-backfill]');
    button.innerHTML = progress.remaining === 0
        ? '<i class="fa-solid fa-check"></i><span>历史已补完</span>'
        : `<i class="fa-solid fa-clock-rotate-left"></i><span>补总结剩余 ${progress.remaining} 条旧消息</span>`;

    const list = panel.querySelector('[data-summary-list]');
    list.replaceChildren(...memory.summaries.slice().reverse().map(summary => {
        const item = document.createElement('article');
        item.className = 'tavo-memory-summary';
        item.dataset.start = String(summary.start);
        item.dataset.end = String(summary.end);
        const heading = document.createElement('header');
        const range = document.createElement('strong');
        range.textContent = `消息 ${summary.start + 1}-${summary.end}`;
        const actions = document.createElement('span');
        actions.className = 'tavo-memory-summary-actions';
        actions.innerHTML = '<button type="button" data-summary-action="edit" title="编辑总结" aria-label="编辑总结"><i class="fa-solid fa-pen"></i></button><button type="button" data-summary-action="delete" title="删除总结" aria-label="删除总结"><i class="fa-solid fa-trash"></i></button>';
        const content = document.createElement('p');
        content.textContent = summary.text;
        heading.append(range, actions);
        item.append(heading, content);
        return item;
    }));
    if (!memory.summaries.length) {
        const empty = document.createElement('p');
        empty.className = 'tavo-memory-empty';
        empty.textContent = '还没有总结。历史聊天可点击“补总结”，每次最多处理 200 条消息。';
        list.append(empty);
    }
    updateFloatingPosition();
}

function showFeedback(message, kind = '') {
    const element = panel?.querySelector('[data-feedback]');
    if (!element) return;
    element.textContent = message;
    element.dataset.kind = kind;
}

function saveSettings() {
    context.extensionSettings[MODULE_NAME] = settings;
    context.saveSettingsDebounced?.();
    updateMemoryPrompt();
    refreshUI();
}

function requestHeaders(json = false) {
    const headers = typeof context.getRequestHeaders === 'function' ? { ...context.getRequestHeaders() } : {};
    if (json) headers['Content-Type'] = 'application/json';
    if (settings.apiKey.trim()) headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
    return headers;
}

async function fetchApi(url, options = {}) {
    try {
        return await fetch(url, options);
    } catch (directError) {
        try {
            return await fetch(`/proxy/${url}`, { ...options, headers: requestHeaders(Boolean(options.body)) });
        } catch (proxyError) {
            throw new Error(`连接失败：${proxyError.message || directError.message}`);
        }
    }
}

async function checkedJson(response) {
    if (!response.ok) {
        const detail = (await response.text().catch(() => '')).trim().slice(0, 240);
        throw new Error(`请求失败（${response.status}）${detail ? `：${detail}` : ''}`);
    }
    return response.json();
}

async function requestSummary(prompt, maxTokens = 700) {
    if (!settings.model.trim()) throw new Error('请填写模型名称');
    const response = await fetchApi(endpointUrl(settings.baseUrl, 'chat/completions'), {
        method: 'POST',
        headers: requestHeaders(true),
        body: JSON.stringify({
            model: settings.model.trim(),
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3,
            max_tokens: maxTokens,
            stream: false
        })
    });
    return parseCompletion(await checkedJson(response));
}

async function loadModels() {
    const response = await fetchApi(endpointUrl(settings.baseUrl, 'models'), { headers: requestHeaders() });
    const models = parseModelList(await checkedJson(response));
    const datalist = panel.querySelector('#tavo_memory_model_options');
    datalist.replaceChildren(...models.map(model => {
        const option = document.createElement('option');
        option.value = model;
        return option;
    }));
    showFeedback(`获取成功，共 ${models.length} 个模型。输入模型 ID 并保存后，测试按钮才会使用它。`, 'success');
}

function isSameChat(chat, metadata) {
    return context.chat === chat && context.chatMetadata === metadata;
}

async function summarizeOneBatch(endLimit = context.chat?.length || 0) {
    if (summaryRunning || !Array.isArray(context.chat)) return false;
    const memory = getCurrentMemory();
    const batch = getSummaryBatch(context.chat, memory, settings.messagesPerSummary, endLimit, memory.backfill.active);
    if (!batch.length) return false;
    const chat = context.chat;
    const metadata = context.chatMetadata;
    const oldMemory = metadata[MEMORY_KEY];
    const batchCount = batch.length;
    const previousSummaries = memory.summaries.slice(-8);
    summaryRunning = true;
    refreshUI();
    try {
        const prompt = buildSmallSummaryPrompt(batch, settings, previousSummaries);
        const text = await requestSummary(prompt);
        if (!isSameChat(chat, metadata)) return false;
        metadata[MEMORY_KEY] = appendSummary(memory, text, batchCount, settings.summaryMaxCharacters);
        try {
            await saveMetadata();
        } catch (error) {
            if (isSameChat(chat, metadata)) metadata[MEMORY_KEY] = oldMemory;
            throw error;
        }
        updateMemoryPrompt();
        showFeedback(`已用 ${settings.model} 总结消息 ${memory.summarizedMessageCount + 1}-${memory.summarizedMessageCount + batchCount}`, 'success');
        return true;
    } catch (error) {
        console.error('Tavo Memory: summarization failed', error);
        showFeedback(`总结失败，尚未推进进度：${error.message || '未知错误'}`, 'error');
        return false;
    } finally {
        summaryRunning = false;
        refreshUI();
    }
}

async function runBackfill() {
    const memory = getCurrentMemory();
    if (!memory.backfill.active || summaryRunning) return;
    const progress = getBackfillProgress(memory);
    if (!progress.remaining) {
        memory.backfill.active = false;
        await saveMetadata();
        refreshUI();
        return;
    }

    const target = backfillChunkEnd(memory);
    while (getCurrentMemory().summarizedMessageCount < target && getCurrentMemory().backfill.active) {
        const succeeded = await summarizeOneBatch(target);
        if (!succeeded) return;
        await new Promise(resolve => setTimeout(resolve, 250));
    }

    const latest = getCurrentMemory();
    latest.backfill.active = latest.summarizedMessageCount < latest.backfill.targetCount;
    await saveMetadata();
    refreshUI();
    if (latest.backfill.active) backfillTimer = setTimeout(runBackfill, 400);
}

async function startBackfill() {
    if (!Array.isArray(context.chat) || !context.chat.length) {
        showFeedback('当前聊天没有可总结的消息', 'error');
        return;
    }
    const memory = getCurrentMemory();
    if (memory.summarizedMessageCount >= context.chat.length) {
        showFeedback('当前聊天已经全部总结过了', 'success');
        return;
    }
    memory.backfill = { active: true, targetCount: context.chat.length };
    await saveMetadata();
    refreshUI();
    void runBackfill();
}

function updateFloatingPosition() {
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const width = rect.width || 360;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, Number(settings.panelLeft) || window.innerWidth - width - 20));
    const top = Math.max(8, Math.min(window.innerHeight - 100, Number(settings.panelTop) || 110));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
}

async function editSummary(card) {
    const memory = getCurrentMemory();
    const start = Number(card.dataset.start);
    const summary = memory.summaries.find(item => item.start === start);
    if (!summary) return;
    const text = card.querySelector('p');
    const editor = document.createElement('textarea');
    editor.className = 'text_pole tavo-memory-editor';
    editor.value = summary.text;
    text.replaceWith(editor);
    const saveButton = document.createElement('button');
    saveButton.className = 'menu_button';
    saveButton.textContent = '保存修改';
    card.append(saveButton);
    saveButton.addEventListener('click', async () => {
        summary.text = editor.value.trim();
        await saveMetadata();
        updateMemoryPrompt();
        refreshUI();
        showFeedback('总结已修改并保存', 'success');
    }, { once: true });
    editor.focus();
}

async function handleSummaryAction(event) {
    const button = event.target.closest('[data-summary-action]');
    const card = button?.closest('.tavo-memory-summary');
    if (!button || !card) return;
    if (button.dataset.summaryAction === 'edit') return editSummary(card);
    const memory = getCurrentMemory();
    const start = Number(card.dataset.start);
    memory.summaries = memory.summaries.filter(item => item.start !== start);
    await saveMetadata();
    updateMemoryPrompt();
    refreshUI();
    showFeedback('已删除这条小总结', 'success');
}

async function loadSettingsPanel() {
    const html = await context.renderExtensionTemplateAsync('third-party/tavo-sillytavern-memory', 'settings');
    const holder = document.createElement('div');
    holder.innerHTML = html;
    panel = holder.firstElementChild;
    if (!panel) throw new Error('Tavo Memory settings template is empty.');
    document.body.append(panel);

    for (const input of panel.querySelectorAll('[data-setting]')) {
        const key = input.dataset.setting;
        if (input.type === 'checkbox') input.checked = Boolean(settings[key]);
        else input.value = String(settings[key] ?? '');
        input.addEventListener('change', () => {
            settings[key] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value;
            if (key === 'messagesPerSummary') clampSetting(key, 2, 500);
            if (key === 'summaryMaxCharacters') clampSetting(key, 50, 5000);
            if (input.type === 'number') input.value = String(settings[key]);
            saveSettings();
        });
    }

    panel.addEventListener('click', async event => {
        if (event.target.closest('[data-summary-action]')) return handleSummaryAction(event);
        const button = event.target.closest('[data-action]');
        if (!button) return;
        if (button.dataset.action === 'open-settings') {
            const settingsPanel = panel.querySelector('[data-settings-panel]');
            settingsPanel.hidden = !settingsPanel.hidden;
            button.title = settingsPanel.hidden ? '总结设置' : '收起总结设置';
            if (!settingsPanel.hidden) settingsPanel.querySelector('[data-setting]')?.focus();
            return;
        }
        button.disabled = true;
        try {
            if (button.dataset.action === 'models') await loadModels();
            if (button.dataset.action === 'test') {
                const answer = await requestSummary('只回复 OK。', 24);
                showFeedback(`测试成功。实际调用模型：${settings.model}。模型回复：${answer.slice(0, 100)}`, 'success');
            }
            if (button.dataset.action === 'backfill') await startBackfill();
            if (button.dataset.action === 'pause-backfill') {
                getCurrentMemory().backfill.active = false;
                clearTimeout(backfillTimer);
                await saveMetadata();
                refreshUI();
                showFeedback('已暂停补总结，之后可继续', 'success');
            }
            if (button.dataset.action === 'summarize-now') {
                const succeeded = await summarizeOneBatch();
                if (!succeeded) showFeedback('消息数量不足，或总结未成功', 'error');
            }
        } catch (error) {
            showFeedback(error.message || '请求失败', 'error');
        } finally {
            button.disabled = false;
            refreshUI();
        }
    });

    panel.querySelector('[data-drag-handle]').addEventListener('pointerdown', event => {
        if (event.target.closest('button')) return;
        const startX = event.clientX;
        const startY = event.clientY;
        const rect = panel.getBoundingClientRect();
        const move = moveEvent => {
            settings.panelLeft = rect.left + moveEvent.clientX - startX;
            settings.panelTop = rect.top + moveEvent.clientY - startY;
            updateFloatingPosition();
        };
        const stop = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
            context.saveSettingsDebounced?.();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop, { once: true });
    });

    panel.querySelector('[data-collapse]').addEventListener('click', () => panel.classList.toggle('is-collapsed'));
    refreshUI();
}

async function initialize() {
    clampSetting('messagesPerSummary', 2, 500);
    clampSetting('summaryMaxCharacters', 50, 5000);
    updateMemoryPrompt();
    try {
        await loadSettingsPanel();
    } catch (error) {
        console.error('Tavo Memory: could not load settings', error);
    }

    const eventTypes = context.eventTypes || {};
    if (!context.eventSource) return;
    if (eventTypes.MESSAGE_RECEIVED) {
        context.eventSource.on(eventTypes.MESSAGE_RECEIVED, () => setTimeout(() => void summarizeOneBatch(), 500));
    }
    if (eventTypes.CHAT_CHANGED) {
        context.eventSource.on(eventTypes.CHAT_CHANGED, () => {
            updateMemoryPrompt();
            refreshUI();
            if (getCurrentMemory().backfill.active) void runBackfill();
        });
    }
    window.addEventListener('resize', updateFloatingPosition);
}

void initialize();
