const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const HISTORY_FILE = path.join(PROJECT_ROOT, 'src', 'data', 'history.json');

function ensureHistoryDir() {
    const dataDir = path.dirname(HISTORY_FILE);
    if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
    }
}

function backupCorruptedHistory(rawData) {
    try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(path.dirname(HISTORY_FILE), `history.corrupted.${stamp}.json`);
        fs.writeFileSync(backupFile, rawData || '', 'utf8');
        console.error(`[HISTORY ERROR] Поврежденный файл истории сохранен в: ${backupFile}`);
    } catch (backupError) {
        console.error('[HISTORY ERROR] Не удалось сохранить бэкап поврежденной истории:', backupError.message);
    }
}

/**
 * Читает историю из JSON файла
 */
function getHistory() {
    try {
        ensureHistoryDir();
        if (!fs.existsSync(HISTORY_FILE)) return [];
        const data = fs.readFileSync(HISTORY_FILE, 'utf8');
        const trimmed = (data || '').trim();

        if (!trimmed) return [];

        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        let rawData = '';
        try {
            rawData = fs.existsSync(HISTORY_FILE) ? fs.readFileSync(HISTORY_FILE, 'utf8') : '';
        } catch (_) {
            rawData = '';
        }

        console.error('[HISTORY ERROR] Ошибка чтения истории:', error.message);
        if (error instanceof SyntaxError && rawData) {
            backupCorruptedHistory(rawData);
            try {
                fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
                console.error('[HISTORY ERROR] История сброшена в пустой массив после ошибки JSON.');
            } catch (resetError) {
                console.error('[HISTORY ERROR] Не удалось сбросить историю:', resetError.message);
            }
        }
        return [];
    }
}

/**
 * Сохраняет результат анализа в историю
 */
function saveToHistory(record) {
    try {
        ensureHistoryDir();
        const history = getHistory();
        const newRecord = {
            timestamp: new Date().toISOString(),
            ...record
        };
        history.push(newRecord);
        const tmpFile = `${HISTORY_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(history, null, 2), 'utf8');
        fs.renameSync(tmpFile, HISTORY_FILE);
    } catch (error) {
        console.error(`[HISTORY ERROR] Ошибка записи истории:`, error.message);
    }
}

/**
 * Удаляет все записи конкретного пользователя из истории
 */
function clearUserHistory(userId) {
    try {
        ensureHistoryDir();
        const history = getHistory();
        const filtered = history.filter(h => h.userId !== userId);
        const tmpFile = `${HISTORY_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(filtered, null, 2), 'utf8');
        fs.renameSync(tmpFile, HISTORY_FILE);
        return true;
    } catch (error) {
        console.error('[HISTORY ERROR] Ошибка очистки истории:', error.message);
        return false;
    }
}

module.exports = { saveToHistory, getHistory, clearUserHistory };
