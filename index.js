require('dotenv').config();

// ── Запуск бэкенд-сервера (очередь + AI) ──────────────────────────────────────
require('./backend/server');

const fs   = require('fs');
const path = require('path');
const os   = require('os');
const axios = require('axios');
const { Telegraf } = require('telegraf');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3001';

// Проверка обязательных переменных
if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.error('❌ Ошибка: В .env не найден TELEGRAM_BOT_TOKEN');
    process.exit(1);
}
if (!process.env.OPENROUTER_API_KEY) {
    console.error('❌ Ошибка: В .env не найден OPENROUTER_API_KEY');
    process.exit(1);
}

const { handleTextMessage, submitToBackend, userConfirmed, pendingAnalysis, processedMessages, hintedUsers } = require('./src/handlers/messageHandler');
const { getUserLanguage, setUserLanguage } = require('./src/services/userSettings');
const { isAdminLogsEnabled, setAdminLogsEnabled, isBotEnabled, setBotEnabled } = require('./src/services/botSettings');
const { getHistory, clearUserHistory } = require('./src/services/history');
const { formatResponse } = require('./src/utils/formatter');
const { extractFrames, cleanupFrames } = require('./src/services/videoProcessor');

const languages = require('./languages.json');

const WELCOME_PHOTO = path.join(__dirname, 'assets', 'photomaker.jpg');
const MENU_PHOTO    = path.join(__dirname, 'assets', 'menu-check.jpg');
const LANG_PHOTO    = path.join(__dirname, 'assets', 'leng.jpg');

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

// ── Разрешённые действия при тех. работах ─────────────────────────────────────
const ALLOWED_WHEN_DISABLED          = new Set(['set_lang_ru', 'set_lang_ro', 'change_lang']);
const ALLOWED_COMMANDS_WHEN_DISABLED = new Set(['start', 'language']);

// ── Middleware: тех. работы ────────────────────────────────────────────────────
bot.use(async (ctx, next) => {
    if (isBotEnabled()) return next();

    const isAdmin = process.env.ADMIN_CHAT_ID && ctx.from?.id?.toString() === process.env.ADMIN_CHAT_ID;
    if (isAdmin) return next();

    if (ctx.callbackQuery?.data && ALLOWED_WHEN_DISABLED.has(ctx.callbackQuery.data)) return next();

    const cmdText = ctx.message?.text;
    if (cmdText) {
        const cmd = cmdText.replace(/^\/([a-z_]+)(@\S+)?.*$/i, '$1').toLowerCase();
        if (ALLOWED_COMMANDS_WHEN_DISABLED.has(cmd)) return next();
    }

    const lang  = ctx.from ? getUserLanguage(ctx.from.id) : 'ru';
    const alert = languages[lang]?.maintenance_alert || languages.ru.maintenance_alert;
    const msg   = languages[lang]?.maintenance_msg   || languages.ru.maintenance_msg;

    if (ctx.callbackQuery) {
        try { await ctx.answerCbQuery(alert, { show_alert: true }); } catch (_) {}
    } else if (ctx.message) {
        try { await ctx.reply(msg, { parse_mode: 'HTML' }); } catch (_) {}
    }
});

// ── Меню выбора языка ──────────────────────────────────────────────────────────
async function showLanguageMenu(ctx, photo = 'welcome') {
    const prompt   = '🇷🇺 Выберите язык / 🇷🇴 Alegeți limba:';
    const keyboard = {
        reply_markup: {
            inline_keyboard: [[
                { text: '🇷🇺 Русский', callback_data: 'set_lang_ru' },
                { text: '🇷🇴 Română',  callback_data: 'set_lang_ro' }
            ]]
        }
    };
    const photoPath = photo === 'lang' ? LANG_PHOTO : WELCOME_PHOTO;
    if (fs.existsSync(photoPath)) {
        return ctx.replyWithPhoto({ source: photoPath }, { caption: prompt, ...keyboard });
    }
    return ctx.reply(prompt, keyboard);
}

