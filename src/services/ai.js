const axios = require('axios');
const { getModels, getPrompt } = require('../config/loader');
const { getApiKeys } = require('../config/envLoader');

const MAX_RETRIES = 3;
const RETRY_DELAY = 2000; // 2 секунды

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function isRetryableError(error) {
    if (!error.response) return true; // Network error
    const status = error.response.status;
    return status === 500 || status === 502 || status === 503 || status === 504 || status === 429;
}

function buildPromptParts(promptConfig, claim, context, lang) {
    const languageInstruction = lang === 'ro'
        ? 'IMPORTANT: YOU MUST RESPOND IN ROMANIAN LANGUAGE.'
        : 'IMPORTANT: ВЫ ДОЛЖНЫ ОТВЕЧАТЬ НА РУССКОМ ЯЗЫКЕ.';

    const hasLegacyFormat = typeof promptConfig.instruction === 'string' && typeof promptConfig.analysis_template === 'string';

    if (hasLegacyFormat) {
        const prompt = `${promptConfig.instruction} ${languageInstruction}\n\n${promptConfig.analysis_template
            .replace('{{claim}}', claim)
            .replace('{{context}}', context ? `Контент со страницы: ${context}` : '')}`;

        return {
            systemRole: promptConfig.system_role || 'You are a fact-checking assistant.',
            userPrompt: prompt
        };
    }

    const langConfig = lang === 'ro' && promptConfig.ro ? promptConfig.ro : (lang === 'ru' && promptConfig.ru ? promptConfig.ru : promptConfig);

    const systemRole = langConfig.system_prompt?.role || 'You are a fact-checking assistant.';
    const rules = Array.isArray(langConfig.system_prompt?.rules) ? langConfig.system_prompt.rules : [];
    const analysisSteps = Array.isArray(langConfig.analysis_steps) ? langConfig.analysis_steps : [];
    const scoring = langConfig.scoring || {};

    const scoringText = [
        `Scoring start: ${scoring.start ?? 5}`,
        'Deductions:',
        ...Object.entries(scoring.deductions || {}).map(([key, value]) => `- ${key}: ${value}`),
        'Additions:',
        ...Object.entries(scoring.additions || {}).map(([key, value]) => `- ${key}: +${value}`)
    ].join('\n');

    const userPrompt = [
        languageInstruction,
        '',
        'Apply these rules strictly:',
        ...rules.map((rule, index) => `${index + 1}. ${rule}`),
        '',
        'Follow this analysis flow:',
        ...analysisSteps,
        '',
        'Scoring rubric:',
        scoringText,
        '',
        `Claim/Text to verify:\n${claim}`,
        context ? `\nWeb context:\n${context}` : ''
    ].filter(Boolean).join('\n');

    return {
        systemRole,
        userPrompt
    };
}

/**
 * Отправляет запрос нейросети OpenRouter для анализа фактов.
 */
async function analyzeClaim(claim, context = '', lang = 'ru') {
    const promptConfig = getPrompt();
    const modelsConfig = getModels();

    if (!promptConfig || !modelsConfig) {
        throw new Error('Не удалось загрузить конфигурацию (models/prompt)');
    }

    const { systemRole, userPrompt } = buildPromptParts(promptConfig, claim, context, lang);

    try {
        const activeModelId = modelsConfig.active_model;
        const modelName = modelsConfig.models[activeModelId] || modelsConfig.models.fallback;
        
        const apiKeys = getApiKeys();
        
        if (apiKeys.length === 0) {
            throw new Error('Не найдены API ключи OPENROUTER_API_KEY!');
        }

        let lastError = null;

        for (const apiKey of apiKeys) {
            for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
                try {
                    console.log(`\n[AI] Отправка запроса в OpenRouter... (попытка ${attempt}/${MAX_RETRIES})`);
                    console.log(`[AI] Модель: ${modelName}`);
                    console.log(`[AI] Используется ключ: ${apiKey.substring(0, 10)}...`);

                    const response = await axios.post('https://openrouter.ai/api/v1/chat/completions', {
                        model: modelName,
                        messages: [
                            { role: 'system', content: systemRole },
                            { role: 'user', content: userPrompt }
                        ],
                        top_p: modelsConfig.settings.top_p,
                        temperature: modelsConfig.settings.temperature,
                        repetition_penalty: 1
                    }, {
                        headers: {
                            'Authorization': `Bearer ${apiKey}`,
                            'HTTP-Referer': 'https://github.com/fact-checker-bot',
                            'Content-Type': 'application/json'
                        },
                        timeout: 60000 // 60 секунд таймаут
                    });

                    const result = response.data.choices[0].message.content;
                    console.log(`[AI] Ответ получен успешно.`);
                    return result;
                } catch (error) {
                    console.error(`[AI] Ошибка с ключом ${apiKey.substring(0, 10)}... (попытка ${attempt}): ${error.message}`);
                    lastError = error;
                    
                    // Если ошибка временная и есть ещё попытки - ждём и повторяем
                    if (isRetryableError(error) && attempt < MAX_RETRIES) {
                        const delay = RETRY_DELAY * attempt;
                        console.log(`[AI] Повторная попытка через ${delay/1000} сек...`);
                        await sleep(delay);
                    } else if (!isRetryableError(error)) {
                        // Невосстановимая ошибка - переходим к следующему ключу
                        break;
                    }
                }
            }
        }

        // Если ни один ключ не сработал
        throw lastError || new Error('Все API ключи не сработали.');
        
    } catch (error) {
        const errorMsg = error.response ? JSON.stringify(error.response.data) : error.message;
        console.error(`[AI ERROR] Ошибка OpenRouter:`, errorMsg);
        throw new Error(errorMsg);
    }
}

module.exports = { analyzeClaim };
