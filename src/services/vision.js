const axios = require('axios');
const fs = require('fs');
const sharp = require('sharp');
const { getApiKeys } = require('../config/envLoader');

// Модели с поддержкой vision (мультимодальные)
const USER_PREFERRED_MODEL = 'qwen/qwen3-vl-235b-a22b-thinking'; // may not be valid
const FALLBACK_MODELS = [
    'qwen/qwen2.5-vl-72b-instruct:free',
    'google/gemini-flash-1.5-8b',
    'google/gemini-flash-1.5'
];

const VISION_MODELS = [USER_PREFERRED_MODEL, ...FALLBACK_MODELS];

/**
 * Сжимает изображение для уменьшения размера base64
 */
async function resizeImage(imagePath) {
    return sharp(imagePath)
        .resize({ width: 800, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
}

/**
 * Анализирует изображения через OpenRouter Vision модель
 * @param {string[]} imagePaths - пути к файлам изображений
 * @param {string} lang - язык ответа ('ru' | 'ro')
 * @param {string} inputType - тип входных данных ('photo' | 'video')
 * @returns {Promise<string>} - результат анализа
 */
async function analyzeImages(imagePaths, lang = 'ru', inputType = 'photo') {
    const languageInstruction = lang === 'ro'
        ? 'IMPORTANT: Răspunde DOAR în limba română.'
        : 'IMPORTANT: Отвечай ТОЛЬКО на русском языке.';

    const contextHint = inputType === 'video'
        ? (lang === 'ro'
            ? 'Acestea sunt cadre extrase dintr-un videoclip.'
            : 'Это кадры, извлечённые из видео.')
        : (lang === 'ro'
            ? 'Aceasta este o imagine trimisă pentru verificare.'
            : 'Это изображение, отправленное для проверки.');

    const taskPrompt = lang === 'ro'
        ? `Analizează conținutul vizual pentru dezinformare, știri false sau manipulare.\n\nUrmează această structură:\n1. 📋 Ce este reprezentat în imagine/video\n2. 🔍 Analiza conținutului (text vizibil, context, semne de manipulare)\n3. ⚠️ Semnale de avertizare (dacă există)\n4. 🏁 Concluzie și scor de credibilitate (0–10)`
        : `Проанализируй визуальный контент на дезинформацию, фейки или манипуляции.\n\nСледуй этой структуре:\n1. 📋 Что изображено на фото/видео\n2. 🔍 Анализ контента (видимый текст, контекст, признаки манипуляции)\n3. ⚠️ Тревожные сигналы (если есть)\n4. 🏁 Вывод и оценка достоверности (0–10)`;

    // Собираем content с текстом и изображениями
    const content = [
        { type: 'text', text: `${languageInstruction}\n\n${contextHint}\n\n${taskPrompt}` }
    ];

    for (const imagePath of imagePaths) {
        try {
            const imageBuffer = await resizeImage(imagePath);
            const base64 = imageBuffer.toString('base64');
            content.push({
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${base64}` }
            });
        } catch (e) {
            console.error('[VISION] Не удалось обработать кадр:', e.message);
        }
    }

    console.log(`[VISION] Отправка ${imagePaths.length} изображений...`);

    const apiKeys = getApiKeys();
    if (apiKeys.length === 0) {
        throw new Error('Не найдены ключи API (OPENROUTER_API_KEY)');
    }

    let lastError = null;

    // Сначала пробуем предпочитаемую пользователем модель
    for (const model of VISION_MODELS) {
        console.log(`[VISION] Пробуем модель: ${model}`);
        
        for (const apiKey of apiKeys) {
            try {
                // Если ключ уже не валидный, можно его пропустить, но здесь просто пробуем
                // console.log(`[VISION] Ключ: ...${apiKey.slice(-4)}`);

                const response = await axios.post('https://openrouter.ai/api/v1/chat/completions', {
                    model: model,
                    messages: [{ role: 'user', content }]
                }, {
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'HTTP-Referer': 'https://github.com/fact-checker-bot',
                        'Content-Type': 'application/json'
                    },
                    timeout: 90000 // Увеличенный таймаут для vision моделей
                });

                if (response.data && response.data.choices && response.data.choices.length > 0) {
                    return response.data.choices[0].message.content;
                }
            } catch (error) {
                const status = error.response ? error.response.status : null;
                const errorData = error.response ? JSON.stringify(error.response.data) : error.message;
                console.warn(`[VISION] Ошибка с моделью ${model} и ключом ...${apiKey.slice(-4)}: ${status || error.message}`);
                
                // Если ошибка 401 (Unauthorized), пробуем следующий ключ с этой же моделью
                if (status === 401 || status === 403) {
                    lastError = error;
                    continue; // Пробуем следующий ключ
                }

                // Если ошибка 404 (Model not found) или 400 (Bad Request) или 429 (Rate Limit), 
                // то, возможно, модель не поддерживается или перегружена.
                // В таком случае лучше сразу перейти к следующей модели, 
                // так как вряд ли другой ключ поможет с этой же моделью (для 404/400).
                // Но для 429 (Rate Limit) смена ключа может помочь.
                
                if (status === 404 || status === 400) {
                     lastError = error;
                     break; // Прерываем цикл ключей и переходим к следующей модели
                }

                // Для остальных ошибок (5xx, network error) пробуем следующий ключ
                lastError = error;
            }
        }
    }

    throw lastError || new Error('Все модели и ключи не сработали.');
}

module.exports = { analyzeImages };