// ── Главное меню ───────────────────────────────────────────────────────────────
function showMainMenu(ctx) {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const hasHistory = getHistory().some(h => h.userId === ctx.from.id);

    const keyboard = [[{ text: strings.btn_search, callback_data: 'search_info' }]];
    if (hasHistory) {
        keyboard.push([{ text: strings.btn_history, callback_data: 'view_history' }]);
        keyboard.push([{ text: strings.btn_clear,   callback_data: 'menu_clear'   }]);
    }
    keyboard.push([{ text: strings.btn_profile,     callback_data: 'view_profile' }]);
    keyboard.push([{ text: strings.btn_change_lang, callback_data: 'change_lang'  }]);
    keyboard.push([{ text: strings.btn_help,        callback_data: 'menu_help'    }]);

    const menuKeyboard = { reply_markup: { inline_keyboard: keyboard } };
    if (fs.existsSync(MENU_PHOTO)) {
        return ctx.replyWithPhoto({ source: MENU_PHOTO }, menuKeyboard);
    }
    return ctx.reply('📋', menuKeyboard);
}

// ── Команды ────────────────────────────────────────────────────────────────────
bot.start  ((ctx) => showLanguageMenu(ctx));
bot.command('language', (ctx) => showLanguageMenu(ctx));
bot.command('menu',     (ctx) => showMainMenu(ctx));

bot.command('addgroup', (ctx) => {
    const lang     = getUserLanguage(ctx.from.id);
    const strings  = languages[lang];
    const username = ctx.botInfo.username;
    return ctx.reply(strings.addgroup_text, {
        parse_mode: 'HTML',
        reply_markup: {
            inline_keyboard: [[
                { text: strings.addgroup_btn, url: `https://t.me/${username}?startgroup=true` }
            ]]
        }
    });
});

bot.command('help', (ctx) => {
    const lang = getUserLanguage(ctx.from.id);
    return ctx.reply(languages[lang].help_text, { parse_mode: 'HTML' });
});

bot.command('clear', async (ctx) => {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const hasHistory = getHistory().some(h => h.userId === ctx.from.id);
    if (!hasHistory) return ctx.reply(strings.clear_empty);
    return ctx.reply(strings.clear_confirm_text, {
        reply_markup: {
            inline_keyboard: [[
                { text: strings.clear_btn_yes, callback_data: 'clear_confirm' },
                { text: strings.clear_btn_no,  callback_data: 'clear_cancel'  }
            ]]
        }
    });
});

// ── /check — для групповых чатов ───────────────────────────────────────────────
bot.command('check', async (ctx) => {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];

    let textToCheck = ctx.message.text.replace(/^\/check(@\S+)?/, '').trim();
    if (!textToCheck && ctx.message.reply_to_message) {
        textToCheck = ctx.message.reply_to_message.text || ctx.message.reply_to_message.caption || '';
    }
    if (!textToCheck) return ctx.reply(strings.group_check_usage);

    const urlMatch = textToCheck.match(/https?:\/\/[\S]+/g);
    const isUrl    = !!urlMatch;

    userConfirmed.add(ctx.from.id);
    await submitToBackend(ctx, 'analyze', {
        text:  textToCheck,
        isUrl,
        url:   isUrl ? urlMatch[0] : null
    });
    userConfirmed.delete(ctx.from.id);
});

bot.command('history', (ctx) => showHistory(ctx));
bot.command('profile', (ctx) => showProfile(ctx));

// ── Callback actions ───────────────────────────────────────────────────────────

bot.action('clear_confirm', async (ctx) => {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    clearUserHistory(ctx.from.id);
    try { await ctx.answerCbQuery(strings.clear_done, { show_alert: true }); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showMainMenu(ctx);
});

bot.action('clear_cancel', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showMainMenu(ctx);
});

