'use strict';

const axios  = require('axios');
const { getUserLanguage }  = require('../services/userSettings');
const languages = require('../../languages.json');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3001';

// Защита от дублей и управление состоянием подтверждения
const processedMessages = new Set();
const hintedUsers       = new Set();
const userConfirmed     = new Set();
const pendingAnalysis   = new Map();

// ── Отправка задачи на бэкенд ──────────────────────────────────────────────────
async function submitToBackend(ctx, endpoint, payload) {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];

    try {
        const { data } = await axios.post(
            `${BACKEND_URL}/${endpoint}`,
            {
                chatId:   ctx.chat.id,
                userId:   ctx.from.id,
                username: ctx.from.username || ctx.from.first_name || String(ctx.from.id),
                lang,
                ...payload
            },
            { timeout: 5000 }
        );

        if (data.status === 'already_queued') {
            await ctx.reply('⏳ Ваш запрос уже обрабатывается. Подождите, пожалуйста.');
        } else if (data.status === 'queue_full') {
            await ctx.reply('❌ Очередь переполнена. Попробуйте позже.');
        }
        // status === 'queued' — бэкенд сам отправит очередь и результат
    } catch (err) {
        console.error('[BOT] Backend submit error:', err.message);
        const errText = (strings.error_general || '❌ Ошибка: {error}')
            .replace('{error}', err.message.slice(0, 100));
        try { await ctx.reply(errText); } catch (_) {}
    }
}

// ── Анализ текстового сообщения через бэкенд ──────────────────────────────────
async function analyze(ctx) {
    if (!ctx?.message) {
        console.warn('analyze called with no ctx.message, skipping');
        return;
    }

    const rawText = ctx.message.text || ctx.message.caption || '';
    if (!rawText.trim()) return;

    const urlMatch = rawText.match(/https?:\/\/[\S]+/g);
    const isUrl    = !!urlMatch;

    await submitToBackend(ctx, 'analyze', {
        text:  rawText.trim(),
        isUrl,
        url:   isUrl ? urlMatch[0] : null
    });
}

// ── Обработчик входящих текстовых сообщений ───────────────────────────────────
async function handleTextMessage(ctx) {
    if (!ctx.message) return;
    if (ctx.message.from?.is_bot) return;
    // В групповых чатах — только /check
    if (ctx.chat && ctx.chat.type !== 'private') return;

    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];

    // Пересланное сообщение — отправляем сразу, без подтверждения
    if (ctx.message.forward_date) {
        await ctx.reply(strings.forwarded_detected);
        await analyze(ctx);
        return;
    }

    // Подсказка при первом тексте (только один раз)
    if (!hintedUsers.has(ctx.from.id) && !userConfirmed.has(ctx.from.id)) {
        hintedUsers.add(ctx.from.id);
        if (hintedUsers.size > 500) hintedUsers.delete(hintedUsers.values().next().value);
        try { await ctx.reply(strings.search_prompt); } catch (_) {}
    }

    // Запрашиваем подтверждение если пользователь ещё не нажал «Поиск» в меню
    if (!userConfirmed.has(ctx.from.id)) {
        pendingAnalysis.set(ctx.from.id, {
            chatId:  ctx.chat?.id,
            from:    ctx.from,
            message: {
                message_id: ctx.message.message_id,
                text:       ctx.message.text,
                from:       ctx.message.from,
                chat:       ctx.message.chat,
                date:       ctx.message.date,
                entities:   ctx.message.entities
            }
        });
        await ctx.reply(strings.confirm_question, {
            reply_markup: {
                inline_keyboard: [
                    [{ text: strings.confirm_yes, callback_data: 'confirm_search' }],
                    [{ text: strings.confirm_no,  callback_data: 'cancel_search'  }]
                ]
            }
        });
        return;
    }

    // Защита от дублей
    const messageId = ctx.message.message_id;
    if (processedMessages.has(messageId)) return;
    processedMessages.add(messageId);
    if (processedMessages.size > 500) {
        processedMessages.delete(processedMessages.values().next().value);
    }

    await analyze(ctx);
    userConfirmed.delete(ctx.from.id);
}

module.exports = {
    handleTextMessage,
    analyze,
    submitToBackend,
    userConfirmed,
    pendingAnalysis,
    processedMessages,
    hintedUsers
};
