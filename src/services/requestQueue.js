const queue = [];
const activeUsers = new Set();
let currentTask = null;
const MAX_QUEUE_SIZE = 50;
const QUEUE_TIMEOUT = 5 * 60 * 1000; // 5 минут
const AVG_REQUEST_TIME = 10; // среднее время обработки в секундах
const UPDATE_INTERVAL = 1000; // обновление каждую секунду

let stats = {
    totalRequests: 0,
    completedRequests: 0,
    failedRequests: 0,
    startTime: Date.now()
};

function log(type, message, data = {}) {
    const timestamp = new Date().toISOString();
    const dataStr = Object.keys(data).length > 0 ? ` | ${JSON.stringify(data)}` : '';
    console.log(`[${timestamp}] [QUEUE:${type}] ${message}${dataStr}`);
}

function formatWaitTime(seconds) {
    if (seconds < 60) return `~${Math.ceil(seconds)} сек`;
    const minutes = Math.floor(seconds / 60);
    const secs = Math.ceil(seconds % 60);
    return `~${minutes} мин ${secs} сек`;
}

// waitingPos — позиция в списке ожидания (1 = следующий, без учёта активной задачи)
function getQueueMessage(waitingPos, secondsRemaining) {
    return `⏳ Вы ${waitingPos}-й в очереди, подождите ${formatWaitTime(secondsRemaining)}`;
}

async function safeReply(ctx, text) {
    if (!ctx || typeof ctx.reply !== 'function') return null;
    try {
        return await ctx.reply(text);
    } catch (err) {
        log('ERROR', 'Reply error', { error: err.message });
        return null;
    }
}

async function safeEdit(ctx, messageId, text) {
    if (!ctx || !messageId) return;
    try {
        await ctx.telegram.editMessageText(ctx.chat.id, messageId, null, text);
    } catch (err) {
        if (!err.message || !err.message.includes('message is not modified')) {
            log('ERROR', 'Edit message error', { error: err.message });
        }
    }
}

async function safeDelete(ctx, messageId) {
    if (!ctx || !messageId) return;
    try {
        await ctx.telegram.deleteMessage(ctx.chat.id, messageId);
    } catch (_) {}
}

// Обновляем сообщения всех пользователей в очереди ожидания
async function updateQueueMessages() {
    for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        if (item.queueMessageId && item.ctx) {
            const waitingPos = i + 1;
            const secondsRemaining = (waitingPos + (currentTask ? 1 : 0)) * AVG_REQUEST_TIME;
            await safeEdit(item.ctx, item.queueMessageId, getQueueMessage(waitingPos, secondsRemaining));
        }
    }
}

async function processQueue() {
    if (currentTask) return;
    if (queue.length === 0) {
        log('INFO', 'Queue empty', {
            totalRequests: stats.totalRequests,
            completedRequests: stats.completedRequests,
            failedRequests: stats.failedRequests
        });
        return;
    }

    const item = queue.shift();
    currentTask = item;

    // Очищаем таймеры синхронно, до первого await
    if (item.timeoutId) clearTimeout(item.timeoutId);
    if (item.updateIntervalId) clearInterval(item.updateIntervalId);

    log('INFO', 'Processing request', {
        userId: item.userId,
        username: item.username,
        queueRemaining: queue.length
    });

    // Удаляем устаревшее сообщение об очереди
    await safeDelete(item.ctx, item.queueMessageId);

    // Обновляем позиции оставшихся в очереди
    await updateQueueMessages();

    try {
        const startTime = Date.now();
        const result = await item.task();
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);

        stats.completedRequests++;
        log('SUCCESS', 'Request completed', { userId: item.userId, duration: `${duration}s` });

        item.resolve(result);
    } catch (err) {
        stats.failedRequests++;
        log('ERROR', 'Request failed', { userId: item.userId, error: err.message });
        item.reject(err);
    } finally {
        activeUsers.delete(item.userId);
        currentTask = null;
        setImmediate(() => processQueue());
    }
}