bot.action('menu_help', async (ctx) => {
    try { await ctx.deleteMessage(); } catch (_) {}
    try { await ctx.answerCbQuery(); } catch (_) {}
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    await ctx.reply(strings.help_text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: strings.btn_back, callback_data: 'back_to_menu' }]] }
    });
});

bot.action('menu_clear', async (ctx) => {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const hasHistory = getHistory().some(h => h.userId === ctx.from.id);
    if (!hasHistory) {
        try { await ctx.answerCbQuery(strings.clear_empty, { show_alert: true }); } catch (_) {}
        return;
    }
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return ctx.reply(strings.clear_confirm_text, {
        reply_markup: {
            inline_keyboard: [[
                { text: strings.clear_btn_yes, callback_data: 'clear_confirm' },
                { text: strings.clear_btn_no,  callback_data: 'clear_cancel'  }
            ]]
        }
    });
});

bot.action('rate_good', async (ctx) => {
    const lang = getUserLanguage(ctx.from.id);
    try { await ctx.answerCbQuery(languages[lang].rate_thanks, { show_alert: true }); } catch (_) {}
    try { await ctx.editMessageReplyMarkup({ inline_keyboard: [[{ text: '👍 Оценено', callback_data: 'rated' }]] }); } catch (_) {}
    return showMainMenu(ctx);
});

bot.action('rate_bad', async (ctx) => {
    const lang = getUserLanguage(ctx.from.id);
    try { await ctx.answerCbQuery(languages[lang].rate_thanks, { show_alert: true }); } catch (_) {}
    try { await ctx.editMessageReplyMarkup({ inline_keyboard: [[{ text: '👎 Оценено', callback_data: 'rated' }]] }); } catch (_) {}
    return showMainMenu(ctx);
});

bot.action('rated', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
});

bot.action('search_info', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    await ctx.reply(strings.search_type_question, {
        reply_markup: {
            inline_keyboard: [
                [{ text: strings.search_btn_text,  callback_data: 'search_type_text'  }],
                [{ text: strings.search_btn_media, callback_data: 'search_type_media' }]
            ]
        }
    });
});

bot.action('search_type_text', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    userConfirmed.add(ctx.from.id);
    hintedUsers.add(ctx.from.id);
    await ctx.reply(strings.search_prompt);
});

bot.action('search_type_media', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    await ctx.reply(strings.search_media_prompt);
});

bot.action('change_lang', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showLanguageMenu(ctx, 'lang');
});

// Подтверждение поиска (кнопка «Да»)
bot.action('confirm_search', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    userConfirmed.add(ctx.from.id);

    const pending = pendingAnalysis.get(ctx.from.id);
    if (pending?.message) {
        pendingAnalysis.delete(ctx.from.id);
        processedMessages.add(pending.message.message_id);

        const fakeCtx = {
            from:     pending.from,
            chat:     { id: pending.chatId },
            message:  {
                message_id: pending.message.message_id,
                text:       pending.message.text,
                from:       pending.message.from,
                chat:       pending.message.chat,
                date:       pending.message.date,
                entities:   pending.message.entities
            },
            telegram: ctx.telegram,
            reply:    (text, extra) => ctx.telegram.sendMessage(pending.chatId, text, extra)
        };

        const urlMatch = (pending.message.text || '').match(/https?:\/\/[\S]+/g);
        const isUrl    = !!urlMatch;

        try {
            await submitToBackend(fakeCtx, 'analyze', {
                text:  pending.message.text,
                isUrl,
                url:   isUrl ? urlMatch[0] : null
            });
        } catch (err) {
            console.error('[confirm_search] submitToBackend error:', err.message);
            try {
                await ctx.telegram.sendMessage(pending.chatId, `❌ Ошибка: ${err.message.slice(0, 200)}`);
            } catch (_) {}
        }
    }

    userConfirmed.delete(ctx.from.id);
    try { await ctx.deleteMessage(); } catch (_) {}
    return showMainMenu(ctx);
});

