'use strict';

// Загружаем .env если ещё не загружен (для запуска standalone)
if (!process.env.TELEGRAM_BOT_TOKEN) {
    require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
}

const express    = require('express');
const axios      = require('axios');
const fs         = require('fs');
const path       = require('path');
const os         = require('os');

const { analyzeClaim }  = require('../src/services/ai');
const { fetchPageText } = require('../src/services/scraper');
const { analyzeImages } = require('../src/services/vision');
const { formatResponse }= require('../src/utils/formatter');
const { saveToHistory } = require('../src/services/history');
const { isAdminLogsEnabled } = require('../src/services/botSettings');
const languages = require('../languages.json');

const BOT_TOKEN  = process.env.TELEGRAM_BOT_TOKEN;
const PORT       = process.env.BACKEND_PORT || 3001;
const AVG_TIME   = 15; // среднее время одного запроса в секундах

const app = express();
app.use(express.json({ limit: '50mb' })); // нужно для base64 изображений

// ── Состояние очереди ──────────────────────────────────────────────────────────
const queue      = [];
const activeUsers= new Set();
let   currentJob = null;

// ── Telegram Bot API helper ────────────────────────────────────────────────────
async function tg(method, data) {
    try {
        const r = await axios.post(
            `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
            data,
            { timeout: 10000 }
        );
        return r.data?.result ?? null;
    } catch (e) {
        const desc = e.response?.data?.description || e.message;
        // Нормальная ситуация — контент не изменился, молча игнорируем
        if (desc && desc.includes('message is not modified')) return null;
        console.error(`[BACKEND][TG] ${method} error: ${desc}`);
        return null;
    }
}

// ── Helpers очереди ────────────────────────────────────────────────────────────
function formatSec(sec) {
    if (sec < 60) return `~${Math.ceil(sec)} сек`;
    return `~${Math.floor(sec / 60)} мин ${Math.ceil(sec % 60)} сек`;
}

function queueText(waitingPos) {
    const sec = (waitingPos + (currentJob ? 1 : 0)) * AVG_TIME;
    return `⏳ Вы ${waitingPos}-й в очереди, подождите ${formatSec(sec)}`;
}

// Обновить сообщения очереди у всех ожидающих
async function updateQueueMsgs() {
    for (let i = 0; i < queue.length; i++) {
        const job = queue[i];
        if (!job.queueMsgId) continue;
        const pos = i + 1;
        const sec = (pos + (currentJob ? 1 : 0)) * AVG_TIME;
        await tg('editMessageText', {
            chat_id:    job.chatId,
            message_id: job.queueMsgId,
            text:       `⏳ Вы ${pos}-й в очереди, подождите ${formatSec(sec)}`
        });
    }
}

// Обновляем таймер каждые 10 сек (не засоряем rate limit Telegram)
setInterval(() => updateQueueMsgs().catch(() => {}), 10000);

// ── Обработчик очереди ─────────────────────────────────────────────────────────
async function processQueue() {
    if (currentJob || queue.length === 0) return;

    const job = queue.shift();
    currentJob = job;

    console.log(`[BACKEND] Start job type=${job.type} userId=${job.userId} queueLeft=${queue.length}`);

    // Удаляем сообщение о позиции в очереди
    if (job.queueMsgId) {
        await tg('deleteMessage', { chat_id: job.chatId, message_id: job.queueMsgId });
    }

    // Обновляем позиции оставшихся
    await updateQueueMsgs();

    const strings = languages[job.lang] || languages.ru;

    // Отправляем статусное сообщение «Анализирую...»
    const statusMsg = await tg('sendMessage', {
        chat_id:    job.chatId,
        text:       strings.init_analysis || '🔍 Анализирую...',
        parse_mode: 'HTML'
    });
    const statusMsgId = statusMsg?.message_id;

    const updateStatus = async (text) => {
        if (!statusMsgId) return;
        await tg('editMessageText', {
            chat_id:    job.chatId,
            message_id: statusMsgId,
            text,
            parse_mode: 'HTML'
        });
    };

    try {
        let aiResult;

        // ── Vision (фото / видео) ──────────────────────────────────────────────
        if (job.type === 'vision') {
            const isVideo = job.mediaType === 'video';
            const hint = isVideo
                ? (strings.video_analyzing || '🎬 Анализирую кадры видео...').replace('{count}', job.images.length)
                : (strings.photo_vision_analyzing || '🖼 Анализирую изображение...');
            await updateStatus(hint);

            // Сохраняем base64 во временные файлы
            const tmpPaths = job.images.map((b64, i) => {
                const p = path.join(os.tmpdir(), `vision_${Date.now()}_${i}.jpg`);
                fs.writeFileSync(p, Buffer.from(b64, 'base64'));
                return p;
            });

            try {
                aiResult = await analyzeImages(tmpPaths, job.lang, job.mediaType || 'photo');
            } finally {
                tmpPaths.forEach(p => { try { fs.unlinkSync(p); } catch (_) {} });
            }

            saveToHistory({
                user:          job.username,
                userId:        job.userId,
                input:         isVideo ? '[Видео]' : '[Фото]',
                isUrl:         false,
                urlProcessed:  null,
                contextLength: job.images.length,
                aiResponse:    aiResult,
                language:      job.lang
            });

        // ── Текст / URL ────────────────────────────────────────────────────────
        } else {
            let context = '';

            if (job.isUrl && job.url) {
                const statusUrl = (strings.analyzing_url || '🔍 Загружаю {url}...')
                    .replace('{url}', job.url.slice(0, 50));
                await updateStatus(statusUrl);

                context = await fetchPageText(job.url) || '';

                if (context) {
                    await updateStatus(
                        (strings.text_loaded || '📄 Загружено {length} симв.')
                            .replace('{length}', context.length)
                    );
                } else {
                    await updateStatus(strings.url_error || '⚠️ Не удалось загрузить страницу...');
                    context = job.text;
                }
            } else {
                await updateStatus(strings.analyzing_text || '🔍 Анализирую текст...');
            }

            aiResult = await analyzeClaim(job.text, job.isUrl ? context : '', job.lang);

            saveToHistory({
                user:          job.username,
                userId:        job.userId,
                input:         job.text,
                isUrl:         job.isUrl,
                urlProcessed:  job.url || null,
                contextLength: context.length,
                aiResponse:    aiResult,
                language:      job.lang
            });

            // Уведомление администратора
            if (isAdminLogsEnabled() && process.env.ADMIN_CHAT_ID) {
                tg('sendMessage', {
                    chat_id:    process.env.ADMIN_CHAT_ID,
                    text:       `👤 <b>${job.username}</b> [<code>${job.userId}</code>] [${job.lang}]\n📝 ${job.text.slice(0, 300)}`,
                    parse_mode: 'HTML'
                }).catch(() => {});
            }
        }

        // Отправляем отформатированный результат
        await updateStatus(formatResponse(aiResult));

        // Кнопки оценки + поделиться
        const shareUrl = `https://t.me/share/url?text=${encodeURIComponent('Проверяю факты с MakerCheck Bot 🛡')}`;
        await tg('sendMessage', {
            chat_id:      job.chatId,
            text:         strings.rate_question || 'Оцените результат:',
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '👍', callback_data: 'rate_good' },
                        { text: '👎', callback_data: 'rate_bad' }
                    ],
                    [{ text: strings.btn_share || '🔗 Поделиться', url: shareUrl }]
                ]
            }
        });

        console.log(`[BACKEND] Done userId=${job.userId}`);

    } catch (err) {
        console.error('[BACKEND] Job failed:', err.message);
        const errText = (strings.error_general || '❌ Ошибка: {error}')
            .replace('{error}', err.message.slice(0, 100));
        await updateStatus(errText);

    } finally {
        activeUsers.delete(job.userId);
        currentJob = null;
        setImmediate(processQueue);
    }
}