async function enqueueRequest(ctx, task) {
    const userId = ctx?.from?.id;
    const username = ctx?.from?.username || ctx?.from?.first_name || String(userId);

    if (!userId || typeof task !== 'function') {
        log('WARN', 'Invalid request', { userId, hasTask: typeof task === 'function' });
        return null;
    }

    // Ранние выходы — НЕ await, чтобы не создавать лишних пауз
    if (activeUsers.has(userId)) {
        log('INFO', 'User already in queue', { userId, username });
        safeReply(ctx, '⏳ Ваш предыдущий запрос ещё обрабатывается. Подождите, пожалуйста.');
        return null;
    }

    if (queue.length >= MAX_QUEUE_SIZE) {
        log('WARN', 'Queue full', { userId, username, queueSize: queue.length });
        safeReply(ctx, '❌ Очередь переполнена. Попробуйте позже.');
        return null;
    }

    // ── КРИТИЧЕСКАЯ СЕКЦИЯ (нет await до queue.push) ──────────────────────────
    activeUsers.add(userId);
    stats.totalRequests++;

    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });

    const queueItem = {
        userId,
        username,
        ctx,
        task,
        resolve,
        reject,
        timeoutId: null,
        updateIntervalId: null,
        queueMessageId: null,
        timestamp: Date.now(),
        secondsRemaining: 0
    };

    // Таймеры устанавливаем ДО push — processQueue сможет их сразу очистить
    queueItem.timeoutId = setTimeout(() => {
        const index = queue.findIndex(q => q.userId === userId);
        if (index !== -1) {
            queue.splice(index, 1);
            activeUsers.delete(userId);
            if (queueItem.updateIntervalId) clearInterval(queueItem.updateIntervalId);
            log('WARN', 'Request timeout', { userId, username });
            safeReply(ctx, '⏰ Время ожидания истекло. Попробуйте снова.');
            reject(new Error('Request timeout'));
        }
    }, QUEUE_TIMEOUT);

    queueItem.updateIntervalId = setInterval(() => {
        const index = queue.findIndex(q => q.userId === userId);
        if (index !== -1 && queueItem.queueMessageId) {
            queueItem.secondsRemaining = Math.max(0, queueItem.secondsRemaining - 1);
            safeEdit(ctx, queueItem.queueMessageId, getQueueMessage(index + 1, queueItem.secondsRemaining));
        }
    }, UPDATE_INTERVAL);

    // PUSH — сразу, до любого await. Другие обработчики увидят нас в очереди.
    queue.push(queueItem);

    // Позиция считается ПОСЛЕ push — всегда точная
    const waitingPos = queue.length;
    const needsQueueMsg = waitingPos > 1 || currentTask !== null;
    const initialSeconds = (waitingPos + (currentTask ? 1 : 0)) * AVG_REQUEST_TIME;
    queueItem.secondsRemaining = initialSeconds;

    log('INFO', 'New request added', {
        userId,
        username,
        waitingPos,
        estimatedWait: `${initialSeconds}s`,
        currentTaskActive: !!currentTask
    });

    // Запускаем обработку — синхронная часть выполнится до первого await,
    // т.е. currentTask будет выставлен прежде чем мы дойдём до await ниже
    processQueue().catch(err => {
        log('ERROR', 'Process error', { error: err.message });
    });
    // ── КОНЕЦ КРИТИЧЕСКОЙ СЕКЦИИ ───────────────────────────────────────────────

    // Теперь можно await — очередь уже в актуальном состоянии
    if (needsQueueMsg) {
        const msg = await safeReply(ctx, getQueueMessage(waitingPos, initialSeconds));
        if (msg) queueItem.queueMessageId = msg.message_id;
    }

    return promise;
}

function getStats() {
    const uptime = Math.floor((Date.now() - stats.startTime) / 1000);
    return {
        ...stats,
        currentQueueLength: queue.length,
        activeUsers: activeUsers.size,
        currentlyProcessing: currentTask ? 1 : 0,
        uptime: `${Math.floor(uptime / 60)}m ${uptime % 60}s`
    };
}

module.exports = { enqueueRequest, getStats };