// Отмена поиска (кнопка «Нет»)
bot.action('cancel_search', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    pendingAnalysis.delete(ctx.from.id);
    userConfirmed.delete(ctx.from.id);
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    await ctx.reply(strings.search_cancelled);
    return showMainMenu(ctx);
});

// Выбор языка
bot.action('set_lang_ru', async (ctx) => {
    setUserLanguage(ctx.from.id, 'ru');
    try { await ctx.answerCbQuery(languages.ru.lang_changed, { show_alert: true }); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    if (!isBotEnabled()) return;
    return showMainMenu(ctx);
});

bot.action('set_lang_ro', async (ctx) => {
    setUserLanguage(ctx.from.id, 'ro');
    try { await ctx.answerCbQuery(languages.ro.lang_changed, { show_alert: true }); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    if (!isBotEnabled()) return;
    return showMainMenu(ctx);
});

// История
async function showHistory(ctx) {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const userHistory = getHistory().filter(h => h.userId === ctx.from.id).slice(-5);

    if (userHistory.length === 0) {
        return ctx.reply(strings.history_empty, {
            reply_markup: { inline_keyboard: [[{ text: strings.btn_back, callback_data: 'back_to_menu' }]] }
        });
    }

    const buttons = userHistory.map((item, i) => {
        const date  = new Date(item.timestamp).toLocaleDateString();
        const title = item.input.length > 25 ? item.input.slice(0, 22) + '...' : item.input;
        return [{ text: `📅 ${date} | ${title}`, callback_data: `show_rec_${i}` }];
    });
    buttons.push([{ text: strings.btn_back, callback_data: 'back_to_menu' }]);

    return ctx.reply(strings.history_title, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: buttons }
    });
}

bot.action('view_history', async (ctx) => {
    try { await ctx.deleteMessage(); } catch (_) {}
    await showHistory(ctx);
    try { await ctx.answerCbQuery(); } catch (_) {}
});

bot.action(/show_rec_(\d+)/, async (ctx) => {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const index   = parseInt(ctx.match[1]);
    const userHistory = getHistory().filter(h => h.userId === ctx.from.id).slice(-5);
    const record  = userHistory[index];

    if (!record) {
        try { await ctx.answerCbQuery(strings.record_not_found, { show_alert: true }); } catch (_) {}
        return;
    }

    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}

    const archiveText = strings.archive_record.replace('{date}', new Date(record.timestamp).toLocaleString());
    await ctx.reply(archiveText + formatResponse(record.aiResponse), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: strings.btn_back, callback_data: 'back_to_menu' }]] }
    });
});

// Профиль
function showProfile(ctx) {
    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const userHistory = getHistory().filter(h => h.userId === ctx.from.id);
    const isAdmin = process.env.ADMIN_CHAT_ID && ctx.from.id.toString() === process.env.ADMIN_CHAT_ID;

    const text =
        strings.profile_title +
        `<code>──────────────────</code>\n` +
        strings.profile_id.replace('{id}', ctx.from.id) +
        strings.profile_name.replace('{name}', ctx.from.first_name) +
        strings.profile_total.replace('{total}', userHistory.length) +
        (isAdmin ? strings.profile_status_admin : strings.profile_status) +
        `<code>──────────────────</code>`;

    const keyboard = [];
    if (isAdmin) keyboard.push([{ text: '🛡 Панель администратора', callback_data: 'admin_panel' }]);
    keyboard.push([{ text: strings.btn_back, callback_data: 'back_to_menu' }]);

    return ctx.reply(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } });
}

bot.action('view_profile', async (ctx) => {
    try { await ctx.deleteMessage(); } catch (_) {}
    await showProfile(ctx);
    try { await ctx.answerCbQuery(); } catch (_) {}
});

bot.action('back_to_menu', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showMainMenu(ctx);
});

