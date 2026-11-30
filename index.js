import {
    DEFAULT_SETTINGS,
    MEMORY_KEY,
    MODULE_NAME,
    applyLargeSummary,
    buildLargeSummaryPrompt,
    buildSmallSummaryPrompt,
    createMemory,
    endpointUrl,
    formatMemoryPrompt,
    getSummaryBatch,
    normalizeMemory,
    parseCompletion,
    parseModelList,
    rollupSummaries
} from './core.js';

const context = globalThis.SillyTavern?.getContext?.();
if (!context) throw new Error('Tavo Memory could not access the SillyTavern context.');

const savedSettings = context.extensionSettings[MODULE_NAME] || {};
const settings = { ...DEFAULT_SETTINGS, ...savedSettings };
context.extensionSettings[MODULE_NAME] = settings;

let panel;
let summaryRunning = false;

function clampSetting(name, min, max) {
    settings[name] = Math.min(max, Math.max(min, Math.floor(Number(settings[name]) || DEFAULT_SETTINGS[name])));
}

function getCurrentMemory() {
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const memory = normalizeMemory(metadata[MEMORY_KEY] || createMemory());
    metadata[MEMORY_KEY] = memory;
    return memory;
}

function saveMetadata() {
    if (typeof context.saveMetadata === 'function') return context.saveMetadata();
    if (typeof context.saveMetadataDebounced === 'function') return context.saveMetadataDebounced();
    throw new Error('当前酒馆版本不支持保存聊天元数据');
}

function updateMemoryPrompt() {
    if (typeof context.setExtensionPrompt !== 'function') return;
    const prompt = settings.enabled ? formatMemoryPrompt(getCurrentMemory()) : '';
    context.setExtensionPrompt(MODULE_NAME, prompt, 1, 4, false, 1);
}

function refreshStats() {
    if (!panel) return;
    const memory = getCurrentMemory();
    panel.querySelector('[data-memory-count]').textContent = String(memory.summarizedMessageCount);
    panel.querySelector('[data-memory-pending]').textContent = String(memory.smallSummaries.length);
    panel.querySelector('[data-memory-status]').textContent = settings.enabled ? '记忆已启用' : '自动总结已暂停';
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
    refreshStats();
}

function requestHeaders(json = false) {
    const headers = typeof context.getRequestHeaders === 'function'
        ? { ...context.getRequestHeaders() }
        : {};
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
    const response = await fetchApi(endpointUrl(settings.baseUrl, 'models'), {
        headers: requestHeaders()
    });
    const models = parseModelList(await checkedJson(response));
    const datalist = panel.querySelector('#tavo_memory_model_options');
    datalist.replaceChildren(...models.map(model => {
        const option = document.createElement('option');
        option.value = model;
        return option;
    }));
    showFeedback(`已获取 ${models.length} 个模型`, 'success');
}

function isSameChat(chat, metadata) {
    return context.chat === chat && context.chatMetadata === metadata;
}

async function summarizeDueMessages() {
    if (!settings.enabled || summaryRunning || !Array.isArray(context.chat)) return;
    const memory = getCurrentMemory();
    const batch = getSummaryBatch(context.chat, memory, settings.messagesPerSummary);
    if (!batch.length) return;

    const chat = context.chat;
    const metadata = context.chatMetadata;
    summaryRunning = true;
    if (panel) panel.querySelector('[data-memory-status]').textContent = '正在总结';
    try {
        const smallSummary = await requestSummary(buildSmallSummaryPrompt(batch, memory));
        if (!isSameChat(chat, metadata)) return;

        const previousValue = metadata[MEMORY_KEY];
        const latest = normalizeMemory(previousValue || memory);
        const nextCount = Math.min(chat.length, latest.summarizedMessageCount + batch.length);
        const rolled = rollupSummaries(latest, smallSummary, settings.summariesPerDigest);
        rolled.memory.summarizedMessageCount = nextCount;
        rolled.memory.updatedAt = new Date().toISOString();

        if (rolled.shouldRollup) {
            const largeSummary = await requestSummary(buildLargeSummaryPrompt(rolled.memory));
            if (!isSameChat(chat, metadata)) return;
            metadata[MEMORY_KEY] = applyLargeSummary(rolled.memory, largeSummary);
            metadata[MEMORY_KEY].summarizedMessageCount = nextCount;
            metadata[MEMORY_KEY].updatedAt = rolled.memory.updatedAt;
        } else {
            metadata[MEMORY_KEY] = rolled.memory;
        }

        try {
            await saveMetadata();
        } catch (error) {
            if (isSameChat(chat, metadata)) metadata[MEMORY_KEY] = previousValue;
            throw error;
        }
        updateMemoryPrompt();
        refreshStats();
        showFeedback('总结已保存', 'success');
    } catch (error) {
        console.error('Tavo Memory: summarization failed', error);
        if (panel) panel.querySelector('[data-memory-status]').textContent = '总结失败，可在下次回复后重试';
        showFeedback(error.message || '总结失败', 'error');
    } finally {
        summaryRunning = false;
        refreshStats();
    }
}

async function loadSettingsPanel() {
    const html = await context.renderExtensionTemplateAsync('third-party/tavo-sillytavern-memory', 'settings');
    const holder = document.createElement('div');
    holder.innerHTML = html;
    panel = holder.firstElementChild;
    if (!panel) throw new Error('Tavo Memory settings template is empty.');
    document.getElementById('extensions_settings')?.append(panel);

    for (const input of panel.querySelectorAll('[data-setting]')) {
        const key = input.dataset.setting;
        if (input.type === 'checkbox') input.checked = Boolean(settings[key]);
        else input.value = String(settings[key] ?? '');
        input.addEventListener('change', () => {
            settings[key] = input.type === 'checkbox'
                ? input.checked
                : input.type === 'number' ? Number(input.value) : input.value;
            if (key === 'messagesPerSummary') clampSetting(key, 2, 500);
            if (key === 'summariesPerDigest') clampSetting(key, 2, 30);
            if (input.type === 'number') input.value = String(settings[key]);
            saveSettings();
        });
    }

    panel.addEventListener('click', async event => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        button.disabled = true;
        try {
            if (button.dataset.action === 'models') await loadModels();
            if (button.dataset.action === 'test') {
                const answer = await requestSummary('请只回复 OK。', 24);
                showFeedback(`连接成功：${answer.slice(0, 80)}`, 'success');
            }
        } catch (error) {
            showFeedback(error.message || '请求失败', 'error');
        } finally {
            button.disabled = false;
        }
    });
    refreshStats();
}

async function initialize() {
    clampSetting('messagesPerSummary', 2, 500);
    clampSetting('summariesPerDigest', 2, 30);
    updateMemoryPrompt();
    try {
        await loadSettingsPanel();
    } catch (error) {
        console.error('Tavo Memory: could not load settings', error);
    }

    const eventTypes = context.eventTypes || {};
    if (!context.eventSource) return;
    if (eventTypes.MESSAGE_RECEIVED) {
        context.eventSource.on(eventTypes.MESSAGE_RECEIVED, () => setTimeout(summarizeDueMessages, 500));
    }
    if (eventTypes.CHAT_CHANGED) {
        context.eventSource.on(eventTypes.CHAT_CHANGED, () => {
            updateMemoryPrompt();
            refreshStats();
        });
    }
}

void initialize();