// ── Общий хелпер добавления в очередь ─────────────────────────────────────────
function enqueue(job, res) {
    const { userId, chatId } = job;

    if (!userId || !chatId) {
        return res.status(400).json({ error: 'Missing userId or chatId' });
    }

    if (activeUsers.has(userId)) {
        console.log(`[BACKEND] Already queued userId=${userId}`);
        return res.json({ status: 'already_queued' });
    }

    if (queue.length >= 50) {
        console.warn(`[BACKEND] Queue full, rejecting userId=${userId}`);
        return res.json({ status: 'queue_full' });
    }

    activeUsers.add(userId);

    // PUSH до любого await — атомарная операция
    queue.push(job);

    const waitingPos  = queue.length;
    const needsMsg    = waitingPos > 1 || currentJob !== null;

    console.log(`[BACKEND] Enqueued userId=${userId} pos=${waitingPos} active=${!!currentJob}`);

    // Сразу отдаём ответ боту
    res.json({ status: 'queued', position: waitingPos, needsQueueMsg: needsMsg });

    // Асинхронно отправляем сообщение о позиции
    if (needsMsg) {
        tg('sendMessage', { chat_id: chatId, text: queueText(waitingPos) })
            .then(msg => { if (msg) job.queueMsgId = msg.message_id; });
    }

    processQueue();
}

// ── Routes ─────────────────────────────────────────────────────────────────────

// POST /analyze — текст или URL
app.post('/analyze', (req, res) => {
    const { chatId, userId, text, lang, isUrl, url, username } = req.body;
    if (!text) return res.status(400).json({ error: 'Missing text' });

    enqueue({
        type:       'text',
        chatId:     Number(chatId),
        userId:     Number(userId),
        text,
        lang:       lang || 'ru',
        isUrl:      !!isUrl,
        url:        url || null,
        username:   username || String(userId),
        queueMsgId: null
    }, res);
});

// POST /analyze/vision — фото или кадры видео (массив base64)
app.post('/analyze/vision', (req, res) => {
    const { chatId, userId, images, lang, mediaType, username } = req.body;
    if (!images || !images.length) return res.status(400).json({ error: 'Missing images' });

    enqueue({
        type:       'vision',
        chatId:     Number(chatId),
        userId:     Number(userId),
        images,
        lang:       lang || 'ru',
        mediaType:  mediaType || 'photo',
        username:   username || String(userId),
        text:       '',
        queueMsgId: null
    }, res);
});

// GET /stats — состояние очереди
app.get('/stats', (_req, res) => {
    res.json({
        queueLength:  queue.length,
        activeUsers:  activeUsers.size,
        processing:   !!currentJob,
        currentJob:   currentJob ? { userId: currentJob.userId, type: currentJob.type } : null,
        queue:        queue.map((j, i) => ({
            pos:      i + 1,
            userId:   j.userId,
            username: j.username,
            type:     j.type
        }))
    });
});

app.listen(PORT, () => {
    console.log(`[BACKEND] API server started on port ${PORT}`);
});

module.exports = app;