// ── Админ-панель ───────────────────────────────────────────────────────────────
function checkAdmin(ctx) {
    return process.env.ADMIN_CHAT_ID && ctx.from.id.toString() === process.env.ADMIN_CHAT_ID;
}

async function showAdminPanel(ctx) {
    const history       = getHistory();
    const totalRequests = history.length;
    const uniqueUsers   = new Set(history.map(h => h.userId)).size;
    const logsEnabled   = isAdminLogsEnabled();
    const botOn         = isBotEnabled();

    // Запрашиваем статистику бэкенда
    let backendStats = null;
    try {
        const { data } = await axios.get(`${BACKEND_URL}/stats`, { timeout: 2000 });
        backendStats = data;
    } catch (_) {}

    const backendLine = backendStats
        ? `🔧 Бэкенд: очередь <b>${backendStats.queueLength}</b>, обработка <b>${backendStats.processing ? '▶️' : '⏸'}</b>\n`
        : '';

    const text =
        `🛡 <b>ПАНЕЛЬ АДМИНИСТРАТОРА</b>\n` +
        `<code>──────────────────</code>\n` +
        `🤖 Статус бота: <b>${botOn ? '🟢 Работает' : '🔴 Тех. работы'}</b>\n` +
        `📊 Всего запросов: <b>${totalRequests}</b>\n` +
        `👥 Пользователей: <b>${uniqueUsers}</b>\n` +
        backendLine +
        `📡 Логи уведомлений: <b>${logsEnabled ? '🟢 Вкл' : '🔴 Выкл'}</b>\n` +
        `<code>──────────────────</code>`;

    const toggleLogsBtn = logsEnabled
        ? { text: '🔴 Выкл логи', callback_data: 'admin_logs_off' }
        : { text: '🟢 Вкл логи', callback_data: 'admin_logs_on'  };

    const toggleBotBtn = botOn
        ? { text: '🔴 Выкл бот', callback_data: 'admin_bot_off' }
        : { text: '🟢 Вкл бот',  callback_data: 'admin_bot_on'  };

    return ctx.reply(text, {
        parse_mode: 'HTML',
        reply_markup: {
            inline_keyboard: [
                [{ text: '📋 Логи', callback_data: 'admin_logs' }, { text: '👥 Участники', callback_data: 'admin_users' }],
                [toggleBotBtn],
                [toggleLogsBtn],
                [{ text: '⬅️ Назад в меню', callback_data: 'back_to_menu' }]
            ]
        }
    });
}

bot.action('admin_panel', async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showAdminPanel(ctx);
});

bot.action('admin_bot_on',  async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    setBotEnabled(true);
    try { await ctx.answerCbQuery('🟢 Бот включён'); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showAdminPanel(ctx);
});

bot.action('admin_bot_off', async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    setBotEnabled(false);
    try { await ctx.answerCbQuery('🔴 Бот выключен'); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showAdminPanel(ctx);
});

bot.action('admin_logs_on',  async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    setAdminLogsEnabled(true);
    try { await ctx.answerCbQuery('🟢 Логи включены'); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showAdminPanel(ctx);
});

bot.action('admin_logs_off', async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    setAdminLogsEnabled(false);
    try { await ctx.answerCbQuery('🔴 Логи выключены'); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}
    return showAdminPanel(ctx);
});

bot.action('admin_logs', async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}

    const recent = getHistory().slice(-15).reverse();
    let text = `📋 <b>ЛОГИ ЗАПРОСОВ</b>\n<code>──────────────────</code>\n\n`;
    if (!recent.length) {
        text += 'Логов пока нет.';
    } else {
        for (const r of recent) {
            const flag  = r.language === 'ro' ? '🇷🇴' : '🇷🇺';
            const date  = new Date(r.timestamp).toLocaleString('ru-RU');
            const input = r.input.length > 55 ? r.input.slice(0, 52) + '...' : r.input;
            text += `${flag} <b>${r.user || 'unknown'}</b> [<code>${r.userId}</code>]\n📅 ${date}\n📝 <i>${input}</i>\n<code>──────────────────</code>\n`;
        }
    }
    if (text.length > 4000) text = text.slice(0, 3990) + '\n...';
    return ctx.reply(text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '⬅️ Назад', callback_data: 'admin_panel' }]] }
    });
});

