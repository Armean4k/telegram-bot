const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const SETTINGS_FILE = path.join(PROJECT_ROOT, 'src', 'data', 'userSettings.json');

/**
 * Читает настройки пользователей
 */
function getAllSettings() {
    try {
        if (!fs.existsSync(SETTINGS_FILE)) return {};
        const data = fs.readFileSync(SETTINGS_FILE, 'utf8');
        return JSON.parse(data || '{}');
    } catch (error) {
        console.error(`[SETTINGS ERROR] Ошибка чтения настроек:`, error.message);
        return {};
    }
}

/**
 * Получает язык пользователя (по умолчанию 'ru')
 */
function getUserLanguage(userId) {
    const settings = getAllSettings();
    return settings[userId]?.language || 'ru';
}

/**
 * Сохраняет язык пользователя
 */
function setUserLanguage(userId, language) {
    try {
        const settings = getAllSettings();
        if (!settings[userId]) settings[userId] = {};
        settings[userId].language = language;

        // Создаем папку data, если её нет
        const dataDir = path.dirname(SETTINGS_FILE);
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }

        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
    } catch (error) {
        console.error(`[SETTINGS ERROR] Ошибка записи настроек:`, error.message);
    }
}

module.exports = { getUserLanguage, setUserLanguage };