bot.action('admin_users', async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}

    const history  = getHistory();
    const usersMap = new Map();
    for (const r of history) {
        if (!usersMap.has(r.userId)) {
            usersMap.set(r.userId, { name: r.user || 'unknown', userId: r.userId, count: 0, language: r.language || 'ru', lastSeen: r.timestamp });
        }
        const u = usersMap.get(r.userId);
        u.count++;
        if (r.timestamp > u.lastSeen) { u.lastSeen = r.timestamp; u.language = r.language || u.language; }
    }

    const users = [...usersMap.values()].sort((a, b) => b.count - a.count);
    let text = `👥 <b>УЧАСТНИКИ</b>\n<code>──────────────────</code>\nВсего пользователей: <b>${users.length}</b>\n<code>──────────────────</code>\n\n`;
    if (!users.length) {
        text += 'Пользователей пока нет.';
    } else {
        for (const u of users) {
            const flag = u.language === 'ro' ? '🇷🇴' : '🇷🇺';
            text += `${flag} <b>${u.name}</b> [<code>${u.userId}</code>]\n📊 Запросов: <b>${u.count}</b>  |  📅 ${new Date(u.lastSeen).toLocaleDateString('ru-RU')}\n<code>──────────────────</code>\n`;
        }
    }
    if (text.length > 4000) text = text.slice(0, 3990) + '\n...';

    const userButtons = users.slice(0, 20).map(u => ([{ text: `📋 ${u.name} (${u.count})`, callback_data: `admin_urq_${u.userId}` }]));
    userButtons.push([{ text: '⬅️ Назад', callback_data: 'admin_panel' }]);

    return ctx.reply(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: userButtons } });
});

bot.action(/admin_urq_(\d+)/, async (ctx) => {
    if (!checkAdmin(ctx)) { try { await ctx.answerCbQuery('⛔ Нет доступа', { show_alert: true }); } catch (_) {} return; }
    try { await ctx.answerCbQuery(); } catch (_) {}
    try { await ctx.deleteMessage(); } catch (_) {}

    const targetId    = parseInt(ctx.match[1]);
    const userRecords = getHistory().filter(h => h.userId === targetId).slice(-20).reverse();
    const userName    = userRecords[0]?.user || `ID ${targetId}`;

    let text = `📋 <b>ЗАПРОСЫ ПОЛЬЗОВАТЕЛЯ</b>\n👤 <b>${userName}</b> [<code>${targetId}</code>]\n<code>──────────────────</code>\nВсего: <b>${userRecords.length}</b> (последние 20)\n<code>──────────────────</code>\n\n`;
    for (const r of userRecords) {
        const flag  = r.language === 'ro' ? '🇷🇴' : '🇷🇺';
        const input = r.input.length > 60 ? r.input.slice(0, 57) + '...' : r.input;
        text += `${flag} 📅 ${new Date(r.timestamp).toLocaleString('ru-RU')}\n📝 <i>${input}</i>\n<code>──────────────────</code>\n`;
    }
    if (text.length > 4000) text = text.slice(0, 3990) + '\n...';
    return ctx.reply(text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '⬅️ Назад к участникам', callback_data: 'admin_users' }]] }
    });
});

// ── Обработчик фотографий ──────────────────────────────────────────────────────
bot.on('photo', async (ctx) => {
    if (ctx.chat.type !== 'private') return;

    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];

    let statusMsg;
    try { statusMsg = await ctx.reply(strings.photo_vision_analyzing || '🖼 Загружаю фото...'); } catch (_) { return; }

    const updateStatus = async (text) => {
        try { await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, null, text, { parse_mode: 'HTML' }); } catch (_) {}
    };

    const tmpPath = path.join(os.tmpdir(), `photo_${Date.now()}.jpg`);
    try {
        const bestPhoto  = ctx.message.photo[ctx.message.photo.length - 1];
        const fileLink   = await ctx.telegram.getFileLink(bestPhoto.file_id);
        const response   = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
        fs.writeFileSync(tmpPath, Buffer.from(response.data));

        await updateStatus('📤 Отправляю на анализ...');

        const imageB64 = fs.readFileSync(tmpPath).toString('base64');

        // Удаляем статусное сообщение — бэкенд пришлёт своё
        try { await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id); } catch (_) {}

        await submitToBackend(ctx, 'analyze/vision', {
            images:    [imageB64],
            mediaType: 'photo'
        });
    } catch (err) {
        console.error('[PHOTO ERROR]', err.message);
        await updateStatus(strings.photo_no_text || '❌ Не удалось обработать фото.');
    } finally {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
});

// ── Обработчик видео ───────────────────────────────────────────────────────────
bot.on('video', async (ctx) => {
    if (ctx.chat.type !== 'private') return;

    const lang    = getUserLanguage(ctx.from.id);
    const strings = languages[lang];
    const video   = ctx.message.video;

    if (video.file_size > 20 * 1024 * 1024) {
        return ctx.reply(strings.video_too_large || '❌ Видео слишком большое (макс. 20 МБ).');
    }

    let statusMsg;
    try { statusMsg = await ctx.reply(strings.video_downloading || '⬇️ Скачиваю видео...'); } catch (_) { return; }

    const updateStatus = async (text) => {
        try { await ctx.telegram.editMessageText(ctx.chat.id, statusMsg.message_id, null, text, { parse_mode: 'HTML' }); } catch (_) {}
    };

    const tmpVideoPath = path.join(os.tmpdir(), `video_${Date.now()}.mp4`);
    let framePaths = [];

    try {
        const fileLink = await ctx.telegram.getFileLink(video.file_id);
        const response = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
        fs.writeFileSync(tmpVideoPath, Buffer.from(response.data));

        await updateStatus(strings.video_extracting || '🎬 Извлекаю ключевые кадры...');
        framePaths = await extractFrames(tmpVideoPath, 5);

        if (!framePaths.length) {
            await updateStatus(strings.video_no_frames || '❌ Не удалось извлечь кадры.');
            return;
        }

        await updateStatus((strings.video_analyzing || '🔍 Анализирую {count} кадров...').replace('{count}', framePaths.length));

        // Конвертируем кадры в base64
        const imagesB64 = framePaths.map(p => fs.readFileSync(p).toString('base64'));

        // Удаляем статусное сообщение — бэкенд пришлёт своё
        try { await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id); } catch (_) {}

        await submitToBackend(ctx, 'analyze/vision', {
            images:    imagesB64,
            mediaType: 'video'
        });

        console.log(`[BOT] Видео отправлено на анализ, ${framePaths.length} кадров.`);
    } catch (err) {
        console.error('[VIDEO ERROR]', err.message);
        await updateStatus(strings.video_error || '❌ Ошибка обработки видео.');
    } finally {
        try { fs.unlinkSync(tmpVideoPath); } catch (_) {}
        cleanupFrames(framePaths);
    }
});

// ── Текстовые сообщения ────────────────────────────────────────────────────────
bot.on('text', handleTextMessage);

// ── Глобальный перехват ошибок ─────────────────────────────────────────────────
bot.catch((err, ctx) => {
    console.error('Global handler error:', err?.message, 'update type:', ctx.updateType);
});

// ── Запуск ─────────────────────────────────────────────────────────────────────
bot.launch().then(() => {
    console.log('🤖 Бот запущен! Ожидаю сообщений...');
}).catch((err) => {
    console.error('Ошибка запуска бота:', err);
});

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
